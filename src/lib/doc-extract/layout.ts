/**
 * Geometric table reconstruction, shared by the PDF text layer and OCR.
 *
 * The naive approach (join a page's text with spaces, re-split on runs of 2+
 * spaces) destroys row structure: it only works when column gutters happen to
 * survive as double spaces in the extracted stream. Since both pdfjs and
 * Tesseract give us coordinates, we can recover real rows and columns:
 *
 *   1. group runs into horizontal bands  -> rows
 *   2. find vertical gutters across ALL bands -> column boundaries
 *   3. assign each run to a column by its centre x
 *
 * Every tolerance is derived from the median glyph height rather than being a
 * fixed constant, so the same code works on a dense 8pt table and a large-print
 * scan without retuning.
 */

import type { PositionedRun } from './types';

export interface Band {
  /** Running mean of the y of the runs in this band. */
  yRef: number;
  runs: PositionedRun[];
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

/**
 * Group runs into horizontal bands (visual rows).
 *
 * Tolerance is 60% of the median glyph height, which keeps superscripts,
 * slightly rotated scans and mixed font sizes on the same line while still
 * separating adjacent table rows.
 */
export function groupRunsIntoBands(runs: PositionedRun[]): Band[] {
  if (runs.length === 0) return [];

  const sorted = [...runs].sort((a, b) => a.y - b.y || a.x - b.x);
  const medianH = median(sorted.map((r) => r.h));
  const yTol = Math.max(2, medianH * 0.6);

  const bands: Band[] = [];
  for (const run of sorted) {
    const last = bands[bands.length - 1];
    if (last && Math.abs(run.y - last.yRef) <= yTol) {
      last.runs.push(run);
      // Running mean keeps the band centred as it accumulates runs, so a long
      // row doesn't drift away from its first glyph.
      last.yRef = last.yRef + (run.y - last.yRef) / last.runs.length;
    } else {
      bands.push({ yRef: run.y, runs: [run] });
    }
  }
  return bands;
}

/**
 * Find column boundaries as x positions.
 *
 * Uses a global occupancy histogram across all bands rather than per-row gaps:
 * a boundary that is invisible on one row (because a cell is empty or merged)
 * is still recovered from the other rows. Returns sorted x positions.
 */
export function findGutters(bands: Band[]): number[] {
  const allRuns = bands.flatMap((b) => b.runs);
  if (allRuns.length === 0 || bands.length === 0) return [];

  const medianH = median(allRuns.map((r) => r.h));
  const binW = Math.max(1, medianH * 0.5);
  const minX = Math.min(...allRuns.map((r) => r.x));
  const maxX = Math.max(...allRuns.map((r) => r.endX));
  if (!(maxX > minX)) return [];

  const nBins = Math.max(1, Math.ceil((maxX - minX) / binW));

  // occupancy[bin] = how many bands have ink anywhere in this bin.
  const occupancy = new Array<number>(nBins).fill(0);
  for (const band of bands) {
    const seen = new Set<number>();
    for (const run of band.runs) {
      const from = Math.floor((run.x - minX) / binW);
      const to = Math.floor((run.endX - minX) / binW);
      for (let i = Math.max(0, from); i <= Math.min(nBins - 1, to); i++) seen.add(i);
    }
    for (const i of seen) occupancy[i] += 1;
  }

  // A bin is a gutter candidate when at least 85% of bands leave it blank.
  const maxOccupied = Math.max(1, Math.floor(bands.length * 0.15));
  const emptyRuns: { start: number; end: number }[] = [];
  let start = -1;
  for (let i = 0; i < nBins; i++) {
    const isEmpty = occupancy[i] <= maxOccupied;
    if (isEmpty && start === -1) start = i;
    if (!isEmpty && start !== -1) {
      emptyRuns.push({ start, end: i - 1 });
      start = -1;
    }
  }
  if (start !== -1) emptyRuns.push({ start, end: nBins - 1 });

  const minGutterBins = Math.max(1, Math.ceil((medianH * 0.8) / binW));

  return emptyRuns
    // Leading/trailing whitespace is a page margin, not a column boundary.
    .filter((g) => g.start > 0 && g.end < nBins - 1)
    .filter((g) => g.end - g.start + 1 >= minGutterBins)
    .map((g) => minX + ((g.start + g.end + 1) / 2) * binW)
    .sort((a, b) => a - b);
}

/** Bucket each band's runs into columns delimited by `bounds`. */
export function assignColumns(bands: Band[], bounds: number[]): string[][] {
  return bands.map((band) => {
    const cols: string[][] = Array.from({ length: bounds.length + 1 }, () => []);
    for (const run of [...band.runs].sort((a, b) => a.x - b.x)) {
      const centre = (run.x + run.endX) / 2;
      let col = bounds.findIndex((b) => centre < b);
      if (col === -1) col = bounds.length;
      cols[col].push(run.text);
    }
    return cols.map((c) => c.join(' ').replace(/\s+/g, ' ').trim());
  });
}

/**
 * Last-resort column split: collapse a band to text and split on runs of 2+
 * spaces. This is the old behaviour, kept deliberately as a fallback for
 * documents whose text layer is one run per line (so there are no intra-row
 * gaps for findGutters to work with).
 */
export function splitBandsByWhitespace(bands: Band[]): string[][] {
  return bands.map((band) =>
    band.runs
      .map((r) => r.text)
      .join(' ')
      .split(/\s{2,}/)
      .map((s) => s.trim())
      .filter(Boolean),
  );
}

/**
 * Header-row detection.
 *
 * `synonyms` is the flat set of known header words supplied by the domain layer
 * (see requisition-import/mapping.ts) — normalised to lowercase alphanumerics.
 *
 * Returns `index: -1` when no row scores well enough. That is a normal outcome
 * for PDFs and OCR output, not an error: callers then synthesise "Column A"
 * headers and treat every row as data.
 */
export function detectHeaderRow(
  cells: string[][],
  synonyms: ReadonlySet<string>,
): { index: number; confidence: number } {
  if (cells.length === 0) return { index: -1, confidence: 0 };

  const normalise = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  const isNumeric = (s: string) => s !== '' && !Number.isNaN(Number(s.replace(/[,\s]/g, '')));

  // Modal non-empty cell count across the grid: the body's typical width.
  const counts = cells.map((row) => row.filter((c) => c && c.trim()).length);
  const freq = new Map<number, number>();
  for (const c of counts) freq.set(c, (freq.get(c) ?? 0) + 1);
  let modalCount = 0;
  let modalFreq = -1;
  for (const [count, f] of freq) {
    if (f > modalFreq || (f === modalFreq && count > modalCount)) {
      modalCount = count;
      modalFreq = f;
    }
  }

  const limit = Math.min(10, cells.length);
  let bestIndex = -1;
  let bestScore = 0;
  let secondScore = 0;
  const seenSignatures = new Set<string>();

  for (let i = 0; i < limit; i++) {
    const row = cells[i] ?? [];
    const nonEmpty = row.filter((c) => c && c.trim());
    if (nonEmpty.length === 0) continue;

    let score = 0;
    if (nonEmpty.length >= modalCount && modalCount > 0) score += 3;

    let synonymHits = 0;
    for (const cell of nonEmpty) {
      if (synonyms.has(normalise(cell))) synonymHits += 1;
    }
    score += Math.min(8, synonymHits * 2);

    const allTextual = nonEmpty.every((c) => !isNumeric(c));
    const next = cells[i + 1] ?? [];
    const nextHasNumber = next.some((c) => isNumeric(c));
    if (allTextual && nextHasNumber) score += 2;

    // A single-cell row is a title/banner, not a header.
    if (nonEmpty.length === 1 && row.length > 1) score -= 3;

    for (const cell of nonEmpty) {
      if (isNumeric(cell)) score -= 1;
    }

    // A repeated header (continuation page) reinforces that this is a header.
    const signature = nonEmpty.map(normalise).join('|');
    if (seenSignatures.has(signature)) score += 1;
    seenSignatures.add(signature);

    if (score > bestScore) {
      secondScore = bestScore;
      bestScore = score;
      bestIndex = i;
    } else if (score > secondScore) {
      secondScore = score;
    }
  }

  // Below this the "header" is indistinguishable from a data row.
  if (bestScore < 4) return { index: -1, confidence: 0 };

  const confidence = Math.max(0, Math.min(1, (bestScore - secondScore) / Math.max(bestScore, 1)));
  return { index: bestIndex, confidence };
}

/** Spreadsheet-style column label for a zero-based index: 0 -> A, 26 -> AA. */
export function columnLabel(index: number): string {
  let label = '';
  let n = index;
  do {
    label = String.fromCharCode(65 + (n % 26)) + label;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return label;
}

/**
 * Turn a grid into `{ headers, dataRows }`.
 *
 * Blank header cells become "Column C" so a mapping select always has a label,
 * and rows are padded to the header width so index-based mapping is safe.
 */
export function deriveHeadersAndRows(
  cells: string[][],
  headerRowIndex: number,
): { headers: string[]; dataRows: string[][] } {
  if (cells.length === 0) return { headers: [], dataRows: [] };

  const width = cells.reduce((max, row) => Math.max(max, row.length), 0);
  const pad = (row: string[]) =>
    Array.from({ length: width }, (_, i) => (row[i] ?? '').trim());

  if (headerRowIndex < 0 || headerRowIndex >= cells.length) {
    return {
      headers: Array.from({ length: width }, (_, i) => `Column ${columnLabel(i)}`),
      dataRows: cells.map(pad).filter((row) => row.some(Boolean)),
    };
  }

  const rawHeader = pad(cells[headerRowIndex]);
  const headers = rawHeader.map((h, i) => (h ? h : `Column ${columnLabel(i)}`));
  const dataRows = cells
    .slice(headerRowIndex + 1)
    .map(pad)
    .filter((row) => row.some(Boolean));

  return { headers, dataRows };
}

/**
 * Drop rows that merely repeat a header (continuation pages in multi-page
 * documents re-print the header, and it would otherwise become a data row).
 */
export function dropRepeatedHeaderRows(dataRows: string[][], headers: string[]): string[][] {
  const normalise = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  const headerSignature = headers.map(normalise).filter(Boolean).join('|');
  if (!headerSignature) return dataRows;
  return dataRows.filter((row) => row.map(normalise).filter(Boolean).join('|') !== headerSignature);
}
