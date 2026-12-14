# A3 / S11 handoff — 2026-12-14 (#8687, #8770, #10267)

Session: https://claude.ai/code/session_01RE7jwFrt5qrVhSpdVBVpHg · slot S11 · main `5f02a5ad7f4b031f5e036a92ccc03172d795ace3`.

This folder is a **handoff artifact on the session branch, not a pull request**. Nothing here was pushed to a PR branch.
While #10006 (Actions queue backed up) is open, S11 has committed to push nothing to its ready PRs except fixes for
their own failures (#9929, 2026-12-09). None of the commits below fixes a failure, so they are delivered as bundles.

## What is in it

| Path | What |
|---|---|
| `bundles/8687-readiness.bundle` | 1 commit on #10101 `ce2df49430` → `7828677a1a` |
| `bundles/8770-theme-on-keep.bundle` | 1 commit on #10182 `c116a733c1` → `b843a3bd73` |
| `bundles/10267-capacity-tick-budget.bundle` | 1 commit on #10283 `4ee184c503` → `2093c4d8dc` |
| `bundles/compose-8687-after-10246.bundle` | scratch merge `0476e73a0d` of `7828677a1a` onto #10309 `3e22b67860`. Evidence only, never publish |
| `patches/<issue>/` | the same three commits as `git am` patches |
| `evidence/8687-screens/` | the four readiness states at 1440 and 390 on the composed build (JPEG) |
| `evidence/8770-review-pack/` | the 10 screenshots `template_composition_8770` writes, local Chromium, #10182 + `b843a3bd73` |
| `evidence/10267/reserve_worst_case.test.ts.fragment` | scratch test: a four-record publication turn needs 36 calls against the 32 reserve |
| `evidence/test-summaries.txt` | pass/fail lines of every run |
| `LEDGER.md` | the 20 tasks |
| `SHA256SUMS` | checksums of every file here |

## Restore

```bash
sha256sum -c SHA256SUMS
git fetch origin agent/claude/8687-readiness-rebuild agent/claude/8770-theme-on-keep agent/claude/10267-capacity-tick-budget agent/claude/10246-recovery-next
git fetch bundles/8687-readiness.bundle agent/claude/8687-readiness-rebuild:a3/8687
git fetch bundles/8770-theme-on-keep.bundle agent/claude/8770-theme-on-keep:a3/8770
git fetch bundles/10267-capacity-tick-budget.bundle agent/claude/10267-capacity-tick-budget:a3/10267
git fetch bundles/compose-8687-after-10246.bundle compose/8687-after-10246:a3/compose   # after a3/8687
```

Each bundle's prerequisite is the PR's live head named above. If a PR head has moved, `git am patches/<issue>/*.patch`
on the new head instead. When #10006 closes, the holder pushes each branch normally (a fast-forward of the PR head).

## Test commands (exit codes from the commands themselves, never a pipe)

| Issue | Command | Result |
|---|---|---|
| #10267 | `npm run test:merge-control` | exit 0, 250/250, `tsc` included |
| #8687 | `node --import ./frontend/test/_deck-loader.mjs --test <21 files reading LoginPage/signInReadiness>` | exit 0, 200/200 |
| #8687 | `npm run build`, then in `frontend/`: `npx playwright test -c tests/visual/playwright.config.mjs --trace off email_link_readiness_8687 email_link_alternate_method_8687` | exit 0, 38/38 |
| #8687 | same, `email_readiness_outbox_8687` (new) | exit 0, 6/6 |
| #8687+#10246 | composed build: the three readiness specs + `login_journeys_6959` | exit 0, 118/118 |
| #8687+#10246 | composed build: `npx playwright test -c playwright.config.js tests/e2e/public_journey.spec.js --retries=0 --trace off` | exit 0, 36/36, 0 skipped |
| #8687+#10246 | composed unit tests (25 files: LoginPage, readiness, RecoverPage, recovery_return, skip allowlist) | exit 0, 219/219 |
| #8770 | `theme_on_keep_8770` + 5 neighbouring Worker tests | exit 0, 65/65; theme test alone 9/9 |
| #8770 | 20 frontend files reading the changed modules | exit 0, 157/157 |
| #8770 | `template_composition_8770` visual on the branch build | exit 0, 10/10 |
| #8770 | main + #10182 merged: check-sql-migrations, -migration-declarations, -runtime-ddl, -schema-pair-drift, -sqlite-columns, -decision-ids | each exit 0 |

`PW_CHROMIUM_PATH=/opt/pw-browsers/chromium` in this container. Not run: the full `npm run test:drift`.
