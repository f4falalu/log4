/**
 * ScenarioResultPanel (brief §23, §26). Compact floating result with deltas
 * against the baseline. Never shows a % when the baseline is unavailable (§23),
 * and frames results as trade-offs (cost / service / fleet / risk) rather than
 * declaring a "best" (§26).
 */

import { GitCompare, X, AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { SimulationResult } from '@/domain/simulation/types';
import { computeDelta } from '@/domain/simulation/runSimulation';
import { fmtCurrency, fmtNumber, fmtKm, fmtServiceLevel, fmtPct, fmtDelta } from '@/lib/simFormat';

interface Props {
  result: SimulationResult;
  baseline?: SimulationResult | null;
  currency?: string;
  onCompare?: () => void;
  onClose?: () => void;
}

type Direction = 'lowerBetter' | 'higherBetter';

function deltaClass(value: number | undefined, dir: Direction): string {
  if (!value) return 'text-muted-foreground';
  const good = dir === 'lowerBetter' ? value < 0 : value > 0;
  return good ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400';
}

function Metric({
  label,
  value,
  deltaText,
  pctText,
  deltaValue,
  direction,
}: {
  label: string;
  value: string;
  deltaText?: string;
  pctText?: string;
  deltaValue?: number;
  direction: Direction;
}) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-2">
      <span className="text-xs text-muted-foreground">{label}</span>
      <div className="text-right">
        <div className="text-sm font-semibold tabular-nums">{value}</div>
        {deltaText && (
          <div className={`text-xs tabular-nums ${deltaClass(deltaValue, direction)}`}>
            {deltaText}
            {pctText ? ` (${pctText})` : ''}
          </div>
        )}
      </div>
    </div>
  );
}

export function ScenarioResultPanel({ result, baseline, currency = 'NGN', onCompare, onClose }: Props) {
  const d = baseline ? computeDelta(result, baseline) : null;

  return (
    <div className="w-72 rounded-xl border border-border bg-card/95 shadow-xl backdrop-blur-md">
      <div className="flex items-center justify-between border-b border-border px-4 py-2.5">
        <div>
          <p className="text-sm font-semibold">Scenario result</p>
          <p className="text-[11px] text-muted-foreground">
            {baseline ? 'Δ vs baseline' : 'no baseline — absolute values'} · {result.simulationVersion} · {result.inputHash}
          </p>
        </div>
        {onClose && (
          <Button variant="ghost" size="icon" className="h-6 w-6" onClick={onClose} aria-label="Close result">
            <X className="h-4 w-4" />
          </Button>
        )}
      </div>

      <div className="divide-y divide-border/60 px-4 py-1">
        <Metric
          label="Cost (horizon)"
          value={fmtCurrency(result.cost, currency)}
          deltaText={d ? fmtDelta(d.costAbs, (n) => fmtCurrency(n, currency)) : undefined}
          pctText={d?.costPct !== undefined ? fmtDelta(d?.costPct, fmtPct) : undefined}
          deltaValue={d?.costAbs}
          direction="lowerBetter"
        />
        <Metric
          label="Trips"
          value={fmtNumber(result.tripsRequired)}
          deltaText={d ? fmtDelta(d.tripsAbs, fmtNumber) : undefined}
          pctText={d?.tripsPct !== undefined ? fmtDelta(d?.tripsPct, fmtPct) : undefined}
          deltaValue={d?.tripsAbs}
          direction="lowerBetter"
        />
        <Metric
          label="Distance"
          value={fmtKm(result.distanceKm)}
          deltaText={d ? fmtDelta(d.distanceAbs, fmtKm) : undefined}
          pctText={d?.distancePct !== undefined ? fmtDelta(d?.distancePct, fmtPct) : undefined}
          deltaValue={d?.distanceAbs}
          direction="lowerBetter"
        />
        <Metric
          label="Fleet required"
          value={fmtNumber(result.fleetRequired)}
          deltaText={d ? fmtDelta(d.fleetAbs, fmtNumber) : undefined}
          deltaValue={d?.fleetAbs}
          direction="lowerBetter"
        />
        <Metric
          label="Service level"
          value={fmtServiceLevel(result.serviceLevel)}
          deltaText={d ? `${fmtDelta(d.serviceLevelAbsPp, (n) => n.toFixed(1))} pp` : undefined}
          deltaValue={d?.serviceLevelAbsPp}
          direction="higherBetter"
        />
        <Metric
          label="Facilities at risk"
          value={fmtNumber(result.facilitiesAtRisk.length)}
          deltaText={d ? fmtDelta(d.facilitiesAtRiskAbs, fmtNumber) : undefined}
          deltaValue={d?.facilitiesAtRiskAbs}
          direction="lowerBetter"
        />
      </div>

      {result.warnings.length > 0 && (
        <div className="border-t border-border px-4 py-2">
          {result.warnings.slice(0, 3).map((w, i) => (
            <div key={i} className="flex items-start gap-1.5 py-0.5 text-[11px] text-amber-600 dark:text-amber-400">
              <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
              <span>{w}</span>
            </div>
          ))}
        </div>
      )}

      {onCompare && (
        <div className="border-t border-border p-3">
          <Button variant="outline" size="sm" className="w-full gap-1.5" onClick={onCompare}>
            <GitCompare className="h-3.5 w-3.5" /> Compare scenarios
          </Button>
        </div>
      )}
    </div>
  );
}
