# End-to-end suite

Playwright drives the real app against the real Supabase backend. There is no
mock layer, so the suite tells you what a user would actually see.

## Running

```bash
npm run test:e2e            # everything the current credentials allow
npm run test:e2e:unauth     # anonymous suite only — no credentials needed
npm run test:e2e:authed     # the logged-in sweep
npm run test:e2e:sweep      # just the route sweep
npm run test:e2e:report     # open the last HTML report
npm run test:e2e:ui         # interactive runner
```

The dev server is started automatically (`webServer` in `playwright.config.ts`)
and an already-running one on port 8080 is reused.

## Credentials

Add to `.env` (gitignored):

```
E2E_EMAIL="…"
E2E_PASSWORD="…"
```

`auth.setup.ts` logs in once and caches the session to `e2e/.auth/admin.json`;
every authenticated spec reuses it. Without these two variables the `authed`
project is not registered at all and only the anonymous suite runs.

The account's permissions shape the results: routes it cannot reach are treated
as a passing guard rather than a failure (`gated: true` in `helpers/routes.ts`),
so a low-privilege account will under-report. Use an account with
`workspace.manage`, `admin.users`, `digital_twin.read` and `simulation.read` for
full coverage.

## Database writes

`VITE_SUPABASE_URL` points at the live project. The creation specs therefore
stop just short of submitting by default — they open each wizard, walk every
step, and assert the validation gates, but do not persist anything.

Set `E2E_ALLOW_WRITES=1` to let them submit for real. Only do this against a
staging project, and expect to clean up the rows afterwards.

## Layout

| Path | What it covers |
| --- | --- |
| `helpers/diagnostics.ts` | Console, `pageerror` and failed-request capture, with a noise filter for third-party tiles and Vite chatter |
| `helpers/design-audit.ts` | In-page layout/a11y rules: overflow, contrast, accessible names, tap targets, duplicate ids; plus blank-page and error-boundary detection |
| `helpers/routes.ts` | The route catalogue, kept in sync with `src/App.tsx` |
| `auth.setup.ts` | Logs in, saves storage state |
| `specs/00-unauth.spec.ts` | Boot, route guards, 404, login validation, auth-screen design |
| `specs/01-route-sweep.spec.ts` | Every route: renders, no uncaught errors, no design errors. Writes screenshots + per-route JSON to `test-results/sweep/` |
| `specs/02-create-vehicle.spec.ts` | Add Vehicle wizard, all four steps |
| `specs/03-create-batch-schedule.spec.ts` | UnifiedWorkflowDialog from both entry points |
| `specs/04-navigation-responsive.spec.ts` | Three viewports, sidebar link integrity, focus visibility |

## Reading the results

The route sweep writes one PNG and one JSON per route to `test-results/sweep/`,
plus `_summary.json` with the totals. That directory is the fastest way to see
what a route actually looked like when it failed.

## Adding a route

Append it to `ROUTES` in `helpers/routes.ts`. Set `map: true` if it renders a
MapLibre canvas (buys extra settle time) and `gated: true` if a permission
redirect is a legitimate outcome.

## Sandbox and write safety

Writes are confined to the **Acme Industries** workspace, set as
`E2E_SANDBOX_WORKSPACE_ID` in `.env`. It holds facilities, items and warehouses
but starts with zero vehicles, drivers and batches, so any list a write test
interacts with contains only rows that test created.

`helpers/sandbox-guard.ts` enforces four guards, in this order:

1. `assertSandboxWorkspace` — refuses to run unless the app's active workspace is
   the sandbox.
2. Identity-anchored targeting — rows are located by a unique value carried in
   the record, never by DOM position.
3. `confirmAlertDialogNaming` / `acceptConfirmMatching` — reads the confirmation
   dialog and approves it **only** if it names the intended record; anything else
   is dismissed and the test fails.
4. `assertRealWorkspacesUnchanged` — snapshots per-workspace row counts before and
   after, failing if anything outside the sandbox moved.

These exist because an early version of the delete test located its target by DOM
position and permanently destroyed a real vehicle in a live workspace. Guard 3
has since caught a mis-targeted delete in practice. Do not weaken them.

`helpers/cleanup.ts` sweeps anything stranded by a mid-test failure, via PostgREST
on the browser's own session (so the same RLS applies), matching only the `E2E-`
marker. Batches have no UI delete, so they are only removable this way.

## Reading results critically

Two failure modes to watch for, both encountered while building this suite:

- **A loose assertion can pass while nothing happened.** An early batch test
  asserted `getByText(/created|success/i)` and passed for several runs without
  ever creating a batch. Assert the record survives a page reload, or check the
  database.
- **Static source scans under-report accessibility.** A regex using `[^>]*` to
  span a JSX opening tag breaks on `onClick={() => …}`, silently skipping those
  elements. The browser's computed accessible name (what `design-audit.ts` uses)
  is the authority; source greps are only for locating what it finds.
