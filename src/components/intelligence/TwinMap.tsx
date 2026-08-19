/**
 * TwinMap — the map-first analytical canvas for the Digital Twin & Simulation.
 *
 * Owns a LiveMapKernel (single style load, no setStyle) exactly like
 * DashboardMapLibre, and renders entities through the layer REGISTRY rather than
 * hardcoding layers (§7). Selection/inspection happens in-place (§6): clicking a
 * feature emits an entity; the page opens an inspector without leaving the map.
 *
 * Container uses `h-full w-full` per the documented MapLibre sizing rule
 * (absolute inset-0 collapses to height 0).
 */

import { useEffect, useRef } from 'react';
import type maplibregl from 'maplibre-gl';
import { LiveMapKernel } from '@/maps-v3/core/LiveMapKernel';
import { getMapLibreStyle } from '@/lib/mapConfig';
import type { SupplyChainTwin } from '@/domain/twin/types';
import type { SimulationResult } from '@/domain/simulation/types';
import {
  TWIN_LAYERS,
  INTERACTIVE_LAYER_KIND,
  allInteractiveLayerIds,
  layerMatchesDimension,
  type LayerContext,
  type TwinLayerId,
} from '@/map/layers/twin/registry';
import { twinBounds } from '@/lib/twinMapFeatures';
import type { EntityKind, MapDimension, SelectedEntity } from '@/stores/simulationStore';

/** Camera tilt used by 3D mode. Below MapLibre's 60° ceiling, which upstream
 *  flags as the point past which rendering issues start. */
const PITCH_3D = 50;

interface TwinMapProps {
  twin: SupplyChainTwin | undefined;
  result?: SimulationResult | null;
  layers: Record<TwinLayerId, boolean>;
  onSelectEntity?: (entity: SelectedEntity) => void;
  fitOnLoad?: boolean;
  /**
   * Construct the map with 3D capability (tilt/rotate handlers, compass, MSAA).
   * Read ONCE at mount — `antialias` is a WebGL context attribute MapLibre only
   * accepts in the constructor, so this cannot be changed later.
   */
  enable3D?: boolean;
  /** Current camera mode. Requires `enable3D`. */
  dimension?: MapDimension;
}

export function TwinMap({
  twin,
  result,
  layers,
  onSelectEntity,
  fitOnLoad = true,
  enable3D = false,
  dimension = '2d',
}: TwinMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const kernelRef = useRef<LiveMapKernel | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const readyRef = useRef(false);
  const didFitRef = useRef(false);

  // latest-closure refs so long-lived handlers never capture stale props
  const ctxRef = useRef<LayerContext>({ twin: twin!, result });
  const layersRef = useRef(layers);
  const onSelectRef = useRef(onSelectEntity);
  const enable3DRef = useRef(enable3D);
  const dimensionRef = useRef(dimension);
  ctxRef.current = { twin: twin!, result };
  layersRef.current = layers;
  onSelectRef.current = onSelectEntity;
  dimensionRef.current = dimension;

  /** A layer draws only if it's switched on AND belongs to the current camera mode. */
  const applyVisibility = (map: maplibregl.Map) => {
    const is3D = dimensionRef.current === '3d';
    for (const def of TWIN_LAYERS) {
      def.setVisibility(map, !!layersRef.current[def.id] && layerMatchesDimension(def, is3D));
    }
  };

  const applyAll = () => {
    const map = mapRef.current;
    if (!map || !readyRef.current || !ctxRef.current.twin) return;
    for (const def of TWIN_LAYERS) {
      def.attach(map);
      def.update(map, ctxRef.current);
    }
    applyVisibility(map);
  };

  // --- init once ---
  useEffect(() => {
    if (!containerRef.current) return;
    const kernel = new LiveMapKernel({
      onReady: () => {
        const map = kernel.getMap();
        if (!map) return;
        mapRef.current = map;
        readyRef.current = true;

        applyAll();

        // fit to network once
        if (fitOnLoad && !didFitRef.current && ctxRef.current.twin) {
          const b = twinBounds(ctxRef.current.twin);
          if (b) {
            kernel.fitBounds(b, { padding: 60, maxZoom: 13 });
            didFitRef.current = true;
          }
        }

        // in-place selection
        const interactive = allInteractiveLayerIds();
        const handleClick = (e: maplibregl.MapLayerMouseEvent) => {
          const f = e.features?.[0];
          if (!f) return;
          const kind = INTERACTIVE_LAYER_KIND[f.layer.id] as EntityKind | undefined;
          const id = (f.properties as Record<string, unknown> | null)?.id;
          if (kind && id) onSelectRef.current?.({ kind, id: String(id) });
        };
        for (const layerId of interactive) {
          map.on('click', layerId, handleClick);
          map.on('mouseenter', layerId, () => (map.getCanvas().style.cursor = 'pointer'));
          map.on('mouseleave', layerId, () => (map.getCanvas().style.cursor = ''));
        }
      },
      onError: (err) => console.error('[TwinMap] kernel error:', err),
    });

    kernelRef.current = kernel;
    kernel.init({
      container: containerRef.current,
      // Detailed streets basemap, NOT the default Positron. Positron is a
      // deliberately minimal data-viz style — it draws almost no roads and few
      // POIs, which makes a tilted view read as empty. Liberty carries the road
      // network, POIs and building footprints that make 3D worth entering.
      // Chosen at init: the kernel loads its style exactly once, never setStyle.
      style: getMapLibreStyle('streets'),
      allowRotation: enable3DRef.current,
      // 60° is MapLibre's own ceiling; upstream flags anything beyond it as
      // experimental. Plenty of tilt for reading column heights.
      maxPitch: enable3DRef.current ? 60 : undefined,
      showCompass: enable3DRef.current,
      antialias: enable3DRef.current,
      // Out from behind the page's LayerControl (absolute right-4 top-4), and
      // stacked above the existing ScaleControl.
      navPosition: enable3DRef.current ? 'bottom-right' : 'top-right',
    });

    return () => {
      readyRef.current = false;
      mapRef.current = null;
      didFitRef.current = false;
      kernel.destroy();
      kernelRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // --- data changes ---
  useEffect(() => {
    applyAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [twin, result]);

  // --- visibility changes ---
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !readyRef.current) return;
    applyVisibility(map);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layers]);

  // --- camera mode ---
  // Camera only: never re-inits, never calls setStyle, and deliberately does NOT
  // re-fit. `fitBounds` solves for a frustum containing the bounds, so refitting
  // at pitch 50 would shrink the network every time the user pressed 3D.
  useEffect(() => {
    const kernel = kernelRef.current;
    const map = mapRef.current;
    if (!kernel || !map || !readyRef.current || !enable3DRef.current) return;

    const is3D = dimension === '3d';
    kernel.easeTo(
      {
        pitch: is3D ? PITCH_3D : 0,
        bearing: is3D ? map.getBearing() : 0,
        duration: 700,
        // Without this MapLibre drops the animation under prefers-reduced-motion
        // and can skip applying the final camera state with it.
        essential: true,
      },
      enable3DRef.current ? 60 : undefined,
    );
    applyVisibility(map);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dimension]);

  return (
    <div className="relative h-full w-full">
      {/* h-full/w-full — NOT absolute inset-0 (MapLibre forces position:relative → 0-height collapse) */}
      <div ref={containerRef} className="h-full w-full" />
    </div>
  );
}
