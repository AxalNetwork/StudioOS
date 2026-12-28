/**
 * #10139 (decided by the owner 2026-12-26, not wired): a release prerequisite recorded on a main commit and checked against a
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
// The key is read in any case, as git reads a trailer: a miscased record must not read as none.
const KEYED_LINE = /^Release-Requires[ \t]*:(.*)$/i;
const VALUE = /^[ \t]*#([1-9][0-9]{0,6})[ \t]*$/;
// GET /compare lists at most 250 commits without a page; a longer range is read in pages of 100, up to this many
// commits. Past it the range is refused, and refuses every later candidate until production moves.
export const SCAN_LIMIT = 2000;
const PAGE = 100;

// The revert forms main carries: `git revert` ("This reverts commit <sha>.", or "<sha>, reversing" for a merge
// commit) and GitHub's revert button, whose squash names the pull request it reverts ("Reverts AxalNetwork/StudioOS#<n>").
const REVERTS_SHA = /^This reverts commit ([0-9a-f]{40})(?:\.?|, reversing)[ \t]*$/;
const REVERTS_PR = /^Reverts AxalNetwork\/StudioOS#([1-9][0-9]{0,6})[ \t]*$/i;
// A squash merge's subject ends with its pull request: "title (#901)". A merge commit's names it first.
const SUBJECT_PR = /\(#([1-9][0-9]{0,6})\)[ \t]*$/;
const MERGE_PR = /^Merge pull request #([1-9][0-9]{0,6}) from /;

const lines = c => String(c?.commit?.message ?? '').replace(/\r\n?/g, '\n').split('\n');

/** The merge commit on main's own (first-parent) line that brought each branch commit in, oldest merge first. */
function landedBy(commits) {
  const known = new Map(commits.map(c => [c.sha, c]));
  const line = [];
  for (let sha = commits.at(-1)?.sha; known.has(sha) && !line.includes(sha); sha = known.get(sha).parents?.[0]?.sha) line.unshift(sha);
  const landed = new Map(), onLine = new Set(line);
  for (const merge of line) {
    const next = (known.get(merge).parents ?? []).slice(1).map(p => p.sha);
    while (next.length) {
      const sha = next.pop();
      if (!known.has(sha) || onLine.has(sha) || landed.has(sha)) continue;
      landed.set(sha, merge);
      next.push(...(known.get(sha).parents ?? []).map(p => p.sha));
    }
  }
  return landed;
}

/**
 * Which changes the range ends up reverting, in order: a revert of a revert restores its target.
 * Returns `reverted(sha, pr)`, true when the commit `sha` or the pull request `pr` stands reverted at the
 * candidate. A branch commit
 * also stands reverted when the merge that brought it in does. Only reverts inside the range count; one already
 * in production is in the deployed build.
 */
export function revertState(commits) {
  const targets = []; // [revert commit sha, { sha, pr } it reverts]; one commit can revert several
  const landed = landedBy(commits);
  for (const c of commits) {
    for (const line of lines(c)) {
      const bySha = REVERTS_SHA.exec(line), byPr = REVERTS_PR.exec(line);
      if (bySha) targets.push([c.sha, { sha: bySha[1], pr: null }]);
      else if (byPr) targets.push([c.sha, { sha: null, pr: Number(byPr[1]) }]);
    }
  }
  const prOf = new Map(commits.map(c => [c.sha, Number((SUBJECT_PR.exec(lines(c)[0]) ?? MERGE_PR.exec(lines(c)[0]))?.[1]) || null]));
  const order = commits.map(c => c.sha);
  const memo = new Map();
  // A commit is in effect unless a later commit in effect reverts it (by its sha or its pull request).
  const active = (sha, pr = prOf.get(sha) ?? null) => {
    const key = `${sha}|${pr}`;
    if (memo.has(key)) return memo.get(key);
    memo.set(key, true);
    const from = order.indexOf(sha);
    let on = !landed.has(sha) || active(landed.get(sha));
    for (const [by, t] of targets) {
      if (order.indexOf(by) <= from) continue;
      if ((t.sha && t.sha === sha) || (t.pr && pr && t.pr === pr)) {
        // One standing revert is enough. A second one (reverted, relanded as a new commit, reverted again) never restores it.
        if (active(by)) on = false;
      }
    }
    memo.set(key, on);
    return on;
  };
  return (sha, pr) => !active(sha, pr);
}

/** Every record in the commits, in order, and every keyed line whose value is not `#<n>`. */
export function readPrerequisites(commits) {
  const records = [], problems = [];
  for (const c of commits) {
    for (const line of String(c?.commit?.message ?? '').replace(/\r\n?/g, '\n').split('\n')) {
      const keyed = KEYED_LINE.exec(line);
      if (!keyed) continue;
      const value = VALUE.exec(keyed[1]);
      // A squash commit keeps every commit's trailer block, so the same line can repeat: count it once.
      if (value) { if (!records.some(r => r.by === c.sha && r.pr === Number(value[1]))) records.push({ by: c.sha, pr: Number(value[1]) }); }
      else problems.push({ by: c.sha, detail: `commit ${String(c.sha).slice(0, 10)}: Release-Requires value ${JSON.stringify(keyed[1].trim().slice(0, 40))} is not #<pull request>` });
    }
  }
  return { records, problems };
}

/**
 * The commits (deployed, candidate]: none when production already serves the candidate (I1), and the compare
 * list otherwise.
 */
async function unshipped(candidate, deployed, get) {
  if (deployed === candidate) return [];
  const path = `${apiRoot}/compare/${deployed}...${candidate}`;
  const range = await get(path);
  const total = range?.total_commits;
  if (!Array.isArray(range?.commits) || !Number.isSafeInteger(total) || total > SCAN_LIMIT) return null;
  if (total === range.commits.length) return range.commits;
  const pages = await Promise.all(Array.from({ length: Math.ceil(total / PAGE) }, (_, i) => get(`${path}?per_page=${PAGE}&page=${i + 1}`)));
  const commits = pages.flatMap(p => (p?.total_commits === total && Array.isArray(p.commits) ? p.commits : []));
  return commits.length === total && new Set(commits.map(c => c?.sha)).size === total ? commits : null;
}

/**
 * `{ state: 'clear', satisfied }`, `{ state: 'held', missing, satisfied }` or `{ state: 'unreadable', reason }`.
 * A record is satisfied only when its pull request merged and the merge commit is the candidate or an ancestor.
 * Otherwise it is missing, with reason `not_merged`, `closed_unmerged` or `newer_than_candidate` (S13: M1, C1, M2),
 * or `reverted` when the range reverts the merged prerequisite. A dependent the range reverts is `lifted`, not held.
 * Without a readable deployed version the range is unknown, so the candidate is refused (the owner's answer 3).
 */
export async function prerequisiteVerdict(candidate, deployed, get) {
  if (!fullSha.test(candidate ?? '')) return { state: 'unreadable', reason: 'candidate' };
  if (!fullSha.test(deployed ?? '')) return { state: 'unreadable', reason: 'deployed' };
  try {
    const commits = await unshipped(candidate, deployed, get);
    if (!commits) return { state: 'unreadable', reason: 'range' };
    const { records, problems } = readPrerequisites(commits);
    const reverted = revertState(commits);
    // A malformed record refuses until its commit is reverted: main's history cannot be edited, so the revert is the way out.
    const bad = problems.find(p => !reverted(p.by));
    if (bad) return { state: 'unreadable', reason: 'record', detail: bad.detail };
    const missing = [], satisfied = [], lifted = [];
    const pulls = new Map(); // N8: one read per pull request, however many records name it
    for (const { by, pr } of records) {
      // A dependent reverted inside the range no longer ships, so its record no longer holds (S13's C1 option B, N10).
      if (reverted(by)) { lifted.push({ by, pr }); continue; }
      if (!pulls.has(pr)) pulls.set(pr, await get(`${apiRoot}/pulls/${pr}`));
      const pull = pulls.get(pr);
      if (pull?.number !== pr) return { state: 'unreadable', reason: 'pull', detail: `#${pr}` };
      // N4: a pull request merged into another branch or repository is not a main prerequisite; never skip on it.
      if (pull.base?.ref !== 'main' || pull.base?.repo?.full_name !== 'AxalNetwork/StudioOS') {
        return { state: 'unreadable', reason: 'identity', detail: `#${pr}` };
      }
      if (!pull.merged_at) {
        missing.push({ by, pr, reason: pull.state === 'closed' ? 'closed_unmerged' : 'not_merged' });
        continue;
      }
      if (!fullSha.test(pull.merge_commit_sha ?? '')) return { state: 'unreadable', reason: 'pull', detail: `#${pr}` };
      const into = pull.merge_commit_sha === candidate ? { status: 'identical' }
        : await get(`${apiRoot}/compare/${pull.merge_commit_sha}...${candidate}`);
      if (['ahead', 'identical'].includes(into?.status)) {
        // N11: a prerequisite reverted after it merged is still an ancestor, but its change is gone, so it holds (answer 4).
        if (reverted(pull.merge_commit_sha, pr)) missing.push({ by, pr, reason: 'reverted' });
        else satisfied.push({ by, pr });
      }
      // N5: only a merge commit that is on main after the candidate is newer; one that diverged is not on main.
      else if (into?.status === 'behind') missing.push({ by, pr, reason: 'newer_than_candidate' });
      else return { state: 'unreadable', reason: 'compare', detail: `#${pr}` };
    }
    const out = missing.length ? { state: 'held', missing, satisfied } : { state: 'clear', satisfied };
    return lifted.length ? { ...out, lifted } : out;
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
  const lifted = verdict.lifted ? { prerequisites_lifted: verdict.lifted } : {};
  if (verdict.state === 'held') return { ...report, status: 'held', prerequisites: verdict.missing, ...lifted };
  return { ...report, prerequisites_satisfied: verdict.satisfied, ...lifted };
}

// The statuses after which the admission stops polling and the release job is skipped.
export const SKIP_STATUSES = Object.freeze(['held']);
