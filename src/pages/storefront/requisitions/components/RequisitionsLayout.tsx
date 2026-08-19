import { ReactNode } from 'react';

interface RequisitionsLayoutProps {
  header: ReactNode;
  content: ReactNode;
  summary: ReactNode;
  /** Bulk action bar; renders directly above the summary strip when present. */
  bulkBar?: ReactNode;
  children?: ReactNode;
}

export function RequisitionsLayout({
  header,
  content,
  summary,
  bulkBar,
  children,
}: RequisitionsLayoutProps) {
  return (
    <div className="h-full flex flex-col">
      {/* Header */}
      <div className="flex-shrink-0">
        {header}
      </div>

      {/* Content */}
      <div className="flex-1 overflow-hidden flex">
        {content}
        {children}
      </div>

      {/* Bulk actions */}
      {bulkBar && (
        <div className="flex-shrink-0 px-4 pb-2">
          {bulkBar}
        </div>
      )}

      {/* Summary */}
      <div className="flex-shrink-0">
        {summary}
      </div>
    </div>
  );
}
