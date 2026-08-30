/**
 * Is this OCR output worth showing to anyone?
 *
 * Tesseract always returns *something*. On a page of handwriting it returns
 * confident-looking nonsense — `HO 0 &rSO 15 (efhragene '` — and the geometric
 * grid pipeline downstream will dutifully turn that into rows, headers and a
 * "22 line items detected" badge. The operator is then invited to map columns
 * over text that means nothing. That is worse than failing, because it looks
 * like it worked.
 *
 * ## Why confidence is the primary signal
 *
 * The tempting approach is to score the *strings*: real words have vowels,
 * moderate length, few symbols. It does not work, and it is worth being explicit
 * about why. `Neurgegic` and `Neurogesic` have identical shape. `Hwee`, `Weder`
 * and `efhragene` are all perfectly word-shaped. Any shape test that rejects
 * them also rejects `Ceftriazone` and `Piriton`, and a dictionary would reject
 * every legitimate drug name and abbreviation on these forms.
 *
 * Shape can only catch debris that is *obviously* not language — symbol runs,
 * mid-word capitals like `aC` and `rSO`. That is a useful secondary check but it
 * cannot carry the decision.
 *
 * What actually separates a real read from a hallucinated one is the
 * recogniser's own per-word confidence, which Tesseract reports and the worker
 * previously discarded. On handwriting it collapses; on printed text it does not.
 *
 * ## Why it must be measured per row
 *
 * Averaging confidence across a page is not enough, and a real SRIV voucher
 * showed why. The form itself is printed — "STORES RECEIPT AND ISSUE VOUCHER",
 * "Item Description", "Grand Total" — while every entry on it is handwritten.
 * The printed chrome reads at ~85% and is perfect English, so it dragged the
 * page mean to 54% and the word-shape ratio to 0.94. The page scored 0.66 and
 * sailed through, even though not one data row had been read.
 *
 * The distribution is bimodal, so the mean describes neither half. Rows are
 * therefore scored individually and the gate asks how many lines were *actually
 * read* — on that form, about a quarter of them.
 *
 * Consequence: this gate applies only to OCR. A PDF text layer has no confidence
 * because its glyphs are exact, and it needs no gate — `assessLegibility` returns
 * `applicable: false` for that case rather than guessing.
 */

import type { PositionedRun } from '@/lib/doc-extract/types';
import { groupRunsIntoBands } from '@/lib/doc-extract/layout';

/** Below this, refuse to present the text as line items. */
export const LEGIBILITY_THRESHOLD = 0.5;

/** Mean word confidence (0..100) below which Tesseract itself is unsure. */
const WEAK_CONFIDENCE = 60;

/**
 * Per-row confidence at or above which a line counts as actually read.
 *
 * Printed text lands around 80-95; handwriting around 25-55. The gap is wide,
 * so the exact cut matters little — what matters is judging rows individually.
 */
const LEGIBLE_ROW_CONFIDENCE = 65;

/** Tokens shorter than this are too ambiguous to score either way. */
const MIN_SCORED_TOKEN = 3;

export interface LegibilityReport {
  /**
   * False when there is no confidence data to judge by — a PDF text layer.
   * Callers must not gate on `isIllegible` in that case; the text is exact.
   */
  applicable: boolean;
  /** 0..1. Compare against LEGIBILITY_THRESHOLD. */
  score: number;
  /** True when the text should not be presented as structured rows. */
  isIllegible: boolean;
  /** Mean per-word recogniser confidence, 0..100, or null when unavailable. */
  meanConfidence: number | null;
  /** Share of scoreable tokens whose shape looks like language, 0..1. */
  wordlikeRatio: number;
  /**
   * Share of text lines the recogniser actually read, 0..1.
   *
   * The primary signal, and the one that page-level averages destroy. See
   * assessLegibility.
   */
  legibleRowRatio: number;
  /** Human-readable reasons, most significant first. Safe to show in the UI. */
  reasons: string[];
}

/** Strip surrounding punctuation: `(efhragene` -> `efhragene`, `1)` -> `1`. */
function core(token: string): string {
  return token.replace(/^[^A-Za-z0-9]+/, '').replace(/[^A-Za-z0-9]+$/, '');
}

/**
 * Does this token have the shape of language?
 *
 * Only catches obvious debris — see the note at the top of the file. Anything
 * word-shaped passes, including misrecognised drug names.
 */
function isWordlike(token: string): boolean {
  const letters = (token.match(/[A-Za-z]/g) ?? []).length;
  if (letters === 0) return false;

  // Interior symbols are fine in small doses (`R/Lactate`, `N/Saline`).
  const symbols = (token.match(/[^A-Za-z0-9]/g) ?? []).length;
  if (symbols / token.length > 0.34) return false;

  // A capital following a lower-case letter is near-diagnostic of OCR debris:
  // `aC`, `rSO`, `lrG`. Real names capitalise at the start or after a separator,
  // so `R/Lactate` and `Vit C` survive.
  if (/[a-z][A-Z]/.test(token)) return false;

  // Digits interleaved with letters more than once: `a1b2c3` is debris, while a
  // single group is a normal strength (`500mg`, `5cc`).
  const inner = token.replace(/^\d+|\d+$/g, '');
  if (/\d/.test(inner) && /[A-Za-z]/.test(inner) && (inner.match(/\d+/g) ?? []).length > 1) {
    return false;
  }

  // Short all-caps is an acronym: ORS, IVF, NS, PCM.
  if (token === token.toUpperCase() && letters <= 5) return true;

  // Otherwise expect a vowel. Catches `lrg`, `tm`, `frgh`.
  return /[AEIOUaeiou]/.test(token);
}

/**
 * Score recognised text for whether it is worth presenting.
 *
 * Pass the word boxes from `ocrImageRuns`. Without confidence data the result is
 * marked `applicable: false` — see the note at the top of the file.
 */
export function assessLegibility(text: string, runs?: PositionedRun[]): LegibilityReport {
  const reasons: string[] = [];

  // Quantities are not evidence of legibility either way, so pure numbers are
  // excluded from the denominator. A requisition is largely numbers, and
  // counting them as failures would condemn every clean read.
  const scoreable = text
    .split(/\s+/)
    .map(core)
    .filter((t) => t.length >= MIN_SCORED_TOKEN && /[A-Za-z]/.test(t));

  const confidences = (runs ?? [])
    .map((r) => r.confidence)
    .filter((c): c is number => typeof c === 'number');
  const meanConfidence =
    confidences.length > 0
      ? confidences.reduce((sum, c) => sum + c, 0) / confidences.length
      : null;

  if (text.trim() === '') {
    return {
      applicable: true,
      score: 0,
      isIllegible: true,
      meanConfidence,
      wordlikeRatio: 0,
      legibleRowRatio: 0,
      reasons: ['No text could be read from the page.'],
    };
  }

  const wordlikeRatio = scoreable.length > 0
    ? scoreable.filter(isWordlike).length / scoreable.length
    : 0;

  // No confidence data means a PDF text layer: exact glyphs, nothing to gate.
  if (meanConfidence === null) {
    return {
      applicable: false,
      score: 1,
      isIllegible: false,
      meanConfidence: null,
      wordlikeRatio,
      legibleRowRatio: 1,
      reasons: [],
    };
  }

  const legibleRowRatio = measureLegibleRows(runs ?? []);

  // Row coverage leads, because it is the only one of the three that survives a
  // part-printed, part-handwritten page. The page mean and the word shape are
  // kept as secondary checks for the cases where rows are few or uniform.
  const score = legibleRowRatio * 0.6 + (meanConfidence / 100) * 0.25 + wordlikeRatio * 0.15;

  if (legibleRowRatio < 0.6) {
    reasons.push(
      `Only ${Math.round(legibleRowRatio * 100)}% of the lines on this page could be read — ` +
        `the rest are most likely handwritten.`,
    );
  }
  if (meanConfidence < WEAK_CONFIDENCE) {
    reasons.push(`The text recogniser reported low confidence (${Math.round(meanConfidence)}%).`);
  }
  if (wordlikeRatio < 0.6 && scoreable.length >= 4) {
    reasons.push(
      `Only ${Math.round(wordlikeRatio * 100)}% of the recognised words look like language.`,
    );
  }
  if (scoreable.length < 4) {
    reasons.push('Almost no words were recognised.');
  }

  return {
    applicable: true,
    score,
    isIllegible: score < LEGIBILITY_THRESHOLD,
    meanConfidence,
    wordlikeRatio,
    legibleRowRatio,
    reasons,
  };
}

/**
 * Share of visual lines the recogniser actually read.
 *
 * Groups words into rows geometrically — the same banding the grid pipeline
 * uses — and asks of each row whether its own mean confidence cleared the bar.
 * A printed form full of handwritten entries produces a high ratio of unread
 * rows even when its page average looks survivable.
 *
 * Single-word rows are ignored: page numbers, stray marks and form ticks are
 * noisy in both directions and there are enough real rows to judge by.
 */
function measureLegibleRows(runs: PositionedRun[]): number {
  const scored = runs.filter((r) => typeof r.confidence === 'number');
  if (scored.length === 0) return 0;

  const rows = groupRunsIntoBands(scored).filter((band) => band.runs.length > 1);
  if (rows.length === 0) return 0;

  const legible = rows.filter((band) => {
    const total = band.runs.reduce((sum, run) => sum + (run.confidence ?? 0), 0);
    return total / band.runs.length >= LEGIBLE_ROW_CONFIDENCE;
  }).length;

  return legible / rows.length;
}

/**
 * Should this read be withheld from the operator?
 *
 * Legibility alone is the wrong test, because the text is not the deliverable —
 * a matched catalog item is. The product catalog is the ground truth for what a
 * line means, and fuzzy retrieval against it is remarkably tolerant of a bad
 * read: `aC 28 Cream Neurgegic` still retrieves "Neurogesic Cream", because the
 * catalog supplies the knowledge the recogniser lacked.
 *
 * So a page that scores badly on text quality but nonetheless resolves most of
 * its rows to catalog items is *usable*, and blocking it would throw away work
 * the matcher already did. Only withhold a page when the text is unreadable AND
 * the catalog could not rescue it.
 *
 * `catalogMatchRatio` is the share of reconstructed rows that matched a catalog
 * item confidently, or null when no catalog was available to try.
 */
export function shouldWithhold(
  report: LegibilityReport,
  catalogMatchRatio: number | null,
): boolean {
  if (!report.applicable) return false;
  if (!report.isIllegible) return false;

  // No catalog to check against — the text is all the evidence there is.
  if (catalogMatchRatio === null) return true;

  // Enough rows found a home that the page is worth reviewing rather than
  // discarding. Deliberately lenient: an operator reviewing six recovered rows
  // is better served than one told to retype the page.
  return catalogMatchRatio < 0.34;
}

/**
 * Operator-facing explanation for an illegible page.
 *
 * Phrased as "we could not read it", never "your photo is bad". For handwriting
 * the limitation is the recogniser, not the picture: Tesseract has no
 * handwriting model at all, so a sharper photo of the same note changes nothing
 * and telling someone to retake it wastes their time.
 */
export function illegibleMessage(report: LegibilityReport, isPhoto: boolean): string {
  const detail = report.reasons.length > 0 ? ` ${report.reasons[0]}` : '';

  if (isPhoto) {
    return (
      `The text on this image could not be read reliably.${detail} ` +
      `Handwriting in particular cannot be read by the built-in text recogniser. ` +
      `Use AI extraction if it is enabled for this workspace, or enter the items manually.`
    );
  }

  return (
    `The text in this document could not be read reliably.${detail} ` +
    `If it is a scan, try a version with a text layer, use AI extraction, or enter the items manually.`
  );
}
