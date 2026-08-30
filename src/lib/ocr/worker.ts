/**
 * Shared Tesseract OCR worker.
 *
 * Extracted from src/lib/parseInvoiceImage.ts so that both the invoice importer
 * and the requisition document importer share one WASM worker instead of each
 * paying the ~2s init cost.
 *
 * tesseract.js is loaded dynamically: it pulls in a large WASM payload that no
 * route should carry unless the user actually uploads an image.
 */

import type { Worker as TesseractWorker } from 'tesseract.js';
import type { PositionedRun } from '@/lib/doc-extract/types';
import { preprocessForOcr } from './preprocess';

/** Page segmentation mode, named by intent rather than by Tesseract's numbers. */
export type OcrPageMode =
  /** One uniform block of text. Best for invoice-style receipts. */
  | 'single_block'
  /** Full automatic page segmentation. Best for tabular documents. */
  | 'auto';

// Persistent worker — created once, reused across recognize calls.
let workerPromise: Promise<TesseractWorker> | null = null;
// Mutable slot so the progress callback can be swapped without recreating the
// worker (the logger closure is bound at creation time).
let activeProgressCb: ((pct: number) => void) | null = null;

async function getWorker(): Promise<TesseractWorker> {
  if (!workerPromise) {
    workerPromise = (async () => {
      const Tesseract = (await import('tesseract.js')).default;
      const worker = await Tesseract.createWorker('eng', 1 /* OEM.LSTM_ONLY */, {
        logger: (m: { status: string; progress: number }) => {
          if (m.status === 'recognizing text' && activeProgressCb) {
            activeProgressCb(Math.round(m.progress * 100));
          }
        },
      });
      return worker;
    })();
  }
  return workerPromise;
}

/**
 * Apply the page segmentation mode for THIS call.
 *
 * This is not redundant. The worker is a single shared instance and its
 * parameters are global to it, so whichever caller ran last wins. The invoice
 * importer wants SINGLE_BLOCK; requisition tables want AUTO. Every entry point
 * must therefore set its own mode on every call rather than assuming the mode
 * it configured at startup is still in effect.
 */
async function applyPageMode(worker: TesseractWorker, mode: OcrPageMode): Promise<void> {
  const { PSM } = await import('tesseract.js');
  await worker.setParameters({
    tessedit_pageseg_mode: mode === 'auto' ? PSM.AUTO : PSM.SINGLE_BLOCK,
  });
}

/**
 * Call early (e.g. on component mount) to warm up the WASM worker in the
 * background so the first real OCR isn't a multi-second stall.
 */
export function preloadOCRWorker(): void {
  // Deliberately not awaited: this is a warm-up, and a failure here must not
  // surface as an unhandled rejection. Real errors are reported when a caller
  // actually awaits ocrImage/ocrImageRuns.
  void getWorker().catch(() => {
    // Reset so a later real call can retry from scratch.
    workerPromise = null;
  });
}

export interface OcrOptions {
  /**
   * Resample, grayscale and binarise before recognition.
   *
   * DEFAULT FALSE, deliberately. Preprocessing helps a phone photo a great deal,
   * but it changes what the recogniser sees — and a parser written against
   * untreated output can break when it changes. That is exactly what happened
   * when this was applied unconditionally: parseInvoiceText, which is anchored on
   * a specific printed-invoice layout, started receiving different text for a
   * document class it had previously handled.
   *
   * So callers opt in. A caller that owns its own parsing of the result (the
   * geometric grid path) turns it on; a caller feeding a layout-specific parser
   * that already worked leaves it off.
   */
  preprocess?: boolean;
}

/** Best-effort preprocessing — preprocessForOcr returns the original on failure. */
async function prepare(file: File | Blob, options: OcrOptions): Promise<File | Blob> {
  if (!options.preprocess) return file;
  const { blob } = await preprocessForOcr(file);
  return blob;
}

/** OCR an image to plain text. */
export async function ocrImage(
  file: File | Blob,
  onProgress: (pct: number) => void,
  mode: OcrPageMode = 'single_block',
  options: OcrOptions = {},
): Promise<string> {
  activeProgressCb = onProgress;
  try {
    const prepared = await prepare(file, options);
    const worker = await getWorker();
    await applyPageMode(worker, mode);
    const result = await worker.recognize(prepared);
    return result.data.text;
  } finally {
    activeProgressCb = null;
  }
}

/**
 * OCR an image and return per-word bounding boxes alongside the text.
 *
 * The boxes are what make real column reconstruction possible: they feed the
 * same layout.ts banding/gutter pipeline the PDF text layer uses, so a photo of
 * a table produces an actual grid rather than one fat column of words.
 */
export async function ocrImageRuns(
  file: File | Blob,
  onProgress: (pct: number) => void,
  mode: OcrPageMode = 'auto',
  options: OcrOptions = {},
): Promise<{ text: string; runs: PositionedRun[] }> {
  activeProgressCb = onProgress;
  try {
    const prepared = await prepare(file, options);
    const worker = await getWorker();
    await applyPageMode(worker, mode);

    // In tesseract.js >= 6 the block/paragraph/line/word tree is only populated
    // when explicitly requested; without `blocks: true` data.blocks is null.
    const result = await worker.recognize(prepared, {}, { blocks: true, text: true });
    const text = result.data.text ?? '';
    const runs: PositionedRun[] = [];

    const blocks = (result.data as { blocks?: unknown[] | null }).blocks;
    if (Array.isArray(blocks)) {
      for (const block of blocks as any[]) {
        for (const paragraph of block?.paragraphs ?? []) {
          for (const line of paragraph?.lines ?? []) {
            for (const word of line?.words ?? []) {
              const t: string = (word?.text ?? '').trim();
              const bbox = word?.bbox;
              if (!t || !bbox) continue;
              const { x0, y0, x1, y1 } = bbox;
              runs.push({
                text: t,
                x: x0,
                endX: x1,
                y: (y0 + y1) / 2,
                h: Math.max(1, y1 - y0),
                // Tesseract reports 0..100 per word. Carried through rather than
                // discarded: on an unreadable page it is the cheapest and most
                // direct evidence that the text should not be trusted, and it
                // costs nothing to keep. See lib/ocr/legibility.ts.
                confidence: typeof word?.confidence === 'number' ? word.confidence : undefined,
              });
            }
          }
        }
      }
    }

    return { text, runs };
  } finally {
    activeProgressCb = null;
  }
}

/**
 * Release the shared worker. Only needed in long-lived sessions that want the
 * WASM memory back; ordinary page navigation does not require it.
 */
export async function terminateOCRWorker(): Promise<void> {
  const pending = workerPromise;
  workerPromise = null;
  if (!pending) return;
  try {
    const worker = await pending;
    await worker.terminate();
  } catch {
    // Already gone or never started — nothing to release.
  }
}
