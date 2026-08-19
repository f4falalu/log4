import { Badge } from '@/components/ui/badge';
import { Progress } from '@/components/ui/progress';
import { Navigation, Flag, Clock, Gauge, MapPin, CheckCircle2, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { DriverMirror } from '@/hooks/useMod4DispatcherMirror';

interface DispatcherNavPanelProps {
  mirror: DriverMirror;
  driverName: string;
  /** Live driver position [lng, lat] for ETA to the current stop. */
  driverPosition?: [number, number] | null;
  /** Live speed in metres/second. */
  speedMps?: number | null;
  onClose?: () => void;
  className?: string;
}

function haversineMeters(a: [number, number], b: [number, number]): number {
  const R = 6371e3;
  const [lng1, lat1] = a;
  const [lng2, lat2] = b;
  const φ1 = (lat1 * Math.PI) / 180;
  const φ2 = (lat2 * Math.PI) / 180;
  const Δφ = ((lat2 - lat1) * Math.PI) / 180;
  const Δλ = ((lng2 - lng1) * Math.PI) / 180;
  const h =
    Math.sin(Δφ / 2) ** 2 + Math.cos(φ1) * Math.cos(φ2) * Math.sin(Δλ / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

const DRIVER_STATUS_LABELS: Record<string, string> = {
  EN_ROUTE: 'En route',
  AT_STOP: 'At stop',
  DELAYED: 'Delayed',
  IDLE: 'Idle',
  INACTIVE: 'Inactive',
  ACTIVE: 'Active',
};

export function DispatcherNavPanel({
  mirror,
  driverName,
  driverPosition,
  speedMps,
  onClose,
  className,
}: DispatcherNavPanelProps) {
  const speedKmh = speedMps != null ? Math.round(speedMps * 3.6) : null;

  // Live ETA/distance to the current stop, estimated from the driver's position
  // and speed. Straight-line approximation — labelled "~" to signal it's an estimate.
  let etaLabel = '--';
  let distanceLabel = '--';
  if (driverPosition && mirror.currentStop) {
    const meters = haversineMeters(driverPosition, mirror.currentStop.position);
    distanceLabel = meters >= 1000 ? `${(meters / 1000).toFixed(1)} km` : `${Math.round(meters)} m`;
    // Use live speed when moving, otherwise assume ~30 km/h urban driving.
    const effectiveSpeed = speedMps && speedMps > 0.5 ? speedMps : 8.33;
    const etaMin = meters / effectiveSpeed / 60;
    etaLabel = etaMin < 1 ? '<1 min' : `~${Math.round(etaMin)} min`;
  }

  const statusLabel = mirror.driverStatus
    ? DRIVER_STATUS_LABELS[mirror.driverStatus] ?? mirror.driverStatus
    : null;

  return (
    <div
      className={cn(
        'absolute bottom-4 left-1/2 -translate-x-1/2 w-[min(680px,calc(100%-2rem))]',
        'rounded-xl border bg-background/95 backdrop-blur-md shadow-2xl',
        className
      )}
    >
      {/* Header row */}
      <div className="flex items-center justify-between gap-2 px-4 pt-3">
        <div className="flex items-center gap-2 min-w-0">
          <Navigation className="h-4 w-4 text-primary shrink-0" />
          <span className="font-semibold truncate">
            {mirror.currentStop ? mirror.currentStop.name : 'Route complete'}
          </span>
          {statusLabel && (
            <Badge variant="secondary" className="text-xs shrink-0">
              {statusLabel}
            </Badge>
          )}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <span className="text-xs text-muted-foreground hidden sm:inline">{driverName}</span>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Stop mirroring driver"
              className="text-muted-foreground hover:text-foreground transition-colors"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {/* Progress */}
      <div className="px-4 pt-2">
        <div className="flex items-center justify-between text-xs text-muted-foreground mb-1">
          <span>{mirror.batchName}</span>
          <span>
            {mirror.completedStops}/{mirror.totalStops} stops
          </span>
        </div>
        <Progress value={mirror.progress} className="h-1.5" />
      </div>

      {/* Metrics */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-px bg-border/60 mt-3 rounded-b-xl overflow-hidden">
        <Metric icon={<Clock className="h-4 w-4" />} label="ETA" value={etaLabel} />
        <Metric icon={<MapPin className="h-4 w-4" />} label="Distance" value={distanceLabel} />
        <Metric
          icon={<Gauge className="h-4 w-4" />}
          label="Speed"
          value={speedKmh != null ? `${speedKmh} km/h` : '--'}
        />
        <Metric
          icon={mirror.nextStop ? <Flag className="h-4 w-4" /> : <CheckCircle2 className="h-4 w-4" />}
          label={mirror.nextStop ? 'Next stop' : 'Status'}
          value={mirror.nextStop ? mirror.nextStop.name : 'Final stop'}
        />
      </div>
    </div>
  );
}

function Metric({
  icon,
  label,
  value,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
}) {
  return (
    <div className="bg-background px-3 py-2">
      <div className="flex items-center gap-1.5 text-muted-foreground text-[11px] uppercase tracking-wide">
        {icon}
        <span>{label}</span>
      </div>
      <p className="text-sm font-medium truncate mt-0.5">{value}</p>
    </div>
  );
}
