# D1 recovery

`DEPLOY.md` §3 ends on a sentence this runbook exists to finish:

> **Rollback reverts the worker. It does not revert D1.**

So when the thing that is wrong is *data* — a migration that destroyed rows, a
bad bulk write, a deletion nobody meant — rolling the Worker back changes
nothing. This is what to do instead.

**Read the decision first. The two paths are not interchangeable, and the
cheap one is also the safe one.**

---

## 1. Which path

| | **Time Travel** | **The nightly R2 export** |
| --- | --- | --- |
| what it does | restores `studioos-db` **in place** to a point in time | imports a `.sql` file into **a different database** |
| how far back | **30 days**, to any instant (**not yet confirmed on the production plan**, see below) | to the start of an export: about 02:10 and 14:10 UTC, as late as GitHub delivers them (D10258) |
| how much is lost | whatever happened after the chosen instant | **up to 24 hours** |
| creates a database? | **no** | **yes — and see §4** |
| EU residency | **preserved by construction** | **lost unless you pass the flag** |
| reversible? | yes — the pre-restore state is itself a point in time | n/a |

**The window depends on the plan.** Wrangler's own help gives 7 days on Workers Free and 30 days on Workers Paid. The
30-day window used in this runbook is not yet confirmed on the production plan: the owner reads the plan and the
retention in the provider console, and this sentence then says "read on <date> by the owner". Read it again after any
plan change. Until then, let `wrangler d1 time-travel info` (§2) say whether the instant you need is reachable.

**Use Time Travel unless you cannot.** It is faster, loses less, needs no new
resource, and cannot silently move the data out of the EU. The export path is
for the two cases Time Travel does not cover: damage older than 30 days, and a
database that is gone rather than wrong.

---

## 2. Time Travel

Verified against the wrangler on this repo's lockfile (**4.131.0**) by reading
its own `--help`, not from memory:

```
wrangler d1 time-travel info <database>      # where can I go back to
wrangler d1 time-travel restore <database>   # go there
    --bookmark   <bookmark>
    --timestamp  <unix seconds | RFC3339>    # within the plan's window (§1)
    --json
```

**`<database>` is positional and it is the database being restored.** There is
no target argument: the command acts on that database, in place, remotely.
That single fact is why this path keeps the EU jurisdiction — nothing is
created, so nothing has to be re-requested.

### Before an in-place restore

A restore rewinds D1 only. Everything that can write or send keeps running unless it is stopped here. Steps marked
**no switch** have nothing on main that pauses them; they are listed in §8 as follow-ups.

1. **Stop releases.** Disable `.github/workflows/cloudflare-worker-deploy.yml` in GitHub Actions, reject a run that is
   waiting for approval, and let a run that is already publishing finish. A release applies migrations and puts the
   configuration in `wrangler.toml` back. Disable `.github/workflows/d1-migrate.yml` too: dispatched with `apply`, it
   writes the schema on its own. *Resume:* enable the workflow last, then dispatch it if the ledger is short.
2. **Pause the queues.** `wrangler.toml` declares four consumers. Delivery stops and messages stay on the queue:

   ```
   npx wrangler queues pause-delivery studioos-job-queue
   npx wrangler queues pause-delivery studioos-job-queue-dlq
   npx wrangler queues pause-delivery studioos-agent-queue
   npx wrangler queues pause-delivery studioos-agent-queue-dlq
   ```

   A batch already handed to the Worker runs to its end, which can take 15 minutes. Wait for it. *Resume:*
   `npx wrangler queues resume-delivery <name>` for each, after §8.
3. **Halt the agents.** Use the halt in `INCIDENT_RESPONSE.md` § "How fast a stop takes hold", and wait the minute it
   takes to reach everywhere. *Resume:* lift the halt after §8.
4. **Account for the scheduled tasks: no switch.** `[triggers]` in `wrangler.toml` fires every minute, and
   `scheduled()` in `cloudflare-worker/src/index.ts` drains `queue_jobs` first, then runs the sweeps and digests. No
   flag stops it. **`USE_CF_QUEUE` is not one:** it chooses where new jobs go, and the drain runs either way. So a
   restored `pending` job can run within a minute. Read `queue_jobs` for the period before you restore, and tell the
   incident commander which jobs would run again.
5. **Account for members: no switch.** The API has no maintenance mode, so members keep writing during the restore. What
   they write between the restore point and the restore is lost, and what they write after it is kept.
6. **Keep the undo bookmark** (step 3 below), then restore.

### Do it

1. **Fix the cause first.** A restore against a Worker still writing the bad
   data buys minutes. Roll the Worker back (`DEPLOY.md` §3) or disable the
   path, *then* restore.

2. **Find the instant.** Prefer the last known-good moment over a round number:

   ```
   npx wrangler d1 time-travel info studioos-db --json
   npx wrangler d1 time-travel info studioos-db --timestamp 2026-09-19T11:20:00.000Z --json
   ```

3. **Write down the bookmark you are leaving.** The state you are about to
   discard is itself a point in time, so a restore is undoable — but only if
   you recorded where you were. Take the bookmark for *now* before restoring.

4. **Restore.**

   ```
   npx wrangler d1 time-travel restore studioos-db --timestamp <instant>
   ```

5. **Check the ledger, not just the rows.** A restore moves the schema back
   too. If it lands before a migration that has since been applied, the Worker
   is now ahead of its schema — the failure mode `CLAUDE.md` warns about, from
   the other direction.

   ```
   npx wrangler d1 execute studioos-db --remote --command \
     "SELECT filename, applied_at FROM schema_migrations ORDER BY id DESC LIMIT 5;"
   ```

   If the ledger is short, the Worker is ahead of its schema now, so do not
   wait for §8: roll the Worker back to the build that matches the ledger
   (`DEPLOY.md` §3). The releases you stopped stay stopped until §8 is done.
   Then enable and dispatch the release, which applies the missing migrations.
   They are forward-only and additive, so re-applying is the normal path.

6. **Reconcile the providers (§8) before you resume anything you paused.**

7. **Smoke it**, then write the timeframe into `INCIDENT_RESPONSE.md`.

---

## 3. The nightly export

`backup-d1.yml` runs `wrangler d1 export` twice a day (02:10 and 14:10 UTC, D10258) and puts the file in R2 under
`studioos-backups`, keyed per database, with a manifest beside it (§5, D4558). A concurrency group keyed by the
database keeps two exports of it from overlapping; a run that arrives during an export waits and is not cancelled.

**The recovery point is the export's start** (`exported_at` in the manifest and heartbeat), not the run's creation or
start, which can precede it by over an hour while the job waits for a runner (1 h 19 min on 6 December 2026), and not
its completion or upload, which follow it. GitHub delivered the single 02:10 schedule 9 to 16 h late and later each
day, so 10 of the 16 gaps between export starts from 26 November to 13 December were over 24 h (largest
32 h 41 min 20 s). The second daily run is the second chance; the alert below measures the gap whatever GitHub delivers.

The hourly `ops-schedules` alert also reads the export step's start for the three newest successful backups
(`scripts/lib/backupRecoveryPoints.mjs`) and reports `backup_interval_exceeded` when the two newest recovery points
are more than 24 h apart, and `backup_rpo_warning` when the newest is more than 20 h old, before the RPO is missed. Its
message gives both in hours and minutes.
It runs in the `production-backup` environment, which has no reviewer, so it never waits for a person (D8754).
The hourly `ops-schedules` alert opens when no successful backup started in 26 hours, a run waits on an
approval, the schedule did not fire, or the run failed at its secret check.
It watches these jobs (`WATCHED` in `scripts/lib/opsScheduleHealth.mjs`). Each needs a created run within its
run window and a successful run within its success window, or the alert names `schedule_missed` or
`no_recent_success` (`backup_stale` for the backup) (D9052):

| Workflow | Job | Run window | Success window |
|---|---|---|---|
| `backup-d1.yml` | D1 backup | 26 h | 26 h |
| `magic-link-insert-probe.yml` | magic-link probe | 9 h | 24 h |
| `magic-link-probe.yml` | magic-link round trip | 9 h | 24 h |
| `pr-overlap.yml` | PR overlap | 12 h | 24 h |
| `admin-drift.yml` | admin drift | 8 days | 8 days |

The success windows are provisional: they follow the cadence GitHub delivered, not the cron text, and #9051's
re-measure replaces them. When runs sit `pending` for over an hour behind an older `waiting` run in the same
concurrency group (the two magic-link probes share one), the alert says `queued_behind` and names the waiting run's
id. Approve, reject or cancel that run; the queued runs then start.
`scripts/restore-d1.sh` imports one into a database you name. Since D5337 it
runs **the drill's own code** (`scripts/dr-restore-lib.sh`): the same manifest
check, chunked import and row-count comparison, so a green drill (§5) is
evidence that this script works.

### Before you run it: create the target

There is **no default target**: the old one, `studioos-db-preview`, is not in
the account. Create an empty, EU-resident database (§4):

```
npx wrangler d1 create studioos-db-restore --jurisdiction eu
npx wrangler d1 info studioos-db-restore --json    # expect "jurisdiction": "eu"
```

### Run it

From the primary backup in R2, or a local export with its
`.manifest.json` beside it (or named by `DR_MANIFEST_FILE`). Since D7127
each run writes its own key, `backup-<date>-<run id>-<attempt>.sql`, and
`heartbeat-d1.json` names the newest verified one; keys from before then
carry the date alone and still restore:

```
scripts/restore-d1.sh r2://studioos-backups/d1/studioos-db/backup-2026-11-09.sql studioos-db-restore
scripts/restore-d1.sh ./backup-2026-11-09.sql studioos-db-restore
```

From the independent encrypted copy (§7), with a **read** key for its bucket
and the owner's key file on a local disk for the run:

```
DR_SOURCE=independent \
DR_AGE_IDENTITY_FILE=/path/to/d1-recovery.key \
DR_COPY_ENDPOINT=https://… DR_COPY_BUCKET=… \
AWS_ACCESS_KEY_ID=… AWS_SECRET_ACCESS_KEY=… \
scripts/restore-d1.sh d1/studioos-db/daily/2026-11-07T08-12-00Z studioos-db-restore
```

It needs `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`, and `wrangler`,
`node` and `jq` on the path (`aws` and `age` too for the independent copy).

### What it does, in order

1. **Refuses the target by name** when it is missing or is production
   (`studioos-db`, or a name or id in `wrangler.toml`'s production tables).
2. **Fetches the backup and its manifest** into a private temp directory.
   - For the independent copy, it checks the ciphertext's sha256 against the
     copy manifest, then decrypts it with `age`.
   - `age` reads the key file where it is. The key is never copied or printed.
3. **Checks the backup against its manifest** (sha256, size, key, last
   migration known to this checkout). This happens before the target is read.
   - Any backup age is accepted (`DR_MAX_BACKUP_AGE_HOURS`, default 9600 h).
     An old export is what this path is for.
4. **Checks the target.** It must exist, report `jurisdiction: eu`, not carry
   production's id, and be empty. D1's own `_cf_` tables do not count.
   - **It does not truncate.** A populated target is refused, never cleared.
     There is no `--force`.
5. **Asks you to type the target's name.**
6. **Imports in chunks** (D523). The schema goes first, then the data with
   parent tables first and foreign-key cycles broken at a nullable column,
   then indexes, views and triggers. Each chunk is its own
   `wrangler d1 execute --remote --file`.
7. **Compares the table sets before any count** (D8531): the manifest's
   tables, the tables the export creates and the restored database's
   `sqlite_master`, by name. A table the manifest lists that the restore does
   not hold (**missing**) or one the restore holds that the manifest does not
   list (**extra**) stops it with `table_set_differs`, each named with its
   kind (`table`, `virtual table`, `rows only`, `restored as a view`).
   Engine-owned tables (`sqlite_*`, D1's `_cf_*`) are never missing or extra:
   `sqlite_sequence` is counted, and statistics (`sqlite_stat1`..`4`) are not
   restored or counted.
8. **Compares every counted table's row count** with the manifest. A count
   that cannot be read is **unreadable** (with wrangler's error codes); a
   different number is **mismatched**.

The backup, the plaintext and the chunks are removed on every exit. The script
prints names, counts, sizes, hashes and times only. It never prints a row, and
never prints wrangler's error text, which can quote a statement.

### When it stops

It exits non-zero and prints one `reason=<code>` line:

| Exit | Reasons |
| --- | --- |
| 1, before anything is imported | `target_unnamed`, `target_invalid`, `target_is_production`, `target_missing`, `target_not_eu`, `target_not_empty`, `target_unreadable`, `confirmation_mismatch`, `key_missing`, `point_invalid`, `copy_unconfigured`, `age_missing`, `tool_missing`, `source_invalid`, `source_missing` |
| 2, before anything is imported | `manifest_missing`, `manifest_invalid`, `key_mismatch`, `database_mismatch` (the manifest is another database's), `size_mismatch`, `sha256_mismatch`, `migration_unknown`, `stale` (more than `DR_MAX_BACKUP_AGE_HOURS` × 3600 s old), `exported_in_future` (stamped more than 300 s after now, D10259), `ciphertext_missing`, `ciphertext_mismatch`, `decrypt_failed` |
| 2, during the import | `split_failed`; `chunk_<n>_of_<total>` (the log names the tables that chunk writes, and their parents); `chunks_incomplete` |
| 3, after the import | `table_set_differs` (the log names each missing or extra table and its kind); `table_set_unreadable` (the restored table list could not be read); `row_counts_unreadable` (a count failed: the log names the table and wrangler's error codes); `row_counts_differ` (the log names the tables) |

After a failed import, the target is partly written. Delete it and create a
new one before trying again.

### After it passes

Point a preview Worker at the restored database and run the smoke suite. Then
cut production over by setting `database_id` in both `[[d1_databases]]` and
`[[env.production.d1_databases]]` in `wrangler.toml`, and deploy.

`INCIDENT_RESPONSE.md`'s RTO row covers this path: 4 hours, with the target
created first.

---

## 4. The hazard: a restore can silently leave the EU

**Production is EU-resident, and that fact lives nowhere in this repository.**
Read from the account: `studioos-db` reports `jurisdiction: eu`. Every other
database in the account reports `null`. `wrangler.toml` contains no
`jurisdiction` key at all.

A jurisdiction is fixed **when a database is created** and cannot be changed
afterwards. So:

```
npx wrangler d1 create studioos-db-restore                      # NOT EU-resident
npx wrangler d1 create studioos-db-restore --jurisdiction eu    # correct
```

Restore into the first and you have recovered the data into the wrong
jurisdiction, with no way to move it — you would have to create a third
database and import again.

`branch-provision.yml` passes `--jurisdiction` when it creates a branch
database, and the drill passes it for its throwaway. `restore-d1.sh` never
creates a database: the operator creates the target with the flag, and the
script refuses a target that does not report `jurisdiction: eu` (D5337).

**Verify after creating, before importing:**

```
npx wrangler d1 info studioos-db-restore --json    # expect "jurisdiction": "eu"
```

---

## 5. What the monthly drill does and does not prove

`dr-drill.yml` runs `dr-drill.sh` on the 1st at 06:00 UTC: it reads the latest
backup's key from `heartbeat-d1.json`, creates a throwaway EU database, imports
the backup, counts rows and tables, and deletes the database, on failure too.
Every run writes `drill-d1.json` to the backups bucket, pass or fail, and HQ's
Security page reads it (D263). Since D5337 it fetches, verifies, imports and
compares through `scripts/dr-restore-lib.sh`, the same code `restore-d1.sh`
runs, so the two paths cannot drift. Only the target differs: the drill
creates and deletes a throwaway; the operator names one.

**Until D263 it had never reached the import.** The four runs from June to
September 2026 failed before it: two on unset secrets, one at the preflight,
one with no runner. A run with the secrets set would have failed too, on
`wrangler r2 object list`, which wrangler 4.131 does not have. Read the
Security page, or `drill-d1.json`, for what the last run actually did.

When a run passes, it proves the backup is present, recent and importable. It
does **not** prove the restore lands in the right jurisdiction, and
until D167 it created its throwaway database with no `--jurisdiction`, so it
was quietly exercising the wrong shape every month. The create now carries the
flag, which makes the drill rehearse what a real recovery must do.

**No run has passed yet.** The 2026-11-01 run imported 274 of 276 chunks and
failed at chunk 275 with `SQLITE_CONSTRAINT_FOREIGNKEY` (run 41307767798).
The cause was a foreign-key cycle between `legal_documents` and `vc_funds`
(one row each, pointing at each other): the splitter could not order it, and
`PRAGMA defer_foreign_keys` does not hold across the statements of a remote
`--file` import. The splitter now inserts one side with the back-edge column
NULL and restores it with an `UPDATE` after every INSERT, so each statement
passes immediate FK checks (`cycle_edges_broken` in the split summary; a cycle
with no nullable back-edge is still counted as `cyclic_tables`).

**Since D4558 the drill restores only a backup its manifest vouches for.**
`backup-d1.yml` writes `<key minus .sql>.manifest.json` beside each export,
holding sha256, size, the export's start time, every table's row count and the
last migration. The drill checks the backup against it before creating any
database, and compares every restored table's row count after. A missing or
stale manifest, a mismatch, or a migration the checkout does not know ends the
drill red, with the reason in `drill-d1.json`. A failed chunk now names the
tables it writes. The marker records the recovery point, its age and the
drill's duration: the RPO and RTO the drill actually measured.

**Run 7 (2026-11-20, D8531).** Attempt 2 of run 44774210223 imported all
460 chunks and passed the smoke checks, then stopped on `row_counts_unreadable`
with "a table in the manifest is missing from the restore". That message was
a guess the code made; it never looked. Rebuilt offline (a fresh schema from
the migrations, exported in `wrangler d1 export`'s shape, manifested, split,
imported, compared), the table sets agree, and the failing query was the
count itself: it joined 40 `COUNT(*)` terms with `UNION ALL`, and D1 refuses
a compound SELECT of more than five terms ("too many terms in compound
SELECT", reproduced on wrangler's local D1). #7919 already counts with scalar
subqueries. The same rebuild found the object kinds the manifest lists as
tables but the export never creates: `sqlite_sequence` and, once the source
has run `ANALYZE` or `PRAGMA optimize`, `sqlite_stat1` (the export writes
`ANALYZE sqlite_schema;` and the rows, and the replay stopped on "no such
table: sqlite_stat1"). The splitter now drops the statistics, and the
comparison treats both as engine-owned. See D8531.

**Three results, and "proven" needs the file restore (D8531).** `drill-d1.json`
and the job summary record apart:

| Field | What it says |
| --- | --- |
| `correctness` | `passed`, `failed` or `incomplete`, with its `code` (the failing reason) and the `table_set` (missing, extra, unreadable, mismatched: names only) |
| `recovery_point_age` | the RPO: the restored point's age in seconds, the 24 h target, met or missed |
| `recovery_time` | the RTO: the run's duration, the 4 h target, met or missed; not measured when the restore failed |
| `cleanup` | `confirmed`, `failed`, `unconfirmed` or `not_needed`, and the throwaway database's name: whether this run deleted what it created (D8531 part 2) |
| `file_drill` | `passed`, `failed` or `not run`: the `independent-file-drill` job of the same run |
| `recovery_proven`, `verdict` | proven only when the D1 restore and the file drill both passed and the cleanup is `confirmed`; a run with the file drill skipped says "D1 only: not proven" |

A met timing target never turns a failed correctness check into a pass. The
file drill runs only with `FILE_DR_PREVIEW_ENABLED=true` (an owner decision),
so until then every passing run says "D1 only: not proven".

**Cleanup before proof, and an interrupted run stays incomplete (D8531 part
2).** A correct restore whose throwaway database could not be deleted exits 4
(`cleanup_failed`): correctness stays `passed` and RPO and RTO stay as
measured, but the run is `failed` on HQ and not proven. A cancel (SIGINT) or a
step timeout (SIGTERM) runs the same cleanup and writes `incomplete`, exit 130
or 143; RTO is not measured. Just before it creates the database, the drill
writes a provisional marker (exit code 5, `no_terminal_result`), so a runner
lost outright leaves "incomplete: no terminal result", never an earlier run's
proof. While a drill is running, HQ therefore reads the last run as failed;
that is the provisional marker, and it is replaced when the run ends. A
`failed` or `unconfirmed` cleanup is the operator's cue for the next section.

It also does not exercise Time Travel at all — Time Travel needs no backup
file and cannot be drilled against a throwaway database, because it only ever
acts on the real one.

---

## 6. Related

- `DEPLOY.md` §3 — the Worker rollback this runbook is the other half of.
- `DEPLOY.md` §4 — a migration that fails mid-deploy, which is a different
  problem from data that is wrong.
- `INCIDENT_RESPONSE.md` — severity, comms, and the RTO/RPO commitments this
  runbook corrects.

---

## 7. The independent encrypted copy (D4558)

The owner's answers on #4558 (2026-11-07, A on Q1–Q4) set the targets and the
copy:

- **RPO 24 h**, from the export's real start. **RTO 4 h** for an export
  restore. The drill's marker records both targets, `rpo_met` and `rto_met`,
  and a passing run that misses one pages. A backup more than 30 h old fails
  the drill: the 24 h cadence plus GitHub's scheduling delay. Since D10258
  the export runs twice a day, and the hourly `ops-schedules` alert measures
  the gap between export starts against the 24 h RPO itself (§3); the
  drill's 30 h bound is unchanged.
- **Two limits, kept apart (D10259).** The 30 h limit decides whether the
  drill restores a point at all; the 24 h RPO is only reported (`rpo_met`)
  and pages when missed. Both the primary manifest and the independent
  copy's heartbeat are aged by one rule, `recoveryPointAge` in
  `scripts/d1-backup-manifest.mjs`: the signed age in whole seconds, stale
  above `limit × 3600` s, and refused as `exported_in_future` (primary) or
  `independent_copy_future` (independent heartbeat) when stamped more than
  300 s ahead of now. The heartbeat must also be `kind: d1_independent` with
  a `d1/studioos-db/daily/<point>` key, or the drill fails with
  `independent_copy_missing`. The owner-run modes keep their own limit (9,600 h
  for `DR_SOURCE=independent` and `restore-d1.sh`).
- **The copy:** an S3-compatible bucket with object lock in compliance mode,
  in an account **outside the production Cloudflare account**.
  `backup-d1.yml` writes to it with a write-only key.
- **The key:** each export is encrypted on the runner with `age` to the
  owner's **public** key. The private key never reaches CI.
- **Retention:** 35 daily and 12 monthly recovery points.
  This is the **independent copy's** retention only. The primary nightly
  export in `studioos-backups` has its own lock and lifecycle (365 days in
  the `backup-d1.yml` header and `INCIDENT_RESPONSE.md` § Backups), set in
  the Cloudflare dashboard. No code here sets or checks either period, so
  both are decision basis until the live settings are inspected
  (`PROCESSING_AND_RETENTION_5510.md` §4.1, #5510).

Until the owner finishes step 1 below, `DR_SECOND_COPY_ENABLED` is unset and
nothing is copied. An open `ops-schedules` alert carries "no independent
copy" while the newest successful run made none; that line alone never opens
the alert (D10442). Once the owner lands D10442's summary step, each backup
run's job summary also says "Independent copy: written and read back" or
"No independent copy: …".

### 7.1 Owner: provisioning, once

1. **Open the account.** Create a storage account that production's Cloudflare
   account and its API tokens cannot administer: a separate Cloudflare
   account's R2, or another S3-compatible provider. Before choosing, check in
   that provider's current documentation that it supports object lock in
   compliance mode and conditional writes (`If-None-Match`).
2. **Create the bucket** with versioning and object lock on, in compliance
   mode, with a default retention of **35 days**. Add lifecycle rules:
   - expire `d1/*/daily/` objects after 35 days;
   - keep `d1/*/monthly/` 365 days, by setting a 365-day retention on that
     prefix or a rule the provider offers for it.
3. **Make a write-only key** that can only put objects and read their metadata
   (`PutObject`, `HeadObject`) in that bucket. It must not be able to delete,
   list or read object content. Store it in the `production-backup` environment secrets
   `DR_COPY_ACCESS_KEY_ID` and `DR_COPY_SECRET_ACCESS_KEY` (D8754; the drill still reads its own keys in `production-ops`).
4. **Make the owner's key, offline:** `age-keygen -o d1-recovery.key`.
   - Keep the file on two offline media in two places, never in the
     repository, a CI secret or the copy's bucket.
   - Put its **public** line (`age1…`) in the repository variable
     `DR_AGE_RECIPIENT`.
5. **Set the repository variables** `DR_COPY_ENDPOINT` (an `https://` origin),
   `DR_COPY_BUCKET` and, if needed, `DR_COPY_REGION`. Then set
   `DR_SECOND_COPY_ENABLED` to `true`.

   From the next run, `backup-d1.yml` puts each export under
   `d1/<db>/daily/<recovery point>/` (`backup.sql.age` and `manifest.json`),
   and, until the month has a complete point, also under
   `d1/<db>/monthly/<YYYY-MM>/<recovery point>/`. Once that pair has passed its
   check, `d1/<db>/monthly/<YYYY-MM>/kept.json` names it, and later days copy
   only their daily point (D10261). A month a run left half written keeps the
   broken pair under object lock, and the next day writes a complete one beside
   it. The script prints `monthly: kept`, `monthly: stored <prefix>` or
   `monthly: incomplete …` before the daily point. It exits 4 when the daily
   point is complete and the monthly copy is not, so the workflow can write the
   daily heartbeat and still alert. The workflow writes
   `heartbeat-d1-independent.json` to the primary bucket. The monthly drill then
   fails if that heartbeat is missing or older than 30 h.

### 7.2 Owner: rotating or recovering the key

- **Rotate:** make a new key as in 7.1 step 4 and replace `DR_AGE_RECIPIENT`.
  Keep the old private key for as long as copies made with it are retained,
  which is 12 months. Each copy manifest names the recipient it was encrypted
  to.
- **Lost key:** copies made to it cannot be read by anyone, Axal included.
  Make a new key at once. The primary R2 backups and Time Travel are
  unaffected.

### 7.3 Owner: the drill of the independent copy

Run it from a checkout, with the private key on a local disk only for the
run:

```bash
DR_SOURCE=independent \
DR_INDEPENDENT_POINT=d1/studioos-db/daily/2026-11-07T08-12-00Z \
DR_AGE_IDENTITY_FILE=/path/to/d1-recovery.key \
DR_COPY_ENDPOINT=https://… DR_COPY_BUCKET=… \
AWS_ACCESS_KEY_ID=… AWS_SECRET_ACCESS_KEY=… \
CLOUDFLARE_API_TOKEN=… CLOUDFLARE_ACCOUNT_ID=… \
bash scripts/dr-drill.sh
```

- **Credentials:** the `AWS_*` key is a **read** key for that bucket, made for
  the drill and revoked after it. The write-only CI key cannot read.
- **What the drill does:**
  - checks the ciphertext against its manifest;
  - decrypts it;
  - verifies the export against its manifest;
  - restores it into a throwaway EU database, compares every table's row
    count, and deletes the database;
  - writes `drill-d1.json` with `copy: "independent"`.
- **A failure is named in the marker's `reason`:** `decrypt_failed` (the wrong
  key), `ciphertext_mismatch` or `key_missing`. It always happens before any
  database is created.
- The script never prints or copies the key file. Delete it from the disk
  afterwards.

### Drill count limits and interrupted cleanup (D7917)

The shared restore path counts up to 40 tables with scalar subqueries in one
SELECT, avoiding D1 compound-SELECT limits. A refused or incomplete batch falls
back to individual table queries; mismatched or unreadable tables still fail.

The scheduled drill records its unique run/attempt database name before creation
and reserves a bounded always-cleanup step. A successful script cleanup removes
the record; interruption or failed deletion leaves it for the workflow fallback.
Only that exact run/attempt database is eligible for deletion. If the runner is
lost, cleanup is cancelled, or deletion is unconfirmed, an operator must verify
the throwaway resource and clean it up; a restore pass is not teardown evidence.
The old orphan reported on #7917 requires separate owner dashboard cleanup.

---

## 8. Effects that outlived the restored point

A restore takes D1 back. It does not take back a payment, a post or a queued message. So a restored row can say
`pending` or "not sent" for something the provider already did, and a retry would do it twice.

**The rule: a restored row that reads "not sent" is settled from the provider's record, never by sending again.**

Work the tables in this order: money first, then the jobs that act on it, then what members published. Keep everything
from "Before an in-place restore" (§2) stopped until the last row is settled. The hold is only partial: the queues can be
paused, but the every-minute drain and the API cannot.

| Order | Table | What a restored row can wrongly say | The record that settles it | Read that compares them |
| --- | --- | --- | --- | --- |
| 1 | `orders` | `pending`, though the card was charged | The PaymentIntent in Stripe; its metadata carries `order_ref` | `GET /api/admin/stripe/reconciliation` (`cloudflare-worker/src/services/stripeReconciliation.ts`) counts events with no receipt, for the last 72 hours. It names no order. Per order: `none yet` |
| 2 | `incorporations` | `pending_payment`, though the fee was paid, or no row at all | The PaymentIntent or invoice in Stripe | The same count. Per order: `none yet` |
| 3 | `queue_jobs` | `pending`, though the job finished | What the job made: the email at the mail provider, the filing, the document | `none yet` |
| 4 | `job_idempotency` | No claim, so a message delivered again runs again | The same, per job | `GET /api/admin/unresolved-operations` (`cloudflare-worker/src/services/unresolvedOperations.ts`) lists claims with no result. A claim the restore removed is not listed: `none yet` |
| 5 | `connector_flow_steps` | `pending` or `running`, though the step ran | The connected service's own record. On main the only recipe is a demo that sends nothing | The same route lists steps whose lease has passed. Against the service: `none yet` |
| 6 | `publish_sends` | `ready`, or no row, though the post is live | The post on the service | `checkSend` in `cloudflare-worker/src/services/publishCore.ts` takes only a send in `unknown`, and no provider on main implements the lookup it needs. So look at the service by hand: `none yet` |

### Settling the money rows

A paid order is completed by the Stripe event, not by charging again. The restore also removed the receipt in
`stripe_webhook_events`, so the event counts as new and its handler runs. Resending the original event can finish the
order, but only after you have checked that the order is still the same one.

**Check the owner before you resend an incorporation payment.** The handler
(`recordPaidIncorporationFromPaymentIntent` in `cloudflare-worker/src/services/incorporations.ts`) finds the order by its
id alone, and a restore rewinds the ids. If the paid order was removed and a later order was given its id, the event
marks **another member's order paid** and starts its filing. So for each PaymentIntent:

1. In Stripe, read `incorporation_id` and `user_id` from the PaymentIntent's metadata.
2. In D1, read `id`, `user_id`, `status`, `stripe_payment_intent` and `created_at` from `incorporations` for that id.
3. **Resend only if** the row exists, its `user_id` is the one in Stripe, its `created_at` is before the payment, and its
   `stripe_payment_intent` is empty or is this PaymentIntent.
4. **Otherwise never resend it.** Record the payment for a person to settle. That includes a missing row: the id can be
   given to a new order at any time.

Stripe also retries by itself an event the endpoint did not accept, for days. So do step 2 for every incorporation paid
between the restore point and now, not only for the ones you would resend.

For `orders`, match the row by the PaymentIntent's `order_ref`. When it matches, resend `payment_intent.succeeded` or
the invoice event to the production endpoint. That marks the order paid and sends its confirmation again. If the row is
gone, record the payment for a person to settle.

### What Stripe's duplicate protection does not cover

Stripe replays its first answer to a repeated idempotency key for 24 hours (`cloudflare-worker/src/util/stripeKey.ts`).
After a restore that is not enough:

- **After 24 hours** Stripe treats the same key as a new request.
- **A plan change key** carries a ten-minute window. A press after the window sends a new key.
- **An incorporation key is built from the order's id.** `cloudflare-worker/src/routes/legal.ts` creates a new pending
  order for each request, so a member who presses again gets a new key and Stripe sees a new request.
- **A restore also rewinds the ids.** A new incorporation order can be given the id of one the restore removed. Within 24
  hours its key matches the lost order's, so Stripe refuses it or returns the lost order's invoice. Do not take
  incorporation payments in that time until the ids have been checked. No switch closes that route alone.

### Other stores do not move

R2 files, Workers KV and Durable Objects stay at the present. A file can exist with no row, and a counter can be ahead of
its table. Neither is a reason to write to D1 by hand.

### Follow-ups for Session 1

Each is a `none yet` or "no switch" above:

1. A switch that holds the `scheduled()` work, the `queue_jobs` drain first.
2. A maintenance mode that refuses writes, or at least new payments.
3. A read that lists each order and incorporation Stripe says is paid and D1 does not.
4. A read that sets `queue_jobs` and `job_idempotency` against what each job made.
5. A provider lookup (`findPublished`) for at least one publish target, and a way to check a send that is not `unknown`.
6. A step that moves the incorporation ids past the highest one Stripe has seen.
7. A check in `recordPaidIncorporationFromPaymentIntent` that the order's member is the one in the PaymentIntent's
   metadata. Until it exists, the check above is the only thing that stops a payment settling another member's order.
