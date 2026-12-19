# Scheduled production operations, 2026-12-13 (#8797, #8754)

A snapshot, read once from GitHub's Actions API on 2026-12-13 between 17:00Z and 18:30Z, main `ac84c9ce76`. It is not maintained afterwards: re-read the runs before acting on any line. Nothing was approved, rejected, cancelled, dispatched or re-run to produce it. No environment, secret or token was read or changed.

## What each scheduled job is doing, by cause

| Job | Environment | Last 24 h | State | Cause | Class |
|---|---|---|---|---|---|
| `backup-d1.yml` (cron `10 2 * * *`) | `production-backup` (D8754, no reviewer) | 1 run, success (49130446944, created 15:52Z) | **Healthy**: a daily success every day from 12-06 to 12-13 | none. It starts 8 to 16 hours after 02:10 UTC | scheduling (late delivery, #9051) |
| `magic-link-insert-probe.yml` (cron `0 */4 * * *`) | `production-monitoring` | 2 runs, both `pending`, 0 jobs | **Not running since 2026-11-22.** The newest 30 runs are all `pending` | run **44981282841** (2026-11-22T03:34Z, before the move to `production-monitoring`) is still `waiting` on the `production-ops` reviewer and holds the concurrency group `production-magic-link-mailbox` (`cancel-in-progress: false`) | permission (a stale approval) |
| `admin-drift.yml` (cron `47 4 * * 1`) | `production-monitoring` | weekly: 47865445707 (12-07), 46459551449 (11-30), failures | **Runs, fails at its credential check** | `ADMIN_DRIFT_READ_TOKEN is not set` in `production-monitoring`. #8063 has not provisioned it (`GITHUB_ADMIN_BASELINE.md`). The error text told the reader to provision it in `production-ops` | credential (missing secret) |
| `pr-overlap.yml` (cron `31 * * * *`) | `production-monitoring` | 2 runs, success | **Healthy**, at about 2 runs a day against 24 scheduled | none | scheduling (dropped runs, #9051) |
| `github-alerts.yml` (4 crons: every 5 min, every 15 min, hourly, nightly) | none | 6 runs | Healthy except the nightly `future clock (report)` (#7124) | the scheduler delivered 6 of about 409 runs | scheduling (#9051) |
| `file-recovery.yml` › `snapshot` | `production-ops` | daily, `skipped` | **Off by design** (`FILE_RECOVERY_ENABLED`, counsel #6650) | none | — |
| `dr-drill.yml` (monthly) | `production-ops`, reviewer kept (D8754) | 46785920602 `waiting` since 2026-12-02 | **Waiting by design**: a destructive drill keeps its reviewer | an owner decision is due (approve or reject) | permission (by design) |
| `cloudflare-worker-deploy.yml` (push) | `production`, 1 reviewer | 49039336987 `pending`; 15 runs cancelled 12-10 to 12-11 | **Production last published 2026-12-08** (48046081367, `138bacfdd6`) | runs 47705732592 (12-06) and 47804518824 (12-07) are `waiting` on the `production` reviewer and hold the deploy group, so every later push queues and is cancelled | permission (approval queue, #8317 and #8932) |
| `meeting-bot-deploy.yml` (push) | `production`, 1 reviewer | — | run 46215796750 `waiting` since 2026-11-29 | the approval queue | permission |

Five more runs are still `waiting` on `production-ops`: the daily backups 45008680536, 45158038475, 45392739036, 45601802222 and 45804133497 (2026-11-22 to 11-26), all from before the move to `production-backup`. They hold no running job's group (backups have run daily since 11-26), but they keep `approval_pending` raised.

## What the hourly check reported, and what it missed

Run 49113273507 (13:06Z) of `ops-schedules` reported `approval_pending`, `credentials_missing`, `release_stale` and `no_recent_success`, with backup age 20 h and `"blockedBy":[]`. Three things were wrong with that:
- **It named no blocker for the probe.** It reads only each workflow's newest 30 runs, and all 30 of the probe's were `pending`, so the holder 44981282841 was off the page. Fixed by D8797, which also reads each workflow's waiting runs.
- **The visible text of #8797 is still the one it opened with on 2026-11-26** ("backup 125 h old", `backup_stale`, `schedule_missed`). An active episode stores and shows only its opening facts; only `main-red` keeps current evidence (`health-alert-episodes.mjs`). This is not changed here. Refreshing the text of an open episode, without a new notification, is the next step, and it touches the shared episode code: it needs its owner (D5663) to agree.
- **The probe's failure has two causes, and the check shows one.** The stale approval stops the probe, and the scheduler drops runs, so `schedule_missed` and `no_recent_success` would also follow from the scheduler alone.

## Decisions and actions that are not an agent's

| # | Who | Action | Effect |
|---|---|---|---|
| 1 | Owner, Actions UI | Reject or cancel **44981282841** (magic-link probe, `production-ops`, 2026-11-22) | The probe runs again on its next schedule. A run from before the move would use `production-ops`' broad token, so rejecting it keeps the credential boundary |
| 2 | Owner, Actions UI | Reject or cancel the five backup runs 45008680536 to 45804133497 | They would only export the same database again; `approval_pending` clears |
| 3 | Admin slot (#8063) | Provision `ADMIN_DRIFT_READ_TOKEN` (read-only, as `GITHUB_ADMIN_BASELINE.md` lists) in `production-monitoring` | Admin drift reports again; `credentials_missing` clears |
| 4 | Owner | Approve or reject the production deploys 47705732592 and 47804518824 by the rule chosen on #8932 | Production publishes again; `release_stale` clears |
| 5 | Owner | Approve or reject the monthly DR drill 46785920602 (`production-ops`, reviewer kept by design) | — |
| 6 | Owner, #9051 (open) | Where the time-critical monitors tick, since GitHub delivered about 6 of 409 scheduled alert runs in 24 h and starts the 02:10 backup 8 to 16 h late | `schedule_missed` stops being noise |

No agent action can do 1 to 5: they are environment approvals or secrets, and the agent token gets HTTP 403 on deployment reviews (#8754, 2026-11-26).
