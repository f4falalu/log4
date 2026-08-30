/**
 * AI Dimension Assistant - Multi-View Upload
 * Upload Front, Side, Rear, and Interior photos for AI-powered dimension estimation.
 * Any combination of views can be uploaded; more views = higher confidence.
 */

import React, { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Sparkles, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import {
  VehicleViewCapture,
  EMPTY_VIEW_FILES,
  EMPTY_VIEW_PREVIEWS,
  type ViewAngle,
  type ViewFiles,
  type ViewPreviews,
} from '@/components/vlms/vehicle-onboarding/VehicleViewCapture';
import { downscaleImage } from '@/lib/vlms/imageDownscale';

interface AiDimensionButtonProps {
  onAnalysisComplete: (analysis: any) => void;
  isProcessing: boolean;
  onProcessingChange: (processing: boolean) => void;
}

export function AiDimensionButton({
  onAnalysisComplete,
  isProcessing,
  onProcessingChange,
}: AiDimensionButtonProps) {
  const [selectedFiles, setSelectedFiles] = useState<ViewFiles>(EMPTY_VIEW_FILES);
  const [previews, setPreviews] = useState<ViewPreviews>(EMPTY_VIEW_PREVIEWS);

  const uploadedCount = Object.values(selectedFiles).filter(Boolean).length;
  const hasAnyFile = uploadedCount > 0;

  const handleViewChange = (view: ViewAngle, file: File | null, preview: string | null) => {
    setSelectedFiles((prev) => ({ ...prev, [view]: file }));
    setPreviews((prev) => ({ ...prev, [view]: preview }));
  };

  const processAllImages = async () => {
    if (!hasAnyFile) return;

    onProcessingChange(true);

    try {
      // Downscale before encoding — keeps the request small and caps image token cost.
      const images: Record<string, string> = {};
      for (const [view, file] of Object.entries(selectedFiles)) {
        if (file) {
          const { base64 } = await downscaleImage(file);
          images[view] = base64;
        }
      }

      const { data, error } = await supabase.functions.invoke('vehicle-copilot-analyze', {
        body: { images, mode: 'analyze' },
      });

      if (error) throw error;
      if (!data) throw new Error('No analysis data returned');

      const capacity = data.capacity ?? {};
      const dims = capacity.dimensions;

      onAnalysisComplete({
        dimensions_cm: dims
          ? { length: dims.length_cm, width: dims.width_cm, height: dims.height_cm }
          : undefined,
        volume_m3: capacity.capacity_m3,
        max_payload_kg: capacity.capacity_kg,
        recommended_tiers: Array.isArray(capacity.tiered_config)
          ? capacity.tiered_config.length
          : undefined,
        views_analyzed: Object.keys(images).length,
        notes: data.notes,
      });

      const parts: string[] = [];
      if (capacity.capacity_m3) parts.push(`Volume: ${Number(capacity.capacity_m3).toFixed(2)} m³`);
      if (capacity.capacity_kg) parts.push(`Payload: ${capacity.capacity_kg} kg`);

      toast.success('AI Analysis Complete', {
        description: `Analyzed ${Object.keys(images).length} view${
          Object.keys(images).length > 1 ? 's' : ''
        }${parts.length ? ` — ${parts.join(', ')}` : ''}`,
      });

      setSelectedFiles(EMPTY_VIEW_FILES);
      setPreviews(EMPTY_VIEW_PREVIEWS);
    } catch (error) {
      console.error('AI analysis error:', error);
      toast.error('AI Analysis Failed', {
        description:
          error instanceof Error
            ? error.message
            : 'Unable to analyze vehicle images. Please enter dimensions manually.',
      });
    } finally {
      onProcessingChange(false);
    }
  };

  return (
    <div className="space-y-3">
      <VehicleViewCapture
        files={selectedFiles}
        previews={previews}
        onChange={handleViewChange}
        disabled={isProcessing}
      />

      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="outline"
          className="flex-1"
          onClick={processAllImages}
          disabled={isProcessing || !hasAnyFile}
        >
          {isProcessing ? (
            <>
              <Loader2 className="w-4 h-4 mr-2 animate-spin" />
              Analyzing {uploadedCount} view{uploadedCount !== 1 ? 's' : ''}...
            </>
          ) : (
            <>
              <Sparkles className="w-4 h-4 mr-2" />
              {hasAnyFile
                ? `Analyze ${uploadedCount} view${uploadedCount !== 1 ? 's' : ''}`
                : 'Upload photos to analyze'}
            </>
          )}
        </Button>
      </div>

      <p className="text-[10px] text-muted-foreground text-center leading-tight">
        Upload Front, Side, Rear &amp; Interior photos for AI-powered auto-configuration.
        More views = higher accuracy.
      </p>
    </div>
  );
}
