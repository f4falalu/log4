/**
 * ScenarioLibrary (brief §25). Lists scenarios with status/baseline/created and
 * Open / Duplicate / Rename / Archive actions. "New Scenario" seeds a draft from
 * the workspace's real cost parameters (no fabricated values) and opens it.
 */

import { Plus, Copy, Pencil, Archive, FlaskConical, Play } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { useScenarios, useCreateScenario, useDuplicateScenario, useSetScenarioStatus, useRenameScenario, useScenario } from '@/hooks/useScenarios';
import type { Scenario, ScenarioStatus } from '@/domain/simulation/types';
import type { CostParameters } from '@/domain/twin/types';
import type { CreateScenarioInput } from '@/domain/scenario/schema';

interface Props {
  costParameters: CostParameters;
  onOpen: (scenarioId: string) => void;
}

const STATUS_VARIANT: Record<ScenarioStatus, 'default' | 'secondary' | 'destructive' | 'outline'> = {
  draft: 'outline',
  ready: 'secondary',
  running: 'secondary',
  completed: 'default',
  failed: 'destructive',
  archived: 'outline',
};

function isoDate(offsetDays = 0): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

export function ScenarioLibrary({ costParameters, onOpen }: Props) {
  const { data: scenarios, isLoading } = useScenarios();
  const create = useCreateScenario();
  const duplicate = useDuplicateScenario();
  const setStatus = useSetScenarioStatus();
  const rename = useRenameScenario();

  const handleCreate = async () => {
    // Seed the cost model from real workspace parameters (provenance-clean, §9)
    const input: CreateScenarioInput = {
      name: 'New scenario',
      baselineSource: 'current',
      baselineDate: isoDate(0),
      horizonStart: isoDate(0),
      horizonEnd: isoDate(30),
      assumptions: [],
      policyOverrides: {},
      costModel: {
        contractType: 'per_km',
        currency: costParameters.currency,
        ratePerKm: costParameters.operationalCostPerKm,
        fuelPricePerLiter: costParameters.fuelPricePerLiter,
      },
    };
    const scenario = await create.mutateAsync(input);
    onOpen(scenario.id);
  };

  return (
    <div className="mx-auto max-w-4xl p-6">
      <div className="mb-6 flex items-center justify-between">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold">
            <FlaskConical className="h-5 w-5 text-primary" /> Simulation scenarios
          </h1>
          <p className="text-sm text-muted-foreground">Model a change, run the future, compare alternatives before deciding.</p>
        </div>
        <Button className="gap-2" onClick={handleCreate} disabled={create.isPending}>
          <Plus className="h-4 w-4" /> New scenario
        </Button>
      </div>

      {isLoading && <p className="text-sm text-muted-foreground">Loading scenarios…</p>}

      {!isLoading && (scenarios?.length ?? 0) === 0 && (
        <div className="rounded-xl border border-dashed border-border p-10 text-center">
          <FlaskConical className="mx-auto mb-3 h-8 w-8 text-muted-foreground" />
          <p className="font-medium">No scenarios yet</p>
          <p className="mb-4 text-sm text-muted-foreground">Create your first scenario to start simulating.</p>
          <Button className="gap-2" onClick={handleCreate} disabled={create.isPending}>
            <Plus className="h-4 w-4" /> New scenario
          </Button>
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        {(scenarios ?? []).map((s: Scenario) => (
          <div key={s.id} className="group rounded-xl border border-border bg-card p-4 transition-shadow hover:shadow-md">
            <div className="flex items-start justify-between gap-2">
              <button className="text-left" onClick={() => onOpen(s.id)}>
                <p className="font-medium leading-tight hover:underline">{s.name}</p>
                <p className="text-xs text-muted-foreground">{s.description || 'No description'}</p>
              </button>
              <Badge variant={STATUS_VARIANT[s.status]} className="capitalize">{s.status}</Badge>
            </div>
            <div className="mt-3 flex items-center gap-3 text-xs text-muted-foreground">
              <span>Baseline: {s.baselineSource}</span>
              {s.createdAt && <span>· {new Date(s.createdAt).toLocaleDateString()}</span>}
            </div>
            <div className="mt-3 flex items-center gap-1 opacity-80 transition-opacity group-hover:opacity-100">
              <Button size="sm" className="h-7 gap-1" onClick={() => onOpen(s.id)}>
                <Play className="h-3 w-3" /> Open
              </Button>
              <ScenarioMenuButtons
                onDuplicate={() => duplicate.mutate(s)}
                onRename={() => {
                  const name = window.prompt('Rename scenario', s.name);
                  if (name && name.trim()) rename.mutate({ id: s.id, name: name.trim() });
                }}
                onArchive={() => setStatus.mutate({ id: s.id, status: 'archived' })}
              />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// duplicate needs the full scenario (assumptions/overrides). Fetch on demand.
function ScenarioMenuButtons({
  onDuplicate,
  onRename,
  onArchive,
}: {
  onDuplicate: () => void;
  onRename: () => void;
  onArchive: () => void;
}) {
  return (
    <>
      <Button size="sm" variant="ghost" className="h-7 w-7 p-0" title="Duplicate" onClick={onDuplicate}>
        <Copy className="h-3.5 w-3.5" />
      </Button>
      <Button size="sm" variant="ghost" className="h-7 w-7 p-0" title="Rename" onClick={onRename}>
        <Pencil className="h-3.5 w-3.5" />
      </Button>
      <Button size="sm" variant="ghost" className="h-7 w-7 p-0" title="Archive" onClick={onArchive}>
        <Archive className="h-3.5 w-3.5" />
      </Button>
    </>
  );
}
