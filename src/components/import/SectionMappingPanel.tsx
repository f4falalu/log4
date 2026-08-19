/**
 * Column mapping for one section: header-row picker, per-field column selects,
 * "apply to all", and a preview of the first rows as the parser sees them.
 */

import React from 'react';
import { AlertTriangle, Copy, Image as ImageIcon, Sparkles } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui/table';
import { columnLabel, type ColumnMapping, type ImportSection } from '@/lib/doc-extract';
import type { FieldDefinition } from '@/lib/requisition-import';

const UNMAPPED = '__none__';
const NO_HEADER = -1;

interface SectionMappingPanelProps {
  section: ImportSection | null;
  fields: readonly FieldDefinition[];
  isComplete: boolean;
  onMappingChange: (mapping: ColumnMapping) => void;
  onHeaderRowChange: (rowIndex: number) => void;
  onCopyToAll: () => void;
  canCopyToAll: boolean;
  previewRows?: number;
}

export function SectionMappingPanel({
  section,
  fields,
  isComplete,
  onMappingChange,
  onHeaderRowChange,
  onCopyToAll,
  canCopyToAll,
  previewRows = 8,
}: SectionMappingPanelProps) {
  if (!section) {
    return (
      <div className="flex h-full items-center justify-center rounded-md border border-dashed p-6 text-sm text-muted-foreground">
        Select a source on the left to map its columns.
      </div>
    );
  }

  if (section.kind === 'ai') {
    return (
      <div className="space-y-3 rounded-md border p-4">
        <div className="flex items-center gap-2 text-sm font-medium">
          <Sparkles className="h-4 w-4 text-primary" />
          {section.label}
        </div>
        <p className="text-sm text-muted-foreground">
          {section.aiRows?.length ?? 0} line items were read by AI. There are no columns to map —
          review the matches on the next step.
        </p>
      </div>
    );
  }

  if (section.kind === 'image' && section.status !== 'ready') {
    return (
      <div className="space-y-3 rounded-md border p-4">
        <div className="flex items-center gap-2 text-sm font-medium">
          <ImageIcon className="h-4 w-4 text-muted-foreground" />
          {section.label}
        </div>
        {section.previewUrl && (
          <img
            src={section.previewUrl}
            alt={section.label}
            className="max-h-64 w-full rounded border object-contain"
          />
        )}
        <p className="text-sm text-muted-foreground">
          {section.error ?? 'Reading text from this image…'}
        </p>
      </div>
    );
  }

  if (section.status !== 'ready') {
    return (
      <div className="rounded-md border p-4 text-sm text-muted-foreground">
        {section.status === 'extracting'
          ? (section.statusText ?? 'Reading…')
          : (section.error ?? 'This source has not been read yet.')}
      </div>
    );
  }

  const headerRowIndex = section.headerRowOverride ?? section.grid?.headerRowIndex ?? NO_HEADER;
  const candidateRows = Math.min(10, section.grid?.cells.length ?? 0);
  const preview = section.dataRows.slice(0, previewRows);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-sm font-medium">{section.label}</span>
          <Badge variant="outline" className="text-xs">
            {section.dataRows.length} rows
          </Badge>
          {section.grid && section.grid.headerConfidence > 0 && section.grid.headerConfidence < 0.4 && (
            <Badge variant="secondary" className="gap-1 text-xs font-normal">
              <AlertTriangle className="h-3 w-3" />
              header guess is uncertain
            </Badge>
          )}
        </div>

        {canCopyToAll && (
          <Button size="sm" variant="outline" className="h-8 gap-1.5" onClick={onCopyToAll}>
            <Copy className="h-3.5 w-3.5" />
            Apply mapping to all sources
          </Button>
        )}
      </div>

      {/* Header row picker */}
      <div className="flex items-center gap-3">
        <Label className="shrink-0 text-xs text-muted-foreground">Header row</Label>
        <Select
          value={String(headerRowIndex)}
          onValueChange={(value) => onHeaderRowChange(Number(value))}
        >
          <SelectTrigger className="h-8 w-56">
            <SelectValue />
          </SelectTrigger>
          <SelectContent className="z-[9999]">
            <SelectItem value={String(NO_HEADER)}>No header row</SelectItem>
            {Array.from({ length: candidateRows }, (_, i) => {
              const cells = (section.grid?.cells[i] ?? []).filter(Boolean).slice(0, 4).join(' · ');
              return (
                <SelectItem key={i} value={String(i)}>
                  {`Row ${i + 1}${cells ? ` — ${cells.slice(0, 40)}` : ''}`}
                </SelectItem>
              );
            })}
          </SelectContent>
        </Select>
        <span className="text-xs text-muted-foreground">
          Everything below the header row is imported as data.
        </span>
      </div>

      {/* Field mapping */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
        {fields.map((field) => {
          const current = section.mapping[field.key];
          const value = current === undefined || current === null ? UNMAPPED : String(current);
          const missing = field.required && value === UNMAPPED;

          return (
            <div key={field.key} className="space-y-1">
              <Label className="flex items-center gap-1 text-xs">
                {field.label}
                {field.required && <span className="text-destructive">*</span>}
              </Label>
              <Select
                value={value}
                onValueChange={(next) =>
                  onMappingChange({
                    ...section.mapping,
                    [field.key]: next === UNMAPPED ? null : Number(next),
                  })
                }
              >
                <SelectTrigger className={missing ? 'h-8 border-destructive' : 'h-8'}>
                  <SelectValue placeholder="Not mapped" />
                </SelectTrigger>
                <SelectContent className="z-[9999]">
                  <SelectItem value={UNMAPPED}>Not mapped</SelectItem>
                  {section.headers.map((header, index) => (
                    <SelectItem key={`${header}-${index}`} value={String(index)}>
                      {`${columnLabel(index)} — ${header}`}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {field.hint && <p className="text-[11px] text-muted-foreground">{field.hint}</p>}
            </div>
          );
        })}
      </div>

      {!isComplete && (
        <div className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">
          Map the required columns (marked *) before continuing.
        </div>
      )}

      {/* Preview */}
      <div>
        <p className="mb-1 text-xs text-muted-foreground">
          Preview — first {preview.length} of {section.dataRows.length} rows
        </p>
        <div className="max-h-64 overflow-auto rounded-md border">
          <Table>
            <TableHeader className="sticky top-0 bg-background">
              <TableRow>
                {section.headers.map((header, index) => (
                  <TableHead key={`${header}-${index}`} className="whitespace-nowrap text-xs">
                    <span className="text-muted-foreground">{columnLabel(index)}</span>{' '}
                    {header}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {preview.map((row, rowIndex) => (
                <TableRow key={rowIndex}>
                  {section.headers.map((_, colIndex) => (
                    <TableCell key={colIndex} className="whitespace-nowrap text-xs">
                      {row[colIndex] ?? ''}
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </div>
    </div>
  );
}
