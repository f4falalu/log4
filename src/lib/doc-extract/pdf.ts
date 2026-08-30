/**
 * PDF extraction via the pdfjs text layer, with geometric row/column recovery.
 *
 * This module is the ONLY dynamic importer of pdfjs-dist, and it configures the
 * worker exactly once. (Note src/pages/storefront/items/components/UploadItemsDialog.tsx
 * still uses a static `?url` worker import; GlobalWorkerOptions is global and
 * last-writer-wins, but both resolve equivalent worker builds. Migrating that
 * file onto this module is a recorded follow-up.)
 */

import type { ExtractedGrid, PositionedRun, CancelSignal } from './types';
import { EXTRACT_LIMITS } from './types';
import { groupRunsIntoBands, findGutters, assignColumns, splitBandsByWhitespace } from './layout';

let pdfWorkerConfigured = false;

async function getPdfjs() {
  const pdfjsLib = await import('pdfjs-dist');
  if (!pdfWorkerConfigured) {
    // The MINIFIED worker, matching UploadItemsDialog and FileUploadColumn.
    // GlobalWorkerOptions.workerSrc is global and last-writer-wins, so every
    // pdfjs entry point in the app must resolve the same asset — otherwise the
    // bundle ships two ~1-2MB worker builds and which one runs depends on load
    // order.
    pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
      'pdfjs-dist/build/pdf.worker.min.mjs',
      import.meta.url,
    ).toString();
    pdfWorkerConfigured = true;
  }
  return pdfjsLib;
}

async function loadDocument(file: File) {
  const pdfjsLib = await getPdfjs();
  const data = new Uint8Array(await file.arrayBuffer());
  return pdfjsLib.getDocument({ data }).promise;
}

/** Number of pages, for section enumeration. */
export async function countPdfPages(file: File): Promise<number> {
  const pdf = await loadDocument(file);
  try {
    return pdf.numPages;
  } finally {
    void pdf.destroy();
  }
}

/**
 * Extract one page as a cell grid.
 *
 * Returns an empty `cells` array when the page has no text layer at all — the
 * signature of a scanned page, which the caller surfaces with "Run OCR" and
 * "Extract with AI" actions rather than treating as a hard failure.
 */
export async function extractPdfPageGrid(file: File, pageNumber: number): Promise<ExtractedGrid> {
  const pdf = await loadDocument(file);
  try {
    return await extractGridFromLoadedPage(pdf, pageNumber);
  } finally {
    void pdf.destroy();
  }
}

/** Extract several pages in one document open — much faster than page-at-a-time. */
export async function extractPdfPageGrids(
  file: File,
  pageNumbers: number[],
  onPage?: (pageNumber: number, grid: ExtractedGrid) => void,
  signal?: CancelSignal,
): Promise<Map<number, ExtractedGrid>> {
  const pdf = await loadDocument(file);
  const out = new Map<number, ExtractedGrid>();
  try {
    for (const pageNumber of pageNumbers) {
      if (signal?.cancelled) break;
      const grid = await extractGridFromLoadedPage(pdf, pageNumber);
      out.set(pageNumber, grid);
      onPage?.(pageNumber, grid);
    }
    return out;
  } finally {
    void pdf.destroy();
  }
}

type PdfDocument = Awaited<ReturnType<typeof loadDocument>>;

async function extractGridFromLoadedPage(
  pdf: PdfDocument,
  pageNumber: number,
): Promise<ExtractedGrid> {
  const page = await pdf.getPage(pageNumber);
  const viewport = page.getViewport({ scale: 1 });
  const textContent = await page.getTextContent();

  const runs: PositionedRun[] = [];
  for (const item of textContent.items as unknown[]) {
    const it = item as { str?: string; transform?: number[]; width?: number; height?: number };
    if (!it.str || !it.str.trim()) continue;
    const t = it.transform;
    if (!t || t.length < 6) continue;

    // The transform's scale components give the true rendered glyph height,
    // which is what every tolerance in layout.ts is derived from.
    const h = Math.hypot(t[1], t[3]) || it.height || 10;
    const x = t[4];
    const width = it.width ?? 0;
    runs.push({
      text: it.str,
      x,
      endX: x + width,
      // PDF user space has y growing upward; flip it so y is reading order.
      y: viewport.height - t[5],
      h,
    });
  }

  if (runs.length === 0) {
    return { cells: [], headerRowIndex: -1, headerConfidence: 0, strategy: 'pdf-gutters' };
  }

  const bands = groupRunsIntoBands(runs).slice(0, EXTRACT_LIMITS.maxRowsPerSection);

  const bounds = findGutters(bands);
  if (bounds.length > 0) {
    return {
      cells: assignColumns(bands, bounds),
      headerRowIndex: -1,
      headerConfidence: 0,
      strategy: 'pdf-gutters',
    };
  }

  // No usable gutters: the text layer is probably one run per line, so there
  // are no intra-row gaps to measure. Fall back to whitespace splitting, which
  // is what the older parser did unconditionally.
  return {
    cells: splitBandsByWhitespace(bands),
    headerRowIndex: -1,
    headerConfidence: 0,
    strategy: 'pdf-whitespace',
  };
}

/**
 * Rasterise a page to a JPEG File, for OCR or AI extraction of scanned pages.
 *
 * scale 2 is a deliberate compromise: enough resolution for Tesseract to read
 * body text, small enough to downscale cheaply before an API call.
 */
export async function renderPdfPageToFile(
  file: File,
  pageNumber: number,
  scale = 2,
): Promise<File> {
  const pdf = await loadDocument(file);
  try {
    const page = await pdf.getPage(pageNumber);
    const viewport = page.getViewport({ scale });

    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Could not create a canvas to render the PDF page.');

    await page.render({ canvasContext: context, viewport, canvas }).promise;

    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('Page render produced no image.'))),
        'image/jpeg',
        0.85,
      );
    });

    return new File([blob], `${file.name.replace(/\.pdf$/i, '')}-page-${pageNumber}.jpg`, {
      type: 'image/jpeg',
    });
  } finally {
    void pdf.destroy();
  }
}
