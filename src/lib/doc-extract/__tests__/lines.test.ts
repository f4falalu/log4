/**
 * The fixtures here are transcribed from a real DRF requisition note (a
 * handwritten PHC list, numbered 1-26). That document is the reason this module
 * exists, so it is the thing the tests assert against.
 */

import { describe, expect, it } from 'vitest';
import { expandListGrid, isDegenerateGrid, parseListLine } from '../lines';

describe('parseListLine', () => {
  it('splits an ordinal, name and trailing count', () => {
    expect(parseListLine('1) ORS 100')).toEqual({
      ordinal: 1,
      name: 'ORS',
      quantity: 100,
      unit: null,
      note: null,
    });
  });

  it('accepts the comma and bare-number ordinal styles on the same page', () => {
    expect(parseListLine('3, Water for Inj 100')).toMatchObject({ ordinal: 3, quantity: 100 });
    expect(parseListLine('16 IVF R/Lactate 20')).toMatchObject({
      ordinal: 16,
      name: 'IVF R/Lactate',
      quantity: 20,
    });
    expect(parseListLine('(2) Neurogesic Cream 20')).toMatchObject({ ordinal: 2, quantity: 20 });
  });

  it('keeps a pack unit and its count apart from the name', () => {
    expect(parseListLine('12 Inj pcm 10 packet')).toEqual({
      ordinal: 12,
      name: 'Inj pcm',
      quantity: 10,
      unit: 'packet',
      note: null,
    });
    expect(parseListLine('5, Tabs pcm 2 tin')).toMatchObject({
      name: 'Tabs pcm',
      quantity: 2,
      unit: 'tin',
    });
  });

  it('reads a bracketed count', () => {
    expect(parseListLine('17 Syringe 5cc (2)')).toEqual({
      ordinal: 17,
      name: 'Syringe 5cc',
      quantity: 2,
      unit: null,
      note: null,
    });
    expect(parseListLine('26, IVF N/Saline (20)')).toMatchObject({ quantity: 20 });
  });

  it('reads a bracketed count that precedes its unit', () => {
    expect(parseListLine('25, Surgical glove (1) pack')).toMatchObject({
      name: 'Surgical glove',
      quantity: 1,
      unit: 'pack',
    });
  });

  it('takes the lower bound of an "or" range and records the ambiguity', () => {
    expect(parseListLine('2) Inj Ceftriazone 40 or 50')).toEqual({
      ordinal: 2,
      name: 'Inj Ceftriazone',
      quantity: 40,
      unit: null,
      note: 'written as "40 or 50"',
    });
    expect(parseListLine('4, Caps Amoxil 500mg 4 or 5 packet')).toEqual({
      ordinal: 4,
      name: 'Caps Amoxil 500mg',
      quantity: 4,
      unit: 'packet',
      note: 'written as "4 or 5"',
    });
  });

  // The whole point of STRENGTH_SUFFIX: a dose is not an order quantity.
  it('never mistakes a dose for a quantity', () => {
    expect(parseListLine('11 Tabs Ciproxin 500mg')).toEqual({
      ordinal: 11,
      name: 'Tabs Ciproxin 500mg',
      quantity: null,
      unit: null,
      note: null,
    });
    expect(parseListLine('21 Tabs losartan 50mg 10 packet')).toMatchObject({
      name: 'Tabs losartan 50mg',
      quantity: 10,
      unit: 'packet',
    });
    expect(parseListLine('20 Tabs Amlodipine 5mg 10 packet')).toMatchObject({
      name: 'Tabs Amlodipine 5mg',
      quantity: 10,
      unit: 'packet',
    });
  });

  it('handles a dose written with a space before its unit', () => {
    expect(parseListLine('9 Sus Acipep 500 mg')).toMatchObject({
      name: 'Sus Acipep 500 mg',
      quantity: null,
    });
  });

  it('gives back a trailing unit that has no count in front of it', () => {
    expect(parseListLine('7 Surgical glove pack')).toEqual({
      ordinal: 7,
      name: 'Surgical glove pack',
      quantity: null,
      unit: null,
      note: null,
    });
  });

  it('rejects lines with no recoverable name', () => {
    expect(parseListLine('')).toBeNull();
    expect(parseListLine('   ')).toBeNull();
    expect(parseListLine('42')).toBeNull();
    expect(parseListLine('12 34')).toBeNull();
  });

  it('parses an unnumbered line', () => {
    expect(parseListLine('Cromic Cat Gut 10')).toEqual({
      ordinal: null,
      name: 'Cromic Cat Gut',
      quantity: 10,
      unit: null,
      note: null,
    });
  });
});

describe('isDegenerateGrid', () => {
  it('is true for one cell per row', () => {
    expect(isDegenerateGrid([['1) ORS 100'], ['2) Envelope 10']])).toBe(true);
  });

  it('is false for a real table', () => {
    expect(
      isDegenerateGrid([
        ['Item', 'Qty', 'Unit'],
        ['ORS', '100', 'sachet'],
        ['Envelope', '10', 'pack'],
      ]),
    ).toBe(false);
  });
});

describe('expandListGrid', () => {
  // Transcription of the attached note, as OCR/PDF text extraction would leave
  // it: one cell per visual line, no columns.
  const NOTE = [
    ['DRF HAUSAWA PHC TARAUNI'],
    ['1) ORS 100'],
    ['2) Inj Ceftriazone 40 or 50'],
    ['3, Neurogesic Cream 20'],
    ['4, Water for Inj 100'],
    ['5, Sus Amoxil 20'],
    ['6, Caps Amoxil 500mg 4 or 5 packet'],
    ['7 Tabs pcm 2 tin'],
    ['8, envelop 10'],
    ['9, Syr pcm 20'],
    ['10 Syr Vit C 20'],
    ['11 Tabs Ciproxin 500mg'],
    ['12 Inj pcm 10 packet'],
    ['13 Tabs Piriton 1 tin'],
    ['14 Tabs Vit C 1 tin'],
    ['15 Caps Maxiron 10 packet'],
    ['16 IVF R/Lactate 20'],
    ['17 Syringe 5cc (2)'],
    ['18 Syringe 2cc (1)'],
    ['19 Syringe 10cc (1)'],
    ['20 Tabs Amlodipine 5mg 10 packet'],
    ['21 Tabs losartan 50mg 10 packet'],
    ['22 Caps omeprazole 10'],
    ['23 Inj hydrocortisone 10'],
    ['24 Cromic Cat Gut 10'],
    ['25, Surgical glove (1) pack'],
    ['26, IVF N/Saline (20)'],
  ];

  it('turns the note into a mappable grid', () => {
    const grid = expandListGrid(NOTE);
    expect(grid).not.toBeNull();
    expect(grid!.strategy).toBe('list-lines');
    expect(grid!.headerRowIndex).toBe(0);
    expect(grid!.cells[0]).toEqual(['#', 'Item', 'Quantity', 'Unit', 'Note']);
  });

  it('recovers a quantity for every numbered line that carried one', () => {
    const rows = expandListGrid(NOTE)!.cells.slice(1);
    // 26 items plus the banner, which parses as a name-only row.
    const withQty = rows.filter((r) => r[2] !== '');
    expect(withQty.length).toBe(25);

    const byOrdinal = new Map(rows.filter((r) => r[0]).map((r) => [Number(r[0]), r]));
    expect(byOrdinal.get(1)).toEqual(['1', 'ORS', '100', '', '']);
    expect(byOrdinal.get(12)).toEqual(['12', 'Inj pcm', '10', 'packet', '']);
    expect(byOrdinal.get(17)).toEqual(['17', 'Syringe 5cc', '2', '', '']);
    // The one line on the page with a dose but no count stays quantity-less
    // rather than requisitioning 500 packets of Ciproxin.
    expect(byOrdinal.get(11)).toEqual(['11', 'Tabs Ciproxin 500mg', '', '', '']);
  });

  it('declines a page of prose', () => {
    expect(
      expandListGrid([
        ['This delivery note confirms receipt of the goods listed overleaf.'],
        ['Please sign and return one copy to the storekeeper.'],
        ['Any discrepancy must be reported within seven days.'],
      ]),
    ).toBeNull();
  });

  it('declines an empty grid', () => {
    expect(expandListGrid([])).toBeNull();
    expect(expandListGrid([[''], ['  ']])).toBeNull();
  });
});
