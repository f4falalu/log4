-- =====================================================================
-- iLMD Phase 1.2 -- Delivery cycles
-- =====================================================================
--
-- WHY
--   Consolidation needs a scope boundary. "Merge everything due for PHC Kano
--   Central" is only meaningful relative to a period, and the headline iLMD
--   metric -- Trips / Facility / Cycle -- needs a denominator.
--
--   Nothing in RouteServe expressed this. `planning_window_start/end` exists
--   but is PER BATCH, so different batches carry different windows and cannot
--   be grouped into a shared period. `recurring_schedules` describes recurrence
--   for one schedule, not a workspace-wide cycle. And `dispatch_cutoff` existed
--   only as a TypeScript field on WorkspaceSettings and a paragraph in
--   docs/GENERAL_SETTINGS_BUILD.md -- there was no column anywhere.
--
--   Cycles are explicit and ops-created (not derived from programs.sla_days),
--   because programs genuinely run on irregular calendars.
-- =====================================================================

CREATE TABLE IF NOT EXISTS public.delivery_cycles (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  cycle_start  DATE NOT NULL,
  cycle_end    DATE NOT NULL,
  -- After this instant, new demand rolls to the next cycle rather than joining
  -- this one. This is what produces the `late_requisition` exception.
  cutoff_at    TIMESTAMPTZ,
  status       TEXT NOT NULL DEFAULT 'open',
  notes        TEXT,
  created_by   UUID REFERENCES auth.users(id),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT delivery_cycles_status_check
    CHECK (status IN ('open', 'planning', 'locked', 'dispatched', 'closed')),
  CONSTRAINT delivery_cycles_range_check
    CHECK (cycle_end >= cycle_start)
);

CREATE INDEX IF NOT EXISTS idx_delivery_cycles_workspace
  ON public.delivery_cycles(workspace_id);
CREATE INDEX IF NOT EXISTS idx_delivery_cycles_window
  ON public.delivery_cycles(workspace_id, cycle_start, cycle_end);
CREATE INDEX IF NOT EXISTS idx_delivery_cycles_status
  ON public.delivery_cycles(workspace_id, status);

-- At most one cycle actively accepting demand per workspace, so "the current
-- cycle" is never ambiguous during consolidation.
CREATE UNIQUE INDEX IF NOT EXISTS uq_delivery_cycles_one_open
  ON public.delivery_cycles(workspace_id)
  WHERE status IN ('open', 'planning');

CREATE OR REPLACE FUNCTION public.delivery_cycles_touch_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS delivery_cycles_updated_at ON public.delivery_cycles;
CREATE TRIGGER delivery_cycles_updated_at
  BEFORE UPDATE ON public.delivery_cycles
  FOR EACH ROW
  EXECUTE FUNCTION public.delivery_cycles_touch_updated_at();

-- ---------------------------------------------------------------------
-- Attach the cycle to the demand and dispatch chain
-- ---------------------------------------------------------------------
ALTER TABLE public.requisitions
  ADD COLUMN IF NOT EXISTS cycle_id UUID REFERENCES public.delivery_cycles(id) ON DELETE SET NULL;
ALTER TABLE public.delivery_batches
  ADD COLUMN IF NOT EXISTS cycle_id UUID REFERENCES public.delivery_cycles(id) ON DELETE SET NULL;
ALTER TABLE public.scheduler_pre_batches
  ADD COLUMN IF NOT EXISTS cycle_id UUID REFERENCES public.delivery_cycles(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_requisitions_cycle          ON public.requisitions(cycle_id);
CREATE INDEX IF NOT EXISTS idx_delivery_batches_cycle      ON public.delivery_batches(cycle_id);
CREATE INDEX IF NOT EXISTS idx_scheduler_pre_batches_cycle ON public.scheduler_pre_batches(cycle_id);

-- ---------------------------------------------------------------------
-- RLS -- v2 convention: member reads, planner writes
-- ---------------------------------------------------------------------
ALTER TABLE public.delivery_cycles ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS delivery_cycles_select ON public.delivery_cycles;
DROP POLICY IF EXISTS delivery_cycles_insert ON public.delivery_cycles;
DROP POLICY IF EXISTS delivery_cycles_update ON public.delivery_cycles;
DROP POLICY IF EXISTS delivery_cycles_delete ON public.delivery_cycles;

CREATE POLICY delivery_cycles_select ON public.delivery_cycles
  FOR SELECT TO authenticated
  USING (public.is_workspace_member_v2(workspace_id));

CREATE POLICY delivery_cycles_insert ON public.delivery_cycles
  FOR INSERT TO authenticated
  WITH CHECK (public.has_workspace_role(workspace_id,
    ARRAY['owner', 'admin', 'ops_manager', 'fleet_manager']));

CREATE POLICY delivery_cycles_update ON public.delivery_cycles
  FOR UPDATE TO authenticated
  USING (public.has_workspace_role(workspace_id,
    ARRAY['owner', 'admin', 'ops_manager', 'fleet_manager']))
  WITH CHECK (public.has_workspace_role(workspace_id,
    ARRAY['owner', 'admin', 'ops_manager', 'fleet_manager']));

CREATE POLICY delivery_cycles_delete ON public.delivery_cycles
  FOR DELETE TO authenticated
  USING (public.has_workspace_role(workspace_id, ARRAY['owner', 'admin']));

COMMENT ON TABLE public.delivery_cycles IS
  'Shared planning period that bounds iLMD consolidation and provides the denominator for Trips/Facility/Cycle.';
COMMENT ON COLUMN public.delivery_cycles.cutoff_at IS
  'Demand arriving after this instant rolls to the next cycle; drives the late_requisition integration exception.';

-- ---------------------------------------------------------------------
-- Seed one open cycle per workspace so planning has somewhere to land.
-- Calendar month containing today, cutoff 48h before month end.
-- ---------------------------------------------------------------------
INSERT INTO public.delivery_cycles (workspace_id, name, cycle_start, cycle_end, cutoff_at, status)
SELECT
  w.id,
  to_char(date_trunc('month', CURRENT_DATE), 'YYYY-MM') || ' Cycle',
  date_trunc('month', CURRENT_DATE)::date,
  (date_trunc('month', CURRENT_DATE) + INTERVAL '1 month' - INTERVAL '1 day')::date,
  (date_trunc('month', CURRENT_DATE) + INTERVAL '1 month' - INTERVAL '1 day')::timestamptz - INTERVAL '48 hours',
  'open'
FROM public.workspaces w
WHERE NOT EXISTS (
  SELECT 1 FROM public.delivery_cycles dc
  WHERE dc.workspace_id = w.id
    AND dc.status IN ('open', 'planning')
);
