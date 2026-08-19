/**
 * Simulation domain types (brief §11, §12, §18).
 */

import type { CostModel, CostBreakdown, DerivedCostMetrics } from '../cost/types';
import type { PolicySet, SupplyChainTwin } from '../twin/types';

export type ScenarioStatus =
  | 'draft'
  | 'ready'
  | 'running'
  | 'completed'
  | 'failed'
  | 'archived';

export type AssumptionScope =
  | 'workspace'
  | 'program'
  | 'zone'
  | 'service_area'
  | 'facility_type'
  | 'facility'
  | 'vehicle_type'
  | 'route';

export type AssumptionSource = 'user' | 'baseline' | 'historical' | 'provider';

/** Extensible, typed, scoped assumption (brief §12). */
export interface Assumption {
  key: string; // e.g. fuel_price, delivery_frequency_days, demand_multiplier, fleet_availability, threepl_rate_per_km
  scope: AssumptionScope;
  scopeId?: string;
  value?: number;
  valueText?: string;
  unit?: string;
  source: AssumptionSource;
}

/** A durable scenario (brief §11). Persisted to `simulation_scenarios`. */
export interface Scenario {
  id: string;
  workspaceId: string;
  name: string;
  description?: string;
  status: ScenarioStatus;
  baselineSource: 'current' | 'historical';
  baselineDate?: string;
  horizonStart?: string; // ISO date
  horizonEnd?: string; // ISO date
  assumptions: Assumption[];
  policyOverrides: Partial<PolicySet>;
  costModel: CostModel;
  simulationVersion: string;
  createdBy?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface SimulationInput {
  twin: SupplyChainTwin;
  scenario: Scenario;
}

export interface FacilityRisk {
  facilityId: string;
  name: string;
  reason: 'frequency_out_of_horizon' | 'no_warehouse' | 'missing_geo' | 'fleet_shortfall' | 'capacity_shortfall';
}

/** Simulation output (brief §18). Every metric is derived from the twin + scenario. */
export interface SimulationResult {
  simulationVersion: string;
  inputHash: string;

  totalDeliveries: number;
  routesRequired: number;
  tripsRequired: number;
  distanceKm: number;
  durationHours: number;

  fleetRequired: number;
  fleetAvailable: number;
  vehicleUtilization: number; // 0..1

  serviceLevel: number; // 0..1
  facilitiesTotal: number;
  facilitiesServed: number;
  facilitiesAtRisk: FacilityRisk[];

  cost: number;
  costBreakdown: CostBreakdown;
  costDerived: DerivedCostMetrics;

  /** Per-facility cost-to-serve for the cost heat layer (§22). */
  facilityCostToServe: Record<string, number>;

  /** Effective policy after applying scenario overrides on the baseline. */
  effectivePolicy: PolicySet;

  warnings: string[];
}

/** Delta between a scenario result and a baseline result (brief §23, §24). */
export interface ResultDelta {
  costAbs: number;
  costPct?: number; // undefined when baseline cost is 0/unavailable (§23)
  tripsAbs: number;
  tripsPct?: number;
  distanceAbs: number;
  distancePct?: number;
  fleetAbs: number;
  serviceLevelAbsPp: number; // percentage points
  facilitiesAtRiskAbs: number;
}
