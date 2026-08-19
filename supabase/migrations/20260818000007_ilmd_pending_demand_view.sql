-- =====================================================================
-- iLMD pending demand -- the input to consolidation
-- =====================================================================
--
-- Consolidation happens BEFORE routing, so its input is demand that has not yet
-- been assigned to a batch: one row per (facility, program) with the packages,
-- weight, volume and slot demand rolled up.
--
--   Program -> Demand -> [THIS VIEW] -> Delivery Requirement
--           -> Integrated Delivery Plan -> Route -> Batch -> Vehicle
--
-- Source is invoice_line_items, because the invoice is the finalised document
-- and is where the program lives. weight_kg / volume_m3 are PER UNIT on
-- invoice_line_items, so they are multiplied by quantity here -- the same
-- convention documented in src/lib/requisition-to-invoice.ts.
--
-- Requisitions are unioned in as a fallback so demand that never went through
-- invoicing is still visible to the planner, mirroring the client-side
-- expansion fallback in useConvertPreBatchToBatch.
-- =====================================================================

CREATE OR REPLACE VIEW public.ilmd_pending_demand_v AS
WITH invoice_demand AS (
  SELECT
    i.workspace_id,
    i.facility_id,
    i.program_id,
    i.id                                       AS source_invoice_id,
    i.requisition_id                           AS source_requisition_id,
    i.created_at                               AS submitted_at,
    SUM(COALESCE(li.quantity, 0))              AS packages,
    SUM(COALESCE(li.weight_kg, 0) * COALESCE(li.quantity, 0)) AS weight_kg,
    SUM(COALESCE(li.volume_m3, 0) * COALESCE(li.quantity, 0)) AS volume_m3
  FROM public.invoices i
  JOIN public.invoice_line_items li ON li.invoice_id = i.id
  WHERE i.facility_id IS NOT NULL
    AND i.status NOT IN ('cancelled', 'completed', 'dispatched')
    -- Not yet committed to a batch.
    AND NOT EXISTS (
      SELECT 1 FROM public.batch_invoice_links bil WHERE bil.invoice_id = i.id
    )
  GROUP BY i.workspace_id, i.facility_id, i.program_id, i.id, i.requisition_id, i.created_at
),
requisition_demand AS (
  SELECT
    r.workspace_id,
    r.facility_id,
    r.program_id,
    NULL::uuid                                 AS source_invoice_id,
    r.id                                       AS source_requisition_id,
    r.created_at                               AS submitted_at,
    SUM(COALESCE(NULLIF(ri.qty_issued, 0), ri.quantity, 0)) AS packages,
    SUM(COALESCE(ri.weight_kg, 0) * COALESCE(NULLIF(ri.qty_issued, 0), ri.quantity, 0)) AS weight_kg,
    SUM(COALESCE(ri.volume_m3, 0) * COALESCE(NULLIF(ri.qty_issued, 0), ri.quantity, 0)) AS volume_m3
  FROM public.requisitions r
  JOIN public.requisition_items ri ON ri.requisition_id = r.id
  WHERE r.facility_id IS NOT NULL
    AND r.batch_id IS NULL
    AND r.status NOT IN ('cancelled', 'rejected', 'fulfilled', 'assigned_to_batch', 'in_transit')
    -- Skip requisitions that already produced an invoice; that invoice is the
    -- canonical demand and is covered above.
    AND NOT EXISTS (
      SELECT 1 FROM public.invoices i2
      WHERE i2.requisition_id = r.id AND i2.status <> 'cancelled'
    )
  GROUP BY r.workspace_id, r.facility_id, r.program_id, r.id, r.created_at
),
combined AS (
  SELECT * FROM invoice_demand
  UNION ALL
  SELECT * FROM requisition_demand
)
SELECT
  c.workspace_id,
  c.facility_id,
  c.program_id,
  c.source_invoice_id,
  c.source_requisition_id,
  c.submitted_at,
  c.packages::integer                          AS packages,
  ROUND(c.weight_kg::numeric, 3)               AS weight_kg,
  ROUND(c.volume_m3::numeric, 4)               AS volume_m3,
  -- Slot demand approximated from volume against the 'box_m' packaging preset
  -- (0.142 m3), consistent with calculate_payload_volume. Replaced by the real
  -- figure once requisition_packaging is present.
  ROUND(GREATEST(c.volume_m3 / 0.142, 0)::numeric, 4) AS slot_demand,
  COALESCE(p.requires_cold_chain, FALSE)       AS requires_cold_chain,
  p.priority_tier                              AS priority_tier,
  p.name                                       AS program_name
FROM combined c
LEFT JOIN public.programs p ON p.id = c.program_id;

COMMENT ON VIEW public.ilmd_pending_demand_v IS
  'Unbatched demand per (facility, program): the input to iLMD consolidation. Weight/volume are already multiplied by quantity.';

GRANT SELECT ON public.ilmd_pending_demand_v TO authenticated;
