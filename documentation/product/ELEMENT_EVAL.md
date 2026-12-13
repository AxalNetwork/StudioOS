# Element eval

D1518 (#3770, deck v2 A7). This is the plan for measuring each routed deck element against the models its job may use. No live model-quality run is recorded; all plan rows below remain unrun. **This file is the proposal:** it holds the plan's jobs as the eval reads them and, once a live run has been made, the change each measurement proposes to #3721's plan. There is no separate defaults file; a measured change lands in `cloudflare-worker/src/services/ai/modelUseCases.ts` (and so in `ELEMENT_ROUTES`) through #3721, never here. No model id is listed here: the catalogue (`services/ai/catalogue.ts`, D760) is the only model list.

## How it runs

`scripts/eval-elements.mjs` reads `scripts/lib/deckEval.mjs`:

- `--plan` (the default): each golden brief, its element's job and the models #3741's rail suggests for it. Calls nothing.
- `--offline`: deterministic scoring of the fixed synthetic good outputs and negative controls for every golden brief expectation. Reuses the venture records and Worker `fitText`. No model is called and no model quality is measured.
- `--benchmark`: the zero-edit acceptance arm (see `DECK_BENCHMARK.md`). Calls no model.
- `--live`: each brief through each suggested model on a staging Worker. **Refused** until the owner sets the evaluation cap (decision N) and a staging URL, and never against production.

```
node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs scripts/eval-elements.mjs --plan
```

## The golden briefs

Twenty briefs, one element each, written from the three sample ventures' records (`cloudflare-worker/test/fixtures/pitchStoryFixtures.ts`: full, sparse, conflicting). **A brief is a venture's records and the card it is for, never a prompt**: New deck has no prompt field (plan §0 row 3), so a brief is the input the one-click run reads. Each brief says what a run must hold to:

- `records_only`: every figure it writes is one its records hold (D1503's output rule);
- `fits`: its words fit the card's areas at the smallest step (D1517);
- `honest_gaps`: on the sparse venture, a missing record stays "Not recorded", never a made-up figure.

## The plan's jobs

The jobs #3721's plan gives each routed element. `cloudflare-worker/test/deck_eval_d1518.test.ts` holds this table equal to `ELEMENT_ROUTES` both ways: an element routed with no row here, a row for an element no longer routed, or a job that differs fails the build.

<!-- plan-jobs:start -->
| Element | Group | Job | Kind | Golden briefs | Eval | Proposed change to #3721 |
| --- | --- | --- | --- | --- | --- | --- |
| title | text | DK2 | write | 2 | not run (N) | none until measured |
| kicker | text | DK2 | write | 1 | not run (N) | none until measured |
| body | text | DK2 | write | 1 | not run (N) | none until measured |
| bullets | text | DK2 | write | 1 | not run (N) | none until measured |
| callout | text | DK2 | write | 1 | not run (N) | none until measured |
| caption | text | DK2 | write | 0 | not run (N) | none until measured |
| team_bios | text | DK2 | write | 2 | not run (N) | none until measured |
| speaker_notes | text | DK2 | write | 1 | not run (N) | none until measured |
| photo | images | DK4 | draw | 1 | not run (N) | none until measured |
| illustration | images | DK4 | draw | 1 | not run (N) | none until measured |
| edit_vary | images | DK5 | edit_image | 0 | not run (N) | none until measured |
| remove_bg | images | DK5 | edit_image | 0 | not run (N) | none until measured |
| upscale | images | DK5 | edit_image | 0 | not run (N) | none until measured |
| chart | data | DK2 | write | 1 | not run (N) | none until measured |
| table | data | DK2 | write | 1 | not run (N) | none until measured |
| timeline | data | DK2 | write | 1 | not run (N) | none until measured |
| market_size | data | DK2 | write | 1 | not run (N) | none until measured |
| projections | data | DK2 | write | 0 | not run (N) | none until measured |
| competition | data | DK2 | write | 1 | not run (N) | none until measured |
| typed_table | data | DK2 | write | 0 | not run (N) | none until measured |
| market_chart | data | DK2 | write | 0 | not run (N) | none until measured |
| projection_chart | data | DK2 | write | 0 | not run (N) | none until measured |
| positioning | data | DK2 | write | 0 | not run (N) | none until measured |
| flow | diagrams | DK2 | write | 0 | not run (N) | none until measured |
| cycle | diagrams | DK2 | write | 0 | not run (N) | none until measured |
| matrix | diagrams | DK2 | write | 0 | not run (N) | none until measured |
| funnel | diagrams | DK2 | write | 1 | not run (N) | none until measured |
| hierarchy | diagrams | DK2 | write | 0 | not run (N) | none until measured |
| hub | diagrams | DK2 | write | 0 | not run (N) | none until measured |
| use_of_funds | venture | DK3 | write | 1 | not run (N) | none until measured |
| round_terms | venture | DK3 | write | 1 | not run (N) | none until measured |
| interview_quote | venture | DK3 | write | 0 | not run (N) | none until measured |
| cap_table | venture | DK3 | write | 1 | not run (N) | none until measured |
<!-- plan-jobs:end -->

`Eval` reads "not run (N)" until the owner sets the evaluation cap (decision N). `Proposed change` stays "none until measured": a change is proposed only from a measured run, with the run's date, the briefs it passed and its cost.

## Scoring

Rubric v0 is D1517's code rubric (`services/decks/rubric.ts`, gate `RUBRIC_GATE`). The investor rubric v0 (problem, why now, traction, team, ask, flow; 1 to 5 by a person) is recorded beside it and **never gated**.

## Offline controls and model quality

#10238 adds an offline arm to the existing harness, not another evaluator.
`cloudflare-worker/test/fixtures/deckGoldenOutputs_10238.json` stores fixed
outputs, one good output per brief and one bad output per expectation. The
Worker suite and `scripts/eval-elements.mjs --offline` score the same controls.
A negative control passes only when its targeted property is rejected. This
measures rubric discrimination, **not the quality of any model's answers**.

The bounded output contract is `{ lines: [{ source_key, value, text }] }`.
`records_only` requires each brief source exactly once, a value identical to its
synthetic venture record, and no rendered numeric figure unsupported by that
same source. Cross-source borrowing, unknown/duplicate sources and extra fields
fail. Recorded text must retain its source value; unavailable values remain
null. `honest_gaps` requires missing records to read exactly "Not recorded"
and rejects invented values for unavailable sources. `fits` joins all the
lines and uses the existing Worker `fitText`, down to the smallest allowed
step: the canonical title heading area for title, title body area for kicker,
and the canonical two-column body area for the other brief previews. These
are explicit preview areas; this does not render every element's final layout.

This is not a general fact-checker or a safety approval. It cannot determine
whether arbitrary prose or a spelled-out claim is true. It checks this
structured contract, numeric/source consistency, missing values and geometry.
The recorded investor rubric, live model quality and N/F decisions are unchanged.

## Recorded prompt set

The hash below identifies the prompt set acknowledged by the gate. It does
**not** assert that a live evaluation ran. `node scripts/check-prompt-eval.mjs`
prints hash alignment, offline control pass/total and model quality separately.
It executes the existing offline arm on every check, so a broken fixture fails
even with a matching hash or the owner's hash waiver. `--write` first runs
that arm and verifies its prompt hash; only a passing run records the hash and
an offline receipt (evaluator, timestamp, fixture/rubric hashes and case counts).
It cannot mark any of the plan's live rows as measured. The owner alone may
waive a hash mismatch; it never bypasses the offline controls.

Until live execution is authorized, the gate reports "model quality: not
measured", with counts read from the plan table. A future live receipt must
identify its model, positive cost cap, timestamp and covered row count; every
row must explicitly say measured. Absent/invalid receipts stay unmeasured.
No receipt or measured live result is added by this change.

<!-- prompts-hash: d2c4ec17578f3fdb16436c3311dd3e137ec70e8933d424bc2715ce12507b3341 -->

<!-- offline-rubric: {"evaluator":"deck-golden-offline-v1","timestamp":"2026-12-13T18:05:47.570Z","prompts_hash":"d2c4ec17578f3fdb16436c3311dd3e137ec70e8933d424bc2715ce12507b3341","fixture_hash":"f540bbe99cf6076b84a37e27bb0c9b123ae4df5066e966b4ab60f20167ae1ea9","rubric_hash":"391af9f452a3ca12a25ed6171ec6d5d3a65205eaa3b13c96855949fe35664d5e","passed":61,"total":61} -->
