import { useState, useEffect, useMemo } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { TriangleAlert, CheckCircle2 } from 'lucide-react';
import { useDeliveryCycles, useIlmdPlan } from '@/hooks/ilmd/useIlmdPlan';
import type { IntegrationException } from '@/domain/ilmd';

/** Human labels for the typed exception reasons. */
const REASON_LABELS: Record<string, string> = {
  late_requisition: 'Late requisition',
  insufficient_stock: 'Insufficient stock',
  incompatible_storage: 'Incompatible storage',
  vehicle_capacity: 'Vehicle capacity',
  cold_chain: 'Cold chain',
  different_cycle: 'Different cycle',
  route_duration: 'Route duration',
  emergency_order: 'Emergency order',
  facility_inaccessible: 'Facility inaccessible',
  program_policy: 'Program policy',
};

/**
 * "Why isn't this integrated?" -- every requirement the engine could not merge,
 * grouped by facility, with the reason and what to do about it.
 */
export default function ExceptionsPage() {
  const { data: cycles, isLoading: cyclesLoading } = useDeliveryCycles();
  const [cycleId, setCycleId] = useState<string | null>(null);

  useEffect(() => {
    if (!cycleId && cycles?.length) {
      const open = cycles.find((c) => c.status === 'open' || c.status === 'planning');
      setCycleId(open?.id ?? cycles[0].id);
    }
  }, [cycles, cycleId]);

  const { data: result, isLoading, error } = useIlmdPlan(cycleId);
  const names = result?.facilityNames ?? {};

  const byFacility = useMemo(() => {
    const map = new Map<string, IntegrationException[]>();
    for (const exception of result?.plan.exceptions ?? []) {
      const list = map.get(exception.facilityId) ?? [];
      list.push(exception);
      map.set(exception.facilityId, list);
    }
    // Most-affected facilities first.
    return [...map.entries()].sort((a, b) => b[1].length - a[1].length);
  }, [result]);

  return (
    <div className="p-6 space-y-6">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-semibold">Integration Exceptions</h1>
          <p className="text-sm text-muted-foreground">
            Why a facility is receiving more than one trip this cycle. Each entry names the
            constraint that blocked consolidation and the action that resolves it.
          </p>
        </div>

        <div className="min-w-56">
          {cyclesLoading ? (
            <Skeleton className="h-9 w-56" />
          ) : (
            <Select value={cycleId ?? undefined} onValueChange={setCycleId}>
              <SelectTrigger aria-label="Delivery cycle">
                <SelectValue placeholder="Select cycle" />
              </SelectTrigger>
              <SelectContent>
                {cycles?.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.name} &middot; {c.status}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>
      </div>

      {error && (
        <Alert variant="destructive">
          <TriangleAlert className="h-4 w-4" />
          <AlertDescription>
            {error instanceof Error ? error.message : 'Failed to build the plan.'}
          </AlertDescription>
        </Alert>
      )}

      {isLoading && <Skeleton className="h-64 w-full" />}

      {result && byFacility.length === 0 && (
        <Card>
          <CardContent className="py-12 text-center space-y-2">
            <CheckCircle2 className="h-8 w-8 mx-auto text-emerald-500" />
            <p className="font-medium">Fully integrated</p>
            <p className="text-sm text-muted-foreground">
              Every requirement in this cycle merged into its facility&rsquo;s consolidated stop.
            </p>
          </CardContent>
        </Card>
      )}

      {byFacility.map(([facilityId, exceptions]) => (
        <Card key={facilityId}>
          <CardHeader className="pb-3">
            <CardTitle className="text-base flex items-center gap-2 flex-wrap">
              <TriangleAlert className="h-4 w-4 text-amber-500" />
              {names[facilityId] ?? facilityId}
              <Badge variant="outline" className="ml-1">
                {exceptions.length + 1} trip{exceptions.length + 1 === 1 ? '' : 's'} scheduled
              </Badge>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {exceptions.map((exception, i) => (
              <div
                key={`${exception.reason}-${i}`}
                className="rounded-lg border p-4 space-y-2"
              >
                <div className="flex items-center gap-2 flex-wrap">
                  <Badge variant="secondary">
                    {REASON_LABELS[exception.reason] ?? exception.reason}
                  </Badge>
                  <span className="text-xs text-muted-foreground">
                    {exception.requirementIds.length} requirement
                    {exception.requirementIds.length === 1 ? '' : 's'}
                  </span>
                </div>

                <p className="text-sm">{exception.detail}</p>

                <div className="text-sm">
                  <span className="text-muted-foreground">Recommended action: </span>
                  {exception.recommendedAction}
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
