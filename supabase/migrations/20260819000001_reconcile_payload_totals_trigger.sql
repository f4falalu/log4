-- =====================================================================
-- Release reconciliation: restore trigger_update_payload_totals to Git
-- =====================================================================
--
-- CONTEXT
--   Release reconciliation on 2026-08-19 found that the live database
--   carries an enabled trigger on public.payload_items:
--
--     CREATE TRIGGER trigger_update_payload_totals
--       AFTER INSERT OR DELETE OR UPDATE ON public.payload_items
--       FOR EACH ROW EXECUTE FUNCTION update_payload_totals()
--
--   No file under supabase/migrations/ creates it. A grep for the trigger
--   name across all 325 migration files returns nothing. It was created
--   outside the migration chain.
--
--   Consequence: a rebuild of the database from this folder produced the
--   update_payload_totals() FUNCTION (via 20260818000006) but not the
--   TRIGGER that invokes it, so payload totals would silently stop being
--   maintained on any freshly built environment (staging, a preview
--   branch, a disaster-recovery restore).
--
--   Separately, the ledger records version 20260818000006 under the name
--   "drop_orphaned_payload_totals_trigger" while the Git file in that slot
--   is "fix_update_payload_totals_search_path" -- two different changes
--   sharing one version slot. 20260818000006 is already applied and is
--   therefore frozen: it is NOT edited here. This migration fixes forward
--   instead, which is what keeps the causal chain intact.
--
-- OUTCOME
--   Replaying supabase/migrations/ in version order now reproduces the
--   live trigger set on public.payload_items:
--     payload_volume_trigger          (20251021154000)
--     payload_items_set_workspace_trigger (20260818000001)
--     payload_items_sync_batch_programs   (20260818000004)
--     trigger_update_payload_totals       (this migration)
--
-- IDEMPOTENCE
--   Safe to run against the live database: DROP ... IF EXISTS followed by
--   CREATE re-establishes the identical definition, so applying this to
--   production is a no-op in effect.
-- =====================================================================

DROP TRIGGER IF EXISTS trigger_update_payload_totals ON public.payload_items;

CREATE TRIGGER trigger_update_payload_totals
  AFTER INSERT OR DELETE OR UPDATE ON public.payload_items
  FOR EACH ROW
  EXECUTE FUNCTION public.update_payload_totals();

COMMENT ON FUNCTION public.update_payload_totals() IS
  'Maintains payloads.total_* aggregates from payload_items. Invoked by '
  'trigger_update_payload_totals on public.payload_items, which was brought '
  'back under migration control by 20260819000001 after reconciliation found '
  'it existed live but in no migration file.';
