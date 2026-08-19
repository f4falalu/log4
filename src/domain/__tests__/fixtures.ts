/**
 * Shared deterministic fixtures for domain tests. Not a test suite itself
 * (vitest only runs *.test.ts).
 */

import type { SupplyChainTwin } from '../twin/types';
import { DEFAULT_POLICY_SET } from '../twin/types';
import { currentState } from '../twin/temporal';
import type { CostModel } from '../cost/types';
import type { Scenario } from '../simulation/types';

/** Small Kano-area network: 2 warehouses, 6 facilities (3 PHC, 3 hospital), 4 vehicles. */
export function makeTwin(overrides: Partial<SupplyChainTwin> = {}): SupplyChainTwin {
  return {
    workspaceId: 'ws-test',
    temporalState: currentState(),
    facilities: [
      { id: 'f1', name: 'PHC A', type: 'PHC', lat: 12.00, lng: 8.50, demandPerCycle: 100 },
      { id: 'f2', name: 'PHC B', type: 'PHC', lat: 12.02, lng: 8.52, demandPerCycle: 100 },
      { id: 'f3', name: 'PHC C', type: 'PHC', lat: 12.04, lng: 8.48, demandPerCycle: 100 },
      { id: 'f4', name: 'Hospital A', type: 'hospital', lat: 11.98, lng: 8.55, demandPerCycle: 200 },
      { id: 'f5', name: 'Hospital B', type: 'hospital', lat: 12.10, lng: 8.60, demandPerCycle: 200 },
      { id: 'f6', name: 'Hospital C', type: 'hospital', lat: 11.90, lng: 8.45, demandPerCycle: 200 },
    ],
    warehouses: [
      { id: 'w1', name: 'Central', lat: 12.00, lng: 8.51, available: true },
      { id: 'w2', name: 'South', lat: 11.92, lng: 8.47, available: true },
    ],
    vehicles: [
      { id: 'v1', type: 'van', capacityUnits: 500, available: true },
      { id: 'v2', type: 'van', capacityUnits: 500, available: true },
      { id: 'v3', type: 'truck', capacityUnits: 1000, available: true },
      { id: 'v4', type: 'truck', capacityUnits: 1000, available: true },
    ],
    routes: [],
    zones: [],
    serviceAreas: [],
    programs: [],
    policies: { ...DEFAULT_POLICY_SET },
    costParameters: { fuelPricePerLiter: 1200, operationalCostPerKm: 0.5, currency: 'NGN' },
    ...overrides,
  };
}

export function makeCostModel(overrides: Partial<CostModel> = {}): CostModel {
  return {
    contractType: 'per_km',
    currency: 'NGN',
    ratePerKm: 500,
    fuelPricePerLiter: 1200,
    fuelConsumptionLPerKm: 0.3,
    driverCostPerHour: 1500,
    fleetFixedCostPerVehicle: 100000,
    handlingCostPerStop: 200,
    ...overrides,
  };
}

export function makeScenario(overrides: Partial<Scenario> = {}): Scenario {
  return {
    id: 's-test',
    workspaceId: 'ws-test',
    name: 'Baseline',
    status: 'ready',
    baselineSource: 'current',
    baselineDate: '2026-03-01',
    horizonStart: '2026-03-01',
    horizonEnd: '2026-03-31',
    assumptions: [],
    policyOverrides: {},
    costModel: makeCostModel(),
    simulationVersion: 'v1',
    ...overrides,
  };
}
