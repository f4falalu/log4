/**
 * batchMapFeatures — pure GeoJSON builders for the Command Center map.
 *
 * Facility markers belong to BATCHES, not the flat facilities list. We emit one
 * point feature per (batch, stop) so a facility shared by two batches inherits
 * each batch's state colour and sequence number. Colour encodes STATE (batch
 * status, or red for an exception); the sequence glyph encodes the stop — per
 * the map governance rule (color = state, glyph/icon = entity/identity).
 */

import type { DeliveryBatch } from '@/types';
import { STATE_COLORS } from '@/lib/mapDesignSystem';

export const FACILITY_SOURCE = 'facility-points';
export const FACILITY_CIRCLE_LAYER = 'facility-circles';
export const FACILITY_LABEL_LAYER = 'facility-seq';

/** Feature-state id property (promoteId) — stable across setData for a given stop. */
export const FEATURE_ID_PROP = 'fid';

const EXCEPTION_COLOR = STATE_COLORS.risk.high; // red-500

const BATCH_STATE_COLOR: Record<DeliveryBatch['status'], string> = {
  planned: STATE_COLORS.batch.planned,
  assigned: STATE_COLORS.batch.assigned,
  'in-progress': STATE_COLORS.batch.in_progress,
  completed: STATE_COLORS.batch.completed,
  cancelled: STATE_COLORS.batch.cancelled,
};

export function facilityStateColor(batch: DeliveryBatch, isException: boolean): string {
  if (isException) return EXCEPTION_COLOR;
  return BATCH_STATE_COLOR[batch.status] ?? '#6b7280';
}

export interface BuildFacilityOptions {
  /** Batch ids currently flagged as exceptions (rendered red). */
  exceptionIds?: Set<string>;
}

/** Build the per-(batch, stop) point FeatureCollection for the facility layer. */
export function buildFacilityFeatures(
  batches: DeliveryBatch[],
  options: BuildFacilityOptions = {}
): GeoJSON.FeatureCollection {
  const features: GeoJSON.Feature[] = [];

  for (const batch of batches) {
    if (batch.status === 'cancelled') continue;
    const facilities = Array.isArray(batch.facilities) ? batch.facilities : [];
    if (facilities.length === 0) continue;

    const isException = options.exceptionIds?.has(batch.id) ?? false;
    const color = facilityStateColor(batch, isException);

    facilities.forEach((facility, index) => {
      if (!Number.isFinite(facility.lng) || !Number.isFinite(facility.lat)) return;
      const fid = `${batch.id}:${index}`;
      features.push({
        type: 'Feature',
        properties: {
          [FEATURE_ID_PROP]: fid,
          batchId: batch.id,
          seq: index + 1,
          status: batch.status,
          name: facility.name,
          color,
          exception: isException,
        },
        geometry: { type: 'Point', coordinates: [facility.lng, facility.lat] },
      });
    });
  }

  return { type: 'FeatureCollection', features };
}

/** Flat list of feature ids + their batch, used to drive feature-state updates. */
export function facilityFeatureIndex(
  batches: DeliveryBatch[]
): Array<{ fid: string; batchId: string }> {
  const index: Array<{ fid: string; batchId: string }> = [];
  for (const batch of batches) {
    if (batch.status === 'cancelled') continue;
    const facilities = Array.isArray(batch.facilities) ? batch.facilities : [];
    facilities.forEach((facility, i) => {
      if (!Number.isFinite(facility.lng) || !Number.isFinite(facility.lat)) return;
      index.push({ fid: `${batch.id}:${i}`, batchId: batch.id });
    });
  }
  return index;
}

/**
 * Selection/hover state for one batch:
 *  - active: highlighted (selected OR hovered) → larger, full opacity
 *  - dim: another batch is selected and this one is neither selected nor hovered
 */
export function computeBatchState(
  batchId: string,
  selectedId: string | null,
  hoveredId: string | null
): { active: boolean; dim: boolean } {
  const active = batchId === selectedId || batchId === hoveredId;
  const dim = selectedId !== null && batchId !== selectedId && batchId !== hoveredId;
  return { active, dim };
}
