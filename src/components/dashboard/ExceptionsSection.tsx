/**
 * ExceptionsSection — "Needs attention" group rendered at the top of the
 * deliveries list. Reuses BatchCard so exception batches behave identically to
 * the rest of the list (selection, hover sync, quick actions).
 */

import { AlertTriangle } from 'lucide-react';
import type { DeliveryBatch } from '@/types';
import type { CommandCenterDerived } from '@/hooks/useCommandCenterDerived';
import { BatchCard } from '@/components/delivery/BatchCard';

interface ExceptionsSectionProps {
  exceptions: CommandCenterDerived['exceptions'];
  derived: CommandCenterDerived;
  getDriverName: (driverId?: string) => string;
  getVehicleName: (batch: DeliveryBatch) => string;
  onBatchClick: (batchId: string) => void;
}

export function ExceptionsSection({
  exceptions,
  derived,
  getDriverName,
  getVehicleName,
  onBatchClick,
}: ExceptionsSectionProps) {
  if (exceptions.length === 0) return null;

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-1.5 px-0.5">
        <AlertTriangle className="h-4 w-4 text-warning" aria-hidden />
        <span className="text-xs font-semibold uppercase tracking-wide text-warning">
          Needs attention
        </span>
        <span className="text-xs text-muted-foreground tabular-nums">({exceptions.length})</span>
      </div>

      <div className="space-y-2 rounded-lg border border-warning/20 bg-warning/[0.03] p-2">
        {exceptions.map(({ batch }) => {
          const d = derived.byId.get(batch.id);
          if (!d) return null;
          return (
            <BatchCard
              key={batch.id}
              batch={batch}
              derived={d}
              driverName={getDriverName(batch.driverId)}
              vehicleName={getVehicleName(batch)}
              onClick={onBatchClick}
            />
          );
        })}
      </div>

      <div className="border-t border-border pt-1" />
    </div>
  );
}

export default ExceptionsSection;
