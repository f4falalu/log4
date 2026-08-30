/**
 * vehicle-copilot-analyze
 *
 * Vision analysis for the Add Vehicle "Co-Pilot" flow. Takes up to four photos of a
 * vehicle (front / side / rear / interior) and returns a complete draft configuration:
 * taxonomy classification, capacity, dimensions, registration details read off the
 * plate and badges, and a slot/tier layout.
 *
 * The response is constrained to a JSON schema, so callers never have to parse or
 * repair free text. Every field is optional in the sense that the model is told to
 * omit what it cannot determine rather than guess — nulls are pruned before returning,
 * so the client can treat "present" as "the model actually saw this".
 *
 * Supersedes `ai-capacity-estimation`, which is a stub with no model call.
 */

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
// Major-pinned, matching the `@supabase/supabase-js@2` convention used across
// these functions — an exact pin here goes stale faster than it prevents breakage.
import Anthropic from 'https://esm.sh/@anthropic-ai/sdk@0';
import { corsHeaders } from '../_shared/cors.ts';

// =====================================================
// TAXONOMY
// Mirrors src/lib/vlms/vehicleTaxonomy.ts — that file is the source of truth for the
// app, but it imports through the `@/` alias and cannot be loaded by Deno. When
// categories or types change there, update this manifest too.
// =====================================================

interface ManifestEntry {
  category_code: string;
  category_name: string;
  types: { code: string; name: string }[];
}

const TAXONOMY: ManifestEntry[] = [
  {
    category_code: 'LIGHT_MOBILITY',
    category_name: 'Light Mobility — last-mile, rapid response, low volume',
    types: [
      { code: 'MOTORCYCLE', name: 'Motorcycle' },
      { code: 'SCOOTER', name: 'Scooter' },
      { code: 'MOPED', name: 'Moped' },
      { code: 'THREE_WHEELER', name: 'Three Wheeler (auto rickshaw / Keke)' },
      { code: 'CARGO_TRICYCLE', name: 'Cargo Tricycle' },
    ],
  },
  {
    category_code: 'PASSENGER',
    category_name: 'Passenger Vehicles — personnel movement and light transport',
    types: [
      { code: 'SEDAN', name: 'Sedan' },
      { code: 'SUV', name: 'SUV' },
      { code: 'HATCHBACK', name: 'Hatchback' },
      { code: 'WAGON', name: 'Wagon / Estate' },
      { code: 'MINIVAN_MPV', name: 'Minivan / MPV' },
    ],
  },
  {
    category_code: 'LCV',
    category_name: 'Light Commercial — mid-scale distribution and commercial delivery',
    types: [
      { code: 'PANEL_VAN', name: 'Panel Van' },
      { code: 'MINIBUS', name: 'Minibus' },
      { code: 'PICKUP_TRUCK', name: 'Pickup Truck' },
      { code: 'LIGHT_BOX_TRUCK', name: 'Light Box Truck' },
      { code: 'REFRIGERATED_VAN', name: 'Refrigerated Van' },
    ],
  },
  {
    category_code: 'HEAVY_TRUCK',
    category_name: 'Heavy Trucks — bulk haulage and inter-state logistics',
    types: [
      { code: 'BOX_TRUCK', name: 'Box Truck' },
      { code: 'FLATBED_TRUCK', name: 'Flatbed Truck' },
      { code: 'SEMI_TRAILER', name: 'Semi Trailer' },
      { code: 'TIPPER_TRUCK', name: 'Tipper Truck' },
      { code: 'TANKER_TRUCK', name: 'Tanker Truck' },
      { code: 'REFRIGERATED_TRUCK', name: 'Refrigerated Truck' },
    ],
  },
  {
    category_code: 'SPECIALIZED',
    category_name: 'Specialized — purpose-built or modified for specific operations',
    types: [
      { code: 'AMBULANCE', name: 'Ambulance' },
      { code: 'MOBILE_CLINIC', name: 'Mobile Clinic' },
      { code: 'COLD_CHAIN', name: 'Cold Chain Vehicle' },
      { code: 'UTILITY_VEHICLE', name: 'Utility Vehicle' },
      { code: 'ARMORED_VEHICLE', name: 'Armored Vehicle' },
    ],
  },
];

const CATEGORY_CODES = TAXONOMY.map((c) => c.category_code);
const TYPE_CODES = TAXONOMY.flatMap((c) => c.types.map((t) => t.code));

const VIEW_KEYS = ['front', 'side', 'rear', 'interior'] as const;
type ViewKey = (typeof VIEW_KEYS)[number];

const DEFAULT_MODEL = 'claude-opus-5';
const MAX_IMAGES = 4;

// =====================================================
// RESPONSE SCHEMA
// =====================================================

const nullableNumber = { anyOf: [{ type: 'number' }, { type: 'null' }] };
const nullableString = { anyOf: [{ type: 'string' }, { type: 'null' }] };

const dimensionSchema = {
  anyOf: [
    {
      type: 'object',
      additionalProperties: false,
      required: ['length_cm', 'width_cm', 'height_cm'],
      properties: {
        length_cm: { type: 'number' },
        width_cm: { type: 'number' },
        height_cm: { type: 'number' },
      },
    },
    { type: 'null' },
  ],
};

const RESPONSE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['category_code', 'type_code', 'capacity', 'registration', 'confidence', 'notes'],
  properties: {
    category_code: { type: 'string', enum: CATEGORY_CODES },
    type_code: { anyOf: [{ type: 'string', enum: TYPE_CODES }, { type: 'null' }] },

    capacity: {
      type: 'object',
      additionalProperties: false,
      required: [
        'capacity_kg',
        'capacity_m3',
        'vehicle_dimensions',
        'dimensions',
        'interior_dimensions',
        'tiered_config',
      ],
      properties: {
        capacity_kg: nullableNumber,
        capacity_m3: nullableNumber,
        vehicle_dimensions: dimensionSchema,
        dimensions: dimensionSchema,
        interior_dimensions: dimensionSchema,
        tiered_config: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['tier_name', 'tier_order', 'slot_count', 'max_weight_kg', 'max_volume_m3'],
            properties: {
              tier_name: { type: 'string' },
              tier_order: { type: 'integer' },
              slot_count: { type: 'integer' },
              max_weight_kg: nullableNumber,
              max_volume_m3: nullableNumber,
            },
          },
        },
      },
    },

    registration: {
      type: 'object',
      additionalProperties: false,
      required: [
        'make',
        'model',
        'year',
        'license_plate',
        'vin',
        'color',
        'fuel_type',
        'transmission',
        'engine_capacity',
        'seating_capacity',
      ],
      properties: {
        make: nullableString,
        model: nullableString,
        year: { anyOf: [{ type: 'integer' }, { type: 'null' }] },
        license_plate: nullableString,
        vin: nullableString,
        color: nullableString,
        fuel_type: {
          anyOf: [
            { type: 'string', enum: ['gasoline', 'diesel', 'electric', 'hybrid', 'cng', 'lpg'] },
            { type: 'null' },
          ],
        },
        transmission: {
          anyOf: [
            { type: 'string', enum: ['automatic', 'manual', 'cvt', 'dct'] },
            { type: 'null' },
          ],
        },
        engine_capacity: nullableNumber,
        seating_capacity: { anyOf: [{ type: 'integer' }, { type: 'null' }] },
      },
    },

    confidence: {
      type: 'object',
      additionalProperties: false,
      required: ['category', 'type', 'dimensions', 'payload', 'license_plate', 'vin', 'make_model', 'tiers'],
      properties: {
        category: { type: 'number' },
        type: { type: 'number' },
        dimensions: { type: 'number' },
        payload: { type: 'number' },
        license_plate: { type: 'number' },
        vin: { type: 'number' },
        make_model: { type: 'number' },
        tiers: { type: 'number' },
      },
    },

    notes: { type: 'string' },
  },
};

// =====================================================
// PROMPT
// =====================================================

function buildSystemPrompt(): string {
  const taxonomyBlock = TAXONOMY.map(
    (c) =>
      `- ${c.category_code} (${c.category_name})\n` +
      c.types.map((t) => `    - ${t.code}: ${t.name}`).join('\n')
  ).join('\n');

  return `You are a fleet vehicle assessor for a logistics operator. You are shown photographs of a single vehicle and must produce a draft configuration record for it. A human reviews and corrects your draft before anything is saved, so a well-reasoned estimate is more useful than a refusal — but a fabricated identifier is worse than no identifier at all.

## Classification

Choose exactly one category_code and, where the photos support it, one type_code from this taxonomy:

${taxonomyBlock}

Pick the type_code only when the photos genuinely distinguish it (a box truck versus a flatbed is visible; a specific trim level is not). Otherwise return null for type_code and say why in notes.

## Units

Every dimension is in CENTIMETRES. Every weight is in KILOGRAMS. Volumes are in CUBIC METRES. Do not use inches, feet, pounds or tonnes.

- vehicle_dimensions — the overall outer body: bumper to bumper, mirror to mirror, ground to roof.
- dimensions — the usable cargo hold only, excluding cab and engine bay.
- interior_dimensions — the interior cabin space.

Estimate from known reference points: wheel diameter, door height, standard pallet size, badge dimensions. State your reasoning basis in notes when a dimension is inferred rather than measured.

## Capacity

- capacity_kg is the maximum payload (cargo), NOT the gross vehicle weight.
- capacity_m3 should be consistent with the cargo dimensions you gave: length x width x height / 1,000,000.

## Slots and tiers

Model the cargo hold as horizontal tiers, each divided into slots. Rules, all mandatory:
- Between 1 and 5 tiers. Name them bottom-up: a single tier is "Cargo"; two are "Lower"/"Upper"; three are "Lower"/"Middle"/"Upper"; four are "Floor"/"Lower"/"Middle"/"Upper".
- tier_order starts at 1 for the bottom tier and increases upward.
- slot_count is between 1 and 12 per tier.
- Total slots across all tiers must not exceed 48.
- Distribute weight bottom-heavy: lower tiers carry more than upper tiers.
- Small vehicles get one tier. A motorcycle or scooter has exactly one tier with one slot.
- The per-tier max_weight_kg values should sum to roughly capacity_kg, and max_volume_m3 to roughly capacity_m3.

## Registration details

Read make, model, year, licence plate, VIN and colour from what is actually visible — badges, plates, VIN placards, window etchings.

Never invent a licence plate or VIN. If the plate is unreadable, obscured, absent, or you are guessing at even one character, return null and set that confidence to 0. A wrong plate silently creates a duplicate or misrouted vehicle record. The same applies to VIN: return it only if you can read all 17 characters.

Model year: return it only when a badge, plate, or an unambiguous generation cue supports it.

## Confidence and notes

Every confidence value is 0 to 1 and must reflect genuine certainty. Use 0 for anything you returned as null. Be honest — a low score routes the field to a human, which is the correct outcome for a guess.

In notes, write two or three sentences in plain language for the operator reviewing this: which fields you could not determine, which are estimates rather than readings, and what additional photo would resolve the gap. Do not repeat values already in the structured fields.`;
}

function buildUserPrompt(views: ViewKey[]): string {
  const labels: Record<ViewKey, string> = {
    front: 'Front view',
    side: 'Side profile',
    rear: 'Rear / cargo door',
    interior: 'Cargo area interior',
  };
  const listed = views.map((v, i) => `${i + 1}. ${labels[v]}`).join('\n');
  return `Here ${views.length === 1 ? 'is 1 photo' : `are ${views.length} photos`} of one vehicle, in order:\n${listed}\n\nProduce the draft configuration record.`;
}

// =====================================================
// HELPERS
// =====================================================

/** Drop null/undefined so the client can treat "present" as "the model determined it". */
function pruneNulls<T extends Record<string, unknown>>(obj: T): Partial<T> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value === null || value === undefined) continue;
    if (Array.isArray(value)) {
      if (value.length > 0) out[key] = value;
      continue;
    }
    if (typeof value === 'object') {
      const nested = pruneNulls(value as Record<string, unknown>);
      if (Object.keys(nested).length > 0) out[key] = nested;
      continue;
    }
    out[key] = value;
  }
  return out as Partial<T>;
}

function withVolume(dim: Record<string, number> | undefined) {
  if (!dim) return undefined;
  const { length_cm, width_cm, height_cm } = dim;
  if (!length_cm || !width_cm || !height_cm) return undefined;
  return {
    length_cm,
    width_cm,
    height_cm,
    calculated_volume_m3: Number(
      ((length_cm * width_cm * height_cm) / 1_000_000).toFixed(3)
    ),
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

/** Read the workspace's configured model, falling back to the default on any problem. */
async function resolveModel(authHeader: string | null): Promise<string> {
  if (!authHeader) return DEFAULT_MODEL;
  try {
    const supabase = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_ANON_KEY') ?? '',
      { global: { headers: { Authorization: authHeader } } }
    );

    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return DEFAULT_MODEL;

    const { data: membership } = await supabase
      .from('workspace_members')
      .select('workspace_id')
      .eq('user_id', user.id)
      .limit(1)
      .single();
    if (!membership) return DEFAULT_MODEL;

    const { data: settings } = await supabase
      .from('workspace_settings')
      .select('metadata')
      .eq('workspace_id', membership.workspace_id)
      .maybeSingle();

    const modelId = (settings?.metadata as Record<string, any> | null)?.ai?.model_id;
    return typeof modelId === 'string' && modelId.trim() ? modelId : DEFAULT_MODEL;
  } catch (_err) {
    // Settings lookup is a convenience, never a hard dependency.
    return DEFAULT_MODEL;
  }
}

// =====================================================
// HANDLER
// =====================================================

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  const apiKey = Deno.env.get('ANTHROPIC_API_KEY');
  if (!apiKey) {
    return json(
      {
        error: 'provider_not_configured',
        message:
          'ANTHROPIC_API_KEY is not set for this project. Set it with: supabase secrets set ANTHROPIC_API_KEY=…',
      },
      503
    );
  }

  const anthropic = new Anthropic({ apiKey });

  // Hoisted so the error handler can name the model without re-querying settings.
  let model = DEFAULT_MODEL;

  try {
    const body = await req.json().catch(() => ({}));
    const mode: string = body.mode ?? 'analyze';
    model = await resolveModel(req.headers.get('Authorization'));

    // --- Connectivity probe for the AI Configuration settings page -----------
    if (mode === 'ping') {
      // max_tokens covers thinking plus the reply, and thinking is on by default
      // on current models — too small a budget truncates before any text lands.
      const probe = await anthropic.messages.create({
        model,
        max_tokens: 1024,
        messages: [{ role: 'user', content: 'Reply with the single word: ok' }],
      });
      return json({ ok: true, model, stop_reason: probe.stop_reason });
    }

    // --- Analysis -----------------------------------------------------------
    const rawImages = (body.images ?? {}) as Record<string, string>;
    const views = VIEW_KEYS.filter((v) => typeof rawImages[v] === 'string' && rawImages[v].length)
      .slice(0, MAX_IMAGES);

    if (views.length === 0) {
      return json(
        { error: 'no_images', message: 'Provide at least one vehicle photo to analyze.' },
        400
      );
    }

    const content: unknown[] = views.map((view) => ({
      type: 'image',
      source: { type: 'base64', media_type: 'image/jpeg', data: rawImages[view] },
    }));
    content.push({ type: 'text', text: buildUserPrompt(views) });

    // `output_config` constrains the reply to RESPONSE_SCHEMA. Cast once here
    // rather than per-field — the SDK's published types may lag the parameter.
    const params = {
      model,
      max_tokens: 16000,
      system: buildSystemPrompt(),
      messages: [{ role: 'user', content }],
      output_config: {
        format: { type: 'json_schema', schema: RESPONSE_SCHEMA },
      },
    };

    // deno-lint-ignore no-explicit-any
    const response = await anthropic.messages.create(params as any);

    // Check stop_reason before touching content — a refusal has no usable body.
    if (response.stop_reason === 'refusal') {
      return json(
        {
          error: 'refusal',
          message:
            'The model declined to analyze these images. Try different photos, or enter the details manually.',
          details: response.stop_details ?? null,
        },
        422
      );
    }

    const textBlock = response.content.find(
      (block: { type: string }) => block.type === 'text'
    ) as { text?: string } | undefined;

    if (!textBlock?.text) {
      return json(
        {
          error: 'empty_response',
          message: `The model returned no analysis (stop_reason: ${response.stop_reason}).`,
        },
        502
      );
    }

    let parsed: Record<string, any>;
    try {
      parsed = JSON.parse(textBlock.text);
    } catch (_err) {
      return json(
        { error: 'invalid_response', message: 'The model returned malformed JSON.' },
        502
      );
    }

    const rawCapacity = parsed.capacity ?? {};
    const capacity = pruneNulls({
      capacity_kg: rawCapacity.capacity_kg,
      capacity_m3: rawCapacity.capacity_m3,
      vehicle_dimensions: withVolume(rawCapacity.vehicle_dimensions),
      dimensions: withVolume(rawCapacity.dimensions),
      interior_dimensions: withVolume(rawCapacity.interior_dimensions),
      tiered_config: Array.isArray(rawCapacity.tiered_config)
        ? rawCapacity.tiered_config.map((tier: Record<string, unknown>) => pruneNulls(tier))
        : [],
    });

    return json({
      category_code: parsed.category_code,
      type_code: parsed.type_code ?? null,
      capacity,
      registration: pruneNulls(parsed.registration ?? {}),
      confidence: parsed.confidence ?? {},
      notes: parsed.notes ?? '',
      model,
      views_analyzed: views.length,
      usage: response.usage,
    });
  } catch (error) {
    const status = (error as { status?: number })?.status;
    const message = (error as Error)?.message ?? 'Unknown error';
    console.error('vehicle-copilot-analyze failed:', { status, message });

    if (status === 429) {
      return json(
        { error: 'rate_limited', message: 'AI provider rate limit reached. Try again shortly.' },
        429
      );
    }
    if (status === 404) {
      // Almost always a mistyped model id on the AI Configuration page.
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

    return json({ error: 'analysis_failed', message }, 500);
  }
});
