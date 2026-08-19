/**
 * Deterministic Simulation Engine — V1 (brief §18, §19).
 *
 * Framework-free and independently testable (no React, no Supabase). Given a
 * Digital Twin + a Scenario it deterministically computes the operational and
 * cost consequences of the scenario's policy/assumptions over a horizon.
 *
 * DETERMINISM CONTRACT (§19): the same twin fingerprint + assumptions + policy
 * + cost model + simulation version always yields the same result and the same
 * `inputHash`. All ordering is id-stable; no randomness, no Date.now, no I/O.
 *
 * V1 routing is a transparent, documented approximation — facilities are
 * assigned to their nearest available warehouse and batched into routes bounded
 * by route-duration and vehicle capacity, then scaled across delivery cycles in
 * the horizon. Precise vehicle routing is deliberately deferred to the future
 * Optimization Engine (§29); this engine answers "what happens under this
 * policy", not "what is the optimal policy".
 */

import { SERVICE_TIME_HOURS, haversineKm, nearestNeighbourPath, isFiniteLatLng } from '../geo';
import { costEngine } from '../cost/CostEngine';
import type { CostModel } from '../cost/types';
import { hashInput } from '../hash';
import {
  DEFAULT_DEMAND_PROVIDER,
  DEFAULT_TRAVEL_MODEL,
  type DemandProvider,
  type TravelModel,
} from './providers';
import type { PolicySet, SupplyChainTwin, TwinFacility, TwinWarehouse } from '../twin/types';
import { DEFAULT_POLICY_SET } from '../twin/types';
import { mergePolicy } from '../scenario/operations';
import type {
  Assumption,
  FacilityRisk,
  ResultDelta,
  Scenario,
  SimulationResult,
} from './types';

export const SIMULATION_VERSION = 'v1';

const HARD_STOP_CAP = 30; // safety cap on stops per route

export interface RunOptions {
  demandProvider?: DemandProvider;
  travelModel?: TravelModel;
}

// ---------------------------------------------------------------------------
// Assumption resolution helpers
// ---------------------------------------------------------------------------

function findAssumption(
  assumptions: Assumption[],
  key: string,
  scope?: string,
  scopeId?: string,
): Assumption | undefined {
  return assumptions.find(
    (a) =>
      a.key === key &&
      (scope === undefined || a.scope === scope) &&
      (scopeId === undefined || a.scopeId === scopeId),
  );
}

function numAssumption(
  assumptions: Assumption[],
  key: string,
  scope?: string,
  scopeId?: string,
): number | undefined {
  const a = findAssumption(assumptions, key, scope, scopeId);
  return a && Number.isFinite(a.value) ? (a.value as number) : undefined;
}

/** Maps assumption keys onto cost-model fields so cost levers are transparent. */
const COST_ASSUMPTION_MAP: Record<string, keyof CostModel> = {
  fuel_price: 'fuelPricePerLiter',
  fuel_consumption_l_per_km: 'fuelConsumptionLPerKm',
  maintenance_cost_per_km: 'maintenanceCostPerKm',
  driver_cost_per_hour: 'driverCostPerHour',
  handling_cost_per_stop: 'handlingCostPerStop',
  fleet_fixed_cost: 'fleetFixedCostPerVehicle',
  threepl_route_rate: 'routeRate',
  threepl_rate_per_km: 'ratePerKm',
  threepl_rate_per_stop: 'ratePerStop',
  threepl_availability_fee: 'availabilityFee',
  contingency_rate: 'contingencyRate',
};

function resolveEffectiveCostModel(twin: SupplyChainTwin, scenario: Scenario): CostModel {
  const model: CostModel = { ...scenario.costModel };
  // Defaults from workspace system_settings (only fill, never overwrite)
  if (model.fuelPricePerLiter === undefined) model.fuelPricePerLiter = twin.costParameters.fuelPricePerLiter;
  if (model.currency === undefined) model.currency = twin.costParameters.currency;
  // Workspace-scoped assumptions override the model (the visible cost levers)
  for (const [key, field] of Object.entries(COST_ASSUMPTION_MAP)) {
    const v = numAssumption(scenario.assumptions, key, 'workspace');
    if (v !== undefined) (model as Record<string, unknown>)[field] = v;
  }
  return model;
}

function resolveEffectivePolicy(twin: SupplyChainTwin, scenario: Scenario): PolicySet {
  const base = { ...DEFAULT_POLICY_SET, ...twin.policies };
  return mergePolicy(base, scenario.policyOverrides);
}

function horizonDays(scenario: Scenario): number {
  if (scenario.horizonStart && scenario.horizonEnd) {
    const start = Date.parse(scenario.horizonStart);
    const end = Date.parse(scenario.horizonEnd);
    if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
      return Math.max(1, Math.round((end - start) / 86_400_000));
    }
  }
  return 30; // default 30-day horizon
}

function facilityFrequencyDays(
  facility: TwinFacility,
  assumptions: Assumption[],
  policy: PolicySet,
): number {
  const byType = numAssumption(assumptions, 'delivery_frequency_days', 'facility_type', facility.type);
  if (byType !== undefined && byType > 0) return byType;
  const workspace = numAssumption(assumptions, 'delivery_frequency_days', 'workspace');
  if (workspace !== undefined && workspace > 0) return workspace;
  return policy.deliveryFrequencyDays;
}

function demandMultiplier(facility: TwinFacility, assumptions: Assumption[]): number {
  const workspace = numAssumption(assumptions, 'demand_multiplier', 'workspace') ?? 1;
  const byType = numAssumption(assumptions, 'demand_multiplier', 'facility_type', facility.type) ?? 1;
  return workspace * byType;
}

/** Resolve the number of vehicles available under the scenario. */
function resolveAvailableFleet(twin: SupplyChainTwin, assumptions: Assumption[]): number {
  const baseAvailable = twin.vehicles.filter((v) => v.available).length;
  const a = findAssumption(assumptions, 'fleet_availability', 'workspace');
  if (a && Number.isFinite(a.value)) {
    const unit = (a.unit || '').toLowerCase();
    if (unit.includes('%') || unit.includes('percent') || unit.includes('fraction')) {
      const frac = unit.includes('%') || unit.includes('percent') ? (a.value as number) / 100 : (a.value as number);
      return Math.max(0, Math.round(baseAvailable * frac));
    }
    return Math.max(0, Math.round(a.value as number)); // absolute count
  }
  return baseAvailable;
}

function warehouseDisabled(warehouseId: string, assumptions: Assumption[]): boolean {
  const a = findAssumption(assumptions, 'warehouse_available', 'warehouse', warehouseId);
  return !!a && a.value === 0;
}

function round(n: number, dp = 2): number {
  const f = 10 ** dp;
  return Math.round((n + Number.EPSILON) * f) / f;
}

function nearestWarehouse(facility: TwinFacility, warehouses: TwinWarehouse[], travel: TravelModel): TwinWarehouse | undefined {
  let best: TwinWarehouse | undefined;
  let bestDist = Infinity;
  for (const w of warehouses) {
    const d = travel.distanceKm(facility, w);
    if (d < bestDist || (d === bestDist && (best === undefined || w.id < best.id))) {
      bestDist = d;
      best = w;
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------

export function runSimulation(
  twin: SupplyChainTwin,
  scenario: Scenario,
  options: RunOptions = {},
): SimulationResult {
  const demandProvider = options.demandProvider ?? DEFAULT_DEMAND_PROVIDER;
  const travel = options.travelModel ?? DEFAULT_TRAVEL_MODEL;

  const policy = resolveEffectivePolicy(twin, scenario);
  const costModel = resolveEffectiveCostModel(twin, scenario);
  const days = horizonDays(scenario);
  const warnings: string[] = [];
  const risks: FacilityRisk[] = [];

  const facilitiesTotal = twin.facilities.length;

  const availableWarehouses = twin.warehouses.filter(
    (w) => w.available && !warehouseDisabled(w.id, scenario.assumptions) && isFiniteLatLng(w),
  );

  if (facilitiesTotal === 0) warnings.push('No facilities in this workspace.');
  if (availableWarehouses.length === 0) warnings.push('No available warehouse with a location — nothing can be served.');

  // --- Assign facilities to nearest available warehouse; collect risks ---
  const perWarehouse = new Map<string, TwinFacility[]>();
  const cyclesByFacility = new Map<string, number>();
  let totalDeliveries = 0;
  const servedFacilityIds: string[] = [];

  for (const f of twin.facilities) {
    if (!isFiniteLatLng(f)) {
      risks.push({ facilityId: f.id, name: f.name, reason: 'missing_geo' });
      continue;
    }
    const w = availableWarehouses.length > 0 ? nearestWarehouse(f, availableWarehouses, travel) : undefined;
    if (!w) {
      risks.push({ facilityId: f.id, name: f.name, reason: 'no_warehouse' });
      continue;
    }
    const freq = facilityFrequencyDays(f, scenario.assumptions, policy);
    const cycles = Math.floor(days / freq);
    if (cycles < 1) {
      risks.push({ facilityId: f.id, name: f.name, reason: 'frequency_out_of_horizon' });
      continue;
    }
    cyclesByFacility.set(f.id, cycles);
    totalDeliveries += cycles;
    servedFacilityIds.push(f.id);
    const list = perWarehouse.get(w.id) ?? [];
    list.push(f);
    perWarehouse.set(w.id, list);
  }

  const facilitiesServed = servedFacilityIds.length;

  // --- Representative vehicle capacity (for stop batching) ---
  const capacities = twin.vehicles.filter((v) => v.available && Number.isFinite(v.capacityUnits)).map((v) => v.capacityUnits as number);
  const avgVehicleCapacity = capacities.length > 0 ? capacities.reduce((a, b) => a + b, 0) / capacities.length : undefined;

  // --- Per-warehouse single-cycle route plan, scaled across cycles ---
  let routesRequired = 0;
  let distanceKm = 0;
  let durationHours = 0;
  const facilityCostWeight = new Map<string, number>(); // cycles-weighted share for cost distribution

  // stable warehouse iteration
  const warehouseIds = Array.from(perWarehouse.keys()).sort();
  for (const wId of warehouseIds) {
    const warehouse = availableWarehouses.find((w) => w.id === wId)!;
    const fac = perWarehouse.get(wId)!.slice().sort((a, b) => (a.id < b.id ? -1 : 1));

    // nearest-neighbour order from the warehouse
    const { ordered, distanceKm: chainKm } = nearestNeighbourPath(warehouse, fac);
    const avgInterStopKm = fac.length > 0 ? chainKm / fac.length : 0;
    const avgTravelHoursPerStop = travel.durationHours(avgInterStopKm);

    // stops per route bounded by route duration and (optionally) vehicle capacity
    const durationStops = Math.max(
      1,
      Math.floor(policy.maxRouteDurationHours / (SERVICE_TIME_HOURS + avgTravelHoursPerStop || SERVICE_TIME_HOURS)),
    );
    let capacityStops = HARD_STOP_CAP;
    if (avgVehicleCapacity !== undefined) {
      // average demand per stop across this warehouse's served facilities
      const totalUnits = ordered.reduce(
        (sum, f) => sum + demandProvider.getDemand(f, { demandMultiplier: demandMultiplier(f, scenario.assumptions) }).unitsPerCycle,
        0,
      );
      const avgDemandPerStop = ordered.length > 0 ? totalUnits / ordered.length : 1;
      capacityStops = Math.max(1, Math.floor((avgVehicleCapacity * policy.maxVehicleUtilization) / (avgDemandPerStop || 1)));
    }
    const maxStops = Math.max(1, Math.min(durationStops, capacityStops, HARD_STOP_CAP));

    const routesPerCycle = Math.ceil(ordered.length / maxStops);
    let distancePerCycle = 0;
    let durationPerCycle = 0;
    for (let i = 0; i < ordered.length; i += maxStops) {
      const chunk = ordered.slice(i, i + maxStops);
      const { ordered: chunkOrdered, distanceKm: legKm } = nearestNeighbourPath(warehouse, chunk);
      const last = chunkOrdered[chunkOrdered.length - 1];
      const returnKm = last ? haversineKm(last, warehouse) : 0;
      const routeKm = legKm + returnKm;
      distancePerCycle += routeKm;
      durationPerCycle += travel.durationHours(routeKm) + chunk.length * SERVICE_TIME_HOURS;
    }

    // average cycles across this warehouse's facilities scales the single-cycle plan
    const sumCycles = fac.reduce((s, f) => s + (cyclesByFacility.get(f.id) ?? 0), 0);
    const avgCycles = fac.length > 0 ? sumCycles / fac.length : 0;

    routesRequired += routesPerCycle * avgCycles;
    distanceKm += distancePerCycle * avgCycles;
    durationHours += durationPerCycle * avgCycles;

    // cost weight per facility = its cycle count (more deliveries → more cost)
    for (const f of fac) facilityCostWeight.set(f.id, cyclesByFacility.get(f.id) ?? 0);
  }

  routesRequired = Math.round(routesRequired);
  const tripsRequired = routesRequired;
  const stops = totalDeliveries; // one stop-visit per delivery event
  distanceKm = round(distanceKm, 1);
  durationHours = round(durationHours, 1);

  // --- Fleet sizing ---
  const availableFleet = resolveAvailableFleet(twin, scenario.assumptions);
  const hasFleetData = twin.vehicles.length > 0;
  const workingDaysInHorizon = Math.max(1, days * (policy.workingDays / 7));
  const avgRouteDurationHours = routesRequired > 0 ? durationHours / routesRequired : policy.maxRouteDurationHours;
  const tripsPerVehiclePerDay = Math.max(1, Math.floor(policy.maxRouteDurationHours / Math.max(0.1, avgRouteDurationHours)));
  const tripCapacityPerVehicle = workingDaysInHorizon * tripsPerVehiclePerDay;
  const fleetRequired = tripCapacityPerVehicle > 0 ? Math.ceil(tripsRequired / tripCapacityPerVehicle) : tripsRequired;

  const fleetAdequacy = !hasFleetData ? 1 : availableFleet > 0 ? Math.min(1, availableFleet / Math.max(1, fleetRequired)) : 0;
  const vehicleUtilization = availableFleet > 0 ? round(Math.min(1, fleetRequired / availableFleet), 3) : hasFleetData ? 1 : 0;

  if (!hasFleetData) warnings.push('No fleet data — fleet adequacy and utilization cannot be assessed.');
  else if (availableFleet === 0) warnings.push('Zero vehicles available under this scenario — service level severely degraded.');
  else if (fleetRequired > availableFleet) warnings.push(`Fleet shortfall: ${fleetRequired} vehicles required vs ${availableFleet} available.`);

  // --- Fleet-shortfall risk on served facilities (deterministic selection) ---
  if (fleetAdequacy < 1 && facilitiesServed > 0) {
    const numShort = Math.round(facilitiesServed * (1 - fleetAdequacy));
    const sortedServed = servedFacilityIds.slice().sort();
    for (let i = 0; i < numShort && i < sortedServed.length; i++) {
      const fid = sortedServed[sortedServed.length - 1 - i];
      const f = twin.facilities.find((x) => x.id === fid)!;
      risks.push({ facilityId: fid, name: f.name, reason: 'fleet_shortfall' });
    }
  }

  // --- Service level (coverage × fleet adequacy × target) ---
  const coverage = facilitiesTotal > 0 ? facilitiesServed / facilitiesTotal : 0;
  const serviceLevel = round(Math.max(0, Math.min(1, policy.serviceLevelTarget * coverage * fleetAdequacy)), 4);

  // --- Cost ---
  const fleetUsed = availableFleet > 0 ? Math.min(fleetRequired, availableFleet) : fleetRequired;
  const costInput = {
    routes: routesRequired,
    trips: tripsRequired,
    stops,
    distanceKm,
    durationHours,
    deliveries: totalDeliveries,
    fleetUsed,
    facilities: facilitiesServed,
  };
  const cost = costEngine.compute(costInput, costModel);
  if (cost.breakdown.total === 0) {
    warnings.push('Total cost is 0 — no cost parameters supplied for this scenario. Configure a cost model.');
  }

  // --- Per-facility cost-to-serve (weighted by delivery cycles) ---
  const totalWeight = Array.from(facilityCostWeight.values()).reduce((a, b) => a + b, 0);
  const facilityCostToServe: Record<string, number> = {};
  if (totalWeight > 0) {
    for (const [fid, w] of facilityCostWeight) {
      facilityCostToServe[fid] = round((cost.breakdown.total * w) / totalWeight, 2);
    }
  }

  const inputHash = computeInputHash(twin, scenario, policy, costModel, days);

  return {
    simulationVersion: SIMULATION_VERSION,
    inputHash,
    totalDeliveries,
    routesRequired,
    tripsRequired,
    distanceKm,
    durationHours,
    fleetRequired,
    fleetAvailable: availableFleet,
    vehicleUtilization,
    serviceLevel,
    facilitiesTotal,
    facilitiesServed,
    facilitiesAtRisk: risks,
    cost: cost.breakdown.total,
    costBreakdown: cost.breakdown,
    costDerived: cost.derived,
    facilityCostToServe,
    effectivePolicy: policy,
    warnings,
  };
}

/** Deterministic hash of everything that affects the result (§19). */
function computeInputHash(
  twin: SupplyChainTwin,
  scenario: Scenario,
  policy: PolicySet,
  costModel: CostModel,
  days: number,
): string {
  const twinFingerprint = {
    facilities: twin.facilities
      .map((f) => ({ id: f.id, type: f.type, lat: f.lat, lng: f.lng, demand: f.demandPerCycle }))
      .sort((a, b) => (a.id < b.id ? -1 : 1)),
    warehouses: twin.warehouses
      .map((w) => ({ id: w.id, lat: w.lat, lng: w.lng, available: w.available }))
      .sort((a, b) => (a.id < b.id ? -1 : 1)),
    vehicles: twin.vehicles
      .map((v) => ({ id: v.id, cap: v.capacityUnits, available: v.available }))
      .sort((a, b) => (a.id < b.id ? -1 : 1)),
    costParameters: twin.costParameters,
  };
  const assumptions = scenario.assumptions
    .map((a) => ({ key: a.key, scope: a.scope, scopeId: a.scopeId ?? null, value: a.value ?? null, valueText: a.valueText ?? null }))
    .sort((a, b) => (`${a.key}:${a.scope}:${a.scopeId}` < `${b.key}:${b.scope}:${b.scopeId}` ? -1 : 1));

  return hashInput({
    version: SIMULATION_VERSION,
    baselineSource: scenario.baselineSource,
    baselineDate: scenario.baselineDate ?? null,
    days,
    policy,
    costModel,
    assumptions,
    twin: twinFingerprint,
  });
}

// ---------------------------------------------------------------------------
// Deltas (brief §23, §24)
// ---------------------------------------------------------------------------

function pctChange(scenarioVal: number, baselineVal: number): number | undefined {
  if (!Number.isFinite(baselineVal) || baselineVal === 0) return undefined; // never a % against an unavailable/zero baseline (§23)
  return round(((scenarioVal - baselineVal) / baselineVal) * 100, 1);
}

export function computeDelta(scenario: SimulationResult, baseline: SimulationResult): ResultDelta {
  return {
    costAbs: round(scenario.cost - baseline.cost, 2),
    costPct: pctChange(scenario.cost, baseline.cost),
    tripsAbs: scenario.tripsRequired - baseline.tripsRequired,
    tripsPct: pctChange(scenario.tripsRequired, baseline.tripsRequired),
    distanceAbs: round(scenario.distanceKm - baseline.distanceKm, 1),
    distancePct: pctChange(scenario.distanceKm, baseline.distanceKm),
    fleetAbs: scenario.fleetRequired - baseline.fleetRequired,
    serviceLevelAbsPp: round((scenario.serviceLevel - baseline.serviceLevel) * 100, 1),
    facilitiesAtRiskAbs: scenario.facilitiesAtRisk.length - baseline.facilitiesAtRisk.length,
  };
}
