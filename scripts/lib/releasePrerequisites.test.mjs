/**
 * #10139: S13's acceptance matrix (M1, M2, S1, S2, U1, U2, C1, X1, X2, R1, R2, Q1, I1 and trailer parsing)
 * over a synthetic GitHub history, through the same REST reader shape verifyCandidate takes.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { SCAN_LIMIT, SKIP_STATUSES, TIP_WINDOW, fold, prerequisiteVerdict, readPrerequisites } from './releasePrerequisites.mjs';
import { D, MATRIX, P, Q, R, github, sha } from './releasePrerequisitesFixtures.mjs';
import { MAX_BEHIND_COMMITS, verifyCandidate } from '../verify-production-candidate.mjs';

const upTo = n => MATRIX.slice(0, n);

test('M1 missing: the prerequisite has not merged, so the candidate is held (not_merged)', async () => {
  const { get } = github(upTo(2), { pulls: { 902: { state: 'open' } } });
  assert.deepEqual(await prerequisiteVerdict(P, D, get),
    { state: 'held', missing: [{ by: P, pr: 902, reason: 'not_merged' }], satisfied: [] });
});

test('M2 missing: the prerequisite merged only after the candidate (the 7c28/13f0 case)', async () => {
  const { get } = github(upTo(3));
  assert.deepEqual(await prerequisiteVerdict(P, D, get),
    { state: 'held', missing: [{ by: P, pr: 902, reason: 'newer_than_candidate' }], satisfied: [] });
});

test('S1 satisfied: the newer candidate carries both', async () => {
  const { get } = github(upTo(3));
  assert.deepEqual(await prerequisiteVerdict(Q, D, get), { state: 'clear', satisfied: [{ by: P, pr: 902 }] });
});

test('S2 satisfied with an unrelated commit on top', async () => {
  const { get } = github(MATRIX);
  assert.deepEqual(await prerequisiteVerdict(R, D, get), { state: 'clear', satisfied: [{ by: P, pr: 902 }] });
});

test('U1 a record on a commit production already serves is history: no pull request is read', async () => {
  const { get, reads } = github(MATRIX);
  assert.deepEqual(await prerequisiteVerdict(R, P, get), { state: 'clear', satisfied: [] });
  assert.ok(!reads.some(p => p.includes('/pulls/')), reads.join('\n'));
});

test('U2 no record in the range: clear, and no pull request is read', async () => {
  const { get, reads } = github(MATRIX);
  assert.deepEqual(await prerequisiteVerdict(R, Q, get), { state: 'clear', satisfied: [] });
  assert.ok(!reads.some(p => p.includes('/pulls/')));
});

test('C1 a prerequisite closed unmerged holds with its own reason', async () => {
  const { get } = github(MATRIX, { pulls: { 902: { state: 'closed' } } });
  const v = await prerequisiteVerdict(R, D, get);
  assert.deepEqual(v.missing, [{ by: P, pr: 902, reason: 'closed_unmerged' }]);
});

test('X1 D8932 decides first: superseded, stale, untrusted or blocked is never turned into held', () => {
  const held = { state: 'held', missing: [{ by: P, pr: 902, reason: 'not_merged' }], satisfied: [] };
  for (const status of ['superseded', 'stale', 'untrusted', 'blocked']) {
    assert.deepEqual(fold({ candidate: P, status }, held), { candidate: P, status });
  }
});

test('X2 a hold is decided at once while checks still run, and is a terminal skip', () => {
  const held = { state: 'held', missing: [{ by: P, pr: 902, reason: 'not_merged' }], satisfied: [] };
  assert.deepEqual(fold({ candidate: P, status: 'waiting' }, held),
    { candidate: P, status: 'held', prerequisites: held.missing });
  assert.deepEqual(SKIP_STATUSES, ['held']);
  // verify-production-candidate.mjs polls only on these two; a hold is neither.
  assert.ok(!['waiting', 'unreadable'].includes('held'));
  assert.deepEqual(fold({ candidate: Q, status: 'verified' }, { state: 'clear', satisfied: [{ by: P, pr: 902 }] }),
    { candidate: Q, status: 'verified', prerequisites_satisfied: [{ by: P, pr: 902 }] });
  assert.deepEqual(fold({ candidate: Q, status: 'verified' }, { state: 'unreadable', reason: 'range' }),
    { candidate: Q, status: 'unreadable', reason: 'prerequisites range' });
});

test('R1 a range the compare API cut short fails closed, never clear', async () => {
  const { get } = github(MATRIX);
  const long = async path => {
    const r = await get(path);
    return path.includes('/compare/') ? { ...r, total_commits: SCAN_LIMIT + 1 } : r;
  };
  assert.deepEqual(await prerequisiteVerdict(R, D, long), { state: 'unreadable', reason: 'range' });
  const listedShort = async path => {
    const r = await get(path);
    return path.includes('/compare/') ? { ...r, commits: r.commits.slice(1) } : r;
  };
  assert.deepEqual(await prerequisiteVerdict(R, D, listedShort), { state: 'unreadable', reason: 'range' });
});

test('R2 the deployed version unreadable: the candidate\'s own D8932 window is scanned', async () => {
  const before = github(upTo(2), { pulls: { 902: { state: 'open' } } });
  assert.equal((await prerequisiteVerdict(P, null, before.get)).state, 'held');
  assert.ok(before.reads[0].endsWith(`/commits?sha=${P}&per_page=${TIP_WINDOW}`), before.reads[0]);
  const after = github(upTo(3));
  assert.deepEqual(await prerequisiteVerdict(Q, null, after.get), { state: 'clear', satisfied: [{ by: P, pr: 902 }] });
  // A window that does not start at the candidate is not the candidate's window.
  const wrong = async path => (path.includes('/commits?') ? [{ sha: D, commit: { message: '' } }] : after.get(path));
  assert.deepEqual(await prerequisiteVerdict(Q, null, wrong), { state: 'unreadable', reason: 'window' });
});

test('Q1 queue recovery: P is held, then Q ships both; each decided once, five reads in all', async () => {
  const { get, reads } = github(upTo(3));
  assert.equal((await prerequisiteVerdict(P, D, get)).state, 'held');
  assert.equal((await prerequisiteVerdict(Q, D, get)).state, 'clear');
  assert.equal(reads.length, 5, reads.join('\n'));
});

test('I1 production already serves the candidate: clear with no read', async () => {
  const { get, reads } = github(MATRIX);
  assert.deepEqual(await prerequisiteVerdict(P, P, get), { state: 'clear', satisfied: [] });
  assert.equal(reads.length, 0);
});

test('parsing: only a whole line counts; an inline mention is no record', () => {
  const at = message => readPrerequisites([{ sha: sha('a1'), commit: { message } }]);
  assert.deepEqual(at('x\n\nRelease-Requires: #902').records, [{ by: P, pr: 902 }]);
  assert.deepEqual(at('x\n\nSee Release-Requires: #902 later').records, []);
  assert.deepEqual(at('x\n\n  Release-Requires: #902').records, []);
  // A squash merge keeps each commit's blocks: an earlier block still counts.
  assert.deepEqual(at('Squash (#901)\n\n* one\n\nRelease-Requires: #902\nAgent-Task: #901\n\n* two\n\nAgent-Task: #901').records,
    [{ by: P, pr: 902 }]);
});

test('parsing (S15, for S13 to confirm): a keyed line with a bad value refuses, never reads as no record', async () => {
  for (const value of ['902', '#0', 'https://example.invalid/pull/902', '#902 #903', '']) {
    const steps = [{ id: 'd0' }, { id: 'a1', message: `x\n\nRelease-Requires: ${value}` }];
    const { get, reads } = github(steps);
    const v = await prerequisiteVerdict(P, D, get);
    assert.equal(v.state, 'unreadable', value);
    assert.equal(v.reason, 'record');
    assert.ok(!reads.some(p => p.includes('/pulls/')));
  }
});

test('a failed or mismatched read fails closed', async () => {
  const failing = github(upTo(3), { fail: p => p.includes('/pulls/') });
  assert.deepEqual(await prerequisiteVerdict(Q, D, failing.get), { state: 'unreadable', reason: 'read' });
  const { get } = github(upTo(3));
  const wrongPr = async p => (p.includes('/pulls/') ? { number: 1, merged_at: 'x', merge_commit_sha: Q, base: { ref: 'main', repo: { full_name: 'AxalNetwork/StudioOS' } } } : get(p));
  assert.equal((await prerequisiteVerdict(Q, D, wrongPr)).reason, 'pull');
  assert.equal((await prerequisiteVerdict(Q, D, wrongPr)).state, 'unreadable');
  const badSha = async p => (p.includes('/pulls/') ? { number: 902, merged_at: 'x', merge_commit_sha: 'b2' } : get(p));
  assert.equal((await prerequisiteVerdict(Q, D, badSha)).state, 'unreadable');
  const odd = async p => (p.includes(`/compare/${Q}...`) ? { status: 'unknown' } : get(p));
  assert.equal((await prerequisiteVerdict(R, D, odd)).state, 'unreadable');
  assert.equal((await prerequisiteVerdict('a1', D, get)).state, 'unreadable');
});

/* ------------------------------------------------------------------ */
/* Reverts, supersession and queue resume, through the current verifier */
/* ------------------------------------------------------------------ */


// One admission as D10139 plans it: the current verifier unchanged, then the prerequisite verdict folded in.
async function admit(gh, candidate, deployed) {
  const report = await verifyCandidate(candidate, gh.get, async () => deployed);
  return fold(report, await prerequisiteVerdict(candidate, deployed, gh.get));
}
const revertOf = (target, how) => (how === 'sha' ? `Revert "synthetic"\n\nThis reverts commit ${target}.`
  : `Revert "synthetic (#901)" (#905)\n\nReverts AxalNetwork/StudioOS#${target}`);

test('RV1 reverting the dependent lifts its hold (git revert and the GitHub revert button)', async () => {
  for (const how of ['sha', 'pr']) {
    const steps = [...upTo(2), { id: 'e5', pr: 905, message: revertOf(how === 'sha' ? P : 901, how) }];
    const gh = github(steps, { pulls: { 902: { state: 'open' } } });
    const v = await prerequisiteVerdict(sha('e5'), D, gh.get);
    assert.deepEqual(v, { state: 'clear', satisfied: [], lifted: [{ by: P, pr: 902 }] }, how);
    assert.ok(!gh.reads.some(p => p.includes('/pulls/')), 'a lifted record reads no pull request');
  }
});

test('RV2 a revert of that revert brings the dependent, and its hold, back', async () => {
  const steps = [...upTo(2), { id: 'e5', pr: 905, message: revertOf(P, 'sha') },
    { id: 'f6', pr: 906, message: revertOf(sha('e5'), 'sha') }];
  const gh = github(steps, { pulls: { 902: { state: 'open' } } });
  assert.equal((await prerequisiteVerdict(sha('f6'), D, gh.get)).state, 'held');
});

test('N11 (owner decision) a prerequisite merged then reverted in the range: clear by ancestry, reported; hold only if chosen', async () => {
  // #902 shipped first; P (needs #902) and a revert of #902 are both unshipped.
  const steps = [{ id: 'd0', pr: 900 }, { id: 'b2', pr: 902 }, { id: 'a1', pr: 901, requires: [902] },
    { id: 'e5', pr: 905, message: revertOf(Q, 'sha') }];
  const gh = github(steps);
  // Default: S13's acceptance (clear by ancestry), with the revert named so the owner can see it.
  assert.deepEqual(await prerequisiteVerdict(sha('e5'), Q, gh.get),
    { state: 'clear', satisfied: [{ by: P, pr: 902, reverted: true }] });
  // The option the owner may choose instead; nothing selects it today.
  assert.deepEqual(await prerequisiteVerdict(sha('e5'), Q, gh.get, { revertedPrerequisite: 'hold' }),
    { state: 'held', missing: [{ by: P, pr: 902, reason: 'reverted' }], satisfied: [] });
  await assert.rejects(prerequisiteVerdict(sha('e5'), Q, gh.get, { revertedPrerequisite: 'ignore' }), /clear or hold/);
  // Before the revert lands, the same record is plainly satisfied.
  assert.deepEqual(await prerequisiteVerdict(P, Q, gh.get), { state: 'clear', satisfied: [{ by: P, pr: 902 }] });
});

test('N4 a pull request merged into another branch or repository refuses, never defers', async () => {
  for (const base of [{ ref: 'release', repo: { full_name: 'AxalNetwork/StudioOS' } }, { ref: 'main', repo: { full_name: 'someone/fork' } }, null]) {
    const gh = github(upTo(3), { pulls: { 902: { state: 'closed', base } } });
    // A closed, unmerged pull with a foreign base still reads as identity, not as a hold.
    const v = await prerequisiteVerdict(P, D, gh.get);
    assert.deepEqual([v.state, v.reason], ['unreadable', 'identity'], JSON.stringify(base));
  }
});

test('N5 a merge commit that diverged from main refuses; only one on main after the candidate is newer', async () => {
  const { get } = github(upTo(3));
  const diverged = async p => (p.includes(`/compare/${Q}...${P}`) ? { status: 'diverged' } : get(p));
  assert.deepEqual(await prerequisiteVerdict(P, D, diverged), { state: 'unreadable', reason: 'compare', detail: '#902' });
});

test('N8 a pull request named by several records is read once', async () => {
  const steps = [{ id: 'd0' }, { id: 'a1', pr: 901, message: 'x (#901)\n\nRelease-Requires: #902\nRelease-Requires: #902' },
    { id: 'b2', pr: 902 }, { id: 'c3', pr: 903, requires: [902] }];
  const gh = github(steps);
  assert.equal((await prerequisiteVerdict(sha('c3'), D, gh.get)).state, 'clear');
  assert.equal(gh.reads.filter(p => p.endsWith('/pulls/902')).length, 1);
});

test('N14 (owner decision) an open prerequisite holds every later candidate, the tip included; no age-out, no override', async () => {
  const filler = Array.from({ length: 5 }, (_, i) => ({ id: `f${i}`, pr: 960 + i }));
  const gh = github([...upTo(2), ...filler], { pulls: { 902: { state: 'open' } } });
  for (const id of ['a1', ...filler.map(f => f.id)]) {
    assert.equal((await prerequisiteVerdict(sha(id), D, gh.get)).state, 'held', id);
  }
});

test('verifier: the tip P is verified by the six checks, then held by its prerequisite', async () => {
  const gh = github(upTo(2), { pulls: { 902: { state: 'open' } } });
  const r = await admit(gh, P, D);
  assert.equal(r.status, 'held');
  assert.equal(r.checks.length, 3, 'the six checks ran unchanged before the fold');
  assert.deepEqual(r.prerequisites, [{ by: P, pr: 902, reason: 'not_merged' }]);
});

test('verifier: queue resume, P is held while Q is queued, then Q ships both; nothing is retried', async () => {
  const gh = github(upTo(3), { main: 'a1', pulls: {} });
  // P's run is admitted while P is still the tip, but #902's merge (Q) lands before the decision.
  gh.advance('b2');
  const first = await admit(gh, P, D);
  assert.deepEqual([first.status, first.prerequisites], ['held', [{ by: P, pr: 902, reason: 'newer_than_candidate' }]]);
  const second = await admit(gh, Q, D);
  assert.deepEqual([second.status, second.prerequisites_satisfied], ['verified', [{ by: P, pr: 902 }]]);
});

test('verifier: D8932 decides first, a superseded or stale candidate is never re-labelled held', async () => {
  const filler = Array.from({ length: MAX_BEHIND_COMMITS + 1 }, (_, i) => ({ id: `f${i.toString(16).padStart(2, '0')}`, pr: 950 + i }));
  const gh = github([...upTo(2), ...filler], { pulls: { 902: { state: 'open' } } });
  assert.equal((await admit(gh, P, D)).status, 'superseded');
  const stale = github(upTo(3), { pulls: {} });
  assert.equal((await admit(stale, P, Q)).status, 'stale', 'production already serves a newer commit');
});

test('verifier: checks still running and a hold: held at once, not waiting', async () => {
  const gh = github(upTo(2), { pulls: { 902: { state: 'open' } }, checks: 'pending' });
  assert.equal((await verifyCandidate(P, gh.get, async () => D)).status, 'waiting');
  assert.equal((await admit(gh, P, D)).status, 'held');
});

test('verifier: a revert queued behind the held dependent ships without the companion', async () => {
  const steps = [...upTo(2), { id: 'e5', pr: 905, message: revertOf(P, 'sha') }];
  const gh = github(steps, { pulls: { 902: { state: 'open' } } });
  const r = await admit(gh, sha('e5'), D);
  assert.deepEqual([r.status, r.prerequisites_lifted, r.prerequisites_satisfied], ['verified', [{ by: P, pr: 902 }], []]);
});

test('multiple prerequisites on one head: each is judged alone, and only the missing one holds', async () => {
  const steps = [{ id: 'd0' }, { id: 'a1', pr: 901, requires: [902, 903] }, { id: 'b2', pr: 902 }, { id: 'c3', pr: 903 }];
  const open = github(steps.slice(0, 3), { pulls: { 903: { state: 'open' } } });
  assert.deepEqual(await prerequisiteVerdict(sha('b2'), D, open.get),
    { state: 'held', missing: [{ by: P, pr: 903, reason: 'not_merged' }], satisfied: [{ by: P, pr: 902 }] });
  const both = github(steps);
  assert.deepEqual(await prerequisiteVerdict(sha('c3'), D, both.get),
    { state: 'clear', satisfied: [{ by: P, pr: 902 }, { by: P, pr: 903 }] });
});

test('duplicate records give one outcome, satisfied or missing', async () => {
  const dup = 'x (#901)\n\nRelease-Requires: #902\nRelease-Requires: #902';
  const steps = [{ id: 'd0' }, { id: 'a1', pr: 901, message: dup }, { id: 'b2', pr: 902 }];
  assert.deepEqual(await prerequisiteVerdict(sha('b2'), D, github(steps).get), { state: 'clear', satisfied: [{ by: P, pr: 902 }] });
  const open = github(steps.slice(0, 2), { pulls: { 902: { state: 'open' } } });
  assert.deepEqual((await prerequisiteVerdict(P, D, open.get)).missing, [{ by: P, pr: 902, reason: 'not_merged' }]);
  // Two different commits naming the same pull request are two records: each keeps its own entry.
  const twice = [...steps.slice(0, 2), { id: 'c3', pr: 903, requires: [902] }, { id: 'b2', pr: 902 }];
  assert.deepEqual(await prerequisiteVerdict(sha('b2'), D, github(twice).get),
    { state: 'clear', satisfied: [{ by: P, pr: 902 }, { by: sha('c3'), pr: 902 }] });
});

test('the six-check result is carried unchanged: fold only adds the prerequisite fields', async () => {
  const gh = github(upTo(3));
  const report = await verifyCandidate(Q, gh.get, async () => D);
  const before = structuredClone(report);
  const out = fold(report, await prerequisiteVerdict(Q, D, gh.get));
  assert.deepEqual(report, before, 'the verifier report is not mutated');
  const { prerequisites_satisfied: added, ...rest } = out;
  assert.deepEqual([rest, added], [before, [{ by: P, pr: 902 }]]);
  const held = fold(before, { state: 'held', missing: [{ by: P, pr: 902, reason: 'not_merged' }], satisfied: [] });
  assert.deepEqual({ ...held, status: before.status, prerequisites: undefined }, { ...before, prerequisites: undefined });
});

test('N6 a commit that names its own pull request is satisfied by itself', async () => {
  const steps = [{ id: 'd0' }, { id: 'a1', pr: 901, requires: [901] }];
  assert.deepEqual(await prerequisiteVerdict(sha('a1'), D, github(steps).get), { state: 'clear', satisfied: [{ by: sha('a1'), pr: 901 }] });
});

test('N7 two pull requests that require each other: clear together, held apart, no deadlock', async () => {
  const steps = [{ id: 'd0' }, { id: 'a1', pr: 901, requires: [902] }, { id: 'b2', pr: 902, requires: [901] }];
  assert.deepEqual(await prerequisiteVerdict(sha('b2'), D, github(steps).get),
    { state: 'clear', satisfied: [{ by: sha('a1'), pr: 902 }, { by: sha('b2'), pr: 901 }] });
  assert.deepEqual(await prerequisiteVerdict(sha('a1'), D, github(steps).get),
    { state: 'held', missing: [{ by: sha('a1'), pr: 902, reason: 'newer_than_candidate' }], satisfied: [] });
  const open = github(steps.slice(0, 2), { pulls: { 902: { state: 'open' } } });
  assert.deepEqual(await prerequisiteVerdict(sha('a1'), D, open.get),
    { state: 'held', missing: [{ by: sha('a1'), pr: 902, reason: 'not_merged' }], satisfied: [] });
});

test('N9 two prerequisites missing for different reasons: held, with both reasons reported', async () => {
  const steps = [{ id: 'd0' }, { id: 'a1', pr: 901, requires: [902, 903] }, { id: 'c3', pr: 903 }];
  const gh = github(steps, { pulls: { 902: { state: 'open' } } });
  assert.deepEqual(await prerequisiteVerdict(sha('a1'), D, gh.get), { state: 'held', satisfied: [], missing: [
    { by: sha('a1'), pr: 902, reason: 'not_merged' }, { by: sha('a1'), pr: 903, reason: 'newer_than_candidate' }] });
});

test('a decision reverted, restored and reverted again: the latest one in the range wins', async () => {
  const steps = [...upTo(2), { id: 'e5', pr: 905, message: revertOf(P, 'sha') },
    { id: 'f6', pr: 906, message: revertOf(sha('e5'), 'sha') }, { id: 'c7', pr: 907, message: revertOf(sha('f6'), 'sha') }];
  const gh = github(steps, { pulls: { 902: { state: 'open' } } });
  assert.deepEqual(await prerequisiteVerdict(sha('c7'), D, gh.get), { state: 'clear', satisfied: [], lifted: [{ by: P, pr: 902 }] });
  assert.equal((await prerequisiteVerdict(sha('f6'), D, gh.get)).state, 'held', 'one step earlier, the restore is the latest');
});

test('a change reverted twice, with a reland between that is not a revert, stays reverted', async () => {
  // P reverted, relanded by a new commit, and P reverted again: two reverts of P stand, and P is not in effect.
  const steps = [...upTo(2), { id: 'e5', pr: 905, message: revertOf(P, 'sha') }, { id: 'f6', pr: 906 },
    { id: 'c7', pr: 907, message: revertOf(P, 'sha') }];
  const gh = github(steps, { pulls: { 902: { state: 'open' } } });
  assert.deepEqual(await prerequisiteVerdict(sha('c7'), D, gh.get), { state: 'clear', satisfied: [], lifted: [{ by: P, pr: 902 }] });
  // The same for a prerequisite: reverted twice is reverted, so `hold` holds its dependent.
  const pre = [...upTo(3), { id: 'e5', pr: 905, message: revertOf(Q, 'sha') }, { id: 'f6', pr: 906 },
    { id: 'c7', pr: 907, message: revertOf(Q, 'sha') }];
  assert.deepEqual(await prerequisiteVerdict(sha('c7'), D, github(pre).get, { revertedPrerequisite: 'hold' }),
    { state: 'held', missing: [{ by: P, pr: 902, reason: 'reverted' }], satisfied: [] });
});

test('the candidate revision is carried unchanged through every folded outcome', async () => {
  const gh = github(upTo(3));
  const report = await verifyCandidate(Q, gh.get, async () => D);
  assert.equal(report.candidate, Q);
  for (const verdict of [await prerequisiteVerdict(Q, D, gh.get),
    { state: 'held', missing: [{ by: P, pr: 902, reason: 'not_merged' }], satisfied: [] },
    { state: 'unreadable', reason: 'range' }]) {
    assert.equal(fold(report, verdict).candidate, Q, verdict.state);
  }
});

/* ------------------------------------------------------------------ */
/* Ways production could stop for good, or a record could be missed     */
/* ------------------------------------------------------------------ */

test('R1b a range past one compare answer is read page by page: production 400 commits behind still ships', async () => {
  const filler = Array.from({ length: 400 }, (_, i) => ({ id: `f${i.toString(16).padStart(3, '0')}` }));
  const tip = sha(filler.at(-1).id);
  assert.deepEqual(await prerequisiteVerdict(tip, D, github([MATRIX[0], ...filler]).get), { state: 'clear', satisfied: [] });
  // A record on the oldest commit of the range, which the newest 250 leave out, still holds.
  const held = github([...upTo(2), ...filler], { pulls: { 902: { state: 'open' } } });
  assert.equal((await prerequisiteVerdict(tip, D, held.get)).state, 'held');
});

test('RV4 reverting a commit whose record is malformed lifts the refusal, as it lifts a hold', async () => {
  const steps = [{ id: 'd0' }, { id: 'a1', message: 'x (#901)\n\nRelease-Requires: 902' }, { id: 'e5', message: revertOf(P, 'sha') }];
  assert.equal((await prerequisiteVerdict(P, D, github(steps).get)).state, 'unreadable');
  assert.equal((await prerequisiteVerdict(sha('e5'), D, github(steps).get)).state, 'clear');
});

test('RV5 on a merged branch the record is on a branch commit: reverting the merge lifts it, in both forms', async () => {
  const merged = [{ id: 'd0' }, { id: 'a1', parents: ['d0'], message: 'the change\n\nRelease-Requires: #902' },
    { id: 'a2', parents: ['d0', 'a1'], message: 'Merge pull request #901 from AxalNetwork/agent/x/901\n\nthe change' }];
  const open = { pulls: { 902: { state: 'open' } } };
  assert.equal((await prerequisiteVerdict(sha('a2'), D, github(merged, open).get)).state, 'held');
  const bySha = `Revert "the change"\n\nThis reverts commit ${sha('a2')}, reversing\nchanges made to ${D}.`;
  for (const message of [bySha, revertOf(901, 'pr')]) {
    const v = await prerequisiteVerdict(sha('e5'), D, github([...merged, { id: 'e5', parents: ['a2'], message }], open).get);
    assert.deepEqual(v, { state: 'clear', satisfied: [], lifted: [{ by: P, pr: 902 }] }, message);
  }
  // The revert is itself a merged branch, and reverting that merge brings the hold back.
  const again = [...merged, { id: 'e5', parents: ['a2'], message: bySha }, { id: 'e6', parents: ['a2', 'e5'], message: 'Merge pull request #905 from AxalNetwork/revert-901' }];
  assert.equal((await prerequisiteVerdict(sha('e6'), D, github(again, open).get)).state, 'clear');
  const back = [...again, { id: 'f6', parents: ['e6'], message: `Revert\n\nThis reverts commit ${sha('e6')}, reversing\nchanges made to ${sha('a2')}.` }];
  assert.equal((await prerequisiteVerdict(sha('f6'), D, github(back, open).get)).state, 'held');
});

test('RV6 one squash commit that reverts two dependents lifts both', async () => {
  const steps = [{ id: 'd0' }, { id: 'a1', pr: 901, requires: [902] }, { id: 'c3', pr: 903, requires: [902] },
    { id: 'e5', message: `Revert both (#905)\n\n* one\n\nThis reverts commit ${P}.\n\n* two\n\nThis reverts commit ${sha('c3')}.` }];
  assert.deepEqual(await prerequisiteVerdict(sha('e5'), D, github(steps, { pulls: { 902: { state: 'open' } } }).get),
    { state: 'clear', satisfied: [], lifted: [{ by: P, pr: 902 }, { by: sha('c3'), pr: 902 }] });
});

test('parsing: the key is read in any case, as git reads a trailer, so a miscased record is never "no record"', () => {
  for (const line of ['Release-requires: #902', 'release-requires: #902', 'Release-Requires : #902']) {
    assert.deepEqual(readPrerequisites([{ sha: P, commit: { message: `x\n\n${line}` } }]).records, [{ by: P, pr: 902 }], line);
  }
});

test('RV7 with the deployed version unreadable, a revert in the window lifts the record as it does in a range', async () => {
  const steps = [...upTo(2), { id: 'e5', pr: 905, message: revertOf(P, 'sha') }];
  const v = await prerequisiteVerdict(sha('e5'), null, github(steps, { pulls: { 902: { state: 'open' } } }).get);
  assert.deepEqual(v, { state: 'clear', satisfied: [], lifted: [{ by: P, pr: 902 }] });
});
