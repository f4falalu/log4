/**
 * BatchCard — compact, status-first delivery card for the Command Center list.
 *
 * Replaces the old ~250px card. Hierarchy is: assignment/status → capacity →
 * next action, with a semantic 4-stage rail instead of the decorative dot row.
 * Reads its own selection/hover slice from the store so hovering one card (or a
 * map marker) re-renders only the affected cards, not the whole list.
 */

import { memo } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { Checkbox } from '@/components/ui/checkbox';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Truck,
  MapPin,
  ClipboardList,
  PackageCheck,
  CheckCircle2,
  XCircle,
  MoreVertical,
  AlertTriangle,
  Route as RouteIcon,
  Loader2,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { DeliveryBatch } from '@/types';
import type { BatchDerived } from '@/hooks/useCommandCenterDerived';
import { EXCEPTION_LABELS } from '@/hooks/useCommandCenterDerived';
import { PRIMARY_ACTION_META, useBatchActions } from '@/lib/batchActions';
import { getPriorityColors } from '@/lib/designTokens';
import { useCommandCenterStore } from '@/stores/commandCenterStore';

type BadgeVariant = 'secondary' | 'info' | 'warning' | 'success' | 'destructive';

const STATUS_META: Record<
  DeliveryBatch['status'],
  { label: string; Icon: LucideIcon; variant: BadgeVariant; stage: number }
> = {
  planned: { label: 'Planned', Icon: ClipboardList, variant: 'secondary', stage: 0 },
  assigned: { label: 'Assigned', Icon: PackageCheck, variant: 'info', stage: 1 },
  'in-progress': { label: 'In Transit', Icon: Truck, variant: 'warning', stage: 2 },
  completed: { label: 'Delivered', Icon: CheckCircle2, variant: 'success', stage: 3 },
  cancelled: { label: 'Cancelled', Icon: XCircle, variant: 'destructive', stage: -1 },
};

const STAGES = ['Planned', 'Assigned', 'In Transit', 'Delivered'];

interface BatchCardProps {
  batch: DeliveryBatch;
  derived: BatchDerived;
  driverName: string;
  vehicleName: string;
  onClick: (batchId: string) => void;
}

function BatchCardImpl({ batch, derived, driverName, vehicleName, onClick }: BatchCardProps) {
  const isSelected = useCommandCenterStore((s) => s.selectedBatchId === batch.id);
  const isHovered = useCommandCenterStore((s) => s.hoveredBatchId === batch.id);
  const setHover = useCommandCenterStore((s) => s.setHover);
  const clearHover = useCommandCenterStore((s) => s.clearHover);
  const multiSelectMode = useCommandCenterStore((s) => s.multiSelectMode);
  const isChecked = useCommandCenterStore((s) => s.selectedIds.has(batch.id));
  const toggleSelect = useCommandCenterStore((s) => s.toggleSelect);
  const { run, optimize, isDispatching, isOptimizing } = useBatchActions();

  const handleActivate = () => {
    if (multiSelectMode) toggleSelect(batch.id);
    else onClick(batch.id);
  };

  const meta = STATUS_META[batch.status];
  const StatusIcon = meta.Icon;
  const currentStage = meta.stage;
  const showPriority = batch.priority === 'high' || batch.priority === 'urgent';
  const priorityColors = getPriorityColors(batch.priority);

  const action = derived.nextAction;
  const actionMeta = action !== 'none' ? PRIMARY_ACTION_META[action] : null;
  const util = derived.utilizationPct;
  const overCapacity = util !== null && util > 100;

  const contextLine = (() => {
    if (batch.status === 'planned') return 'Scheduled — not yet assigned';
    if (batch.status === 'assigned') return `Ready to depart from ${batch.warehouseName}`;
    if (batch.status === 'completed') return 'All stops completed';
    if (batch.status === 'in-progress') return `En route • ${batch.warehouseName}`;
    return null;
  })();

  const stop = (e: React.MouseEvent) => e.stopPropagation();

  return (
    <div
      role="button"
      tabIndex={0}
      aria-pressed={multiSelectMode ? isChecked : isSelected}
      onClick={handleActivate}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          handleActivate();
        }
      }}
      onMouseEnter={() => setHover(batch.id)}
      onMouseLeave={() => clearHover()}
      className={cn(
        'group relative rounded-lg border bg-card p-3 text-left transition-all duration-200 cursor-pointer',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        isSelected || (multiSelectMode && isChecked)
          ? 'border-primary ring-1 ring-primary shadow-sm'
          : isHovered
            ? 'border-primary/40 ring-1 ring-primary/30'
            : 'border-border hover:border-muted-foreground/40'
      )}
    >
      {/* Row 1: name + status + overflow menu */}
      <div className="flex items-center gap-2">
        {multiSelectMode && (
          <Checkbox
            checked={isChecked}
            onCheckedChange={() => toggleSelect(batch.id)}
            onClick={stop}
            aria-label={`Select ${batch.name}`}
            className="shrink-0"
          />
        )}
        <span className="font-semibold text-sm truncate flex-1">{batch.name}</span>
        {derived.isException && (
          <AlertTriangle
            className="h-3.5 w-3.5 text-warning shrink-0"
            aria-label={derived.exceptionReasons.map((r) => EXCEPTION_LABELS[r]).join(', ')}
          />
        )}
        <Badge variant={meta.variant} size="xs" className="gap-1 shrink-0">
          <StatusIcon className="h-3 w-3" aria-hidden />
          {meta.label}
        </Badge>
        <DropdownMenu>
          <DropdownMenuTrigger asChild onClick={stop}>
            <Button
              variant="ghost"
              size="icon-sm"
              className="h-6 w-6 shrink-0 opacity-0 group-hover:opacity-100 data-[state=open]:opacity-100"
              aria-label="Batch actions"
            >
              <MoreVertical className="h-3.5 w-3.5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" onClick={stop}>
            <DropdownMenuItem onSelect={() => useCommandCenterStore.getState().openInspector(batch.id)}>
              Open details
            </DropdownMenuItem>
            {actionMeta && (
              <DropdownMenuItem onSelect={() => run(action, batch)}>
                {actionMeta.label}
              </DropdownMenuItem>
            )}
            <DropdownMenuItem
              onSelect={() => optimize(batch)}
              disabled={isOptimizing || batch.facilities.length === 0}
            >
              <RouteIcon className="h-3.5 w-3.5 mr-2" />
              Optimize route
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {/* Row 2: driver • vehicle + priority */}
      <div className="mt-1.5 flex items-center gap-2 text-xs text-muted-foreground">
        <Truck className="h-3 w-3 shrink-0" aria-hidden />
        <span className="truncate">{driverName}</span>
        <span aria-hidden>•</span>
        <span className="truncate flex-1">{vehicleName}</span>
        {showPriority && (
          <span
            className={cn(
              'rounded px-1.5 py-0.5 text-[10px] font-medium capitalize border shrink-0',
              priorityColors.bg,
              priorityColors.text,
              priorityColors.border
            )}
          >
            {batch.priority}
          </span>
        )}
      </div>

      {/* Row 3: stage rail */}
      <div className="mt-2.5" aria-hidden>
        <div className="flex gap-1">
          {STAGES.map((label, i) => (
            <div
              key={label}
              className={cn(
                'h-1 flex-1 rounded-full transition-colors',
                currentStage < 0
                  ? 'bg-destructive/40'
                  : i <= currentStage
                    ? 'bg-primary'
                    : 'bg-muted'
              )}
            />
          ))}
        </div>
        <div className="mt-1 flex justify-between text-[10px] text-muted-foreground">
          <span>{currentStage < 0 ? 'Cancelled' : STAGES[currentStage]}</span>
          {contextLine && isSelected && <span className="truncate max-w-[60%]">{contextLine}</span>}
        </div>
      </div>

      {/* Row 4: capacity + primary action */}
      <div className="mt-2.5 flex items-center gap-3">
        <div className="flex items-center gap-1 text-xs text-muted-foreground shrink-0">
          <MapPin className="h-3 w-3" aria-hidden />
          <span className="tabular-nums font-medium text-foreground">{derived.stops}</span>
          <span>stops</span>
        </div>

        {util !== null ? (
          <div className="flex items-center gap-2 flex-1 min-w-0">
            <Progress
              value={Math.min(util, 100)}
              className={cn('h-1.5 flex-1', overCapacity && 'bg-destructive/20')}
            />
            <span
              className={cn(
                'text-[10px] tabular-nums shrink-0',
                overCapacity ? 'text-destructive font-semibold' : 'text-muted-foreground'
              )}
            >
              {util}%
            </span>
          </div>
        ) : (
          <span className="text-[10px] text-muted-foreground/70 flex-1">
            {batch.totalDistance}km • {Math.round(batch.estimatedDuration)}min
          </span>
        )}

        {actionMeta && (
          <Button
            variant={actionMeta.variant}
            size="xs"
            className={cn('shrink-0', !isSelected && 'opacity-0 group-hover:opacity-100 transition-opacity')}
            onClick={(e) => {
              stop(e);
              run(action, batch);
            }}
            disabled={action === 'dispatch' && isDispatching}
          >
            {action === 'dispatch' && isDispatching ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <actionMeta.Icon className="h-3 w-3" aria-hidden />
            )}
            {actionMeta.label}
          </Button>
        )}
      </div>
    </div>
  );
}

export const BatchCard = memo(BatchCardImpl);
export default BatchCard;
