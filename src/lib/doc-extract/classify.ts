/**
 * File format classification, by extension first and MIME as a fallback.
 */

import type { DocFormat } from './types';

const SHEET_EXT = new Set(['csv', 'xlsx']);
const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'webp', 'bmp', 'tif', 'tiff']);
/** Formats we can name but cannot read — worth a specific message. */
const KNOWN_UNSUPPORTED = new Set(['xls', 'doc', 'heic', 'heif', 'pages', 'numbers', 'odt', 'ods']);

export function fileExtension(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot === -1 ? '' : name.slice(dot + 1).toLowerCase();
}

export function classifyFile(file: File): DocFormat | null {
  const ext = fileExtension(file.name);

  if (ext === 'csv') return 'csv';
  if (ext === 'xlsx') return 'xlsx';
  if (ext === 'pdf') return 'pdf';
  if (ext === 'docx') return 'docx';
  if (IMAGE_EXT.has(ext)) return 'image';

  if (KNOWN_UNSUPPORTED.has(ext)) return null;

  // Extension missing or unrecognised — fall back to MIME.
  if (file.type.startsWith('image/')) {
    // HEIC/HEIF report as image/* but cannot be decoded to a canvas outside
    // Safari, so they are rejected by extension above and here.
    if (file.type.includes('heic') || file.type.includes('heif')) return null;
    return 'image';
  }
  if (file.type === 'application/pdf') return 'pdf';
  if (file.type === 'text/csv') return 'csv';
  if (file.type.includes('spreadsheetml')) return 'xlsx';
  if (file.type.includes('wordprocessingml')) return 'docx';

  return null;
}

export function isSupportedFile(file: File): boolean {
  return classifyFile(file) !== null;
}

/**
 * Why a file was rejected, phrased so the user knows what to do next rather
 * than just that it failed.
 */
export function rejectionReason(file: File): string {
  const ext = fileExtension(file.name);

  if (ext === 'xls') {
    return `"${file.name}": legacy .xls isn't supported — re-save it as .xlsx.`;
  }
  if (ext === 'doc') {
    return `"${file.name}": legacy .doc isn't supported — re-save it as .docx, or export it as a PDF.`;
  }
  if (ext === 'heic' || ext === 'heif' || file.type.includes('heic') || file.type.includes('heif')) {
    return `"${file.name}": HEIC photos can't be read in the browser — convert it to JPG or PNG first.`;
  }
  if (ext === 'odt' || ext === 'ods' || ext === 'pages' || ext === 'numbers') {
    return `"${file.name}": export it as .xlsx, .docx or PDF first.`;
  }
  return `"${file.name}": unsupported file type. Use CSV, Excel (.xlsx), PDF, Word (.docx) or an image.`;
}
