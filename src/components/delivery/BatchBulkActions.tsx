/**
 * BatchBulkActions — appears when batches are multi-selected. Wraps the shared
 * BulkActionsToolbar and applies actions across the selection using existing
 * mutations (dispatch, optimize). Bulk vehicle assignment needs a picker and is
 * intentionally left to the per-batch inspector flow.
 */

import { Button } from '@/components/ui/button';
import { BulkActionsToolbar } from '@/components/ui/bulk-actions-toolbar';
import { Send, Route as RouteIcon } from 'lucide-react';
import type { DeliveryBatch } from '@/types';
import { useBatchActions } from '@/lib/batchActions';
import { useCommandCenterStore } from '@/stores/commandCenterStore';

interface BatchBulkActionsProps {
  batches: DeliveryBatch[];
}

export function BatchBulkActions({ batches }: BatchBulkActionsProps) {
  const selectedIds = useCommandCenterStore((s) => s.selectedIds);
  const clearSelectedIds = useCommandCenterStore((s) => s.clearSelectedIds);
  const { run, optimize, isDispatching, isOptimizing } = useBatchActions();

  const selected = batches.filter((b) => selectedIds.has(b.id));
  const dispatchable = selected.filter(
    (b) => b.status === 'assigned' && (b.vehicleId || (b.vehicleIds?.length ?? 0) > 0)
  );

  const bulkDispatch = () => dispatchable.forEach((b) => run('dispatch', b));
  const bulkOptimize = () => selected.forEach((b) => optimize(b));

  return (
    <BulkActionsToolbar
      selectedCount={selectedIds.size}
      onClearSelection={clearSelectedIds}
      className="mb-3"
      actions={
        <>
          <Button
            variant="secondary"
            size="sm"
            className="h-8"
            onClick={bulkDispatch}
            disabled={dispatchable.length === 0 || isDispatching}
          >
            <Send className="h-3.5 w-3.5 mr-1" />
            Dispatch ({dispatchable.length})
          </Button>
          <Button
            variant="secondary"
            size="sm"
            className="h-8"
            onClick={bulkOptimize}
            disabled={selected.length === 0 || isOptimizing}
          >
            <RouteIcon className="h-3.5 w-3.5 mr-1" />
            Optimize
          </Button>
        </>
      }
    />
  );
}

export default BatchBulkActions;
