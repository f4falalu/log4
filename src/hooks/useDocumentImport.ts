/**
 * The document-import state machine, extracted once.
 *
 * Before this hook, the requisition upload form and the invoice upload form each
 * carried their own ~1000-line copy of the same logic: a synchronous ref mirror
 * of page state, an edits map keyed by row uid, a removed-uid set, and a rebuild
 * routine that replays both on top of freshly parsed rows. Adding a third
 * consumer (the program-based flow) would have meant a third copy, so the
 * machinery lives here, generic over the row type, and the forms are UI only.
 *
 * Generic contract: the caller supplies `buildRows` (section -> rows) and
 * `applyEdit` (row + edit -> row). Domain meaning stays in the caller;
 * orchestration, progress, cancellation and edit persistence stay here.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  EXTRACT_LIMITS,
  classifyFile,
  extractSection,
  finishGrid,
  inspectDocument,
  isSupportedFile,
  rejectionReason,
  releaseDocxCache,
  type CancelSignal,
  type ColumnMapping,
  type DocFormat,
  type ImportDoc,
  type ImportSection,
  type SectionPatch,
} from '@/lib/doc-extract';
import { releaseWorkbookCache } from '@/lib/multi-source-parser';

export interface DocumentImportConfig<TRow extends { uid: string }> {
  /** Header synonyms used for header-row detection. */
  headerSynonyms: ReadonlySet<string>;
  /** Auto-detect a mapping for a freshly extracted section. */
  autoDetectMapping: (headers: string[]) => ColumnMapping;
  /** True when a section has every mapping it needs to produce rows. */
  isMappingComplete: (mapping: ColumnMapping) => boolean;
  /** Build rows for one ready, selected section. Must be pure. */
  buildRows: (section: ImportSection, sectionIndex: number) => TRow[];
  /** Re-apply a stored edit on top of a freshly built row. */
  applyEdit: (row: TRow, edit: Partial<TRow>) => TRow;
  /** Whole-list pass — where catalog matching and dedupe hook in. */
  postProcess?: (rows: TRow[]) => TRow[];
  allowedFormats?: readonly DocFormat[];
  maxDocs?: number;
}

export interface ImportStats {
  docCount: number;
  sectionCount: number;
  selectedCount: number;
  readyCount: number;
  emptyCount: number;
  errorCount: number;
  rowCount: number;
}

export interface UseDocumentImport<TRow> {
  docs: ImportDoc[];
  /** Flattened, in document order then section ordinal. */
  sections: ImportSection[];
  activeSectionId: string | null;
  rows: TRow[];
  isProcessing: boolean;
  error: string | null;
  stats: ImportStats;
  /** Selected sheet-like sections that still need a mapping. */
  unmappedSections: ImportSection[];
  canContinue: boolean;

  addFiles: (files: File[]) => Promise<void>;
  setActiveSectionId: (id: string | null) => void;
  toggleSectionSelected: (id: string, selected?: boolean) => void;
  selectAllInDoc: (docId: string, selected: boolean) => void;
  removeDoc: (id: string) => void;
  setSectionMapping: (id: string, mapping: ColumnMapping) => void;
  copyMappingToAll: (fromSectionId: string) => void;
  setHeaderRow: (id: string, rowIndex: number) => void;
  retrySection: (id: string, via?: 'ocr') => Promise<void>;
  applyAiSection: (docId: string, patch: Partial<ImportSection> & { label: string }) => void;
  editRow: (uid: string, edit: Partial<TRow>) => void;
  removeRow: (uid: string) => void;
  restoreRow: (uid: string) => void;
  /**
   * Re-run buildRows + edits + postProcess. Call this when something the
   * postProcess pass depends on changes outside the hook — e.g. the catalog
   * finished loading, or the user made a match decision.
   */
  rebuild: () => void;
  clearError: () => void;
  reset: () => void;
  cancel: () => void;
}

export function useDocumentImport<TRow extends { uid: string }>(
  config: DocumentImportConfig<TRow>,
): UseDocumentImport<TRow> {
  const [docs, setDocs] = useState<ImportDoc[]>([]);
  const [rows, setRows] = useState<TRow[]>([]);
  const [activeSectionId, setActiveSectionId] = useState<string | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Synchronous mirror of `docs`. Async extraction loops read this instead of
  // the state variable, which would be a stale closure by the time a later
  // section finishes.
  const docsRef = useRef<ImportDoc[]>([]);
  // User edits, keyed by row uid, replayed on every rebuild so re-mapping a
  // column or adding a file never discards manual corrections.
  const editsRef = useRef<Map<string, Partial<TRow>>>(new Map());
  const removedUidsRef = useRef<Set<string>>(new Set());
  const docSeqRef = useRef(0);
  const cancelRef = useRef<CancelSignal>({ cancelled: false });
  // Latest config, so callbacks don't need it in their dependency arrays.
  const configRef = useRef(config);
  configRef.current = config;

  const commitDocs = useCallback((next: ImportDoc[]) => {
    docsRef.current = next;
    setDocs(next);
  }, []);

  const patchSection = useCallback(
    (sectionId: string, patch: SectionPatch) => {
      const next = docsRef.current.map((doc) => ({
        ...doc,
        sections: doc.sections.map((section) =>
          section.id === sectionId ? { ...section, ...patch } : section,
        ),
      }));
      commitDocs(next);
    },
    [commitDocs],
  );

  // ---- row rebuild ----------------------------------------------------

  const rebuild = useCallback(() => {
    const { buildRows, applyEdit, postProcess } = configRef.current;
    const out: TRow[] = [];

    const ready = docsRef.current
      .flatMap((doc) => doc.sections)
      .filter((section) => section.selected && section.status === 'ready');

    ready.forEach((section, index) => {
      for (const row of buildRows(section, index)) {
        if (removedUidsRef.current.has(row.uid)) continue;
        const edit = editsRef.current.get(row.uid);
        out.push(edit ? applyEdit(row, edit) : row);
      }
    });

    const capped = out.slice(0, EXTRACT_LIMITS.maxRowsTotal);
    setRows(postProcess ? postProcess(capped) : capped);
  }, []);

  // ---- extraction ----------------------------------------------------

  /**
   * Extract sections one at a time.
   *
   * Sequential on purpose: per-section progress stays legible, and the OCR path
   * shares a single Tesseract worker that would otherwise be contended.
   */
  const runExtraction = useCallback(
    async (sectionIds: string[], via?: 'ocr') => {
      const { headerSynonyms, autoDetectMapping } = configRef.current;
      setIsProcessing(true);

      try {
        for (const sectionId of sectionIds) {
          if (cancelRef.current.cancelled) break;

          const doc = docsRef.current.find((d) => d.sections.some((s) => s.id === sectionId));
          const section = doc?.sections.find((s) => s.id === sectionId);
          if (!doc || !section) continue;

          const patch = await extractSection(
            doc,
            section,
            headerSynonyms,
            (p) => patchSection(sectionId, p),
            cancelRef.current,
            via,
          );

          if (patch.status === 'ready' && patch.headers) {
            // Inherit a mapping from any already-ready section with identical
            // headers — multi-sheet workbooks and multi-page PDFs repeat their
            // layout, so mapping the first one should map them all.
            const twin = docsRef.current
              .flatMap((d) => d.sections)
              .find(
                (s) =>
                  s.id !== sectionId &&
                  s.status === 'ready' &&
                  s.headers.length === patch.headers!.length &&
                  s.headers.every((h, i) => h === patch.headers![i]) &&
                  Object.keys(s.mapping).length > 0,
              );

            patch.mapping = twin ? { ...twin.mapping } : autoDetectMapping(patch.headers);
            patch.mappingInherited = Boolean(twin);
          }

          // A section that yielded nothing shouldn't silently contribute; it is
          // deselected but stays visible with its retry actions.
          if (patch.status === 'empty') patch.selected = false;

          patchSection(sectionId, patch);
        }
      } finally {
        setIsProcessing(false);
        rebuild();

        // Release cached workbooks/HTML once a document has no pending work.
        for (const doc of docsRef.current) {
          const busy = doc.sections.some((s) => s.status === 'pending' || s.status === 'extracting');
          if (busy) continue;
          if (doc.format === 'xlsx' || doc.format === 'csv') releaseWorkbookCache(doc.file);
          if (doc.format === 'docx') releaseDocxCache(doc.file);
        }
      }
    },
    [patchSection, rebuild],
  );

  // ---- files ---------------------------------------------------------

  const addFiles = useCallback(
    async (files: File[]) => {
      setError(null);
      cancelRef.current = { cancelled: false };

      const { allowedFormats, maxDocs = EXTRACT_LIMITS.maxDocs } = configRef.current;

      const accepted: File[] = [];
      const rejected: string[] = [];

      for (const file of files) {
        const format = classifyFile(file);
        if (!isSupportedFile(file) || !format) {
          rejected.push(rejectionReason(file));
          continue;
        }
        if (allowedFormats && !allowedFormats.includes(format)) {
          rejected.push(`"${file.name}": ${format.toUpperCase()} files aren't accepted here.`);
          continue;
        }
        accepted.push(file);
      }

      if (docsRef.current.length + accepted.length > maxDocs) {
        rejected.push(`At most ${maxDocs} files can be imported at once.`);
        accepted.length = Math.max(0, maxDocs - docsRef.current.length);
      }

      if (rejected.length > 0) setError(rejected.join('\n'));
      if (accepted.length === 0) return;

      setIsProcessing(true);
      const inspected: ImportDoc[] = [];
      try {
        for (const file of accepted) {
          docSeqRef.current += 1;
          inspected.push(await inspectDocument(file, `d${docSeqRef.current}`));
        }
      } finally {
        setIsProcessing(false);
      }

      const next = [...docsRef.current, ...inspected];
      commitDocs(next);

      const failed = inspected.filter((d) => d.status === 'error');
      if (failed.length > 0) {
        setError(
          [rejected.join('\n'), ...failed.map((d) => d.error ?? `Could not read "${d.file.name}".`)]
            .filter(Boolean)
            .join('\n'),
        );
      }

      const toExtract = inspected
        .flatMap((doc) => doc.sections)
        .filter((section) => section.selected)
        .map((section) => section.id);

      if (!activeSectionId) {
        const first = inspected.flatMap((d) => d.sections)[0];
        if (first) setActiveSectionId(first.id);
      }

      if (toExtract.length > 0) await runExtraction(toExtract);
    },
    [activeSectionId, commitDocs, runExtraction],
  );

  const removeDoc = useCallback(
    (docId: string) => {
      const doc = docsRef.current.find((d) => d.id === docId);
      if (doc) {
        for (const section of doc.sections) {
          if (section.previewUrl) URL.revokeObjectURL(section.previewUrl);
          // Drop persisted edits for rows that no longer exist.
          for (const uid of [...editsRef.current.keys()]) {
            if (uid.startsWith(`${section.id}:`)) editsRef.current.delete(uid);
          }
          for (const uid of [...removedUidsRef.current]) {
            if (uid.startsWith(`${section.id}:`)) removedUidsRef.current.delete(uid);
          }
        }
        if (doc.format === 'xlsx' || doc.format === 'csv') releaseWorkbookCache(doc.file);
        if (doc.format === 'docx') releaseDocxCache(doc.file);
      }

      const next = docsRef.current.filter((d) => d.id !== docId);
      commitDocs(next);
      if (activeSectionId && !next.some((d) => d.sections.some((s) => s.id === activeSectionId))) {
        setActiveSectionId(next.flatMap((d) => d.sections)[0]?.id ?? null);
      }
      rebuild();
    },
    [activeSectionId, commitDocs, rebuild],
  );

  // ---- section controls ----------------------------------------------

  const toggleSectionSelected = useCallback(
    (sectionId: string, selected?: boolean) => {
      const section = docsRef.current.flatMap((d) => d.sections).find((s) => s.id === sectionId);
      if (!section) return;
      const nextSelected = selected ?? !section.selected;
      patchSection(sectionId, { selected: nextSelected });

      // Selecting a never-extracted section extracts it now.
      if (nextSelected && section.status === 'pending') {
        void runExtraction([sectionId]);
      } else {
        rebuild();
      }
    },
    [patchSection, rebuild, runExtraction],
  );

  const selectAllInDoc = useCallback(
    (docId: string, selected: boolean) => {
      const doc = docsRef.current.find((d) => d.id === docId);
      if (!doc) return;

      const next = docsRef.current.map((d) =>
        d.id === docId
          ? { ...d, sections: d.sections.map((s) => ({ ...s, selected })) }
          : d,
      );
      commitDocs(next);

      if (selected) {
        const pending = doc.sections.filter((s) => s.status === 'pending').map((s) => s.id);
        if (pending.length > 0) {
          void runExtraction(pending);
          return;
        }
      }
      rebuild();
    },
    [commitDocs, rebuild, runExtraction],
  );

  const setSectionMapping = useCallback(
    (sectionId: string, mapping: ColumnMapping) => {
      patchSection(sectionId, { mapping, mappingInherited: false });
      rebuild();
    },
    [patchSection, rebuild],
  );

  const copyMappingToAll = useCallback(
    (fromSectionId: string) => {
      const source = docsRef.current.flatMap((d) => d.sections).find((s) => s.id === fromSectionId);
      if (!source) return;

      const next = docsRef.current.map((doc) => ({
        ...doc,
        sections: doc.sections.map((section) =>
          section.id !== fromSectionId && section.kind !== 'image' && section.kind !== 'ai'
            ? { ...section, mapping: { ...source.mapping }, mappingInherited: true }
            : section,
        ),
      }));
      commitDocs(next);
      rebuild();
    },
    [commitDocs, rebuild],
  );

  /** Re-derive headers and rows against a different header row. */
  const setHeaderRow = useCallback(
    (sectionId: string, rowIndex: number) => {
      const section = docsRef.current.flatMap((d) => d.sections).find((s) => s.id === sectionId);
      if (!section?.grid) return;

      // Re-deriving from the cached grid, so no re-parse is needed. The mapping
      // is re-detected because the column headings have changed underneath it.
      const patch = finishGrid(section.grid, configRef.current.headerSynonyms, rowIndex);
      patchSection(sectionId, {
        ...patch,
        headerRowOverride: rowIndex,
        mapping: configRef.current.autoDetectMapping(patch.headers ?? []),
        mappingInherited: false,
      });
      rebuild();
    },
    [patchSection, rebuild],
  );

  const retrySection = useCallback(
    async (sectionId: string, via?: 'ocr') => {
      patchSection(sectionId, { selected: true, error: undefined });
      await runExtraction([sectionId], via);
    },
    [patchSection, runExtraction],
  );

  /** Attach an AI-extracted section to a document. */
  const applyAiSection = useCallback(
    (docId: string, patch: Partial<ImportSection> & { label: string }) => {
      const doc = docsRef.current.find((d) => d.id === docId);
      if (!doc) return;

      const ordinal = doc.sections.length;
      const section: ImportSection = {
        id: `${docId}:ai${ordinal}`,
        docId,
        kind: 'ai',
        label: patch.label,
        ordinal,
        selected: true,
        status: patch.aiRows?.length ? 'ready' : 'empty',
        progress: 100,
        headers: [],
        dataRows: [],
        mapping: {},
        ...patch,
      };

      commitDocs(
        docsRef.current.map((d) =>
          d.id === docId ? { ...d, sections: [...d.sections, section] } : d,
        ),
      );
      rebuild();
    },
    [commitDocs, rebuild],
  );

  // ---- row controls ---------------------------------------------------

  const editRow = useCallback(
    (uid: string, edit: Partial<TRow>) => {
      const existing = editsRef.current.get(uid) ?? {};
      editsRef.current.set(uid, { ...existing, ...edit });
      rebuild();
    },
    [rebuild],
  );

  const removeRow = useCallback(
    (uid: string) => {
      removedUidsRef.current.add(uid);
      rebuild();
    },
    [rebuild],
  );

  const restoreRow = useCallback(
    (uid: string) => {
      removedUidsRef.current.delete(uid);
      rebuild();
    },
    [rebuild],
  );

  const cancel = useCallback(() => {
    cancelRef.current.cancelled = true;
    setIsProcessing(false);
  }, []);

  const reset = useCallback(() => {
    cancelRef.current.cancelled = true;
    for (const doc of docsRef.current) {
      for (const section of doc.sections) {
        if (section.previewUrl) URL.revokeObjectURL(section.previewUrl);
      }
      if (doc.format === 'xlsx' || doc.format === 'csv') releaseWorkbookCache(doc.file);
      if (doc.format === 'docx') releaseDocxCache(doc.file);
    }
    editsRef.current.clear();
    removedUidsRef.current.clear();
    commitDocs([]);
    setRows([]);
    setActiveSectionId(null);
    setError(null);
    setIsProcessing(false);
    cancelRef.current = { cancelled: false };
  }, [commitDocs]);

  // Revoke object URLs on unmount — image previews would otherwise leak.
  useEffect(
    () => () => {
      cancelRef.current.cancelled = true;
      for (const doc of docsRef.current) {
        for (const section of doc.sections) {
          if (section.previewUrl) URL.revokeObjectURL(section.previewUrl);
        }
      }
    },
    [],
  );

  // ---- derived --------------------------------------------------------

  const sections = useMemo(() => docs.flatMap((doc) => doc.sections), [docs]);

  const unmappedSections = useMemo(
    () =>
      sections.filter(
        (section) =>
          section.selected &&
          section.status === 'ready' &&
          section.kind !== 'ai' &&
          !config.isMappingComplete(section.mapping),
      ),
    // config.isMappingComplete is stable in practice (module-level function).
    [sections, config],
  );

  const stats = useMemo<ImportStats>(
    () => ({
      docCount: docs.length,
      sectionCount: sections.length,
      selectedCount: sections.filter((s) => s.selected).length,
      readyCount: sections.filter((s) => s.status === 'ready').length,
      emptyCount: sections.filter((s) => s.status === 'empty').length,
      errorCount: sections.filter((s) => s.status === 'error').length,
      rowCount: rows.length,
    }),
    [docs.length, sections, rows.length],
  );

  const canContinue =
    !isProcessing &&
    stats.rowCount > 0 &&
    unmappedSections.length === 0 &&
    sections.some((s) => s.selected && s.status === 'ready');

  return {
    docs,
    sections,
    activeSectionId,
    rows,
    isProcessing,
    error,
    stats,
    unmappedSections,
    canContinue,
    addFiles,
    setActiveSectionId,
    toggleSectionSelected,
    selectAllInDoc,
    removeDoc,
    setSectionMapping,
    copyMappingToAll,
    setHeaderRow,
    retrySection,
    applyAiSection,
    editRow,
    removeRow,
    restoreRow,
    rebuild,
    clearError: () => setError(null),
    reset,
    cancel,
  };
}
