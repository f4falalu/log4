/**
 * TripDetailPanel - Horizontal pop-out panel showing trip details for a vehicle/driver.
 * Slots between the LiveFilterPanel and the map, matching the fleet-management reference design.
 */

import {
  X, Truck, User, Package, CalendarDays, Clock, MapPin,
  CheckCircle2, Loader2,
} from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Progress } from '@/components/ui/progress';
import { cn } from '@/lib/utils';

interface TripDetailPanelProps {
  batchId: string | null;
  vehicleLabel?: string;
  onClose: () => void;
}

// ── Layout constants ──────────────────────────────────────────────────────────

/**
 * w-80 matches the sibling panels on this page (LiveFilterPanel, EntityDetailPanel);
 * shrink-0 keeps the flex row from squeezing the panel when the map competes for space.
 */
const PANEL_SHELL = 'w-80 shrink-0 border-l bg-card flex flex-col h-full shadow-lg';

/**
 * Radix renders the ScrollArea viewport's content wrapper as `display: table`, which is
 * shrink-to-fit — so any `white-space: nowrap` child (i.e. anything using `truncate`)
 * stretches the wrapper past the panel width instead of ellipsising, and the Root's
 * `overflow-hidden` then clips it. Forcing the wrapper back to `block` makes it obey the
 * panel width so truncation works as written.
 */
const SCROLL_FIX = '[&_[data-radix-scroll-area-viewport]>div]:!block';

// ── Helpers ───────────────────────────────────────────────────────────────────

function fmtDate(raw: string | null | undefined) {
  if (!raw) return '—';
  return new Date(raw).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

function fmtTime(raw: string | null | undefined) {
  if (!raw) return null;
  return new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' }).format(new Date(raw));
}

const STATUS_CFG: Record<string, { label: string; className: string }> = {
  'in-progress': { label: 'Driving',   className: 'bg-emerald-500 text-white' },
  assigned:      { label: 'Assigned',  className: 'bg-blue-500 text-white' },
  planned:       { label: 'Planned',   className: 'bg-slate-500 text-white' },
  completed:     { label: 'Completed', className: 'bg-gray-400 text-white' },
  cancelled:     { label: 'Cancelled', className: 'bg-rose-500 text-white' },
  pending:       { label: 'Pending',   className: 'bg-amber-500 text-white' },
};

// ── Empty / no-batch state ────────────────────────────────────────────────────

function NoBatch({ vehicleLabel, onClose }: { vehicleLabel?: string; onClose: () => void }) {
  return (
    <div className={PANEL_SHELL}>
      <PanelHeader title="Trip Details" vehicleLabel={vehicleLabel} status={null} onClose={onClose} />
      <div className="flex-1 flex flex-col items-center justify-center gap-3 px-6 text-center">
        <div className="h-12 w-12 rounded-full bg-muted flex items-center justify-center">
          <Package className="h-5 w-5 text-muted-foreground" />
        </div>
        <p className="text-sm font-medium">No active trip</p>
        <p className="text-xs text-muted-foreground">This vehicle has no assigned batch right now.</p>
      </div>
    </div>
  );
}

// ── Panel header shared ───────────────────────────────────────────────────────

function PanelHeader({
  title, vehicleLabel, status, onClose,
}: { title: string; vehicleLabel?: string; status: string | null; onClose: () => void }) {
  const sc = status ? (STATUS_CFG[status] ?? STATUS_CFG['pending']) : null;
  return (
    <div className="px-4 py-3 border-b bg-muted/20 shrink-0">
      <div className="flex items-center justify-between gap-2 mb-1">
        <h3 className="font-semibold text-sm truncate">{title}</h3>
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7 shrink-0"
          onClick={onClose}
          aria-label="Close trip details"
        >
          <X className="h-4 w-4" />
        </Button>
      </div>
      {vehicleLabel && (
        <div className="flex items-center gap-2 flex-wrap">
          <span className="font-bold text-base leading-tight break-all">{vehicleLabel}</span>
          {sc && (
            <Badge className={cn('text-[10px] h-4 px-1.5', sc.className)}>
              {sc.label}
            </Badge>
          )}
        </div>
      )}
    </div>
  );
}

// ── Main component ────────────────────────────────────────────────────────────

export function TripDetailPanel({ batchId, vehicleLabel, onClose }: TripDetailPanelProps) {
  const { data, isLoading, error } = useQuery({
    queryKey: ['trip-detail-panel', batchId],
    queryFn: async () => {
      // delivery_batches has two FKs to warehouses (warehouse_id, dispatch_node_id),
      // so PostgREST needs an explicit hint or the embed fails as ambiguous.
      const { data: batch, error: batchError } = await supabase
        .from('delivery_batches')
        .select(`
          id, name, status, facility_ids, optimized_route, current_stop_index,
          created_at, scheduled_date, scheduled_time, actual_start_time,
          driver:drivers!delivery_batches_driver_id_fkey(id, name, phone),
          warehouse:warehouses!warehouse_id(id, name, address)
        `)
        .eq('id', batchId!)
        .single();
      if (batchError) throw batchError;
      if (!batch) return null;

      const facilityIds: string[] = (batch as any).facility_ids || [];
      let facilities: { id: string; name: string; address: string | null }[] = [];
      if (facilityIds.length > 0) {
        const { data: facs } = await supabase
          .from('facilities')
          .select('id, name, address')
          .in('id', facilityIds);
        facilities = facs || [];
      }
      return { ...(batch as any), facilities };
    },
    enabled: !!batchId,
    staleTime: 30000,
  });

  if (!batchId) return <NoBatch vehicleLabel={vehicleLabel} onClose={onClose} />;

  if (isLoading) {
    return (
      <div className={PANEL_SHELL}>
        <PanelHeader title="Trip Details" vehicleLabel={vehicleLabel} status={null} onClose={onClose} />
        <div className="flex-1 flex items-center justify-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          Loading trip...
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className={PANEL_SHELL}>
        <PanelHeader title="Trip Details" vehicleLabel={vehicleLabel} status={null} onClose={onClose} />
        <div className="flex-1 flex flex-col items-center justify-center gap-1 text-sm text-muted-foreground px-6 text-center">
          <span>Could not load trip data.</span>
          {error && (
            <span className="text-xs text-muted-foreground/70">{(error as Error).message}</span>
          )}
        </div>
      </div>
    );
  }

  const { facility_ids, optimized_route, facilities, current_stop_index, status } = data;
  const facilityMap = new Map((facilities as any[]).map((f: any) => [f.id, f]));
  const routeStopMap: Record<string, any> = {};
  if ((optimized_route as any)?.stops) {
    for (const s of (optimized_route as any).stops) routeStopMap[s.id] = s;
  }
  const currentIdx: number = current_stop_index ?? 0;

  const stops = ((facility_ids as string[]) || []).map((id, idx) => {
    const fac = facilityMap.get(id) as any;
    const rs = routeStopMap[id];
    const stopStatus =
      idx < currentIdx ? 'completed' :
      idx === currentIdx && status === 'in-progress' ? 'current' :
      'pending';
    return {
      id,
      name: rs?.name || fac?.name || `Stop ${idx + 1}`,
      address: rs?.address || fac?.address || null,
      idx,
      stopStatus,
    };
  });

  const completedCount = stops.filter((s) => s.stopStatus === 'completed').length;
  const progressPct = stops.length > 0 ? Math.round((completedCount / stops.length) * 100) : 0;
  const warehouse = (data.warehouse as any);
  const driver = (data.driver as any);
  // scheduled_date is a bare date and scheduled_time a bare time — recombine so the
  // header shows a real clock value rather than midnight.
  const scheduledRaw = data.scheduled_date
    ? `${data.scheduled_date}${data.scheduled_time ? `T${data.scheduled_time}` : ''}`
    : null;
  const startRaw = data.actual_start_time || scheduledRaw || data.created_at;

  // Prepend warehouse as "Departure" stop if available
  const allStops: { id: string; name: string; address: string | null; idx: number; stopStatus: string; typeLabel: string }[] = [];
  if (warehouse?.name) {
    allStops.push({ id: 'warehouse', name: warehouse.name, address: warehouse.address || null, idx: -1, stopStatus: 'completed', typeLabel: 'DEPARTURE' });
  }
  stops.forEach((s, i) => {
    const isLast = !warehouse ? i === stops.length - 1 : i === stops.length - 1;
    allStops.push({ ...s, typeLabel: isLast ? 'DESTINATION' : i === 0 && !warehouse ? 'DEPARTURE' : `STOP ${i + 1}` });
  });

  return (
    <div className={PANEL_SHELL}>
      <PanelHeader title="Trip Details" vehicleLabel={vehicleLabel} status={status} onClose={onClose} />

      <ScrollArea className={cn('flex-1', SCROLL_FIX)}>
        <div className="divide-y">

          {/* Stats grid */}
          <div className="px-4 py-4 grid grid-cols-2 gap-x-3 gap-y-4">
            <StatItem icon={CalendarDays} label="Start Date" value={
              startRaw
                ? `${fmtDate(startRaw)}${fmtTime(startRaw) ? ` / ${fmtTime(startRaw)}` : ''}`
                : '—'
            } />
            <StatItem icon={Clock} label="Progress" value={`${progressPct}%`} tabular />
            <StatItem icon={MapPin} label="Stops" value={`${completedCount} / ${stops.length}`} tabular />
            <StatItem icon={User} label="Driver" value={driver?.name || '—'} wrap />
          </div>

          {/* Overall progress bar */}
          <div className="px-4 py-3 space-y-1.5">
            <div className="flex justify-between gap-2 text-xs text-muted-foreground tabular-nums">
              <span className="truncate">{completedCount} done</span>
              <span className="truncate">{stops.length - completedCount} remaining</span>
            </div>
            <Progress value={progressPct} className="h-2" />
            <div className="flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-muted-foreground">
              <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-emerald-500 inline-block" /> Completed</span>
              <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-blue-500 inline-block animate-pulse" /> In progress</span>
              <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-muted-foreground/30 inline-block" /> Pending</span>
            </div>
          </div>

          {/* Timeline */}
          {allStops.length > 0 && (
            <div className="px-4 py-4">
              <div>
                {allStops.map((stop, i) => {
                  const isLast = i === allStops.length - 1;
                  const isCompleted = stop.stopStatus === 'completed';
                  const isCurrent = stop.stopStatus === 'current';
                  const isPending = stop.stopStatus === 'pending';
                  const showVan = isCurrent && !isLast;
                  const lineColor = isCompleted ? 'bg-emerald-400' : isCurrent ? 'bg-blue-300' : 'bg-muted-foreground/20';
                  const dotColor = isCompleted ? 'bg-emerald-500 border-emerald-500' :
                                   isCurrent   ? 'bg-blue-500 border-blue-400' :
                                                 'bg-background border-muted-foreground/30';

                  return (
                    <div key={stop.id}>
                      {/* Stop row */}
                      <div className="flex items-start gap-3">
                        {/* Stem */}
                        <div className="flex flex-col items-center shrink-0 w-4">
                          <div className={cn(
                            'relative h-4 w-4 rounded-full border-2 flex items-center justify-center shrink-0',
                            dotColor,
                          )}>
                            {isCurrent && <span className="absolute inset-0 rounded-full bg-blue-400/40 animate-ping" />}
                            {isCompleted && <CheckCircle2 className="h-2.5 w-2.5 text-white relative" />}
                            {isCurrent && <span className="relative h-1.5 w-1.5 rounded-full bg-white" />}
                          </div>
                          {!isLast && !showVan && (
                            <div className={cn('w-0.5 flex-1 min-h-[24px]', lineColor)} />
                          )}
                        </div>

                        {/* Content */}
                        <div className="flex-1 min-w-0 pb-4">
                          <p className={cn(
                            'text-[10px] font-bold uppercase tracking-wider mb-0.5',
                            isCompleted ? 'text-emerald-600' :
                            isCurrent   ? 'text-blue-600' :
                                          'text-muted-foreground',
                          )}>
                            {stop.typeLabel}
                          </p>
                          {/* Facility names and addresses wrap rather than truncate — a
                              half-shown clinic name is not actionable for a dispatcher. */}
                          <p className="font-semibold text-sm leading-snug break-words" title={stop.name}>
                            {stop.name}
                          </p>
                          {stop.address && (
                            <p className="text-xs text-muted-foreground break-words mt-0.5" title={stop.address}>
                              {stop.address}
                            </p>
                          )}
                          {isCompleted && (
                            <Badge className="mt-1 bg-emerald-100 text-emerald-700 border-emerald-200 text-[9px] h-4 px-1.5">
                              Completed
                            </Badge>
                          )}
                          {isCurrent && (
                            <Badge className="mt-1 bg-blue-100 text-blue-700 border-blue-200 text-[9px] h-4 px-1.5 animate-pulse">
                              In progress
                            </Badge>
                          )}
                          {isPending && i !== allStops.length - 1 && (
                            <Badge className="mt-1 bg-muted text-muted-foreground text-[9px] h-4 px-1.5">
                              Pending
                            </Badge>
                          )}
                        </div>
                      </div>

                      {/* Van en-route indicator */}
                      {showVan && (
                        <div className="flex items-start gap-3 mb-1">
                          <div className="flex flex-col items-center w-4 shrink-0">
                            <div className="w-0.5 h-3 bg-blue-300" />
                          </div>
                          <div className="flex items-center gap-1.5 px-2.5 py-1.5 bg-blue-50 dark:bg-blue-950/20 rounded-lg text-xs text-blue-600 font-medium border border-blue-200 dark:border-blue-800 mb-2">
                            <Truck className="h-3.5 w-3.5 shrink-0" />
                            Vehicle en route
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Empty state */}
          {allStops.length === 0 && (
            <div className="px-4 py-6 text-center text-sm text-muted-foreground">
              No facility stops found for this batch.
            </div>
          )}

        </div>
      </ScrollArea>
    </div>
  );
}

// ── Stat item ─────────────────────────────────────────────────────────────────

function StatItem({
  icon: Icon, label, value, wrap = false, tabular = false,
}: {
  icon: React.ElementType;
  label: string;
  value: string;
  /** Let the value wrap to a second line instead of truncating (names, places). */
  wrap?: boolean;
  /** Tabular figures keep numeric values from reflowing as they tick. */
  tabular?: boolean;
}) {
  return (
    // min-w-0 lets this grid item shrink below its content width, which is what
    // makes `truncate` actually engage inside a grid track.
    <div className="space-y-0.5 min-w-0">
      <div className="flex items-center gap-1 text-[10px] text-muted-foreground uppercase tracking-wide">
        <Icon className="h-3 w-3 shrink-0" />
        <span className="truncate">{label}</span>
      </div>
      <p
        className={cn(
          'text-sm font-semibold leading-snug',
          wrap ? 'break-words line-clamp-2' : 'truncate',
          tabular && 'tabular-nums',
        )}
        title={value}
      >
        {value}
      </p>
    </div>
  );
}
