# Release Manifest — 2026-08-19

Branch: `release/2026-08-19-reconciliation`
Checkpoint: `rescue/release-2026-08-19-dirty` (233 files, not production-ready)
Production baseline: `ceaf9be` (= `main` = `origin/main` = `origin/production`)

## Baseline facts established by reconciliation

| Axis | State |
|---|---|
| Git index | identical to HEAD — **nothing was staged**, no stashes, no rebase/merge/cherry-pick in progress |
| Branch | `feat/digital-twin-3d` was level with `main` and `origin/production` (0 ahead / 0 behind) |
| Working tree | 233 files uncommitted (181 status entries; untracked directories expand) |
| Migration files | 20 new, **all untracked** — no tracked migration was edited after being applied |
| Live DB | 16 of 20 recorded in the ledger; **all 20 verified applied** by object inspection |
| Edge functions | **2 required by this release are not deployed**; 1 deleted-in-Git is still live |
| Tests | 81 passed / 5 files (`npm test`) |

The three-way split was narrower than feared. Production code and the live
schema diverge (schema is ahead), but Git-vs-DB for migrations is fully
reconciled and only two real divergences exist (D-1, D-2 below).

## Capabilities in this release

| # | Capability | Source | Migrations | Edge fn |
|---|---|---|---|---|
| 1 | Programme→program nomenclature unification | `src/types/*`, `useFacilities`, analytics client | 000009, 000010, 000011 | — |
| 2 | Consignment spine (iLMD item detail through the batch boundary) | `src/domain/ilmd/**`, `src/hooks/ilmd/**` | 000001, 000003, 000007, 000008 | — |
| 3 | Delivery cycles | `src/domain/**`, cycle pickers | 000002 | — |
| 4 | Multi-programme batches | `useBatchPrograms`, `ProgramCompositionCard` | 000004 | — |
| 5 | Operating templates | `onboarding/steps/TemplateStep`, `useWorkspaceSettings` | 000005 | — |
| 6 | Requisition → Invoice linkage | `src/lib/requisition-to-invoice.ts`, `useGenerateInvoiceFromRequisition` | 20260817000003 | — |
| 7 | Requisition RLS + create-with-items + bulk plan import | `useBulkCreateRequisitions`, storefront requisitions | 20260817000004, 20260817000005 | — |
| 8 | Requisition document import (shared doc-extract engine) | `src/lib/doc-extract/**`, `src/lib/requisition-import/**`, `src/components/import/**` | — | **`requisition-extract`** |
| 9 | Vehicle Co-Pilot (AI vehicle spec) + AI settings | `VehicleCopilotStep`, `AiDimensionButton`, `settings/ai` | — | **`vehicle-copilot-analyze`** |
| 10 | Vehicle tracker + home warehouse | `vehicle-onboarding/**`, `VehicleScheduleTab` | 20260815000002, 20260817000001, 20260817000002 | — |
| 11 | Digital twin + simulation | `src/domain/{twin,simulation,scenario,cost}`, `components/intelligence/**` | 20260801000001, 20260801000002 | — |
| 12 | Command centre / dashboard rebuild | `pages/dashboard/**`, `commandCenterStore`, `OperationalRibbon` | — | — |
| 13 | Analytics wrapper restoration | `integrations/supabase/analytics.ts` | 20260815000001 | — |
| 14 | Map vehicle positioning + mod4 dispatcher mirror | `useMapVehicles`, `maps-v3/layers/**`, `useMod4DispatcherMirror` | — | — |

## Blocking items

### B-1 — `requisition-extract` is not deployed (blocks capability 8)
Called from `src/lib/requisition-import/ai.ts:181`. Requisition document import
fails at runtime in production until this is deployed.

### B-2 — `vehicle-copilot-analyze` is not deployed (blocks capability 9)
Called from `src/components/vlms/vehicle-configurator/AiDimensionButton.tsx:59`
and `src/pages/settings/ai/page.tsx:96`. Vehicle Co-Pilot and the AI settings
test button both fail until this is deployed.

Note: the edge-function taxonomy is a **manual copy** of
`src/lib/vlms/vehicleTaxonomy.ts`. Confirm both are in sync before deploying.

### B-3 — `parse-requisition-pdf` is live but deleted from Git
No remaining call sites in `src/`. It must be decommissioned **after** B-1 is
deployed and verified, not before.

### D-1 — version slot `20260818000006` holds two different changes
Ledger name `drop_orphaned_payload_totals_trigger` vs Git file
`fix_update_payload_totals_search_path`. Already applied → frozen, not edited.

### D-2 — `trigger_update_payload_totals` existed live but in no migration
Closed by new forward migration
`20260819000001_reconcile_payload_totals_trigger.sql`. Idempotent; a no-op in
effect against production, and it makes a rebuild reproduce live state.

## Untested-by-data risk

`payloads` = **0 rows** and `payload_items` = **0 rows** live, against
`requisitions` = 10, `invoices` = 9, `delivery_batches` = 10.

The consignment spine — the headline capability of this release — has never
been exercised with real data. The Requisition → Invoice → **Payload** →
Consignment → Batch chain is unproven at the Payload step. This is the single
largest release risk and no amount of schema verification substitutes for
walking that flow once on staging.

## Commit plan (dependency-ordered)

Each commit leaves the tree in a valid state; DB migrations ship with the code
that depends on them rather than in a separate schema-only commit.

1. `chore(release): add reconciliation evidence and release manifest`
2. `feat(db): programme→program nomenclature unification` — 000009/10/11 + types
3. `feat(db): requisition→invoice linkage, RLS, and create-with-items` — 20260817000003/4/5 + hooks
4. `feat(db): consignment spine and iLMD consolidation` — 000001/3/7/8 + `src/domain/ilmd`
5. `feat(db): delivery cycles and multi-programme batches` — 000002/4
6. `feat(db): operating templates` — 000005
7. `fix(db): reconcile payload totals trigger` — 20260819000001
8. `feat: requisition document import` + `requisition-extract`
9. `feat: vehicle co-pilot and AI settings` + `vehicle-copilot-analyze`
10. `feat: vehicle tracker and home warehouse` — 20260815000002, 20260817000001/2
11. `feat: digital twin and simulation` — 20260801000001/2
12. `feat: command centre rebuild`
13. `fix: analytics wrapper restoration` — 20260815000001
14. `fix: map vehicle positioning and mod4 dispatcher mirror`

## Deployment order

```
1. Ledger reconciliation (4 rows)      <- requires approval; evidence in MIGRATION_RECONCILIATION.md
2. Apply 20260819000001                <- idempotent, no-op in effect
3. Deploy requisition-extract          <- unblocks B-1
4. Deploy vehicle-copilot-analyze      <- unblocks B-2
5. Deploy app from release branch
6. Smoke test: requisition -> invoice -> payload -> consignment -> batch -> dispatch
7. Decommission parse-requisition-pdf  <- only after step 6 passes
```

## Ledger reconciliation SQL — NOT YET RUN

Requires explicit human approval. Evidence for each row is in
`MIGRATION_RECONCILIATION.md`; all four are verified applied by object
inspection, so this records history that genuinely happened.

```sql
insert into supabase_migrations.schema_migrations (version, name)
values
  ('20260815000001','restore_analytics_public_wrappers'),
  ('20260817000003','link_requisitions_to_invoices'),
  ('20260817000004','fix_requisition_domain_select_rls'),
  ('20260817000005','create_requisition_with_items')
on conflict (version) do nothing;
```

## Going forward

1. One authority finalises production-bound migrations.
2. Applied migration files are immutable — fix forward with a new version.
3. No agent applies migrations to a shared database autonomously.
4. A feature PR owns its migration, its edge function deployment, and its tests.
5. Edge function deployment is part of the release checklist, not an afterthought
   — B-1 and B-2 are exactly what happens when it is not.
