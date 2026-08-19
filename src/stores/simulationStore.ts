/**
 * Simulation / Digital Twin UI store.
 *
 * Ephemeral, session-only UI state for the map-first Digital Twin and
 * Simulation workspaces (selection, inspector, layer visibility, map view mode,
 * active scenario, comparison basket). Modelled on `commandCenterStore` — NOT
 * persisted, so selection never leaks across reloads or workspaces. Durable
 * scenario data lives in Supabase via the scenario hooks.
 */

import { create } from 'zustand';
import { TWIN_LAYERS, type TwinLayerId } from '@/map/layers/twin/registry';

export type EntityKind = 'facility' | 'warehouse' | 'vehicle' | 'route' | 'zone';

export interface SelectedEntity {
  kind: EntityKind;
  id: string;
}

/** What the simulation map renders: the current network, a scenario result, or the delta. */
export type MapViewMode = 'baseline' | 'scenario' | 'delta';

/** Flat plan view vs. pitched camera with extruded analytics. */
export type MapDimension = '2d' | '3d';

interface SimulationUIState {
  // Entity inspection (shared by twin + simulation maps)
  selectedEntity: SelectedEntity | null;
  selectEntity: (entity: SelectedEntity | null) => void;
  clearSelection: () => void;

  // Layer visibility (registry-driven)
  layers: Record<TwinLayerId, boolean>;
  toggleLayer: (id: TwinLayerId) => void;
  setLayer: (id: TwinLayerId, visible: boolean) => void;

  // Camera mode. Ephemeral like everything else here — a camera mode is a
  // gesture, not a workspace preference, and persisting it while `layers` reset
  // on reload would produce a tilted map with every 3D layer switched off.
  mapDimension: MapDimension;
  setMapDimension: (dimension: MapDimension) => void;

  // Simulation workspace
  activeScenarioId: string | null;
  setActiveScenario: (id: string | null) => void;
  controlPanelCollapsed: boolean;
  toggleControlPanel: (collapsed?: boolean) => void;
  mapViewMode: MapViewMode;
  setMapViewMode: (mode: MapViewMode) => void;
  resultPanelOpen: boolean;
  setResultPanelOpen: (open: boolean) => void;

  // Comparison basket (baseline + up to 2 scenarios, brief §24)
  comparisonIds: string[];
  toggleComparison: (id: string) => void;
  clearComparison: () => void;

  reset: () => void;
}

/** Boot state is 2D, so 3D-only layers start off regardless of their default. */
const initialLayers = TWIN_LAYERS.reduce(
  (acc, l) => ({ ...acc, [l.id]: l.dimension === '3d' ? false : l.defaultVisible }),
  {} as Record<TwinLayerId, boolean>,
);

export const useSimulationStore = create<SimulationUIState>((set) => ({
  selectedEntity: null,
  selectEntity: (entity) => set({ selectedEntity: entity }),
  clearSelection: () => set({ selectedEntity: null }),

  layers: { ...initialLayers },
  toggleLayer: (id) => set((s) => ({ layers: { ...s.layers, [id]: !s.layers[id] } })),
  setLayer: (id, visible) => set((s) => ({ layers: { ...s.layers, [id]: visible } })),

  mapDimension: '2d',
  setMapDimension: (dimension) =>
    set((s) => {
      // Re-entering a mode restores that mode's defaults. Deliberate: a user who
      // switched everything off can always escape by toggling twice.
      const layers = { ...s.layers };
      for (const l of TWIN_LAYERS) {
        const dim = l.dimension ?? 'any';
        if (dim === 'any') continue;
        layers[l.id] = dim === dimension ? l.defaultVisible : false;
      }
      return { mapDimension: dimension, layers };
    }),

  activeScenarioId: null,
  setActiveScenario: (id) => set({ activeScenarioId: id, selectedEntity: null }),
  controlPanelCollapsed: false,
  toggleControlPanel: (collapsed) =>
    set((s) => ({ controlPanelCollapsed: collapsed ?? !s.controlPanelCollapsed })),
  mapViewMode: 'scenario',
  setMapViewMode: (mode) => set({ mapViewMode: mode }),
  resultPanelOpen: true,
  setResultPanelOpen: (open) => set({ resultPanelOpen: open }),

  comparisonIds: [],
  toggleComparison: (id) =>
    set((s) => {
      if (s.comparisonIds.includes(id)) {
        return { comparisonIds: s.comparisonIds.filter((x) => x !== id) };
      }
      if (s.comparisonIds.length >= 2) {
        // keep the most recent two (baseline is always shown separately)
        return { comparisonIds: [s.comparisonIds[1], id] };
      }
      return { comparisonIds: [...s.comparisonIds, id] };
    }),
  clearComparison: () => set({ comparisonIds: [] }),

  reset: () =>
    set({
      selectedEntity: null,
      layers: { ...initialLayers },
      mapDimension: '2d',
      activeScenarioId: null,
      controlPanelCollapsed: false,
      mapViewMode: 'scenario',
      resultPanelOpen: true,
      comparisonIds: [],
    }),
}));
