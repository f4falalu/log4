/**
 * Simulation Workspace (brief §10, §20, §22). Map-first: collapsible left
 * control panel + large map canvas + floating result. The production twin is
 * read-only here — scenarios are a sandbox (§10). Baseline / Scenario / Delta
 * map states are all derived from a real SimulationResult (§22).
 */

import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { PanelLeftOpen, ChevronLeft, FlaskConical } from 'lucide-react';
import { useDigitalTwin } from '@/hooks/useDigitalTwin';
import { useScenario, useUpdateScenario } from '@/hooks/useScenarios';
import { useSimulationRun, useLatestRun } from '@/hooks/useSimulationRun';
import { useSimulationStore } from '@/stores/simulationStore';
import { useAbilityContext } from '@/rbac/AbilityProvider';
import { runSimulation } from '@/domain/simulation/runSimulation';
import type { SimulationResult } from '@/domain/simulation/types';
import { TwinMap } from '@/components/intelligence/TwinMap';
import { LayerControl } from '@/components/intelligence/LayerControl';
import { EntityInspector } from '@/components/intelligence/EntityInspector';
import { ScenarioControlPanel } from '@/components/intelligence/ScenarioControlPanel';
import { ScenarioResultPanel } from '@/components/intelligence/ScenarioResultPanel';
import { ScenarioLibrary } from '@/components/intelligence/ScenarioLibrary';
import { ScenarioComparison } from '@/components/intelligence/ScenarioComparison';
import { Button } from '@/components/ui/button';

type ViewMode = 'baseline' | 'scenario' | 'delta';

export default function SimulationPage() {
  const [searchParams] = useSearchParams();
  const { data: twin } = useDigitalTwin({ timeMode: 'simulation' });
  const { can } = useAbilityContext();

  const {
    activeScenarioId, setActiveScenario,
    layers, toggleLayer, setLayer,
    selectedEntity, selectEntity, clearSelection,
    controlPanelCollapsed, toggleControlPanel,
    mapViewMode, setMapViewMode,
    mapDimension, setMapDimension,
    comparisonIds, toggleComparison, clearComparison,
  } = useSimulationStore();

  const { data: loadedScenario } = useScenario(activeScenarioId ?? undefined);
  const { data: latestRun } = useLatestRun(activeScenarioId ?? undefined);
  const updateScenario = useUpdateScenario();
  const runMutation = useSimulationRun();

  const [working, setWorking] = useState(loadedScenario ?? null);
  const [result, setResult] = useState<SimulationResult | null>(null);
  const [compareOpen, setCompareOpen] = useState(false);

  // seed working scenario when the active scenario changes (not on every refetch)
  useEffect(() => {
    if (loadedScenario) setWorking(loadedScenario);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadedScenario?.id]);

  // seed result from the latest persisted run
  useEffect(() => {
    setResult(latestRun?.result ?? null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [latestRun?.id, activeScenarioId]);

  // baseline (current policy continued) — only needed once a scenario result exists (§23),
  // and only recomputes on cost/horizon changes, not assumption keystrokes (§33)
  const baselineResult = useMemo(() => {
    if (!twin || !working || !result) return null;
    return runSimulation(twin, { ...working, assumptions: [], policyOverrides: {} });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [twin, result, working?.costModel, working?.horizonStart, working?.horizonEnd]);

  // delta view emphasises the cost heat layer
  useEffect(() => {
    if (mapViewMode === 'delta') setLayer('cost', true);
  }, [mapViewMode, setLayer]);

  const displayResult = mapViewMode === 'baseline' ? baselineResult : result;
  const ctx = useMemo(() => ({ twin: twin!, result: displayResult }), [twin, displayResult]);

  const handleRun = async () => {
    if (!working || !twin) return;
    await updateScenario.mutateAsync(working); // persist edits first (reproducibility)
    const r = await runMutation.mutateAsync({ scenario: working, twin });
    setResult(r);
    if (mapViewMode === 'baseline') setMapViewMode('scenario');
  };

  const handleCompare = () => {
    if (activeScenarioId && !comparisonIds.includes(activeScenarioId)) toggleComparison(activeScenarioId);
    setCompareOpen(true);
  };

  // --- Library view (no active scenario) ---
  if (!activeScenarioId || !twin) {
    return (
      <div className="h-[calc(100vh-3.5rem)] w-full overflow-y-auto">
        {twin ? (
          <ScenarioLibrary costParameters={twin.costParameters} onOpen={(id) => setActiveScenario(id)} />
        ) : (
          <div className="flex h-full items-center justify-center text-sm text-muted-foreground">Loading workspace…</div>
        )}
      </div>
    );
  }

  const canRun = can('simulation.run');

  return (
    <div className="relative flex h-[calc(100vh-3.5rem)] w-full overflow-hidden">
      {/* left control panel */}
      {working && !controlPanelCollapsed && (
        <ScenarioControlPanel
          scenario={working}
          onChange={setWorking}
          onRun={handleRun}
          running={runMutation.isPending || updateScenario.isPending}
          canRun={canRun}
          onCollapse={() => toggleControlPanel(true)}
        />
      )}

      {/* map canvas */}
      <div className="relative min-w-0 flex-1">
        <TwinMap
          twin={twin}
          result={displayResult}
          layers={layers}
          onSelectEntity={selectEntity}
          enable3D
          dimension={mapDimension}
        />

        {/* top bar */}
        <div className="absolute left-4 right-4 top-4 z-10 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            {controlPanelCollapsed && (
              <Button variant="secondary" size="sm" className="gap-1.5" onClick={() => toggleControlPanel(false)}>
                <PanelLeftOpen className="h-4 w-4" /> Controls
              </Button>
            )}
            <Button variant="ghost" size="sm" className="gap-1.5 bg-card/90 backdrop-blur-md" onClick={() => { setActiveScenario(null); clearComparison(); }}>
              <ChevronLeft className="h-4 w-4" /> Library
            </Button>
            <span className="flex items-center gap-1.5 rounded-lg bg-card/90 px-3 py-1.5 text-sm font-medium shadow-sm backdrop-blur-md">
              <FlaskConical className="h-4 w-4 text-primary" /> {working?.name}
            </span>
          </div>

          {/* view mode segmented control */}
          <div className="flex items-center gap-0.5 rounded-lg border border-border bg-card/90 p-0.5 shadow-sm backdrop-blur-md">
            {(['baseline', 'scenario', 'delta'] as ViewMode[]).map((m) => (
              <button
                key={m}
                onClick={() => setMapViewMode(m)}
                disabled={m !== 'scenario' && !result}
                className={`rounded-md px-2.5 py-1 text-xs capitalize transition-colors ${
                  mapViewMode === m ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground disabled:opacity-40'
                }`}
              >
                {m}
              </button>
            ))}
          </div>
        </div>

        {/* layer control */}
        <div className="absolute right-4 top-16 z-10">
          <LayerControl
            ctx={ctx}
            visibility={layers}
            onToggle={toggleLayer}
            dimension={mapDimension}
            onDimensionChange={setMapDimension}
          />
        </div>

        {/* result panel */}
        {displayResult && (
          <div className="absolute bottom-4 right-4 z-20">
            <ScenarioResultPanel
              result={displayResult}
              baseline={mapViewMode === 'baseline' ? null : baselineResult}
              currency={twin.costParameters.currency}
              onCompare={handleCompare}
            />
          </div>
        )}

        {/* entity inspector */}
        {selectedEntity && (
          <div className="absolute bottom-4 left-4 z-20">
            <EntityInspector
              entity={selectedEntity}
              twin={twin}
              result={result}
              onClose={clearSelection}
              onSimulate={() => { /* already in simulation; focus the entity */ }}
            />
          </div>
        )}

        {/* comparison overlay */}
        {compareOpen && working && (
          <ScenarioComparison
            twin={twin}
            baselineScenario={working}
            scenarioIds={comparisonIds.length > 0 ? comparisonIds : [activeScenarioId]}
            onClose={() => setCompareOpen(false)}
          />
        )}
      </div>
    </div>
  );
}
