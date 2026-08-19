-- =====================================================================
-- iLMD Phase 1.4 -- Multi-program batches
-- =====================================================================
--
-- WHY
--   `delivery_batches.medication_type` is a scalar TEXT NOT NULL, so a batch
--   was single-program by construction and literally could not declare that it
--   carries Essential Medicines + Family Planning + Malaria + MNCH. In practice
--   the conversion path hardcoded it to 'Mixed', which says nothing.
--
--   medication_type is deliberately NOT dropped: it is NOT NULL and is still
--   read by the stock analytics family (get_stock_* group by it) and by
--   recurring_schedules. It stays dual-written; its readers migrate later.
-- =====================================================================

ALTER TABLE public.delivery_batches
  ADD COLUMN IF NOT EXISTS program_ids UUID[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS plan_id UUID REFERENCES public.integrated_delivery_plans(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_delivery_batches_programs
  ON public.delivery_batches USING GIN (program_ids);
CREATE INDEX IF NOT EXISTS idx_delivery_batches_plan
  ON public.delivery_batches(plan_id);

COMMENT ON COLUMN public.delivery_batches.program_ids IS
  'Programs carried by this batch, derived from its consignments (payload_items.program_id).';
COMMENT ON COLUMN public.delivery_batches.medication_type IS
  'DEPRECATED as a program dimension. Retained NOT NULL for stock analytics and recurring_schedules; use program_ids.';

-- ---------------------------------------------------------------------
-- Keep program_ids in sync with the batch's consignments.
--
-- Consignments are written after the batch row exists, so a row trigger on
-- payload_items recomputes the parent batch rather than trying to populate
-- program_ids at insert time.
--
-- NEW is unassigned during DELETE (and OLD during INSERT), so both are guarded
-- by TG_OP rather than COALESCE'd -- referencing the unassigned record raises
-- "record new is not assigned yet". An UPDATE that moves a consignment between
-- batches must resync both the old and the new batch.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.sync_batch_program_ids()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_new_batch UUID;
  v_old_batch UUID;
BEGIN
  IF TG_OP <> 'DELETE' THEN
    v_new_batch := NEW.batch_id;
  END IF;

  IF TG_OP <> 'INSERT' THEN
    v_old_batch := OLD.batch_id;
  END IF;

  IF v_new_batch IS NOT NULL THEN
    UPDATE public.delivery_batches db
    SET    program_ids = COALESCE(
             (SELECT array_agg(DISTINCT pi.program_id)
              FROM   public.payload_items pi
              WHERE  pi.batch_id = v_new_batch
                AND  pi.program_id IS NOT NULL),
             '{}'::uuid[]
           )
    WHERE  db.id = v_new_batch;
  END IF;

  IF v_old_batch IS NOT NULL AND v_old_batch IS DISTINCT FROM v_new_batch THEN
    UPDATE public.delivery_batches db
    SET    program_ids = COALESCE(
             (SELECT array_agg(DISTINCT pi.program_id)
              FROM   public.payload_items pi
              WHERE  pi.batch_id = v_old_batch
                AND  pi.program_id IS NOT NULL),
             '{}'::uuid[]
           )
    WHERE  db.id = v_old_batch;
  END IF;

  -- AFTER row triggers ignore the return value.
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS payload_items_sync_batch_programs ON public.payload_items;
CREATE TRIGGER payload_items_sync_batch_programs
  AFTER INSERT OR UPDATE OF program_id, batch_id OR DELETE ON public.payload_items
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_batch_program_ids();

-- Backfill for any batches that already have consignments.
UPDATE public.delivery_batches db
SET    program_ids = sub.ids
FROM (
  SELECT batch_id, array_agg(DISTINCT program_id) AS ids
  FROM   public.payload_items
  WHERE  batch_id IS NOT NULL AND program_id IS NOT NULL
  GROUP BY batch_id
) sub
WHERE db.id = sub.batch_id;
