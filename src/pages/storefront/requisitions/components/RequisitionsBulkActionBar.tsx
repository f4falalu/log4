/**
 * Bulk action bar shown when requisitions are selected on the list.
 */

import { FileText, Loader2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';

interface RequisitionsBulkActionBarProps {
  selectedCount: number;
  onGenerate: () => void;
  onClear: () => void;
  isGenerating: boolean;
  progress?: { done: number; total: number };
}

export function RequisitionsBulkActionBar({
  selectedCount,
  onGenerate,
  onClear,
  isGenerating,
  progress,
}: RequisitionsBulkActionBarProps) {
  if (selectedCount === 0) return null;

  return (
    <div className="flex items-center gap-3 rounded-lg border bg-muted/50 px-4 py-2">
      <span className="text-sm font-medium">
        {selectedCount} selected
      </span>

      {/* Each requisition produces its own invoice: invoices.requisition_id is a
          single scalar FK, so there is no consolidation. Said plainly here so
          nobody expects one merged invoice. */}
      <span className="text-xs text-muted-foreground">
        One invoice per requisition
      </span>

      <div className="ml-auto flex items-center gap-2">
        {isGenerating && progress ? (
          <span className="text-xs text-muted-foreground">
            Generating {progress.done} of {progress.total}…
          </span>
        ) : null}

        <Button size="sm" disabled={isGenerating} onClick={onGenerate}>
          {isGenerating ? (
            <>
              <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />
              Generating
            </>
          ) : (
            <>
              <FileText className="mr-2 h-3.5 w-3.5" />
              Generate Invoices
            </>
          )}
        </Button>

        <Button size="sm" variant="ghost" disabled={isGenerating} onClick={onClear}>
          <X className="mr-1 h-3.5 w-3.5" />
          Clear
        </Button>
      </div>
    </div>
  );
}
