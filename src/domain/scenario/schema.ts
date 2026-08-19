/**
 * Zod schemas for the scenario domain (brief §12: prefer a typed/validated
 * structure over unvalidated arbitrary JSON). These validate data crossing the
 * persistence boundary (Supabase JSONB ⇄ domain) and power form validation.
 */

import { z } from 'zod';

export const contractTypeSchema = z.enum(['per_route', 'per_km', 'per_stop', 'hybrid']);

export const costModelSchema = z.object({
  contractType: contractTypeSchema,
  currency: z.string().optional(),
  fleetFixedCostPerVehicle: z.number().nonnegative().optional(),
  fuelPricePerLiter: z.number().nonnegative().optional(),
  fuelConsumptionLPerKm: z.number().nonnegative().optional(),
  maintenanceCostPerKm: z.number().nonnegative().optional(),
  driverCostPerHour: z.number().nonnegative().optional(),
  handlingCostPerStop: z.number().nonnegative().optional(),
  routeRate: z.number().nonnegative().optional(),
  ratePerKm: z.number().nonnegative().optional(),
  ratePerStop: z.number().nonnegative().optional(),
  availabilityFee: z.number().nonnegative().optional(),
  fuelAdjustment: z.number().optional(),
  adminCostPerRoute: z.number().nonnegative().optional(),
  contingencyRate: z.number().min(0).max(1).optional(),
});

export const assumptionScopeSchema = z.enum([
  'workspace',
  'program',
  'zone',
  'service_area',
  'facility_type',
  'facility',
  'vehicle_type',
  'route',
]);

export const assumptionSchema = z
  .object({
    key: z.string().min(1),
    scope: assumptionScopeSchema,
    scopeId: z.string().optional(),
    value: z.number().optional(),
    valueText: z.string().optional(),
    unit: z.string().optional(),
    source: z.enum(['user', 'baseline', 'historical', 'provider']).default('user'),
  })
  .refine((a) => a.value !== undefined || a.valueText !== undefined, {
    message: 'Assumption must supply either a numeric value or valueText.',
  })
  .refine((a) => a.scope === 'workspace' || !!a.scopeId, {
    message: 'Non-workspace assumptions must specify a scopeId.',
  });

export const policyOverridesSchema = z
  .object({
    deliveryFrequencyDays: z.number().positive().optional(),
    maxRouteDurationHours: z.number().positive().optional(),
    maxVehicleUtilization: z.number().min(0).max(1).optional(),
    workingDays: z.number().min(1).max(7).optional(),
    serviceLevelTarget: z.number().min(0).max(1).optional(),
  })
  .partial();

export const scenarioStatusSchema = z.enum([
  'draft',
  'ready',
  'running',
  'completed',
  'failed',
  'archived',
]);

/** Full scenario shape used by the domain + persistence layer. */
export const scenarioSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  name: z.string().min(1, 'Scenario name is required'),
  description: z.string().optional(),
  status: scenarioStatusSchema,
  baselineSource: z.enum(['current', 'historical']),
  baselineDate: z.string().optional(),
  horizonStart: z.string().optional(),
  horizonEnd: z.string().optional(),
  assumptions: z.array(assumptionSchema),
  policyOverrides: policyOverridesSchema,
  costModel: costModelSchema,
  simulationVersion: z.string(),
  createdBy: z.string().optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
});

/** Input shape for creating a scenario (server assigns id/status/timestamps). */
export const createScenarioSchema = z.object({
  name: z.string().min(1, 'Scenario name is required'),
  description: z.string().optional(),
  baselineSource: z.enum(['current', 'historical']).default('current'),
  baselineDate: z.string().optional(),
  horizonStart: z.string().optional(),
  horizonEnd: z.string().optional(),
  assumptions: z.array(assumptionSchema).default([]),
  policyOverrides: policyOverridesSchema.default({}),
  costModel: costModelSchema,
});

export type ScenarioInput = z.infer<typeof scenarioSchema>;
export type CreateScenarioInput = z.infer<typeof createScenarioSchema>;
export type CostModelInput = z.infer<typeof costModelSchema>;
export type AssumptionInput = z.infer<typeof assumptionSchema>;
