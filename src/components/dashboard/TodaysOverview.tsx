/**
 * TodaysOverview — operational summary shown in the inspector slot when no batch
 * is selected (replaces the old empty "Select a delivery…" placeholder).
 *
 * Uses operator counts from `useCommandCenterDerived` (live counts over the loaded
 * batches — NOT analytics KPIs, which stay server-aggregated). Surfaces the top
 * exceptions so the operator has something actionable even before selecting a batch.
 */

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Package, Truck, MapPin, AlertTriangle, MousePointerClick } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { DeliveryBatch } from '@/types';
import { useCommandCenterDerived, EXCEPTION_LABELS } from '@/hooks/useCommandCenterDerived';
import { useCommandCenterStore } from '@/stores/commandCenterStore';

interface TodaysOverviewProps {
  batches: DeliveryBatch[];
}

interface StatTile {
  label: string;
  value: number;
  Icon: LucideIcon;
  tone: 'default' | 'info' | 'warning';
}

const TONE_CLASSES: Record<StatTile['tone'], string> = {
  default: 'text-foreground',
  info: 'text-info',
  warning: 'text-warning',
};

export function TodaysOverview({ batches }: TodaysOverviewProps) {
  const derived = useCommandCenterDerived(batches);
  const select = useCommandCenterStore((s) => s.select);

  const tiles: StatTile[] = [
    { label: 'Deliveries', value: derived.counts.total, Icon: Package, tone: 'default' },
    { label: 'Assigned', value: derived.counts.assigned, Icon: Truck, tone: 'info' },
    { label: 'Stops', value: derived.counts.stops, Icon: MapPin, tone: 'default' },
    { label: 'Exceptions', value: derived.counts.exceptions, Icon: AlertTriangle, tone: 'warning' },
  ];

  const topExceptions = derived.exceptions.slice(0, 4);

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base">Today's Overview</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {/* Stat tiles */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {tiles.map(({ label, value, Icon, tone }) => (
            <div key={label} className="rounded-lg border bg-muted/30 p-3">
              <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <Icon className={cn('h-3.5 w-3.5', TONE_CLASSES[tone])} aria-hidden />
                {label}
              </div>
              <div className={cn('mt-1 text-2xl font-semibold tabular-nums', TONE_CLASSES[tone])}>
                {value}
              </div>
            </div>
          ))}
        </div>

        {/* Needs attention */}
        {topExceptions.length > 0 ? (
          <div>
            <div className="flex items-center gap-1.5 text-sm font-medium mb-2">
              <AlertTriangle className="h-4 w-4 text-warning" aria-hidden />
              Needs attention
            </div>
            <div className="space-y-1.5">
              {topExceptions.map(({ batch, reasons }) => (
                <button
                  key={batch.id}
                  onClick={() => select(batch.id)}
                  className="w-full flex items-center gap-2 rounded-md border border-warning/20 bg-warning/5 px-3 py-2 text-left text-sm hover:bg-warning/10 transition-colors"
                >
                  <span className="font-medium truncate">{batch.name}</span>
                  <span className="ml-auto text-xs text-warning shrink-0">
                    {reasons.map((r) => EXCEPTION_LABELS[r]).join(' • ')}
                  </span>
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-2 rounded-md border border-dashed border-border bg-muted/20 px-3 py-3 text-sm text-muted-foreground">
            <MousePointerClick className="h-4 w-4 shrink-0" aria-hidden />
            Select a delivery from the list to view its route and details.
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export default TodaysOverview;
