-- =====================================================================
-- vehicles.home_warehouse_id — the depot a vehicle is based at
--
-- A vehicle had no way to reference a warehouse. The only location column,
-- `current_location_id`, is FK'd to `facilities` — i.e. delivery destinations
-- (health centres), not depots — so it cannot hold "Kano Central Warehouse".
-- `fleet_id` points at `fleets`, which carries no coordinates.
--
-- Consequence on the live map: a vehicle is only plottable while it is running
-- an active batch whose driver is reporting GPS. With no GPS in the system, the
-- vehicle layer received an empty FeatureCollection and drew nothing.
--
-- This gives every vehicle a stable home position to fall back to. It is
-- deliberately distinct from `current_location_id`: home_warehouse_id is where
-- the vehicle lives, current_location_id is a facility it happens to be at.
-- =====================================================================

ALTER TABLE public.vehicles
  ADD COLUMN IF NOT EXISTS home_warehouse_id UUID REFERENCES public.warehouses(id);

COMMENT ON COLUMN public.vehicles.home_warehouse_id IS
  'Base depot for this vehicle. Used as the live map position fallback when no
   GPS is available. Distinct from current_location_id, which references
   facilities(id) and means "the facility this vehicle is currently at".';

-- Partial: most of the fleet may have no depot assigned yet, and the map only
-- ever looks this up for rows where it is set.
CREATE INDEX IF NOT EXISTS idx_vehicles_home_warehouse_id
  ON public.vehicles (home_warehouse_id)
  WHERE home_warehouse_id IS NOT NULL;
