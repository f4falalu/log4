/**
 * Format-agnostic document extraction types.
 *
 * This layer knows nothing about requisitions, invoices or items — it turns a
 * File into a grid of cells. Domain meaning (which column is a quantity, which
 * catalog item a row refers to) lives in src/lib/requisition-import/.
 *
 * The multilevel model:
 *
 *   Document  one uploaded File
 *   Section   an XLSX sheet | a PDF page | a DOCX table | the image | an AI result
 *   Header    the detected header row within a section's cell grid (overridable)
 *   Rows      the data rows below the header
 *
 * "Multipage" is the Section level: a 4-sheet workbook and a 12-page PDF each
 * produce N sections, independently selectable and independently mapped.
 */

/** What kind of file this is, decided from extension + MIME. */
export type DocFormat = 'csv' | 'xlsx' | 'pdf' | 'docx' | 'image';

/**
 * How a section's cells are obtained. Note 'ai' is a *route*, not a file type:
 * any document can additionally produce an 'ai' section.
 */
export type ExtractKind = 'sheet' | 'pdf' | 'docx' | 'image' | 'ai';

/**
 * One positioned piece of text: a PDF glyph run or an OCR word.
 *
 * This is the common currency of layout.ts — because both sources produce it,
 * PDFs and scans share one column-reconstruction implementation.
 *
 * `y` grows DOWNWARD (reading order). PDF user space has y growing upward, so
 * pdf.ts flips it on the way in.
 */
export interface PositionedRun {
  text: string;
  /** Left edge, in page units. */
  x: number;
  /** Right edge, in page units. */
  endX: number;
  /** Vertical centre/baseline, in page units, growing downward. */
  y: number;
  /** Rendered height. Drives every tolerance in layout.ts, so tolerances scale
   *  with font size instead of being magic constants. */
  h: number;
  /**
   * Recogniser confidence, 0..100. Present for OCR words; absent for PDF glyph
   * runs, which are exact and have no notion of confidence.
   */
  confidence?: number;
}

/** How a grid was produced. Surfaced in the UI so the user knows what to trust. */
export type ExtractStrategy =
  | 'sheet-rows'
  | 'pdf-gutters'
  | 'pdf-whitespace'
  | 'docx-table'
  | 'docx-delimited'
  | 'ocr-gutters'
  | 'ocr-whitespace'
  /** No columns at all: re-read line by line. See doc-extract/lines.ts. */
  | 'list-lines'
  | 'ai';

export interface ExtractedGrid {
  cells: string[][];
  /** Index into `cells` of the header row; -1 when no header row was found
   *  (normal for PDFs and OCR — not an error). */
  headerRowIndex: number;
  /** 0..1. How much better the winning header candidate was than the runner-up. */
  headerConfidence: number;
  strategy: ExtractStrategy;
}

export type SectionStatus =
  | 'pending'
  | 'extracting'
  | 'ready'
  /** Extracted successfully but contained no usable data rows. */
  | 'empty'
  | 'error';

/**
 * A column mapping: field key -> column index in the section's `headers`.
 * `null` means "not mapped". Defined here (rather than in the requisition
 * layer) only so ImportSection can carry it; the field keys themselves are a
 * domain concern.
 */
export type ColumnMapping = Record<string, number | null>;

export interface ImportSection {
  /** `${docId}:s${ordinal}` */
  id: string;
  docId: string;
  kind: ExtractKind;
  /** Sheet name | "Page 3" | "Table 2" | the file name. */
  label: string;
  ordinal: number;
  /** Whether this section is included in the import. */
  selected: boolean;
  status: SectionStatus;
  /** 0..100. */
  progress: number;
  statusText?: string;
  error?: string;

  /** Cheap preview from inspectDocument(), available before extraction. */
  previewRowCount?: number;
  previewHeaders?: string[];

  grid?: ExtractedGrid;
  /** Derived from grid: blank header cells become "Column C". */
  headers: string[];
  /** Rows below the header row. */
  dataRows: string[][];
  /** Set when the user overrides header detection. -1 means "no header row". */
  headerRowOverride?: number;
  mapping: ColumnMapping;

  /** Object URL for an image section or a rasterised PDF page. Must be revoked. */
  previewUrl?: string;
  /** Rows returned by the AI route, for `kind === 'ai'`. */
  aiRows?: AiExtractedRow[];
  /** True when this section's mapping was cloned from an identical-header section. */
  mappingInherited?: boolean;
}

export type DocStatus = 'inspecting' | 'ready' | 'error';

export interface ImportDoc {
  id: string;
  file: File;
  format: DocFormat;
  status: DocStatus;
  error?: string;
  sections: ImportSection[];
}

/**
 * A line item as returned by the AI extraction edge function.
 *
 * `raw_name` is deliberately verbatim from the page: local matching and audit
 * both need what the document actually said, not a normalised version.
 */
export interface AiExtractedRow {
  source_label: string;
  raw_name: string;
  product_code: string | null;
  catalog_item_id: string | null;
  catalog_item_name: string | null;
  quantity: number | null;
  unit: string | null;
  confidence: number;
  notes: string | null;
}

/** Cooperative cancellation — checked between sections and between PDF pages. */
export interface CancelSignal {
  cancelled: boolean;
}

/** Caps that keep a pathological upload from exhausting memory. */
export const EXTRACT_LIMITS = {
  maxFileSizeMB: 50,
  maxDocs: 20,
  maxSections: 100,
  maxRowsPerSection: 10_000,
  maxRowsTotal: 20_000,
} as const;

export const SUPPORTED_EXTENSIONS = [
  'csv', 'xlsx', 'xls', 'pdf', 'docx', 'png', 'jpg', 'jpeg', 'webp', 'bmp',
] as const;

/**
 * `accept` attribute for file inputs.
 *
 * Deliberately wider than SUPPORTED_EXTENSIONS: `.doc`, `.tif` and `.xls` are
 * listed even though some of them get rejected, so the picker still offers the
 * file and classify.ts can explain what to do next — better than the OS dialog
 * silently hiding the file the user came to upload.
 */
export const SUPPORTED_ACCEPT =
  '.csv,.xlsx,.xls,.pdf,.docx,.doc,.png,.jpg,.jpeg,.webp,.bmp,.tif,.tiff';
