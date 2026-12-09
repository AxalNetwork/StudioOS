/**
 * #10139: synthetic main histories for release prerequisites. Every SHA, pull request number and
 * message here is invented; none names a real commit. S13's acceptance matrix reads these rows.
 *
 * `history(steps)` builds a linear main from `{ id, pr?, requires?, message? }` steps and returns the
 * reads `prerequisiteVerdict` takes, answered from that history only.
 */
export const sha = id => id.padEnd(40, '0').replace(/[^0-9a-f]/g, 'f');

export function history(steps) {
  const order = steps.map(s => sha(s.id));
  const message = s => s.message ?? [`synthetic ${s.id}${s.pr ? ` (#${s.pr})` : ''}`, '',
    ...(s.requires ?? []).map(n => `Release-Requires: #${n}`)].join('\n');
  const commits = steps.map(s => ({ sha: sha(s.id), commit: { message: message(s) } }));
  const merged = new Map(steps.filter(s => s.pr).map(s => [s.pr, sha(s.id)]));
  const index = x => order.indexOf(x);
  return {
    // deployed...candidate as the compare API lists it; `deployed` null means nothing shipped yet.
    range(deployed, candidate) {
      const from = deployed ? index(sha(deployed)) + 1 : 0;
      const list = commits.slice(from, index(sha(candidate)) + 1);
      return { total_commits: list.length, commits: list };
    },
    reads: (open = []) => ({
      getPull: async n => (merged.has(n) ? { number: n, merged_at: '2026-12-09T00:00:00Z', merge_commit_sha: merged.get(n) }
        : open.includes(n) ? { number: n, merged_at: null, merge_commit_sha: null } : null),
      contains: async (base, head) => index(base) >= 0 && index(base) <= index(head),
    }),
  };
}

/** The #10089/#10102 shape: the dependent lands first, its companion one commit later. */
export const COMPANION = [
  { id: 'a1', pr: 9001 },
  { id: 'b2', pr: 9002, requires: [9003] },
  { id: 'c3', pr: 9003 },
];
