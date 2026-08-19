/**
 * Tolerant reader for `delivery_batches.optimized_route`.
 *
 * That column is a `Json` blob that has accumulated four incompatible shapes,
 * written by different parts of the pipeline:
 *
 *   A. `[[lat, lng], ...]`   — useBatchRouteGeometries (Leaflet convention)
 *   B. `[[lng, lat], ...]`   — BatchOptimizationPanel (raw OSRM/Geoapify output)
 *   C. `{ type: 'LineString', coordinates: [[lng, lat], ...] }` or `{ geometry: {...} }`
 *   D. `{ stops: [...] }`    — stop metadata, no polyline at all
 *   E. `{}` / `[]`           — placeholders written at batch creation
 *
 * Map readers previously accepted only C, so batches whose road geometry had
 * been fetched and persisted as A still rendered as straight lines — we paid
 * for the routing call and then threw the result away.
 *
 * A and B are not distinguishable from the values alone: the service region
 * (Nigeria, lat ~4-14 / lng ~2-15) has overlapping latitude and longitude
 * ranges, so `[12.0, 8.5]` is a plausible Kano coordinate read either way.
 * We disambiguate against a reference point instead — a route starts at its
 * warehouse, so whichever interpretation puts the first vertex nearer the
 * warehouse is the correct one.
 *
 * Returns `[lng, lat][]` (GeoJSON order) in every case, or `[]` when the blob
 * carries no polyline.
 */

export interface LatLngHint {
  lat: number;
  lng: number;
}

type Pair = [number, number];

function isFinitePair(v: unknown): v is Pair {
  return (
    Array.isArray(v) &&
    v.length >= 2 &&
    typeof v[0] === 'number' &&
    typeof v[1] === 'number' &&
    Number.isFinite(v[0]) &&
    Number.isFinite(v[1])
  );
}

/** Squared degree distance — we only ever compare it, so skip the sqrt. */
function sqDist(a: Pair, b: Pair): number {
  const dx = a[0] - b[0];
  const dy = a[1] - b[1];
  return dx * dx + dy * dy;
}

function isPlausibleLngLat([lng, lat]: Pair): boolean {
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
}

/**
 * Decide whether a bare coordinate array is [lat,lng] or [lng,lat] and
 * normalise to [lng,lat].
 */
function normaliseBareArray(pairs: Pair[], hint?: LatLngHint | null): Pair[] {
  const asLngLat = pairs;
  const asLatLng = pairs.map(([a, b]) => [b, a] as Pair);

  // Prefer the reference point when we have one: a route begins at its warehouse.
  if (hint && Number.isFinite(hint.lat) && Number.isFinite(hint.lng)) {
    const ref: Pair = [hint.lng, hint.lat];
    return sqDist(asLatLng[0], ref) < sqDist(asLngLat[0], ref) ? asLatLng : asLngLat;
  }

  // Without a reference, fall back to global validity: if exactly one reading
  // yields legal coordinates, it wins.
  const lngLatValid = asLngLat.every(isPlausibleLngLat);
  const latLngValid = asLatLng.every(isPlausibleLngLat);
  if (lngLatValid !== latLngValid) return lngLatValid ? asLngLat : asLatLng;

  // Genuinely ambiguous — assume GeoJSON order, which is what the column is
  // nominally supposed to hold.
  return asLngLat;
}

/**
 * Extract a `[lng, lat][]` polyline from any historical `optimized_route` shape.
 *
 * @param value  Raw column value.
 * @param hint   Reference point (normally the batch's warehouse) used to
 *               resolve bare-array axis order. Strongly recommended.
 */
export function parseRouteGeometry(value: unknown, hint?: LatLngHint | null): Pair[] {
  if (!value) return [];

  // Shape C: GeoJSON LineString, bare or wrapped in a `geometry` envelope.
  if (typeof value === 'object' && !Array.isArray(value)) {
    const obj = value as {
      type?: string;
      coordinates?: unknown;
      geometry?: { type?: string; coordinates?: unknown };
    };

    const coords =
      obj.type === 'LineString' && Array.isArray(obj.coordinates)
        ? obj.coordinates
        : obj.geometry?.type === 'LineString' && Array.isArray(obj.geometry.coordinates)
          ? obj.geometry.coordinates
          : null;

    if (coords) {
      // GeoJSON is unambiguously [lng, lat] — never reinterpret it.
      return coords.filter(isFinitePair).map(([a, b]) => [a, b] as Pair);
    }

    // Shape D/E: stop metadata or empty placeholder — no polyline here.
    return [];
  }

  if (!Array.isArray(value) || value.length === 0) return [];

  // Shape A/B, or an array of {lat,lng} objects.
  const pairs: Pair[] = [];
  for (const point of value) {
    if (isFinitePair(point)) {
      pairs.push([point[0], point[1]]);
      continue;
    }
    if (point && typeof point === 'object') {
      const p = point as { lat?: unknown; lng?: unknown };
      if (typeof p.lat === 'number' && typeof p.lng === 'number') {
        // Objects are self-describing — emit directly in GeoJSON order.
        pairs.push([p.lng, p.lat]);
      }
    }
  }

  if (pairs.length === 0) return [];

  // If every entry was a self-describing {lat,lng} object there is nothing to
  // disambiguate; that path already produced [lng,lat].
  const allWereObjects = value.every((p) => !isFinitePair(p));
  if (allWereObjects) return pairs;

  return normaliseBareArray(pairs, hint);
}

/** True when the blob carries a usable multi-vertex polyline. */
export function hasRouteGeometry(value: unknown, hint?: LatLngHint | null): boolean {
  return parseRouteGeometry(value, hint).length > 1;
}
