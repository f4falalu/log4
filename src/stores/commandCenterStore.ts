/**
 * Command Center (Control Tower) UI store
 *
 * Ephemeral, session-only UI state for the FleetOps `/fleetops` dashboard:
 * selection, hover, multi-select, search, filters and map layer toggles.
 *
 * Design notes:
 *  - This is intentionally NOT persisted. Selection/hover must never survive a
 *    reload or leak across workspaces. Only saved filter *presets* persist, and
 *    they live in a separate store (`useCommandCenterPresets`) keyed by workspace.
 *  - Bidirectional list<->map hover sync is the load-bearing reason this is a
 *    zustand store rather than lifted `useState`: components subscribe to just
 *    the slice they care about, so hovering a marker re-renders only the two
 *    affected cards and the map can read hover imperatively via `.subscribe`.
 */

import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';

export type BatchStatusFilter =
  | 'all'
  | 'planned'
  | 'assigned'
  | 'in-progress'
  | 'completed'
  | 'delayed';

export type BatchPriorityFilter = 'all' | 'low' | 'medium' | 'high' | 'urgent';

export type MapLayerKey = 'facilities' | 'warehouses' | 'routes' | 'vehicles';

export interface CommandCenterState {
  // Selection / focus
  selectedBatchId: string | null;
  hoveredBatchId: string | null;
  /** When set, the inspector opens on this tab (e.g. "vehicle" from an Assign action). */
  inspectorTab: string | null;

  // Multi-select / bulk
  multiSelectMode: boolean;
  selectedIds: Set<string>;

  // Search + filters
  searchQuery: string;
  statusFilter: BatchStatusFilter;
  priorityFilter: BatchPriorityFilter;
  warehouseFilter: string; // warehouseId or 'all'
  activePresetId: string | null;
  /** When true, restrict the list to batches flagged as exceptions ("needs attention"). */
  exceptionsOnly: boolean;

  // Map layer visibility
  layers: Record<MapLayerKey, boolean>;

  /** Current on-screen batch order (exceptions first), published by the list for keyboard nav. */
  visibleOrder: string[];
  setVisibleOrder: (ids: string[]) => void;

  // Actions — selection
  select: (id: string | null) => void;
  /** Select a batch and open the inspector on a specific tab. */
  openInspector: (id: string, tab?: string) => void;
  setInspectorTab: (tab: string | null) => void;
  setHover: (id: string | null) => void;
  clearHover: () => void;

  // Actions — multi-select
  enterMultiSelect: (on?: boolean) => void;
  toggleSelect: (id: string) => void;
  clearSelectedIds: () => void;

  // Actions — search / filters
  setSearch: (query: string) => void;
  setStatusFilter: (status: BatchStatusFilter) => void;
  setPriorityFilter: (priority: BatchPriorityFilter) => void;
  setWarehouseFilter: (warehouseId: string) => void;
  setActivePreset: (id: string | null) => void;
  toggleExceptionsOnly: (on?: boolean) => void;
  /** Clear status/priority/search/exception filters back to defaults. */
  resetFilters: () => void;

  // Actions — map layers
  toggleLayer: (key: MapLayerKey) => void;

  // Housekeeping
  reset: () => void;
  /** Drop selection/hover that no longer exist after a realtime data swap. */
  pruneMissing: (existingIds: Set<string>) => void;
}

const initialLayers: Record<MapLayerKey, boolean> = {
  facilities: true,
  warehouses: true,
  routes: true,
  vehicles: false,
};

const initialState = {
  selectedBatchId: null as string | null,
  hoveredBatchId: null as string | null,
  inspectorTab: null as string | null,
  multiSelectMode: false,
  selectedIds: new Set<string>(),
  searchQuery: '',
  statusFilter: 'all' as BatchStatusFilter,
  priorityFilter: 'all' as BatchPriorityFilter,
  warehouseFilter: 'all',
  activePresetId: null as string | null,
  exceptionsOnly: false,
  layers: initialLayers,
  visibleOrder: [] as string[],
};

export const useCommandCenterStore = create<CommandCenterState>((set) => ({
  ...initialState,

  select: (id) =>
    set((state) => ({
      // Clicking the already-selected batch deselects (matches legacy toggle behavior)
      selectedBatchId: state.selectedBatchId === id ? null : id,
      inspectorTab: null,
    })),

  openInspector: (id, tab) => set({ selectedBatchId: id, inspectorTab: tab ?? null }),

  setInspectorTab: (tab) => set({ inspectorTab: tab }),

  setHover: (id) =>
    set((state) => (state.hoveredBatchId === id ? state : { hoveredBatchId: id })),

  clearHover: () =>
    set((state) => (state.hoveredBatchId === null ? state : { hoveredBatchId: null })),

  enterMultiSelect: (on) =>
    set((state) => {
      const next = on ?? !state.multiSelectMode;
      return {
        multiSelectMode: next,
        selectedIds: next ? state.selectedIds : new Set<string>(),
      };
    }),

  toggleSelect: (id) =>
    set((state) => {
      const next = new Set(state.selectedIds);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return { selectedIds: next };
    }),

  clearSelectedIds: () => set({ selectedIds: new Set<string>() }),

  setSearch: (query) => set({ searchQuery: query }),
  setStatusFilter: (status) => set({ statusFilter: status, activePresetId: null }),
  setPriorityFilter: (priority) => set({ priorityFilter: priority, activePresetId: null }),
  setWarehouseFilter: (warehouseId) => set({ warehouseFilter: warehouseId, activePresetId: null }),
  setActivePreset: (id) => set({ activePresetId: id }),

  toggleExceptionsOnly: (on) =>
    set((state) => ({ exceptionsOnly: on ?? !state.exceptionsOnly })),

  resetFilters: () =>
    set({
      searchQuery: '',
      statusFilter: 'all',
      priorityFilter: 'all',
      exceptionsOnly: false,
      activePresetId: null,
    }),

  toggleLayer: (key) =>
    set((state) => ({
      layers: { ...state.layers, [key]: !state.layers[key] },
    })),

  setVisibleOrder: (ids) =>
    set((state) => {
      if (
        state.visibleOrder.length === ids.length &&
        state.visibleOrder.every((id, i) => id === ids[i])
      ) {
        return state;
      }
      return { visibleOrder: ids };
    }),

  reset: () => set({ ...initialState, selectedIds: new Set<string>(), layers: { ...initialLayers } }),

  pruneMissing: (existingIds) =>
    set((state) => {
      const patch: Partial<CommandCenterState> = {};
      if (state.selectedBatchId && !existingIds.has(state.selectedBatchId)) {
        patch.selectedBatchId = null;
      }
      if (state.hoveredBatchId && !existingIds.has(state.hoveredBatchId)) {
        patch.hoveredBatchId = null;
      }
      if (state.selectedIds.size > 0) {
        const filtered = new Set([...state.selectedIds].filter((id) => existingIds.has(id)));
        if (filtered.size !== state.selectedIds.size) patch.selectedIds = filtered;
      }
      return Object.keys(patch).length ? patch : state;
    }),
}));

// ---------------------------------------------------------------------------
// Saved filter presets — persisted separately, scoped per workspace.
// ---------------------------------------------------------------------------

export interface FilterPreset {
  id: string;
  name: string;
  status: BatchStatusFilter;
  priority: BatchPriorityFilter;
  warehouseId: string;
  search?: string;
}

interface PresetsState {
  /** workspaceId -> presets */
  byWorkspace: Record<string, FilterPreset[]>;
  addPreset: (workspaceId: string, preset: FilterPreset) => void;
  removePreset: (workspaceId: string, presetId: string) => void;
  getPresets: (workspaceId: string) => FilterPreset[];
}

export const useCommandCenterPresets = create<PresetsState>()(
  persist(
    (set, get) => ({
      byWorkspace: {},
      addPreset: (workspaceId, preset) =>
        set((state) => ({
          byWorkspace: {
            ...state.byWorkspace,
            [workspaceId]: [...(state.byWorkspace[workspaceId] ?? []), preset],
          },
        })),
      removePreset: (workspaceId, presetId) =>
        set((state) => ({
          byWorkspace: {
            ...state.byWorkspace,
            [workspaceId]: (state.byWorkspace[workspaceId] ?? []).filter((p) => p.id !== presetId),
          },
        })),
      getPresets: (workspaceId) => get().byWorkspace[workspaceId] ?? [],
    }),
    {
      name: 'command-center-presets',
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({ byWorkspace: state.byWorkspace }),
    }
  )
);
