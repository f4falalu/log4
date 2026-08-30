import type { Page, ConsoleMessage, Request, Response } from '@playwright/test';

export interface ConsoleEntry {
  type: string;
  text: string;
  url?: string;
}

export interface NetworkFailure {
  url: string;
  method: string;
  status?: number;
  failure?: string;
}

export interface Diagnostics {
  console: ConsoleEntry[];
  pageErrors: string[];
  network: NetworkFailure[];
  /** Console errors with known-benign noise filtered out. */
  realErrors(): ConsoleEntry[];
  /** Network failures with known-benign noise filtered out. */
  realNetworkFailures(): NetworkFailure[];
  reset(): void;
}

/**
 * Noise we deliberately ignore: third-party map/tile CDNs that rate-limit in CI,
 * Vite HMR chatter, and browser-level warnings the app cannot control.
 */
const CONSOLE_NOISE = [
  /\[vite\]/i,
  /Download the React DevTools/i,
  /React Router Future Flag/i,
  /Lit is in dev mode/i,
  /was preloaded using link preload but not used/i,
  /Tracking Prevention blocked access to storage/i,
  /WebGL.*deprecated/i,
  /source-?map/i,
];

const NETWORK_NOISE = [
  /\/@vite\//,
  /\/@react-refresh/,
  /\.hot-update\./,
  /favicon\.ico/,
  /tile\.openstreetmap/,
  /basemaps\.cartocdn/,
  /demotiles\.maplibre/,
  /tiles\.openfreemap\.org/,
  /api\.geoapify\.com/,
  /fonts\.gstatic\.com/,
  /google-analytics|googletagmanager/,
];

const matches = (patterns: RegExp[], value: string) =>
  patterns.some((p) => p.test(value));

/**
 * Attaches console / pageerror / network listeners to a page and returns a
 * live-updating record. Call before the first navigation.
 */
export function attachDiagnostics(page: Page): Diagnostics {
  const diag: Diagnostics = {
    console: [],
    pageErrors: [],
    network: [],
    realErrors() {
      return this.console.filter(
        (e) =>
          (e.type === 'error' || e.type === 'warning') &&
          !matches(CONSOLE_NOISE, e.text),
      );
    },
    realNetworkFailures() {
      return this.network.filter((n) => !matches(NETWORK_NOISE, n.url));
    },
    reset() {
      this.console.length = 0;
      this.pageErrors.length = 0;
      this.network.length = 0;
    },
  };

  page.on('console', (msg: ConsoleMessage) => {
    const type = msg.type();
    if (type !== 'error' && type !== 'warning') return;
    diag.console.push({
      type,
      text: msg.text(),
      url: msg.location()?.url,
    });
  });

  page.on('pageerror', (err: Error) => {
    diag.pageErrors.push(`${err.name}: ${err.message}`);
  });

  page.on('requestfailed', (req: Request) => {
    diag.network.push({
      url: req.url(),
      method: req.method(),
      failure: req.failure()?.errorText,
    });
  });

  page.on('response', (res: Response) => {
    if (res.status() >= 400) {
      diag.network.push({
        url: res.url(),
        method: res.request().method(),
        status: res.status(),
      });
    }
  });

  return diag;
}

export function formatDiagnostics(diag: Diagnostics): string {
  const lines: string[] = [];
  for (const e of diag.pageErrors) lines.push(`  [pageerror] ${e}`);
  for (const e of diag.realErrors())
    lines.push(`  [console.${e.type}] ${e.text.slice(0, 300)}`);
  for (const n of diag.realNetworkFailures())
    lines.push(
      `  [network] ${n.method} ${n.status ?? n.failure} ${n.url.slice(0, 200)}`,
    );
  return lines.join('\n');
}
