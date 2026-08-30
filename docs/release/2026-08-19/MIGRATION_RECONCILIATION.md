# Migration Reconciliation — Release 2026-08-19

Project: `nksxyuuyklokpsuqwicl` (LIVE)
Reconciled: 2026-08-19
Checkpoint tag: `rescue/release-2026-08-19-dirty`
Release branch: `release/2026-08-19-reconciliation`

## Scope

20 migration files are new in this release (all previously **untracked** in Git —
none were tracked-and-then-edited, so no applied migration file has been
rewritten in Git history).

## Reconciliation matrix

| Version | File | Ledger | Objects verified live | Action |
|---|---|---|---|---|
| 20260801000001 | simulation_scenarios | recorded | yes | freeze |
| 20260801000002 | simulation_rbac_permissions | recorded | yes | freeze |
| 20260815000001 | restore_analytics_public_wrappers | **MISSING** | yes | reconcile ledger |
| 20260815000002 | add_vehicle_tracker_columns | recorded | yes | freeze |
| 20260817000001 | add_vehicle_home_warehouse | recorded | yes | freeze |
| 20260817000002 | backfill_vehicle_home_warehouse | recorded | yes | freeze |
| 20260817000003 | link_requisitions_to_invoices | **MISSING** | yes | reconcile ledger |
| 20260817000004 | fix_requisition_domain_select_rls | **MISSING** | yes | reconcile ledger |
| 20260817000005 | create_requisition_with_items | **MISSING** | yes | reconcile ledger |
| 20260818000001 | batch_consignment_spine | recorded | yes | freeze |
| 20260818000002 | delivery_cycles | recorded | yes | freeze |
| 20260818000003 | ilmd_consolidation | recorded | yes | freeze |
| 20260818000004 | batch_multi_program | recorded | yes | freeze |
| 20260818000005 | operating_template | recorded | yes | freeze |
| 20260818000006 | fix_update_payload_totals_search_path | recorded **under a different name** | yes | see D-1 |
| 20260818000007 | ilmd_pending_demand_view | recorded | yes | freeze |
| 20260818000008 | pending_demand_view_security_invoker | recorded | yes | freeze |
| 20260818000009 | unify_program_nomenclature | recorded | yes | freeze |
| 20260818000010 | analytics_program_column_rename | recorded | yes | freeze |
| 20260818000011 | finish_program_rename_in_analytics | recorded | yes | freeze |

Every object created by all 20 migrations was confirmed present in the live
database. No migration is unapplied.

## Evidence — the 4 unrecorded migrations

### 20260815000001 restore_analytics_public_wrappers — APPLIED, unrecorded

Expected: 7 `analytics.*` functions re-created with
`search_path=public, analytics, extensions`; ~15 `public.*` wrappers dropped
and re-created delegating into `analytics.*`.

Observed live:
- `analytics.get_driver_utilization`, `get_route_efficiency`,
  `get_vehicle_payload_utilization`, `get_program_performance`,
  `get_facility_coverage`, `get_cost_by_program`, `get_low_stock_alerts`
  all carry `search_path=public, analytics, extensions`.
- All 15 `public.*` wrappers exist with the same `search_path`, and delegate
  into `analytics.*`.
- Runtime call of each wrapper reaches its workspace-membership guard and
  raises `P0001 Access denied: not a member of this workspace` (expected when
  called as `postgres` with no `auth.uid()`). A broken `search_path` would
  instead fail earlier with `42P01 relation does not exist`.

Conclusion: DB state is equivalent to the migration outcome. Ledger
reconciliation is safe.

> Supersedes the earlier note that "6 wrappers are broken live via
> `search_path=\"\"`". That is no longer true — the wrappers carry a correct
> `search_path` and execute. The remaining `search_path=\"\"` functions are
> `analytics.*` bodies that fully schema-qualify their references; all five
> spot-checked execute successfully.

### 20260817000003 link_requisitions_to_invoices — APPLIED, unrecorded

Expected: `requisition_items.item_id`, `.match_confidence`, `.match_source`;
indexes `idx_requisition_items_item_id`, `uq_invoices_active_requisition`;
functions `generate_invoice_number()`, `create_invoice_with_items(jsonb,jsonb)`.

Observed live: all three columns present; both indexes present; both functions
present with matching signatures.

Conclusion: equivalent. Ledger reconciliation is safe.

### 20260817000004 fix_requisition_domain_select_rls — APPLIED, unrecorded

Expected: the three `"Authenticated users can view ..."` policies dropped;
`requisition_items_select_workspace`, `requisition_packaging_select_workspace`,
`requisition_packaging_items_select_workspace` created.

Observed live: all three new `*_select_workspace` policies present; none of the
three dropped policy names remain.

Conclusion: equivalent. Ledger reconciliation is safe.

### 20260817000005 create_requisition_with_items — APPLIED, unrecorded

Expected: `generate_requisition_number()`,
`create_requisition_with_items(jsonb,jsonb)`, `create_requisitions_bulk(jsonb)`.

Observed live: all three present with matching signatures.

Conclusion: equivalent. Ledger reconciliation is safe.

## The program rename ordering question — RESOLVED, no action needed

The concern was that `20260815000001` (which references `f.programme`) might
clobber the renamed `f.program` versions from `...000011`.

Traced history:

| Step | Migration | Column name at that point |
|---|---|---|
| 1 | 20251111000000_comprehensive_facilities_system | adds `facilities.programme` |
| 2 | **20260815000001** | uses `f.programme` — **valid here** |
| 3 | 20260818000009_unify_program_nomenclature | renames `programme` → `program` |
| 4 | 20260818000010 / **20260818000011** | re-create the same functions using `f.program` — **valid here** |

Live state: `analytics.get_program_performance`, `get_cost_by_program`,
`get_facility_coverage` all reference `f.program`; `facilities` has `program`,
`programs`, `program_id` and **no** `programme` column.

So `...000011` is authoritative for the final definition, and live matches it.
`20260815000001` is correct **for its position in the chain** — it must keep
`f.programme` (the column was named that when it runs). A replay of the folder
in version order reproduces live state. Reverting that file was the right call;
leave it alone.

## Divergences requiring a forward migration

### D-1 — version slot 20260818000006 holds two different changes

- Git file `20260818000006_fix_update_payload_totals_search_path.sql`
  re-creates `public.update_payload_totals()` with schema-qualified names.
- The ledger records version `20260818000006` under the name
  **`drop_orphaned_payload_totals_trigger`** — different SQL in the same slot.

Live state satisfies the Git file: `update_payload_totals()` is
`search_path=""` **and** schema-qualifies `public.payloads`.

### D-2 — `trigger_update_payload_totals` exists live but in no migration

`payload_items` carries an enabled trigger `trigger_update_payload_totals`
(→ `public.update_payload_totals()`). No file under `supabase/migrations/`
creates it — `grep` for the trigger name across all 325 migrations returns
nothing.

Impact: **a rebuild from Git does not reproduce live state.** The function
would exist; the trigger would not, so payload totals would silently stop
being maintained.

Both D-1 and D-2 must be closed by a new forward migration
(`20260819000001_*`), never by editing `20260818000006`.
