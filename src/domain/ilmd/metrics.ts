/**
 * The iLMD Integration Scorecard.
 *
 * Percentages are only emitted when the baseline supports them: a reduction
 * against a zero baseline is null, never 0% or Infinity. This matches the
 * convention in src/lib/simFormat.ts, which renders a dash rather than a bogus
 * percentage when a baseline is missing.
 */

import type {
  ConsolidatedStop,
  IntegrationException,
  IntegrationScorecard,
  ScenarioTotals,
} from './types';

/** Percentage reduction from `before` to `after`; null when undefined. */
function reductionPct(before: number, after: number): number | null {
  if (!Number.isFinite(before) || before <= 0) return null;
  return round(((before - after) / before) * 100, 1);
}

function safeDiv(numerator: number, denominator: number): number {
  if (!Number.isFinite(denominator) || denominator === 0) return 0;
  return numerator / denominator;
}

function round(value: number, dp: number): number {
  const factor = 10 ** dp;
  return Math.round(value * factor) / factor;
}

export interface ScorecardInput {
  stops: ConsolidatedStop[];
  exceptions: IntegrationException[];
  fragmented: ScenarioTotals;
  integrated: ScenarioTotals;
  /** Distinct facilities with demand this cycle. */
  facilitiesTotal: number;
  /** Total slots available across the assigned fleet, for utilization. */
  fleetSlotCapacity?: number;
}

export function computeIntegrationScorecard(input: ScorecardInput): IntegrationScorecard {
  const { stops, exceptions, fragmented, integrated, facilitiesTotal } = input;

  // A facility is "combined" when all of its demand landed in a single visit.
  const visitsByFacility = new Map<string, number>();
  for (const stop of stops) {
    visitsByFacility.set(stop.facilityId, (visitsByFacility.get(stop.facilityId) ?? 0) + 1);
  }
  // A facility with an exception receives a further, separate trip.
  for (const exception of exceptions) {
    visitsByFacility.set(
      exception.facilityId,
      (visitsByFacility.get(exception.facilityId) ?? 0) + 1,
    );
  }

  const facilitiesServed = visitsByFacility.size;
  const singleVisitFacilities = [...visitsByFacility.values()].filter((n) => n === 1).length;
  const totalVisits = [...visitsByFacility.values()].reduce((a, b) => a + b, 0);

  const multiProgramStops = stops.filter((s) => s.isMultiProgram).length;

  const totalSlots = stops.reduce((sum, s) => sum + s.slotDemand, 0);

  const scorecard: IntegrationScorecard = {
    integration: {
      combinedDeliveryRate: round(safeDiv(singleVisitFacilities, facilitiesServed) * 100, 1),
      multiProgramStopRate: round(safeDiv(multiProgramStops, stops.length) * 100, 1),
      // How much of the fragmented program-trip count was absorbed into shared stops.
      loadConsolidation: round(
        safeDiv(fragmented.programTrips - integrated.facilityVisits, fragmented.programTrips) * 100,
        1,
      ),
      routeConsolidation: round(
        safeDiv(fragmented.vehicleTrips - integrated.vehicleTrips, fragmented.vehicleTrips) * 100,
        1,
      ),
    },
    efficiency: {
      // The headline metric. Target 1.0.
      tripsPerFacilityPerCycle: round(safeDiv(totalVisits, facilitiesServed), 2),
      distancePerFacilityKm: round(safeDiv(integrated.distanceKm, facilitiesServed), 2),
      driverHoursPerFacility: round(safeDiv(integrated.driverHours, facilitiesServed), 2),
      costPerFacility: round(safeDiv(integrated.cost, facilitiesServed), 2),
      vehicleUtilization: input.fleetSlotCapacity
        ? round(safeDiv(totalSlots, input.fleetSlotCapacity) * 100, 1)
        : 0,
    },
    fragmented,
    integrated,
    reduction: {
      tripsPct: reductionPct(fragmented.vehicleTrips, integrated.vehicleTrips),
      distancePct: reductionPct(fragmented.distanceKm, integrated.distanceKm),
      costPct: reductionPct(fragmented.cost, integrated.cost),
      driverHoursPct: reductionPct(fragmented.driverHours, integrated.driverHours),
    },
    facilitiesTotal,
    exceptionsByReason: {},
  };

  for (const exception of exceptions) {
    scorecard.exceptionsByReason[exception.reason] =
      (scorecard.exceptionsByReason[exception.reason] ?? 0) + 1;
  }

  return scorecard;
}
