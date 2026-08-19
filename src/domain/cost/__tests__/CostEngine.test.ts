import { describe, it, expect } from 'vitest';
import { CostEngine } from '../CostEngine';
import type { CostInput, CostModel } from '../types';

const engine = new CostEngine();

const baseInput: CostInput = {
  routes: 10,
  trips: 10,
  stops: 100,
  distanceKm: 1000,
  durationHours: 50,
  deliveries: 100,
  fleetUsed: 4,
  facilities: 50,
};

describe('CostEngine — contract strategies (§16)', () => {
  it('per_route: contract cost = routes × routeRate', () => {
    const model: CostModel = { contractType: 'per_route', routeRate: 5000 };
    const { breakdown } = engine.compute(baseInput, model);
    expect(breakdown.threePL).toBe(50000); // 10 × 5000
    expect(breakdown.total).toBe(50000);
  });

  it('per_km: contract cost = distanceKm × ratePerKm', () => {
    const model: CostModel = { contractType: 'per_km', ratePerKm: 500 };
    const { breakdown } = engine.compute(baseInput, model);
    expect(breakdown.threePL).toBe(500000); // 1000 × 500
  });

  it('per_stop: contract cost = stops × ratePerStop', () => {
    const model: CostModel = { contractType: 'per_stop', ratePerStop: 300 };
    const { breakdown } = engine.compute(baseInput, model);
    expect(breakdown.threePL).toBe(30000); // 100 × 300
  });

  it('hybrid: availability + per-route + per-km + per-stop + fuel adjustment', () => {
    const model: CostModel = {
      contractType: 'hybrid',
      availabilityFee: 100000,
      routeRate: 1000,
      ratePerKm: 100,
      ratePerStop: 50,
      fuelAdjustment: 25000,
    };
    const { breakdown } = engine.compute(baseInput, model);
    // 100000 + 10*1000 + 1000*100 + 100*50 + 25000 = 240000
    expect(breakdown.threePL).toBe(240000);
  });
});

describe('CostEngine — in-house components + provenance (§15, §17)', () => {
  it('computes fuel only when both price and consumption are supplied', () => {
    const withFuel = engine.compute(baseInput, {
      contractType: 'per_km',
      fuelPricePerLiter: 1200,
      fuelConsumptionLPerKm: 0.3,
    });
    expect(withFuel.breakdown.fuel).toBe(360000); // 1000 × 0.3 × 1200
    expect(withFuel.breakdown.components.fuel.included).toBe(true);

    const missingConsumption = engine.compute(baseInput, {
      contractType: 'per_km',
      fuelPricePerLiter: 1200,
    });
    expect(missingConsumption.breakdown.fuel).toBe(0);
    expect(missingConsumption.breakdown.components.fuel.included).toBe(false);
  });

  it('never fabricates a default for missing parameters (§9)', () => {
    const { breakdown } = engine.compute(baseInput, { contractType: 'per_route' });
    // no rates at all → everything excluded → total 0
    expect(breakdown.total).toBe(0);
    expect(breakdown.components.threePL.included).toBe(false);
    expect(breakdown.components.fleet.included).toBe(false);
  });

  it('applies contingency to the subtotal', () => {
    const { breakdown } = engine.compute(baseInput, {
      contractType: 'per_route',
      routeRate: 1000,
      contingencyRate: 0.1,
    });
    // subtotal 10000, contingency 1000, total 11000
    expect(breakdown.total).toBe(11000);
    expect(breakdown.components.contingency.value).toBe(1000);
  });
});

describe('CostEngine — derived metrics (§17, §23)', () => {
  it('computes per-unit metrics when denominators are positive', () => {
    const { derived } = engine.compute(baseInput, { contractType: 'per_km', ratePerKm: 500 });
    // total = 500000
    expect(derived.costPerRoute).toBe(50000);
    expect(derived.costPerKm).toBe(500);
    expect(derived.costPerDelivery).toBe(5000);
  });

  it('returns undefined (not Infinity) for zero denominators', () => {
    const zeroInput: CostInput = { ...baseInput, routes: 0, trips: 0, stops: 0, distanceKm: 0, deliveries: 0, facilities: 0 };
    const { derived } = engine.compute(zeroInput, { contractType: 'per_route', routeRate: 1000 });
    expect(derived.costPerRoute).toBeUndefined();
    expect(derived.costPerKm).toBeUndefined();
    expect(derived.costPerDelivery).toBeUndefined();
  });

  it('throws on an unknown contract type', () => {
    // @ts-expect-error deliberately invalid
    expect(() => engine.compute(baseInput, { contractType: 'nonsense' })).toThrow();
  });
});
