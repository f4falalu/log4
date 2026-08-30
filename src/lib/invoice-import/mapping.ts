/**
 * Column mapping for invoice documents.
 *
 * Lifted out of the upload form so the resolution rules below can be tested
 * directly — they are subtle enough that getting them wrong produces a
 * confident, complete-looking mapping pointing at the wrong columns, which is
 * far worse than a mapping that visibly fails.
 *
 * Mirrors src/lib/requisition-import/mapping.ts, which does the same job for
 * requisitions. The two field sets differ (invoices carry prices, requisitions
 * carry handling), so they stay separate dictionaries rather than one union.
 */

/** Field key -> column index, as a string. `undefined` means "not mapped". */
export interface ColumnMapping {
  description?: string;
  quantity?: string;
  unit_price?: string;
  serial_number?: string;
  category?: string;
  weight_kg?: string;
  volume_m3?: string;
  batch_number?: string;
  mfg_date?: string;
  expiry_date?: string;
}

export type InvoiceFieldKey = keyof ColumnMapping;

/**
 * Header synonyms per field, normalised to lowercase alphanumerics.
 *
 * Ordering matters twice over: fields are resolved top to bottom, and within a
 * field the earlier synonym wins — which is how "unitprice" claims a column
 * ahead of a bare "price".
 */
export const HEADER_PATTERNS: Record<InvoiceFieldKey, readonly string[]> = {
  description: [
    'description', 'itemdescription', 'productdescription', 'itemname', 'productname',
    'product', 'item', 'desc', 'name', 'commodity', 'drug', 'particulars',
  ],
  // No bare 'no' here: with substring matching it would claim an "S/No" column,
  // which is a line number, not a quantity.
  quantity: ['quantity', 'qty', 'quantitysupplied', 'qtysupplied', 'amount', 'count'],
  unit_price: ['unitprice', 'unitcost', 'priceperunit', 'price', 'cost', 'rate'],
  serial_number: ['serialnumber', 'serialno', 'productcode', 'serial', 'sku', 'code', 'sn'],
  category: ['category', 'itemtype', 'type', 'class'],
  weight_kg: ['weightkg', 'weightinkg', 'grossweight', 'weight', 'wt'],
  volume_m3: ['volumem3', 'cbm', 'volume', 'vol'],
  batch_number: ['batchnumber', 'batchno', 'batch', 'lotnumber', 'lot'],
  mfg_date: ['mfgdate', 'manufacturingdate', 'productiondate', 'proddate', 'mfg'],
  expiry_date: ['expirydate', 'expirationdate', 'expdate', 'expiry', 'exp'],
};

/**
 * Flat synonym set for header-row detection on OCR output, where — unlike a
 * spreadsheet — there is no guarantee the first row is the header. Shares
 * HEADER_PATTERNS with auto-mapping so a new synonym improves both at once.
 */
export const ALL_INVOICE_SYNONYMS: ReadonlySet<string> = new Set(
  Object.values(HEADER_PATTERNS).flat(),
);

const normaliseHeader = (header: string) => header.toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Auto-detect a column mapping from header text.
 *
 * Three rules, each of which exists because its absence produced a wrong
 * mapping on a real file:
 *
 *   Blank headers are skipped. A header normalising to "" satisfied
 *   `pattern.includes(column)` for every pattern, so one unlabelled column — an
 *   unnamed row-number column, which is very common — captured *every* field at
 *   index 0.
 *
 *   Exact matches resolve before any substring match, across all fields, so a
 *   column literally called "Unit Price" cannot lose to "Price Total" on column
 *   order alone. Each column is claimed once, so two fields never share one.
 *
 *   Matching is one-directional: the column must contain the pattern, never the
 *   reverse. The reverse made a column called "Unit" satisfy the pattern
 *   "unitprice" and become the price column. Abbreviations needing the other
 *   direction ('desc') are listed explicitly instead.
 */
export function autoDetectMapping(headers: string[]): ColumnMapping {
  const mapping: ColumnMapping = {};
  const normalised = headers.map(normaliseHeader);
  const claimed = new Set<number>();

  const assign = (matches: (column: string, pattern: string) => boolean) => {
    for (const field of Object.keys(HEADER_PATTERNS) as InvoiceFieldKey[]) {
      if (mapping[field] !== undefined) continue;

      for (const pattern of HEADER_PATTERNS[field]) {
        const index = normalised.findIndex(
          (column, i) => column !== '' && !claimed.has(i) && matches(column, pattern),
        );
        if (index !== -1) {
          mapping[field] = String(index);
          claimed.add(index);
          break;
        }
      }
    }
  };

  assign((column, pattern) => column === pattern);
  assign((column, pattern) => column.includes(pattern));

  return mapping;
}
