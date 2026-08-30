/**
 * Regression lock for the printed-invoice OCR path.
 *
 * This path worked, and then broke: chasing handwritten notes, the invoice
 * importer was switched from `ocrImage(..., 'single_block')` on the untreated
 * image to an AUTO-segmented, binarised pass. `parseInvoiceText` is a *line*
 * parser — it anchors on a dd-MMM-yy expiry column and requires each row to
 * arrive on one line — so changing the page segmentation underneath it changes
 * where the lines break and silently stops it finding rows.
 *
 * Nothing caught that, because this parser had no tests at all. Hence these.
 *
 * The fixtures are SINGLE_BLOCK-shaped text: one invoice row per line, columns
 * separated by runs of spaces, which is what Tesseract produces for a printed
 * invoice in that mode. If someone changes the page mode again, these fail.
 */

import { describe, expect, it } from 'vitest';
import { parseInvoiceText } from '../parseInvoiceImage';

/**
 * A supplier invoice as SINGLE_BLOCK OCR renders it: a header block, the row
 * table, then a totals footer.
 */
const INVOICE = `
ACME PHARMACEUTICAL DISTRIBUTORS LTD
Invoice #: INV-20981
Comment: SRIV/KN/0412

# Description Pack Batch Expiry Qty Unit Price Total
1 Paracetamol Tablets 500mg 100 BTH-4471 12-Mar-27 40 150.00 6000.00
2 Amoxicillin Capsules 250mg 50 BTH-4472 04-Jun-27 25 250.00 6250.00
3 Oral Rehydration Salts 20 BTH-4473 09-Sep-26 100 75.50 7550.00
4 Ringers Lactate IV Fluid BTH-4474 21-Dec-27 20 1200.00 24000.00

Total Amount 43800.00
Tax % 0.00
`;

describe('parseInvoiceText on SINGLE_BLOCK output', () => {
  const result = parseInvoiceText(INVOICE);

  it('finds every priced row', () => {
    expect(result.items).toHaveLength(4);
    expect(result.items.map((i) => i.row)).toEqual([1, 2, 3, 4]);
  });

  it('reads quantities and prices', () => {
    expect(result.items[0]).toMatchObject({
      quantity: 40,
      unit_price: 150,
      total_price: 6000,
    });
    expect(result.items[1]).toMatchObject({ quantity: 25, unit_price: 250 });
    expect(result.items[2]).toMatchObject({ quantity: 100, unit_price: 75.5 });
  });

  it('reads batch numbers and normalises expiry to ISO', () => {
    expect(result.items[0].batch_number).toBe('BTH-4471');
    expect(result.items[0].expiry_date).toBe('2027-03-12');
    expect(result.items[2].expiry_date).toBe('2026-09-09');
  });

  it('keeps the description free of the surrounding columns', () => {
    expect(result.items[0].description).toContain('Paracetamol');
    expect(result.items[0].description).not.toContain('BTH-4471');
    expect(result.items[0].description).not.toContain('12-Mar-27');
  });

  it('scrapes the invoice and reference numbers off the header', () => {
    expect(result.invoiceNumber).toBe('INV-20981');
    expect(result.refNumber).toBe('SRIV/KN/0412');
  });

  it('stops at the totals footer rather than parsing it as a row', () => {
    expect(result.items.every((i) => !/total/i.test(i.description))).toBe(true);
  });
});

describe('parseInvoiceText on input it does not recognise', () => {
  // The handwritten-requisition case. Returning zero rows here is CORRECT — it
  // is the signal the caller uses to fall through to Pass B. What was wrong was
  // reporting it to the operator as "try a clearer scan".
  it('returns no rows for a list with no expiry column', () => {
    const result = parseInvoiceText('1) ORS 100\n2) Inj Ceftriazone 40 or 50\n3, Water for Inj 100');
    expect(result.items).toEqual([]);
  });

  it('returns no rows for OCR debris', () => {
    const result = parseInvoiceText("HO 0 &rSO 15 (efhragene '\naC 28 Cream Neurgegic");
    expect(result.items).toEqual([]);
  });

  it('returns no rows for empty input', () => {
    expect(parseInvoiceText('').items).toEqual([]);
  });
});
