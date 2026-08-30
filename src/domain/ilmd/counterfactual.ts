/**
 * Fragmented vs integrated comparison.
 *
 * The "before" figures come from running the SAME planner with consolidation
 * disabled, not from history. Two reasons:
 *
 *  1. The baseline must exist even in a workspace that has always run
 *     integrated, which historical actuals cannot provide.
 *  2. It must be like-for-like, so the delta is attributable to consolidation
 *     alone rather than to a different period's weather, stock or fleet.
 *
 * This mirrors how the simulation workspace already computes its baseline by
 * re-running runSimulation with empty assumptions and policy overrides.
 * Historical actuals remain available separately via route_history.
 */

import { haversineKm, travelHours, SERVICE_TIME_HOURS, type LatLng } from '../geo';
import { consolidateDemand } from './consolidate';
import { FRAGMENTED_POLICY } from './policy';
import type {
  ConsolidatedStop,
  ConsolidationContext,
  ConsolidationPolicy,
  DeliveryRequirement,
  ScenarioTotals,
} from './types';

export interface RouteCostModel {
  /** Slots a single vehicle can carry; bounds trips per cycle. */
  vehicleSlots: number;
  /** Cost per kilometre travelled. */
  costPerKm: number;
  /** Cost per driver hour. */
  costPerHour: number;
  /** Fixed cost incurred per vehicle trip. */
  costPerTrip: number;
}

export const DEFAULT_ROUTE_COST_MODEL: RouteCostModel = {
  vehicleSlots: 12,
  costPerKm: 250,
  costPerHour: 1500,
  costPerTrip: 5000,
};

export interface GeoContext {
  depot: LatLng;
  facilityLocations: Record<string, LatLng>;
}

/**
 * Distance for a set of stops, as an out-and-back nearest-neighbour tour from
 * the depot. This is deliberately the same approximation used on both sides of
 * the comparison, so the ratio between them is meaningful even though the
 * absolute figure is not a routed distance. Precise routing belongs to the
 * optimisation engine, downstream of consolidation.
 */
function tourDistanceKm(stops: ConsolidatedStop[], geo: GeoContext): number {
  const points = stops
    .map((stop) => geo.facilityLocations[stop.facilityId])
    .filter((p): p is LatLng => !!p && Number.isFinite(p.lat) && Number.isFinite(p.lng));

  if (points.length === 0) return 0;

  const remaining = [...points];
  let current = geo.depot;
  let total = 0;

  while (remaining.length > 0) {
    let bestIndex = 0;
    let bestDistance = Infinity;
    for (let i = 0; i < remaining.length; i++) {
      const d = haversineKm(current, remaining[i]);
      if (d < bestDistance) {
        bestDistance = d;
        bestIndex = i;
      }
    }
    total += bestDistance;
    current = remaining[bestIndex];
    remaining.splice(bestIndex, 1);
  }

  // Return leg to the depot.
  total += haversineKm(current, geo.depot);
  return total;
}

/**
 * Totals for one scenario. `programTrips` counts program-level delivery jobs,
 * which is what collapses under integration; `facilityVisits` counts stops.
 */
export function computeScenarioTotals(
  stops: ConsolidatedStop[],
  geo: GeoContext,
  costModel: RouteCostModel,
): ScenarioTotals {
  const distanceKm = tourDistanceKm(stops, geo);

  const programTrips = stops.reduce(
    (sum, stop) => sum + Math.max(stop.programIds.length, 1),
    0,
  );

  const totalSlots = stops.reduce((sum, stop) => sum + stop.slotDemand, 0);
  const vehicleTrips =
    costModel.vehicleSlots > 0 && totalSlots > 0
      ? Math.ceil(totalSlots / costModel.vehicleSlots)
      : stops.length > 0
        ? 1
        : 0;

  const driverHours = travelHours(distanceKm) + stops.length * SERVICE_TIME_HOURS;

  const cost =
    distanceKm * costModel.costPerKm +
    driverHours * costModel.costPerHour +
    vehicleTrips * costModel.costPerTrip;

  return {
    programTrips,
    facilityVisits: stops.length,
    vehicleTrips,
    distanceKm: round(distanceKm, 2),
    driverHours: round(driverHours, 2),
    cost: round(cost, 2),
  };
}

/**
 * The fragmented baseline: same requirements, same constraints, consolidation
 * off. Each (facility, program) becomes its own stop and its own trip.
 */
export function computeFragmentedBaseline(
  requirements: DeliveryRequirement[],
  ctx: ConsolidationContext,
  geo: GeoContext,
  costModel: RouteCostModel = DEFAULT_ROUTE_COST_MODEL,
  basePolicy?: ConsolidationPolicy,
): ScenarioTotals {
  const policy: ConsolidationPolicy = {
    ...(basePolicy ?? FRAGMENTED_POLICY),
    enabled: false,
  };
  const { stops } = consolidateDemand(requirements, policy, ctx);
  return computeScenarioTotals(stops, geo, costModel);
}

function round(value: number, dp: number): number {
  const factor = 10 ** dp;
  return Math.round(value * factor) / factor;
}
