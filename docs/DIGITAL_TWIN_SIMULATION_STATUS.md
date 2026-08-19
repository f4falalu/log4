# Digital Twin + Simulation — Build Status & Progress Log

> **Purpose:** a durable record of *what was built*, *current state*, *what's
> left*, and *what is provisional and likely to be revamped*. Companion to the
> architecture reference in [DIGITAL_TWIN_SIMULATION.md](./DIGITAL_TWIN_SIMULATION.md).
>
> **Last updated:** 2026-08-07 · **Phase:** 1 (deterministic foundation) ·
> **Status:** Built + deployed to DB; end-to-end live validation still pending.

---

## TL;DR

Phase 1 delivers a map-first, **deterministic** Digital Twin + Simulation
workspace under `/intelligence`. No ML, Monte Carlo, optimizer, or LLM — those
are deliberately deferred behind clean extension points. The domain engines are
framework-free and unit-tested; the DB schema, RLS, and RBAC are applied; the UI
builds and typechecks clean.

**Expect to revamp** the simulation routing model, demand inputs, and parts of
the map UX once real historical data and product feedback arrive — see
[§6 Likely to be revamped](#6-likely-to-be-revamped).

---

## 1. What was built (by deliverable)

| # | Deliverable | State | Where |
|---|---|---|---|
| 1 | Repository audit + architecture plan | ✅ Done | plan file / this doc |
| 2 | Digital Twin domain model | ✅ Done | `src/domain/twin/*` |
| 3 | Digital Twin map experience | ✅ Done | `src/pages/intelligence/digital-twin/`, `components/intelligence/TwinMap.tsx` |
| 4 | Entity inspectors (facility/warehouse/vehicle/route/zone) | ✅ Done | `components/intelligence/EntityInspector.tsx` |
| 5 | Temporal state architecture (current/historical/simulation) | ✅ Done | `src/domain/twin/temporal.ts` |
| 6 | Historical replay foundation | ⚙️ Interface-only | `ReplayProvider` in `temporal.ts` (no animation engine) |
| 7 | Scenario domain model | ✅ Done | `src/domain/simulation/types.ts`, `scenario/*` |
| 8 | Scenario Library | ✅ Done | `components/intelligence/ScenarioLibrary.tsx` |
| 9 | Simulation Workspace | ✅ Done | `src/pages/intelligence/simulation/page.tsx` |
| 10 | Policy override engine | ✅ Done | `scenario/operations.ts` (`mergePolicy`) |
| 11 | Deterministic Cost-to-Serve engine | ✅ Done | `src/domain/cost/*` |
| 12 | Simulation Engine V1 | ✅ Done | `src/domain/simulation/runSimulation.ts` |
| 13 | Scenario Result UI | ✅ Done | `components/intelligence/ScenarioResultPanel.tsx` |
| 14 | Scenario Comparison UI | ✅ Done | `components/intelligence/ScenarioComparison.tsx` |
| 15 | Historical calibration interfaces | ⚙️ Interface-only | `src/domain/calibration/types.ts` |
| 16 | Supabase migrations | ✅ Applied | `supabase/migrations/20260801000001/02` |
| 17 | RBAC integration | ✅ Done | `digital_twin.read`, `simulation.{read,create,run,archive}` |
| 18 | Domain tests | ✅ 36 passing | `src/domain/**/__tests__` |
| 19 | Documentation | ✅ Done | this + architecture doc |
| 20 | Future extension interfaces (MC/ML/ETA/OR/copilot) | ✅ Seams in place | `DemandProvider`/`TravelModel`, calibration/replay ifaces |

Legend: ✅ done · ⚙️ interface-only (deliberately shallow this phase) · 🔲 not started

---

## 2. Current deployment state

- **Migrations applied** to remote DB `nksxyuuyklokpsuqwicl` on 2026-08-02:
  `20260801000001` (tables `simulation_scenarios` / `scenario_assumptions` /
  `scenario_policy_overrides` / `simulation_runs` + workspace-isolation RLS) and
  `20260801000002` (permission catalog rows + role matrix).
- **`src/integrations/supabase/types.ts` regenerated** from the DB; the temporary
  `const sdb = supabase as any` casts were removed from `useScenarios.ts` and
  `useSimulationRun.ts` — hooks now use the typed client. Project typechecks clean.
- Writes to `simulation_*` are RLS-gated to `owner`/`admin`/`ops_manager`/
  `fleet_manager` via `has_workspace_role`; reads to any workspace member.

---

## 3. File inventory

**Domain (framework-free, tested)** — `src/domain/`
- `geo.ts`, `hash.ts`, `index.ts` (barrel)
- `twin/{types,buildDigitalTwin,temporal}.ts`
- `cost/{types,strategies,CostEngine}.ts`
- `simulation/{types,providers,runSimulation}.ts`
- `scenario/{schema,operations}.ts`
- `calibration/types.ts`
- `__tests__/fixtures.ts` + `cost/__tests__`, `simulation/__tests__`, `scenario/__tests__`

**Data hooks** — `src/hooks/`
- `useDigitalTwin.ts`, `useScenarios.ts`, `useSimulationRun.ts`

**Map + UI**
- `src/lib/{twinMapFeatures,simFormat}.ts`
- `src/map/layers/twin/registry.ts`
- `src/stores/simulationStore.ts`
- `src/components/intelligence/{TwinMap,LayerControl,EntityInspector,ScenarioControlPanel,ScenarioResultPanel,ScenarioLibrary,ScenarioComparison}.tsx`
- `src/pages/intelligence/{digital-twin,simulation}/page.tsx`

**DB** — `supabase/migrations/20260801000001_simulation_scenarios.sql`, `…02_simulation_rbac_permissions.sql`

**Wiring** — `src/App.tsx` (routes+gates), `src/pages/intelligence/layout.tsx` (nav+breadcrumbs), `src/rbac/types.ts` (Permission union)

---

## 4. Verification status

- ✅ `npx vitest run src/domain` — 36/36 pass (determinism, cost strategies,
  levers, overrides, duplication, deltas incl. missing-baseline, empty/risk).
- ✅ `npm run build` — production build bundles all new modules.
- ✅ `tsc` — no errors in new files (project typechecks clean post-regen).
- 🔲 **Live end-to-end (§39 journey)** — NOT yet walked on a running instance
  with real workspace data (twin → inspect → Simulate → change frequency → Run →
  Duplicate → Compare). This is the main open verification.
- 🔲 **RLS/RBAC live check** — cross-workspace isolation + viewer-cannot-run not
  yet confirmed against the deployed DB.

---

## 5. What's left

### Finish Phase 1
- Walk the live end-to-end journey; fix anything that surfaces with real data.
- Confirm RLS isolation + role gating on the deployed DB.
- Real per-facility **demand** input (engine currently imputes 1 unit/cycle and
  flags it) — source from historical deliveries or a demand column.
- Zone polygons: twin `zones` only carries `region_center`; upgrade the zone
  layer to real boundaries via `zone_configurations` PostGIS geometry.
- Replace `window.prompt` rename with a proper dialog.

### Interface-only (implement when data/priorities allow)
- **Historical replay** animation (timeline/scrub/play) against
  `driver_gps_events` / `mod4_events` / `delivery_logs`.
- **Calibration** — actual-vs-simulated variance over the ~1yr dataset + UI.
- **MapLibre-native clustering** + viewport querying (`get_map_data_in_view`
  `getBounds()` port) for very large (2k+) networks.

### Future phases (explicitly out of scope; seams exist)
- Demand ML (TimesFM) / ETA / failure prediction → implement `DemandProvider` /
  `TravelModel` (`simulation/providers.ts`).
- Monte Carlo → wrap `runSimulation` over sampled inputs.
- OR optimization (VRP / fleet / facility / network) → chooses policies, feeds
  back as scenarios; reuse `src/lib/algorithms/*`.
- AI decision copilot → consumes `SimulationResult` + comparison deltas.
- "Apply to production" → intentionally never built in this line of work.

---

## 6. Likely to be revamped

Things that are **load-bearing and stable** vs **provisional**, so a future
revamp knows what it can safely change:

**Stable (don't casually break):**
- The domain boundary — engines never import React/Supabase; UI/data map into
  them. Determinism contract (`input_hash`, `simulation_version`).
- The `DemandProvider` / `TravelModel` / `CostStrategy` seams.
- DB schema shape (workspace-scoped, JSONB result + normalized `metrics`, RLS).

**Provisional (expect to change):**
- **Simulation routing model** — V1 is a nearest-neighbour + cycle-scaling
  *approximation* (assigns to nearest warehouse, batches by duration/capacity,
  scales by average cycles). It's transparent and monotonic in the levers, but
  it is NOT real VRP. When the Optimization Engine lands, this should be replaced
  (or fed by it), not patched.
- **Fleet-sizing & service-level formulas** — `serviceLevel = target × coverage
  × fleetAdequacy` and the trips-per-vehicle-per-day heuristic are deliberate
  simplifications; likely to be recalibrated against historical actuals.
- **Cost distribution to facilities** — per-facility cost-to-serve is weighted by
  delivery cycles, not by true routed distance; refine once routing is real.
- **Demand handling** — imputed 1 unit/cycle is a placeholder.
- **Map UX** — zone-as-points, no clustering, static theme (no live light/dark
  re-init), inspector layout. All safe to redesign; the layer *registry* is the
  intended extension point.
- **Baseline recompute** runs client-side on cost/horizon change; may move to an
  edge function for large workspaces (engine is pure TS, moves unchanged).

**If revamping wholesale:** keep the domain `index.ts` public API and the DB
tables; rebuild UI and swap the routing/cost internals behind the existing
`runSimulation` / `CostEngine` signatures so persisted runs stay reproducible
(bump `simulation_version` if engine math changes).

---

## 7. How to run / verify

```bash
# domain tests
npx vitest run src/domain

# production build
npm run build

# dev server (walk the §39 journey at /intelligence/digital-twin and /simulation)
npm run dev   # http://localhost:8080

# after any migration change, regenerate types:
#   supabase gen types typescript --project-id <id> > src/integrations/supabase/types.ts
```

Related memory: `project_digital_twin_simulation.md`.
