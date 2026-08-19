import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useWorkspace } from '@/contexts/WorkspaceContext';
import { toast } from 'sonner';
import type { Assumption, Scenario, ScenarioStatus } from '@/domain/simulation/types';
import type { PolicySet } from '@/domain/twin/types';
import type { CostModel } from '@/domain/cost/types';
import { createScenarioSchema, type CreateScenarioInput } from '@/domain/scenario/schema';
import { duplicateScenario } from '@/domain/scenario/operations';
import { SIMULATION_VERSION } from '@/domain/simulation/runSimulation';

/**
 * Scenario persistence (brief §11, §25). Every read/write is workspace-scoped
 * (RLS enforces isolation server-side too). The domain <-> DB mapping keeps the
 * engine ignorant of Supabase.
 */

type Row = Record<string, any>;

const POLICY_KEYS: (keyof PolicySet)[] = [
  'deliveryFrequencyDays',
  'maxRouteDurationHours',
  'maxVehicleUtilization',
  'workingDays',
  'serviceLevelTarget',
];

function mapScenarioRow(
  row: Row,
  assumptionRows: Row[] = [],
  overrideRows: Row[] = [],
): Scenario {
  const assumptions: Assumption[] = assumptionRows.map((a) => ({
    key: a.key,
    scope: a.scope,
    scopeId: a.scope_id ?? undefined,
    value: a.value ?? undefined,
    valueText: a.value_text ?? undefined,
    unit: a.unit ?? undefined,
    source: a.source ?? 'user',
  }));

  const policyOverrides: Partial<PolicySet> = {};
  for (const o of overrideRows) {
    if (o.inherited) continue;
    if ((POLICY_KEYS as string[]).includes(o.policy_key)) {
      const v = typeof o.value === 'object' && o.value !== null && 'value' in o.value ? o.value.value : o.value;
      const n = Number(v);
      if (Number.isFinite(n)) policyOverrides[o.policy_key as keyof PolicySet] = n;
    }
  }

  return {
    id: row.id,
    workspaceId: row.workspace_id,
    name: row.name,
    description: row.description ?? undefined,
    status: row.status as ScenarioStatus,
    baselineSource: row.baseline_source,
    baselineDate: row.baseline_date ?? undefined,
    horizonStart: row.horizon_start ?? undefined,
    horizonEnd: row.horizon_end ?? undefined,
    assumptions,
    policyOverrides,
    costModel: (row.cost_model ?? { contractType: 'per_km' }) as CostModel,
    simulationVersion: row.simulation_version ?? SIMULATION_VERSION,
    createdBy: row.created_by ?? undefined,
    createdAt: row.created_at ?? undefined,
    updatedAt: row.updated_at ?? undefined,
  };
}

/** List scenarios (excludes archived unless requested). Includes latest run metrics for cards. */
export function useScenarios(opts: { includeArchived?: boolean } = {}) {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: ['simulation-scenarios', workspaceId, opts.includeArchived ?? false],
    enabled: !!workspaceId,
    staleTime: 30_000,
    queryFn: async () => {
      let q = supabase.from('simulation_scenarios')
        .select('*')
        .eq('workspace_id', workspaceId!)
        .order('updated_at', { ascending: false });
      if (!opts.includeArchived) q = q.neq('status', 'archived');
      const { data, error } = await q;
      if (error) throw error;
      return (data ?? []).map((r) => mapScenarioRow(r));
    },
  });
}

/** Full scenario with assumptions + policy overrides assembled. */
export function useScenario(scenarioId: string | undefined) {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: ['simulation-scenario', scenarioId],
    enabled: !!scenarioId && !!workspaceId,
    queryFn: async () => {
      const [{ data: scenario, error: e1 }, { data: assumptions, error: e2 }, { data: overrides, error: e3 }] =
        await Promise.all([
          supabase.from('simulation_scenarios').select('*').eq('id', scenarioId!).single(),
          supabase.from('scenario_assumptions').select('*').eq('scenario_id', scenarioId!),
          supabase.from('scenario_policy_overrides').select('*').eq('scenario_id', scenarioId!),
        ]);
      if (e1) throw e1;
      if (e2) throw e2;
      if (e3) throw e3;
      return mapScenarioRow(scenario, assumptions ?? [], overrides ?? []);
    },
  });
}

/** Fetch several full scenarios (with children) — used by the comparison view (§24). */
export function useFullScenarios(ids: string[]) {
  const { workspaceId } = useWorkspace();
  const key = ids.slice().sort().join(',');
  return useQuery({
    queryKey: ['simulation-scenarios-full', workspaceId, key],
    enabled: !!workspaceId && ids.length > 0,
    queryFn: async (): Promise<Scenario[]> => {
      const [{ data: scenarios }, { data: assumptions }, { data: overrides }] = await Promise.all([
        supabase.from('simulation_scenarios').select('*').in('id', ids),
        supabase.from('scenario_assumptions').select('*').in('scenario_id', ids),
        supabase.from('scenario_policy_overrides').select('*').in('scenario_id', ids),
      ]);
      return (scenarios ?? []).map((s: Row) =>
        mapScenarioRow(
          s,
          (assumptions ?? []).filter((a: Row) => a.scenario_id === s.id),
          (overrides ?? []).filter((o: Row) => o.scenario_id === s.id),
        ),
      );
    },
  });
}

async function persistScenarioChildren(
  scenarioId: string,
  workspaceId: string,
  assumptions: Assumption[],
  policyOverrides: Partial<PolicySet>,
) {
  if (assumptions.length > 0) {
    const rows = assumptions.map((a) => ({
      scenario_id: scenarioId,
      workspace_id: workspaceId,
      key: a.key,
      scope: a.scope,
      scope_id: a.scopeId ?? null,
      value: a.value ?? null,
      value_text: a.valueText ?? null,
      unit: a.unit ?? null,
      source: a.source ?? 'user',
    }));
    const { error } = await supabase.from('scenario_assumptions').insert(rows);
    if (error) throw error;
  }
  const overrideRows = Object.entries(policyOverrides)
    .filter(([, v]) => v !== undefined && Number.isFinite(v as number))
    .map(([policy_key, v]) => ({
      scenario_id: scenarioId,
      workspace_id: workspaceId,
      policy_key,
      value: { value: v },
      inherited: false,
    }));
  if (overrideRows.length > 0) {
    const { error } = await supabase.from('scenario_policy_overrides').insert(overrideRows);
    if (error) throw error;
  }
}

export function useCreateScenario() {
  const queryClient = useQueryClient();
  const { workspaceId } = useWorkspace();
  return useMutation({
    mutationFn: async (input: CreateScenarioInput) => {
      const parsed = createScenarioSchema.parse(input);
      const { data: userData } = await supabase.auth.getUser();
      const { data: scenario, error } = await supabase.from('simulation_scenarios')
        .insert({
          workspace_id: workspaceId,
          name: parsed.name,
          description: parsed.description ?? null,
          status: 'ready',
          baseline_source: parsed.baselineSource,
          baseline_date: parsed.baselineDate ?? null,
          horizon_start: parsed.horizonStart ?? null,
          horizon_end: parsed.horizonEnd ?? null,
          cost_model: parsed.costModel,
          simulation_version: SIMULATION_VERSION,
          created_by: userData?.user?.id ?? null,
        })
        .select()
        .single();
      if (error) throw error;
      await persistScenarioChildren(scenario.id, workspaceId!, parsed.assumptions, parsed.policyOverrides);
      return mapScenarioRow(scenario, [], []);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['simulation-scenarios'] });
      toast.success('Scenario created');
    },
    onError: (e: Error) => toast.error(`Failed to create scenario: ${e.message}`),
  });
}

/** Replace a scenario's assumptions/policy/cost model (edit flow). */
export function useUpdateScenario() {
  const queryClient = useQueryClient();
  const { workspaceId } = useWorkspace();
  return useMutation({
    mutationFn: async (scenario: Scenario) => {
      const { error } = await supabase.from('simulation_scenarios')
        .update({
          name: scenario.name,
          description: scenario.description ?? null,
          baseline_source: scenario.baselineSource,
          baseline_date: scenario.baselineDate ?? null,
          horizon_start: scenario.horizonStart ?? null,
          horizon_end: scenario.horizonEnd ?? null,
          cost_model: scenario.costModel,
        })
        .eq('id', scenario.id);
      if (error) throw error;
      // Replace children
      await supabase.from('scenario_assumptions').delete().eq('scenario_id', scenario.id);
      await supabase.from('scenario_policy_overrides').delete().eq('scenario_id', scenario.id);
      await persistScenarioChildren(scenario.id, workspaceId!, scenario.assumptions, scenario.policyOverrides);
      return scenario;
    },
    onSuccess: (s) => {
      queryClient.invalidateQueries({ queryKey: ['simulation-scenarios'] });
      queryClient.invalidateQueries({ queryKey: ['simulation-scenario', s.id] });
      toast.success('Scenario updated');
    },
    onError: (e: Error) => toast.error(`Failed to update scenario: ${e.message}`),
  });
}

export function useDuplicateScenario() {
  const queryClient = useQueryClient();
  const { workspaceId } = useWorkspace();
  return useMutation({
    mutationFn: async (source: Scenario) => {
      // The list-shaped Scenario has no children; re-fetch assumptions + policy
      // overrides so the duplicate is a faithful copy (brief §25).
      const [{ data: assumptions }, { data: overrides }] = await Promise.all([
        supabase.from('scenario_assumptions').select('*').eq('scenario_id', source.id),
        supabase.from('scenario_policy_overrides').select('*').eq('scenario_id', source.id),
      ]);
      const full = mapScenarioRow(
        {
          id: source.id,
          workspace_id: source.workspaceId,
          name: source.name,
          description: source.description,
          status: source.status,
          baseline_source: source.baselineSource,
          baseline_date: source.baselineDate,
          horizon_start: source.horizonStart,
          horizon_end: source.horizonEnd,
          cost_model: source.costModel,
          simulation_version: source.simulationVersion,
        },
        assumptions ?? [],
        overrides ?? [],
      );
      const draft = duplicateScenario(full);
      const { data: userData } = await supabase.auth.getUser();
      const { data: scenario, error } = await supabase.from('simulation_scenarios')
        .insert({
          workspace_id: workspaceId,
          name: draft.name,
          description: draft.description ?? null,
          status: 'ready',
          baseline_source: draft.baselineSource,
          baseline_date: draft.baselineDate ?? null,
          horizon_start: draft.horizonStart ?? null,
          horizon_end: draft.horizonEnd ?? null,
          cost_model: draft.costModel,
          simulation_version: SIMULATION_VERSION,
          created_by: userData?.user?.id ?? null,
        })
        .select()
        .single();
      if (error) throw error;
      await persistScenarioChildren(scenario.id, workspaceId!, draft.assumptions, draft.policyOverrides);
      return mapScenarioRow(scenario, [], []);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['simulation-scenarios'] });
      toast.success('Scenario duplicated');
    },
    onError: (e: Error) => toast.error(`Failed to duplicate scenario: ${e.message}`),
  });
}

export function useSetScenarioStatus() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, status }: { id: string; status: ScenarioStatus }) => {
      const { error } = await supabase.from('simulation_scenarios').update({ status }).eq('id', id);
      if (error) throw error;
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['simulation-scenarios'] }),
    onError: (e: Error) => toast.error(`Failed to update status: ${e.message}`),
  });
}

export function useRenameScenario() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, name }: { id: string; name: string }) => {
      const { error } = await supabase.from('simulation_scenarios').update({ name }).eq('id', id);
      if (error) throw error;
    },
    onSuccess: (_d, v) => {
      queryClient.invalidateQueries({ queryKey: ['simulation-scenarios'] });
      queryClient.invalidateQueries({ queryKey: ['simulation-scenario', v.id] });
    },
    onError: (e: Error) => toast.error(`Failed to rename: ${e.message}`),
  });
}

export { mapScenarioRow };
