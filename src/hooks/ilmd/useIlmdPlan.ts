/**
 * Runs the iLMD consolidation engine over the workspace's live pending demand.
 *
 * The engine itself (src/domain/ilmd) is framework-free and deterministic; this
 * hook is the thin data layer that feeds it:
 *
 *   ilmd_pending_demand_v  ->  DeliveryRequirement[]  ->  buildIntegratedPlan
 *
 * The plan is computed client-side, mirroring how the simulation workspace runs
 * runSimulation. Persisting a plan to integrated_delivery_plans is a separate,
 * explicit action -- viewing the scorecard should never write.
 */

import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useWorkspace } from '@/contexts/WorkspaceContext';
import {
  buildIntegratedPlan,
  type BuildPlanOutput,
  type ConsolidationPolicy,
  type DeliveryRequirement,
} from '@/domain/ilmd';
import type { LatLng } from '@/domain/geo';

export interface DeliveryCycle {
  id: string;
  workspace_id: string;
  name: string;
  cycle_start: string;
  cycle_end: string;
  cutoff_at: string | null;
  status: string;
}

/** Cycles for the active workspace, newest first. */
export function useDeliveryCycles() {
  const { workspaceId } = useWorkspace();

  return useQuery({
    queryKey: ['delivery-cycles', workspaceId],
    enabled: !!workspaceId,
    queryFn: async (): Promise<DeliveryCycle[]> => {
      const { data, error } = await supabase
        .from('delivery_cycles')
        .select('id, workspace_id, name, cycle_start, cycle_end, cutoff_at, status')
        .eq('workspace_id', workspaceId!)
        .order('cycle_start', { ascending: false });

      if (error) throw error;
      return (data ?? []) as DeliveryCycle[];
    },
  });
}

/** The cycle currently accepting demand, if any. */
export function useCurrentCycle() {
  const cycles = useDeliveryCycles();
  const current =
    cycles.data?.find((c) => c.status === 'open' || c.status === 'planning') ?? null;
  return { ...cycles, cycle: current };
}

interface PendingDemandRow {
  workspace_id: string;
  facility_id: string;
  program_id: string | null;
  program_name: string | null;
  source_invoice_id: string | null;
  source_requisition_id: string | null;
  submitted_at: string | null;
  packages: number | null;
  weight_kg: number | string | null;
  volume_m3: number | string | null;
  slot_demand: number | string | null;
  requires_cold_chain: boolean | null;
  priority_tier: string | null;
}

const num = (v: number | string | null | undefined): number => {
  const n = typeof v === 'string' ? parseFloat(v) : v;
  return Number.isFinite(n as number) ? (n as number) : 0;
};

export interface IlmdPlanResult extends BuildPlanOutput {
  /** Distinct demand rows before consolidation -- the fragmented job count. */
  demandRowCount: number;
  /** Requirements whose program could not be resolved. */
  unresolvedProgramCount: number;
  /** facilityId -> display name, so views can label rows without another query. */
  facilityNames: Record<string, string>;
}

/**
 * Build and run a plan for a cycle. Returns the plan, the scorecard, and the
 * fragmented-vs-integrated comparison.
 */
export function useIlmdPlan(cycleId: string | null, policy?: Partial<ConsolidationPolicy>) {
  const { workspaceId } = useWorkspace();
  const { data: cycles } = useDeliveryCycles();
  const cycle = cycles?.find((c) => c.id === cycleId) ?? null;

  return useQuery({
    queryKey: ['ilmd-plan', workspaceId, cycleId, policy],
    enabled: !!workspaceId && !!cycleId && !!cycle,
    queryFn: async (): Promise<IlmdPlanResult> => {
      // Kept out of the Promise.all tuple below: inferring this wide view type
      // inside the tuple exceeds TypeScript's instantiation-depth limit (TS2589).
      const demandRes = await supabase
        .from('ilmd_pending_demand_v')
        .select('*')
        .eq('workspace_id', workspaceId!)
        .returns<PendingDemandRow[]>();

      if (demandRes.error) throw demandRes.error;

      const [{ data: facilities, error: facError }, { data: warehouses }] = await Promise.all([
        supabase
          .from('facilities')
          .select('id, name, lat, lng')
          .eq('workspace_id', workspaceId!)
          .is('deleted_at', null),
        supabase
          .from('warehouses')
          .select('id, lat, lng')
          .eq('workspace_id', workspaceId!)
          .limit(1),
      ]);

      if (facError) throw facError;

      const rows = demandRes.data ?? [];

      // Each demand row is one program's demand at one facility: the atom the
      // engine consolidates. A synthetic id keeps the engine's ordering stable.
      const requirements: DeliveryRequirement[] = rows.map((row, index) => ({
        id: row.source_invoice_id ?? row.source_requisition_id ?? `demand-${index}`,
        cycleId: cycleId!,
        facilityId: row.facility_id,
        programId: row.program_id,
        programName: row.program_name ?? undefined,
        packages: num(row.packages),
        weightKg: num(row.weight_kg),
        volumeM3: num(row.volume_m3),
        slotDemand: num(row.slot_demand),
        requiresColdChain: !!row.requires_cold_chain,
        priorityTier: (row.priority_tier as DeliveryRequirement['priorityTier']) ?? undefined,
        submittedAt: row.submitted_at ?? undefined,
        sourceInvoiceId: row.source_invoice_id,
        sourceRequisitionId: row.source_requisition_id,
      }));

      const facilityLocations: Record<string, LatLng> = {};
      const facilityNames: Record<string, string> = {};
      for (const f of facilities ?? []) {
        facilityNames[f.id] = f.name ?? f.id;
        if (f.lat != null && f.lng != null) {
          facilityLocations[f.id] = { lat: Number(f.lat), lng: Number(f.lng) };
        }
      }

      const depotRow = warehouses?.[0];
      const depot: LatLng =
        depotRow?.lat != null && depotRow?.lng != null
          ? { lat: Number(depotRow.lat), lng: Number(depotRow.lng) }
          : { lat: 12.0, lng: 8.5167 }; // workspace default (Kano)

      const output = buildIntegratedPlan({
        requirements,
        ctx: { cycleId: cycleId!, cutoffAt: cycle?.cutoff_at ?? undefined },
        geo: { depot, facilityLocations },
        policy,
      });

      return {
        ...output,
        facilityNames,
        demandRowCount: rows.length,
        unresolvedProgramCount: requirements.filter((r) => !r.programId).length,
      };
    },
  });
}
