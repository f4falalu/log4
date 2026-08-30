/**
 * The bake-off's reply parser.
 *
 * Deliberately lenient: a model that reads the page perfectly but nests its
 * answer under `items` instead of `line_items` must not score zero, or the
 * harness measures instruction-following rather than reading. The edge
 * function's JSON schema is where strictness belongs.
 */

import { describe, expect, it } from 'vitest';
import { parseItems } from '../run';

describe('parseItems', () => {
  it('reads the documented shape', () => {
    const items = parseItems('{"line_items":[{"raw_name":"Tabs PCM","quantity":2,"unit":"tin"}]}');
    expect(items).toEqual([{ name: 'Tabs PCM', quantity: 2, unit: 'tin' }]);
  });

  it('strips a markdown fence', () => {
    const items = parseItems('```json\n{"line_items":[{"raw_name":"ORS","quantity":100}]}\n```');
    expect(items).toEqual([{ name: 'ORS', quantity: 100, unit: null }]);
  });

  it('accepts the common key variations models use', () => {
    for (const key of ['line_items', 'items', 'lineItems']) {
      const items = parseItems(`{"${key}":[{"raw_name":"ORS","quantity":100}]}`);
      expect(items).toHaveLength(1);
    }
    // A bare array, which some models return despite the instruction.
    expect(parseItems('[{"raw_name":"ORS","quantity":100}]')).toHaveLength(1);
  });

  it('accepts the common name and quantity field aliases', () => {
    expect(parseItems('{"items":[{"name":"ORS","qty":100}]}')).toEqual([
      { name: 'ORS', quantity: 100, unit: null },
    ]);
    expect(parseItems('{"items":[{"description":"ORS","units":5}]}')).toEqual([
      { name: 'ORS', quantity: 5, unit: null },
    ]);
  });

  it('coerces a numeric string quantity', () => {
    expect(parseItems('{"items":[{"name":"ORS","quantity":"100"}]}')[0].quantity).toBe(100);
  });

  // Must stay null, not become 0 or NaN: null means "no quantity on the page",
  // and the scorer treats a returned dose as a wrong quantity on that basis.
  it('keeps an unreadable quantity as null', () => {
    expect(parseItems('{"items":[{"name":"Tabs Ciproxin 500mg","quantity":null}]}')[0].quantity)
      .toBeNull();
    expect(parseItems('{"items":[{"name":"X","quantity":"2 tins"}]}')[0].quantity).toBeNull();
    expect(parseItems('{"items":[{"name":"X"}]}')[0].quantity).toBeNull();
  });

  it('drops rows with no name rather than scoring them', () => {
    const items = parseItems('{"items":[{"name":"","quantity":5},{"name":"  ","quantity":6},{"name":"ORS","quantity":1}]}');
    expect(items).toEqual([{ name: 'ORS', quantity: 1, unit: null }]);
  });

  it('returns nothing for an empty result rather than throwing', () => {
    expect(parseItems('{"line_items":[]}')).toEqual([]);
    expect(parseItems('{}')).toEqual([]);
    expect(parseItems('{"line_items":"not an array"}')).toEqual([]);
  });

  // A reply we cannot parse must throw so the runner records a FAILURE, which is
  // a different thing from a model that read nothing.
  it('throws on unparseable output', () => {
    expect(() => parseItems('')).toThrow();
    expect(() => parseItems('I could not read this document.')).toThrow();
  });
});
