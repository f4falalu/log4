# OCR / vision-model bake-off

Answers one question with evidence: **which model reads our documents.**

Every published document-parsing benchmark (OmniDocBench, olmOCR-bench) is
printed text — layout, tables, formulas. None contains a Nigerian PHC
requisition written in ballpoint. A model that tops those tables can still
return nothing usable here, so we measure on our own pages.

## Run it

```bash
cp scripts/ocr-bench/models.example.json scripts/ocr-bench/models.json
# edit models.json, then:
export OPENAI_COMPATIBLE_API_KEY=...      # Together / OpenRouter / DeepInfra
export ANTHROPIC_API_KEY=...              # only for the Claude baseline

npx tsx scripts/ocr-bench/run.ts
npx tsx scripts/ocr-bench/run.ts --only qwen2.5-vl-72b --docs sriv-54687
```

## Add the page images

`expected.json` is committed. **The images are not** — these are real
health-facility documents with facility names and officer signatures on them.
Drop each photo in as `page.jpg` (or `.png` / `.webp`) beside its
`expected.json`; the folder is gitignored for images.

```
fixtures/
  sriv-54687/    expected.json  page.jpg   <- Kano SRIV, printed form + handwritten entries
  drf-hausawa/   expected.json  page.jpg   <- DRF note, fully handwritten, unruled
```

## What the columns mean

| Column | Meaning |
|---|---|
| `recall` | share of the page's line items the model found |
| `qty` | of those, share with the right quantity |
| `halluc` | share of returned rows matching nothing on the page |
| `offlist` | share of items written outside the main table that were found |
| `p50ms` | median latency per page |

**`qty` is the column that decides it.** A misread name reaches a human through
catalog matching and gets corrected. A misread quantity looks entirely plausible
and ships the wrong amount of medicine.

`offlist` exists because of an observed failure: on the DRF note, three items are
written up the right-hand margin, and a model claimed in its own commentary to
have segmented that column and then returned none of them. A model that reads
only the obvious table is not usable on these documents.

## Adding a document

1. `mkdir fixtures/<id>` and drop in `page.jpg`.
2. Write `expected.json` — `{ id, source, notes, items: [{ name, quantity, unit?, offList? }] }`.
3. Transcribe what the page **says**, not what it should say. Where a quantity is
   genuinely ambiguous ("40 or 50"), take the lower bound and say so in `notes`,
   matching what `src/lib/doc-extract/lines.ts` does.
4. Set `quantity: null` where a line has a dose but no order quantity. A model
   returning `500` for `Tabs Ciproxin 500mg` has made a dose-as-quantity error,
   and the scorer will show it as a wrong quantity rather than a miss.
