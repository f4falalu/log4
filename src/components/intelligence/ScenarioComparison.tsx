/**
 * ScenarioComparison (brief §24, §26). Compares the baseline against up to two
 * scenarios. Runs the deterministic engine in-memory for each (immediate,
 * reproducible). Surfaces trade-offs across cost / service / fleet / risk and
 * deliberately does NOT label the cheapest scenario "best" (§24).
 */

import { useMemo } from 'react';
import { X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { SupplyChainTwin } from '@/domain/twin/types';
import type { Scenario, SimulationResult } from '@/domain/simulation/types';
import { runSimulation } from '@/domain/simulation/runSimulation';
import { useFullScenarios } from '@/hooks/useScenarios';
import { fmtCurrency, fmtNumber, fmtKm, fmtServiceLevel } from '@/lib/simFormat';

interface Props {
  twin: SupplyChainTwin;
  baselineScenario: Scenario; // used to derive the baseline (no assumptions/overrides)
  scenarioIds: string[];
  onClose: () => void;
}

function baselineOf(scenario: Scenario): Scenario {
  return { ...scenario, name: 'Baseline', assumptions: [], policyOverrides: {} };
}

const ROWS: { key: string; label: string; fmt: (r: SimulationResult, cur: string) => string; dir: 'lower' | 'higher' }[] = [
  { key: 'cost', label: 'Total cost', fmt: (r, c) => fmtCurrency(r.cost, c), dir: 'lower' },
  { key: 'serviceLevel', label: 'Service level', fmt: (r) => fmtServiceLevel(r.serviceLevel), dir: 'higher' },
  { key: 'tripsRequired', label: 'Trips', fmt: (r) => fmtNumber(r.tripsRequired), dir: 'lower' },
  { key: 'distanceKm', label: 'Distance', fmt: (r) => fmtKm(r.distanceKm), dir: 'lower' },
  { key: 'fleetRequired', label: 'Fleet required', fmt: (r) => fmtNumber(r.fleetRequired), dir: 'lower' },
  { key: 'facilitiesAtRisk', label: 'Facilities at risk', fmt: (r) => fmtNumber(r.facilitiesAtRisk.length), dir: 'lower' },
];

export function ScenarioComparison({ twin, baselineScenario, scenarioIds, onClose }: Props) {
  const { data: scenarios, isLoading } = useFullScenarios(scenarioIds);
  const currency = twin.costParameters.currency ?? 'NGN';

  const columns = useMemo(() => {
    const baseline = runSimulation(twin, baselineOf(baselineScenario));
    const cols: { name: string; result: SimulationResult; isBaseline: boolean }[] = [
      { name: 'Baseline', result: baseline, isBaseline: true },
    ];
    for (const s of scenarios ?? []) {
      cols.push({ name: s.name, result: runSimulation(twin, s), isBaseline: false });
    }
    return cols;
  }, [twin, baselineScenario, scenarios]);

  return (
    <div className="absolute inset-0 z-40 flex items-center justify-center bg-background/70 backdrop-blur-sm p-6">
      <div className="w-full max-w-3xl rounded-xl border border-border bg-card shadow-2xl">
        <div className="flex items-center justify-between border-b border-border px-5 py-3">
          <div>
            <h2 className="text-base font-semibold">Scenario comparison</h2>
            <p className="text-xs text-muted-foreground">Trade-offs across cost, service, capacity and risk — no single "best".</p>
          </div>
          <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close comparison">
            <X className="h-4 w-4" />
          </Button>
        </div>

        {isLoading ? (
          <p className="p-6 text-sm text-muted-foreground">Loading scenarios…</p>
        ) : (
          <div className="overflow-x-auto p-5">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border text-left">
                  <th className="py-2 pr-4 font-medium text-muted-foreground">Metric</th>
                  {columns.map((c) => (
                    <th key={c.name} className="px-3 py-2 text-right font-semibold">
                      {c.name}
                      {c.isBaseline && <span className="ml-1 text-[10px] font-normal text-muted-foreground">(base)</span>}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {ROWS.map((row) => {
                  const baseVal = readMetric(columns[0].result, row.key);
                  return (
                    <tr key={row.key} className="border-b border-border/60">
                      <td className="py-2 pr-4 text-muted-foreground">{row.label}</td>
                      {columns.map((c, i) => {
                        const val = readMetric(c.result, row.key);
                        const delta = i === 0 ? null : val - baseVal;
                        const good = delta === null ? null : row.dir === 'lower' ? delta < 0 : delta > 0;
                        return (
                          <td key={c.name} className="px-3 py-2 text-right tabular-nums">
                            <div className="font-medium">{row.fmt(c.result, currency)}</div>
                            {delta !== null && delta !== 0 && (
                              <div className={good ? 'text-xs text-emerald-600 dark:text-emerald-400' : 'text-xs text-red-600 dark:text-red-400'}>
                                {delta > 0 ? '▲' : '▼'} vs base
                              </div>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <p className="mt-4 text-xs text-muted-foreground">
              Lower cost often trades against service level and facilities-at-risk. Weigh the trade-offs against your program priorities before deciding.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

function readMetric(r: SimulationResult, key: string): number {
  switch (key) {
    case 'cost': return r.cost;
    case 'serviceLevel': return r.serviceLevel;
    case 'tripsRequired': return r.tripsRequired;
    case 'distanceKm': return r.distanceKm;
    case 'fleetRequired': return r.fleetRequired;
    case 'facilitiesAtRisk': return r.facilitiesAtRisk.length;
    default: return 0;
  }
}
