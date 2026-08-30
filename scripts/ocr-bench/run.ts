/**
 * OCR / vision-model bake-off.
 *
 * Answers one question with evidence: which model reads *our* documents. Every
 * published document-parsing benchmark is printed text — OmniDocBench,
 * olmOCR-bench and friends measure layout, tables and formulas. None of them
 * contain a Nigerian PHC requisition written by hand in ballpoint, and a model
 * that tops those tables can still return nothing usable here.
 *
 * Deliberately standalone rather than routed through the app:
 *
 *   - Supabase edge functions cannot reach a model running on localhost, so
 *     evaluating a local Ollama through the product is impossible.
 *   - Comparing six models should not require six deploys.
 *   - It calls providers directly, so a bad model id fails here in seconds
 *     instead of in front of an operator.
 *
 * Usage:
 *   npx tsx scripts/ocr-bench/run.ts --config scripts/ocr-bench/models.json
 *   npx tsx scripts/ocr-bench/run.ts --only qwen-72b --docs sriv-54687
 *
 * Credentials come from the environment, never the config file:
 *   OPENAI_COMPATIBLE_API_KEY, ANTHROPIC_API_KEY
 *
 * Images are NOT committed. Drop the photo into each fixture folder as
 * `page.jpg`; `expected.json` is committed, the image is not. These are real
 * health-facility documents with names and signatures on them.
 */

import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  formatReport,
  scoreDocument,
  type BenchExpectation,
  type BenchItem,
  type ModelRun,
} from './score';

const FIXTURES = resolve(import.meta.dirname ?? __dirname, 'fixtures');

/** Extensions tried for a fixture's page image, in order. */
const IMAGE_NAMES = ['page.jpg', 'page.jpeg', 'page.png', 'page.webp'];

/**
 * Per-request ceiling.
 *
 * Generous enough for a 72B model on a full-page photo (tens of seconds), but
 * bounded — without it, an endpoint that is simply not listening takes over
 * three minutes to fail, which makes comparing six models unbearable. Override
 * with --timeout for a slow local model on CPU.
 */
const DEFAULT_TIMEOUT_MS = 120_000;
let timeoutMs = DEFAULT_TIMEOUT_MS;

interface ModelSpec {
  /** Short name used on the command line and in the report. */
  id: string;
  provider: 'anthropic' | 'openai_compatible';
  /** Model id exactly as the provider names it. */
  model: string;
  /** Required for openai_compatible, e.g. https://api.together.xyz/v1 */
  baseUrl?: string;
}

// =====================================================
// PROMPT
// =====================================================

/**
 * Kept close to the edge function's prompt on purpose.
 *
 * If the bake-off asked differently from production, its ranking would not
 * transfer. The one difference is that no catalog is sent: this measures reading,
 * not matching, and supplying a candidate list would let a weak reader score well
 * by guessing from it.
 */
const SYSTEM_PROMPT = [
  'You read health-programme requisition documents and extract their line items.',
  'Many are handwritten notes photographed on a phone, or printed forms filled in by hand.',
  '',
  'Return JSON only: {"line_items":[{"raw_name":string,"quantity":number|null,"unit":string|null,"confidence":number}]}',
  '',
  'RULES',
  '- `raw_name` verbatim as written. Do not expand abbreviations (keep "Tabs pcm", "Inj", "IVF R/Lactate").',
  '- `quantity` is the amount REQUESTED. Never a dose: in "Tabs Ciproxin 500mg" with no count, quantity is null.',
  '- Where a range is written ("40 or 50", "4 or 5 packet"), return the lower bound.',
  '- Read the WHOLE page. These notes continue in right-hand margins, below signature blocks, and in second columns. Include those rows.',
  '- Skip totals, headings, signature blocks and column headers.',
  '- Never invent a row. If you cannot read one, omit it rather than guessing.',
].join('\n');

// =====================================================
// PROVIDERS
// =====================================================

interface RawReply {
  text: string;
  ms: number;
}

async function callOpenAiCompatible(
  spec: ModelSpec,
  imageBase64: string,
  mediaType: string,
): Promise<RawReply> {
  const key = process.env.OPENAI_COMPATIBLE_API_KEY;
  if (!key) throw new Error('OPENAI_COMPATIBLE_API_KEY is not set');
  if (!spec.baseUrl) throw new Error(`${spec.id}: baseUrl is required for openai_compatible`);

  const started = Date.now();
  const response = await fetch(`${spec.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
    method: 'POST',
    signal: AbortSignal.timeout(timeoutMs),
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model: spec.model,
      max_tokens: 8000,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        {
          role: 'user',
          content: [
            { type: 'image_url', image_url: { url: `data:${mediaType};base64,${imageBase64}` } },
            { type: 'text', text: 'Extract every line item from this document.' },
          ],
        },
      ],
      // json_object rather than json_schema: support for schemas varies by
      // provider and model, and the harness must not fail to run for a reason
      // that has nothing to do with how well the model reads.
      response_format: { type: 'json_object' },
    }),
  });

  if (!response.ok) {
    throw new Error(`${response.status} ${await response.text().catch(() => '')}`.slice(0, 300));
  }

  const body = await response.json();
  return { text: body.choices?.[0]?.message?.content ?? '', ms: Date.now() - started };
}

async function callAnthropic(
  spec: ModelSpec,
  imageBase64: string,
  mediaType: string,
): Promise<RawReply> {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw new Error('ANTHROPIC_API_KEY is not set');

  const started = Date.now();
  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    signal: AbortSignal.timeout(timeoutMs),
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': key,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: spec.model,
      max_tokens: 8000,
      system: SYSTEM_PROMPT,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: mediaType, data: imageBase64 } },
            { type: 'text', text: 'Extract every line item from this document.' },
          ],
        },
      ],
    }),
  });

  if (!response.ok) {
    throw new Error(`${response.status} ${await response.text().catch(() => '')}`.slice(0, 300));
  }

  const body = await response.json();
  const text = (body.content ?? []).find((b: { type?: string }) => b?.type === 'text')?.text ?? '';
  return { text, ms: Date.now() - started };
}

// =====================================================
// PARSING
// =====================================================

/** Strip a markdown fence — models add them freely in JSON mode. */
function unfence(text: string): string {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  return (fenced ? fenced[1] : text).trim();
}

/**
 * Pull line items out of whatever shape came back.
 *
 * Tolerant on purpose: a model that reads the page perfectly but nests its
 * answer under `items` instead of `line_items` should not score zero. Being
 * strict here would measure instruction-following, which the edge function's
 * schema handles, rather than reading.
 */
export function parseItems(text: string): BenchItem[] {
  const parsed = JSON.parse(unfence(text));
  const rows =
    parsed.line_items ?? parsed.items ?? parsed.lineItems ?? (Array.isArray(parsed) ? parsed : []);
  if (!Array.isArray(rows)) return [];

  return rows
    .map((row: Record<string, unknown>): BenchItem => {
      const name = row.raw_name ?? row.name ?? row.description ?? row.item ?? '';
      const rawQty = row.quantity ?? row.qty ?? row.units ?? null;
      const quantity =
        typeof rawQty === 'number'
          ? rawQty
          : typeof rawQty === 'string' && rawQty.trim() !== '' && !Number.isNaN(Number(rawQty))
            ? Number(rawQty)
            : null;
      return {
        name: String(name).trim(),
        quantity,
        unit: typeof row.unit === 'string' ? row.unit : null,
      };
    })
    .filter((row) => row.name !== '');
}

// =====================================================
// FIXTURES
// =====================================================

interface Fixture {
  expectation: BenchExpectation;
  imageBase64: string;
  mediaType: string;
}

function loadFixtures(only: string[]): Fixture[] {
  if (!existsSync(FIXTURES)) throw new Error(`No fixtures directory at ${FIXTURES}`);

  const fixtures: Fixture[] = [];
  const skipped: string[] = [];

  for (const dir of readdirSync(FIXTURES, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    if (only.length > 0 && !only.includes(dir.name)) continue;

    const folder = join(FIXTURES, dir.name);
    const expectedPath = join(folder, 'expected.json');
    if (!existsSync(expectedPath)) continue;

    const imageName = IMAGE_NAMES.find((name) => existsSync(join(folder, name)));
    if (!imageName) {
      // Ground truth is committed; the images are not, because they are real
      // health-facility documents carrying names and signatures.
      skipped.push(dir.name);
      continue;
    }

    fixtures.push({
      expectation: JSON.parse(readFileSync(expectedPath, 'utf8')) as BenchExpectation,
      imageBase64: readFileSync(join(folder, imageName)).toString('base64'),
      mediaType: imageName.endsWith('.png')
        ? 'image/png'
        : imageName.endsWith('.webp')
          ? 'image/webp'
          : 'image/jpeg',
    });
  }

  if (skipped.length > 0) {
    console.warn(
      `Skipped (no page image): ${skipped.join(', ')}\n` +
        `  Drop the photo in as scripts/ocr-bench/fixtures/<id>/page.jpg — images are gitignored.\n`,
    );
  }

  return fixtures;
}

// =====================================================
// MAIN
// =====================================================

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

async function main() {
  const configPath = arg('config') ?? join(FIXTURES, '..', 'models.json');
  if (!existsSync(configPath)) {
    console.error(
      `No model config at ${configPath}.\n` +
        `Copy models.example.json to models.json and edit it.`,
    );
    process.exit(1);
  }

  const specs = JSON.parse(readFileSync(configPath, 'utf8')) as ModelSpec[];
  timeoutMs = Number(arg('timeout') ?? DEFAULT_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS;
  const onlyModels = (arg('only') ?? '').split(',').filter(Boolean);
  const onlyDocs = (arg('docs') ?? '').split(',').filter(Boolean);

  const selected = onlyModels.length > 0 ? specs.filter((s) => onlyModels.includes(s.id)) : specs;
  const fixtures = loadFixtures(onlyDocs);

  if (fixtures.length === 0) {
    console.error('No fixtures with images to run against.');
    process.exit(1);
  }
  if (selected.length === 0) {
    console.error('No models selected.');
    process.exit(1);
  }

  console.log(`${selected.length} model(s) x ${fixtures.length} document(s)\n`);
  const runs: ModelRun[] = [];

  for (const spec of selected) {
    const run: ModelRun = {
      model: spec.id,
      provider: spec.provider,
      scores: [],
      latencyMs: [],
      failures: [],
    };

    for (const fixture of fixtures) {
      const label = `${spec.id} / ${fixture.expectation.id}`;
      try {
        const reply =
          spec.provider === 'anthropic'
            ? await callAnthropic(spec, fixture.imageBase64, fixture.mediaType)
            : await callOpenAiCompatible(spec, fixture.imageBase64, fixture.mediaType);

        const items = parseItems(reply.text);
        const score = scoreDocument(fixture.expectation, items);
        run.scores.push(score);
        run.latencyMs.push(reply.ms);

        console.log(
          `  ${label}: ${items.length} items, ` +
            `recall ${Math.round(score.itemRecall * 100)}%, ` +
            `qty ${Math.round(score.quantityAccuracy * 100)}%, ` +
            `${reply.ms}ms`,
        );
        if (score.missed.length > 0) console.log(`      missed: ${score.missed.join(', ')}`);
        if (score.wrongQuantities.length > 0) {
          console.log(`      wrong qty: ${score.wrongQuantities.join('; ')}`);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        run.failures.push({ documentId: fixture.expectation.id, message });
        console.log(`  ${label}: FAILED — ${message}`);
      }
    }

    runs.push(run);
    console.log('');
  }

  console.log(formatReport(runs));
  console.log(
    '\nqty is the column that matters: a misread name reaches a human through catalog\n' +
      'matching, a misread quantity ships the wrong amount of medicine.',
  );
}

// Only run when invoked directly, so the parser above stays importable by tests.
if (process.argv[1] && process.argv[1].includes('ocr-bench')) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
