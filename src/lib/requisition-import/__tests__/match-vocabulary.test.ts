/**
 * Vocabulary expansion inside the catalog matcher.
 *
 * The point of these is not that expansion works — vocabulary.test.ts covers
 * that — but that adding it did not weaken the safety properties the matcher
 * already had. In particular the strength guard must still win over any score
 * the expansion produces.
 */

import { describe, expect, it } from 'vitest';
import { buildCatalogIndex, scoreCandidate } from '../match';
import { MATCH_THRESHOLDS } from '../types';
import type { Item } from '@/types/items';

let seq = 0;
function item(item_name: string): Item {
  seq += 1;
  return { id: `item-${seq}`, item_name } as Item;
}

function score(raw: string, catalogName: string) {
  const entry = item(catalogName);
  return scoreCandidate(raw, entry, buildCatalogIndex([entry]));
}

describe('form normalisation is treated as notation', () => {
  // "Tabs Piriton" and "Piriton Tablets" are the same words in a different
  // order with an abbreviated form. Nothing clinical is being asserted.
  it('pre-accepts a pure form/word-order difference', () => {
    const result = score('Tabs Piriton', 'Piriton Tablets');
    expect(result.score).toBeGreaterThanOrEqual(MATCH_THRESHOLDS.autoAccept);
    expect(result.guardNote).toBeUndefined();
  });

  it('recovers a match that spelling alone would have missed', () => {
    // Token overlap and edit distance both score this near zero.
    const result = score('Syr Vit C', 'Ascorbic Acid Syrup');
    expect(result.score).toBeGreaterThan(MATCH_THRESHOLDS.review);
  });
});

describe('brand-to-generic expansion is routed to review', () => {
  // Resolving a brand to a molecule is a clinical equivalence, not a spelling
  // one, so it must never be pre-accepted however confident the strings look.
  it('holds a brand expansion in the review band', () => {
    const result = score('Tabs pcm', 'Paracetamol Tablets');
    expect(result.score).toBeGreaterThanOrEqual(MATCH_THRESHOLDS.review);
    expect(result.score).toBeLessThan(MATCH_THRESHOLDS.autoAccept);
  });

  it('explains itself so the reviewer can see why', () => {
    const result = score('Tabs pcm', 'Paracetamol Tablets');
    expect(result.guardNote).toMatch(/abbreviation or brand/i);
    expect(result.guardNote).toContain('paracetamol tablet');
  });

  it('applies when the catalog side is the abbreviated one', () => {
    const result = score('Paracetamol Tablets', 'Tabs PCM');
    expect(result.score).toBeLessThan(MATCH_THRESHOLDS.autoAccept);
    expect(result.guardNote).toBeDefined();
  });
});

describe('the strength guard still outranks expansion', () => {
  // The whole reason this matcher exists. Expansion must not be able to lift a
  // dose mismatch into the auto-accept band.
  it('clamps a dose mismatch below review even when names expand to match', () => {
    const result = score('Tabs pcm 250mg', 'Paracetamol Tablets 500mg');
    expect(result.score).toBeLessThan(MATCH_THRESHOLDS.review);
    expect(result.guardNote).toMatch(/strength differs/i);
  });

  it('clamps a dose mismatch on an otherwise exact form match', () => {
    const result = score('Amoxicillin Capsules 250mg', 'Amoxicillin Capsules 500mg');
    expect(result.score).toBeLessThan(MATCH_THRESHOLDS.review);
    expect(result.guardNote).toMatch(/strength differs/i);
  });

  it('allows a match when the doses agree', () => {
    const result = score('Tabs Amlodipine 5mg', 'Amlodipine Tablets 5mg');
    expect(result.score).toBeGreaterThanOrEqual(MATCH_THRESHOLDS.autoAccept);
    expect(result.guardNote).toBeUndefined();
  });
});

describe('expansion cannot invent a match', () => {
  it('leaves unrelated products apart', () => {
    expect(score('Tabs pcm', 'Surgical Gloves').score).toBeLessThan(
      MATCH_THRESHOLDS.candidateFloor,
    );
    expect(score('Neurogesic Cream', 'Oral Rehydration Salts').score).toBeLessThan(
      MATCH_THRESHOLDS.candidateFloor,
    );
  });

  it('still reports a literal exact match as exact', () => {
    const result = score('Neurogesic Cream', 'Neurogesic Cream');
    expect(result.score).toBe(1);
    expect(result.reason).toBe('exact');
  });

  it('handles empty and unmatched input without throwing', () => {
    expect(score('', 'Paracetamol').score).toBe(0);
    expect(score('envelop', '').score).toBe(0);
  });
});
