/**
 * Font stack resolution for MapLibre symbol layers.
 *
 * MapLibre resolves `text-font` against the loaded style's `glyphs` endpoint.
 * If the requested fontstack is not served, the glyph request 404s and the
 * symbol layer renders NOTHING — silently, with no console error. Every
 * marker degrades to an unlabelled dot.
 *
 * Our basemaps do not agree on which fonts exist:
 *
 *   provider      Open Sans Reg.  Open Sans Bold  Noto Sans Reg.  Noto Sans Bold
 *   OpenFreeMap   404             404             200             200
 *   CARTO         200             200             200             404
 *
 * OpenFreeMap also rejects composite (comma-joined) fontstacks, so the usual
 * `['A', 'B fallback']` trick does not work either. There is no single literal
 * that is safe across providers.
 *
 * The only robust approach is to ask the style what it already uses: any
 * fontstack referenced by a loaded basemap layer is guaranteed to resolve
 * against that style's own glyphs endpoint.
 */

import type maplibregl from 'maplibre-gl';

/** Served by both OpenFreeMap and CARTO — safe when the style tells us nothing. */
const FALLBACK_REGULAR = ['Noto Sans Regular'];

export interface FontStacks {
  regular: string[];
  bold: string[];
}

/** Resolution is stable for the lifetime of a style, so cache per map instance. */
const cache = new WeakMap<maplibregl.Map, FontStacks>();

function isBoldStack(stack: string[]): boolean {
  return stack.some((f) => /\b(bold|semibold|medium)\b/i.test(f));
}

/**
 * Resolve regular and bold font stacks that the currently loaded style can serve.
 *
 * Falls back to Noto Sans Regular when the style exposes no symbol layers (e.g.
 * the inline raster OSM/satellite styles), which both of our glyph hosts serve.
 * When the style has no bold face available, bold falls back to regular — a
 * label at the wrong weight beats no label at all.
 *
 * Must be called after the style has loaded; before that `getStyle()` has no layers.
 */
export function resolveFontStacks(map: maplibregl.Map): FontStacks {
  const cached = cache.get(map);
  if (cached) return cached;

  let regular: string[] | undefined;
  let bold: string[] | undefined;

  for (const layer of map.getStyle()?.layers ?? []) {
    const font = (layer as maplibregl.SymbolLayerSpecification).layout?.['text-font'];
    // Skip data-driven/expression font values — we need a literal stack.
    if (!Array.isArray(font) || font.length === 0) continue;
    if (!font.every((f) => typeof f === 'string')) continue;

    const stack = font as string[];
    if (isBoldStack(stack)) {
      bold ??= stack;
    } else {
      regular ??= stack;
    }
    if (regular && bold) break;
  }

  const stacks: FontStacks = {
    regular: regular ?? bold ?? FALLBACK_REGULAR,
    bold: bold ?? regular ?? FALLBACK_REGULAR,
  };

  cache.set(map, stacks);
  return stacks;
}

/** Convenience accessor for a regular-weight stack the loaded style can serve. */
export function regularFont(map: maplibregl.Map): string[] {
  return resolveFontStacks(map).regular;
}

/** Convenience accessor for a bold stack, degrading to regular when unavailable. */
export function boldFont(map: maplibregl.Map): string[] {
  return resolveFontStacks(map).bold;
}

/**
 * Glyph endpoint for inline styles we build ourselves (raster basemaps).
 * Raster-only styles carry no `glyphs`, which makes labels impossible regardless
 * of the fontstack requested. OpenFreeMap serves Noto Sans without an API key.
 */
export const FALLBACK_GLYPHS_URL =
  'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf';
