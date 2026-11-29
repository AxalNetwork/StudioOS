# frontend/test — what the frontend guarantees

<!-- index: none -->

```
node --import ./frontend/test/_deck-loader.mjs --test 'frontend/test/*.test.mjs'
```
or, more usefully, `npm run test:drift`, which runs these plus the worker
tests, the schema guards, `tsc`, and the dark-mode check.

These are **not** browser tests. There is no DOM here. They read source files
and assert things about them — which sounds odd until you see what class of bug
it catches:

- a page calls `api.getAdvisorSlots()` and the real method is `listAdvisorSlots`
  → renders empty inside a `catch`, silently, forever;
- an endpoint returns a bare array and the page reads `.items` → the pane looks
  fine and shows nothing;
- a surface renders a company, an advisor or a fund figure that no table holds.

None of those throw. All of them ship. So the tests here assert the *wiring*:
that a method exists on both sides, that a component is mounted and not merely
defined, that a page reads the shape the worker actually returns, and that a
number on screen traces back to a column.

## Adding a test

| File | Guarantee |
| --- | --- |
| `claude_file_map_workers_9063.test.mjs` | #9063: CLAUDE.md's file map has a row, saying how it ships, for every folder a wrangler config names; root documents carry no dead relative link. |
| `macbook_worker_7881.test.mjs` | D7881: exact dispatch ownership, bounded busy/offline/API fallback, cancellation, failure identities and real Mac test failure propagation. |
| `macbook_admission_7881.test.mjs` | D7881: active parent delegation, exact source and plan artifact, complete same-repository merge-queue provenance, and final liveness recheck. |
| `macbook_workflow_7881.test.mjs` | D7881: trusted checkout ordering, plan selection, original gate semantics, trace transfer, owned-child cancellation and run-scoped cleanup, with mutation/restoration cases. |
| `persona_segment_scopes_4438.test.mjs` | D4438: scope changes update SEG7, waiting suggestions, stale reply guards, failures and missing figures. |
| `event_syndication_wiring_d1491.test.mjs` | D1491: explicit choice save, pure preview, approval order, stored HQ settings/accounts/log, listing actions and failed/stale reads. |
| `capital_access_client_d1191.test.mjs` | D1191: capital summary/support transport preserves project, page, reason, investor target and POST verb. |
| `run_worker_first_docs_9058.test.mjs` | #9058: the docs that describe `run_worker_first` read the list from `wrangler.toml` (or quote all of it) instead of enumerating a stale part of it; the production list mirrors `[assets]`. |
| `dataroom_deck_source_d1602.test.mjs` | D1602: owner controls, capability hiding, quote confirmation, failed saves, withdrawal and the deck-source client seam. |
| `learning_lesson_integration_4478.test.mjs` | D4478: routed completion headers, empty reading ledes, shared saving state, route refusals and no Learning assistant mounts. |
| `learning_lesson_footer_4478.test.mjs` | D4478: lesson position, completion reasons, live offline/reconnect queue, source changes, refused progress writes and empty reading. |
| `learning_studio_stream_copy_integration_4742.test.mjs` | #4742: Copy to Stream wired into the Studio (button, banner, refusal in the route's own words, never `e.message`), a verified `stream_uid` drawing "Stream · Ready", and MemberProgram's Join reading only the route's structured refusal. |
| `dr_cleanup_7917.test.mjs` | D7917: fake-CLI exact-run cleanup, unsafe-record refusal, retry and workflow timeout/always contract. |
| `restore_d1_d5337.test.mjs` | D5337: `scripts/restore-d1.sh` run against a fake `wrangler` whose target is real SQLite: a clean chunked restore, every target and backup refusal, a failed chunk, differing row counts, the independent copy with real `age`, one shared path with the drill, and the runbook's reasons. |
| `d1_backup_stream_d7142.test.mjs` | D7142: the backup manifest and the drill split stream the export: byte-identical to the frozen pre-D7142 code (`fixtures/d7142_old_*.mjs`) at read sizes down to one byte, a statement or `;` across a read boundary counted once, and an export bigger than the heap read under a heap cap (the >600 MiB run with `D7142_LARGE=1`). |
| `_dr_fakes.mjs` | D5337: the `age` key pair and the fake `aws` store the D1 recovery tests share (moved from `dr_second_copy_d4558.test.mjs`). |
| `email_conversation_history_4662.test.mjs` | D4662: mounted person-bearing manual/AI sends, completion refresh, paging, retries, uid reconciliation and late person/account replies. |
| `account_regressions_4618.test.mjs` | D4618: the real Account page (and auto-reload card, `useConnectors`) with `fetch` stubbed and answered late: overlapping privacy, category and public-profile saves, session rows by status, Display name, the shared billing overview and its invalidation, degraded card reads, either auto-reload read order, pack retry, and a failed connection list. |
| `grow_overview_4862.test.mjs` | #4862: taxonomy, context, primary actions, zero values, failed reads and read-only Grow states. |
| `_landingDecision_6476.mjs` | D6476-p7: a synthetic `readLandingDecision()` result built by the real `landPr.decide()`, one option per gate to break; read by the ejection handler's policy and recovery suites. |
| `landing_bot_ejection_policy_6476.test.mjs` | D6476-p7: the ejection handler re-queues only after a fresh landing decision for the exact head allows it (LANDING_AUTO now and on the report, #5500, the merge-queue rule, the stalled alert); each refusal waits or hands back with its reason, including through the real reader. |
| `landing_gate_classifier_5606.test.mjs` | D5606: coexisting aggregate gates preserve setup fingerprints, leaf inheritance and queue-stall diagnosis while deleted refs and test/fast-check failures remain excluded. |
| `queue_stall_chains_7125.test.mjs` | D7125: the queue-stall alert opens only when one failure identity is in two merge-queue chains on three heads, names the base or the PR it starts at, replays 2026-11-17 (`fixtures/queue_stall_7125.json`), and `test-drift-parts.mjs` writes the escaped `ci-failure-id` annotations only under `merge_group`. |
| `build_parts_contract_5507.test.mjs` | D5507: THE contract for Build's connector parts: every module's complete, ordered list, written by hand; provider suites assert only their own key. Update it, once, when a part is added, removed or moved. |
| `_buildParts.mjs` | D5507: a provider suite's view of `BUILD_PARTS`: the modules its key sits on, before/after a named neighbour, and what its part mounts. |
| `_storageAreasContract.mjs` | D5507: THE contract for the storage areas: key, kind and where its file opens, written by hand; read by the two suites below and the Worker's `usage_storage_d1169`. |
| `storage_areas_contract_5507.test.mjs` | D5507: the Usage card, the Storage page's places and kinds, and ROUTE_MAP's D642 section each keep the storage-area contract. |
| `build_overview_v2_6028.test.mjs` | D6028 (#6028): Build Overview V2's states (loading, empty venture, partial read, refused, read only, a failed overview), one primary, Not recorded never 0, and the phone root's parts. |
| `runner_admission.test.mjs` | D7886: durable receipt bindings, source/queue/child provenance and fail-closed missing authority. |
| `runner_executor.test.mjs` | D7886: exact plans, fixed profile targets, runtime checks, real test failure, scoped lifecycle and workflow mutation checks. |

| `runner_catalog_7906.test.mjs` | D7906: real catalog translation, approved group refusal, exact pins and native shard limits. |

| `deal_summary_menu_7771.test.mjs` | #7771: labelled Share menu availability on desktop/phone, PDF filename and blob, Worker refusals and abort on unmount. |
This README lists no files (D6472, #6472). A test file explains itself in its
own header comment: the decision or issue it holds, what went wrong, and what
it guarantees. Adding a test adds its file and nothing else; a table row or a
paragraph here naming one file fails `scripts/check-folder-docs.mjs`. A file
whose name starts with `_` is a helper the tests import, described the same way.
`fixtures/` holds the small synthetic trees and recordings the tests and helpers
read, never real pages or personal data.

## Conventions

- One file per surface or per rule; the header comment says what went wrong and
  why the file exists.
- Assert against code, not comments — several of these tests were first written
  against a doc comment and passed over broken code.
- When a test bans a word, check the file's own comments do not use it.
- Every run imports the JSX/asset loader, `--import ./frontend/test/_deck-loader.mjs`.
- A test that asks a whole-app route question (is this path registered, what
  does its guard admit, does the admin walk reach it) reads
  `readRoutesSource()` from `_routesSource.mjs`, never `App.jsx` alone: since
  D528 a new area's routes live in `frontend/src/routes/` and the helper is
  `App.jsx` plus every module. `fixtures/` holds the small trees such helpers
  are exercised against (`fixtures/routes_modules/`, modules collected by a
  glob, one of them with an `order` and one whose export is misnamed;
  `fixtures/routes_lazy_conflict/`, two sources declaring one lazy
  name for different pages), never real pages.
- `App.jsx` collects its route modules with Vite's `import.meta.glob`
  (#4105); `_importMetaGlob.mjs` expands it for the node loader, so a test that
  renders `App.jsx` sees every module. A test that pins an API module's line
  in the re-export block reads `apiModulesBlock()` from `_apiModulesBlock.mjs`:
  the block is generated into `frontend/src/lib/apiModules.generated.js`, not `api.js`.

## Observable readiness (D5504)

Prefer scoped business clocks and explicit observable outcomes to a fixed count
of event-loop turns. The migration inventory and first changed-test command are
in `documentation/architecture/decisions/D5504.md`; the coordinated future-clock
run remains the integration signal for JavaScript, SQLite and child processes.
