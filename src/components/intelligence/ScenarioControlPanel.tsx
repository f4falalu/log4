/**
 * ScenarioControlPanel (brief §21). Collapsible left panel with progressive
 * disclosure: Scenario meta, Assumptions, Policy, Cost Model, then Run. Edits a
 * working Scenario in place; the parent persists + runs on Run.
 *
 * Assumptions use the typed key/scope/value model; policy overrides layer onto
 * the baseline PolicySet; the cost model drives the deterministic cost engine.
 */

import { Play, ChevronLeft, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import type { Scenario, Assumption } from '@/domain/simulation/types';
import type { PolicySet } from '@/domain/twin/types';
import type { ContractType, CostModel } from '@/domain/cost/types';
import { upsertAssumption } from '@/domain/scenario/operations';

interface Props {
  scenario: Scenario;
  onChange: (next: Scenario) => void;
  onRun: () => void;
  running: boolean;
  canRun: boolean;
  onCollapse: () => void;
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="space-y-2 border-b border-border px-4 py-3">
      <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">{title}</p>
      {children}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <Label className="text-xs text-muted-foreground">{label}</Label>
      {children}
    </div>
  );
}

const CONTRACT_LABEL: Record<ContractType, string> = {
  per_route: 'Per Route',
  per_km: 'Per Km',
  per_stop: 'Per Stop',
  hybrid: 'Hybrid 3PL',
};

export function ScenarioControlPanel({ scenario, onChange, onRun, running, canRun, onCollapse }: Props) {
  // --- assumption helpers (workspace scope for the visible levers) ---
  const getAssumption = (key: string, scope: Assumption['scope'] = 'workspace', scopeId?: string) =>
    scenario.assumptions.find((a) => a.key === key && a.scope === scope && (a.scopeId ?? null) === (scopeId ?? null))?.value;

  const setAssumption = (key: string, value: number | undefined, unit: string, scope: Assumption['scope'] = 'workspace', scopeId?: string) => {
    let assumptions: Assumption[];
    if (value === undefined || Number.isNaN(value)) {
      assumptions = scenario.assumptions.filter((a) => !(a.key === key && a.scope === scope && (a.scopeId ?? null) === (scopeId ?? null)));
    } else {
      assumptions = upsertAssumption(scenario.assumptions, { key, scope, scopeId, value, unit, source: 'user' });
    }
    onChange({ ...scenario, assumptions });
  };

  const setPolicy = (key: keyof PolicySet, value: number | undefined) => {
    const policyOverrides = { ...scenario.policyOverrides };
    if (value === undefined || Number.isNaN(value)) delete policyOverrides[key];
    else policyOverrides[key] = value;
    onChange({ ...scenario, policyOverrides });
  };

  const setCost = (patch: Partial<CostModel>) => onChange({ ...scenario, costModel: { ...scenario.costModel, ...patch } });

  const numInput = (value: number | undefined, onSet: (v: number | undefined) => void, placeholder?: string) => (
    <Input
      type="number"
      inputMode="decimal"
      className="h-8"
      value={value ?? ''}
      placeholder={placeholder}
      onChange={(e) => onSet(e.target.value === '' ? undefined : Number(e.target.value))}
    />
  );

  const contract = scenario.costModel.contractType;

  return (
    <div className="flex h-full w-80 flex-col border-r border-border bg-card">
      <div className="flex items-center justify-between border-b border-border px-4 py-3">
        <div>
          <p className="text-sm font-semibold">Scenario</p>
          <p className="text-xs text-muted-foreground">Adjust assumptions, then run</p>
        </div>
        <Button variant="ghost" size="icon" className="h-7 w-7" onClick={onCollapse} aria-label="Collapse panel">
          <ChevronLeft className="h-4 w-4" />
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <Section title="Scenario">
          <Field label="Name">
            <Input className="h-8" value={scenario.name} onChange={(e) => onChange({ ...scenario, name: e.target.value })} />
          </Field>
          <div className="grid grid-cols-2 gap-2">
            <Field label="Horizon start">
              <Input type="date" className="h-8" value={scenario.horizonStart ?? ''} onChange={(e) => onChange({ ...scenario, horizonStart: e.target.value || undefined })} />
            </Field>
            <Field label="Horizon end">
              <Input type="date" className="h-8" value={scenario.horizonEnd ?? ''} onChange={(e) => onChange({ ...scenario, horizonEnd: e.target.value || undefined })} />
            </Field>
          </div>
        </Section>

        <Section title="Assumptions">
          <Field label="Fuel price (NGN/L)">
            {numInput(getAssumption('fuel_price'), (v) => setAssumption('fuel_price', v, 'NGN/L'), 'e.g. 1200')}
          </Field>
          <Field label="Demand multiplier (×)">
            {numInput(getAssumption('demand_multiplier'), (v) => setAssumption('demand_multiplier', v, 'x'), 'baseline = 1')}
          </Field>
          <Field label="Fleet availability (vehicles)">
            {numInput(getAssumption('fleet_availability'), (v) => setAssumption('fleet_availability', v, 'vehicles'), 'all available')}
          </Field>
        </Section>

        <details className="group">
          <summary className="cursor-pointer list-none px-4 py-3 text-xs font-semibold uppercase tracking-wider text-muted-foreground hover:text-foreground">
            Policy ▾
          </summary>
          <div className="space-y-2 px-4 pb-3">
            <Field label="Delivery frequency (days)">
              {numInput(scenario.policyOverrides.deliveryFrequencyDays, (v) => setPolicy('deliveryFrequencyDays', v), 'baseline')}
            </Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Max route (hrs)">
                {numInput(scenario.policyOverrides.maxRouteDurationHours, (v) => setPolicy('maxRouteDurationHours', v), 'baseline')}
              </Field>
              <Field label="Working days/wk">
                {numInput(scenario.policyOverrides.workingDays, (v) => setPolicy('workingDays', v), 'baseline')}
              </Field>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Target util (0–1)">
                {numInput(scenario.policyOverrides.maxVehicleUtilization, (v) => setPolicy('maxVehicleUtilization', v), '0.85')}
              </Field>
              <Field label="Service target (0–1)">
                {numInput(scenario.policyOverrides.serviceLevelTarget, (v) => setPolicy('serviceLevelTarget', v), '0.95')}
              </Field>
            </div>
          </div>
        </details>

        <details className="group">
          <summary className="cursor-pointer list-none px-4 py-3 text-xs font-semibold uppercase tracking-wider text-muted-foreground hover:text-foreground">
            Cost model ▾
          </summary>
          <div className="space-y-2 px-4 pb-3">
            <Field label="Contract type">
              <Select value={contract} onValueChange={(v) => setCost({ contractType: v as ContractType })}>
                <SelectTrigger className="h-8"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {(Object.keys(CONTRACT_LABEL) as ContractType[]).map((c) => (
                    <SelectItem key={c} value={c}>{CONTRACT_LABEL[c]}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>

            {(contract === 'per_route' || contract === 'hybrid') && (
              <Field label="Route rate (NGN/route)">{numInput(scenario.costModel.routeRate, (v) => setCost({ routeRate: v }))}</Field>
            )}
            {(contract === 'per_km' || contract === 'hybrid') && (
              <Field label="Rate per km (NGN/km)">{numInput(scenario.costModel.ratePerKm, (v) => setCost({ ratePerKm: v }))}</Field>
            )}
            {(contract === 'per_stop' || contract === 'hybrid') && (
              <Field label="Rate per stop (NGN/stop)">{numInput(scenario.costModel.ratePerStop, (v) => setCost({ ratePerStop: v }))}</Field>
            )}
            {contract === 'hybrid' && (
              <Field label="Availability fee (NGN)">{numInput(scenario.costModel.availabilityFee, (v) => setCost({ availabilityFee: v }))}</Field>
            )}

            <div className="grid grid-cols-2 gap-2">
              <Field label="Fuel L/km">{numInput(scenario.costModel.fuelConsumptionLPerKm, (v) => setCost({ fuelConsumptionLPerKm: v }))}</Field>
              <Field label="Driver NGN/hr">{numInput(scenario.costModel.driverCostPerHour, (v) => setCost({ driverCostPerHour: v }))}</Field>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Fleet fixed/veh">{numInput(scenario.costModel.fleetFixedCostPerVehicle, (v) => setCost({ fleetFixedCostPerVehicle: v }))}</Field>
              <Field label="Handling/stop">{numInput(scenario.costModel.handlingCostPerStop, (v) => setCost({ handlingCostPerStop: v }))}</Field>
            </div>
          </div>
        </details>
      </div>

      <div className="border-t border-border p-3">
        <Button className="w-full gap-2" onClick={onRun} disabled={running || !canRun}>
          {running ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
          {running ? 'Running…' : 'Save & Run Simulation'}
        </Button>
      </div>
    </div>
  );
}
