/**
 * Compact, registry-driven map layer control (brief §7).
 * Only exposes layers that actually have data for the current twin/result, and
 * only those belonging to the current camera mode.
 */

import { Box, Layers, Square } from 'lucide-react';
import { Switch } from '@/components/ui/switch';
import {
  TWIN_LAYERS,
  layerMatchesDimension,
  type LayerContext,
  type TwinLayerId,
} from '@/map/layers/twin/registry';
import type { MapDimension } from '@/stores/simulationStore';

interface LayerControlProps {
  ctx: LayerContext;
  visibility: Record<TwinLayerId, boolean>;
  onToggle: (id: TwinLayerId) => void;
  /** Omit to render exactly as before — the Simulation page passes nothing. */
  dimension?: MapDimension;
  onDimensionChange?: (dimension: MapDimension) => void;
}

export function LayerControl({
  ctx,
  visibility,
  onToggle,
  dimension,
  onDimensionChange,
}: LayerControlProps) {
  const is3D = dimension === '3d';
  const available = TWIN_LAYERS.filter(
    (l) => layerMatchesDimension(l, is3D) && l.hasData(ctx),
  );

  return (
    <div className="w-56 rounded-xl border border-border bg-card/95 backdrop-blur-md shadow-lg">
      <div className="flex items-center gap-2 border-b border-border px-3 py-2">
        <Layers className="h-4 w-4 text-muted-foreground" />
        <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Layers</span>
      </div>

      {onDimensionChange && (
        <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
          <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">View</span>
          <div className="flex items-center gap-0.5 rounded-lg border border-border bg-background/60 p-0.5">
            {([
              { mode: '2d' as const, label: '2D', Icon: Square, hint: 'Flat plan view' },
              { mode: '3d' as const, label: '3D', Icon: Box, hint: 'Tilted view with extruded analytics. Right-drag or Shift + arrows to rotate and tilt.' },
            ]).map(({ mode, label, Icon, hint }) => (
              <button
                key={mode}
                type="button"
                onClick={() => onDimensionChange(mode)}
                aria-pressed={dimension === mode}
                title={hint}
                className={`flex items-center gap-1 rounded-md px-2 py-1 text-xs transition-colors ${
                  dimension === mode
                    ? 'bg-primary text-primary-foreground'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {label}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="p-2">
        {available.length === 0 && (
          <p className="px-1 py-2 text-xs text-muted-foreground">No layer data available.</p>
        )}
        {available.map((layer) => (
          <label
            key={layer.id}
            className="flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 hover:bg-accent/50"
            title={layer.description}
          >
            <span className="text-sm">{layer.label}</span>
            <Switch
              checked={!!visibility[layer.id]}
              onCheckedChange={() => onToggle(layer.id)}
              aria-label={`Toggle ${layer.label}`}
            />
          </label>
        ))}
      </div>
    </div>
  );
}
