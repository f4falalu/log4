import { useState, useEffect } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Progress } from '@/components/ui/progress';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Skeleton } from '@/components/ui/skeleton';
import { TriangleAlert, TrendingDown, Target, Info } from 'lucide-react';
import { useDeliveryCycles, useIlmdPlan } from '@/hooks/ilmd/useIlmdPlan';
import { fmtNumber, fmtPct } from '@/lib/simFormat';

/** Renders a reduction as a signed percentage, or a dash when undefined. */
function Reduction({ value }: { value: number | null }) {
  if (value === null) return <span className="text-muted-foreground">&mdash;</span>;
  const better = value > 0;
  return (
    <span className={better ? 'text-emerald-600 dark:text-emerald-400' : 'text-muted-foreground'}>
      {better ? '↓' : ''} {Math.abs(value).toFixed(1)}%
    </span>
  );
}

function Metric({
  label,
  value,
  sub,
  tone,
}: {
  label: string;
  value: string;
  sub?: string;
  tone?: 'good' | 'warn' | 'bad';
}) {
  const toneClass =
    tone === 'good'
      ? 'text-emerald-600 dark:text-emerald-400'
      : tone === 'warn'
        ? 'text-amber-600 dark:text-amber-400'
        : tone === 'bad'
          ? 'text-red-600 dark:text-red-400'
          : '';

  return (
    <div className="space-y-1">
      <p className="text-xs uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className={`text-2xl font-semibold ${toneClass}`}>{value}</p>
      {sub && <p className="text-xs text-muted-foreground">{sub}</p>}
    </div>
  );
}

export default function DashboardPage() {
  const { data: cycles, isLoading: cyclesLoading } = useDeliveryCycles();
  const [cycleId, setCycleId] = useState<string | null>(null);

  useEffect(() => {
    if (!cycleId && cycles?.length) {
      const open = cycles.find((c) => c.status === 'open' || c.status === 'planning');
      setCycleId(open?.id ?? cycles[0].id);
    }
  }, [cycles, cycleId]);

  const { data: result, isLoading, error } = useIlmdPlan(cycleId);

  const sc = result?.scorecard;

  return (
    <div className="p-6 space-y-6">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-semibold">iLMD Integration Scorecard</h1>
          <p className="text-sm text-muted-foreground">
            How much of this cycle&rsquo;s demand was actually consolidated, measured against
            running the same demand without consolidation.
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

      {result && result.unresolvedProgramCount > 0 && (
        <Alert>
          <Info className="h-4 w-4" />
          <AlertDescription>
            {result.unresolvedProgramCount} of {result.demandRowCount} demand rows have no
            program assigned, so program composition is incomplete. Trip and distance figures
            below are still accurate &mdash; they depend on facilities, not programs.
          </AlertDescription>
        </Alert>
      )}

      {isLoading && <Skeleton className="h-64 w-full" />}

      {sc && (
        <>
          {/* The headline metric */}
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base flex items-center gap-2">
                <Target className="h-4 w-4" />
                Trips / Facility / Cycle
              </CardTitle>
            </CardHeader>
            <CardContent className="flex items-end gap-8 flex-wrap">
              <div>
                <p className="text-5xl font-semibold">
                  {sc.efficiency.tripsPerFacilityPerCycle.toFixed(2)}
                </p>
                <p className="text-xs text-muted-foreground mt-1">
                  Target 1.00 &middot; one visit per facility per cycle
                </p>
              </div>
              <div className="flex-1 min-w-48">
                <Progress
                  value={Math.min(100, (1 / Math.max(sc.efficiency.tripsPerFacilityPerCycle, 1)) * 100)}
                />
                <p className="text-xs text-muted-foreground mt-2">
                  {sc.integrated.facilityVisits} visits across {sc.facilitiesTotal} facilities
                  with demand
                </p>
              </div>
            </CardContent>
          </Card>

          {/* Fragmented vs integrated */}
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base flex items-center gap-2">
                <TrendingDown className="h-4 w-4" />
                Fragmented vs Integrated
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-muted-foreground border-b">
                      <th className="text-left font-medium py-2">Measure</th>
                      <th className="text-right font-medium py-2">Fragmented</th>
                      <th className="text-right font-medium py-2">iLMD</th>
                      <th className="text-right font-medium py-2">Reduction</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr className="border-b">
                      <td className="py-2">Program trips</td>
                      <td className="text-right tabular-nums">{sc.fragmented.programTrips}</td>
                      <td className="text-right tabular-nums">{sc.integrated.programTrips}</td>
                      <td className="text-right"><Reduction value={sc.integration.loadConsolidation} /></td>
                    </tr>
                    <tr className="border-b">
                      <td className="py-2">Facility visits</td>
                      <td className="text-right tabular-nums">{sc.fragmented.facilityVisits}</td>
                      <td className="text-right tabular-nums">{sc.integrated.facilityVisits}</td>
                      <td className="text-right"><Reduction value={sc.integration.routeConsolidation} /></td>
                    </tr>
                    <tr className="border-b">
                      <td className="py-2">Vehicle trips</td>
                      <td className="text-right tabular-nums">{sc.fragmented.vehicleTrips}</td>
                      <td className="text-right tabular-nums">{sc.integrated.vehicleTrips}</td>
                      <td className="text-right"><Reduction value={sc.reduction.tripsPct} /></td>
                    </tr>
                    <tr className="border-b">
                      <td className="py-2">Distance</td>
                      <td className="text-right tabular-nums">{fmtNumber(sc.fragmented.distanceKm)} km</td>
                      <td className="text-right tabular-nums">{fmtNumber(sc.integrated.distanceKm)} km</td>
                      <td className="text-right"><Reduction value={sc.reduction.distancePct} /></td>
                    </tr>
                    <tr className="border-b">
                      <td className="py-2">Driver hours</td>
                      <td className="text-right tabular-nums">{fmtNumber(sc.fragmented.driverHours)}</td>
                      <td className="text-right tabular-nums">{fmtNumber(sc.integrated.driverHours)}</td>
                      <td className="text-right"><Reduction value={sc.reduction.driverHoursPct} /></td>
                    </tr>
                    <tr>
                      <td className="py-2">Cost</td>
                      <td className="text-right tabular-nums">{fmtNumber(sc.fragmented.cost)}</td>
                      <td className="text-right tabular-nums">{fmtNumber(sc.integrated.cost)}</td>
                      <td className="text-right"><Reduction value={sc.reduction.costPct} /></td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </CardContent>
          </Card>

          <div className="grid gap-4 md:grid-cols-2">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">Integration</CardTitle>
              </CardHeader>
              <CardContent className="grid grid-cols-2 gap-6">
                <Metric
                  label="Combined delivery rate"
                  value={fmtPct(sc.integration.combinedDeliveryRate / 100)}
                  sub="facilities served in one visit"
                  tone={sc.integration.combinedDeliveryRate >= 80 ? 'good' : 'warn'}
                />
                <Metric
                  label="Multi-program stops"
                  value={fmtPct(sc.integration.multiProgramStopRate / 100)}
                  sub="stops carrying 2+ programs"
                />
                <Metric
                  label="Load consolidation"
                  value={fmtPct(sc.integration.loadConsolidation / 100)}
                />
                <Metric
                  label="Route consolidation"
                  value={fmtPct(sc.integration.routeConsolidation / 100)}
                />
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">Efficiency</CardTitle>
              </CardHeader>
              <CardContent className="grid grid-cols-2 gap-6">
                <Metric
                  label="Distance / facility"
                  value={`${fmtNumber(sc.efficiency.distancePerFacilityKm)} km`}
                />
                <Metric
                  label="Driver hours / facility"
                  value={fmtNumber(sc.efficiency.driverHoursPerFacility)}
                />
                <Metric
                  label="Cost / facility"
                  value={fmtNumber(sc.efficiency.costPerFacility)}
                />
                <Metric
                  label="Facilities with demand"
                  value={String(sc.facilitiesTotal)}
                />
              </CardContent>
            </Card>
          </div>

          {Object.keys(sc.exceptionsByReason).length > 0 && (
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base flex items-center gap-2">
                  <TriangleAlert className="h-4 w-4" />
                  Why isn&rsquo;t this integrated?
                </CardTitle>
              </CardHeader>
              <CardContent className="flex flex-wrap gap-2">
                {Object.entries(sc.exceptionsByReason).map(([reason, count]) => (
                  <Badge key={reason} variant="outline">
                    {reason.replace(/_/g, ' ')}: {count}
                  </Badge>
                ))}
              </CardContent>
            </Card>
          )}

          {result?.plan.warnings.length > 0 && (
            <Alert>
              <Info className="h-4 w-4" />
              <AlertDescription>
                <ul className="list-disc pl-4 space-y-1">
                  {result.plan.warnings.map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              </AlertDescription>
            </Alert>
          )}
        </>
      )}

      {!isLoading && !sc && !error && cycleId && (
        <Card>
          <CardContent className="py-10 text-center text-muted-foreground">
            No pending demand in this cycle yet.
          </CardContent>
        </Card>
      )}
    </div>
  );
}
