/**
 * The consolidation engine.
 *
 * Turns per-program demand into per-facility stops:
 *
 *   Facility A: EM 4 boxes + FP 2 boxes + Malaria 3 boxes
 *     -> 1 consolidated stop, 3 programs, 9 packages
 *
 * Deterministic and pure: no randomness, no Date.now(), no I/O. The current
 * instant is never read -- lateness is judged from the requirement's own
 * submittedAt against the cycle cutoff, so replaying a plan yields the same
 * answer forever.
 *
 * Every requirement that cannot be merged produces a typed exception with a
 * recommended action, so the system explains integration failure rather than
 * only reporting a percentage.
 */

import type {
  ConsolidatedStop,
  ConsolidationContext,
  ConsolidationPolicy,
  ConsolidationResult,
  DeliveryRequirement,
  IntegrationException,
  IntegrationExceptionReason,
} from './types';

/** Recommended action shown to ops for each exception reason. */
const RECOMMENDED_ACTIONS: Record<IntegrationExceptionReason, string> = {
  late_requisition:
    'Move to the next consolidated cycle, or re-optimise the route before dispatch.',
  insufficient_stock:
    'Confirm warehouse resupply, then reschedule into the next cycle.',
  incompatible_storage:
    'Ship on a separate stop with matching storage, or transfer to a compatible vehicle.',
  vehicle_capacity:
    'Split across an additional vehicle, or defer the lowest-priority program.',
  cold_chain:
    'Assign to a cold-chain vehicle; do not merge with ambient demand.',
  different_cycle:
    'Align the program delivery calendar with the facility cycle.',
  route_duration:
    'Split the route, or move this facility to an adjacent cycle.',
  emergency_order:
    'Dispatch immediately as a standalone trip; do not wait for the cycle.',
  facility_inaccessible:
    'Confirm access with the facility, then reschedule.',
  program_policy:
    'Review the program policy that blocks consolidation for this facility.',
};

interface Rejection {
  reason: IntegrationExceptionReason;
  detail: string;
}

/**
 * Evaluate a single requirement against the policy.
 * Returns null when the requirement is eligible to be merged.
 */
function screen(
  requirement: DeliveryRequirement,
  policy: ConsolidationPolicy,
  ctx: ConsolidationContext,
): Rejection | null {
  if (requirement.cycleId !== ctx.cycleId) {
    return {
      reason: 'different_cycle',
      detail: `Belongs to cycle ${requirement.cycleId}, not ${ctx.cycleId}.`,
    };
  }

  if (policy.separateEmergencyOrders && requirement.isEmergency) {
    return {
      reason: 'emergency_order',
      detail: 'Flagged as an emergency order, which ships without waiting for the cycle.',
    };
  }

  if (policy.enforceCutoff && ctx.cutoffAt && requirement.submittedAt) {
    const submitted = Date.parse(requirement.submittedAt);
    const cutoff = Date.parse(ctx.cutoffAt);
    if (Number.isFinite(submitted) && Number.isFinite(cutoff) && submitted > cutoff) {
      const hoursLate = Math.round((submitted - cutoff) / 3_600_000);
      return {
        reason: 'late_requisition',
        detail: `Submitted ${hoursLate}h after the consolidation cutoff.`,
      };
    }
  }

  if (policy.requireStockAvailability && requirement.stockAvailable === false) {
    return {
      reason: 'insufficient_stock',
      detail: 'Warehouse cannot fulfil this line in the current cycle.',
    };
  }

  return null;
}

/** Stops are keyed by facility, and by storage class when cold chain is segregated. */
function groupKey(
  requirement: DeliveryRequirement,
  policy: ConsolidationPolicy,
): string {
  if (!policy.enabled) {
    // Fragmented: one stop per (facility, program) -- the pre-iLMD world.
    return `${requirement.facilityId}::${requirement.programId ?? requirement.id}`;
  }
  if (policy.segregateColdChain && requirement.requiresColdChain) {
    return `${requirement.facilityId}::cold`;
  }
  return requirement.facilityId;
}

function emptyStop(facilityId: string): ConsolidatedStop {
  return {
    facilityId,
    programIds: [],
    requirementIds: [],
    packages: 0,
    weightKg: 0,
    volumeM3: 0,
    slotDemand: 0,
    requiresColdChain: false,
    isMultiProgram: false,
  };
}

function accumulate(stop: ConsolidatedStop, requirement: DeliveryRequirement): void {
  stop.requirementIds.push(requirement.id);
  if (requirement.programId && !stop.programIds.includes(requirement.programId)) {
    stop.programIds.push(requirement.programId);
  }
  stop.packages += requirement.packages;
  stop.weightKg += requirement.weightKg;
  stop.volumeM3 += requirement.volumeM3;
  stop.slotDemand += requirement.slotDemand;
  stop.requiresColdChain = stop.requiresColdChain || requirement.requiresColdChain;
}

/**
 * Would adding this requirement exceed a hard ceiling on the stop?
 * Checked before accumulating so the stop is never left over capacity.
 */
function exceedsCeiling(
  stop: ConsolidatedStop,
  requirement: DeliveryRequirement,
  policy: ConsolidationPolicy,
): Rejection | null {
  const addsNewProgram =
    !!requirement.programId && !stop.programIds.includes(requirement.programId);

  if (
    policy.maxProgramsPerStop > 0 &&
    addsNewProgram &&
    stop.programIds.length >= policy.maxProgramsPerStop
  ) {
    return {
      reason: 'program_policy',
      detail: `Stop already carries the maximum of ${policy.maxProgramsPerStop} programs.`,
    };
  }

  if (
    policy.maxSlotDemandPerStop > 0 &&
    stop.slotDemand + requirement.slotDemand > policy.maxSlotDemandPerStop
  ) {
    return {
      reason: 'vehicle_capacity',
      detail:
        `Adding this line would take the stop to ` +
        `${round(stop.slotDemand + requirement.slotDemand, 2)} slots, ` +
        `over the ${policy.maxSlotDemandPerStop}-slot ceiling.`,
    };
  }

  return null;
}

function round(value: number, dp: number): number {
  const factor = 10 ** dp;
  return Math.round(value * factor) / factor;
}

function toException(
  facilityId: string,
  requirement: DeliveryRequirement,
  rejection: Rejection,
): IntegrationException {
  return {
    facilityId,
    requirementIds: [requirement.id],
    programIds: requirement.programId ? [requirement.programId] : [],
    reason: rejection.reason,
    detail: rejection.detail,
    recommendedAction: RECOMMENDED_ACTIONS[rejection.reason],
  };
}

/**
 * Consolidate facility demand before routing.
 *
 * Input order does not affect the output: requirements are sorted by a stable
 * key first, so the same set always produces the same stops in the same order.
 */
export function consolidateDemand(
  requirements: DeliveryRequirement[],
  policy: ConsolidationPolicy,
  ctx: ConsolidationContext,
): ConsolidationResult {
  const sorted = [...requirements].sort((a, b) => {
    if (a.facilityId !== b.facilityId) return a.facilityId < b.facilityId ? -1 : 1;
    const ap = a.programId ?? '';
    const bp = b.programId ?? '';
    if (ap !== bp) return ap < bp ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  const stopsByKey = new Map<string, ConsolidatedStop>();
  const exceptions: IntegrationException[] = [];
  const consolidatedRequirementIds: string[] = [];

  for (const requirement of sorted) {
    const rejection = screen(requirement, policy, ctx);
    if (rejection) {
      exceptions.push(toException(requirement.facilityId, requirement, rejection));
      continue;
    }

    const key = groupKey(requirement, policy);
    let stop = stopsByKey.get(key);
    if (!stop) {
      stop = emptyStop(requirement.facilityId);
      stopsByKey.set(key, stop);
    } else {
      // Ceilings only bite once a stop already holds something.
      const ceiling = exceedsCeiling(stop, requirement, policy);
      if (ceiling) {
        exceptions.push(toException(requirement.facilityId, requirement, ceiling));
        continue;
      }
    }

    accumulate(stop, requirement);
    consolidatedRequirementIds.push(requirement.id);
  }

  const stops = [...stopsByKey.values()].map((stop) => ({
    ...stop,
    weightKg: round(stop.weightKg, 3),
    volumeM3: round(stop.volumeM3, 4),
    slotDemand: round(stop.slotDemand, 4),
    isMultiProgram: stop.programIds.length > 1,
  }));

  return { stops, exceptions, consolidatedRequirementIds };
}
