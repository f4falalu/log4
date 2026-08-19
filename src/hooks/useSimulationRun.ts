import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useWorkspace } from '@/contexts/WorkspaceContext';
import { toast } from 'sonner';
import { runSimulation } from '@/domain/simulation/runSimulation';
import type { Scenario, SimulationResult } from '@/domain/simulation/types';
import type { SupplyChainTwin } from '@/domain/twin/types';

/**
 * Executes the deterministic Simulation engine (client-side; the engine is pure
 * TS and could move to an edge function unchanged) and persists an auditable
 * run record — who/when/version/input_hash/result (brief §19, §32).
 */

/** Compact, searchable KPI subset stored alongside the full result JSONB. */
function extractMetrics(result: SimulationResult) {
  return {
    total_cost: result.cost,
    trips: result.tripsRequired,
    routes: result.routesRequired,
    distance_km: result.distanceKm,
    fleet_required: result.fleetRequired,
    service_level: result.serviceLevel,
    facilities_served: result.facilitiesServed,
    facilities_at_risk: result.facilitiesAtRisk.length,
    vehicle_utilization: result.vehicleUtilization,
  };
}

export interface RunSimulationArgs {
  scenario: Scenario;
  twin: SupplyChainTwin;
}

export function useSimulationRun() {
  const queryClient = useQueryClient();
  const { workspaceId } = useWorkspace();

  return useMutation({
    mutationFn: async ({ scenario, twin }: RunSimulationArgs): Promise<SimulationResult> => {
      const startedAt = performance.now();
      let result: SimulationResult;
      try {
        result = runSimulation(twin, scenario);
      } catch (e) {
        // Persist the failure for auditability, then surface it
        await supabase.from('simulation_runs').insert({
          scenario_id: scenario.id,
          workspace_id: workspaceId,
          simulation_version: scenario.simulationVersion,
          input_hash: 'error',
          status: 'failed',
          warnings: [{ message: (e as Error).message }],
        });
        await supabase.from('simulation_scenarios').update({ status: 'failed' }).eq('id', scenario.id);
        throw e;
      }
      const durationMs = Math.round(performance.now() - startedAt);
      const { data: userData } = await supabase.auth.getUser();

      const { error } = await supabase.from('simulation_runs').insert({
        scenario_id: scenario.id,
        workspace_id: workspaceId,
        simulation_version: result.simulationVersion,
        input_hash: result.inputHash,
        status: 'completed',
        result: result as unknown as Record<string, unknown>,
        metrics: extractMetrics(result),
        warnings: result.warnings,
        run_by: userData?.user?.id ?? null,
        duration_ms: durationMs,
      });
      if (error) throw error;

      await supabase.from('simulation_scenarios').update({ status: 'completed' }).eq('id', scenario.id);
      return result;
    },
    onSuccess: (_r, args) => {
      queryClient.invalidateQueries({ queryKey: ['simulation-runs', args.scenario.id] });
      queryClient.invalidateQueries({ queryKey: ['simulation-scenarios'] });
    },
    onError: (e: Error) => toast.error(`Simulation failed: ${e.message}`),
  });
}

export interface SimulationRunRecord {
  id: string;
  scenarioId: string;
  simulationVersion: string;
  inputHash: string;
  status: string;
  result: SimulationResult | null;
  metrics: Record<string, number> | null;
  runAt: string;
  durationMs?: number;
}

function mapRunRow(r: Record<string, any>): SimulationRunRecord {
  return {
    id: r.id,
    scenarioId: r.scenario_id,
    simulationVersion: r.simulation_version,
    inputHash: r.input_hash,
    status: r.status,
    result: (r.result as SimulationResult) ?? null,
    metrics: (r.metrics as Record<string, number>) ?? null,
    runAt: r.run_at,
    durationMs: r.duration_ms ?? undefined,
  };
}

/** History of runs for a scenario (newest first). */
export function useScenarioRuns(scenarioId: string | undefined) {
  return useQuery({
    queryKey: ['simulation-runs', scenarioId],
    enabled: !!scenarioId,
    queryFn: async () => {
      const { data, error } = await supabase.from('simulation_runs')
        .select('*')
        .eq('scenario_id', scenarioId!)
        .order('run_at', { ascending: false });
      if (error) throw error;
      return (data ?? []).map(mapRunRow);
    },
  });
}

/** The latest completed run for a scenario (used to render results without re-running). */
export function useLatestRun(scenarioId: string | undefined) {
  return useQuery({
    queryKey: ['simulation-runs', scenarioId, 'latest'],
    enabled: !!scenarioId,
    queryFn: async () => {
      const { data, error } = await supabase.from('simulation_runs')
        .select('*')
        .eq('scenario_id', scenarioId!)
        .eq('status', 'completed')
        .order('run_at', { ascending: false })
        .limit(1);
      if (error) throw error;
      return data && data.length > 0 ? mapRunRow(data[0]) : null;
    },
  });
}
