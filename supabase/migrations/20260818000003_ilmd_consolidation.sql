-- =====================================================================
-- iLMD Phase 1.3 -- Demand -> Requirement -> Integrated Plan
-- =====================================================================
--
--   Program -> Demand -> Delivery Requirement -> Integrated Delivery Plan
--            -> Route -> Batch -> Vehicle
--
-- Consolidation happens BEFORE routing: the plan produces one consolidated stop
-- per facility per cycle, and routing then treats it as a single stop. Programs
-- never dictate routing -- that decision stands.
--
-- The engine that populates these tables is framework-free TypeScript in
-- src/domain/ilmd (never imports React or Supabase), matching the existing
-- src/domain contract.
-- =====================================================================

-- ---------------------------------------------------------------------
-- delivery_requirements -- the atom of consolidation.
-- One row per (facility, program, cycle), aggregated from the consignments
-- written by migration 20260818000001.
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.delivery_requirements (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id          UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  cycle_id              UUID NOT NULL REFERENCES public.delivery_cycles(id) ON DELETE CASCADE,
  facility_id           UUID NOT NULL REFERENCES public.facilities(id) ON DELETE CASCADE,
  program_id            UUID REFERENCES public.programs(id) ON DELETE SET NULL,
  source_requisition_id UUID REFERENCES public.requisitions(id) ON DELETE SET NULL,
  source_invoice_id     UUID REFERENCES public.invoices(id) ON DELETE SET NULL,

  packages              INTEGER NOT NULL DEFAULT 0,
  weight_kg             NUMERIC(12,3) NOT NULL DEFAULT 0,
  volume_m3             NUMERIC(12,4) NOT NULL DEFAULT 0,
  slot_demand           NUMERIC(10,4) NOT NULL DEFAULT 0,

  -- Denormalised from programs so the engine can evaluate eligibility without
  -- a join, and so a later program edit cannot silently rewrite history.
  requires_cold_chain   BOOLEAN NOT NULL DEFAULT FALSE,
  priority_tier         TEXT,
  due_by                DATE,

  status                TEXT NOT NULL DEFAULT 'pending',
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT delivery_requirements_status_check
    CHECK (status IN ('pending', 'consolidated', 'deferred', 'excluded')),
  CONSTRAINT delivery_requirements_priority_check
    CHECK (priority_tier IS NULL OR priority_tier IN ('LOW', 'NORMAL', 'HIGH', 'CRITICAL'))
);

CREATE INDEX IF NOT EXISTS idx_delivery_requirements_cycle
  ON public.delivery_requirements(cycle_id);
CREATE INDEX IF NOT EXISTS idx_delivery_requirements_facility
  ON public.delivery_requirements(cycle_id, facility_id);
CREATE INDEX IF NOT EXISTS idx_delivery_requirements_program
  ON public.delivery_requirements(cycle_id, program_id);
CREATE INDEX IF NOT EXISTS idx_delivery_requirements_workspace
  ON public.delivery_requirements(workspace_id);

-- ---------------------------------------------------------------------
-- integrated_delivery_plans -- one consolidation run over a cycle.
-- input_hash makes the run reproducible, matching simulation_runs.
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.integrated_delivery_plans (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id   UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  cycle_id       UUID NOT NULL REFERENCES public.delivery_cycles(id) ON DELETE CASCADE,
  status         TEXT NOT NULL DEFAULT 'draft',
  engine_version TEXT NOT NULL,
  input_hash     TEXT,
  -- Scorecard output: integration / efficiency / performance, plus the
  -- fragmented counterfactual it was measured against.
  metrics        JSONB NOT NULL DEFAULT '{}'::jsonb,
  warnings       TEXT[] NOT NULL DEFAULT '{}',
  created_by     UUID REFERENCES auth.users(id),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT integrated_delivery_plans_status_check
    CHECK (status IN ('draft', 'active', 'superseded', 'discarded'))
);

CREATE INDEX IF NOT EXISTS idx_integrated_plans_cycle
  ON public.integrated_delivery_plans(cycle_id);
CREATE INDEX IF NOT EXISTS idx_integrated_plans_workspace
  ON public.integrated_delivery_plans(workspace_id);

-- One active plan per cycle, so "the plan" is unambiguous.
CREATE UNIQUE INDEX IF NOT EXISTS uq_integrated_plans_one_active
  ON public.integrated_delivery_plans(cycle_id)
  WHERE status = 'active';

-- ---------------------------------------------------------------------
-- integrated_stops -- THE core iLMD event.
-- Four program requirements at one facility collapse into one row here, and
-- that facility appears exactly once on the route.
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.integrated_stops (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id             UUID NOT NULL REFERENCES public.integrated_delivery_plans(id) ON DELETE CASCADE,
  workspace_id        UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  facility_id         UUID NOT NULL REFERENCES public.facilities(id) ON DELETE CASCADE,

  program_ids         UUID[] NOT NULL DEFAULT '{}',
  requirement_ids     UUID[] NOT NULL DEFAULT '{}',

  packages            INTEGER NOT NULL DEFAULT 0,
  weight_kg           NUMERIC(12,3) NOT NULL DEFAULT 0,
  volume_m3           NUMERIC(12,4) NOT NULL DEFAULT 0,
  slot_demand         NUMERIC(10,4) NOT NULL DEFAULT 0,

  -- Generated so it can never drift from program_ids.
  is_multi_program    BOOLEAN GENERATED ALWAYS AS (COALESCE(array_length(program_ids, 1), 0) > 1) STORED,

  requires_cold_chain BOOLEAN NOT NULL DEFAULT FALSE,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT integrated_stops_unique_facility UNIQUE (plan_id, facility_id)
);

CREATE INDEX IF NOT EXISTS idx_integrated_stops_plan
  ON public.integrated_stops(plan_id);
CREATE INDEX IF NOT EXISTS idx_integrated_stops_facility
  ON public.integrated_stops(facility_id);
CREATE INDEX IF NOT EXISTS idx_integrated_stops_programs
  ON public.integrated_stops USING GIN (program_ids);

-- ---------------------------------------------------------------------
-- integration_exceptions -- "Why isn't this integrated?"
-- Every requirement the engine could not merge produces a typed row, so the
-- system explains integration failure rather than only reporting a percentage.
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.integration_exceptions (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id            UUID NOT NULL REFERENCES public.integrated_delivery_plans(id) ON DELETE CASCADE,
  workspace_id       UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  facility_id        UUID NOT NULL REFERENCES public.facilities(id) ON DELETE CASCADE,
  requirement_ids    UUID[] NOT NULL DEFAULT '{}',
  program_ids        UUID[] NOT NULL DEFAULT '{}',

  reason             TEXT NOT NULL,
  detail             JSONB NOT NULL DEFAULT '{}'::jsonb,
  recommended_action TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT integration_exceptions_reason_check CHECK (reason IN (
    'late_requisition',
    'insufficient_stock',
    'incompatible_storage',
    'vehicle_capacity',
    'cold_chain',
    'different_cycle',
    'route_duration',
    'emergency_order',
    'facility_inaccessible',
    'program_policy'
  ))
);

CREATE INDEX IF NOT EXISTS idx_integration_exceptions_plan
  ON public.integration_exceptions(plan_id);
CREATE INDEX IF NOT EXISTS idx_integration_exceptions_facility
  ON public.integration_exceptions(plan_id, facility_id);
CREATE INDEX IF NOT EXISTS idx_integration_exceptions_reason
  ON public.integration_exceptions(workspace_id, reason);

-- ---------------------------------------------------------------------
-- updated_at triggers (reuses the helper from 20260818000002)
-- ---------------------------------------------------------------------
DROP TRIGGER IF EXISTS delivery_requirements_updated_at ON public.delivery_requirements;
CREATE TRIGGER delivery_requirements_updated_at
  BEFORE UPDATE ON public.delivery_requirements
  FOR EACH ROW EXECUTE FUNCTION public.delivery_cycles_touch_updated_at();

DROP TRIGGER IF EXISTS integrated_delivery_plans_updated_at ON public.integrated_delivery_plans;
CREATE TRIGGER integrated_delivery_plans_updated_at
  BEFORE UPDATE ON public.integrated_delivery_plans
  FOR EACH ROW EXECUTE FUNCTION public.delivery_cycles_touch_updated_at();

-- =====================================================================
-- RLS -- member reads, planner writes (mirrors 20260801000001)
-- =====================================================================
ALTER TABLE public.delivery_requirements     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.integrated_delivery_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.integrated_stops          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.integration_exceptions    ENABLE ROW LEVEL SECURITY;

-- delivery_requirements -------------------------------------------------
DROP POLICY IF EXISTS delivery_requirements_select ON public.delivery_requirements;
DROP POLICY IF EXISTS delivery_requirements_insert ON public.delivery_requirements;
DROP POLICY IF EXISTS delivery_requirements_update ON public.delivery_requirements;
DROP POLICY IF EXISTS delivery_requirements_delete ON public.delivery_requirements;

CREATE POLICY delivery_requirements_select ON public.delivery_requirements
  FOR SELECT TO authenticated
  USING (public.is_workspace_member_v2(workspace_id));
CREATE POLICY delivery_requirements_insert ON public.delivery_requirements
  FOR INSERT TO authenticated
  WITH CHECK (public.has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager','fleet_manager']));
CREATE POLICY delivery_requirements_update ON public.delivery_requirements
  FOR UPDATE TO authenticated
  USING (public.has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager','fleet_manager']))
  WITH CHECK (public.has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager','fleet_manager']));
CREATE POLICY delivery_requirements_delete ON public.delivery_requirements
  FOR DELETE TO authenticated
  USING (public.has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager','fleet_manager']));

-- integrated_delivery_plans ---------------------------------------------
DROP POLICY IF EXISTS integrated_delivery_plans_select ON public.integrated_delivery_plans;
DROP POLICY IF EXISTS integrated_delivery_plans_insert ON public.integrated_delivery_plans;
DROP POLICY IF EXISTS integrated_delivery_plans_update ON public.integrated_delivery_plans;
DROP POLICY IF EXISTS integrated_delivery_plans_delete ON public.integrated_delivery_plans;

CREATE POLICY integrated_delivery_plans_select ON public.integrated_delivery_plans
  FOR SELECT TO authenticated
  USING (public.is_workspace_member_v2(workspace_id));
CREATE POLICY integrated_delivery_plans_insert ON public.integrated_delivery_plans
  FOR INSERT TO authenticated
  WITH CHECK (public.has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager','fleet_manager']));
CREATE POLICY integrated_delivery_plans_update ON public.integrated_delivery_plans
  FOR UPDATE TO authenticated
  USING (public.has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager','fleet_manager']))
  WITH CHECK (public.has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager','fleet_manager']));
CREATE POLICY integrated_delivery_plans_delete ON public.integrated_delivery_plans
  FOR DELETE TO authenticated
  USING (public.has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager','fleet_manager']));

-- integrated_stops -------------------------------------------------------
DROP POLICY IF EXISTS integrated_stops_select ON public.integrated_stops;
DROP POLICY IF EXISTS integrated_stops_insert ON public.integrated_stops;
DROP POLICY IF EXISTS integrated_stops_update ON public.integrated_stops;
DROP POLICY IF EXISTS integrated_stops_delete ON public.integrated_stops;

CREATE POLICY integrated_stops_select ON public.integrated_stops
  FOR SELECT TO authenticated
  USING (public.is_workspace_member_v2(workspace_id));
CREATE POLICY integrated_stops_insert ON public.integrated_stops
  FOR INSERT TO authenticated
  WITH CHECK (public.has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager','fleet_manager']));
CREATE POLICY integrated_stops_update ON public.integrated_stops
  FOR UPDATE TO authenticated
  USING (public.has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager','fleet_manager']))
  WITH CHECK (public.has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager','fleet_manager']));
CREATE POLICY integrated_stops_delete ON public.integrated_stops
  FOR DELETE TO authenticated
  USING (public.has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager','fleet_manager']));

-- integration_exceptions -------------------------------------------------
DROP POLICY IF EXISTS integration_exceptions_select ON public.integration_exceptions;
DROP POLICY IF EXISTS integration_exceptions_insert ON public.integration_exceptions;
DROP POLICY IF EXISTS integration_exceptions_update ON public.integration_exceptions;
DROP POLICY IF EXISTS integration_exceptions_delete ON public.integration_exceptions;

CREATE POLICY integration_exceptions_select ON public.integration_exceptions
  FOR SELECT TO authenticated
  USING (public.is_workspace_member_v2(workspace_id));
CREATE POLICY integration_exceptions_insert ON public.integration_exceptions
  FOR INSERT TO authenticated
  WITH CHECK (public.has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager','fleet_manager']));
CREATE POLICY integration_exceptions_update ON public.integration_exceptions
  FOR UPDATE TO authenticated
  USING (public.has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager','fleet_manager']))
  WITH CHECK (public.has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager','fleet_manager']));
CREATE POLICY integration_exceptions_delete ON public.integration_exceptions
  FOR DELETE TO authenticated
  USING (public.has_workspace_role(workspace_id, ARRAY['owner','admin','ops_manager','fleet_manager']));

COMMENT ON TABLE public.integrated_stops IS
  'The core iLMD event: N program requirements at one facility collapsed into one consolidated stop.';
COMMENT ON TABLE public.integration_exceptions IS
  'Typed explanation for every requirement that could not be consolidated, with a recommended action.';
