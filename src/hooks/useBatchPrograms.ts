import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';

/**
 * Programs carried by each delivery batch.
 *
 * Primary source is the batch's consignments (`payload_items.program_id`),
 * written at batch conversion by `useConvertPreBatchToBatch`.
 *
 * This used to reverse-engineer programs by string-matching up the document
 * chain -- requisitions filtered by `batch_id`, then invoices filtered by those
 * requisition ids. That was unreliable in three ways: the invoice pass was
 * subordinate to the requisition pass, so a batch whose requisitions were never
 * stamped with `batch_id` yielded nothing; `batch_invoice_links` (the canonical
 * batch/invoice link) was never consulted; and it compared free-text labels
 * written under three different conventions.
 *
 * Consignments carry `program_id` directly, so the primary path is now a single
 * read. The legacy scan is retained only as a fallback for batches created
 * before the consignment spine existed, which have no payload_items rows.
 *
 * Returns a map of deliveryBatchId -> sorted distinct program names.
 */
export function useBatchPrograms(batchIds: string[]) {
  return useQuery({
    queryKey: ['batch-programs', batchIds],
    enabled: batchIds.length > 0,
    queryFn: () => fetchProgramsForBatches(batchIds),
  });
}

export async function fetchProgramsForBatches(
  batchIds: string[]
): Promise<Record<string, string[]>> {
  if (batchIds.length === 0) return {};


  const { data: consignments, error } = await supabase
    .from('payload_items')
    .select('batch_id, program_id, program:programs(name)')
    .in('batch_id', batchIds)
    .not('program_id', 'is', null);

  if (error) {
    console.error('Failed to read batch consignments for programs:', error);
  }

  const batchPrograms = new Map<string, Set<string>>();

  for (const row of (consignments ?? []) as any[]) {
    const name: string | undefined = row.program?.name;
    if (!row.batch_id || !name) continue;
    if (!batchPrograms.has(row.batch_id)) batchPrograms.set(row.batch_id, new Set());
    batchPrograms.get(row.batch_id)!.add(name);
  }

  // Batches predating the consignment spine carry no payload_items, so fall
  // back to the legacy label scan for those only.
  const uncovered = batchIds.filter((id) => !batchPrograms.has(id));
  if (uncovered.length > 0) {
    const legacy = await fetchLegacyProgramsForBatches(uncovered);
    for (const [batchId, programs] of Object.entries(legacy)) {
      batchPrograms.set(batchId, new Set(programs));
    }
  }

  const result: Record<string, string[]> = {};
  batchPrograms.forEach((programs, batchId) => {
    result[batchId] = Array.from(programs).sort();
  });
  return result;
}

/**
 * Legacy free-text scan. Deprecated: only reaches batches whose requisitions
 * were stamped with `batch_id`. Retained for pre-spine batches and expected to
 * be removed once those age out.
 */
async function fetchLegacyProgramsForBatches(
  batchIds: string[]
): Promise<Record<string, string[]>> {
  const { data: reqData } = await supabase
    .from('requisitions')
    .select('id, batch_id, program')
    .in('batch_id', batchIds)
    .not('program', 'is', null);

  const reqToBatch: Record<string, string> = {};
  const batchPrograms = new Map<string, Set<string>>();

  reqData?.forEach((r) => {
    if (r.batch_id && r.program) {
      reqToBatch[r.id] = r.batch_id;
      if (!batchPrograms.has(r.batch_id)) batchPrograms.set(r.batch_id, new Set());
      batchPrograms.get(r.batch_id)!.add(r.program);
    }
  });

  const reqIds = Object.keys(reqToBatch);
  if (reqIds.length > 0) {
    const { data: invData } = await supabase
      .from('invoices')
      .select('requisition_id, program')
      .in('requisition_id', reqIds)
      .not('program', 'is', null);

    invData?.forEach((inv) => {
      if (inv.requisition_id && inv.program) {
        const batchId = reqToBatch[inv.requisition_id];
        if (batchId) {
          if (!batchPrograms.has(batchId)) batchPrograms.set(batchId, new Set());
          batchPrograms.get(batchId)!.add(inv.program);
        }
      }
    });
  }

  const result: Record<string, string[]> = {};
  batchPrograms.forEach((programs, batchId) => {
    result[batchId] = Array.from(programs).sort();
  });
  return result;
}
