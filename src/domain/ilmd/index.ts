/**
 * iLMD (Integrated Last-Mile Delivery) domain layer — public API barrel.
 *
 * Framework-free and deterministic, like the rest of src/domain: these engines
 * never import React or Supabase.
 */

export * from './types';
export {
  DEFAULT_CONSOLIDATION_POLICY,
  FRAGMENTED_POLICY,
  mergeConsolidationPolicy,
} from './policy';
export { consolidateDemand } from './consolidate';
export {
  computeFragmentedBaseline,
  computeScenarioTotals,
  DEFAULT_ROUTE_COST_MODEL,
  type GeoContext,
  type RouteCostModel,
} from './counterfactual';
export { computeIntegrationScorecard, type ScorecardInput } from './metrics';
export {
  buildIntegratedPlan,
  ILMD_ENGINE_VERSION,
  type BuildPlanInput,
  type BuildPlanOutput,
} from './buildIntegratedPlan';
