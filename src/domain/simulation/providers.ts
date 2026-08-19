/**
 * Prediction/estimation providers — the clean extension boundary for future ML
 * and OR (brief §28). The Simulation Engine consumes these interfaces and does
 * NOT care whether a value came from a user assumption, historical average, or
 * a future model (TimesFM, ETA models, etc.). Prediction is an INPUT to
 * simulation, never the engine itself.
 *
 * V1 ships only deterministic providers. Future providers
 * (HistoricalDemandProvider, TimesFMDemandProvider, …) implement the same
 * interfaces without touching runSimulation.
 */

import { AVG_SPEED_KMH, haversineKm, travelHours, type LatLng } from '../geo';
import type { TwinFacility } from '../twin/types';

export interface DemandContext {
  demandMultiplier: number;
  /** Assumption-provided demand override per facility type, if any. */
  demandByFacilityType?: Record<string, number>;
}

export interface DemandEstimate {
  /** Handling units required per delivery cycle. */
  unitsPerCycle: number;
  /** True when the twin carried no demand figure and a nominal unit was assumed. */
  imputed: boolean;
}

export interface DemandProvider {
  getDemand(facility: TwinFacility, ctx: DemandContext): DemandEstimate;
}

/**
 * V1 demand provider: uses the twin's per-facility demand when present, else a
 * facility-type assumption, else a nominal 1 unit (flagged `imputed`). Applies
 * the scenario demand multiplier. No ML.
 */
export class ScenarioDemandProvider implements DemandProvider {
  getDemand(facility: TwinFacility, ctx: DemandContext): DemandEstimate {
    let base = facility.demandPerCycle;
    let imputed = false;

    if (base === undefined && ctx.demandByFacilityType) {
      base = ctx.demandByFacilityType[facility.type];
    }
    if (base === undefined || !Number.isFinite(base)) {
      base = 1;
      imputed = true;
    }
    return { unitsPerCycle: base * ctx.demandMultiplier, imputed };
  }
}

export interface TravelModel {
  distanceKm(a: LatLng, b: LatLng): number;
  durationHours(distanceKm: number): number;
}

/** V1 travel model: Haversine + fixed operational speed. */
export class HaversineTravelModel implements TravelModel {
  distanceKm(a: LatLng, b: LatLng): number {
    return haversineKm(a, b);
  }
  durationHours(distanceKm: number): number {
    return travelHours(distanceKm);
  }
}

export const DEFAULT_TRAVEL_MODEL = new HaversineTravelModel();
export const DEFAULT_DEMAND_PROVIDER = new ScenarioDemandProvider();
export { AVG_SPEED_KMH };
