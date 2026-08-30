import { describe, expect, it } from 'vitest';
import { classifyFile, rejectionReason, SUPPORTED_ACCEPT } from '..';

function file(name: string, type = ''): File {
  return new File([new Uint8Array([1, 2, 3])], name, { type });
}

describe('classifyFile', () => {
  it('accepts every format the importer can read', () => {
    expect(classifyFile(file('a.csv'))).toBe('csv');
    expect(classifyFile(file('a.xlsx'))).toBe('xlsx');
    expect(classifyFile(file('a.pdf'))).toBe('pdf');
    expect(classifyFile(file('a.docx'))).toBe('docx');
    expect(classifyFile(file('a.png'))).toBe('image');
    expect(classifyFile(file('a.jpg'))).toBe('image');
    expect(classifyFile(file('a.jpeg'))).toBe('image');
    expect(classifyFile(file('a.webp'))).toBe('image');
    expect(classifyFile(file('a.bmp'))).toBe('image');
  });

  // .xls used to be rejected outright, which turned three readable flavours
  // (HTML-table export, renamed .xlsx, delimited text) into a dead end.
  it('routes .xls to the workbook reader rather than rejecting it', () => {
    expect(classifyFile(file('report.xls'))).toBe('xlsx');
    expect(classifyFile(file('report.XLS'))).toBe('xlsx');
  });

  it('rejects the formats no browser can decode', () => {
    expect(classifyFile(file('a.doc'))).toBeNull();
    expect(classifyFile(file('a.tif'))).toBeNull();
    expect(classifyFile(file('a.tiff'))).toBeNull();
    expect(classifyFile(file('a.heic'))).toBeNull();
    expect(classifyFile(file('a.ods'))).toBeNull();
    expect(classifyFile(file('a.zip'))).toBeNull();
  });

  it('falls back to MIME when the extension is missing', () => {
    expect(classifyFile(file('scan', 'image/png'))).toBe('image');
    expect(classifyFile(file('doc', 'application/pdf'))).toBe('pdf');
    // Undecodable types must not slip through the image/* branch.
    expect(classifyFile(file('scan', 'image/tiff'))).toBeNull();
    expect(classifyFile(file('photo', 'image/heic'))).toBeNull();
  });
});

describe('rejectionReason', () => {
  it('says what to do next, not just that it failed', () => {
    expect(rejectionReason(file('plan.doc'))).toContain('.docx');
    expect(rejectionReason(file('scan.tiff'))).toMatch(/PNG or JPG/);
    expect(rejectionReason(file('photo.heic'))).toMatch(/JPG or PNG/);
    expect(rejectionReason(file('sheet.ods'))).toContain('.xlsx');
  });
});

describe('SUPPORTED_ACCEPT', () => {
  // The whole point of listing a rejected extension is that the OS file dialog
  // shows the file, so classify.ts gets a chance to explain it.
  it('offers the formats users bring, including the ones we explain away', () => {
    for (const ext of ['.pdf', '.png', '.jpg', '.jpeg', '.docx', '.xlsx', '.xls', '.csv', '.doc']) {
      expect(SUPPORTED_ACCEPT.split(',')).toContain(ext);
    }
  });
});
