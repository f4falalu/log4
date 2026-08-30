/**
 * Scoring for the OCR/VLM bake-off.
 *
 * Separated from the runner so it can be unit-tested without network access or
 * credentials — the runner is inherently untestable, this is not.
 *
 * ## What is being measured, and why these four numbers
 *
 * The obvious metric — character accuracy against a transcription — is the wrong
 * one here. Nobody consumes the transcription; the system consumes *line items*,
 * each of which becomes stock that gets shipped. So:
 *
 *   itemRecall        did it find the products that are on the page
 *   quantityAccuracy  of those, did it get the number right
 *   hallucinationRate did it invent products that are not on the page
 *   offListRecall     did it read the parts of the page outside the main table
 *
 * quantityAccuracy is the one to watch. A misread name lands in front of a human
 * via catalog matching and gets corrected; a misread quantity looks perfectly
 * plausible and ships the wrong amount of medicine.
 *
 * offListRecall exists because of a specific observed failure: on a DRF note with
 * three items written up the right-hand margin, a model claimed in its own
 * commentary to have segmented that column and then returned none of them. Any
 * model that only reads the obvious table is not usable on these documents.
 *
 * Name comparison reuses `matchVariants` from the production vocabulary layer,
 * so "Tabs pcm" counts as finding "Paracetamol tablets" — exactly as it would in
 * the real import. Scoring the bake-off differently from production would make
 * the numbers meaningless.
 */

import { matchVariants } from '../../src/lib/requisition-import/vocabulary';
import { similarityScore } from '../../src/lib/fuzzy-match';

/** One line item, either expected or returned. */
export interface BenchItem {
  name: string;
  quantity: number | null;
  unit?: string | null;
  /**
   * True when this item sits outside the document's main table — a margin note,
   * a right-hand column, an addition below the signature block.
   */
  offList?: boolean;
}

export interface BenchExpectation {
  /** Folder name, used as the document's label in the report. */
  id: string;
  /** What the page actually says, transcribed by a human. */
  items: BenchItem[];
}

export interface DocumentScore {
  documentId: string;
  expectedCount: number;
  returnedCount: number;
  /** 0..1 — share of expected items the model found. */
  itemRecall: number;
  /** 0..1 — of matched items, share whose quantity was exactly right. */
  quantityAccuracy: number;
  /** 0..1 — share of returned items matching nothing expected. */
  hallucinationRate: number;
  /** 0..1 — share of off-list expected items found, or null when none exist. */
  offListRecall: number | null;
  /** Expected items nothing was matched to, for eyeballing failure patterns. */
  missed: string[];
  /** Matched items whose quantity was wrong: `name: got N, want M`. */
  wrongQuantities: string[];
}

/**
 * Similarity at which two names are the same product.
 *
 * Deliberately below the production auto-accept bar. This measures whether the
 * model *read the line*, not whether it can be imported unattended — those are
 * different questions and conflating them would understate every model.
 */
const NAME_MATCH_THRESHOLD = 0.62;

/**
 * Best similarity between two item names, across both vocabulary expansions.
 *
 * Every variant of each side is compared, so an expansion on either side can
 * carry the match: the document may abbreviate where ground truth spells out, or
 * the reverse.
 */
export function nameSimilarity(a: string, b: string): number {
  const left = matchVariants(a);
  const right = matchVariants(b);
  if (left.length === 0 || right.length === 0) return 0;

  let best = 0;
  for (const l of left) {
    for (const r of right) {
      const score = similarityScore(l, r);
      if (score > best) best = score;
    }
  }
  return best;
}

/**
 * Score one document.
 *
 * Matching is greedy best-first rather than positional: models reorder rows,
 * merge them, and skip them, so comparing index by index would measure ordering
 * rather than reading. Each returned item is consumed at most once, so a model
 * cannot inflate recall by repeating one lucky row.
 */
export function scoreDocument(
  expectation: BenchExpectation,
  returned: BenchItem[],
): DocumentScore {
  const unclaimed = returned.map((item, index) => ({ item, index }));
  const claimed = new Set<number>();

  let matched = 0;
  let quantityRight = 0;
  let offListExpected = 0;
  let offListFound = 0;
  const missed: string[] = [];
  const wrongQuantities: string[] = [];

  for (const expected of expectation.items) {
    if (expected.offList) offListExpected += 1;

    let bestScore = 0;
    let bestIndex = -1;
    for (const candidate of unclaimed) {
      if (claimed.has(candidate.index)) continue;
      const score = nameSimilarity(expected.name, candidate.item.name);
      if (score > bestScore) {
        bestScore = score;
        bestIndex = candidate.index;
      }
    }

    if (bestScore < NAME_MATCH_THRESHOLD || bestIndex === -1) {
      missed.push(expected.name);
      continue;
    }

    claimed.add(bestIndex);
    matched += 1;
    if (expected.offList) offListFound += 1;

    const got = returned[bestIndex].quantity;
    if (got === expected.quantity) {
      quantityRight += 1;
    } else {
      wrongQuantities.push(`${expected.name}: got ${got ?? 'none'}, want ${expected.quantity ?? 'none'}`);
    }
  }

  const expectedCount = expectation.items.length;
  const returnedCount = returned.length;

  return {
    documentId: expectation.id,
    expectedCount,
    returnedCount,
    itemRecall: expectedCount === 0 ? 0 : matched / expectedCount,
    // Of what it found — not of everything expected. Keeping these independent
    // means a model that returns three perfect rows is not flattered on recall
    // nor punished on accuracy.
    quantityAccuracy: matched === 0 ? 0 : quantityRight / matched,
    hallucinationRate: returnedCount === 0 ? 0 : (returnedCount - matched) / returnedCount,
    offListRecall: offListExpected === 0 ? null : offListFound / offListExpected,
    missed,
    wrongQuantities,
  };
}

export interface ModelRun {
  model: string;
  provider: string;
  scores: DocumentScore[];
  /** Wall-clock milliseconds per document. */
  latencyMs: number[];
  /** Documents that threw, by id and message. */
  failures: { documentId: string; message: string }[];
}

/** Unweighted mean, so no single document dominates. */
function mean(values: number[]): number {
  const usable = values.filter((v) => Number.isFinite(v));
  return usable.length === 0 ? 0 : usable.reduce((a, b) => a + b, 0) / usable.length;
}

export function summarise(run: ModelRun) {
  const offList = run.scores
    .map((s) => s.offListRecall)
    .filter((v): v is number => v !== null);

  return {
    model: run.model,
    provider: run.provider,
    documents: run.scores.length,
    itemRecall: mean(run.scores.map((s) => s.itemRecall)),
    quantityAccuracy: mean(run.scores.map((s) => s.quantityAccuracy)),
    hallucinationRate: mean(run.scores.map((s) => s.hallucinationRate)),
    offListRecall: offList.length === 0 ? null : mean(offList),
    medianLatencyMs: median(run.latencyMs),
    failures: run.failures.length,
  };
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

/** Fixed-width table, so runs can be pasted into a commit message or an issue. */
export function formatReport(runs: ModelRun[]): string {
  const rows = runs.map(summarise);
  const pct = (v: number | null) => (v === null ? '   —' : `${Math.round(v * 100)}%`.padStart(4));

  const header =
    'model'.padEnd(38) +
    'recall  qty   halluc  offlist  p50ms  fail';
  const lines = rows
    .sort((a, b) => b.quantityAccuracy - a.quantityAccuracy)
    .map(
      (r) =>
        r.model.slice(0, 37).padEnd(38) +
        `${pct(r.itemRecall)}   ` +
        `${pct(r.quantityAccuracy)}  ` +
        `${pct(r.hallucinationRate)}    ` +
        `${pct(r.offListRecall)}   ` +
        `${String(Math.round(r.medianLatencyMs)).padStart(5)}  ` +
        `${String(r.failures).padStart(4)}`,
    );

  return [header, '-'.repeat(header.length), ...lines].join('\n');
}
