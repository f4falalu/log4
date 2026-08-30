-- ============================================================================
-- DIGITAL TWIN + SIMULATION — RBAC permissions (brief §30)
-- ============================================================================
-- Adds digital_twin.read + simulation.{read,create,run,archive} to the
-- permissions catalog and wires them into the role→permission matrix.
-- Mirrors the pattern in 20260324000002_rbac_v2_schema.sql.
-- Reuses the existing RBAC system — no parallel authorization.
-- ============================================================================

BEGIN;

-- 1. Allow a new 'simulation' category on the catalog CHECK constraint
ALTER TABLE public.permissions DROP CONSTRAINT IF EXISTS permissions_category_check;
ALTER TABLE public.permissions ADD CONSTRAINT permissions_category_check CHECK (
  category IN (
    'SYSTEM', 'MASTER_DATA', 'INVENTORY', 'REQUISITION', 'INVOICE',
    'SCHEDULER', 'BATCH', 'DRIVER', 'REPORTING',
    'storefront', 'fleetops', 'driver', 'analytics', 'admin',
    'simulation'
  )
);

-- 2. Seed permissions (idempotent)
INSERT INTO public.permissions (resource, action, code, description, category)
VALUES
  ('digital_twin', 'read',    'digital_twin.read',    'View the Digital Twin map and inspect entities', 'simulation'),
  ('simulation',   'read',    'simulation.read',      'View simulation scenarios and results',          'simulation'),
  ('simulation',   'create',  'simulation.create',    'Create and edit simulation scenarios',           'simulation'),
  ('simulation',   'run',     'simulation.run',       'Run simulations',                                'simulation'),
  ('simulation',   'archive', 'simulation.archive',   'Archive simulation scenarios',                   'simulation')
ON CONFLICT (code) DO UPDATE SET
  description = EXCLUDED.description,
  category = EXCLUDED.category;

-- 3. Role → permission matrix (idempotent; ON CONFLICT DO NOTHING guards re-runs)
--    admin        → all (observe + author + run + archive)
--    ops_manager  → all (primary planner persona)
--    fleet_manager→ read + create + run + digital_twin.read (fleet scenarios)
--    viewer       → digital_twin.read + simulation.read (read-only observability)
--    driver       → none

-- admin + ops_manager → full simulation suite
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM public.roles r
CROSS JOIN public.permissions p
WHERE r.code IN ('admin', 'ops_manager')
  AND p.code IN ('digital_twin.read','simulation.read','simulation.create','simulation.run','simulation.archive')
ON CONFLICT (role_id, permission_id) DO NOTHING;

-- fleet_manager → observe + author + run
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM public.roles r
CROSS JOIN public.permissions p
WHERE r.code = 'fleet_manager'
  AND p.code IN ('digital_twin.read','simulation.read','simulation.create','simulation.run')
ON CONFLICT (role_id, permission_id) DO NOTHING;

-- viewer → read-only observability
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM public.roles r
CROSS JOIN public.permissions p
WHERE r.code = 'viewer'
  AND p.code IN ('digital_twin.read','simulation.read')
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;

DO $$ BEGIN RAISE NOTICE 'Simulation RBAC permissions seeded and mapped to roles.'; END $$;
