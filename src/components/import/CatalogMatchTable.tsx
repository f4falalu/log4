/**
 * Match review: every imported row against its proposed catalog item.
 *
 * The gate this enforces is deliberate — exact and strong matches are
 * pre-accepted, but anything ambiguous (and in particular anything the strength
 * guard held back, e.g. a 250mg document line against a 500mg catalog entry)
 * requires an explicit human decision before the requisition can be created.
 */

import React, { useMemo, useState } from 'react';
import { AlertTriangle, Check, PackagePlus, ShieldAlert, SkipForward, Undo2, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui/table';
import { cn } from '@/lib/utils';
import type { Item } from '@/types/items';
import type { MatchedRow } from '@/lib/requisition-import';
import { CatalogItemAutocomplete } from './CatalogItemAutocomplete';

type FilterKey = 'all' | 'review' | 'unmatched' | 'merged' | 'offProgram';

interface CatalogMatchTableProps {
  rows: MatchedRow[];
  catalog: Item[];
  /** Catalog size before program scoping, when the two differ. */
  catalogTotal?: number;
  onConfirm: (uid: string) => void;
  onOverride: (uid: string, item: Item) => void;
  onSkip: (uid: string) => void;
  onReset: (uid: string) => void;
  onQuantityChange: (uid: string, quantity: number) => void;
  onAcceptAllAbove: (threshold: number) => void;
  onSkipAllUnmatched: () => void;
  onSwitchProgram?: (item: Item) => void;
  allowFreeText: boolean;
  onAllowFreeTextChange: (allow: boolean) => void;
  /**
   * Open the new-item form for a row that matched nothing, seeded from the
   * document line. Omit to hide the action — the invoice flow, which does not
   * require catalog identity on its lines, has no use for it.
   */
  onAddToCatalog?: (row: MatchedRow) => void;
}

export function CatalogMatchTable({
  rows,
  catalog,
  catalogTotal,
  onConfirm,
  onOverride,
  onSkip,
  onReset,
  onQuantityChange,
  onAcceptAllAbove,
  onSkipAllUnmatched,
  onSwitchProgram,
  allowFreeText,
  onAllowFreeTextChange,
  onAddToCatalog,
}: CatalogMatchTableProps) {
  const [filter, setFilter] = useState<FilterKey>('all');
  const [overrideText, setOverrideText] = useState<Record<string, string>>({});

  const counts = useMemo(
    () => ({
      all: rows.length,
      review: rows.filter((r) => r.matchTier === 'review').length,
      unmatched: rows.filter((r) => r.matchTier === 'none').length,
      merged: rows.filter((r) => (r.mergedFrom?.length ?? 0) > 0).length,
      offProgram: rows.filter((r) => r.offProgramItem).length,
    }),
    [rows],
  );

  const undecided = rows.filter((r) => r.decision === undefined).length;
  const acceptableCount = rows.filter(
    (r) => r.decision === undefined && (r.matchScore ?? 0) >= 0.8,
  ).length;

  const visible = useMemo(() => {
    switch (filter) {
      case 'review':
        return rows.filter((r) => r.matchTier === 'review');
      case 'unmatched':
        return rows.filter((r) => r.matchTier === 'none');
      case 'merged':
        return rows.filter((r) => (r.mergedFrom?.length ?? 0) > 0);
      case 'offProgram':
        return rows.filter((r) => r.offProgramItem);
      default:
        return rows;
    }
  }, [rows, filter]);

  const filterButton = (key: FilterKey, label: string, count: number) => (
    <Button
      key={key}
      type="button"
      size="sm"
      variant={filter === key ? 'default' : 'outline'}
      className="h-7 px-2.5 text-xs"
      disabled={count === 0 && key !== 'all'}
      onClick={() => setFilter(key)}
    >
      {label} {count}
    </Button>
  );

  return (
    <div className="space-y-3">
      {/* Summary + filters */}
      <div className="flex flex-wrap items-center gap-2">
        {filterButton('all', 'All', counts.all)}
        {filterButton('review', 'Needs review', counts.review)}
        {filterButton('unmatched', 'Unmatched', counts.unmatched)}
        {filterButton('merged', 'Merged', counts.merged)}
        {filterButton('offProgram', 'Other program', counts.offProgram)}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {acceptableCount > 0 && (
          <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => onAcceptAllAbove(0.8)}>
            Accept all ≥80% ({acceptableCount})
          </Button>
        )}
        {counts.unmatched > 0 && (
          <Button size="sm" variant="outline" className="h-7 text-xs" onClick={onSkipAllUnmatched}>
            Skip all unmatched ({counts.unmatched})
          </Button>
        )}
        <div className="ml-auto flex items-center gap-2">
          <Checkbox
            id="allow-free-text"
            checked={allowFreeText}
            onCheckedChange={(checked) => onAllowFreeTextChange(checked === true)}
          />
          <Label htmlFor="allow-free-text" className="text-xs font-normal text-muted-foreground">
            Include unmatched rows as free-text lines
          </Label>
        </div>
      </div>

      {undecided > 0 && (
        <div className="rounded-md border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-amber-700 dark:text-amber-400">
          {undecided} {undecided === 1 ? 'row needs' : 'rows need'} a decision before you can continue.
        </div>
      )}

      {catalogTotal != null && catalogTotal > catalog.length && (
        <p className="text-xs text-muted-foreground">
          Matching against {catalog.length} of {catalogTotal} catalog items (scoped to the selected program).
        </p>
      )}

      {/* Rows */}
      <div className="max-h-[420px] overflow-auto rounded-md border">
        <Table>
          <TableHeader className="sticky top-0 z-10 bg-background">
            <TableRow>
              <TableHead className="w-14 text-xs">Src</TableHead>
              <TableHead className="text-xs">From document</TableHead>
              <TableHead className="w-24 text-right text-xs">Qty</TableHead>
              <TableHead className="w-20 text-xs">Unit</TableHead>
              <TableHead className="text-xs">Catalog item</TableHead>
              <TableHead className="w-[190px] text-xs">Action</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {visible.length === 0 && (
              <TableRow>
                <TableCell colSpan={6} className="py-8 text-center text-sm text-muted-foreground">
                  Nothing in this view.
                </TableCell>
              </TableRow>
            )}

            {visible.map((row) => {
              const isSkipped = row.decision === 'skipped';
              const isDecided = row.decision !== undefined;
              const needsDecision = !isDecided;
              const merged = (row.mergedFrom?.length ?? 0) > 0;

              return (
                <TableRow
                  key={row.uid}
                  className={cn(
                    isSkipped && 'opacity-50',
                    needsDecision && row.matchTier === 'review' && 'bg-amber-500/5',
                    needsDecision && row.matchTier === 'none' && 'bg-destructive/5',
                  )}
                >
                  <TableCell className="align-top text-xs text-muted-foreground">
                    {merged ? (row.mergedSourceLabels ?? []).join('+') : row.sourceLabel}
                  </TableCell>

                  <TableCell className="align-top">
                    <div className="text-sm">{row.item_name || <em className="text-muted-foreground">(no name)</em>}</div>
                    {row.product_code && (
                      <div className="text-xs text-muted-foreground">code: {row.product_code}</div>
                    )}
                    {row.errors.length > 0 && (
                      <div className="mt-0.5 text-xs text-destructive">{row.errors.join(', ')}</div>
                    )}
                  </TableCell>

                  <TableCell className="align-top text-right">
                    <Input
                      type="number"
                      min={0}
                      value={row.quantity}
                      onChange={(e) => onQuantityChange(row.uid, Number(e.target.value) || 0)}
                      className="h-8 w-20 text-right"
                      disabled={isSkipped}
                    />
                    {merged && row.mergedQuantities && (
                      <div className="mt-0.5 text-[11px] text-muted-foreground">
                        {row.mergedQuantities.join(' + ')} = {row.quantity}
                      </div>
                    )}
                  </TableCell>

                  <TableCell className="align-top text-xs">{row.unit}</TableCell>

                  <TableCell className="align-top">
                    {row.matchedItem ? (
                      <div className="space-y-0.5">
                        <div className="flex items-center gap-1.5 text-sm">
                          {isDecided && !isSkipped && <Check className="h-3.5 w-3.5 text-emerald-600" />}
                          <span>{row.matchedItem.item_name}</span>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge
                            variant={row.matchTier === 'review' ? 'secondary' : 'outline'}
                            className="text-[10px] font-normal"
                          >
                            {row.matchReason === 'code'
                              ? 'product code'
                              : row.matchScore === 1
                                ? 'exact'
                                : `${Math.round((row.matchScore ?? 0) * 100)}%`}
                          </Badge>
                          {row.matchedItem.unit_pack && (
                            <span className="text-[11px] text-muted-foreground">
                              {row.matchedItem.unit_pack}
                            </span>
                          )}
                        </div>
                        {row.guardNote && (
                          <div className="flex items-start gap-1 text-[11px] text-amber-700 dark:text-amber-400">
                            <ShieldAlert className="mt-0.5 h-3 w-3 shrink-0" />
                            <span>{row.guardNote}</span>
                          </div>
                        )}
                      </div>
                    ) : row.offProgramItem ? (
                      <div className="space-y-1">
                        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                          <AlertTriangle className="h-3.5 w-3.5 text-amber-600" />
                          Best match is <strong className="font-medium">{row.offProgramItem.item_name}</strong>
                          {row.offProgramItem.program && ` (${row.offProgramItem.program})`}
                        </div>
                        {onSwitchProgram && (
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-6 px-2 text-[11px]"
                            onClick={() => onSwitchProgram(row.offProgramItem!)}
                          >
                            Switch to that program
                          </Button>
                        )}
                      </div>
                    ) : (
                      <div className="space-y-1">
                        <div className="text-xs text-muted-foreground">No catalog match</div>
                        <CatalogItemAutocomplete
                          value={overrideText[row.uid] ?? ''}
                          onChange={(value) => setOverrideText((prev) => ({ ...prev, [row.uid]: value }))}
                          onSelect={(item) => {
                            onOverride(row.uid, item);
                            setOverrideText((prev) => ({ ...prev, [row.uid]: '' }));
                          }}
                          items={catalog}
                          placeholder="Search the catalog…"
                          className="h-8 text-xs"
                          disabled={isSkipped}
                        />
                        {onAddToCatalog && (
                          // The third option for an unmatched row. Previously
                          // there were only two — find something else, or skip —
                          // so a genuinely new product could not be imported
                          // without leaving the wizard.
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-7 gap-1 px-2 text-xs"
                            onClick={() => onAddToCatalog(row)}
                            disabled={isSkipped}
                          >
                            <PackagePlus className="h-3 w-3" />
                            Add to catalog
                          </Button>
                        )}
                      </div>
                    )}
                  </TableCell>

                  <TableCell className="align-top">
                    <div className="flex flex-wrap gap-1">
                      {needsDecision && row.matchedItem && (
                        <Button
                          size="sm"
                          className="h-7 px-2 text-xs"
                          onClick={() => onConfirm(row.uid)}
                        >
                          Confirm
                        </Button>
                      )}
                      {needsDecision && (
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 gap-1 px-2 text-xs"
                          onClick={() => onSkip(row.uid)}
                        >
                          <SkipForward className="h-3 w-3" />
                          Skip
                        </Button>
                      )}
                      {isDecided && (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-7 gap-1 px-2 text-xs text-muted-foreground"
                          onClick={() => onReset(row.uid)}
                        >
                          {isSkipped ? <Undo2 className="h-3 w-3" /> : <X className="h-3 w-3" />}
                          {isSkipped ? 'Restore' : 'Change'}
                        </Button>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
