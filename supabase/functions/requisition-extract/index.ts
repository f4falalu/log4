/**
 * requisition-extract
 *
 * AI line-item extraction for requisition documents that deterministic parsing
 * cannot read: scans, photos of paper SRIV sheets, and PDFs whose layout defeats
 * column reconstruction.
 *
 * This is the fallback, not the default. The client only calls it when the user
 * explicitly asks, or when column-based parsing produced zero rows for a whole
 * document — spending tokens on a document that already parsed is waste.
 *
 * The reply is constrained to a JSON schema, so the client never parses free
 * text. Catalog matching is advisory: the model may propose a catalog_item_id,
 * but the client validates every id against the shortlist it sent and falls back
 * to local fuzzy matching for anything it does not recognise. That makes a
 * hallucinated id structurally harmless.
 */

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { corsHeaders } from '../_shared/cors.ts';
import {
  callVisionProvider,
  pingVisionProvider,
  ProviderError,
  type ContentPart,
  type ProviderConfig,
  type ProviderKind,
} from '../_shared/vision-provider.ts';

const DEFAULT_MODEL = 'claude-opus-5';

// Guardrails. The client enforces its own caps too; these are the backstop.
const MAX_IMAGES = 8;
const MAX_TEXT_CHARS = 120_000;
const MAX_CATALOG = 600;

// =====================================================
// RESPONSE SCHEMA
// =====================================================

const nullableString = { anyOf: [{ type: 'string' }, { type: 'null' }] };
const nullableNumber = { anyOf: [{ type: 'number' }, { type: 'null' }] };

const RESPONSE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['header', 'line_items', 'pages_read', 'warnings', 'notes'],
  properties: {
    header: {
      type: 'object',
      additionalProperties: false,
      required: [
        'program_code',
        'program_name',
        'facility_name',
        'sriv_number',
        'requisition_date',
        'required_by_date',
        'purpose',
      ],
      properties: {
        program_code: nullableString,
        program_name: nullableString,
        facility_name: nullableString,
        sriv_number: nullableString,
        requisition_date: nullableString,
        required_by_date: nullableString,
        purpose: nullableString,
      },
    },
    line_items: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: [
          'source_label',
          'raw_name',
          'product_code',
          'catalog_item_id',
          'catalog_item_name',
          'quantity',
          'unit',
          'confidence',
          'notes',
        ],
        properties: {
          source_label: { type: 'string' },
          raw_name: { type: 'string' },
          product_code: nullableString,
          // Deliberately a plain string, not an enum of catalog UUIDs: hundreds
          // of enum members bloat the schema and degrade constrained decoding.
          // The client validates instead.
          catalog_item_id: nullableString,
          catalog_item_name: nullableString,
          quantity: nullableNumber,
          unit: nullableString,
          confidence: { type: 'number' },
          notes: nullableString,
        },
      },
    },
    pages_read: { type: 'integer' },
    warnings: { type: 'array', items: { type: 'string' } },
    notes: { type: 'string' },
  },
};

// =====================================================
// PROMPT
// =====================================================

function buildSystemPrompt(hasCatalog: boolean): string {
  return [
    'You read health-programme requisition documents (store issue vouchers, program requisition sheets, stock request forms, and handwritten facility request notes) and extract their line items.',
    'A human reviews everything you return before it is saved, so flag uncertainty rather than resolving it silently.',
    '',
    'QUANTITIES',
    '- These sheets often carry several quantity columns. Return the quantity being REQUESTED.',
    '- Prefer, in order: "Quantity Requested" / "Qty Required" / "Quantity Ordered" over a bare "Quantity", and never use "Stock on Hand", "Balance", "Qty Issued", "Qty Received" or "AMC" as the requested quantity.',
    '- State in `notes` which column heading you took the quantity from.',
    '- Never invent a quantity. If you cannot read one, return null with confidence 0.',
    '- Strip thousands separators. If a number is genuinely ambiguous (e.g. "1.200"), choose the reading consistent with the other rows and add a line to `warnings`.',
    '',
    'ITEM NAMES',
    '- `raw_name` must be a verbatim transcription of what the document says. Do not normalise, expand abbreviations, or correct spelling — the client matches and audits against this text, and it has its own vocabulary layer for expanding shorthand.',
    '- Transcribe the shorthand as written: "Tabs pcm", "Inj", "Syr", "IVF R/Lactate", "Sus". Do not helpfully turn these into "Paracetamol tablets" or "Ringer\'s Lactate".',
    '',
    'HANDWRITING',
    '- Many of these documents are handwritten notes photographed on a phone, not printed forms. Read them as a person would: use the surrounding words, the drug vocabulary and the list structure to resolve unclear letters.',
    '- When a word is genuinely ambiguous, transcribe your best reading and lower `confidence` for that row. Say what the alternatives were in `notes`. Never silently pick one reading of a drug name and present it as certain.',
    '- Do not correct what you can read clearly. If the page says "Maxiron", return "Maxiron" even if "Maxolon" seems more likely — flag the doubt in `notes` instead.',
    '',
    'READ THE WHOLE PAGE',
    '- These notes routinely continue outside the main numbered list: a second column down the right-hand side, items squeezed into margins, additions below a signature, or a continuation on the reverse.',
    '- Sweep the entire image for line items before returning, and include them. Numbering may restart or continue; follow the numbers the page actually shows.',
    '- Say in `notes` where a row came from when it was not part of the main list, so a reviewer can find it on the page.',
    '',
    'ROWS TO SKIP',
    '- Totals, subtotals, section headings, signature blocks, page footers.',
    '- Repeated column headers on continuation pages.',
    '',
    hasCatalog
      ? [
          'CATALOG MATCHING',
          '- A CATALOG block is provided. When a line clearly corresponds to one entry, copy its `id` verbatim into `catalog_item_id` and its name into `catalog_item_name`.',
          '- Never invent an id. If nothing matches confidently, return null and let the human decide.',
          '- Dose and strength must agree EXACTLY. "Amoxicillin 250mg" is not "Amoxicillin 500mg" — if the strengths differ, return catalog_item_id: null and say so in `notes`. A wrong dose is a patient-safety error, not a near miss.',
        ].join('\n')
      : [
          'CATALOG MATCHING',
          '- No catalog was supplied. Always return catalog_item_id: null and catalog_item_name: null; the client matches locally.',
        ].join('\n'),
    '',
    '`source_label` must echo the label given for the image or text block the row came from.',
    '`confidence` is 0..1 for how sure you are of that row as a whole.',
  ].join('\n');
}

// =====================================================
// HELPERS
// =====================================================

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

/**
 * Read the workspace's AI configuration.
 *
 * Provider, model and base URL all live in `workspace_settings.metadata.ai`, so
 * changing model — or moving from a hosted API to a self-hosted GPU — is a
 * settings edit rather than a deploy. The API key stays in the function's env,
 * never in the database.
 *
 * Never throws: a settings lookup failure falls back to the Anthropic default
 * rather than taking the whole extraction down with it.
 */
async function resolveProvider(authHeader: string | null): Promise<ProviderConfig | null> {
  const fallback = (): ProviderConfig | null => {
    const key = Deno.env.get('ANTHROPIC_API_KEY');
    return key ? { kind: 'anthropic', model: DEFAULT_MODEL, apiKey: key } : null;
  };

  if (!authHeader) return fallback();

  try {
    const supabase = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_ANON_KEY') ?? '',
      { global: { headers: { Authorization: authHeader } } }
    );

    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return fallback();

    const { data: membership } = await supabase
      .from('workspace_members')
      .select('workspace_id')
      .eq('user_id', user.id)
      .limit(1)
      .single();
    if (!membership) return fallback();

    const { data: settings } = await supabase
      .from('workspace_settings')
      .select('metadata')
      .eq('workspace_id', membership.workspace_id)
      .maybeSingle();

    const ai = (settings?.metadata as Record<string, any> | null)?.ai ?? {};
    const kind: ProviderKind = ai.provider === 'openai_compatible'
      ? 'openai_compatible'
      : 'anthropic';

    const model = typeof ai.model_id === 'string' && ai.model_id.trim()
      ? ai.model_id.trim()
      : DEFAULT_MODEL;

    if (kind === 'openai_compatible') {
      const key = Deno.env.get('OPENAI_COMPATIBLE_API_KEY');
      const baseUrl = typeof ai.base_url === 'string' ? ai.base_url.trim() : '';
      if (!key || !baseUrl) return null;
      return { kind, model, apiKey: key, baseUrl };
    }

    return fallback() && { kind: 'anthropic', model, apiKey: Deno.env.get('ANTHROPIC_API_KEY')! };
  } catch (_err) {
    // Settings lookup is a convenience, never a hard dependency.
    return fallback();
  }
}

interface ImageInput {
  label: string;
  media_type: string;
  data: string;
}

interface TextInput {
  label: string;
  content: string;
}

interface CatalogEntry {
  id: string;
  name: string;
  code?: string;
  unit?: string;
}

// =====================================================
// HANDLER
// =====================================================

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  let model = DEFAULT_MODEL;

  try {
    const body = await req.json().catch(() => ({}));
    const mode = body.mode ?? 'extract';

    const provider = await resolveProvider(req.headers.get('Authorization'));
    if (!provider) {
      return json(
        {
          error: 'provider_not_configured',
          message:
            'No AI provider is configured. Either set ANTHROPIC_API_KEY, or choose an ' +
            'OpenAI-compatible provider in Settings → AI and set OPENAI_COMPATIBLE_API_KEY ' +
            'plus a base URL.',
        },
        503
      );
    }
    model = provider.model;

    // --- Connectivity probe, shared with the AI Configuration settings page ---
    if (mode === 'ping') {
      const probe = await pingVisionProvider(provider);
      return json({ ...probe, provider: provider.kind });
    }

    // --- Inputs --------------------------------------------------------------
    const images = (Array.isArray(body.images) ? body.images : []).slice(
      0,
      MAX_IMAGES
    ) as ImageInput[];
    const texts = (Array.isArray(body.texts) ? body.texts : []) as TextInput[];
    const catalog = (Array.isArray(body.catalog) ? body.catalog : []).slice(
      0,
      MAX_CATALOG
    ) as CatalogEntry[];
    const catalogTruncated = Boolean(body.catalog_truncated) ||
      (Array.isArray(body.catalog) && body.catalog.length > MAX_CATALOG);

    if (images.length === 0 && texts.length === 0) {
      return json(
        { error: 'no_input', message: 'Provide at least one image or text block to extract.' },
        400
      );
    }

    const warnings: string[] = [];

    // Truncate text rather than rejecting: a partial read the human can review
    // beats a hard failure on an oversized document.
    let textBudget = MAX_TEXT_CHARS;
    const content: Record<string, unknown>[] = [];

    for (const image of images) {
      if (typeof image?.data !== 'string' || !image.data) continue;
      content.push({
        type: 'image',
        source: {
          type: 'base64',
          media_type: image.media_type === 'image/png' ? 'image/png' : 'image/jpeg',
          data: image.data,
        },
      });
      content.push({ type: 'text', text: `(the image above is: ${image.label})` });
    }

    for (const block of texts) {
      if (typeof block?.content !== 'string' || !block.content) continue;
      if (textBudget <= 0) {
        warnings.push(`Text from "${block.label}" was omitted: total input size limit reached.`);
        continue;
      }
      const slice = block.content.slice(0, textBudget);
      if (slice.length < block.content.length) {
        warnings.push(`Text from "${block.label}" was truncated at ${textBudget} characters.`);
      }
      textBudget -= slice.length;
      content.push({ type: 'text', text: `--- SOURCE: ${block.label} ---\n${slice}` });
    }

    if (content.length === 0) {
      return json(
        { error: 'no_input', message: 'The supplied images and text blocks were all empty.' },
        400
      );
    }

    if (catalog.length > 0) {
      const lines = catalog
        .map((c) => `${c.id}\t${c.name}${c.code ? `\t${c.code}` : ''}${c.unit ? `\t${c.unit}` : ''}`)
        .join('\n');
      content.push({
        type: 'text',
        text: `--- CATALOG (id, name, code, unit) ---\n${lines}`,
      });
      if (catalogTruncated) {
        warnings.push('The catalog sent to the model was truncated; some items may not be matched.');
      }
    }

    // The provider layer serialises `content` for whichever wire format is in
    // use and normalises how the reply reports trouble — see _shared/vision-provider.ts.
    const reply = await callVisionProvider(
      provider,
      buildSystemPrompt(catalog.length > 0),
      content as ContentPart[],
      RESPONSE_SCHEMA
    );

    // Check the outcome before touching the body — a refusal has no usable one.
    if (reply.finish === 'refusal') {
      return json(
        {
          error: 'refusal',
          message:
            'The model declined to read this document. Try a clearer scan, or enter the items manually.',
        },
        422
      );
    }

    if (!reply.text.trim()) {
      return json(
        {
          error: 'empty_response',
          message: `The model returned no extraction (finished: ${reply.finish}).`,
        },
        502
      );
    }

    // A truncated reply is usually unparseable JSON, and saying so is more use
    // than "malformed JSON" — the fix is a smaller document, not a retry.
    if (reply.finish === 'length') {
      warnings.push(
        'The model hit its output limit; some line items may be missing. Split the document if rows are absent.'
      );
    }

    let parsed: Record<string, any>;
    try {
      parsed = JSON.parse(reply.text);
    } catch (_err) {
      return json(
        {
          error: 'invalid_response',
          message: reply.finish === 'length'
            ? 'The model ran out of output space part-way through. Split the document and try again.'
            : `The model returned malformed JSON (json mode: ${reply.jsonMode}).`,
        },
        502
      );
    }

    const lineItems = Array.isArray(parsed.line_items) ? parsed.line_items : [];
    if (lineItems.length === 0) {
      return json(
        {
          error: 'no_line_items',
          message:
            'No line items could be read from this document. Try a clearer image, or enter the items manually.',
          warnings: [...warnings, ...(parsed.warnings ?? [])],
        },
        422
      );
    }

    return json({
      header: parsed.header ?? {},
      line_items: lineItems,
      pages_read: parsed.pages_read ?? images.length + texts.length,
      warnings: [...warnings, ...(Array.isArray(parsed.warnings) ? parsed.warnings : [])],
      notes: parsed.notes ?? '',
      model,
      catalog_size: catalog.length,
      provider: provider.kind,
      // Which rung of the JSON ladder worked. Worth surfacing: a backend stuck
      // on 'prompt_only' is one schema violation away from a parse failure.
      json_mode: reply.jsonMode,
    });
  } catch (error) {
    // ProviderError carries the upstream HTTP status, so the branches below
    // behave the same whichever provider produced the failure.
    const status = (error as { status?: number })?.status;
    const message = (error as Error)?.message ?? 'Unknown error';
    const detail = error instanceof ProviderError ? error.detail : '';
    console.error('requisition-extract failed:', { status, message, detail });

    if (status === 429) {
      return json(
        { error: 'rate_limited', message: 'AI provider rate limit reached. Try again shortly.' },
        429
      );
    }
    if (status === 413) {
      return json(
        { error: 'input_too_large', message: 'The document is too large to send in one request.' },
        413
      );
    }
    if (status === 404) {
      return json(
        {
          error: 'unknown_model',
          message: `The provider does not recognise the model "${model}". Check the model selected in AI Configuration.`,
        },
        400
      );
    }
    if (status === 401 || status === 403) {
      // Our key, not the caller's — surface as a bad gateway, not an auth failure.
      return json(
        {
          error: 'provider_auth_failed',
          message: 'The configured ANTHROPIC_API_KEY was rejected. Check the project secret.',
        },
        502
      );
    }

    return json({ error: 'extraction_failed', message }, 500);
  }
});
