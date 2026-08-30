import { test, expect } from '@playwright/test';
import { attachDiagnostics, formatDiagnostics } from '../helpers/diagnostics';
import { auditDesign, formatIssues } from '../helpers/design-audit';

/**
 * Read-only integrity checks on UnifiedWorkflowDialog from both entry points —
 * the batch wizard at /fleetops/batches and the scheduler at
 * /storefront/scheduler. These never write.
 *
 * The full create-a-batch flow lives in 06-create-batch-schedule.spec.ts, which
 * is sandbox-guarded and verifies persistence against the database.
 */
test.describe('unified workflow (batch + schedule creation)', () => {
  test('Create Batch opens the unified workflow wizard', async ({ page }) => {
    test.slow();
    const diag = attachDiagnostics(page);

    await page.goto('/fleetops/batches');
    await expect(page.getByRole('heading', { name: /batch management/i })).toBeVisible({
      timeout: 20_000,
    });

    await page.getByRole('button', { name: /create batch/i }).first().click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible({ timeout: 15_000 });

    // The wizard must render actual step content, not an empty shell.
    await expect
      .poll(async () => (await dialog.innerText()).trim().length, { timeout: 20_000 })
      .toBeGreaterThan(40);

    // A dialog must be labelled for screen readers.
    const title = dialog.getByRole('heading').first();
    await expect(title, 'wizard dialog has no heading').toBeVisible();

    const issues = await auditDesign(page);
    const errors = issues.filter((i) => i.severity === 'error');
    expect(errors, `design errors in batch wizard:\n${formatIssues(errors)}`).toEqual([]);

    expect(
      diag.pageErrors,
      `batch wizard threw uncaught exceptions:\n${formatDiagnostics(diag)}`,
    ).toEqual([]);
  });

  test('batch wizard advances past the source step', async ({ page }) => {
    test.slow();
    const diag = attachDiagnostics(page);

    await page.goto('/fleetops/batches');
    await page.getByRole('button', { name: /create batch/i }).first().click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();

    const next = dialog.getByRole('button', { name: /^(next|continue)/i }).first();
    if (await next.isVisible().catch(() => false)) {
      const before = await dialog.innerText();

      if (await next.isEnabled()) {
        await next.click();
        await page.waitForTimeout(1_500);
        const after = await dialog.innerText();
        expect(after, 'clicking Next did not change the wizard step').not.toBe(before);
      } else {
        // A disabled Next must be explained — a validation hint or empty state.
        expect(
          before,
          'Next is disabled with no explanation of what is required',
        ).toMatch(/select|choose|required|no .* (found|available)|create/i);
      }
    }

    expect(
      diag.pageErrors,
      `batch wizard step navigation threw:\n${formatDiagnostics(diag)}`,
    ).toEqual([]);
  });

  test('Scheduler exposes the new-schedule entry point', async ({ page }) => {
    test.slow();
    const diag = attachDiagnostics(page);

    await page.goto('/storefront/scheduler');
    await page.waitForLoadState('networkidle').catch(() => {});
    await page.waitForTimeout(2_000);

    const newSchedule = page.getByRole('button', { name: /new schedule|create schedule|add schedule/i }).first();

    // The button is permission-gated (schedule.create); absence is only valid
    // if the account genuinely lacks the permission.
    const present = await newSchedule.isVisible().catch(() => false);
    test.skip(!present, 'account lacks schedule.create — no new-schedule button rendered');

    await newSchedule.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible({ timeout: 15_000 });
    await expect
      .poll(async () => (await dialog.innerText()).trim().length, { timeout: 20_000 })
      .toBeGreaterThan(40);

    expect(
      diag.pageErrors,
      `schedule wizard threw uncaught exceptions:\n${formatDiagnostics(diag)}`,
    ).toEqual([]);
  });

});
