/**
 * Multi-view vehicle photo capture grid.
 *
 * Shared by the AI Dimension assistant (inside the manual configurator) and the
 * Co-Pilot onboarding step. Handles selection, validation, previews and removal;
 * the parent owns what happens to the files afterwards.
 */

import React, { useRef } from 'react';
import { Camera, X, CheckCircle2 } from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';

export type ViewAngle = 'front' | 'side' | 'rear' | 'interior';

export interface ViewConfig {
  key: ViewAngle;
  label: string;
  description: string;
}

export const VIEW_CONFIGS: ViewConfig[] = [
  { key: 'front', label: 'Front', description: 'Front view of vehicle' },
  { key: 'side', label: 'Side', description: 'Side profile view' },
  { key: 'rear', label: 'Rear', description: 'Rear / cargo door view' },
  { key: 'interior', label: 'Interior', description: 'Cargo area interior' },
];

export type ViewFiles = Record<ViewAngle, File | null>;
export type ViewPreviews = Record<ViewAngle, string | null>;

export const EMPTY_VIEW_FILES: ViewFiles = {
  front: null,
  side: null,
  rear: null,
  interior: null,
};

export const EMPTY_VIEW_PREVIEWS: ViewPreviews = {
  front: null,
  side: null,
  rear: null,
  interior: null,
};

const MAX_FILE_BYTES = 5 * 1024 * 1024;

interface VehicleViewCaptureProps {
  files: ViewFiles;
  previews: ViewPreviews;
  onChange: (view: ViewAngle, file: File | null, preview: string | null) => void;
  disabled?: boolean;
  /** Opens the rear camera directly on mobile instead of the file picker. */
  allowCamera?: boolean;
  /** Taller tiles for the standalone Co-Pilot step; compact for the sidebar panel. */
  size?: 'compact' | 'comfortable';
}

export function VehicleViewCapture({
  files,
  previews,
  onChange,
  disabled = false,
  allowCamera = false,
  size = 'compact',
}: VehicleViewCaptureProps) {
  const inputRefs = useRef<Record<ViewAngle, HTMLInputElement | null>>({
    front: null,
    side: null,
    rear: null,
    interior: null,
  });

  const tileHeight = size === 'comfortable' ? 'h-28' : 'h-20';

  const handleFileSelect = (view: ViewAngle, event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    if (!file.type.startsWith('image/')) {
      toast.error('Invalid file type', {
        description: 'Please upload an image file (JPG, PNG, etc.)',
      });
      return;
    }

    if (file.size > MAX_FILE_BYTES) {
      toast.error('File too large', {
        description: 'Please upload an image smaller than 5MB',
      });
      return;
    }

    const reader = new FileReader();
    reader.onload = (e) => onChange(view, file, e.target?.result as string);
    reader.readAsDataURL(file);
  };

  const removeFile = (view: ViewAngle) => {
    onChange(view, null, null);
    const input = inputRefs.current[view];
    if (input) input.value = '';
  };

  return (
    <div className="grid grid-cols-2 gap-2">
      {VIEW_CONFIGS.map((view) => {
        const preview = previews[view.key];

        return (
          <div key={view.key} className="relative">
            <input
              ref={(el) => {
                inputRefs.current[view.key] = el;
              }}
              type="file"
              accept="image/*"
              {...(allowCamera ? { capture: 'environment' as const } : {})}
              className="hidden"
              onChange={(e) => handleFileSelect(view.key, e)}
            />

            {preview ? (
              <div className="relative group rounded-lg overflow-hidden border border-primary/30 bg-muted/20">
                <img
                  src={preview}
                  alt={`${view.label} view`}
                  className={cn('w-full object-cover', tileHeight)}
                />
                <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                  <button
                    type="button"
                    onClick={() => removeFile(view.key)}
                    disabled={disabled}
                    aria-label={`Remove ${view.label} photo`}
                    className="p-1 rounded-full bg-white/90 text-destructive hover:bg-white disabled:opacity-40"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div className="absolute bottom-0 left-0 right-0 px-1.5 py-0.5 bg-black/50 flex items-center gap-1">
                  <CheckCircle2 className="w-3 h-3 text-emerald-400" />
                  <span className="text-[10px] font-medium text-white">{view.label}</span>
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => inputRefs.current[view.key]?.click()}
                disabled={disabled}
                title={view.description}
                className={cn(
                  'w-full rounded-lg border-2 border-dashed border-muted-foreground/25',
                  'hover:border-primary/40 hover:bg-primary/5 transition-colors',
                  'flex flex-col items-center justify-center gap-1',
                  'disabled:opacity-40 disabled:cursor-not-allowed',
                  tileHeight
                )}
              >
                <Camera className="w-4 h-4 text-muted-foreground/60" />
                <span className="text-[10px] font-medium text-muted-foreground/70">
                  {view.label}
                </span>
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
