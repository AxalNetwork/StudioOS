/**
 * #10139 (proposal, not wired): a release prerequisite recorded on a main commit and checked against a
 * production candidate before admission. S13's acceptance matrix (#10139, issuecomment-7569587268) is the spec.
 *
 * A commit names the pull request it must not ship without as one whole line `Release-Requires: #<n>`. A
 * squash merge keeps every commit's lines, so the line may stand in any trailer block. The records that
 * count are on the commits this release would ship for the first time: (deployed, candidate]. Reads go
 * through `get`, the same GitHub REST reader `verifyCandidate` takes (scripts/verify-production-candidate.mjs).
 */

const apiRoot = '/repos/AxalNetwork/StudioOS';
const fullSha = /^[0-9a-f]{40}$/;
// A line that names the key. Its value must then be exactly `#<n>`; anything else is unreadable, not "no record".
const KEYED_LINE = /^Release-Requires:(.*)$/;
const VALUE = /^[ \t]*#([1-9][0-9]{0,6})[ \t]*$/;
// GET /compare lists at most 250 commits; a range it cuts short cannot be read for records.
export const SCAN_LIMIT = 250;
// The deployed version unreadable at the tip: scan the candidate's own D8932 window (MAX_BEHIND_COMMITS + 1).
export const TIP_WINDOW = 31;

/** Every record in the commits, in order, and every keyed line whose value is not `#<n>`. */
export function readPrerequisites(commits) {
  const records = [], problems = [];
  for (const c of commits) {
    for (const line of String(c?.commit?.message ?? '').replace(/\r\n?/g, '\n').split('\n')) {
      const keyed = KEYED_LINE.exec(line);
      if (!keyed) continue;
      const value = VALUE.exec(keyed[1]);
      if (value) records.push({ by: c.sha, pr: Number(value[1]) });
      else problems.push(`commit ${String(c.sha).slice(0, 10)}: Release-Requires value ${JSON.stringify(keyed[1].trim().slice(0, 40))} is not #<pull request>`);
    }
  }
  return { records, problems };
}

/**
 * The commits (deployed, candidate]: none when production already serves the candidate (I1), the compare
 * list otherwise, and the candidate's own TIP_WINDOW when the deployed version is unreadable (R2).
 */
async function unshipped(candidate, deployed, get) {
  if (deployed === candidate) return [];
  if (deployed && fullSha.test(deployed)) {
    const range = await get(`${apiRoot}/compare/${deployed}...${candidate}`);
    if (!Array.isArray(range?.commits) || !Number.isSafeInteger(range.total_commits) ||
        range.total_commits > SCAN_LIMIT || range.total_commits !== range.commits.length) return null;
    return range.commits;
  }
  const window = await get(`${apiRoot}/commits?sha=${candidate}&per_page=${TIP_WINDOW}`);
  return Array.isArray(window) && window[0]?.sha === candidate ? window : null;
}

/**
 * `{ state: 'clear', satisfied }`, `{ state: 'held', missing, satisfied }` or `{ state: 'unreadable', reason }`.
 * A record is satisfied only when its pull request merged and the merge commit is the candidate or an ancestor.
 * Otherwise it is missing, with reason `not_merged`, `closed_unmerged` or `newer_than_candidate` (S13: M1, C1, M2).
 */
export async function prerequisiteVerdict(candidate, deployed, get) {
  if (!fullSha.test(candidate ?? '')) return { state: 'unreadable', reason: 'candidate' };
  try {
    const commits = await unshipped(candidate, deployed, get);
    if (!commits) return { state: 'unreadable', reason: deployed && fullSha.test(deployed) ? 'range' : 'window' };
    const { records, problems } = readPrerequisites(commits);
    if (problems.length) return { state: 'unreadable', reason: 'record', detail: problems[0] };
    const missing = [], satisfied = [];
    for (const { by, pr } of records) {
      const pull = await get(`${apiRoot}/pulls/${pr}`);
      if (pull?.number !== pr) return { state: 'unreadable', reason: 'pull', detail: `#${pr}` };
      if (!pull.merged_at) {
        missing.push({ by, pr, reason: pull.state === 'closed' ? 'closed_unmerged' : 'not_merged' });
        continue;
      }
      if (!fullSha.test(pull.merge_commit_sha ?? '')) return { state: 'unreadable', reason: 'pull', detail: `#${pr}` };
      const into = pull.merge_commit_sha === candidate ? { status: 'identical' }
        : await get(`${apiRoot}/compare/${pull.merge_commit_sha}...${candidate}`);
      if (['ahead', 'identical'].includes(into?.status)) satisfied.push({ by, pr });
      else if (['behind', 'diverged'].includes(into?.status)) missing.push({ by, pr, reason: 'newer_than_candidate' });
      else return { state: 'unreadable', reason: 'compare', detail: `#${pr}` };
    }
    return missing.length ? { state: 'held', missing, satisfied } : { state: 'clear', satisfied };
  } catch {
    return { state: 'unreadable', reason: 'read' };
  }
}

/**
 * How a verdict folds into verifyCandidate's report. D8932 decides first (X1). A hold is a terminal skip,
 * like `superseded`: decided at once even while checks run (X2), never polled, so the newer queued run ships both.
 */
export function fold(report, verdict) {
  if (['superseded', 'stale', 'untrusted', 'blocked'].includes(report.status)) return report;
  if (verdict.state === 'unreadable') return { ...report, status: 'unreadable', reason: `prerequisites ${verdict.reason}` };
  if (verdict.state === 'held') return { ...report, status: 'held', prerequisites: verdict.missing };
  return { ...report, prerequisites_satisfied: verdict.satisfied };
}

// The statuses after which the admission stops polling and the release job is skipped.
export const SKIP_STATUSES = Object.freeze(['held']);
