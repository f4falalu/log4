/**
 * useCommandCenterDerived
 *
 * Client-side OPERATIONAL derivations for the Command Center: per-batch capacity/
 * utilization, stop counts, exception detection, and the state-aware "next action".
 *
 * IMPORTANT: This is deliberately separate from `dashboard/KPIMetrics.tsx`, which
 * forbids client-side aggregation of *analytics* KPIs (those must come pre-computed
 * from `useDashboardSummary`). The values here are live operator counts derived from
 * the already-loaded `delivery_batches` array — not analytics — so they belong on the
 * client. See plan Decision 2 (a server RPC for Delayed/Assigned/Stops is the
 * long-term home for the ribbon's operational tier).
 */

import { useMemo } from 'react';
import type { DeliveryBatch, Vehicle } from '@/types';
import { useVehicles } from '@/hooks/useVehicles';
import { getBatchNextAction, type BatchNextAction } from '@/lib/batchActions';

export type { BatchNextAction };

export type ExceptionReason =
  | 'no-vehicle'
  | 'no-driver'
  | 'capacity-exceeded'
  | 'late-departure';

export interface BatchDerived {
  stops: number;
  /** 0..100 payload utilization when weight + vehicle capacity are known, else null. */
  utilizationPct: number | null;
  vehicleMaxWeight: number | null;
  isException: boolean;
  exceptionReasons: ExceptionReason[];
  nextAction: BatchNextAction;
}

export interface CommandCenterDerived {
  byId: Map<string, BatchDerived>;
  exceptions: Array<{ batch: DeliveryBatch; reasons: ExceptionReason[] }>;
  counts: {
    total: number;
    assigned: number;
    delayed: number;
    stops: number;
    exceptions: number;
  };
}

const ACTIVE_STATUSES = new Set(['planned', 'assigned', 'in-progress']);

function hasVehicle(batch: DeliveryBatch): boolean {
  return Boolean(batch.vehicleId || (batch.vehicleIds && batch.vehicleIds.length > 0));
}

function resolveVehicle(batch: DeliveryBatch, vehicles: Vehicle[]): Vehicle | undefined {
  const id = batch.vehicleId ?? batch.vehicleIds?.[0];
  if (!id) return undefined;
  return vehicles.find((v) => v.id === id);
}

/** Parse `scheduledDate` (+ optional `scheduledTime` "HH:MM") into a Date, or null. */
function scheduledDateTime(batch: DeliveryBatch): Date | null {
  if (!batch.scheduledDate) return null;
  const time = /^\d{1,2}:\d{2}/.test(batch.scheduledTime ?? '') ? batch.scheduledTime : '00:00';
  const dt = new Date(`${batch.scheduledDate}T${time}`);
  return isNaN(dt.getTime()) ? null : dt;
}

export function useCommandCenterDerived(batches: DeliveryBatch[]): CommandCenterDerived {
  const { data: vehicles = [] } = useVehicles();

  return useMemo(() => {
    const byId = new Map<string, BatchDerived>();
    const exceptions: CommandCenterDerived['exceptions'] = [];
    const now = Date.now();

    let assigned = 0;
    let delayed = 0;
    let stops = 0;

    for (const batch of batches) {
      const batchStops = Array.isArray(batch.facilities) ? batch.facilities.length : 0;
      stops += batchStops;

      if (batch.status === 'assigned') assigned += 1;

      const reasons: ExceptionReason[] = [];
      const vehicle = resolveVehicle(batch, vehicles);
      const vehicleMaxWeight = vehicle?.maxWeight ?? null;

      // Exception rules (only meaningful for not-yet-completed work)
      const isActive = ACTIVE_STATUSES.has(batch.status);
      if (isActive && !hasVehicle(batch)) reasons.push('no-vehicle');
      if (isActive && !batch.driverId) reasons.push('no-driver');

      let utilizationPct: number | null = null;
      if (typeof batch.totalQuantity === 'number' && vehicleMaxWeight && vehicleMaxWeight > 0) {
        utilizationPct = Math.round((batch.totalQuantity / vehicleMaxWeight) * 100);
        if (utilizationPct > 100) reasons.push('capacity-exceeded');
      }

      // Late departure: scheduled in the past but not yet started
      if (batch.status === 'planned' || batch.status === 'assigned') {
        const when = scheduledDateTime(batch);
        if (when && when.getTime() < now) reasons.push('late-departure');
      }

      const isException = reasons.length > 0;
      if (isException) {
        delayed += reasons.includes('late-departure') ? 1 : 0;
        exceptions.push({ batch, reasons });
      }

      byId.set(batch.id, {
        stops: batchStops,
        utilizationPct,
        vehicleMaxWeight,
        isException,
        exceptionReasons: reasons,
        nextAction: getBatchNextAction(batch),
      });
    }

    // Most-urgent exceptions first: capacity/late outrank missing assignment
    const severity = (r: ExceptionReason[]) =>
      (r.includes('capacity-exceeded') ? 4 : 0) +
      (r.includes('late-departure') ? 3 : 0) +
      (r.includes('no-vehicle') ? 2 : 0) +
      (r.includes('no-driver') ? 1 : 0);
    exceptions.sort((a, b) => severity(b.reasons) - severity(a.reasons));

    return {
      byId,
      exceptions,
      counts: {
        total: batches.length,
        assigned,
        delayed,
        stops,
        exceptions: exceptions.length,
      },
    };
  }, [batches, vehicles]);
}

export const EXCEPTION_LABELS: Record<ExceptionReason, string> = {
  'no-vehicle': 'No vehicle assigned',
  'no-driver': 'No driver assigned',
  'capacity-exceeded': 'Capacity exceeded',
  'late-departure': 'Late departure',
};
