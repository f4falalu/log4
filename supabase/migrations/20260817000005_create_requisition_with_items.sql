-- =====================================================================
-- Atomic requisition creation + bulk import primitive
--
-- Why this exists.
--
-- `useCreateRequisition` does two non-transactional client inserts: the
-- requisition, then its items. A failure on the second leaves a requisition
-- with no lines and nothing rolls back — the exact flaw that
-- 20260817000003 fixed for invoices with create_invoice_with_items(). Doing it
-- by hand once is survivable; the crosstab bulk import turns one document into
-- ~20 requisitions, so it becomes 20 chances to half-create.
--
-- It also generates `requisition_number` client-side as
-- `REQ-${Date.now()}-${random}` with no uniqueness retry, against a live
-- `requisitions_requisition_number_key` UNIQUE constraint. In a tight bulk loop
-- Date.now() repeats, and the only thing standing between that and a failed
-- insert is 9 chars of Math.random().
--
-- Verified against the live DB before writing:
--   * requisitions_requisition_number_key  UNIQUE (requisition_number)
--   * requisition_items.quantity           integer NOT NULL CHECK (quantity > 0)
--   * requisition_items.item_name           text NOT NULL
--   * requisition_items.unit                text NOT NULL DEFAULT 'units'
--   * requisitions INSERT RLS requires requested_by = auth.uid()
--   * existing numbers are the opaque epoch form (REQ-1778157796554-7HC8AIZXI);
--     8 rows total, so switching to the readable INV-style format costs nothing.
-- =====================================================================

-- ---------------------------------------------------------------------
-- STEP 1 — Server-side requisition number allocation
--
-- Deliberately mirrors generate_invoice_number() so the two domains read the
-- same way: REQ-YYYYMM-XXXXXX, with the collision retry the client lacks.
-- ---------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.generate_requisition_number()
RETURNS TEXT
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_prefix    TEXT := 'REQ-' || to_char(now(), 'YYYYMM') || '-';
  v_candidate TEXT;
  v_tries     INT := 0;
BEGIN
  LOOP
    v_candidate := v_prefix || upper(substr(md5(gen_random_uuid()::text), 1, 6));
    EXIT WHEN NOT EXISTS (
      SELECT 1 FROM public.requisitions WHERE requisition_number = v_candidate
    );
    v_tries := v_tries + 1;
    IF v_tries > 20 THEN
      RAISE EXCEPTION 'Could not allocate a unique requisition number after 20 attempts';
    END IF;
  END LOOP;
  RETURN v_candidate;
END;
$$;

GRANT EXECUTE ON FUNCTION public.generate_requisition_number() TO authenticated;

COMMENT ON FUNCTION public.generate_requisition_number() IS
  'Allocates an unused REQ-YYYYMM-XXXXXX requisition number, retrying on collision.';

-- ---------------------------------------------------------------------
-- STEP 2 — One requisition + its lines, atomically
--
-- SECURITY INVOKER (the default — stated explicitly because it is load
-- bearing): the requisitions INSERT policy requires
-- `requested_by = auth.uid()` AND workspace membership, and the
-- requisition_items INSERT policy re-checks the parent's requested_by.
-- SECURITY DEFINER would bypass both and let any authenticated user write a
-- requisition into any workspace.
--
-- The function takes a payload and does NOT build one. Crosstab unpivoting,
-- catalog matching and facility resolution all live in the client
-- (src/lib/requisition-import/); duplicating that in SQL is what this feature
-- exists to avoid.
-- ---------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.create_requisition_with_items(
  p_requisition JSONB,
  p_items       JSONB DEFAULT '[]'::jsonb
)
RETURNS UUID
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_requisition_id UUID;
  v_number         TEXT := NULLIF(p_requisition->>'requisition_number', '');
  v_tries          INT := 0;
BEGIN
  -- Retry loop rather than a single insert: generate_requisition_number()
  -- checks for a free number, but two concurrent bulk imports can still pick
  -- the same one between the check and the insert.
  LOOP
    BEGIN
      INSERT INTO public.requisitions (
        requisition_number, facility_id, warehouse_id, requested_by,
        status, priority, requested_delivery_date, notes,
        program, purpose, sriv_number, received_from, issued_to,
        pharmacy_incharge, facility_incharge, submission_date, workspace_id
      ) VALUES (
        COALESCE(v_number, public.generate_requisition_number()),
        (p_requisition->>'facility_id')::uuid,
        (p_requisition->>'warehouse_id')::uuid,
        auth.uid(),
        COALESCE(NULLIF(p_requisition->>'status', ''), 'pending'),
        COALESCE(NULLIF(p_requisition->>'priority', ''), 'medium'),
        (p_requisition->>'requested_delivery_date')::date,
        NULLIF(p_requisition->>'notes', ''),
        NULLIF(p_requisition->>'program', ''),
        COALESCE(NULLIF(p_requisition->>'purpose', ''), 'requisition'),
        NULLIF(p_requisition->>'sriv_number', ''),
        NULLIF(p_requisition->>'received_from', ''),
        NULLIF(p_requisition->>'issued_to', ''),
        NULLIF(p_requisition->>'pharmacy_incharge', ''),
        NULLIF(p_requisition->>'facility_incharge', ''),
        NULLIF(p_requisition->>'submission_date', '')::date,
        (p_requisition->>'workspace_id')::uuid
      )
      RETURNING id INTO v_requisition_id;
      EXIT;
    EXCEPTION WHEN unique_violation THEN
      -- Only a caller-supplied number is a hard error; a generated collision is
      -- retryable, so clear it and let the next pass allocate a fresh one.
      IF v_number IS NOT NULL THEN
        RAISE EXCEPTION 'Requisition number % is already in use', v_number;
      END IF;
      v_tries := v_tries + 1;
      IF v_tries > 5 THEN
        RAISE EXCEPTION 'Could not insert requisition after 5 number collisions';
      END IF;
    END;
  END LOOP;

  INSERT INTO public.requisition_items (
    requisition_id, item_name, quantity, unit,
    weight_kg, volume_m3, temperature_required, handling_instructions,
    unit_price, total_price, item_id, match_confidence, match_source
  )
  SELECT
    v_requisition_id,
    e->>'item_name',
    (e->>'quantity')::int,
    COALESCE(NULLIF(e->>'unit', ''), 'units'),
    NULLIF(e->>'weight_kg', '')::numeric,
    NULLIF(e->>'volume_m3', '')::numeric,
    COALESCE((e->>'temperature_required')::boolean, false),
    NULLIF(e->>'handling_instructions', ''),
    COALESCE(NULLIF(e->>'unit_price', '')::numeric, 0),
    COALESCE(
      NULLIF(e->>'total_price', '')::numeric,
      COALESCE(NULLIF(e->>'unit_price', '')::numeric, 0) * COALESCE((e->>'quantity')::int, 0)
    ),
    NULLIF(e->>'item_id', '')::uuid,
    NULLIF(e->>'match_confidence', '')::numeric,
    NULLIF(e->>'match_source', '')
  FROM jsonb_array_elements(p_items) AS e
  -- item_name is NOT NULL and quantity carries CHECK (quantity > 0): a blank or
  -- zero line would abort the whole insert. In a crosstab, a zero or empty cell
  -- means "nothing allocated to this facility", which is not a line at all.
  WHERE COALESCE(e->>'item_name', '') <> ''
    AND COALESCE(NULLIF(e->>'quantity', '')::int, 0) > 0;

  RETURN v_requisition_id;
END;
$$;

GRANT EXECUTE ON FUNCTION public.create_requisition_with_items(JSONB, JSONB) TO authenticated;

COMMENT ON FUNCTION public.create_requisition_with_items(JSONB, JSONB) IS
  'Creates a requisition and its line items in one transaction. Blank-name and
   non-positive-quantity lines are dropped rather than aborting the insert.
   SECURITY INVOKER so the requisitions/requisition_items INSERT policies still
   apply. Payload is built by src/lib/requisition-import/.';

-- ---------------------------------------------------------------------
-- STEP 3 — Whole-document bulk import
--
-- All-or-nothing, unlike the bulk INVOICE path (which is a client-side loop
-- with continue-on-error). The difference is deliberate and worth stating:
--
--   * Bulk invoicing acts on an arbitrary user selection of unrelated
--     requisitions, so one bad row should not abandon the other 49.
--   * A crosstab plan is ONE document that is one logical allocation. Importing
--     12 of its 20 facilities leaves the user unable to tell what to re-upload,
--     and the review step has already resolved every facility — so a failure
--     here is a genuine data problem, not a per-row hiccup.
--
-- Returns one row per created requisition so the client can report and link.
-- ---------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.create_requisitions_bulk(p_batch JSONB)
RETURNS TABLE (requisition_id UUID, requisition_number TEXT, facility_id UUID)
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_entry JSONB;
  v_id    UUID;
BEGIN
  IF jsonb_typeof(p_batch) <> 'array' THEN
    RAISE EXCEPTION 'p_batch must be a JSON array of { requisition, items } objects';
  END IF;

  FOR v_entry IN SELECT * FROM jsonb_array_elements(p_batch) LOOP
    v_id := public.create_requisition_with_items(
      v_entry->'requisition',
      COALESCE(v_entry->'items', '[]'::jsonb)
    );

    RETURN QUERY
      SELECT r.id, r.requisition_number, r.facility_id
        FROM public.requisitions r
       WHERE r.id = v_id;
  END LOOP;
END;
$$;

GRANT EXECUTE ON FUNCTION public.create_requisitions_bulk(JSONB) TO authenticated;

COMMENT ON FUNCTION public.create_requisitions_bulk(JSONB) IS
  'Creates many requisitions from one import in a single transaction (all or
   nothing). Input is [{ requisition: {...}, items: [...] }]. Used by the
   crosstab/bulk-plan requisition import.';
