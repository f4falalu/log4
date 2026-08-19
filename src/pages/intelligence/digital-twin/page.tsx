/**
 * Digital Twin — map-first observation of the current supply-chain network
 * (brief §3–§6). Observe → Inspect → (Simulate). The map is the primary canvas;
 * inspection happens in place; "Simulate" carries an entity to /simulation.
 */

import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { Building2, Warehouse, Truck, Route as RouteIcon, AlertTriangle, Loader2 } from 'lucide-react';
import { useDigitalTwin } from '@/hooks/useDigitalTwin';
import { useSimulationStore, type SelectedEntity } from '@/stores/simulationStore';
import { TwinMap } from '@/components/intelligence/TwinMap';
import { LayerControl } from '@/components/intelligence/LayerControl';
import { EntityInspector } from '@/components/intelligence/EntityInspector';
import { fmtNumber } from '@/lib/simFormat';

function StatChip({ icon: Icon, label, value }: { icon: typeof Building2; label: string; value: number }) {
  return (
    <div className="flex items-center gap-2 rounded-lg px-2.5 py-1.5">
      <Icon className="h-4 w-4 text-muted-foreground" />
      <div className="leading-none">
        <span className="text-sm font-semibold">{fmtNumber(value)}</span>
        <span className="ml-1.5 text-xs text-muted-foreground">{label}</span>
      </div>
    </div>
  );
}

export default function DigitalTwinPage() {
  const navigate = useNavigate();
  const { data: twin, isLoading, error } = useDigitalTwin();
  const {
    layers,
    toggleLayer,
    selectedEntity,
    selectEntity,
    clearSelection,
    mapDimension,
    setMapDimension,
  } = useSimulationStore();

  const ctx = useMemo(() => ({ twin: twin!, result: null }), [twin]);

  const handleSimulate = (entity: SelectedEntity) => {
    navigate(`/intelligence/simulation?focus=${entity.kind}:${entity.id}`);
  };

  const isEmpty = twin && twin.facilities.length === 0 && twin.warehouses.length === 0;

  return (
    <div className="relative h-[calc(100vh-3.5rem)] w-full overflow-hidden">
      {twin && !isEmpty && (
        <TwinMap
          twin={twin}
          layers={layers}
          onSelectEntity={selectEntity}
          enable3D
          dimension={mapDimension}
        />
      )}

      {/* top-left: network summary ribbon */}
      {twin && !isEmpty && (
        <div className="absolute left-4 top-4 z-10 flex flex-wrap items-center gap-1 rounded-xl border border-border bg-card/95 px-1.5 py-1 shadow-lg backdrop-blur-md">
          <StatChip icon={Building2} label="facilities" value={twin.facilities.length} />
          <div className="h-6 w-px bg-border" />
          <StatChip icon={Warehouse} label="warehouses" value={twin.warehouses.length} />
          <div className="h-6 w-px bg-border" />
          <StatChip icon={Truck} label="vehicles" value={twin.vehicles.length} />
          <div className="h-6 w-px bg-border" />
          <StatChip icon={RouteIcon} label="routes" value={twin.routes.length} />
        </div>
      )}

      {/* top-right: layer control */}
      {twin && !isEmpty && (
        <div className="absolute right-4 top-4 z-10">
          <LayerControl
            ctx={ctx}
            visibility={layers}
            onToggle={toggleLayer}
            dimension={mapDimension}
            onDimensionChange={setMapDimension}
          />
        </div>
      )}

      {/* right: entity inspector */}
      {twin && selectedEntity && (
        <div className="absolute right-4 top-24 z-20">
          <EntityInspector
            entity={selectedEntity}
            twin={twin}
            onClose={clearSelection}
            onSimulate={handleSimulate}
          />
        </div>
      )}

      {/* loading */}
      {isLoading && (
        <div className="absolute inset-0 z-30 flex items-center justify-center bg-background/60 backdrop-blur-sm">
          <div className="flex items-center gap-2 text-muted-foreground">
            <Loader2 className="h-5 w-5 animate-spin" />
            <span className="text-sm">Resolving digital twin…</span>
          </div>
        </div>
      )}

      {/* error / empty */}
      {(error || isEmpty) && !isLoading && (
        <div className="absolute inset-0 z-30 flex items-center justify-center">
          <div className="max-w-md rounded-xl border border-border bg-card p-6 text-center shadow-lg">
            <AlertTriangle className="mx-auto mb-3 h-8 w-8 text-muted-foreground" />
            <h2 className="text-base font-semibold">
              {error ? 'Could not load the digital twin' : 'No network to display'}
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              {error
                ? 'There was a problem resolving this workspace. Check your connection and try again.'
                : 'This workspace has no facilities or warehouses yet. Add them under Network/Warehouses to build the twin.'}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
