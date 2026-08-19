/**
 * Pure scenario operations (baseline inheritance, override merge, duplication).
 * Framework-free so they can be unit-tested and reused by the data layer.
 */

import type { PolicySet } from '../twin/types';
import type { Assumption, Scenario } from '../simulation/types';

/** Merge scenario policy overrides onto a baseline PolicySet (brief §14). */
export function mergePolicy(baseline: PolicySet, overrides: Partial<PolicySet>): PolicySet {
  const merged: PolicySet = { ...baseline };
  for (const key of Object.keys(overrides) as (keyof PolicySet)[]) {
    const v = overrides[key];
    if (v !== undefined && v !== null && Number.isFinite(v as number)) {
      merged[key] = v as number;
    }
  }
  return merged;
}

/** Which policy keys were explicitly overridden vs inherited from the baseline. */
export function policyProvenance(
  baseline: PolicySet,
  overrides: Partial<PolicySet>,
): Record<keyof PolicySet, 'inherited' | 'overridden'> {
  const keys = Object.keys(baseline) as (keyof PolicySet)[];
  const out = {} as Record<keyof PolicySet, 'inherited' | 'overridden'>;
  for (const k of keys) {
    out[k] = overrides[k] !== undefined ? 'overridden' : 'inherited';
  }
  return out;
}

/**
 * Duplicate a scenario into a new draft (brief §25). Copies assumptions,
 * policy overrides and cost model by value; clears id/timestamps/run status so
 * the caller can persist it as a fresh scenario.
 */
export function duplicateScenario(
  source: Scenario,
  overrides: { name?: string } = {},
): Omit<Scenario, 'id' | 'createdAt' | 'updatedAt' | 'createdBy'> {
  return {
    workspaceId: source.workspaceId,
    name: overrides.name ?? `${source.name} (copy)`,
    description: source.description,
    status: 'draft',
    baselineSource: source.baselineSource,
    baselineDate: source.baselineDate,
    horizonStart: source.horizonStart,
    horizonEnd: source.horizonEnd,
    assumptions: source.assumptions.map((a: Assumption) => ({ ...a })),
    policyOverrides: { ...source.policyOverrides },
    costModel: { ...source.costModel },
    simulationVersion: source.simulationVersion,
  };
}

/** Upsert an assumption by (key, scope, scopeId) — later value wins. */
export function upsertAssumption(assumptions: Assumption[], next: Assumption): Assumption[] {
  const idx = assumptions.findIndex(
    (a) => a.key === next.key && a.scope === next.scope && (a.scopeId ?? null) === (next.scopeId ?? null),
  );
  if (idx === -1) return [...assumptions, next];
  const copy = assumptions.slice();
  copy[idx] = next;
  return copy;
}
