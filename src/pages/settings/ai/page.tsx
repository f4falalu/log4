/**
 * Settings → AI Configuration
 *
 * Selects the AI provider and model used by RouteServe's AI features, and toggles
 * those features on or off per workspace.
 *
 * There is no API key field here by design. Provider keys live only in the edge
 * functions' Deno env (`ANTHROPIC_API_KEY`), set with `supabase secrets set` —
 * consistent with every other secret in this project. "Test connection" is how you
 * confirm the key is present and working, without ever surfacing it.
 */

import { useState, useEffect } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Loader2, CheckCircle2, XCircle, PlugZap, KeyRound } from 'lucide-react';
import { SettingsSection } from '@/components/admin/settings/SettingsSection';
import { SettingsSwitchRow } from '@/components/admin/settings/SettingsRow';
import { supabase } from '@/integrations/supabase/client';
import { toast } from 'sonner';
import {
  useAiSettings,
  ANTHROPIC_MODEL_OPTIONS,
  DEFAULT_AI_SETTINGS,
  type AiProvider,
  type AiSettings,
} from '@/hooks/settings/useAiSettings';

const PROVIDER_OPTIONS: { value: AiProvider; label: string; description: string }[] = [
  {
    value: 'anthropic',
    label: 'Anthropic (Claude)',
    description: 'Vision analysis for the vehicle Co-Pilot and other AI features',
  },
  {
    value: 'none',
    label: 'Disabled',
    description: 'Turn off all AI features across the workspace',
  },
];

type ProbeState =
  | { status: 'idle' }
  | { status: 'testing' }
  | { status: 'ok'; model: string }
  | { status: 'failed'; code: string; message: string };

export default function SettingsAiPage() {
  const { settings, isLoading, isSaving, save } = useAiSettings();

  const [form, setForm] = useState<AiSettings>(DEFAULT_AI_SETTINGS);
  const [hasChanges, setHasChanges] = useState(false);
  const [probe, setProbe] = useState<ProbeState>({ status: 'idle' });

  // Sync from server on load
  useEffect(() => {
    if (isLoading) return;
    setForm(settings);
    setHasChanges(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLoading, JSON.stringify(settings)]);

  const patch = (updates: Partial<AiSettings>) => {
    setForm((prev) => ({ ...prev, ...updates }));
    setHasChanges(true);
  };

  const patchFeature = (key: keyof AiSettings['features'], value: boolean) => {
    setForm((prev) => ({ ...prev, features: { ...prev.features, [key]: value } }));
    setHasChanges(true);
  };

  const handleSave = async () => {
    await save(form);
    setHasChanges(false);
  };

  const handleCancel = () => {
    setForm(settings);
    setHasChanges(false);
  };

  const handleTestConnection = async () => {
    setProbe({ status: 'testing' });
    try {
      const { data, error } = await supabase.functions.invoke('vehicle-copilot-analyze', {
        body: { mode: 'ping' },
      });

      if (error) {
        const body = await readFunctionErrorBody(error);
        setProbe({
          status: 'failed',
          code: body.code,
          message: body.message,
        });
        return;
      }

      setProbe({ status: 'ok', model: data?.model ?? form.model_id });
      toast.success('AI provider reachable');
    } catch (err) {
      setProbe({
        status: 'failed',
        code: 'unexpected',
        message: err instanceof Error ? err.message : 'Could not reach the AI provider.',
      });
    }
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  const aiDisabled = form.provider === 'none';

  return (
    <div className="max-w-2xl">
      <div className="mb-6">
        <h2 className="text-lg font-semibold">AI Configuration</h2>
        <p className="text-sm text-muted-foreground mt-1">
          Choose which AI provider and model power RouteServe's AI features, and control
          which features are available in this workspace.
        </p>
      </div>

      {/* Provider */}
      <SettingsSection
        title="Provider"
        description="The AI service used for vision and reasoning features."
      >
        <Select
          value={form.provider}
          onValueChange={(v) => patch({ provider: v as AiProvider })}
        >
          <SelectTrigger className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {PROVIDER_OPTIONS.map((opt) => (
              <SelectItem key={opt.value} value={opt.value}>
                <div>
                  <div className="font-medium">{opt.label}</div>
                  <div className="text-xs text-muted-foreground">{opt.description}</div>
                </div>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </SettingsSection>

      {/* Model */}
      <SettingsSection
        title="Model"
        description="Larger models read plates and estimate cargo dimensions more accurately, at higher cost per analysis."
      >
        {aiDisabled ? (
          <p className="text-sm text-muted-foreground py-2">
            Enable a provider to choose a model.
          </p>
        ) : (
          <Select value={form.model_id} onValueChange={(v) => patch({ model_id: v })}>
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {ANTHROPIC_MODEL_OPTIONS.map((opt) => (
                <SelectItem key={opt.id} value={opt.id}>
                  <div>
                    <div className="font-medium">{opt.label}</div>
                    <div className="text-xs text-muted-foreground">{opt.hint}</div>
                  </div>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </SettingsSection>

      {/* Connection */}
      <SettingsSection
        title="API key"
        description="Stored as a project secret, never in the database. Set it from the Supabase CLI."
      >
        <div className="space-y-3">
          <div className="flex items-center gap-2 rounded-md border bg-muted/40 px-3 py-2">
            <KeyRound className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <code className="text-xs text-muted-foreground break-all">
              supabase secrets set ANTHROPIC_API_KEY=…
            </code>
          </div>

          <Button
            variant="outline"
            size="sm"
            onClick={handleTestConnection}
            disabled={aiDisabled || probe.status === 'testing'}
          >
            {probe.status === 'testing' ? (
              <>
                <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />
                Testing…
              </>
            ) : (
              <>
                <PlugZap className="mr-2 h-3.5 w-3.5" />
                Test connection
              </>
            )}
          </Button>

          {probe.status === 'ok' && (
            <Alert>
              <CheckCircle2 className="h-4 w-4" />
              <AlertDescription>
                Connected. Responding as <Badge variant="secondary">{probe.model}</Badge>
              </AlertDescription>
            </Alert>
          )}

          {probe.status === 'failed' && (
            <Alert variant="destructive">
              <XCircle className="h-4 w-4" />
              <AlertDescription>{probe.message}</AlertDescription>
            </Alert>
          )}
        </div>
      </SettingsSection>

      {/* Features */}
      <SettingsSection
        title="Features"
        description="Which AI-powered features appear for users in this workspace."
      >
        <div className="divide-y">
          <SettingsSwitchRow
            label="Vehicle Co-Pilot"
            description="Adds a photo-driven option to the Add Vehicle wizard that drafts the full configuration."
            checked={form.features.vehicle_copilot}
            onCheckedChange={(v) => patchFeature('vehicle_copilot', v)}
            disabled={aiDisabled}
          />
          <SettingsSwitchRow
            label="Vehicle image generation"
            description="Generates a standardised silhouette image for vehicles without a photo."
            checked={form.features.vehicle_image_gen}
            onCheckedChange={(v) => patchFeature('vehicle_image_gen', v)}
            disabled={aiDisabled}
          />
          <SettingsSwitchRow
            label="Requisition document extraction"
            description="Lets the requisition wizard read messy scans, PDFs and photos with AI when column-based parsing can't."
            checked={form.features.requisition_extract}
            onCheckedChange={(v) => patchFeature('requisition_extract', v)}
            disabled={aiDisabled}
          />
        </div>
      </SettingsSection>

      {/* Tuning */}
      <SettingsSection
        title="Analysis tuning"
        description="Trade cost against accuracy for photo analysis."
        showSeparator={false}
      >
        <div className="space-y-4">
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">Maximum photos per analysis</Label>
            <Input
              type="number"
              min={1}
              max={4}
              value={form.max_images}
              disabled={aiDisabled}
              onChange={(e) =>
                patch({ max_images: clamp(parseInt(e.target.value, 10) || 1, 1, 4) })
              }
            />
            <p className="text-xs text-muted-foreground">
              Each photo adds input tokens. Four views give the most accurate draft; one
              view is the cheapest.
            </p>
          </div>

          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">Confidence threshold</Label>
            <Input
              type="number"
              step="0.05"
              min={0}
              max={1}
              value={form.confidence_threshold}
              disabled={aiDisabled}
              onChange={(e) =>
                patch({
                  confidence_threshold: clamp(parseFloat(e.target.value) || 0, 0, 1),
                })
              }
            />
            <p className="text-xs text-muted-foreground">
              Fields the model reports below this confidence are flagged for review. Lower
              values flag less; higher values ask the user to check more.
            </p>
          </div>
        </div>
      </SettingsSection>

      {/* Actions */}
      <div className="flex items-center justify-end gap-2 pt-6">
        <Button variant="ghost" onClick={handleCancel} disabled={!hasChanges || isSaving}>
          Cancel
        </Button>
        <Button onClick={handleSave} disabled={!hasChanges || isSaving}>
          {isSaving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          Save changes
        </Button>
      </div>
    </div>
  );
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

const FALLBACK_MESSAGES: Record<string, string> = {
  provider_not_configured:
    'No ANTHROPIC_API_KEY is set for this project. Set it with the command above, then test again.',
  provider_auth_failed:
    'The configured ANTHROPIC_API_KEY was rejected by the provider. Check that it is valid and active.',
  rate_limited: 'The provider is rate limited right now. Wait a moment and test again.',
  unknown_model: 'The selected model was not recognised by the provider. Pick a different one.',
};

/**
 * supabase-js reports a non-2xx edge function response as "non-2xx status code";
 * the structured error lives in the response body.
 */
async function readFunctionErrorBody(
  fnError: unknown
): Promise<{ code: string; message: string }> {
  const context = (fnError as { context?: Response })?.context;

  if (context && typeof context.json === 'function') {
    try {
      const body = await context.json();
      const code = body?.error ?? 'unknown';
      return {
        code,
        message: body?.message ?? FALLBACK_MESSAGES[code] ?? 'Could not reach the AI provider.',
      };
    } catch {
      // fall through
    }
  }

  return {
    code: 'unknown',
    message: (fnError as Error)?.message ?? 'Could not reach the AI provider.',
  };
}
