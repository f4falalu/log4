import { test, expect } from '@playwright/test';
import { attachDiagnostics, formatDiagnostics } from '../helpers/diagnostics';
import { detectBlankOrCrashed } from '../helpers/design-audit';

const VIEWPORTS = [
  { name: 'mobile', width: 375, height: 812 },
  { name: 'tablet', width: 768, height: 1024 },
  { name: 'desktop', width: 1440, height: 900 },
];

const SHELLS = ['/fleetops', '/storefront', '/dashboard', '/settings/profile'];

test.describe('navigation and responsiveness', () => {
  for (const vp of VIEWPORTS) {
    for (const shell of SHELLS) {
      test(`${shell} has no horizontal overflow at ${vp.name} (${vp.width}px)`, async ({
        page,
      }) => {
        test.slow();
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await page.goto(shell, { waitUntil: 'domcontentloaded' });
        await page.waitForLoadState('networkidle').catch(() => {});
        await page.waitForTimeout(1_500);

        const { scrollWidth, clientWidth } = await page.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          clientWidth: document.documentElement.clientWidth,
        }));

        expect(
          scrollWidth,
          `${shell} scrolls horizontally at ${vp.width}px (content ${scrollWidth}px)`,
        ).toBeLessThanOrEqual(clientWidth + 1);
      });
    }
  }

  test('every sidebar link navigates to a page that renders', async ({ page }) => {
    test.slow();
    const diag = attachDiagnostics(page);

    await page.goto('/fleetops');
    await page.waitForLoadState('networkidle').catch(() => {});
    await page.waitForTimeout(2_000);

    // The shell nests NavLinks in plain divs rather than <nav>/<aside>, so scan
    // the whole document for in-app hrefs instead of scoping to landmarks.
    const hrefs = await page.evaluate(() =>
      Array.from(document.querySelectorAll('a[href]'))
        .map((a) => a.getAttribute('href') || '')
        .filter((h) => /^\/[^/]/.test(h)),
    );

    const unique = [...new Set(hrefs)];
    expect(unique.length, 'no in-app navigation links found in the shell').toBeGreaterThan(0);

    const broken: string[] = [];
    for (const href of unique) {
      await page.goto(href, { waitUntil: 'domcontentloaded' });
      // Let the lazy chunk and first data round-trip settle. Navigating on a
      // short fixed timer catches pages mid-load and aborts their in-flight
      // requests, which reads as a blank page rather than a real defect.
      await page.waitForLoadState('networkidle').catch(() => {});
      await expect
        .poll(async () => (await page.locator('body').innerText()).trim().length, {
          timeout: 20_000,
        })
        .toBeGreaterThan(0);
      const crash = await detectBlankOrCrashed(page);
      const is404 = await page
        .getByText(/404|page not found/i)
        .first()
        .isVisible()
        .catch(() => false);
      if (crash) broken.push(`${href} → ${crash}`);
      if (is404) broken.push(`${href} → renders 404`);
    }

    expect(
      broken,
      `sidebar links leading to broken pages:\n  ${broken.join('\n  ')}\n${formatDiagnostics(diag)}`,
    ).toEqual([]);
  });

  test('keyboard focus is visible on the primary shell', async ({ page }) => {
    await page.goto('/fleetops');
    await page.waitForLoadState('networkidle').catch(() => {});
    await page.waitForTimeout(1_500);

    await page.keyboard.press('Tab');

    const focus = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return null;
      const s = getComputedStyle(el);
      return {
        tag: el.tagName,
        outlineWidth: s.outlineWidth,
        outlineStyle: s.outlineStyle,
        boxShadow: s.boxShadow,
        ring: s.getPropertyValue('--tw-ring-shadow'),
      };
    });

    expect(focus, 'Tab did not move focus to any element').not.toBeNull();
    const hasIndicator =
      (focus!.outlineStyle !== 'none' && parseFloat(focus!.outlineWidth) > 0) ||
      (focus!.boxShadow && focus!.boxShadow !== 'none') ||
      (focus!.ring && focus!.ring !== '0 0 #0000');

    expect(
      hasIndicator,
      `focused <${focus!.tag}> has no visible focus indicator: ${JSON.stringify(focus)}`,
    ).toBeTruthy();
  });
});
