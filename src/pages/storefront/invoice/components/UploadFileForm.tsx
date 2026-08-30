import React, { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Upload, FileText, Check, AlertTriangle, ChevronLeft, ArrowRight, Download, FileSpreadsheet, Trash2, ImageIcon, Pencil, X, Plus, Loader2, Copy } from 'lucide-react';
import { ocrInvoiceImage, parseInvoiceText, preloadOCRWorker } from '@/lib/parseInvoiceImage';
import {
  extractCsvGrid,
  extractImageGridWithText,
  extractXlsxSheetGrid,
  finishGrid,
} from '@/lib/doc-extract';
import {
  assessLegibility,
  illegibleMessage,
  shouldWithhold,
  type LegibilityReport,
} from '@/lib/ocr/legibility';
import { matchVariants } from '@/lib/requisition-import/vocabulary';
import { AiExtractionError, extractImageWithAi } from '@/lib/requisition-import/ai';
import { useAiSettings } from '@/hooks/settings/useAiSettings';
import { toast } from 'sonner';
import { Sparkles } from 'lucide-react';
import {
  ALL_INVOICE_SYNONYMS,
  autoDetectMapping,
  type ColumnMapping,
} from '@/lib/invoice-import';
import { fuzzyMatch, normalizeName } from '@/lib/fuzzy-match';
import { useItems } from '@/hooks/useItems';
import type { Item } from '@/types/items';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Progress } from '@/components/ui/progress';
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
import { useWarehouses } from '@/hooks/useWarehouses';
import { useFacilities } from '@/hooks/useFacilities';
import { useCreateInvoice } from '@/hooks/useInvoices';
import { Switch } from '@/components/ui/switch';
import type { InvoiceFormData } from '@/types/invoice';
import { ITEM_CATEGORIES } from '@/types/items';
import type { ItemCategory } from '@/types/items';
import type { InvoiceDisplayContext } from './PackagingStep';

type UploadStep = 'upload' | 'mapping' | 'preview';

const SHEET_EXTENSIONS = ['csv', 'xlsx', 'xls'];
const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'heic'];

/** A line item before it is attributed to a page. */
interface BaseInvoiceItem {
  row: number;
  description: string;
  quantity: number;
  unit_price: number;
  total_price: number;
  unit_pack?: string;
  serial_number?: string;
  category?: string;
  weight_kg?: number;
  volume_m3?: number;
  batch_number?: string;
  mfg_date?: string;
  expiry_date?: string;
  isValid: boolean;
  errors: string[];
  matchedItem?: Item;
  matchScore?: number;
}

interface ParsedInvoiceItem extends BaseInvoiceItem {
  /** Stable identity across page rebuilds — `${pageId}:${index}`. */
  uid: string;
  pageId: string;
  /** Short page label shown when the invoice spans more than one file. */
  sourceLabel: string;
}

/** One uploaded file = one page of the invoice. */
interface UploadPage {
  id: string;
  file: File;
  kind: 'sheet' | 'image';
  status: 'parsing' | 'ready' | 'error';
  error?: string;
  progress: number;
  statusText?: string;
  // Sheet pages
  headers: string[];
  rawData: string[][];
  mapping: ColumnMapping;
  // Image (OCR) pages
  previewUrl?: string;
  ocrItems?: BaseInvoiceItem[];
  /** Set on a Pass B page, so the UI can show how much to trust the read. */
  legibility?: LegibilityReport;
  /** Mean model confidence, 0..1, when the page was read by AI. */
  aiConfidence?: number;
  invoiceNumber?: string | null;
  refNumber?: string | null;
}

const FIELD_DEFINITIONS = [
  { key: 'description', label: 'Description', required: true },
  { key: 'quantity', label: 'Quantity', required: true },
  { key: 'unit_price', label: 'Unit Price', required: true },
  { key: 'serial_number', label: 'Serial Number', required: false },
  { key: 'category', label: 'Category', required: false },
  { key: 'weight_kg', label: 'Weight (kg)', required: false },
  { key: 'volume_m3', label: 'Volume (m³)', required: false },
  { key: 'batch_number', label: 'Batch Number', required: false },
  { key: 'mfg_date', label: 'Mfg. Date', required: false },
  { key: 'expiry_date', label: 'Expiry Date', required: false },
] as const;

function classifyFile(file: File): 'sheet' | 'image' | null {
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  if (file.type.startsWith('image/') || IMAGE_EXTENSIONS.includes(ext)) return 'image';
  if (SHEET_EXTENSIONS.includes(ext)) return 'sheet';
  return null;
}

function validateRow(row: string[], rowNum: number, mapping: ColumnMapping): BaseInvoiceItem {
  const getValue = (colIdx?: string): string => {
    if (!colIdx) return '';
    const idx = parseInt(colIdx, 10);
    return (idx >= 0 && idx < row.length) ? (row[idx]?.trim() || '') : '';
  };
  const getNum = (colIdx?: string): number | undefined => {
    const val = getValue(colIdx);
    if (!val) return undefined;
    const num = parseFloat(val.replace(/[₦,]/g, ''));
    return isNaN(num) ? undefined : num;
  };

  const description = getValue(mapping.description);
  const quantity = getNum(mapping.quantity) ?? 0;
  const unit_price = getNum(mapping.unit_price) ?? 0;
  const errors: string[] = [];

  if (!description) errors.push('Missing description');
  if (quantity <= 0) errors.push('Invalid quantity');
  if (unit_price < 0) errors.push('Invalid price');

  return {
    row: rowNum,
    description,
    quantity,
    unit_price,
    total_price: quantity * unit_price,
    serial_number: getValue(mapping.serial_number) || undefined,
    category: (() => {
      const raw = getValue(mapping.category);
      if (!raw) return undefined;
      const matched = ITEM_CATEGORIES.find(c => c.toLowerCase() === raw.toLowerCase());
      return matched || raw;
    })(),
    weight_kg: getNum(mapping.weight_kg),
    volume_m3: getNum(mapping.volume_m3),
    batch_number: getValue(mapping.batch_number) || undefined,
    mfg_date: getValue(mapping.mfg_date) || undefined,
    expiry_date: getValue(mapping.expiry_date) || undefined,
    isValid: errors.length === 0,
    errors,
  };
}

/** Re-apply a user edit on top of a freshly-built item and re-validate. */
function withEdit(item: ParsedInvoiceItem, edit: Partial<BaseInvoiceItem>): ParsedInvoiceItem {
  const merged = { ...item, ...edit };
  const qty = Number(merged.quantity) || 0;
  const price = Number(merged.unit_price) || 0;
  const errors: string[] = [];
  if (!merged.description) errors.push('Missing description');
  if (qty <= 0) errors.push('Invalid quantity');
  return {
    ...merged,
    quantity: qty,
    unit_price: price,
    total_price: qty * price,
    isValid: errors.length === 0,
    errors,
  };
}

/**
 * Whether a page's rows come from a column mapping rather than from a
 * layout-specific scrape.
 *
 * This is deliberately about `rawData`, not about `kind`. An image page takes
 * the mapped route whenever parseInvoiceText did not recognise its layout, so
 * keying on `kind === 'sheet'` would leave those pages permanently unmapped and
 * their rows out of the invoice.
 */
function isMappable(page: UploadPage): boolean {
  return page.ocrItems === undefined && page.rawData.length > 0;
}

/**
 * Fields that must be mapped before a page's rows can be used.
 *
 * A photographed page gets a shorter list: delivery notes and requisition lists
 * routinely carry no prices at all, and blocking the whole import on a price
 * column that does not exist on the paper is worse than importing at zero and
 * letting the operator fill prices in on the preview step.
 */
function requiredFields(page: UploadPage): (keyof ColumnMapping)[] {
  const keys = FIELD_DEFINITIONS.filter(f => f.required).map(f => f.key as keyof ColumnMapping);
  return page.kind === 'image' ? keys.filter(k => k !== 'unit_price') : keys;
}

/** Confidence at which a catalog hit counts as "this row found its item". */
const CATALOG_HIT_THRESHOLD = 0.62;

/**
 * Share of reconstructed rows that resolve to a catalog item.
 *
 * Every cell of a row is tried, and each cell contributes its vocabulary
 * variants ("Tabs pcm" -> "paracetamol tablet"), because at this point we do not
 * yet know which column holds the description — the mapping has not been chosen.
 * A single confident hit anywhere in the row is enough to call it recovered.
 *
 * Returns null when there is no catalog to match against, which the caller
 * distinguishes from "a catalog was tried and found nothing".
 */
function catalogMatchRatio(rows: string[][], catalog: Item[]): number | null {
  if (catalog.length === 0 || rows.length === 0) return null;

  const hits = rows.filter((row) =>
    row.some((cell) => {
      const text = (cell ?? '').trim();
      if (text.length < 3) return false;
      return matchVariants(text).some((variant) => {
        const result = fuzzyMatch(normalizeName(variant), catalog, CATALOG_HIT_THRESHOLD, (item) =>
          normalizeName(item.item_name),
        );
        return result !== null;
      });
    }),
  ).length;

  return hits / rows.length;
}

function isPageUnmapped(page: UploadPage): boolean {
  return isMappable(page) && requiredFields(page).some(key => page.mapping[key] === undefined);
}

function buildPageItems(page: UploadPage, pageIndex: number): ParsedInvoiceItem[] {
  const sourceLabel = `P${pageIndex + 1}`;
  const base: BaseInvoiceItem[] = page.ocrItems
    ?? page.rawData.map((row, i) => validateRow(row, i + 2, page.mapping));

  return base.map((item, i) => ({
    ...item,
    uid: `${page.id}:${i}`,
    pageId: page.id,
    sourceLabel,
  }));
}

function pageItemCount(page: UploadPage): number {
  return page.ocrItems?.length ?? page.rawData.length;
}

interface UploadFileFormProps {
  onClose: () => void;
  onSubmitData?: (formData: InvoiceFormData, packagingRequired: boolean, context: InvoiceDisplayContext) => void;
  onPackagingRequiredChange?: (enabled: boolean) => void;
}

export function UploadFileForm({ onClose, onSubmitData, onPackagingRequiredChange }: UploadFileFormProps) {
  const [step, setStep] = useState<UploadStep>('upload');
  const [pages, setPages] = useState<UploadPage[]>([]);
  const [activePageId, setActivePageId] = useState<string | null>(null);
  const [parsedItems, setParsedItems] = useState<ParsedInvoiceItem[]>([]);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);
  const [warehouseId, setWarehouseId] = useState('');
  const [facilityId, setFacilityId] = useState('');
  const [packagingRequired, setPackagingRequired] = useState(false);
  const [editingUid, setEditingUid] = useState<string | null>(null);
  const [editValues, setEditValues] = useState<Partial<BaseInvoiceItem>>({});
  const [aiBusyPageId, setAiBusyPageId] = useState<string | null>(null);

  // Pages are mutated from async parse loops — keep a synchronous mirror so those
  // loops always read the freshest list without stale-closure surprises.
  const pagesRef = useRef<UploadPage[]>([]);
  const objectUrlsRef = useRef<string[]>([]);
  const pageSeqRef = useRef(0);
  // User edits / deletions survive re-mapping and page additions.
  const editsRef = useRef<Record<string, Partial<BaseInvoiceItem>>>({});
  const removedUidsRef = useRef<Set<string>>(new Set());
  const catalogItemsRef = useRef<Item[]>([]);

  const queryClient = useQueryClient();

  // Invalidate queries on mount to ensure fresh data
  useEffect(() => {
    queryClient.invalidateQueries({ queryKey: ['facilities'] });
    queryClient.invalidateQueries({ queryKey: ['warehouses'] });
  }, [queryClient]);

  const { data: warehousesData } = useWarehouses();
  const { data: facilitiesData } = useFacilities();
  const { data: itemsData } = useItems();
  const createInvoice = useCreateInvoice();
  const { isRequisitionExtractEnabled } = useAiSettings();

  // Keep catalog ref current so OCR callback always has the latest items list.
  useEffect(() => {
    catalogItemsRef.current = itemsData?.items ?? [];
  }, [itemsData]);

  // Warm up the Tesseract worker in the background as soon as this form mounts.
  useEffect(() => { preloadOCRWorker(); }, []);

  useEffect(() => () => {
    objectUrlsRef.current.forEach(url => URL.revokeObjectURL(url));
    objectUrlsRef.current = [];
  }, []);

  const warehouses = warehousesData?.warehouses || [];
  const facilities = facilitiesData?.facilities || [];

  const commitPages = useCallback((updater: (prev: UploadPage[]) => UploadPage[]) => {
    pagesRef.current = updater(pagesRef.current);
    setPages(pagesRef.current);
  }, []);

  const updatePage = useCallback((id: string, patch: Partial<UploadPage>) => {
    commitPages(prev => prev.map(p => (p.id === id ? { ...p, ...patch } : p)));
  }, [commitPages]);

  /** Rebuild the item list from every ready page, re-applying edits and deletions. */
  const rebuildItems = useCallback(() => {
    const items: ParsedInvoiceItem[] = [];
    pagesRef.current.forEach((page, index) => {
      if (page.status !== 'ready') return;
      for (const item of buildPageItems(page, index)) {
        if (removedUidsRef.current.has(item.uid)) continue;
        const edit = editsRef.current[item.uid];
        items.push(edit ? withEdit(item, edit) : item);
      }
    });
    setParsedItems(items);
  }, []);

  const processSheetPage = async (page: UploadPage) => {
    try {
      updatePage(page.id, { progress: 20, statusText: 'Reading file…' });
      const ext = page.file.name.split('.').pop()?.toLowerCase();
      // doc-extract owns the readers so a `.xls` upload gets the container
      // sniffing (HTML-table exports, renamed .xlsx, delimited text) rather than
      // exceljs failing on a file it was never given a chance to identify.
      const grid = ext === 'csv'
        ? await extractCsvGrid(page.file)
        : await extractXlsxSheetGrid(page.file, 0);
      const data = grid.cells;

      if (data.length < 2) {
        throw new Error('File must have a header row and at least one data row');
      }

      const fileHeaders = data[0].map((h, i) => h?.trim() || `Column ${String.fromCharCode(65 + i)}`);
      const fileData = data.slice(1).filter(row => row.some(cell => cell?.trim()));

      // Reuse the mapping already chosen on an earlier sheet page with identical
      // headers — multi-page invoices are almost always exported the same way.
      const twin = pagesRef.current.find(p =>
        p.id !== page.id &&
        p.kind === 'sheet' &&
        p.status === 'ready' &&
        p.headers.length === fileHeaders.length &&
        p.headers.every((h, i) => h === fileHeaders[i]),
      );

      updatePage(page.id, {
        status: 'ready',
        progress: 100,
        statusText: undefined,
        headers: fileHeaders,
        rawData: fileData,
        mapping: twin ? { ...twin.mapping } : autoDetectMapping(fileHeaders),
      });
    } catch (error) {
      updatePage(page.id, {
        status: 'error',
        progress: 100,
        error: error instanceof Error ? error.message : 'Failed to parse file',
      });
    }
  };

  /**
   * Pass B — only reached when Pass A recognised no line items.
   *
   * A second OCR pass, this time preprocessed with AUTO segmentation and word
   * boxes, so doc-extract can rebuild the page's real columns geometrically.
   * That is what lets a delivery note or a differently-laid-out invoice be
   * mapped instead of dead-ending.
   *
   * Before any of it is shown, the read is scored. Tesseract returns
   * confident-looking nonsense for handwriting, and turning that into rows with
   * a "22 line items detected" badge is worse than admitting defeat.
   */
  const processImageFallback = async (
    page: UploadPage,
    invoiceNumber: string | null,
    refNumber: string | null,
  ) => {
    updatePage(page.id, { progress: 0, statusText: 'Rereading the page…' });
    const { grid, text, runs } = await extractImageGridWithText(page.file, (pct) => {
      updatePage(page.id, { progress: pct, statusText: `Rereading the page… ${pct}%` });
    });

    const legibility = assessLegibility(text, runs);
    const patch = finishGrid(grid, ALL_INVOICE_SYNONYMS);
    const headers = patch.headers ?? [];
    const dataRows = patch.dataRows ?? [];

    // Ask the catalog before deciding the read is unusable. The text is not the
    // deliverable — a matched item is — and retrieval is far more tolerant of a
    // bad read than the raw string suggests. See shouldWithhold().
    const matchRatio = catalogMatchRatio(dataRows, catalogItemsRef.current);
    if (shouldWithhold(legibility, matchRatio)) {
      updatePage(page.id, {
        status: 'error',
        progress: 100,
        statusText: undefined,
        error: illegibleMessage(legibility, true),
      });
      return;
    }

    if (dataRows.length === 0) {
      updatePage(page.id, {
        status: 'error',
        progress: 100,
        statusText: undefined,
        error:
          'Text was read from this image, but no line items could be picked out of it. '
          + 'Crop the photo to just the items table and retry, or enter the items manually.',
      });
      return;
    }

    updatePage(page.id, {
      status: 'ready',
      progress: 100,
      statusText: undefined,
      headers,
      rawData: dataRows,
      mapping: autoDetectMapping(headers),
      ocrItems: undefined,
      legibility,
      invoiceNumber,
      refNumber,
    });
  };

  /**
   * Pass C — the vision model, and only ever on an explicit click.
   *
   * Never automatic. Local OCR is free and the model is not, so the operator
   * decides when a page is worth spending on; the illegible-page message offers
   * this rather than triggering it.
   */
  const extractPageWithAi = async (page: UploadPage) => {
    setAiBusyPageId(page.id);
    updatePage(page.id, { status: 'parsing', progress: 40, statusText: 'Reading with AI…' });

    try {
      const result = await extractImageWithAi({
        file: page.file,
        label: page.file.name,
        catalog: catalogItemsRef.current,
      });

      if (result.rows.length === 0) {
        updatePage(page.id, {
          status: 'error',
          progress: 100,
          statusText: undefined,
          error: 'The AI could not find any line items on this page. Enter the items manually.',
        });
        return;
      }

      const catalog = catalogItemsRef.current;
      const ocrItems: BaseInvoiceItem[] = result.rows.map((row, index) => {
        // The model may propose a catalog id; ai.ts has already discarded any it
        // could not have known. Prefer that, then fall back to local matching.
        const proposed = row.catalog_item_id
          ? catalog.find((item) => item.id === row.catalog_item_id)
          : undefined;
        const local = proposed
          ? null
          : fuzzyMatch(normalizeName(row.raw_name), catalog, 0.65, (item) =>
              normalizeName(item.item_name),
            );
        const matchedItem = proposed ?? local?.match;

        const quantity = row.quantity ?? 0;
        const errors: string[] = [];
        if (!row.raw_name.trim()) errors.push('Missing description');
        if (quantity <= 0) errors.push('Invalid quantity');

        return {
          row: index + 1,
          description: row.raw_name,
          quantity,
          // A requisition note carries no prices; the operator fills them in.
          unit_price: 0,
          total_price: 0,
          unit_pack: row.unit ?? matchedItem?.unit_pack,
          category: matchedItem?.category ?? undefined,
          weight_kg: matchedItem?.weight_kg ?? undefined,
          volume_m3: matchedItem?.volume_m3 ?? undefined,
          matchedItem,
          matchScore: proposed ? 1 : local?.score,
          isValid: errors.length === 0,
          errors,
        };
      });

      updatePage(page.id, {
        status: 'ready',
        progress: 100,
        statusText: undefined,
        error: undefined,
        ocrItems,
        headers: [],
        rawData: [],
        aiConfidence:
          result.rows.reduce((sum, r) => sum + (r.confidence ?? 0), 0) / result.rows.length,
      });

      toast.success(`AI read ${ocrItems.length} line item(s) from ${page.file.name}`);
      for (const warning of result.warnings.slice(0, 3)) toast.warning(warning);
      rebuildItems();
    } catch (error) {
      updatePage(page.id, {
        status: 'error',
        progress: 100,
        statusText: undefined,
        error:
          error instanceof AiExtractionError || error instanceof Error
            ? error.message
            : 'AI extraction failed.',
      });
    } finally {
      setAiBusyPageId(null);
    }
  };

  const processImagePage = async (page: UploadPage) => {
    const previewUrl = URL.createObjectURL(page.file);
    objectUrlsRef.current.push(previewUrl);
    updatePage(page.id, { previewUrl, statusText: 'Loading OCR engine…' });

    try {
      // ---- Pass A: the path that already worked -------------------------------
      //
      // Identical to what shipped before the grid fallback existed: SINGLE_BLOCK
      // segmentation on the untreated image. parseInvoiceText is a line parser
      // anchored on a dd-MMM-yy expiry column and was written against exactly
      // this output, so nothing here may change — swapping the page mode to AUTO
      // and binarising the input broke it once already. New capability goes in
      // Pass B, after this has had its chance.
      updatePage(page.id, { statusText: 'Recognising text…' });
      const blockText = await ocrInvoiceImage(page.file, (pct) => {
        updatePage(page.id, { progress: pct, statusText: `Recognising text… ${pct}%` });
      });

      updatePage(page.id, { statusText: 'Extracting line items…' });
      const { invoiceNumber, refNumber, items } = parseInvoiceText(blockText);

      if (items.length === 0) {
        await processImageFallback(page, invoiceNumber, refNumber);
        return;
      }

      const catalog = catalogItemsRef.current;
      const ocrItems: BaseInvoiceItem[] = items.map(item => {
        const errors: string[] = [];
        if (!item.description) errors.push('Missing description');
        if (item.quantity <= 0) errors.push('Invalid quantity');

        let matchedItem: Item | undefined;
        let matchScore: number | undefined;
        if (catalog.length > 0) {
          const result = fuzzyMatch(
            normalizeName(item.description),
            catalog,
            0.65,
            (dbItem) => normalizeName(dbItem.item_name),
          );
          if (result) {
            matchedItem = result.match;
            matchScore = result.score;
          }
        }

        return {
          ...item,
          // Auto-fill enriched fields from matched catalog item
          category: matchedItem?.category ?? undefined,
          weight_kg: matchedItem?.weight_kg ?? undefined,
          volume_m3: matchedItem?.volume_m3 ?? undefined,
          unit_pack: item.unit_pack ?? matchedItem?.unit_pack,
          matchedItem,
          matchScore,
          isValid: errors.length === 0,
          errors,
        };
      });

      updatePage(page.id, {
        status: 'ready',
        progress: 100,
        statusText: undefined,
        ocrItems,
        invoiceNumber,
        refNumber,
      });
    } catch (err) {
      updatePage(page.id, {
        status: 'error',
        progress: 100,
        statusText: undefined,
        error: err instanceof Error ? err.message : 'OCR failed. Please try a clearer image.',
      });
    }
  };

  /**
   * Accept one or more files as additional invoice pages. Files are parsed
   * sequentially — the OCR worker is a single shared instance.
   */
  const addFiles = useCallback(async (files: File[], origin: UploadStep) => {
    const accepted: UploadPage[] = [];
    const rejected: string[] = [];

    for (const file of files) {
      const kind = classifyFile(file);
      if (!kind) {
        rejected.push(file.name);
        continue;
      }
      pageSeqRef.current += 1;
      accepted.push({
        id: `page-${pageSeqRef.current}`,
        file,
        kind,
        status: 'parsing',
        progress: 0,
        headers: [],
        rawData: [],
        mapping: {},
      });
    }

    setParseError(
      rejected.length > 0
        ? `Unsupported file${rejected.length > 1 ? 's' : ''}: ${rejected.join(', ')}. Use CSV, Excel, or an invoice image (PNG, JPG).`
        : null,
    );
    if (accepted.length === 0) return;

    commitPages(prev => [...prev, ...accepted]);
    setActivePageId(accepted[0].id);
    if (origin === 'upload') setStep('mapping');

    setIsProcessing(true);
    try {
      for (const page of accepted) {
        if (page.kind === 'sheet') {
          await processSheetPage(page);
        } else {
          await processImagePage(page);
        }
      }
    } finally {
      setIsProcessing(false);
    }

    if (origin === 'preview') {
      // Sheets need mapping before their rows can join the invoice; images don't.
      const needsMapping = accepted.some(p => {
        const current = pagesRef.current.find(x => x.id === p.id);
        return current ? isPageUnmapped(current) : false;
      });
      if (needsMapping) {
        setStep('mapping');
      } else {
        rebuildItems();
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [commitPages, rebuildItems]);

  const handleDrop = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const files = Array.from(e.dataTransfer.files);
    if (files.length > 0) void addFiles(files, 'upload');
  }, [addFiles]);

  const handleDragOver = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(true);
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
  }, []);

  const handleFileInput = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (files && files.length > 0) void addFiles(Array.from(files), 'upload');
    e.target.value = '';
  }, [addFiles]);

  const handleAddPagesInput = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    const origin: UploadStep = step === 'preview' ? 'preview' : 'mapping';
    if (files && files.length > 0) void addFiles(Array.from(files), origin);
    e.target.value = '';
  }, [addFiles, step]);

  const openAddPages = () => document.getElementById('invoice-add-pages')?.click();

  const removePage = (id: string) => {
    commitPages(prev => prev.filter(p => p.id !== id));
    if (activePageId === id) {
      setActivePageId(pagesRef.current[0]?.id ?? null);
    }
    if (pagesRef.current.length === 0) {
      handleReset();
      return;
    }
    if (step === 'preview') rebuildItems();
  };

  const handleMappingChange = (field: keyof ColumnMapping, value: string) => {
    if (!activePageId) return;
    const page = pagesRef.current.find(p => p.id === activePageId);
    if (!page) return;
    updatePage(activePageId, {
      mapping: { ...page.mapping, [field]: value === '__none__' ? undefined : value },
    });
  };

  const copyMappingToAllPages = () => {
    const source = pagesRef.current.find(p => p.id === activePageId);
    if (!source) return;
    commitPages(prev => prev.map(p =>
      isMappable(p) && p.id !== source.id ? { ...p, mapping: { ...source.mapping } } : p,
    ));
  };

  const applyMapping = () => {
    rebuildItems();
    setStep('preview');
  };

  const removeItem = (uid: string) => {
    removedUidsRef.current.add(uid);
    setParsedItems(prev => prev.filter(item => item.uid !== uid));
  };

  const startEdit = (item: ParsedInvoiceItem) => {
    setEditingUid(item.uid);
    setEditValues({ ...item });
  };

  const saveEdit = () => {
    if (editingUid === null) return;
    editsRef.current[editingUid] = { ...editsRef.current[editingUid], ...editValues };
    setParsedItems(prev => prev.map(item => (
      item.uid === editingUid ? withEdit(item, editValues) : item
    )));
    setEditingUid(null);
    setEditValues({});
  };

  const cancelEdit = () => {
    setEditingUid(null);
    setEditValues({});
  };

  const handleReset = () => {
    setStep('upload');
    commitPages(() => []);
    setActivePageId(null);
    setParsedItems([]);
    setParseError(null);
    setEditingUid(null);
    setEditValues({});
    editsRef.current = {};
    removedUidsRef.current = new Set();
    objectUrlsRef.current.forEach(url => URL.revokeObjectURL(url));
    objectUrlsRef.current = [];
  };

  const activePage = pages.find(p => p.id === activePageId) ?? null;
  const readyPages = pages.filter(p => p.status === 'ready');
  const mappablePages = readyPages.filter(isMappable);
  const detectedItemCount = readyPages.reduce((sum, p) => sum + pageItemCount(p), 0);

  const unmappedPages = useMemo(
    () => mappablePages.filter(isPageUnmapped),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pages],
  );

  const pageRequiredFields = activePage ? requiredFields(activePage) : [];

  const canContinue = !isProcessing && readyPages.length > 0 && unmappedPages.length === 0;

  const extractedInvoiceNumber = pages.find(p => p.invoiceNumber)?.invoiceNumber ?? null;
  const extractedRefNumber = pages.find(p => p.refNumber)?.refNumber ?? null;
  const hasOCRPage = pages.some(p => p.kind === 'image');
  const isMultiPage = pages.length > 1;

  const validItems = parsedItems.filter(item => item.isValid);
  const invalidCount = parsedItems.filter(item => !item.isValid).length;

  const handleSubmit = async () => {
    if (validItems.length === 0 || !warehouseId || !facilityId) return;

    const sourceNames = pages.filter(p => p.status === 'ready').map(p => p.file.name);
    const formData: InvoiceFormData = {
      warehouse_id: warehouseId,
      facility_id: facilityId,
      ...(extractedInvoiceNumber ? { invoice_number: extractedInvoiceNumber } : {}),
      ...(extractedRefNumber ? { ref_number: extractedRefNumber } : {}),
      notes: sourceNames.length > 0
        ? `Imported from ${sourceNames.length} file${sourceNames.length > 1 ? 's' : ''}: ${sourceNames.join(', ')}`
        : 'Imported from uploaded file',
      items: validItems.map(item => ({
        description: item.description,
        quantity: item.quantity,
        unit_price: item.unit_price,
        total_price: item.total_price,
        unit_pack: item.unit_pack,
        serial_number: item.serial_number,
        category: item.category as ItemCategory | undefined,
        weight_kg: item.weight_kg,
        volume_m3: item.volume_m3,
        batch_number: item.batch_number,
        mfg_date: item.mfg_date,
        expiry_date: item.expiry_date,
        item_id: item.matchedItem?.id,
      })),
    };

    if (packagingRequired && onSubmitData) {
      const selectedWarehouse = warehouses.find(w => w.id === warehouseId);
      const selectedFacility = facilities.find(f => f.id === facilityId);
      const context: InvoiceDisplayContext = {
        sourceWarehouseName: selectedWarehouse?.name,
        sourceWarehouseCode: selectedWarehouse?.code,
        destinationFacilityName: selectedFacility?.name,
      };
      onSubmitData(formData, true, context);
      return;
    }

    try {
      await createInvoice.mutateAsync(formData);
      onClose();
    } catch {
      // Error handled by mutation
    }
  };

  const downloadTemplate = () => {
    const csvContent = [
      'description,quantity,unit_price,serial_number,category,weight_kg,volume_m3,batch_number',
      'Paracetamol 500mg,100,150.00,SN-001,Tablet,5.0,0.02,BTH-001',
      'Amoxicillin 250mg,50,250.00,SN-002,Capsule,2.5,0.01,BTH-002',
      'Surgical Gloves,200,75.00,SN-003,Consummable,8.0,0.05,BTH-003',
    ].join('\n');

    const blob = new Blob([csvContent], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'invoice_items_template.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  const pagesStrip = (
    <div className="flex items-center gap-2 flex-wrap">
      {pages.map((page, index) => {
        const isActive = page.id === activePageId;
        const PageIcon = page.kind === 'image' ? ImageIcon : FileSpreadsheet;
        const needsMapping = isPageUnmapped(page);
        return (
          <div
            key={page.id}
            role="button"
            tabIndex={0}
            onClick={() => setActivePageId(page.id)}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') setActivePageId(page.id); }}
            className={cn(
              'group flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs cursor-pointer transition-colors',
              isActive ? 'border-primary bg-primary/5' : 'hover:border-primary/40',
              page.status === 'error' && 'border-destructive/60 bg-destructive/5',
            )}
          >
            {page.status === 'parsing'
              ? <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
              : <PageIcon className="h-3.5 w-3.5 text-muted-foreground" />}
            <span className="font-medium">Page {index + 1}</span>
            <span className="max-w-[110px] truncate text-muted-foreground">{page.file.name}</span>
            {page.status === 'ready' && (
              <Badge variant="secondary" className="h-4 px-1 text-[10px]">{pageItemCount(page)}</Badge>
            )}
            {needsMapping && (
              <span className="h-1.5 w-1.5 rounded-full bg-destructive" title="Needs mapping" />
            )}
            {page.status === 'error' && <AlertTriangle className="h-3.5 w-3.5 text-destructive" />}
            <button
              type="button"
              aria-label={`Remove page ${index + 1}`}
              className="ml-0.5 text-muted-foreground hover:text-destructive"
              onClick={(e) => { e.stopPropagation(); removePage(page.id); }}
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        );
      })}

      <Button variant="outline" size="sm" onClick={openAddPages} disabled={isProcessing}>
        <Plus className="h-4 w-4 mr-1" />
        Add page
      </Button>
    </div>
  );

  return (
    <div className="flex flex-col">
      {/* Shared picker used by "Add page" in both the mapping and preview steps */}
      <input
        id="invoice-add-pages"
        type="file"
        multiple
        accept=".csv,.xlsx,.xls,.png,.jpg,.jpeg,.webp"
        onChange={handleAddPagesInput}
        className="hidden"
      />

      <div className="flex-1">
        {/* Step 1: Upload */}
        {step === 'upload' && (
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              Upload one or more CSV/Excel files or invoice images (PNG, JPG). Multi-page invoices can be
              uploaded together — every page is merged into a single invoice, and you can add more pages later.
            </p>

            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" onClick={downloadTemplate}>
                <Download className="h-4 w-4 mr-2" />
                Download Template
              </Button>
              <span className="text-xs text-muted-foreground">
                Use this template as a reference for column headers
              </span>
            </div>

            <div
              className={cn(
                'h-48 border-2 border-dashed rounded-lg flex flex-col items-center justify-center cursor-pointer transition-colors',
                isDragging ? 'border-primary bg-primary/5' : 'border-muted-foreground/25 hover:border-primary/50',
                parseError && 'border-destructive'
              )}
              onDrop={handleDrop}
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onClick={() => document.getElementById('invoice-file-upload')?.click()}
            >
              <input
                id="invoice-file-upload"
                type="file"
                multiple
                accept=".csv,.xlsx,.xls,.png,.jpg,.jpeg,.webp"
                onChange={handleFileInput}
                className="hidden"
              />
              <Upload className={cn('h-10 w-10 mb-3', isDragging ? 'text-primary' : 'text-muted-foreground')} />
              {isDragging ? (
                <p className="text-primary font-medium">Drop the files here...</p>
              ) : (
                <>
                  <p className="font-medium">Drag and drop files here</p>
                  <p className="text-sm text-muted-foreground mt-1">or click to browse — select multiple pages at once</p>
                  <div className="flex items-center gap-3 mt-2">
                    <span className="text-xs text-muted-foreground">CSV, XLS, XLSX</span>
                    <span className="text-xs text-muted-foreground">·</span>
                    <span className="flex items-center gap-1 text-xs text-muted-foreground">
                      <ImageIcon className="h-3 w-3" />
                      PNG, JPG (OCR)
                    </span>
                  </div>
                </>
              )}
            </div>

            {parseError && (
              <div className="flex items-center gap-2 text-sm text-destructive">
                <AlertTriangle className="h-4 w-4" />
                <span>{parseError}</span>
              </div>
            )}
          </div>
        )}

        {/* Step 2: Pages & column mapping */}
        {step === 'mapping' && (
          <div className="space-y-4">
            {pagesStrip}

            <div className="flex items-center gap-3 text-xs text-muted-foreground">
              <span>{pages.length} page{pages.length === 1 ? '' : 's'}</span>
              <span>·</span>
              <span>{detectedItemCount} line item{detectedItemCount === 1 ? '' : 's'} detected</span>
              {unmappedPages.length > 0 && (
                <>
                  <span>·</span>
                  <span className="text-destructive">
                    {unmappedPages.length} page{unmappedPages.length === 1 ? '' : 's'} still need mapping
                  </span>
                </>
              )}
            </div>

            {parseError && (
              <div className="flex items-center gap-2 text-sm text-destructive">
                <AlertTriangle className="h-4 w-4" />
                <span>{parseError}</span>
              </div>
            )}

            {activePage?.status === 'parsing' && (
              <div className="space-y-2 rounded-lg border p-4">
                <div className="flex items-center justify-between text-sm">
                  <span className="text-muted-foreground">{activePage.statusText || 'Processing…'}</span>
                  <span className="tabular-nums">{activePage.progress}%</span>
                </div>
                <Progress value={activePage.progress} />
                {activePage.kind === 'image' && (
                  <p className="text-xs text-muted-foreground">
                    First run may take a moment while the OCR engine loads.
                  </p>
                )}
              </div>
            )}

            {activePage?.status === 'error' && (
              <div className="rounded-lg border border-destructive/50 bg-destructive/5 p-4 space-y-2">
                <div className="flex items-center gap-2 text-sm text-destructive">
                  <AlertTriangle className="h-4 w-4" />
                  <span>{activePage.error}</span>
                </div>
                <div className="flex flex-wrap gap-2">
                  {/*
                    The escalation the illegible-page message points at. Offered,
                    never taken automatically — the model costs money and the
                    operator decides.
                  */}
                  {activePage.kind === 'image' && isRequisitionExtractEnabled && (
                    <Button
                      size="sm"
                      onClick={() => void extractPageWithAi(activePage)}
                      disabled={aiBusyPageId !== null}
                    >
                      {aiBusyPageId === activePage.id ? (
                        <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />
                      ) : (
                        <Sparkles className="h-3.5 w-3.5 mr-1" />
                      )}
                      Extract with AI
                    </Button>
                  )}
                  <Button variant="outline" size="sm" onClick={() => removePage(activePage.id)}>
                    <Trash2 className="h-3.5 w-3.5 mr-1" />
                    Remove this page
                  </Button>
                </div>
                {activePage.kind === 'image' && !isRequisitionExtractEnabled && (
                  <p className="text-xs text-muted-foreground">
                    AI extraction can read handwriting, but it is turned off for this workspace.
                    An administrator can enable it in Settings → AI.
                  </p>
                )}
              </div>
            )}

            {/* Image page whose layout parseInvoiceText recognised — nothing to map */}
            {activePage?.status === 'ready' && activePage.ocrItems !== undefined && (
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <p className="text-xs text-muted-foreground mb-2">Page image</p>
                  <div className="border rounded-lg p-3 flex items-center justify-center max-h-[42vh] overflow-auto">
                    {activePage.previewUrl && (
                      <img
                        src={activePage.previewUrl}
                        alt={`Preview of ${activePage.file.name}`}
                        className="max-h-[38vh] max-w-full object-contain rounded"
                      />
                    )}
                  </div>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground mb-2">Extracted by OCR</p>
                  <div className="border rounded-lg p-4 space-y-2">
                    <p className="text-sm">
                      <span className="font-medium">{activePage.ocrItems?.length ?? 0}</span> line items read from this image.
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {activePage.invoiceNumber && (
                        <Badge variant="outline" className="text-xs">Inv# {activePage.invoiceNumber}</Badge>
                      )}
                      {activePage.refNumber && (
                        <Badge variant="outline" className="text-xs">Ref: {activePage.refNumber}</Badge>
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      Images need no column mapping. Review and correct the values on the next step.
                    </p>
                  </div>
                </div>
              </div>
            )}

            {/* Sheet page, or an image whose layout had to fall back to columns */}
            {activePage?.status === 'ready' && isMappable(activePage) && (
              <div className="grid grid-cols-2 gap-4">
                {/* Mapping */}
                <div>
                  {activePage.kind === 'image' && (
                    <div className="mb-2 rounded-lg border border-amber-500/40 bg-amber-500/5 px-3 py-2 text-xs space-y-1">
                      <p>
                        This photo did not match a known invoice layout, so its columns were
                        reconstructed from the page. Check the mapping against the preview before
                        continuing — prices are optional here and default to 0.
                      </p>
                      {activePage.legibility?.meanConfidence != null && (
                        <p className="text-muted-foreground">
                          Text recogniser confidence:{' '}
                          <span className="font-medium tabular-nums">
                            {Math.round(activePage.legibility.meanConfidence)}%
                          </span>
                          {activePage.legibility.meanConfidence < 80 &&
                            ' — read every row before continuing.'}
                        </p>
                      )}
                      {/* A weak-but-passing read is the other place AI is worth
                          offering: the rows are usable, but not obviously right. */}
                      {isRequisitionExtractEnabled &&
                        (activePage.legibility?.meanConfidence ?? 100) < 80 && (
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 gap-1 px-2 text-xs"
                            onClick={() => void extractPageWithAi(activePage)}
                            disabled={aiBusyPageId !== null}
                          >
                            {aiBusyPageId === activePage.id ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Sparkles className="h-3 w-3" />
                            )}
                            Read this page with AI instead
                          </Button>
                        )}
                    </div>
                  )}
                  <div className="flex items-center justify-between mb-2 gap-2">
                    <p className="text-xs text-muted-foreground">
                      Map file columns to invoice fields
                    </p>
                    {mappablePages.length > 1 && (
                      <Button variant="ghost" size="sm" className="h-6 text-xs" onClick={copyMappingToAllPages}>
                        <Copy className="h-3 w-3 mr-1" />
                        Apply to all pages
                      </Button>
                    )}
                  </div>
                  <div className="max-h-[42vh] overflow-y-auto border rounded-lg p-3">
                    <div className="space-y-3">
                      {FIELD_DEFINITIONS.map((field) => {
                        const value = activePage.mapping[field.key as keyof ColumnMapping];
                        const isMapped = value !== undefined;
                        // Required-ness is per page: see requiredFields().
                        const isRequired = pageRequiredFields.includes(field.key as keyof ColumnMapping);
                        return (
                          <div key={field.key} className="space-y-1">
                            <Label className="text-xs">
                              {field.label}
                              {isRequired && <span className="text-destructive ml-1">*</span>}
                            </Label>
                            <Select
                              value={value ?? '__none__'}
                              onValueChange={(v) => handleMappingChange(field.key as keyof ColumnMapping, v)}
                            >
                              <SelectTrigger className={cn(
                                'h-8',
                                isRequired && !isMapped && 'border-destructive'
                              )}>
                                <SelectValue placeholder="Select column...">
                                  {isMapped ? activePage.headers[parseInt(value!, 10)] : 'Select column...'}
                                </SelectValue>
                              </SelectTrigger>
                              <SelectContent className="z-[9999]">
                                <SelectItem value="__none__">-- Not mapped --</SelectItem>
                                {activePage.headers.map((header, index) => (
                                  <SelectItem key={`col-${index}`} value={String(index)}>
                                    {String.fromCharCode(65 + index)}: {header}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {/* Preview */}
                <div>
                  <p className="text-xs text-muted-foreground mb-2">File Preview</p>
                  <div className="max-h-[42vh] border rounded-lg overflow-auto">
                    <Table>
                      <TableHeader>
                        <TableRow className="bg-muted/50">
                          <TableHead className="text-xs w-10">#</TableHead>
                          {activePage.headers.map((header, i) => (
                            <TableHead key={i} className="text-xs whitespace-nowrap min-w-[80px]">
                              <div className="flex flex-col">
                                <span className="text-[10px] text-muted-foreground">
                                  {String.fromCharCode(65 + i)}
                                </span>
                                <span className="truncate">{header}</span>
                              </div>
                            </TableHead>
                          ))}
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {activePage.rawData.slice(0, 8).map((row, i) => (
                          <TableRow key={i}>
                            <TableCell className="text-xs text-muted-foreground font-mono">{i + 1}</TableCell>
                            {row.map((cell, j) => (
                              <TableCell key={j} className="text-xs py-1.5 truncate max-w-[120px]">
                                {cell || <span className="text-muted-foreground">-</span>}
                              </TableCell>
                            ))}
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                  {activePage.rawData.length > 8 && (
                    <div className="text-xs text-muted-foreground text-center py-1">
                      Showing 8 of {activePage.rawData.length} rows
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Step 3: Preview */}
        {step === 'preview' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div className="flex items-center gap-3 flex-wrap">
                {hasOCRPage ? <ImageIcon className="h-5 w-5 text-muted-foreground" /> : <FileText className="h-5 w-5 text-muted-foreground" />}
                <span className="font-medium text-sm">
                  {isMultiPage ? `${pages.length} pages` : pages[0]?.file.name}
                </span>
                <Badge variant="secondary">{parsedItems.length} items</Badge>
                {extractedInvoiceNumber && (
                  <Badge variant="outline" className="text-xs">Inv# {extractedInvoiceNumber}</Badge>
                )}
                {extractedRefNumber && (
                  <Badge variant="outline" className="text-xs">Ref: {extractedRefNumber}</Badge>
                )}
              </div>
              <div className="flex items-center gap-2">
                {validItems.length > 0 && (
                  <Badge className="bg-green-100 text-green-800">
                    <Check className="h-3 w-3 mr-1" />
                    {validItems.length} valid
                  </Badge>
                )}
                {invalidCount > 0 && (
                  <Badge className="bg-red-100 text-red-800">
                    <AlertTriangle className="h-3 w-3 mr-1" />
                    {invalidCount} invalid
                  </Badge>
                )}
                <Button variant="outline" size="sm" onClick={openAddPages} disabled={isProcessing}>
                  {isProcessing
                    ? <Loader2 className="h-4 w-4 mr-1 animate-spin" />
                    : <Plus className="h-4 w-4 mr-1" />}
                  Add page
                </Button>
              </div>
            </div>

            {parseError && (
              <div className="flex items-center gap-2 text-sm text-destructive">
                <AlertTriangle className="h-4 w-4" />
                <span>{parseError}</span>
              </div>
            )}

            {/* Warehouse/Facility selects */}
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1">
                <Label className="text-xs">Source Warehouse *</Label>
                <Select value={warehouseId} onValueChange={setWarehouseId}>
                  <SelectTrigger className="h-9">
                    <SelectValue placeholder="Select warehouse..." />
                  </SelectTrigger>
                  <SelectContent className="z-[9999]">
                    {warehouses.map(wh => (
                      <SelectItem key={wh.id} value={wh.id}>
                        {wh.name} {wh.code ? `(${wh.code})` : ''}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Destination Facility *</Label>
                <Select value={facilityId} onValueChange={setFacilityId}>
                  <SelectTrigger className="h-9">
                    <SelectValue placeholder="Select facility..." />
                  </SelectTrigger>
                  <SelectContent className="z-[9999]">
                    {facilities.map(f => (
                      <SelectItem key={f.id} value={f.id}>
                        {f.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="flex items-center justify-between rounded-lg border bg-muted/30 p-4">
              <div>
                <Label className="text-sm font-semibold cursor-pointer">Packaging Required</Label>
                <p className="text-xs text-muted-foreground mt-0.5">Needs packaging before dispatch</p>
              </div>
              <Switch
                checked={packagingRequired}
                onCheckedChange={(checked) => {
                  setPackagingRequired(checked);
                  onPackagingRequiredChange?.(checked);
                }}
              />
            </div>

            <div className="max-h-[55vh] overflow-y-auto border rounded-lg">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-8">Status</TableHead>
                    <TableHead>Description</TableHead>
                    <TableHead className="w-[60px] text-right">Qty</TableHead>
                    <TableHead className="w-[88px] text-right">Unit Price</TableHead>
                    <TableHead className="w-[88px] text-right">Total</TableHead>
                    <TableHead className="w-16"></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {parsedItems.map((item) => (
                    <React.Fragment key={item.uid}>
                      <TableRow className={!item.isValid ? 'bg-red-50' : ''}>
                        <TableCell>
                          {item.isValid ? (
                            <Check className="h-4 w-4 text-green-600" />
                          ) : (
                            <AlertTriangle className="h-4 w-4 text-red-600" />
                          )}
                        </TableCell>
                        <TableCell>
                          {editingUid === item.uid ? (
                            <Input
                              className="h-7 text-sm"
                              value={editValues.description ?? ''}
                              onChange={e => setEditValues(v => ({ ...v, description: e.target.value }))}
                              autoFocus
                            />
                          ) : (
                            <div>
                              <div className="flex items-center gap-1.5">
                                {isMultiPage && (
                                  <Badge variant="outline" className="h-4 px-1 text-[10px] font-mono">
                                    {item.sourceLabel}
                                  </Badge>
                                )}
                                <span className="font-medium text-sm">{item.description || '-'}</span>
                              </div>
                              {item.matchedItem && (
                                <p className="text-[10px] text-green-700 mt-0.5 leading-none">
                                  ✓ {item.matchedItem.item_name}
                                  {item.matchScore !== undefined && (
                                    <span className="text-muted-foreground ml-1">
                                      ({Math.round(item.matchScore * 100)}%)
                                    </span>
                                  )}
                                </p>
                              )}
                              {!item.matchedItem && hasOCRPage && (
                                <p className="text-[10px] text-muted-foreground mt-0.5 leading-none">Not in catalog</p>
                              )}
                              {item.errors.length > 0 && (
                                <p className="text-xs text-red-600 mt-0.5">{item.errors.join(', ')}</p>
                              )}
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="text-right">
                          {editingUid === item.uid ? (
                            <Input
                              type="number"
                              className="h-7 text-sm text-right w-16"
                              value={editValues.quantity ?? ''}
                              onChange={e => setEditValues(v => ({ ...v, quantity: Number(e.target.value) }))}
                            />
                          ) : item.quantity}
                        </TableCell>
                        <TableCell className="text-right font-mono text-xs">
                          {editingUid === item.uid ? (
                            <Input
                              type="number"
                              className="h-7 text-sm text-right w-20"
                              value={editValues.unit_price ?? ''}
                              onChange={e => setEditValues(v => ({ ...v, unit_price: Number(e.target.value) }))}
                            />
                          ) : item.unit_price.toLocaleString()}
                        </TableCell>
                        <TableCell className="text-right font-mono text-xs">
                          {editingUid === item.uid
                            ? ((Number(editValues.quantity) || 0) * (Number(editValues.unit_price) || 0)).toLocaleString()
                            : item.total_price.toLocaleString()}
                        </TableCell>
                        <TableCell>
                          <div className="flex items-center gap-0.5">
                            {editingUid === item.uid ? (
                              <>
                                <Button aria-label="Confirm" variant="ghost" size="icon" className="h-7 w-7" onClick={saveEdit}>
                                  <Check className="h-3.5 w-3.5 text-green-600" />
                                </Button>
                                <Button aria-label="Close" variant="ghost" size="icon" className="h-7 w-7" onClick={cancelEdit}>
                                  <X className="h-3.5 w-3.5 text-muted-foreground" />
                                </Button>
                              </>
                            ) : (
                              <>
                                <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => startEdit(item)}>
                                  <Pencil className="h-3.5 w-3.5 text-muted-foreground" />
                                </Button>
                                <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => removeItem(item.uid)}>
                                  <Trash2 className="h-3.5 w-3.5 text-destructive" />
                                </Button>
                              </>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                      {editingUid === item.uid && (
                        <TableRow className="bg-muted/30">
                          <TableCell />
                          <TableCell colSpan={5}>
                            <div className="grid grid-cols-3 gap-2 py-1">
                              <div className="space-y-1">
                                <Label className="text-[10px] text-muted-foreground">Batch Number</Label>
                                <Input
                                  className="h-7 text-xs"
                                  placeholder="e.g. N-3334"
                                  value={editValues.batch_number ?? ''}
                                  onChange={e => setEditValues(v => ({ ...v, batch_number: e.target.value }))}
                                />
                              </div>
                              <div className="space-y-1">
                                <Label className="text-[10px] text-muted-foreground">Expiry Date</Label>
                                <Input
                                  className="h-7 text-xs"
                                  placeholder="YYYY-MM-DD"
                                  value={editValues.expiry_date ?? ''}
                                  onChange={e => setEditValues(v => ({ ...v, expiry_date: e.target.value }))}
                                />
                              </div>
                              <div className="space-y-1">
                                <Label className="text-[10px] text-muted-foreground">Pack Size</Label>
                                <Input
                                  className="h-7 text-xs"
                                  placeholder="e.g. 100"
                                  value={editValues.unit_pack ?? ''}
                                  onChange={e => setEditValues(v => ({ ...v, unit_pack: e.target.value }))}
                                />
                              </div>
                            </div>
                          </TableCell>
                        </TableRow>
                      )}
                    </React.Fragment>
                  ))}
                </TableBody>
              </Table>
            </div>

            {invalidCount > 0 && (
              <p className="text-xs text-yellow-600 flex items-center gap-1">
                <AlertTriangle className="h-3.5 w-3.5" />
                Invalid items will be excluded from the invoice.
              </p>
            )}
          </div>
        )}
      </div>

      {/* Footer */}
      <div className="flex justify-between gap-2 pt-4 border-t mt-4">
        <div>
          {step === 'mapping' && (
            <Button variant="outline" size="sm" onClick={handleReset}>
              <ChevronLeft className="h-4 w-4 mr-1" />
              Start Over
            </Button>
          )}
          {step === 'preview' && (
            <Button variant="outline" size="sm" onClick={() => setStep('mapping')}>
              <ChevronLeft className="h-4 w-4 mr-1" />
              Back to Pages
            </Button>
          )}
        </div>

        <div className="flex gap-2">
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>

          {step === 'mapping' && (
            <Button onClick={applyMapping} disabled={!canContinue}>
              {isProcessing ? 'Processing…' : 'Continue'}
              <ArrowRight className="h-4 w-4 ml-1" />
            </Button>
          )}

          {step === 'preview' && (
            <Button
              onClick={handleSubmit}
              disabled={validItems.length === 0 || !warehouseId || !facilityId || createInvoice.isPending}
            >
              {createInvoice.isPending
                ? 'Creating...'
                : packagingRequired
                  ? `Next: Define Packaging →`
                  : `Create Invoice (${validItems.length} items)`}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
