/**
 * Legacy `.xls` handling.
 *
 * `.xls` is not one format. In practice uploads with that extension are almost
 * always one of four things, and only the first is genuinely unreadable in a
 * browser:
 *
 *   OLE2 / BIFF   a real Excel 97-2003 binary workbook. No browser-safe reader.
 *   ZIP           an .xlsx that was renamed, or saved by a tool that got the
 *                 extension wrong. Reads perfectly once you stop trusting the
 *                 name.
 *   HTML          an "Excel export" from a web system (DHIS2, HMIS portals,
 *                 many report builders) — an HTML <table> with an .xls name.
 *                 Excel opens it, so users reasonably believe it is a workbook.
 *   delimited     CSV or tab-separated text with an .xls name.
 *
 * Sniffing the leading bytes is what separates them. Rejecting all four on the
 * extension alone — which is what "re-save it as .xlsx" did — turns three
 * readable files into a dead end.
 */

import { EXTRACT_LIMITS } from './types';

export type SheetContainer = 'zip' | 'ole2' | 'html' | 'text';

const OLE2_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const ZIP_MAGIC = [0x50, 0x4b];

/** Message for the one case that really cannot be read client-side. */
export const OLE2_REJECTION =
  'this is a true Excel 97-2003 binary workbook, which cannot be read in the browser. ' +
  'Open it in Excel and use File > Save As > Excel Workbook (.xlsx), or export it as CSV.';

function startsWith(bytes: Uint8Array, magic: number[]): boolean {
  if (bytes.length < magic.length) return false;
  return magic.every((b, i) => bytes[i] === b);
}

/**
 * Decide what a file actually contains, from its first bytes rather than its
 * name. Only the head is read, so this stays cheap on a large upload.
 */
export async function sniffSheetContainer(file: File): Promise<SheetContainer> {
  const head = new Uint8Array(await file.slice(0, 1024).arrayBuffer());

  if (startsWith(head, OLE2_MAGIC)) return 'ole2';
  if (startsWith(head, ZIP_MAGIC)) return 'zip';

  // Skip a UTF-8 BOM and any leading whitespace before looking for markup.
  let i = startsWith(head, [0xef, 0xbb, 0xbf]) ? 3 : 0;
  while (i < head.length && (head[i] === 0x20 || head[i] === 0x09 || head[i] === 0x0a || head[i] === 0x0d)) {
    i += 1;
  }

  const text = new TextDecoder('utf-8', { fatal: false }).decode(head.subarray(i, i + 512));
  if (/^<(?:!doctype|html|meta|table|\?xml)/i.test(text) || /<table[\s>]/i.test(text)) {
    return 'html';
  }

  return 'text';
}

interface LegacyTable {
  name: string;
  cells: string[][];
}

/**
 * Parse the HTML-table flavour of `.xls`.
 *
 * Each <table> becomes its own sheet, which mirrors how the workbook readers
 * present a multi-sheet file. colspan is expanded by repeating the value so
 * column indices still line up with what the user sees; rowspan is not tracked,
 * because these exports use it for title banners rather than for data.
 */
function parseHtmlTables(html: string): LegacyTable[] {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const tables = Array.from(doc.querySelectorAll('table'));

  return tables.map((table, tableIndex) => {
    const cells: string[][] = [];

    for (const tr of Array.from(table.querySelectorAll('tr'))) {
      if (cells.length >= EXTRACT_LIMITS.maxRowsPerSection) break;

      const row: string[] = [];
      for (const cell of Array.from(tr.querySelectorAll('td, th'))) {
        const text = (cell.textContent ?? '').replace(/\s+/g, ' ').trim();
        const span = Math.min(32, Math.max(1, Number(cell.getAttribute('colspan')) || 1));
        for (let s = 0; s < span; s++) row.push(s === 0 ? text : '');
      }

      if (row.some(Boolean)) cells.push(row);
    }

    // Prefer a caption for the sheet name — these exports usually title the
    // report there, which is more useful than "Table 1".
    const caption = table.querySelector('caption')?.textContent?.replace(/\s+/g, ' ').trim();
    return { name: caption || `Table ${tableIndex + 1}`, cells };
  }).filter((t) => t.cells.length > 0);
}

/** Parse the delimited-text flavour of `.xls`. */
async function parseDelimitedText(file: File): Promise<LegacyTable[]> {
  const Papa = (await import('papaparse')).default;
  const text = await file.text();

  const result = Papa.parse<string[]>(text, {
    header: false,
    skipEmptyLines: true,
    // Let papaparse sniff the delimiter: these files are as often tab or
    // semicolon separated as comma separated.
  });

  const cells = (result.data as string[][])
    .slice(0, EXTRACT_LIMITS.maxRowsPerSection)
    .map((row) => row.map((c) => (c ?? '').toString().trim()))
    .filter((row) => row.some(Boolean));

  return cells.length > 0 ? [{ name: file.name, cells }] : [];
}

/**
 * Read a non-XLSX `.xls` into one table per sheet.
 *
 * Throws for the OLE2 case only. `container` is passed in so the caller can
 * sniff once and reuse the answer across listing and extraction.
 */
export async function readLegacySheet(
  file: File,
  container: SheetContainer,
): Promise<LegacyTable[]> {
  if (container === 'ole2') {
    throw new Error(`"${file.name}": ${OLE2_REJECTION}`);
  }

  const tables = container === 'html'
    ? parseHtmlTables(await file.text())
    : await parseDelimitedText(file);

  if (tables.length === 0) {
    throw new Error(`"${file.name}" contained no readable rows.`);
  }

  return tables;
}
