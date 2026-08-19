/**
 * buildDigitalTwin — maps already-fetched operational rows into the Digital
 * Twin domain model (brief §3). Pure and framework-free: the data hook does the
 * Supabase fetching; this function only shapes it. Reads the CANONICAL
 * operational tables (facilities/warehouses/vehicles/routes) — never a parallel
 * "reality" store. Missing fields stay undefined; nothing is fabricated (§9).
 */

import type { TwinTemporalState } from './types';
import { currentState } from './temporal';
import {
  DEFAULT_POLICY_SET,
  type CostParameters,
  type PolicySet,
  type SupplyChainTwin,
  type TwinFacility,
  type TwinProgram,
  type TwinRoute,
  type TwinServiceArea,
  type TwinVehicle,
  type TwinWarehouse,
  type TwinZone,
} from './types';

/** Loose raw row shapes — DB types are loose (strictNullChecks off), so we tolerate unknowns. */
type Row = Record<string, any>;

export interface BuildTwinInput {
  workspaceId: string;
  facilities?: Row[];
  warehouses?: Row[];
  vehicles?: Row[];
  routes?: Row[];
  routeFacilities?: Row[]; // ordered stops: { route_id, facility_id, sequence_order }
  zones?: Row[];
  serviceAreas?: Row[];
  serviceAreaFacilities?: Row[]; // { service_area_id, facility_id }
  programs?: Row[];
  systemSettings?: Row[]; // { key, value } cost params
  workspaceSettings?: Row | null; // { currency, ... }
  policyOverrides?: Partial<PolicySet>;
  temporalState?: TwinTemporalState;
}

function num(v: unknown): number | undefined {
  const n = typeof v === 'string' ? parseFloat(v) : (v as number);
  return Number.isFinite(n) ? n : undefined;
}

function mapFacility(r: Row): TwinFacility {
  return {
    id: String(r.id),
    name: r.name ?? r.facility_name ?? 'Unnamed facility',
    type: r.type ?? r.facility_type ?? r.level_of_care ?? 'unknown',
    lat: num(r.lat) ?? num(r.latitude) ?? 0,
    lng: num(r.lng) ?? num(r.longitude) ?? 0,
    lga: r.lga ?? undefined,
    zoneId: r.zone_id ?? r.service_zone ?? undefined,
    serviceAreaId: r.service_area_id ?? undefined,
    warehouseId: r.warehouse_id ?? undefined,
    programId: r.program_id ?? undefined,
    operationalStatus: r.status ?? r.operational_status ?? undefined,
    demandPerCycle: num(r.average_demand) ?? num(r.demand_per_cycle),
    // Deliberately NOT aliased onto demandPerCycle — capacity is not demand, and
    // fabricating demand would violate the "missing → undefined" rule (§9).
    capacity: num(r.capacity) ?? num(r.storage_capacity),
    slaHours: num(r.sla_hours),
  };
}

function mapWarehouse(r: Row): TwinWarehouse {
  const status = (r.status ?? '').toString().toLowerCase();
  const statusAvailable = status ? status !== 'inactive' && status !== 'closed' : true;
  const available = r.is_active === false ? false : statusAvailable;
  return {
    id: String(r.id),
    name: r.name ?? 'Unnamed warehouse',
    type: r.type ?? r.warehouse_type ?? undefined,
    parentId: r.parent_id ?? undefined,
    capacity: num(r.capacity) ?? num(r.total_capacity_m3),
    storageConditions: Array.isArray(r.storage_conditions) ? r.storage_conditions : undefined,
    lat: num(r.lat) ?? num(r.latitude) ?? 0,
    lng: num(r.lng) ?? num(r.longitude) ?? 0,
    available,
  };
}

function mapVehicle(r: Row): TwinVehicle {
  const status = (r.status ?? '').toString().toLowerCase();
  const efficiency = num(r.fuel_efficiency); // km per litre, if present
  return {
    id: String(r.id),
    type: r.type ?? undefined,
    capacityUnits: num(r.capacity),
    capacityWeightKg: num(r.max_weight) ?? num(r.gross_weight_kg),
    available: status ? status === 'available' : true,
    fuelConsumptionLPerKm: efficiency && efficiency > 0 ? 1 / efficiency : undefined,
  };
}

function mapRoute(r: Row, stopsByRoute: Map<string, string[]>): TwinRoute {
  return {
    id: String(r.id),
    warehouseId: r.warehouse_id ?? undefined,
    serviceAreaId: r.service_area_id ?? undefined,
    facilityIds: stopsByRoute.get(String(r.id)) ?? (Array.isArray(r.facility_ids) ? r.facility_ids.map(String) : []),
    distanceKm: num(r.total_distance_km) ?? num(r.total_distance),
    durationMin: num(r.estimated_duration_min) ?? num(r.estimated_duration),
    vehicleId: r.vehicle_id ?? undefined,
    status: r.status ?? undefined,
  };
}

export function buildDigitalTwin(input: BuildTwinInput): SupplyChainTwin {
  const facilities = (input.facilities ?? []).map(mapFacility);
  const warehouses = (input.warehouses ?? []).map(mapWarehouse);
  const vehicles = (input.vehicles ?? []).map(mapVehicle);

  // ordered route stops
  const stopsByRoute = new Map<string, string[]>();
  const sortedStops = (input.routeFacilities ?? [])
    .slice()
    .sort((a, b) => (a.sequence_order ?? 0) - (b.sequence_order ?? 0));
  for (const s of sortedStops) {
    const rid = String(s.route_id);
    const list = stopsByRoute.get(rid) ?? [];
    list.push(String(s.facility_id));
    stopsByRoute.set(rid, list);
  }
  const routes: TwinRoute[] = (input.routes ?? []).map((r) => mapRoute(r, stopsByRoute));

  // service-area → facility membership
  const facilitiesByServiceArea = new Map<string, string[]>();
  for (const m of input.serviceAreaFacilities ?? []) {
    const sid = String(m.service_area_id);
    const list = facilitiesByServiceArea.get(sid) ?? [];
    list.push(String(m.facility_id));
    facilitiesByServiceArea.set(sid, list);
  }

  const serviceAreas: TwinServiceArea[] = (input.serviceAreas ?? []).map((r) => ({
    id: String(r.id),
    name: r.name ?? 'Service area',
    zoneId: r.zone_id ?? undefined,
    warehouseId: r.warehouse_id ?? undefined,
    facilityIds: facilitiesByServiceArea.get(String(r.id)) ?? [],
    deliveryFrequency: r.delivery_frequency ?? undefined,
    slaHours: num(r.sla_hours),
    maxDistanceKm: num(r.max_distance_km),
  }));

  const zones: TwinZone[] = (input.zones ?? []).map((r) => {
    const center = r.region_center && typeof r.region_center === 'object'
      ? { lat: num(r.region_center.lat) ?? 0, lng: num(r.region_center.lng) ?? 0 }
      : undefined;
    return {
      id: String(r.id),
      name: r.name ?? 'Zone',
      facilityIds: facilities.filter((f) => f.zoneId && String(f.zoneId) === String(r.id)).map((f) => f.id),
      center,
    };
  });

  const programs: TwinProgram[] = (input.programs ?? []).map((r) => ({
    id: String(r.id),
    name: r.name ?? 'Program',
  }));

  const costParameters = mapCostParameters(input.systemSettings ?? [], input.workspaceSettings);

  const policies: PolicySet = { ...DEFAULT_POLICY_SET, ...(input.policyOverrides ?? {}) };

  return {
    workspaceId: input.workspaceId,
    temporalState: input.temporalState ?? currentState(),
    facilities,
    warehouses,
    vehicles,
    routes,
    zones,
    serviceAreas,
    programs,
    policies,
    costParameters,
  };
}

function mapCostParameters(systemSettings: Row[], workspaceSettings: Row | null | undefined): CostParameters {
  const byKey = new Map<string, unknown>();
  for (const s of systemSettings) byKey.set(String(s.key), s.value);
  const fuel = num(byKey.get('fuel_price_per_liter'));
  const opKm = num(byKey.get('operational_cost_per_km'));
  const currency = (workspaceSettings && (workspaceSettings.currency || workspaceSettings.currency_code)) || undefined;
  return {
    fuelPricePerLiter: fuel,
    operationalCostPerKm: opKm,
    currency: currency ? String(currency) : undefined,
  };
}
