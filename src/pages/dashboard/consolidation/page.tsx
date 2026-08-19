import { useState, useEffect } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Combine, TriangleAlert, Info } from 'lucide-react';
import { useDeliveryCycles, useIlmdPlan } from '@/hooks/ilmd/useIlmdPlan';
import { fmtNumber } from '@/lib/simFormat';

/**
 * Stop-level view of the consolidation plan: what each facility actually
 * receives this cycle, and how many program requirements collapsed into it.
 */
export default function ConsolidationPage() {
  const { data: cycles, isLoading: cyclesLoading } = useDeliveryCycles();
  const [cycleId, setCycleId] = useState<string | null>(null);

  useEffect(() => {
    if (!cycleId && cycles?.length) {
      const open = cycles.find((c) => c.status === 'open' || c.status === 'planning');
      setCycleId(open?.id ?? cycles[0].id);
    }
  }, [cycles, cycleId]);

  const { data: result, isLoading, error } = useIlmdPlan(cycleId);
  const stops = result?.plan.stops ?? [];
  const names = result?.facilityNames ?? {};

  const multiProgram = stops.filter((s) => s.isMultiProgram).length;

  return (
    <div className="p-6 space-y-6">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-semibold">Consolidation</h1>
          <p className="text-sm text-muted-foreground">
            Facility demand merged before routing. Each row is one stop &mdash; the facility
            appears exactly once on the route regardless of how many programs it is due.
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

      {result && (
        <>
          <div className="grid gap-4 sm:grid-cols-4">
            <Card>
              <CardContent className="pt-6">
                <p className="text-xs uppercase tracking-wide text-muted-foreground">Demand rows</p>
                <p className="text-2xl font-semibold">{result.demandRowCount}</p>
                <p className="text-xs text-muted-foreground">before consolidation</p>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="pt-6">
                <p className="text-xs uppercase tracking-wide text-muted-foreground">Stops</p>
                <p className="text-2xl font-semibold">{stops.length}</p>
                <p className="text-xs text-muted-foreground">after consolidation</p>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="pt-6">
                <p className="text-xs uppercase tracking-wide text-muted-foreground">Multi-program</p>
                <p className="text-2xl font-semibold">{multiProgram}</p>
                <p className="text-xs text-muted-foreground">stops carrying 2+ programs</p>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="pt-6">
                <p className="text-xs uppercase tracking-wide text-muted-foreground">Exceptions</p>
                <p className="text-2xl font-semibold">{result.plan.exceptions.length}</p>
                <p className="text-xs text-muted-foreground">could not be merged</p>
              </CardContent>
            </Card>
          </div>

          {result.unresolvedProgramCount > 0 && (
            <Alert>
              <Info className="h-4 w-4" />
              <AlertDescription>
                {result.unresolvedProgramCount} of {result.demandRowCount} demand rows carry no
                program, so the program column below will be sparse. Consolidation itself is
                unaffected &mdash; it merges by facility.
              </AlertDescription>
            </Alert>
          )}

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base flex items-center gap-2">
                <Combine className="h-4 w-4" />
                Consolidated stops
              </CardTitle>
            </CardHeader>
            <CardContent>
              {stops.length === 0 ? (
                <p className="py-8 text-center text-muted-foreground">
                  No pending demand in this cycle.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="text-muted-foreground border-b">
                        <th className="text-left font-medium py-2">Facility</th>
                        <th className="text-right font-medium py-2">Programs</th>
                        <th className="text-right font-medium py-2">Requirements</th>
                        <th className="text-right font-medium py-2">Packages</th>
                        <th className="text-right font-medium py-2">Slots</th>
                        <th className="text-left font-medium py-2 pl-4">Flags</th>
                      </tr>
                    </thead>
                    <tbody>
                      {stops.map((stop) => (
                        <tr key={stop.facilityId} className="border-b last:border-0">
                          <td className="py-2 pr-4">
                            {names[stop.facilityId] ?? stop.facilityId}
                          </td>
                          <td className="text-right tabular-nums">{stop.programIds.length}</td>
                          <td className="text-right tabular-nums">{stop.requirementIds.length}</td>
                          <td className="text-right tabular-nums">{stop.packages}</td>
                          <td className="text-right tabular-nums">{fmtNumber(stop.slotDemand)}</td>
                          <td className="pl-4 space-x-1">
                            {stop.isMultiProgram && (
                              <Badge variant="outline" className="text-xs">integrated</Badge>
                            )}
                            {stop.requiresColdChain && (
                              <Badge variant="outline" className="text-xs">cold chain</Badge>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
