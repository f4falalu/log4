-- =====================================================================
-- ilmd_pending_demand_v must enforce RLS
-- =====================================================================
--
-- A plain Postgres view executes with the privileges of its OWNER, so RLS on
-- the underlying tables (invoices, invoice_line_items, requisitions,
-- requisition_items) is BYPASSED. As created in 20260818000007 the view would
-- have let any authenticated user read every workspace's pending demand simply
-- by querying it without a workspace filter -- the client-side
-- .eq('workspace_id', ...) in useIlmdPlan is a convenience, never a security
-- boundary.
--
-- security_invoker makes the view run as the CALLER, so the existing
-- workspace-scoped RLS policies apply. Requires PG15+; this project is on 17.6.
--
-- Kano and Kaduna are separate tenants by design and must never see each
-- other's data, so this is load-bearing.
-- =====================================================================

ALTER VIEW public.ilmd_pending_demand_v SET (security_invoker = true);

COMMENT ON VIEW public.ilmd_pending_demand_v IS
  'Unbatched demand per (facility, program): the input to iLMD consolidation. '
  'Weight/volume are already multiplied by quantity. '
  'security_invoker=true so the caller''s RLS applies -- do not remove.';
