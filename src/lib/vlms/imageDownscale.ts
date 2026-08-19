/**
 * Client-side image downscaling for AI vision analysis.
 *
 * Two reasons this runs before we send anything:
 *  1. Request size — four 5 MB phone photos base64-encode to ~27 MB, which is well
 *     past what an edge function should be asked to swallow.
 *  2. Token cost — Claude bills images by resolution. A native 2576px photo can cost
 *     ~4784 input tokens; the same photo at 1568px costs ~1600. Across four views
 *     that is the difference between ~19k and ~6.4k input tokens per analysis.
 */

/** Long-edge target, in pixels. Matches the resolution tier below Claude's high-res cap. */
export const ANALYSIS_MAX_EDGE_PX = 1568;

/** JPEG quality for the downscaled output. High enough to keep plate/badge text legible. */
const JPEG_QUALITY = 0.85;

export interface DownscaledImage {
  /** Re-encoded file, suitable for both analysis and upload to storage. */
  file: File;
  /** Base64 payload with no data-URI prefix — what the edge function expects. */
  base64: string;
  /** Always 'image/jpeg' — canvas re-encodes to JPEG. */
  mediaType: 'image/jpeg';
  width: number;
  height: number;
}

/**
 * Fit an image inside a square of `maxEdge` while preserving aspect ratio.
 * Images already within the bound keep their exact size.
 *
 * Split out from downscaleImage so the arithmetic is verifiable without a DOM.
 */
export function computeTargetSize(
  naturalWidth: number,
  naturalHeight: number,
  maxEdge: number = ANALYSIS_MAX_EDGE_PX
): { width: number; height: number } {
  const longEdge = Math.max(naturalWidth, naturalHeight);
  const scale = longEdge > maxEdge ? maxEdge / longEdge : 1;
  return {
    width: Math.max(1, Math.round(naturalWidth * scale)),
    height: Math.max(1, Math.round(naturalHeight * scale)),
  };
}

function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error(`Could not read image: ${file.name}`));
    };
    img.src = url;
  });
}

function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('Image encoding failed'))),
      'image/jpeg',
      JPEG_QUALITY
    );
  });
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result as string;
      // Strip the "data:image/jpeg;base64," prefix — the API wants raw base64.
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(reader.error ?? new Error('Could not encode image'));
    reader.readAsDataURL(blob);
  });
}

/**
 * Downscale so the long edge is at most `maxEdge`, preserving aspect ratio.
 * Images already at or below the target are still re-encoded, so callers get a
 * consistent JPEG regardless of what the camera produced (HEIC, PNG, ...).
 */
export async function downscaleImage(
  file: File,
  maxEdge: number = ANALYSIS_MAX_EDGE_PX
): Promise<DownscaledImage> {
  const img = await loadImage(file);

  const { width, height } = computeTargetSize(img.naturalWidth, img.naturalHeight, maxEdge);

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;

  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, width, height);

  const blob = await canvasToBlob(canvas);
  const base64 = await blobToBase64(blob);

  const baseName = file.name.replace(/\.[^.]+$/, '') || 'photo';
  const downscaled = new File([blob], `${baseName}.jpg`, {
    type: 'image/jpeg',
    lastModified: Date.now(),
  });

  return { file: downscaled, base64, mediaType: 'image/jpeg', width, height };
}
