/**
 * iLMD (Integrated Last-Mile Delivery) domain types.
 *
 * Framework-free by contract: this module and its siblings never import React
 * or Supabase, matching the rest of src/domain.
 *
 * The pipeline these types express:
 *
 *   Program -> Demand -> Delivery Requirement -> Integrated Delivery Plan
 *           -> Route -> Batch -> Vehicle
 *
 * Consolidation sits between Requirement and Plan. Routing is downstream and
 * untouched: programs must never dictate routing.
 */

/** Why a requirement could not be folded into its facility's consolidated stop. */
export type IntegrationExceptionReason =
  | 'late_requisition'
  | 'insufficient_stock'
  | 'incompatible_storage'
  | 'vehicle_capacity'
  | 'cold_chain'
  | 'different_cycle'
  | 'route_duration'
  | 'emergency_order'
  | 'facility_inaccessible'
  | 'program_policy';

export type PriorityTier = 'LOW' | 'NORMAL' | 'HIGH' | 'CRITICAL';

export type StorageClass = 'ambient' | 'cold' | 'frozen';

/**
 * The atom of consolidation: one program's demand at one facility for one
 * cycle. Cold-chain and priority are denormalised from the program so the
 * engine stays pure and a later program edit cannot rewrite past plans.
 */
export interface DeliveryRequirement {
  id: string;
  cycleId: string;
  facilityId: string;
  programId: string | null;
  /** Display label, used for messages and grouping when programId is absent. */
  programName?: string;

  packages: number;
  weightKg: number;
  volumeM3: number;
  slotDemand: number;

  requiresColdChain: boolean;
  storageClass?: StorageClass;
  priorityTier?: PriorityTier;

  /** When this demand was raised. Compared against the cycle cutoff. */
  submittedAt?: string;
  dueBy?: string;

  /** False when the warehouse cannot fulfil this line in the current cycle. */
  stockAvailable?: boolean;
  /** Emergency orders bypass the cycle and ship on their own. */
  isEmergency?: boolean;

  sourceRequisitionId?: string | null;
  sourceInvoiceId?: string | null;
}

/**
 * The core iLMD event: N program requirements at one facility collapsed into a
 * single stop. The facility appears exactly once on the route.
 */
export interface ConsolidatedStop {
  facilityId: string;
  programIds: string[];
  requirementIds: string[];

  packages: number;
  weightKg: number;
  volumeM3: number;
  slotDemand: number;

  requiresColdChain: boolean;
  isMultiProgram: boolean;
}

export interface IntegrationException {
  facilityId: string;
  requirementIds: string[];
  programIds: string[];
  reason: IntegrationExceptionReason;
  /** Human-readable explanation, e.g. "submitted 14h after the cycle cutoff". */
  detail: string;
  recommendedAction: string;
}

/** Rules governing what may be merged. These are the pipeline builder's node params. */
export interface ConsolidationPolicy {
  /**
   * Master switch. Turning it off is how the fragmented counterfactual is
   * produced: every requirement becomes its own stop.
   */
  enabled: boolean;
  /** Demand submitted after the cycle cutoff rolls to the next cycle. */
  enforceCutoff: boolean;
  /**
   * Keep cold-chain and ambient demand on separate stops. Real cold-chain
   * vehicles are separately provisioned, so merging them would be a lie.
   */
  segregateColdChain: boolean;
  /** Exclude lines the warehouse cannot fulfil this cycle. */
  requireStockAvailability: boolean;
  /** Emergency orders ship immediately rather than waiting for the cycle. */
  separateEmergencyOrders: boolean;
  /** Upper bound on programs merged into one stop; 0 means unlimited. */
  maxProgramsPerStop: number;
  /** Upper bound on slot demand for a single stop; 0 means unlimited. */
  maxSlotDemandPerStop: number;
}

export interface ConsolidationContext {
  cycleId: string;
  /** ISO instant after which demand is late. Undefined means no cutoff. */
  cutoffAt?: string;
}

export interface ConsolidationResult {
  stops: ConsolidatedStop[];
  exceptions: IntegrationException[];
  /** Requirements that were merged, i.e. total minus excluded. */
  consolidatedRequirementIds: string[];
}

/**
 * What the fragmented and integrated scenarios each cost, in the terms the
 * value proposition is stated in.
 */
export interface ScenarioTotals {
  programTrips: number;
  facilityVisits: number;
  vehicleTrips: number;
  distanceKm: number;
  driverHours: number;
  cost: number;
}

export interface IntegrationMetrics {
  /** Share of facilities served by exactly one visit this cycle. */
  combinedDeliveryRate: number;
  /** Share of stops carrying more than one program. */
  multiProgramStopRate: number;
  /** Share of theoretical load consolidation actually realised. */
  loadConsolidation: number;
  /** Reduction in trips relative to the fragmented baseline. */
  routeConsolidation: number;
}

export interface EfficiencyMetrics {
  /** The headline iLMD metric. Target is 1.0. */
  tripsPerFacilityPerCycle: number;
  distancePerFacilityKm: number;
  driverHoursPerFacility: number;
  costPerFacility: number;
  vehicleUtilization: number;
}

export interface IntegrationScorecard {
  integration: IntegrationMetrics;
  efficiency: EfficiencyMetrics;
  fragmented: ScenarioTotals;
  integrated: ScenarioTotals;
  /** Signed reductions, positive meaning the integrated plan is better. */
  reduction: {
    tripsPct: number | null;
    distancePct: number | null;
    costPct: number | null;
    driverHoursPct: number | null;
  };
  facilitiesTotal: number;
  exceptionsByReason: Record<string, number>;
}

export interface IntegratedPlan {
  cycleId: string;
  engineVersion: string;
  inputHash: string;
  stops: ConsolidatedStop[];
  exceptions: IntegrationException[];
  policy: ConsolidationPolicy;
  warnings: string[];
}
