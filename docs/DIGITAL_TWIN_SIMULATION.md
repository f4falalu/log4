# Digital Twin + Simulation Workspace

Phase 1 — the deterministic Digital Twin and Simulation foundation inside
`/intelligence`. This is the base upon which future Monte Carlo, demand ML
(TimesFM), ETA prediction, and OR optimization will later operate. **None of
those are implemented in this phase** — only clean extension points are left.

> Product principle: a planner can *see the supply chain → change an assumption
> → run the future → see the operational consequences → understand the cost →
> compare alternatives* before making the real-world decision.

---

## 1. Layers & data flow

```
Operational tables ──buildDigitalTwin()──▶ SupplyChainTwin (domain model)
                                                   │
              Scenario (assumptions + policy overrides + cost model)
                                                   │
                    runSimulation({ twin, scenario })  ← deterministic, framework-free
                                                   ▼
              SimulationResult (metrics + cost breakdown + per-facility risk/cost)
                          │                                  │
                persist simulation_runs            render on map + result panel
                (input_hash, version, result)              │
                                                    Scenario comparison
```

- **Digital Twin is a domain model, not a second database.** It resolves the
  current workspace into a `SupplyChainTwin` from the **canonical** operational
  tables (`facilities`, `warehouses`, `vehicles`, `routes`, …). Missing data
  stays missing — nothing is fabricated.
- **Simulation never mutates production.** It only writes to `simulation_*`
  tables. "Apply to production" is intentionally not built.
- **Deterministic in V1.** Same twin fingerprint + assumptions + policy + cost
  model + version ⇒ identical result and identical `input_hash`.

---

## 2. Domain layer (`src/domain/`, framework-free + unit-tested)

| Area | Files | Notes |
|---|---|---|
| Twin | `twin/{types,buildDigitalTwin,temporal}.ts` | `SupplyChainTwin`, `TwinTimeMode` (`current`/`historical`/`simulation`), replay interfaces (animation deferred). |
| Cost | `cost/{types,strategies,CostEngine}.ts` | Strategy pattern: `PerRoute`/`PerKm`/`PerStop`/`Hybrid3PL`. Components computed only when parameters exist (never defaulted). Transparent breakdown + derived per-unit metrics. |
| Simulation | `simulation/{types,providers,runSimulation}.ts` | Deterministic engine + `computeDelta`. Providers (`DemandProvider`, `TravelModel`) are the ML/OR extension seam. |
| Scenario | `scenario/{schema,operations}.ts` | Zod-validated scenario/assumption/policy/cost model; `mergePolicy`, `duplicateScenario`, `upsertAssumption`. |
| Calibration | `calibration/types.ts` | Interfaces only (`CalibrationRun`, `Calibrator`) — historical variance, no impl in Phase 1. |
| Shared | `geo.ts`, `hash.ts` | Haversine + travel-time constants (mirrors the planner); deterministic FNV-1a input hashing. |

Public API is the `src/domain/index.ts` barrel. The engines never import React or
Supabase.

### Cost engine
`CostEngine.compute(input, model)` → `{ breakdown, derived }`. Contract charge is
delegated to a `CostStrategy` (per-route/km/stop/hybrid); in-house running costs
(fuel/fleet/labour/maintenance/handling) are shared. Each line carries
`{ value, included, basis }` for provenance. Derived metrics
(`costPer{Route,Trip,Stop,Km,Delivery,Facility}`) are omitted when the
denominator is 0.

### Simulation engine (V1 approximation)
Facilities are assigned to their nearest available warehouse, batched into
routes bounded by route-duration and vehicle capacity (nearest-neighbour,
id-stable), then scaled across delivery cycles in the horizon. Levers handled:
fuel price, delivery frequency (workspace or per facility-type), demand
multiplier, fleet availability, 3PL tariff, warehouse availability. Output
includes deliveries/trips/routes/distance, fleet required, vehicle utilization,
service level, facilities served + at-risk (with reasons), full cost breakdown,
and per-facility cost-to-serve.

> Precise vehicle routing is **deferred to the future Optimization Engine**
> (simulation answers "what happens under this policy", not "what is optimal").

---

## 3. Persistence (Supabase)

Migrations `supabase/migrations/20260801000001_simulation_scenarios.sql` and
`…02_simulation_rbac_permissions.sql`.

| Table | Purpose |
|---|---|
| `simulation_scenarios` | Durable scenario (name, status, baseline_source/snapshot, horizon, cost_model, version). |
| `scenario_assumptions` | Typed key/scope/value assumptions (§12). |
| `scenario_policy_overrides` | Baseline-inherited vs scenario-overridden policy. |
| `simulation_runs` | Immutable auditable run: `input_hash`, `simulation_version`, `result`, normalized `metrics`, `warnings`, `run_by`, `duration_ms`. |

All tables are `workspace_id`-scoped with the standard 4-policy RLS: read =
`is_workspace_member_v2`, writes = `has_workspace_role(... owner/admin/
ops_manager/fleet_manager)`.

### RBAC
New permissions in the catalog + role matrix (mirrors RBAC v2):
`digital_twin.read`, `simulation.read`, `simulation.create`, `simulation.run`,
`simulation.archive`. Client strings added to the `Permission` union in
`src/rbac/types.ts`; routes gated with `<ProtectedRoute permission=…>` and the
Run button with `can('simulation.run')`.

---

## 4. UI (`/intelligence/**`, map-first)

| Route | File | What |
|---|---|---|
| `/intelligence/digital-twin` | `pages/intelligence/digital-twin/page.tsx` | Full-canvas map; network ribbon; registry layer control; in-place entity inspector with **Simulate**. |
| `/intelligence/simulation` | `pages/intelligence/simulation/page.tsx` | Scenario library → workspace (collapsible control panel + map + result panel + Baseline/Scenario/Delta toggle + comparison). |

- **Map** — `components/intelligence/TwinMap.tsx` owns a `LiveMapKernel` (single
  style load, no `setStyle`), renders entities via the **layer registry**
  (`src/map/layers/twin/registry.ts`) so layers aren't hardcoded. Feature
  builders are pure (`src/lib/twinMapFeatures.ts`). Container uses `h-full
  w-full` per the documented MapLibre sizing rule.
- **State** — `src/stores/simulationStore.ts` (ephemeral, not persisted;
  modelled on `commandCenterStore`). Durable data via react-query hooks
  (`useDigitalTwin`, `useScenarios`, `useSimulationRun`, `useScenarioRuns`),
  all workspace-scoped.
- **Result / comparison** — deltas vs a baseline computed in-memory from the same
  engine; a `%` is never shown against a missing/zero baseline; comparison
  surfaces trade-offs and never auto-labels a "best" scenario.

---

## 5. Extension points (future phases — not built here)

- **Demand / ETA / failure prediction** → implement `DemandProvider` /
  `TravelModel` (`simulation/providers.ts`). `runSimulation` is agnostic to the
  source. e.g. `TimesFMDemandProvider`.
- **Monte Carlo** → wrap `runSimulation` over sampled inputs; the engine is pure
  and deterministic, so it composes.
- **Optimization (VRP/fleet/network)** → a separate concern that *chooses*
  policies; feed its output back in as a scenario. Reuse `src/lib/algorithms/*`.
- **Historical replay** → implement `ReplayProvider` (`twin/temporal.ts`)
  against `driver_gps_events` / `mod4_events` / `delivery_logs`.
- **Calibration** → implement `Calibrator` (`calibration/types.ts`) to compare
  actual vs simulated over the ~1 year historical dataset.

---

## 6. Testing & verification

- **Domain:** `npx vitest run src/domain` — cost strategies, determinism
  (identical `input_hash`), assumption levers, overrides, duplication, deltas
  incl. missing-baseline, empty/risk states (36 tests).
- **Build:** `npm run build` (vite; no tsc gate).
- **End-to-end (brief §39):** open `/intelligence/digital-twin` → inspect a
  warehouse → **Simulate** → change PHC delivery frequency 30→14 → **Run** →
  map + result panel show deltas → **Duplicate** → change one assumption → run →
  **Compare** baseline + A + B.
- **Isolation guard:** a simulation writes only `simulation_*` rows; RLS blocks
  cross-workspace reads; a `viewer` cannot run.
