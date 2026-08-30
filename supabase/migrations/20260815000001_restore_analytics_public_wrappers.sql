-- Restore the public.* analytics RPC wrappers and the missing analytics.*
-- resource-utilization functions.
--
-- Symptoms (FleetOps dashboard console):
--   404 on rpc/get_top_vehicles_by_ontime, get_vehicles_needing_maintenance,
--       get_vehicle_costs, get_top_drivers, get_driver_costs,
--       get_route_efficiency, get_program_performance, get_facility_coverage,
--       get_driver_utilization, get_vehicle_payload_utilization,
--       get_cost_by_program
--   400 on rpc/get_low_stock_alerts
--
-- Root cause:
--   1. PostgREST only exposes the `public` schema. The public wrappers for the
--      analytics functions were last defined by
--      20260510000008_fix_analytics_membership_checks_and_matviews.sql. That
--      migration never reached this database — the only public wrappers present
--      are the ones created by the two most recent analytics migrations
--      (20260516000002 -> public.get_dashboard_summary, 20260614000002 -> the
--      five stock functions). Everything else resolves to PGRST202 / 404.
--
--   2. 20260516000002 restored ten analytics.* functions but not the six
--      resource-utilization ones (payload utilization, driver utilization,
--      route efficiency, program performance, facility coverage, cost by
--      program). Those were wiped by the CASCADE drops in 20260516000001 and
--      never came back, so the wrappers had nothing to delegate to either.
--
--   3. get_low_stock_alerts exists but always errors. 20260510000006
--      reintroduced a bug that 20260510000003 had explicitly fixed: it calls
--      unnest(db.facility_ids) in the SELECT list alongside AVG(...) with a
--      GROUP BY, which Postgres rejects because set-returning functions are
--      evaluated after aggregation. 20260614000002 carried the regression
--      forward. Its return shape had also drifted away from the LowStockAlert
--      type the UI reads (src/types/index.ts).
--
-- This migration is idempotent and safe to re-run. Return shapes are pinned to
-- the TypeScript contracts in src/types/index.ts and
-- src/integrations/supabase/analytics.ts; wrapper argument NAMES matter because
-- PostgREST resolves overloads by named arguments.

-- ============================================================================
-- 1. RESTORE MISSING analytics.* RESOURCE-UTILIZATION FUNCTIONS
--    Bodies taken from the last known-good definitions:
--      20260510000003 -> driver utilization, vehicle payload utilization
--      20260510000004 -> route efficiency (ROUND numeric cast fix)
--      20260510000002 -> program performance, facility coverage, cost by program
--    Workspace filters added where the originals were missing them.
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS analytics;
GRANT USAGE ON SCHEMA analytics TO authenticated;

CREATE OR REPLACE FUNCTION analytics.get_driver_utilization(
  p_workspace_id UUID,
  p_start_date DATE DEFAULT NULL,
  p_end_date DATE DEFAULT NULL
)
RETURNS TABLE (
  driver_id UUID,
  driver_name TEXT,
  total_deliveries BIGINT,
  avg_deliveries_per_week NUMERIC,
  total_items_delivered BIGINT,
  total_distance_km NUMERIC,
  avg_items_per_delivery NUMERIC,
  utilization_status TEXT
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, analytics, extensions AS $$
BEGIN
  RETURN QUERY
  WITH date_range AS (
    SELECT
      COALESCE(p_start_date, CURRENT_DATE - 30) AS start_date,
      COALESCE(p_end_date, CURRENT_DATE) AS end_date
  ),
  driver_stats AS (
    SELECT
      d.id AS driver_id,
      d.name AS driver_name,
      COUNT(db.id) AS total_dels,
      SUM(db.total_quantity) AS total_items,
      SUM(db.total_distance) AS total_dist,
      -- date - date = integer (days); divide by 7.0 to get weeks
      ((SELECT dr.end_date FROM date_range dr) - (SELECT dr.start_date FROM date_range dr)) / 7.0 AS weeks
    FROM public.drivers d
    LEFT JOIN public.delivery_batches db ON d.id = db.driver_id
      AND db.workspace_id = p_workspace_id
      AND db.status = 'completed'
      AND (p_start_date IS NULL OR db.actual_end_time::DATE >= p_start_date)
      AND (p_end_date IS NULL OR db.actual_end_time::DATE <= p_end_date)
    WHERE d.workspace_id = p_workspace_id
    GROUP BY d.id, d.name
  )
  SELECT
    ds.driver_id,
    ds.driver_name::TEXT,
    ds.total_dels::BIGINT,
    ROUND(ds.total_dels / NULLIF(ds.weeks, 0), 2),
    ds.total_items::BIGINT,
    ds.total_dist::NUMERIC,
    ROUND(ds.total_items / NULLIF(ds.total_dels, 0), 2),
    CASE
      WHEN ds.total_dels / NULLIF(ds.weeks, 0) >= 10 THEN 'High'
      WHEN ds.total_dels / NULLIF(ds.weeks, 0) >= 5  THEN 'Medium'
      WHEN ds.total_dels / NULLIF(ds.weeks, 0) >= 2  THEN 'Low'
      ELSE 'Underutilized'
    END::TEXT
  FROM driver_stats ds
  ORDER BY ds.total_dels DESC;
END;
$$;

CREATE OR REPLACE FUNCTION analytics.get_route_efficiency(
  p_workspace_id UUID,
  p_start_date DATE DEFAULT NULL,
  p_end_date DATE DEFAULT NULL
)
RETURNS TABLE (
  batch_id UUID,
  batch_name TEXT,
  vehicle_plate TEXT,
  estimated_distance_km DECIMAL,
  actual_distance_km DECIMAL,
  distance_variance_pct NUMERIC,
  estimated_duration_min INTEGER,
  actual_duration_min NUMERIC,
  duration_variance_pct NUMERIC,
  efficiency_rating TEXT
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, analytics, extensions AS $$
BEGIN
  RETURN QUERY
  WITH route_comparison AS (
    SELECT
      db.id AS batch_id,
      db.name AS batch_name,
      v.plate_number AS vehicle_plate,
      db.total_distance AS actual_dist,
      COALESCE(db.estimated_distance_km, db.total_distance) AS estimated_dist,
      db.estimated_duration AS estimated_dur,
      EXTRACT(EPOCH FROM (db.actual_end_time - db.actual_start_time)) / 60.0 AS actual_dur_min
    FROM public.delivery_batches db
    JOIN public.vehicles v ON db.vehicle_id = v.id
    WHERE db.workspace_id = p_workspace_id
      AND db.status = 'completed'
      AND db.actual_start_time IS NOT NULL
      AND db.actual_end_time IS NOT NULL
      AND db.estimated_duration IS NOT NULL
      AND (p_start_date IS NULL OR db.actual_end_time::DATE >= p_start_date)
      AND (p_end_date IS NULL OR db.actual_end_time::DATE <= p_end_date)
  )
  SELECT
    rc.batch_id,
    rc.batch_name::TEXT,
    rc.vehicle_plate::TEXT,
    rc.estimated_dist::DECIMAL,
    rc.actual_dist::DECIMAL,
    ROUND(((rc.actual_dist - rc.estimated_dist) / NULLIF(rc.estimated_dist, 0))::NUMERIC * 100, 2),
    rc.estimated_dur::INTEGER,
    ROUND(rc.actual_dur_min::NUMERIC, 2),
    ROUND(((rc.actual_dur_min - rc.estimated_dur) / NULLIF(rc.estimated_dur::NUMERIC, 0)) * 100, 2),
    CASE
      WHEN ABS((rc.actual_dur_min - rc.estimated_dur) / NULLIF(rc.estimated_dur::NUMERIC, 0)) <= 0.10 THEN 'Excellent'
      WHEN ABS((rc.actual_dur_min - rc.estimated_dur) / NULLIF(rc.estimated_dur::NUMERIC, 0)) <= 0.25 THEN 'Good'
      WHEN ABS((rc.actual_dur_min - rc.estimated_dur) / NULLIF(rc.estimated_dur::NUMERIC, 0)) <= 0.50 THEN 'Fair'
      ELSE 'Poor'
    END::TEXT
  FROM route_comparison rc
  ORDER BY ABS(ROUND(((rc.actual_dur_min - rc.estimated_dur) / NULLIF(rc.estimated_dur::NUMERIC, 0)) * 100, 2)) DESC NULLS LAST;
END;
$$;

CREATE OR REPLACE FUNCTION analytics.get_vehicle_payload_utilization(
  p_workspace_id UUID,
  p_start_date DATE DEFAULT NULL,
  p_end_date DATE DEFAULT NULL,
  p_vehicle_id UUID DEFAULT NULL
)
RETURNS TABLE (
  vehicle_id UUID,
  plate_number TEXT,
  vehicle_type TEXT,
  vehicle_capacity_kg DECIMAL,
  max_weight_kg INTEGER,
  total_deliveries BIGINT,
  total_items_delivered BIGINT,
  total_weight_kg NUMERIC,
  avg_payload_utilization_pct NUMERIC,
  avg_weight_utilization_pct NUMERIC,
  max_payload_utilization_pct NUMERIC,
  max_weight_utilization_pct NUMERIC,
  underutilized_deliveries BIGINT
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, analytics, extensions AS $$
BEGIN
  RETURN QUERY
  WITH delivery_utilization AS (
    SELECT
      db.vehicle_id,
      v.plate_number,
      v.type::TEXT AS vehicle_type,
      v.capacity AS vehicle_capacity_kg,
      v.max_weight AS max_weight_kg,
      db.total_quantity,
      db.total_weight,
      CASE
        WHEN v.capacity > 0 THEN ROUND((db.total_quantity::NUMERIC / v.capacity) * 100, 2)
        ELSE 0
      END AS payload_util_pct,
      CASE
        WHEN v.max_weight > 0 AND db.total_weight IS NOT NULL THEN
          ROUND((db.total_weight::NUMERIC / v.max_weight) * 100, 2)
        ELSE NULL
      END AS weight_util_pct
    FROM public.delivery_batches db
    JOIN public.vehicles v ON db.vehicle_id = v.id
    WHERE db.workspace_id = p_workspace_id
      AND db.status = 'completed'
      AND (p_start_date IS NULL OR db.actual_end_time::DATE >= p_start_date)
      AND (p_end_date IS NULL OR db.actual_end_time::DATE <= p_end_date)
      AND (p_vehicle_id IS NULL OR db.vehicle_id = p_vehicle_id)
  )
  SELECT
    du.vehicle_id,
    du.plate_number::TEXT,
    du.vehicle_type::TEXT,
    du.vehicle_capacity_kg,
    du.max_weight_kg,
    COUNT(*)::BIGINT,
    SUM(du.total_quantity)::BIGINT,
    SUM(du.total_weight)::NUMERIC,
    ROUND(AVG(du.payload_util_pct), 2),
    ROUND(AVG(du.weight_util_pct), 2),
    ROUND(MAX(du.payload_util_pct), 2),
    ROUND(MAX(du.weight_util_pct), 2),
    COUNT(*) FILTER (WHERE du.payload_util_pct < 70)::BIGINT
  FROM delivery_utilization du
  GROUP BY du.vehicle_id, du.plate_number, du.vehicle_type, du.vehicle_capacity_kg, du.max_weight_kg
  ORDER BY ROUND(AVG(du.payload_util_pct), 2) DESC NULLS LAST;
END;
$$;

CREATE OR REPLACE FUNCTION analytics.get_program_performance(
  p_workspace_id UUID,
  p_start_date DATE DEFAULT NULL,
  p_end_date DATE DEFAULT NULL
)
RETURNS TABLE (
  programme TEXT,
  total_deliveries BIGINT,
  total_facilities_served BIGINT,
  total_items_delivered BIGINT,
  avg_items_per_delivery NUMERIC,
  on_time_deliveries BIGINT,
  on_time_rate_pct NUMERIC,
  total_distance_km NUMERIC,
  avg_distance_per_delivery_km NUMERIC
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, analytics, extensions AS $$
BEGIN
  RETURN QUERY
  WITH program_deliveries AS (
    SELECT
      f.programme,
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
      AND f.programme IS NOT NULL
      AND f.deleted_at IS NULL
      AND (p_start_date IS NULL OR db.actual_end_time::DATE >= p_start_date)
      AND (p_end_date IS NULL OR db.actual_end_time::DATE <= p_end_date)
  )
  SELECT
    pd.programme::TEXT,
    COUNT(DISTINCT pd.batch_id)::BIGINT,
    COUNT(DISTINCT pd.facility_id)::BIGINT,
    SUM(pd.total_quantity)::BIGINT,
    ROUND(AVG(pd.total_quantity), 2),
    SUM(pd.is_on_time)::BIGINT,
    ROUND((SUM(pd.is_on_time)::NUMERIC / NULLIF(COUNT(DISTINCT pd.batch_id), 0)) * 100, 2),
    SUM(pd.total_distance)::NUMERIC,
    ROUND(AVG(pd.total_distance), 2)
  FROM program_deliveries pd
  GROUP BY pd.programme
  ORDER BY COUNT(DISTINCT pd.batch_id) DESC;
END;
$$;

CREATE OR REPLACE FUNCTION analytics.get_facility_coverage(
  p_workspace_id UUID,
  p_start_date DATE DEFAULT NULL,
  p_end_date DATE DEFAULT NULL,
  p_programme TEXT DEFAULT NULL
)
RETURNS TABLE (
  total_facilities BIGINT,
  facilities_served BIGINT,
  facilities_not_served BIGINT,
  coverage_pct NUMERIC,
  programme TEXT,
  program_total_facilities BIGINT,
  program_facilities_served BIGINT,
  program_coverage_pct NUMERIC,
  unserved_facility_names TEXT[]
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, analytics, extensions AS $$
BEGIN
  RETURN QUERY
  WITH facilities_in_scope AS (
    -- workspace filter added: the 20260510000002 original counted facilities
    -- from every workspace, which broke Kano/Kaduna isolation.
    SELECT f.id, f.name, f.programme
    FROM public.facilities f
    WHERE f.workspace_id = p_workspace_id
      AND f.deleted_at IS NULL
      AND (p_programme IS NULL OR f.programme = p_programme)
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
      f.programme,
      COUNT(f.id)::BIGINT AS prog_total,
      COUNT(sf.facility_id)::BIGINT AS prog_served,
      ROUND((COUNT(sf.facility_id)::NUMERIC / NULLIF(COUNT(f.id), 0)) * 100, 2) AS prog_cov_pct
    FROM facilities_in_scope f
    LEFT JOIN served_facilities sf ON f.id = sf.facility_id
    WHERE f.programme IS NOT NULL
    GROUP BY f.programme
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
    ps.programme::TEXT,
    ps.prog_total,
    ps.prog_served,
    ps.prog_cov_pct,
    ul.unserved_names
  FROM overall_stats os
  -- LEFT JOIN (not CROSS JOIN): with no programme rows the original returned
  -- zero rows and the overall coverage numbers were lost entirely.
  LEFT JOIN program_stats ps ON TRUE
  CROSS JOIN unserved_list ul
  ORDER BY ps.prog_total DESC NULLS LAST;
END;
$$;

CREATE OR REPLACE FUNCTION analytics.get_cost_by_program(
  p_workspace_id UUID,
  p_start_date DATE DEFAULT NULL,
  p_end_date DATE DEFAULT NULL
)
RETURNS TABLE (
  programme TEXT,
  total_deliveries BIGINT,
  total_fuel_cost NUMERIC,
  total_maintenance_cost NUMERIC,
  total_cost NUMERIC,
  cost_per_delivery NUMERIC,
  cost_per_item NUMERIC,
  cost_per_km NUMERIC
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, analytics, extensions AS $$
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
      f.programme,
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
      AND f.programme IS NOT NULL
      AND f.deleted_at IS NULL
      AND (p_start_date IS NULL OR db.actual_end_time::DATE >= p_start_date)
      AND (p_end_date IS NULL OR db.actual_end_time::DATE <= p_end_date)
  ),
  program_stats AS (
    SELECT
      pd.programme,
      COUNT(DISTINCT pd.batch_id) AS total_dels,
      SUM(DISTINCT pd.total_quantity) AS total_qty,
      SUM(DISTINCT pd.total_distance) AS total_dist,
      COALESCE(SUM(DISTINCT pd.fuel_consumed) * v_fuel_price, 0) AS fuel_cost
    FROM program_deliveries pd
    GROUP BY pd.programme
  )
  SELECT
    ps.programme::TEXT,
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
$$;

-- ============================================================================
-- 2. FIX analytics.get_low_stock_alerts
--    - unnest() moved back into a LATERAL join (the 20260510000003 fix that
--      20260510000006 undid); unnest() in a SELECT list with GROUP BY + AVG()
--      is rejected by Postgres, which is the 400.
--    - return shape realigned with the LowStockAlert TS type, which
--      src/pages/fleetops/reports and src/pages/storefront/stock-reports read
--      via `days_supply_remaining`.
-- ============================================================================

DROP FUNCTION IF EXISTS analytics.get_low_stock_alerts(UUID, INTEGER);
DROP FUNCTION IF EXISTS analytics.get_low_stock_alerts(INTEGER);

CREATE FUNCTION analytics.get_low_stock_alerts(
  p_workspace_id UUID,
  p_threshold_days INTEGER DEFAULT 7
)
RETURNS TABLE (
  facility_id UUID,
  facility_name TEXT,
  zone TEXT,
  product_name TEXT,
  current_quantity INTEGER,
  days_supply_remaining NUMERIC,
  last_delivery_date DATE
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, analytics, extensions AS $$
DECLARE
  v_quantity_threshold INTEGER := 10;
BEGIN
  RETURN QUERY
  WITH facility_delivery_history AS (
    SELECT fd.facility_id AS fac_id, MAX(fd.delivery_date::DATE) AS last_delivery
    FROM public.facility_deliveries fd
    JOIN public.facilities ff ON ff.id = fd.facility_id
    WHERE fd.status = 'delivered'
      AND ff.workspace_id = p_workspace_id
    GROUP BY fd.facility_id
  ),
  batch_consumption AS (
    -- LATERAL unnest: a set-returning function cannot sit in the SELECT list
    -- next to an aggregate with GROUP BY.
    SELECT
      fac.fac_id,
      db.medication_type AS prod_name,
      SUM(db.total_quantity::NUMERIC / NULLIF(array_length(db.facility_ids, 1), 0)) AS per_facility_qty,
      COUNT(DISTINCT db.scheduled_date) AS delivery_days
    FROM public.delivery_batches db
    CROSS JOIN LATERAL unnest(db.facility_ids) AS fac(fac_id)
    WHERE db.workspace_id = p_workspace_id
      AND db.scheduled_date >= CURRENT_DATE - INTERVAL '90 days'
      AND db.status = 'completed'
      AND db.facility_ids IS NOT NULL
      AND array_length(db.facility_ids, 1) > 0
    GROUP BY fac.fac_id, db.medication_type
  ),
  daily_avg AS (
    SELECT
      bc.fac_id,
      bc.prod_name,
      CASE
        WHEN bc.delivery_days > 0 THEN bc.per_facility_qty / GREATEST(bc.delivery_days, 1)
        ELSE 0
      END AS avg_daily
    FROM batch_consumption bc
  )
  SELECT
    f.id::UUID,
    f.name::TEXT,
    f.service_zone::TEXT,
    fs.product_name::TEXT,
    fs.quantity::INTEGER,
    CASE
      WHEN da.avg_daily > 0 THEN ROUND(fs.quantity::NUMERIC / da.avg_daily, 1)
      ELSE NULL
    END,
    fdh.last_delivery::DATE
  FROM public.facility_stock fs
  JOIN public.facilities f ON fs.facility_id = f.id
  LEFT JOIN daily_avg da ON fs.facility_id = da.fac_id AND fs.product_name = da.prod_name
  LEFT JOIN facility_delivery_history fdh ON fs.facility_id = fdh.fac_id
  WHERE f.workspace_id = p_workspace_id
    AND f.deleted_at IS NULL
    AND fs.quantity > 0
    AND (
      fs.quantity < v_quantity_threshold
      OR (da.avg_daily > 0 AND (fs.quantity::NUMERIC / da.avg_daily) < p_threshold_days)
    )
  ORDER BY
    CASE
      WHEN da.avg_daily > 0 THEN (fs.quantity::NUMERIC / da.avg_daily)
      ELSE fs.quantity::NUMERIC
    END ASC,
    f.name;
END;
$$;

-- ============================================================================
-- 3. DROP STALE public.* SIGNATURES
--    Historic migrations left several argument lists behind. Overloads that
--    differ only in argument names make PostgREST return PGRST203 (ambiguous),
--    so clear every known variant before recreating.
-- ============================================================================

DROP FUNCTION IF EXISTS public.get_delivery_kpis(UUID, DATE, DATE);
DROP FUNCTION IF EXISTS public.get_delivery_kpis(DATE, DATE);
DROP FUNCTION IF EXISTS public.get_top_vehicles_by_ontime(UUID, INTEGER);
DROP FUNCTION IF EXISTS public.get_top_vehicles_by_ontime(INTEGER);
DROP FUNCTION IF EXISTS public.get_driver_kpis(UUID);
DROP FUNCTION IF EXISTS public.get_driver_kpis();
DROP FUNCTION IF EXISTS public.get_top_drivers(UUID, TEXT, INTEGER);
DROP FUNCTION IF EXISTS public.get_top_drivers(UUID, INTEGER);
DROP FUNCTION IF EXISTS public.get_top_drivers(TEXT, INTEGER);
DROP FUNCTION IF EXISTS public.get_vehicle_kpis(UUID);
DROP FUNCTION IF EXISTS public.get_vehicle_kpis();
DROP FUNCTION IF EXISTS public.get_vehicles_needing_maintenance(UUID);
DROP FUNCTION IF EXISTS public.get_vehicles_needing_maintenance();
DROP FUNCTION IF EXISTS public.get_cost_kpis(UUID);
DROP FUNCTION IF EXISTS public.get_cost_kpis();
DROP FUNCTION IF EXISTS public.get_vehicle_costs(UUID, INTEGER);
DROP FUNCTION IF EXISTS public.get_vehicle_costs(UUID, DATE, DATE);
DROP FUNCTION IF EXISTS public.get_vehicle_costs(INTEGER);
DROP FUNCTION IF EXISTS public.get_driver_costs(UUID, INTEGER);
DROP FUNCTION IF EXISTS public.get_driver_costs(UUID, DATE, DATE);
DROP FUNCTION IF EXISTS public.get_driver_costs(INTEGER);
DROP FUNCTION IF EXISTS public.get_vehicle_payload_utilization(UUID, DATE, DATE, UUID);
DROP FUNCTION IF EXISTS public.get_vehicle_payload_utilization(DATE, DATE, UUID);
DROP FUNCTION IF EXISTS public.get_program_performance(UUID, DATE, DATE);
DROP FUNCTION IF EXISTS public.get_program_performance(DATE, DATE);
DROP FUNCTION IF EXISTS public.get_driver_utilization(UUID, DATE, DATE);
DROP FUNCTION IF EXISTS public.get_driver_utilization(DATE, DATE);
DROP FUNCTION IF EXISTS public.get_route_efficiency(UUID, DATE, DATE);
DROP FUNCTION IF EXISTS public.get_route_efficiency(DATE, DATE);
DROP FUNCTION IF EXISTS public.get_facility_coverage(UUID, DATE, DATE, TEXT);
DROP FUNCTION IF EXISTS public.get_facility_coverage(UUID, DATE, DATE);
DROP FUNCTION IF EXISTS public.get_facility_coverage(DATE, DATE, TEXT);
DROP FUNCTION IF EXISTS public.get_cost_by_program(UUID, DATE, DATE);
DROP FUNCTION IF EXISTS public.get_cost_by_program(DATE, DATE);
DROP FUNCTION IF EXISTS public.get_low_stock_alerts(UUID, INTEGER);
DROP FUNCTION IF EXISTS public.get_low_stock_alerts(INTEGER);

-- ============================================================================
-- 4. RECREATE public.* WRAPPERS
--    Argument names mirror src/integrations/supabase/analytics.ts exactly —
--    PostgREST resolves RPC overloads by argument name, so a rename here is
--    indistinguishable from a missing function (404 / PGRST202).
-- ============================================================================

CREATE FUNCTION public.get_delivery_kpis(
  workspace_id UUID,
  start_date DATE DEFAULT NULL,
  end_date DATE DEFAULT NULL
)
RETURNS TABLE (
  total_batches BIGINT, completed_batches BIGINT, on_time_batches BIGINT,
  late_batches BIGINT, on_time_rate NUMERIC, avg_completion_time_hours NUMERIC,
  total_items_delivered BIGINT, total_distance_km NUMERIC
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, analytics, extensions AS $$
BEGIN
  IF NOT public.is_workspace_member_v2(workspace_id) THEN
    RAISE EXCEPTION 'Access denied: not a member of this workspace';
  END IF;
  RETURN QUERY SELECT * FROM analytics.get_delivery_kpis(workspace_id, start_date, end_date);
END;
$$;

CREATE FUNCTION public.get_top_vehicles_by_ontime(
  workspace_id UUID,
  limit_count INTEGER DEFAULT 10
)
RETURNS TABLE (
  vehicle_id UUID, vehicle_number TEXT, vehicle_type TEXT,
  on_time_batches BIGINT, total_batches BIGINT, on_time_rate NUMERIC
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, analytics, extensions AS $$
BEGIN
  IF NOT public.is_workspace_member_v2(workspace_id) THEN
    RAISE EXCEPTION 'Access denied: not a member of this workspace';
  END IF;
  RETURN QUERY SELECT * FROM analytics.get_top_vehicles_by_ontime(workspace_id, limit_count);
END;
$$;

CREATE FUNCTION public.get_driver_kpis(workspace_id UUID)
RETURNS TABLE (
  total_drivers BIGINT, active_drivers BIGINT, avg_on_time_rate NUMERIC,
  avg_fuel_efficiency NUMERIC, total_incidents BIGINT
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, analytics, extensions AS $$
BEGIN
  IF NOT public.is_workspace_member_v2(workspace_id) THEN
    RAISE EXCEPTION 'Access denied: not a member of this workspace';
  END IF;
  RETURN QUERY SELECT * FROM analytics.get_driver_kpis(workspace_id);
END;
$$;

CREATE FUNCTION public.get_top_drivers(
  workspace_id UUID,
  metric TEXT DEFAULT 'on_time_rate',
  limit_count INTEGER DEFAULT 10
)
RETURNS TABLE (
  driver_id UUID, driver_name TEXT, on_time_rate NUMERIC,
  completed_batches BIGINT, total_items_delivered BIGINT,
  fuel_efficiency_km_per_liter NUMERIC, total_incidents BIGINT
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, analytics, extensions AS $$
BEGIN
  IF NOT public.is_workspace_member_v2(workspace_id) THEN
    RAISE EXCEPTION 'Access denied: not a member of this workspace';
  END IF;
  RETURN QUERY SELECT * FROM analytics.get_top_drivers(workspace_id, metric, limit_count);
END;
$$;

CREATE FUNCTION public.get_vehicle_kpis(workspace_id UUID)
RETURNS TABLE (
  total_vehicles BIGINT, active_vehicles BIGINT, in_maintenance BIGINT,
  avg_utilization_rate NUMERIC, avg_fuel_efficiency NUMERIC, total_maintenance_cost NUMERIC
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, analytics, extensions AS $$
BEGIN
  IF NOT public.is_workspace_member_v2(workspace_id) THEN
    RAISE EXCEPTION 'Access denied: not a member of this workspace';
  END IF;
  RETURN QUERY SELECT * FROM analytics.get_vehicle_kpis(workspace_id);
END;
$$;

CREATE FUNCTION public.get_vehicles_needing_maintenance(workspace_id UUID)
RETURNS TABLE (
  vehicle_id UUID, plate_number TEXT, vehicle_type TEXT,
  total_distance_km NUMERIC, last_maintenance_date DATE,
  maintenance_in_progress BIGINT, total_maintenance_cost NUMERIC
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, analytics, extensions AS $$
BEGIN
  IF NOT public.is_workspace_member_v2(workspace_id) THEN
    RAISE EXCEPTION 'Access denied: not a member of this workspace';
  END IF;
  RETURN QUERY SELECT * FROM analytics.get_vehicles_needing_maintenance(workspace_id);
END;
$$;

CREATE FUNCTION public.get_cost_kpis(workspace_id UUID)
RETURNS TABLE (
  total_system_cost NUMERIC, total_maintenance_cost NUMERIC, total_fuel_cost NUMERIC,
  avg_cost_per_item NUMERIC, avg_cost_per_km NUMERIC,
  active_vehicles BIGINT, active_drivers BIGINT, total_items_delivered BIGINT
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, analytics, extensions AS $$
BEGIN
  IF NOT public.is_workspace_member_v2(workspace_id) THEN
    RAISE EXCEPTION 'Access denied: not a member of this workspace';
  END IF;
  RETURN QUERY SELECT * FROM analytics.get_cost_kpis(workspace_id);
END;
$$;

CREATE FUNCTION public.get_vehicle_costs(
  workspace_id UUID,
  limit_count INTEGER DEFAULT 10
)
RETURNS TABLE (
  vehicle_id UUID, total_cost NUMERIC, maintenance_cost NUMERIC,
  fuel_cost NUMERIC, fuel_consumed_liters NUMERIC, maintenance_events BIGINT
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, analytics, extensions AS $$
BEGIN
  IF NOT public.is_workspace_member_v2(workspace_id) THEN
    RAISE EXCEPTION 'Access denied: not a member of this workspace';
  END IF;
  RETURN QUERY SELECT * FROM analytics.get_vehicle_costs(workspace_id, limit_count);
END;
$$;

CREATE FUNCTION public.get_driver_costs(
  workspace_id UUID,
  limit_count INTEGER DEFAULT 10
)
RETURNS TABLE (
  driver_id UUID, total_cost NUMERIC, fuel_cost NUMERIC,
  operational_cost NUMERIC, items_delivered BIGINT,
  distance_covered NUMERIC, cost_per_item NUMERIC
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, analytics, extensions AS $$
BEGIN
  IF NOT public.is_workspace_member_v2(workspace_id) THEN
    RAISE EXCEPTION 'Access denied: not a member of this workspace';
  END IF;
  RETURN QUERY SELECT * FROM analytics.get_driver_costs(workspace_id, limit_count);
END;
$$;

CREATE FUNCTION public.get_vehicle_payload_utilization(
  workspace_id UUID,
  start_date DATE DEFAULT NULL,
  end_date DATE DEFAULT NULL,
  p_vehicle_id UUID DEFAULT NULL
)
RETURNS TABLE (
  vehicle_id UUID, plate_number TEXT, vehicle_type TEXT,
  vehicle_capacity_kg DECIMAL, max_weight_kg INTEGER,
  total_deliveries BIGINT, total_items_delivered BIGINT, total_weight_kg NUMERIC,
  avg_payload_utilization_pct NUMERIC, avg_weight_utilization_pct NUMERIC,
  max_payload_utilization_pct NUMERIC, max_weight_utilization_pct NUMERIC,
  underutilized_deliveries BIGINT
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, analytics, extensions AS $$
BEGIN
  IF NOT public.is_workspace_member_v2(workspace_id) THEN
    RAISE EXCEPTION 'Access denied: not a member of this workspace';
  END IF;
  RETURN QUERY SELECT * FROM analytics.get_vehicle_payload_utilization(workspace_id, start_date, end_date, p_vehicle_id);
END;
$$;

CREATE FUNCTION public.get_program_performance(
  workspace_id UUID,
  start_date DATE DEFAULT NULL,
  end_date DATE DEFAULT NULL
)
RETURNS TABLE (
  programme TEXT, total_deliveries BIGINT, total_facilities_served BIGINT,
  total_items_delivered BIGINT, avg_items_per_delivery NUMERIC,
  on_time_deliveries BIGINT, on_time_rate_pct NUMERIC,
  total_distance_km NUMERIC, avg_distance_per_delivery_km NUMERIC
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, analytics, extensions AS $$
BEGIN
  IF NOT public.is_workspace_member_v2(workspace_id) THEN
    RAISE EXCEPTION 'Access denied: not a member of this workspace';
  END IF;
  RETURN QUERY SELECT * FROM analytics.get_program_performance(workspace_id, start_date, end_date);
END;
$$;

CREATE FUNCTION public.get_driver_utilization(
  workspace_id UUID,
  start_date DATE DEFAULT NULL,
  end_date DATE DEFAULT NULL
)
RETURNS TABLE (
  driver_id UUID, driver_name TEXT, total_deliveries BIGINT,
  avg_deliveries_per_week NUMERIC, total_items_delivered BIGINT,
  total_distance_km NUMERIC, avg_items_per_delivery NUMERIC, utilization_status TEXT
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, analytics, extensions AS $$
BEGIN
  IF NOT public.is_workspace_member_v2(workspace_id) THEN
    RAISE EXCEPTION 'Access denied: not a member of this workspace';
  END IF;
  RETURN QUERY SELECT * FROM analytics.get_driver_utilization(workspace_id, start_date, end_date);
END;
$$;

CREATE FUNCTION public.get_route_efficiency(
  workspace_id UUID,
  start_date DATE DEFAULT NULL,
  end_date DATE DEFAULT NULL
)
RETURNS TABLE (
  batch_id UUID, batch_name TEXT, vehicle_plate TEXT,
  estimated_distance_km DECIMAL, actual_distance_km DECIMAL,
  distance_variance_pct NUMERIC, estimated_duration_min INTEGER,
  actual_duration_min NUMERIC, duration_variance_pct NUMERIC,
  efficiency_rating TEXT
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, analytics, extensions AS $$
BEGIN
  IF NOT public.is_workspace_member_v2(workspace_id) THEN
    RAISE EXCEPTION 'Access denied: not a member of this workspace';
  END IF;
  RETURN QUERY SELECT * FROM analytics.get_route_efficiency(workspace_id, start_date, end_date);
END;
$$;

CREATE FUNCTION public.get_facility_coverage(
  workspace_id UUID,
  start_date DATE DEFAULT NULL,
  end_date DATE DEFAULT NULL,
  p_programme TEXT DEFAULT NULL
)
RETURNS TABLE (
  total_facilities BIGINT, facilities_served BIGINT, facilities_not_served BIGINT,
  coverage_pct NUMERIC, programme TEXT, program_total_facilities BIGINT,
  program_facilities_served BIGINT, program_coverage_pct NUMERIC,
  unserved_facility_names TEXT[]
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, analytics, extensions AS $$
BEGIN
  IF NOT public.is_workspace_member_v2(workspace_id) THEN
    RAISE EXCEPTION 'Access denied: not a member of this workspace';
  END IF;
  RETURN QUERY SELECT * FROM analytics.get_facility_coverage(workspace_id, start_date, end_date, p_programme);
END;
$$;

CREATE FUNCTION public.get_cost_by_program(
  workspace_id UUID,
  start_date DATE DEFAULT NULL,
  end_date DATE DEFAULT NULL
)
RETURNS TABLE (
  programme TEXT, total_deliveries BIGINT, total_fuel_cost NUMERIC,
  total_maintenance_cost NUMERIC, total_cost NUMERIC,
  cost_per_delivery NUMERIC, cost_per_item NUMERIC, cost_per_km NUMERIC
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, analytics, extensions AS $$
BEGIN
  IF NOT public.is_workspace_member_v2(workspace_id) THEN
    RAISE EXCEPTION 'Access denied: not a member of this workspace';
  END IF;
  RETURN QUERY SELECT * FROM analytics.get_cost_by_program(workspace_id, start_date, end_date);
END;
$$;

CREATE FUNCTION public.get_low_stock_alerts(
  workspace_id UUID,
  p_threshold_days INTEGER DEFAULT 7
)
RETURNS TABLE (
  facility_id UUID, facility_name TEXT, zone TEXT, product_name TEXT,
  current_quantity INTEGER, days_supply_remaining NUMERIC, last_delivery_date DATE
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, analytics, extensions AS $$
BEGIN
  IF NOT public.is_workspace_member_v2(workspace_id) THEN
    RAISE EXCEPTION 'Access denied: not a member of this workspace';
  END IF;
  RETURN QUERY SELECT * FROM analytics.get_low_stock_alerts(workspace_id, p_threshold_days);
END;
$$;

-- ============================================================================
-- 5. GRANTS
--    anon is intentionally excluded (see 20260518000002).
-- ============================================================================

GRANT EXECUTE ON FUNCTION analytics.get_driver_utilization(UUID, DATE, DATE) TO authenticated;
GRANT EXECUTE ON FUNCTION analytics.get_route_efficiency(UUID, DATE, DATE) TO authenticated;
GRANT EXECUTE ON FUNCTION analytics.get_vehicle_payload_utilization(UUID, DATE, DATE, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION analytics.get_program_performance(UUID, DATE, DATE) TO authenticated;
GRANT EXECUTE ON FUNCTION analytics.get_facility_coverage(UUID, DATE, DATE, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION analytics.get_cost_by_program(UUID, DATE, DATE) TO authenticated;
GRANT EXECUTE ON FUNCTION analytics.get_low_stock_alerts(UUID, INTEGER) TO authenticated;

GRANT EXECUTE ON FUNCTION public.get_delivery_kpis(UUID, DATE, DATE) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_top_vehicles_by_ontime(UUID, INTEGER) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_driver_kpis(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_top_drivers(UUID, TEXT, INTEGER) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_vehicle_kpis(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_vehicles_needing_maintenance(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_cost_kpis(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_vehicle_costs(UUID, INTEGER) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_driver_costs(UUID, INTEGER) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_vehicle_payload_utilization(UUID, DATE, DATE, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_program_performance(UUID, DATE, DATE) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_driver_utilization(UUID, DATE, DATE) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_route_efficiency(UUID, DATE, DATE) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_facility_coverage(UUID, DATE, DATE, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_cost_by_program(UUID, DATE, DATE) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_low_stock_alerts(UUID, INTEGER) TO authenticated;

-- ============================================================================
-- 6. REFRESH POSTGREST SCHEMA CACHE
-- ============================================================================
NOTIFY pgrst, 'reload schema';
