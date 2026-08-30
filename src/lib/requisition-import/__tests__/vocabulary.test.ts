import { describe, expect, it } from 'vitest';
import { expandName, matchVariants, parseStrength } from '../vocabulary';

describe('parseStrength', () => {
  it('reads a strength exactly as written', () => {
    expect(parseStrength('Tabs Ciproxin 500mg')).toBe('500mg');
    expect(parseStrength('Tabs Amlodipine 5 mg')).toBe('5mg');
    expect(parseStrength('Syringe 5cc')).toBe('5cc');
    expect(parseStrength('Vitamin D 400iu')).toBe('400iu');
    expect(parseStrength('Chlorhexidine 5%')).toBe('5%');
  });

  // Never guess. A defaulted dose would launder a patient-safety error into a
  // confident match.
  it('returns null rather than inferring a missing strength', () => {
    expect(parseStrength('Neurogesic Cream')).toBeNull();
    expect(parseStrength('ORS')).toBeNull();
    expect(parseStrength('Water for Injection')).toBeNull();
  });

  it('is not fooled by a bare quantity', () => {
    expect(parseStrength('envelop 10')).toBeNull();
    expect(parseStrength('Caps Maxiron 10 packet')).toBeNull();
  });
});

describe('expandName', () => {
  it('expands the form and the product shorthand together', () => {
    expect(expandName('Tabs pcm')).toMatchObject({
      form: 'tablet',
      base: 'paracetamol',
      canonical: 'paracetamol tablet',
      strength: null,
    });
  });

  it('converges the two ways a form can be written', () => {
    expect(expandName('Tabs Piriton').canonical).toBe(expandName('Piriton tablets').canonical);
    expect(expandName('Inj pcm').canonical).toBe(expandName('paracetamol injection').canonical);
  });

  it('keeps the strength out of the product name', () => {
    const result = expandName('Tabs Amlodipine 5mg');
    expect(result.strength).toBe('5mg');
    expect(result.base).toBe('amlodipine');
    expect(result.base).not.toMatch(/5|mg/);
  });

  it('handles the two-word abbreviations on these forms', () => {
    expect(expandName('Syr Vit C').base).toBe('ascorbic acid');
    expect(expandName('IVF N/Saline').base).toBe('normal saline');
    expect(expandName('IVF R/Lactate').base).toBe("ringer's lactate");
  });

  it('maps IV fluid forms to one canonical form', () => {
    expect(expandName('IVF R/Lactate').form).toBe('iv fluid');
    expect(expandName('IV Normal Saline').form).toBe('iv fluid');
  });

  it('leaves an unrecognised product name alone', () => {
    // Neurogesic is a brand with no expansion; only the form is recognised.
    expect(expandName('Neurogesic Cream')).toMatchObject({
      form: 'cream',
      base: 'neurogesic',
    });
  });

  it('survives text with no recognisable shorthand at all', () => {
    expect(expandName('envelop')).toMatchObject({ form: null, base: 'envelop', strength: null });
    expect(expandName('')).toMatchObject({ base: '', canonical: '' });
  });

  it('does not consume a form word that is the whole name', () => {
    // "Gel" alone is the product; the base must not come back empty-named.
    const result = expandName('Gel');
    expect(result.form).toBe('gel');
    expect(result.canonical).toBe('gel');
  });
});

describe('baseVerbatim distinguishes a real substitution from one that cancels out', () => {
  it('is equal on both sides when both wrote the same brand', () => {
    // The brand mapping did no work here: nothing clinical is being asserted.
    expect(expandName('Tabs Piriton').baseVerbatim).toBe(
      expandName('Piriton Tablets').baseVerbatim,
    );
  });

  it('differs when only one side used the brand', () => {
    // Here the mapping IS the bridge, so a human should confirm it.
    expect(expandName('Tabs Piriton').baseVerbatim).not.toBe(
      expandName('Chlorpheniramine Tablets').baseVerbatim,
    );
  });

  it('records whether a name synonym was applied at all', () => {
    expect(expandName('Tabs pcm').usedNameSynonym).toBe(true);
    expect(expandName('Neurogesic Cream').usedNameSynonym).toBe(false);
  });

  it('ignores word order, since the form token is already removed', () => {
    expect(expandName('Amoxicillin Capsules').baseVerbatim).toBe(
      expandName('Caps Amoxicillin').baseVerbatim,
    );
  });
});

describe('matchVariants', () => {
  // Both spellings are returned because either may be what the catalog stores.
  it('offers the verbatim text and the expansion', () => {
    const variants = matchVariants('Tabs pcm 500mg');
    expect(variants).toContain('tabs pcm 500mg');
    expect(variants).toContain('paracetamol tablet');
  });

  it('deduplicates when expansion changes nothing', () => {
    const variants = matchVariants('envelop');
    expect(new Set(variants).size).toBe(variants.length);
  });

  it('returns nothing useful for empty input', () => {
    expect(matchVariants('  ')).toEqual([]);
  });
});
