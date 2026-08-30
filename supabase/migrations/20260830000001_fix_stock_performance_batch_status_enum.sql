-- Fix: analytics.get_stock_performance compared delivery_batches.status against
-- the literal 'in_progress', but the batch_status enum is hyphenated:
--   planned | assigned | in-progress | completed | cancelled
--
-- Postgres raised 22P02 (invalid input value for enum batch_status) on every
-- call, which PostgREST surfaced as HTTP 400 — so /storefront/stock-reports
-- failed to load for every workspace.
--
-- Only this one function was affected. An audit using LIKE '%in_progress%'
-- appears to implicate a dozen others, but `_` is a single-character wildcard
-- in LIKE, so that pattern also matches the correct 'in-progress'. A regex
-- search (where `_` is literal) confirms this is the sole occurrence.

CREATE OR REPLACE FUNCTION analytics.get_stock_performance(
  p_workspace_id uuid,
  p_start_date date DEFAULT NULL::date,
  p_end_date date DEFAULT NULL::date
)
RETURNS TABLE(
  product_name text,
  turnover_rate numeric,
  avg_days_supply numeric,
  total_delivered bigint,
  current_stock bigint
)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
AS $function$
DECLARE
  v_start_date DATE;
  v_end_date DATE;
  v_days_in_period INTEGER;
BEGIN
  v_start_date := COALESCE(p_start_date, CURRENT_DATE - INTERVAL '30 days');
  v_end_date := COALESCE(p_end_date, CURRENT_DATE);
  v_days_in_period := GREATEST(v_end_date - v_start_date, 1);

  RETURN QUERY
  WITH workspace_facilities AS (
    SELECT id FROM public.facilities WHERE workspace_id = p_workspace_id AND deleted_at IS NULL
  ),
  delivered_items AS (
    SELECT
      db.medication_type as prod_name,
      COALESCE(SUM(db.total_quantity), 0) as total_del
    FROM public.delivery_batches db
    WHERE db.workspace_id = p_workspace_id
      AND db.scheduled_date >= v_start_date
      AND db.scheduled_date <= v_end_date
      -- was: ('completed', 'in_progress') -> 22P02
      AND db.status IN ('completed', 'in-progress')
    GROUP BY db.medication_type
  ),
  current_inventory AS (
    SELECT
      fs.product_name as prod_name,
      SUM(fs.quantity) as current_qty,
      AVG(fs.quantity) as avg_stock_level
    FROM public.facility_stock fs
    WHERE fs.quantity > 0
      AND fs.facility_id IN (SELECT id FROM workspace_facilities)
    GROUP BY fs.product_name
  )
  SELECT
    COALESCE(di.prod_name, ci.prod_name)::TEXT,
    CASE
      WHEN ci.avg_stock_level > 0 THEN
        ROUND((COALESCE(di.total_del, 0)::NUMERIC / ci.avg_stock_level), 2)
      ELSE 0
    END as turnover,
    CASE
      WHEN di.total_del > 0 AND v_days_in_period > 0 THEN
        ROUND((COALESCE(ci.current_qty, 0)::NUMERIC / (di.total_del::NUMERIC / v_days_in_period)), 1)
      ELSE NULL
    END as days_supply,
    COALESCE(di.total_del, 0)::BIGINT,
    COALESCE(ci.current_qty, 0)::BIGINT
  FROM current_inventory ci
  LEFT JOIN delivered_items di ON ci.prod_name = di.prod_name
  WHERE COALESCE(di.prod_name, ci.prod_name) IS NOT NULL
  ORDER BY turnover DESC NULLS LAST;
END;
$function$;
