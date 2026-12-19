# extraction_fidelity — the synthetic catalogue for the extraction-fidelity audit (D10450, #10450)

Twelve invented documents, and the facts each must yield, for measuring how faithfully the Worker's document
conversion (`env.AI.toMarkdown`, through `extractDeck` in `cloudflare-worker/src/services/deckExtract.ts`) turns a file
into text. No document is committed: `generate.mjs` builds every one byte for byte the same on each run, and
`manifest.json` records each one's class, size, SHA-256 and expected facts before any conversion.

| File | What it is |
| --- | --- |
| `generate.mjs` | The catalogue and its deterministic builder: PDFs through `pdf-lib` (no metadata, so no clock), DOCX and PPTX as stored zips with a fixed timestamp, the image-only page drawn with a 5x7 bitmap font. `--manifest` rewrites `manifest.json`; `--write <dir>` writes the files out to look at |
| `manifest.json` | Written by `generate.mjs --manifest`, never by hand: per document its class, MIME type, byte count, hash, the dimensions it is scored on and its expected facts (text, order, page, and for tables the row and column) |

Classes: tagged PDF and the same report untagged, image-only PDF, two-column layout, tables (a PDF and a DOCX, each
with a merged header), repeated headings across pages, names in five scripts, two documents either side of the
40,000-character limit, DOCX and PPTX.

## Rules

- Synthetic only: every company carries "Synthetic" in its name, figures are made up, and the people in
  `multiscript` are invented.
- Change a document in `generate.mjs`, then run `--manifest`; `extraction_fidelity_manifest_10450.test.ts` fails when
  the committed manifest and the generator disagree, when a hash does not match, when a class is unknown or when a
  scored dimension has no fact.
- Scoring lives in `scripts/run-extraction-fidelity.mjs`, which also sends the documents to the converter. Only an
  operator runs it.
