/**
 * Per-row outcome of a bulk invoice generation run.
 *
 * A summary toast alone is not enough here: with continue-on-error, the user
 * needs to know exactly which requisitions failed and why, and be able to open
 * the invoices that succeeded.
 */

import { useNavigate } from 'react-router-dom';
import { AlertCircle, CheckCircle2, Info } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  isBulkGenerateFailure,
  type BulkGenerateRow,
} from '@/hooks/useGenerateInvoiceFromRequisition';

interface RequisitionsBulkResultDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  results: BulkGenerateRow[];
}

export function RequisitionsBulkResultDialog({
  open,
  onOpenChange,
  results,
}: RequisitionsBulkResultDialogProps) {
  const navigate = useNavigate();

  const created = results.filter((r) => r.ok && r.created).length;
  const existing = results.filter((r) => r.ok && !r.created).length;
  const failed = results.filter((r) => !r.ok).length;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Invoice generation results</DialogTitle>
          <DialogDescription>
            {created} created · {existing} already invoiced · {failed} failed
          </DialogDescription>
        </DialogHeader>

        <ScrollArea className="max-h-[420px] pr-3">
          <div className="space-y-2">
            {results.map((result) => {
              if (isBulkGenerateFailure(result)) {
                return (
                  <div
                    key={result.requisitionId}
                    className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2"
                  >
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
                    <div className="min-w-0 text-sm">
                      <div className="font-mono text-xs text-muted-foreground">
                        {result.requisitionId}
                      </div>
                      <div className="text-destructive">{result.error}</div>
                    </div>
                  </div>
                );
              }

              const Icon = result.created ? CheckCircle2 : Info;
              return (
                <div
                  key={result.requisitionId}
                  className="flex items-center gap-2 rounded-md border px-3 py-2"
                >
                  <Icon
                    className={`h-4 w-4 shrink-0 ${
                      result.created ? 'text-emerald-600' : 'text-muted-foreground'
                    }`}
                  />
                  <span className="font-mono text-sm">{result.requisitionNumber}</span>
                  <span className="text-muted-foreground">→</span>
                  <button
                    type="button"
                    className="text-sm text-primary underline-offset-2 hover:underline"
                    onClick={() => {
                      onOpenChange(false);
                      navigate(`/storefront/invoice?invoice=${result.invoiceId}`);
                    }}
                  >
                    {result.invoiceNumber}
                  </button>
                  {!result.created && (
                    <span className="ml-auto text-xs text-muted-foreground">already invoiced</span>
                  )}
                </div>
              );
            })}
          </div>
        </ScrollArea>

        <DialogFooter>
          <Button onClick={() => onOpenChange(false)}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
