/**
 * Client wrapper around the `requisition-extract` edge function.
 *
 * Two things here are load-bearing:
 *
 * 1. The catalog is never dumped wholesale. We narrow to the selected program,
 *    and if that is still large we use local fuzzy matching to build a shortlist
 *    and let the model do the disambiguation it is actually good at. Cheap
 *    recall locally, expensive judgement remotely.
 *
 * 2. Every catalog_item_id the model returns is validated against the shortlist
 *    we sent. An id we do not recognise is discarded and the row falls back to
 *    local matching, which makes a hallucinated id harmless rather than a
 *    silently wrong catalog link.
 */

import { supabase } from '@/integrations/supabase/client';
import { fuzzyMatchMultiple, normalizeName } from '@/lib/fuzzy-match';
import { parseFunctionError, type EdgeFunctionErrorState } from '@/lib/edgeFunctionError';
import { downscaleImage } from '@/lib/vlms/imageDownscale';
import { renderPdfPageToFile, type AiExtractedRow, type ImportDoc, type ImportSection } from '@/lib/doc-extract';
import type { Item } from '@/types/items';

export const AI_LIMITS = {
  maxImagesPerCall: 8,
  /** Cumulative cap per wizard session, to bound cost on a large upload. */
  maxPagesPerSession: 24,
  maxTextCharsPerCall: 120_000,
  maxCatalogItems: 600,
  /** Above this, confirm with the user before spending tokens. */
  confirmAbovePages: 4,
} as const;

export const REQUISITION_AI_FALLBACKS: Record<string, string> = {
  no_input: 'There was nothing readable to send for extraction.',
  no_line_items:
    'The AI could not find any line items in this document. Try a clearer scan, or enter the items manually.',
  input_too_large: 'This document is too large to extract in one request. Split it and try again.',
  refusal: 'The AI declined to read this document. Try a clearer scan, or enter the items manually.',
  extraction_failed: 'AI extraction failed. You can still map the columns manually.',
};

export interface AiHeaderFields {
  program_code?: string | null;
  program_name?: string | null;
  facility_name?: string | null;
  sriv_number?: string | null;
  requisition_date?: string | null;
  required_by_date?: string | null;
  purpose?: string | null;
}

export interface AiExtractionResult {
  rows: AiExtractedRow[];
  header: AiHeaderFields;
  warnings: string[];
  notes: string;
  pagesRead: number;
}

export class AiExtractionError extends Error {
  readonly code: string;
  constructor(state: EdgeFunctionErrorState) {
    super(state.message);
    this.name = 'AiExtractionError';
    this.code = state.code;
  }
}

/**
 * Build the catalog shortlist to send.
 *
 * `hints` are the raw names deterministic parsing already recovered; they drive
 * the retrieval pass. With no hints (a pure scan) we send nothing and let local
 * matching run after extraction instead — asking the model to match against an
 * arbitrary slice would be worse than not asking at all.
 */
export function buildCatalogShortlist(
  catalog: Item[],
  hints: string[],
): { entries: { id: string; name: string; code?: string; unit?: string }[]; truncated: boolean } {
  const toEntry = (item: Item) => ({
    id: item.id,
    name: item.item_name,
    code: item.product_code || undefined,
    unit: item.unit_pack || undefined,
  });

  if (catalog.length === 0) return { entries: [], truncated: false };

  if (catalog.length <= AI_LIMITS.maxCatalogItems) {
    return { entries: catalog.map(toEntry), truncated: false };
  }

  if (hints.length === 0) {
    // No basis for retrieval — send nothing rather than an arbitrary slice.
    return { entries: [], truncated: true };
  }

  const picked = new Map<string, Item>();
  for (const hint of hints) {
    for (const { match } of fuzzyMatchMultiple(hint, catalog, 8, 0.3, (i) =>
      normalizeName(i.item_name),
    )) {
      if (!picked.has(match.id)) picked.set(match.id, match);
      if (picked.size >= AI_LIMITS.maxCatalogItems) break;
    }
    if (picked.size >= AI_LIMITS.maxCatalogItems) break;
  }

  return { entries: [...picked.values()].map(toEntry), truncated: true };
}

async function fileToBase64(file: File | Blob): Promise<string> {
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = '';
  // Chunked to avoid blowing the argument limit on large images.
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

export interface ExtractWithAiInput {
  doc: ImportDoc;
  sections: ImportSection[];
  catalog: Item[];
  programCodes: string[];
}

export async function extractWithAi({
  doc,
  sections,
  catalog,
  programCodes,
}: ExtractWithAiInput): Promise<AiExtractionResult> {
  const images: { label: string; media_type: string; data: string }[] = [];
  const texts: { label: string; content: string }[] = [];
  const hints: string[] = [];

  for (const section of sections.slice(0, AI_LIMITS.maxImagesPerCall)) {
    if (section.kind === 'image') {
      const { base64 } = await downscaleImage(doc.file);
      images.push({ label: section.label, media_type: 'image/jpeg', data: base64 });
      continue;
    }

    // A PDF page with no text layer has to be rasterised before it can be read.
    if (section.kind === 'pdf' && (!section.grid || section.grid.cells.length === 0)) {
      const rendered = await renderPdfPageToFile(doc.file, section.ordinal + 1, 2);
      const { base64 } = await downscaleImage(rendered);
      images.push({ label: section.label, media_type: 'image/jpeg', data: base64 });
      continue;
    }

    const cells = section.grid?.cells ?? [];
    if (cells.length > 0) {
      texts.push({
        label: section.label,
        content: cells.map((row) => row.join(' | ')).join('\n'),
      });
      // First column is the best available guess at an item name for retrieval.
      for (const row of cells) {
        const first = row.find((cell) => cell && cell.trim().length > 2);
        if (first) hints.push(first);
      }
    }
  }

  return requestExtraction({ images, texts, hints, catalog, programCodes, pageCount: sections.length });
}

/**
 * One photographed page, extracted with AI.
 *
 * The invoice importer models an upload as a `UploadPage`, not as the
 * doc-extract document/section pair `extractWithAi` expects, and forcing it into
 * that shape to send a single image would be a large refactor for no benefit.
 * Both entry points share `requestExtraction` below, so the transport, the
 * catalog shortlisting and the hallucinated-id guard stay in one place.
 */
export async function extractImageWithAi(input: {
  file: File;
  label: string;
  catalog: Item[];
}): Promise<AiExtractionResult> {
  const { base64 } = await downscaleImage(input.file);
  return requestExtraction({
    images: [{ label: input.label, media_type: 'image/jpeg', data: base64 }],
    texts: [],
    // A photograph gives no deterministic text to retrieve against, so the
    // shortlist falls back to sending the catalog only if it is small enough.
    hints: [],
    catalog: input.catalog,
    programCodes: [],
    pageCount: 1,
  });
}

interface ExtractionRequest {
  images: { label: string; media_type: string; data: string }[];
  texts: { label: string; content: string }[];
  hints: string[];
  catalog: Item[];
  programCodes: string[];
  pageCount: number;
}

/**
 * Call the edge function and validate what comes back.
 *
 * The id guard here is load-bearing: every `catalog_item_id` the model returns
 * is checked against the shortlist we actually sent, so a hallucinated id is
 * discarded and the row falls back to local matching rather than silently
 * linking to the wrong product.
 */
async function requestExtraction({
  images,
  texts,
  hints,
  catalog,
  programCodes,
  pageCount,
}: ExtractionRequest): Promise<AiExtractionResult> {
  if (images.length === 0 && texts.length === 0) {
    throw new AiExtractionError({
      code: 'no_input',
      message: REQUISITION_AI_FALLBACKS.no_input,
    });
  }

  const { entries, truncated } = buildCatalogShortlist(catalog, hints);

  const { data, error } = await supabase.functions.invoke('requisition-extract', {
    body: {
      mode: 'extract',
      images,
      texts,
      catalog: entries,
      catalog_truncated: truncated,
      program_codes: programCodes,
    },
  });

  if (error) {
    // supabase-js reports non-2xx as a generic "non-2xx status code"; the real
    // code is in the response body.
    throw new AiExtractionError(await parseFunctionError(error, REQUISITION_AI_FALLBACKS));
  }

  const validIds = new Set(entries.map((e) => e.id));
  const rawRows = Array.isArray(data?.line_items) ? data.line_items : [];

  const rows: AiExtractedRow[] = rawRows.map((row: Record<string, unknown>) => {
    const proposedId = typeof row.catalog_item_id === 'string' ? row.catalog_item_id : null;
    // Discard anything not in the shortlist we sent.
    const catalogItemId = proposedId && validIds.has(proposedId) ? proposedId : null;

    return {
      source_label: String(row.source_label ?? ''),
      raw_name: String(row.raw_name ?? ''),
      product_code: (row.product_code as string | null) ?? null,
      catalog_item_id: catalogItemId,
      catalog_item_name: catalogItemId ? ((row.catalog_item_name as string | null) ?? null) : null,
      quantity: typeof row.quantity === 'number' ? row.quantity : null,
      unit: (row.unit as string | null) ?? null,
      confidence: typeof row.confidence === 'number' ? row.confidence : 0,
      notes: (row.notes as string | null) ?? null,
    };
  });

  return {
    rows: rows.filter((r) => r.raw_name.trim()),
    header: (data?.header ?? {}) as AiHeaderFields,
    warnings: Array.isArray(data?.warnings) ? data.warnings : [],
    notes: typeof data?.notes === 'string' ? data.notes : '',
    pagesRead: typeof data?.pages_read === 'number' ? data.pages_read : pageCount,
  };
}
