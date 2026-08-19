/**
 * Formatting helpers for the Simulation / Digital Twin UI. Keeps provenance
 * honest: percentage helpers return an em dash when a baseline is unavailable
 * (brief §23 — never show a % against a missing baseline).
 */

export function fmtCurrency(value: number | null | undefined, currency = 'NGN'): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  const compact = abs >= 1_000_000;
  return new Intl.NumberFormat(undefined, {
    style: 'currency',
    currency,
    notation: compact ? 'compact' : 'standard',
    maximumFractionDigits: compact ? 1 : 0,
  }).format(value);
}

export function fmtNumber(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 }).format(value);
}

export function fmtKm(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return `${new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 }).format(value)} km`;
}

export function fmtPct(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return `${value.toFixed(1)}%`;
}

/** Percentage points, for service level (already 0..1 → pp). */
export function fmtServiceLevel(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return `${(value * 100).toFixed(1)}%`;
}

/** Signed delta string with explicit + / − and a unit formatter. */
export function fmtDelta(value: number | null | undefined, fmt: (n: number) => string): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const sign = value > 0 ? '+' : value < 0 ? '−' : '';
  return `${sign}${fmt(Math.abs(value))}`;
}
