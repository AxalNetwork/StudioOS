#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# scripts/dr-second-copy.sh — D4558 (#4558): the independent encrypted copy.
#
# The owner's answers (2026-11-07, A on Q1–Q4): each daily D1 export also goes
# to an S3-compatible bucket in an account outside the production Cloudflare
# account, with object lock in compliance mode. It is encrypted HERE, before
# it leaves the runner, with `age` to a public recipient (a repository
# variable; a public key is not a secret). The owner holds the private key
# offline, so nothing in CI can read a copy. Retention is the bucket's: 35
# daily and 12 monthly recovery points under object lock.
#
#   dr-second-copy.sh upload <backup.sql> <manifest.json>
#
#   1. Encrypt the export to DR_AGE_RECIPIENT.
#   2. Write a copy manifest: the export's manifest (counts, hashes, the
#      recovery point; no row content) plus the ciphertext's sha256 and size
#      and the recipient. It is stored beside the ciphertext, never inside it.
#   3. Put both under `<prefix>/daily/<recovery point>/`, keyed by the export's
#      own start time, so a retry of the same export is the same key and a
#      newer export is a new key: nothing older is ever replaced. Every put is
#      conditional (`If-None-Match: *`) and carries the SHA-256 the store
#      checks. `age` encryption is randomized, so a retried step makes other
#      ciphertext for the same export: each object also carries the PLAINTEXT
#      export's sha256 (`export-sha256`), and a key that already exists is
#      accepted only when that matches (this export, copied by an earlier
#      attempt). Anything else fails, and nothing is replaced.
#   4. Until a month has a complete point, the pair also goes under
#      `<prefix>/monthly/<YYYY-MM>/<recovery point>/`, and
#      `<prefix>/monthly/<YYYY-MM>/kept.json` records it once it passed its
#      check (D10261). Its outcome is its own line, `monthly: kept|stored
#      <prefix>|incomplete …`, printed before the daily point.
#   5. Read each pair back: the ciphertext's size and sha256, and the
#      manifest's `ciphertext-sha256`, which must name that same ciphertext
#      whichever attempt wrote each half (D10260).
#
# The credential is the owner's WRITE-ONLY key for that bucket: this script
# calls `s3api put-object` and `s3api head-object` and nothing else. It never
# deletes, lists or reads object content. Every line it prints is a key, a
# size or a hash.
#
# Env:
#   DR_COPY_ENDPOINT     https:// endpoint of the independent store
#   DR_COPY_BUCKET       its bucket
#   DR_COPY_REGION       optional (default `auto`)
#   DR_COPY_PREFIX       optional (default `d1/<database>`)
#   DR_AGE_RECIPIENT     the owner's age public key (age1…)
#   AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY   the write-only credential
#
# Exit codes: 0 copied (or already copied by an earlier attempt), 1 setup,
# 2 encryption or upload, 3 the stored copy does not match, 4 the daily point
# is complete (the last line) but the monthly copy is not (D10261): write the
# daily heartbeat, and alert on the monthly copy.
# ---------------------------------------------------------------------------
set -euo pipefail

log() { echo "[dr-second-copy] $*"; }
die() { local rc="$1"; shift; log "FATAL: $*"; exit "$rc"; }
file_bytes() { wc -c < "$1" | tr -d '[:space:]'; }

[[ "${1:-}" == "upload" && $# -eq 3 ]] || die 1 "usage: dr-second-copy.sh upload <backup.sql> <manifest.json>"
SQL="$2"; MANIFEST="$3"
[[ -f "${SQL}" && -f "${MANIFEST}" ]] || die 1 "the export or its manifest is missing"

ENDPOINT="${DR_COPY_ENDPOINT:-}"; BUCKET="${DR_COPY_BUCKET:-}"; REGION="${DR_COPY_REGION:-auto}"
RECIPIENT="${DR_AGE_RECIPIENT:-}"
MISSING=()
[[ "${ENDPOINT}" =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?/?$ ]] || MISSING+=("DR_COPY_ENDPOINT (an https:// origin)")
[[ "${BUCKET}" =~ ^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$ ]] || MISSING+=("DR_COPY_BUCKET")
[[ "${RECIPIENT}" =~ ^age1[0-9a-z]{58}$ ]] || MISSING+=("DR_AGE_RECIPIENT (an age1… public key)")
[[ -n "${AWS_ACCESS_KEY_ID:-}" && -n "${AWS_SECRET_ACCESS_KEY:-}" ]] || MISSING+=("the write-only credential")
[[ ${#MISSING[@]} -eq 0 ]] || die 1 "the independent copy is enabled but not configured: ${MISSING[*]}"

POINT=$(jq -r '.exported_at // empty' "${MANIFEST}")
EXPORT_SHA=$(jq -r '.sha256 // empty' "${MANIFEST}")
[[ "${EXPORT_SHA}" =~ ^[0-9a-f]{64}$ && "$(sha256sum "${SQL}" | cut -d' ' -f1)" == "${EXPORT_SHA}" ]] \
  || die 1 "the export does not match its manifest's sha256"
DB=$(jq -r '.database // empty' "${MANIFEST}")
[[ "${POINT}" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$ && "${DB}" =~ ^[a-z0-9_-]+$ ]] \
  || die 1 "the manifest names no recovery point or database"
PREFIX="${DR_COPY_PREFIX:-d1/${DB}}"
STAMP="${POINT//:/-}"
MONTH="${POINT:0:7}"

TMP=$(mktemp -d)
trap 'rm -rf "${TMP}"' EXIT

# 1. Encrypt before anything leaves the runner.
age -r "${RECIPIENT}" -o "${TMP}/backup.sql.age" "${SQL}" || die 2 "encryption failed"
CT_SHA=$(sha256sum "${TMP}/backup.sql.age" | cut -d' ' -f1)
CT_B64=$(openssl dgst -sha256 -binary "${TMP}/backup.sql.age" | base64)
CT_SIZE=$(file_bytes "${TMP}/backup.sql.age")

s3() { aws s3api "$@" --endpoint-url "${ENDPOINT}" --region "${REGION}"; }

# One conditional, checksummed put. An existing key is fine only when it holds
# this same export (a retried attempt); anything else is never replaced. Sets
# STORED to `new` or `earlier`.
put_once() {
  local key="$1" file="$2" sha="$3" b64="$4" type="$5" meta="$6"
  STORED=""
  if s3 put-object --bucket "${BUCKET}" --key "${key}" --body "${file}" --content-type "${type}" \
       --if-none-match '*' --checksum-algorithm SHA256 --checksum-sha256 "${b64}" \
       --metadata "${meta}" > "${TMP}/put.json" 2> "${TMP}/put.err"; then
    log "stored ${key} ($(file_bytes "${file}") bytes, sha256 ${sha})"
    STORED=new
    return 0
  fi
  if grep -qE 'PreconditionFailed|\(412\)' "${TMP}/put.err"; then
    local have
    have=$(s3 head-object --bucket "${BUCKET}" --key "${key}" 2>/dev/null | jq -r '.Metadata["export-sha256"] // empty' || true)
    if [[ "${have}" == "${EXPORT_SHA}" ]]; then log "already stored ${key} for this export: an earlier attempt"; STORED=earlier; return 0; fi
    die 3 "${key} already holds different bytes; nothing was replaced"
  fi
  die 2 "the put of ${key} failed: $(grep -oE 'An error occurred \([A-Za-z]+\)' "${TMP}/put.err" | head -1 || echo 'no error code')"
}

# D10260: one recovery point is a PAIR, the ciphertext and the copy manifest
# that vouches for it. `age` is randomized, so a retry's ciphertext is not the
# stored one: the manifest is built from what the store HOLDS, never from this
# attempt's local encryption. The ciphertext goes first; when an earlier
# attempt stored it, its size and sha256 come from head-object. The manifest
# object carries `ciphertext-sha256`, and an earlier attempt's manifest is
# accepted only when that names the stored ciphertext. Then the pair is read
# back and checked, whichever attempt wrote each half.
put_pair() {
  local dir="$1" ct_sha ct_size head mf_sha mf_b64 mf_ct
  put_once "${dir}/backup.sql.age" "${TMP}/backup.sql.age" "${CT_SHA}" "${CT_B64}" application/octet-stream \
    "sha256=${CT_SHA},export-sha256=${EXPORT_SHA}"
  if [[ "${STORED}" == "new" ]]; then
    ct_sha="${CT_SHA}"; ct_size="${CT_SIZE}"
  else
    head=$(s3 head-object --bucket "${BUCKET}" --key "${dir}/backup.sql.age") || die 3 "${dir}/backup.sql.age cannot be read back"
    ct_sha=$(jq -r '.Metadata.sha256 // empty' <<< "${head}"); ct_size=$(jq -r '.ContentLength // empty' <<< "${head}")
    [[ "${ct_sha}" =~ ^[0-9a-f]{64}$ && "${ct_size}" =~ ^[0-9]+$ ]] || die 3 "${dir}/backup.sql.age carries no sha256 or size; the point is incomplete"
  fi
  jq --arg sha "${ct_sha}" --argjson size "${ct_size}" --arg recipient "${RECIPIENT}" \
    '. + {independent_copy: {encryption: "age", recipient: $recipient, ciphertext_sha256: $sha, ciphertext_size_bytes: $size}}' \
    "${MANIFEST}" > "${TMP}/manifest.json"
  mf_sha=$(sha256sum "${TMP}/manifest.json" | cut -d' ' -f1)
  mf_b64=$(openssl dgst -sha256 -binary "${TMP}/manifest.json" | base64)
  put_once "${dir}/manifest.json" "${TMP}/manifest.json" "${mf_sha}" "${mf_b64}" application/json \
    "sha256=${mf_sha},export-sha256=${EXPORT_SHA},ciphertext-sha256=${ct_sha}"
  # Read the pair back: the manifest must name the ciphertext the store holds.
  head=$(s3 head-object --bucket "${BUCKET}" --key "${dir}/backup.sql.age") || die 3 "${dir}/backup.sql.age cannot be read back"
  mf_ct=$(s3 head-object --bucket "${BUCKET}" --key "${dir}/manifest.json" | jq -r '.Metadata["ciphertext-sha256"] // empty') \
    || die 3 "${dir}/manifest.json cannot be read back"
  [[ "$(jq -r '.ContentLength' <<< "${head}")" == "${ct_size}" && "$(jq -r '.Metadata.sha256 // empty' <<< "${head}")" == "${ct_sha}" ]] \
    || die 3 "${dir}/: the stored ciphertext's size or sha256 differs from what was sent"
  [[ "${mf_ct}" == "${ct_sha}" ]] \
    || die 3 "${dir}/ is incomplete: its manifest names another ciphertext (${mf_ct:-none}) than the stored one (${ct_sha})"
  PAIR_SHA="${ct_sha}"; PAIR_SIZE="${ct_size}"
}

# 3. The daily recovery point. It is decided and checked first: whatever
#    happens to the monthly copy, a complete daily pair is always reported.
DAILY="${PREFIX}/daily/${STAMP}"
put_pair "${DAILY}"
log "independent copy verified: ${DAILY}/ (${PAIR_SIZE} bytes, sha256 ${PAIR_SHA}; its manifest names this ciphertext)"

# 4. The month's first complete recovery point, kept 12 months (D10261, the
#    owner's answer A). Each monthly point has its own prefix,
#    `monthly/<YYYY-MM>/<point>/`, so a pair an interrupted run left half
#    written (object lock: it cannot be removed) never blocks a later day.
#    `monthly/<YYYY-MM>/kept.json` is written once, only after a pair passed
#    its check: with it, the month is kept; without it, this export writes
#    its own pair. The write-only credential cannot list, so the marker is
#    how a later run knows.
MONTH_DIR="${PREFIX}/monthly/${MONTH}"
monthly_copy() {
  if s3 head-object --bucket "${BUCKET}" --key "${MONTH_DIR}/kept.json" > /dev/null 2>&1; then
    log "this month's point is already kept under ${MONTH_DIR}/"
    echo kept > "${TMP}/monthly.outcome"
    return 0
  fi
  local point="${MONTH_DIR}/${STAMP}" b64
  put_pair "${point}"
  jq -n --arg point "${point}" --arg sha "${PAIR_SHA}" '{point: $point, ciphertext_sha256: $sha}' > "${TMP}/kept.json"
  b64=$(openssl dgst -sha256 -binary "${TMP}/kept.json" | base64)
  if ! s3 put-object --bucket "${BUCKET}" --key "${MONTH_DIR}/kept.json" --body "${TMP}/kept.json" \
       --content-type application/json --if-none-match '*' --checksum-algorithm SHA256 --checksum-sha256 "${b64}" \
       --metadata "sha256=$(sha256sum "${TMP}/kept.json" | cut -d' ' -f1),export-sha256=${EXPORT_SHA}" > /dev/null 2> "${TMP}/put.err"; then
    # Another run recorded a complete point for this month first: the month is kept either way.
    grep -qE 'PreconditionFailed|\(412\)' "${TMP}/put.err" || die 2 "the put of ${MONTH_DIR}/kept.json failed"
  fi
  log "this month's point is ${point}/"
  echo "stored ${point}" > "${TMP}/monthly.outcome"
}
# Its own outcome: a monthly failure never hides the daily point.
set +e
( set -e; monthly_copy )
MONTHLY_RC=$?
set -e
if [[ "${MONTHLY_RC}" -eq 0 && -s "${TMP}/monthly.outcome" ]]; then
  echo "monthly: $(cat "${TMP}/monthly.outcome")"
else
  echo "monthly: incomplete (exit ${MONTHLY_RC}); the daily point below is complete"
fi

# The last line is the daily recovery point's prefix, for the heartbeat.
printf '%s\n' "${DAILY}"
[[ "${MONTHLY_RC}" -eq 0 ]] || exit 4
