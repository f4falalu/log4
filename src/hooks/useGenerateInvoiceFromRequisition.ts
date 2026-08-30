/**
 * Generate an invoice from a requisition.
 *
 * One mutation behind all four entry points — the detail-panel button, the
 * bulk action bar, auto-create on approval, and (indirectly) the wizard. It is
 * an idempotent upsert: if a live invoice already exists for the requisition it
 * is returned with `created: false` rather than raising, which is what makes
 * those four paths safe to combine in any order.
 */

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import { useWorkspace } from '@/contexts/WorkspaceContext';
import {
  buildInvoicePayloadFromRequisition,
  toCreateInvoiceRpcArgs,
  type CatalogFields,
  type SkippedLine,
} from '@/lib/requisition-to-invoice';
import {
  INVOICEABLE_STATUSES,
  type RequisitionItem,
  type RequisitionStatus,
} from '@/types/requisitions';

// Re-exported for the components that already import it from here.
export { INVOICEABLE_STATUSES };

export interface GenerateInvoiceInput {
  requisitionId: string;
  warehouseId?: string;
  packagingRequired?: boolean;
  extraNote?: string;
}

export interface GenerateInvoiceResult {
  requisitionId: string;
  requisitionNumber: string;
  invoiceId: string;
  invoiceNumber: string;
  /** false when a pre-existing live invoice was returned. */
  created: boolean;
  skipped: SkippedLine[];
}

const CATALOG_COLUMNS =
  'id, category, unit_pack, unit_price, weight_kg, volume_m3, serial_number, program';

async function generateOne(
  input: GenerateInvoiceInput,
  workspaceId: string,
): Promise<GenerateInvoiceResult> {
  const { requisitionId, warehouseId, packagingRequired, extraNote } = input;

  // 1. Header, workspace-scoped so a stray id can't reach another tenant.
  const { data: requisition, error: reqError } = await supabase
    .from('requisitions')
    .select('*')
    .eq('id', requisitionId)
    .eq('workspace_id', workspaceId)
    .single();
  if (reqError) throw reqError;

  const requisitionNumber = requisition.requisition_number;

  if (!INVOICEABLE_STATUSES.includes(requisition.status as RequisitionStatus)) {
    throw new Error(
      `Requisition ${requisitionNumber} is ${requisition.status}; only approved requisitions can be invoiced.`,
    );
  }

  // 2. Lines. Two explicit queries rather than a PostgREST embed, so this does
  //    not depend on the generated relationship types being regenerated.
  const { data: itemRows, error: itemsError } = await supabase
    .from('requisition_items')
    .select('*')
    .eq('requisition_id', requisitionId);
  if (itemsError) throw itemsError;

  const items = (itemRows ?? []) as unknown as RequisitionItem[];
  if (items.length === 0) {
    throw new Error(`Requisition ${requisitionNumber} has no items to invoice.`);
  }

  // 3. Idempotency. `.neq('status','cancelled')` matches the partial unique
  //    index: a cancelled invoice must not block re-invoicing.
  const { data: existing, error: existingError } = await supabase
    .from('invoices')
    .select('id, invoice_number')
    .eq('requisition_id', requisitionId)
    .eq('workspace_id', workspaceId)
    .neq('status', 'cancelled')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (existingError) throw existingError;

  if (existing) {
    return {
      requisitionId,
      requisitionNumber,
      invoiceId: existing.id,
      invoiceNumber: existing.invoice_number,
      created: false,
      skipped: [],
    };
  }

  // 4. Catalog enrichment for matched lines (category, pack, price, dimensions).
  const catalogIds = [...new Set(items.map((i) => i.item_id).filter((id): id is string => !!id))];
  const catalog = new Map<string, CatalogFields>();
  if (catalogIds.length > 0) {
    const { data: catalogRows, error: catalogError } = await supabase
      .from('items')
      .select(CATALOG_COLUMNS)
      .in('id', catalogIds)
      .eq('workspace_id', workspaceId);
    if (catalogError) throw catalogError;
    for (const row of catalogRows ?? []) catalog.set(row.id, row as CatalogFields);
  }

  // 5. Build, then insert atomically.
  const { formData, totals, skipped } = buildInvoicePayloadFromRequisition({
    requisition,
    items,
    catalog,
    workspaceId,
    warehouseIdOverride: warehouseId,
    packagingRequired,
    extraNote,
  });

  if (formData.items.length === 0) {
    throw new Error(
      `Requisition ${requisitionNumber} has no invoiceable lines (${skipped.length} skipped).`,
    );
  }

  const args = toCreateInvoiceRpcArgs(formData, totals, workspaceId, { packagingRequired });
  const { data: invoiceId, error: rpcError } = await supabase.rpc('create_invoice_with_items', {
    p_invoice: args.p_invoice as never,
    p_items: args.p_items as never,
  });
  if (rpcError) throw rpcError;

  const { data: invoice, error: readError } = await supabase
    .from('invoices')
    .select('id, invoice_number')
    .eq('id', invoiceId as string)
    .single();
  if (readError) throw readError;

  return {
    requisitionId,
    requisitionNumber,
    invoiceId: invoice.id,
    invoiceNumber: invoice.invoice_number,
    created: true,
    skipped,
  };
}

/** Invalidate everything a new invoice affects. */
function invalidateInvoiceCaches(queryClient: ReturnType<typeof useQueryClient>) {
  // Covers the list, stats, detail and by-requisition lookups.
  queryClient.invalidateQueries({ queryKey: ['invoices'] });
  // Covers the requisition list, the detail panel and the "ready" list, which
  // must drop a requisition once it has been invoiced.
  queryClient.invalidateQueries({ queryKey: ['requisitions'] });
}

export function useGenerateInvoiceFromRequisition() {
  const queryClient = useQueryClient();
  const { workspaceId } = useWorkspace();

  return useMutation({
    mutationFn: async (input: GenerateInvoiceInput) => {
      if (!workspaceId) throw new Error('No workspace selected');
      return generateOne(input, workspaceId);
    },
    onSuccess: (result) => {
      invalidateInvoiceCaches(queryClient);
      if (result.created) {
        toast.success(`Invoice ${result.invoiceNumber} created from ${result.requisitionNumber}`);
      } else {
        toast.info(
          `${result.requisitionNumber} is already invoiced as ${result.invoiceNumber}`,
        );
      }
      if (result.skipped.length > 0) {
        toast.warning(
          `${result.skipped.length} line(s) were not invoiced: ${result.skipped
            .map((s) => `${s.itemName} (${s.reason})`)
            .join('; ')}`,
        );
      }
    },
    onError: (error: Error) => {
      toast.error(`Could not generate invoice: ${error.message}`);
    },
  });
}

export interface BulkGenerateSuccess extends GenerateInvoiceResult {
  ok: true;
}

export interface BulkGenerateFailure {
  ok: false;
  requisitionId: string;
  error: string;
}

export type BulkGenerateRow = BulkGenerateSuccess | BulkGenerateFailure;

/**
 * Explicit type predicate rather than relying on `if (!row.ok)`.
 *
 * This project compiles with `strict: false`, and without strictNullChecks
 * TypeScript does not narrow this union from the boolean discriminant alone —
 * accessing `row.error` in a plain `!row.ok` branch fails to typecheck.
 */
export function isBulkGenerateFailure(row: BulkGenerateRow): row is BulkGenerateFailure {
  return !row.ok;
}

export interface BulkGenerateInput {
  requisitionIds: string[];
  onProgress?: (done: number, total: number) => void;
}

export function useBulkGenerateInvoicesFromRequisitions() {
  const queryClient = useQueryClient();
  const { workspaceId } = useWorkspace();

  return useMutation({
    mutationFn: async ({ requisitionIds, onProgress }: BulkGenerateInput) => {
      if (!workspaceId) throw new Error('No workspace selected');

      // Sequential and continue-on-error: progress stays meaningful, a 50-row
      // selection doesn't burst PostgREST connections, and one bad requisition
      // doesn't abandon the rest.
      const results: BulkGenerateRow[] = [];
      for (const [index, requisitionId] of requisitionIds.entries()) {
        try {
          results.push({ ok: true, ...(await generateOne({ requisitionId }, workspaceId)) });
        } catch (error) {
          results.push({
            ok: false,
            requisitionId,
            error: error instanceof Error ? error.message : 'Unknown error',
          });
        }
        onProgress?.(index + 1, requisitionIds.length);
      }
      return results;
    },
    onSuccess: (results) => {
      // Invalidate once after the loop, not per iteration.
      invalidateInvoiceCaches(queryClient);

      const created = results.filter((r) => r.ok && r.created).length;
      const existing = results.filter((r) => r.ok && !r.created).length;
      const failed = results.filter((r) => !r.ok).length;

      const parts = [
        created > 0 ? `${created} invoice${created === 1 ? '' : 's'} created` : null,
        existing > 0 ? `${existing} already invoiced` : null,
        failed > 0 ? `${failed} failed` : null,
      ].filter(Boolean);

      if (failed > 0) toast.warning(parts.join(' · '));
      else toast.success(parts.join(' · ') || 'Nothing to do');
    },
    onError: (error: Error) => {
      toast.error(`Bulk generate failed: ${error.message}`);
    },
  });
}
