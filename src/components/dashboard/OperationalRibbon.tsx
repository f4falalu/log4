/**
 * OperationalRibbon — compact operational context strip above the deliveries list.
 *
 * Two visually distinct tiers (see plan Decision 2):
 *  - SERVER tier: analytics KPIs read straight from the pre-computed
 *    `useDashboardSummary` (never re-derived on the client).
 *  - OPERATIONAL tier: live operator counts from `useCommandCenterDerived`
 *    (Assigned / Delayed / Stops / Exceptions). These are not analytics KPIs;
 *    a server RPC is the long-term home (tracked as a follow-up).
 */

import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import type { DeliveryBatch } from '@/types';
import { useDashboardSummary } from '@/hooks/useAnalytics';
import { useCommandCenterDerived } from '@/hooks/useCommandCenterDerived';

interface OperationalRibbonProps {
  batches: DeliveryBatch[];
  startDate?: string | null;
  endDate?: string | null;
}

type Tone = 'default' | 'success' | 'warning' | 'danger';

const TONE: Record<Tone, string> = {
  default: 'text-foreground',
  success: 'text-success',
  warning: 'text-warning',
  danger: 'text-destructive',
};

function Metric({
  label,
  value,
  tone = 'default',
  sub,
}: {
  label: string;
  value: string | number;
  tone?: Tone;
  sub?: string;
}) {
  return (
    <div className="flex flex-col justify-center px-4 min-w-[92px] shrink-0">
      <span className="text-[11px] uppercase tracking-wide text-muted-foreground whitespace-nowrap">
        {label}
      </span>
      <span className={cn('text-xl font-semibold tabular-nums leading-tight', TONE[tone])}>
        {value}
      </span>
      {sub && <span className="text-[10px] text-muted-foreground whitespace-nowrap">{sub}</span>}
    </div>
  );
}

export function OperationalRibbon({ batches, startDate, endDate }: OperationalRibbonProps) {
  const { data: summary, isLoading } = useDashboardSummary(startDate, endDate);
  const derived = useCommandCenterDerived(batches);

  const utilization = Math.round(summary?.vehicle_utilization_rate || 0);
  const onTime = Math.round(summary?.on_time_rate || 0);

  return (
    <Card className="p-0 overflow-hidden">
      <div className="flex items-stretch overflow-x-auto divide-x divide-border">
        {/* Server tier */}
        {isLoading ? (
          <div className="flex items-center gap-6 px-4 py-3">
            {[1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-10 w-20" />
            ))}
          </div>
        ) : (
          <div className="flex items-stretch py-2 divide-x divide-border">
            <Metric
              label="Deliveries"
              value={summary?.total_deliveries ?? 0}
              sub={`${summary?.total_items ?? 0} items`}
            />
            <Metric
              label="Fleet Util"
              value={`${utilization}%`}
              tone={utilization > 80 ? 'success' : utilization > 50 ? 'warning' : 'danger'}
              sub={`${summary?.active_vehicles ?? 0} active`}
            />
            <Metric
              label="On-Time SLA"
              value={`${onTime}%`}
              tone={onTime >= 90 ? 'success' : onTime >= 70 ? 'warning' : 'danger'}
            />
          </div>
        )}

        {/* Operational tier (live) */}
        <div className="flex items-stretch py-2 divide-x divide-border bg-muted/20">
          <Metric label="Assigned" value={derived.counts.assigned} />
          <Metric
            label="Delayed"
            value={derived.counts.delayed}
            tone={derived.counts.delayed > 0 ? 'warning' : 'default'}
          />
          <Metric label="Stops" value={derived.counts.stops} />
          <Metric
            label="Exceptions"
            value={derived.counts.exceptions}
            tone={derived.counts.exceptions > 0 ? 'danger' : 'default'}
          />
        </div>
      </div>
    </Card>
  );
}

export default OperationalRibbon;
