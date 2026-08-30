-- =====================================================================
-- Unify on "Program": retire the British spelling entirely
-- =====================================================================
--
-- Two spellings and two tables meant the same thing, with three different
-- string conventions live at once. This collapses them to one: Program.
--
-- WHY THIS IS SAFE HERE (verified against live data before writing):
--   * programme_categories holds 0 rows and its only FK
--     (facilities.programme_category_id) is NULL on all 2,630 facilities.
--   * facilities.programme is NULL on every row; only facilities.programmes[]
--     carries data, on 17 rows.
--   * Only three deployed functions reference "programme" at all.
--   So there is essentially no data to preserve -- this is a naming change, not
--   a data migration.
--
-- NOTE the deployed analytics functions already diverge from the migration
-- files (the live get_facility_coverage returns delivery-frequency columns and
-- does not group by programme at all). They are therefore reproduced from their
-- DEPLOYED definitions rather than replayed from 20260815000001, so behaviour
-- is preserved exactly and only the naming changes.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. facilities columns
-- ---------------------------------------------------------------------
ALTER TABLE public.facilities DROP CONSTRAINT IF EXISTS facilities_programme_check;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_name = 'facilities' AND column_name = 'programme') THEN
    ALTER TABLE public.facilities RENAME COLUMN programme TO program;
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_name = 'facilities' AND column_name = 'programmes') THEN
    ALTER TABLE public.facilities RENAME COLUMN programmes TO programs;
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_name = 'facilities' AND column_name = 'programme_category_id') THEN
    ALTER TABLE public.facilities RENAME COLUMN programme_category_id TO program_id;
  END IF;
END $$;

COMMENT ON COLUMN public.facilities.program IS
  'DEPRECATED single-value label. Use program_id, or programs[] for multi-value.';

-- Repoint the FK from the retired taxonomy table to workspace-scoped programs.
ALTER TABLE public.facilities DROP CONSTRAINT IF EXISTS facilities_programme_category_id_fkey;
ALTER TABLE public.facilities DROP CONSTRAINT IF EXISTS facilities_program_id_fkey;
ALTER TABLE public.facilities
  ADD CONSTRAINT facilities_program_id_fkey
  FOREIGN KEY (program_id) REFERENCES public.programs(id) ON DELETE SET NULL;

-- ---------------------------------------------------------------------
-- 2. Indexes
-- ---------------------------------------------------------------------
ALTER INDEX IF EXISTS idx_facilities_programme RENAME TO idx_facilities_program;
ALTER INDEX IF EXISTS idx_facilities_programmes RENAME TO idx_facilities_programs;
ALTER INDEX IF EXISTS idx_facilities_programme_category_id RENAME TO idx_facilities_program_id;

-- ---------------------------------------------------------------------
-- 3. Retire the second program table
-- ---------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.get_programme_category_id(text);
DROP TABLE IF EXISTS public.programme_categories;

-- ---------------------------------------------------------------------
-- 4. bulk_insert_facilities -- reproduced from the deployed definition with
--    only the column renamed. The JSON key still accepts the old spelling so
--    existing spreadsheets and saved import mappings keep working.
-- ---------------------------------------------------------------------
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

-- ---------------------------------------------------------------------
-- 5. get_facility_coverage wrapper
--
--    Renames the argument programme -> program. PostgREST resolves overloads by
--    ARGUMENT NAME, so src/integrations/supabase/analytics.ts must ship in the
--    same commit as this migration.
--
--    Also schema-qualifies is_workspace_member_v2: the deployed version sets
--    search_path TO '' while calling it unqualified, the same defect that made
--    payload_items un-writable (see 20260818000006).
-- ---------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.get_facility_coverage(uuid, date, date, text);

CREATE OR REPLACE FUNCTION public.get_facility_coverage(
  workspace_id uuid,
  start_date date DEFAULT NULL::date,
  end_date date DEFAULT NULL::date,
  program text DEFAULT NULL::text
)
RETURNS TABLE(
  facility_id uuid,
  facility_name text,
  total_deliveries bigint,
  total_items_received bigint,
  last_delivery_date date,
  avg_delivery_frequency_days numeric
)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  IF NOT public.is_workspace_member_v2(workspace_id) THEN
    RAISE EXCEPTION 'Access denied: not a member of this workspace';
  END IF;
  RETURN QUERY SELECT * FROM analytics.get_facility_coverage(workspace_id, start_date, end_date, program);
END;
$function$;

GRANT EXECUTE ON FUNCTION public.get_facility_coverage(uuid, date, date, text) TO authenticated;
