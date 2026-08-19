/**
 * Digital Twin domain model (brief §3, §8).
 *
 * The twin is a domain REPRESENTATION of the existing operational network, not
 * a second database. `buildDigitalTwin` maps already-fetched operational rows
 * into these plain, framework-free shapes. Only entities the codebase actually
 * supports are included; missing data stays missing (§ principle 9).
 */

import type { LatLng } from '../geo';

export type TwinTimeMode = 'current' | 'historical' | 'simulation';

export interface TwinTemporalState {
  mode: TwinTimeMode;
  /** Present for historical/replay contexts; absent for `current`. */
  rangeStart?: string; // ISO date
  rangeEnd?: string; // ISO date
}

export interface TwinFacility extends LatLng {
  id: string;
  name: string;
  type: string; // facility_type (e.g. PHC, hospital, clinic…)
  lga?: string;
  zoneId?: string;
  serviceAreaId?: string;
  warehouseId?: string; // assigned/nearest warehouse if known
  programId?: string;
  operationalStatus?: string;
  /** Average demand per delivery cycle in handling units, if known. Missing → undefined. */
  demandPerCycle?: number;
  /** Recorded storage capacity, if known. Missing → undefined. Not a demand proxy. */
  capacity?: number;
  slaHours?: number;
}

export interface TwinWarehouse extends LatLng {
  id: string;
  name: string;
  type?: string; // central | zonal | regional
  parentId?: string; // hierarchy
  capacity?: number;
  storageConditions?: string[];
  available: boolean;
}

export interface TwinVehicle {
  id: string;
  type?: string; // truck | van | pickup | car
  capacityUnits?: number;
  capacityWeightKg?: number;
  available: boolean;
  fuelConsumptionLPerKm?: number;
}

export interface TwinRoute {
  id: string;
  warehouseId?: string;
  serviceAreaId?: string;
  facilityIds: string[];
  distanceKm?: number;
  durationMin?: number;
  vehicleId?: string;
  status?: string;
}

export interface TwinZone {
  id: string;
  name: string;
  facilityIds: string[];
  center?: LatLng;
}

export interface TwinServiceArea {
  id: string;
  name: string;
  zoneId?: string;
  warehouseId?: string;
  facilityIds: string[];
  deliveryFrequency?: string; // weekly | biweekly | monthly | quarterly
  slaHours?: number;
  maxDistanceKm?: number;
}

export interface TwinProgram {
  id: string;
  name: string;
}

/** Baseline operating policy (brief §14). Scenario overrides layer on top. */
export interface PolicySet {
  deliveryFrequencyDays: number;
  maxRouteDurationHours: number;
  maxVehicleUtilization: number; // 0..1
  workingDays: number; // working days per week
  serviceLevelTarget: number; // 0..1
}

/** Cost parameters sourced from workspace `system_settings` (brief §4, §15). */
export interface CostParameters {
  fuelPricePerLiter?: number;
  operationalCostPerKm?: number;
  currency?: string;
}

export interface SupplyChainTwin {
  workspaceId: string;
  temporalState: TwinTemporalState;
  facilities: TwinFacility[];
  warehouses: TwinWarehouse[];
  vehicles: TwinVehicle[];
  routes: TwinRoute[];
  zones: TwinZone[];
  serviceAreas: TwinServiceArea[];
  programs: TwinProgram[];
  policies: PolicySet;
  costParameters: CostParameters;
}

export const DEFAULT_POLICY_SET: PolicySet = {
  deliveryFrequencyDays: 30,
  maxRouteDurationHours: 8,
  maxVehicleUtilization: 0.85,
  workingDays: 5,
  serviceLevelTarget: 0.95,
};
