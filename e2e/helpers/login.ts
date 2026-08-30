import type { Page } from '@playwright/test';
import { expect } from '@playwright/test';

/**
 * Signs in through the real auth screen.
 *
 * `/auth` currently mounts the *signup* view by default (Auth.tsx initialises
 * `mode` to 'signup'), so a returning user has to switch views first. The
 * "Sign in" affordance is a text button whose accessible name differs from the
 * submit button only by case — hence the exact, case-sensitive matching below.
 */
export async function login(page: Page, email: string, password: string) {
  await page.goto('/auth');

  // Switch out of the signup view if that is what rendered.
  const signupEmail = page.locator('#signup-email');
  if (await signupEmail.isVisible().catch(() => false)) {
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  }

  const emailField = page.locator('#email');
  const passwordField = page.locator('#password');
  await expect(
    emailField,
    'login form did not render after switching out of signup',
  ).toBeVisible({ timeout: 10_000 });

  await emailField.fill(email);
  await passwordField.fill(password);

  // 'Sign In' (submit) vs 'Sign in' (the view-switch link) — case matters.
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();

  await page.waitForURL((url) => !/\/(auth|login)$/.test(url.pathname), {
    timeout: 30_000,
  });

  await expect
    .poll(
      () =>
        page.evaluate(() =>
          Object.keys(localStorage).some((k) => k.includes('auth-token')),
        ),
      { timeout: 15_000 },
    )
    .toBe(true);
}
