/**
 * Spreading of vehicles that resolved to the same coordinate.
 *
 * Most of the fleet has no telemetry, so vehicles are placed by fallback — at the
 * warehouse their batch departs from, or at their depot. Those fallbacks all return
 * one identical point per depot, so four vehicles parked at the central warehouse
 * draw a single marker and the other three look like they are missing.
 *
 * Kept free of any data-layer import so it can be exercised directly.
 */

import type { LiveVehicle } from '@/types/live-map';

/** Metres per degree of latitude; near enough at any latitude we operate in. */
const M_PER_DEG_LAT = 111_320;

/**
 * Base ring radius in metres, before the per-vehicle growth term.
 *
 * Deliberately small — these vehicles are parked AT the depot, so the ring only has
 * to stop the markers covering each other, not represent real separation. A marker
 * is roughly 30 m wide when you are zoomed in far enough to tell them apart, so a
 * radius in the tens of metres reads as a tight cluster on the warehouse. Zoom out
 * and they correctly collapse back onto the depot as a single dot.
 */
const BASE_RADIUS_M = 20;
const RADIUS_PER_VEHICLE_M = 6;

/**
 * Fan co-located vehicles onto a ring around their shared point.
 *
 * Real GPS fixes (`positionSource === 'live'`) are never moved — only fallback
 * placements, which already only claim "somewhere at this depot". Unplaced
 * vehicles (`'none'`) are ignored; they get filtered out before rendering.
 *
 * Deterministic: groups are ordered by vehicle id and assigned fixed angles, so a
 * marker keeps its position across refetches instead of jumping around.
 */
export function fanOutCoLocatedVehicles(vehicles: LiveVehicle[]): LiveVehicle[] {
  const groups = new Map<string, LiveVehicle[]>();

  for (const v of vehicles) {
    if (v.positionSource === 'live' || v.positionSource === 'none') continue;
    // ~1e-5 deg is about a metre — equal to this precision is the same place.
    const key = `${v.position[0].toFixed(5)},${v.position[1].toFixed(5)}`;
    const group = groups.get(key);
    if (group) group.push(v);
    else groups.set(key, [v]);
  }

  const moved = new Map<string, [number, number]>();

  for (const group of groups.values()) {
    if (group.length < 2) continue;

    const ordered = [...group].sort((a, b) => a.id.localeCompare(b.id));
    const radiusM = BASE_RADIUS_M + RADIUS_PER_VEHICLE_M * ordered.length;
    const lat = ordered[0].position[1];
    // Longitude degrees shrink toward the poles; guard against a divide-by-zero
    // that a latitude of ±90 would otherwise produce.
    const mPerDegLng = Math.max(1, M_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180));

    ordered.forEach((v, i) => {
      // Rotated a half-step off north so no vehicle lands due south, where it would
      // sit on top of the warehouse's own name label.
      const angle =
        (i / ordered.length) * Math.PI * 2 - Math.PI / 2 + Math.PI / ordered.length;
      moved.set(v.id, [
        v.position[0] + (Math.cos(angle) * radiusM) / mPerDegLng,
        v.position[1] + (Math.sin(angle) * radiusM) / M_PER_DEG_LAT,
      ]);
    });
  }

  if (moved.size === 0) return vehicles;

  return vehicles.map((v) => {
    const position = moved.get(v.id);
    return position ? { ...v, position } : v;
  });
}
