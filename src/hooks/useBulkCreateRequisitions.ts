/**
 * Create many requisitions from one imported document.
 *
 * Deliberately NOT shaped like `useBulkGenerateInvoicesFromRequisitions`, which
 * is a client-side loop with continue-on-error. That is right for bulk
 * invoicing, where the user has hand-picked a set of unrelated requisitions and
 * one bad row should not abandon the other forty-nine.
 *
 * A bulk plan is the opposite: one document describing one allocation. Importing
 * 12 of its 20 facilities leaves the user unable to tell what to re-upload, and
 * by this point the review step has resolved every facility and product — so a
 * failure here is a data problem worth aborting on, not a per-row hiccup. The
 * whole import therefore goes through `create_requisitions_bulk` in a single
 * transaction: all of it lands, or none of it does.
 *
 * The trade is that a partial retry is impossible, which is the intended
 * behaviour — re-running the import after a failure cannot double-create,
 * because nothing was created.
 */

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import { useWorkspace } from '@/contexts/WorkspaceContext';
import type { BulkRequisitionEntry } from '@/lib/requisition-import';

export interface BulkCreateRequisitionsInput {
  entries: BulkRequisitionEntry[];
}

export interface CreatedRequisition {
  requisition_id: string;
  requisition_number: string;
  facility_id: string;
}

export interface BulkCreateRequisitionsResult {
  created: CreatedRequisition[];
  /** Line count across every created requisition, for the summary. */
  lines: number;
}

export function useBulkCreateRequisitions() {
  const queryClient = useQueryClient();
  const { workspaceId } = useWorkspace();

  return useMutation({
    mutationFn: async ({
      entries,
    }: BulkCreateRequisitionsInput): Promise<BulkCreateRequisitionsResult> => {
      if (!workspaceId) throw new Error('No workspace selected');
      if (entries.length === 0) throw new Error('Nothing to import');

      // Stamp the workspace here rather than trusting the payload builder: this
      // is the last point before the write, and a mismatched workspace_id would
      // be rejected by RLS with a message that explains nothing.
      const scoped = entries.map((entry) => ({
        requisition: { ...entry.requisition, workspace_id: workspaceId },
        items: entry.items,
      }));

      const { data, error } = await supabase.rpc('create_requisitions_bulk', {
        p_batch: scoped as unknown as never,
      });

      if (error) throw error;

      const created = (data ?? []) as unknown as CreatedRequisition[];
      return {
        created,
        lines: scoped.reduce((sum, entry) => sum + entry.items.length, 0),
      };
    },

    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ['requisitions'] });
      queryClient.invalidateQueries({ queryKey: ['requisition-summary'] });
      const { created, lines } = result;
      toast.success(
        `${created.length} requisition${created.length === 1 ? '' : 's'} created · ${lines} line${lines === 1 ? '' : 's'}`,
      );
    },

    onError: (error: Error) => {
      // The transaction rolled back, so say so — otherwise the user cannot tell
      // whether a retry would duplicate what already landed.
      toast.error(`Import failed, nothing was created: ${error.message}`);
    },
  });
}
