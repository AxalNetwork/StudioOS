#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# scripts/dr-drill.sh — Task #5 (IE)
#
# Disaster-recovery drill. Reads the latest nightly backup's key from the
# export's heartbeat, provisions a throwaway EU D1 database, downloads the
# backup from R2, imports it, smoke-checks the restored rows and tables,
# deletes the throwaway, and pages on-call on failure.
#
# D263 — EVERY EXIT WRITES `drill-d1.json` to the backups bucket (at, outcome,
# duration_s, source, step, exit_code, backup_key, run_id), from the EXIT
# trap, pass or fail. That marker is what HQ's Security page reads
# (services/backup.ts readRestoreDrill). Writing it never changes the
# drill's exit code.
#
# Intended to run monthly via the GitHub Actions workflow
# `.github/workflows/dr-drill.yml`. Can also be invoked manually.
#
# Required env:
#   CLOUDFLARE_ACCOUNT_ID   — accountId (from wrangler whoami)
#   CLOUDFLARE_API_TOKEN    — token with D1:edit + R2:read/write (+ Workers:edit
#                             only if DR_DRILL_PREVIEW=1)
#   PAGER_WEBHOOK_URL       — optional. Slack/Opsgenie/PD webhook for failure.
#   DRILL_SOURCE            — optional. `gha` from the workflow; `manual` otherwise.
#   GITHUB_RUN_ID           — optional. Recorded in the marker when present.
#
# Exit codes:
#   0  drill green
#   1  setup failure (couldn't list backups, etc.)
#   2  restore failed (or the backup does not match its manifest)
#   3  smoke tests failed
#
# D4558 — THE BACKUP MUST MATCH ITS MANIFEST. backup-d1.yml writes
# `<key minus .sql>.manifest.json` beside each export (scripts/d1-backup-manifest.mjs):
# sha256, size, the export's start time, every table's row count and the
# last migration. The drill reads it, downloads the backup and checks it
# BEFORE creating any database, and fails closed on a missing or stale
# manifest, a size or sha256 mismatch, or a migration this checkout does
# not know. After the restore it compares every table's row count with the
# manifest. The marker records the recovery point and its age (the RPO this
# drill saw) and the duration (its RTO). Every line is a name, a count, a
# hash or a time; backup content is never printed.
#
# D4558, THE OWNER'S TARGETS (2026-11-07): RPO 24 h from the export's real
# start, RTO 4 h for an export restore. The marker records both targets and
# whether this run met them; a miss pages. A backup older than
# DR_MAX_BACKUP_AGE_HOURS (default 30: the 24 h cadence plus GitHub's
# scheduling delay) fails the drill.
#
# THE INDEPENDENT COPY. With DR_SECOND_COPY_ENABLED=true the scheduled drill
# also reads `heartbeat-d1-independent.json` and fails when the copy is
# missing or stale. DR_SOURCE=independent is the OWNER-RUN drill of that copy
# (the owner holds its key): it fetches DR_INDEPENDENT_POINT (a
# `…/daily/<point>` or `…/monthly/<YYYY-MM>` prefix) from DR_COPY_ENDPOINT /
# DR_COPY_BUCKET with a read credential, checks the ciphertext's sha256,
# decrypts it with DR_AGE_IDENTITY_FILE, and restores it through the same
# verification, chunked import and row-count comparison. The identity file
# is read by `age` only, and never copied or logged.
#
# D5337 — ONE RESTORE PATH. Fetching a backup and its manifest, the
# independent copy's check and decryption, the manifest check, the chunked
# import and the row-count comparison live in scripts/dr-restore-lib.sh, and
# scripts/restore-d1.sh (the operator's restore) runs the same functions. What
# stays here is the drill's own: the heartbeat, the throwaway database, the
# smoke checks, the marker and the pager. A stale backup pages `rpo_breach`
# from the EXIT trap.
#
# D8531 — THREE RESULTS, AND "PROVEN" NEEDS THE FILE RESTORE. No drill run
# had ever passed: run 7 (2026-11-20) imported every chunk and then stopped
# on a row-count query whose failure was blamed on "a table missing from the
# restore" without looking. Now the restored table set is compared with the
# manifest's and the export's BEFORE any count (dr_compare_tables:
# table_set_differs names each missing or extra table and its kind), and the
# marker and the job summary keep three results apart: `correctness` (pass or
# fail, with its code), `recovery_point_age` (RPO) and `recovery_time` (RTO,
# measured only when the restore passed). A met timing target never turns a
# failed correctness check into a pass. `file_drill` is `passed`, `failed` or
# `not run` (FILE_DRILL_RESULT, the workflow's independent-file-drill job
# result), and recovery counts as proven only when the D1 restore and the
# file drill both passed in the same run; otherwise the verdict says
# "D1 only: not proven" or why not.
#
# D8531 part 2 — PROOF WAITS FOR THE CLEANUP, AND AN INTERRUPTED RUN STAYS
# INCOMPLETE. S39's review (2026-12-08) found that a correct restore with a
# passed file drill published `recovery_proven: true` even when deleting this
# run's throwaway database failed: the delete only logged a warning. Now the
# EXIT trap records `cleanup` (`confirmed`, `failed`, `unconfirmed` or
# `not_needed`) before the marker is written, and only a `confirmed` cleanup
# can stand behind a proof. A correct restore whose cleanup failed exits 4
# (`cleanup_failed`): correctness stays `passed`, RPO and RTO stay as
# measured, and the verdict says the deletion was not confirmed. SIGINT and
# SIGTERM (GitHub's cancel and step timeout) end the run as `incomplete`,
# never `failed` and never proven, after the same cleanup. Just before it
# creates a database, the drill publishes a provisional marker (exit_code 5,
# `no_terminal_result`), so a run killed outright cannot leave an earlier
# run's "proven" standing as the latest word. The exact-run fallback in the
# workflow (scripts/dr-drill-cleanup.sh, D7917) still retries the delete; it
# never upgrades this run's marker.
#
# Exit codes 4 and 5 (D8531 part 2):
#   4  the restore was correct, but this run's throwaway database was not
#      confirmed deleted
#   5  no terminal result recorded (the provisional marker only; the script
#      itself never exits 5)
#   130 / 143  interrupted by SIGINT / SIGTERM; the marker says `incomplete`
# ---------------------------------------------------------------------------
set -euo pipefail

DRILL_PREFIX="dr-drill-$(date -u +%Y%m%d%H%M)"
if [[ -n "${DR_DRILL_DB_FILE:-}" ]]; then
  [[ "${GITHUB_RUN_ID:-}" =~ ^[1-9][0-9]*$ && "${GITHUB_RUN_ATTEMPT:-}" =~ ^[1-9][0-9]*$ ]] || { echo 'Invalid drill run identity' >&2; exit 1; }
  DRILL_PREFIX="${DRILL_PREFIX}-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}"
fi
TARGET_DB="${DRILL_PREFIX}-db"
BUCKET="${BACKUP_BUCKET:-studioos-backups}"
PAGER_WEBHOOK_URL="${PAGER_WEBHOOK_URL:-}"
DRILL_SOURCE="${DRILL_SOURCE:-manual}"
STARTED_EPOCH=$(date -u +%s)
STARTED_AT=$(date -u +%FT%TZ)
LATEST_KEY=""
DB_CREATED=0
# D8531 part 2: create started (its outcome unknown until DB_CREATED=1), the
# cleanup's result, a preview worker left behind, and the signal that ended
# the run, if one did.
DB_CREATE_STARTED=0
CLEANUP="not_needed"
PREVIEW_LEFT=0
INTERRUPTED=""
SOURCE="${DR_SOURCE:-primary}"
[[ "${SOURCE}" == "primary" || "${SOURCE}" == "independent" ]] || { echo "[dr-drill] FATAL: DR_SOURCE is primary or independent" >&2; exit 1; }
# An owner choosing an older recovery point of the independent copy is not a stale backup.
MAX_AGE_HOURS="${DR_MAX_BACKUP_AGE_HOURS:-$([[ "${SOURCE}" == "independent" ]] && echo 9600 || echo 30)}"
RPO_TARGET_S=86400
RTO_TARGET_S=14400
RECOVERY_POINT=""
BACKUP_SHA=""
MIGRATION=""
TABLES=0
FAIL_REASON=
# D8531: the independent-file-drill job's result, as GitHub reports it.
case "${FILE_DRILL_RESULT:-}" in
  success) FILE_DRILL="passed" ;;
  failure) FILE_DRILL="failed" ;;
  *) FILE_DRILL="not run" ;;
esac
REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# D5337: fetch, verify, chunked import and row-count comparison are shared
# with scripts/restore-d1.sh, the operator's restore, so the drill proves it.
# shellcheck source=scripts/dr-restore-lib.sh
. "${REPO_ROOT}/scripts/dr-restore-lib.sh"

log() { echo "[dr-drill] $*"; }
utc_epoch() { jq -ner --arg stamp "$1" '$stamp | fromdateiso8601'; }

# D5317: independent objects preserve overlapping runs. Invert the epoch so
# the bucket's ascending key order starts with the newest run.
write_history() {
  local marker="$1" prefix="drill-d1-history/" key listed expired
  key=$(printf '%s%012d-%s-%s.json' "$prefix" "$((999999999999 - STARTED_EPOCH))" "$$" "$(basename "$marker")")
  if ! wrangler r2 object put "${BUCKET}/${key}" --file "$marker" --content-type application/json --remote; then
    log "WARN: could not record drill history"
    return
  fi
  if [[ ! "${CLOUDFLARE_ACCOUNT_ID:-}" =~ ^[a-fA-F0-9]{32}$ || ! "$BUCKET" =~ ^[a-z0-9-]{3,64}$ || -z "${CLOUDFLARE_API_TOKEN:-}" ]]; then
    log "WARN: drill history retention could not be checked"
    return
  fi
  if ! listed=$(printf 'Authorization: Bearer %s\n' "$CLOUDFLARE_API_TOKEN" |
      curl --fail --silent --max-time 15 --header @- --get \
        --data-urlencode "prefix=$prefix" --data-urlencode 'per_page=1000' \
        "https://api.cloudflare.com/client/v4/accounts/${CLOUDFLARE_ACCOUNT_ID}/r2/buckets/${BUCKET}/objects") ||
      ! expired=$(jq -er '
        if .success == true and (.result | type) == "array"
        then [.result[].key | strings | select(test("^drill-d1-history/[0-9]{12}-[0-9]+-drill-marker\\.[A-Za-z0-9]+\\.json$"))] | sort | .[12:] | join("\n")
        else error("invalid R2 object list") end' <<< "$listed" 2>/dev/null); then
    log "WARN: drill history retention could not be checked"
    return
  fi
  while IFS= read -r key; do
    [[ -n "$key" ]] || continue
    wrangler r2 object delete "${BUCKET}/${key}" --remote ||
      log "WARN: could not prune an older drill history record"
  done <<< "$expired"
}

page() {
  local msg="$1"
  log "PAGE: $msg"
  if [[ -n "${PAGER_WEBHOOK_URL}" ]]; then
    curl -fsS -X POST -H 'Content-Type: application/json' \
      -d "$(jq -nc --arg t "DR DRILL FAILED: $msg" '{text:$t}')" \
      "${PAGER_WEBHOOK_URL}" >/dev/null || log "pager webhook delivery failed"
  fi
}

# D263 — the marker. Built with `jq -n` so no value is interpolated into
# JSON by hand, and written the way backup-d1.yml writes its heartbeat. A
# failed write is logged and never changes the drill's exit code.
#
# D8531 part 2: `rc` is the exit code; `restore_rc` is the drill's own result
# before any cleanup changed it, which is what correctness reads. The third
# argument `provisional` writes the pre-create marker: only drill-d1.json, no
# history and no summary, and it says no terminal result is recorded yet.
write_marker() {
  local rc="$1" restore_rc="${2:-$1}" mode="${3:-final}" outcome="failed" marker
  [[ "$rc" -eq 0 && "$mode" == "final" ]] && outcome="passed"
  marker="$(mktemp "${TMPDIR:-/tmp}/drill-marker.XXXXXXXX")" || return
  if jq -n \
      --arg at "${STARTED_AT}" \
      --arg outcome "${outcome}" \
      --argjson duration_s "$(( $(date -u +%s) - STARTED_EPOCH ))" \
      --arg source "${DRILL_SOURCE}" \
      --arg step "${STEP:-unknown}" \
      --argjson exit_code "${rc}" \
      --arg backup_key "${LATEST_KEY}" \
      --arg run_id "${GITHUB_RUN_ID:-}" \
      --arg recovery_point "${RECOVERY_POINT}" \
      --arg sha256 "${BACKUP_SHA}" \
      --arg migration "${MIGRATION}" \
      --argjson tables "${TABLES}" \
      --arg reason "${FAIL_REASON}" \
      --argjson started "${STARTED_EPOCH}" \
      --arg copy "${SOURCE}" \
      --argjson rpo_target_s "${RPO_TARGET_S}" \
      --argjson rto_target_s "${RTO_TARGET_S}" \
      --argjson table_set "${TABLE_SET}" \
      --arg file_drill "${FILE_DRILL}" \
      --argjson restore_rc "${restore_rc}" \
      --arg mode "${mode}" \
      --arg cleanup "${CLEANUP}" \
      --arg database "$([[ "${DB_CREATE_STARTED}" -eq 1 ]] && printf '%s' "${TARGET_DB}")" \
      --arg interrupted "${INTERRUPTED}" \
      '($recovery_point != "") as $has_point
      | (if $has_point then ($started - ($recovery_point | fromdateiso8601)) else null end) as $age
      | ($mode == "provisional" or $interrupted != "") as $incomplete
      | (($incomplete | not) and $restore_rc == 0) as $correct
      | (if $correct then "passed" elif $incomplete then "incomplete" else "failed" end) as $result
      | (if $correct then null
         elif $mode == "provisional" then "no_terminal_result"
         elif $interrupted != "" then "interrupted_\($interrupted | ascii_downcase)_at_\($step)"
         elif $reason != "" then $reason else "exit_\($restore_rc)_at_\($step)" end) as $code
      | ($correct and $file_drill == "passed" and $cleanup == "confirmed") as $proven
      | {schema_version: 1, at: $at, outcome: $outcome, duration_s: $duration_s, source: $source, step: $step,
        exit_code: $exit_code,
        backup_key: (if $backup_key == "" then null else $backup_key end),
        run_id: (if $run_id == "" then null else $run_id end),
        recovery_point: (if $recovery_point == "" then null else $recovery_point end),
        recovery_point_age_s: (if $recovery_point == "" then null else ($started - ($recovery_point | fromdateiso8601)) end),
        sha256: (if $sha256 == "" then null else $sha256 end),
        migration: (if $migration == "" then null else $migration end),
        tables: (if $tables == 0 then null else $tables end),
        reason: (if $reason == "" then null else $reason end),
        copy: $copy, rpo_target_s: $rpo_target_s, rto_target_s: $rto_target_s,
        rpo_met: (if $recovery_point == "" then null else (($started - ($recovery_point | fromdateiso8601)) <= $rpo_target_s) end),
        rto_met: (if $correct then ($duration_s <= $rto_target_s) else null end),
        correctness: {result: $result, code: $code, step: $step, table_set: $table_set},
        recovery_point_age: {age_s: $age, target_s: $rpo_target_s, met: (if $has_point then ($age <= $rpo_target_s) else null end)},
        recovery_time: {duration_s: (if $correct then $duration_s else null end), target_s: $rto_target_s,
          met: (if $correct then ($duration_s <= $rto_target_s) else null end)},
        cleanup: {result: (if $mode == "provisional" then "pending" else $cleanup end),
          database: (if $database == "" then null else $database end)},
        file_drill: $file_drill,
        recovery_proven: $proven,
        verdict: (if $mode == "provisional" then "incomplete: this run has recorded no terminal result; nothing is proven"
          elif $interrupted != "" then "incomplete: the drill was interrupted at \($step) (\($interrupted)); nothing is proven"
          elif ($correct | not) then "not proven: the D1 restore failed (\($code))"
          elif $cleanup != "confirmed" then "not proven: this run’s throwaway database was not confirmed deleted (cleanup \($cleanup))"
          elif $proven then "proven: the D1 restore and the file drill both passed"
          elif $file_drill == "failed" then "not proven: the file drill failed"
          else "D1 only: not proven" end)}' > "${marker}"; then
    if [[ "$mode" == "provisional" ]]; then
      wrangler r2 object put "${BUCKET}/drill-d1.json" --file "${marker}" --content-type application/json --remote \
        || log "WARN: could not write the provisional drill marker (r2://${BUCKET}/drill-d1.json)"
      rm -f "${marker}" || true
      return 0
    fi
    write_summary "${marker}"
    wrangler r2 object put "${BUCKET}/drill-d1.json" --file "${marker}" --content-type application/json --remote \
      || log "WARN: could not write the drill marker (r2://${BUCKET}/drill-d1.json)"
    write_history "$marker"
  else
    log "WARN: could not build the drill marker"
  fi
  rm -f "${marker}" || true
}

# D8531 — the job summary: the three results apart, then the file drill and
# the verdict. Names, codes and times only. Skipped when not in Actions.
write_summary() {
  local marker="$1"
  [[ -n "${GITHUB_STEP_SUMMARY:-}" ]] || return 0
  jq -r '
    def or_na: if . == null then "not recorded" else tostring end;
    def met: if . == null then "not measured" elif . then "met" else "missed" end;
    "## DR drill\n",
    "| Result | Value |", "|---|---|",
    "| Restore correctness | \(.correctness.result)\(if .correctness.code then " (`\(.correctness.code)`)" else "" end) |",
    "| Recovery point age (RPO) | \(.recovery_point_age.age_s | or_na) s, target \(.recovery_point_age.target_s) s: \(.recovery_point_age.met | met) |",
    "| Recovery time (RTO) | \(.recovery_time.duration_s | or_na) s, target \(.recovery_time.target_s) s: \(.recovery_time.met | met) |",
    "| Throwaway database cleanup | \(.cleanup.result) |",
    "| File drill | \(.file_drill) |",
    "| Verdict | **\(.verdict)** |",
    (.correctness.table_set | to_entries[] | select(.value | length > 0) | "\n**\(.key)**: \(.value | join(", "))")
  ' "${marker}" >> "${GITHUB_STEP_SUMMARY}" 2>/dev/null || log "WARN: could not write the job summary"
}

# Single EXIT trap, set once and never cleared: it runs on success too, which
# is how a passing drill writes its marker. Captures `$?` BEFORE any cleanup so
# a failing `rm -rf` or delete can't mask the real failure code. `TMP` and the
# throwaway database are created later and may not exist at trap time.
TMP=""
on_exit() {
  local rc=$? restore_rc
  # D8531 part 2: a second signal must not cut the cleanup or the marker short.
  trap '' INT TERM
  set +e
  restore_rc=$rc
  if [[ "${DB_CREATE_STARTED}" -eq 1 ]]; then
    # A create that was interrupted may still have made the database, so the
    # delete is tried either way; only a delete that succeeds confirms it.
    if wrangler d1 delete "${TARGET_DB}" --skip-confirmation; then
      CLEANUP="confirmed"
      [[ -z "${DR_DRILL_DB_FILE:-}" ]] || rm -f "${DR_DRILL_DB_FILE}"
    elif [[ "${DB_CREATED}" -eq 1 ]]; then
      CLEANUP="failed"
      log "WARN: could not delete throwaway DB ${TARGET_DB}; the exact-run cleanup step retries it"
    else
      CLEANUP="unconfirmed"
      log "WARN: the create of ${TARGET_DB} was interrupted and its delete did not succeed; the exact-run cleanup step retries it"
    fi
  fi
  if [[ "${PREVIEW_LEFT}" -eq 1 ]]; then
    CLEANUP="failed"
  fi
  if [[ -n "${TMP}" && -d "${TMP}" ]]; then
    rm -rf "${TMP}" || log "WARN: tmp cleanup failed (${TMP})"
  fi
  # D8531 part 2: a correct restore whose cleanup was not confirmed is not a
  # passing run. Correctness, RPO and RTO keep the restore's own result.
  if [[ $restore_rc -eq 0 && "${CLEANUP}" != "confirmed" && "${CLEANUP}" != "not_needed" ]]; then
    rc=4
    FAIL_REASON="cleanup_failed"
  fi
  write_marker "$rc" "$restore_rc"
  # D4558: a passing run that missed a target still pages; the marker says which.
  if [[ $rc -eq 0 ]]; then
    local now_s age_s recovery_s
    now_s=$(date -u +%s)
    if [[ -n "${RECOVERY_POINT}" ]] && recovery_s=$(utc_epoch "${RECOVERY_POINT}"); then
      age_s=$(( STARTED_EPOCH - recovery_s ))
      [[ "${age_s}" -le "${RPO_TARGET_S}" ]] || page "rpo_target_missed: the restored recovery point was ${age_s} s old (target ${RPO_TARGET_S} s)"
    fi
    [[ $(( now_s - STARTED_EPOCH )) -le "${RTO_TARGET_S}" ]] || page "rto_target_missed: the drill took $(( now_s - STARTED_EPOCH )) s (target ${RTO_TARGET_S} s)"
  fi
  [[ "${FAIL_REASON}" == "stale" ]] && page "rpo_breach: the newest backup is older than ${MAX_AGE_HOURS} h"
  if [[ $rc -ne 0 ]]; then
    page "exit_code=$rc step=${STEP:-unknown}"
  fi
  exit $rc
}
trap on_exit EXIT
# D8531 part 2: GitHub's cancel and a step timeout send SIGINT/SIGTERM. The
# run ends `incomplete` through the same EXIT trap, so its cleanup still runs.
trap 'INTERRUPTED=INT; exit 130' INT
trap 'INTERRUPTED=TERM; exit 143' TERM

# ---------- 1. Find the latest backup -------------------------------
STEP="find_backup"
TMP=$(mktemp -d)
if [[ "${SOURCE}" == "primary" ]]; then
  # D263 — THE KEY COMES FROM THE EXPORT'S OWN HEARTBEAT. This used to run
  # `wrangler r2 object list`, a subcommand wrangler 4.131 does not have (only
  # get, put and delete are registered), and it threw wrangler's error away with
  # `2>/dev/null`; `set -e` then ended the script at the assignment, so the
  # empty-target check below was unreachable. backup-d1.yml writes the key it
  # just uploaded into heartbeat-d1.json, so that is where the drill reads it.
  log "reading the latest backup key from r2://${BUCKET}/heartbeat-d1.json"
  if ! HEARTBEAT=$(wrangler r2 object get "${BUCKET}/heartbeat-d1.json" --remote --pipe); then
    log "FATAL: could not read r2://${BUCKET}/heartbeat-d1.json"
    exit 1
  fi
  LATEST_KEY=$(printf '%s' "${HEARTBEAT}" | jq -r '.key // empty' 2>&1) || LATEST_KEY=""

  if [[ -z "${LATEST_KEY:-}" ]]; then
    log "FATAL: the heartbeat names no backup key"
    exit 1
  fi
  if ! [[ "${LATEST_KEY}" =~ ^d1/(studioos-db/)?backup-[0-9]{4}-[0-9]{2}-[0-9]{2}(-[0-9]{1,20}-[0-9]{1,4})?\.sql$ ]]; then
    log "FATAL: the heartbeat's key is not a D1 backup key: ${LATEST_KEY}"
    LATEST_KEY=""
    exit 1
  fi
  log "latest backup: ${LATEST_KEY}"

  # 1a. D4558: the independent copy, when it is on, must be there and fresh.
  if [[ "${DR_SECOND_COPY_ENABLED:-}" == "true" ]]; then
    # wrangler's error is kept (D263), in a file: a missing heartbeat is the finding, not noise.
    if ! INDEP=$(wrangler r2 object get "${BUCKET}/heartbeat-d1-independent.json" --remote --pipe 2>"${TMP}/indep.err") \
        || ! INDEP_AT=$(printf '%s' "${INDEP}" | jq -r '.exported_at // empty' 2>/dev/null) || [[ -z "${INDEP_AT}" ]]; then
      FAIL_REASON="independent_copy_missing"
      log "FATAL: the independent copy is enabled and has no heartbeat: $(head -c 300 "${TMP}/indep.err" 2>/dev/null)"
      exit 1
    fi
    if ! utc_epoch "${INDEP_AT}" > /dev/null 2>&1; then
      FAIL_REASON="independent_copy_missing"
      log "FATAL: the independent copy heartbeat has no valid UTC recovery point"
      exit 1
    fi
    # D10259: the heartbeat must be the independent copy's, naming a daily point of this database.
    INDEP_KIND=$(printf '%s' "${INDEP}" | jq -r '.kind // empty' 2>/dev/null || true)
    INDEP_KEY=$(printf '%s' "${INDEP}" | jq -r '.key // empty' 2>/dev/null || true)
    if [[ "${INDEP_KIND}" != "d1_independent" ]] || ! [[ "${INDEP_KEY}" =~ ^d1/studioos-db/daily/[0-9A-Za-z-]+$ ]]; then
      FAIL_REASON="independent_copy_missing"
      log "FATAL: the independent copy heartbeat is not a d1_independent daily point of studioos-db (kind '${INDEP_KIND:0:40}')"
      exit 1
    fi
    # D10259: the same freshness rule as the primary's manifest check, in whole
    # seconds (d1-backup-manifest.mjs recoveryPointAge), never whole hours.
    INDEP_AGE=$(dr_point_age "${INDEP_AT}" "${MAX_AGE_HOURS}")
    INDEP_STATE=$(printf '%s' "${INDEP_AGE}" | sed -n 's/.*state=\([a-z]*\).*/\1/p')
    INDEP_AGE_S=$(printf '%s' "${INDEP_AGE}" | sed -n 's/^age_s=\([-0-9]*\) .*/\1/p')
    case "${INDEP_STATE}" in
      fresh) ;;
      stale)
        FAIL_REASON="independent_copy_stale"
        log "FATAL: the independent copy's newest recovery point is ${INDEP_AGE_S} s old (limit $(( MAX_AGE_HOURS * 3600 )) s)"
        exit 1 ;;
      future)
        FAIL_REASON="independent_copy_future"
        log "FATAL: the independent copy's newest recovery point ${INDEP_AT} is stamped $(( -INDEP_AGE_S )) s in the future"
        exit 1 ;;
      *)
        FAIL_REASON="independent_copy_missing"
        log "FATAL: the independent copy heartbeat has no valid UTC recovery point"
        exit 1 ;;
    esac
    log "independent copy: newest recovery point ${INDEP_AT} (${INDEP_AGE_S} s old)"
  fi
else
  # The owner-run drill of the independent copy (dr-restore-lib.sh).
  dr_fetch_independent "${DR_INDEPENDENT_POINT:-}" "${DR_AGE_IDENTITY_FILE:-}" "${TMP}"
fi

# ---------- 1b. Verify it against its manifest (D4558) -------------
# Before any database exists: a backup its manifest does not vouch for is
# never restored. Staleness is measured from the manifest's export time, the
# real recovery point, not from the date in the key.
STEP="verify"
if [[ "${SOURCE}" == "primary" ]]; then
  dr_fetch_primary "${BUCKET}" "${LATEST_KEY}" "${TMP}"
fi
# D10259: the drill only ever restores studioos-db; a manifest of another database is refused.
dr_verify "${TMP}/backup.sql" "${TMP}/manifest.json" "${LATEST_KEY}" "${MAX_AGE_HOURS}" studioos-db

# ---------- 2. Provision throwaway DB -------------------------------
STEP="create_db"
log "creating throwaway DB ${TARGET_DB}"
# --jurisdiction eu IS LOAD-BEARING, and its absence is what D167 found.
# Production (`studioos-db`) is EU-resident account-side; a jurisdiction is
# fixed at creation and cannot be changed after. Drilling the restore into a
# database created without the flag proved the backup was importable while
# rehearsing a shape that, followed for real, would land production data
# outside the EU. branch-provision.yml already passes this flag when it
# creates a branch database; the drill now does too.
# Persist intent before creation so cancellation during create cannot orphan an unrecorded DB.
if [[ -n "${DR_DRILL_DB_FILE:-}" ]]; then
  (umask 077; printf '%s\n' "${TARGET_DB}" > "${DR_DRILL_DB_FILE}")
fi
# D8531 part 2: from here a kill leaves this run's provisional marker, never
# an earlier run's proof, as the latest word.
write_marker 5 5 provisional
DB_CREATE_STARTED=1
wrangler d1 create "${TARGET_DB}" --jurisdiction eu >/dev/null
DB_CREATED=1

# ---------- 3. Restore ---------------------------------------------
STEP="restore"
log "restoring the verified backup into ${TARGET_DB}"
# D523 — THE RESTORE IMPORTS IN CHUNKS. One remote import of the whole export
# ended `{"D1_RESET_DO":true}` 1.4 s after the upload (run 36862064332): D1
# reset the Durable Object behind the throwaway database mid-import, which is
# how Cloudflare's tracker reports whole-dump imports too big for the object.
# scripts/dr-drill-split.mjs cuts the export into schema, data (parent tables
# first, each chunk deferring foreign keys) and post (indexes, views,
# triggers) chunks of at most DR_DRILL_CHUNK_BYTES, and each chunk is its own
# import, so a failure names the chunk that failed. Every line logged here is
# a count or a size; backup content is never printed.
dr_import_chunks "${TARGET_DB}" "${TMP}/backup.sql" "${TMP}/manifest.json" "${TMP}"

# ---------- 4. Smoke test ------------------------------------------
STEP="smoke"
log "running smoke checks against restored DB"

# 4-. D8531: the table sets before any count. A table missing from the
# restore, or one the manifest does not list, fails here as
# table_set_differs, named with its kind.
dr_compare_tables "${TARGET_DB}" "${TMP}/manifest.json" "${TMP}/backup.sql" "${TMP}"

# 4a. Row-count smoke — every backup must have these tables non-empty.
# This catches catastrophic data loss (empty restore, wrong DB).
SMOKE_SQL="SELECT
  (SELECT COUNT(*) FROM users)    AS users,
  (SELECT COUNT(*) FROM projects) AS projects;"
SMOKE_OUT=$(wrangler d1 execute "${TARGET_DB}" --remote --command "${SMOKE_SQL}" --json)
USERS=$(echo "${SMOKE_OUT}" | jq -r '.[] .results[0].users // 0')
PROJECTS=$(echo "${SMOKE_OUT}" | jq -r '.[] .results[0].projects // 0')
log "smoke counts: users=${USERS} projects=${PROJECTS}"

if [[ "${USERS}" -lt 1 ]]; then
  FAIL_REASON="smoke_zero_users"
  log "FATAL: restored DB has zero users"
  exit 3
fi

# 4b. Schema integrity smoke — every required table is present. If
# `wrangler d1 export` truncated mid-stream this is where it shows up.
REQUIRED_TABLES=(users projects deals score_snapshots activity_logs documents)
TABLE_SQL="SELECT name FROM sqlite_master WHERE type='table';"
TABLES_OUT=$(wrangler d1 execute "${TARGET_DB}" --remote --command "${TABLE_SQL}" --json)
for t in "${REQUIRED_TABLES[@]}"; do
  if ! echo "${TABLES_OUT}" | jq -e --arg t "$t" '.[] .results[] | select(.name==$t)' >/dev/null; then
    FAIL_REASON="smoke_required_table_missing"
    log "FATAL: restored DB missing required table: $t"
    exit 3
  fi
done
log "schema smoke ok (${#REQUIRED_TABLES[@]} required tables present)"

# 4b'. D4558 — every table's row count against the manifest. The counts are
# read 40 tables to a query; one that cannot be read is `unreadable`, one
# that differs `mismatched` (D8531). Only table names and the number that
# differ are logged.
dr_compare_counts "${TARGET_DB}" "${TMP}/manifest.json" "${TMP}"

# 4c. (removed, D263) This ran `npm run test:drift` from the checkout. That
# suite never touches the restored database, the workflow never ran `npm ci`
# for it, and it re-ran every repo test on each drill. What proves the restore
# is 4a and 4b above, against the restored database itself.

# 4d. Preview-worker validation against restored DB.
# True environment validation per spec: deploy the worker to a fresh
# preview env bound to the throwaway D1, then HTTP-smoke `/api/health`
# against the public preview URL. Catches endpoint-level regressions
# the SQL/repo smokes cannot (cold-start failures, binding mismatch,
# route registration drift). Gated on DR_DRILL_PREVIEW=1 so local /
# operator-manual runs of this script can skip the heavy deploy step;
# the monthly GH Actions workflow sets it.
if [[ "${DR_DRILL_PREVIEW:-0}" == "1" ]]; then
  STEP="preview_deploy"
  PREVIEW_NAME="studioos-drdrill-$(date -u +%Y%m%d%H%M)"
  TOML="${REPO_ROOT}/wrangler.toml"
  TOML_BAK="${TMP}/wrangler.toml.bak"
  cp "${TOML}" "${TOML_BAK}"
  # Resolve throwaway DB id (wrangler reports it on create; re-derive
  # here so this section can also run against an externally-restored DB).
  DB_INFO=$(wrangler d1 info "${TARGET_DB}" --json)
  DB_UUID=$(echo "${DB_INFO}" | jq -r '.uuid // .[0].uuid // empty')
  if [[ -z "${DB_UUID}" ]]; then
    log "FATAL: could not resolve throwaway D1 uuid"
    exit 3
  fi
  log "binding preview worker to ${TARGET_DB} (${DB_UUID})"
  # Rewrite preview env's D1 id + worker name to point at the throwaway.
  # `sed -i` portability: works on GNU sed (the GH Actions ubuntu runner).
  sed -i "s/REPLACE_WITH_PREVIEW_D1_ID/${DB_UUID}/" "${TOML}"
  sed -i "s/^name = \"studioos-preview\"$/name = \"${PREVIEW_NAME}\"/" "${TOML}"

  log "deploying preview worker ${PREVIEW_NAME}"
  if ! ( cd "${REPO_ROOT}/cloudflare-worker" && wrangler deploy --env preview ); then
    cp "${TOML_BAK}" "${TOML}"
    log "FATAL: preview deploy failed"
    exit 3
  fi

  STEP="preview_smoke"
  PREVIEW_URL="https://${PREVIEW_NAME}.workers.dev/api/health"
  log "HTTP-smoke ${PREVIEW_URL}"
  HTTP_OK=0
  for i in 1 2 3 4 5; do
    if curl -fsS --max-time 10 "${PREVIEW_URL}" >/dev/null; then
      HTTP_OK=1; break
    fi
    log "smoke attempt ${i} failed; retrying in 5s"
    sleep 5
  done

  STEP="preview_teardown"
  log "tearing down preview worker ${PREVIEW_NAME}"
  ( cd "${REPO_ROOT}/cloudflare-worker" && wrangler delete --env preview --name "${PREVIEW_NAME}" 2>/dev/null ) \
    || { PREVIEW_LEFT=1; log "WARN: preview worker delete failed; clean up manually"; }
  cp "${TOML_BAK}" "${TOML}"

  if [[ "${HTTP_OK}" -ne 1 ]]; then
    log "FATAL: preview /api/health smoke failed after 5 retries"
    exit 3
  fi
  log "preview HTTP smoke ok"
else
  log "DR_DRILL_PREVIEW!=1 — skipping preview-worker HTTP smoke (operator opt-out)"
fi

# ---------- 5. Teardown --------------------------------------------
# The EXIT trap deletes the throwaway database and writes the marker, on this
# path and on every failure path alike.
STEP="teardown"
log "DR drill GREEN ✓ (backup=${LATEST_KEY}, recovery point ${RECOVERY_POINT}, migration ${MIGRATION:-none recorded}, $(( $(date -u +%s) - STARTED_EPOCH )) s)"
exit 0
