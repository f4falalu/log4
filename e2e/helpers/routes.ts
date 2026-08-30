export interface RouteDef {
  path: string;
  name: string;
  /** Text expected to appear once the route has rendered its own content. */
  expect?: RegExp;
  /** Route renders a map canvas — needs longer settle time, tolerates WebGL noise. */
  map?: boolean;
  /** Route is permission-gated; a redirect away from it is a valid outcome. */
  gated?: boolean;
}

/** Every addressable route in src/App.tsx, minus params-only and redirect-only paths. */
export const ROUTES: RouteDef[] = [
  // FleetOps
  { path: '/fleetops', name: 'FleetOps Home' },
  { path: '/fleetops/drivers', name: 'Driver Management', expect: /driver/i },
  { path: '/fleetops/batches', name: 'Batch Management', expect: /batch/i },
  { path: '/fleetops/vehicles', name: 'Vehicle Registry', expect: /vehicle/i },
  { path: '/fleetops/fleet-management', name: 'Fleet Management' },
  { path: '/fleetops/reports', name: 'Reports', expect: /report/i },

  // VLMS
  { path: '/fleetops/vlms', name: 'VLMS Dashboard' },
  { path: '/fleetops/vlms/vehicles', name: 'VLMS Vehicles' },
  { path: '/fleetops/vlms/vehicles/onboard', name: 'VLMS Vehicle Onboard' },
  { path: '/fleetops/vlms/maintenance', name: 'VLMS Maintenance' },
  { path: '/fleetops/vlms/fuel', name: 'VLMS Fuel' },
  { path: '/fleetops/vlms/assignments', name: 'VLMS Assignments' },
  { path: '/fleetops/vlms/incidents', name: 'VLMS Incidents' },
  { path: '/fleetops/vlms/inspections', name: 'VLMS Inspections' },

  // Storefront
  { path: '/storefront', name: 'Storefront Home' },
  { path: '/storefront/items', name: 'Items', expect: /item/i },
  { path: '/storefront/requisitions', name: 'Requisitions', expect: /requisition/i },
  { path: '/storefront/invoice', name: 'Invoice', expect: /invoice/i },
  { path: '/storefront/scheduler', name: 'Scheduler', expect: /schedul/i },
  { path: '/storefront/zones', name: 'Zones', expect: /zone/i },
  { path: '/storefront/facilities', name: 'Facilities', expect: /facilit/i },
  { path: '/storefront/warehouse', name: 'Warehouse', expect: /warehouse/i },
  { path: '/storefront/programs', name: 'Programs', expect: /program/i },
  { path: '/storefront/stock-reports', name: 'Stock Reports', expect: /stock/i },
  { path: '/storefront/imports', name: 'Imports', expect: /import/i },

  // Mod4
  { path: '/mod4', name: 'Mod4 Dashboard' },
  { path: '/mod4/driver', name: 'Mod4 Driver' },
  { path: '/mod4/driver/delivery', name: 'Mod4 Active Delivery' },
  { path: '/mod4/dispatcher', name: 'Mod4 Dispatcher', map: true },
  { path: '/mod4/sessions', name: 'Mod4 Sessions' },

  // Map
  { path: '/map/live', name: 'Live Map', map: true },
  { path: '/map/playback', name: 'Playback Map', map: true },

  // Dashboard (iLMD)
  { path: '/dashboard', name: 'iLMD Dashboard' },
  { path: '/dashboard/consolidation', name: 'Consolidation' },
  { path: '/dashboard/exceptions', name: 'Exceptions' },

  // Intelligence
  { path: '/intelligence', name: 'Map Intelligence', map: true },
  { path: '/intelligence/digital-twin', name: 'Digital Twin', map: true, gated: true },
  { path: '/intelligence/simulation', name: 'Simulation', map: true, gated: true },

  // Admin
  { path: '/admin/analytics', name: 'Admin Analytics', gated: true },
  { path: '/admin/sessions', name: 'Admin Sessions', gated: true },

  // Settings
  { path: '/settings/profile', name: 'Settings Profile' },
  { path: '/settings/permissions', name: 'Settings Permissions' },
  { path: '/settings/general', name: 'Settings General', gated: true },
  { path: '/settings/members', name: 'Settings Members', gated: true },
  { path: '/settings/access-control', name: 'Settings Access Control', gated: true },
  { path: '/settings/locations', name: 'Settings Locations', gated: true },
  { path: '/settings/map', name: 'Settings Map', gated: true },
  { path: '/settings/ai', name: 'Settings AI', gated: true },
  { path: '/settings/integration', name: 'Settings Integration', gated: true },
];

/** Routes that must bounce an anonymous visitor to the auth screen. */
export const PROTECTED_SAMPLE = [
  '/fleetops',
  '/storefront/requisitions',
  '/dashboard',
  '/intelligence',
  '/settings/general',
  '/admin/analytics',
];
