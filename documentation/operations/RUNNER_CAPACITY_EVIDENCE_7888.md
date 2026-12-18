# Runner capacity evidence inventory (#7888)

Observed through GET-only GitHub API reads on 2026-11-20 (UTC). This is a sanitized
inventory of existing evidence, **not** the controlled proof requested by #7888.
This S18 task used GET-only reads and made no workflow dispatch, registration
change or provider-resource creation.

| Existing run | Workflow head SHA from GitHub | Overall result | Observation |
| --- | --- | --- | --- |
| [44729411217](https://github.com/AxalNetwork/StudioOS/actions/runs/44729411217/attempts/1) | `d4f183a622d94800be4496c4079d870be5bc51c1` | success | One self-hosted-labelled job, [136265026026](https://github.com/AxalNetwork/StudioOS/actions/runs/44729411217/job/136265026026), started 2026-11-20T11:39:46Z and completed 2026-11-20T11:57:10Z. This is workflow-head metadata, not independently verified tested-source/plan binding. |
| [44720587048](https://github.com/AxalNetwork/StudioOS/actions/runs/44720587048/attempts/1) | `c6d0d48a984847a2b14325c82e9616da4c3dfdcf` | cancelled | All 24 attempt jobs were enumerated. This cancelled run is not reported as a passed capacity trial. |
| [44746099004](https://github.com/AxalNetwork/StudioOS/actions/runs/44746099004/attempts/1) | `fe1c1ce6b48260e90a0c1049f0c0216701125758` | cancelled | Existing Linux smoke pilot, [job 136321717987](https://github.com/AxalNetwork/StudioOS/actions/runs/44746099004/job/136321717987), ran 2026-11-20T13:44:37Z–14:25:00Z (40m23s). Test step 11 is cancelled; step 12 is skipped. Other successful step metadata does not turn it into a completed test pass. |

The different workflow-head SHAs do not establish which identical candidate and
plan executed. D7881's benchmark narrative provides context, but this task does
not convert it into a comparable three-pool canary. The old hosted controller
waiting design also does not prove added hosted-slot capacity.

The Linux pilot was observed after it completed; S18 did not rerun or cancel it.
Its recorded execution window does not overlap the earlier Mac smoke job. Its
different workflow head and cancelled test also do not establish common-source,
common-plan compatibility. No source receipt, resource sample or billing result
was inferred from successful setup, upload or cleanup step metadata.

| Required new proof | State and reason |
| --- | --- |
| Approved temporary Linux executor with completed compatibility canary | Not recorded: the existing Linux pilot was cancelled; landed bootstrap/executor code still requires corrections and isolation proof (#7903–#7905). |
| Verified organization group/profile and second-node onboarding | Not recorded: the landed bootstrap/profile contract has no completed second-machine exercise. |
| Exact immutable executor revision and trusted source/plan receipt | Not recorded: the report is not integrated with the landed executor/coordinator's receipt authority. |
| Real three-pool compatible-work overlap and no hosted wait occupancy | Not recorded: no approved three-pool canary is available. |
| Failure, fallback, cancellation, missed-event/restart and drain exercises | Not recorded live: deterministic reader/model fixtures are preparation only. |
| CPU/memory headroom, controller availability and actual provider cost | Not recorded: no approved resource samples or private provider meter were supplied. |
| Temporary budget, stop authority and verified teardown receipt | Not recorded publicly: these require private operator records and the approved lifecycle exercise. |

The report tests use synthetic fixtures and verify pagination, request limits,
identity mismatches, interval arithmetic, anonymous public output, offline/unknown
assignment, failure/cancel/skip handling and restart/duplicate behavior. They are
not live runner, lifecycle or throughput measurements. The read-only report
explicitly leaves aggregate authority unverified until its owning stages publish
their receipt interface.

## Current preparation template (#7974)

The historical Mac/Linux observations above are not the current six-Worker pilot.
Record the evidence kind explicitly (`synthetic` for fixtures). Public rows hold
only immutable source/executor/plan identities, logical part, run/job/attempt and
generation, pseudonymous runner/machine identities, actual test-step boundaries,
real result and executed-file coverage. Keep raw provider identities private.
Store reference digests for independently supported machine evidence and each of
job, runner and provider cleanup; include cancellation and host-loss exercises.
Absent references or non-success work prevent structural consistency.

Exactly worker-1-of-6 and worker-2-of-6 run on two distinct Linux machines; parts
3–6 remain standard-hosted. Mac stays disabled. Measure positive three-way test
overlap, without an invented minimum. `assessWorkerPilot` checks these normalized
observations using the exact executor plan validator; it cannot authenticate the
evidence or publish a required check. Even a consistent fixture or observed
report keeps live proof unverified until #7909's authority integration is proven.

## Hosted demand and the proof still missing (2026-12-13)

This section records one measured window of the hosted pool as it is today and
lists, for each claim #7888 must eventually make, the evidence that does not
exist yet. Nothing here adds a runner, changes a required check or proves added
capacity: `hostedDemand` reports `live_capacity_proof: "not_verified"` on every
run.

### Blockers as read on 2026-12-13

| Issue | What it gates | State |
| --- | --- | --- |
| #7905 | Executor isolation and bootstrap corrections | `state:blocked` |
| #7909 | Receipt and authority integration for the report | `state:in-progress` |
| #7887 | Second-node onboarding | `state:blocked` |
| #7884 | Linux pilot | `state:blocked` |
| #8626 | Runner profile follow-up | `state:blocked` |
| #7885, #9699 | Earlier preparation | closed |
| #10006 | The Actions queue is backed up: no dispatches, no bulk re-runs | open |

### Measured: hosted demand, 2026-12-12 18:46Z to 2026-12-13 18:46Z

Read with GET calls only (`actions/runs` for the window, then each run's
`jobs`), saved to a local file, then summarized with
`node scripts/ci/runners/verify-capacity.mjs --demand <jobs.json> --from <iso> --to <iso>`.
The `--demand` mode reads only that file.

| Measure | Value |
| --- | --- |
| Jobs created in the window | 2,473 (2,395 `ubuntu-latest`, 78 with no label, 0 self-hosted or other) |
| Started / still queued at the read | 2,404 / 69 (longest still waiting at the read: 19.3 min) |
| Running jobs, peak | 23, first at 2026-12-13 17:52Z |
| Running jobs, median over the window | 1 |
| Time at 20 or 21 running | 1.11 h (4.6% of the window) |
| Wait from creation to start, p50 / p90 / p99 / max | 0 / 10.5 / 17.8 / 29.7 min |
| Jobs that waited 10 min or more | 260 |
| Jobs already running when each of those was created | median 20, min 18, max 23 |

A job GitHub still lists as `queued` carries a `started_at`; `hostedDemand`
counts it as not started (a fixture pins this), which is why the peak is 23 and
not the 89 a naive count of `started_at` gives at the end of the window.

What the window shows: every long wait began when about 20 jobs were already
running, and the pool sat at that level for about an hour. That is consistent
with a concurrency ceiling near 20 on hosted runners. It is **not** proof of
one: the ceiling is a plan setting no API this environment can read
(`actions/runners` is refused by the network proxy, and a hosted plan's limit is
not exposed there anyway), and one window cannot separate a ceiling from bursty
demand.

### Evidence still missing

To prove added parallel capacity:

| Claim | Evidence it needs | Recorded |
| --- | --- | --- |
| The hosted ceiling is the limit | The plan's concurrent-job limit, from the owner's billing page, dated | Not recorded |
| Added runners raise the ceiling | A window after the change where running jobs exceed the old ceiling, with jobs on the new label | Not recorded: no added pool exists (#7884, #7905) |
| Waits fall because of it | The same `--demand` summary over a comparable window before and after, same hours of day | Not recorded: only one window, before |
| The extra work is the same work | Executed-file coverage per part matches the hosted plan (`assessWorkerPilot`) | Not recorded live (#7909) |

To prove runner drain and growth:

| Claim | Evidence it needs | Recorded |
| --- | --- | --- |
| A runner drains: finishes its job, takes no new one, then leaves | Job and runner timestamps for one drain, with no job cancelled by it | Not recorded |
| Hosted fallback takes over during a drain | Jobs that would have used the drained runner start on `ubuntu-latest` within the normal wait | Not recorded |
| A second node joins and takes work | Onboarding receipt plus its first job's start (#7887) | Not recorded |
| Teardown leaves nothing running or billed | Job, runner and provider cleanup receipts | Not recorded publicly |

Until each row has its record, #7888 stays `state:blocked` for live proof.
