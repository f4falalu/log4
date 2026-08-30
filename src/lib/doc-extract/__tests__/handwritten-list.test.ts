/**
 * End-to-end check of the path a photographed requisition note actually takes:
 *
 *   OCR words -> layout.ts grid -> finishGrid -> auto-mapping -> import rows
 *
 * The unit tests in lines.test.ts prove the line parser. This proves the wiring:
 * that a column-less page reaches the requisition importer as *valid* rows with
 * a quantity on each, which is the thing that was failing. It is deliberately a
 * seam test with no OCR in it — Tesseract's accuracy is a separate problem from
 * whether correctly-read text gets turned into usable rows.
 */

import { describe, expect, it } from 'vitest';
import { finishGrid } from '../extract';
import { splitBandsByWhitespace, groupRunsIntoBands, findGutters } from '../layout';
import type { PositionedRun } from '../types';
import {
  ALL_HEADER_SYNONYMS,
  autoDetectMapping,
  buildRowsFromSection,
  isMappingComplete,
} from '@/lib/requisition-import';

/** The note's lines, as recognised text. */
const LINES = [
  'DRF HAUSAWA PHC TARAUNI',
  '1) ORS 100',
  '2) Inj Ceftriazone 40 or 50',
  '3, Neurogesic Cream 20',
  '4, Water for Inj 100',
  '5, Sus Amoxil 20',
  '6, Caps Amoxil 500mg 4 or 5 packet',
  '7 Tabs pcm 2 tin',
  '8, envelop 10',
  '9, Syr pcm 20',
  '10 Syr Vit C 20',
  '11 Tabs Ciproxin 500mg',
  '12 Inj pcm 10 packet',
  '13 Tabs Piriton 1 tin',
  '14 Tabs Vit C 1 tin',
  '15 Caps Maxiron 10 packet',
  '16 IVF R/Lactate 20',
  '17 Syringe 5cc (2)',
  '18 Syringe 2cc (1)',
  '19 Syringe 10cc (1)',
  '20 Tabs Amlodipine 5mg 10 packet',
  '21 Tabs losartan 50mg 10 packet',
  '22 Caps omeprazole 10',
  '23 Inj hydrocortisone 10',
  '24 Cromic Cat Gut 10',
  '25, Surgical glove (1) pack',
  '26, IVF N/Saline (20)',
];

/**
 * Lay the lines out as word boxes down a page, the way OCR reports them:
 * single-spaced words, one line per band, no column alignment anywhere.
 */
function asRuns(lines: string[]): PositionedRun[] {
  const runs: PositionedRun[] = [];
  const lineHeight = 30;
  const charWidth = 11;
  lines.forEach((line, row) => {
    let x = 40;
    for (const word of line.split(' ')) {
      const width = word.length * charWidth;
      runs.push({ text: word, x, endX: x + width, y: row * lineHeight + 50, h: 18 });
      x += width + charWidth;
    }
  });
  return runs;
}

describe('a photographed requisition note reaches the importer as valid rows', () => {
  const runs = asRuns(LINES);
  const bands = groupRunsIntoBands(runs);

  it('has no columns for the geometric pass to find', () => {
    // Establishes the premise: this is why the line parser has to exist.
    expect(findGutters(bands)).toEqual([]);
    expect(splitBandsByWhitespace(bands).every((row) => row.length === 1)).toBe(true);
  });

  const grid = {
    cells: splitBandsByWhitespace(bands),
    headerRowIndex: -1,
    headerConfidence: 0,
    strategy: 'ocr-whitespace' as const,
  };
  const patch = finishGrid(grid, ALL_HEADER_SYNONYMS);

  it('is re-read as a list rather than left as one fat column', () => {
    expect(patch.status).toBe('ready');
    expect(patch.grid?.strategy).toBe('list-lines');
    expect(patch.headers).toEqual(['#', 'Item', 'Quantity', 'Unit', 'Note']);
  });

  it('auto-maps without the operator touching anything', () => {
    const mapping = autoDetectMapping(patch.headers ?? []);
    expect(isMappingComplete(mapping)).toBe(true);
    expect(mapping.item_name).toBe(1);
    expect(mapping.quantity).toBe(2);
    expect(mapping.unit).toBe(3);
  });

  it('produces valid rows carrying the right quantities', () => {
    const mapping = autoDetectMapping(patch.headers ?? []);
    const rows = buildRowsFromSection({
      sectionId: 'doc:s0',
      sourceLabel: 'P1',
      dataRows: patch.dataRows ?? [],
      mapping,
    });

    const valid = rows.filter((r) => r.isValid);
    // 26 numbered items, minus Ciproxin which has a dose but no count, plus the
    // banner line which has neither.
    expect(valid).toHaveLength(25);

    const byName = new Map(rows.map((r) => [r.item_name, r]));
    expect(byName.get('ORS')).toMatchObject({ quantity: 100, isValid: true });
    expect(byName.get('Inj pcm')).toMatchObject({ quantity: 10, unit: 'packet' });
    expect(byName.get('Syringe 5cc')).toMatchObject({ quantity: 2 });
    expect(byName.get('Caps Amoxil 500mg')).toMatchObject({ quantity: 4, unit: 'packet' });

    // The two rows that legitimately have no quantity are surfaced as invalid
    // for review rather than silently imported as zero.
    expect(byName.get('Tabs Ciproxin 500mg')).toMatchObject({
      quantity: 0,
      isValid: false,
      errors: ['Invalid quantity'],
    });
  });
});
