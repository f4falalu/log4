/**
 * The "sources" tree: documents grouped over their sections, each independently
 * selectable, with per-section status, progress and recovery actions.
 *
 * This is the UI for the multilevel model — a 4-sheet workbook and a 12-page PDF
 * both appear as a parent row with N selectable children.
 */

import React from 'react';
import {
  AlertTriangle, ChevronDown, ChevronRight, FileSpreadsheet, FileText, Image as ImageIcon,
  Loader2, Sparkles, Trash2, Check, ScanLine,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Progress } from '@/components/ui/progress';
import { cn } from '@/lib/utils';
import type { DocFormat, ImportDoc, ImportSection } from '@/lib/doc-extract';

const FORMAT_ICON: Record<DocFormat, React.ElementType> = {
  csv: FileSpreadsheet,
  xlsx: FileSpreadsheet,
  pdf: FileText,
  docx: FileText,
  image: ImageIcon,
};

const STRATEGY_LABEL: Record<string, string> = {
  'sheet-rows': 'rows',
  'pdf-gutters': 'columns detected',
  'pdf-whitespace': 'spacing only',
  'docx-table': 'table',
  'docx-delimited': 'spacing only',
  'ocr-gutters': 'OCR, columns detected',
  'ocr-whitespace': 'OCR, spacing only',
  'list-lines': 'read as a written list',
  ai: 'AI',
};

interface ImportSourceTreeProps {
  docs: ImportDoc[];
  activeSectionId: string | null;
  isMappingComplete: (section: ImportSection) => boolean;
  onSelectSection: (id: string) => void;
  onToggleSection: (id: string, selected?: boolean) => void;
  onToggleDoc: (docId: string, selected: boolean) => void;
  onRemoveDoc: (docId: string) => void;
  onRunOcr?: (id: string) => void;
  onExtractWithAi?: (docId: string, sectionId?: string) => void;
  aiEnabled?: boolean;
  busy?: boolean;
  /** Shown while busy — OCR over many pages can take minutes. */
  onCancel?: () => void;
}

export function ImportSourceTree({
  docs,
  activeSectionId,
  isMappingComplete,
  onSelectSection,
  onToggleSection,
  onToggleDoc,
  onRemoveDoc,
  onRunOcr,
  onExtractWithAi,
  aiEnabled,
  busy,
  onCancel,
}: ImportSourceTreeProps) {
  const [collapsed, setCollapsed] = React.useState<Set<string>>(new Set());

  const toggleCollapsed = (docId: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(docId)) next.delete(docId);
      else next.add(docId);
      return next;
    });
  };

  if (docs.length === 0) return null;

  return (
    <div className="space-y-2">
      {busy && onCancel && (
        <div className="flex items-center gap-2 rounded-md border bg-muted/40 px-3 py-2 text-xs">
          <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
          <span className="text-muted-foreground">Reading sources…</span>
          <Button size="sm" variant="ghost" className="ml-auto h-6 px-2 text-xs" onClick={onCancel}>
            Stop
          </Button>
        </div>
      )}

      {docs.map((doc) => {
        const Icon = FORMAT_ICON[doc.format] ?? FileText;
        const isCollapsed = collapsed.has(doc.id);
        const selectable = doc.sections.length > 0;
        const allSelected = selectable && doc.sections.every((s) => s.selected);
        const someSelected = selectable && doc.sections.some((s) => s.selected);
        const scannedSections = doc.sections.filter(
          (s) => s.status === 'empty' || s.status === 'error',
        );

        return (
          <div key={doc.id} className="rounded-md border">
            {/* Document row */}
            <div className="flex items-center gap-2 px-3 py-2">
              <button
                type="button"
                onClick={() => toggleCollapsed(doc.id)}
                className="text-muted-foreground hover:text-foreground"
                aria-label={isCollapsed ? 'Expand' : 'Collapse'}
              >
                {isCollapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
              </button>

              {selectable && (
                <Checkbox
                  checked={allSelected ? true : someSelected ? 'indeterminate' : false}
                  onCheckedChange={(checked) => onToggleDoc(doc.id, checked === true)}
                  disabled={busy}
                  aria-label={`Select all sections in ${doc.file.name}`}
                />
              )}

              <Icon className="h-4 w-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate text-sm font-medium">{doc.file.name}</span>

              <Badge variant="outline" className="shrink-0 text-xs uppercase">
                {doc.format}
              </Badge>
              {doc.sections.length > 1 && (
                <span className="shrink-0 text-xs text-muted-foreground">
                  {doc.sections.length} sections
                </span>
              )}

              {aiEnabled && onExtractWithAi && doc.sections.length > 0 && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 shrink-0 gap-1 px-2 text-xs"
                  disabled={busy}
                  onClick={() => onExtractWithAi(doc.id)}
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  Extract with AI
                </Button>
              )}

              <Button
                size="icon"
                variant="ghost"
                className="h-7 w-7 shrink-0"
                disabled={busy}
                onClick={() => onRemoveDoc(doc.id)}
                aria-label={`Remove ${doc.file.name}`}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            </div>

            {doc.status === 'error' && (
              <div className="border-t bg-destructive/5 px-3 py-2 text-xs text-destructive">
                {doc.error}
              </div>
            )}

            {/* Section rows */}
            {!isCollapsed && doc.sections.length > 0 && (
              <div className="border-t">
                {doc.sections.map((section) => {
                  const isActive = section.id === activeSectionId;
                  const needsMapping =
                    section.selected &&
                    section.status === 'ready' &&
                    section.kind !== 'ai' &&
                    !isMappingComplete(section);
                  const isScan = section.status === 'empty' && section.kind === 'pdf';

                  return (
                    <div
                      key={section.id}
                      className={cn(
                        'flex items-center gap-2 px-3 py-2 text-sm',
                        isActive && 'bg-primary/5',
                        'cursor-pointer border-t first:border-t-0 hover:bg-muted/40',
                      )}
                      onClick={() => onSelectSection(section.id)}
                    >
                      <div className="w-4" />
                      <Checkbox
                        checked={section.selected}
                        disabled={busy || section.status === 'extracting'}
                        onClick={(e) => e.stopPropagation()}
                        onCheckedChange={(checked) => onToggleSection(section.id, checked === true)}
                        aria-label={`Include ${section.label}`}
                      />

                      <span className="min-w-0 flex-1 truncate">{section.label}</span>

                      {section.status === 'extracting' && (
                        <div className="flex w-40 shrink-0 items-center gap-2">
                          <Progress value={section.progress} className="h-1.5" />
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
                        </div>
                      )}

                      {section.status === 'pending' && (
                        <span className="shrink-0 text-xs text-muted-foreground">
                          {section.previewRowCount != null ? `${section.previewRowCount} rows` : 'not read yet'}
                        </span>
                      )}

                      {section.status === 'ready' && (
                        <>
                          <span className="shrink-0 text-xs text-muted-foreground">
                            {section.dataRows.length} rows
                          </span>
                          {section.grid && (
                            <Badge variant="outline" className="shrink-0 text-[10px] font-normal">
                              {STRATEGY_LABEL[section.grid.strategy] ?? section.grid.strategy}
                            </Badge>
                          )}
                          {section.mappingInherited && (
                            <Badge variant="secondary" className="shrink-0 text-[10px] font-normal">
                              inherited
                            </Badge>
                          )}
                          {needsMapping ? (
                            <Badge variant="destructive" className="shrink-0 gap-1 text-[10px]">
                              <AlertTriangle className="h-3 w-3" />
                              needs mapping
                            </Badge>
                          ) : (
                            <Check className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                          )}
                        </>
                      )}

                      {(section.status === 'empty' || section.status === 'error') && (
                        <div className="flex shrink-0 items-center gap-1">
                          <span className="max-w-[220px] truncate text-xs text-amber-600" title={section.error}>
                            {section.error ?? 'nothing found'}
                          </span>
                          {isScan && onRunOcr && (
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-6 gap-1 px-2 text-xs"
                              disabled={busy}
                              onClick={(e) => {
                                e.stopPropagation();
                                onRunOcr(section.id);
                              }}
                            >
                              <ScanLine className="h-3 w-3" />
                              Run OCR
                            </Button>
                          )}
                          {aiEnabled && onExtractWithAi && (
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-6 gap-1 px-2 text-xs"
                              disabled={busy}
                              onClick={(e) => {
                                e.stopPropagation();
                                onExtractWithAi(doc.id, section.id);
                              }}
                            >
                              <Sparkles className="h-3 w-3" />
                              AI
                            </Button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}

                {scannedSections.length > 1 && aiEnabled && onExtractWithAi && (
                  <div className="border-t bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
                    {scannedSections.length} sections couldn&apos;t be read by column parsing.{' '}
                    <button
                      type="button"
                      className="text-primary underline-offset-2 hover:underline"
                      onClick={() => onExtractWithAi(doc.id)}
                      disabled={busy}
                    >
                      Extract them with AI
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
