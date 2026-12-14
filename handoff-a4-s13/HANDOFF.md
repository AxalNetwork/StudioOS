# A4 / S13 handoff, 2026-12-14

Session: https://claude.ai/code/session_01RE7jwHbNjhmKyFQDQ2jW7r. Base `main` `5f02a5ad7f4b031f5e036a92ccc03172d795ace3`.

**Publication.** `#10006` (Actions queue backed up) is open. `#10221` allows new draft PRs only: no re-run, no dispatch,
no branch refresh. All three PRs already exist and are non-draft, so a push to any of them starts the full suite
during the backlog. No PR branch was pushed. Each continuation is in this folder (see `RESTORE.md`), and the
folder is pushed to `claude/cool-albattani-8plh5s`, a branch no workflow runs on.

**Claims.** `claim.mjs claim` answered HTTP 403 on the ref for all five issues (exit-4 path), so the label claim
stays: `slot:S13` with `state:review` on each. No claim ref exists to release.

## Heads

| PR | Issue(s) | Remote head (unchanged) | Local head | Local commits | State on GitHub |
|---|---|---|---|---|---|
| [#10100](https://github.com/AxalNetwork/StudioOS/pull/10100) | #7824 | `53a0be5382` | `a18d133a9a` | 1 | open, non-draft, 0 reviews |
| [#10309](https://github.com/AxalNetwork/StudioOS/pull/10309) | #10246 | `3e22b67860` | `51b984c08d` | 2 | open, non-draft, 0 reviews |
| [#10307](https://github.com/AxalNetwork/StudioOS/pull/10307) | #10272, #10273, #10274 | `f43ce94267` | `9f5ea4807b` | 2 | open, non-draft, 0 reviews |

## Ledger (20 tasks)

| # | Issue | Status | Commit | Evidence | Remaining action |
|---|---|---|---|---|---|
| 1 | #7824 | verified | `53a0be5382` (+`a18d133a9a`) | Matrix, projections and consistency suites, 26/26 on main `5f02a5ad7f` + PR. The enumeration test finds no unregistered reader on current main | Review, then land |
| 2 | #7824 | verified | `53a0be5382` | `FundList` on main reads exactly `FUND_LIST_KEYS` (uid, name, hq, fund_size_cents, size_currency, fund_year; items, total) plus the D597 `source`. The matrix fund-list case passes | Review, then land |
| 3 | #7824 | verified | `53a0be5382` | Revoked-grant account in the matrix: analysis and comparisons keep saved names, and withheld fields are named in `withheld`, never sent empty | Review, then land |
| 4 | #7824 | implemented locally | `a18d133a9a` | Register intact; `markets_geographies` stays `appliedBy #7834`; Network record stays in `EXPECTED_PROJECTIONS`. Stale `researchFundOrgRole` reason corrected (now read by the fund directory, profile and mandate). 230 Research/competitor/fund/Sector suites: 2,229 tests, 2,227 pass, 0 fail, 2 pre-existing #7822 TODO. tsc, decision-ids, auth-inventory, api-drift and sql-migrations all exit 0 | Push when #10006 closes; review |
| 5 | #10246 | verified | `217c8c2d50` | `recoverHref` → `/auth/recover?next=` → email link `&next=` → `sameOriginNextPath`, falling back to `/account#security`. Worker recovery tests 63/63 and 98/98 | Review, then land |
| 6 | #10246 | implemented locally | `80456ee11e`, `51b984c08d` | Claim links (`trusted=1`/`admin=1`) now ignore `next`. Backup-code and SMS success paths are run in the browser. Browser mutations: claim gate removed → 4/4 fail; backup redirect → 2 fail; SMS redirect → 2 fail | Push; review |
| 7 | #10246 | implemented locally | `51b984c08d` | `public_journey.spec.js`: 44/44 at 1440 and 390, no skip (was 30 pass, 2 skip). The fresh-context email case is kept | Push; review |
| 8 | #10246 | verified (local composition) | compose: main + #10333 `416d78028c` + #10309 local + #10101 `ce2df49430` | No conflicts. Unit 52/52 (8687, 10247 axe, 10246, 6958, 10245). public_journey 48/48. Visual login + 8687 112/112 | Land order is the owner's; no edit to #10101 or #10333 |
| 9 | #10272 | verified | `f43ce94267` | `entryIdentityProblem` keeps the served entries apart from the current manifest. `stale-app` fixture fails, naming host, route and both files | Review, then land |
| 10 | #10272 | implemented locally | `421faa79b8` | The rollback's verify run (current = previous manifest) passes the restored entry and fails the rolled-off one. Previous-build walk unchanged | Push; review |
| 11 | #10272 | verified | `f43ce94267` | One `WARN … Entry identity not checked` with no manifest; existing retries only | — |
| 12 | #10272 | verified | `f43ce94267` | Fake fetch: both bundles load and the sha matches; the app host's previous entry → exit 1 with route and file names | — |
| 13 | #10273 | implemented locally | `421faa79b8`, `9f5ea4807b` | Apex `/` is a shell route. The local build's `docs/index.html` has the mount node and one entry, and `shellCspProblems` returns []. New `apex-no-hsts` case fails, naming `https://axal.vc/` | Push; review |
| 14 | #10273 | verified | `f43ce94267` | `declaredLength` + `observedSize` read the body only when the length is absent, zero or compressed | — |
| 15 | #10273 | verified | `f43ce94267` | `blank-apex` and `empty-leaf`, `empty-leaf-zero`, `empty-leaf-gzip` each name the URL; 404 and normal controls kept | — |
| 16 | #10273 | implemented locally | `9f5ea4807b` | DEPLOY.md: rows to read on the first deploy; entry bytes are read in full, lazy chunks only for a non-empty first chunk. Production GET-only evidence: none collected here (host not in this sandbox's allowlist); #10272 comment 2026-12-13 covers entry bytes only | First deploy after merge: owner reads the spa-smoke log |
| 17 | #10274 | verified | `f43ce94267` | `health-503`: routing PASS, availability FAIL row, no routing help | — |
| 18 | #10274 | verified | `f43ce94267` | `googleConfigVerdict` refuses false, 0, "x", null and arrays before fields; body not echoed | — |
| 19 | #10274 | implemented locally | `421faa79b8` | A JSON-401 `SMOKE_API_PROBE` passes as routing only, with no "Worker up" row; the limited probe gets no health row | Push; review |
| 20 | #10274 | implemented locally | `421faa79b8` | `decideRollback` on a failed health run → `would-roll-back` for class `auto`. `releaseRollback.mjs` not edited. #7152 was told 2026-12-13 (comment 7677843795) | Push; review. #7152 keeps its rules |

## Tests and exits

- #10307 local head `9f5ea4807b`: `node --test scripts/lib/spaChunks.test.mjs scripts/lib/apiSmoke.test.mjs scripts/lib/releaseRollback.test.mjs` 70/70, exit 0. Smoke mutations 7/7 caught. Trial merge with main + #10232 `554b806798`: 125/125, exit 0. `npm run build` exit 0, then `npm run test:drift` **EXIT=0**.
- #10309 local head `51b984c08d`: public_journey 44/44 exit 0; 34 frontend files 294/294; 8 Worker files 98/98; provenance pass. `npm run build` exit 0, then `npm run test:drift` **EXIT=0** (49,095 ok; every `not ok` is a pre-existing `# TODO`). The first run was stopped by the 2-hour limit and is superseded by this one.
- #10100 local head `a18d133a9a` on main `5f02a5ad7f`: see task 4; `npm run test:drift` **EXIT=1**, with one failure only: `frontend/test/verdict_module_d693.test.mjs` printed 9 React "not wrapped in act" warnings against a baseline of 0. It ran while a second drift suite was running on 4 cores. Run alone, that file exits 0 with 0 warnings 3/3 on main+#7824 and 3/3 on plain main. #7824 changes no frontend file. This is a load-induced flake and does not come from the PR; CI on the pushed head will confirm.

## Review gaps

- No review from a different vendor on any of the three PRs (0 reviews each). The Claude accounts are one vendor.
- #10100's `editor visual regression and axe` was cancelled at its 45-minute cap on `53a0be5382` (not re-run under #10006).

## Next owner

S13 (next session) or the owner: once #10006 closes, push each local head fast-forward to its PR branch, keep each
PR's draft/ready state, and get a different-vendor review. No owner decision is open on any of the five issues.
