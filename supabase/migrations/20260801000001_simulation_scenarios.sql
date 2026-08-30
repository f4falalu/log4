-- ============================================================================
-- DIGITAL TWIN + SIMULATION WORKSPACE — Scenario & Run persistence
-- ============================================================================
-- Durable, workspace-scoped, auditable scenario domain for the deterministic
-- Simulation engine. Simulation NEVER mutates operational tables — it only
-- writes to these simulation_* tables (brief §2, §31, §32).
--
-- Conventions followed (house style):
--   * TEXT + CHECK constraints (not native enums)
--   * workspace_id + is_workspace_member_v2() 4-policy RLS
--   * writes gated by has_workspace_role() (planners: owner/admin/ops_manager/fleet_manager)
--   * update_updated_at_column() trigger, idempotent guards
-- ============================================================================

DO $$ BEGIN RAISE NOTICE 'Creating simulation scenario tables...'; END $$;

-- ============================================================================
-- 1. simulation_scenarios — a durable what-if scenario
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.simulation_scenarios (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','ready','running','completed','failed','archived')),
  -- Baseline provenance — where "reality" was captured from (brief §13)
  baseline_source TEXT NOT NULL DEFAULT 'current'
    CHECK (baseline_source IN ('current','historical')),
  baseline_snapshot JSONB,          -- frozen twin reference so results don't drift (§19)
  baseline_date DATE,
  -- Simulation horizon
  horizon_start DATE,
  horizon_end DATE,
  -- Commercial cost model (contract type + rates), validated client-side via Zod
  cost_model JSONB NOT NULL DEFAULT '{}'::jsonb,
  simulation_version TEXT NOT NULL DEFAULT 'v1',
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.simulation_scenarios IS
  'What-if simulation scenarios. Sandboxed copies of the Digital Twin baseline; never applied to production in this phase.';
COMMENT ON COLUMN public.simulation_scenarios.baseline_snapshot IS
  'Frozen reference/snapshot of the twin at scenario creation, for reproducibility (brief §13, §19).';

CREATE INDEX IF NOT EXISTS idx_sim_scenarios_workspace ON public.simulation_scenarios(workspace_id);
CREATE INDEX IF NOT EXISTS idx_sim_scenarios_workspace_status ON public.simulation_scenarios(workspace_id, status);

-- ============================================================================
-- 2. scenario_assumptions — extensible key/scope/value assumption model (§12)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.scenario_assumptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  scenario_id UUID NOT NULL REFERENCES public.simulation_scenarios(id) ON DELETE CASCADE,
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  key TEXT NOT NULL,                 -- e.g. fuel_price, delivery_frequency_days, demand_multiplier
  scope TEXT NOT NULL DEFAULT 'workspace'
    CHECK (scope IN ('workspace','program','zone','service_area','facility_type','facility','vehicle_type','route')),
  scope_id TEXT,                     -- NULL when scope = workspace
  value NUMERIC,                     -- numeric assumptions
  value_text TEXT,                   -- categorical assumptions (e.g. route_policy)
  unit TEXT,                         -- e.g. NGN/L, days, %
  source TEXT NOT NULL DEFAULT 'user'
    CHECK (source IN ('user','baseline','historical','provider')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.scenario_assumptions IS
  'Typed, scoped assumption overrides for a scenario (brief §12). Every value carries a unit + source for provenance.';

CREATE INDEX IF NOT EXISTS idx_scenario_assumptions_scenario ON public.scenario_assumptions(scenario_id);
CREATE INDEX IF NOT EXISTS idx_scenario_assumptions_workspace ON public.scenario_assumptions(workspace_id);

-- ============================================================================
-- 3. scenario_policy_overrides — baseline-inherited or scenario-overridden policy (§14)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.scenario_policy_overrides (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  scenario_id UUID NOT NULL REFERENCES public.simulation_scenarios(id) ON DELETE CASCADE,
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  policy_key TEXT NOT NULL,          -- deliveryFrequencyDays, maxRouteDurationHours, ...
  value JSONB NOT NULL,
  inherited BOOLEAN NOT NULL DEFAULT false,  -- true = came from baseline, false = scenario override
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.scenario_policy_overrides IS
  'Policy values for a scenario. inherited=true rows come from the baseline PolicySet; false rows are explicit overrides (brief §14).';

CREATE INDEX IF NOT EXISTS idx_scenario_policy_overrides_scenario ON public.scenario_policy_overrides(scenario_id);

-- ============================================================================
-- 4. simulation_runs — immutable, auditable run record (§19, §32)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.simulation_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  scenario_id UUID NOT NULL REFERENCES public.simulation_scenarios(id) ON DELETE CASCADE,
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  simulation_version TEXT NOT NULL DEFAULT 'v1',
  input_hash TEXT NOT NULL,          -- deterministic hash of (snapshot + assumptions + policies + cost model)
  status TEXT NOT NULL DEFAULT 'completed'
    CHECK (status IN ('running','completed','failed')),
  result JSONB,                      -- full SimulationResult (nested)
  metrics JSONB,                     -- normalized searchable KPIs (total_cost, trips, distance_km, ...)
  warnings JSONB NOT NULL DEFAULT '[]'::jsonb,
  run_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  run_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  duration_ms INTEGER
);

COMMENT ON TABLE public.simulation_runs IS
  'One record per simulation execution. Preserves who/when/version/input_hash/result for auditability & reproducibility (brief §19, §32).';

CREATE INDEX IF NOT EXISTS idx_simulation_runs_scenario ON public.simulation_runs(scenario_id, run_at DESC);
CREATE INDEX IF NOT EXISTS idx_simulation_runs_workspace ON public.simulation_runs(workspace_id);
CREATE INDEX IF NOT EXISTS idx_simulation_runs_input_hash ON public.simulation_runs(input_hash);

-- ============================================================================
-- 5. updated_at trigger (reuse existing helper)
-- ============================================================================
DROP TRIGGER IF EXISTS update_simulation_scenarios_updated_at ON public.simulation_scenarios;
CREATE TRIGGER update_simulation_scenarios_updated_at
  BEFORE UPDATE ON public.simulation_scenarios
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- ============================================================================
-- 6. RLS — workspace isolation (read: any member; write: planners)
-- ============================================================================
ALTER TABLE public.simulation_scenarios      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scenario_assumptions      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scenario_policy_overrides ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.simulation_runs           ENABLE ROW LEVEL SECURITY;

-- Planner roles allowed to create/run/modify scenarios
-- (owner/admin/ops_manager/fleet_manager — fleet managers plan fleet scenarios)
DO $$
DECLARE
  t TEXT;
  tables TEXT[] := ARRAY[
    'simulation_scenarios',
    'scenario_assumptions',
    'scenario_policy_overrides',
    'simulation_runs'
  ];
BEGIN
  FOREACH t IN ARRAY tables LOOP
    -- SELECT: any workspace member
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_select', t);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (is_workspace_member_v2(workspace_id))',
      t || '_select', t);

    -- INSERT
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_insert', t);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR INSERT TO authenticated WITH CHECK (has_workspace_role(workspace_id, ARRAY[''owner'',''admin'',''ops_manager'',''fleet_manager'']))',
      t || '_insert', t);

    -- UPDATE
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_update', t);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR UPDATE TO authenticated USING (has_workspace_role(workspace_id, ARRAY[''owner'',''admin'',''ops_manager'',''fleet_manager''])) WITH CHECK (has_workspace_role(workspace_id, ARRAY[''owner'',''admin'',''ops_manager'',''fleet_manager'']))',
      t || '_update', t);

    -- DELETE
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_delete', t);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR DELETE TO authenticated USING (has_workspace_role(workspace_id, ARRAY[''owner'',''admin'',''ops_manager'',''fleet_manager'']))',
      t || '_delete', t);
  END LOOP;
END $$;

DO $$ BEGIN RAISE NOTICE 'Simulation scenario tables created with workspace-isolation RLS.'; END $$;
