# CI helpers

These helpers run inside repository CI. They collect test evidence, enforce
provider boundaries, check queue refs and install pinned test or scanner tools.
They do not change production application state.

| File | Purpose |
| --- | --- |
| `backend_pytest_report.py` | Reconcile the eleven dev-backend pytest files, phase evidence and JUnit without treating setup errors as passing calls (#10239). |
| `backend_pytest_report_test.py` | Synthetic pass, failure and incomplete-evidence regressions for the pytest audit. |
| `backend_pytest_xml_test.py` | Valid JUnit, malformed XML, DTD, entity-expansion and external-entity regressions for the hash-pinned safe parser (#10239). |
| `download-test-timings.sh` | Load timing evidence only from an eligible main artifact. |
| `apt-install.sh` | Install Ubuntu packages with three attempts; when the mirror fails, say so and name the tests left unverified (D7124). |
| `install-age-linux.sh` | Install the pinned and verified age CLI used by encryption tests. |
| `install-scanner.mjs` | Expose reviewed scanner metadata and job-private installation without caller-controlled versions or URLs (D5531). |
| `compare-shard-strategies.mjs` | D10231: offline, read-only comparison of shard assignment strategies (equal-weight, stable path hash, timing-weighted) over recorded test-timings artifacts: files moved when one file is added, each part's recorded load and the spread. Refuses timings from another commit unless told; ci.yml does not call it. Tests: `scripts/lib/shardPlan.test.mjs`. |
| `merge-test-deps.mjs` | Merge test dependency and timing artifacts deterministically (D5608). |
| `no-anthropic-in-prod.mjs` | Enforce the production Advisor provider boundary (D5339). |
| `optional-jobs.mjs` | #8436: report, in shadow, whether a pull request's changed files can affect the visual, Open Graph and dev-backend jobs; every undecidable case runs all three. |
| `pr-lane.mjs` | D10059: report a pull request's CI lanes and what they would run, in shadow; with failed job names, count the failures the lanes would have skipped. Changes no check. |
| `pool-contract.mjs` | The untrusted pool contract: every job a pull request starts runs hosted or in `untrusted`, with a read-only token, no id-token, no secret and no environment; deploys run only from main or a dispatch (D8072). |
| `queue-larger-runners.mjs` | D8962: the proposed `runs-on` that puts merge-queue Worker parts on the "StudioOS Included Compute" larger runners behind `vars.CI_QUEUE_LARGE_RUNNERS`, a reader for its routing expressions, and GET-only shard timings (median and p90 per part and runner) from successful `merge_group` runs of `ci.yml`. Tests: `frontend/test/ci_queue_larger_runners_8962.test.mjs`. |
| `run-counted-tests.mjs` | #10266: run named `node:test` files and fail when one is missing, runs no test, skips or leaves a todo; prints the discovered files and the executed test counts. Used by `build-worker-contracts.yml`. Tests: `frontend/test/build_worker_contracts_10266.test.mjs`. |
| `queue-ref-alive.sh` | Distinguish a missing merge-queue ref from an unavailable remote. |
| `queue-run-lookup.mjs` | On a push to main, find the successful merge-queue run of `ci.yml` on the exact commit, and report `reused`, `miss` or `unavailable`; only `reused` skips the suite (D5500). Fixtures: `frontend/test/queue_run_lookup_5500.test.mjs`. |
| `scanner-acquisition.mjs` | Verify cached and downloaded scanner archives before extraction or execution (D5531). |
| `scanner-tools.json` | Record the reviewed release URLs, versions and SHA256 pins. |
| `test-count-reporter.mjs` | #10266: `node:test` reporter that counts each file's real tests (not Node's per-file wrapper or suites) for `run-counted-tests.mjs`. |
| `test-tracer-hooks.mjs` | Collect module dependency evidence through off-thread loader hooks (D5608). |
| `test-tracer-sqlite.mjs` | Record file-database dependencies while preserving the SQLite module interface (D5608). |
| `test-tracer.mjs` | Collect opt-in dependency and timing evidence from test processes (D5608). |
| `runners/` | Verified native runner bootstrap/profile contract and private enrollment runbook (D7885). |
| `runner-admission.mjs` | D7886: independently verify durable receipt, original source/plan, every merge-group constituent and exact child identity; unavailable authority denies. |
| `runner-execution.mjs` | D7886: exact-plan Worker execution, verified runtime/source, actual test-result truth and owned-run cleanup. |
| `macbook-admission.mjs` | Verify exact parent CI identity, active delegation and same-repository source provenance before the Mac runs candidate code (D7881). |
| `macbook-worker.mjs` | Delegate one Worker shard with startup/completion bounds, real-failure propagation and standard hosted fallback (D7881). |
| `agent-provenance.mjs` | Check the identity-chain trailers on every commit an `agent/**` pull request adds and write its provenance artifact (D8068). |
| `agent-provenance.test.mjs` | Hold the trailer parser to AGENTS.md § "Identity trailers" and run the check on fixture repositories (D8068). |
| `queue-capacity-audit.mjs` | D8013: bounded GET-only queue, current-attempt and exact-ref review evidence. |
| `queue-capacity-audit-8013.test.mjs` | D8013: provenance, incomplete evidence, stale snapshots and read-only transport tests. |
| `queue-capacity-audit-8013.fixture.mjs` | D8013: synthetic rerun and aggregate-job observations for offline diagnosis. |
| `capacity-scale-model.mjs` | D8333: pure sizing model for the capacity pool: enforced ceilings, coordinator API load, queue wait, slots and machines for a target. |
| `ownership-check.mjs` | Read-only, advisory-first check of changed paths against active tasks' explicit ownership (D8075). |
| `ownership-check.test.mjs` | Ownership parser, glob, API completeness and workflow contract regressions (D8075). |
| `ownership-fixtures.json` | Full public task-body snapshots used to catch ownership wording drift (D8075). |
| `capacity-client.mjs` | D7973: default-off submission and fresh OIDC receipt reader without a hosted waiter. |
| `capacity-planner.mjs` | D7973: trusted reusable planner, original event/exact plan validation and one-shot submission. |

Scanner callers load the installer and pins from the trusted base commit,
never from a pull request checkout or cached executable. Archive reuse still
requires digest verification. Fast CI skips acquisition with its duplicate scan
in merge groups; the separate required scan remains responsible for the candidate.
