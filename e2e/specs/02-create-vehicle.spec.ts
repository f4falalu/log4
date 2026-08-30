import { test, expect } from '@playwright/test';
import { attachDiagnostics, formatDiagnostics } from '../helpers/diagnostics';

/**
 * The app's .env points at the live Supabase project, so completing a wizard
 * writes a real row. Everything up to the final submit runs unconditionally;
 * the submit itself only runs with E2E_ALLOW_WRITES=1.
 */
const ALLOW_WRITES = process.env.E2E_ALLOW_WRITES === '1';
const RUN_ID = process.env.E2E_RUN_ID || `e2e-${Date.now()}`;

test.describe('vehicle creation', () => {
  test('Add Vehicle wizard opens and walks all four steps', async ({ page }) => {
    test.slow();
    const diag = attachDiagnostics(page);

    await page.goto('/fleetops/vehicles');
    await expect(page.getByRole('heading', { name: /vehicle registry/i })).toBeVisible({
      timeout: 20_000,
    });

    await page.getByRole('button', { name: /add vehicle/i }).first().click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('heading', { name: /select vehicle category/i })).toBeVisible();

    // --- Step 1: category + model + plate ---------------------------------
    // canProceed(1) requires category_id && model && plate_number.
    const nextToCapacity = dialog.getByRole('button', { name: /next: configure capacity/i });
    await expect(
      nextToCapacity,
      'Next should be disabled until step 1 is complete',
    ).toBeDisabled();

    const categoryCards = dialog.locator('.cursor-pointer').filter({ hasText: /kg/ });
    await expect(categoryCards.first()).toBeVisible({ timeout: 20_000 });

    // Regression guard: handleCategorySelect reads category.default_tiers, but the
    // column and the type are both named default_tier_config — selecting a card
    // throws and the draft is never updated.
    await categoryCards.first().click();
    await page.waitForTimeout(500);
    expect(
      diag.pageErrors,
      `selecting a vehicle category threw:\n${formatDiagnostics(diag)}`,
    ).toEqual([]);

    // Labels here have no htmlFor and the inputs no id, so getByLabel cannot
    // resolve them — target the placeholders instead.
    await dialog.getByPlaceholder(/Toyota HUAC/i).fill('E2E Test Model');
    await dialog.getByPlaceholder(/ABC-1234/i).fill(`E2E-${Date.now() % 100000}`);

    await expect(nextToCapacity).toBeEnabled();
    await nextToCapacity.click();

    // --- Step 2: capacity -------------------------------------------------
    // Categories carry tier ratios but no default capacity, so it must be typed.
    await expect(dialog.getByRole('heading', { name: /configure capacity/i })).toBeVisible();
    const nextToOps = dialog.getByRole('button', { name: /next: operational specs/i });
    await expect(
      nextToOps,
      'Next should be gated until a capacity is entered',
    ).toBeDisabled();

    await dialog.locator('input[type="number"]').first().fill('1200');

    await expect(nextToOps).toBeEnabled();
    await nextToOps.click();

    // --- Step 3: operational specs ---------------------------------------
    await expect(dialog.getByRole('heading', { name: /operational specifications/i })).toBeVisible();
    const nextToReview = dialog.getByRole('button', { name: /next: review/i });
    await expect(nextToReview).toBeEnabled();
    await nextToReview.click();

    // --- Step 4: review ---------------------------------------------------
    await expect(dialog.getByRole('heading', { name: /review & confirm/i })).toBeVisible();
    const save = dialog.getByRole('button', { name: /save vehicle/i });
    await expect(save).toBeVisible();

    // Back navigation must preserve the wizard, not reset it.
    await dialog.getByRole('button', { name: /^back$/i }).click();
    await expect(dialog.getByRole('heading', { name: /operational specifications/i })).toBeVisible();

    expect(
      diag.pageErrors,
      `wizard threw uncaught exceptions:\n${formatDiagnostics(diag)}`,
    ).toEqual([]);
  });

  test('Save Vehicle persists a new vehicle', async ({ page }) => {
    test.skip(
      !ALLOW_WRITES,
      'Writes to the live database — set E2E_ALLOW_WRITES=1 to enable.',
    );
    test.slow();

    const diag = attachDiagnostics(page);
    await page.goto('/fleetops/vehicles');

    const countBefore = await page
      .locator('text=/Total Vehicles/i')
      .locator('xpath=following::*[1]')
      .innerText()
      .catch(() => '0');

    await page.getByRole('button', { name: /add vehicle/i }).first().click();
    const dialog = page.getByRole('dialog');

    await dialog.locator('.cursor-pointer').filter({ hasText: /kg/ }).first().click();
    await dialog.getByPlaceholder(/Toyota HUAC/i).fill('E2E Test Model');
    await dialog.getByPlaceholder(/ABC-1234/i).fill(`E2E-${Date.now() % 100000}`);
    await dialog.getByRole('button', { name: /next: configure capacity/i }).click();
    await dialog.locator('input[type="number"]').first().fill('1200');
    await dialog.getByRole('button', { name: /next: operational specs/i }).click();
    await dialog.getByRole('button', { name: /next: review/i }).click();
    await dialog.getByRole('button', { name: /save vehicle/i }).click();

    await expect(
      page.getByText(/vehicle created successfully/i),
      `no success toast — diagnostics:\n${formatDiagnostics(diag)}`,
    ).toBeVisible({ timeout: 30_000 });

    await expect(dialog).not.toBeVisible({ timeout: 15_000 });

    // eslint-disable-next-line no-console
    console.log(`[${RUN_ID}] vehicle created; count before was "${countBefore}"`);
  });
});
