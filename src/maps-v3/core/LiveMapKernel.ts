/**
 * LiveMapKernel - Single owner of the MapLibre instance
 *
 * Design Principles:
 * 1. Single Owner: One MapLibre instance per kernel lifecycle
 * 2. No setStyle: Load style once at initialization
 * 3. Layer Isolation: Layers don't know about each other
 * 4. Deterministic Updates: Same data always produces same render
 * 5. Proper Cleanup: All layers detach on kernel destroy
 */

import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { BaseLayer } from '../layers/BaseLayer';
import { getBasemapStyle } from '../styles/basemap';
import type { MapKernelEvents, MapOptions } from './types';
import { DEFAULT_MAP_CENTER, DEFAULT_MAP_ZOOM } from '@/lib/constants';

export class LiveMapKernel {
  private map: maplibregl.Map | null = null;
  private layers = new Map<string, BaseLayer>();
  private events: MapKernelEvents;
  private destroyed = false;
  private styleLoaded = false;
  private resizeObserver: ResizeObserver | null = null;

  constructor(events?: MapKernelEvents) {
    this.events = events ?? {};
  }

  /**
   * Initialize the map in the given container
   */
  init(options: MapOptions): void {
    if (this.destroyed) {
      console.error('Cannot initialize a destroyed kernel');
      return;
    }

    if (this.map) {
      console.warn('Kernel already initialized');
      return;
    }

    const {
      container,
      center = DEFAULT_MAP_CENTER,
      zoom = DEFAULT_MAP_ZOOM,
      minZoom = 3,
      maxZoom = 18,
      style,
      allowRotation = false,
      pitch = 0,
      bearing = 0,
      maxPitch,
      showCompass = false,
      antialias = false,
      navPosition = 'top-right',
    } = options;

    this.map = new maplibregl.Map({
      container,
      style: style ?? getBasemapStyle(),
      center,
      zoom,
      minZoom,
      maxZoom,
      pitch,
      bearing,
      ...(maxPitch !== undefined ? { maxPitch } : {}),
      // Tilt/rotate stays off unless a caller opts in — the 2D-locked contract
      // the other kernel consumers rely on.
      dragRotate: allowRotation,
      pitchWithRotate: allowRotation,
      antialias,
      attributionControl: false,
    });

    // Add controls
    this.map.addControl(
      // visualizePitch makes the compass needle double as a pitch readout, and
      // clicking it resets north — the built-in affordance for 3D.
      new maplibregl.NavigationControl({ showCompass, visualizePitch: showCompass }),
      navPosition
    );
    this.map.addControl(
      new maplibregl.ScaleControl({ unit: 'metric' }),
      'bottom-right'
    );

    // Watch the container for size changes (e.g. sidebar toggle, panel open)
    this.resizeObserver = new ResizeObserver(() => {
      this.map?.resize();
    });
    this.resizeObserver.observe(container);

    // Handle map load event
    this.map.on('load', () => {
      this.styleLoaded = true;
      // Force resize in case the container's dimensions weren't yet settled when
      // MapLibre read them during construction (common with flex/absolute layouts).
      this.map!.resize();
      this.attachAllLayers();
      this.events.onReady?.();
    });

    // Provide a 1×1 transparent fallback for any sprite image the basemap
    // style references but that isn't in the sprite sheet (e.g. "circle-11"
    // in some OpenFreeMap variants). Without this MapLibre logs a warning and
    // skips the icon; with it the map renders silently.
    this.map.on('styleimagemissing', (e) => {
      if (this.map && !this.map.hasImage(e.id)) {
        this.map.addImage(e.id, { width: 1, height: 1, data: new Uint8Array(4) });
      }
    });

    // Handle errors
    this.map.on('error', (e) => {
      const error = new Error(e.error?.message ?? 'Map error');
      console.error('Map error:', error);
      this.events.onError?.(error);
    });
  }

  /**
   * Register a layer with the kernel
   * Will be attached when map is ready
   */
  registerLayer(id: string, layer: BaseLayer): void {
    if (this.layers.has(id)) {
      console.warn(`Layer ${id} is already registered`);
      return;
    }

    this.layers.set(id, layer);

    // Attach immediately if map is already loaded
    if (this.map && this.styleLoaded) {
      layer.attach(this.map);
    }
  }

  /**
   * Remove a layer from the kernel
   */
  removeLayer(id: string): void {
    const layer = this.layers.get(id);
    if (layer) {
      layer.detach();
      this.layers.delete(id);
    }
  }

  /**
   * Get a registered layer by ID
   */
  getLayer(id: string): BaseLayer | undefined {
    return this.layers.get(id);
  }

  /**
   * Fly to a location
   */
  flyTo(center: [number, number], zoom?: number): void {
    if (!this.map) {
      console.warn('Cannot fly to location: map not initialized');
      return;
    }

    this.map.flyTo({
      center,
      zoom: zoom ?? this.map.getZoom(),
      duration: 1500,
    });
  }

  /**
   * Enable or disable user tilt/rotate after construction.
   * Lets a view flip between 2D and 3D without re-creating the map (the kernel
   * loads its style exactly once, so re-init is not an option).
   */
  setRotationEnabled(enabled: boolean): void {
    if (!this.map) return;
    if (enabled) {
      this.map.dragRotate.enable();
      this.map.touchZoomRotate.enableRotation();
      this.map.keyboard.enable();
    } else {
      this.map.dragRotate.disable();
      this.map.touchZoomRotate.disableRotation();
    }
  }

  /**
   * Animate the camera (pitch/bearing/center/zoom).
   *
   * `maxPitch` has to be raised before easing the pitch up and lowered only
   * after easing back down, otherwise MapLibre clamps the transition mid-flight.
   */
  easeTo(options: maplibregl.EaseToOptions, maxPitch?: number): void {
    if (!this.map) return;
    const targetPitch = options.pitch ?? this.map.getPitch();
    const raising = maxPitch !== undefined && targetPitch > this.map.getPitch();

    if (raising) this.map.setMaxPitch(maxPitch);
    this.map.easeTo(options);
    if (maxPitch !== undefined && !raising) {
      this.map.once('moveend', () => this.map?.setMaxPitch(maxPitch));
    }
  }

  /**
   * Fit bounds to show all features
   */
  fitBounds(
    bounds: [[number, number], [number, number]],
    options?: { padding?: number; maxZoom?: number }
  ): void {
    if (!this.map) {
      console.warn('Cannot fit bounds: map not initialized');
      return;
    }

    this.map.fitBounds(bounds, {
      padding: options?.padding ?? 50,
      maxZoom: options?.maxZoom ?? 15,
      duration: 1500,
    });
  }

  /**
   * Get the raw MapLibre instance
   * Use with caution - prefer using kernel methods
   */
  getMap(): maplibregl.Map | null {
    return this.map;
  }

  /**
   * Check if the map is ready
   */
  isReady(): boolean {
    return this.styleLoaded && this.map !== null;
  }

  /**
   * Destroy the kernel and release all resources
   */
  destroy(): void {
    if (this.destroyed) {
      return;
    }

    this.destroyed = true;
    this.detachAllLayers();

    this.resizeObserver?.disconnect();
    this.resizeObserver = null;

    if (this.map) {
      this.map.remove();
      this.map = null;
    }

    this.layers.clear();
    this.styleLoaded = false;
  }

  /**
   * Attach all registered layers to the map
   */
  private attachAllLayers(): void {
    if (!this.map) return;

    this.layers.forEach((layer) => {
      try {
        layer.attach(this.map!);
      } catch (error) {
        console.error(`Failed to attach layer ${layer.layerId}:`, error);
      }
    });
  }

  /**
   * Detach all layers from the map
   */
  private detachAllLayers(): void {
    this.layers.forEach((layer) => {
      try {
        layer.detach();
      } catch (error) {
        console.error(`Failed to detach layer ${layer.layerId}:`, error);
      }
    });
  }
}
