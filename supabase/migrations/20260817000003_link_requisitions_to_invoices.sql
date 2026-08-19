-- =====================================================================
-- Requisition → Invoice: catalog identity, atomic creation, idempotency
--
-- Two gaps this closes.
--
-- 1. `requisition_items` has no link to the `items` catalog. Every create path
--    already knows exactly which catalog row a line came from — the program
--    picker holds `items.id` in hand, and the document parser resolves names to
--    catalog rows — but there is nowhere to put it, so the identity is thrown
--    away at insert. Downstream, `ReadyRequestForm` has to re-guess the item
--    from its name when building an invoice, and `invoice_line_items.item_id`
--    (which DOES exist) is left null. `item_id` + match metadata makes the
--    resolution durable and auditable.
--
-- 2. Invoice creation is two non-transactional client inserts (invoice, then
--    line items). A failure on the second leaves an invoice with no lines. And
--    nothing stops two invoices being created for one requisition, while
--    `useInvoiceByRequisitionId` uses `.maybeSingle()`, which throws on 2 rows.
--    `create_invoice_with_items()` makes creation atomic and idempotent, and a
--    partial unique index enforces it at the DB level.
--
-- Also adds the `requisition_items.requisition_id` FK, which has never existed:
-- deleting a requisition silently orphans its line items today.
--
-- Verified against the live DB before writing: 0 orphaned requisition_items,
-- 0 invoices with a non-null requisition_id, and `idx_invoices_requisition`
-- on invoices(requisition_id) ALREADY EXISTS (so it is not recreated here).
-- =====================================================================

-- ---------------------------------------------------------------------
-- STEP 1 — Catalog link + match provenance on requisition lines
-- ---------------------------------------------------------------------

ALTER TABLE public.requisition_items
  ADD COLUMN IF NOT EXISTS item_id UUID REFERENCES public.items(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS match_confidence NUMERIC(5,4),
  ADD COLUMN IF NOT EXISTS match_source TEXT;

COMMENT ON COLUMN public.requisition_items.item_id IS
  'Catalog item this line resolves to. NULL means free text (no catalog match).
   ON DELETE SET NULL: the requisition keeps item_name as the historical record
   even if the catalog row is later removed.';

COMMENT ON COLUMN public.requisition_items.match_confidence IS
  '0..1 confidence of the item_id resolution. 1 for user-picked or exact
   matches, a fractional score for fuzzy document-import matches, NULL when
   there is no match.';

COMMENT ON COLUMN public.requisition_items.match_source IS
  'How item_id was resolved. Consumed by the requisition upload/parser review
   UI and by the requisition→invoice payload builder.';

-- Idempotent CHECKs: drop-then-add so re-running the migration cannot fail on
-- an already-present constraint (ADD CONSTRAINT has no IF NOT EXISTS).
ALTER TABLE public.requisition_items
  DROP CONSTRAINT IF EXISTS requisition_items_match_confidence_check;
ALTER TABLE public.requisition_items
  ADD CONSTRAINT requisition_items_match_confidence_check
  CHECK (match_confidence IS NULL OR (match_confidence >= 0 AND match_confidence <= 1));

ALTER TABLE public.requisition_items
  DROP CONSTRAINT IF EXISTS requisition_items_match_source_check;
ALTER TABLE public.requisition_items
  ADD CONSTRAINT requisition_items_match_source_check
  CHECK (match_source IS NULL OR match_source IN (
    'catalog_pick',     -- user picked the row from the program list / autocomplete
    'exact_name',       -- parser: normalised name matched a catalog row exactly
    'code',             -- parser: matched on items.serial_number (product code)
    'fuzzy_name',       -- parser: similarity match below 1.0, human-confirmed
    'manual_override',  -- parser proposed X, the user chose Y instead
    'unmatched'         -- deliberately recorded as free text
  ));

-- Partial: only matched lines are ever looked up by catalog item.
CREATE INDEX IF NOT EXISTS idx_requisition_items_item_id
  ON public.requisition_items (item_id)
  WHERE item_id IS NOT NULL;

-- ---------------------------------------------------------------------
-- STEP 2 — The missing parent FK
--
-- requisition_items had only a pkey and a quantity CHECK: no FK to
-- requisitions at all. CASCADE matches what the UI already implies (deleting a
-- requisition deletes its lines) and lets PostgREST embed the relationship.
-- ---------------------------------------------------------------------

ALTER TABLE public.requisition_items
  DROP CONSTRAINT IF EXISTS requisition_items_requisition_id_fkey;
ALTER TABLE public.requisition_items
  ADD CONSTRAINT requisition_items_requisition_id_fkey
  FOREIGN KEY (requisition_id) REFERENCES public.requisitions(id) ON DELETE CASCADE;

-- ---------------------------------------------------------------------
-- STEP 3 — One live invoice per requisition
--
-- Partial rather than a plain UNIQUE constraint: a cancelled invoice must not
-- block re-invoicing the requisition, which `UNIQUE (requisition_id)` would do
-- permanently.
--
-- NOTE for readers of the client code: because this index is partial,
-- `useInvoiceByRequisitionId` MUST filter `status <> 'cancelled'` — otherwise a
-- requisition with one cancelled and one live invoice returns 2 rows and its
-- `.maybeSingle()` throws.
--
-- Caveat: a 'cancelled' → 'draft' transition can now raise unique_violation.
-- Unreachable through the UI (InvoiceStatusActions.getAvailableStates returns
-- [] for 'cancelled') and the correct outcome if ever attempted.
-- ---------------------------------------------------------------------

CREATE UNIQUE INDEX IF NOT EXISTS uq_invoices_active_requisition
  ON public.invoices (requisition_id)
  WHERE requisition_id IS NOT NULL AND status <> 'cancelled';

-- ---------------------------------------------------------------------
-- STEP 4 — Server-side invoice number allocation
--
-- Mirrors the client's generateInvoiceNumber() format (INV-YYYYMM-XXXXXX) but
-- adds the collision retry the client version lacks, and respects the existing
-- invoices_invoice_number_key unique constraint.
-- ---------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.generate_invoice_number()
RETURNS TEXT
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_prefix    TEXT := 'INV-' || to_char(now(), 'YYYYMM') || '-';
  v_candidate TEXT;
  v_tries     INT := 0;
BEGIN
  LOOP
    v_candidate := v_prefix || upper(substr(md5(gen_random_uuid()::text), 1, 6));
    EXIT WHEN NOT EXISTS (
      SELECT 1 FROM public.invoices WHERE invoice_number = v_candidate
    );
    v_tries := v_tries + 1;
    IF v_tries > 20 THEN
      RAISE EXCEPTION 'Could not allocate a unique invoice number after 20 attempts';
    END IF;
  END LOOP;
  RETURN v_candidate;
END;
$$;

GRANT EXECUTE ON FUNCTION public.generate_invoice_number() TO authenticated;

COMMENT ON FUNCTION public.generate_invoice_number() IS
  'Allocates an unused INV-YYYYMM-XXXXXX invoice number, retrying on collision.';

-- ---------------------------------------------------------------------
-- STEP 5 — Atomic, idempotent invoice creation
--
-- SECURITY INVOKER (the default — stated explicitly here because it is load
-- bearing): rbac_invoices_insert restricts invoice creation to owner/admin/
-- ops_manager. SECURITY DEFINER would bypass that and let any authenticated
-- user, including viewers and drivers, create invoices.
--
-- The function takes a payload and does NOT build one. All requisition→invoice
-- mapping lives in src/lib/requisition-to-invoice.ts so there is exactly one
-- implementation of it; duplicating that logic in SQL is precisely what this
-- feature exists to avoid.
-- ---------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.create_invoice_with_items(
  p_invoice JSONB,
  p_items   JSONB DEFAULT '[]'::jsonb
)
RETURNS UUID
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_invoice_id     UUID;
  v_requisition_id UUID := NULLIF(p_invoice->>'requisition_id', '')::uuid;
  v_existing       UUID;
BEGIN
  -- Idempotency: a live invoice for this requisition is returned as-is rather
  -- than erroring, so repeated Generate clicks and bulk runs are safe.
  IF v_requisition_id IS NOT NULL THEN
    SELECT id INTO v_existing
      FROM public.invoices
     WHERE requisition_id = v_requisition_id
       AND status <> 'cancelled'
     LIMIT 1;
    IF v_existing IS NOT NULL THEN
      RETURN v_existing;
    END IF;
  END IF;

  BEGIN
    INSERT INTO public.invoices (
      invoice_number, ref_number, requisition_id, program,
      warehouse_id, facility_id, workspace_id, status,
      total_price, total_weight_kg, total_volume_m3,
      packaging_required, notes, created_by
    ) VALUES (
      COALESCE(NULLIF(p_invoice->>'invoice_number', ''), public.generate_invoice_number()),
      NULLIF(p_invoice->>'ref_number', ''),
      v_requisition_id,
      NULLIF(p_invoice->>'program', ''),
      (p_invoice->>'warehouse_id')::uuid,
      (p_invoice->>'facility_id')::uuid,
      (p_invoice->>'workspace_id')::uuid,
      COALESCE(NULLIF(p_invoice->>'status', ''), 'draft'),
      COALESCE((p_invoice->>'total_price')::numeric, 0),
      NULLIF(p_invoice->>'total_weight_kg', '')::numeric,
      NULLIF(p_invoice->>'total_volume_m3', '')::numeric,
      COALESCE((p_invoice->>'packaging_required')::boolean, false),
      NULLIF(p_invoice->>'notes', ''),
      auth.uid()
    )
    RETURNING id INTO v_invoice_id;
  EXCEPTION WHEN unique_violation THEN
    -- Lost a race against a concurrent generate: return the winner's invoice.
    IF v_requisition_id IS NOT NULL THEN
      SELECT id INTO v_existing
        FROM public.invoices
       WHERE requisition_id = v_requisition_id
         AND status <> 'cancelled'
       LIMIT 1;
      IF v_existing IS NOT NULL THEN
        RETURN v_existing;
      END IF;
    END IF;
    RAISE;
  END;

  INSERT INTO public.invoice_line_items (
    invoice_id, item_id, serial_number, description, unit_pack, category,
    weight_kg, volume_m3, batch_number, mfg_date, expiry_date,
    unit_price, quantity, total_price
  )
  SELECT
    v_invoice_id,
    NULLIF(e->>'item_id', '')::uuid,
    NULLIF(e->>'serial_number', ''),
    e->>'description',
    NULLIF(e->>'unit_pack', ''),
    NULLIF(e->>'category', ''),
    NULLIF(e->>'weight_kg', '')::numeric,
    NULLIF(e->>'volume_m3', '')::numeric,
    NULLIF(e->>'batch_number', ''),
    NULLIF(e->>'mfg_date', '')::date,
    NULLIF(e->>'expiry_date', '')::date,
    COALESCE((e->>'unit_price')::numeric, 0),
    COALESCE((e->>'quantity')::int, 0),
    COALESCE((e->>'total_price')::numeric, 0)
  FROM jsonb_array_elements(p_items) AS e
  -- description is NOT NULL on the table; a blank row would abort the whole
  -- insert. The TS builder already reports these as `skipped`.
  WHERE COALESCE(e->>'description', '') <> '';

  RETURN v_invoice_id;
END;
$$;

GRANT EXECUTE ON FUNCTION public.create_invoice_with_items(JSONB, JSONB) TO authenticated;

COMMENT ON FUNCTION public.create_invoice_with_items(JSONB, JSONB) IS
  'Creates an invoice and its line items in one transaction. Idempotent per
   requisition: returns the existing live invoice instead of creating a second.
   SECURITY INVOKER so rbac_invoices_insert still applies. Payload is built by
   src/lib/requisition-to-invoice.ts.';
