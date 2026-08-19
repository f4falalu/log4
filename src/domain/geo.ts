/**
 * Domain geo helpers — framework-free, dependency-free, deterministic.
 *
 * Mirrors `calculateDistance` (Haversine) and the travel-time constants used by
 * the existing route optimizer (`src/lib/routeOptimization.ts`,
 * `src/lib/algorithms/routeOptimizer.ts`) so the simulation engine and the
 * operational planner agree on distances. Kept self-contained so the domain
 * layer stays pure and unit-testable with no app/Supabase imports.
 */

export interface LatLng {
  lat: number;
  lng: number;
}

/** Average operational travel speed (km/h). Matches AVG_SPEED_KMH in the planner. */
export const AVG_SPEED_KMH = 40;

/** Service (handling) time per stop in hours. Matches SERVICE_TIME_HOURS in the planner. */
export const SERVICE_TIME_HOURS = 0.25;

const EARTH_RADIUS_KM = 6371;

function toRadians(degrees: number): number {
  return degrees * (Math.PI / 180);
}

/** Great-circle distance in km (Haversine). Returns 0 for identical/invalid points. */
export function haversineKm(a: LatLng, b: LatLng): number {
  if (!isFiniteLatLng(a) || !isFiniteLatLng(b)) return 0;
  const dLat = toRadians(b.lat - a.lat);
  const dLng = toRadians(b.lng - a.lng);
  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h =
    sinLat * sinLat +
    Math.cos(toRadians(a.lat)) * Math.cos(toRadians(b.lat)) * sinLng * sinLng;
  return EARTH_RADIUS_KM * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

export function isFiniteLatLng(p: LatLng | null | undefined): p is LatLng {
  return (
    !!p &&
    Number.isFinite(p.lat) &&
    Number.isFinite(p.lng) &&
    !(p.lat === 0 && p.lng === 0) // treat null-island as missing geo
  );
}

/** Travel time (hours) for a distance at operational speed. */
export function travelHours(distanceKm: number): number {
  if (!Number.isFinite(distanceKm) || distanceKm <= 0) return 0;
  return distanceKm / AVG_SPEED_KMH;
}

/**
 * Deterministic nearest-neighbour ordering of stops starting from `origin`.
 * Ties are broken by ascending id so the result is stable across runs
 * regardless of input array order (required for simulation determinism, §19).
 * Returns the ordered stops plus the total open-path distance origin→…→last.
 */
export function nearestNeighbourPath<T extends { id: string } & LatLng>(
  origin: LatLng,
  stops: T[],
): { ordered: T[]; distanceKm: number } {
  const remaining = stops.filter((s) => isFiniteLatLng(s)).slice();
  const ordered: T[] = [];
  let cursor: LatLng = origin;
  let distanceKm = 0;

  while (remaining.length > 0) {
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < remaining.length; i++) {
      const d = haversineKm(cursor, remaining[i]);
      if (d < bestDist || (d === bestDist && remaining[i].id < remaining[bestIdx].id)) {
        bestDist = d;
        bestIdx = i;
      }
    }
    const [next] = remaining.splice(bestIdx, 1);
    ordered.push(next);
    distanceKm += bestDist;
    cursor = next;
  }

  return { ordered, distanceKm };
}
