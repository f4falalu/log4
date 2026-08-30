import { describe, expect, it } from 'vitest';
import { autoDetectMapping } from '../mapping';

/** Resolve a mapping back to header text, which is what the assertions read on. */
function mapped(headers: string[]): Record<string, string> {
  const mapping = autoDetectMapping(headers);
  return Object.fromEntries(
    Object.entries(mapping).map(([field, index]) => [field, headers[Number(index)]]),
  );
}

describe('autoDetectMapping', () => {
  it('maps the download template exactly', () => {
    expect(
      mapped([
        'description', 'quantity', 'unit_price', 'serial_number',
        'category', 'weight_kg', 'volume_m3', 'batch_number',
      ]),
    ).toEqual({
      description: 'description',
      quantity: 'quantity',
      unit_price: 'unit_price',
      serial_number: 'serial_number',
      category: 'category',
      weight_kg: 'weight_kg',
      volume_m3: 'volume_m3',
      batch_number: 'batch_number',
    });
  });

  it('maps a typical supplier invoice export', () => {
    expect(
      mapped([
        'S/No', 'Item Description', 'Pack Size', 'Batch No',
        'Expiry Date', 'Qty', 'Unit Price', 'Total',
      ]),
    ).toMatchObject({
      description: 'Item Description',
      quantity: 'Qty',
      unit_price: 'Unit Price',
      batch_number: 'Batch No',
      expiry_date: 'Expiry Date',
    });
  });

  // A blank header used to satisfy every pattern, so one unlabelled column
  // captured every field at index 0 and the mapping looked complete.
  it('ignores blank headers instead of letting them claim every field', () => {
    expect(mapped(['', 'Description', 'Qty', 'Unit Price'])).toEqual({
      description: 'Description',
      quantity: 'Qty',
      unit_price: 'Unit Price',
    });
  });

  // "unitprice".includes("unit") is true, which is why one-directional matching
  // matters: a stock unit column is not a price column.
  it('does not turn a Unit column into the price column', () => {
    const result = mapped(['Item', 'Unit', 'Qty']);
    expect(result).toEqual({ description: 'Item', quantity: 'Qty' });
    expect(result.unit_price).toBeUndefined();
  });

  it('prefers an exact header over an earlier partial one', () => {
    expect(mapped(['Product', 'Price Total', 'Unit Price', 'Qty'])).toMatchObject({
      unit_price: 'Unit Price',
    });
  });

  it('never assigns one column to two fields', () => {
    const headers = ['Item', 'Qty', 'Price'];
    const mapping = autoDetectMapping(headers);
    const used = Object.values(mapping);
    expect(new Set(used).size).toBe(used.length);
  });

  it('maps the reconstructed grid a photographed list produces', () => {
    // The headers doc-extract/lines.ts synthesises for a column-less page.
    expect(mapped(['#', 'Item', 'Quantity', 'Unit', 'Note'])).toEqual({
      description: 'Item',
      quantity: 'Quantity',
    });
  });

  it('returns nothing for headers it cannot recognise', () => {
    expect(autoDetectMapping(['', '', ''])).toEqual({});
    expect(autoDetectMapping([])).toEqual({});
  });
});
