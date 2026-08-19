/**
 * DashboardMapLibre.tsx
 *
 * Contextual MapLibre map for the FleetOps Command Center.
 *
 * Facility markers are BATCH-SCOPED GeoJSON layers (one point per batch-stop),
 * coloured by state and driven by `feature-state` so selection/hover dim or
 * highlight without rebuilding the source. Sequence numbers appear on the active
 * batch. Hover is bidirectional with the list: hovering a marker sets the shared
 * store hover (ringing the matching card) and vice-versa — the store→map path is
 * an imperative subscription so hover never re-renders this component.
 *
 * Shows: batch route lines, batch-stop facility markers (+ sequence), warehouses.
 */

import { useRef, useEffect, useState, useCallback } from 'react';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { useTheme } from 'next-themes';
import { Layers, Warehouse as WarehouseIcon, Route as RouteIcon, MapPin } from 'lucide-react';
import { LiveMapKernel } from '@/maps-v3/core/LiveMapKernel';
import { getBasemapStyle } from '@/maps-v3/styles/basemap';
import { DEFAULT_MAP_CENTER } from '@/lib/constants';
import { cn } from '@/lib/utils';
import type { Facility, Warehouse, DeliveryBatch } from '@/types';
import { ZOOM_BREAKPOINTS } from '@/lib/mapDesignSystem';
import { regularFont } from '@/lib/mapFonts';
import { parseRouteGeometry } from '@/lib/routeGeometry';
import {
  FACILITY_SOURCE,
  FACILITY_CIRCLE_LAYER,
  FACILITY_LABEL_LAYER,
  FEATURE_ID_PROP,
  buildFacilityFeatures,
  facilityFeatureIndex,
  computeBatchState,
} from '@/lib/batchMapFeatures';
import { useCommandCenterStore } from '@/stores/commandCenterStore';
import { useCommandCenterDerived } from '@/hooks/useCommandCenterDerived';

interface DashboardMapLibreProps {
  facilities?: Facility[];
  warehouses?: Warehouse[];
  batches?: DeliveryBatch[];
  selectedBatchId?: string | null;
  onBatchClick?: (batchId: string) => void;
  className?: string;
}

const LINE_SOURCE = 'batches';
const LINE_SOLID = 'batch-lines-solid';
const LINE_DASHED = 'batch-lines-dashed';

const BATCH_STATUS_COLORS: Record<string, string> = {
  planned: '#9ca3af',
  assigned: '#3b82f6',
  'in-progress': '#f59e0b',
  completed: '#10b981',
};

function buildLineFeatures(batches: DeliveryBatch[], warehouses: Warehouse[]): GeoJSON.Feature[] {
  const features: GeoJSON.Feature[] = [];
  batches.forEach((batch) => {
    const batchFacilities = Array.isArray(batch.facilities) ? batch.facilities : [];
    if (batch.status === 'cancelled' || batchFacilities.length === 0) return;

    const warehouse = warehouses.find((w) => w.id === batch.warehouseId);
    if (!warehouse || !isFinite(warehouse.lng) || !isFinite(warehouse.lat)) return;

    const roadPath = parseRouteGeometry(batch.optimizedRoute, {
      lat: warehouse.lat,
      lng: warehouse.lng,
    });

    let coords: [number, number][];
    if (roadPath.length > 1) {
      coords = roadPath;
    } else {
      coords = [[warehouse.lng, warehouse.lat]];
      batchFacilities.forEach((f) => {
        if (isFinite(f.lng) && isFinite(f.lat)) coords.push([f.lng, f.lat]);
      });
    }

    features.push({
      type: 'Feature',
      properties: {
        id: batch.id,
        status: batch.status,
        color: BATCH_STATUS_COLORS[batch.status] || '#8b5cf6',
        width: batch.status === 'in-progress' ? 5 : 4,
        dashed: batch.status === 'planned' || batch.status === 'assigned' || batch.status === 'completed',
      },
      geometry: { type: 'LineString', coordinates: coords },
    });
  });
  return features;
}

export function DashboardMapLibre({
  warehouses = [],
  batches = [],
  selectedBatchId = null,
  onBatchClick,
  className,
}: DashboardMapLibreProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const kernelRef = useRef<LiveMapKernel | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markersRef = useRef<maplibregl.Marker[]>([]);
  const facilityIndexRef = useRef<Array<{ fid: string; batchId: string }>>([]);
  const batchIdsRef = useRef<string[]>([]);
  const onBatchClickRef = useRef(onBatchClick);
  const [mapLoaded, setMapLoaded] = useState(false);
  const { resolvedTheme } = useTheme();
  const isDark = resolvedTheme === 'dark';

  const layers = useCommandCenterStore((s) => s.layers);
  const toggleLayer = useCommandCenterStore((s) => s.toggleLayer);

  const derived = useCommandCenterDerived(batches);
  const exceptionIds = new Set(derived.exceptions.map((e) => e.batch.id));

  onBatchClickRef.current = onBatchClick;

  // -- feature-state application (selection + hover), read imperatively --------
  const applyStates = useCallback(() => {
    const map = mapRef.current;
    if (!map || !map.getSource(FACILITY_SOURCE)) return;
    const { selectedBatchId: sel, hoveredBatchId: hov } = useCommandCenterStore.getState();

    for (const { fid, batchId } of facilityIndexRef.current) {
      map.setFeatureState({ source: FACILITY_SOURCE, id: fid }, computeBatchState(batchId, sel, hov));
    }
    if (map.getSource(LINE_SOURCE)) {
      for (const batchId of batchIdsRef.current) {
        map.setFeatureState({ source: LINE_SOURCE, id: batchId }, computeBatchState(batchId, sel, hov));
      }
    }
  }, []);

  // -- create sources + layers (idempotent); called on load and after setStyle -
  const ensureLayers = useCallback((map: maplibregl.Map) => {
    const font = regularFont(map);

    if (!map.getSource(LINE_SOURCE)) {
      map.addSource(LINE_SOURCE, {
        type: 'geojson',
        promoteId: 'id',
        data: { type: 'FeatureCollection', features: [] },
      });
      const lineOpacity: any = [
        'case',
        ['boolean', ['feature-state', 'dim'], false], 0.12,
        ['case', ['boolean', ['feature-state', 'active'], false], 1, 0.7],
      ];
      const lineWidth: any = [
        'case',
        ['boolean', ['feature-state', 'active'], false], ['+', ['get', 'width'], 1.5], ['get', 'width'],
      ];
      map.addLayer({
        id: LINE_SOLID,
        type: 'line',
        source: LINE_SOURCE,
        filter: ['!', ['get', 'dashed']],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': ['get', 'color'], 'line-width': lineWidth, 'line-opacity': lineOpacity },
      });
      map.addLayer({
        id: LINE_DASHED,
        type: 'line',
        source: LINE_SOURCE,
        filter: ['get', 'dashed'],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': ['get', 'color'],
          'line-width': lineWidth,
          'line-opacity': lineOpacity,
          'line-dasharray': [4, 3],
        },
      });
    }

    if (!map.getSource(FACILITY_SOURCE)) {
      map.addSource(FACILITY_SOURCE, {
        type: 'geojson',
        promoteId: FEATURE_ID_PROP,
        data: { type: 'FeatureCollection', features: [] },
      });
      map.addLayer({
        id: FACILITY_CIRCLE_LAYER,
        type: 'circle',
        source: FACILITY_SOURCE,
        paint: {
          'circle-color': ['get', 'color'],
          'circle-radius': [
            'interpolate', ['linear'], ['zoom'],
            6, ['case', ['boolean', ['feature-state', 'active'], false], 4, 3],
            12, ['case', ['boolean', ['feature-state', 'active'], false], 8, 5.5],
            16, ['case', ['boolean', ['feature-state', 'active'], false], 12, 8],
          ],
          'circle-opacity': ['case', ['boolean', ['feature-state', 'dim'], false], 0.2, 0.9],
          'circle-stroke-width': 1.5,
          'circle-stroke-color': '#ffffff',
          'circle-stroke-opacity': ['case', ['boolean', ['feature-state', 'dim'], false], 0.2, 1],
        },
      });
      map.addLayer({
        id: FACILITY_LABEL_LAYER,
        type: 'symbol',
        source: FACILITY_SOURCE,
        minzoom: ZOOM_BREAKPOINTS.Z2,
        layout: {
          'text-field': ['to-string', ['get', 'seq']],
          'text-font': font,
          'text-size': 11,
          'text-allow-overlap': true,
          'text-ignore-placement': true,
        },
        paint: {
          'text-color': '#ffffff',
          'text-halo-color': ['get', 'color'],
          'text-halo-width': 1.6,
          // Sequence numbers only show for the focused (active) batch to avoid clutter
          'text-opacity': ['case', ['boolean', ['feature-state', 'active'], false], 1, 0],
        },
      });
    }
  }, []);

  // -- push current data into the sources + reapply states + visibility --------
  const updateData = useCallback(() => {
    const map = mapRef.current;
    if (!map || !map.getSource(FACILITY_SOURCE)) return;

    (map.getSource(LINE_SOURCE) as maplibregl.GeoJSONSource)?.setData({
      type: 'FeatureCollection',
      features: buildLineFeatures(batches, warehouses),
    });
    (map.getSource(FACILITY_SOURCE) as maplibregl.GeoJSONSource).setData(
      buildFacilityFeatures(batches, { exceptionIds })
    );

    facilityIndexRef.current = facilityFeatureIndex(batches);
    batchIdsRef.current = batches
      .filter((b) => b.status !== 'cancelled' && (b.facilities?.length ?? 0) > 0)
      .map((b) => b.id);

    applyStates();
    applyVisibility();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [batches, warehouses, applyStates]);

  const applyVisibility = useCallback(() => {
    const map = mapRef.current;
    if (!map) return;
    const { layers: L } = useCommandCenterStore.getState();
    const setVis = (id: string, on: boolean) => {
      if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
    };
    setVis(FACILITY_CIRCLE_LAYER, L.facilities);
    setVis(FACILITY_LABEL_LAYER, L.facilities);
    setVis(LINE_SOLID, L.routes);
    setVis(LINE_DASHED, L.routes);
    markersRef.current.forEach((m) => {
      m.getElement().style.display = L.warehouses ? '' : 'none';
    });
  }, []);

  // Latest-closure refs so long-lived effects/handlers don't capture stale data
  // and don't churn effect dependencies (which would re-trigger setStyle).
  const ensureLayersRef = useRef(ensureLayers);
  const updateDataRef = useRef(updateData);
  const applyStatesRef = useRef(applyStates);
  const applyVisibilityRef = useRef(applyVisibility);
  ensureLayersRef.current = ensureLayers;
  updateDataRef.current = updateData;
  applyStatesRef.current = applyStates;
  applyVisibilityRef.current = applyVisibility;

  // -- init map via the shared LiveMapKernel -----------------------------------
  // We reuse the same kernel that powers /map/live (single style load, resize on
  // load + ResizeObserver, no setStyle thrash) so this map renders reliably. The
  // kernel owns the MapLibre instance; we drive our own batch/facility/route
  // layers on the raw map it exposes. Re-init on light/dark flip loads the
  // matching basemap once instead of diffing styles at runtime.
  useEffect(() => {
    if (!containerRef.current || kernelRef.current) return;

    const kernel = new LiveMapKernel({
      onReady: () => {
        const map = kernel.getMap();
        if (!map) return;
        mapRef.current = map;

        ensureLayersRef.current(map);
        updateDataRef.current();

        // Interaction handlers — reference the latest onBatchClick via ref.
        const emitClick = (e: maplibregl.MapLayerMouseEvent) => {
          const batchId = e.features?.[0]?.properties?.batchId ?? e.features?.[0]?.properties?.id;
          if (batchId) onBatchClickRef.current?.(String(batchId));
        };
        const setHover = (batchId?: unknown) => {
          map.getCanvas().style.cursor = 'pointer';
          if (batchId) useCommandCenterStore.getState().setHover(String(batchId));
        };
        const clearHover = () => {
          map.getCanvas().style.cursor = '';
          useCommandCenterStore.getState().clearHover();
        };
        [FACILITY_CIRCLE_LAYER, LINE_SOLID, LINE_DASHED].forEach((id) => {
          map.on('click', id, emitClick);
          map.on('mousemove', id, (e) => {
            const f = e.features?.[0]?.properties;
            setHover(f?.batchId ?? f?.id);
          });
          map.on('mouseleave', id, clearHover);
        });

        setMapLoaded(true);
      },
      onError: (err) => console.error('[DashboardMapLibre] map error:', err),
    });

    kernel.init({
      container: containerRef.current,
      center: DEFAULT_MAP_CENTER,
      zoom: 7,
      style: getBasemapStyle(isDark ? 'dark' : 'light'),
    });
    kernelRef.current = kernel;

    // store → map: reapply feature-state on hover/selection changes (no re-render)
    const unsub = useCommandCenterStore.subscribe((state, prev) => {
      if (state.hoveredBatchId !== prev.hoveredBatchId || state.selectedBatchId !== prev.selectedBatchId) {
        applyStatesRef.current();
      }
    });

    return () => {
      unsub();
      markersRef.current.forEach((m) => m.remove());
      markersRef.current = [];
      kernel.destroy();
      kernelRef.current = null;
      mapRef.current = null;
      setMapLoaded(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isDark]);

  // -- data change -------------------------------------------------------------
  useEffect(() => {
    if (!mapLoaded) return;
    updateDataRef.current();
  }, [mapLoaded, batches, warehouses]);

  // -- layer toggles -----------------------------------------------------------
  useEffect(() => {
    if (!mapLoaded) return;
    applyVisibilityRef.current();
  }, [layers, mapLoaded]);

  // -- warehouse DOM markers ---------------------------------------------------
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded) return;

    markersRef.current.forEach((m) => m.remove());
    markersRef.current = [];

    warehouses.forEach((wh) => {
      if (!Number.isFinite(wh.lng) || !Number.isFinite(wh.lat)) return;
      const el = document.createElement('div');
      el.style.cssText = `
        width: 26px; height: 26px;
        background: #3b82f6; border: 2.5px solid white; border-radius: 6px;
        box-shadow: 0 2px 6px rgba(0,0,0,0.3); cursor: default;
        display: flex; align-items: center; justify-content: center;`;
      el.innerHTML = `<span style="color:white;font-size:12px;font-weight:700;">W</span>`;
      el.title = wh.name;
      const marker = new maplibregl.Marker({ element: el }).setLngLat([wh.lng, wh.lat]).addTo(map);
      markersRef.current.push(marker);
    });
    applyVisibilityRef.current();
  }, [warehouses, mapLoaded]);

  // -- fly to selected batch ---------------------------------------------------
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded || !selectedBatchId) return;

    const batch = batches.find((b) => b.id === selectedBatchId);
    const batchFacilities = Array.isArray(batch?.facilities) ? batch!.facilities : [];
    if (!batch || batchFacilities.length === 0) return;

    const warehouse = warehouses.find((w) => w.id === batch.warehouseId);
    const bounds = new maplibregl.LngLatBounds();
    if (warehouse && isFinite(warehouse.lng) && isFinite(warehouse.lat)) {
      bounds.extend([warehouse.lng, warehouse.lat]);
    }
    batchFacilities.forEach((f) => {
      if (isFinite(f.lng) && isFinite(f.lat)) bounds.extend([f.lng, f.lat]);
    });
    if (!bounds.isEmpty()) map.fitBounds(bounds, { padding: 60, maxZoom: 13, duration: 800 });
  }, [selectedBatchId, batches, warehouses, mapLoaded]);

  const layerToggles: Array<{ key: 'facilities' | 'warehouses' | 'routes'; label: string; Icon: typeof MapPin }> = [
    { key: 'facilities', label: 'Facilities', Icon: MapPin },
    { key: 'routes', label: 'Routes', Icon: RouteIcon },
    { key: 'warehouses', label: 'Warehouses', Icon: WarehouseIcon },
  ];

  return (
    <div className={cn('relative bg-muted/20', className)}>
      {/* h-full/w-full (not `absolute inset-0`): MapLibre's stylesheet forces
          `.maplibregl-map { position: relative }`, which beats Tailwind's
          `.absolute` on source order and neutralises `inset-0`, collapsing the
          container to height:0 (blank map, 300px canvas fallback). Sizing by
          height instead is immune to that position override. */}
      <div ref={containerRef} className="h-full w-full" />

      {/* Layer toggle control */}
      <div className="absolute top-3 left-3 z-10 rounded-lg bg-background/95 backdrop-blur-md border border-border shadow-lg p-1.5">
        <div className="flex items-center gap-1 px-1 pb-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
          <Layers className="h-3 w-3" /> Layers
        </div>
        <div className="flex flex-col gap-0.5">
          {layerToggles.map(({ key, label, Icon }) => (
            <button
              key={key}
              onClick={() => toggleLayer(key)}
              aria-pressed={layers[key]}
              className={cn(
                'flex items-center gap-2 rounded-md px-2 py-1 text-xs transition-colors',
                layers[key]
                  ? 'bg-primary/10 text-primary'
                  : 'text-muted-foreground hover:bg-accent/50'
              )}
            >
              <Icon className="h-3.5 w-3.5" />
              {label}
            </button>
          ))}
        </div>
      </div>

      {!mapLoaded && (
        <div className="absolute inset-0 flex items-center justify-center bg-muted/30 z-10">
          <div className="flex flex-col items-center gap-2 text-muted-foreground text-sm">
            <div className="h-5 w-5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
            Loading map…
          </div>
        </div>
      )}
    </div>
  );
}
