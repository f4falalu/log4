import { useCallback, useMemo, useRef, useState } from 'react';
import { Check, FileUp, Layers, Loader2, Search, Undo2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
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
import { useFacilities } from '@/hooks/useFacilities';
import { useWarehouses } from '@/hooks/useWarehouses';
import { usePrograms } from '@/hooks/usePrograms';
import { useItems } from '@/hooks/useItems';
import { useCreateRequisition } from '@/hooks/useRequisitions';
import { useDocumentImport } from '@/hooks/useDocumentImport';
import { DocumentDropzone } from '@/components/import/DocumentDropzone';
import { ImportSourceTree } from '@/components/import/ImportSourceTree';
import { SectionMappingPanel } from '@/components/import/SectionMappingPanel';
import { CatalogMatchTable } from '@/components/import/CatalogMatchTable';
import { preloadOCRWorker } from '@/lib/ocr/worker';
import { useAiSettings } from '@/hooks/settings/useAiSettings';
import { AI_LIMITS, AiExtractionError, extractWithAi } from '@/lib/requisition-import/ai';
import type { ImportSection } from '@/lib/doc-extract';
import {
  ALL_HEADER_SYNONYMS,
  FIELD_DEFINITIONS,
  applyRowEdit,
  autoDetectMapping,
  buildCatalogIndex,
  buildRowsFromSection,
  dedupeMatchedRows,
  isMappingComplete,
  matchRows,
  overrideRowMatch,
  validateRow,
  type MatchDecision,
  type MatchedRow,
} from '@/lib/requisition-import';
import type { Item } from '@/types/items';
import { ItemFormDialog } from '@/pages/storefront/items/components/ItemFormDialog';
import { BatchSizeWarning } from '../BatchSizeWarning';
import { CSVTemplateButton } from '../CSVTemplateButton';

interface ProgramBasedFormProps {
  onClose: () => void;
  onSuccess: () => void;
}

type Step = 'programs' | 'upload' | 'sources' | 'match' | 'items';

interface SelectedItem {
  /** Catalog item id, or `freetext:N` for an unmatched line kept as free text. */
  id: string;
  name: string;
  program: string;
  unit: string;
  quantity: number;
  weight_kg?: number;
  volume_m3?: number;
  unit_price?: number;
  /** Provenance — drives the badge in the items table and match_source on insert. */
  source: 'manual' | 'import';
  importedQuantity?: number;
  matchScore?: number;
  sourceLabels?: string[];
  rawName?: string;
}

/** A user's decision about one matched row, replayed after every re-match. */
interface RowDecision {
  decision: MatchDecision;
  itemId?: string;
  quantity?: number;
}

const BATCH_WARNING_THRESHOLD = 50;

export function ProgramBasedForm({ onClose, onSuccess }: ProgramBasedFormProps) {
  const [step, setStep] = useState<Step>('programs');
  const [selectedProgramId, setSelectedProgramId] = useState<string | null>(null);
  const [selectedItems, setSelectedItems] = useState<SelectedItem[]>([]);
  const [itemSearch, setItemSearch] = useState('');
  const [facilityId, setFacilityId] = useState('');
  const [warehouseId, setWarehouseId] = useState('');
  const [requisitionDate] = useState(new Date().toISOString().split('T')[0]);
  const [requiredByDate, setRequiredByDate] = useState('');
  const [allowFreeText, setAllowFreeText] = useState(false);
  /** Row whose product is not in the catalog yet, and is being added to it. */
  const [addingToCatalog, setAddingToCatalog] = useState<MatchedRow | null>(null);
  const [showBatchWarning, setShowBatchWarning] = useState(false);
  const [onlyPrefilled, setOnlyPrefilled] = useState(false);
  const [importSummary, setImportSummary] = useState<{ files: string[]; skipped: string[] } | null>(null);

  // Match decisions live outside the import hook: the hook's postProcess re-runs
  // matching on every rebuild, which would otherwise clobber them.
  const decisionsRef = useRef<Map<string, RowDecision>>(new Map());

  const { data: programsData, isLoading: programsLoading, isError: programsError } = usePrograms({
    status: 'active',
    skipMetrics: true,
  });
  const { data: facilitiesData, isLoading: facilitiesLoading, error: facilitiesError } = useFacilities();
  const { data: warehousesData, isLoading: warehousesLoading, error: warehousesError } = useWarehouses();
  // Explicit page/pageSize: without them useItems applies no .range(), and
  // PostgREST silently caps the result at 1000 rows — which would hide catalog
  // items from matching without any visible error.
  const { data: itemsData, isLoading: itemsLoading } = useItems(undefined, 0, 5000);
  const createRequisition = useCreateRequisition();

  const programs = programsData?.programs || [];
  const facilities = facilitiesData?.facilities || [];
  const warehouses = warehousesData?.warehouses || [];
  const allItems = useMemo(() => itemsData?.items ?? [], [itemsData]);
  const catalogTotal = itemsData?.total ?? allItems.length;

  const selectedProgram = useMemo(
    () => programs.find((p) => p.id === selectedProgramId) ?? null,
    [programs, selectedProgramId],
  );

  const programItemCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const item of allItems) {
      if (item.program) counts[item.program] = (counts[item.program] || 0) + 1;
    }
    return counts;
  }, [allItems]);

  /** Catalog scoped to the chosen program — the matching search space. */
  const programItems = useMemo(
    () => (selectedProgram ? allItems.filter((i) => i.program === selectedProgram.code) : []),
    [allItems, selectedProgram],
  );

  // Memoised so fuzzy-match's identity-keyed exact-match cache actually holds;
  // useItems returns a fresh array each render.
  const catalogIndex = useMemo(() => buildCatalogIndex(programItems), [programItems]);
  const fullCatalogIndex = useMemo(() => buildCatalogIndex(allItems), [allItems]);

  const catalogById = useMemo(() => {
    const map = new Map<string, Item>();
    for (const item of allItems) map.set(item.id, item);
    return map;
  }, [allItems]);

  // ---- document import ------------------------------------------------

  const buildRows = useCallback((section: ImportSection, index: number): MatchedRow[] => {
    const sourceLabel = section.label.startsWith('Page ')
      ? `P${section.ordinal + 1}`
      : section.label.slice(0, 12) || `S${index + 1}`;

    const base =
      section.kind === 'ai'
        ? (section.aiRows ?? []).map((row, i) =>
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
          )
        : buildRowsFromSection({
            sectionId: section.id,
            sourceLabel,
            dataRows: section.dataRows,
            mapping: section.mapping,
          });

    // Match fields are filled by postProcess; start neutral.
    return base.map((row) => ({
      ...row,
      matchTier: 'none' as const,
      matchedItem: null,
      matchScore: null,
      matchReason: null,
      candidates: [],
    }));
  }, []);

  /** Re-apply stored human decisions on top of a fresh match pass. */
  const applyDecisions = useCallback(
    (rows: MatchedRow[]): MatchedRow[] =>
      rows.map((row) => {
        const stored = decisionsRef.current.get(row.uid);
        if (!stored) return row;

        let next = row;
        if (stored.itemId) {
          const item = catalogById.get(stored.itemId);
          if (item) next = overrideRowMatch(next, item);
        }
        if (stored.quantity !== undefined) next = { ...next, quantity: stored.quantity };
        return { ...next, decision: stored.decision };
      }),
    [catalogById],
  );

  const postProcess = useCallback(
    (rows: MatchedRow[]): MatchedRow[] =>
      applyDecisions(dedupeMatchedRows(matchRows(rows, catalogIndex, fullCatalogIndex))),
    [applyDecisions, catalogIndex, fullCatalogIndex],
  );

  const importer = useDocumentImport<MatchedRow>({
    headerSynonyms: ALL_HEADER_SYNONYMS,
    autoDetectMapping,
    isMappingComplete,
    buildRows,
    applyEdit: (row, edit) => ({ ...row, ...applyRowEdit(row, edit) }),
    postProcess,
  });

  const activeSection = useMemo(
    () => importer.sections.find((s) => s.id === importer.activeSectionId) ?? null,
    [importer.sections, importer.activeSectionId],
  );

  // ---- AI extraction ----------------------------------------------------

  const { isRequisitionExtractEnabled } = useAiSettings();
  const [aiBusy, setAiBusy] = useState(false);
  // Cumulative across the wizard session, so a large upload can't quietly run
  // up cost one document at a time.
  const aiPagesUsedRef = useRef(0);

  const handleExtractWithAi = useCallback(
    async (docId: string, sectionId?: string) => {
      const doc = importer.docs.find((d) => d.id === docId);
      if (!doc) return;

      const targets = sectionId
        ? doc.sections.filter((s) => s.id === sectionId)
        : // Default to the sections deterministic parsing could not read.
          doc.sections.filter((s) => s.status === 'empty' || s.status === 'error');

      const sections = (targets.length > 0 ? targets : doc.sections).slice(
        0,
        AI_LIMITS.maxImagesPerCall,
      );
      if (sections.length === 0) return;

      if (aiPagesUsedRef.current + sections.length > AI_LIMITS.maxPagesPerSession) {
        toast.error(
          `AI extraction is limited to ${AI_LIMITS.maxPagesPerSession} pages per session. Start a new requisition to continue.`,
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
        const result = await extractWithAi({
          doc,
          sections,
          catalog: programItems,
          programCodes: selectedProgram ? [selectedProgram.code] : [],
        });

        aiPagesUsedRef.current += result.pagesRead;

        importer.applyAiSection(docId, {
          label: `AI: ${doc.file.name}`,
          aiRows: result.rows,
        });

        toast.success(`AI read ${result.rows.length} line item(s) from ${doc.file.name}`);
        for (const warning of result.warnings.slice(0, 3)) toast.warning(warning);
      } catch (error) {
        const message =
          error instanceof AiExtractionError
            ? error.message
            : error instanceof Error
              ? error.message
              : 'AI extraction failed.';
        toast.error(message);
      } finally {
        setAiBusy(false);
      }
    },
    [importer, programItems, selectedProgram],
  );

  // ---- match decisions --------------------------------------------------

  const setDecision = useCallback(
    (uid: string, decision: RowDecision) => {
      const existing = decisionsRef.current.get(uid);
      decisionsRef.current.set(uid, { ...existing, ...decision });
      importer.rebuild();
    },
    [importer],
  );

  const clearDecision = useCallback(
    (uid: string) => {
      decisionsRef.current.delete(uid);
      importer.rebuild();
    },
    [importer],
  );

  const handleAcceptAllAbove = useCallback(
    (threshold: number) => {
      for (const row of importer.rows) {
        if (row.decision === undefined && (row.matchScore ?? 0) >= threshold && row.matchedItem) {
          decisionsRef.current.set(row.uid, { decision: 'confirmed' });
        }
      }
      importer.rebuild();
    },
    [importer],
  );

  const handleSkipAllUnmatched = useCallback(() => {
    for (const row of importer.rows) {
      if (row.decision === undefined && !row.matchedItem) {
        decisionsRef.current.set(row.uid, { decision: 'skipped' });
      }
    }
    importer.rebuild();
  }, [importer]);

  const handleSwitchProgram = useCallback(
    (item: Item) => {
      const program = programs.find((p) => p.code === item.program);
      if (!program) return;
      setSelectedProgramId(program.id);
      // Matching re-runs against the new program's catalog on the next rebuild.
      importer.rebuild();
      toast.info(`Switched to ${program.name}`);
    },
    [importer, programs],
  );

  const undecidedCount = importer.rows.filter((r) => r.decision === undefined).length;

  // ---- import -> selection ---------------------------------------------

  /**
   * Fold the accepted match rows into the item selection.
   *
   * Replaces the whole import-sourced subset rather than appending, so going
   * Back to the match step and continuing again is idempotent instead of
   * doubling every quantity.
   */
  const applyImportToSelection = useCallback(() => {
    const accepted = importer.rows.filter((row) => row.decision !== 'skipped');
    const skipped = importer.rows.filter((row) => row.decision === 'skipped');

    const imported: SelectedItem[] = [];
    let freeTextIndex = 0;

    for (const row of accepted) {
      if (row.matchedItem) {
        const item = row.matchedItem;
        imported.push({
          id: item.id,
          name: item.item_name,
          program: item.program || selectedProgram?.code || '',
          unit: row.unit || item.unit_pack || 'unit',
          quantity: row.quantity,
          weight_kg: item.weight_kg,
          volume_m3: item.volume_m3,
          unit_price: item.unit_price,
          source: 'import',
          importedQuantity: row.quantity,
          matchScore: row.matchScore ?? undefined,
          sourceLabels: row.mergedSourceLabels ?? [row.sourceLabel],
          rawName: row.item_name,
        });
      } else if (allowFreeText) {
        freeTextIndex += 1;
        imported.push({
          id: `freetext:${freeTextIndex}`,
          name: row.item_name,
          program: selectedProgram?.code || '',
          unit: row.unit || 'unit',
          quantity: row.quantity,
          source: 'import',
          importedQuantity: row.quantity,
          sourceLabels: row.mergedSourceLabels ?? [row.sourceLabel],
          rawName: row.item_name,
        });
      }
    }

    setSelectedItems((prev) => {
      const manual = prev.filter((i) => i.source === 'manual');
      const clobbered = manual.filter((m) => imported.some((i) => i.id === m.id));
      if (clobbered.length > 0) {
        toast.info(
          `${clobbered.length} manually entered ${
            clobbered.length === 1 ? 'quantity was' : 'quantities were'
          } replaced by the uploaded document`,
        );
      }
      return [...manual.filter((m) => !imported.some((i) => i.id === m.id)), ...imported];
    });

    setImportSummary({
      files: importer.docs.map((d) => d.file.name),
      skipped: skipped.filter((r) => !r.matchedItem).map((r) => r.item_name).filter(Boolean),
    });

    setStep('items');
  }, [allowFreeText, importer.docs, importer.rows, selectedProgram]);

  // ---- manual selection --------------------------------------------------

  const availableItems = useMemo(() => {
    let items = programItems;
    if (itemSearch) {
      const search = itemSearch.toLowerCase();
      items = items.filter(
        (item) =>
          item.item_name.toLowerCase().includes(search) ||
          item.product_code?.toLowerCase().includes(search),
      );
    }
    if (onlyPrefilled) {
      const ids = new Set(selectedItems.filter((i) => i.source === 'import').map((i) => i.id));
      items = items.filter((item) => ids.has(item.id));
    }
    return items;
  }, [programItems, itemSearch, onlyPrefilled, selectedItems]);

  const freeTextItems = useMemo(
    () => selectedItems.filter((i) => i.id.startsWith('freetext:')),
    [selectedItems],
  );

  const toggleItem = (item: Item) => {
    setSelectedItems((prev) => {
      if (prev.some((i) => i.id === item.id)) return prev.filter((i) => i.id !== item.id);
      return [
        ...prev,
        {
          id: item.id,
          name: item.item_name,
          program: item.program || '',
          unit: item.unit_pack || 'unit',
          quantity: 1,
          weight_kg: item.weight_kg,
          volume_m3: item.volume_m3,
          unit_price: item.unit_price,
          source: 'manual',
        },
      ];
    });
  };

  const updateItemQuantity = (itemId: string, quantity: number) => {
    setSelectedItems((prev) =>
      prev.map((item) => (item.id === itemId ? { ...item, quantity } : item)),
    );
  };

  const resetItemQuantity = (itemId: string) => {
    setSelectedItems((prev) =>
      prev.map((item) =>
        item.id === itemId && item.importedQuantity !== undefined
          ? { ...item, quantity: item.importedQuantity }
          : item,
      ),
    );
  };

  // ---- submit -------------------------------------------------------------

  const submit = () => {
    if (!selectedProgram) return;
    const deliveryDate =
      requiredByDate || new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];

    const notes = [
      `Program-based requisition for: ${selectedProgram.name}`,
      importSummary?.files.length
        ? `Imported from ${importSummary.files.length} file(s): ${importSummary.files.join(', ')}`
        : null,
      importSummary?.skipped.length
        ? `Not matched to catalog (excluded): ${importSummary.skipped.join('; ')}`
        : null,
    ]
      .filter(Boolean)
      .join('\n');

    createRequisition.mutate(
      {
        facility_id: facilityId,
        warehouse_id: warehouseId,
        priority: 'medium',
        requested_delivery_date: deliveryDate,
        program: selectedProgram.code,
        notes,
        items: selectedItems.map((item) => {
          const isFreeText = item.id.startsWith('freetext:');
          return {
            item_name: item.name,
            quantity: item.quantity,
            unit: item.unit,
            weight_kg: item.weight_kg,
            volume_m3: item.volume_m3,
            temperature_required: false,
            unit_price: item.unit_price,
            item_id: isFreeText ? null : item.id,
            match_confidence: isFreeText ? null : (item.matchScore ?? 1),
            match_source: isFreeText
              ? 'unmatched'
              : item.source === 'import'
                ? 'fuzzy_name'
                : 'catalog_pick',
          };
        }),
      },
      { onSuccess: () => onSuccess() },
    );
  };

  const handleCreateClick = () => {
    if (selectedItems.length >= BATCH_WARNING_THRESHOLD) {
      setShowBatchWarning(true);
      return;
    }
    submit();
  };

  const canSubmit =
    selectedItems.length > 0 && facilityId && warehouseId && !createRequisition.isPending;
  const prefilledCount = selectedItems.filter((i) => i.source === 'import').length;

  // ---- render -------------------------------------------------------------

  return (
    <>
      {step === 'programs' && (
        <>
          <div className="flex-1 overflow-y-auto px-8 py-6">
            <div className="space-y-6">
              <p className="text-sm text-muted-foreground">
                Select the program this requisition is for. One program per requisition — the
                program is carried through to the invoice.
              </p>

              {programsLoading || itemsLoading ? (
                <div className="flex items-center justify-center py-12 text-muted-foreground">
                  <Loader2 className="mr-2 h-5 w-5 animate-spin" />
                  Loading programs...
                </div>
              ) : programsError ? (
                <div className="py-12 text-center text-destructive">
                  <p className="font-medium">Failed to load programs</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Check your connection and try again.
                  </p>
                </div>
              ) : programs.length === 0 ? (
                <div className="py-12 text-center text-muted-foreground">
                  <p className="font-medium">No active programs found</p>
                  <p className="mt-1 text-xs">Create programs in Resources &gt; Programs first.</p>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-3">
                  {programs.map((program) => {
                    const itemCount = programItemCounts[program.code] || 0;
                    const isSelected = selectedProgramId === program.id;
                    return (
                      <div
                        key={program.id}
                        role="radio"
                        aria-checked={isSelected}
                        tabIndex={0}
                        className={`cursor-pointer rounded-lg border p-4 transition-colors ${
                          isSelected ? 'border-primary bg-primary/5' : 'hover:border-muted-foreground/50'
                        } ${itemCount === 0 ? 'opacity-50' : ''}`}
                        onClick={() => setSelectedProgramId(program.id)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setSelectedProgramId(program.id);
                          }
                        }}
                      >
                        <div className="flex items-start justify-between">
                          <div>
                            <p className="font-medium">{program.name}</p>
                            <p className="text-xs text-muted-foreground">
                              {program.code} · {itemCount} {itemCount === 1 ? 'item' : 'items'} available
                            </p>
                          </div>
                          {isSelected && <Check className="h-5 w-5 text-primary" />}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {selectedProgram && (programItemCounts[selectedProgram.code] || 0) === 0 && (
                <div className="rounded-md border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-amber-700 dark:text-amber-400">
                  This program has no catalog items, so uploaded rows can&apos;t be matched to it.
                  Add items to the program first, or pick a different one.
                </div>
              )}
            </div>
          </div>

          <div className="flex justify-between gap-3 border-t bg-background px-8 py-6">
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <div className="flex gap-3">
              <Button
                variant="outline"
                disabled={!selectedProgramId}
                onClick={() => setStep('items')}
              >
                Select items manually
              </Button>
              <Button
                disabled={!selectedProgramId}
                onClick={() => {
                  // Warm the OCR WASM worker so the first image isn't a stall.
                  preloadOCRWorker();
                  setStep('upload');
                }}
              >
                <FileUp className="mr-2 h-4 w-4" />
                Upload requisition sheet
              </Button>
            </div>
          </div>
        </>
      )}

      {step === 'upload' && (
        <>
          <div className="flex-1 overflow-y-auto px-8 py-6">
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <p className="text-sm text-muted-foreground">
                  Upload the requisition for <strong>{selectedProgram?.name}</strong>. Multiple files,
                  multi-sheet workbooks and multi-page PDFs are all supported.
                </p>
                <CSVTemplateButton />
              </div>

              <DocumentDropzone
                onFiles={(files) => {
                  void importer.addFiles(files).then(() => setStep('sources'));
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

          <div className="flex justify-between border-t bg-background px-8 py-6">
            <Button variant="outline" onClick={() => setStep('programs')}>
              Back to Program
            </Button>
            <div className="flex gap-3">
              <Button variant="ghost" onClick={() => setStep('items')}>
                Skip — pick items manually
              </Button>
              <Button disabled={importer.stats.docCount === 0} onClick={() => setStep('sources')}>
                Continue
              </Button>
            </div>
          </div>
        </>
      )}

      {step === 'sources' && (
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
                  onExtractWithAi={(docId, sectionId) => void handleExtractWithAi(docId, sectionId)}
                  aiEnabled={isRequisitionExtractEnabled}
                  busy={importer.isProcessing || aiBusy}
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
              Back to Upload
            </Button>
            <div className="flex gap-3">
              <Button variant="ghost" onClick={onClose}>
                Cancel
              </Button>
              <Button disabled={!importer.canContinue} onClick={() => setStep('match')}>
                Match to catalog ({importer.stats.rowCount} rows)
              </Button>
            </div>
          </div>
        </>
      )}

      {step === 'match' && (
        <>
          <div className="flex-1 overflow-y-auto px-8 py-6">
            <CatalogMatchTable
              rows={importer.rows}
              catalog={programItems}
              catalogTotal={catalogTotal}
              allowFreeText={allowFreeText}
              onAllowFreeTextChange={setAllowFreeText}
              onConfirm={(uid) => setDecision(uid, { decision: 'confirmed' })}
              onOverride={(uid, item) => setDecision(uid, { decision: 'overridden', itemId: item.id })}
              onSkip={(uid) => setDecision(uid, { decision: 'skipped' })}
              onReset={clearDecision}
              onQuantityChange={(uid, quantity) => {
                const existing = decisionsRef.current.get(uid);
                setDecision(uid, { decision: existing?.decision ?? 'confirmed', quantity });
              }}
              onAcceptAllAbove={handleAcceptAllAbove}
              onSkipAllUnmatched={handleSkipAllUnmatched}
              onSwitchProgram={handleSwitchProgram}
              onAddToCatalog={(row) => setAddingToCatalog(row)}
            />
          </div>

          <div className="flex justify-between border-t bg-background px-8 py-6">
            <Button variant="outline" onClick={() => setStep('sources')}>
              Back to Sources
            </Button>
            <div className="flex gap-3">
              <Button variant="ghost" onClick={onClose}>
                Cancel
              </Button>
              <Button disabled={undecidedCount > 0} onClick={applyImportToSelection}>
                {undecidedCount > 0
                  ? `${undecidedCount} row${undecidedCount === 1 ? '' : 's'} need a decision`
                  : 'Continue to review'}
              </Button>
            </div>
          </div>
        </>
      )}

      {step === 'items' && (
        <>
          <div className="flex-1 overflow-y-auto px-8 py-6">
            <div className="space-y-6">
              <div className="flex items-center gap-4">
                <div className="flex items-center gap-2">
                  <Layers className="h-5 w-5 text-muted-foreground" />
                  <span className="text-sm text-muted-foreground">
                    {selectedProgram?.name ?? 'No program'}
                  </span>
                </div>
                <div className="relative flex-1">
                  <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    placeholder="Search items..."
                    value={itemSearch}
                    onChange={(e) => setItemSearch(e.target.value)}
                    className="pl-9"
                  />
                </div>
              </div>

              {importSummary && (
                <div className="flex flex-wrap items-center gap-3 rounded-md border bg-muted/40 px-3 py-2 text-xs">
                  <span>
                    <strong>{prefilledCount}</strong> item{prefilledCount === 1 ? '' : 's'} prefilled
                    from {importSummary.files.length} file{importSummary.files.length === 1 ? '' : 's'}
                    {importSummary.skipped.length > 0 && (
                      <> · {importSummary.skipped.length} row(s) skipped</>
                    )}
                  </span>
                  <label className="flex items-center gap-1.5">
                    <Checkbox
                      checked={onlyPrefilled}
                      onCheckedChange={(checked) => setOnlyPrefilled(checked === true)}
                    />
                    Only show prefilled
                  </label>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="ml-auto h-7 text-xs"
                    onClick={() => setStep('match')}
                  >
                    Back to matches
                  </Button>
                </div>
              )}

              {(facilitiesError || warehousesError) && (
                <div className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">
                  {facilitiesError && <div>Failed to load facilities: {facilitiesError.message}</div>}
                  {warehousesError && <div>Failed to load warehouses: {warehousesError.message}</div>}
                </div>
              )}

              <div className="max-h-[320px] overflow-y-auto rounded-md border">
                <Table>
                  <TableHeader className="sticky top-0 z-10 bg-background">
                    <TableRow>
                      <TableHead className="w-12" />
                      <TableHead>Item</TableHead>
                      <TableHead>Program</TableHead>
                      <TableHead>Unit</TableHead>
                      <TableHead className="text-right">Quantity</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {availableItems.length === 0 && freeTextItems.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={5} className="py-8 text-center text-muted-foreground">
                          {itemsLoading ? 'Loading items...' : 'No items found for this program.'}
                        </TableCell>
                      </TableRow>
                    ) : (
                      <>
                        {availableItems.map((item) => {
                          const selected = selectedItems.find((i) => i.id === item.id);
                          const isSelected = Boolean(selected);
                          return (
                            <TableRow
                              key={item.id}
                              className={isSelected ? 'bg-primary/5' : 'cursor-pointer hover:bg-muted/50'}
                              onClick={() => !isSelected && toggleItem(item)}
                            >
                              <TableCell>
                                <Checkbox
                                  checked={isSelected}
                                  onCheckedChange={() => toggleItem(item)}
                                  onClick={(e) => e.stopPropagation()}
                                />
                              </TableCell>
                              <TableCell className="font-medium">
                                <div className="flex items-center gap-2">
                                  {item.item_name}
                                  {selected?.source === 'import' && (
                                    <Badge
                                      variant="secondary"
                                      className="text-[10px] font-normal"
                                      title={
                                        selected.rawName
                                          ? `From document: ${selected.rawName}${
                                              selected.matchScore
                                                ? ` (${Math.round(selected.matchScore * 100)}%)`
                                                : ''
                                            }`
                                          : undefined
                                      }
                                    >
                                      {(selected.sourceLabels ?? []).join('+') || 'imported'}
                                    </Badge>
                                  )}
                                </div>
                              </TableCell>
                              <TableCell>
                                <Badge variant="outline">{item.program}</Badge>
                              </TableCell>
                              <TableCell>{item.unit_pack || '—'}</TableCell>
                              <TableCell>
                                {isSelected ? (
                                  <div className="flex items-center justify-end gap-1">
                                    <Input
                                      type="number"
                                      min={1}
                                      value={selected?.quantity ?? 1}
                                      onChange={(e) =>
                                        updateItemQuantity(item.id, parseInt(e.target.value, 10) || 1)
                                      }
                                      className="h-8 w-20 text-right"
                                      onClick={(e) => e.stopPropagation()}
                                    />
                                    {selected?.importedQuantity !== undefined &&
                                      selected.importedQuantity !== selected.quantity && (
                                        <Button
                                          size="icon"
                                          variant="ghost"
                                          className="h-7 w-7"
                                          title={`Reset to imported quantity (${selected.importedQuantity})`}
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            resetItemQuantity(item.id);
                                          }}
                                        >
                                          <Undo2 className="h-3.5 w-3.5" />
                                        </Button>
                                      )}
                                  </div>
                                ) : (
                                  <span className="text-muted-foreground">—</span>
                                )}
                              </TableCell>
                            </TableRow>
                          );
                        })}

                        {freeTextItems.map((item) => (
                          <TableRow key={item.id} className="bg-amber-500/5">
                            <TableCell>
                              <Checkbox
                                checked
                                onCheckedChange={() =>
                                  setSelectedItems((prev) => prev.filter((i) => i.id !== item.id))
                                }
                              />
                            </TableCell>
                            <TableCell className="font-medium">
                              <div className="flex items-center gap-2">
                                {item.name}
                                <Badge variant="outline" className="text-[10px] font-normal">
                                  free text
                                </Badge>
                              </div>
                            </TableCell>
                            <TableCell>
                              <Badge variant="outline">—</Badge>
                            </TableCell>
                            <TableCell>{item.unit}</TableCell>
                            <TableCell>
                              <Input
                                type="number"
                                min={1}
                                value={item.quantity}
                                onChange={(e) =>
                                  updateItemQuantity(item.id, parseInt(e.target.value, 10) || 1)
                                }
                                className="h-8 w-20 text-right"
                              />
                            </TableCell>
                          </TableRow>
                        ))}
                      </>
                    )}
                  </TableBody>
                </Table>
              </div>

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
                        {facilities.length === 0 ? (
                          <div className="px-2 py-6 text-center text-sm text-muted-foreground">
                            No facilities available
                          </div>
                        ) : (
                          facilities.map((f) => (
                            <SelectItem key={f.id} value={f.id}>
                              {f.name}
                            </SelectItem>
                          ))
                        )}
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
                        {warehouses.length === 0 ? (
                          <div className="px-2 py-6 text-center text-sm text-muted-foreground">
                            No warehouses available
                          </div>
                        ) : (
                          warehouses.map((w) => (
                            <SelectItem key={w.id} value={w.id}>
                              {w.name}
                            </SelectItem>
                          ))
                        )}
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <Label>Requisition Date (auto)</Label>
                    <Input type="date" value={requisitionDate} disabled className="bg-muted" />
                  </div>
                  <div className="space-y-2">
                    <Label>Required By Date (optional)</Label>
                    <Input
                      type="date"
                      value={requiredByDate}
                      onChange={(e) => setRequiredByDate(e.target.value)}
                    />
                    <p className="text-xs text-muted-foreground">
                      Delivery scheduling happens in /scheduler
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div className="flex justify-between border-t bg-background px-8 py-6">
            <Button
              variant="outline"
              onClick={() => setStep(importSummary ? 'match' : 'programs')}
            >
              {importSummary ? 'Back to Matches' : 'Back to Program'}
            </Button>
            <div className="flex gap-3">
              <Button variant="ghost" onClick={onClose}>
                Cancel
              </Button>
              <Button onClick={handleCreateClick} disabled={!canSubmit}>
                {createRequisition.isPending ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    Creating...
                  </>
                ) : (
                  `Create Requisition (${selectedItems.length} items)`
                )}
              </Button>
            </div>
          </div>
        </>
      )}

      <BatchSizeWarning
        open={showBatchWarning}
        onOpenChange={setShowBatchWarning}
        itemCount={selectedItems.length}
        onConfirm={() => {
          setShowBatchWarning(false);
          submit();
        }}
      />

      {/*
        A document line for a product the catalog does not have yet. Seeded from
        the row so the operator is not retyping what the document already said,
        and on success the row is overridden onto the new item — useCreateItem
        invalidates ['items'], so it is immediately matchable everywhere else too.
      */}
      {addingToCatalog && (
        <ItemFormDialog
          open
          onOpenChange={(open) => {
            if (!open) setAddingToCatalog(null);
          }}
          prefill={{
            item_name: addingToCatalog.item_name,
            unit_pack: addingToCatalog.unit,
            unit_price: addingToCatalog.unit_price,
          }}
          onCreated={(item) => {
            setDecision(addingToCatalog.uid, { decision: 'overridden', itemId: item.id });
            setAddingToCatalog(null);
          }}
        />
      )}
    </>
  );
}
