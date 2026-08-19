/**
 * Historical calibration interfaces (brief §27).
 *
 * PHASE 1 SCOPE: interfaces only. No implementation, no ML. These exist so the
 * deterministic twin can later be validated against ~1 year of real logistics
 * operations (actual vs simulated variance) without redesigning the domain.
 *
 *   Historical inputs → Twin replay → Simulation → Actual vs Simulated → Variance
 */

import type { SimulationResult } from '../simulation/types';

export type CalibrationMetricKey = 'distance' | 'fuel' | 'duration' | 'cost' | 'deliveries';

export interface CalibrationMetric {
  key: CalibrationMetricKey;
  actual: number;
  simulated: number;
  /** simulated - actual */
  varianceAbs: number;
  /** (simulated - actual) / actual, or undefined when actual is 0/unavailable. */
  variancePct?: number;
  unit?: string;
}

export interface CalibrationRun {
  id: string;
  workspaceId: string;
  periodStart: string; // ISO date
  periodEnd: string; // ISO date
  /** The simulation result produced for the historical period. */
  simulated: SimulationResult;
  metrics: CalibrationMetric[];
  createdAt?: string;
}

/**
 * A calibrator compares measured historical actuals against a simulated result
 * for the same period. V1 will provide a deterministic implementation; future
 * variants may weight or normalise differently. Not implemented in this phase.
 */
export interface Calibrator {
  calibrate(input: {
    workspaceId: string;
    periodStart: string;
    periodEnd: string;
    actuals: Partial<Record<CalibrationMetricKey, number>>;
    simulated: SimulationResult;
  }): CalibrationRun;
}
