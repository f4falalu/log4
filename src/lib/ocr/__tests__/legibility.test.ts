/**
 * The illegible fixture is transcribed from what Tesseract actually returned for
 * a photographed handwritten requisition — output the importer then presented as
 * "22 line items detected" behind a column-mapping UI.
 *
 * Note every gibberish case carries word confidences. That is not incidental:
 * shape alone cannot separate `Neurgegic` from `Neurogesic`, so the gate depends
 * on the recogniser's own confidence and the tests exercise it that way.
 */

import { describe, expect, it } from 'vitest';
import {
  assessLegibility,
  illegibleMessage,
  shouldWithhold,
  LEGIBILITY_THRESHOLD,
} from '../legibility';
import type { PositionedRun } from '@/lib/doc-extract/types';

/**
 * Build word boxes from `text@confidence` pairs, mirroring ocrImageRuns.
 *
 * Each LINE of the spec becomes a visual row, laid out left to right. The
 * geometry is load-bearing, not decoration: legibility is measured per row, so
 * stacking every word at its own y would leave no multi-word rows to judge.
 */
function boxes(spec: string): PositionedRun[] {
  const runs: PositionedRun[] = [];
  spec
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .forEach((line, rowIndex) => {
      line.split(/\s+/).filter(Boolean).forEach((pair, col) => {
        const at = pair.lastIndexOf('@');
        runs.push({
          text: pair.slice(0, at),
          confidence: Number(pair.slice(at + 1)),
          x: col * 90,
          endX: col * 90 + 70,
          y: rowIndex * 40,
          h: 20,
        });
      });
    });
  return runs;
}

// Handwriting: Tesseract emits debris AND reports low confidence on it.
const GIBBERISH_TEXT = [
  'HO 0 &rSO 15 (efhragene \'',
  'aC 28 Cream Neurgegic',
  '[00 lrg" Weder fo tm ——',
  'Hwee § 20',
].join('\n');

const GIBBERISH_BOXES = boxes(`
  HO@31 0@22 &rSO@18 15@44 (efhragene@12 '@8
  aC@24 28@51 Cream@46 Neurgegic@21
  [00@19 lrg"@14 Weder@27 fo@33 tm@16 ——@9
  Hwee@25 §@7 20@48
`);

// Printed text: clean strings and high confidence.
const PRINTED_TEXT = [
  'Item Description Batch No Expiry Qty Unit Price',
  'Paracetamol 500mg BTH-001 12-Mar-27 100 150.00',
  'Amoxicillin 250mg BTH-002 04-Jun-27 50 250.00',
].join('\n');

const PRINTED_BOXES = boxes(`
  Item@96 Description@95 Batch@94 No@92 Expiry@95 Qty@93 Unit@94 Price@96
  Paracetamol@94 500mg@91 BTH-001@89 12-Mar-27@90 100@95 150.00@93
  Amoxicillin@93 250mg@92 BTH-002@88 04-Jun-27@91 50@94 250.00@92
`);

describe('assessLegibility', () => {
  it('rejects the output that was being presented as line items', () => {
    const report = assessLegibility(GIBBERISH_TEXT, GIBBERISH_BOXES);
    expect(report.applicable).toBe(true);
    expect(report.isIllegible).toBe(true);
    expect(report.score).toBeLessThan(LEGIBILITY_THRESHOLD);
    expect(report.reasons.length).toBeGreaterThan(0);
  });

  it('accepts a cleanly recognised printed invoice', () => {
    const report = assessLegibility(PRINTED_TEXT, PRINTED_BOXES);
    expect(report.isIllegible).toBe(false);
    expect(report.score).toBeGreaterThan(LEGIBILITY_THRESHOLD);
    expect(report.reasons).toEqual([]);
  });

  it('separates the two by a clear margin', () => {
    const bad = assessLegibility(GIBBERISH_TEXT, GIBBERISH_BOXES).score;
    const good = assessLegibility(PRINTED_TEXT, PRINTED_BOXES).score;
    expect(good - bad).toBeGreaterThan(0.4);
  });

  it('treats empty text as illegible', () => {
    expect(assessLegibility('', []).isIllegible).toBe(true);
    expect(assessLegibility('   \n  ', []).isIllegible).toBe(true);
    expect(assessLegibility('', []).reasons[0]).toMatch(/no text/i);
  });

  // A PDF text layer is exact and carries no confidence, so gating on it would
  // be guessing. The report says so rather than inventing a verdict.
  it('is not applicable without confidence data', () => {
    const report = assessLegibility('1) ORS 100\n2) Water for Inj 100');
    expect(report.applicable).toBe(false);
    expect(report.isIllegible).toBe(false);
    expect(report.meanConfidence).toBeNull();
  });

  it('flags low recogniser confidence explicitly', () => {
    const report = assessLegibility('Neurogesic Cream 20', boxes('Neurogesic@22 Cream@19 20@25'));
    expect(report.reasons.some((r) => /low confidence/i.test(r))).toBe(true);
  });

  it('does not let a confident read be sunk by quantities', () => {
    // Mostly numbers, which must not count against the shape ratio.
    const report = assessLegibility(
      'ORS 100 20 10 100 20 20 10',
      boxes('ORS@93 100@95 20@94 10@92 100@95 20@93 20@94 10@91'),
    );
    expect(report.isIllegible).toBe(false);
  });
});

describe('shape checks', () => {
  // These are the tokens a dictionary would wrongly reject.
  it('does not penalise legitimate drug names and abbreviations', () => {
    const text = 'Inj Ceftriazone 500mg IVF R/Lactate ORS Neurogesic Amoxil Piriton Vit C';
    const report = assessLegibility(
      text,
      boxes('Inj@88 Ceftriazone@85 500mg@90 IVF@92 R/Lactate@84 ORS@94 Neurogesic@87 Amoxil@89 Piriton@86 Vit@91 C@88'),
    );
    expect(report.wordlikeRatio).toBeGreaterThan(0.85);
    expect(report.isIllegible).toBe(false);
  });

  it('catches mid-word capitals, which real names do not have', () => {
    // `aC`, `rSO`, `lrG` are diagnostic OCR debris; `R/Lactate` must survive.
    const debris = assessLegibility('rSOx aCme lrGx', boxes('rSOx@40 aCme@40 lrGx@40'));
    expect(debris.wordlikeRatio).toBe(0);

    const real = assessLegibility('R/Lactate N/Saline', boxes('R/Lactate@90 N/Saline@90'));
    expect(real.wordlikeRatio).toBe(1);
  });

  it('rejects symbol piles and vowel-free fragments', () => {
    const report = assessLegibility('lrg tmn frgh', boxes('lrg@30 tmn@30 frgh@30'));
    expect(report.wordlikeRatio).toBe(0);
  });
});

/**
 * A Kano State SRIV voucher: the FORM is printed, every ENTRY on it is
 * handwritten. This is the case that defeated page-level averaging — the
 * printed chrome reads perfectly and drags the mean up while not one data row
 * has actually been read.
 */
function sriv(): { text: string; runs: PositionedRun[] } {
  const printedRows = [
    ['STORES', 'RECEIPT', 'AND', 'ISSUE', 'VOUCHER'],
    ['Health', 'Facility', 'Received', 'From', 'Stock', 'Issued'],
    ['Purpose', 'Receive', 'Purchased', 'Items', 'Requisition'],
    ['Item', 'Description', 'Unit', 'Price', 'Units', 'Received', 'Total', 'Cost'],
    ['Store', 'Officer', 'Name', 'and', 'Signature', 'Date'],
    ['Pharmacy', 'In', 'charge', 'Name', 'and', 'Signature'],
  ];
  // The 14 handwritten line items, as Tesseract garbles them.
  const writtenRows = [
    ['lut', 'Normal', 'slane', '5cODry', '40'],
    ['Nif', 'Rmger', 'lacted', '5', 'ODM', '20'],
    ['ly', 'Dextrosesbne', '500Dy', '20'],
    ['Giving', 'Sct', 'Infusta', '50'],
    ['Butterfly', 'needle', '21G', '100'],
    ['5cc', 'Syuyes', '5CC', '200'],
    ['2ce', 'Syusis', '2CC', '100'],
    ['Tabs', 'pCry', '1000', '2tin'],
    ['Take', 'ferroseSuh', '1000', '3tin'],
    ['Tghe', 'folic', 'acid', '1000', '2tin'],
    ['Tabs', 'Ibrofeny', '2oDry', '1000', '1tin'],
    ['ly', 'Omeprozole', '40rg', '10'],
    ['by', 'Celtingzone', 'lgr', '10'],
    ['by', 'ATAenett', '80ry', '30'],
  ];

  const runs: PositionedRun[] = [];
  let y = 0;
  const push = (words: string[], confidence: number) => {
    y += 40;
    words.forEach((text, i) => {
      runs.push({ text, x: i * 90, endX: i * 90 + 70, y, h: 20, confidence });
    });
  };
  // Printed chrome reads well; handwriting does not.
  printedRows.forEach((r) => push(r, 88));
  writtenRows.forEach((r) => push(r, 38));

  const text = [...printedRows, ...writtenRows].map((r) => r.join(' ')).join('\n');
  return { text, runs };
}

describe('a printed form filled in by hand', () => {
  // Regression: this page scored 0.66 against a 0.5 threshold and was shown to
  // the operator as "23 line items detected" with a column-mapping UI.
  it('is withheld even though the printed parts read perfectly', () => {
    const { text, runs } = sriv();
    const report = assessLegibility(text, runs);

    expect(report.isIllegible).toBe(true);
    expect(report.score).toBeLessThan(LEGIBILITY_THRESHOLD);
  });

  it('is not rescued by the form chrome being real English', () => {
    const { text, runs } = sriv();
    const report = assessLegibility(text, runs);

    // The words the recogniser DID read are genuine words — this is exactly why
    // shape alone said the page was fine.
    expect(report.wordlikeRatio).toBeGreaterThan(0.8);
    // But most lines were never read.
    expect(report.legibleRowRatio).toBeLessThan(0.4);
  });

  it('explains that the unread lines are the handwritten ones', () => {
    const { text, runs } = sriv();
    const report = assessLegibility(text, runs);
    expect(report.reasons[0]).toMatch(/lines on this page could be read/i);
    expect(report.reasons[0]).toMatch(/handwritten/i);
  });

  it('still passes a wholly printed page of the same shape', () => {
    const { text, runs } = sriv();
    // Same layout, but every row read like printed text.
    const allPrinted = runs.map((r) => ({ ...r, confidence: 88 }));
    expect(assessLegibility(text, allPrinted).isIllegible).toBe(false);
  });
});

describe('shouldWithhold', () => {
  const bad = () => assessLegibility(GIBBERISH_TEXT, GIBBERISH_BOXES);
  const good = () => assessLegibility(PRINTED_TEXT, PRINTED_BOXES);

  it('withholds an unreadable page the catalog could not rescue', () => {
    expect(shouldWithhold(bad(), 0)).toBe(true);
    expect(shouldWithhold(bad(), 0.1)).toBe(true);
  });

  // The catalog is the ground truth for what a line means, and retrieval is far
  // more tolerant of a bad read than the raw string is: garbled text still finds
  // its item. Discarding those rows would throw away work already done.
  it('releases an unreadable page whose rows still found catalog items', () => {
    expect(shouldWithhold(bad(), 0.5)).toBe(false);
    expect(shouldWithhold(bad(), 1)).toBe(false);
  });

  it('withholds when there was no catalog to fall back on', () => {
    expect(shouldWithhold(bad(), null)).toBe(true);
  });

  it('never withholds a legible page, catalog or not', () => {
    expect(shouldWithhold(good(), 0)).toBe(false);
    expect(shouldWithhold(good(), null)).toBe(false);
  });

  // A PDF text layer is exact; there is nothing to withhold on.
  it('never withholds when scoring does not apply', () => {
    const notApplicable = assessLegibility('1) ORS 100');
    expect(notApplicable.applicable).toBe(false);
    expect(shouldWithhold(notApplicable, 0)).toBe(false);
  });
});

describe('illegibleMessage', () => {
  // Tesseract has no handwriting model, so "take a sharper photo" is a lie that
  // costs the operator a wasted round trip.
  it('does not blame the photo for handwriting', () => {
    const message = illegibleMessage(assessLegibility(GIBBERISH_TEXT, GIBBERISH_BOXES), true);
    expect(message).toMatch(/handwriting/i);
    expect(message).toMatch(/manually/i);
    expect(message).not.toMatch(/clearer|sharper|retake/i);
  });

  it('suggests a text layer for documents rather than photos', () => {
    const message = illegibleMessage(assessLegibility(GIBBERISH_TEXT, GIBBERISH_BOXES), false);
    expect(message).toMatch(/text layer/i);
  });

  it('includes the leading reason', () => {
    const report = assessLegibility('', []);
    expect(illegibleMessage(report, true)).toContain(report.reasons[0]);
  });
});
