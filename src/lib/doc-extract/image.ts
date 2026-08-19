/**
 * Image extraction: OCR words -> the same geometric pipeline PDFs use.
 *
 * Because ocrImageRuns returns per-word bounding boxes, a photo of a printed
 * table reconstructs into real columns instead of one column of run-together
 * words. That is the payoff of sharing layout.ts between PDF and OCR.
 */

import type { ExtractedGrid } from './types';
import { EXTRACT_LIMITS } from './types';
import { ocrImageRuns } from '@/lib/ocr/worker';
import { groupRunsIntoBands, findGutters, assignColumns, splitBandsByWhitespace } from './layout';

export async function extractImageGrid(
  file: File | Blob,
  onProgress: (pct: number) => void,
): Promise<ExtractedGrid> {
  const { text, runs } = await ocrImageRuns(file, onProgress, 'auto');

  if (runs.length === 0) {
    // No word boxes (older tesseract.js API shape, or an unreadable image):
    // degrade to line splitting on the plain text so the user still gets rows.
    const cells = text
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, EXTRACT_LIMITS.maxRowsPerSection)
      .map((line) => line.split(/\s{2,}/).map((c) => c.trim()).filter(Boolean));

    return { cells, headerRowIndex: -1, headerConfidence: 0, strategy: 'ocr-whitespace' };
  }

  const bands = groupRunsIntoBands(runs).slice(0, EXTRACT_LIMITS.maxRowsPerSection);
  const bounds = findGutters(bands);

  if (bounds.length > 0) {
    return {
      cells: assignColumns(bands, bounds),
      headerRowIndex: -1,
      headerConfidence: 0,
      strategy: 'ocr-gutters',
    };
  }

  return {
    cells: splitBandsByWhitespace(bands),
    headerRowIndex: -1,
    headerConfidence: 0,
    strategy: 'ocr-whitespace',
  };
}
