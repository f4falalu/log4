/**
 * Program composition and program schedule for a vehicle.
 *
 * Every vehicle surface was program-blind: programs appeared only at batch level
 * and nothing anywhere paired a program with a date or a vehicle. Now that
 * consignments carry program_id (migration 20260818000001), both are derivable.
 *
 * Note the sibling hook useVehiclePayload deliberately caps at .limit(1) because
 * it only needs the current batch for the payload card. That contract is left
 * alone; this hook returns the full upcoming schedule instead.
 */

import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';

/** One program's share of a load. */
export interface ProgramShare {
  programId: string | null;
  programName: string;
  packages: number;
  weightKg: number;
  slotDemand: number;
  /** Percentage of the batch's total packages, 0-100. */
  pct: number;
}

export interface VehicleScheduledBatch {
  batchId: string;
  name: string;
  scheduledDate: string | null;
  status: string;
  cycleName: string | null;
  stops: number;
  totalPackages: number;
  composition: ProgramShare[];
}

// 'as const' so the literals satisfy the generated batch_status enum;
// note the hyphen in 'in-progress' -- 'in_progress' throws 22P02.
const ACTIVE_STATUSES = ['planned', 'assigned', 'in-progress'] as const;

function buildComposition(
  rows: Array<{
    program_id: string | null;
    program_name: string | null;
    quantity: number | null;
    weight_kg: number | null;
    slot_demand: number | null;
  }>,
): { composition: ProgramShare[]; totalPackages: number } {
  const byProgram = new Map<string, ProgramShare>();
  let totalPackages = 0;

  for (const row of rows) {
    const key = row.program_id ?? '__unassigned__';
    const quantity = Number(row.quantity) || 0;
    totalPackages += quantity;

    const existing =
      byProgram.get(key) ??
      ({
        programId: row.program_id,
        programName: row.program_name ?? 'Unassigned',
        packages: 0,
        weightKg: 0,
        slotDemand: 0,
        pct: 0,
      } satisfies ProgramShare);

    existing.packages += quantity;
    existing.weightKg += (Number(row.weight_kg) || 0) * quantity;
    existing.slotDemand += Number(row.slot_demand) || 0;
    byProgram.set(key, existing);
  }

  const composition = [...byProgram.values()]
    .map((share) => ({
      ...share,
      weightKg: Math.round(share.weightKg * 100) / 100,
      pct: totalPackages > 0 ? Math.round((share.packages / totalPackages) * 1000) / 10 : 0,
    }))
    .sort((a, b) => b.packages - a.packages);

  return { composition, totalPackages };
}

/**
 * Upcoming batches for a vehicle, each with its program composition.
 * This is the vehicle's program schedule.
 */
export function useVehicleProgramSchedule(vehicleId?: string | null) {
  return useQuery({
    queryKey: ['vehicle-program-schedule', vehicleId],
    enabled: !!vehicleId,
    queryFn: async (): Promise<VehicleScheduledBatch[]> => {
      const { data: batches, error: batchError } = await supabase
        .from('delivery_batches')
        .select('id, name, scheduled_date, status, facility_ids, cycle_id')
        .eq('vehicle_id', vehicleId!)
        .in('status', ACTIVE_STATUSES)
        .order('scheduled_date', { ascending: true });

      if (batchError) throw batchError;
      if (!batches || batches.length === 0) return [];

      const batchIds = batches.map((b) => b.id);
      const cycleIds = [...new Set(batches.map((b) => b.cycle_id).filter(Boolean))] as string[];

      const [{ data: items, error: itemError }, { data: cycles }] = await Promise.all([
        supabase
          .from('payload_items')
          .select('batch_id, program_id, quantity, weight_kg, slot_demand, program:programs(name)')
          .in('batch_id', batchIds),
        cycleIds.length
          ? supabase.from('delivery_cycles').select('id, name').in('id', cycleIds)
          : Promise.resolve({ data: [] as Array<{ id: string; name: string }> }),
      ]);

      if (itemError) throw itemError;

      const cycleNames = new Map((cycles ?? []).map((c) => [c.id, c.name]));

      const itemsByBatch = new Map<string, Parameters<typeof buildComposition>[0]>();
      for (const item of (items ?? []) as any[]) {
        const list = itemsByBatch.get(item.batch_id) ?? [];
        list.push({
          program_id: item.program_id,
          program_name: item.program?.name ?? null,
          quantity: item.quantity,
          weight_kg: item.weight_kg,
          slot_demand: item.slot_demand,
        });
        itemsByBatch.set(item.batch_id, list);
      }

      return batches.map((batch) => {
        const { composition, totalPackages } = buildComposition(itemsByBatch.get(batch.id) ?? []);
        return {
          batchId: batch.id,
          name: batch.name,
          scheduledDate: batch.scheduled_date,
          status: batch.status,
          cycleName: batch.cycle_id ? (cycleNames.get(batch.cycle_id) ?? null) : null,
          stops: batch.facility_ids?.length ?? 0,
          totalPackages,
          composition,
        };
      });
    },
  });
}

/** Program composition of a single batch's load. */
export function useBatchProgramComposition(batchId?: string | null) {
  return useQuery({
    queryKey: ['batch-program-composition', batchId],
    enabled: !!batchId,
    queryFn: async (): Promise<ProgramShare[]> => {
      const { data, error } = await supabase
        .from('payload_items')
        .select('program_id, quantity, weight_kg, slot_demand, program:programs(name)')
        .eq('batch_id', batchId!);

      if (error) throw error;

      const rows = ((data ?? []) as any[]).map((item) => ({
        program_id: item.program_id,
        program_name: item.program?.name ?? null,
        quantity: item.quantity,
        weight_kg: item.weight_kg,
        slot_demand: item.slot_demand,
      }));

      return buildComposition(rows).composition;
    },
  });
}
