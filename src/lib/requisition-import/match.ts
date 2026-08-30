/**
 * Catalog matching for imported requisition rows.
 *
 * Plain string similarity is not safe enough for pharmaceutical names:
 * "Amoxicillin 250mg" vs "Amoxicillin 500mg" scores ~0.94 on Levenshtein, so a
 * naive threshold would silently auto-accept the wrong dose. The scoring here is
 * therefore composite (token overlap + edit distance) and, critically, clamps
 * any pair whose declared strengths disagree down into the "needs review" band.
 * A human decides; the parser never guesses a dose.
 */

import type { Item } from '@/types/items';
import { fuzzyMatchMultiple, normalizeName, similarityScore } from '@/lib/fuzzy-match';
import {
  MATCH_THRESHOLDS,
  type CatalogCandidate,
  type DedupeStrategy,
  type MatchReason,
  type MatchTier,
  type MatchedRow,
  type RequisitionImportRow,
} from './types';
import { expandName, type ExpandedName } from './vocabulary';

/** Words that carry no identifying information for an item name. */
const NOISE_TOKENS = new Set([
  'tab', 'tabs', 'tablet', 'tablets', 'cap', 'caps', 'capsule', 'capsules',
  'inj', 'injection', 'vial', 'vials', 'amp', 'ampoule', 'ampoules',
  'susp', 'suspension', 'syr', 'syrup', 'sachet', 'sachets', 'bottle', 'bottles',
  'pack', 'packs', 'box', 'boxes', 'pcs', 'piece', 'pieces', 'unit', 'units',
  'of', 'and', 'the', 'for', 'with', 'per', 'x',
]);

const STRENGTH_RE = /(\d+(?:[.,]\d+)?)\s*(mg|mcg|µg|ug|g|ml|l|iu|%)\b/gi;

function normaliseCode(code: string | null | undefined): string {
  return (code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function tokenize(name: string): Set<string> {
  return new Set(
    normalizeName(name)
      .split(/[^a-z0-9.]+/)
      .filter((t) => t && t.length > 1 && !NOISE_TOKENS.has(t)),
  );
}

/** Normalised strength descriptors, e.g. "500mg" -> "500:mg". */
function strengths(name: string): Set<string> {
  const out = new Set<string>();
  for (const match of name.matchAll(STRENGTH_RE)) {
    const amount = match[1].replace(',', '.');
    let unit = match[2].toLowerCase();
    if (unit === 'ug') unit = 'mcg';
    if (unit === 'µg') unit = 'mcg';
    out.add(`${Number(amount)}:${unit}`);
  }
  return out;
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const token of a) if (b.has(token)) intersection += 1;
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

export interface CatalogIndex {
  /** Program-scoped item array. Stable identity so downstream caches hold. */
  items: Item[];
  byNormalisedName: Map<string, Item>;
  byNormalisedCode: Map<string, Item>;
  tokensById: Map<string, Set<string>>;
  strengthsById: Map<string, Set<string>>;
  /** Cached vocabulary expansion per item — scoreCandidate runs per candidate. */
  expansionsById: Map<string, ExpandedName>;
}

/**
 * Build the lookup index once per catalog array.
 *
 * Memoise the `items` array upstream: fuzzy-match's internal exact-match cache
 * is keyed on array identity, and useItems() returns a fresh array each render,
 * so an unmemoised call rebuilds every map on every keystroke.
 */
export function buildCatalogIndex(items: Item[]): CatalogIndex {
  const byNormalisedName = new Map<string, Item>();
  const byNormalisedCode = new Map<string, Item>();
  const tokensById = new Map<string, Set<string>>();
  const strengthsById = new Map<string, Set<string>>();
  const expansionsById = new Map<string, ExpandedName>();

  for (const item of items) {
    const name = item.item_name ?? '';
    const normalisedName = normalizeName(name);
    if (normalisedName && !byNormalisedName.has(normalisedName)) {
      byNormalisedName.set(normalisedName, item);
    }

    // product_code is mapped from items.serial_number by useItems; accept either.
    for (const raw of [item.product_code, item.serial_number]) {
      const code = normaliseCode(raw);
      if (code && !byNormalisedCode.has(code)) byNormalisedCode.set(code, item);
    }

    tokensById.set(item.id, tokenize(name));
    strengthsById.set(item.id, strengths(name));
    expansionsById.set(item.id, expandName(name));
  }

  return {
    items,
    byNormalisedName,
    byNormalisedCode,
    tokensById,
    strengthsById,
    expansionsById,
  };
}

export interface ScoreResult {
  score: number;
  reason: MatchReason;
  /** Set when the score was deliberately held back. */
  guardNote?: string;
}

/**
 * Score one raw name against one catalog item.
 *
 * 60% token overlap + 40% edit distance. Token overlap is what makes real drug
 * names work: "Paracetamol 500mg Tab" vs "Paracetamol Tablets 500 mg" is only
 * ~0.55 by edit distance but ~0.82 composite.
 */
export function scoreCandidate(raw: string, item: Item, index: CatalogIndex): ScoreResult {
  const rawNormalised = normalizeName(raw);
  const itemNormalised = normalizeName(item.item_name ?? '');
  if (!rawNormalised || !itemNormalised) return { score: 0, reason: 'fuzzy' };

  if (rawNormalised === itemNormalised) return { score: 1, reason: 'exact' };

  const rawTokens = tokenize(raw);
  const itemTokens = index.tokensById.get(item.id) ?? tokenize(item.item_name ?? '');
  const tokenScore = jaccard(rawTokens, itemTokens);
  const levScore = similarityScore(rawNormalised, itemNormalised, MATCH_THRESHOLDS.candidateFloor);

  let score = 0.6 * tokenScore + 0.4 * levScore;
  const reason: MatchReason = tokenScore >= levScore ? 'token' : 'fuzzy';
  let vocabularyNote: string | undefined;

  // ---- Vocabulary signal ----------------------------------------------
  // "Tabs pcm" and "Paracetamol tablets" are the same product but share almost
  // no characters, so token overlap and edit distance both score them near
  // zero. Expanding BOTH sides to a canonical form recovers the match.
  //
  // Always taken as a maximum, never a replacement: expansion is
  // identity-preserving, so it can reveal a match that spelling hid but cannot
  // invent one that isn't there. The strength guard below still runs on the
  // verbatim text either way.
  const rawExpanded = expandName(raw);
  const itemExpanded = index.expansionsById.get(item.id) ?? expandName(item.item_name ?? '');

  if (rawExpanded.canonical && itemExpanded.canonical) {
    if (rawExpanded.canonical === itemExpanded.canonical) {
      // Did a brand/abbreviation mapping actually bridge a gap, or did it cancel
      // out? If both sides already said the same thing before expansion (both
      // "Piriton"), the mapping did no work and this is pure notation. Only an
      // asymmetric expansion — document says "Piriton", catalog says
      // "Chlorpheniramine" — asserts a clinical equivalence.
      const synonymDidTheWork =
        (rawExpanded.usedNameSynonym || itemExpanded.usedNameSynonym) &&
        rawExpanded.baseVerbatim !== itemExpanded.baseVerbatim;

      if (synonymDidTheWork) {
        score = Math.max(score, MATCH_THRESHOLDS.review + 0.05);
        vocabularyNote =
          `Matched by expanding an abbreviation or brand name ` +
          `("${raw.trim()}" reads as "${rawExpanded.canonical}") — confirm this is the same product`;
      } else {
        // Pure notation: "Tabs Piriton" vs "Piriton Tablets".
        score = Math.max(score, 0.95);
      }
    } else {
      const canonTokens = jaccard(tokenize(rawExpanded.canonical), tokenize(itemExpanded.canonical));
      const canonLev = similarityScore(
        rawExpanded.canonical,
        itemExpanded.canonical,
        MATCH_THRESHOLDS.candidateFloor,
      );
      score = Math.max(score, 0.6 * canonTokens + 0.4 * canonLev);
    }
  }

  // ---- Strength guard -------------------------------------------------
  // If both sides declare a strength and they disagree, this is a different
  // product regardless of how similar the words are. Clamp below the
  // auto-accept band so a human must decide.
  const rawStrengths = strengths(raw);
  const itemStrengths = index.strengthsById.get(item.id) ?? strengths(item.item_name ?? '');
  if (rawStrengths.size > 0 && itemStrengths.size > 0) {
    let shared = false;
    for (const s of rawStrengths) if (itemStrengths.has(s)) shared = true;
    if (!shared) {
      const describe = (set: Set<string>) =>
        [...set].map((s) => s.replace(':', '')).join(', ');
      return {
        score: Math.min(score, MATCH_THRESHOLDS.review - 0.01),
        reason,
        guardNote: `Strength differs: document says ${describe(rawStrengths)}, catalog says ${describe(itemStrengths)}`,
      };
    }
  }

  return { score: Math.min(1, score), reason, guardNote: vocabularyNote };
}

function tierFor(score: number): MatchTier {
  if (score >= 1) return 'exact';
  if (score >= MATCH_THRESHOLDS.autoAccept) return 'high';
  if (score >= MATCH_THRESHOLDS.review) return 'review';
  return 'none';
}

type MatchFields = Pick<
  MatchedRow,
  'matchTier' | 'matchedItem' | 'matchScore' | 'matchReason' | 'candidates' | 'decision' | 'guardNote'
>;

/**
 * Match one row against the catalog.
 *
 * Product codes are tried against the mapped code cell AND every other cell in
 * the row, because sheets routinely carry the code in a column nobody mapped.
 */
export function matchRow(row: RequisitionImportRow, index: CatalogIndex): MatchFields {
  const empty: MatchFields = {
    matchTier: 'none',
    matchedItem: null,
    matchScore: null,
    matchReason: null,
    candidates: [],
  };
  if (index.items.length === 0) return empty;

  // 1. Product code — exact identity, so it wins outright.
  const codeCandidates = [row.product_code, ...row.rawCells];
  for (const raw of codeCandidates) {
    const code = normaliseCode(raw);
    // Guard against 1-2 char cells and pure quantities matching a short code.
    if (code.length < 3) continue;
    const hit = index.byNormalisedCode.get(code);
    if (hit) {
      return {
        matchTier: 'exact',
        matchedItem: hit,
        matchScore: 1,
        matchReason: 'code',
        candidates: [{ item: hit, score: 1, reason: 'code' }],
        decision: 'auto',
      };
    }
  }

  const name = row.item_name?.trim();
  if (!name) return empty;

  // 2. Exact normalised name.
  const exact = index.byNormalisedName.get(normalizeName(name));
  if (exact) {
    return {
      matchTier: 'exact',
      matchedItem: exact,
      matchScore: 1,
      matchReason: 'exact',
      candidates: [{ item: exact, score: 1, reason: 'exact' }],
      decision: 'auto',
    };
  }

  // 3. Composite fuzzy. Recall via the cheap edit-distance pass, then re-score
  //    every survivor properly (token overlap + the strength guard).
  const shortlist = fuzzyMatchMultiple(
    name,
    index.items,
    12,
    MATCH_THRESHOLDS.candidateFloor,
    (item) => normalizeName(item.item_name ?? ''),
  );

  const rescored: (CatalogCandidate & { guardNote?: string })[] = shortlist.map(({ match }) => {
    const { score, reason, guardNote } = scoreCandidate(name, match, index);
    return { item: match, score, reason, guardNote };
  });

  // Token-only matches can be missed by the edit-distance shortlist (e.g. a
  // heavily reordered name), so top up from the full catalog when recall is thin.
  if (rescored.length < 3) {
    const seen = new Set(rescored.map((c) => c.item.id));
    for (const item of index.items) {
      if (seen.has(item.id)) continue;
      const { score, reason, guardNote } = scoreCandidate(name, item, index);
      if (score >= MATCH_THRESHOLDS.candidateFloor) rescored.push({ item, score, reason, guardNote });
    }
  }

  rescored.sort((a, b) => b.score - a.score);
  const candidates = rescored.slice(0, 5).map(({ item, score, reason }) => ({ item, score, reason }));
  const best = rescored[0];

  if (!best || best.score < MATCH_THRESHOLDS.review) {
    return { ...empty, candidates };
  }

  const tier = tierFor(best.score);
  return {
    matchTier: tier,
    matchedItem: best.item,
    matchScore: best.score,
    matchReason: best.reason,
    candidates,
    // Only exact/high are pre-accepted; review rows must be decided by a human.
    decision: tier === 'exact' || tier === 'high' ? 'auto' : undefined,
    guardNote: best.guardNote,
  };
}

/**
 * Match every row.
 *
 * `fullCatalogIndex` is optional: when a row finds nothing in the selected
 * program, we retry against the whole catalog so the UI can say "this item
 * belongs to a program you didn't select" instead of just "no match".
 */
export function matchRows(
  rows: RequisitionImportRow[],
  index: CatalogIndex,
  fullCatalogIndex?: CatalogIndex,
): MatchedRow[] {
  return rows.map((row) => {
    const fields = matchRow(row, index);

    if (fields.matchTier === 'none' && fullCatalogIndex && fullCatalogIndex !== index) {
      const wider = matchRow(row, fullCatalogIndex);
      if (wider.matchedItem) {
        return {
          ...row,
          ...fields,
          offProgramItem: wider.matchedItem,
          candidates: fields.candidates.length > 0 ? fields.candidates : wider.candidates,
        };
      }
    }

    return { ...row, ...fields };
  });
}

/**
 * Fold rows that resolve to the same item.
 *
 * A multipage requisition listing the same item on two pages means the sum, not
 * one of the two. Units are the hard constraint: rows whose units disagree are
 * never summed, because "20 packs" plus "30 boxes" has no meaningful total.
 */
export function dedupeMatchedRows(
  rows: MatchedRow[],
  strategy: DedupeStrategy = 'sum',
): MatchedRow[] {
  if (strategy === 'separate') return rows;

  const groups = new Map<string, MatchedRow[]>();
  const order: string[] = [];

  for (const row of rows) {
    // Skipped rows are excluded from the requisition, so never merge them.
    const key =
      row.decision === 'skipped'
        ? `skip:${row.uid}`
        : row.matchedItem
          ? `item:${row.matchedItem.id}`
          : `name:${normalizeName(row.item_name)}`;
    if (!groups.has(key)) {
      groups.set(key, []);
      order.push(key);
    }
    groups.get(key)!.push(row);
  }

  const out: MatchedRow[] = [];

  for (const key of order) {
    const group = groups.get(key)!;
    if (group.length === 1) {
      out.push(group[0]);
      continue;
    }

    const units = new Set(group.map((r) => (r.unit || 'units').trim().toLowerCase()));
    if (units.size > 1) {
      // Cannot combine — keep them separate and say why.
      const note = `Units differ (${[...units].join(' vs ')}) — kept separate`;
      for (const row of group) out.push({ ...row, guardNote: row.guardNote ?? note });
      continue;
    }

    const quantities = group.map((r) => r.quantity);
    const quantity = strategy === 'max' ? Math.max(...quantities) : quantities.reduce((a, b) => a + b, 0);
    const primary = group[0];

    out.push({
      ...primary,
      quantity,
      mergedFrom: group.slice(1).map((r) => r.uid),
      mergedSourceLabels: [...new Set(group.map((r) => r.sourceLabel))],
      mergedQuantities: quantities,
      // A merged row inherits the strongest decision in the group so a
      // confirmed duplicate doesn't re-open for review.
      decision: group.find((r) => r.decision === 'confirmed' || r.decision === 'overridden')?.decision
        ?? primary.decision,
    });
  }

  return out;
}

/** Rows still awaiting an explicit human decision — this gates Continue. */
export function undecidedRows(rows: MatchedRow[]): MatchedRow[] {
  return rows.filter((row) => row.decision === undefined);
}

/** Apply a user's chosen catalog item to a row. */
export function overrideRowMatch(row: MatchedRow, item: Item | null): MatchedRow {
  if (!item) {
    return { ...row, matchedItem: null, matchScore: null, matchTier: 'none', decision: 'skipped' };
  }
  return {
    ...row,
    matchedItem: item,
    matchScore: 1,
    matchReason: 'exact',
    matchTier: 'exact',
    decision: 'overridden',
    guardNote: undefined,
    offProgramItem: undefined,
  };
}
