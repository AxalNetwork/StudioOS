# S24 / C3 task ledger, 2026-12-14

Main `5f02a5ad7f4b`. Live PR heads, unchanged: #10297 `67986f695a94`, #10286 `2723fc1f6de2`, #10295 `2a90d21498c3`.
New local heads: #10264 `f0783e8d8d71`, #10279 `40a372e14db0`, #10265 `eb99773446ff` (see RESTORE.md).

Statuses: `verified` means it was already on the PR head and re-checked here. `implemented locally` means new
work, committed and in the bundle, but not pushed to the PR because #10006 is open.

| # | Issue | Status | Commit | Evidence | Remaining action |
|---|---|---|---|---|---|
| 1 | #10264 | verified | 67986f69 | The scheduled and manual scheduled-canary reads take `magic-link-evidence-read-<run id>`. The test evaluates the group per trigger, and the D1 read runs `SELECT` only. | Owner lands (T2) |
| 2 | #10264 | implemented locally | f0783e8d | New test: every declared event, every `probe` option and one undeclared option. Every run that sends is in the mailbox group. Mutation R5 is caught only by this test. | Push after #10006; owner lands |
| 3 | #10264 | implemented locally | f0783e8d | The age is now measured from the original `created_at` for every attempt; it was `run_started_at` on re-runs. The 30-min boundary is inclusive. A time in the future past the 2-min skew is UNREADABLE. R1–R3 and R7 caught. | Push after #10006 |
| 4 | #10264 | verified | 67986f69 | STALE gives a warning and exit 1; UNREADABLE gives an error and exit 1. No age verdict at all also exits 1. The report script runs under bash in the test. | — |
| 5 | #10264 | verified | 67986f69 | Fixtures: runs delayed 3 h, 2 h and 25 min, of which only the last sends. Stale-mailbox isolation (`isFreshMessage`). | — |
| 6 | #10264 | verified | 67986f69 | A duplicate read gives the same verdict and leaves D1 byte-identical. A read delayed into the next slot exits 2 and certifies nothing. | — |
| 7 | #10264 | verified | 67986f69 | `inGroup` and `scheduledOutsideGroup` in opsScheduleHealth; the expression reader is a sticky tokenizer (CodeQL 7750 fixed). Limitation: a manual scheduled-canary run cannot be told apart in a run listing. | Optional later: `run-name` |
| 8 | #10279 | implemented locally | 40a372e1 | Comments are dropped by a scanner that keeps string, template and regex literals. The old regex missed real imports in 7 repository files. Literal backtick imports are read; `${}` is not followed. | Push after #10006 |
| 9 | #10279 | implemented locally | 40a372e1 | A test run through a counted runner is found without `--test`. The runner and its reporter are required, and a missing test or runner is named. | Push after #10006 |
| 10 | #10279 | implemented locally | 2723fc1f + 40a372e1 | Ordered `!` patterns are honoured (fixture). `paths-ignore` and `[ ] +` fail loudly. | — |
| 11 | #10279 | verified | 2723fc1f | SHARED is pinned to the owner's 4 entry points, each with its reason. | — |
| 12 | #10279 | verified | 2723fc1f | The guard passes on the head and on a test-merge with main. On main's workflows it fails with 43 named gaps, lightbox_d685 among them; no count is pinned. | — |
| 13 | #10279 | implemented locally | 40a372e1 | `build-worker-contracts.yml` paths add `run-counted-tests.mjs` and `test-count-reporter.mjs`. A merge with #10282 is clean, the guard passes, and removing either path fails it. | S08 merges second, or vice versa |
| 14 | #10279 | implemented locally | 40a372e1 | Real-workflow removal test. Advisory test: `pull_request` only, and no job in REQUIRED (7 checks unchanged). 20 mutations: 18 caught, 1 equivalent, 1 live only after #10282 (caught there). | Push after #10006 |
| 15 | #10265 | verified | ca38b40c | The order is #10286, then #10295 (fast-forward, clean merge). Provenance passes with #10279 linked, as CI ran it. No remote branch refreshed. | Owner: integration order in RESTORE.md |
| 16 | #10265 | verified | ced72f00 | All direct static and dynamic imports of `routes/billing*.ts` are listed; SHARED applies. The new reader changes no billing input. | — |
| 17 | #10265 | implemented locally | eb997734 | `sql/**`, migrationPlan and `_ts-loader.mjs` were already listed. Now `_ts-loader-hook.mjs` and `_schema_budget.mjs` are too, derived from the loader's direct reads. | Push after #10006 |
| 18 | #10265 | implemented locally | eb997734 | Fixtures: a new `await import`, a dropped dynamic import, a narrowed SQL glob, a later `!` on the D1 builder, and a new loader hook. Mutations: 8 run, 8 caught. | Push after #10006 |
| 19 | #10265 | verified | eb997734 tree | `RUN_BILLING_WEBHOOK_TEST=1` under wrangler 4.166.0 and a local D1: 2 tests, 2 pass, exit 0, about 105 s. The earlier workerd date blocker did not recur. | — |
| 20 | #10265 | verified | int tree | Billing, the five sibling guards and #10282 together: 49/49. workflow-inventory and coverage-matrix `--check` exit 0. The duplicate-event assertions are unchanged. Root `npm run build` exit 0, then the full `npm run test:drift` exit 0 on the combined tree `6be62e95` (all 4 PRs + main `5f02a5ad`): 49,281 tests, 0 fail, 0 cancelled, 58 skipped and 30 todo (all pre-existing) | — |
