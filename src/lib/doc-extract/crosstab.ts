/**
 * Crosstab ("bulk plan" / matrix) layout detection and unpivoting.
 *
 * The rest of this module assumes LONG format: one row is one record, and a
 * column mapping says which field each column holds. A large family of real
 * planning documents is WIDE instead:
 *
 *        │ Depo-Provera 150mg    │ C-IUCD        │ Microgynon    │   <- names
 *        │ Vail                  │ Pcs           │ Cycle         │   <- units
 *   Site │ Quantity   │ Supplied │ Qty │ Suppl.  │ Qty │ Suppl.  │   <- repeats
 *   ─────┼────────────┼──────────┼─────┼─────────┼─────┼─────────┤
 *   HP A │ 400        │          │ 100 │         │  71 │         │
 *   HP B │ 500        │          │ 300 │         │  71 │         │
 *
 * The record identity runs down the FIRST column and the series identity runs
 * ACROSS the header, so the thing a long-format parser most needs — the series
 * name — is not in any cell. Feeding such a grid to `autoDetectMapping` does not
 * fail; it silently binds the entity column to a value field and imports one
 * arbitrary series. Detecting the shape is therefore a correctness requirement,
 * not a convenience.
 *
 * This file stays domain-free, like the rest of doc-extract: it speaks of
 * "entity" (the row axis) and "series" (the column axis). The requisition layer
 * names them facility and product.
 *
 * Two header shapes are handled:
 *
 *   Type A  one header row, series names directly above numeric columns.
 *   Type B  a multi-row header where each series spans several sub-columns and a
 *           repeated label row ("Quantity"/"Supplied") sits at the bottom.
 */

/** How wide a window to search for the header block. */
const MAX_HEADER_SCAN_ROWS = 12;

/** Below this many numeric columns the grid is not worth treating as a matrix. */
const MIN_SERIES_COLUMNS = 3;

/** A label repeated at least this many times across one row implies sub-columns. */
const MIN_LABEL_REPEATS = 3;

/**
 * Row-axis labels that are aggregates rather than records.
 *
 * The bottom line of a plan sheet ("8400 | 0 | 2100 | ...") is not a facility.
 * The deterministic long-format path has no equivalent guard — only the AI
 * prompt mentions totals — so a totals row currently becomes a line item.
 */
const AGGREGATE_TOKENS = new Set([
  'total', 'totals', 'grandtotal', 'granttotal', 'subtotal', 'sum', 'sumtotal',
  'alltotal', 'overalltotal', 'aggregate',
]);

export interface CrosstabSeries {
  /** Column index holding this series' numeric value. */
  column: number;
  /** Composed series name from the upper header rows, e.g. "Depo-Provera 150mg Inj". */
  label: string;
  /** Bottom-most label row when there are two or more: a unit/pack hint ("Vail", "Cycle"). */
  unitHint?: string;
}

export interface CrosstabDetection {
  /** Header rows whose text names the series, top to bottom. */
  labelRows: number[];
  /** Row of repeated sub-column labels, or -1 for a Type A single-row header. */
  repeatRow: number;
  /** First row of actual data. */
  firstDataRow: number;
  /** Column holding the row-axis identity. */
  entityColumn: number;
  /** Header text over `entityColumn`, e.g. "SiteName". */
  entityLabel: string;
  /** Descriptive non-numeric columns kept for disambiguation, e.g. "LGA". */
  contextColumns: { column: number; label: string }[];
  series: CrosstabSeries[];
  /** 0..1. Deliberately conservative: this gates an automatic UI switch. */
  confidence: number;
  /** Why the grid was read as a crosstab. Shown to the user. */
  signals: string[];
}

export interface CrosstabCell {
  /** Row-axis identity as printed, e.g. "Health Post Gajida". */
  entityName: string;
  /** Values of the context columns for this row, in `contextColumns` order. */
  contextValues: string[];
  /** Series identity as composed from the header. */
  seriesLabel: string;
  unitHint?: string;
  /** Value cell verbatim. Parsing is the domain layer's job (locale traps). */
  valueRaw: string;
  /** Index into the original `cells`, for provenance display. */
  rowIndex: number;
  column: number;
}

const normalise = (s: string) => (s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Is this cell a number?
 *
 * Tolerant of thousands separators, currency symbols and stray spaces, because
 * the question here is "does this column hold quantities" rather than "what is
 * the exact value" — the domain layer re-parses properly with locale awareness.
 *
 * The letter test is not cosmetic. Stripping non-digits first and asking whether
 * the remainder parses makes "Paracetamol 500mg" and the product code "PAR500"
 * both read as numbers, which in turn makes the item-name column look like a
 * value column and flips an ordinary long-format sheet into a false crosstab.
 */
function isNumericCell(raw: string): boolean {
  const text = (raw ?? '').trim();
  if (!text) return false;
  if (/[a-z]/i.test(text)) return false;
  const cleaned = text.replace(/[^\d.,-]/g, '');
  if (!cleaned || !/\d/.test(cleaned)) return false;
  return !Number.isNaN(Number(cleaned.replace(/,/g, '')));
}

function isBlank(raw: string): boolean {
  return !(raw ?? '').trim();
}

/** True when the row-axis label is an aggregate rather than a record. */
export function isAggregateLabel(raw: string): boolean {
  const key = normalise(raw);
  if (!key) return false;
  if (AGGREGATE_TOKENS.has(key)) return true;
  // "Grand Total:" / "Total for Tofa" — leading token is enough.
  return [...AGGREGATE_TOKENS].some((token) => key.startsWith(token));
}

/**
 * Find the first data row.
 *
 * A data row in a matrix is dense with numbers. Requiring several numeric cells
 * (not just one) keeps a unit row like "Vail | 3 | Pcs | Cycle | Amp | 0" — which
 * does contain digits — on the header side of the boundary.
 *
 * Two conditions, and both are needed. The row itself must be dense, which is
 * what actually locates the boundary; and the rest of the grid from there must be
 * mostly dense, which rejects a stray numeric row inside the header block. A
 * tail-only test would return 0 on any sheet with more data rows than header
 * rows, since the whole grid is "mostly dense" by then.
 *
 * The scan starts at 1: a matrix whose first row is already data has no header
 * to name its series with, so there would be nothing to unpivot against.
 */
function findFirstDataRow(cells: string[][]): number {
  const limit = Math.min(MAX_HEADER_SCAN_ROWS, cells.length);
  const isDense = (row: string[]) => row.filter(isNumericCell).length >= MIN_SERIES_COLUMNS;

  for (let start = 1; start < limit; start++) {
    if (!isDense(cells[start] ?? [])) continue;
    const tail = cells.slice(start);
    if (tail.filter(isDense).length / tail.length >= 0.6) return start;
  }
  return -1;
}

/** Fraction of a column's cells in [from, to) that are numeric, ignoring blanks. */
function numericDensity(cells: string[][], column: number, from: number): number {
  let filled = 0;
  let numeric = 0;
  for (let r = from; r < cells.length; r++) {
    const value = cells[r]?.[column] ?? '';
    if (isBlank(value)) continue;
    filled += 1;
    if (isNumericCell(value)) numeric += 1;
  }
  return filled === 0 ? 0 : numeric / filled;
}

/** Fraction of a column's cells in [from, to) that read as prose, and their mean length. */
function textProfile(
  cells: string[][],
  column: number,
  from: number,
): { density: number; meanLength: number; filled: number } {
  let filled = 0;
  let textual = 0;
  let totalLength = 0;
  for (let r = from; r < cells.length; r++) {
    const value = (cells[r]?.[column] ?? '').trim();
    if (!value) continue;
    filled += 1;
    if (!isNumericCell(value)) {
      textual += 1;
      totalLength += value.length;
    }
  }
  return {
    density: filled === 0 ? 0 : textual / filled,
    meanLength: textual === 0 ? 0 : totalLength / textual,
    filled,
  };
}

/**
 * Locate the repeated sub-column label row within the header block.
 *
 * Returns -1 for a Type A header. The signal is a label appearing at least
 * MIN_LABEL_REPEATS times in one row — "Quantity" nine times across a row is not
 * something a long-format sheet does.
 */
function findRepeatRow(cells: string[][], firstDataRow: number): number {
  let bestRow = -1;
  let bestRepeats = 0;

  for (let r = 0; r < firstDataRow; r++) {
    const counts = new Map<string, number>();
    for (const cell of cells[r] ?? []) {
      const key = normalise(cell);
      if (!key) continue;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const repeats = counts.size === 0 ? 0 : Math.max(...counts.values());
    if (repeats >= MIN_LABEL_REPEATS && repeats > bestRepeats) {
      bestRepeats = repeats;
      bestRow = r;
    }
  }
  return bestRow;
}

/**
 * Compose a series label for `column` from the label rows.
 *
 * Merged header cells arrive with the text in the leftmost column of the merge
 * and blanks in the rest (exceljs reports merge slaves as null), so a blank is
 * filled from the nearest non-blank at or to the left of the column. The search
 * is bounded by `leftBound` — the previous series column — so one series' name
 * can never leak onto the next when a header cell is genuinely empty.
 */
function composeLabel(
  cells: string[][],
  labelRows: number[],
  column: number,
  leftBound: number,
): { label: string; unitHint?: string } {
  const parts: string[] = [];

  for (const row of labelRows) {
    let value = '';
    for (let c = column; c > leftBound; c--) {
      const candidate = (cells[row]?.[c] ?? '').trim();
      if (candidate) {
        value = candidate;
        break;
      }
    }
    parts.push(value);
  }

  const filled = parts.filter(Boolean);
  if (filled.length === 0) return { label: '' };

  // With two or more populated label rows the lowest is a unit/pack descriptor
  // ("Vail", "Pcs", "Cycle", "Amp"), not part of the product identity. Keeping
  // it out of the label matters: the catalog matcher treats those as noise
  // tokens anyway, and a bare "3" or "0" in that row would pollute the name.
  if (filled.length >= 2) {
    const hint = filled[filled.length - 1];
    return {
      label: tidyLabel(filled.slice(0, -1).join(' ')),
      // Unit rows on real sheets carry stray pack counts ("3") and outright
      // noise ("0"). A number is never a unit of measure.
      unitHint: isNumericCell(hint) ? undefined : hint,
    };
  }
  return { label: tidyLabel(filled[0]) };
}

/**
 * Trim the punctuation a stacked header leaves behind.
 *
 * "Depo-Provera 150mg Inj + / Vail" splits across two rows as
 * "Depo-Provera 150mg Inj +" and "Vail", so the name keeps a dangling "+".
 * Cosmetic only — `normalizeName` in the matcher strips it either way.
 */
function tidyLabel(raw: string): string {
  return raw.replace(/\s+/g, ' ').replace(/[\s+\-/,;:]+$/, '').trim();
}

/**
 * Header text for a non-series column.
 *
 * Unlike a series column, whose identity is composed top-down across stacked
 * rows, an entity or context column is named by the header row CLOSEST to the
 * data — "SiteName" in the sub-header row, not the "Facility Profile" banner
 * merged across the top of the block.
 */
function bottomMostLabel(cells: string[][], headerRows: number[], column: number): string {
  for (const row of [...headerRows].sort((a, b) => b - a)) {
    const value = (cells[row]?.[column] ?? '').trim();
    if (value) return tidyLabel(value);
  }
  return '';
}

export interface DetectCrosstabOptions {
  /**
   * The domain layer's known header vocabulary, normalised to lowercase
   * alphanumerics (`ALL_HEADER_SYNONYMS` from requisition-import/mapping).
   *
   * This is the decisive signal, and the reason it has to be injected rather
   * than inferred. Structurally, these two are identical — a text column
   * followed by three numeric columns:
   *
   *   Item Description │ Unit │ Qty Requested │ Stock on Hand │ Unit Price
   *   Facility         │ LGA  │ Paracetamol   │ Amoxicillin   │ ORS Sachet
   *
   * What separates them is that the first sheet's value columns are named after
   * FIELDS the mapper already understands, while a crosstab's are named after
   * ENTITIES it does not. Passing the vocabulary follows the same injection
   * pattern as `detectHeaderRow(cells, synonyms)`; doc-extract stays domain-free.
   */
  knownFieldLabels?: ReadonlySet<string>;
}

/**
 * Decide whether `cells` is a crosstab, and if so how to read it.
 *
 * Returns null when the grid is better handled by the long-format path. The bar
 * is deliberately high — a false positive rewrites how the whole document is
 * interpreted — so the caller can also offer this as a manual override.
 */
export function detectCrosstab(
  cells: string[][],
  options: DetectCrosstabOptions = {},
): CrosstabDetection | null {
  if (cells.length < 3) return null;

  const firstDataRow = findFirstDataRow(cells);
  // A grid whose very first row is already data has no header to name series
  // with, so there is nothing to unpivot against.
  if (firstDataRow < 1) return null;

  const width = cells.reduce((max, row) => Math.max(max, row.length), 0);
  if (width < MIN_SERIES_COLUMNS + 1) return null;

  // --- entity column: the leftmost predominantly-prose column ---------------
  let entityColumn = -1;
  for (let c = 0; c < width; c++) {
    const { density, meanLength, filled } = textProfile(cells, c, firstDataRow);
    if (filled === 0) continue;
    if (density >= 0.6 && meanLength >= 4) {
      entityColumn = c;
      break;
    }
  }
  if (entityColumn === -1) return null;

  // --- series columns: numeric columns to the right of the entity -----------
  const numericColumns: number[] = [];
  for (let c = entityColumn + 1; c < width; c++) {
    const { filled } = textProfile(cells, c, firstDataRow);
    const density = numericDensity(cells, c, firstDataRow);
    // A wholly blank column is a tick/confirmation sub-column; it carries no
    // value and must not become a series.
    if (filled === 0) continue;
    if (density >= 0.7) numericColumns.push(c);
  }
  if (numericColumns.length < MIN_SERIES_COLUMNS) return null;

  const repeatRow = findRepeatRow(cells, firstDataRow);
  const labelRows: number[] = [];
  for (let r = 0; r < firstDataRow; r++) {
    if (r === repeatRow) continue;
    // A row with no text at all cannot name anything.
    if ((cells[r] ?? []).some((cell) => !isBlank(cell))) labelRows.push(r);
  }
  if (labelRows.length === 0) return null;

  // --- context columns: prose columns between the entity and the values -----
  const firstSeriesColumn = numericColumns[0];
  const contextColumns: { column: number; label: string }[] = [];
  for (let c = entityColumn + 1; c < firstSeriesColumn; c++) {
    const { density, filled } = textProfile(cells, c, firstDataRow);
    if (filled > 0 && density >= 0.6) {
      const headerRows = [...labelRows, repeatRow].filter((r) => r >= 0);
      contextColumns.push({
        column: c,
        label: bottomMostLabel(cells, headerRows, c) || `Column ${c + 1}`,
      });
    }
  }

  // --- compose series labels ------------------------------------------------
  const series: CrosstabSeries[] = [];
  let leftBound = entityColumn;
  for (const column of numericColumns) {
    const { label, unitHint } = composeLabel(cells, labelRows, column, leftBound);
    series.push({ column, label, unitHint });
    leftBound = column;
  }

  // A series with no name is unusable: it cannot be matched to a catalog item
  // and the user has nothing to correct it against.
  const named = series.filter((s) => s.label.trim().length > 1);
  if (named.length < MIN_SERIES_COLUMNS) return null;

  // --- the field-vocabulary test -------------------------------------------
  const known = options.knownFieldLabels;
  if (known && known.size > 0) {
    const knownCount = named.filter((s) => known.has(normalise(s.label))).length;
    // Value columns named after fields the mapper already understands mean this
    // is a long-format sheet with several quantity-ish columns, not a matrix.
    if (knownCount / named.length > 0.4) return null;
  } else if (repeatRow < 0 && labelRows.length < 2) {
    // With no vocabulary to test against, insist on structural evidence — a
    // repeated sub-column label row, or a stacked multi-row header. A single
    // header row over numeric columns is too weak to reinterpret on its own.
    return null;
  }

  // --- entity label + confidence -------------------------------------------
  const entityHeaderRows = [...labelRows, repeatRow].filter((r) => r >= 0);
  const entityLabel = bottomMostLabel(cells, entityHeaderRows, entityColumn);

  const signals: string[] = [];
  let confidence = 0.35;

  if (repeatRow >= 0) {
    confidence += 0.3;
    signals.push('a header row repeats the same label across many columns');
  }
  if (labelRows.length >= 2) {
    confidence += 0.15;
    signals.push(`${labelRows.length} stacked header rows name the columns`);
  }
  if (named.length >= 5) {
    confidence += 0.15;
    signals.push(`${named.length} value columns share one row identity`);
  } else {
    signals.push(`${named.length} value columns share one row identity`);
  }
  const entityProfile = textProfile(cells, entityColumn, firstDataRow);
  if (entityProfile.meanLength >= 12) {
    confidence += 0.1;
    signals.push('the first column holds long names rather than codes');
  }

  return {
    labelRows,
    repeatRow,
    firstDataRow,
    entityColumn,
    entityLabel: entityLabel || 'Row label',
    contextColumns,
    series: named,
    confidence: Math.min(1, confidence),
    signals,
  };
}

/**
 * Flatten a crosstab into one cell per (entity, series) pair with a value.
 *
 * Dropped, in every case because the pair is not a record:
 *   * blank value cells — nothing was allocated;
 *   * explicit zeros — the plan says "none for this site", which is not a line
 *     (and `requisition_items` carries CHECK (quantity > 0), so a zero would
 *     abort the whole insert server-side);
 *   * aggregate rows (the totals line) and rows with no entity name.
 */
export function unpivotCrosstab(
  cells: string[][],
  detection: CrosstabDetection,
): CrosstabCell[] {
  const out: CrosstabCell[] = [];

  for (let r = detection.firstDataRow; r < cells.length; r++) {
    const row = cells[r] ?? [];
    const entityName = (row[detection.entityColumn] ?? '').trim();
    if (!entityName || isAggregateLabel(entityName)) continue;

    const contextValues = detection.contextColumns.map((c) => (row[c.column] ?? '').trim());

    for (const s of detection.series) {
      const valueRaw = (row[s.column] ?? '').trim();
      if (!valueRaw) continue;
      // Explicit zero, in any of its written forms.
      if (isNumericCell(valueRaw) && Number(valueRaw.replace(/[^\d.-]/g, '')) === 0) continue;

      out.push({
        entityName,
        contextValues,
        seriesLabel: s.label,
        unitHint: s.unitHint,
        valueRaw,
        rowIndex: r,
        column: s.column,
      });
    }
  }

  return out;
}

/** Distinct entity names in document order. */
export function crosstabEntities(cells: CrosstabCell[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const cell of cells) {
    if (seen.has(cell.entityName)) continue;
    seen.add(cell.entityName);
    out.push(cell.entityName);
  }
  return out;
}

/**
 * Distinct series in document order.
 *
 * This is what makes a crosstab cheaper to review than long format: a 20×9 sheet
 * is 180 allocations but only 9 catalog lookups and 20 facility lookups. Match
 * once per distinct label, then apply the decision to every cell.
 */
export function crosstabSeries(cells: CrosstabCell[]): { label: string; unitHint?: string }[] {
  const seen = new Map<string, { label: string; unitHint?: string }>();
  for (const cell of cells) {
    if (seen.has(cell.seriesLabel)) continue;
    seen.set(cell.seriesLabel, { label: cell.seriesLabel, unitHint: cell.unitHint });
  }
  return [...seen.values()];
}
