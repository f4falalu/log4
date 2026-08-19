/**
 * EntityInspector — contextual, entity-aware inspector (brief §6).
 *
 * Opens in place over the map (never navigates away). Content is derived from
 * real twin data; unavailable fields degrade gracefully to "—". Each entity
 * exposes a "Simulate" action that carries the entity into the Simulation
 * workspace.
 */

import { X, Play, Warehouse as WarehouseIcon, Building2, Truck, Route as RouteIcon, Hexagon, History } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import type { SupplyChainTwin } from '@/domain/twin/types';
import type { SimulationResult } from '@/domain/simulation/types';
import { haversineKm } from '@/domain/geo';
import type { EntityKind, SelectedEntity } from '@/stores/simulationStore';

interface EntityInspectorProps {
  entity: SelectedEntity;
  twin: SupplyChainTwin;
  result?: SimulationResult | null;
  onClose: () => void;
  onSimulate: (entity: SelectedEntity) => void;
  onViewHistory?: (entity: SelectedEntity) => void;
}

const KIND_ICON: Record<EntityKind, typeof Building2> = {
  facility: Building2,
  warehouse: WarehouseIcon,
  vehicle: Truck,
  route: RouteIcon,
  zone: Hexagon,
};

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 py-1.5">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="text-right text-sm font-medium">{value ?? '—'}</span>
    </div>
  );
}

export function EntityInspector({ entity, twin, result, onClose, onSimulate, onViewHistory }: EntityInspectorProps) {
  const Icon = KIND_ICON[entity.kind];
  const currency = twin.costParameters.currency ?? 'NGN';
  const fmtCost = (n?: number | null) =>
    n === undefined || n === null ? '—' : new Intl.NumberFormat(undefined, { style: 'currency', currency, maximumFractionDigits: 0 }).format(n);

  const { title, subtitle, rows } = buildContent(entity, twin, result, fmtCost);

  return (
    <div className="pointer-events-auto flex w-80 flex-col rounded-xl border border-border bg-card/95 backdrop-blur-md shadow-xl">
      <div className="flex items-start justify-between gap-2 border-b border-border p-3">
        <div className="flex items-center gap-2">
          <div className="rounded-lg bg-primary/10 p-2">
            <Icon className="h-4 w-4 text-primary" />
          </div>
          <div>
            <p className="text-sm font-semibold leading-tight">{title}</p>
            <p className="text-xs capitalize text-muted-foreground">{subtitle}</p>
          </div>
        </div>
        <Button variant="ghost" size="icon" className="h-7 w-7" onClick={onClose} aria-label="Close inspector">
          <X className="h-4 w-4" />
        </Button>
      </div>

      <div className="max-h-[45vh] overflow-y-auto px-3 py-2">
        {rows.length === 0 ? (
          <p className="py-2 text-sm text-muted-foreground">This entity could not be found in the current twin.</p>
        ) : (
          <div className="divide-y divide-border/60">
            {rows.map((r) => (
              <Row key={r.label} label={r.label} value={r.value} />
            ))}
          </div>
        )}
      </div>

      <div className="flex items-center gap-2 border-t border-border p-3">
        <Button size="sm" className="flex-1 gap-1.5" onClick={() => onSimulate(entity)}>
          <Play className="h-3.5 w-3.5" /> Simulate
        </Button>
        <Button
          size="sm"
          variant="outline"
          className="gap-1.5"
          onClick={() => onViewHistory?.(entity)}
          disabled={!onViewHistory}
          title="Historical replay — coming soon"
        >
          <History className="h-3.5 w-3.5" /> History
        </Button>
      </div>
    </div>
  );
}

function buildContent(
  entity: SelectedEntity,
  twin: SupplyChainTwin,
  result: SimulationResult | null | undefined,
  fmtCost: (n?: number | null) => string,
): { title: string; subtitle: string; rows: { label: string; value: React.ReactNode }[] } {
  switch (entity.kind) {
    case 'facility': {
      const f = twin.facilities.find((x) => x.id === entity.id);
      if (!f) return { title: 'Facility', subtitle: 'facility', rows: [] };
      const nearestWh = twin.warehouses
        .filter((w) => w.available)
        .map((w) => ({ w, d: haversineKm(f, w) }))
        .sort((a, b) => a.d - b.d)[0];
      const risk = result?.facilitiesAtRisk.find((r) => r.facilityId === f.id);
      return {
        title: f.name,
        subtitle: 'facility',
        rows: [
          { label: 'Type', value: f.type },
          { label: 'LGA', value: f.lga },
          { label: 'Status', value: risk ? <Badge variant="destructive">{risk.reason.replace(/_/g, ' ')}</Badge> : f.operationalStatus ?? (result ? <Badge variant="secondary">served</Badge> : undefined) },
          { label: 'Assigned warehouse', value: nearestWh ? `${nearestWh.w.name} (${nearestWh.d.toFixed(1)} km)` : undefined },
          { label: 'Avg demand / cycle', value: f.demandPerCycle },
          { label: 'SLA (hours)', value: f.slaHours },
          { label: 'Cost-to-serve', value: fmtCost(result?.facilityCostToServe[f.id]) },
        ],
      };
    }
    case 'warehouse': {
      const w = twin.warehouses.find((x) => x.id === entity.id);
      if (!w) return { title: 'Warehouse', subtitle: 'warehouse', rows: [] };
      const children = twin.warehouses.filter((x) => x.parentId === w.id).length;
      const served = twin.facilities.filter((f) => {
        const nearest = twin.warehouses
          .filter((x) => x.available)
          .map((x) => ({ id: x.id, d: haversineKm(f, x) }))
          .sort((a, b) => a.d - b.d)[0];
        return nearest?.id === w.id;
      }).length;
      return {
        title: w.name,
        subtitle: 'warehouse',
        rows: [
          { label: 'Type', value: w.type },
          { label: 'Availability', value: w.available ? <Badge variant="secondary">available</Badge> : <Badge variant="destructive">unavailable</Badge> },
          { label: 'Capacity', value: w.capacity },
          { label: 'Child nodes', value: children },
          { label: 'Facilities served (nearest)', value: served },
          { label: 'Storage conditions', value: w.storageConditions?.join(', ') },
        ],
      };
    }
    case 'vehicle': {
      const v = twin.vehicles.find((x) => x.id === entity.id);
      if (!v) return { title: 'Vehicle', subtitle: 'vehicle', rows: [] };
      return {
        title: v.type ? `${v.type} ${v.id.slice(0, 6)}` : `Vehicle ${v.id.slice(0, 6)}`,
        subtitle: 'vehicle',
        rows: [
          { label: 'Type', value: v.type },
          { label: 'Capacity (units)', value: v.capacityUnits },
          { label: 'Max weight (kg)', value: v.capacityWeightKg },
          { label: 'Availability', value: v.available ? 'Available' : 'Unavailable' },
          { label: 'Fuel (L/km)', value: v.fuelConsumptionLPerKm?.toFixed(3) },
        ],
      };
    }
    case 'route': {
      const r = twin.routes.find((x) => x.id === entity.id);
      if (!r) return { title: 'Route', subtitle: 'route', rows: [] };
      const wh = twin.warehouses.find((w) => w.id === r.warehouseId);
      return {
        title: `Route ${r.id.slice(0, 6)}`,
        subtitle: 'route',
        rows: [
          { label: 'Stops', value: r.facilityIds.length },
          { label: 'Distance (km)', value: r.distanceKm?.toFixed(1) },
          { label: 'Duration (min)', value: r.durationMin },
          { label: 'Origin warehouse', value: wh?.name },
          { label: 'Status', value: r.status },
        ],
      };
    }
    case 'zone': {
      const z = twin.zones.find((x) => x.id === entity.id);
      if (!z) return { title: 'Zone', subtitle: 'zone', rows: [] };
      return {
        title: z.name,
        subtitle: 'zone',
        rows: [
          { label: 'Facilities', value: z.facilityIds.length },
          { label: 'Centre', value: z.center ? `${z.center.lat.toFixed(3)}, ${z.center.lng.toFixed(3)}` : undefined },
        ],
      };
    }
    default:
      return { title: 'Entity', subtitle: entity.kind, rows: [] };
  }
}
