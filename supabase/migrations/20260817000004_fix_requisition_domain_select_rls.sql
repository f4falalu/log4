-- =====================================================================
-- Workspace isolation for requisition child tables (SELECT)
--
-- Three tables in the requisition domain have a SELECT policy of
-- `auth.role() = 'authenticated'` — i.e. ANY signed-in user can read EVERY
-- workspace's data:
--
--   requisition_items             (line items: what was requested, prices)
--   requisition_packaging         (computed packaging totals)
--   requisition_packaging_items   (per-item packaging breakdown)
--
-- Workspaces are isolated tenants (e.g. Kano and Kaduna). A member of one must
-- not be able to read another's requisition contents. The parent table is
-- already correct — `requisitions` SELECT is scoped to
-- `workspace_id IN (SELECT ... FROM workspace_members WHERE user_id = auth.uid())`
-- — so these three children are the outliers, and they leak the actual line
-- detail while the parent header stays hidden.
--
-- Fix uses the join-through-parent pattern established by
-- 20260510000005_fix_invoice_rls.sql (see invoice_line_items_select_workspace),
-- deriving the workspace from the owning requisition. None of these tables has
-- its own workspace_id column and none needs one.
--
-- Scope note: a live audit found ~58 policies repo-wide still using
-- `auth.role()`. This migration deliberately fixes only the requisition domain
-- touched by the requisition→invoice work. The rest (drivers, vehicles,
-- facilities, delivery_batches, tradeoffs, vlms_*, zone_*, user_roles, …) are
-- real but out of scope here and must be swept separately — several are read by
-- shared/global surfaces and need per-table verification, not a blanket change.
--
-- Verified before writing: `items` and `invoices` are already scoped with
-- is_workspace_member_v2; `programme_categories` has NO workspace_id column
-- (global reference data), so its permissive policy is not a tenancy leak.
-- =====================================================================

-- ---------------------------------------------------------------------
-- requisition_items
--
-- Note the other policies on this table (own-requisition INSERT/UPDATE/DELETE
-- and the owner/admin/ops_manager ALL policy) already join through
-- `requisitions`, so they stay correct and are left untouched. PostgreSQL ORs
-- permissive policies, which is why the wide SELECT policy must be REPLACED
-- rather than supplemented — adding a strict policy alongside it would change
-- nothing.
-- ---------------------------------------------------------------------

DROP POLICY IF EXISTS "Authenticated users can view requisition items" ON public.requisition_items;

CREATE POLICY "requisition_items_select_workspace"
  ON public.requisition_items
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.requisitions r
       WHERE r.id = requisition_items.requisition_id
         AND is_workspace_member_v2(r.workspace_id)
    )
  );

-- ---------------------------------------------------------------------
-- requisition_packaging
-- ---------------------------------------------------------------------

DROP POLICY IF EXISTS "Authenticated users can view requisition packaging" ON public.requisition_packaging;

CREATE POLICY "requisition_packaging_select_workspace"
  ON public.requisition_packaging
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.requisitions r
       WHERE r.id = requisition_packaging.requisition_id
         AND is_workspace_member_v2(r.workspace_id)
    )
  );

-- ---------------------------------------------------------------------
-- requisition_packaging_items
--
-- Two hops: packaging_items → requisition_packaging → requisitions.
-- ---------------------------------------------------------------------

DROP POLICY IF EXISTS "Authenticated users can view requisition packaging items" ON public.requisition_packaging_items;

CREATE POLICY "requisition_packaging_items_select_workspace"
  ON public.requisition_packaging_items
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
        FROM public.requisition_packaging rp
        JOIN public.requisitions r ON r.id = rp.requisition_id
       WHERE rp.id = requisition_packaging_items.requisition_packaging_id
         AND is_workspace_member_v2(r.workspace_id)
    )
  );
