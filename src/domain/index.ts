/**
 * Digital Twin + Simulation domain layer — public API barrel.
 *
 * Framework-free, deterministic, independently testable (brief §18, §36).
 * The UI/data layers import from here; the engines never import React/Supabase.
 */

// Twin
export * from './twin/types';
export * from './twin/temporal';
export { buildDigitalTwin, type BuildTwinInput } from './twin/buildDigitalTwin';

// Cost engine
export * from './cost/types';
export { CostEngine, costEngine } from './cost/CostEngine';
export {
  getCostStrategy,
  PerRouteCostStrategy,
  PerKmCostStrategy,
  PerStopCostStrategy,
  Hybrid3PLCostStrategy,
} from './cost/strategies';

// Simulation engine
export * from './simulation/types';
export { runSimulation, computeDelta, SIMULATION_VERSION, type RunOptions } from './simulation/runSimulation';
export {
  type DemandProvider,
  type TravelModel,
  ScenarioDemandProvider,
  HaversineTravelModel,
} from './simulation/providers';

// Scenario
export * from './scenario/schema';
export { mergePolicy, policyProvenance, duplicateScenario, upsertAssumption } from './scenario/operations';

// Calibration (interfaces only, §27)
export * from './calibration/types';

// Shared
export { haversineKm, AVG_SPEED_KMH, SERVICE_TIME_HOURS, type LatLng } from './geo';
export { hashInput, canonicalJSON } from './hash';
