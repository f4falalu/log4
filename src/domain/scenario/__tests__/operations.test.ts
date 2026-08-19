import { describe, it, expect } from 'vitest';
import { mergePolicy, policyProvenance, duplicateScenario, upsertAssumption } from '../operations';
import { DEFAULT_POLICY_SET } from '../../twin/types';
import { createScenarioSchema } from '../schema';
import { makeScenario } from '../../__tests__/fixtures';
import type { Assumption } from '../../simulation/types';

describe('mergePolicy — baseline inheritance & override (§14)', () => {
  it('inherits baseline values when no override is provided', () => {
    const merged = mergePolicy(DEFAULT_POLICY_SET, {});
    expect(merged).toEqual(DEFAULT_POLICY_SET);
  });

  it('applies only the provided overrides', () => {
    const merged = mergePolicy(DEFAULT_POLICY_SET, { deliveryFrequencyDays: 14 });
    expect(merged.deliveryFrequencyDays).toBe(14);
    expect(merged.maxRouteDurationHours).toBe(DEFAULT_POLICY_SET.maxRouteDurationHours);
  });

  it('ignores non-finite override values', () => {
    const merged = mergePolicy(DEFAULT_POLICY_SET, { workingDays: NaN as unknown as number });
    expect(merged.workingDays).toBe(DEFAULT_POLICY_SET.workingDays);
  });

  it('reports provenance of each policy key', () => {
    const prov = policyProvenance(DEFAULT_POLICY_SET, { serviceLevelTarget: 0.9 });
    expect(prov.serviceLevelTarget).toBe('overridden');
    expect(prov.workingDays).toBe('inherited');
  });
});

describe('duplicateScenario (§25)', () => {
  it('deep-copies assumptions/policy/cost model and resets to a draft', () => {
    const source = makeScenario({
      name: 'Fuel Shock',
      assumptions: [{ key: 'fuel_price', scope: 'workspace', value: 2000, unit: 'NGN/L', source: 'user' }],
      policyOverrides: { deliveryFrequencyDays: 14 },
    });
    const copy = duplicateScenario(source, { name: 'Fuel Shock B' });
    expect(copy.name).toBe('Fuel Shock B');
    expect(copy.status).toBe('draft');
    expect(copy.assumptions).toEqual(source.assumptions);
    expect(copy.assumptions).not.toBe(source.assumptions); // new array
    expect(copy.policyOverrides).toEqual(source.policyOverrides);

    // mutating the copy must not affect the source
    copy.assumptions[0].value = 9999;
    expect(source.assumptions[0].value).toBe(2000);
  });

  it('defaults the copy name when none is given', () => {
    const copy = duplicateScenario(makeScenario({ name: 'Base' }));
    expect(copy.name).toBe('Base (copy)');
  });
});

describe('upsertAssumption', () => {
  it('adds a new assumption', () => {
    const next: Assumption = { key: 'fuel_price', scope: 'workspace', value: 1200, source: 'user' };
    expect(upsertAssumption([], next)).toHaveLength(1);
  });

  it('replaces an existing assumption with the same key/scope/scopeId', () => {
    const first: Assumption = { key: 'fuel_price', scope: 'workspace', value: 1200, source: 'user' };
    const second: Assumption = { key: 'fuel_price', scope: 'workspace', value: 1500, source: 'user' };
    const result = upsertAssumption([first], second);
    expect(result).toHaveLength(1);
    expect(result[0].value).toBe(1500);
  });

  it('keeps assumptions distinct by scopeId', () => {
    const phc: Assumption = { key: 'delivery_frequency_days', scope: 'facility_type', scopeId: 'PHC', value: 14, source: 'user' };
    const hospital: Assumption = { key: 'delivery_frequency_days', scope: 'facility_type', scopeId: 'hospital', value: 7, source: 'user' };
    const result = upsertAssumption([phc], hospital);
    expect(result).toHaveLength(2);
  });
});

describe('createScenarioSchema validation (§12)', () => {
  it('accepts a valid scenario input', () => {
    const parsed = createScenarioSchema.safeParse({
      name: 'Test',
      costModel: { contractType: 'per_km', ratePerKm: 500 },
    });
    expect(parsed.success).toBe(true);
  });

  it('rejects a missing name', () => {
    const parsed = createScenarioSchema.safeParse({ costModel: { contractType: 'per_km' } });
    expect(parsed.success).toBe(false);
  });

  it('rejects a non-workspace assumption without a scopeId', () => {
    const parsed = createScenarioSchema.safeParse({
      name: 'Test',
      costModel: { contractType: 'per_km' },
      assumptions: [{ key: 'delivery_frequency_days', scope: 'facility_type', value: 14, source: 'user' }],
    });
    expect(parsed.success).toBe(false);
  });
});
