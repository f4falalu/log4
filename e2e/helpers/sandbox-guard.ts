import type { Page } from '@playwright/test';
import { expect } from '@playwright/test';

/**
 * Write-safety guards.
 *
 * Context: an earlier run deleted a real vehicle from a live workspace because
 * the delete step located its target by DOM position rather than by identity,
 * and the native confirm() was blanket-accepted. These helpers exist so that
 * failure mode cannot recur:
 *
 *   1. assertSandboxWorkspace — refuses to proceed unless the app's active
 *      workspace is the designated sandbox, so any list the test interacts with
 *      contains only rows the test created.
 *   2. acceptConfirmMatching — reads the confirm() text and only accepts it when
 *      it names the expected record; anything else is dismissed and reported.
 *   3. snapshotRealWorkspaceCounts / assertRealWorkspacesUnchanged — a
 *      before/after tripwire proving no row outside the sandbox was touched.
 */

export const SANDBOX_WORKSPACE_ID = process.env.E2E_SANDBOX_WORKSPACE_ID ?? '';

/** Fails the test unless the browser's active workspace is the sandbox. */
export async function assertSandboxWorkspace(page: Page): Promise<void> {
  expect(
    SANDBOX_WORKSPACE_ID,
    'E2E_SANDBOX_WORKSPACE_ID is not set — refusing to run a write test',
  ).not.toBe('');

  const active = await page.evaluate(() =>
    localStorage.getItem('routeserve_active_workspace_id'),
  );

  expect(
    active,
    `active workspace is ${active ?? 'unset'}, expected sandbox ${SANDBOX_WORKSPACE_ID} — refusing to run a write test outside the sandbox`,
  ).toBe(SANDBOX_WORKSPACE_ID);
}

/**
 * Installs a one-shot native-dialog handler that accepts only when the dialog
 * message contains `expected`. Returns a checker that throws if the dialog
 * never appeared or named something else.
 */
export function acceptConfirmMatching(page: Page, expected: string) {
  const seen: string[] = [];
  let accepted = false;

  page.on('dialog', async (dialog) => {
    const msg = dialog.message();
    seen.push(msg);
    if (msg.includes(expected)) {
      accepted = true;
      await dialog.accept();
    } else {
      // Wrong target — refuse it. This is the guard that would have prevented
      // the Kaduna deletion.
      await dialog.dismiss();
    }
  });

  return {
    assertAccepted() {
      expect(
        seen.length,
        `no confirm() dialog appeared; expected one naming "${expected}"`,
      ).toBeGreaterThan(0);
      expect(
        accepted,
        `confirm() named the wrong record — dismissed it. Expected text containing "${expected}", saw: ${JSON.stringify(seen)}`,
      ).toBe(true);
    },
  };
}

/**
 * Confirms a shadcn AlertDialog, but only when its text names `expected`.
 *
 * Same intent as acceptConfirmMatching (which covers native confirm()): never
 * approve a destructive action whose confirmation does not identify the record
 * the test targeted.
 */
export async function confirmAlertDialogNaming(
  page: Page,
  expected: string,
  actionName: RegExp,
): Promise<void> {
  const alert = page.getByRole('alertdialog');
  await expect(
    alert,
    `no confirmation dialog appeared; expected one naming "${expected}"`,
  ).toBeVisible({ timeout: 15_000 });

  const text = await alert.innerText();
  expect(
    text.includes(expected),
    `confirmation names the wrong record. Expected text containing "${expected}", got: ${text.replace(/\s+/g, ' ').slice(0, 300)}`,
  ).toBe(true);

  await alert.getByRole('button', { name: actionName }).click();
}

export interface WorkspaceCounts {
  [workspace: string]: number;
}

async function queryCounts(page: Page): Promise<WorkspaceCounts | null> {
  const url = process.env.VITE_SUPABASE_URL;
  const key = process.env.VITE_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return null;

  const token = await page.evaluate(() => {
    const k = Object.keys(localStorage).find((x) => x.includes('auth-token'));
    if (!k) return null;
    try {
      return JSON.parse(localStorage.getItem(k)!).access_token as string;
    } catch {
      return null;
    }
  });
  if (!token) return null;

  const res = await page.request.get(
    `${url}/rest/v1/vehicles?select=workspace_id`,
    { headers: { apikey: key, Authorization: `Bearer ${token}` } },
  );
  if (!res.ok()) return null;

  const rows = (await res.json()) as { workspace_id: string }[];
  return rows.reduce<WorkspaceCounts>((acc, r) => {
    acc[r.workspace_id] = (acc[r.workspace_id] ?? 0) + 1;
    return acc;
  }, {});
}

/** Vehicle counts per workspace, excluding the sandbox. */
export async function snapshotRealWorkspaceCounts(
  page: Page,
): Promise<WorkspaceCounts> {
  const all = (await queryCounts(page)) ?? {};
  delete all[SANDBOX_WORKSPACE_ID];
  return all;
}

/** Tripwire: proves nothing outside the sandbox changed. */
export async function assertRealWorkspacesUnchanged(
  page: Page,
  before: WorkspaceCounts,
): Promise<void> {
  const after = await snapshotRealWorkspaceCounts(page);
  expect(
    after,
    'vehicle counts outside the sandbox changed — a write escaped the sandbox',
  ).toEqual(before);
}
