/**
 * #10139 (proposal, not wired): a release prerequisite recorded on a main commit and checked against a
 * production candidate before admission.
 *
 * A commit names the pull request it must not ship without as one line `Release-Requires: #<n>` in its
 * message. A squash merge keeps every commit's lines, so the line may stand in any trailer block, not
 * only the last one. For a candidate, the records that count are those on the commits production has
 * not shipped yet: the range deployed..candidate that the verifier (scripts/verify-production-candidate.mjs)
 * already compares. Nothing here reads the network; the caller passes the two reads it needs.
 */

export const PREREQUISITE_LINE = /^Release-Requires:[ \t]*(.*?)[ \t]*$/;
const PR_REF = /^#([1-9][0-9]{0,6})$/;
const fullSha = /^[0-9a-f]{40}$/;
// The compare API lists at most 250 commits; a range it cut short cannot be read for records.
export const MAX_RANGE_COMMITS = 250;

/**
 * Every `Release-Requires:` line of every commit in the range, in range order. A line whose value is
 * not exactly `#<n>` is a problem, never skipped: a misspelt record must not read as no record.
 */
export function readPrerequisites(commits) {
  const records = [], problems = [];
  for (const c of commits) {
    for (const line of String(c?.commit?.message ?? '').replace(/\r\n?/g, '\n').split('\n')) {
      const m = PREREQUISITE_LINE.exec(line);
      if (!m) continue;
      const ref = PR_REF.exec(m[1]);
      if (ref) records.push({ dependent: c.sha, pr: Number(ref[1]) });
      else problems.push(`commit ${String(c.sha).slice(0, 10)}: Release-Requires value ${JSON.stringify(m[1].slice(0, 40))} is not #<pull request>`);
    }
  }
  return { records, problems };
}

/**
 * One record's state for this candidate:
 *  - `satisfied`: the pull request merged and its merge commit is the candidate or an ancestor of it;
 *  - `newer`: it merged, but only into a main commit newer than the candidate, so a later candidate carries both;
 *  - `missing`: it has not merged (open, or closed unmerged).
 * `getPull(n)` resolves GET /pulls/{n}; `contains(base, head)` is true when `head` is `base` or descends from it.
 */
async function recordState(record, candidate, { getPull, contains }) {
  const pull = await getPull(record.pr);
  if (pull?.number !== record.pr) throw new Error(`Pull request #${record.pr} unreadable.`);
  if (!pull.merged_at) return { ...record, state: 'missing' };
  const merged = pull.merge_commit_sha;
  if (!fullSha.test(merged ?? '')) throw new Error(`Pull request #${record.pr} merge commit unreadable.`);
  return { ...record, merged, state: (await contains(merged, candidate)) ? 'satisfied' : 'newer' };
}

/**
 * The candidate's prerequisite verdict:
 *  - `clear`: no unshipped commit records one, or every record is satisfied. The other checks decide;
 *  - `deferred`: a prerequisite is on main only after the candidate. Skip like `superseded`: the newer
 *    candidate's own run admits both, so nothing is retried;
 *  - `held`: a prerequisite has not merged. Skip; the push that merges it starts the run that ships both;
 *  - `unreadable`: a malformed record, a cut-short range, or a failed read. Refuse, as the verifier refuses
 *    an unreadable deployed version.
 * `range` is the compare API's answer for deployed...candidate: `{ total_commits, commits }`.
 */
export async function prerequisiteVerdict(candidate, range, reads) {
  if (!fullSha.test(candidate ?? '')) return { status: 'unreadable', reason: 'candidate is not a full SHA' };
  const commits = range?.commits;
  if (!Array.isArray(commits) || !Number.isSafeInteger(range.total_commits) || range.total_commits !== commits.length ||
      commits.length > MAX_RANGE_COMMITS) {
    return { status: 'unreadable', reason: 'unshipped range not fully listed' };
  }
  const { records, problems } = readPrerequisites(commits);
  if (problems.length) return { status: 'unreadable', reason: problems[0] };
  let states;
  try {
    states = await Promise.all(records.map(r => recordState(r, candidate, reads)));
  } catch (error) {
    return { status: 'unreadable', reason: String(error?.message ?? error).slice(0, 120) };
  }
  const status = states.some(s => s.state === 'missing') ? 'held' : states.some(s => s.state === 'newer') ? 'deferred' : 'clear';
  return { status, records: states };
}

// The statuses after which the admission stops polling and the release job is skipped: none is retried.
export const SKIP_STATUSES = Object.freeze(['held', 'deferred']);
