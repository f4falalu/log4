import { describe, it, expect } from 'vitest';

import { consolidateDemand } from '../consolidate';
import { DEFAULT_CONSOLIDATION_POLICY, mergeConsolidationPolicy } from '../policy';
import { buildIntegratedPlan } from '../buildIntegratedPlan';
import type { ConsolidationContext, DeliveryRequirement } from '../types';

const CYCLE = 'cycle-1';
const CUTOFF = '2026-08-14T17:00:00.000Z';

const ctx: ConsolidationContext = { cycleId: CYCLE, cutoffAt: CUTOFF };

function requirement(over: Partial<DeliveryRequirement> = {}): DeliveryRequirement {
  return {
    id: 'req-1',
    cycleId: CYCLE,
    facilityId: 'facility-A',
    programId: 'prog-EM',
    packages: 1,
    weightKg: 10,
    volumeM3: 0.1,
    slotDemand: 1,
    requiresColdChain: false,
    submittedAt: '2026-08-10T09:00:00.000Z',
    ...over,
  };
}

/** The canonical iLMD example: 4 programs at one facility become one stop. */
const fourPrograms: DeliveryRequirement[] = [
  requirement({ id: 'r-em', programId: 'prog-EM', packages: 4, slotDemand: 4 }),
  requirement({ id: 'r-fp', programId: 'prog-FP', packages: 2, slotDemand: 2 }),
  requirement({ id: 'r-mal', programId: 'prog-MAL', packages: 3, slotDemand: 3 }),
  requirement({ id: 'r-mnch', programId: 'prog-MNCH', packages: 1, slotDemand: 1 }),
];

describe('consolidateDemand', () => {
  it('collapses four program requirements at one facility into a single stop', () => {
    const { stops, exceptions } = consolidateDemand(
      fourPrograms,
      DEFAULT_CONSOLIDATION_POLICY,
      ctx,
    );

    expect(stops).toHaveLength(1);
    expect(exceptions).toHaveLength(0);

    const [stop] = stops;
    expect(stop.facilityId).toBe('facility-A');
    expect(stop.programIds).toHaveLength(4);
    expect(stop.isMultiProgram).toBe(true);
    // 4 + 2 + 3 + 1
    expect(stop.packages).toBe(10);
    expect(stop.slotDemand).toBe(10);
  });

  it('produces the 3-program / 9-package example exactly', () => {
    const { stops } = consolidateDemand(
      [
        requirement({ id: 'r-em', programId: 'prog-EM', packages: 4, slotDemand: 4 }),
        requirement({ id: 'r-fp', programId: 'prog-FP', packages: 2, slotDemand: 2 }),
        requirement({ id: 'r-mal', programId: 'prog-MAL', packages: 3, slotDemand: 3 }),
      ],
      DEFAULT_CONSOLIDATION_POLICY,
      ctx,
    );

    expect(stops).toHaveLength(1);
    expect(stops[0].programIds).toHaveLength(3);
    expect(stops[0].packages).toBe(9);
  });

  it('keeps facilities separate', () => {
    const { stops } = consolidateDemand(
      [
        requirement({ id: 'a1', facilityId: 'facility-A', programId: 'prog-EM' }),
        requirement({ id: 'b1', facilityId: 'facility-B', programId: 'prog-EM' }),
        requirement({ id: 'b2', facilityId: 'facility-B', programId: 'prog-FP' }),
      ],
      DEFAULT_CONSOLIDATION_POLICY,
      ctx,
    );

    expect(stops).toHaveLength(2);
    expect(stops.find((s) => s.facilityId === 'facility-B')?.programIds).toHaveLength(2);
  });

  it('is order independent', () => {
    const forward = consolidateDemand(fourPrograms, DEFAULT_CONSOLIDATION_POLICY, ctx);
    const reversed = consolidateDemand(
      [...fourPrograms].reverse(),
      DEFAULT_CONSOLIDATION_POLICY,
      ctx,
    );
    expect(reversed.stops).toEqual(forward.stops);
  });

  it('fragments into one stop per program when consolidation is disabled', () => {
    const { stops } = consolidateDemand(
      fourPrograms,
      mergeConsolidationPolicy({ enabled: false }),
      ctx,
    );

    expect(stops).toHaveLength(4);
    expect(stops.every((s) => s.isMultiProgram === false)).toBe(true);
  });
});

describe('integration exceptions', () => {
  it('flags demand submitted after the cutoff and states how late it was', () => {
    const { stops, exceptions } = consolidateDemand(
      [
        requirement({ id: 'r-em', programId: 'prog-EM' }),
        requirement({
          id: 'r-fp',
          programId: 'prog-FP',
          // 14 hours after the cutoff
          submittedAt: '2026-08-15T07:00:00.000Z',
        }),
      ],
      DEFAULT_CONSOLIDATION_POLICY,
      ctx,
    );

    expect(stops).toHaveLength(1);
    expect(stops[0].programIds).toEqual(['prog-EM']);

    expect(exceptions).toHaveLength(1);
    expect(exceptions[0].reason).toBe('late_requisition');
    expect(exceptions[0].detail).toContain('14h');
    expect(exceptions[0].recommendedAction).toMatch(/next consolidated cycle/i);
  });

  it('does not flag lateness when the cutoff is not enforced', () => {
    const { exceptions } = consolidateDemand(
      [requirement({ id: 'r-late', submittedAt: '2026-08-15T07:00:00.000Z' })],
      mergeConsolidationPolicy({ enforceCutoff: false }),
      ctx,
    );
    expect(exceptions).toHaveLength(0);
  });

  it('segregates cold chain onto its own stop', () => {
    const { stops } = consolidateDemand(
      [
        requirement({ id: 'r-em', programId: 'prog-EM' }),
        requirement({ id: 'r-imm', programId: 'prog-IMM', requiresColdChain: true }),
      ],
      DEFAULT_CONSOLIDATION_POLICY,
      ctx,
    );

    expect(stops).toHaveLength(2);
    expect(stops.filter((s) => s.requiresColdChain)).toHaveLength(1);
  });

  it('merges cold chain when segregation is turned off', () => {
    const { stops } = consolidateDemand(
      [
        requirement({ id: 'r-em', programId: 'prog-EM' }),
        requirement({ id: 'r-imm', programId: 'prog-IMM', requiresColdChain: true }),
      ],
      mergeConsolidationPolicy({ segregateColdChain: false }),
      ctx,
    );
    expect(stops).toHaveLength(1);
    expect(stops[0].requiresColdChain).toBe(true);
  });

  it('excludes lines with no stock', () => {
    const { exceptions } = consolidateDemand(
      [requirement({ id: 'r-oos', stockAvailable: false })],
      DEFAULT_CONSOLIDATION_POLICY,
      ctx,
    );
    expect(exceptions[0].reason).toBe('insufficient_stock');
  });

  it('separates emergency orders', () => {
    const { exceptions } = consolidateDemand(
      [requirement({ id: 'r-emg', isEmergency: true })],
      DEFAULT_CONSOLIDATION_POLICY,
      ctx,
    );
    expect(exceptions[0].reason).toBe('emergency_order');
  });

  it('rejects demand belonging to another cycle', () => {
    const { exceptions } = consolidateDemand(
      [requirement({ id: 'r-other', cycleId: 'cycle-99' })],
      DEFAULT_CONSOLIDATION_POLICY,
      ctx,
    );
    expect(exceptions[0].reason).toBe('different_cycle');
  });

  it('enforces the slot ceiling without leaving the stop over capacity', () => {
    const { stops, exceptions } = consolidateDemand(
      [
        requirement({ id: 'r1', programId: 'p1', slotDemand: 8 }),
        requirement({ id: 'r2', programId: 'p2', slotDemand: 8 }),
      ],
      mergeConsolidationPolicy({ maxSlotDemandPerStop: 12 }),
      ctx,
    );

    expect(stops).toHaveLength(1);
    expect(stops[0].slotDemand).toBe(8);
    expect(exceptions[0].reason).toBe('vehicle_capacity');
  });

  it('caps programs per stop', () => {
    const { stops, exceptions } = consolidateDemand(
      fourPrograms,
      mergeConsolidationPolicy({ maxProgramsPerStop: 2 }),
      ctx,
    );

    expect(stops[0].programIds).toHaveLength(2);
    expect(exceptions).toHaveLength(2);
    expect(exceptions.every((e) => e.reason === 'program_policy')).toBe(true);
  });

  it('gives every exception a recommended action', () => {
    const { exceptions } = consolidateDemand(
      [
        requirement({ id: 'a', submittedAt: '2026-08-15T07:00:00.000Z' }),
        requirement({ id: 'b', stockAvailable: false }),
        requirement({ id: 'c', isEmergency: true }),
        requirement({ id: 'd', cycleId: 'other' }),
      ],
      DEFAULT_CONSOLIDATION_POLICY,
      ctx,
    );

    expect(exceptions).toHaveLength(4);
    for (const exception of exceptions) {
      expect(exception.recommendedAction.length).toBeGreaterThan(0);
      expect(exception.detail.length).toBeGreaterThan(0);
    }
  });
});

describe('buildIntegratedPlan', () => {
  const geo = {
    depot: { lat: 12.0, lng: 8.5 },
    facilityLocations: {
      'facility-A': { lat: 12.05, lng: 8.55 },
      'facility-B': { lat: 12.1, lng: 8.6 },
      'facility-C': { lat: 11.95, lng: 8.45 },
    },
  };

  const spread: DeliveryRequirement[] = [
    requirement({ id: 'a-em', facilityId: 'facility-A', programId: 'prog-EM' }),
    requirement({ id: 'a-fp', facilityId: 'facility-A', programId: 'prog-FP' }),
    requirement({ id: 'b-em', facilityId: 'facility-B', programId: 'prog-EM' }),
    requirement({ id: 'b-mal', facilityId: 'facility-B', programId: 'prog-MAL' }),
    requirement({ id: 'c-em', facilityId: 'facility-C', programId: 'prog-EM' }),
  ];

  it('never reports the integrated plan as worse than fragmented', () => {
    const { scorecard } = buildIntegratedPlan({ requirements: spread, ctx, geo });

    expect(scorecard.integrated.facilityVisits).toBeLessThanOrEqual(
      scorecard.fragmented.facilityVisits,
    );
    expect(scorecard.integrated.distanceKm).toBeLessThanOrEqual(
      scorecard.fragmented.distanceKm,
    );
    expect(scorecard.integrated.vehicleTrips).toBeLessThanOrEqual(
      scorecard.fragmented.vehicleTrips,
    );
  });

  it('collapses 5 program trips across 3 facilities into 3 visits', () => {
    const { plan, scorecard } = buildIntegratedPlan({ requirements: spread, ctx, geo });

    expect(plan.stops).toHaveLength(3);
    expect(scorecard.fragmented.facilityVisits).toBe(5);
    expect(scorecard.integrated.facilityVisits).toBe(3);
    expect(scorecard.efficiency.tripsPerFacilityPerCycle).toBe(1);
  });

  it('reports null rather than a bogus percentage when the baseline is zero', () => {
    const { scorecard } = buildIntegratedPlan({ requirements: [], ctx, geo });
    expect(scorecard.reduction.distancePct).toBeNull();
    expect(scorecard.reduction.costPct).toBeNull();
  });

  it('is deterministic: identical inputs produce an identical hash', () => {
    const a = buildIntegratedPlan({ requirements: spread, ctx, geo });
    const b = buildIntegratedPlan({ requirements: [...spread].reverse(), ctx, geo });
    expect(b.plan.inputHash).toBe(a.plan.inputHash);
  });

  it('changes the hash when policy changes', () => {
    const a = buildIntegratedPlan({ requirements: spread, ctx, geo });
    const b = buildIntegratedPlan({
      requirements: spread,
      ctx,
      geo,
      policy: { segregateColdChain: false },
    });
    expect(b.plan.inputHash).not.toBe(a.plan.inputHash);
  });

  it('warns when requirements carry no program', () => {
    const { plan } = buildIntegratedPlan({
      requirements: [requirement({ id: 'no-prog', programId: null })],
      ctx,
      geo,
    });
    expect(plan.warnings.join(' ')).toMatch(/no program_id/i);
  });

  it('counts a facility with an exception as receiving an extra trip', () => {
    const { scorecard } = buildIntegratedPlan({
      requirements: [
        requirement({ id: 'a-em', facilityId: 'facility-A', programId: 'prog-EM' }),
        requirement({
          id: 'a-fp',
          facilityId: 'facility-A',
          programId: 'prog-FP',
          submittedAt: '2026-08-15T07:00:00.000Z',
        }),
      ],
      ctx,
      geo,
    });

    // One consolidated stop plus one exception trip.
    expect(scorecard.efficiency.tripsPerFacilityPerCycle).toBe(2);
    expect(scorecard.exceptionsByReason.late_requisition).toBe(1);
  });
});
