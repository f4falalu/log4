/**
 * Section extraction dispatch.
 *
 * Turns one selected ImportSection into `{ grid, headers, dataRows }`, choosing
 * the right per-format reader and reporting progress as it goes. Returns a
 * partial patch rather than mutating, so the caller owns all state.
 */

import type { CancelSignal, ExtractedGrid, ImportDoc, ImportSection } from './types';
import { extractCsvGrid, extractXlsxSheetGrid } from './sheet';
import { extractPdfPageGrid, renderPdfPageToFile } from './pdf';
import { extractDocxTableGrid, extractDocxTextGrid } from './docx';
import { extractImageGrid } from './image';
import { deriveHeadersAndRows, dropRepeatedHeaderRows, detectHeaderRow } from './layout';
import { expandListGrid, isDegenerateGrid } from './lines';

export type SectionPatch = Partial<ImportSection>;

/**
 * Finish a raw grid into a section patch: detect the header row (unless the
 * user overrode it), derive headers/rows, and decide ready vs empty.
 */
export function finishGrid(
  grid: ExtractedGrid,
  synonyms: ReadonlySet<string>,
  headerRowOverride?: number,
): SectionPatch {
  if (grid.cells.length === 0) {
    return {
      status: 'empty',
      progress: 100,
      grid,
      headers: [],
      dataRows: [],
    };
  }

  let working = grid;

  const detected =
    headerRowOverride !== undefined
      ? { index: headerRowOverride, confidence: 1 }
      : detectHeaderRow(grid.cells, synonyms);

  // No header row *and* no columns: the source is a written list, not a table.
  // Re-read it line by line so the quantity stops being glued to the item name.
  //
  // Both conditions matter. Requiring index === -1 is what keeps a real two
  // column sheet (Item | Qty) out of here — its header row is found, so its
  // cell boundaries are trusted and never re-derived from text. An override is
  // likewise respected untouched, since its index refers to the original grid.
  if (headerRowOverride === undefined && detected.index === -1 && isDegenerateGrid(grid.cells)) {
    const asList = expandListGrid(grid.cells);
    if (asList) working = asList;
  }

  const resolved: ExtractedGrid =
    working === grid
      ? { ...grid, headerRowIndex: detected.index, headerConfidence: detected.confidence }
      : working;

  const { headers, dataRows } = deriveHeadersAndRows(resolved.cells, resolved.headerRowIndex);
  const cleaned = dropRepeatedHeaderRows(dataRows, headers);

  return {
    status: cleaned.length > 0 ? 'ready' : 'empty',
    progress: 100,
    grid: resolved,
    headers,
    dataRows: cleaned,
  };
}

/**
 * Extract one section.
 *
 * `via` forces an alternative route for a section that came back empty:
 * 'ocr' rasterises a PDF page and OCRs it. (The 'ai' route is handled by the
 * caller, since it needs a network call and the catalog.)
 */
export async function extractSection(
  doc: ImportDoc,
  section: ImportSection,
  synonyms: ReadonlySet<string>,
  onProgress: (patch: SectionPatch) => void,
  signal?: CancelSignal,
  via?: 'ocr',
): Promise<SectionPatch> {
  onProgress({ status: 'extracting', progress: 5, statusText: 'Reading…' });

  try {
    if (signal?.cancelled) return { status: 'pending', progress: 0, statusText: undefined };

    let grid: ExtractedGrid;

    if (via === 'ocr') {
      // A scanned PDF page: rasterise then OCR it.
      onProgress({ progress: 10, statusText: 'Rendering page…' });
      const image =
        doc.format === 'pdf'
          ? await renderPdfPageToFile(doc.file, section.ordinal + 1)
          : doc.file;
      onProgress({ progress: 25, statusText: 'Reading text (OCR)…' });
      grid = await extractImageGrid(image, (pct) =>
        onProgress({ progress: 25 + Math.round(pct * 0.7), statusText: `Reading text (OCR) ${pct}%` }),
      );
    } else {
      switch (section.kind) {
        case 'sheet':
          onProgress({ progress: 20, statusText: 'Parsing rows…' });
          grid =
            doc.format === 'csv'
              ? await extractCsvGrid(doc.file)
              : await extractXlsxSheetGrid(doc.file, section.ordinal);
          break;

        case 'pdf':
          onProgress({ progress: 20, statusText: 'Reading page text…' });
          grid = await extractPdfPageGrid(doc.file, section.ordinal + 1);
          break;

        case 'docx':
          onProgress({ progress: 20, statusText: 'Reading document…' });
          grid =
            section.label.startsWith('Table ')
              ? await extractDocxTableGrid(doc.file, section.ordinal)
              : await extractDocxTextGrid(doc.file);
          break;

        case 'image':
          onProgress({ progress: 10, statusText: 'Reading text (OCR)…' });
          grid = await extractImageGrid(doc.file, (pct) =>
            onProgress({ progress: 10 + Math.round(pct * 0.85), statusText: `Reading text (OCR) ${pct}%` }),
          );
          break;

        case 'ai':
          // AI sections are populated by the caller from the edge function.
          return { status: section.aiRows?.length ? 'ready' : 'empty', progress: 100 };
      }
    }

    if (signal?.cancelled) return { status: 'pending', progress: 0, statusText: undefined };

    const patch = finishGrid(grid, synonyms, section.headerRowOverride);

    if (patch.status === 'empty') {
      const isScan = section.kind === 'pdf' && grid.cells.length === 0;
      return {
        ...patch,
        statusText: undefined,
        error: isScan
          ? 'No text layer — this page is a scan. Run OCR or extract with AI.'
          : 'No data rows found in this section.',
      };
    }

    return { ...patch, statusText: undefined, error: undefined };
  } catch (err) {
    return {
      status: 'error',
      progress: 100,
      statusText: undefined,
      error: err instanceof Error ? err.message : 'Extraction failed.',
    };
  }
}
