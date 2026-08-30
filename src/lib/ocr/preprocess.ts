/**
 * Image preprocessing for OCR.
 *
 * Tesseract's LSTM engine was trained on clean, roughly 300-DPI black-on-white
 * scans. A phone photo of a page is none of those things: it is often 1500px
 * across for an A4 sheet (~130 DPI), lit unevenly, and grey rather than black on
 * white. Feeding it in raw is the single largest source of "OCR failed" and of
 * garbled output, and no amount of downstream parsing can recover characters the
 * recogniser never resolved.
 *
 * Three corrections, in the order that matters:
 *
 *   1. Grayscale with luminance weights. Colour carries no signal for text, and
 *      a naive channel average darkens red ink and lightens blue.
 *   2. Adaptive (local-mean) thresholding. A global threshold destroys a page
 *      with a shadow across it — one side goes solid black, the other solid
 *      white. Comparing each pixel against the mean of its own neighbourhood
 *      survives uneven lighting, which is the normal case for a hand-held photo.
 *   3. Resample to a working size. Tesseract wants roughly 30px of x-height, so
 *      a small crop is upscaled; a large photo is capped, because both the
 *      thresholding buffers and recognition time scale with pixel count and
 *      this runs on field phones, not workstations.
 *
 * Resampling happens *before* thresholding, which bounds peak memory: the
 * summed-area table below is 8 bytes per pixel, so thresholding a 12 MP photo
 * at native size would allocate ~96 MB for that table alone, on top of the
 * grayscale plane and two RGBA buffers. Capping first keeps the whole pass
 * under ~60 MB regardless of what the camera produced.
 *
 * All of it is canvas work — no new dependency, and it runs in a few hundred
 * milliseconds for a typical photo.
 */

/**
 * Long edge below which we upscale. Accuracy gains flatten out around here for
 * a full page of text, and past it recognition time climbs faster than quality.
 */
const TARGET_MIN_EDGE = 2000;

/** Long edge above which we downscale. Bounds both memory and OCR time. */
const MAX_EDGE = 2600;

/**
 * Radius of the local-mean window, as a fraction of the long edge. ~1.5% is
 * about two text lines on a full-page photo: wide enough to average out ink,
 * narrow enough to track a lighting gradient.
 */
const WINDOW_FRACTION = 0.015;

/**
 * How far below its neighbourhood mean a pixel must sit to count as ink.
 * Guards against turning a blank region's sensor noise into speckle.
 */
const THRESHOLD_OFFSET = 12;

export interface PreprocessResult {
  blob: Blob;
  width: number;
  height: number;
  /** False when the source could not be decoded and the original is returned. */
  processed: boolean;
}

function loadBitmap(source: Blob): Promise<ImageBitmap | HTMLImageElement> {
  if (typeof createImageBitmap === 'function') {
    return createImageBitmap(source);
  }
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(source);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Image could not be decoded.'));
    };
    img.src = url;
  });
}

/**
 * Convert RGBA to a single grayscale plane using Rec. 601 luminance.
 */
export function toGrayscale(data: Uint8ClampedArray, pixelCount: number): Uint8ClampedArray {
  const gray = new Uint8ClampedArray(pixelCount);
  for (let i = 0, p = 0; p < pixelCount; i += 4, p++) {
    gray[p] = (data[i] * 299 + data[i + 1] * 587 + data[i + 2] * 114) / 1000;
  }
  return gray;
}

/**
 * Summed-area table over the grayscale plane.
 *
 * This is what makes adaptive thresholding affordable: with it, the mean of any
 * rectangle costs four lookups regardless of window size, so a 30px radius over
 * eight megapixels is still one pass rather than 900 per pixel. Float64 because
 * the running total for a large image exceeds 32-bit integer range.
 */
export function integralImage(gray: Uint8ClampedArray, width: number, height: number): Float64Array {
  const stride = width + 1;
  const sums = new Float64Array(stride * (height + 1));
  for (let y = 0; y < height; y++) {
    let rowSum = 0;
    for (let x = 0; x < width; x++) {
      rowSum += gray[y * width + x];
      sums[(y + 1) * stride + (x + 1)] = sums[y * stride + (x + 1)] + rowSum;
    }
  }
  return sums;
}

/** Binarise in place: ink -> 0, paper -> 255. */
export function adaptiveThreshold(
  gray: Uint8ClampedArray,
  width: number,
  height: number,
  radius: number,
): void {
  const sums = integralImage(gray, width, height);
  const stride = width + 1;
  const out = new Uint8ClampedArray(gray.length);

  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(height - 1, y + radius);
    for (let x = 0; x < width; x++) {
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(width - 1, x + radius);

      const area = (x1 - x0 + 1) * (y1 - y0 + 1);
      const total =
        sums[(y1 + 1) * stride + (x1 + 1)] -
        sums[y0 * stride + (x1 + 1)] -
        sums[(y1 + 1) * stride + x0] +
        sums[y0 * stride + x0];

      const mean = total / area;
      out[y * width + x] = gray[y * width + x] < mean - THRESHOLD_OFFSET ? 0 : 255;
    }
  }

  gray.set(out);
}

function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('Image encoding failed.'))),
      // PNG, not JPEG: JPEG's chroma subsampling reintroduces exactly the soft
      // grey edges the thresholding pass just removed.
      'image/png',
    );
  });
}

/**
 * Resample, grayscale and binarise an image for OCR.
 *
 * Never throws: an image that cannot be decoded, or a browser without canvas,
 * returns the original blob with `processed: false` so OCR still gets its
 * chance. Preprocessing is an accuracy improvement, not a precondition.
 */
export async function preprocessForOcr(source: Blob): Promise<PreprocessResult> {
  try {
    const bitmap = await loadBitmap(source);
    const srcW = 'width' in bitmap ? bitmap.width : 0;
    const srcH = 'height' in bitmap ? bitmap.height : 0;
    if (!srcW || !srcH) throw new Error('Image had no dimensions.');

    // Resample so the long edge lands in [TARGET_MIN_EDGE, MAX_EDGE].
    const srcLongEdge = Math.max(srcW, srcH);
    let scale = 1;
    if (srcLongEdge < TARGET_MIN_EDGE) scale = TARGET_MIN_EDGE / srcLongEdge;
    else if (srcLongEdge > MAX_EDGE) scale = MAX_EDGE / srcLongEdge;

    const width = Math.max(1, Math.round(srcW * scale));
    const height = Math.max(1, Math.round(srcH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('Canvas unavailable.');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap as CanvasImageSource, 0, 0, width, height);
    if ('close' in bitmap && typeof bitmap.close === 'function') bitmap.close();

    const pixelCount = width * height;
    const image = ctx.getImageData(0, 0, width, height);
    const gray = toGrayscale(image.data, pixelCount);

    const radius = Math.max(3, Math.round(Math.max(width, height) * WINDOW_FRACTION));
    adaptiveThreshold(gray, width, height, radius);

    for (let i = 0, p = 0; p < pixelCount; i += 4, p++) {
      image.data[i] = gray[p];
      image.data[i + 1] = gray[p];
      image.data[i + 2] = gray[p];
      image.data[i + 3] = 255;
    }
    ctx.putImageData(image, 0, 0);

    return { blob: await canvasToBlob(canvas), width, height, processed: true };
  } catch {
    // Preprocessing is best-effort — hand back the original and let OCR try.
    return { blob: source, width: 0, height: 0, processed: false };
  }
}
