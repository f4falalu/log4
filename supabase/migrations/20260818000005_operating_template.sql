-- =====================================================================
-- Templates -- the workspace's supply-chain operational archetype
-- =====================================================================
--
-- Chosen during organization onboarding, immediately after organization info.
-- The template dictates the operational foundation of the workspace: which
-- pipeline stages exist, which KPIs are headline, and the default consolidation
-- policy. Canonical definitions live in src/domain/templates/registry.ts.
--
-- WHY A NEW COLUMN RATHER THAN REUSING operating_model
--   `workspaces.operating_model` already exists and means FLEET OWNERSHIP
--   ('owned_fleet' | 'contracted' | 'hybrid'), is CHECK-constrained to those
--   three values, and is already a required radio group in OrganizationStep.
--   The template is an orthogonal axis -- a workspace is legitimately both
--   "iLMD" and "hybrid fleet" -- so overloading that column would conflate two
--   independent facts.
-- =====================================================================

ALTER TABLE public.workspaces
  ADD COLUMN IF NOT EXISTS operating_template TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'workspaces_operating_template_check'
  ) THEN
    ALTER TABLE public.workspaces
      ADD CONSTRAINT workspaces_operating_template_check
      CHECK (operating_template IS NULL OR operating_template IN (
        'ilmd',
        'omnichannel',
        'hub_and_spoke',
        'collaborative_3pl',
        'closed_loop'
      ));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_workspaces_operating_template
  ON public.workspaces(operating_template);

COMMENT ON COLUMN public.workspaces.operating_template IS
  'Supply-chain operational archetype (Template). Orthogonal to operating_model, which is fleet ownership.';

-- Both existing workspaces are iLMD-centric.
UPDATE public.workspaces
SET    operating_template = 'ilmd'
WHERE  operating_template IS NULL;

-- ---------------------------------------------------------------------
-- Onboarding step placement
--
-- create_organization_with_admin hardcodes onboarding_current_step = 'team' on
-- insert. That function is NOT redefined here: reproducing its ~80-line body
-- (workspace insert, owner membership, admin role, readiness row, country fan-out,
-- profile status) purely to change one literal risks drifting from the
-- authoritative definition in 20260326000008_fix_create_org_status_transition.sql.
--
-- Instead the client advances to 'template' immediately after the RPC returns,
-- via saveStepProgress in createOrganization.onSuccess -- the same mechanism every
-- other step already uses. The only exposure is a session abandoned in the
-- milliseconds between the two calls, which resumes at 'team' and skips the
-- template step; the column defaults to NULL and is treated as 'ilmd' by the
-- registry, so nothing breaks.
