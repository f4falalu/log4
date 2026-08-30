/**
 * useMod4DispatcherMirror
 *
 * Mirrors an active Mod4 driver's navigation state for the Mod4 Dispatcher map.
 * Given the selected driver's active batch id, it resolves the route geometry,
 * ordered facility stops (with completed/current/pending status), and a navigation
 * summary (current stop, next stop, progress) — the same picture the driver sees
 * in the Mod4 app's Route screen.
 *
 * NOTE: This is intentionally self-contained to the Mod4 dispatcher. It does NOT
 * depend on the RouteServe `map/live` system (useLiveTracking / liveMapStore / maps-v3).
 */

import { useEffect, useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { parseRouteGeometry } from '@/lib/routeGeometry';

export type StopStatus = 'completed' | 'current' | 'pending';

export interface MirrorStop {
  id: string;
  name: string;
  address?: string;
  /** [lng, lat] */
  position: [number, number];
  index: number;
  status: StopStatus;
}

export interface DriverMirror {
  batchId: string;
  batchName: string;
  status: string;
  driverStatus: string | null;
  /** Ordered [lng, lat] pairs describing the route line. */
  routeCoords: [number, number][];
  stops: MirrorStop[];
  currentStopIndex: number;
  totalStops: number;
  completedStops: number;
  /** 0–100 */
  progress: number;
  currentStop: MirrorStop | null;
  nextStop: MirrorStop | null;
  estimatedDurationMin: number | null;
  estimatedDistanceKm: number | null;
}

interface WarehousePoint {
  id: string;
  name: string;
  lat: number | null;
  lng: number | null;
}

interface FacilityRow {
  id: string;
  name: string;
  address: string | null;
  lat: number | null;
  lng: number | null;
}

async function fetchBatchMirror(batchId: string): Promise<DriverMirror | null> {
  const { data: batch, error } = await supabase
    .from('delivery_batches')
    .select(
      'id, name, status, driver_status, current_stop_index, facility_ids, optimized_route, warehouse_id, estimated_duration_min, estimated_distance_km, warehouse:warehouses!warehouse_id(id, name, lat, lng)'
    )
    .eq('id', batchId)
    .single();

  if (error) throw error;
  if (!batch) return null;

  const facilityIds: string[] = (batch.facility_ids as string[]) || [];

  let facilities: FacilityRow[] = [];
  if (facilityIds.length > 0) {
    const { data: facs, error: facErr } = await supabase
      .from('facilities')
      .select('id, name, address, lat, lng')
      .in('id', facilityIds);
    if (facErr) throw facErr;
    facilities = (facs || []) as FacilityRow[];
  }

  const facilityById = new Map(facilities.map((f) => [f.id, f]));
  const currentStopIndex = batch.current_stop_index ?? 0;

  // Build ordered stops from facility_ids (the batch's optimized visiting order).
  const stops: MirrorStop[] = [];
  facilityIds.forEach((id) => {
    const f = facilityById.get(id);
    if (!f || f.lng == null || f.lat == null) return;
    const index = stops.length;
    stops.push({
      id: f.id,
      name: f.name,
      address: f.address ?? undefined,
      position: [Number(f.lng), Number(f.lat)],
      index,
      // Placeholder — status is assigned after we know each stop's final index.
      status: 'pending',
    });
  });

  stops.forEach((stop) => {
    stop.status =
      stop.index < currentStopIndex
        ? 'completed'
        : stop.index === currentStopIndex
          ? 'current'
          : 'pending';
  });

  const warehouse = (batch.warehouse as WarehousePoint | null) ?? null;
  const routeCoords = extractRouteCoords(batch.optimized_route, warehouse, stops);

  const totalStops = stops.length;
  const completedStops = Math.min(Math.max(currentStopIndex, 0), totalStops);
  const progress = totalStops > 0 ? (completedStops / totalStops) * 100 : 0;
  const currentStop = stops.find((s) => s.status === 'current') ?? null;
  const nextStop = stops.find((s) => s.index === currentStopIndex + 1) ?? null;

  return {
    batchId: batch.id,
    batchName: batch.name || `Batch ${batch.id.slice(0, 8)}`,
    status: batch.status,
    driverStatus: batch.driver_status ?? null,
    routeCoords,
    stops,
    currentStopIndex,
    totalStops,
    completedStops,
    progress,
    currentStop,
    nextStop,
    estimatedDurationMin: batch.estimated_duration_min ?? null,
    estimatedDistanceKm: batch.estimated_distance_km ?? null,
  };
}

/**
 * Resolve route line coordinates from the batch's optimized_route, falling back
 * to a straight warehouse → stops line when no road geometry is stored.
 */
function extractRouteCoords(
  optimizedRoute: unknown,
  warehouse: WarehousePoint | null,
  stops: MirrorStop[]
): [number, number][] {
  const hint =
    warehouse?.lat != null && warehouse?.lng != null
      ? { lat: Number(warehouse.lat), lng: Number(warehouse.lng) }
      : null;

  const roadPath = parseRouteGeometry(optimizedRoute, hint);
  if (roadPath.length > 1) return roadPath;

  // Fallback: straight line from warehouse through each stop in order.
  const coords: [number, number][] = [];
  if (warehouse?.lng != null && warehouse?.lat != null) {
    coords.push([Number(warehouse.lng), Number(warehouse.lat)]);
  }
  for (const stop of stops) {
    coords.push(stop.position);
  }
  return coords;
}

export function useMod4DispatcherMirror(batchId: string | null | undefined) {
  const queryClient = useQueryClient();
  const enabled = !!batchId;

  const query = useQuery({
    queryKey: ['mod4-dispatcher-mirror', batchId],
    queryFn: () => fetchBatchMirror(batchId!),
    enabled,
    staleTime: 5000,
    refetchInterval: 15000,
  });

  // Realtime: refetch when the mirrored batch row changes (e.g. current_stop_index,
  // status or driver_status advance as the driver progresses).
  useEffect(() => {
    if (!batchId) return;

    const channel = supabase
      .channel(`mod4-mirror-batch-${batchId}`)
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'delivery_batches',
          filter: `id=eq.${batchId}`,
        },
        () => {
          queryClient.invalidateQueries({
            queryKey: ['mod4-dispatcher-mirror', batchId],
          });
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [batchId, queryClient]);

  return useMemo(
    () => ({
      mirror: query.data ?? null,
      isLoading: query.isLoading,
      error: query.error,
    }),
    [query.data, query.isLoading, query.error]
  );
}
