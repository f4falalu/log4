/**
 * Twin map layer registry (brief §7).
 *
 * A configuration-driven registry so the map component doesn't hardcode each
 * layer. Adding a future layer (demand, delivery-risk, emissions…) means adding
 * one entry here — the map component iterates the registry to attach, update,
 * toggle visibility, and wire clicks. Operates on the raw MapLibre map obtained
 * from the LiveMapKernel (same pattern as DashboardMapLibre).
 */

import type maplibregl from 'maplibre-gl';
import type { SupplyChainTwin } from '@/domain/twin/types';
import type { SimulationResult } from '@/domain/simulation/types';
import {
  buildFacilityFeatures,
  buildWarehouseFeatures,
  buildRouteFeatures,
  buildZoneFeatures,
  buildFacilityColumnFeatures,
  buildWarehouseColumnFeatures,
} from '@/lib/twinMapFeatures';
import { boldFont, regularFont } from '@/lib/mapFonts';

export type TwinLayerId =
  | 'buildings'
  | 'zones'
  | 'routes'
  | 'warehouses'
  | 'facilities'
  | 'warehouses3d'
  | 'facilities3d'
  | 'cost';

/**
 * Which camera mode a layer belongs to. `'2d'` and `'3d'` layers are swapped by
 * the view rather than drawn together, so a flat circle never z-fights with the
 * column standing on it. Omitted → `'any'` (drawn in both).
 */
export type LayerDimension = '2d' | '3d' | 'any';

export interface LayerContext {
  twin: SupplyChainTwin;
  result?: SimulationResult | null;
}

export interface TwinLayerDef {
  id: TwinLayerId;
  label: string;
  description: string;
  defaultVisible: boolean;
  /** Camera mode this layer belongs to. Default 'any'. */
  dimension?: LayerDimension;
  /** Sub-layer ids that emit entity clicks. */
  interactiveLayerIds: string[];
  /** Only expose a layer when the twin/result actually has data for it (§7). */
  hasData: (ctx: LayerContext) => boolean;
  attach: (map: maplibregl.Map) => void;
  update: (map: maplibregl.Map, ctx: LayerContext) => void;
  setVisibility: (map: maplibregl.Map, visible: boolean) => void;
}

/** True when a layer should be drawn in the given camera mode. */
export function layerMatchesDimension(def: TwinLayerDef, is3D: boolean): boolean {
  const dim = def.dimension ?? 'any';
  return dim === 'any' || dim === (is3D ? '3d' : '2d');
}

const EMPTY: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };

function ensureSource(map: maplibregl.Map, id: string) {
  if (!map.getSource(id)) {
    map.addSource(id, { type: 'geojson', data: EMPTY, promoteId: 'id' });
  }
}

function setData(map: maplibregl.Map, id: string, data: GeoJSON.FeatureCollection) {
  const src = map.getSource(id) as maplibregl.GeoJSONSource | undefined;
  if (src) src.setData(data);
}

function setLayerVisible(map: maplibregl.Map, layerId: string, visible: boolean) {
  if (map.getLayer(layerId)) {
    map.setLayoutProperty(layerId, 'visibility', visible ? 'visible' : 'none');
  }
}

/** First symbol layer of the loaded basemap — insert under it to keep labels legible. */
function firstSymbolLayerId(map: maplibregl.Map): string | undefined {
  return map.getStyle().layers?.find((l) => l.type === 'symbol')?.id;
}

/**
 * Basemap building source/layer ids.
 *
 * All three configured OpenFreeMap styles (positron / fiord / liberty) are
 * OpenMapTiles, exposing a vector source named `openmaptiles` with a flat fill
 * layer whose id is `building`. Both are guarded at use so a non-OMT style
 * degrades to a no-op rather than throwing.
 */
const BASEMAP_VECTOR_SOURCE = 'openmaptiles';
/**
 * Basemap layers drawn from the same `building` source-layer, suppressed while
 * our extrusion is on so footprints aren't drawn twice. Liberty ships a native
 * `building-3d` fill-extrusion and a `building-top` fake-3D fill; positron and
 * fiord ship only the flat `building` fill. All are guarded by `getLayer`.
 */
const BASEMAP_BUILDING_LAYERS = ['building', 'building-top', 'building-3d'];

// --- color tokens (state, not identity) ---
const FACILITY_COLOR: maplibregl.ExpressionSpecification = [
  'match',
  ['get', 'state'],
  'served', '#10b981',
  'at_risk', '#f59e0b',
  'unserved', '#ef4444',
  /* normal */ '#64748b',
];

/**
 * Zoom-compensated extrusion height for a 0..1 normalised `hn` property.
 *
 * `fill-extrusion-height` is in metres, but the twin is read anywhere from z8 to
 * z17 — a fixed metre height would be a sub-pixel smudge when zoomed out and a
 * skyscraper when zoomed in. Interpolating on zoom keeps apparent column height
 * roughly constant in screen pixels (~100 px for a P95 value at lat 12°N).
 *
 * The zoom `interpolate` MUST be the outermost expression: MapLibre forbids
 * nesting a zoom expression inside a data expression.
 *
 * `floor` gives zero-valued features a visible stub instead of a flat disc that
 * would z-fight with the ground plane.
 */
function columnHeight(scale = 1, floor = 0.06): maplibregl.ExpressionSpecification {
  const hn: maplibregl.ExpressionSpecification = [
    '+',
    floor,
    ['*', 1 - floor, ['coalesce', ['get', 'hn'], 0]],
  ];
  const at = (metres: number): maplibregl.ExpressionSpecification => [
    '*',
    hn,
    metres * scale,
  ];
  // Calibrated empirically against a pitched render at lat ~12°N, not from the
  // orthographic m/px formula — MapLibre's perspective projection magnifies
  // near-camera columns well beyond what that formula predicts.
  return [
    'interpolate',
    ['linear'],
    ['zoom'],
    8, at(3600),
    11, at(1800),
    13, at(480),
    15, at(120),
    17, at(30),
  ];
}

/** Warehouse fill colour — shared by the 2D circle and the 3D column. */
const WAREHOUSE_COLOR: maplibregl.ExpressionSpecification = [
  'case',
  ['get', 'available'],
  '#4f46e5',
  '#94a3b8',
];

export const TWIN_LAYERS: TwinLayerDef[] = [
  // ------------------------------------------------------------ 3D BUILDINGS (context)
  // First in the array so it attaches at the bottom of the twin stack.
  {
    id: 'buildings',
    label: 'Buildings',
    description:
      'Building footprints from OpenStreetMap, extruded. Zoom past 15 to see them. Coverage and heights are sparse in this region — expect a uniform low mass, not a skyline.',
    defaultVisible: true,
    dimension: '3d',
    interactiveLayerIds: [],
    // Basemap-provided; nothing in the twin can tell us whether tiles have it.
    hasData: () => true,
    attach: (map) => {
      if (!map.getSource(BASEMAP_VECTOR_SOURCE)) return; // non-OpenMapTiles style
      if (map.getLayer('twin-buildings-3d')) return;
      map.addLayer(
        {
          id: 'twin-buildings-3d',
          type: 'fill-extrusion',
          source: BASEMAP_VECTOR_SOURCE,
          'source-layer': 'building',
          // Source is minzoom 13 / maxzoom 14. 14 matches Liberty's own
          // building-3d so suppressing it leaves no gap.
          minzoom: 14,
          layout: { visibility: 'none' },
          filter: [
            'all',
            ['!=', ['get', 'hide_3d'], true],
            ['match', ['geometry-type'], ['Polygon', 'MultiPolygon'], true, false],
          ],
          paint: {
            // Ramp on height so the handful of genuinely tall buildings read as
            // landmarks while the ~5 m default stays neutral grey.
            'fill-extrusion-color': [
              'interpolate',
              ['linear'],
              ['coalesce', ['get', 'render_height'], 5],
              0, '#d7dbe0',
              6, '#cfd4da',
              20, '#b9c0c8',
              60, '#9aa4b0',
            ],
            'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 5],
            'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
            // Deliberately low: context, never subject.
            'fill-extrusion-opacity': 0.45,
            'fill-extrusion-vertical-gradient': true,
          },
        },
        firstSymbolLayerId(map),
      );
    },
    update: () => {
      /* vector-tile driven — nothing to push */
    },
    setVisibility: (map, v) => {
      setLayerVisible(map, 'twin-buildings-3d', v);
      // Suppress the basemap's own building rendering while extruding, or every
      // footprint is drawn twice. Fully reversible — a layout property, not
      // setStyle, so the single-style-load principle holds.
      for (const id of BASEMAP_BUILDING_LAYERS) {
        if (map.getLayer(id)) setLayerVisible(map, id, !v);
      }
    },
  },

  // ------------------------------------------------------------ ZONES
  {
    id: 'zones',
    label: 'Zones',
    description: 'Operational zone centres',
    defaultVisible: false,
    interactiveLayerIds: ['twin-zones-circle'],
    hasData: ({ twin }) => twin.zones.some((z) => z.center),
    attach: (map) => {
      ensureSource(map, 'twin-zones');
      if (!map.getLayer('twin-zones-circle')) {
        map.addLayer({
          id: 'twin-zones-circle',
          type: 'circle',
          source: 'twin-zones',
          paint: {
            'circle-radius': 14,
            'circle-color': '#8b5cf6',
            'circle-opacity': 0.18,
            'circle-stroke-color': '#8b5cf6',
            'circle-stroke-width': 1,
          },
        });
      }
    },
    update: (map, ctx) => setData(map, 'twin-zones', buildZoneFeatures(ctx.twin)),
    setVisibility: (map, v) => setLayerVisible(map, 'twin-zones-circle', v),
  },

  // ------------------------------------------------------------ ROUTES
  {
    id: 'routes',
    label: 'Routes',
    description: 'Planned route geometry',
    defaultVisible: true,
    interactiveLayerIds: ['twin-routes-line'],
    hasData: ({ twin }) => twin.routes.length > 0,
    attach: (map) => {
      ensureSource(map, 'twin-routes');
      if (!map.getLayer('twin-routes-line')) {
        map.addLayer({
          id: 'twin-routes-line',
          type: 'line',
          source: 'twin-routes',
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': '#6366f1', 'line-width': 2, 'line-opacity': 0.5 },
        });
      }
    },
    update: (map, ctx) => setData(map, 'twin-routes', buildRouteFeatures(ctx.twin)),
    setVisibility: (map, v) => setLayerVisible(map, 'twin-routes-line', v),
  },

  // ------------------------------------------------------------ WAREHOUSES
  {
    id: 'warehouses',
    label: 'Warehouses',
    description: 'Distribution nodes',
    defaultVisible: true,
    interactiveLayerIds: ['twin-warehouses-circle'],
    hasData: ({ twin }) => twin.warehouses.length > 0,
    attach: (map) => {
      ensureSource(map, 'twin-warehouses');
      if (!map.getLayer('twin-warehouses-circle')) {
        map.addLayer({
          id: 'twin-warehouses-circle',
          type: 'circle',
          source: 'twin-warehouses',
          paint: {
            'circle-radius': 7,
            'circle-color': WAREHOUSE_COLOR,
            'circle-stroke-color': '#ffffff',
            'circle-stroke-width': 2,
          },
        });
      }
      if (!map.getLayer('twin-warehouses-label')) {
        map.addLayer({
          id: 'twin-warehouses-label',
          type: 'symbol',
          source: 'twin-warehouses',
          minzoom: 8,
          layout: {
            'text-field': ['get', 'name'],
            'text-font': boldFont(map),
            'text-size': 11,
            'text-offset': [0, 1.4],
            'text-anchor': 'top',
          },
          paint: { 'text-color': '#4f46e5', 'text-halo-color': '#ffffff', 'text-halo-width': 1.5 },
        });
      }
    },
    update: (map, ctx) => setData(map, 'twin-warehouses', buildWarehouseFeatures(ctx.twin)),
    setVisibility: (map, v) => {
      setLayerVisible(map, 'twin-warehouses-circle', v);
      setLayerVisible(map, 'twin-warehouses-label', v);
    },
  },

  // ------------------------------------------------------------ FACILITIES
  {
    id: 'facilities',
    label: 'Facilities',
    description: 'Delivery points (colour = simulation state)',
    defaultVisible: true,
    interactiveLayerIds: ['twin-facilities-circle'],
    hasData: ({ twin }) => twin.facilities.length > 0,
    attach: (map) => {
      ensureSource(map, 'twin-facilities');
      if (!map.getLayer('twin-facilities-circle')) {
        map.addLayer({
          id: 'twin-facilities-circle',
          type: 'circle',
          source: 'twin-facilities',
          paint: {
            'circle-radius': ['interpolate', ['linear'], ['zoom'], 6, 3, 12, 6],
            'circle-color': FACILITY_COLOR,
            'circle-opacity': 0.9,
            'circle-stroke-color': '#ffffff',
            'circle-stroke-width': 1,
          },
        });
      }
      if (!map.getLayer('twin-facilities-label')) {
        map.addLayer({
          id: 'twin-facilities-label',
          type: 'symbol',
          source: 'twin-facilities',
          minzoom: 10,
          layout: {
            'text-field': ['get', 'name'],
            'text-font': regularFont(map),
            'text-size': 10,
            'text-offset': [0, 1.1],
            'text-anchor': 'top',
            'text-max-width': 10,
          },
          paint: { 'text-color': FACILITY_COLOR, 'text-halo-color': '#ffffff', 'text-halo-width': 1.2 },
        });
      }
    },
    update: (map, ctx) => setData(map, 'twin-facilities', buildFacilityFeatures(ctx.twin, ctx.result)),
    setVisibility: (map, v) => {
      setLayerVisible(map, 'twin-facilities-circle', v);
      setLayerVisible(map, 'twin-facilities-label', v);
    },
  },

  // ------------------------------------------------------------ COST-TO-SERVE (delta heat)
  {
    id: 'cost',
    label: 'Cost-to-Serve',
    description: 'Per-facility cost heat (needs a simulation run)',
    defaultVisible: false,
    interactiveLayerIds: [],
    hasData: ({ result }) => !!result && Object.keys(result.facilityCostToServe).length > 0,
    attach: (map) => {
      ensureSource(map, 'twin-facilities');
      if (!map.getLayer('twin-cost-heat')) {
        map.addLayer({
          id: 'twin-cost-heat',
          type: 'circle',
          source: 'twin-facilities',
          filter: ['>', ['coalesce', ['get', 'cost'], -1], 0],
          paint: {
            'circle-radius': ['interpolate', ['linear'], ['zoom'], 6, 6, 12, 16],
            'circle-color': [
              'interpolate',
              ['linear'],
              ['coalesce', ['get', 'cost'], 0],
              0, '#22c55e',
              50000, '#eab308',
              200000, '#ef4444',
            ],
            'circle-opacity': 0.45,
            'circle-blur': 0.4,
          },
        });
      }
    },
    update: (map, ctx) => setData(map, 'twin-facilities', buildFacilityFeatures(ctx.twin, ctx.result)),
    setVisibility: (map, v) => setLayerVisible(map, 'twin-cost-heat', v),
  },

  // ------------------------------------------------------------ WAREHOUSE VOLUMES (3D)
  // Analytic extrusions attach last so they sit on top of everything, including
  // the basemap labels — these ARE the content, a place label must not occlude
  // a capacity block. (`buildings`, by contrast, goes under labels.)
  {
    id: 'warehouses3d',
    label: 'Warehouse volumes',
    description: 'Depot blocks — height encodes storage capacity. Analytical overlay, off by default so the map itself reads first.',
    defaultVisible: false,
    dimension: '3d',
    interactiveLayerIds: ['twin-warehouses-extrusion'],
    hasData: ({ twin }) => twin.warehouses.length > 0,
    attach: (map) => {
      ensureSource(map, 'twin-warehouse-columns');
      if (!map.getLayer('twin-warehouses-extrusion')) {
        map.addLayer({
          id: 'twin-warehouses-extrusion',
          type: 'fill-extrusion',
          source: 'twin-warehouse-columns',
          minzoom: 8,
          layout: { visibility: 'none' },
          paint: {
            'fill-extrusion-color': WAREHOUSE_COLOR,
            // Depots read as solid blocks, so a higher floor than facilities.
            'fill-extrusion-height': columnHeight(1, 0.25),
            'fill-extrusion-base': 0,
            'fill-extrusion-opacity': 0.92,
            'fill-extrusion-vertical-gradient': true,
          },
        });
      }
      // Its own label layer rather than sharing `twin-warehouses-label` with the
      // 2D entry — sharing would mean two registry entries fighting over one
      // layer's visibility, and array order would silently decide the winner.
      // MapLibre symbols are viewport-aligned by default, so these stay upright
      // and readable over pitched geometry.
      if (!map.getLayer('twin-warehouses-label-3d')) {
        map.addLayer({
          id: 'twin-warehouses-label-3d',
          type: 'symbol',
          source: 'twin-warehouse-columns',
          minzoom: 8,
          layout: {
            visibility: 'none',
            'text-field': ['get', 'name'],
            'text-font': boldFont(map),
            'text-size': 11,
            'text-offset': [0, 1.4],
            'text-anchor': 'top',
          },
          paint: { 'text-color': '#4f46e5', 'text-halo-color': '#ffffff', 'text-halo-width': 1.5 },
        });
      }
    },
    update: (map, ctx) =>
      setData(map, 'twin-warehouse-columns', buildWarehouseColumnFeatures(ctx.twin)),
    setVisibility: (map, v) => {
      setLayerVisible(map, 'twin-warehouses-extrusion', v);
      setLayerVisible(map, 'twin-warehouses-label-3d', v);
    },
  },

  // ------------------------------------------------------------ FACILITY COLUMNS (3D)
  {
    id: 'facilities3d',
    label: 'Facility columns',
    description: 'Extruded columns — height encodes cost / capacity / route load, colour encodes state. Analytical overlay, off by default so the map itself reads first.',
    defaultVisible: false,
    dimension: '3d',
    interactiveLayerIds: ['twin-facilities-extrusion'],
    hasData: ({ twin }) => twin.facilities.length > 0,
    attach: (map) => {
      ensureSource(map, 'twin-facility-columns');
      if (!map.getLayer('twin-facilities-extrusion')) {
        map.addLayer({
          id: 'twin-facilities-extrusion',
          type: 'fill-extrusion',
          source: 'twin-facility-columns',
          minzoom: 8,
          layout: { visibility: 'none' },
          paint: {
            // NOTE: `fill-extrusion-opacity` is layer-level in MapLibre — it is
            // NOT data-driven. Per-feature alpha must go in the colour's alpha
            // channel instead.
            'fill-extrusion-color': FACILITY_COLOR,
            'fill-extrusion-height': columnHeight(),
            'fill-extrusion-base': 0,
            'fill-extrusion-opacity': 0.88,
            'fill-extrusion-vertical-gradient': true,
          },
        });
      }
    },
    update: (map, ctx) =>
      setData(map, 'twin-facility-columns', buildFacilityColumnFeatures(ctx.twin, ctx.result)),
    setVisibility: (map, v) => setLayerVisible(map, 'twin-facilities-extrusion', v),
  },
];

export const TWIN_LAYER_IDS: TwinLayerId[] = TWIN_LAYERS.map((l) => l.id);

/** Map from a clickable sub-layer id back to the entity kind it represents. */
export const INTERACTIVE_LAYER_KIND: Record<string, string> = {
  'twin-facilities-circle': 'facility',
  'twin-warehouses-circle': 'warehouse',
  'twin-routes-line': 'route',
  'twin-zones-circle': 'zone',
  // fill-extrusion layers are fully queryable, and the column builders mirror
  // id/kind/name, so clicks reach EntityInspector with no other changes.
  'twin-facilities-extrusion': 'facility',
  'twin-warehouses-extrusion': 'warehouse',
};

export function allInteractiveLayerIds(): string[] {
  return TWIN_LAYERS.flatMap((l) => l.interactiveLayerIds);
}
