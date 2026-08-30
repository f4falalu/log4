import { test, expect } from '@playwright/test';
import { attachDiagnostics, formatDiagnostics } from '../helpers/diagnostics';
import { E2E_MARKER, purgeAllE2E } from '../helpers/cleanup';
import { assertSandboxWorkspace } from '../helpers/sandbox-guard';

/**
 * Batch + schedule creation through UnifiedWorkflowDialog, confined to the
 * sandbox workspace.
 *
 * The wizard is 7 steps: Mode -> Source -> Schedule -> Packaging -> Batch ->
 * Route -> Review. The sandbox has facilities, warehouses and items but no
 * requisitions, so this drives the "Manual Entry" source, which selects
 * facilities straight from the database.
 *
 * Step 5 (Batch) needs at least one vehicle and the sandbox starts with none,
 * so the suite creates one through the Add Vehicle wizard first.
 */
const ALLOW_WRITES = process.env.E2E_ALLOW_WRITES === '1';

async function createSandboxVehicle(page: import('@playwright/test').Page, plate: string) {
  await page.goto('/fleetops/vehicles');
  await expect(page.getByRole('heading', { name: /vehicle registry/i })).toBeVisible({
    timeout: 20_000,
  });
  await assertSandboxWorkspace(page);

  await page.getByRole('button', { name: /add vehicle/i }).first().click();
  const d = page.getByRole('dialog');
  await expect(d).toBeVisible();
  await d.locator('.cursor-pointer').filter({ hasText: /kg/ }).first().click();
  await d.getByPlaceholder(/Toyota HUAC/i).fill(`E2E ${plate}`);
  await d.getByPlaceholder(/ABC-1234/i).fill(plate);
  await d.getByRole('button', { name: /next: configure capacity/i }).click();
  await d.locator('input[type="number"]').first().fill('2000');
  await d.getByRole('button', { name: /next: operational specs/i }).click();
  await d.getByRole('button', { name: /next: review/i }).click();
  await d.getByRole('button', { name: /save vehicle/i }).click();
  await expect(page.getByText(/vehicle created successfully/i)).toBeVisible({
    timeout: 30_000,
  });
}

test.describe('batch + schedule creation (sandbox only)', () => {
  test.skip(!ALLOW_WRITES, 'Creates real rows — set E2E_ALLOW_WRITES=1 to enable.');

  // The batch list offers no delete affordance, so the fixtures this spec
  // creates have to be swept via the API rather than through the UI.
  test.afterAll(async ({ browser }) => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto('/fleetops').catch(() => {});
    const swept = await purgeAllE2E(page);
    console.log(`[cleanup] ${JSON.stringify(swept)}`);
    await ctx.close();
  });

  test('creates a dispatch schedule and batch end to end', async ({ page }) => {
    test.slow();
    test.setTimeout(240_000);
    const diag = attachDiagnostics(page);
    const stamp = Date.now() % 1000000;
    const plate = `${E2E_MARKER}${stamp}`;
    const title = `E2E Schedule ${stamp}`;

    // ---- fixture: one vehicle for step 5 --------------------------------
    await createSandboxVehicle(page, plate);

    // ---- open the workflow ----------------------------------------------
    await page.goto('/fleetops/batches');
    await page.waitForLoadState('networkidle').catch(() => {});
    await assertSandboxWorkspace(page);

    await page.getByRole('button', { name: /create batch/i }).first().click();
    const dialog = page.getByRole('dialog').first();
    await expect(dialog).toBeVisible();
    const next = dialog.getByRole('button', { name: /^(next|continue)/i }).first();

    // ---- step 1: mode ----------------------------------------------------
    await dialog.getByText(/Manual Scheduling/i).first().click();
    await expect(next).toBeEnabled();
    await next.click();

    // ---- step 2: source --------------------------------------------------
    await dialog.getByText(/Manual Entry/i).first().click();
    await expect(next).toBeEnabled();
    await next.click();

    // ---- step 3: schedule ------------------------------------------------
    await dialog.locator('#schedule-title').fill(title);

    await dialog.getByRole('combobox').first().click();
    await page.waitForTimeout(600);
    await page.getByRole('option').first().click();

    await dialog.getByRole('button', { name: /select window/i }).click();
    await page.waitForTimeout(600);
    const days = page.getByRole('gridcell').filter({ hasText: /^\d+$/ });
    const n = await days.count();
    expect(n, 'planning-window calendar rendered no days').toBeGreaterThan(2);
    await days.nth(Math.floor(n / 2)).click();
    await page.waitForTimeout(300);
    await days.nth(Math.floor(n / 2) + 1).click();
    await page.keyboard.press('Escape');

    // One facility keeps the packaging step tractable. The list loads ~628 rows,
    // so wait for the count to settle rather than for first paint.
    // The picker loads ~628 facilities. If it stays empty, report what the step
    // actually shows — "no facilities" vs a stuck spinner vs the wrong step are
    // very different problems and a bare timeout cannot tell them apart.
    const pool = dialog.locator('[class*="cursor-pointer"]').filter({ hasText: /slots/ });
    try {
      await expect.poll(() => pool.count(), { timeout: 60_000 }).toBeGreaterThan(0);
    } catch {
      const shown = (await dialog.innerText()).replace(/\s+/g, ' ').slice(0, 700);
      const spinners = await dialog.locator('.animate-spin').count();
      throw new Error(
        `facility picker never populated (spinners=${spinners}).\nStep content:\n${shown}`,
      );
    }
    await expect(pool.first()).toBeVisible({ timeout: 20_000 });
    await pool.nth(0).click();
    await page.waitForTimeout(400);

    await expect(next, 'schedule step did not unlock').toBeEnabled();
    await next.click();

    // ---- step 4: packaging ----------------------------------------------
    const continueToBatch = dialog.getByRole('button', { name: /continue to batch/i });
    await expect(continueToBatch).toBeVisible({ timeout: 20_000 });
    await expect(
      continueToBatch,
      'Continue should be gated until packaging is defined',
    ).toBeDisabled();

    await dialog.getByRole('button', { name: /Add Packaging/i }).first().click();
    await page.waitForTimeout(1500);

    await dialog.getByText(/^Carton$/).first().click();
    await page.waitForTimeout(800);

    const qty = dialog.locator('input[type="number"]').last();
    await expect(qty, 'quantity input did not appear').toBeVisible({ timeout: 10_000 });
    await qty.fill('4');

    await dialog.getByRole('button', { name: /save packaging/i }).click();
    await page.waitForTimeout(1500);

    await expect(continueToBatch, 'packaging did not unlock the batch step').toBeEnabled({
      timeout: 20_000,
    });
    await continueToBatch.click();

    // ---- step 5: batch name + vehicle assignment -------------------------
    // canProceed(5) needs a non-empty batch_name AND at least one vehicle.
    await page.waitForTimeout(2000);
    await dialog.locator('#batch-name').fill(`E2E Batch ${stamp}`);

    const vehicleCard = dialog.getByText(plate).first();
    await expect(
      vehicleCard,
      `fixture vehicle ${plate} not offered in the fleet picker`,
    ).toBeVisible({ timeout: 20_000 });
    await vehicleCard.click();
    await page.waitForTimeout(1500);

    // Committing a vehicle is not enough — the wave still needs its facilities
    // distributed before the step unlocks.
    const autoAssign = dialog.getByRole('button', { name: /auto assign/i }).first();
    if (await autoAssign.isVisible().catch(() => false)) {
      await autoAssign.click();
      await page.waitForTimeout(2500);
    }

    await expect(next, 'batch step did not unlock').toBeEnabled({ timeout: 20_000 });
    await next.click();

    // ---- step 6: optimise the route --------------------------------------
    // canProceed(6) requires optimized_route.length > 0, so a strategy must run.
    await page.waitForTimeout(2000);

    // A run must be selected before it can be optimised.
    const run = dialog.getByRole('button', { name: new RegExp(plate) }).first();
    if (await run.isVisible().catch(() => false)) {
      await run.click();
      await page.waitForTimeout(1200);
    }

    const optimize = dialog.getByRole('button', { name: /optimi[sz]e run/i }).first();
    await expect(
      optimize,
      'no Optimize Run control on the route step',
    ).toBeVisible({ timeout: 15_000 });
    await optimize.click();
    await page.waitForTimeout(6000);

    // ---- steps 6-7: route, review ----------------------------------------
    for (let step = 6; step <= 7; step++) {
      await page.waitForTimeout(2000);

      const confirm = dialog
        .getByRole('button', { name: /confirm|create schedule|create batch|finish|submit/i })
        .first();
      if (await confirm.isVisible().catch(() => false)) {
        if (!(await confirm.isEnabled())) {
          throw new Error(
            `terminal action disabled at step ${step}:\n${(await dialog.innerText()).slice(-800)}`,
          );
        }
        await confirm.click();
        break;
      }

      const fwd = dialog.getByRole('button', { name: /^(next|continue|proceed|review)/i }).first();
      if (!(await fwd.isVisible().catch(() => false)) || !(await fwd.isEnabled())) {
        const names: string[] = [];
        for (const b of await dialog.getByRole('button').all()) {
          const t = (await b.innerText().catch(() => '')).trim().replace(/\s+/g, ' ').slice(0, 40);
          if (t) names.push(`${t}${(await b.isEnabled()) ? '' : ' [OFF]'}`);
        }
        throw new Error(
          `stalled at step ${step}. Buttons: ${JSON.stringify(names)}\n---\n${(await dialog.innerText()).slice(-500)}`,
        );
      }
      await fwd.click();
    }

    // ---- verify -----------------------------------------------------------
    // Strict: the wizard must close and the batch must survive a page reload.
    // A toast-text match alone proves nothing — an earlier version of this test
    // passed while creating no batch at all.
    await expect(
      dialog,
      `wizard did not close after Create Batch:\n${formatDiagnostics(diag)}`,
    ).not.toBeVisible({ timeout: 45_000 });

    await page.goto('/fleetops/batches');
    await page.waitForLoadState('networkidle').catch(() => {});
    await page.waitForTimeout(2000);

    await expect(
      page.getByText(`E2E Batch ${stamp}`).first(),
      `batch "E2E Batch ${stamp}" is not listed after reload — nothing was persisted`,
    ).toBeVisible({ timeout: 30_000 });

    expect(
      diag.pageErrors,
      `batch creation threw:\n${formatDiagnostics(diag)}`,
    ).toEqual([]);
  });
});
