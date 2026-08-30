/**
 * Container sniffing is the whole reason `.xls` uploads can work at all, so it
 * is tested against each flavour a real upload turns out to be.
 */

import { describe, expect, it } from 'vitest';
import { sniffSheetContainer } from '../legacy-sheet';

function blob(bytes: number[] | string): File {
  const data = typeof bytes === 'string'
    ? new TextEncoder().encode(bytes)
    : new Uint8Array(bytes);
  return new File([data], 'report.xls', { type: 'application/vnd.ms-excel' });
}

describe('sniffSheetContainer', () => {
  it('recognises a true OLE2 binary workbook', async () => {
    expect(await sniffSheetContainer(blob([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00])))
      .toBe('ole2');
  });

  it('recognises an .xlsx that was given an .xls name', async () => {
    expect(await sniffSheetContainer(blob([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00])))
      .toBe('zip');
  });

  it('recognises the HTML-table export that web systems label .xls', async () => {
    expect(await sniffSheetContainer(blob('<html><body><table><tr><td>ORS</td></tr></table>')))
      .toBe('html');
    expect(await sniffSheetContainer(blob('<!DOCTYPE html><table></table>'))).toBe('html');
    // Some exporters lead with a charset meta or an XML prolog instead.
    expect(await sniffSheetContainer(blob('<meta charset="utf-8"><table></table>'))).toBe('html');
    expect(await sniffSheetContainer(blob('<?xml version="1.0"?><Workbook/>'))).toBe('html');
  });

  it('looks past a BOM and leading whitespace', async () => {
    const bom = [0xef, 0xbb, 0xbf];
    const html = Array.from(new TextEncoder().encode('\n  <table><tr><td>x</td></tr></table>'));
    expect(await sniffSheetContainer(blob([...bom, ...html]))).toBe('html');
  });

  it('falls through to delimited text', async () => {
    expect(await sniffSheetContainer(blob('description,quantity\nORS,100\n'))).toBe('text');
    expect(await sniffSheetContainer(blob('description\tquantity\nORS\t100\n'))).toBe('text');
  });

  it('does not mistake a table mentioned in prose for markup', async () => {
    // The HTML check looks for a `<table` tag, not for the word — a data cell
    // that happens to say "table" must not divert the file to the DOM parser.
    expect(await sniffSheetContainer(blob('Item,Note\nORS,see table 3\n'))).toBe('text');
  });
});
