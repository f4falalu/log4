import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { attachDiagnostics, formatDiagnostics } from '../helpers/diagnostics';
import { auditDesign, detectBlankOrCrashed, formatIssues } from '../helpers/design-audit';
import { ROUTES } from '../helpers/routes';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPORT_DIR = path.join(HERE, '..', '..', 'test-results', 'sweep');

interface RouteReport {
  route: string;
  name: string;
  finalUrl: string;
  redirected: boolean;
  crash: string | null;
  pageErrors: string[];
  consoleErrors: string[];
  networkFailures: string[];
  designErrors: string[];
  designWarnings: string[];
}

const reports: RouteReport[] = [];

test.describe('authenticated route sweep', () => {
  // Deliberately NOT serial: each route is independent, and serial mode would
  // abandon the rest of the sweep after the first failure — which is exactly
  // the run you most want full results from.
  test.describe.configure({ mode: 'default' });

  for (const route of ROUTES) {
    test(`${route.name} (${route.path})`, async ({ page }) => {
      test.slow(); // lazy-loaded chunks + live Supabase queries

      const diag = attachDiagnostics(page);

      await page.goto(route.path, { waitUntil: 'domcontentloaded' });

      // Wait for the lazy chunk + first data round-trip to settle.
      await page
        .waitForLoadState('networkidle', { timeout: 30_000 })
        .catch(() => { /* long-poll / realtime sockets keep this pending */ });

      if (route.map) {
        // Give MapLibre a chance to create its canvas and fire its first paint.
        await page.waitForTimeout(3_000);
      } else {
        await page.waitForTimeout(1_000);
      }

      const finalUrl = new URL(page.url()).pathname;
      const redirected = finalUrl !== route.path;

      const crash = await detectBlankOrCrashed(page);
      const issues = await auditDesign(page);
      const designErrors = issues.filter((i) => i.severity === 'error');
      const designWarnings = issues.filter((i) => i.severity === 'warn');

      const report: RouteReport = {
        route: route.path,
        name: route.name,
        finalUrl,
        redirected,
        crash,
        pageErrors: diag.pageErrors,
        consoleErrors: diag.realErrors().map((e) => `${e.type}: ${e.text}`),
        networkFailures: diag
          .realNetworkFailures()
          .map((n) => `${n.method} ${n.status ?? n.failure} ${n.url}`),
        designErrors: designErrors.map((i) => `${i.rule}: ${i.detail} @ ${i.selector}`),
        designWarnings: designWarnings.map((i) => `${i.rule}: ${i.detail} @ ${i.selector}`),
      };
      reports.push(report);

      fs.mkdirSync(REPORT_DIR, { recursive: true });
      const slug = route.path.replace(/\//g, '_').replace(/^_/, '');
      await page.screenshot({
        path: path.join(REPORT_DIR, `${slug}.png`),
        fullPage: false,
      });
      fs.writeFileSync(
        path.join(REPORT_DIR, `${slug}.json`),
        JSON.stringify(report, null, 2),
      );

      // A gated route redirecting to /fleetops is the guard working, not a bug.
      const gatedRedirect = route.gated && /^\/(fleetops|auth)/.test(finalUrl);

      if (!gatedRedirect) {
        expect(crash, `${route.path} → ${crash}`).toBeNull();

        expect(
          diag.pageErrors,
          `${route.path} threw uncaught exceptions:\n${formatDiagnostics(diag)}`,
        ).toEqual([]);

        if (route.expect) {
          await expect(page.locator('body')).toContainText(route.expect, {
            timeout: 10_000,
          });
        }

        expect(
          designErrors,
          `${route.path} design errors:\n${formatIssues(designErrors)}`,
        ).toEqual([]);
      }
    });
  }

  test.afterAll(async () => {
    fs.mkdirSync(REPORT_DIR, { recursive: true });
    fs.writeFileSync(
      path.join(REPORT_DIR, '_summary.json'),
      JSON.stringify(reports, null, 2),
    );

    const totals = reports.reduce(
      (acc, r) => ({
        pageErrors: acc.pageErrors + r.pageErrors.length,
        consoleErrors: acc.consoleErrors + r.consoleErrors.length,
        network: acc.network + r.networkFailures.length,
        designErrors: acc.designErrors + r.designErrors.length,
        designWarnings: acc.designWarnings + r.designWarnings.length,
        crashed: acc.crashed + (r.crash ? 1 : 0),
      }),
      { pageErrors: 0, consoleErrors: 0, network: 0, designErrors: 0, designWarnings: 0, crashed: 0 },
    );
    // eslint-disable-next-line no-console
    console.log('\n=== ROUTE SWEEP SUMMARY ===\n', JSON.stringify(totals, null, 2));
  });
});
