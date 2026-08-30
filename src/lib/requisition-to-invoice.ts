/**
 * The one place a requisition becomes an invoice payload.
 *
 * Four paths need this mapping — the Ready Request wizard, one-click Generate,
 * bulk generate, and auto-create on approval. They all call this function so
 * they cannot diverge; the SQL side (create_invoice_with_items) deliberately
 * takes a payload rather than building one, for the same reason.
 *
 * Pure: no React, no supabase. Callers fetch, this maps.
 */

import type { ItemCategory } from '@/types/items';
import type { InvoiceFormData, InvoiceLineItem } from '@/types/invoice';
import type { RequisitionItem } from '@/types/requisitions';

export const INVOICE_PROVENANCE_PREFIX = 'Created from requisition ';

/** The subset of an `items` row the builder enriches from. Real DB column names. */
export interface CatalogFields {
  id: string;
  category?: string | null;
  unit_pack?: string | null;
  unit_price?: number | null;
  weight_kg?: number | null;
  volume_m3?: number | null;
  serial_number?: string | null;
  program?: string | null;
}

/**
 * Only the header fields the builder reads.
 *
 * Nullable rather than optional on the loose fields: callers pass raw Supabase
 * rows, where an unset text column is `null`, not `undefined`.
 */
export interface RequisitionHeader {
  id: string;
  requisition_number: string;
  facility_id: string;
  warehouse_id: string;
  sriv_number?: string | null;
  program?: string | null;
  purpose?: string | null;
}

export interface BuildInvoicePayloadInput {
  requisition: RequisitionHeader;
  items: RequisitionItem[];
  /** item_id -> catalog row. Omit to skip enrichment. */
  catalog?: Map<string, CatalogFields>;
  workspaceId: string;
  /** The wizard lets the user pick a different source warehouse. */
  warehouseIdOverride?: string;
  packagingRequired?: boolean;
  invoiceNumber?: string;
  extraNote?: string;
}

export interface InvoiceTotals {
  totalPrice: number;
  totalWeightKg: number;
  totalVolumeM3: number;
}

export interface SkippedLine {
  itemName: string;
  reason: string;
}

export interface BuiltInvoicePayload {
  formData: InvoiceFormData;
  totals: InvoiceTotals;
  /** Rows deliberately dropped — surfaced to the user, never swallowed. */
  skipped: SkippedLine[];
}

type DraftLineItem = Omit<InvoiceLineItem, 'id' | 'invoice_id'>;

const round = (value: number, dp: number): number => {
  const factor = 10 ** dp;
  return Math.round((value + Number.EPSILON) * factor) / factor;
};

/**
 * Totals over line items.
 *
 * weight and volume are PER UNIT on both requisition_items and
 * invoice_line_items, so they must be multiplied by quantity here. The previous
 * inline reducers in useInvoices summed the raw per-unit values, which
 * understated every invoice's weight.
 */
export function computeInvoiceTotals(
  items: Pick<DraftLineItem, 'quantity' | 'unit_price' | 'weight_kg' | 'volume_m3' | 'total_price'>[],
): InvoiceTotals {
  let totalPrice = 0;
  let totalWeightKg = 0;
  let totalVolumeM3 = 0;

  for (const item of items) {
    const quantity = Number(item.quantity) || 0;
    totalPrice += Number(item.total_price) || 0;
    totalWeightKg += (Number(item.weight_kg) || 0) * quantity;
    totalVolumeM3 += (Number(item.volume_m3) || 0) * quantity;
  }

  return {
    totalPrice: round(totalPrice, 2),
    totalWeightKg: round(totalWeightKg, 2),
    totalVolumeM3: round(totalVolumeM3, 4),
  };
}

export function requisitionProvenanceNote(req: RequisitionHeader, extra?: string): string {
  const reference = req.sriv_number || req.requisition_number;
  const base = `${INVOICE_PROVENANCE_PREFIX}${reference}`;
  return extra ? `${base}\n${extra}` : base;
}

/**
 * Map a requisition and its lines into an invoice payload.
 *
 * Notable decisions:
 * - `unit` -> `unit_pack`: invoice_line_items has no `unit` column.
 * - quantity prefers `qty_issued` when set, because an invoice states what is
 *   actually being issued. It is null on ordinary requisitions, so this is a
 *   no-op for them.
 * - batch/mfg/expiry are deliberately NOT copied from the catalog: they are
 *   lot-specific, and stamping a catalog row's lot onto an invoice would be
 *   wrong. They belong to packing/dispatch.
 */
export function buildInvoicePayloadFromRequisition(
  input: BuildInvoicePayloadInput,
): BuiltInvoicePayload {
  const {
    requisition,
    items,
    catalog,
    workspaceId,
    warehouseIdOverride,
    packagingRequired,
    invoiceNumber,
    extraNote,
  } = input;

  const skipped: SkippedLine[] = [];
  const lineItems: DraftLineItem[] = [];

  for (const item of items) {
    const description = (item.item_name ?? '').trim();
    if (!description) {
      skipped.push({ itemName: '(unnamed)', reason: 'missing item name' });
      continue;
    }

    const quantity =
      item.qty_issued != null && item.qty_issued > 0 ? item.qty_issued : item.quantity;
    if (!(quantity > 0)) {
      skipped.push({ itemName: description, reason: 'quantity is zero' });
      continue;
    }

    const match = item.item_id ? catalog?.get(item.item_id) : undefined;
    const unitPrice = item.unit_price ?? match?.unit_price ?? 0;

    lineItems.push({
      item_id: item.item_id ?? undefined,
      serial_number: match?.serial_number ?? undefined,
      description,
      // requisition_items.unit -> invoice_line_items.unit_pack
      unit_pack: item.unit ?? match?.unit_pack ?? undefined,
      // requisition_items has no category; the catalog is the only source.
      category: (match?.category as ItemCategory | undefined) ?? undefined,
      weight_kg: item.weight_kg ?? match?.weight_kg ?? undefined,
      volume_m3: item.volume_m3 ?? match?.volume_m3 ?? undefined,
      batch_number: undefined,
      mfg_date: undefined,
      expiry_date: undefined,
      unit_price: unitPrice,
      quantity,
      // Recomputed rather than trusting requisition_items.total_price, which is
      // not maintained on every write path.
      total_price: round(unitPrice * quantity, 2),
    });
  }

  const totals = computeInvoiceTotals(lineItems);

  // Fall back to the catalog when the requisition predates program propagation.
  // Only when every matched line agrees — inventing a program for a mixed
  // requisition would be worse than leaving it blank.
  let program = requisition.program ?? undefined;
  if (!program && catalog) {
    const programs = new Set<string>();
    for (const item of items) {
      const match = item.item_id ? catalog.get(item.item_id) : undefined;
      if (match?.program) programs.add(match.program);
    }
    if (programs.size === 1) program = [...programs][0];
  }

  const formData: InvoiceFormData = {
    invoice_number: invoiceNumber,
    // Makes the invoice findable by SRIV in the existing invoice search, which
    // queries invoice_number and ref_number.
    ref_number: requisition.sriv_number || requisition.requisition_number,
    requisition_id: requisition.id,
    program,
    warehouse_id: warehouseIdOverride ?? requisition.warehouse_id,
    facility_id: requisition.facility_id,
    notes: requisitionProvenanceNote(requisition, extraNote),
    items: lineItems,
  };

  return { formData, totals, skipped };
}

/** Payload shape accepted by the create_invoice_with_items RPC. */
export function toCreateInvoiceRpcArgs(
  formData: InvoiceFormData,
  totals: InvoiceTotals,
  workspaceId: string,
  options?: { status?: string; packagingRequired?: boolean },
): { p_invoice: Record<string, unknown>; p_items: Record<string, unknown>[] } {
  return {
    p_invoice: {
      invoice_number: formData.invoice_number ?? null,
      ref_number: formData.ref_number ?? null,
      requisition_id: formData.requisition_id ?? null,
      program: formData.program ?? null,
      warehouse_id: formData.warehouse_id,
      facility_id: formData.facility_id,
      workspace_id: workspaceId,
      status: options?.status ?? 'draft',
      total_price: totals.totalPrice,
      total_weight_kg: totals.totalWeightKg,
      total_volume_m3: totals.totalVolumeM3,
      packaging_required: options?.packagingRequired ?? false,
      notes: formData.notes ?? null,
    },
    p_items: formData.items.map((item) => ({
      item_id: item.item_id ?? null,
      serial_number: item.serial_number ?? null,
      description: item.description,
      unit_pack: item.unit_pack ?? null,
      category: item.category ?? null,
      weight_kg: item.weight_kg ?? null,
      volume_m3: item.volume_m3 ?? null,
      batch_number: item.batch_number ?? null,
      mfg_date: item.mfg_date ?? null,
      expiry_date: item.expiry_date ?? null,
      unit_price: item.unit_price ?? 0,
      quantity: item.quantity,
      total_price: item.total_price ?? 0,
    })),
  };
}
