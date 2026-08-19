/**
 * Temporal-mode abstraction for the Digital Twin (brief §8, §9).
 *
 * The same twin/map renders current, historical, and (future) simulated state.
 * V1 implements `current` and `historical` selection; the replay event stream is
 * defined here as an interface so richer animation can be added later without
 * touching the twin domain. No fabricated events (§9).
 */

import type { TwinTemporalState, TwinTimeMode } from './types';

export function currentState(): TwinTemporalState {
  return { mode: 'current' };
}

export function historicalState(rangeStart: string, rangeEnd: string): TwinTemporalState {
  return { mode: 'historical', rangeStart, rangeEnd };
}

export function simulationState(): TwinTemporalState {
  return { mode: 'simulation' };
}

export function isHistorical(state: TwinTemporalState): boolean {
  return state.mode === 'historical';
}

/** Coarse operational event for historical replay (§9). Emitted from real rows only. */
export interface ReplayEvent {
  id: string;
  type:
    | 'dispatch'
    | 'arrival'
    | 'delivery'
    | 'completion'
    | 'vehicle_assignment'
    | 'fuel_transaction'
    | 'batch_created'
    | 'exception';
  timestamp: string; // ISO
  lat?: number;
  lng?: number;
  entityId?: string; // facility/vehicle/batch id
  meta?: Record<string, unknown>;
}

export interface ReplayTimeline {
  rangeStart: string;
  rangeEnd: string;
  events: ReplayEvent[];
}

export type ReplaySpeed = 1 | 2 | 5 | 10;

/**
 * Provider of coarse replay timelines. V1 has no live GPS animation engine;
 * a later phase implements this against driver_gps_events / mod4_events /
 * delivery_logs. Interface defined now so the map/timeline can consume it.
 */
export interface ReplayProvider {
  getTimeline(input: { workspaceId: string; rangeStart: string; rangeEnd: string }): Promise<ReplayTimeline>;
}

export const REPLAY_SPEEDS: ReplaySpeed[] = [1, 2, 5, 10];
export type { TwinTimeMode };
