-- Drop public.vehicles.vehicle_id — a vestigial VLMS compatibility column.
--
-- Origin: vlms_vehicles.vehicle_id was a human-readable handle (VEH-YYYY-NNN)
-- populated by trigger set_vehicle_id off sequence vehicle_id_seq
-- (20241113000000_vlms_schema.sql). 20251214000000_add_vlms_compat_columns.sql
-- copied the column onto public.vehicles — carrying the UNIQUE constraint but
-- not the trigger, the sequence, or NOT NULL. It arrived with the shape of an
-- identifier and none of the machinery.
--
-- State verified against the live database before writing this:
--   * 13 rows, 0 with vehicle_id populated
--   * no default, nullable, and no set_vehicle_id among the 7 triggers present
--   * vlms_vehicles holds 0 rows; 20251229000003 repointed every vlms_* FK to
--     vehicles(id), so the uuid id won and the varchar handle has no consumer
--   * the UNIQUE constraint is a no-op — Postgres permits unlimited NULLs
--
-- The sibling column license_plate came in on the same migration and DID get
-- real machinery (trigger sync_license_plate -> sync_plate_columns, mirroring
-- license_plate <-> plate_number). That asymmetry is the whole defect.
--
-- Not backfilled: nothing needs a human-readable vehicle handle;
-- license_plate ?? plate_number already serves that role at every call site.
--
-- NOTE: vehicle_id on ~30 OTHER tables (delivery_batches, payloads,
-- slot_assignments, driver_sessions, …) is a uuid FK to vehicles(id) and is
-- entirely healthy. Only the column on vehicles itself is dead.

ALTER TABLE public.vehicles DROP CONSTRAINT IF EXISTS vehicles_vehicle_id_key;
ALTER TABLE public.vehicles DROP COLUMN IF EXISTS vehicle_id;
