/**
 * One vision-model call, two providers behind it.
 *
 * The point of this module is that swapping models is a configuration change,
 * not a code change. Two things make that work:
 *
 *   1. A neutral content model (`ContentPart`). Callers describe what they are
 *      sending — images and text — and each provider serialises it its own way.
 *      Anthropic wants `{type:'image', source:{type:'base64',…}}`; the OpenAI
 *      wire format wants `{type:'image_url', image_url:{url:'data:…'}}`.
 *
 *   2. One `openai_compatible` branch covering many backends. Together,
 *      OpenRouter, DeepInfra, Fireworks, Groq, vLLM and Ollama all expose
 *      `/v1/chat/completions` with `image_url` parts, so a base-URL change moves
 *      between them — including from a hosted API to a self-hosted GPU, which is
 *      the escape hatch if sending health records off-network stops being
 *      acceptable.
 *
 * `ProviderReply.finish` is normalised because the two wire formats disagree on
 * how they report trouble: Anthropic has `stop_reason: 'refusal'`, the OpenAI
 * format has `finish_reason: 'content_filter'`. Callers should not have to know.
 */

export type ProviderKind = 'anthropic' | 'openai_compatible';

export interface ProviderConfig {
  kind: ProviderKind;
  model: string;
  apiKey: string;
  /** Required for `openai_compatible`, e.g. `https://api.together.xyz/v1`. */
  baseUrl?: string;
}

export type ContentPart =
  | { type: 'image'; mediaType: string; data: string }
  | { type: 'text'; text: string };

export interface ProviderReply {
  text: string;
  /**
   * Normalised outcome:
   *   stop     — the model finished on its own
   *   length   — hit the token cap, so the JSON is probably truncated
   *   refusal  — declined to answer, or was content-filtered
   *   other    — finished for a reason we do not model
   */
  finish: 'stop' | 'length' | 'refusal' | 'other';
  /** How the structured output was obtained, for diagnostics. */
  jsonMode: 'json_schema' | 'json_object' | 'prompt_only' | 'native';
}

export class ProviderError extends Error {
  readonly status: number;
  readonly detail: string;
  constructor(status: number, message: string, detail = '') {
    super(message);
    this.name = 'ProviderError';
    this.status = status;
    this.detail = detail;
  }
}

const MAX_OUTPUT_TOKENS = 16000;

// =====================================================
// ANTHROPIC
// =====================================================

function toAnthropicContent(parts: ContentPart[]): Record<string, unknown>[] {
  return parts.map((part) =>
    part.type === 'image'
      ? {
          type: 'image',
          source: {
            type: 'base64',
            media_type: part.mediaType === 'image/png' ? 'image/png' : 'image/jpeg',
            data: part.data,
          },
        }
      : { type: 'text', text: part.text },
  );
}

async function callAnthropic(
  config: ProviderConfig,
  system: string,
  parts: ContentPart[],
  schema: Record<string, unknown>,
): Promise<ProviderReply> {
  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': config.apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: config.model,
      max_tokens: MAX_OUTPUT_TOKENS,
      system,
      messages: [{ role: 'user', content: toAnthropicContent(parts) }],
      // Constrains the reply to the schema, so the client never parses prose.
      output_config: { format: { type: 'json_schema', schema } },
    }),
  });

  if (!response.ok) {
    throw new ProviderError(
      response.status,
      'The AI provider rejected the request.',
      await response.text().catch(() => ''),
    );
  }

  const body = await response.json();
  const textBlock = (body.content ?? []).find(
    (block: { type?: string }) => block?.type === 'text',
  ) as { text?: string } | undefined;

  return {
    text: textBlock?.text ?? '',
    finish:
      body.stop_reason === 'refusal'
        ? 'refusal'
        : body.stop_reason === 'max_tokens'
          ? 'length'
          : body.stop_reason === 'end_turn'
            ? 'stop'
            : 'other',
    jsonMode: 'native',
  };
}

// =====================================================
// OPENAI-COMPATIBLE
// =====================================================

function toOpenAiContent(parts: ContentPart[]): Record<string, unknown>[] {
  return parts.map((part) =>
    part.type === 'image'
      ? {
          type: 'image_url',
          // Data URL rather than a hosted link: these images are transient and
          // uploading them somewhere first would be a second place they leak.
          image_url: { url: `data:${part.mediaType};base64,${part.data}` },
        }
      : { type: 'text', text: part.text },
  );
}

/** JSON-shaping attempts, most reliable first. See callOpenAiCompatible. */
type JsonAttempt = { mode: ProviderReply['jsonMode']; body: Record<string, unknown> };

function jsonAttempts(
  config: ProviderConfig,
  system: string,
  parts: ContentPart[],
  schema: Record<string, unknown>,
): JsonAttempt[] {
  const messages = (systemText: string) => [
    { role: 'system', content: systemText },
    { role: 'user', content: toOpenAiContent(parts) },
  ];
  const base = { model: config.model, max_tokens: MAX_OUTPUT_TOKENS };

  // Spelling the schema out in the prompt is what makes the weaker two rungs
  // usable: without a grammar to constrain decoding, the only remaining lever is
  // telling the model exactly what shape to produce.
  const withSchemaInPrompt =
    `${system}\n\nReply with a single JSON object and nothing else — no prose, no ` +
    `markdown fences. It must conform to this JSON Schema:\n${JSON.stringify(schema)}`;

  return [
    {
      mode: 'json_schema',
      body: {
        ...base,
        messages: messages(system),
        response_format: {
          type: 'json_schema',
          json_schema: { name: 'requisition_extraction', schema, strict: true },
        },
      },
    },
    {
      mode: 'json_object',
      body: {
        ...base,
        messages: messages(withSchemaInPrompt),
        response_format: { type: 'json_object' },
      },
    },
    { mode: 'prompt_only', body: { ...base, messages: messages(withSchemaInPrompt) } },
  ];
}

/**
 * Strip a markdown fence, which models add freely once decoding is unconstrained.
 *
 * Only needed on the lower two rungs, but applied always — a fence never appears
 * in valid JSON, so removing one cannot corrupt a good reply.
 */
function unfence(text: string): string {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  return (fenced ? fenced[1] : text).trim();
}

/**
 * Call an OpenAI-compatible endpoint, degrading how hard we constrain the JSON.
 *
 * Structured-output support varies by provider AND by model on the same
 * provider, and an unsupported `response_format` comes back as a 400 rather than
 * being ignored. So each rung is tried in turn: native schema, then JSON mode
 * with the schema in the prompt, then prompt only. A 400 means "this backend
 * cannot do that" and we step down; any other status is a real failure and stops
 * the ladder, because retrying a 401 or a 429 with a weaker request is pointless.
 */
async function callOpenAiCompatible(
  config: ProviderConfig,
  system: string,
  parts: ContentPart[],
  schema: Record<string, unknown>,
): Promise<ProviderReply> {
  if (!config.baseUrl) {
    throw new ProviderError(
      500,
      'No base URL is configured for the AI provider. Set it in Settings → AI.',
    );
  }

  const url = `${config.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  let lastDetail = '';

  for (const attempt of jsonAttempts(config, system, parts, schema)) {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify(attempt.body),
    });

    if (response.status === 400) {
      // Most likely this backend does not support this response_format. Step down.
      lastDetail = await response.text().catch(() => '');
      continue;
    }

    if (!response.ok) {
      throw new ProviderError(
        response.status,
        'The AI provider rejected the request.',
        await response.text().catch(() => ''),
      );
    }

    const body = await response.json();
    const choice = body.choices?.[0];
    const reason = choice?.finish_reason;

    return {
      text: unfence(choice?.message?.content ?? ''),
      finish:
        reason === 'content_filter'
          ? 'refusal'
          : reason === 'length'
            ? 'length'
            : reason === 'stop'
              ? 'stop'
              : 'other',
      jsonMode: attempt.mode,
    };
  }

  throw new ProviderError(
    400,
    'The AI provider rejected every request format we can produce. Check the model id and base URL in Settings → AI.',
    lastDetail,
  );
}

// =====================================================
// PUBLIC
// =====================================================

export function callVisionProvider(
  config: ProviderConfig,
  system: string,
  parts: ContentPart[],
  schema: Record<string, unknown>,
): Promise<ProviderReply> {
  return config.kind === 'anthropic'
    ? callAnthropic(config, system, parts, schema)
    : callOpenAiCompatible(config, system, parts, schema);
}

/**
 * Cheapest possible round trip, for the settings page to prove the credentials
 * and endpoint work before anyone relies on them.
 */
export async function pingVisionProvider(
  config: ProviderConfig,
): Promise<{ ok: true; model: string; finish: string }> {
  const prompt = 'Reply with the single word: ok';

  if (config.kind === 'anthropic') {
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': config.apiKey,
        'anthropic-version': '2023-06-01',
      },
      // Thinking is on by default on current models, so the budget must cover it
      // plus the reply or the response truncates before any text lands.
      body: JSON.stringify({
        model: config.model,
        max_tokens: 1024,
        messages: [{ role: 'user', content: prompt }],
      }),
    });
    if (!response.ok) {
      throw new ProviderError(
        response.status,
        'The AI provider rejected the request.',
        await response.text().catch(() => ''),
      );
    }
    const body = await response.json();
    return { ok: true, model: config.model, finish: body.stop_reason ?? 'unknown' };
  }

  if (!config.baseUrl) {
    throw new ProviderError(
      500,
      'No base URL is configured for the AI provider. Set it in Settings → AI.',
    );
  }

  const response = await fetch(`${config.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.apiKey}`,
    },
    body: JSON.stringify({
      model: config.model,
      max_tokens: 16,
      messages: [{ role: 'user', content: prompt }],
    }),
  });
  if (!response.ok) {
    throw new ProviderError(
      response.status,
      'The AI provider rejected the request.',
      await response.text().catch(() => ''),
    );
  }
  const body = await response.json();
  return {
    ok: true,
    model: config.model,
    finish: body.choices?.[0]?.finish_reason ?? 'unknown',
  };
}
