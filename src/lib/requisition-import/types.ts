/**
 * Requisition-specific import types: what a parsed document row means once it
 * is interpreted as a requisition line, and how it resolves to a catalog item.
 */

import type { Item } from '@/types/items';
import type { ParsedRequisitionItem } from '@/lib/csvParser';

/** The requisition fields a document column can be mapped to. */
export type FieldKey =
  | 'item_name'
  | 'facility_name'
  | 'product_code'
  | 'quantity'
  | 'unit'
  | 'unit_price'
  | 'weight_kg'
  | 'volume_m3'
  | 'temperature_required'
  | 'handling_instructions';

/** field key -> column index within a section's `headers`; null = unmapped. */
export type ColumnMapping = Partial<Record<FieldKey, number | null>>;

export interface FieldDefinition {
  key: FieldKey;
  label: string;
  required: boolean;
  hint?: string;
}

/** One document row interpreted as a requisition line, before catalog matching. */
export interface RequisitionImportRow extends ParsedRequisitionItem {
  /** Stable identity across rebuilds: `${sectionId}:${rowIndex}`. */
  uid: string;
  sectionId: string;
  /** Short provenance label shown in the UI, e.g. "P1" or "Malaria". */
  sourceLabel: string;
  /** Product code as read from the document, if any column supplied one. */
  product_code?: string;
  /**
   * Facility as printed, when one sheet covers several. Unresolved text at this
   * stage — `requisitions.facility_id` is a single FK, so a sheet with N
   * distinct facilities becomes N requisitions, not one with a facility column.
   */
  facility_name?: string;
  unit_price?: number;
  /** Every cell of the source row — used to hunt for a product code in an
   *  unmapped column, and to show the user what the parser saw. */
  rawCells: string[];
  isValid: boolean;
  errors: string[];
}

export type MatchTier =
  /** Product code hit, or an exact normalised-name hit. */
  | 'exact'
  /** Strong fuzzy match, safe to pre-accept. */
  | 'high'
  /** Ambiguous — requires an explicit human decision. */
  | 'review'
  /** Nothing plausible in the catalog. */
  | 'none';

export type MatchDecision =
  /** Auto-accepted (exact/high tier). */
  | 'auto'
  /** The user confirmed the proposed match. */
  | 'confirmed'
  /** The user picked a different catalog item. */
  | 'overridden'
  /** Excluded from the requisition. */
  | 'skipped'
  /** Kept as a free-text line with no catalog identity. */
  | 'freetext';

export type MatchReason = 'code' | 'exact' | 'token' | 'fuzzy';

export interface CatalogCandidate {
  item: Item;
  score: number;
  reason: MatchReason;
}

export interface MatchedRow extends RequisitionImportRow {
  matchTier: MatchTier;
  matchedItem: Item | null;
  matchScore: number | null;
  matchReason: MatchReason | null;
  /** Top alternatives for the override dropdown. */
  candidates: CatalogCandidate[];
  /** Undefined means "no decision yet" — this is what gates Continue. */
  decision?: MatchDecision;
  /** Set when the best match belongs to a program the user did not select. */
  offProgramItem?: Item;
  /** Why an otherwise-good score was held back, e.g. a dose mismatch. */
  guardNote?: string;
  /** uids folded into this row by dedupe. */
  mergedFrom?: string[];
  mergedSourceLabels?: string[];
  /** Per-source quantities behind a merged total, for the "20 + 30 = 50" display. */
  mergedQuantities?: number[];
}

export const MATCH_THRESHOLDS = {
  /** At or above this, the match is pre-accepted. */
  autoAccept: 0.9,
  /** Floor of the amber "needs review" band. */
  review: 0.6,
  /** Below this we don't even offer it as a candidate. */
  candidateFloor: 0.45,
} as const;

export type DedupeStrategy = 'sum' | 'max' | 'separate';
