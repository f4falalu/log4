/**
 * Builds a complete integrated delivery plan for one cycle, plus the scorecard
 * measuring it against the fragmented counterfactual.
 *
 * Deterministic: identical inputs produce an identical `inputHash`, using the
 * same canonical-JSON + FNV-1a contract as the simulation engine.
 */

import { hashInput } from '../hash';
import { consolidateDemand } from './consolidate';
import {
  computeFragmentedBaseline,
  computeScenarioTotals,
  DEFAULT_ROUTE_COST_MODEL,
  type GeoContext,
  type RouteCostModel,
} from './counterfactual';
import { computeIntegrationScorecard } from './metrics';
import { mergeConsolidationPolicy } from './policy';
import type {
  ConsolidationContext,
  ConsolidationPolicy,
  DeliveryRequirement,
  IntegratedPlan,
  IntegrationScorecard,
} from './types';

export const ILMD_ENGINE_VERSION = 'ilmd-v1';

export interface BuildPlanInput {
  requirements: DeliveryRequirement[];
  ctx: ConsolidationContext;
  geo: GeoContext;
  policy?: Partial<ConsolidationPolicy>;
  costModel?: RouteCostModel;
  fleetSlotCapacity?: number;
}

export interface BuildPlanOutput {
  plan: IntegratedPlan;
  scorecard: IntegrationScorecard;
}

export function buildIntegratedPlan(input: BuildPlanInput): BuildPlanOutput {
  const policy = mergeConsolidationPolicy(input.policy);
  const costModel = input.costModel ?? DEFAULT_ROUTE_COST_MODEL;
  const warnings: string[] = [];

  const { stops, exceptions } = consolidateDemand(input.requirements, policy, input.ctx);

  const integrated = computeScenarioTotals(stops, input.geo, costModel);
  const fragmented = computeFragmentedBaseline(
    input.requirements,
    input.ctx,
    input.geo,
    costModel,
    policy,
  );

  const facilitiesTotal = new Set(input.requirements.map((r) => r.facilityId)).size;

  const missingGeo = new Set(
    stops
      .filter((s) => !input.geo.facilityLocations[s.facilityId])
      .map((s) => s.facilityId),
  );
  if (missingGeo.size > 0) {
    warnings.push(
      `${missingGeo.size} facilit${missingGeo.size === 1 ? 'y has' : 'ies have'} no coordinates; ` +
        'they are excluded from distance and cost figures.',
    );
  }

  const unresolvedPrograms = input.requirements.filter((r) => !r.programId).length;
  if (unresolvedPrograms > 0) {
    warnings.push(
      `${unresolvedPrograms} requirement(s) have no program_id; program composition will be incomplete.`,
    );
  }

  const scorecard = computeIntegrationScorecard({
    stops,
    exceptions,
    fragmented,
    integrated,
    facilitiesTotal,
    fleetSlotCapacity: input.fleetSlotCapacity,
  });

  // Hash the inputs that determine the outcome, not the outcome itself.
  const inputHash = hashInput({
    version: ILMD_ENGINE_VERSION,
    cycleId: input.ctx.cycleId,
    cutoffAt: input.ctx.cutoffAt ?? null,
    policy,
    costModel,
    requirements: [...input.requirements]
      .map((r) => ({
        id: r.id,
        facilityId: r.facilityId,
        programId: r.programId,
        packages: r.packages,
        weightKg: r.weightKg,
        volumeM3: r.volumeM3,
        slotDemand: r.slotDemand,
        requiresColdChain: r.requiresColdChain,
        submittedAt: r.submittedAt ?? null,
        stockAvailable: r.stockAvailable ?? null,
        isEmergency: r.isEmergency ?? null,
        cycleId: r.cycleId,
      }))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
  });

  return {
    plan: {
      cycleId: input.ctx.cycleId,
      engineVersion: ILMD_ENGINE_VERSION,
      inputHash,
      stops,
      exceptions,
      policy,
      warnings,
    },
    scorecard,
  };
}
