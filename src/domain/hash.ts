/**
 * Deterministic, dependency-free input hashing for simulation reproducibility.
 *
 * Brief §19: the SAME baseline + assumptions + simulation version MUST produce
 * the same result. We persist an `input_hash` derived here so runs are
 * auditable and comparable. We deliberately avoid Web Crypto / Node crypto so
 * the function is synchronous and identical in the browser and in vitest.
 */

/** Canonical JSON: object keys sorted recursively so key order never affects the hash. */
export function canonicalJSON(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(obj).sort()) {
      const v = obj[key];
      if (v === undefined) continue; // undefined is not serialisable; skip for stability
      out[key] = sortKeys(v);
    }
    return out;
  }
  return value;
}

/** FNV-1a 32-bit hash, returned as an 8-char hex string. Stable across platforms. */
export function fnv1a(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    // 32-bit FNV prime multiply via shifts to stay within safe integer range
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/** Hash any serialisable value deterministically (canonical JSON → FNV-1a). */
export function hashInput(value: unknown): string {
  return fnv1a(canonicalJSON(value));
}
