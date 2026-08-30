/**
 * Operating Templates — supply-chain operational archetypes.
 *
 * A template is chosen during organization onboarding and dictates the
 * operational foundation of the workspace: which pipeline stages exist, which
 * KPIs are headline, and what the default consolidation policy is. It is not a
 * cosmetic label.
 *
 * Framework-free by contract, like the rest of src/domain: no React, no
 * Supabase. The onboarding UI and the workspace settings layer both read from
 * here so there is exactly one definition of each archetype.
 *
 * NOTE ON NAMING
 *   `workspaces.operating_model` already exists and means something different --
 *   fleet ownership (owned_fleet | contracted | hybrid), CHECK-constrained, and
 *   already a required radio group in OrganizationStep. Templates are an
 *   orthogonal axis: a workspace is legitimately both "iLMD" and "hybrid fleet".
 *   The template therefore persists to `workspaces.operating_template`.
 */

import type { ConsolidationPolicy } from '../ilmd/types';

export type OperatingTemplateId =
  | 'ilmd'
  | 'omnichannel'
  | 'hub_and_spoke'
  | 'collaborative_3pl'
  | 'closed_loop';

/** Feature areas a template can switch on. Consumed by nav and page gating. */
export type TemplateModule =
  | 'consolidation'
  | 'integration_scorecard'
  | 'cycles'
  | 'reverse_logistics'
  | 'store_fulfilment'
  | 'hub_transfers'
  | 'carrier_management';

export interface TemplateKpi {
  key: string;
  label: string;
  /** Why this KPI is the one that tells you the model is working. */
  rationale: string;
}

export interface OperatingTemplate {
  id: OperatingTemplateId;
  label: string;
  tagline: string;
  description: string;
  /** The defining operational characteristics, shown as bullets during onboarding. */
  characteristics: string[];
  /** lucide-react icon name, resolved by the UI layer. */
  iconName: string;
  headlineKpis: TemplateKpi[];
  modules: TemplateModule[];
  /** Overrides layered onto DEFAULT_CONSOLIDATION_POLICY when this template is active. */
  defaultConsolidationPolicy?: Partial<ConsolidationPolicy>;
  /**
   * Only iLMD is built end-to-end. The rest are registered so the archetype
   * vocabulary is real and selectable later, and render as unavailable.
   */
  implemented: boolean;
}

export const OPERATING_TEMPLATES: OperatingTemplate[] = [
  {
    id: 'ilmd',
    label: 'Integrated Last-Mile Delivery',
    tagline: 'Consolidate program deliveries into one coordinated last mile',
    description:
      'Merges previously siloed program deliveries into a single coordinated last-mile ' +
      'operating model: shared planning, shared routes, shared vehicles and shared ' +
      'delivery cycles. Facility demand is consolidated before routing, so a facility ' +
      'due four programs this cycle receives one visit, not four.',
    characteristics: [
      'Consolidates demand across programs before routing',
      'One facility, one consolidated stop per cycle',
      'Shared vehicles carry multiple programs, with load composition tracked',
      'Explains every integration failure rather than only scoring it',
    ],
    iconName: 'Combine',
    headlineKpis: [
      {
        key: 'trips_per_facility_per_cycle',
        label: 'Trips / Facility / Cycle',
        rationale:
          'The single number that says whether integration is working. Target 1.0.',
      },
      {
        key: 'combined_delivery_rate',
        label: 'Combined Delivery Rate',
        rationale: 'Share of facilities whose demand landed in a single visit.',
      },
      {
        key: 'multi_program_stops',
        label: 'Multi-Program Stops',
        rationale: 'Share of stops actually carrying more than one program.',
      },
    ],
    modules: ['consolidation', 'integration_scorecard', 'cycles'],
    implemented: true,
  },
  {
    id: 'omnichannel',
    label: 'Omnichannel Integration',
    tagline: 'Unify inventory across stores, warehouses and online',
    description:
      'Unifies inventory tracking across physical stores, warehouses and online ' +
      'platforms, enabling flexible fulfilment such as buy-online-pick-up-in-store, ' +
      'and treating retail shelves as secondary fulfilment nodes.',
    characteristics: [
      'Single inventory view across every channel',
      'Store shelves act as secondary fulfilment nodes',
      'Supports BOPIS and ship-from-store',
    ],
    iconName: 'Store',
    headlineKpis: [
      {
        key: 'inventory_visibility',
        label: 'Inventory Visibility',
        rationale: 'Share of stock accurately reflected across all channels.',
      },
      {
        key: 'stockout_rate',
        label: 'Stockout Rate',
        rationale: 'Whether unified visibility is actually preventing stockouts.',
      },
    ],
    modules: ['store_fulfilment'],
    implemented: false,
  },
  {
    id: 'hub_and_spoke',
    label: 'Hub-and-Spoke',
    tagline: 'Consolidate through a central hub, then distribute regionally',
    description:
      'Channels inventory through a centralised mega-hub before routing to regional ' +
      'spokes, maximising long-haul efficiency through full truckload shipping and ' +
      'lowering warehousing cost by consolidating stock in fewer locations.',
    characteristics: [
      'Central hub consolidates before regional distribution',
      'Optimises for full truckload on long-haul legs',
      'Fewer, larger inventory positions',
    ],
    iconName: 'Network',
    headlineKpis: [
      {
        key: 'truckload_utilization',
        label: 'Truckload Utilization',
        rationale: 'Long-haul efficiency is the whole point of the model.',
      },
      {
        key: 'hub_dwell_time',
        label: 'Hub Dwell Time',
        rationale: 'Consolidation gains are lost if freight sits at the hub.',
      },
    ],
    modules: ['hub_transfers'],
    implemented: false,
  },
  {
    id: 'collaborative_3pl',
    label: 'Collaborative Network (3PL/4PL)',
    tagline: 'Outsource delivery to third- and fourth-party providers',
    description:
      'Outsources logistics and last-mile operations to specialised third- or ' +
      'fourth-party providers, granting access to established transportation networks ' +
      'without capital investment and flexing capacity with seasonal volume.',
    characteristics: [
      'Capacity scales without owning vehicles',
      'Performance managed by carrier rather than by driver',
      'Cost is contractual rather than operational',
    ],
    iconName: 'Handshake',
    headlineKpis: [
      {
        key: 'cost_per_delivery',
        label: 'Cost per Delivery',
        rationale: 'The contract is the lever, so unit cost is the headline.',
      },
      {
        key: 'carrier_otif',
        label: 'Carrier OTIF',
        rationale: 'Service quality you do not directly control must be measured.',
      },
    ],
    modules: ['carrier_management'],
    implemented: false,
  },
  {
    id: 'closed_loop',
    label: 'Closed-Loop (Reverse Logistics)',
    tagline: 'Fold returns, recovery and reuse into the forward chain',
    description:
      'Integrates returns, recycling and refurbishment directly into the forward ' +
      'supply chain, handling last-mile pickup of used goods alongside standard ' +
      'deliveries to reduce waste and disposal cost.',
    characteristics: [
      'Pickups ride along with deliveries on the same route',
      'Recovered goods re-enter the forward chain',
      'Disposal and restocking cost fall together',
    ],
    iconName: 'Recycle',
    headlineKpis: [
      {
        key: 'recovery_rate',
        label: 'Recovery Rate',
        rationale: 'Share of recoverable goods actually collected.',
      },
      {
        key: 'backhaul_utilization',
        label: 'Backhaul Utilization',
        rationale: 'Whether return legs are earning their keep.',
      },
    ],
    modules: ['reverse_logistics'],
    implemented: false,
  },
];

export const DEFAULT_OPERATING_TEMPLATE: OperatingTemplateId = 'ilmd';

const BY_ID = new Map<OperatingTemplateId, OperatingTemplate>(
  OPERATING_TEMPLATES.map((t) => [t.id, t]),
);

export function getOperatingTemplate(
  id: OperatingTemplateId | string | null | undefined,
): OperatingTemplate | undefined {
  if (!id) return undefined;
  return BY_ID.get(id as OperatingTemplateId);
}

export function isOperatingTemplateId(value: unknown): value is OperatingTemplateId {
  return typeof value === 'string' && BY_ID.has(value as OperatingTemplateId);
}

/** Templates a workspace may actually select today. */
export function getSelectableTemplates(): OperatingTemplate[] {
  return OPERATING_TEMPLATES.filter((t) => t.implemented);
}

/** Is a feature area active for the workspace's template? */
export function templateHasModule(
  id: OperatingTemplateId | string | null | undefined,
  moduleName: TemplateModule,
): boolean {
  const template = getOperatingTemplate(id);
  return !!template && template.modules.includes(moduleName);
}
