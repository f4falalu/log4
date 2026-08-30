/**
 * useAiSettings — reads and writes the workspace's AI provider configuration.
 *
 * Wraps useWorkspaceSettings / useUpdateWorkspaceSettings (the workspace_settings
 * table) and stores everything under `metadata.ai`, mirroring how useMapSettings
 * stores map preferences in the same JSONB blob.
 *
 * The provider API key is deliberately NOT stored here. Secrets live only in the
 * edge functions' Deno env (`ANTHROPIC_API_KEY`), consistent with every other
 * secret in this project.
 */

import {
  useWorkspaceSettings,
  useUpdateWorkspaceSettings,
} from '@/hooks/useWorkspaceSettings';

export type AiProvider = 'anthropic' | 'openai_compatible' | 'none';

export interface AiFeatureFlags {
  /** The Co-Pilot card in the Add Vehicle wizard. */
  vehicle_copilot: boolean;
  /** The existing generate-vehicle-image silhouette generator. */
  vehicle_image_gen: boolean;
  /** AI reading of requisition documents the column parser cannot handle. */
  requisition_extract: boolean;
}

export interface AiSettings {
  provider: AiProvider;
  /**
   * Base URL for `openai_compatible`, e.g. `https://api.together.xyz/v1`.
   *
   * Not a secret, so it lives in workspace settings rather than the function
   * env. It is what makes moving between backends — a hosted open-weight API
   * today, a self-hosted vLLM box later — a settings edit rather than a deploy.
   * Ignored when the provider is `anthropic`.
   */
  base_url: string;
  /**
   * Provider-specific model id. Picked from a list for Anthropic; free text for
   * the open-weight path, where the catalogue changes monthly and hard-coding a
   * list would go stale faster than we ship.
   */
  model_id: string;
  features: AiFeatureFlags;
  /** Upper bound on photos sent per analysis — each one costs input tokens. */
  max_images: number;
  /** Fields the model reports below this confidence are flagged for review. */
  confidence_threshold: number;
}

export const DEFAULT_AI_SETTINGS: AiSettings = {
  provider: 'anthropic',
  base_url: '',
  model_id: 'claude-opus-5',
  features: {
    // The two Anthropic-backed features default OFF: they need the
    // ANTHROPIC_API_KEY secret in the edge function env, which is not set yet.
    // An admin turns them on in /settings/ai once the secret exists — no deploy.
    vehicle_copilot: false,
    requisition_extract: false,
    // Unaffected: generate-vehicle-image runs on the Lovable gateway, not Anthropic.
    vehicle_image_gen: true,
  },
  max_images: 4,
  confidence_threshold: 0.6,
};

/** Models offered in the picker. Ids must match the Anthropic API exactly. */
export const ANTHROPIC_MODEL_OPTIONS = [
  {
    id: 'claude-opus-5',
    label: 'Claude Opus 5',
    hint: 'Most capable. Best plate/badge OCR and cargo reasoning. $5 / $25 per MTok.',
  },
  {
    id: 'claude-sonnet-5',
    label: 'Claude Sonnet 5',
    hint: 'Faster and cheaper, near-Opus quality. $3 / $15 per MTok.',
  },
  {
    id: 'claude-haiku-4-5',
    label: 'Claude Haiku 4.5',
    hint: 'Cheapest and fastest. Expect weaker reads on damaged or angled plates.',
  },
] as const;

function normalize(raw: unknown): AiSettings {
  const ai = (raw ?? {}) as Partial<AiSettings>;
  return {
    provider: ai.provider ?? DEFAULT_AI_SETTINGS.provider,
    base_url: ai.base_url ?? DEFAULT_AI_SETTINGS.base_url,
    model_id: ai.model_id ?? DEFAULT_AI_SETTINGS.model_id,
    features: {
      vehicle_copilot:
        ai.features?.vehicle_copilot ?? DEFAULT_AI_SETTINGS.features.vehicle_copilot,
      vehicle_image_gen:
        ai.features?.vehicle_image_gen ?? DEFAULT_AI_SETTINGS.features.vehicle_image_gen,
      requisition_extract:
        ai.features?.requisition_extract ?? DEFAULT_AI_SETTINGS.features.requisition_extract,
    },
    max_images: ai.max_images ?? DEFAULT_AI_SETTINGS.max_images,
    confidence_threshold:
      ai.confidence_threshold ?? DEFAULT_AI_SETTINGS.confidence_threshold,
  };
}

export function useAiSettings() {
  const { data, isLoading } = useWorkspaceSettings();
  const updateMutation = useUpdateWorkspaceSettings();

  const meta = data?.metadata ?? {};
  const settings = normalize(meta.ai);

  return {
    settings,
    isLoading,
    isSaving: updateMutation.isPending,

    /** Whether the Co-Pilot flow should be offered at all. */
    isCopilotEnabled: settings.provider !== 'none' && settings.features.vehicle_copilot,

    /**
     * An `openai_compatible` provider with no base URL cannot reach anything, so
     * it must not read as enabled — otherwise the UI offers an Extract button
     * that fails every time it is pressed.
     */
    isRequisitionExtractEnabled:
      settings.provider !== 'none' &&
      settings.features.requisition_extract &&
      (settings.provider !== 'openai_compatible' || settings.base_url.trim() !== ''),

    save(next: AiSettings) {
      return updateMutation.mutateAsync({ metadata: { ...meta, ai: next } });
    },

    update(patch: Partial<AiSettings>) {
      return updateMutation.mutateAsync({
        metadata: { ...meta, ai: { ...settings, ...patch } },
      });
    },
  };
}
