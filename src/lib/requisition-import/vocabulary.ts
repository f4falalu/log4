/**
 * Pharmaceutical shorthand, expanded.
 *
 * `Tabs pcm` and `Paracetamol tablets` are the same product. Nothing in the
 * matching pipeline knew that: `normalizeName` in lib/fuzzy-match.ts only
 * lowercases and collapses whitespace, so those two strings share almost no
 * characters and score near zero against each other. A perfectly-read
 * requisition line could still fail to find its catalog entry.
 *
 * This matters *regardless of how the text was read*. The AI extractor returns
 * `raw_name` verbatim by design — that is what makes it auditable — so its
 * output needs the same expansion a clean OCR read does.
 *
 * ## Scope, deliberately narrow
 *
 * Only unambiguous, widely-used shorthand from Nigerian PHC/DRF requisition
 * practice. Two rules keep this safe:
 *
 *   1. **Never rewrite `raw_name`.** Expansion produces an *additional* string
 *      to match against. The verbatim text stays intact for audit, because the
 *      document said what it said.
 *   2. **Never touch strength.** `parseStrength` extracts it so the existing
 *      strength guard in match.ts can compare doses, but this module never
 *      infers, defaults or normalises a missing strength. A wrong dose is a
 *      patient-safety error, and a guess here would launder one into a match.
 */

/** Dosage forms. Key is the normalised token; value is the canonical word. */
const FORM_SYNONYMS: Record<string, string> = {
  inj: 'injection',
  injection: 'injection',
  tab: 'tablet',
  tabs: 'tablet',
  tablet: 'tablet',
  tablets: 'tablet',
  cap: 'capsule',
  caps: 'capsule',
  capsule: 'capsule',
  capsules: 'capsule',
  syr: 'syrup',
  syrup: 'syrup',
  sus: 'suspension',
  susp: 'suspension',
  suspension: 'suspension',
  sol: 'solution',
  soln: 'solution',
  solution: 'solution',
  oint: 'ointment',
  ointment: 'ointment',
  crm: 'cream',
  cream: 'cream',
  gel: 'gel',
  supp: 'suppository',
  drops: 'drops',
  ivf: 'iv fluid',
  iv: 'iv fluid',
  pdr: 'powder',
  powder: 'powder',
};

/**
 * Product-name shorthand. Only entries where the expansion is unambiguous in
 * this domain — `PCM` is universally paracetamol on these forms.
 */
const NAME_SYNONYMS: Record<string, string> = {
  pcm: 'paracetamol',
  para: 'paracetamol',
  ors: 'oral rehydration salts',
  'r/l': "ringer's lactate",
  rl: "ringer's lactate",
  'r/lactate': "ringer's lactate",
  ringers: "ringer's lactate",
  ns: 'normal saline',
  'n/s': 'normal saline',
  'n/saline': 'normal saline',
  saline: 'normal saline',
  ds: 'dextrose saline',
  'd/s': 'dextrose saline',
  dw: 'dextrose water',
  'vit c': 'ascorbic acid',
  vitc: 'ascorbic acid',
  'asa': 'acetylsalicylic acid',
  cpm: 'chlorpheniramine',
  amox: 'amoxicillin',
  amoxil: 'amoxicillin',
  cipro: 'ciprofloxacin',
  ciproxin: 'ciprofloxacin',
  flagyl: 'metronidazole',
  metro: 'metronidazole',
  gent: 'gentamicin',
  hydrocort: 'hydrocortisone',
  dexa: 'dexamethasone',
  piriton: 'chlorpheniramine',
  omep: 'omeprazole',
};

/**
 * Strengths: `500mg`, `5 mg`, `100ml`, `5cc`, `400iu`, `5%`.
 *
 * The trailing guard is a negative lookahead rather than `\b`, because `\b`
 * cannot match after `%` — a non-word character — so `5%` would never be seen.
 * The lookahead also stops `5g` matching inside `5gauge`.
 */
const STRENGTH_RE = /(\d+(?:\.\d+)?)\s*(mg|mcg|ug|g|kg|ml|l|cc|iu|%)(?![a-z0-9])/i;

export interface ExpandedName {
  /**
   * True when a NAME_SYNONYMS entry was applied, i.e. a brand or abbreviation
   * was resolved to a different word ("Piriton" -> chlorpheniramine).
   *
   * Callers treat this differently from form normalisation, and should. Turning
   * `Tabs` into `tablet` is a notational equivalence — the document and the
   * catalog are saying the same thing two ways. Turning `Piriton` into
   * `chlorpheniramine` asserts that a brand and a generic are interchangeable,
   * which is a clinical judgement, not a spelling one. Matches that depended on
   * it belong in front of a human.
   */
  usedNameSynonym: boolean;
  /** Canonical dosage form, when one was recognised. */
  form: string | null;
  /** Strength exactly as written, normalised only in spacing: "500mg". */
  strength: string | null;
  /**
   * The product name with shorthand expanded and the form and strength removed,
   * so it can be compared against a catalog item's name.
   */
  base: string;
  /**
   * As `base`, but with NAME_SYNONYMS *not* applied — form and strength are
   * still stripped.
   *
   * This is what tells a real substitution from one that cancels out. If a
   * document says "Piriton" and the catalog also says "Piriton", both expand to
   * chlorpheniramine and the brand mapping did no work: the two agreed already.
   * Only when the verbatim bases differ did the synonym actually bridge a gap,
   * and only then is a clinical judgement involved.
   */
  baseVerbatim: string;
  /**
   * A single string for fuzzy matching: expanded base plus form. Never replaces
   * the original `raw_name`.
   */
  canonical: string;
}

const normalise = (text: string) =>
  text.toLowerCase().replace(/[^a-z0-9%/.\s]/g, ' ').replace(/\s+/g, ' ').trim();

/** Extract a strength without inferring one. Returns null when absent. */
export function parseStrength(raw: string): string | null {
  const match = raw.match(STRENGTH_RE);
  if (!match) return null;
  return `${match[1]}${match[2].toLowerCase()}`;
}

/**
 * Expand pharmaceutical shorthand in a document line.
 *
 * Order matters: two-word keys ("vit c") are tried before single tokens, or
 * "vit" would be consumed alone and "c" left dangling.
 */
export function expandName(raw: string): ExpandedName {
  const strength = parseStrength(raw);

  // Drop the strength before tokenising so "500mg" cannot be mistaken for part
  // of the product name.
  const withoutStrength = strength ? raw.replace(STRENGTH_RE, ' ') : raw;
  const tokens = normalise(withoutStrength).split(' ').filter(Boolean);

  let form: string | null = null;
  let usedNameSynonym = false;
  const baseTokens: string[] = [];
  const verbatimTokens: string[] = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const pair = i + 1 < tokens.length ? `${tokens[i]} ${tokens[i + 1]}` : null;

    if (pair && NAME_SYNONYMS[pair]) {
      baseTokens.push(NAME_SYNONYMS[pair]);
      verbatimTokens.push(pair);
      usedNameSynonym = true;
      i += 1;
      continue;
    }

    const token = tokens[i];

    // A form token is recorded once and kept out of both bases, so
    // "Tabs Piriton" and "Piriton tablets" converge.
    if (FORM_SYNONYMS[token]) {
      form ??= FORM_SYNONYMS[token];
      continue;
    }

    const expansion = NAME_SYNONYMS[token];
    if (expansion !== undefined) usedNameSynonym = true;
    baseTokens.push(expansion ?? token);
    verbatimTokens.push(token);
  }

  // Sorted, so word order does not distinguish "Tabs Piriton" from
  // "Piriton Tablets" — the form token is already gone from both.
  const base = baseTokens.join(' ').trim();
  const baseVerbatim = [...verbatimTokens].sort().join(' ').trim();
  const canonical = [base, form].filter(Boolean).join(' ').trim();

  return { usedNameSynonym, form, strength, base, baseVerbatim, canonical };
}

/**
 * Candidate strings to match a document line against a catalog entry.
 *
 * Both the verbatim text and the expansion are returned, because either can be
 * the better match: a catalog that also stores "Tabs PCM" should match on the
 * raw form, while one storing "Paracetamol tablets" matches on the expansion.
 * Callers score every variant and take the best.
 */
export function matchVariants(raw: string): string[] {
  const expanded = expandName(raw);
  const variants = new Set<string>();

  const trimmed = raw.trim();
  if (trimmed) variants.add(trimmed.toLowerCase());
  if (expanded.canonical) variants.add(expanded.canonical);
  if (expanded.base) variants.add(expanded.base);

  return [...variants];
}
