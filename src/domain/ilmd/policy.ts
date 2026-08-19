/**
 * Consolidation policy defaults and merging.
 *
 * Mirrors the DEFAULT_POLICY_SET / mergePolicy pattern already used for the
 * simulation PolicySet, so both engines resolve configuration the same way.
 */

import type { ConsolidationPolicy } from './types';

/**
 * Defaults describe a well-run iLMD cycle: consolidate aggressively, but never
 * merge across a genuine physical constraint.
 *
 * Cold chain is segregated by default because cold-chain vehicles are
 * separately provisioned -- merging those stops would report an integration
 * that cannot physically happen.
 */
export const DEFAULT_CONSOLIDATION_POLICY: ConsolidationPolicy = {
  enabled: true,
  enforceCutoff: true,
  segregateColdChain: true,
  requireStockAvailability: true,
  separateEmergencyOrders: true,
  maxProgramsPerStop: 0,
  maxSlotDemandPerStop: 0,
};

/**
 * The fragmented counterfactual: consolidation off, every other rule held
 * constant so the comparison is like-for-like and attributable solely to
 * consolidation.
 */
export const FRAGMENTED_POLICY: ConsolidationPolicy = {
  ...DEFAULT_CONSOLIDATION_POLICY,
  enabled: false,
};

/** Overlay partial overrides onto the defaults. Undefined values are ignored. */
export function mergeConsolidationPolicy(
  overrides?: Partial<ConsolidationPolicy> | null,
): ConsolidationPolicy {
  if (!overrides) return { ...DEFAULT_CONSOLIDATION_POLICY };

  const merged = { ...DEFAULT_CONSOLIDATION_POLICY };
  for (const key of Object.keys(DEFAULT_CONSOLIDATION_POLICY) as (keyof ConsolidationPolicy)[]) {
    const value = overrides[key];
    if (value !== undefined && value !== null) {
      // Each key is independently typed; the cast keeps the loop generic.
      (merged as Record<string, unknown>)[key] = value;
    }
  }
  return merged;
}
