/**
 * The thresholding pass has no visible failure mode: a bug here does not throw,
 * it just quietly hands Tesseract a worse image and every downstream parse gets
 * blamed for it. So the arithmetic is tested directly, without a canvas.
 */

import { describe, expect, it } from 'vitest';
import { adaptiveThreshold, integralImage, toGrayscale } from '../preprocess';

/** Build a grayscale plane from a row-major array of 0-255 values. */
function plane(rows: number[][]): { gray: Uint8ClampedArray; width: number; height: number } {
  const height = rows.length;
  const width = rows[0].length;
  const gray = new Uint8ClampedArray(width * height);
  rows.forEach((row, y) => row.forEach((v, x) => { gray[y * width + x] = v; }));
  return { gray, width, height };
}

function toRows(gray: Uint8ClampedArray, width: number, height: number): number[][] {
  return Array.from({ length: height }, (_, y) =>
    Array.from({ length: width }, (_, x) => gray[y * width + x]),
  );
}

describe('toGrayscale', () => {
  it('applies luminance weights rather than a channel average', () => {
    // Pure red, pure green, pure blue. A flat average would make all three 85.
    const data = new Uint8ClampedArray([
      255, 0, 0, 255,
      0, 255, 0, 255,
      0, 0, 255, 255,
    ]);
    const gray = toGrayscale(data, 3);
    expect(gray[0]).toBe(76);  // 255 * 0.299
    expect(gray[1]).toBe(150); // 255 * 0.587
    expect(gray[2]).toBe(29);  // 255 * 0.114
    // Green must read far lighter than blue, which is the whole point.
    expect(gray[1]).toBeGreaterThan(gray[2] * 4);
  });

  it('leaves white white and black black', () => {
    const data = new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255]);
    expect(Array.from(toGrayscale(data, 2))).toEqual([255, 0]);
  });
});

describe('integralImage', () => {
  it('accumulates rectangle sums that match a direct summation', () => {
    const { gray, width, height } = plane([
      [1, 2, 3],
      [4, 5, 6],
      [7, 8, 9],
    ]);
    const sums = integralImage(gray, width, height);
    const stride = width + 1;

    // Whole image.
    expect(sums[height * stride + width]).toBe(45);
    // Top-left 2x2 block: 1 + 2 + 4 + 5.
    expect(sums[2 * stride + 2]).toBe(12);

    // Arbitrary interior rectangle, via the four-corner formula.
    const [x0, y0, x1, y1] = [1, 1, 2, 2];
    const total =
      sums[(y1 + 1) * stride + (x1 + 1)] -
      sums[y0 * stride + (x1 + 1)] -
      sums[(y1 + 1) * stride + x0] +
      sums[y0 * stride + x0];
    expect(total).toBe(5 + 6 + 8 + 9);
  });

  it('has a zero first row and column', () => {
    const { gray, width, height } = plane([[10, 20], [30, 40]]);
    const sums = integralImage(gray, width, height);
    expect(sums[0]).toBe(0);
    expect(sums[1]).toBe(0);
    expect(sums[width + 1]).toBe(0);
  });
});

describe('adaptiveThreshold', () => {
  it('leaves a uniform region as paper rather than speckling it', () => {
    // Every pixel equals its neighbourhood mean, so nothing is THRESHOLD_OFFSET
    // below it — a global threshold at mid-grey would blacken all of this.
    const { gray, width, height } = plane([
      [128, 128, 128, 128],
      [128, 128, 128, 128],
      [128, 128, 128, 128],
      [128, 128, 128, 128],
    ]);
    adaptiveThreshold(gray, width, height, 1);
    expect(Array.from(gray).every((v) => v === 255)).toBe(true);
  });

  it('marks dark pixels as ink', () => {
    const { gray, width, height } = plane([
      [255, 255, 255, 255, 255],
      [255, 0, 0, 0, 255],
      [255, 255, 255, 255, 255],
    ]);
    adaptiveThreshold(gray, width, height, 1);
    const rows = toRows(gray, width, height);
    expect(rows[1].slice(1, 4)).toEqual([0, 0, 0]);
    expect(rows[0].every((v) => v === 255)).toBe(true);
  });

  // The reason for adaptive rather than global thresholding: a hand-held photo
  // almost always has a lighting gradient across the page.
  it('recovers text on both sides of a lighting gradient', () => {
    const width = 40;
    const height = 12;
    const gray = new Uint8ClampedArray(width * height);

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Paper brightness falls from 250 on the left to 90 on the right.
        const paper = 250 - Math.round((x / (width - 1)) * 160);
        gray[y * width + x] = paper;
      }
    }
    // One ink pixel in the bright region, one in the shadowed region. In
    // absolute terms the dark-side "ink" (60) is *brighter* than the bright
    // side's paper would suggest, so no single global cut can catch both.
    const leftInk = 6 * width + 5;
    const rightInk = 6 * width + 34;
    gray[leftInk] = 180;
    gray[rightInk] = 40;

    adaptiveThreshold(gray, width, height, 3);

    expect(gray[leftInk]).toBe(0);
    expect(gray[rightInk]).toBe(0);
    // And the gradient itself is not mistaken for ink.
    expect(gray[6 * width + 20]).toBe(255);
    expect(gray[0]).toBe(255);
    expect(gray[width - 1]).toBe(255);
  });

  it('handles a window radius larger than the image', () => {
    const { gray, width, height } = plane([[255, 0], [255, 255]]);
    expect(() => adaptiveThreshold(gray, width, height, 50)).not.toThrow();
    expect(gray[1]).toBe(0);
  });
});
