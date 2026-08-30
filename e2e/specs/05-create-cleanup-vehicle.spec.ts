import { test, expect } from '@playwright/test';
import { attachDiagnostics, formatDiagnostics } from '../helpers/diagnostics';
import { purgeE2EVehicles, E2E_MARKER } from '../helpers/cleanup';
import {
  assertSandboxWorkspace,
  confirmAlertDialogNaming,
  snapshotRealWorkspaceCounts,
  assertRealWorkspacesUnchanged,
  type WorkspaceCounts,
} from '../helpers/sandbox-guard';

/**
 * Self-cleaning creation test, confined to the sandbox workspace.
 *
 * Every destructive step is identity-anchored: the row is found by its unique
 * plate, and the confirmation dialog must name that same plate before it is
 * approved. A previous version located the delete menu positionally and
 * destroyed a real record; that is what the guards below prevent.
 */
const ALLOW_WRITES = process.env.E2E_ALLOW_WRITES === '1';

test.describe('vehicle create + cleanup (sandbox only)', () => {
  test.skip(!ALLOW_WRITES, 'Creates real rows — set E2E_ALLOW_WRITES=1 to enable.');

  test.afterAll(async ({ browser }) => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto('/fleetops').catch(() => {});
    const purged = await purgeE2EVehicles(page);
    if (purged > 0) console.log(`[cleanup] swept ${purged} stranded E2E vehicle(s)`);
    await ctx.close();
  });

  test('creates a vehicle, verifies it persisted, then deletes it', async ({ page }) => {
    test.slow();
    const diag = attachDiagnostics(page);
    const plate = `${E2E_MARKER}${Date.now() % 1000000}`;

    await page.goto('/fleetops/vehicles');
    await expect(page.getByRole('heading', { name: /vehicle registry/i })).toBeVisible({
      timeout: 20_000,
    });

    // GUARD 1: never write outside the sandbox.
    await assertSandboxWorkspace(page);

    // GUARD 2: tripwire on every other workspace.
    const before: WorkspaceCounts = await snapshotRealWorkspaceCounts(page);

    // ---------- CREATE ----------------------------------------------------
    await page.getByRole('button', { name: /add vehicle/i }).first().click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();

    await dialog.locator('.cursor-pointer').filter({ hasText: /kg/ }).first().click();
    // The VLMS row heading renders make/model, so carrying the unique id there
    // gives the delete step something to anchor on.
    await dialog.getByPlaceholder(/Toyota HUAC/i).fill(`E2E ${plate}`);
    await dialog.getByPlaceholder(/ABC-1234/i).fill(plate);
    await dialog.getByRole('button', { name: /next: configure capacity/i }).click();
    await dialog.locator('input[type="number"]').first().fill('1200');
    await dialog.getByRole('button', { name: /next: operational specs/i }).click();
    await dialog.getByRole('button', { name: /next: review/i }).click();
    await dialog.getByRole('button', { name: /save vehicle/i }).click();

    await expect(
      page.getByText(/vehicle created successfully/i),
      `no success toast after Save Vehicle:\n${formatDiagnostics(diag)}`,
    ).toBeVisible({ timeout: 30_000 });

    // ---------- VERIFY PERSISTED -----------------------------------------
    await page.reload();
    await page.waitForLoadState('networkidle').catch(() => {});
    await expect(
      page.getByText(plate).first(),
      `vehicle ${plate} did not survive a reload`,
    ).toBeVisible({ timeout: 20_000 });

    // The wizard writes only plate_number; the sync_license_plate trigger
    // mirrors it into license_plate, which is the column the VLMS views render.
    const sbUrl = process.env.VITE_SUPABASE_URL!;
    const sbKey = process.env.VITE_SUPABASE_PUBLISHABLE_KEY!;
    const token = await page.evaluate(() => {
      const k = Object.keys(localStorage).find((x) => x.includes('auth-token'));
      return k ? (JSON.parse(localStorage.getItem(k)!).access_token as string) : null;
    });
    const rows = await (
      await page.request.get(
        `${sbUrl}/rest/v1/vehicles?plate_number=eq.${plate}&select=plate_number,license_plate`,
        { headers: { apikey: sbKey, Authorization: `Bearer ${token}` } },
      )
    ).json();
    expect(
      rows[0]?.license_plate,
      'sync_license_plate trigger did not mirror plate_number into license_plate',
    ).toBe(plate);

    // ---------- DELETE (identity-anchored) --------------------------------
    await page.goto('/fleetops/vlms/vehicles');
    await page.waitForLoadState('networkidle').catch(() => {});
    await assertSandboxWorkspace(page);

    // Anchor on the heading that carries the unique id, then walk to its row —
    // never by DOM position.
    const heading = page.getByRole('heading', { name: new RegExp(plate) });
    await expect(heading, `created vehicle ${plate} is not listed`).toBeVisible({
      timeout: 20_000,
    });
    const row = heading.locator('xpath=ancestor::*[.//button][1]');
    await row.hover();
    await row.getByRole('button').last().click();
    await page.getByRole('menuitem', { name: /delete/i }).click();

    // GUARD 3: the confirmation must name THIS plate before we approve it.
    await confirmAlertDialogNaming(page, plate, /delete vehicle/i);

    await expect(page.getByText(/vehicle deleted successfully/i)).toBeVisible({
      timeout: 20_000,
    });

    // ---------- VERIFY GONE ------------------------------------------------
    await page.reload();
    await page.waitForLoadState('networkidle').catch(() => {});
    await expect(
      page.getByText(plate),
      `vehicle ${plate} still present after delete`,
    ).toHaveCount(0, { timeout: 20_000 });

    // GUARD 4: nothing outside the sandbox moved.
    await assertRealWorkspacesUnchanged(page, before);

    expect(
      diag.pageErrors,
      `create/delete cycle threw:\n${formatDiagnostics(diag)}`,
    ).toEqual([]);
  });
});
