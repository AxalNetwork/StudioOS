# Production release baseline, 2026-11-29 (#7148)

The baseline that #7148 asks for before the staging shadow job runs. It covers
the last 30 production releases: minutes from merge to live, failed releases
per week, and minutes from a failed release to a healthy site. The 20-release
shadow report on #7148, and issue 6 of #7144, compare against these numbers.
D7148 §2 defines the terms.

**This is a snapshot.** It was collected at 2026-11-29 13:52Z and is not
maintained afterwards. The data is in
[`RELEASE_BASELINE_2026-11-29.json`](RELEASE_BASELINE_2026-11-29.json): the
30 release rows and the summary computed from them. `summarize` in
`scripts/lib/stagingShadow.mjs` computes that summary, and
`scripts/lib/stagingShadow.test.mjs` recomputes it from the rows and checks
that the two agree.

## How it was collected

The data was read only, through GitHub's REST API (`gh api`, GET requests):

- the completed runs of `cloudflare-worker-deploy.yml` on `main`, newest
  first;
- each run's latest jobs and steps.

Nothing was dispatched, re-run or changed. Production was not touched.
`node scripts/staging-shadow.mjs baseline --count 30 --json <file>` repeats
the collection.

- **Release.** A run whose deploy job (`build and deploy studioos Worker`)
  reached a runner and ran a step. These do not count as releases:
  - a run whose admission did not verify the candidate;
  - an admitted candidate cancelled while it waited.
- **Merge.** The run's `created_at`, which is the push to `main`.
- **Live.** The time the `Deploy to Cloudflare Worker` step completed with
  success.
- **Failed release.** A release whose deploy job did not succeed.
- **Healthy again.** The next release that went live. Each failure below
  stopped before publication, or at it, so the site kept serving the
  previous build. "Healthy" therefore means that `main` was live again.
  A failure that no later release recovered is **open**. Its minutes run to
  the collection time.

The scan read 339 completed runs, from 2026-11-20 04:12Z to 2026-11-29. Runs
still pending or in progress at collection time were not read.

| Runs scanned | Count |
| --- | --- |
| Deploy job ran and succeeded | 15 |
| Deploy job ran and failed | 15 (the run failed) |
| Deploy job cancelled before it reached a runner | 170 |
| Admission did not verify, deploy skipped (run green) | 110 |
| Admission failed, deploy skipped (run red) | 27 |

The JSON counts 17 runs as "run failure, deploy job failure". Two of them are
not among the 30: the runs for `758800c2` and `646cd06b` (merged 2026-11-24
17:20Z and 17:24Z). Each deploy job failed in under a second, with no runner
and no step. That fits a job refused before it started, for example by its
environment; the API does not say which. Neither reached D1 or Cloudflare, so they fall outside the release
definition above. Counting them would make 2026-W48 read 4 failed of 4.

## The three numbers

| Measure | Value |
| --- | --- |
| Releases | 30, merged 2026-11-20 04:12Z to 2026-11-27 12:19Z |
| Went live | 15 |
| Failed | 15 |
| **Merge to live**, the 15 that went live | median **3.2 min**, p90 5.8 min, min 2.6 min, max 77.1 min |
| Merge to admitted, all 30 | median 1.4 min, p90 17.3 min |
| Admitted to a deploy runner | median 0.1 min, p90 2.1 min |
| **Failed releases per week** | **2026-W47: 13 of 28. 2026-W48: 2 of 2.** |
| **Failed to healthy**, the 4 recovered | median **7.5 min**, max 17.2 min |
| Failed and still open | **11**, from 2026-11-21 04:10Z on |
| Failed after a D1 write | 4 (3 in the migration step, 1 at publication) |

Two of the 30 are operator dispatches that republished `43d43132` on
2026-11-20, so 28 distinct commits are counted. The one 77-minute release was `dd879167`. Its admission waited 75 minutes
for the required checks.

## Where the 15 failures stopped

| Step | Failures | Did D1 change first? |
| --- | --- | --- |
| Verify the production environment branch policy | 5 | No |
| Recheck candidate under the production lock | 4 | No |
| Apply pending D1 migrations | 3 | Yes, partly |
| Confirm the candidate still owns the production release | 1 | No |
| Deploy to Cloudflare Worker | 1 | Yes. The migrations had applied. |
| Set up job | 1 | No |

**What staging in shadow could have caught here.** The 3 migration failures
and the 1 publication failure meet Cloudflare or D1 in the same way a staging
run of the same commit would. A staging run would have met them first, before
any production write. That is the #5532 case.

The other 11 failures are production's own gates. These are the environment
branch policy, the candidate recheck, the release ownership check and a runner
set-up error. Staging runs none of them, so staging would not have seen them.
D7148 §2 records this split so that the 20-release report does not credit
staging with them.

## Not the job of this report

- Why production has had no successful release since 2026-11-21 03:33Z.
  The owners of #8909 and #9115, who hold the deploy workflow and its
  alerts, track that.
- Release minutes before 2026-11-20. The newer runs held enough releases.
