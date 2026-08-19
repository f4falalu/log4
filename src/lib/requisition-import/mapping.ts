/**
 * Column mapping and row building for requisition documents.
 *
 * HEADER_SYNONYMS is the single source of truth for two things: auto-detecting
 * which column holds which field, and scoring which row is the header row
 * (see detectHeaderRow in doc-extract/layout.ts). Keeping one dictionary means
 * a new synonym improves both at once.
 */

import type { ColumnMapping, FieldDefinition, FieldKey, RequisitionImportRow } from './types';

export const FIELD_DEFINITIONS: readonly FieldDefinition[] = [
  { key: 'item_name', label: 'Item Name', required: true },
  {
    key: 'facility_name',
    label: 'Facility',
    required: false,
    hint: 'Set when one sheet covers several facilities — creates one requisition each',
  },
  { key: 'quantity', label: 'Quantity', required: true, hint: 'Prefers the requested quantity' },
  { key: 'product_code', label: 'Product Code', required: false, hint: 'Improves matching accuracy' },
  { key: 'unit', label: 'Unit', required: false },
  { key: 'unit_price', label: 'Unit Price', required: false },
  { key: 'weight_kg', label: 'Weight (kg)', required: false },
  { key: 'volume_m3', label: 'Volume (m³)', required: false },
  { key: 'temperature_required', label: 'Temp. Control', required: false },
  { key: 'handling_instructions', label: 'Instructions', required: false },
] as const;

export const REQUIRED_FIELD_KEYS: readonly FieldKey[] = FIELD_DEFINITIONS.filter(
  (f) => f.required,
).map((f) => f.key);

/**
 * Header synonyms per field, normalised to lowercase alphanumerics.
 *
 * Ordering within a list matters: earlier entries win, which is how
 * "qty requested" beats a bare "qty" when both columns exist.
 */
export const HEADER_SYNONYMS: Record<FieldKey, readonly string[]> = {
  item_name: [
    'itemname', 'itemdescription', 'productname', 'productdescription', 'description',
    'commodity', 'commodityname', 'item', 'product', 'drug', 'drugname', 'name',
  ],
  /**
   * Listed before `item_name` is scored is NOT what protects this — the exact
   * pass in autoDetectMapping runs across every field before any substring pass
   * does, and claims the column. That ordering is load bearing: without a
   * `facility_name` field at all, `item_name`'s substring synonym 'name' used to
   * swallow a "SiteName" column ('sitename'.includes('name')), and a bulk plan
   * imported facility names as though they were products — silently, with a
   * complete-looking mapping.
   */
  facility_name: [
    'facilityname', 'sitename', 'facility', 'site', 'healthfacility', 'sitefacility',
    'facilityprofile', 'servicedeliverypoint', 'sdp', 'outlet', 'destination',
  ],
  product_code: [
    'productcode', 'itemcode', 'code', 'sku', 'serialnumber', 'serialno', 'itemno',
    'productid', 'materialcode', 'ndc',
  ],
  quantity: [
    'quantityrequested', 'qtyrequested', 'qtyreq', 'requestedquantity', 'quantityrequired',
    'qtyrequired', 'quantityordered', 'qtyordered', 'quantity', 'qty', 'units', 'amount', 'count',
  ],
  unit: ['unitofmeasure', 'unitpack', 'packsize', 'uom', 'unit', 'measurement', 'pack'],
  unit_price: ['unitprice', 'priceperunit', 'rate', 'price', 'cost', 'unitcost'],
  weight_kg: ['weightkg', 'grossweight', 'weightinkg', 'weight', 'mass', 'wt'],
  volume_m3: ['volumem3', 'cubicmeter', 'cbm', 'volume', 'vol'],
  temperature_required: [
    'temperaturerequired', 'temprequired', 'tempcontrol', 'coldchain', 'refrigerated',
    'temperature', 'coldstorage',
  ],
  handling_instructions: [
    'handlinginstructions', 'specialinstructions', 'instructions', 'handling', 'remarks',
    'comment', 'comments', 'notes',
  ],
};

/**
 * Columns that must never be auto-mapped to `quantity`.
 *
 * A requisition sheet routinely carries stock-on-hand, issued and balance
 * columns alongside the requested quantity. Auto-mapping one of those would
 * silently requisition the wrong number, so they are excluded from detection
 * and left for the user to map deliberately if they really mean it.
 */
const QUANTITY_DECOYS: readonly string[] = [
  'stockonhand', 'soh', 'balance', 'closingbalance', 'openingbalance', 'onhand',
  'qtyissued', 'quantityissued', 'issued', 'qtyreceived', 'quantityreceived', 'received',
  'qtyreturned', 'quantityreturned', 'returned', 'stock', 'available', 'amc',
  'consumption', 'totalprice', 'totalcost', 'totalvalue',
];

/** Flat synonym set for header-row detection. */
export const ALL_HEADER_SYNONYMS: ReadonlySet<string> = new Set([
  ...Object.values(HEADER_SYNONYMS).flat(),
  ...QUANTITY_DECOYS,
]);

const normaliseHeader = (h: string) => h.toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Auto-detect a column mapping from header text.
 *
 * Matching is exact-first then substring, so a column literally called
 * "Quantity" is preferred over one called "Quantity Issued" for the quantity
 * field, and each column is claimed by at most one field.
 */
export function autoDetectMapping(headers: string[]): ColumnMapping {
  const normalised = headers.map(normaliseHeader);
  const mapping: ColumnMapping = {};
  const claimed = new Set<number>();

  const tryAssign = (field: FieldKey, predicate: (col: string, syn: string) => boolean): boolean => {
    for (const synonym of HEADER_SYNONYMS[field]) {
      for (let i = 0; i < normalised.length; i++) {
        if (claimed.has(i) || !normalised[i]) continue;
        // Never let a decoy column become the quantity.
        if (field === 'quantity' && QUANTITY_DECOYS.includes(normalised[i])) continue;
        if (predicate(normalised[i], synonym)) {
          mapping[field] = i;
          claimed.add(i);
          return true;
        }
      }
    }
    return false;
  };

  // Pass 1: exact header == synonym, for every field.
  for (const { key } of FIELD_DEFINITIONS) {
    tryAssign(key, (col, syn) => col === syn);
  }
  // Pass 2: substring, only for fields still unmapped.
  for (const { key } of FIELD_DEFINITIONS) {
    if (mapping[key] === undefined || mapping[key] === null) {
      tryAssign(key, (col, syn) => col.includes(syn) || syn.includes(col));
    }
  }

  return mapping;
}

/** True when every required field has a column. */
export function isMappingComplete(mapping: ColumnMapping): boolean {
  return REQUIRED_FIELD_KEYS.every((key) => {
    const value = mapping[key];
    return value !== undefined && value !== null;
  });
}

/**
 * Parse a quantity, resisting locale traps.
 *
 * `parseFloat('1.200'.replace(/,/g,''))` is 1.2, but on a requisition sheet
 * "1.200" is virtually always 1200 (dot as a thousands separator). We treat a
 * value as thousands-grouped when it matches the grouping pattern exactly, and
 * otherwise take it at face value.
 */
export function parseQuantity(raw: string): { value: number | undefined; ambiguous: boolean } {
  const text = raw.trim();
  if (!text) return { value: undefined, ambiguous: false };

  const cleaned = text.replace(/[^\d.,-]/g, '');
  if (!cleaned) return { value: undefined, ambiguous: false };

  // 1.200 / 12.345.678 -> dot grouping. Ambiguous only when there is a single
  // group of exactly 3 digits, where "1.200" could conceivably be 1.2.
  if (/^-?\d{1,3}(\.\d{3})+$/.test(cleaned)) {
    return { value: Number(cleaned.replace(/\./g, '')), ambiguous: /^-?\d{1,3}\.\d{3}$/.test(cleaned) };
  }
  // 1,200 / 1,234,567 -> comma grouping.
  if (/^-?\d{1,3}(,\d{3})+$/.test(cleaned)) {
    return { value: Number(cleaned.replace(/,/g, '')), ambiguous: false };
  }
  // 1.234,56 -> European decimal comma.
  if (/^-?\d{1,3}(\.\d{3})*,\d+$/.test(cleaned)) {
    return { value: Number(cleaned.replace(/\./g, '').replace(',', '.')), ambiguous: false };
  }

  const value = Number(cleaned.replace(/,/g, ''));
  return { value: Number.isNaN(value) ? undefined : value, ambiguous: false };
}

function parseDecimal(raw: string): number | undefined {
  const text = raw.trim();
  if (!text) return undefined;
  const value = Number(text.replace(/[^\d.-]/g, ''));
  return Number.isNaN(value) ? undefined : value;
}

const TRUTHY = new Set(['true', 'yes', 'y', '1', 'required', 'cold', 'coldchain']);

/** Validate a row, producing the flags the review UI renders. */
export function validateRow(
  row: Omit<RequisitionImportRow, 'isValid' | 'errors'>,
): RequisitionImportRow {
  const errors: string[] = [];
  if (!row.item_name?.trim()) errors.push('Missing item name');
  if (!(row.quantity > 0)) errors.push('Invalid quantity');
  return { ...row, isValid: errors.length === 0, errors };
}

/** Build requisition rows from one extracted section. */
export function buildRowsFromSection(params: {
  sectionId: string;
  sourceLabel: string;
  dataRows: string[][];
  mapping: ColumnMapping;
}): RequisitionImportRow[] {
  const { sectionId, sourceLabel, dataRows, mapping } = params;

  const cell = (row: string[], key: FieldKey): string => {
    const index = mapping[key];
    if (index === undefined || index === null) return '';
    return (row[index] ?? '').trim();
  };

  return dataRows.map((row, i) =>
    validateRow({
      uid: `${sectionId}:${i}`,
      sectionId,
      sourceLabel,
      rawCells: row,
      item_name: cell(row, 'item_name'),
      facility_name: cell(row, 'facility_name') || undefined,
      product_code: cell(row, 'product_code') || undefined,
      quantity: parseQuantity(cell(row, 'quantity')).value ?? 0,
      unit: cell(row, 'unit') || 'units',
      unit_price: parseDecimal(cell(row, 'unit_price')),
      weight_kg: parseDecimal(cell(row, 'weight_kg')),
      volume_m3: parseDecimal(cell(row, 'volume_m3')),
      temperature_required: TRUTHY.has(cell(row, 'temperature_required').toLowerCase()),
      handling_instructions: cell(row, 'handling_instructions') || undefined,
    }),
  );
}

/** Re-apply a saved user edit on top of a freshly built row, then re-validate. */
export function applyRowEdit(
  row: RequisitionImportRow,
  edit: Partial<RequisitionImportRow>,
): RequisitionImportRow {
  const merged = { ...row, ...edit };
  return validateRow({
    ...merged,
    quantity: Number(merged.quantity) || 0,
    unit: merged.unit || 'units',
  });
}
