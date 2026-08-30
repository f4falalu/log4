-- =====================================================================
-- iLMD Phase 1.1 — Restore the line-item spine across the batch boundary
-- =====================================================================
--
-- PROBLEM
--   Item-level detail dies when a pre-batch becomes a delivery_batch.
--   `useConvertPreBatchToBatch` writes delivery_batches + batch_invoice_links
--   and nothing item-level, so a batch retains only aggregates -- and
--   `delivery_batches.total_quantity` is actually the FACILITY COUNT, not a
--   quantity at all. The only code that would have populated payload_items
--   (useRequisitionToPayload) was never imported and inserted three columns
--   that do not exist on the live table.
--
--   Consequences: slot assignment places facilities rather than consignments;
--   SlotAssignment.program has no possible data source; payload_items is
--   effectively empty, so useVehiclePayload / PayloadTracker / the
--   calculate-payload edge function all read nothing; and program has to be
--   reverse-engineered by string matching.
--
-- FIX
--   Make payload_items the single consignment record: one row per
--   (batch, facility, source line), carrying real quantity/weight/volume plus
--   item_id and program_id. Everything downstream -- load composition,
--   batch.program_ids, per-stop program breakdown, and the iLMD consolidation
--   engine's inputs -- then derives from ONE table.
--
--   Deliberately extends payload_items rather than adding a new table: three
--   overlapping slot-persistence models plus a tier model already exist, and
--   payload_items already has live consumers.
--
-- NOTE ON THE LIVE SHAPE
--   Two migrations defined payload_items. 20251021154000 won, so the live
--   columns are: id, payload_id, batch_id, facility_id, box_type,
--   custom_{length,width,height}_cm, quantity, weight_kg, volume_m3, status,
--   created_at. There is no `name` column.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 0. program_id on the source documents
--
--    The consignment must carry a real program key, so the documents it is
--    expanded from need one first. Today the linkage is a free-text VARCHAR
--    matched with ILIKE, and three different conventions are live at once:
--    ProgramBasedForm writes programs.code, ManualEntryForm writes a
--    programme_categories name, and useFacilities matches programs.name.
--
--    This adds the FK and backfills what is resolvable. The full nomenclature
--    unification (programme -> program, and merging programme_categories into
--    programs) is the NEXT migration; the legacy text columns stay until then.
-- ---------------------------------------------------------------------
ALTER TABLE public.requisitions
  ADD COLUMN IF NOT EXISTS program_id UUID REFERENCES public.programs(id) ON DELETE SET NULL;
ALTER TABLE public.invoices
  ADD COLUMN IF NOT EXISTS program_id UUID REFERENCES public.programs(id) ON DELETE SET NULL;
ALTER TABLE public.items
  ADD COLUMN IF NOT EXISTS program_id UUID REFERENCES public.programs(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_requisitions_program_id ON public.requisitions(program_id);
CREATE INDEX IF NOT EXISTS idx_invoices_program_id     ON public.invoices(program_id);
CREATE INDEX IF NOT EXISTS idx_items_program_id        ON public.items(program_id);

-- Resolve workspace-scoped: programs.code first, then programs.name.
UPDATE public.requisitions r
SET    program_id = p.id
FROM   public.programs p
WHERE  r.program_id IS NULL
  AND  r.program IS NOT NULL
  AND  p.workspace_id = r.workspace_id
  AND  (lower(trim(r.program)) = lower(trim(p.code))
        OR lower(trim(r.program)) = lower(trim(p.name)));

UPDATE public.invoices inv
SET    program_id = p.id
FROM   public.programs p
WHERE  inv.program_id IS NULL
  AND  inv.program IS NOT NULL
  AND  p.workspace_id = inv.workspace_id
  AND  (lower(trim(inv.program)) = lower(trim(p.code))
        OR lower(trim(inv.program)) = lower(trim(p.name)));

UPDATE public.items it
SET    program_id = p.id
FROM   public.programs p
WHERE  it.program_id IS NULL
  AND  it.program IS NOT NULL
  AND  p.workspace_id = it.workspace_id
  AND  (lower(trim(it.program)) = lower(trim(p.code))
        OR lower(trim(it.program)) = lower(trim(p.name)));

COMMENT ON COLUMN public.requisitions.program IS
  'DEPRECATED free-text program label. Use program_id.';
COMMENT ON COLUMN public.invoices.program IS
  'DEPRECATED free-text program label. Use program_id.';
COMMENT ON COLUMN public.items.program IS
  'DEPRECATED free-text program label. Use program_id.';

-- ---------------------------------------------------------------------
-- 1. Consignment columns
-- ---------------------------------------------------------------------
ALTER TABLE public.payload_items
  ADD COLUMN IF NOT EXISTS workspace_id          UUID REFERENCES public.workspaces(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS invoice_id            UUID REFERENCES public.invoices(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS invoice_line_item_id  UUID REFERENCES public.invoice_line_items(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS requisition_id        UUID REFERENCES public.requisitions(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS requisition_item_id   UUID REFERENCES public.requisition_items(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS item_id               UUID REFERENCES public.items(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS program_id            UUID REFERENCES public.programs(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS description           TEXT,
  ADD COLUMN IF NOT EXISTS unit_pack             TEXT,
  ADD COLUMN IF NOT EXISTS slot_demand           NUMERIC(10,4),
  ADD COLUMN IF NOT EXISTS temperature_required  BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS source                TEXT;

-- Provenance of the consignment: which document it was expanded from.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'payload_items_source_check'
  ) THEN
    ALTER TABLE public.payload_items
      ADD CONSTRAINT payload_items_source_check
      CHECK (source IS NULL OR source IN ('invoice', 'requisition', 'manual'));
  END IF;
END $$;

COMMENT ON COLUMN public.payload_items.workspace_id IS
  'Tenant scope. Derived from the parent delivery_batch by trigger when not supplied.';
COMMENT ON COLUMN public.payload_items.program_id IS
  'The health program this consignment belongs to. Source of truth for iLMD load composition.';
COMMENT ON COLUMN public.payload_items.slot_demand IS
  'Slot cost for this line, consistent with requisition_packaging.total_slot_demand.';
COMMENT ON COLUMN public.payload_items.source IS
  'Which document this consignment was expanded from: invoice (canonical) or requisition (fallback).';

-- ---------------------------------------------------------------------
-- 2. Derive workspace_id from the parent batch
--
--    Existing writers (useCreatePayloadItem / useUpdatePayloadItem) do not
--    supply workspace_id, so a NOT NULL column would break them. A BEFORE
--    trigger fills it instead. RLS WITH CHECK is evaluated against the row
--    AFTER BEFORE-triggers run, so the workspace-scoped policies below still
--    apply correctly.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.payload_items_set_workspace()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.workspace_id IS NULL AND NEW.batch_id IS NOT NULL THEN
    SELECT db.workspace_id INTO NEW.workspace_id
    FROM public.delivery_batches db
    WHERE db.id = NEW.batch_id;
  END IF;

  -- Fall back to the invoice, for consignments created before batching.
  IF NEW.workspace_id IS NULL AND NEW.invoice_id IS NOT NULL THEN
    SELECT i.workspace_id INTO NEW.workspace_id
    FROM public.invoices i
    WHERE i.id = NEW.invoice_id;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS payload_items_set_workspace_trigger ON public.payload_items;
CREATE TRIGGER payload_items_set_workspace_trigger
  BEFORE INSERT OR UPDATE ON public.payload_items
  FOR EACH ROW
  EXECUTE FUNCTION public.payload_items_set_workspace();

-- Backfill existing rows from their parent batch.
UPDATE public.payload_items pi
SET    workspace_id = db.workspace_id
FROM   public.delivery_batches db
WHERE  pi.batch_id = db.id
  AND  pi.workspace_id IS NULL;

-- ---------------------------------------------------------------------
-- 3. Indexes for the composition / consolidation reads
-- ---------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_payload_items_batch_facility
  ON public.payload_items(batch_id, facility_id);
CREATE INDEX IF NOT EXISTS idx_payload_items_batch_program
  ON public.payload_items(batch_id, program_id);
CREATE INDEX IF NOT EXISTS idx_payload_items_workspace
  ON public.payload_items(workspace_id);
CREATE INDEX IF NOT EXISTS idx_payload_items_invoice
  ON public.payload_items(invoice_id);
CREATE INDEX IF NOT EXISTS idx_payload_items_program
  ON public.payload_items(program_id);

-- Expanding the same invoice line into the same batch twice is a bug.
CREATE UNIQUE INDEX IF NOT EXISTS uq_payload_items_batch_invoice_line
  ON public.payload_items(batch_id, invoice_line_item_id)
  WHERE invoice_line_item_id IS NOT NULL;

-- ---------------------------------------------------------------------
-- 4. Workspace-scoped RLS
--
--    The previous policies were `auth.role() = 'authenticated'` for SELECT --
--    i.e. every authenticated user in every workspace could read every
--    payload item -- and writes were gated on the pre-RBAC-v2 has_role()
--    helper. Replace both with the v2 convention.
-- ---------------------------------------------------------------------
ALTER TABLE public.payload_items ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Authenticated users can view payload items"   ON public.payload_items;
DROP POLICY IF EXISTS "Warehouse officers can manage payload items"  ON public.payload_items;
DROP POLICY IF EXISTS payload_items_select ON public.payload_items;
DROP POLICY IF EXISTS payload_items_insert ON public.payload_items;
DROP POLICY IF EXISTS payload_items_update ON public.payload_items;
DROP POLICY IF EXISTS payload_items_delete ON public.payload_items;

CREATE POLICY payload_items_select ON public.payload_items
  FOR SELECT TO authenticated
  USING (public.is_workspace_member_v2(workspace_id));

CREATE POLICY payload_items_insert ON public.payload_items
  FOR INSERT TO authenticated
  WITH CHECK (
    public.has_workspace_role(
      workspace_id,
      ARRAY['owner', 'admin', 'ops_manager', 'fleet_manager']
    )
  );

CREATE POLICY payload_items_update ON public.payload_items
  FOR UPDATE TO authenticated
  USING (
    public.has_workspace_role(
      workspace_id,
      ARRAY['owner', 'admin', 'ops_manager', 'fleet_manager']
    )
  )
  WITH CHECK (
    public.has_workspace_role(
      workspace_id,
      ARRAY['owner', 'admin', 'ops_manager', 'fleet_manager']
    )
  );

CREATE POLICY payload_items_delete ON public.payload_items
  FOR DELETE TO authenticated
  USING (
    public.has_workspace_role(
      workspace_id,
      ARRAY['owner', 'admin', 'ops_manager', 'fleet_manager']
    )
  );

-- ---------------------------------------------------------------------
-- 5. batch_invoice_links.facility_id was never populated
--
--    usePreBatch inserted only (workspace_id, batch_id, invoice_id), so the
--    canonical batch<->invoice link lost the facility dimension. Backfill from
--    the invoice; the client insert is fixed in the same change.
-- ---------------------------------------------------------------------
UPDATE public.batch_invoice_links bil
SET    facility_id = i.facility_id
FROM   public.invoices i
WHERE  bil.invoice_id = i.id
  AND  bil.facility_id IS NULL
  AND  i.facility_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_batch_invoice_links_batch_facility
  ON public.batch_invoice_links(batch_id, facility_id);
