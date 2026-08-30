import { test, expect } from '@playwright/test';
import { attachDiagnostics, formatDiagnostics } from '../helpers/diagnostics';
import { auditDesign, detectBlankOrCrashed, formatIssues } from '../helpers/design-audit';
import { PROTECTED_SAMPLE } from '../helpers/routes';

test.use({ storageState: { cookies: [], origins: [] } });

test.describe('unauthenticated', () => {
  test('app boots and serves the auth screen without page errors', async ({ page }) => {
    const diag = attachDiagnostics(page);

    await page.goto('/auth', { waitUntil: 'networkidle' });

    await expect(page.getByRole('button', { name: /^sign in$/i })).toBeVisible();
    await expect(page.getByLabel('Email', { exact: false }).first()).toBeVisible();

    expect(diag.pageErrors, `uncaught exceptions:\n${formatDiagnostics(diag)}`).toEqual([]);
  });

  for (const route of PROTECTED_SAMPLE) {
    test(`redirects anonymous visitor away from ${route}`, async ({ page }) => {
      await page.goto(route);
      await page.waitForURL(/\/(auth|login)/, { timeout: 20_000 });
      expect(page.url()).toMatch(/\/(auth|login)/);
    });
  }

  test('/auth defaults to sign-in, not sign-up', async ({ page }) => {
    await page.goto('/auth');

    // The login form must be what renders. Previously Auth.tsx initialised mode
    // to 'signup', so every session-expired user landed on "Create an account"
    // with only a small text link back to sign-in.
    await expect(page.locator('#email')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('#password')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sign In', exact: true })).toBeVisible();
    await expect(page.locator('#signup-email')).toHaveCount(0);
  });

  test('signup is still reachable', async ({ page }) => {
    await page.goto('/auth');
    await page.getByRole('button', { name: 'Sign up', exact: true }).click();
    await expect(page.locator('#signup-email')).toBeVisible({ timeout: 15_000 });

    // ...and directly, for links that target it.
    await page.goto('/auth?mode=signup');
    await expect(page.locator('#signup-email')).toBeVisible({ timeout: 15_000 });
  });

  test('unknown route renders the 404 page rather than crashing', async ({ page }) => {
    const diag = attachDiagnostics(page);
    await page.goto('/this-route-does-not-exist');
    await page.waitForLoadState('networkidle');

    const crash = await detectBlankOrCrashed(page);
    expect(crash, `404 route problem: ${crash}`).toBeNull();
    expect(diag.pageErrors).toEqual([]);
  });

  test('auth screen passes the design audit', async ({ page }) => {
    await page.goto('/auth', { waitUntil: 'networkidle' });
    const issues = await auditDesign(page);
    const errors = issues.filter((i) => i.severity === 'error');
    expect(errors, `design errors on /auth:\n${formatIssues(errors)}`).toEqual([]);
  });

  test('auth screen has no horizontal overflow at mobile width', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto('/auth', { waitUntil: 'networkidle' });

    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(
      overflow.scrollWidth,
      `page scrolls horizontally at 375px (scrollWidth ${overflow.scrollWidth})`,
    ).toBeLessThanOrEqual(overflow.clientWidth + 1);
  });

  test('login rejects bad credentials with a visible message', async ({ page }) => {
    await page.goto('/auth');
    await page.getByLabel('Email', { exact: false }).first().fill('nobody@example.invalid');
    await page.getByLabel('Password', { exact: false }).first().fill('definitely-wrong-password');
    await page.getByRole('button', { name: /^sign in$/i }).click();

    // An error toast or inline message must appear, and we must stay on /auth.
    await expect(
      page.getByText(/invalid|incorrect|failed|credentials|error/i).first(),
    ).toBeVisible({ timeout: 20_000 });
    expect(page.url()).toMatch(/\/auth/);
  });
});
