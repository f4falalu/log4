-- =====================================================================
-- Analytics wrappers: rename the "programme" output column to "program"
-- =====================================================================
--
-- 20260818000009 renamed the facilities column and the get_facility_coverage
-- argument, but these two wrappers expose "programme" as a RETURNS TABLE column
-- name. Column names live in proargnames, not prosrc, so a prosrc scan misses
-- them -- which is exactly how they were nearly left behind.
--
-- Both are reproduced from their DEPLOYED definitions so behaviour is preserved
-- exactly; only the column name changes, plus the same schema-qualification fix
-- applied in 20260818000006 (each sets search_path TO '' while calling
-- is_workspace_member_v2 unqualified, which would fail at runtime).
--
-- src/types/index.ts (ProgramPerformance, CostByProgram) and
-- src/integrations/supabase/analytics.ts must ship in the same commit.
--
-- The return type changes, so each function is dropped before recreation.
-- =====================================================================

DROP FUNCTION IF EXISTS public.get_program_performance(uuid, date, date);

CREATE OR REPLACE FUNCTION public.get_program_performance(workspace_id uuid, start_date date DEFAULT NULL::date, end_date date DEFAULT NULL::date)
 RETURNS TABLE(program text, total_deliveries bigint, total_facilities_served bigint, total_items_delivered bigint, avg_items_per_delivery numeric, on_time_rate numeric, avg_completion_hours numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  IF NOT public.is_workspace_member_v2(workspace_id) THEN
    RAISE EXCEPTION 'Access denied: not a member of this workspace';
  END IF;
  RETURN QUERY SELECT * FROM analytics.get_program_performance(workspace_id, start_date, end_date);
END;
$function$
;

GRANT EXECUTE ON FUNCTION public.get_program_performance(uuid, date, date) TO authenticated;

DROP FUNCTION IF EXISTS public.get_cost_by_program(uuid, date, date);

CREATE OR REPLACE FUNCTION public.get_cost_by_program(workspace_id uuid, start_date date DEFAULT NULL::date, end_date date DEFAULT NULL::date)
 RETURNS TABLE(program text, total_batches bigint, total_items bigint, total_distance_km numeric, total_fuel_cost numeric, total_operational_cost numeric, total_cost numeric, cost_per_item numeric, cost_per_km numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  IF NOT public.is_workspace_member_v2(workspace_id) THEN
    RAISE EXCEPTION 'Access denied: not a member of this workspace';
  END IF;
  RETURN QUERY SELECT * FROM analytics.get_cost_by_program(workspace_id, start_date, end_date);
END;
$function$
;

GRANT EXECUTE ON FUNCTION public.get_cost_by_program(uuid, date, date) TO authenticated;
