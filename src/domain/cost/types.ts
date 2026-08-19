/**
 * Cost-to-Serve engine types (brief §15–§17).
 *
 * The engine is deterministic and transparent — every number has provenance.
 * Components are only computed when their parameters are supplied; missing
 * parameters mean the component is *excluded*, never silently defaulted (§9, §15).
 */

export type ContractType = 'per_route' | 'per_km' | 'per_stop' | 'hybrid';

/**
 * Commercial + operating cost parameters. All rate fields are optional: a
 * component is included in the total only if its inputs are present. This lets
 * the same model express an in-house fleet (fuel/fleet/labour set, no 3PL rates)
 * or a 3PL contract (contract rates set, no in-house running costs).
 */
export interface CostModel {
  contractType: ContractType;
  currency?: string;

  // --- Fleet fixed cost (lease/depreciation/insurance/licensing), per vehicle over the horizon ---
  fleetFixedCostPerVehicle?: number;

  // --- Variable transport (in-house running cost) ---
  fuelPricePerLiter?: number;
  fuelConsumptionLPerKm?: number;
  maintenanceCostPerKm?: number;
  driverCostPerHour?: number;

  // --- Handling (loading/unloading per stop) ---
  handlingCostPerStop?: number;

  // --- 3PL / contract rates (used by the matching CostStrategy) ---
  routeRate?: number; // per completed route
  ratePerKm?: number; // per km
  ratePerStop?: number; // per stop
  availabilityFee?: number; // hybrid: fixed availability fee over the horizon
  fuelAdjustment?: number; // hybrid: flat fuel adjustment over the horizon

  // --- Other ---
  adminCostPerRoute?: number;
  contingencyRate?: number; // fraction (0..1) applied to the subtotal
}

/** Aggregate operational quantities produced by a simulation (or measured from history). */
export interface CostInput {
  routes: number;
  trips: number;
  stops: number;
  distanceKm: number;
  durationHours: number;
  deliveries: number;
  fleetUsed: number;
  facilities: number;
}

/** One cost line with provenance: was it included, and where did it come from. */
export interface CostComponent {
  value: number;
  included: boolean;
  basis: string; // human-readable formula, e.g. "distanceKm × fuelConsumptionLPerKm × fuelPricePerLiter"
}

export interface CostBreakdown {
  total: number;
  currency?: string;
  fuel: number;
  fleet: number;
  labor: number;
  maintenance: number;
  threePL: number;
  handling: number;
  other: number;
  /** Per-line provenance keyed by component name. */
  components: Record<string, CostComponent>;
}

export interface DerivedCostMetrics {
  costPerRoute?: number;
  costPerTrip?: number;
  costPerStop?: number;
  costPerKm?: number;
  costPerDelivery?: number;
  costPerFacility?: number;
}

export interface CostResult {
  breakdown: CostBreakdown;
  derived: DerivedCostMetrics;
}

/**
 * Strategy pattern (§16): the strategy computes ONLY the contract/3PL charge.
 * Shared in-house components (fuel/fleet/labour/maintenance/handling) are
 * computed once by the engine. Names differ from the brief's examples but map
 * 1:1: PerRoute / PerKm / PerStop / Hybrid3PL.
 */
export interface CostStrategy {
  readonly contractType: ContractType;
  computeContractCost(input: CostInput, model: CostModel): CostComponent;
}
