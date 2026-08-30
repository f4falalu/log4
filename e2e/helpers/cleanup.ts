import type { Page } from '@playwright/test';

/**
 * Safety-net teardown.
 *
 * Specs delete what they create through the UI where a delete path exists,
 * because exercising it is part of the point. This is the backstop for rows a
 * mid-test failure strands, and for fixtures (batches) the UI offers no delete
 * for. It goes through PostgREST on the browser's own session, so it is bound by
 * exactly the same RLS as the user, and only ever matches the E2E marker.
 */
export const E2E_MARKER = 'E2E-';

async function auth(page: Page) {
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

  return { url, headers: { apikey: key, Authorization: `Bearer ${token}` } };
}

async function purge(page: Page, path: string): Promise<number> {
  try {
    const a = await auth(page);
    if (!a) return 0;
    const res = await page.request.delete(`${a.url}/rest/v1/${path}`, {
      headers: { ...a.headers, Prefer: 'return=representation' },
    });
    if (!res.ok()) return 0;
    const rows = (await res.json()) as unknown[];
    return Array.isArray(rows) ? rows.length : 0;
  } catch {
    return 0;
  }
}

/** Vehicles whose plate carries the E2E marker. */
export async function purgeE2EVehicles(page: Page): Promise<number> {
  return purge(page, `vehicles?plate_number=like.${encodeURIComponent(E2E_MARKER)}*`);
}

/** Batches named by the E2E suite. The UI offers no batch delete. */
export async function purgeE2EBatches(page: Page): Promise<number> {
  return purge(page, 'delivery_batches?name=like.E2E%20Batch%20*');
}

/** Draft schedules left behind by the workflow wizard. */
export async function purgeE2EPreBatches(page: Page): Promise<number> {
  return purge(page, 'scheduler_pre_batches?schedule_title=like.E2E%20Schedule%20*');
}

/** Full sweep, most-dependent first. Returns a per-table tally. */
export async function purgeAllE2E(page: Page) {
  const batches = await purgeE2EBatches(page);
  const preBatches = await purgeE2EPreBatches(page);
  const vehicles = await purgeE2EVehicles(page);
  return { batches, preBatches, vehicles };
}
