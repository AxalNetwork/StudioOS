/**
 * #10139: S13's synthetic acceptance history as a GitHub REST reader. Every SHA, pull request number and
 * message is invented. `D` is deployed, then `P` (#901, `Release-Requires: #902`), then `Q` (#902), then
 * `R` (#903, unrelated): S13's matrix, issuecomment-7569587268.
 */
export const sha = id => id.toLowerCase().replace(/[^0-9a-f]/g, 'e').padEnd(40, '0');
const apiRoot = '/repos/AxalNetwork/StudioOS';

const repo = 'AxalNetwork/StudioOS';
// The six checks verifyCandidate requires, as scripts/verify-production-candidate.mjs names them.
const CONTEXTS = {
  'ci.yml': ['frontend (build)', 'worker (typecheck)', 'api ↔ worker drift', 'test:drift (full suite)'],
  'migration-immutability.yml': ['applied migrations unchanged'],
  'gitleaks.yml': ['scan'],
};
const T0 = Date.UTC(2026, 11, 9, 12);

/**
 * A linear main from `[{ id, pr?, requires?, message? }]`. `pulls` overrides a pull request's state, e.g.
 * `{ 902: { state: 'open' } }` before #902 merges. `reads` counts every request; `fail` throws for a path.
 * `main` is the tip's id (default the last step), `advance(id)` moves it; commits are `minutes` apart. `checks` is 'green' or
 * 'pending' for every candidate's six checks. The same `get` answers verifyCandidate's reads.
 */
export function github(steps, { pulls = {}, fail = () => false, main = steps.at(-1).id, checks = 'green', minutes = 10 } = {}) {
  const order = steps.map(s => sha(s.id));
  const message = s => s.message ?? [`synthetic ${s.id}${s.pr ? ` (#${s.pr})` : ''}`, '',
    ...(s.requires ?? []).map(n => `Release-Requires: #${n}`)].join('\n');
  // `parents` (step ids) makes a merge history; without it a commit carries none and main is read as linear.
  const commits = steps.map(s => ({ sha: sha(s.id), commit: { message: message(s) }, ...(s.parents ? { parents: s.parents.map(id => ({ sha: sha(id) })) } : {}) }));
  const at = x => order.indexOf(x);
  const dated = i => ({ sha: order[i], commit: { ...commits[i].commit, committer: { date: new Date(T0 + i * minutes * 60_000).toISOString() } } });
  const reads = [];
  let lastCandidate = null;
  const get = async path => {
    reads.push(path);
    const named = /head_sha=([0-9a-f]{40})/.exec(path);
    if (named) lastCandidate = named[1];
    if (fail(path)) throw new Error('GitHub verification request failed (502).');
    const cmp = new RegExp(`^${apiRoot}/compare/([0-9a-f]{40})\\.\\.\\.([0-9a-f]{40})(?:\\?per_page=(\\d+)&page=(\\d+))?$`).exec(path);
    if (cmp) {
      const [base, head] = [at(cmp[1]), at(cmp[2])];
      if (base < 0 || head < 0) throw new Error('GitHub verification request failed (404).');
      const list = head > base ? commits.slice(base + 1, head + 1) : [];
      return { status: head === base ? 'identical' : head > base ? 'ahead' : 'behind',
        ahead_by: Math.max(head - base, 0), behind_by: Math.max(base - head, 0), total_commits: list.length,
        // As GitHub lists them: the newest 250 without a page, or the page asked for, oldest first.
        commits: cmp[3] ? list.slice((cmp[4] - 1) * cmp[3], cmp[4] * cmp[3]) : list.slice(-250),
        base_commit: dated(base), merge_base_commit: dated(Math.min(base, head)) };
    }
    if (path === `${apiRoot}/git/ref/heads/main`) return { ref: 'refs/heads/main', object: { type: 'commit', sha: sha(main) } };
    const runs = new RegExp(`^${apiRoot}/actions/workflows/([^/]+)/runs\\?(.*)$`).exec(path);
    if (runs) {
      const file = runs[1], head_sha = new URLSearchParams(runs[2]).get('head_sha');
      const id = Object.keys(CONTEXTS).indexOf(file) + 11;
      return { workflow_runs: [{ id, run_attempt: 1, path: `.github/workflows/${file}`, repository: { full_name: repo },
        head_repository: { full_name: repo }, head_sha, head_branch: 'main', event: 'push', status: 'completed', conclusion: 'success' }] };
    }
    const jobs = new RegExp(`^${apiRoot}/actions/runs/(\\d+)/attempts/1/jobs\\?`).exec(path);
    if (jobs) {
      const id = Number(jobs[1]);
      const candidate = lastCandidate;
      return { jobs: CONTEXTS[Object.keys(CONTEXTS)[id - 11]].map((name, i) => ({ id: id * 10 + i, name, run_id: id, run_attempt: 1,
        head_sha: candidate, head_branch: 'main', status: checks === 'green' ? 'completed' : 'in_progress',
        conclusion: checks === 'green' ? 'success' : null })) };
    }
    const win = new RegExp(`^${apiRoot}/commits\\?sha=([0-9a-f]{40})&per_page=(\\d+)$`).exec(path);
    if (win) return commits.slice(0, at(win[1]) + 1).reverse().slice(0, Number(win[2]));
    const pull = new RegExp(`^${apiRoot}/pulls/(\\d+)$`).exec(path);
    if (pull) {
      const n = Number(pull[1]);
      const step = steps.find(s => s.pr === n);
      const over = pulls[n] ?? {};
      if (!step && !over.state) throw new Error('GitHub verification request failed (404).');
      const merged = step && !over.state;
      return { number: n, state: over.state ?? 'closed', merged_at: merged ? '2026-12-09T00:00:00Z' : null,
        merge_commit_sha: merged ? sha(step.id) : null, base: 'base' in over ? over.base : { ref: 'main', repo: { full_name: repo } } };
    }
    throw new Error(`unexpected read ${path}`);
  };
  return { get, reads, commits, advance: id => { main = id; } };
}

/** S13's history: D deployed, P needs #902, Q is #902, R unrelated. */
export const MATRIX = [
  { id: 'd0', pr: 900 },
  { id: 'a1', pr: 901, requires: [902] },
  { id: 'b2', pr: 902 },
  { id: 'c3', pr: 903 },
];
export const [D, P, Q, R] = MATRIX.map(s => sha(s.id));
