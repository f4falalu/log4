/**
 * Free-form line-item parsing, for documents that have no columns at all.
 *
 * layout.ts recovers columns geometrically, which works whenever the source
 * really is a table. A great deal of what field staff actually upload is not a
 * table: it is a numbered list written down the page, e.g.
 *
 *   1) ORS 100
 *   4, Caps Amoxil 500mg 4 or 5 packet
 *   17 Syringe 5cc (2)
 *
 * There are no gutters in that, so findGutters() finds nothing and
 * splitBandsByWhitespace() collapses each line into a single cell. The whole
 * line then lands in the item-name column and every row fails quantity
 * validation — which is exactly the "it parses but every row is invalid"
 * failure mode.
 *
 * This module recovers `ordinal | name | quantity | unit | note` from such a
 * line. It runs only when the grid is degenerate (see isDegenerateGrid), so a
 * genuine table is never re-interpreted.
 *
 * The hard part is not the ordinal, it is telling a *quantity* from a
 * *strength* that happens to be a trailing number: in "Tabs Ciproxin 500mg"
 * the 500 belongs to the drug name, while in "envelop 10" the 10 is how many
 * were asked for. STRENGTH_SUFFIX is what separates the two.
 */

import type { ExtractedGrid } from './types';
import { EXTRACT_LIMITS } from './types';

/**
 * Pack/dispensing units seen on requisition notes. A trailing number followed
 * by one of these is unambiguously a quantity, so the unit both survives into
 * its own column and confirms the number in front of it.
 */
const PACK_UNITS = [
  'packet', 'packets', 'pkt', 'pkts', 'pack', 'packs',
  'tin', 'tins', 'bottle', 'bottles', 'btl',
  'carton', 'cartons', 'ctn', 'box', 'boxes', 'bag', 'bags',
  'vial', 'vials', 'amp', 'amps', 'ampoule', 'ampoules',
  'sachet', 'sachets', 'roll', 'rolls', 'tube', 'tubes',
  'pair', 'pairs', 'piece', 'pieces', 'pcs', 'pc',
  'strip', 'strips', 'card', 'cards', 'dozen', 'doz',
  'unit', 'units', 'bundle', 'bundles', 'set', 'sets',
] as const;

const PACK_UNIT_SET: ReadonlySet<string> = new Set<string>(PACK_UNITS);

/**
 * Measurement suffixes that make a preceding number part of the product name
 * rather than a quantity: 500mg, 5cc, 100ml, 1g, 400iu, 5%.
 */
const STRENGTH_SUFFIX = /^(?:mg|mcg|ug|g|kg|ml|l|cl|cc|iu|u|%|mm|cm|gauge)$/i;

/** A bare integer, optionally bracketed: 20, (20), [20]. */
const BARE_INT = /^[([]?(\d{1,6})[)\]]?$/;

/** Leading ordinal: "1", "1)", "1.", "(1)", "21,", "3;" — separator required. */
const LEADING_ORDINAL = /^[([]?(\d{1,3})[)\].,;:-]?\s+/;

/** Two consecutive letters — our test for "this contains a real word". */
const HAS_WORD = /[A-Za-z]{2}/;

export interface ParsedListLine {
  /** The list number written on the page, when there was one. */
  ordinal: number | null;
  name: string;
  quantity: number | null;
  unit: string | null;
  /**
   * Something recognised but deliberately not folded into the fields above —
   * most often the upper end of an "or" range. Surfaced so the operator can
   * see the ambiguity instead of trusting a silent choice.
   */
  note: string | null;
}

/** True when the token after a number turns it into a strength ("500", "mg"). */
function isStrengthSuffix(next: string | undefined): boolean {
  return next !== undefined && STRENGTH_SUFFIX.test(next.replace(/[).,;:]+$/, ''));
}

/** True for a single token that is itself a strength: "500mg", "5cc", "5%". */
function isGluedStrength(token: string): boolean {
  const m = token.match(/^\d+(?:\.\d+)?([a-z%]+)$/i);
  return m !== null && STRENGTH_SUFFIX.test(m[1]);
}

/**
 * Parse one free-form list line.
 *
 * Returns null when there is no recoverable name — a page banner, a stray OCR
 * artefact, a bare number.
 */
export function parseListLine(raw: string): ParsedListLine | null {
  const line = raw.replace(/\s+/g, ' ').trim();
  if (!line) return null;

  // ---- leading ordinal ---------------------------------------------------
  let ordinal: number | null = null;
  let rest = line;
  const ordMatch = line.match(LEADING_ORDINAL);
  if (ordMatch) {
    const candidate = line.slice(ordMatch[0].length).trim();
    // Only an ordinal if what follows still looks like a name.
    if (HAS_WORD.test(candidate)) {
      ordinal = Number(ordMatch[1]);
      rest = candidate;
    }
  }

  if (!HAS_WORD.test(rest)) return null;

  // ---- trailing quantity -------------------------------------------------
  const tokens = rest.split(' ').filter(Boolean);
  let quantity: number | null = null;
  let unit: string | null = null;
  let note: string | null = null;
  let nameEnd = tokens.length;

  // A trailing pack unit comes first: "... 10 packet", "... (1) pack".
  let cursor = tokens.length - 1;
  const lastToken = tokens[cursor]?.toLowerCase().replace(/[).,;:]+$/, '') ?? '';
  const hasTrailingUnit = PACK_UNIT_SET.has(lastToken);
  if (hasTrailingUnit) {
    unit = lastToken;
    cursor -= 1;
  }

  // Then the count itself.
  const countTok = tokens[cursor];
  const countMatch = countTok ? countTok.match(BARE_INT) : null;
  if (
    countTok &&
    countMatch &&
    !isGluedStrength(countTok) &&
    !isStrengthSuffix(tokens[cursor + 1])
  ) {
    quantity = Number(countMatch[1]);
    nameEnd = cursor;

    // "4 or 5 packet" — the writer gave a range. Take the lower bound and keep
    // the upper one visible rather than silently picking for them.
    const connector = tokens[cursor - 1]?.toLowerCase();
    const altTok = tokens[cursor - 2];
    if ((connector === 'or' || connector === 'to' || connector === '-') && altTok) {
      const altMatch = altTok.match(BARE_INT);
      if (altMatch && !isGluedStrength(altTok)) {
        const alt = Number(altMatch[1]);
        const low = Math.min(alt, quantity);
        const high = Math.max(alt, quantity);
        quantity = low;
        note = `written as "${low} or ${high}"`;
        nameEnd = cursor - 2;
      }
    }
  } else if (hasTrailingUnit) {
    // A unit with no number in front of it belongs to the name after all
    // ("Surgical glove pack") — give it back.
    unit = null;
  }

  const name = tokens
    .slice(0, nameEnd)
    .join(' ')
    .replace(/[\s,;:.([-]+$/, '')
    .trim();

  if (!name || !HAS_WORD.test(name)) return null;

  return { ordinal, name, quantity, unit, note };
}

/**
 * Whether a grid has effectively no columns and so should be re-read as lines.
 *
 * Fewer than 40% of non-empty rows reaching three cells means the geometric
 * pass found nothing to split on.
 */
export function isDegenerateGrid(cells: string[][]): boolean {
  const widths = cells
    .map((row) => row.filter((c) => c && c.trim()).length)
    .filter((n) => n > 0);
  if (widths.length === 0) return false;

  const wide = widths.filter((n) => n >= 3).length;
  return wide / widths.length < 0.4;
}

export const LIST_GRID_HEADERS = ['#', 'Item', 'Quantity', 'Unit', 'Note'];

/**
 * Re-read a degenerate grid as a list of free-form lines.
 *
 * Returns null when too few lines yield a name plus either an ordinal or a
 * count — a page of prose should stay prose rather than become a table of
 * garbage, and the caller then keeps the original grid.
 */
export function expandListGrid(cells: string[][]): ExtractedGrid | null {
  const lines = cells
    .map((row) => row.filter((c) => c && c.trim()).join(' ').trim())
    .filter(Boolean)
    .slice(0, EXTRACT_LIMITS.maxRowsPerSection);

  if (lines.length === 0) return null;

  const parsed = lines.map(parseListLine);
  const named = parsed.filter((p): p is ParsedListLine => p !== null);
  if (named.length < 2) return null;

  // Two independent signals that this is a list: the writer numbered it, and/or
  // most lines end in a count. Either alone is enough.
  const ordinalRatio = named.filter((p) => p.ordinal !== null).length / lines.length;
  const quantityRatio = named.filter((p) => p.quantity !== null).length / lines.length;
  if (ordinalRatio < 0.5 && quantityRatio < 0.5) return null;

  const rows: string[][] = [[...LIST_GRID_HEADERS]];
  for (const p of named) {
    rows.push([
      p.ordinal === null ? '' : String(p.ordinal),
      p.name,
      p.quantity === null ? '' : String(p.quantity),
      p.unit ?? '',
      p.note ?? '',
    ]);
  }

  return {
    cells: rows,
    headerRowIndex: 0,
    headerConfidence: Math.max(ordinalRatio, quantityRatio),
    strategy: 'list-lines',
  };
}
