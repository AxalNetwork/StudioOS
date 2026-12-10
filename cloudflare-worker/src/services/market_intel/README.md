# services/market_intel — market-intelligence ingestion

Pulls from external sources, extracts structured signals, scores and caches
them. Served by `cloudflare-worker/src/routes/market_intel.ts` (authenticated, tier-gated) and
`cloudflare-worker/src/routes/market_intel_public.ts`.

D670 retired the `/market-intel` page and its weekly and monthly sector digest
(its module is deleted). Research and the Spinout Lab's market page still read
what this folder gathers, so ingestion, the reducer and the index recompute
keep running on their crons.

| File | What it does |
| --- | --- |
| `liveRows.ts` | Which rows and indexes are real (D538). Every read of `market_intel_rows` goes through `liveRowSql()`, every read of `market_intel_indexes` through `liveIndexSql()`. A row's retrieval time (`retrievedAtSql()`) and the count of distinct observations (`distinctObservationsSql()`, D7707). |
| `registry.ts` | Which sources are enabled. |
| `aggregator.ts` | Runs the sources and collects results, and records each run of a live source in `market_intel_source_runs` (D7707). |
| `reducer.ts` | Folds raw results into signals. |
| `scoring.ts` | Ranks them. |
| `cache.ts` | Caching layer. |
| `quota.ts` | Per-caller budgets. |
| `schema.ts`, `extractor_schema.ts` | The stored shapes. |
| `sources/` | Where signals come from — see its README. |
| `extractors/` | What is pulled out of a source — see its README. |

## The rule

**Every signal carries its provenance.** A claim on screen traces to the source
that produced it, and a signal with no source does not render. An inference
drawn from signals is labelled as inferred, separately from the evidence — the
distinction is the product, and collapsing it turns intelligence into assertion.

**No stub row is read (D538).** Every connector ships a synthetic `fetchStub`
for development; a stub row cites `https://axal.vc/market-intel/sources/<key>`
instead of a provider. A read of `market_intel_rows` filters with
`liveRowSql()`, a read of `market_intel_indexes` with `liveIndexSql()`
(indexes computed from live rows carry `basis = 'live'`, migration 379), and
`market_intel_live_rows_d538.test.ts` fails on any query in the Worker that
reads either table without it. A sector or dimension with no live data is
`null` with the reason, never a neutral 50.

**No stub row is stored in production (D538).** A source that is off, out of
quota or failing stores nothing, and the run logs why (`flag_off`,
`no_live_client`, `quota_exhausted`, `no_live_rows`, `fetch_failed`). The
stub runs only where `MI_STUB_ROWS = "on"`: put that in `.dev.vars` for local
data. A draft connector whose `fetchLive` still answers with stub rows stores
nothing either, because outside development only rows passing `isLiveRow` are
kept. Flipping a source live is `MI_FLAG_<KEY> = "live"` in BOTH var tables of
`wrangler.toml`; `market_intel_live_sources_d538.test.ts` fails on a flag in
one table only, or on a flagged source that reads a key or answers with stubs.

**A row says what it measures, and a run leaves a record (D7707).** A row
carries the period it measures, the provider's last-updated date and when it
was fetched, and whether it is a per-sector signal or macro context with its
coverage area; see `sources/README.md`. A row written before D7707 has none of
these recorded, and its retrieval time is its `ts`. Each run of a source
flagged live writes one `market_intel_source_runs` row (outcome, reason, rows
seen, inserted and confirmed unchanged, and an error class from a fixed list,
never provider text or a URL); a source that is off writes none. HQ reads them
at `GET /api/admin/market-intel/health`.

**An observation is stored once, and a source is fetched when due (D7711).**
`persistRows` keeps one current row per observation (`observation_key`): the
same figure fetched again adds no row and moves only that row's
`retrieved_at`; a revised figure marks the held row `superseded_at` and is
stored with `supersedes_row_id`; a reading older than the held one is not
stored. A provider response is written in one batch, all or nothing. A source
flagged live is fetched only when it has no good run in its current UTC hour,
day or week, and the health route says when each is next due. Rows written
before D7711 are left as they are.
