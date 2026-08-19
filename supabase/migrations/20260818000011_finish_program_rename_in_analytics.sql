-- =====================================================================
-- Finish the program rename in the analytics functions
-- =====================================================================
--
-- 20260818000009 renamed facilities.programme -> program. The 20260815000001
-- wrapper definitions were subsequently restored from outside that change set
-- (their content is live but unrecorded in schema_migrations), reintroducing
-- functions that SELECT f.programme, expose a "programme" output column, and
-- take a p_programme argument.
--
-- Those functions therefore referenced a column that no longer exists and would
-- fail at runtime. Each is reproduced here from its LIVE definition with only
-- the identifiers rewritten, so behaviour is otherwise unchanged.
--
-- PostgREST resolves overloads by ARGUMENT NAME, so
-- src/integrations/supabase/analytics.ts must send "program" (not p_programme)
-- from the same commit.
-- =====================================================================

-- analytics.get_cost_by_program
DROP FUNCTION IF EXISTS analytics.get_cost_by_program(p_workspace_id uuid, p_start_date date, p_end_date date);

CREATE OR REPLACE FUNCTION analytics.get_cost_by_program(p_workspace_id uuid, p_start_date date DEFAULT NULL::date, p_end_date date DEFAULT NULL::date)
 RETURNS TABLE(program text, total_deliveries bigint, total_fuel_cost numeric, total_maintenance_cost numeric, total_cost numeric, cost_per_delivery numeric, cost_per_item numeric, cost_per_km numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'analytics', 'extensions'
AS $function$
DECLARE
  v_fuel_price NUMERIC;
BEGIN
  SELECT COALESCE(ss.value_numeric, 1.50) INTO v_fuel_price
  FROM public.system_settings ss
  WHERE ss.key = 'fuel_price_per_liter' AND ss.workspace_id IS NULL
  LIMIT 1;
  v_fuel_price := COALESCE(v_fuel_price, 1.50);

  RETURN QUERY
  WITH program_deliveries AS (
    SELECT
      f.program,
      db.id AS batch_id,
      db.total_quantity,
      db.total_distance,
      vt.id AS trip_id,
      vt.fuel_consumed
    FROM public.delivery_batches db
    CROSS JOIN LATERAL unnest(db.facility_ids) AS fac(facility_id)
    JOIN public.facilities f ON f.id = fac.facility_id
    LEFT JOIN public.vehicle_trips vt ON vt.batch_id = db.id
    WHERE db.workspace_id = p_workspace_id
      AND db.status = 'completed'
      AND f.program IS NOT NULL
      AND f.deleted_at IS NULL
      AND (p_start_date IS NULL OR db.actual_end_time::DATE >= p_start_date)
      AND (p_end_date IS NULL OR db.actual_end_time::DATE <= p_end_date)
  ),
  program_stats AS (
    SELECT
      pd.program,
      COUNT(DISTINCT pd.batch_id) AS total_dels,
      SUM(DISTINCT pd.total_quantity) AS total_qty,
      SUM(DISTINCT pd.total_distance) AS total_dist,
      COALESCE(SUM(DISTINCT pd.fuel_consumed) * v_fuel_price, 0) AS fuel_cost
    FROM program_deliveries pd
    GROUP BY pd.program
  )
  SELECT
    ps.program::TEXT,
    ps.total_dels::BIGINT,
    ROUND(ps.fuel_cost, 2),
    0::NUMERIC AS total_maintenance_cost,
    ROUND(ps.fuel_cost, 2) AS total_cost,
    ROUND(ps.fuel_cost / NULLIF(ps.total_dels, 0), 2),
    ROUND(ps.fuel_cost / NULLIF(ps.total_qty, 0), 2),
    ROUND(ps.fuel_cost / NULLIF(ps.total_dist, 0), 2)
  FROM program_stats ps
  ORDER BY ps.fuel_cost DESC;
END;
$function$
;

-- analytics.get_facility_coverage
DROP FUNCTION IF EXISTS analytics.get_facility_coverage(p_workspace_id uuid, p_start_date date, p_end_date date, p_programme text);

CREATE OR REPLACE FUNCTION analytics.get_facility_coverage(p_workspace_id uuid, p_start_date date DEFAULT NULL::date, p_end_date date DEFAULT NULL::date, p_program text DEFAULT NULL::text)
 RETURNS TABLE(total_facilities bigint, facilities_served bigint, facilities_not_served bigint, coverage_pct numeric, program text, program_total_facilities bigint, program_facilities_served bigint, program_coverage_pct numeric, unserved_facility_names text[])
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'analytics', 'extensions'
AS $function$
BEGIN
  RETURN QUERY
  WITH facilities_in_scope AS (
    -- workspace filter added: the 20260510000002 original counted facilities
    -- from every workspace, which broke Kano/Kaduna isolation.
    SELECT f.id, f.name, f.program
    FROM public.facilities f
    WHERE f.workspace_id = p_workspace_id
      AND f.deleted_at IS NULL
      AND (p_program IS NULL OR f.program = p_program)
  ),
  served_facilities AS (
    SELECT DISTINCT fac.facility_id
    FROM public.delivery_batches db
    CROSS JOIN LATERAL unnest(db.facility_ids) AS fac(facility_id)
    WHERE db.workspace_id = p_workspace_id
      AND db.status = 'completed'
      AND (p_start_date IS NULL OR db.actual_end_time::DATE >= p_start_date)
      AND (p_end_date IS NULL OR db.actual_end_time::DATE <= p_end_date)
  ),
  overall_stats AS (
    SELECT
      COUNT(f.id)::BIGINT AS total_fac,
      COUNT(sf.facility_id)::BIGINT AS served_fac,
      (COUNT(f.id) - COUNT(sf.facility_id))::BIGINT AS not_served_fac,
      ROUND((COUNT(sf.facility_id)::NUMERIC / NULLIF(COUNT(f.id), 0)) * 100, 2) AS cov_pct
    FROM facilities_in_scope f
    LEFT JOIN served_facilities sf ON f.id = sf.facility_id
  ),
  program_stats AS (
    SELECT
      f.program,
      COUNT(f.id)::BIGINT AS prog_total,
      COUNT(sf.facility_id)::BIGINT AS prog_served,
      ROUND((COUNT(sf.facility_id)::NUMERIC / NULLIF(COUNT(f.id), 0)) * 100, 2) AS prog_cov_pct
    FROM facilities_in_scope f
    LEFT JOIN served_facilities sf ON f.id = sf.facility_id
    WHERE f.program IS NOT NULL
    GROUP BY f.program
  ),
  unserved_list AS (
    SELECT ARRAY_AGG(f.name::TEXT ORDER BY f.name) AS unserved_names
    FROM facilities_in_scope f
    LEFT JOIN served_facilities sf ON f.id = sf.facility_id
    WHERE sf.facility_id IS NULL
  )
  SELECT
    os.total_fac,
    os.served_fac,
    os.not_served_fac,
    os.cov_pct,
    ps.program::TEXT,
    ps.prog_total,
    ps.prog_served,
    ps.prog_cov_pct,
    ul.unserved_names
  FROM overall_stats os
  -- LEFT JOIN (not CROSS JOIN): with no program rows the original returned
  -- zero rows and the overall coverage numbers were lost entirely.
  LEFT JOIN program_stats ps ON TRUE
  CROSS JOIN unserved_list ul
  ORDER BY ps.prog_total DESC NULLS LAST;
END;
$function$
;

-- analytics.get_program_performance
DROP FUNCTION IF EXISTS analytics.get_program_performance(p_workspace_id uuid, p_start_date date, p_end_date date);

CREATE OR REPLACE FUNCTION analytics.get_program_performance(p_workspace_id uuid, p_start_date date DEFAULT NULL::date, p_end_date date DEFAULT NULL::date)
 RETURNS TABLE(program text, total_deliveries bigint, total_facilities_served bigint, total_items_delivered bigint, avg_items_per_delivery numeric, on_time_deliveries bigint, on_time_rate_pct numeric, total_distance_km numeric, avg_distance_per_delivery_km numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'analytics', 'extensions'
AS $function$
BEGIN
  RETURN QUERY
  WITH program_deliveries AS (
    SELECT
      f.program,
      db.id AS batch_id,
      db.total_quantity,
      db.total_distance,
      CASE
        WHEN db.actual_end_time <= (db.scheduled_date + db.scheduled_time)::TIMESTAMPTZ
        THEN 1 ELSE 0
      END AS is_on_time,
      fac.facility_id
    FROM public.delivery_batches db
    CROSS JOIN LATERAL unnest(db.facility_ids) AS fac(facility_id)
    JOIN public.facilities f ON f.id = fac.facility_id
    WHERE db.workspace_id = p_workspace_id
      AND db.status = 'completed'
      AND f.program IS NOT NULL
      AND f.deleted_at IS NULL
      AND (p_start_date IS NULL OR db.actual_end_time::DATE >= p_start_date)
      AND (p_end_date IS NULL OR db.actual_end_time::DATE <= p_end_date)
  )
  SELECT
    pd.program::TEXT,
    COUNT(DISTINCT pd.batch_id)::BIGINT,
    COUNT(DISTINCT pd.facility_id)::BIGINT,
    SUM(pd.total_quantity)::BIGINT,
    ROUND(AVG(pd.total_quantity), 2),
    SUM(pd.is_on_time)::BIGINT,
    ROUND((SUM(pd.is_on_time)::NUMERIC / NULLIF(COUNT(DISTINCT pd.batch_id), 0)) * 100, 2),
    SUM(pd.total_distance)::NUMERIC,
    ROUND(AVG(pd.total_distance), 2)
  FROM program_deliveries pd
  GROUP BY pd.program
  ORDER BY COUNT(DISTINCT pd.batch_id) DESC;
END;
$function$
;

-- public.bulk_insert_facilities
DROP FUNCTION IF EXISTS public.bulk_insert_facilities(facilities jsonb);

CREATE OR REPLACE FUNCTION public.bulk_insert_facilities(facilities jsonb)
 RETURNS TABLE(inserted_count integer, failed_count integer, error_message text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _inserted INT := 0;
  _failed   INT := 0;
  _errors   TEXT[] := '{}';
  f         JSONB;
  _idx      INT := 0;
BEGIN
  FOR f IN SELECT * FROM jsonb_array_elements(facilities)
  LOOP
    _idx := _idx + 1;
    BEGIN
      INSERT INTO public.facilities (
        name, address, lat, lng, phone, contact_person, capacity,
        operating_hours, warehouse_code, state, ip_name, funding_source,
        program, pcr_service, cd4_service, type_of_service, service_zone,
        level_of_care, lga, ward, contact_name_pharmacy, designation,
        phone_pharmacy, email, storage_capacity, zone_id, workspace_id
      ) VALUES (
        COALESCE(NULLIF(TRIM(f->>'name'), ''), 'Unnamed Facility'),
        COALESCE(NULLIF(TRIM(f->>'address'), ''), ''),
        COALESCE((f->>'lat')::DECIMAL(10,8), 0),
        COALESCE((f->>'lng')::DECIMAL(11,8), 0),
        f->>'phone',
        f->>'contact_person',
        (f->>'capacity')::INT,
        f->>'operating_hours',
        f->>'warehouse_code',
        COALESCE(NULLIF(TRIM(f->>'state'), ''), 'kano'),
        f->>'ip_name',
        f->>'funding_source',
        -- 'programme' stays an accepted INPUT alias so existing spreadsheets
        -- and saved import mappings keep working.
        COALESCE(f->>'program', f->>'programme'),
        COALESCE((f->>'pcr_service')::BOOLEAN, false),
        COALESCE((f->>'cd4_service')::BOOLEAN, false),
        f->>'type_of_service',
        f->>'service_zone',
        f->>'level_of_care',
        f->>'lga',
        f->>'ward',
        f->>'contact_name_pharmacy',
        f->>'designation',
        f->>'phone_pharmacy',
        f->>'email',
        (f->>'storage_capacity')::INT,
        NULLIF(f->>'zone_id', '')::UUID,
        (f->>'workspace_id')::UUID
      );
      _inserted := _inserted + 1;
    EXCEPTION WHEN OTHERS THEN
      _failed := _failed + 1;
      IF array_length(_errors, 1) IS NULL OR array_length(_errors, 1) < 20 THEN
        _errors := array_append(_errors, 'Row ' || _idx || ': ' || SQLERRM);
      END IF;
    END;
  END LOOP;

  RETURN QUERY SELECT _inserted, _failed,
    CASE WHEN _failed > 0 THEN array_to_string(_errors, '; ') ELSE NULL::TEXT END;
END;
$function$
;

GRANT EXECUTE ON FUNCTION public.bulk_insert_facilities(jsonb) TO authenticated;

-- public.get_cost_by_program
DROP FUNCTION IF EXISTS public.get_cost_by_program(workspace_id uuid, start_date date, end_date date);

CREATE OR REPLACE FUNCTION public.get_cost_by_program(workspace_id uuid, start_date date DEFAULT NULL::date, end_date date DEFAULT NULL::date)
 RETURNS TABLE(program text, total_deliveries bigint, total_fuel_cost numeric, total_maintenance_cost numeric, total_cost numeric, cost_per_delivery numeric, cost_per_item numeric, cost_per_km numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'analytics', 'extensions'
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

-- public.get_facility_coverage
DROP FUNCTION IF EXISTS public.get_facility_coverage(workspace_id uuid, start_date date, end_date date, p_programme text);

CREATE OR REPLACE FUNCTION public.get_facility_coverage(workspace_id uuid, start_date date DEFAULT NULL::date, end_date date DEFAULT NULL::date, p_program text DEFAULT NULL::text)
 RETURNS TABLE(total_facilities bigint, facilities_served bigint, facilities_not_served bigint, coverage_pct numeric, program text, program_total_facilities bigint, program_facilities_served bigint, program_coverage_pct numeric, unserved_facility_names text[])
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'analytics', 'extensions'
AS $function$
BEGIN
  IF NOT public.is_workspace_member_v2(workspace_id) THEN
    RAISE EXCEPTION 'Access denied: not a member of this workspace';
  END IF;
  RETURN QUERY SELECT * FROM analytics.get_facility_coverage(workspace_id, start_date, end_date, p_program);
END;
$function$
;

GRANT EXECUTE ON FUNCTION public.get_facility_coverage(uuid, date, date, text) TO authenticated;

-- public.get_program_performance
DROP FUNCTION IF EXISTS public.get_program_performance(workspace_id uuid, start_date date, end_date date);

CREATE OR REPLACE FUNCTION public.get_program_performance(workspace_id uuid, start_date date DEFAULT NULL::date, end_date date DEFAULT NULL::date)
 RETURNS TABLE(program text, total_deliveries bigint, total_facilities_served bigint, total_items_delivered bigint, avg_items_per_delivery numeric, on_time_deliveries bigint, on_time_rate_pct numeric, total_distance_km numeric, avg_distance_per_delivery_km numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'analytics', 'extensions'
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
