/**
 * The scorer decides which model we ship, so it gets tested. The runner does
 * not — it needs network and credentials, and there is nothing in it to assert.
 */

import { describe, expect, it } from 'vitest';
import {
  formatReport,
  nameSimilarity,
  scoreDocument,
  summarise,
  type BenchExpectation,
  type BenchItem,
} from '../score';

const item = (name: string, quantity: number | null, offList = false): BenchItem => ({
  name,
  quantity,
  offList,
});

const expectation: BenchExpectation = {
  id: 'test-doc',
  items: [
    item('Tabs PCM', 2),
    item('Inj Ceftriaxone', 10),
    item('IV Normal Saline', 40),
    item('Chromic Cat Gut', 10, true),
  ],
};

describe('nameSimilarity', () => {
  // Scoring must use the same vocabulary the importer uses, or the bake-off
  // measures something the product does not do.
  it('treats shorthand and its expansion as the same product', () => {
    expect(nameSimilarity('Tabs pcm', 'Paracetamol tablets')).toBeGreaterThan(0.62);
    expect(nameSimilarity('IVF R/Lactate', "Ringer's Lactate IV fluid")).toBeGreaterThan(0.62);
  });

  it('tolerates the misspellings OCR and models produce', () => {
    expect(nameSimilarity('Inj Ceftriazone', 'Inj Ceftriaxone')).toBeGreaterThan(0.62);
    expect(nameSimilarity('Neurgegic Cream', 'Neurogesic Cream')).toBeGreaterThan(0.62);
  });

  it('keeps unrelated products apart', () => {
    expect(nameSimilarity('Tabs PCM', 'Surgical glove')).toBeLessThan(0.62);
    expect(nameSimilarity('IV Normal Saline', 'Butterfly needle')).toBeLessThan(0.62);
  });

  it('is empty-safe', () => {
    expect(nameSimilarity('', 'Tabs PCM')).toBe(0);
    expect(nameSimilarity('Tabs PCM', '')).toBe(0);
  });
});

describe('scoreDocument', () => {
  it('scores a perfect read', () => {
    const score = scoreDocument(expectation, expectation.items);
    expect(score.itemRecall).toBe(1);
    expect(score.quantityAccuracy).toBe(1);
    expect(score.hallucinationRate).toBe(0);
    expect(score.offListRecall).toBe(1);
    expect(score.missed).toEqual([]);
  });

  it('scores a total failure', () => {
    const score = scoreDocument(expectation, []);
    expect(score.itemRecall).toBe(0);
    expect(score.quantityAccuracy).toBe(0);
    expect(score.hallucinationRate).toBe(0); // nothing returned, so nothing invented
    expect(score.missed).toHaveLength(4);
  });

  // The metric that matters most: a wrong name gets corrected by a human via
  // catalog matching, a wrong quantity ships the wrong amount of medicine.
  it('separates finding an item from getting its quantity right', () => {
    const score = scoreDocument(expectation, [
      item('Tabs PCM', 20),
      item('Inj Ceftriaxone', 10),
      item('IV Normal Saline', 40),
      item('Chromic Cat Gut', 10, true),
    ]);
    expect(score.itemRecall).toBe(1);
    expect(score.quantityAccuracy).toBe(0.75);
    expect(score.wrongQuantities).toEqual(['Tabs PCM: got 20, want 2']);
  });

  it('counts invented products as hallucinations', () => {
    const score = scoreDocument(expectation, [
      ...expectation.items,
      item('Insulin Glargine', 5),
      item('Oxytocin', 12),
    ]);
    expect(score.itemRecall).toBe(1);
    expect(score.hallucinationRate).toBeCloseTo(2 / 6, 5);
  });

  // The specific observed failure this exists to catch: a model that reads the
  // obvious table and silently drops items written up the margin.
  it('reports off-list recall separately', () => {
    const mainListOnly = expectation.items.filter((i) => !i.offList);
    const score = scoreDocument(expectation, mainListOnly);
    expect(score.offListRecall).toBe(0);
    expect(score.itemRecall).toBe(0.75);
    expect(score.missed).toEqual(['Chromic Cat Gut']);
  });

  it('returns null off-list recall when the document has none', () => {
    const flat: BenchExpectation = { id: 'flat', items: [item('Tabs PCM', 2)] };
    expect(scoreDocument(flat, flat.items).offListRecall).toBeNull();
  });

  // Otherwise a model could repeat one lucky row and claim full recall.
  it('does not let one returned row satisfy several expected items', () => {
    const score = scoreDocument(expectation, [item('Tabs PCM', 2)]);
    expect(score.itemRecall).toBe(0.25);
  });

  it('matches regardless of the order rows came back in', () => {
    const shuffled = [...expectation.items].reverse();
    expect(scoreDocument(expectation, shuffled).itemRecall).toBe(1);
  });

  // A dose read as an order quantity is a distinct, dangerous error and must
  // show up as a wrong quantity rather than a miss.
  it('flags a dose returned as a quantity', () => {
    const doseOnly: BenchExpectation = {
      id: 'dose',
      items: [item('Tabs Ciproxin 500mg', null)],
    };
    const score = scoreDocument(doseOnly, [item('Tabs Ciproxin 500mg', 500)]);
    expect(score.itemRecall).toBe(1);
    expect(score.quantityAccuracy).toBe(0);
    expect(score.wrongQuantities[0]).toMatch(/got 500, want none/);
  });
});

describe('summarise and formatReport', () => {
  const run = {
    model: 'Qwen/Qwen2.5-VL-72B-Instruct',
    provider: 'openai_compatible',
    scores: [
      scoreDocument(expectation, expectation.items),
      scoreDocument(expectation, expectation.items.filter((i) => !i.offList)),
    ],
    latencyMs: [4000, 6000],
    failures: [],
  };

  it('averages across documents without letting one dominate', () => {
    const summary = summarise(run);
    expect(summary.itemRecall).toBeCloseTo((1 + 0.75) / 2, 5);
    expect(summary.offListRecall).toBeCloseTo(0.5, 5);
    expect(summary.medianLatencyMs).toBe(5000);
  });

  it('renders a table that can be pasted into a commit message', () => {
    const report = formatReport([run]);
    expect(report).toContain('Qwen/Qwen2.5-VL-72B-Instruct');
    expect(report).toMatch(/recall/);
    expect(report.split('\n').length).toBeGreaterThanOrEqual(3);
  });

  it('survives a model that failed on every document', () => {
    const dead = { ...run, scores: [], latencyMs: [], failures: [{ documentId: 'x', message: 'timeout' }] };
    expect(() => formatReport([dead])).not.toThrow();
    expect(summarise(dead).documents).toBe(0);
  });
});
