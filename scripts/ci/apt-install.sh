#!/usr/bin/env bash
# D7124 part 3: install Ubuntu packages on a runner, trying the package mirror three times.
# `apt-get update` can exit 0 with an incomplete index, and the install then fails with "Unable to locate package"
# (PR run 48607077864). So every attempt refreshes the index and installs. When all fail, the annotation says the
# runner's mirror failed, that no test did, and which tests named in UNVERIFIED did not run. It never exits 0 then.
#   UNVERIFIED="<test files or part>" bash scripts/ci/apt-install.sh <package>...
set -uo pipefail

[[ $# -gt 0 ]] || { echo "usage: apt-install.sh <package>..." >&2; exit 2; }
for package in "$@"; do
  [[ "$package" =~ ^[a-z0-9][a-z0-9+.-]*$ ]] || { echo "not a package name: $package" >&2; exit 2; }
done

wait_seconds="${APT_RETRY_WAIT:-10}"
for attempt in 1 2 3; do
  if sudo apt-get update -qq -o Acquire::Retries=3 && sudo apt-get install -y -qq "$@"; then exit 0; fi
  echo "apt-install: attempt $attempt of 3 failed for: $*" >&2
  [[ $attempt -eq 3 ]] || sleep "$((wait_seconds * attempt))"
done

# Paths come from the pull request: keep only path characters, on one line, so they cannot end the annotation.
unverified="$(printf '%s' "${UNVERIFIED:-}" | tr '\n' ' ' | tr -cd 'A-Za-z0-9_./ -' | sed 's/  */ /g; s/^ //; s/ $//')"
message="The runner's package mirror did not supply $* in three attempts. This is a setup failure, not a test failure."
[[ -z "$unverified" ]] || message+=" Not verified with the clock moved ahead: $unverified"
echo "::error title=Runner package mirror (D7124)::$message"
[[ -z "${GITHUB_STEP_SUMMARY:-}" ]] || printf '### Runner package mirror (D7124)\n\n%s\n\n' "$message" >> "$GITHUB_STEP_SUMMARY"
exit 1
