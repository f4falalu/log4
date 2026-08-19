-- =====================================================================
-- Vehicle tracker (telematics device) columns
--
-- The Add Vehicle wizard's Tracker tab collects the SIM number, the link
-- protocol and the device's sensor capabilities, but `vehicles` only had
-- `telematics_provider` and `telematics_id` (added in
-- 20251129000001_add_canonical_vehicle_columns.sql). Everything else was
-- destructured away in vehiclesStore.createVehicle to avoid a PGRST204
-- "column not found" error, so it silently never persisted.
--
-- This adds the three missing columns so the tab round-trips.
-- =====================================================================

ALTER TABLE public.vehicles
  ADD COLUMN IF NOT EXISTS tracker_sim_number   TEXT,
  ADD COLUMN IF NOT EXISTS tracker_protocol     TEXT,
  ADD COLUMN IF NOT EXISTS tracker_capabilities TEXT[] NOT NULL DEFAULT '{}';

COMMENT ON COLUMN public.vehicles.tracker_sim_number IS
  'MSISDN of the SIM fitted in the telematics device. Free-form: carriers and
   country formats vary, so this is not normalised.';
COMMENT ON COLUMN public.vehicles.tracker_protocol IS
  'Link the device reports over: gprs | 3g | 4g | satellite | bluetooth.';
COMMENT ON COLUMN public.vehicles.tracker_capabilities IS
  'Sensors the fitted device exposes: gps, speed, fuel_level, temperature,
   door_sensor, engine_status.';

-- Constrained rather than an enum: adding a value to a Postgres enum cannot run
-- inside a transaction, which makes new device families awkward to ship.
ALTER TABLE public.vehicles
  DROP CONSTRAINT IF EXISTS vehicles_tracker_protocol_valid;
ALTER TABLE public.vehicles
  ADD CONSTRAINT vehicles_tracker_protocol_valid
  CHECK (
    tracker_protocol IS NULL
    OR tracker_protocol IN ('gprs', '3g', '4g', 'satellite', 'bluetooth')
  );

ALTER TABLE public.vehicles
  DROP CONSTRAINT IF EXISTS vehicles_tracker_capabilities_valid;
ALTER TABLE public.vehicles
  ADD CONSTRAINT vehicles_tracker_capabilities_valid
  CHECK (
    tracker_capabilities <@ ARRAY[
      'gps', 'speed', 'fuel_level', 'temperature', 'door_sensor', 'engine_status'
    ]::TEXT[]
  );

-- Ingestion resolves an inbound device frame to a vehicle by IMEI, so that
-- lookup wants an index. Partial: most rows have no tracker fitted.
CREATE INDEX IF NOT EXISTS idx_vehicles_telematics_id
  ON public.vehicles (telematics_id)
  WHERE telematics_id IS NOT NULL;
