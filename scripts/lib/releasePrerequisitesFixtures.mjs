/**
 * #10139: S13's synthetic acceptance history as a GitHub REST reader. Every SHA, pull request number and
 * message is invented. `D` is deployed, then `P` (#901, `Release-Requires: #902`), then `Q` (#902), then
 * `R` (#903, unrelated): S13's matrix, issuecomment-7569587268.
 */
export const sha = id => id.toLowerCase().replace(/[^0-9a-f]/g, 'e').padEnd(40, '0');
const apiRoot = '/repos/AxalNetwork/StudioOS';

/**
 * A linear main from `[{ id, pr?, requires?, message? }]`. `pulls` overrides a pull request's state, e.g.
 * `{ 902: { state: 'open' } }` before #902 merges. `reads` counts every request; `fail` throws for a path.
 */
export function github(steps, { pulls = {}, fail = () => false } = {}) {
  const order = steps.map(s => sha(s.id));
  const message = s => s.message ?? [`synthetic ${s.id}${s.pr ? ` (#${s.pr})` : ''}`, '',
    ...(s.requires ?? []).map(n => `Release-Requires: #${n}`)].join('\n');
  const commits = steps.map(s => ({ sha: sha(s.id), commit: { message: message(s) } }));
  const at = x => order.indexOf(x);
  const reads = [];
  const get = async path => {
    reads.push(path);
    if (fail(path)) throw new Error('GitHub verification request failed (502).');
    const cmp = new RegExp(`^${apiRoot}/compare/([0-9a-f]{40})\\.\\.\\.([0-9a-f]{40})$`).exec(path);
    if (cmp) {
      const [base, head] = [at(cmp[1]), at(cmp[2])];
      if (base < 0 || head < 0) throw new Error('GitHub verification request failed (404).');
      const list = head > base ? commits.slice(base + 1, head + 1) : [];
      return { status: head === base ? 'identical' : head > base ? 'ahead' : 'behind',
        ahead_by: Math.max(head - base, 0), behind_by: Math.max(base - head, 0), total_commits: list.length, commits: list };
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
        merge_commit_sha: merged ? sha(step.id) : null };
    }
    throw new Error(`unexpected read ${path}`);
  };
  return { get, reads, commits };
}

/** S13's history: D deployed, P needs #902, Q is #902, R unrelated. */
export const MATRIX = [
  { id: 'd0', pr: 900 },
  { id: 'a1', pr: 901, requires: [902] },
  { id: 'b2', pr: 902 },
  { id: 'c3', pr: 903 },
];
export const [D, P, Q, R] = MATRIX.map(s => sha(s.id));
