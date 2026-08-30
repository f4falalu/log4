/**
 * DOCX extraction via mammoth.
 *
 * Requisition documents in Word are almost always real tables, so we convert to
 * HTML and read the <table> elements directly — that yields true cell grids.
 * The older approach (raw text + guess the delimiter) is kept only for
 * documents with no tables at all.
 */

import type { ExtractedGrid } from './types';
import { EXTRACT_LIMITS } from './types';

/** Cache the converted HTML per File so N tables don't re-convert N times. */
const htmlCache = new WeakMap<File, Promise<string>>();

async function getHtml(file: File): Promise<string> {
  let pending = htmlCache.get(file);
  if (!pending) {
    pending = (async () => {
      const mammoth = await import('mammoth');
      const result = await mammoth.convertToHtml({ arrayBuffer: await file.arrayBuffer() });
      return result.value;
    })();
    htmlCache.set(file, pending);
  }
  return pending;
}

export function releaseDocxCache(file: File): void {
  htmlCache.delete(file);
}

function parseTables(html: string): HTMLTableElement[] {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return Array.from(doc.querySelectorAll('table'));
}

/** How many tables the document contains (0 means "use the raw-text route"). */
export async function countDocxTables(file: File): Promise<number> {
  return parseTables(await getHtml(file)).length;
}

function tableToCells(table: HTMLTableElement): string[][] {
  const rows = Array.from(table.querySelectorAll('tr'));
  const cells: string[][] = [];

  for (const row of rows.slice(0, EXTRACT_LIMITS.maxRowsPerSection)) {
    const out: string[] = [];
    for (const cell of Array.from(row.querySelectorAll('th,td'))) {
      const text = (cell.textContent ?? '').replace(/\s+/g, ' ').trim();
      // Expand horizontal spans by repeating the value, so column indices stay
      // aligned with the other rows.
      const span = Number((cell as HTMLTableCellElement).colSpan) || 1;
      for (let i = 0; i < span; i++) out.push(text);
    }
    cells.push(out);
  }

  const width = cells.reduce((max, row) => Math.max(max, row.length), 0);
  return cells.map((row) => Array.from({ length: width }, (_, i) => row[i] ?? ''));
}

export async function extractDocxTableGrid(file: File, tableIndex: number): Promise<ExtractedGrid> {
  const tables = parseTables(await getHtml(file));
  const table = tables[tableIndex];
  if (!table) throw new Error(`Table ${tableIndex + 1} not found in "${file.name}".`);

  return {
    cells: tableToCells(table),
    headerRowIndex: -1,
    headerConfidence: 0,
    strategy: 'docx-table',
  };
}

/**
 * Fallback for table-free documents: raw text, with the delimiter sniffed from
 * the first non-empty line. Kept because some requisitions are typed as
 * pipe- or tab-separated paragraphs rather than as a Word table.
 */
export async function extractDocxTextGrid(file: File): Promise<ExtractedGrid> {
  const mammoth = await import('mammoth');
  const result = await mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() });

  const lines = result.value
    .split('\n')
    .map((l) => l.replace(/\s+$/, ''))
    .filter((l) => l.trim());

  if (lines.length === 0) {
    return { cells: [], headerRowIndex: -1, headerConfidence: 0, strategy: 'docx-delimited' };
  }

  const first = lines[0];
  const delimiter: RegExp = first.includes('|')
    ? /\s*\|\s*/
    : first.includes('\t')
      ? /\t+/
      : /\s{2,}/;

  const cells = lines
    .slice(0, EXTRACT_LIMITS.maxRowsPerSection)
    .map((line) => line.split(delimiter).map((v) => v.trim()).filter((v, i, arr) => !(v === '' && (i === 0 || i === arr.length - 1))));

  return { cells, headerRowIndex: -1, headerConfidence: 0, strategy: 'docx-delimited' };
}
