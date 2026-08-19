/**
 * Multi-facility ("bulk plan") requisition import.
 *
 * `requisitions.facility_id` is a single scalar FK, so a document covering 20
 * facilities is 20 requisitions — never one requisition with a facility column.
 * This module is the bridge: allocations in, grouped-and-matched requisition
 * payloads out.
 *
 * It accepts BOTH document shapes, because they differ only in how you get to an
 * allocation:
 *
 *   crosstab    facilities down the side, products across the header
 *               -> `allocationsFromCrosstab`
 *   long format facility as one more column on each line
 *               -> `allocationsFromRows`
 *
 * Everything after that point is shared, which is the reason for the split.
 *
 * The economy of a crosstab is worth stating, because it drives the review UI: a
 * 20x9 sheet is 180 allocations but only 9 distinct products and 20 distinct
 * facilities. Matching is done ONCE per distinct name and the decision is
 * applied to every allocation that references it — so the user reviews 29 things
 * rather than 180.
 */

import {
  crosstabEntities,
  crosstabSeries,
  unpivotCrosstab,
  type CrosstabCell,
  type CrosstabDetection,
} from '@/lib/doc-extract/crosstab';
import { matchFacilities, type FacilityMatch } from '@/lib/facility-matcher';
import { matchRow, type CatalogIndex } from './match';
import { parseQuantity, validateRow } from './mapping';
import {
  MATCH_THRESHOLDS,
  type MatchTier,
  type MatchedRow,
  type RequisitionImportRow,
} from './types';

/** A facility record as this module needs to see it. */
export interface FacilityLike {
  id: string;
  name: string;
  lga?: string | null;
}

/** One (facility, product, quantity) triple, before either side is resolved. */
export interface PlanAllocation {
  /** Stable identity across rebuilds. */
  uid: string;
  /** Facility as printed. */
  facilityName: string;
  /** Extra columns that disambiguate the facility, e.g. an LGA. */
  facilityContext: string[];
  /** Product as printed (composed from the header, for a crosstab). */
  productLabel: string;
  unit?: string;
  quantity: number;
  /** parseQuantity could not settle a thousands-separator reading. */
  quantityAmbiguous: boolean;
  /** Row in the source grid, for provenance display. */
  rowIndex: number;
  sourceLabel: string;
}

export type FacilityTier = MatchTier;

/** One distinct facility name and how it resolves. */
export interface PlanFacility {
  key: string;
  /** Name as printed. */
  rawName: string;
  facilityContext: string[];
  tier: FacilityTier;
  matched: FacilityLike | null;
  score: number | null;
  candidates: (FacilityMatch & { facility: FacilityLike })[];
  /** Undefined means "not yet decided" — this is what gates Continue. */
  decision?: 'auto' | 'confirmed' | 'overridden' | 'skipped';
  /** Number of allocations that will land on this facility. */
  allocationCount: number;
}

/** One distinct product label and how it resolves, reusing the long-format matcher. */
export interface PlanProduct {
  key: string;
  rawLabel: string;
  unit?: string;
  /** The full MatchedRow, so the existing candidate/override UI works unchanged. */
  row: MatchedRow;
  allocationCount: number;
  totalQuantity: number;
}

export interface RequisitionPlan {
  allocations: PlanAllocation[];
  facilities: PlanFacility[];
  products: PlanProduct[];
}

const keyOf = (raw: string) => raw.toLowerCase().replace(/\s+/g, ' ').trim();

// ---------------------------------------------------------------------------
// Allocation sources
// ---------------------------------------------------------------------------

/** Flatten a detected crosstab into allocations. */
export function allocationsFromCrosstab(
  cells: string[][],
  detection: CrosstabDetection,
  sourceLabel: string,
): PlanAllocation[] {
  return unpivotCrosstab(cells, detection).map((cell, i) =>
    allocationFromCell(cell, `${sourceLabel}:x${i}`, sourceLabel),
  );
}

function allocationFromCell(
  cell: CrosstabCell,
  uid: string,
  sourceLabel: string,
): PlanAllocation {
  const { value, ambiguous } = parseQuantity(cell.valueRaw);
  return {
    uid,
    facilityName: cell.entityName,
    facilityContext: cell.contextValues.filter(Boolean),
    productLabel: cell.seriesLabel,
    unit: cell.unitHint,
    quantity: value ?? 0,
    quantityAmbiguous: ambiguous,
    rowIndex: cell.rowIndex,
    sourceLabel,
  };
}

/**
 * Turn already-built long-format rows into allocations.
 *
 * Rows with no facility text are dropped rather than pooled into an "unknown"
 * bucket: a line that does not say where it is going cannot be turned into a
 * requisition, and silently attaching it to whichever facility happened to be
 * selected would be worse than reporting it.
 */
export function allocationsFromRows(rows: RequisitionImportRow[]): {
  allocations: PlanAllocation[];
  withoutFacility: RequisitionImportRow[];
} {
  const allocations: PlanAllocation[] = [];
  const withoutFacility: RequisitionImportRow[] = [];

  for (const row of rows) {
    const facilityName = row.facility_name?.trim();
    if (!facilityName) {
      withoutFacility.push(row);
      continue;
    }
    allocations.push({
      uid: row.uid,
      facilityName,
      facilityContext: [],
      productLabel: row.item_name,
      unit: row.unit,
      quantity: row.quantity,
      quantityAmbiguous: false,
      rowIndex: 0,
      sourceLabel: row.sourceLabel,
    });
  }

  return { allocations, withoutFacility };
}

// ---------------------------------------------------------------------------
// Resolution
// ---------------------------------------------------------------------------

/**
 * Facility tier from the matcher's own confidence bands.
 *
 * Mapped rather than re-thresholded so there is one definition of "good enough"
 * for a facility name across the app. `medium` deliberately becomes `review`:
 * two health posts in the same LGA often differ by one word, and picking the
 * wrong one silently redirects a delivery.
 */
function facilityTier(confidence: FacilityMatch['confidence']): FacilityTier {
  if (confidence === 'exact') return 'exact';
  if (confidence === 'high') return 'high';
  if (confidence === 'medium') return 'review';
  return 'none';
}

/**
 * Resolve every distinct facility and product, once each.
 *
 * `fullCatalogIndex` is threaded through to `matchRow` exactly as the
 * long-format path does it, so an item belonging to an unselected program is
 * reported as such rather than as "no match".
 */
export function buildRequisitionPlan(params: {
  allocations: PlanAllocation[];
  catalogIndex: CatalogIndex;
  fullCatalogIndex?: CatalogIndex;
  facilities: FacilityLike[];
}): RequisitionPlan {
  const { allocations, catalogIndex, fullCatalogIndex, facilities } = params;

  // --- facilities -----------------------------------------------------------
  const facilityMap = new Map<string, PlanFacility>();
  for (const allocation of allocations) {
    const key = keyOf(allocation.facilityName);
    const existing = facilityMap.get(key);
    if (existing) {
      existing.allocationCount += 1;
      continue;
    }

    const candidates = matchFacilities(
      allocation.facilityName,
      facilities,
      5,
      MATCH_THRESHOLDS.candidateFloor,
    );
    const best = candidates[0];
    const tier = best ? facilityTier(best.confidence) : 'none';

    facilityMap.set(key, {
      key,
      rawName: allocation.facilityName,
      facilityContext: allocation.facilityContext,
      tier,
      matched: best && tier !== 'none' ? best.facility : null,
      score: best ? best.score : null,
      candidates,
      // Only exact/high are pre-accepted; everything else needs a human.
      decision: tier === 'exact' || tier === 'high' ? 'auto' : undefined,
      allocationCount: 1,
    });
  }

  // --- products -------------------------------------------------------------
  const productMap = new Map<string, PlanProduct>();
  for (const allocation of allocations) {
    const key = keyOf(allocation.productLabel);
    const existing = productMap.get(key);
    if (existing) {
      existing.allocationCount += 1;
      existing.totalQuantity += allocation.quantity;
      continue;
    }

    // A synthetic row so the existing catalog matcher applies unchanged —
    // including the strength guard that keeps 250mg from auto-accepting 500mg.
    const pseudoRow: RequisitionImportRow = validateRow({
      uid: `product:${key}`,
      sectionId: 'plan',
      sourceLabel: allocation.sourceLabel,
      rawCells: [allocation.productLabel, allocation.unit ?? ''],
      item_name: allocation.productLabel,
      quantity: allocation.quantity,
      unit: allocation.unit || 'units',
      temperature_required: false,
    });

    const fields = matchRow(pseudoRow, catalogIndex);
    let row: MatchedRow = { ...pseudoRow, ...fields };

    if (fields.matchTier === 'none' && fullCatalogIndex && fullCatalogIndex !== catalogIndex) {
      const wider = matchRow(pseudoRow, fullCatalogIndex);
      if (wider.matchedItem) {
        row = {
          ...row,
          offProgramItem: wider.matchedItem,
          candidates: fields.candidates.length > 0 ? fields.candidates : wider.candidates,
        };
      }
    }

    productMap.set(key, {
      key,
      rawLabel: allocation.productLabel,
      unit: allocation.unit,
      row,
      allocationCount: 1,
      totalQuantity: allocation.quantity,
    });
  }

  return {
    allocations,
    facilities: [...facilityMap.values()],
    products: [...productMap.values()],
  };
}

// ---------------------------------------------------------------------------
// Decisions
// ---------------------------------------------------------------------------

/** Facilities still awaiting a human decision. These gate Continue. */
export function undecidedFacilities(plan: RequisitionPlan): PlanFacility[] {
  return plan.facilities.filter((f) => !f.decision);
}

/** Products still awaiting a human decision. */
export function undecidedProducts(plan: RequisitionPlan): PlanProduct[] {
  return plan.products.filter((p) => !p.row.decision);
}

/** Replace one facility's resolution, e.g. from the override dropdown. */
export function overrideFacility(
  facility: PlanFacility,
  chosen: FacilityLike | null,
): PlanFacility {
  if (!chosen) return { ...facility, matched: null, score: null, decision: 'skipped' };
  const wasProposed = facility.matched?.id === chosen.id;
  return {
    ...facility,
    matched: chosen,
    score: wasProposed ? facility.score : 1,
    tier: 'exact',
    decision: wasProposed ? 'confirmed' : 'overridden',
  };
}

// ---------------------------------------------------------------------------
// Payload
// ---------------------------------------------------------------------------

/** Shared requisition header applied to every requisition the import creates. */
export interface PlanHeader {
  warehouse_id: string;
  workspace_id: string;
  requested_delivery_date: string;
  priority: string;
  program?: string | null;
  notes?: string | null;
  purpose?: string | null;
  sriv_number?: string | null;
}

/** One `{ requisition, items }` entry, matching create_requisitions_bulk's input. */
export interface BulkRequisitionEntry {
  requisition: Record<string, unknown>;
  items: Record<string, unknown>[];
}

export interface DroppedAllocation {
  allocation: PlanAllocation;
  reason:
    | 'facility_unresolved'
    | 'facility_skipped'
    | 'product_skipped'
    | 'non_positive_quantity';
}

export interface BuiltBulkPayload {
  entries: BulkRequisitionEntry[];
  dropped: DroppedAllocation[];
  /** Facility count x line count, for the confirmation summary. */
  summary: { requisitions: number; lines: number; totalQuantity: number };
}

/**
 * Map a product decision onto `requisition_items.match_source`.
 *
 * The CHECK constraint on that column accepts a fixed vocabulary, so this is
 * the single place the import's notion of a decision is translated into it.
 */
function matchSourceFor(row: MatchedRow): string {
  if (!row.matchedItem) return 'unmatched';
  if (row.decision === 'overridden') return 'manual_override';
  if (row.matchReason === 'code') return 'code';
  if (row.matchReason === 'exact') return 'exact_name';
  return 'fuzzy_name';
}

/**
 * Group resolved allocations into one payload entry per facility.
 *
 * Allocations are dropped, never silently redirected, when their facility or
 * product was skipped or left unresolved — and every drop is returned so the UI
 * can account for it. A quantity of zero is dropped too: the server's
 * `requisition_items` CHECK (quantity > 0) would otherwise abort the whole
 * transaction for the entire import.
 */
export function buildBulkRequisitionPayload(
  plan: RequisitionPlan,
  header: PlanHeader,
): BuiltBulkPayload {
  const facilityByKey = new Map(plan.facilities.map((f) => [f.key, f]));
  const productByKey = new Map(plan.products.map((p) => [p.key, p]));

  const grouped = new Map<string, { facility: PlanFacility; items: Record<string, unknown>[] }>();
  const dropped: DroppedAllocation[] = [];
  let lines = 0;
  let totalQuantity = 0;

  for (const allocation of plan.allocations) {
    const facility = facilityByKey.get(keyOf(allocation.facilityName));
    const product = productByKey.get(keyOf(allocation.productLabel));

    if (!facility || !facility.matched) {
      dropped.push({
        allocation,
        reason: facility?.decision === 'skipped' ? 'facility_skipped' : 'facility_unresolved',
      });
      continue;
    }
    if (product?.row.decision === 'skipped') {
      dropped.push({ allocation, reason: 'product_skipped' });
      continue;
    }
    if (!(allocation.quantity > 0)) {
      dropped.push({ allocation, reason: 'non_positive_quantity' });
      continue;
    }

    const row = product?.row;
    const entry = grouped.get(facility.key) ?? { facility, items: [] };

    entry.items.push({
      // The catalog name when one was resolved, so the requisition reads in the
      // organisation's own vocabulary; the document's text otherwise.
      item_name: row?.matchedItem?.item_name ?? allocation.productLabel,
      quantity: Math.round(allocation.quantity),
      unit: row?.matchedItem?.unit_pack || allocation.unit || 'units',
      item_id: row?.matchedItem?.id ?? null,
      match_confidence: row?.matchedItem ? (row.matchScore ?? null) : null,
      match_source: row ? matchSourceFor(row) : 'unmatched',
      temperature_required: false,
    });

    grouped.set(facility.key, entry);
    lines += 1;
    totalQuantity += allocation.quantity;
  }

  const entries: BulkRequisitionEntry[] = [...grouped.values()].map(({ facility, items }) => ({
    requisition: {
      facility_id: facility.matched!.id,
      warehouse_id: header.warehouse_id,
      workspace_id: header.workspace_id,
      requested_delivery_date: header.requested_delivery_date,
      priority: header.priority,
      program: header.program ?? null,
      purpose: header.purpose ?? 'requisition',
      sriv_number: header.sriv_number ?? null,
      // Provenance: which printed name this requisition came from. Worth keeping
      // because the sheet's spelling and the catalog's rarely agree exactly.
      notes: [header.notes, `Imported from bulk plan as "${facility.rawName}"`]
        .filter(Boolean)
        .join('\n'),
    },
    items,
  }));

  return {
    entries,
    dropped,
    summary: { requisitions: entries.length, lines, totalQuantity },
  };
}

/** Distinct facility/product counts for a crosstab, before any matching runs. */
export function crosstabPreviewCounts(
  cells: string[][],
  detection: CrosstabDetection,
): { facilities: number; products: number; allocations: number } {
  const flat = unpivotCrosstab(cells, detection);
  return {
    facilities: crosstabEntities(flat).length,
    products: crosstabSeries(flat).length,
    allocations: flat.length,
  };
}
