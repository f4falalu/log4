/**
 * File format classification, by extension first and MIME as a fallback.
 */

import type { DocFormat } from './types';

// No tif/tiff: no browser decodes TIFF, in an <img>, createImageBitmap or
// tesseract.js alike, so it belongs in KNOWN_UNSUPPORTED rather than here —
// otherwise it reaches OCR and comes back as "no text found", blaming the photo.
const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'webp', 'bmp']);
/** Formats we can name but cannot read — worth a specific message. */
const KNOWN_UNSUPPORTED = new Set([
  'doc', 'heic', 'heif', 'tif', 'tiff', 'pages', 'numbers', 'odt', 'ods',
]);

export function fileExtension(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot === -1 ? '' : name.slice(dot + 1).toLowerCase();
}

export function classifyFile(file: File): DocFormat | null {
  const ext = fileExtension(file.name);

  if (ext === 'csv') return 'csv';
  // .xls is routed to the workbook reader, which sniffs the real container and
  // handles the HTML-table / delimited / renamed-xlsx flavours. Only a true
  // OLE2 binary workbook fails, and it fails there with its own message.
  if (ext === 'xlsx' || ext === 'xls') return 'xlsx';
  if (ext === 'pdf') return 'pdf';
  if (ext === 'docx') return 'docx';
  if (IMAGE_EXT.has(ext)) return 'image';

  if (KNOWN_UNSUPPORTED.has(ext)) return null;

  // Extension missing or unrecognised — fall back to MIME.
  if (file.type.startsWith('image/')) {
    // HEIC/HEIF report as image/* but cannot be decoded to a canvas outside
    // Safari, and TIFF cannot be decoded anywhere. Both are rejected by
    // extension above; this catches them when the extension is missing.
    if (/heic|heif|tiff?/.test(file.type)) return null;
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

  if (ext === 'doc') {
    return (
      `"${file.name}": legacy .doc can't be read in the browser. Open it in Word and use ` +
      `File > Save As > Word Document (.docx), or Save As PDF — both import fully.`
    );
  }
  if (ext === 'tif' || ext === 'tiff') {
    return `"${file.name}": browsers can't decode TIFF — convert it to PNG or JPG first.`;
  }
  if (ext === 'heic' || ext === 'heif' || file.type.includes('heic') || file.type.includes('heif')) {
    return `"${file.name}": HEIC photos can't be read in the browser — convert it to JPG or PNG first.`;
  }
  if (ext === 'odt' || ext === 'ods' || ext === 'pages' || ext === 'numbers') {
    return `"${file.name}": export it as .xlsx, .docx or PDF first.`;
  }
  return (
    `"${file.name}": unsupported file type. Use CSV, Excel (.xlsx/.xls), PDF, ` +
    `Word (.docx), or a photo (PNG, JPG, WEBP).`
  );
}
