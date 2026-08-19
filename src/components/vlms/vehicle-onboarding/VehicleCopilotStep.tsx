/**
 * VLMS Vehicle Onboarding — Co-Pilot capture step.
 *
 * The user snaps or uploads photos; Claude returns a full draft configuration
 * (category, type, capacity, specs, interior, slots & tiers) which is written into
 * the same onboarding store the manual path uses. The next step is therefore the
 * existing configurator, acting as the edit-and-confirm screen.
 */

import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Sparkles, Loader2, ArrowLeft, AlertCircle, Settings2, Camera } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import { useVehicleOnboardState } from '@/hooks/useVehicleOnboardState';
import { useOnboardingFilesStore } from '@/stores/vlms/onboardingFilesStore';
import { useAiSettings } from '@/hooks/settings/useAiSettings';
import { downscaleImage } from '@/lib/vlms/imageDownscale';
import { getCategoryByCode } from '@/lib/vlms/vehicleTaxonomy';
import type { CopilotAnalysis } from '@/types/vlms-onboarding';
import {
  VehicleViewCapture,
  VIEW_CONFIGS,
  EMPTY_VIEW_FILES,
  EMPTY_VIEW_PREVIEWS,
  type ViewAngle,
  type ViewFiles,
  type ViewPreviews,
} from './VehicleViewCapture';

interface CopilotErrorState {
  code: string;
  message: string;
}

export function VehicleCopilotStep() {
  const navigate = useNavigate();
  const { settings } = useAiSettings();

  const copilotStatus = useVehicleOnboardState((s) => s.copilotStatus);
  const setCopilotStatus = useVehicleOnboardState((s) => s.setCopilotStatus);
  const applyCopilotAnalysis = useVehicleOnboardState((s) => s.applyCopilotAnalysis);
  const exitCopilot = useVehicleOnboardState((s) => s.exitCopilot);
  const goToNextStep = useVehicleOnboardState((s) => s.goToNextStep);
  const addPhotos = useOnboardingFilesStore((s) => s.addPhotos);
  const resetFiles = useOnboardingFilesStore((s) => s.reset);

  const [files, setFiles] = useState<ViewFiles>(EMPTY_VIEW_FILES);
  const [previews, setPreviews] = useState<ViewPreviews>(EMPTY_VIEW_PREVIEWS);
  const [error, setError] = useState<CopilotErrorState | null>(null);

  // Photos this step staged, so a re-analysis replaces them instead of piling up
  // (reachable by going Back from the config step and analyzing again).
  const stagedByUsRef = useRef<File[]>([]);

  const selectedViews = (Object.keys(files) as ViewAngle[]).filter((v) => files[v]);
  const isAnalyzing = copilotStatus === 'analyzing';

  const handleViewChange = (view: ViewAngle, file: File | null, preview: string | null) => {
    setFiles((prev) => ({ ...prev, [view]: file }));
    setPreviews((prev) => ({ ...prev, [view]: preview }));
    setError(null);
  };

  const handleAnalyze = async () => {
    if (selectedViews.length === 0) return;

    setCopilotStatus('analyzing');
    setError(null);

    try {
      // Downscale once, then use the result for both analysis and upload — the
      // operator shouldn't have to photograph the vehicle twice.
      const images: Record<string, string> = {};
      const stagedFiles: File[] = [];
      const captions: string[] = [];

      for (const view of selectedViews.slice(0, settings.max_images)) {
        const file = files[view];
        if (!file) continue;
        const { base64, file: downscaled } = await downscaleImage(file);
        images[view] = base64;
        stagedFiles.push(downscaled);
        captions.push(VIEW_CONFIGS.find((v) => v.key === view)?.label ?? view);
      }

      const { data, error: fnError } = await supabase.functions.invoke(
        'vehicle-copilot-analyze',
        { body: { images, mode: 'analyze' } }
      );

      // A non-2xx from an edge function surfaces as FunctionsHttpError, whose body
      // carries our structured error code — read it rather than showing "non-2xx".
      if (fnError) {
        const parsed = await parseFunctionError(fnError);
        setError(parsed);
        setCopilotStatus('error');
        return;
      }

      if (!data?.category_code || !getCategoryByCode(data.category_code)) {
        setError({
          code: 'unrecognized_vehicle',
          message:
            'The AI could not classify this vehicle from the photos provided. Try a clearer side profile, or enter the details manually.',
        });
        setCopilotStatus('error');
        return;
      }

      const analysis = data as CopilotAnalysis;
      applyCopilotAnalysis(analysis);

      // Stage the same photos for upload after the vehicle row exists, replacing
      // anything a previous run of this step staged.
      unstagePreviousPhotos(stagedByUsRef.current);
      stagedFiles.forEach((file, i) => addPhotos([file], captions[i]));
      stagedByUsRef.current = stagedFiles;

      toast.success('Draft configuration ready', {
        description: `Analyzed ${stagedFiles.length} view${
          stagedFiles.length > 1 ? 's' : ''
        }. Review and edit before saving.`,
      });

      goToNextStep();
    } catch (err) {
      setError({
        code: 'unexpected',
        message: err instanceof Error ? err.message : 'Something went wrong during analysis.',
      });
      setCopilotStatus('error');
    }
  };

  return (
    <div className="space-y-5">
      <div className="space-y-0.5">
        <p className="text-sm font-medium text-foreground flex items-center gap-1.5">
          <Sparkles className="h-4 w-4 text-primary" />
          Snap the vehicle
        </p>
        <p className="text-sm text-muted-foreground">
          Add at least one photo. More angles give a more accurate draft — a side profile
          fixes the dimensions, the rear or interior fixes the cargo layout, and a clear
          plate lets the AI read the registration.
        </p>
      </div>

      <Card>
        <CardContent className="p-4 space-y-4">
          <VehicleViewCapture
            files={files}
            previews={previews}
            onChange={handleViewChange}
            disabled={isAnalyzing}
            allowCamera
            size="comfortable"
          />

          <p className="text-xs text-muted-foreground text-center">
            {selectedViews.length === 0
              ? 'No photos yet'
              : `${selectedViews.length} of 4 views added`}
          </p>
        </CardContent>
      </Card>

      {error && <CopilotError error={error} onOpenSettings={() => navigate('/settings/ai')} />}

      <div className="flex items-center justify-between gap-3">
        <Button
          variant="ghost"
          onClick={() => {
            // Abandoning the AI path — drop the photos it staged so they don't
            // silently attach to a manually-entered vehicle.
            resetFiles();
            stagedByUsRef.current = [];
            exitCopilot();
          }}
          disabled={isAnalyzing}
        >
          <ArrowLeft className="mr-2 h-4 w-4" />
          Enter manually instead
        </Button>

        <Button
          onClick={handleAnalyze}
          disabled={isAnalyzing || selectedViews.length === 0}
          size="lg"
        >
          {isAnalyzing ? (
            <>
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              Analyzing {selectedViews.length} view{selectedViews.length !== 1 ? 's' : ''}…
            </>
          ) : (
            <>
              <Camera className="mr-2 h-4 w-4" />
              Build with AI
            </>
          )}
        </Button>
      </div>

      {isAnalyzing && (
        <p className="text-xs text-muted-foreground text-center">
          This usually takes 15–30 seconds. Nothing is saved until you review the draft.
        </p>
      )}
    </div>
  );
}

// ─── Error surface ────────────────────────────────────────────────────────────

function CopilotError({
  error,
  onOpenSettings,
}: {
  error: CopilotErrorState;
  onOpenSettings: () => void;
}) {
  const needsSetup = error.code === 'provider_not_configured' || error.code === 'provider_auth_failed';

  return (
    <Alert variant="destructive">
      <AlertCircle className="h-4 w-4" />
      <AlertTitle>
        {needsSetup ? 'AI provider not configured' : 'Analysis failed'}
      </AlertTitle>
      <AlertDescription className="space-y-3">
        <p>{error.message}</p>
        {needsSetup && (
          <Button variant="outline" size="sm" onClick={onOpenSettings}>
            <Settings2 className="mr-2 h-3.5 w-3.5" />
            Open AI Configuration
          </Button>
        )}
      </AlertDescription>
    </Alert>
  );
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Remove specific staged photos by File identity. The store only exposes
 * index-based removal, so walk highest index first to keep the rest stable.
 */
function unstagePreviousPhotos(previous: File[]) {
  if (previous.length === 0) return;
  const { stagedPhotos, removePhoto } = useOnboardingFilesStore.getState();
  const indices = stagedPhotos
    .map((photo, index) => (previous.includes(photo.file) ? index : -1))
    .filter((index) => index >= 0)
    .sort((a, b) => b - a);
  indices.forEach(removePhoto);
}

const FALLBACK_MESSAGES: Record<string, string> = {
  provider_not_configured:
    'No API key is set for the AI provider. An administrator needs to configure it before Co-Pilot can run.',
  provider_auth_failed:
    'The configured AI provider key was rejected. An administrator needs to check it.',
  rate_limited: 'The AI provider is rate limited right now. Wait a moment and try again.',
  refusal:
    'The AI declined to analyze these images. Try different photos, or enter the details manually.',
  no_images: 'Add at least one photo before analyzing.',
};

/**
 * supabase-js wraps non-2xx edge function responses in a FunctionsHttpError whose
 * message is just "non-2xx status code" — the useful part is in the response body.
 */
async function parseFunctionError(fnError: unknown): Promise<CopilotErrorState> {
  const context = (fnError as { context?: Response })?.context;

  if (context && typeof context.json === 'function') {
    try {
      const body = await context.json();
      const code = body?.error ?? 'analysis_failed';
      return { code, message: body?.message ?? FALLBACK_MESSAGES[code] ?? 'Analysis failed.' };
    } catch {
      // fall through to the generic message below
    }
  }

  const message = (fnError as Error)?.message ?? 'Analysis failed.';
  return { code: 'analysis_failed', message };
}
