-- =====================================================================
-- Repair update_payload_totals(): search_path="" with unqualified names
-- made payload_items completely un-writable
-- =====================================================================
--
-- SYMPTOM
--   Every INSERT into public.payload_items failed with:
--     42P01: relation "payloads" does not exist
--     CONTEXT: PL/pgSQL function public.update_payload_totals() line 3
--
--   public.payloads DOES exist (relkind='r'). The function is declared
--   SET search_path="" but its body referenced `payloads` and `payload_items`
--   unqualified, so neither name could resolve. This is the same breakage
--   family as the six analytics wrappers hardened with search_path="" without
--   schema-qualifying their bodies.
--
-- WHY THIS MATTERS
--   This is the second half of the broken consignment spine. 20260818000001
--   fixed the fact that nothing ever *wrote* consignments; this fixes the fact
--   that nothing ever *could*. It explains why payload_items held exactly 0
--   rows against 10 delivery batches, and why useVehiclePayload, PayloadTracker
--   and the calculate-payload edge function all read nothing. The dead
--   useRequisitionToPayload hook would have failed here too, had it been wired.
--
-- WHAT CHANGES
--   1. Schema-qualify every reference, keeping the secure search_path="".
--   2. Guard NEW/OLD by TG_OP. The original used
--      COALESCE(NEW.payload_id, OLD.payload_id), which raises
--      "record new is not assigned yet" on DELETE.
--   3. Skip entirely when payload_id IS NULL -- consignments written by the
--      batch conversion path do not belong to a legacy payload, and previously
--      every one of them would still have run a pointless UPDATE.
--
--   Volume is deliberately left NOT multiplied by quantity, preserving the
--   original semantics. That looks inconsistent with the weight calculation
--   (which does multiply) and is flagged rather than silently changed, since
--   any existing payloads rows were computed under the old behaviour.
-- =====================================================================

CREATE OR REPLACE FUNCTION public.update_payload_totals()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_payload_id UUID;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_payload_id := OLD.payload_id;
  ELSE
    v_payload_id := NEW.payload_id;
  END IF;

  -- Consignments written by the batch conversion path have no legacy payload.
  IF v_payload_id IS NULL THEN
    RETURN NULL;
  END IF;

  UPDATE public.payloads
  SET
    total_weight_kg = (
      SELECT COALESCE(SUM(pi.weight_kg * pi.quantity), 0)
      FROM public.payload_items pi
      WHERE pi.payload_id = v_payload_id
    ),
    total_volume_m3 = (
      SELECT COALESCE(SUM(pi.volume_m3), 0)
      FROM public.payload_items pi
      WHERE pi.payload_id = v_payload_id
    ),
    updated_at = NOW()
  WHERE id = v_payload_id;

  RETURN NULL;
END;
$$;

COMMENT ON FUNCTION public.update_payload_totals() IS
  'Rolls payload_items totals up to public.payloads. Schema-qualified because search_path is empty.';
