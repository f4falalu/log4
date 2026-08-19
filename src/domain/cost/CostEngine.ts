/**
 * Deterministic Cost-to-Serve engine (brief §15–§17).
 *
 * Transparent by construction: totals are the sum of individually-provenanced
 * components. In-house running costs (fuel/fleet/labour/maintenance/handling)
 * are computed by shared functions; the contract/3PL charge is delegated to a
 * CostStrategy (§16). Components without parameters are excluded, never
 * defaulted (§9). Derived per-unit metrics are only returned when their
 * denominator is > 0 (§17, §23 — never divide by an unavailable baseline).
 */

import type {
  CostBreakdown,
  CostComponent,
  CostInput,
  CostModel,
  CostResult,
  DerivedCostMetrics,
} from './types';
import { getCostStrategy } from './strategies';

function component(
  value: number,
  included: boolean,
  basis: string,
): CostComponent {
  return { value: included ? round(value) : 0, included, basis };
}

function round(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function safeDiv(n: number, d: number): number | undefined {
  return d > 0 ? round(n / d) : undefined;
}

export class CostEngine {
  compute(input: CostInput, model: CostModel): CostResult {
    const strategy = getCostStrategy(model.contractType);

    // --- Shared in-house running-cost components ---
    const fuelPriced =
      model.fuelPricePerLiter !== undefined && model.fuelConsumptionLPerKm !== undefined;
    const fuel = component(
      input.distanceKm * (model.fuelConsumptionLPerKm ?? 0) * (model.fuelPricePerLiter ?? 0),
      fuelPriced,
      'distanceKm × fuelConsumptionLPerKm × fuelPricePerLiter',
    );

    const fleet = component(
      input.fleetUsed * (model.fleetFixedCostPerVehicle ?? 0),
      model.fleetFixedCostPerVehicle !== undefined,
      'fleetUsed × fleetFixedCostPerVehicle',
    );

    const labor = component(
      input.durationHours * (model.driverCostPerHour ?? 0),
      model.driverCostPerHour !== undefined,
      'durationHours × driverCostPerHour',
    );

    const maintenance = component(
      input.distanceKm * (model.maintenanceCostPerKm ?? 0),
      model.maintenanceCostPerKm !== undefined,
      'distanceKm × maintenanceCostPerKm',
    );

    const handling = component(
      input.stops * (model.handlingCostPerStop ?? 0),
      model.handlingCostPerStop !== undefined,
      'stops × handlingCostPerStop',
    );

    const admin = component(
      input.routes * (model.adminCostPerRoute ?? 0),
      model.adminCostPerRoute !== undefined,
      'routes × adminCostPerRoute',
    );

    // --- Contract / 3PL charge via strategy ---
    const contract = strategy.computeContractCost(input, model);
    const threePL = component(contract.value, contract.included, contract.basis);

    // --- Subtotal + contingency ---
    const subtotal =
      fuel.value + fleet.value + labor.value + maintenance.value + handling.value +
      admin.value + threePL.value;

    const contingency = component(
      subtotal * (model.contingencyRate ?? 0),
      model.contingencyRate !== undefined && model.contingencyRate > 0,
      'subtotal × contingencyRate',
    );

    const total = round(subtotal + contingency.value);
    const other = round(admin.value + contingency.value);

    const components: Record<string, CostComponent> = {
      fuel,
      fleet,
      labor,
      maintenance,
      handling,
      threePL,
      admin,
      contingency,
    };

    const breakdown: CostBreakdown = {
      total,
      currency: model.currency,
      fuel: fuel.value,
      fleet: fleet.value,
      labor: labor.value,
      maintenance: maintenance.value,
      threePL: threePL.value,
      handling: handling.value,
      other,
      components,
    };

    const derived: DerivedCostMetrics = {
      costPerRoute: safeDiv(total, input.routes),
      costPerTrip: safeDiv(total, input.trips),
      costPerStop: safeDiv(total, input.stops),
      costPerKm: safeDiv(total, input.distanceKm),
      costPerDelivery: safeDiv(total, input.deliveries),
      costPerFacility: safeDiv(total, input.facilities),
    };

    return { breakdown, derived };
  }
}

export const costEngine = new CostEngine();
