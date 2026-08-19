/**
 * Pure GeoJSON builders for the Digital Twin / Simulation map.
 *
 * Follows the house rule from `batchMapFeatures.ts`: "color = state, glyph =
 * identity". No map imports here — these are testable, side-effect-free
 * transforms from the domain twin (+ optional SimulationResult) into GeoJSON.
 * Coordinates are emitted as GeoJSON [lng, lat].
 */

import { haversineKm, isFiniteLatLng } from '@/domain/geo';
import type { SupplyChainTwin, TwinFacility } from '@/domain/twin/types';
import type { SimulationResult } from '@/domain/simulation/types';

type FC = GeoJSON.FeatureCollection;

/** Facility state encodes simulation outcome (color), not entity type (§ map governance). */
export type FacilityState = 'normal' | 'served' | 'at_risk' | 'unserved';

const UNSERVED_REASONS = new Set(['missing_geo', 'no_warehouse', 'frequency_out_of_horizon']);

function facilityStateMap(result?: SimulationResult | null): Map<string, FacilityState> {
  const map = new Map<string, FacilityState>();
  if (!result) return map;
  for (const fid of Object.keys(result.facilityCostToServe)) map.set(fid, 'served');
  for (const r of result.facilitiesAtRisk) {
    map.set(r.facilityId, UNSERVED_REASONS.has(r.reason) ? 'unserved' : 'at_risk');
  }
  return map;
}

export function buildFacilityFeatures(twin: SupplyChainTwin, result?: SimulationResult | null): FC {
  const states = facilityStateMap(result);
  const features: GeoJSON.Feature[] = [];
  for (const f of twin.facilities) {
    if (!isFiniteLatLng(f)) continue;
    const state: FacilityState = result ? states.get(f.id) ?? 'served' : 'normal';
    features.push({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [f.lng, f.lat] },
      properties: {
        id: f.id,
        kind: 'facility',
        name: f.name,
        ftype: f.type,
        state,
        cost: result?.facilityCostToServe[f.id] ?? null,
      },
    });
  }
  return { type: 'FeatureCollection', features };
}

export function buildWarehouseFeatures(twin: SupplyChainTwin): FC {
  const features: GeoJSON.Feature[] = twin.warehouses
    .filter((w) => isFiniteLatLng(w))
    .map((w) => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [w.lng, w.lat] },
      properties: { id: w.id, kind: 'warehouse', name: w.name, available: w.available, wtype: w.type ?? null },
    }));
  return { type: 'FeatureCollection', features };
}

export function buildRouteFeatures(twin: SupplyChainTwin): FC {
  const facById = new Map<string, TwinFacility>(twin.facilities.map((f) => [f.id, f]));
  const whById = new Map(twin.warehouses.map((w) => [w.id, w]));
  const features: GeoJSON.Feature[] = [];
  for (const r of twin.routes) {
    const coords: [number, number][] = [];
    const wh = r.warehouseId ? whById.get(r.warehouseId) : undefined;
    if (wh && isFiniteLatLng(wh)) coords.push([wh.lng, wh.lat]);
    for (const fid of r.facilityIds) {
      const f = facById.get(fid);
      if (f && isFiniteLatLng(f)) coords.push([f.lng, f.lat]);
    }
    if (coords.length < 2) continue;
    features.push({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: coords },
      properties: { id: r.id, kind: 'route', name: `Route ${r.id.slice(0, 6)}`, status: r.status ?? null },
    });
  }
  return { type: 'FeatureCollection', features };
}

export function buildZoneFeatures(twin: SupplyChainTwin): FC {
  const features: GeoJSON.Feature[] = twin.zones
    .filter((z) => z.center && isFiniteLatLng(z.center))
    .map((z) => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [z.center!.lng, z.center!.lat] },
      properties: { id: z.id, kind: 'zone', name: z.name, facilityCount: z.facilityIds.length },
    }));
  return { type: 'FeatureCollection', features };
}

// ---------------------------------------------------------------------------
// 3D columns
//
// In 3D mode the twin extrudes its OWN data rather than OSM buildings: column
// height is a second encoding channel alongside colour (cost-to-serve, demand,
// warehouse capacity). Footprints are generated here as plain polygons so the
// map layer stays a stock `fill-extrusion` with no runtime geometry work, and
// the height policy stays unit-testable instead of hiding in a paint expression.
// ---------------------------------------------------------------------------

const METRES_PER_DEGREE_LAT = 111_320;

/**
 * Regular polygon approximating a circle of `radiusM` around (lng, lat).
 *
 * Local equirectangular approximation — accurate to well under a metre at the
 * radii used here, and dependency-free (no @turf). Returns a GeoJSON Polygon
 * coordinate array whose ring is explicitly closed.
 */
export function circlePolygon(
  lng: number,
  lat: number,
  radiusM: number,
  steps = 16,
  rotationDeg = 0,
): GeoJSON.Position[][] {
  const dLat = radiusM / METRES_PER_DEGREE_LAT;
  // Guard the pole singularity: cos(lat) → 0 would blow the longitude delta up.
  const cosLat = Math.max(Math.abs(Math.cos((lat * Math.PI) / 180)), 1e-6);
  const dLng = dLat / cosLat;

  const ring: GeoJSON.Position[] = [];
  for (let i = 0; i < steps; i++) {
    const theta = ((i / steps) * 360 + rotationDeg) * (Math.PI / 180);
    ring.push([lng + dLng * Math.cos(theta), lat + dLat * Math.sin(theta)]);
  }
  ring.push(ring[0]); // close the ring
  return [ring];
}

/**
 * Robust 0..1 normaliser over a metric.
 *
 * Divides by the P95 rather than the max so a single outlier facility can't
 * flatten the whole field into stubs. Returns `null` when there is no positive
 * signal at all, which is how callers detect "this metric is unusable here".
 */
export function normaliserP95(
  values: Array<number | null | undefined>,
): ((v: number | null | undefined) => number) | null {
  const finite = values
    .filter((v): v is number => Number.isFinite(v as number) && (v as number) > 0)
    .sort((a, b) => a - b);
  if (finite.length === 0) return null;
  // Index over a 0-based array: (n-1)*0.95, NOT n*0.95 — the latter rounds up to
  // the last element for small n and silently degenerates to a plain max.
  const p95 = finite[Math.floor((finite.length - 1) * 0.95)] || 1;
  return (v) =>
    Number.isFinite(v as number) && (v as number) > 0 ? Math.min(1, (v as number) / p95) : 0;
}

/** Which field the 3D column heights currently encode. */
export type FacilityMetricKey =
  | 'cost'
  | 'capacity'
  | 'route_touches'
  | 'warehouse_distance_km';

export interface FacilityMetric {
  key: FacilityMetricKey;
  label: string;
  unit?: string;
  valueOf: (f: TwinFacility) => number | null;
}

/**
 * Choose what column height should encode, given whatever this twin actually has.
 *
 * This fallback chain is load-bearing, not defensive. `/intelligence/digital-twin`
 * passes `result: null`, and `TwinFacility.demandPerCycle` is currently always
 * undefined (the `facilities` table has no `average_demand`/`demand_per_cycle`
 * column). Without the chain, every column on the twin page would be the same
 * height — a 3D view encoding nothing.
 */
export function pickFacilityMetric(
  twin: SupplyChainTwin,
  result?: SimulationResult | null,
): FacilityMetric {
  if (result && Object.keys(result.facilityCostToServe).length > 0) {
    return {
      key: 'cost',
      label: 'Cost to serve',
      unit: twin.costParameters.currency ?? undefined,
      valueOf: (f) => result.facilityCostToServe[f.id] ?? null,
    };
  }
  if (twin.facilities.some((f) => Number.isFinite(f.demandPerCycle as number))) {
    return { key: 'capacity', label: 'Demand per cycle', valueOf: (f) => f.demandPerCycle ?? null };
  }
  if (twin.facilities.some((f) => Number.isFinite(f.capacity as number))) {
    return { key: 'capacity', label: 'Facility capacity', valueOf: (f) => f.capacity ?? null };
  }
  if (twin.routes.length > 0) {
    const touches = new Map<string, number>();
    for (const r of twin.routes) {
      for (const fid of r.facilityIds) touches.set(fid, (touches.get(fid) ?? 0) + 1);
    }
    return {
      key: 'route_touches',
      label: 'Route touches',
      unit: 'routes',
      valueOf: (f) => touches.get(f.id) ?? 0,
    };
  }
  const located = twin.warehouses.filter((w) => isFiniteLatLng(w));
  return {
    key: 'warehouse_distance_km',
    label: 'Distance to nearest warehouse',
    unit: 'km',
    valueOf: (f) =>
      located.length ? Math.min(...located.map((w) => haversineKm(f, w))) : null,
  };
}

/**
 * Facility columns for the 3D view.
 *
 * Emits a `hn` property normalised to 0..1; the *pixel* height is resolved in
 * the layer's paint expression, which interpolates on zoom — a fixed metre
 * height would tower at z15 and vanish at z9. Colour props mirror
 * `buildFacilityFeatures` so the layer reuses `FACILITY_COLOR` verbatim, and
 * `id`/`kind`/`name` are mirrored so clicks reach `EntityInspector` unchanged.
 */
export function buildFacilityColumnFeatures(
  twin: SupplyChainTwin,
  result?: SimulationResult | null,
  opts: { radiusMeters?: number; steps?: number } = {},
): FC {
  const { radiusMeters = 190, steps = 16 } = opts;
  const states = facilityStateMap(result);
  const metric = pickFacilityMetric(twin, result);
  const located = twin.facilities.filter((f) => isFiniteLatLng(f));
  const norm = normaliserP95(located.map((f) => metric.valueOf(f)));

  const features: GeoJSON.Feature[] = located.map((f) => {
    const raw = metric.valueOf(f);
    return {
      type: 'Feature',
      geometry: { type: 'Polygon', coordinates: circlePolygon(f.lng, f.lat, radiusMeters, steps) },
      properties: {
        id: f.id,
        kind: 'facility',
        name: f.name,
        ftype: f.type,
        state: result ? states.get(f.id) ?? 'served' : 'normal',
        cost: result?.facilityCostToServe[f.id] ?? null,
        metric: metric.key,
        metricLabel: metric.label,
        metricUnit: metric.unit ?? null,
        raw,
        hn: norm ? norm(raw) : 0,
      },
    };
  });

  return { type: 'FeatureCollection', features };
}

/** Warehouse volumes for the 3D view — height encodes storage capacity. */
export function buildWarehouseColumnFeatures(
  twin: SupplyChainTwin,
  opts: { radiusMeters?: number } = {},
): FC {
  const { radiusMeters = 420 } = opts;
  const located = twin.warehouses.filter((w) => isFiniteLatLng(w));
  const norm = normaliserP95(located.map((w) => w.capacity));

  // Square footprint: glyph encodes identity (square = depot, circle = facility),
  // per the house rule in batchMapFeatures.ts. Colour stays reserved for state.
  const features: GeoJSON.Feature[] = located.map((w) => ({
    type: 'Feature',
    geometry: {
      type: 'Polygon',
      coordinates: circlePolygon(w.lng, w.lat, radiusMeters * Math.SQRT2, 4, 45),
    },
    properties: {
      id: w.id,
      kind: 'warehouse',
      name: w.name,
      available: w.available,
      wtype: w.type ?? null,
      raw: w.capacity ?? null,
      metric: norm ? 'capacity' : 'uniform',
      // No capacity recorded anywhere → uniform mid-height blocks rather than stubs.
      hn: norm ? norm(w.capacity) : 0.5,
    },
  }));

  return { type: 'FeatureCollection', features };
}

/** Bounding box [[minLng,minLat],[maxLng,maxLat]] over all located entities, or null. */
export function twinBounds(twin: SupplyChainTwin): [[number, number], [number, number]] | null {
  let minLng = Infinity, minLat = Infinity, maxLng = -Infinity, maxLat = -Infinity;
  const consider = (lng: number, lat: number) => {
    minLng = Math.min(minLng, lng); minLat = Math.min(minLat, lat);
    maxLng = Math.max(maxLng, lng); maxLat = Math.max(maxLat, lat);
  };
  for (const f of twin.facilities) if (isFiniteLatLng(f)) consider(f.lng, f.lat);
  for (const w of twin.warehouses) if (isFiniteLatLng(w)) consider(w.lng, w.lat);
  if (!Number.isFinite(minLng)) return null;
  return [[minLng, minLat], [maxLng, maxLat]];
}
