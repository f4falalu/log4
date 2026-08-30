-- =====================================================================
-- Backfill vehicles.home_warehouse_id (and current_driver_id where derivable)
--
-- No vehicle in any workspace had a resolvable position: driver_gps_events is
-- empty, no driver has current_lat/current_lng, and both current_driver_id and
-- current_location_id were NULL fleet-wide. Every value below is DERIVED from
-- existing rows — nothing is invented — so this is safe to re-run.
--
-- Both statements only touch NULLs, so re-running is a no-op and a human
-- correcting an assignment later will not be overwritten.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Home depot, in order of confidence:
--      a. the warehouse of the vehicle's most recent batch
--      b. the workspace's busiest warehouse by batch count
--      c. the workspace's oldest warehouse
--    Every branch requires coordinates — a depot without lat/lng cannot place
--    a marker, which is the whole point of the backfill.
-- ---------------------------------------------------------------------
UPDATE public.vehicles v
SET home_warehouse_id = COALESCE(
  (
    SELECT b.warehouse_id
    FROM public.delivery_batches b
    JOIN public.warehouses w ON w.id = b.warehouse_id
    WHERE b.vehicle_id = v.id
      AND w.lat IS NOT NULL AND w.lng IS NOT NULL
    ORDER BY b.created_at DESC
    LIMIT 1
  ),
  (
    SELECT b.warehouse_id
    FROM public.delivery_batches b
    JOIN public.warehouses w ON w.id = b.warehouse_id
    WHERE b.workspace_id = v.workspace_id
      AND w.lat IS NOT NULL AND w.lng IS NOT NULL
    GROUP BY b.warehouse_id
    -- warehouse_id as the tiebreak keeps the result deterministic
    ORDER BY count(*) DESC, b.warehouse_id
    LIMIT 1
  ),
  (
    SELECT w.id
    FROM public.warehouses w
    WHERE w.workspace_id = v.workspace_id
      AND w.lat IS NOT NULL AND w.lng IS NOT NULL
    ORDER BY w.created_at, w.id
    LIMIT 1
  )
)
WHERE v.home_warehouse_id IS NULL;

-- ---------------------------------------------------------------------
-- 2. Driver assignment, only where a batch actually names one. This is what
--    lets a vehicle inherit its driver's phone GPS once mod4 starts reporting.
--    Vehicles that have never been on a batch with a driver stay NULL rather
--    than being assigned someone arbitrary.
-- ---------------------------------------------------------------------
UPDATE public.vehicles v
SET current_driver_id = (
  SELECT b.driver_id
  FROM public.delivery_batches b
  WHERE b.vehicle_id = v.id
    AND b.driver_id IS NOT NULL
  ORDER BY b.created_at DESC
  LIMIT 1
)
WHERE v.current_driver_id IS NULL
  AND EXISTS (
    SELECT 1
    FROM public.delivery_batches b
    WHERE b.vehicle_id = v.id
      AND b.driver_id IS NOT NULL
  );
