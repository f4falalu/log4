/**
 * CSV and XLSX extraction.
 *
 * papaparse and exceljs are loaded dynamically: exceljs alone is ~1 MB and no
 * route should carry it unless the user actually uploads a spreadsheet.
 */

import type { ExtractedGrid } from './types';
import { EXTRACT_LIMITS } from './types';
import { readLegacySheet, sniffSheetContainer } from './legacy-sheet';

/** Normalise an exceljs cell value to a display string. */
function cellToString(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === 'object') {
    const v = value as Record<string, unknown>;
    // Formula cells carry { formula, result }; hyperlinks carry { text, hyperlink };
    // rich text carries { richText: [{ text }] }.
    if ('result' in v) return cellToString(v.result);
    if ('text' in v) return cellToString(v.text);
    if ('richText' in v && Array.isArray(v.richText)) {
      return (v.richText as { text?: string }[]).map((r) => r.text ?? '').join('');
    }
    if ('error' in v) return '';
    return '';
  }
  return String(value).trim();
}

export async function extractCsvGrid(file: File): Promise<ExtractedGrid> {
  const Papa = (await import('papaparse')).default;

  const cells = await new Promise<string[][]>((resolve, reject) => {
    Papa.parse<string[]>(file, {
      header: false,
      skipEmptyLines: true,
      complete: (results) => resolve(results.data as string[][]),
      error: (err: Error) => reject(err),
    });
  });

  return {
    cells: cells
      .slice(0, EXTRACT_LIMITS.maxRowsPerSection + 50)
      .map((row) => row.map((c) => (c ?? '').toString().trim())),
    // Header detection happens in inspect/extract, which owns the synonym set.
    headerRowIndex: -1,
    headerConfidence: 0,
    strategy: 'sheet-rows',
  };
}

/**
 * Read one worksheet of an XLSX file into a cell grid.
 *
 * `includeEmpty: true` matters: eachRow skips blank rows by default, which
 * silently collapses the grid and makes header-row indices drift relative to
 * what the user sees in Excel.
 */
export async function extractXlsxSheetGrid(file: File, sheetIndex: number): Promise<ExtractedGrid> {
  // A `.xls` name may be a renamed .xlsx, an HTML table or delimited text. Sniff
  // the bytes rather than trusting the extension — see legacy-sheet.ts.
  const container = await sniffSheetContainer(file);
  if (container !== 'zip') {
    const tables = await readLegacySheet(file, container);
    const table = tables[sheetIndex];
    if (!table) {
      throw new Error(`Sheet ${sheetIndex + 1} not found in "${file.name}".`);
    }
    return {
      cells: table.cells,
      headerRowIndex: -1,
      headerConfidence: 0,
      strategy: 'sheet-rows',
    };
  }

  const ExcelJS = await import('exceljs');
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await file.arrayBuffer());

  const worksheet = workbook.worksheets[sheetIndex];
  if (!worksheet) {
    throw new Error(`Sheet ${sheetIndex + 1} not found in "${file.name}".`);
  }

  const cells: string[][] = [];

  worksheet.eachRow({ includeEmpty: true }, (row) => {
    if (cells.length >= EXTRACT_LIMITS.maxRowsPerSection) return;
    // row.values is 1-based with a leading hole at index 0.
    const values = (row.values as unknown[]) ?? [];
    cells.push(values.slice(1).map(cellToString));
  });

  // Trailing blank rows are noise; leading/interior ones are preserved so index
  // arithmetic still lines up with the spreadsheet.
  while (cells.length > 0 && cells[cells.length - 1].every((c) => !c)) cells.pop();

  return {
    cells,
    headerRowIndex: -1,
    headerConfidence: 0,
    strategy: 'sheet-rows',
  };
}

/** Enumerate worksheet names + row counts without reading every cell twice. */
export async function listXlsxSheets(
  file: File,
): Promise<{ index: number; name: string; rowCount: number; headers: string[] }[]> {
  const container = await sniffSheetContainer(file);
  if (container !== 'zip') {
    const tables = await readLegacySheet(file, container);
    return tables.map((table, index) => ({
      index,
      name: table.name,
      rowCount: Math.max(0, table.cells.length - 1),
      headers: table.cells[0] ?? [],
    }));
  }

  const ExcelJS = await import('exceljs');
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await file.arrayBuffer());

  return workbook.worksheets.map((ws, index) => {
    const headers: string[] = [];
    const firstRow = ws.getRow(1);
    const values = (firstRow?.values as unknown[]) ?? [];
    for (let i = 1; i < values.length; i++) headers.push(cellToString(values[i]));

    return {
      index,
      name: ws.name || `Sheet ${index + 1}`,
      // actualRowCount excludes trailing blanks; subtract the presumed header.
      rowCount: Math.max(0, (ws.actualRowCount ?? ws.rowCount ?? 0) - 1),
      headers,
    };
  });
}

/** Cheap CSV preview for the sources tree: headers + an approximate row count. */
export async function previewCsv(file: File): Promise<{ rowCount: number; headers: string[] }> {
  const Papa = (await import('papaparse')).default;

  return new Promise((resolve, reject) => {
    let rowCount = 0;
    let headers: string[] = [];
    Papa.parse<string[]>(file, {
      header: false,
      skipEmptyLines: true,
      step: (results) => {
        const row = results.data as unknown as string[];
        if (rowCount === 0) headers = row.map((c) => (c ?? '').toString().trim());
        rowCount += 1;
      },
      complete: () => resolve({ rowCount: Math.max(0, rowCount - 1), headers }),
      error: (err: Error) => reject(err),
    });
  });
}
