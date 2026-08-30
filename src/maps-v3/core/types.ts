/**
 * Core type definitions for maps-v3 Live Map system
 */

export interface MapKernelEvents {
  onReady?: () => void;
  onError?: (error: Error) => void;
  onEntityClick?: (entityId: string, entityType: EntityType) => void;
  onEntityHover?: (entityId: string | null, entityType: EntityType | null) => void;
}

export type EntityType = 'driver' | 'vehicle' | 'delivery';

import type { StyleSpecification } from 'maplibre-gl';

export interface MapOptions {
  container: HTMLElement;
  center?: [number, number];
  zoom?: number;
  minZoom?: number;
  maxZoom?: number;
  /** Inline StyleSpecification or URL; falls back to getBasemapStyle() */
  style?: string | StyleSpecification;

  // --- 3D camera (all opt-in; omitting them preserves the 2D-locked default) ---
  /** Allow the user to tilt/rotate. Default false — the historical behaviour. */
  allowRotation?: boolean;
  /** Initial camera tilt in degrees. Default 0. */
  pitch?: number;
  /** Initial camera rotation in degrees. Default 0. */
  bearing?: number;
  /** Tilt ceiling. MapLibre's own default is 60; 85 is the hard limit. */
  maxPitch?: number;
  /** Show the NavigationControl compass (the reset-bearing affordance). Default false. */
  showCompass?: boolean;
  /** Where the NavigationControl docks. Default 'top-right' (historical behaviour). */
  navPosition?: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
  /**
   * Enable MSAA. MapLibre only reads this at construction — it cannot be
   * toggled later — so it must be decided when the kernel is initialised.
   * Default false.
   */
  antialias?: boolean;
}

export interface LayerOptions {
  visible?: boolean;
  interactive?: boolean;
}
