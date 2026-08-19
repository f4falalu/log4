/**
 * Bulk Plan mode of the New Requisition wizard.
 *
 * The other three modes each produce ONE requisition. This one produces many,
 * because the documents it exists for — LGA distribution plans, program
 * allocation sheets — put facilities down the side and products across the top:
 *
 *        │ Depo-Provera │ C-IUCD │ Microgynon │ ...
 *   Site │ Qty │ Suppl. │ Qty │  │ Qty │      │
 *   HP A │ 400 │        │ 100 │  │  71 │      │
 *   HP B │ 500 │        │ 300 │  │  71 │      │
 *
 * `requisitions.facility_id` is a single scalar FK, so that sheet is N
 * requisitions, not one. Everything here exists to get from the grid to those N
 * safely.
 *
 * Why it is a separate mode rather than a branch inside Upload File: the review
 * steps are genuinely different. Upload File reviews a list of LINES. This
 * reviews two much shorter lists — the distinct facilities and the distinct
 * products — because a 20x9 sheet is 180 allocations but only 29 decisions.
 * Matching once per distinct name and applying the decision to every cell is
 * both less work for the user and less opportunity to answer inconsistently.
 *
 * Both review tables are the existing shared components, so a decision here
 * behaves exactly as it does in the other flows.
 */

import React, { useCallback, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowRight, Grid3x3, Info, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useFacilities } from '@/hooks/useFacilities';
import { useWarehouses } from '@/hooks/useWarehouses';
import { usePrograms } from '@/hooks/usePrograms';
import { useItems } from '@/hooks/useItems';
import { useDocumentImport } from '@/hooks/useDocumentImport';
import { useBulkCreateRequisitions } from '@/hooks/useBulkCreateRequisitions';
import { DocumentDropzone } from '@/components/import/DocumentDropzone';
import { CatalogMatchTable } from '@/components/import/CatalogMatchTable';
import { FacilityMatchingStep } from '@/components/shared/FacilityMatchingStep';
import { detectCrosstab, type CrosstabDetection, type ImportSection } from '@/lib/doc-extract';
import {
  ALL_HEADER_SYNONYMS,
  applyRowEdit,
  autoDetectMapping,
  allocationsFromCrosstab,
  buildCatalogIndex,
  buildRequisitionPlan,
  buildBulkRequisitionPayload,
  isMappingComplete,
  overrideFacility,
  overrideRowMatch,
  undecidedFacilities,
  undecidedProducts,
  type PlanFacility,
  type RequisitionImportRow,
  type RequisitionPlan,
} from '@/lib/requisition-import';
import type { ParsedFacility } from '@/types/unified-workflow';
import type { Item } from '@/types/items';
import type { RequisitionPriority } from '@/types/requisitions';

interface BulkPlanFormProps {
  onClose: () => void;
  onSuccess: () => void;
}

type Step = 'upload' | 'layout' | 'facilities' | 'items' | 'details';

/** A crosstab section paired with how it was read. */
interface DetectedSection {
  section: ImportSection;
  detection: CrosstabDetection;
}

export function BulkPlanForm({ onClose, onSuccess }: BulkPlanFormProps) {
  const [step, setStep] = useState<Step>('upload');
  const [plan, setPlan] = useState<RequisitionPlan | null>(null);
  const [allowFreeText, setAllowFreeText] = useState(true);

  const [warehouseId, setWarehouseId] = useState('');
  const [programCode, setProgramCode] = useState('');
  const [priority, setPriority] = useState<RequisitionPriority>('medium');
  const [requestedDate, setRequestedDate] = useState('');
  const [notes, setNotes] = useState('');

  const queryClient = useQueryClient();
  React.useEffect(() => {
    queryClient.invalidateQueries({ queryKey: ['facilities'] });
    queryClient.invalidateQueries({ queryKey: ['warehouses'] });
  }, [queryClient]);

  const { data: facilitiesData } = useFacilities();
  const { data: warehousesData } = useWarehouses();
  const { data: programsData } = usePrograms({ status: 'active', skipMetrics: true });
  const { data: itemsData } = useItems();
  const bulkCreate = useBulkCreateRequisitions();

  const facilities = facilitiesData?.facilities ?? [];
  const warehouses = warehousesData?.warehouses ?? [];
  const programs = programsData?.programs ?? [];
  const allItems: Item[] = useMemo(() => itemsData?.items ?? [], [itemsData]);

  /**
   * Catalog scoped to the chosen program, with the full catalog kept alongside.
   * The matcher uses the second one only to explain a miss ("this belongs to a
   * program you didn't select"), never to match silently across programs.
   */
  const catalog = useMemo(
    () => (programCode ? allItems.filter((i) => i.program === programCode) : allItems),
    [allItems, programCode],
  );
  const catalogIndex = useMemo(() => buildCatalogIndex(catalog), [catalog]);
  const fullCatalogIndex = useMemo(() => buildCatalogIndex(allItems), [allItems]);

  // ---- document import ----------------------------------------------------
  //
  // buildRows returns nothing on purpose. This mode reads the raw grid rather
  // than long-format rows; the hook is here for file handling, section
  // expansion, extraction progress and OCR, all of which are shape-agnostic.
  const importer = useDocumentImport<RequisitionImportRow>({
    headerSynonyms: ALL_HEADER_SYNONYMS,
    autoDetectMapping,
    isMappingComplete,
    buildRows: useCallback(() => [], []),
    applyEdit: applyRowEdit,
  });

  /** Every selected section that reads as a crosstab. */
  const detected: DetectedSection[] = useMemo(() => {
    const out: DetectedSection[] = [];
    for (const section of importer.sections) {
      if (!section.selected || section.status !== 'ready') continue;
      const cells = section.grid?.cells ?? [];
      if (cells.length === 0) continue;
      const detection = detectCrosstab(cells, { knownFieldLabels: ALL_HEADER_SYNONYMS });
      if (detection) out.push({ section, detection });
    }
    return out;
  }, [importer.sections]);

  /** Selected sections that did NOT read as a crosstab, so the user is told. */
  const notCrosstab = useMemo(
    () =>
      importer.sections.filter(
        (s) =>
          s.selected &&
          s.status === 'ready' &&
          (s.grid?.cells?.length ?? 0) > 0 &&
          !detected.some((d) => d.section.id === s.id),
      ),
    [importer.sections, detected],
  );

  const buildPlan = useCallback(() => {
    const allocations = detected.flatMap(({ section, detection }, i) =>
      allocationsFromCrosstab(
        section.grid?.cells ?? [],
        detection,
        section.label || `S${i + 1}`,
      ),
    );
    if (allocations.length === 0) {
      toast.error('No allocations found. Every value cell was blank or zero.');
      return;
    }
    setPlan(
      buildRequisitionPlan({ allocations, catalogIndex, fullCatalogIndex, facilities }),
    );
    setStep('facilities');
  }, [detected, catalogIndex, fullCatalogIndex, facilities]);

  // ---- facility review adapter --------------------------------------------
  //
  // PlanFacility -> ParsedFacility so the shared FacilityMatchingStep can be
  // reused unchanged. row_index is the index into plan.facilities, which is what
  // onUpdate hands back.
  const parsedFacilities: ParsedFacility[] = useMemo(
    () =>
      (plan?.facilities ?? []).map((f, index) => ({
        row_index: index,
        raw_name: f.rawName,
        matched_facility_id: f.matched?.id ?? null,
        matched_facility_name: f.matched?.name ?? null,
        confidence_score: f.score ?? 0,
        is_valid: Boolean(f.matched),
        user_corrected: f.decision === 'confirmed' || f.decision === 'overridden',
      })),
    [plan],
  );

  const handleFacilityUpdate = useCallback(
    (rowIndex: number, updates: Partial<ParsedFacility>) => {
      setPlan((current) => {
        if (!current) return current;
        const next = [...current.facilities];
        const target = next[rowIndex];
        if (!target) return current;

        if ('matched_facility_id' in updates) {
          const chosen = updates.matched_facility_id
            ? facilities.find((f) => f.id === updates.matched_facility_id) ?? null
            : null;
          next[rowIndex] = overrideFacility(
            target,
            chosen ? { id: chosen.id, name: chosen.name } : null,
          );
        }
        return { ...current, facilities: next };
      });
    },
    [facilities],
  );

  // ---- product review ------------------------------------------------------

  const productRows = useMemo(() => (plan?.products ?? []).map((p) => p.row), [plan]);

  const patchProduct = useCallback(
    (uid: string, patch: (row: RequisitionPlan['products'][number]) => RequisitionPlan['products'][number]) => {
      setPlan((current) =>
        current
          ? { ...current, products: current.products.map((p) => (p.row.uid === uid ? patch(p) : p)) }
          : current,
      );
    },
    [],
  );

  // ---- derived -------------------------------------------------------------

  const pendingFacilities = plan ? undecidedFacilities(plan).length : 0;
  const pendingProducts = plan ? undecidedProducts(plan).length : 0;

  const payload = useMemo(() => {
    if (!plan || !warehouseId || !requestedDate) return null;
    return buildBulkRequisitionPayload(plan, {
      warehouse_id: warehouseId,
      // Stamped by the mutation, which owns the active workspace.
      workspace_id: '',
      requested_delivery_date: requestedDate,
      priority,
      program: programCode || null,
      notes: notes || null,
    });
  }, [plan, warehouseId, requestedDate, priority, programCode, notes]);

  const handleSubmit = async () => {
    if (!payload || payload.entries.length === 0) return;
    try {
      await bulkCreate.mutateAsync({ entries: payload.entries });
      onSuccess();
    } catch {
      // Toast is raised by the mutation.
    }
  };

  // ---- render --------------------------------------------------------------

  return (
    <>
      {step === 'upload' && (
        <>
          <div className="flex-1 overflow-y-auto px-8 py-6">
            <div className="space-y-4">
              <p className="text-sm text-muted-foreground">
                Upload a bulk plan — facilities down the first column, products across the
                header. Each facility becomes its own requisition.
              </p>
              <DocumentDropzone
                onFiles={(files) => {
                  void importer.addFiles(files).then(() => setStep('layout'));
                }}
                isProcessing={importer.isProcessing}
              />
              {importer.error && (
                <div className="whitespace-pre-line rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">
                  {importer.error}
                </div>
              )}
            </div>
          </div>
          <FooterBar onCancel={onClose}>
            <Button disabled={importer.stats.docCount === 0} onClick={() => setStep('layout')}>
              Continue
            </Button>
          </FooterBar>
        </>
      )}

      {step === 'layout' && (
        <>
          <div className="flex-1 overflow-y-auto px-8 py-6 space-y-4">
            {importer.isProcessing && (
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" /> Reading document…
              </p>
            )}

            {detected.length === 0 && !importer.isProcessing && (
              <div className="rounded-md border border-amber-500/30 bg-amber-500/5 px-4 py-3 text-sm">
                <p className="flex items-center gap-2 font-medium">
                  <AlertTriangle className="h-4 w-4 text-amber-600" />
                  This does not look like a bulk plan
                </p>
                <p className="mt-1 text-muted-foreground">
                  A bulk plan needs facilities down one column and at least three product
                  columns across the header. Use <strong>Upload File</strong> for a normal
                  one-facility requisition.
                </p>
              </div>
            )}

            {detected.map(({ section, detection }) => (
              <LayoutCard key={section.id} section={section} detection={detection} />
            ))}

            {notCrosstab.length > 0 && (
              <p className="text-xs text-muted-foreground">
                {notCrosstab.length} other source
                {notCrosstab.length === 1 ? '' : 's'} did not read as a bulk plan and will be
                ignored: {notCrosstab.map((s) => s.label).join(', ')}.
              </p>
            )}

            <div className="space-y-2">
              <Label>Program (scopes catalog matching)</Label>
              <Select value={programCode} onValueChange={setProgramCode}>
                <SelectTrigger>
                  <SelectValue placeholder="All programs" />
                </SelectTrigger>
                <SelectContent>
                  {programs.map((p) => (
                    <SelectItem key={p.id} value={p.code}>
                      {p.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <FooterBar onCancel={onClose} onBack={() => setStep('upload')}>
            <Button disabled={detected.length === 0} onClick={buildPlan}>
              Match facilities <ArrowRight className="ml-2 h-4 w-4" />
            </Button>
          </FooterBar>
        </>
      )}

      {step === 'facilities' && plan && (
        <FacilityMatchingStep
          parsedFacilities={parsedFacilities}
          allFacilities={facilities.map((f) => ({
            id: f.id,
            name: f.name,
            lga: f.lga ?? undefined,
            address: f.address ?? undefined,
          }))}
          onUpdate={handleFacilityUpdate}
          onBack={() => setStep('layout')}
          onConfirm={() => setStep('items')}
          confirmLabel={
            pendingFacilities > 0
              ? `Continue (${pendingFacilities} unresolved will be skipped)`
              : 'Match products'
          }
        />
      )}

      {step === 'items' && plan && (
        <>
          <div className="flex-1 overflow-y-auto px-8 py-6">
            <p className="mb-3 text-sm text-muted-foreground">
              {plan.products.length} distinct product
              {plan.products.length === 1 ? '' : 's'} across {plan.facilities.length} facilities.
              A decision here applies to every facility that was allocated it.
            </p>
            <CatalogMatchTable
              rows={productRows}
              catalog={catalog}
              catalogTotal={allItems.length}
              allowFreeText={allowFreeText}
              onAllowFreeTextChange={setAllowFreeText}
              onConfirm={(uid) =>
                patchProduct(uid, (p) => ({ ...p, row: { ...p.row, decision: 'confirmed' } }))
              }
              onOverride={(uid, item) =>
                patchProduct(uid, (p) => ({ ...p, row: overrideRowMatch(p.row, item) }))
              }
              onSkip={(uid) =>
                patchProduct(uid, (p) => ({ ...p, row: { ...p.row, decision: 'skipped' } }))
              }
              onReset={(uid) =>
                patchProduct(uid, (p) => ({ ...p, row: { ...p.row, decision: undefined } }))
              }
              // Quantities live on the allocations, not on the product, so a
              // per-product quantity edit would be meaningless here.
              onQuantityChange={() => undefined}
              onAcceptAllAbove={(threshold) =>
                setPlan((current) =>
                  current
                    ? {
                        ...current,
                        products: current.products.map((p) =>
                          !p.row.decision && (p.row.matchScore ?? 0) >= threshold
                            ? { ...p, row: { ...p.row, decision: 'confirmed' } }
                            : p,
                        ),
                      }
                    : current,
                )
              }
              onSkipAllUnmatched={() =>
                setPlan((current) =>
                  current
                    ? {
                        ...current,
                        products: current.products.map((p) =>
                          p.row.matchedItem ? p : { ...p, row: { ...p.row, decision: 'skipped' } },
                        ),
                      }
                    : current,
                )
              }
            />
          </div>
          <FooterBar onCancel={onClose} onBack={() => setStep('facilities')}>
            <Button disabled={pendingProducts > 0} onClick={() => setStep('details')}>
              {pendingProducts > 0 ? `${pendingProducts} product(s) undecided` : 'Continue'}
            </Button>
          </FooterBar>
        </>
      )}

      {step === 'details' && plan && (
        <>
          <div className="flex-1 overflow-y-auto px-8 py-6 space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label>Warehouse *</Label>
                <Select value={warehouseId} onValueChange={setWarehouseId}>
                  <SelectTrigger>
                    <SelectValue placeholder="Select warehouse" />
                  </SelectTrigger>
                  <SelectContent>
                    {warehouses.map((w) => (
                      <SelectItem key={w.id} value={w.id}>
                        {w.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label htmlFor="bulk-plan-date">Requested delivery date *</Label>
                <Input
                  id="bulk-plan-date"
                  type="date"
                  value={requestedDate}
                  onChange={(e) => setRequestedDate(e.target.value)}
                />
              </div>
              <div className="space-y-2">
                <Label>Priority</Label>
                <Select
                  value={priority}
                  onValueChange={(v) => setPriority(v as RequisitionPriority)}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(['low', 'medium', 'high', 'urgent'] as const).map((p) => (
                      <SelectItem key={p} value={p}>
                        {p}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="space-y-2">
              <Label htmlFor="bulk-plan-notes">Notes</Label>
              <Textarea
                id="bulk-plan-notes"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Applied to every requisition this import creates"
                rows={2}
              />
            </div>

            {payload && <PayloadSummary payload={payload} />}
          </div>
          <FooterBar onCancel={onClose} onBack={() => setStep('items')}>
            <Button
              disabled={
                !payload || payload.entries.length === 0 || bulkCreate.isPending
              }
              onClick={handleSubmit}
            >
              {bulkCreate.isPending ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Creating…
                </>
              ) : (
                `Create ${payload?.entries.length ?? 0} requisition(s)`
              )}
            </Button>
          </FooterBar>
        </>
      )}
    </>
  );
}

// ─── Presentational helpers ──────────────────────────────────────────────────

function FooterBar({
  children,
  onCancel,
  onBack,
}: {
  children: React.ReactNode;
  onCancel: () => void;
  onBack?: () => void;
}) {
  return (
    <div className="flex justify-end gap-3 border-t bg-background px-8 py-6">
      {onBack && (
        <Button variant="ghost" onClick={onBack} className="mr-auto">
          Back
        </Button>
      )}
      <Button variant="ghost" onClick={onCancel}>
        Cancel
      </Button>
      {children}
    </div>
  );
}

function LayoutCard({
  section,
  detection,
}: {
  section: ImportSection;
  detection: CrosstabDetection;
}) {
  return (
    <div className="rounded-lg border px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <Grid3x3 className="h-4 w-4 text-primary" />
        <span className="text-sm font-medium">{section.label}</span>
        <Badge variant="secondary" className="text-[10px]">
          {Math.round(detection.confidence * 100)}% confident
        </Badge>
      </div>

      <dl className="mt-3 grid gap-x-6 gap-y-1 text-xs sm:grid-cols-2">
        <div className="flex justify-between gap-2">
          <dt className="text-muted-foreground">Facility column</dt>
          <dd className="font-medium">{detection.entityLabel}</dd>
        </div>
        <div className="flex justify-between gap-2">
          <dt className="text-muted-foreground">Product columns</dt>
          <dd className="font-medium">{detection.series.length}</dd>
        </div>
      </dl>

      <p className="mt-2 text-xs text-muted-foreground">
        {detection.series
          .slice(0, 6)
          .map((s) => s.label)
          .join(' · ')}
        {detection.series.length > 6 ? ` · +${detection.series.length - 6} more` : ''}
      </p>

      <p className="mt-2 flex items-start gap-1.5 text-[11px] text-muted-foreground">
        <Info className="mt-0.5 h-3 w-3 shrink-0" />
        <span>Read as a bulk plan because {detection.signals.join('; ')}.</span>
      </p>
    </div>
  );
}

function PayloadSummary({
  payload,
}: {
  payload: NonNullable<ReturnType<typeof buildBulkRequisitionPayload>>;
}) {
  const { summary, dropped } = payload;
  return (
    <div className="rounded-lg border bg-muted/40 px-4 py-3 text-sm">
      <p className="font-medium">
        {summary.requisitions} requisition{summary.requisitions === 1 ? '' : 's'} ·{' '}
        {summary.lines} line{summary.lines === 1 ? '' : 's'} ·{' '}
        {summary.totalQuantity.toLocaleString()} units
      </p>
      <p className="mt-1 text-xs text-muted-foreground">
        Created in one transaction — if any part fails, none of them are created.
      </p>
      {dropped.length > 0 && (
        <p className="mt-2 text-xs text-amber-700 dark:text-amber-500">
          {dropped.length} allocation{dropped.length === 1 ? '' : 's'} excluded (unresolved or
          skipped facility/product).
        </p>
      )}
    </div>
  );
}
