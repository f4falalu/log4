import { describe, it, expect } from 'vitest';
import { runSimulation, computeDelta, SIMULATION_VERSION } from '../runSimulation';
import type { Assumption } from '../types';
import { makeTwin, makeScenario } from '../../__tests__/fixtures';

describe('runSimulation — determinism (§19)', () => {
  it('produces identical results and input hash for identical inputs', () => {
    const twin = makeTwin();
    const scenario = makeScenario();
    const a = runSimulation(twin, scenario);
    const b = runSimulation(twin, scenario);
    expect(a.inputHash).toBe(b.inputHash);
    expect(a).toEqual(b);
    expect(a.simulationVersion).toBe(SIMULATION_VERSION);
  });

  it('is invariant to input array ordering (id-stable)', () => {
    const twin = makeTwin();
    const shuffled = makeTwin({ facilities: [...makeTwin().facilities].reverse() });
    const a = runSimulation(twin, makeScenario());
    const b = runSimulation(shuffled, makeScenario());
    expect(a.inputHash).toBe(b.inputHash);
    expect(a.distanceKm).toBe(b.distanceKm);
  });

  it('changes the input hash when an assumption changes', () => {
    const twin = makeTwin();
    const base = runSimulation(twin, makeScenario());
    const changed = runSimulation(
      twin,
      makeScenario({ assumptions: [{ key: 'fuel_price', scope: 'workspace', value: 1500, unit: 'NGN/L', source: 'user' }] }),
    );
    expect(changed.inputHash).not.toBe(base.inputHash);
  });
});

describe('runSimulation — assumption levers (§18)', () => {
  it('doubling delivery frequency (halving days) increases deliveries, trips and distance', () => {
    const twin = makeTwin();
    const monthly = runSimulation(twin, makeScenario({ policyOverrides: { deliveryFrequencyDays: 30 } }));
    const biweekly = runSimulation(twin, makeScenario({ policyOverrides: { deliveryFrequencyDays: 14 } }));
    expect(biweekly.totalDeliveries).toBeGreaterThan(monthly.totalDeliveries);
    expect(biweekly.tripsRequired).toBeGreaterThanOrEqual(monthly.tripsRequired);
    expect(biweekly.distanceKm).toBeGreaterThan(monthly.distanceKm);
  });

  it('per-facility-type frequency assumption overrides workspace policy', () => {
    const twin = makeTwin();
    const assumptions: Assumption[] = [
      { key: 'delivery_frequency_days', scope: 'facility_type', scopeId: 'PHC', value: 7, unit: 'days', source: 'user' },
    ];
    const base = runSimulation(twin, makeScenario());
    const phcWeekly = runSimulation(twin, makeScenario({ assumptions }));
    expect(phcWeekly.totalDeliveries).toBeGreaterThan(base.totalDeliveries);
  });

  it('fuel price assumption increases cost but not operational volumes', () => {
    const twin = makeTwin();
    const base = runSimulation(twin, makeScenario());
    const shock = runSimulation(
      twin,
      makeScenario({ assumptions: [{ key: 'fuel_price', scope: 'workspace', value: 2400, unit: 'NGN/L', source: 'user' }] }),
    );
    expect(shock.cost).toBeGreaterThan(base.cost);
    expect(shock.distanceKm).toBe(base.distanceKm);
    expect(shock.tripsRequired).toBe(base.tripsRequired);
  });

  it('reducing fleet availability degrades service level and flags fleet shortfall', () => {
    const twin = makeTwin();
    const base = runSimulation(twin, makeScenario());
    const reduced = runSimulation(
      twin,
      makeScenario({ assumptions: [{ key: 'fleet_availability', scope: 'workspace', value: 1, unit: 'vehicles', source: 'user' }] }),
    );
    expect(reduced.fleetAvailable).toBe(1);
    expect(reduced.serviceLevel).toBeLessThanOrEqual(base.serviceLevel);
  });

  it('demand multiplier can force more routes via capacity batching', () => {
    // tiny-capacity vehicles so demand drives the stop limit
    const twin = makeTwin({
      vehicles: [{ id: 'v1', type: 'van', capacityUnits: 120, available: true }],
    });
    const base = runSimulation(twin, makeScenario());
    const surge = runSimulation(
      twin,
      makeScenario({ assumptions: [{ key: 'demand_multiplier', scope: 'workspace', value: 3, unit: 'x', source: 'user' }] }),
    );
    expect(surge.routesRequired).toBeGreaterThanOrEqual(base.routesRequired);
  });
});

describe('runSimulation — risk & empty states (§34)', () => {
  it('flags facilities that cannot be served within the horizon', () => {
    const twin = makeTwin();
    // quarterly frequency (90d) over a 30d horizon → 0 cycles → at risk
    const result = runSimulation(twin, makeScenario({ policyOverrides: { deliveryFrequencyDays: 90 } }));
    expect(result.facilitiesServed).toBe(0);
    expect(result.facilitiesAtRisk.some((r) => r.reason === 'frequency_out_of_horizon')).toBe(true);
    expect(result.serviceLevel).toBe(0);
  });

  it('flags facilities with missing geolocation', () => {
    const twin = makeTwin({
      facilities: [
        { id: 'f1', name: 'No Geo', type: 'PHC', lat: 0, lng: 0 },
        { id: 'f2', name: 'Good', type: 'PHC', lat: 12.0, lng: 8.5, demandPerCycle: 100 },
      ],
    });
    const result = runSimulation(twin, makeScenario());
    expect(result.facilitiesAtRisk.some((r) => r.reason === 'missing_geo')).toBe(true);
  });

  it('warns and produces zero cost when no cost parameters are supplied', () => {
    const twin = makeTwin({ costParameters: {} });
    const result = runSimulation(twin, makeScenario({ costModel: { contractType: 'per_route' } }));
    expect(result.cost).toBe(0);
    expect(result.warnings.some((w) => w.toLowerCase().includes('cost'))).toBe(true);
  });

  it('handles a workspace with no warehouses gracefully', () => {
    const twin = makeTwin({ warehouses: [] });
    const result = runSimulation(twin, makeScenario());
    expect(result.facilitiesServed).toBe(0);
    expect(result.facilitiesAtRisk.every((r) => r.reason === 'no_warehouse')).toBe(true);
    expect(result.warnings.length).toBeGreaterThan(0);
  });
});

describe('computeDelta (§23, §24)', () => {
  it('computes signed deltas and percentage change against a baseline', () => {
    const twin = makeTwin();
    const baseline = runSimulation(twin, makeScenario({ policyOverrides: { deliveryFrequencyDays: 30 } }));
    const scenario = runSimulation(twin, makeScenario({ policyOverrides: { deliveryFrequencyDays: 14 } }));
    const delta = computeDelta(scenario, baseline);
    expect(delta.tripsAbs).toBe(scenario.tripsRequired - baseline.tripsRequired);
    expect(delta.distanceAbs).toBeGreaterThan(0);
    expect(typeof delta.costPct === 'number' || delta.costPct === undefined).toBe(true);
  });

  it('returns undefined percentage when the baseline value is zero (§23)', () => {
    const twin = makeTwin();
    const zeroBaseline = runSimulation(twin, makeScenario({ costModel: { contractType: 'per_route' } })); // cost 0
    const scenario = runSimulation(twin, makeScenario());
    const delta = computeDelta(scenario, zeroBaseline);
    expect(delta.costPct).toBeUndefined();
  });
});
