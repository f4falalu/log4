/**
 * Batch primary-action model.
 *
 * The Command Center surfaces ONE state-aware primary action per batch so the
 * operator always knows the next step. Both the compact `BatchCard` and the
 * `BatchDetailsPanel` header use this single source of truth.
 *
 *  - planned / assigned-without-vehicle → Assign Vehicle (opens inspector Vehicle tab)
 *  - assigned-with-vehicle              → Dispatch (status → in-progress)
 *  - in-progress                        → Track Live (live map)
 *  - completed / cancelled              → no primary action
 */

import { useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { PackagePlus, Send, Radio, type LucideIcon } from 'lucide-react';
import type { DeliveryBatch } from '@/types';
import { useBatchUpdate } from '@/hooks/useBatchUpdate';
import { useRouteOptimization } from '@/hooks/useRouteOptimization';
import { useCommandCenterStore } from '@/stores/commandCenterStore';

export type BatchNextAction = 'assign' | 'dispatch' | 'track' | 'none';

type ButtonVariant = 'default' | 'success' | 'outline';

export interface PrimaryActionMeta {
  label: string;
  Icon: LucideIcon;
  variant: ButtonVariant;
}

function hasVehicle(batch: DeliveryBatch): boolean {
  return Boolean(batch.vehicleId || (batch.vehicleIds && batch.vehicleIds.length > 0));
}

export function getBatchNextAction(batch: DeliveryBatch): BatchNextAction {
  switch (batch.status) {
    case 'planned':
      return 'assign';
    case 'assigned':
      return hasVehicle(batch) ? 'dispatch' : 'assign';
    case 'in-progress':
      return 'track';
    default:
      return 'none';
  }
}

export const PRIMARY_ACTION_META: Record<Exclude<BatchNextAction, 'none'>, PrimaryActionMeta> = {
  assign: { label: 'Assign Vehicle', Icon: PackagePlus, variant: 'default' },
  dispatch: { label: 'Dispatch', Icon: Send, variant: 'success' },
  track: { label: 'Track Live', Icon: Radio, variant: 'outline' },
};

/**
 * Returns a `run(action, batch)` executor plus the in-flight state for the
 * dispatch mutation. Assign opens the inspector; Dispatch mutates; Track navigates.
 */
export function useBatchActions() {
  const navigate = useNavigate();
  const { mutate, isPending } = useBatchUpdate();
  const { optimizeAsync, isOptimizing } = useRouteOptimization();
  const openInspector = useCommandCenterStore((s) => s.openInspector);

  const run = useCallback(
    (action: BatchNextAction, batch: DeliveryBatch) => {
      switch (action) {
        case 'assign':
          openInspector(batch.id, 'vehicle');
          break;
        case 'dispatch':
          mutate({
            batchId: batch.id,
            updates: { status: 'in-progress', actualStartTime: new Date().toISOString() },
          });
          break;
        case 'track':
          navigate('/map/live');
          break;
        default:
          break;
      }
    },
    [mutate, navigate, openInspector]
  );

  /** Re-optimize a batch's stop order and persist the new route to the batch. */
  const optimize = useCallback(
    async (batch: DeliveryBatch) => {
      const result = await optimizeAsync({
        warehouseId: batch.warehouseId,
        facilityIds: batch.facilities.map((f) => f.id),
        vehicleType: undefined,
        medicationType: batch.medicationType,
        priority: batch.priority,
      });
      mutate({
        batchId: batch.id,
        updates: {
          optimized_route: result.optimizedRoute,
          total_distance: result.totalDistance,
          estimated_duration: result.estimatedDuration,
        },
      });
    },
    [optimizeAsync, mutate]
  );

  return { run, optimize, isDispatching: isPending, isOptimizing };
}
