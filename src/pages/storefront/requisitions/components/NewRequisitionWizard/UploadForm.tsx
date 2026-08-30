/**
 * Upload File mode of the New Requisition wizard.
 *
 * This form is now UI only: the document/section state machine, edit
 * persistence and per-format parsing all live in useDocumentImport and
 * src/lib/doc-extract, shared with the Program-Based flow. That refactor is
 * what gives this mode multi-sheet workbooks, PDF, DOCX and image OCR — it
 * previously handled CSV and the first sheet of an XLSX only.
 *
 * Unlike the Program-Based flow, this mode does no catalog matching: rows are
 * recorded as free text (item_id null, match_source 'unmatched'). Pick a
 * program-based requisition when you want catalog identity on the lines.
 */

import React, { useCallback, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowRight, ChevronLeft, Loader2, Pencil, Trash2, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { cn } from '@/lib/utils';
import { useFacilities } from '@/hooks/useFacilities';
import { useWarehouses } from '@/hooks/useWarehouses';
import { usePrograms } from '@/hooks/usePrograms';
import { useCreateRequisition } from '@/hooks/useRequisitions';
import { useDocumentImport } from '@/hooks/useDocumentImport';
import { useAiSettings } from '@/hooks/settings/useAiSettings';
import { DocumentDropzone } from '@/components/import/DocumentDropzone';
import { ImportSourceTree } from '@/components/import/ImportSourceTree';
import { SectionMappingPanel } from '@/components/import/SectionMappingPanel';
import { preloadOCRWorker } from '@/lib/ocr/worker';
import { AI_LIMITS, AiExtractionError, extractWithAi } from '@/lib/requisition-import/ai';
import {
  ALL_HEADER_SYNONYMS,
  FIELD_DEFINITIONS,
  applyRowEdit,
  autoDetectMapping,
  buildRowsFromSection,
  isMappingComplete,
  validateRow,
  type RequisitionImportRow,
} from '@/lib/requisition-import';
import type { ImportSection } from '@/lib/doc-extract';
import type { RequisitionPriority } from '@/types/requisitions';
import { BatchSizeWarning } from '../BatchSizeWarning';
import { CSVTemplateButton } from '../CSVTemplateButton';

interface UploadFormProps {
  onClose: () => void;
  onSuccess: () => void;
}

type UploadStep = 'upload' | 'mapping' | 'preview' | 'details';

const BATCH_WARNING_THRESHOLD = 50;

type RowEdit = Partial<Pick<RequisitionImportRow, 'item_name' | 'quantity' | 'unit'>>;

export function UploadForm({ onClose, onSuccess }: UploadFormProps) {
  const [step, setStep] = useState<UploadStep>('upload');
  const [showBatchWarning, setShowBatchWarning] = useState(false);
  const [editingUid, setEditingUid] = useState<string | null>(null);
  const [editValues, setEditValues] = useState<RowEdit>({});

  // Requisition details
  const [facilityId, setFacilityId] = useState('');
  const [warehouseId, setWarehouseId] = useState('');
  const [priority, setPriority] = useState<RequisitionPriority>('medium');
  const [programCode, setProgramCode] = useState('');
  const [requestedDate, setRequestedDate] = useState('');
  const [notes, setNotes] = useState('');

  const queryClient = useQueryClient();

  React.useEffect(() => {
    queryClient.invalidateQueries({ queryKey: ['facilities'] });
    queryClient.invalidateQueries({ queryKey: ['warehouses'] });
    // The first OCR otherwise stalls for ~2s while the WASM worker initialises.
    preloadOCRWorker();
  }, [queryClient]);

  const { data: facilitiesData, isLoading: facilitiesLoading } = useFacilities();
  const { data: warehousesData, isLoading: warehousesLoading } = useWarehouses();
  const { data: programsData } = usePrograms({ status: 'active', skipMetrics: true });
  const createRequisition = useCreateRequisition();

  const facilities = facilitiesData?.facilities || [];
  const warehouses = warehousesData?.warehouses || [];
  const programs = programsData?.programs || [];

  // ---- document import --------------------------------------------------

  const buildRows = useCallback(
    (section: ImportSection, index: number): RequisitionImportRow[] => {
      const sourceLabel = section.label.startsWith('Page ')
        ? `P${section.ordinal + 1}`
        : section.label.slice(0, 12) || `S${index + 1}`;

      if (section.kind === 'ai') {
        return (section.aiRows ?? []).map((row, i) =>
          validateRow({
            uid: `${section.id}:${i}`,
            sectionId: section.id,
            sourceLabel: row.source_label || sourceLabel,
            rawCells: [row.raw_name, row.product_code ?? '', String(row.quantity ?? '')],
            item_name: row.raw_name,
            product_code: row.product_code ?? undefined,
            quantity: row.quantity ?? 0,
            unit: row.unit || 'units',
            temperature_required: false,
          }),
        );
      }

      return buildRowsFromSection({
        sectionId: section.id,
        sourceLabel,
        dataRows: section.dataRows,
        mapping: section.mapping,
      });
    },
    [],
  );

  const importer = useDocumentImport<RequisitionImportRow>({
    headerSynonyms: ALL_HEADER_SYNONYMS,
    autoDetectMapping,
    isMappingComplete,
    buildRows,
    applyEdit: applyRowEdit,
  });

  const activeSection = useMemo(
    () => importer.sections.find((s) => s.id === importer.activeSectionId) ?? null,
    [importer.sections, importer.activeSectionId],
  );

  // ---- AI extraction ----------------------------------------------------

  const { isRequisitionExtractEnabled } = useAiSettings();
  const [aiBusy, setAiBusy] = useState(false);
  const aiPagesUsedRef = useRef(0);

  const handleExtractWithAi = useCallback(
    async (docId: string, sectionId?: string) => {
      const doc = importer.docs.find((d) => d.id === docId);
      if (!doc) return;

      const targets = sectionId
        ? doc.sections.filter((s) => s.id === sectionId)
        : doc.sections.filter((s) => s.status === 'empty' || s.status === 'error');
      const sections = (targets.length > 0 ? targets : doc.sections).slice(
        0,
        AI_LIMITS.maxImagesPerCall,
      );
      if (sections.length === 0) return;

      if (aiPagesUsedRef.current + sections.length > AI_LIMITS.maxPagesPerSession) {
        toast.error(
          `AI extraction is limited to ${AI_LIMITS.maxPagesPerSession} pages per session.`,
        );
        return;
      }

      if (sections.length > AI_LIMITS.confirmAbovePages) {
        const ok = window.confirm(
          `Extract ${sections.length} pages with AI? This sends them to the configured AI provider and consumes API credit.`,
        );
        if (!ok) return;
      }

      setAiBusy(true);
      try {
        // No catalog is sent here: this mode has no program scope, so the model
        // extracts raw names and quantities only.
        const result = await extractWithAi({ doc, sections, catalog: [], programCodes: [] });
        aiPagesUsedRef.current += result.pagesRead;
        importer.applyAiSection(docId, {
          label: `AI: ${doc.file.name}`,
          aiRows: result.rows,
        });
        toast.success(`AI read ${result.rows.length} line item(s) from ${doc.file.name}`);
        for (const warning of result.warnings.slice(0, 3)) toast.warning(warning);
      } catch (error) {
        toast.error(
          error instanceof AiExtractionError || error instanceof Error
            ? error.message
            : 'AI extraction failed.',
        );
      } finally {
        setAiBusy(false);
      }
    },
    [importer],
  );

  // ---- row editing -------------------------------------------------------

  const startEdit = (row: RequisitionImportRow) => {
    setEditingUid(row.uid);
    setEditValues({ item_name: row.item_name, quantity: row.quantity, unit: row.unit });
  };

  const saveEdit = () => {
    if (!editingUid) return;
    importer.editRow(editingUid, editValues);
    setEditingUid(null);
    setEditValues({});
  };

  const cancelEdit = () => {
    setEditingUid(null);
    setEditValues({});
  };

  // ---- derived -----------------------------------------------------------

  const validItems = importer.rows.filter((row) => row.isValid);
  const invalidCount = importer.rows.length - validItems.length;
  const readySections = importer.sections.filter((s) => s.selected && s.status === 'ready');
  const busy = importer.isProcessing || aiBusy;

  const handleContinueToDetails = () => {
    if (validItems.length >= BATCH_WARNING_THRESHOLD) setShowBatchWarning(true);
    else setStep('details');
  };

  const detailsComplete = Boolean(facilityId && warehouseId && requestedDate);

  const handleSubmit = async () => {
    if (!detailsComplete || validItems.length === 0) return;

    const sourceNames = importer.docs.map((d) => d.file.name);
    const sourceNote = `Imported from ${sourceNames.length} file${
      sourceNames.length > 1 ? 's' : ''
    }: ${sourceNames.join(', ')}`;

    try {
      await createRequisition.mutateAsync({
        facility_id: facilityId,
        warehouse_id: warehouseId,
        priority,
        requested_delivery_date: requestedDate,
        // programs.code — carried through to the invoice by the payload builder.
        program: programCode || undefined,
        notes: notes ? `${notes}\n\n${sourceNote}` : sourceNote,
        items: validItems.map((item) => ({
          item_name: item.item_name,
          quantity: item.quantity,
          unit: item.unit || 'units',
          weight_kg: item.weight_kg,
          volume_m3: item.volume_m3,
          temperature_required: item.temperature_required,
          handling_instructions: item.handling_instructions,
          unit_price: item.unit_price,
          // No catalog matching in this mode.
          item_id: null,
          match_source: 'unmatched' as const,
        })),
      });
      onSuccess();
    } catch {
      // Error toast handled by the mutation
    }
  };

  // ---- render ------------------------------------------------------------

  return (
    <>
      {step === 'upload' && (
        <>
          <div className="flex-1 overflow-y-auto px-8 py-6">
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <p className="text-sm text-muted-foreground">
                  Upload one or more requisition files. Multi-sheet workbooks and multi-page
                  documents are expanded into separately selectable sources.
                </p>
                <CSVTemplateButton />
              </div>

              <DocumentDropzone
                onFiles={(files) => {
                  void importer.addFiles(files).then(() => setStep('mapping'));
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

          <div className="flex justify-end gap-3 border-t bg-background px-8 py-6">
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              disabled={importer.stats.docCount === 0}
              onClick={() => setStep('mapping')}
            >
              Continue
            </Button>
          </div>
        </>
      )}

      {step === 'mapping' && (
        <>
          <div className="flex-1 overflow-y-auto px-8 py-6">
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm text-muted-foreground">
                  {importer.stats.selectedCount} of {importer.stats.sectionCount} sources selected ·{' '}
                  {importer.stats.rowCount} rows
                </p>
                <DocumentDropzone
                  compact
                  onFiles={(files) => void importer.addFiles(files)}
                  isProcessing={importer.isProcessing}
                  hint="Add more files"
                />
              </div>

              {importer.error && (
                <div className="whitespace-pre-line rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">
                  {importer.error}
                </div>
              )}

              <div className="grid gap-4 lg:grid-cols-[minmax(280px,380px)_1fr]">
                <ImportSourceTree
                  docs={importer.docs}
                  activeSectionId={importer.activeSectionId}
                  isMappingComplete={(section) => isMappingComplete(section.mapping)}
                  onSelectSection={importer.setActiveSectionId}
                  onToggleSection={importer.toggleSectionSelected}
                  onToggleDoc={importer.selectAllInDoc}
                  onRemoveDoc={importer.removeDoc}
                  onRunOcr={(id) => void importer.retrySection(id, 'ocr')}
                  onExtractWithAi={(docId, sectionId) =>
                    void handleExtractWithAi(docId, sectionId)
                  }
                  aiEnabled={isRequisitionExtractEnabled}
                  busy={busy}
                  onCancel={importer.cancel}
                />

                <SectionMappingPanel
                  section={activeSection}
                  fields={FIELD_DEFINITIONS}
                  isComplete={activeSection ? isMappingComplete(activeSection.mapping) : true}
                  onMappingChange={(mapping) =>
                    activeSection && importer.setSectionMapping(activeSection.id, mapping)
                  }
                  onHeaderRowChange={(rowIndex) =>
                    activeSection && importer.setHeaderRow(activeSection.id, rowIndex)
                  }
                  onCopyToAll={() => activeSection && importer.copyMappingToAll(activeSection.id)}
                  canCopyToAll={importer.stats.sectionCount > 1 && activeSection?.status === 'ready'}
                />
              </div>

              {importer.unmappedSections.length > 0 && (
                <div className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">
                  {importer.unmappedSections.length}{' '}
                  {importer.unmappedSections.length === 1 ? 'source needs' : 'sources need'} a column
                  mapping: {importer.unmappedSections.map((s) => s.label).join(', ')}
                </div>
              )}
            </div>
          </div>

          <div className="flex justify-between border-t bg-background px-8 py-6">
            <Button variant="outline" onClick={() => setStep('upload')}>
              <ChevronLeft className="mr-2 h-4 w-4" />
              Back to Upload
            </Button>
            <div className="flex gap-3">
              <Button variant="ghost" onClick={onClose}>
                Cancel
              </Button>
              <Button disabled={!importer.canContinue} onClick={() => setStep('preview')}>
                Preview ({importer.stats.rowCount} rows)
                <ArrowRight className="ml-2 h-4 w-4" />
              </Button>
            </div>
          </div>
        </>
      )}

      {step === 'preview' && (
        <>
          <div className="flex-1 overflow-y-auto px-8 py-6">
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-3 text-sm">
                <span>
                  <strong>{validItems.length}</strong> valid item
                  {validItems.length === 1 ? '' : 's'} from {readySections.length} source
                  {readySections.length === 1 ? '' : 's'}
                </span>
                {invalidCount > 0 && (
                  <Badge variant="destructive" className="gap-1">
                    <AlertTriangle className="h-3 w-3" />
                    {invalidCount} will be skipped
                  </Badge>
                )}
              </div>

              <div className="max-h-[420px] overflow-auto rounded-md border">
                <Table>
                  <TableHeader className="sticky top-0 z-10 bg-background">
                    <TableRow>
                      <TableHead className="w-14 text-xs">Src</TableHead>
                      <TableHead className="text-xs">Item</TableHead>
                      <TableHead className="w-28 text-right text-xs">Quantity</TableHead>
                      <TableHead className="w-24 text-xs">Unit</TableHead>
                      <TableHead className="w-24 text-xs">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {importer.rows.length === 0 && (
                      <TableRow>
                        <TableCell colSpan={5} className="py-8 text-center text-muted-foreground">
                          No rows were produced. Check the column mapping.
                        </TableCell>
                      </TableRow>
                    )}
                    {importer.rows.map((row) => {
                      const isEditing = editingUid === row.uid;
                      return (
                        <TableRow key={row.uid} className={cn(!row.isValid && 'bg-destructive/5')}>
                          <TableCell className="text-xs text-muted-foreground">
                            {row.sourceLabel}
                          </TableCell>
                          <TableCell>
                            {isEditing ? (
                              <Input
                                value={editValues.item_name ?? ''}
                                onChange={(e) =>
                                  setEditValues((prev) => ({ ...prev, item_name: e.target.value }))
                                }
                                className="h-8"
                              />
                            ) : (
                              <div>
                                <div className="text-sm">{row.item_name || '—'}</div>
                                {row.errors.length > 0 && (
                                  <div className="text-xs text-destructive">
                                    {row.errors.join(', ')}
                                  </div>
                                )}
                              </div>
                            )}
                          </TableCell>
                          <TableCell className="text-right">
                            {isEditing ? (
                              <Input
                                type="number"
                                min={0}
                                value={editValues.quantity ?? 0}
                                onChange={(e) =>
                                  setEditValues((prev) => ({
                                    ...prev,
                                    quantity: Number(e.target.value) || 0,
                                  }))
                                }
                                className="h-8 w-24 text-right"
                              />
                            ) : (
                              row.quantity
                            )}
                          </TableCell>
                          <TableCell>
                            {isEditing ? (
                              <Input
                                value={editValues.unit ?? ''}
                                onChange={(e) =>
                                  setEditValues((prev) => ({ ...prev, unit: e.target.value }))
                                }
                                className="h-8 w-20"
                              />
                            ) : (
                              <span className="text-sm">{row.unit}</span>
                            )}
                          </TableCell>
                          <TableCell>
                            <div className="flex gap-1">
                              {isEditing ? (
                                <>
                                  <Button size="sm" className="h-7 px-2 text-xs" onClick={saveEdit}>
                                    Save
                                  </Button>
                                  <Button aria-label="Close"
                                    size="icon"
                                    variant="ghost"
                                    className="h-7 w-7"
                                    onClick={cancelEdit}
                                  >
                                    <X className="h-3.5 w-3.5" />
                                  </Button>
                                </>
                              ) : (
                                <>
                                  <Button
                                    size="icon"
                                    variant="ghost"
                                    className="h-7 w-7"
                                    onClick={() => startEdit(row)}
                                    aria-label="Edit row"
                                  >
                                    <Pencil className="h-3.5 w-3.5" />
                                  </Button>
                                  <Button
                                    size="icon"
                                    variant="ghost"
                                    className="h-7 w-7"
                                    onClick={() => importer.removeRow(row.uid)}
                                    aria-label="Remove row"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </Button>
                                </>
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
          </div>

          <div className="flex justify-between border-t bg-background px-8 py-6">
            <Button variant="outline" onClick={() => setStep('mapping')}>
              <ChevronLeft className="mr-2 h-4 w-4" />
              Back to Sources
            </Button>
            <div className="flex gap-3">
              <Button variant="ghost" onClick={onClose}>
                Cancel
              </Button>
              <Button disabled={validItems.length === 0} onClick={handleContinueToDetails}>
                Continue
                <ArrowRight className="ml-2 h-4 w-4" />
              </Button>
            </div>
          </div>
        </>
      )}

      {step === 'details' && (
        <>
          <div className="flex-1 overflow-y-auto px-8 py-6">
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label>Facility *</Label>
                  <Select value={facilityId} onValueChange={setFacilityId} disabled={facilitiesLoading}>
                    <SelectTrigger>
                      <SelectValue
                        placeholder={facilitiesLoading ? 'Loading facilities...' : 'Select facility'}
                      />
                    </SelectTrigger>
                    <SelectContent className="z-[9999]">
                      {facilities.map((f) => (
                        <SelectItem key={f.id} value={f.id}>
                          {f.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label>Warehouse *</Label>
                  <Select value={warehouseId} onValueChange={setWarehouseId} disabled={warehousesLoading}>
                    <SelectTrigger>
                      <SelectValue
                        placeholder={warehousesLoading ? 'Loading warehouses...' : 'Select warehouse'}
                      />
                    </SelectTrigger>
                    <SelectContent className="z-[9999]">
                      {warehouses.map((w) => (
                        <SelectItem key={w.id} value={w.id}>
                          {w.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="space-y-2">
                <Label>Program</Label>
                <Select value={programCode} onValueChange={setProgramCode}>
                  <SelectTrigger>
                    <SelectValue placeholder="Optional — carried through to the invoice" />
                  </SelectTrigger>
                  <SelectContent className="z-[9999]">
                    {programs.length === 0 ? (
                      <div className="px-2 py-6 text-center text-sm text-muted-foreground">
                        No active programs
                      </div>
                    ) : (
                      programs.map((p) => (
                        <SelectItem key={p.id} value={p.code}>
                          {p.name} ({p.code})
                        </SelectItem>
                      ))
                    )}
                  </SelectContent>
                </Select>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label>Priority</Label>
                  <Select
                    value={priority}
                    onValueChange={(v) => setPriority(v as RequisitionPriority)}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent className="z-[9999]">
                      <SelectItem value="low">Low</SelectItem>
                      <SelectItem value="medium">Medium</SelectItem>
                      <SelectItem value="high">High</SelectItem>
                      <SelectItem value="urgent">Urgent</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label>Requested Delivery Date *</Label>
                  <Input
                    type="date"
                    value={requestedDate}
                    onChange={(e) => setRequestedDate(e.target.value)}
                  />
                </div>
              </div>

              <div className="space-y-2">
                <Label>Notes</Label>
                <Textarea
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Optional notes for this requisition"
                  rows={3}
                />
                <p className="text-xs text-muted-foreground">
                  The source file names are appended automatically.
                </p>
              </div>
            </div>
          </div>

          <div className="flex justify-between border-t bg-background px-8 py-6">
            <Button variant="outline" onClick={() => setStep('preview')}>
              <ChevronLeft className="mr-2 h-4 w-4" />
              Back to Items
            </Button>
            <div className="flex gap-3">
              <Button variant="ghost" onClick={onClose}>
                Cancel
              </Button>
              <Button
                disabled={!detailsComplete || validItems.length === 0 || createRequisition.isPending}
                onClick={handleSubmit}
              >
                {createRequisition.isPending ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    Creating...
                  </>
                ) : (
                  `Create Requisition (${validItems.length} items)`
                )}
              </Button>
            </div>
          </div>
        </>
      )}

      <BatchSizeWarning
        open={showBatchWarning}
        onOpenChange={setShowBatchWarning}
        itemCount={validItems.length}
        onConfirm={() => {
          setShowBatchWarning(false);
          setStep('details');
        }}
      />
    </>
  );
}
