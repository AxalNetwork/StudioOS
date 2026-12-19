#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# scripts/d1-heartbeat-pointer.sh: move ONE database's backup pointer forward, never back.
#
#   d1-heartbeat-pointer.sh <pointer key> <heartbeat.json>
#
# Called by .github/workflows/backup-d1.yml once a backup (or its independent copy) is verified. The pointer
# key is chosen by the workflow's "Compute backup filename" step: the production database keeps the legacy
# `heartbeat-d1.json` / `heartbeat-d1-independent.json` that the Worker's backup status, dr-drill.sh and
# restore-d1.sh read; any other database writes `d1/<database>/…`, so it can never move production's.
#
# The pointer moves only to a recovery point at least as new as the one it already names (`exported_at`,
# UTC, compared as text: both are `YYYY-MM-DDTHH:MM:SSZ`). A run that finishes after a newer one keeps its
# verified backup in the bucket and leaves the pointer alone. The heartbeat must be the pointer's own
# database's (its `database`, and a key under `d1/<database>/`), and a pointer that already names another
# database is refused rather than overwritten. A pointer written before `database` or
# `exported_at` existed (legacy) is read and replaced. A pointer that cannot be read for any reason other
# than "not there yet" fails the step: it is never overwritten blind.
#
# What a heartbeat proves is its own `evidence` field (an upload read back); a restore is proven only by the
# drill's record (dr-drill.yml), never by this file.
#
# Env: BACKUP_BUCKET, and wrangler's Cloudflare credential. Exit 0 moved or kept, 1 refused.
# ---------------------------------------------------------------------------
set -euo pipefail

POINTER="${1:-}"; FILE="${2:-}"; BUCKET="${BACKUP_BUCKET:?BACKUP_BUCKET is not set}"
STAMP='^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$'
[[ "${POINTER}" =~ ^(d1/[a-z0-9][a-z0-9_-]{0,62}/)?heartbeat-d1(-independent)?\.json$ && -f "${FILE}" ]] \
  || { echo "::error::usage: d1-heartbeat-pointer.sh <heartbeat-d1[-independent].json | d1/<db>/…> <heartbeat.json>"; exit 1; }
NEW=$(jq -r '.exported_at // empty' "${FILE}")
[[ "${NEW}" =~ ${STAMP} ]] || { echo "::error::The new heartbeat names no UTC recovery point; ${POINTER} is not moved."; exit 1; }

# The pointer belongs to one database: `d1/<db>/…` to <db>, the legacy names to production. The heartbeat must
# be that database's and name a key under its prefix, so no caller can move another database's pointer.
PRODUCTION_DB=studioos-db   # the same name as backup-d1.yml's "Compute backup filename" step
if [[ "${POINTER}" =~ ^d1/([a-z0-9][a-z0-9_-]{0,62})/ ]]; then OWNER="${BASH_REMATCH[1]}"; else OWNER="${PRODUCTION_DB}"; fi
HB_DB=$(jq -r '.database // empty' "${FILE}"); HB_KEY=$(jq -r '.key // empty' "${FILE}")
if [[ "${HB_DB}" != "${OWNER}" || "${HB_KEY}" != "d1/${OWNER}/"* ]]; then
  echo "::error::${POINTER} belongs to ${OWNER}; this heartbeat is for '${HB_DB}' (${HB_KEY}). It is not moved."
  exit 1
fi

TMP=$(mktemp -d)
trap 'rm -rf "${TMP}"' EXIT
if wrangler r2 object get "${BUCKET}/${POINTER}" --file "${TMP}/current.json" --remote > "${TMP}/get.log" 2>&1; then
  HELD=$(jq -r '.database // empty' "${TMP}/current.json" 2>/dev/null || true)
  if [[ -n "${HELD}" && "${HELD}" != "${OWNER}" ]]; then
    echo "::error::${POINTER} already names database '${HELD}', not ${OWNER}. It is left for a person to check, not overwritten."
    exit 1
  fi
  CURRENT=$(jq -r '.exported_at // empty' "${TMP}/current.json" 2>/dev/null || true)
  if [[ "${CURRENT}" =~ ${STAMP} && "${CURRENT}" > "${NEW}" ]]; then
    echo "::notice::${POINTER} already names a newer recovery point (${CURRENT}). This verified backup (${NEW}) stays in the bucket; the pointer is not moved back."
    exit 0
  fi
elif ! grep -qiE 'does not exist|NoSuchKey|\(404\)' "${TMP}/get.log"; then
  echo "::error::${POINTER} could not be read, so it is not overwritten blind: $(head -c 200 "${TMP}/get.log" | tr '\n' ' ')"
  exit 1
fi

wrangler r2 object put "${BUCKET}/${POINTER}" --file "${FILE}" --content-type 'application/json' --remote
echo "${POINTER} -> $(jq -r '.key' "${FILE}") (${NEW})"
