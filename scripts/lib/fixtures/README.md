# Selector backtest evidence

| File | Evidence |
| --- | --- |
| `red_main_episodes.json` | D5610-p3: red-main suite episodes from 2026-11-16 22:21 UTC (the first `test-deps` trace) to 2026-11-27 19:00 UTC, each with its first red and parent SHAs, run and job ids, failing test files and the trace artifact the shadow would have read. Ids, SHAs and paths only; `select-tests.mjs --backtest-evidence` downloads the traces, and an episode without them stays explicitly unscored. |
| `queue_expiry_10521.json` | D5506-p2: one real merge-queue candidate, PR #10521 at `9f6c276b5b`, saved by `ci-replay.mjs collect` for 2026-12-16 12:00 to 15:00 UTC and cut to that PR. The queue removed it at its 180-minute deadline and its last required check passed two minutes later. Ids, SHAs, job names and times only. |

Never replace unavailable failure evidence with an empty passing result.
