import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useWorkspace } from '@/contexts/WorkspaceContext';
import { buildDigitalTwin, type BuildTwinInput } from '@/domain/twin/buildDigitalTwin';
import { currentState, historicalState } from '@/domain/twin/temporal';
import type { SupplyChainTwin, TwinTimeMode } from '@/domain/twin/types';

/**
 * Resolves the current workspace into a SupplyChainTwin (brief §3).
 *
 * Reads the CANONICAL operational tables and shapes them via the pure
 * `buildDigitalTwin` domain mapper. Each table is fetched resiliently — a
 * missing/blocked table yields [] rather than blanking the whole twin (§34).
 * Nothing is fabricated; absent data stays absent (§9).
 */

export interface UseDigitalTwinOptions {
  timeMode?: TwinTimeMode;
  rangeStart?: string;
  rangeEnd?: string;
  enabled?: boolean;
}

type Row = Record<string, any>;

/** Fetch helper that never throws — returns [] so one failing table can't blank the twin. */
async function safeSelect(table: string, columns: string, workspaceId: string, scoped = true): Promise<Row[]> {
  try {
    let q = supabase.from(table as any).select(columns);
    if (scoped) q = q.eq('workspace_id', workspaceId);
    const { data, error } = await q;
    if (error) {
      console.warn(`[useDigitalTwin] ${table} unavailable:`, error.message);
      return [];
    }
    return (data as Row[]) ?? [];
  } catch (e) {
    console.warn(`[useDigitalTwin] ${table} threw:`, e);
    return [];
  }
}

export function useDigitalTwin(options: UseDigitalTwinOptions = {}) {
  const { workspaceId } = useWorkspace();
  const { timeMode = 'current', rangeStart, rangeEnd, enabled = true } = options;

  return useQuery<SupplyChainTwin>({
    queryKey: ['digital-twin', workspaceId, timeMode, rangeStart, rangeEnd],
    enabled: !!workspaceId && enabled,
    staleTime: 60_000,
    gcTime: 300_000,
    queryFn: async () => {
      const ws = workspaceId!;

      const [
        facilities,
        warehouses,
        vehicles,
        routes,
        routeFacilities,
        zones,
        serviceAreas,
        serviceAreaFacilities,
        programs,
        systemSettings,
        workspaceSettingsRows,
      ] = await Promise.all([
        safeSelect(
          'facilities',
          'id,name,type,lat,lng,lga,service_zone,zone_id,warehouse_code,program,level_of_care,capacity,storage_capacity,deleted_at',
          ws,
        ).then((rows) => rows.filter((r) => !r.deleted_at)),
        safeSelect('warehouses', 'id,name,warehouse_type,parent_id,capacity,total_capacity_m3,storage_conditions,lat,lng,is_active', ws),
        safeSelect('vehicles', 'id,type,capacity,max_weight,gross_weight_kg,status,fuel_efficiency', ws),
        safeSelect('routes', 'id,warehouse_id,service_area_id,total_distance_km,estimated_duration_min,status', ws),
        safeSelect('route_facilities', 'route_id,facility_id,sequence_order', ws, false),
        safeSelect('zones', 'id,name,region_center', ws),
        safeSelect('service_areas', 'id,name,zone_id,warehouse_id,delivery_frequency,sla_hours,max_distance_km', ws),
        safeSelect('service_area_facilities', 'service_area_id,facility_id', ws, false),
        safeSelect('programs', 'id,name', ws),
        safeSelect('system_settings', 'key,value_numeric,value_text', ws, false).then((rows) =>
          rows.map((r) => ({ key: r.key, value: r.value_numeric ?? r.value_text })),
        ),
        safeSelect('workspace_settings', 'currency,currency_symbol', ws),
      ]);

      const input: BuildTwinInput = {
        workspaceId: ws,
        facilities,
        warehouses,
        vehicles,
        routes,
        routeFacilities,
        zones,
        serviceAreas,
        serviceAreaFacilities,
        programs,
        systemSettings,
        workspaceSettings: workspaceSettingsRows[0] ?? null,
        temporalState:
          timeMode === 'historical' && rangeStart && rangeEnd
            ? historicalState(rangeStart, rangeEnd)
            : currentState(),
      };

      return buildDigitalTwin(input);
    },
  });
}
