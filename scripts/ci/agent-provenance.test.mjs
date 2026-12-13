// D8068 (#8068): the identity chain's parser, held to AGENTS.md § "Identity trailers", and the
// check run end to end on fixture git repositories: a chained commit passes, a commit without
// trailers fails, and provenance.json is written either way.
//
//   node --test scripts/ci/agent-provenance.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  CUTOVER, LEGACY_SESSION, MAX_COMMITS, TRAILERS, bindCandidate, bindMain, branchIssue, checkCommit, checkRange, classifyPr, gitResolvePr, main, mergedInCommits, parseTrailers, readLinkedTasks, readPrMerges, renderShadow, shadowMain, shadowRows, shown,
} from './agent-provenance.mjs';

const ROOT = new URL('../../', import.meta.url);
const read = (p) => readFileSync(new URL(p, ROOT), 'utf8');

/** AGENTS.md's "### Identity trailers" section, up to the next heading of its level or above. */
function section() {
  const md = read('AGENTS.md');
  const from = md.indexOf('\n### Identity trailers\n');
  assert.ok(from >= 0, 'AGENTS.md has no "### Identity trailers" section');
  const rest = md.slice(from + 1);
  const next = rest.slice(1).search(/\n#{1,3} /);
  return { md, from, text: next === -1 ? rest : rest.slice(0, next + 2) };
}

/** The section's table: one row per trailer, in order. */
function documentedRows(text) {
  return [...text.matchAll(/^\| `([A-Za-z-]+)` \| (.+?) \| `([^`]+)` \|$/gm)].map(([, key, value, example]) => ({ key, value, example }));
}

const CHAIN = 'Agent-Slot: S08\nAgent-Task: #8068\nAgent-Run: manual\nAgent-Session: https://claude.ai/code/session_01Fixture';
const commit = (message, extra = {}) => ({ sha: 'a'.repeat(40), parents: ['b'.repeat(40)], committedAt: '2026-11-21T12:00:00Z', message, ...extra });

test('AGENTS.md documents exactly the trailers the parser requires, in order, and each example passes', () => {
  const { text } = section();
  const rows = documentedRows(text);
  assert.deepEqual(rows.map((r) => r.key), Object.keys(TRAILERS), 'the table and TRAILERS name the same keys in the same order');
  for (const { key, example } of rows) assert.equal(TRAILERS[key](example), true, `${key}: the documented example ${example} is refused`);
  // The fenced example is a whole trailer block the check accepts as written.
  const fence = /```text\n([\s\S]*?)\n```/.exec(text)?.[1];
  assert.ok(fence, 'the section carries a fenced example block');
  const row = checkCommit(commit(`docs: an example\n\n${fence}\n`));
  assert.deepEqual(row.problems, [], `the documented block is refused: ${row.problems.join('; ')}`);
  assert.equal(row.slot, rows[0].example);
});

test('AGENTS.md states the cutover, the legacy trailer and the local command the script really takes', () => {
  const { text } = section();
  const flat = text.replace(/\s+/g, ' ');
  assert.ok(flat.includes(`dated before \`${CUTOVER}\` may give \`${LEGACY_SESSION}\` in place of \`Agent-Session\``), 'the cutover sentence names the script\'s CUTOVER and LEGACY_SESSION');
  assert.match(flat, /`node scripts\/ci\/agent-provenance\.mjs --base origin\/main --head HEAD`/);
  assert.match(flat, /exactly once/);
  assert.match(flat, /`agent-provenance\.yml`/);
});

test('the boundaries the table states are the ones the parser draws', () => {
  const { text } = section();
  const rows = Object.fromEntries(documentedRows(text).map((r) => [r.key, r.value]));
  assert.match(rows['Agent-Slot'], /`S01` to `S99`/);
  const slot = TRAILERS['Agent-Slot'];
  for (const ok of ['S01', 'S08', 'S37', 'S99']) assert.equal(slot(ok), true, ok);
  for (const bad of ['S00', 'S1', 'S100', 's08', 'S08 ', 'SS08', '08']) assert.equal(slot(bad), false, bad);
  assert.match(rows['Agent-Task'], /`#` and the issue number/);
  const task = TRAILERS['Agent-Task'];
  for (const ok of ['#1', '#8068']) assert.equal(task(ok), true, ok);
  for (const bad of ['8068', '#0', '#08068', '#x', '# 8068', 'AxalNetwork/StudioOS#8068']) assert.equal(task(bad), false, bad);
  assert.match(rows['Agent-Run'], /the CI run id, or `manual`/);
  const run = TRAILERS['Agent-Run'];
  for (const ok of ['manual', '1', '19674512345']) assert.equal(run(ok), true, ok);
  for (const bad of ['Manual', 'MANUAL', '0', '-1', 'run-1', '1.5', '']) assert.equal(run(bad), false, bad);
  assert.match(rows['Agent-Session'], /`https:\/\/` URL/);
  const session = TRAILERS['Agent-Session'];
  for (const ok of ['https://claude.ai/code/session_01Ke8rdS1xCWZESNZHhhUiDX', 'https://example.org']) assert.equal(session(ok), true, ok);
  for (const bad of ['http://claude.ai/code/session_x', 'https://user:pw@claude.ai/x', 'https://localhost/x', 'claude.ai/code/x',
    'https://claude.ai/a b', 'https://claude.ai/x?token=1', `https://claude.ai/${'x'.repeat(200)}`]) assert.equal(session(bad), false, bad);
});

test('the trailer block is the last paragraph, never the subject, and only when every line is a trailer', () => {
  assert.deepEqual([...parseTrailers(`fix: a\n\nbody\n\n${CHAIN}\n`).keys()], Object.keys(TRAILERS));
  assert.equal(parseTrailers(CHAIN).size, 0, 'a one-paragraph message is a subject, not a trailer block');
  assert.equal(parseTrailers(`fix: a\n\n${CHAIN}\nand some prose\n`).size, 0, 'a prose line spoils the block');
  assert.equal(parseTrailers(`fix: a\n\n${CHAIN}\n\nlater prose\n`).size, 0, 'trailers above the last paragraph do not count');
  assert.equal(parseTrailers(`fix: a\r\n\r\n${CHAIN.replace(/\n/g, '\r\n')}\r\n`).size, 4, 'CRLF messages read the same');
  assert.deepEqual(parseTrailers('fix: a\n\nAgent-Slot: S08\nAgent-Slot: S09').get('Agent-Slot'), ['S08', 'S09']);
});

// D10098: #9911's 29ff5c8724 and 3cd3d3fc82, in shape. The session wrote the whole chain, and the tool then
// appended its attribution after a blank line. Both paragraphs are trailers, so both count.
test('a trailer block split by a blank line is still one block; prose after it, or a repeat across it, still fails', () => {
  const attribution = 'Co-Authored-By: Example <a@example.invalid>\nClaude-Session: https://claude.ai/code/session_01Example';
  const split = commit(`fix: a\n\nbody\n\n${CHAIN}\n\n${attribution}\n`, { committedAt: '2026-12-05T10:00:00Z' });
  const row = checkCommit(split);
  assert.deepEqual(row.problems, []);
  assert.deepEqual([row.slot, row.task, row.run, row.sessionTrailer], ['S08', '#8068', 'manual', 'Agent-Session']);
  assert.deepEqual([...parseTrailers(`fix: a\n\n${CHAIN}\n\n${attribution}`).keys()],
    [...Object.keys(TRAILERS), 'Co-Authored-By', 'Claude-Session']);
  // Unchanged: prose after the trailers voids them, the subject never counts, and a key given in both
  // paragraphs is given twice.
  assert.equal(parseTrailers(`fix: a\n\n${CHAIN}\n\n${attribution}\n\nlater prose`).size, 0);
  assert.equal(parseTrailers(`${CHAIN}\n\n${attribution}`).has('Agent-Slot'), false, 'the subject paragraph is never a trailer');
  assert.deepEqual(checkCommit(commit(`fix: a\n\n${CHAIN}\n\nAgent-Slot: S08`)).problems, ['Agent-Slot given 2 times']);
  // #9887's c9d5732cce and #9866's merges, in shape: a co-author alone is not a chain.
  assert.deepEqual(checkCommit(commit('Name the fix\n\nbody\n\nCo-authored-by: Someone <s@example.invalid>')).problems,
    Object.keys(TRAILERS).map((k) => `missing ${k}`));
});

// D10098: the message shapes found in 4,835 real commits (main and every agent/** branch since 2026-10-01). Against
// the last-paragraph parser, none went from pass to fail. 271 went from fail to pass: 264 GitHub squashes on main and
// 7 branch commits, each carrying a whole chain split by an attribution paragraph.
test('real historical shapes read as they should, and malformed or partial chains still fail', () => {
  const at = { committedAt: '2026-12-05T10:00:00Z' };
  // GitHub's squash: the PR's chain, then GitHub's own Co-authored-by paragraph.
  const squash = checkCommit(commit(`feat: x (#9282) (#9911)\n\n* part one\n\n${CHAIN}\n\nCo-authored-by: Claude <noreply@anthropic.com>`, at));
  assert.deepEqual([squash.problems, squash.slot], [[], 'S08']);
  // 006b50d4e2's shape: a lone Claude-Session and a co-author name a session but no slot, task or run.
  assert.deepEqual(checkCommit(commit('D4624: stop (#4947)\n\nClaude-Session: https://claude.ai/code/session_01Old\n\nCo-authored-by: Claude <noreply@anthropic.com>')).problems,
    ['missing Agent-Slot', 'missing Agent-Task', 'missing Agent-Run']);
  // A one-line body paragraph that happens to read Key: value joins the block; it adds a key and supplies none of the four.
  assert.deepEqual(checkCommit(commit(`fix: a\n\nRecord: D8728 part 3\n\n${CHAIN}`)).problems, []);
  assert.deepEqual(checkCommit(commit('fix: a\n\nRecord: D8728 part 3\n\nCo-authored-by: A <a@example.invalid>')).problems,
    Object.keys(TRAILERS).map((k) => `missing ${k}`));
  // 11d4989d59's shape: a session given as a bare id is malformed, split or not.
  const bare = CHAIN.replace('https://claude.ai/code/session_01Fixture', 'session_01Fixture');
  assert.deepEqual(checkCommit(commit(`fix: a\n\n${bare}\n\nCo-Authored-By: A <a@example.invalid>`, at)).problems, ['Agent-Session "session_01Fixture" is malformed']);
  // Prose between the chain and the attribution: only the attribution is the block.
  assert.deepEqual(checkCommit(commit(`fix: a\n\n${CHAIN}\n\nA note.\n\nCo-Authored-By: A <a@example.invalid>`, at)).problems,
    Object.keys(TRAILERS).map((k) => `missing ${k}`));
  // The subject never joins the block, even when it reads Key: value.
  assert.deepEqual(checkCommit(commit(`Agent-Slot: S08\n\n${CHAIN.split('\n').slice(1).join('\n')}`)).problems, ['missing Agent-Slot']);
  // A blank separator that holds spaces or a tab still separates; CRLF reads the same.
  assert.deepEqual(checkCommit(commit(`fix: a\n\n${CHAIN}\n \t\nCo-Authored-By: A <a@example.invalid>`)).problems, []);
  assert.deepEqual(checkCommit(commit(`fix: a\r\n\r\n${CHAIN.replace(/\n/g, '\r\n')}\r\n\r\nCo-Authored-By: A <a@example.invalid>`)).problems, []);
  // An empty value, a key with a space, or a line with no colon voids its paragraph.
  assert.equal(parseTrailers(`fix: a\n\n${CHAIN}\nAgent-Note:`).size, 0);
  assert.equal(parseTrailers(`fix: a\n\n${CHAIN}\nAgent Note: x`).size, 0);
  assert.deepEqual([...parseTrailers(`fix: a\n\n${CHAIN}\n\nnot a trailer\nCo-Authored-By: A <a@example.invalid>`).keys()], []);
});

test('a commit passes with the full chain, and each missing, repeated or malformed trailer fails it', () => {
  const good = checkCommit(commit(`fix: a\n\n${CHAIN}\nCo-Authored-By: Example <a@example.invalid>`));
  assert.deepEqual(good.problems, []);
  assert.deepEqual([good.slot, good.task, good.run, good.sessionTrailer], ['S08', '#8068', 'manual', 'Agent-Session']);
  assert.deepEqual(checkCommit(commit('fix: no trailers at all')).problems, Object.keys(TRAILERS).map((k) => `missing ${k}`));
  for (const key of Object.keys(TRAILERS)) {
    const without = CHAIN.split('\n').filter((l) => !l.startsWith(`${key}:`)).join('\n');
    assert.deepEqual(checkCommit(commit(`fix: a\n\n${without}`)).problems, [`missing ${key}`], key);
    const twice = `${CHAIN}\n${CHAIN.split('\n').find((l) => l.startsWith(`${key}:`))}`;
    assert.deepEqual(checkCommit(commit(`fix: a\n\n${twice}`)).problems, [`${key} given 2 times`], key);
  }
  assert.deepEqual(checkCommit(commit(`fix: a\n\n${CHAIN.replace('S08', 'S8')}`)).problems, ['Agent-Slot "S8" is malformed']);
  assert.deepEqual(checkCommit(commit(`fix: a\n\n${CHAIN.replace('Agent-Slot', 'agent-slot')}`)).problems,
    ['missing Agent-Slot'], 'keys are spelt as shown');
});

test(`${LEGACY_SESSION} stands in for Agent-Session only before the cutover`, () => {
  const legacy = CHAIN.replace('Agent-Session', LEGACY_SESSION);
  const before = checkCommit(commit(`fix: a\n\n${legacy}`, { committedAt: '2026-11-30T23:59:59Z' }));
  assert.deepEqual(before.problems, []);
  assert.equal(before.sessionTrailer, LEGACY_SESSION);
  assert.deepEqual(checkCommit(commit(`fix: a\n\n${legacy}`, { committedAt: CUTOVER })).problems,
    [`${LEGACY_SESSION} is accepted as Agent-Session only before ${CUTOVER}`]);
  assert.deepEqual(checkCommit(commit(`fix: a\n\n${legacy}`, { committedAt: 'not a date' })).problems.length, 1, 'an unreadable date is not before anything');
  // Both given: Agent-Session is the one read.
  const both = checkCommit(commit(`fix: a\n\n${CHAIN}\n${LEGACY_SESSION}: https://claude.ai/code/other`, { committedAt: CUTOVER }));
  assert.deepEqual(both.problems, []);
  assert.equal(both.session, 'https://claude.ai/code/session_01Fixture');
});

test('only a merge that adds nothing of its own is exempt', () => {
  const parents = ['b'.repeat(40), 'c'.repeat(40)];
  assert.equal(checkCommit(commit('Merge main', { parents, cleanMerge: true })).exempt, true);
  assert.deepEqual(checkCommit(commit('Merge main', { parents, cleanMerge: false })).problems.length, 4);
  assert.equal(checkCommit(commit('fix: a', { cleanMerge: true })).exempt, false, 'a single-parent commit is never a merge');
});

test('#8606: a pull request GitHub merged into the branch is exempt only when the list names it', () => {
  // GitHub's squash: the merged PR's trailers, then its own Co-authored-by paragraph. Since D10098 both
  // paragraphs are the trailer block, so the squash reads as the merged PR's own chain, S22 and #8253.
  const squash = commit(`feat: x (#8253) (#8270)\n\n${CHAIN.replace('S08', 'S22').replace('#8068', '#8253')}\n\nCo-authored-by: A <a@example.invalid>`, { sha: 'e'.repeat(40) });
  assert.equal(checkCommit(squash).exempt, false, 'unlisted, it is an authored commit like any other');
  assert.deepEqual([checkCommit(squash).slot, checkCommit(squash).task], ['S22', '#8253']);
  const row = checkCommit({ ...squash, prMerge: true });
  assert.deepEqual([row.exempt, row.prMerge, row.problems], [true, true, []]);
  const own = commit(`fix: a\n\n${CHAIN}`);
  const doc = checkRange({ commits: [own, squash], branch: 'agent/claude/8068-identity-chain', prMerges: new Set([squash.sha]) });
  assert.equal(doc.verdict, 'pass', doc.problems.join('; '));
  assert.deepEqual([doc.slot, doc.task], ['S08', '#8068'], 'the merged PR\'s slot and task do not join the branch\'s');
  const unlisted = checkRange({ commits: [own, squash], branch: 'agent/claude/8068-identity-chain' });
  assert.equal(unlisted.verdict, 'fail', 'without the list the range fails as before');
  assert.ok(unlisted.problems.includes('the range names 2 slots: S08, S22'), unlisted.problems.join('; '));
  const bare = commit('fix: no trailers', { sha: 'f'.repeat(40) });
  assert.equal(checkRange({ commits: [own, squash, bare], prMerges: new Set([squash.sha]) }).verdict, 'fail', 'the branch\'s own commits still need the chain');
  assert.deepEqual(checkRange({ commits: [squash], prMerges: new Set([squash.sha]) }).problems, ['every commit is a clean or pull-request merge; no commit carries the chain']);
  assert.deepEqual([...readPrMerges(`${'a'.repeat(40)}\n\n${'b'.repeat(40)}\n`)], ['a'.repeat(40), 'b'.repeat(40)]);
  assert.throws(() => readPrMerges('HEAD\n'), /not a commit sha/);
  assert.throws(() => readPrMerges('A'.repeat(40)), /not a commit sha/, 'one spelling only');
});

test('#9257: the commits a pull request merged into the branch brought are exempt; the branch\'s own are still checked', () => {
  // Mutations checked: the exemption dropped from checkCommit → the other slot and task join the range and it fails;
  // the first-parent subtraction dropped → the branch's own commit under the merge is exempt and its missing chain passes.
  const BASE = 'b'.repeat(40);
  const OTHER = CHAIN.replace('S08', 'S27').replace('#8068', '#9170');
  const own = commit(`fix: own\n\n${CHAIN}`, { sha: '1'.repeat(40), parents: [BASE] });
  const theirs = commit(`feat: theirs\n\n${OTHER}`, { sha: '2'.repeat(40), parents: [BASE] });
  const merge = commit('Merge pull request #9225 from x/y', { sha: '3'.repeat(40), parents: [own.sha, theirs.sha] });
  const branch = 'agent/claude/8068-identity-chain';
  const listed = new Set([merge.sha]);
  assert.deepEqual([...mergedInCommits([own, theirs, merge], listed)], [theirs.sha]);
  const doc = checkRange({ commits: [own, theirs, merge], branch, prMerges: listed });
  assert.equal(doc.verdict, 'pass', doc.problems.join('; '));
  assert.deepEqual([doc.slot, doc.task], ['S08', '#8068']);
  assert.deepEqual(doc.commits.map((c) => [c.sha[0], !!c.prMergedIn, !!c.prMerge]), [['1', false, false], ['2', true, false], ['3', false, true]]);
  // Unlisted, nothing new is exempt: the range names two slots and two tasks, as before.
  assert.deepEqual(checkRange({ commits: [own, theirs, merge], branch }).problems.slice(0, 2),
    ['the range names 2 slots: S08, S27', 'the range names 2 tasks: #8068, #9170']);
  // A commit reachable from both sides (the other branch was cut from it) is the branch's own: still checked.
  const bareOwn = commit('fix: own, no trailers', { sha: '4'.repeat(40), parents: [BASE] });
  const cutFrom = commit(`feat: theirs\n\n${OTHER}`, { sha: '5'.repeat(40), parents: [bareOwn.sha] });
  const ownTip = commit(`fix: own tip\n\n${CHAIN}`, { sha: '6'.repeat(40), parents: [bareOwn.sha] });
  const merge2 = commit('Merge pull request #9248 from x/z', { sha: '7'.repeat(40), parents: [ownTip.sha, cutFrom.sha] });
  const both = checkRange({ commits: [bareOwn, cutFrom, ownTip, merge2], branch, prMerges: new Set([merge2.sha]) });
  assert.equal(both.verdict, 'fail');
  assert.deepEqual(both.commits.map((c) => [c.sha[0], c.exempt]), [['4', false], ['5', true], ['6', false], ['7', true]]);
  assert.equal(both.commits[0].problems.length, 4, 'the branch\'s own commit under the merge keeps its four problems');
  // A commit after the merge is the branch's own as well.
  const after = commit('fix: after, no trailers', { sha: '8'.repeat(40), parents: [merge.sha] });
  assert.equal(checkRange({ commits: [own, theirs, merge, after], branch, prMerges: listed }).verdict, 'fail');
  // Only the range is walked: a parent outside it (main) adds nothing.
  assert.deepEqual([...mergedInCommits([merge], listed)], []);
});

test('a range names one slot and one task, the branch\'s issue, and skips branches outside agent/**', () => {
  const ok = commit(`fix: a\n\n${CHAIN}`);
  assert.equal(checkRange({ commits: [ok], branch: 'agent/claude/8068-identity-chain' }).verdict, 'pass');
  assert.equal(checkRange({ commits: [ok] }).verdict, 'pass', 'with no branch the range is always checked');
  const skipped = checkRange({ commits: [commit('fix: none')], branch: 'claude/beautiful-pasteur-3mghp7-8068' });
  assert.equal(skipped.verdict, 'skipped');
  assert.deepEqual(skipped.commits, []);
  assert.equal(checkRange({ commits: [ok], branch: 'agent/' }).verdict, 'skipped', 'agent/ alone names no branch');
  const wrongTask = checkRange({ commits: [ok], branch: 'agent/claude/8061-apps' });
  assert.equal(wrongTask.verdict, 'fail');
  assert.deepEqual(wrongTask.problems, ['the branch names #8061 but the commits name #8068']);
  const other = commit(`fix: b\n\n${CHAIN.replace('S08', 'S21').replace('#8068', '#6476')}`, { sha: 'd'.repeat(40) });
  assert.deepEqual(checkRange({ commits: [ok, other] }).problems, ['the range names 2 slots: S08, S21', 'the range names 2 tasks: #8068, #6476']);
  assert.deepEqual(checkRange({ commits: [] }).problems, ['the range adds no commits']);
  assert.equal(checkRange({ commits: Array.from({ length: MAX_COMMITS + 1 }, () => ok) }).verdict, 'fail');
  assert.equal(checkRange({ commits: Array.from({ length: MAX_COMMITS }, () => ok) }).verdict, 'pass');
  const merges = checkRange({ commits: [commit('Merge', { parents: ['b'.repeat(40), 'c'.repeat(40)], cleanMerge: true })] });
  assert.equal(merges.verdict, 'fail', 'a range of clean merges alone carries no chain');
  assert.equal(branchIssue('agent/codex/6476-x'), '6476');
  assert.equal(branchIssue('agent/codex/x-6476'), null);
});

test('#9513: a carrier branch may name the tasks that are sub-issues of its issue; nothing else changes', () => {
  const branch = 'agent/claude/8068-identity-chain';
  const own = commit(`fix: own\n\n${CHAIN}`, { sha: '1'.repeat(40) });
  const OTHER = CHAIN.replace('S08', 'S27').replace('#8068', '#9170');
  const theirs = commit(`fix: carried\n\n${OTHER}`, { sha: '2'.repeat(40) });
  const linked = new Set(['#9170']);
  const doc = checkRange({ commits: [own, theirs], branch, linkedTasks: linked });
  assert.equal(doc.verdict, 'pass', doc.problems.join('; '));
  assert.deepEqual([doc.slot, doc.task, doc.slots, doc.tasks], ['S08', '#8068', ['S08', 'S27'], ['#8068', '#9170']]);
  // Unlinked, the range fails as before and says which task is not linked.
  assert.deepEqual(checkRange({ commits: [own, theirs], branch }).problems,
    ['the range names 2 slots: S08, S27', 'the range names 2 tasks: #8068, #9170', 'not sub-issues of #8068: #9170']);
  // One linked and one not: still a fail, naming only the unlinked one.
  const third = commit(`fix: stray\n\n${CHAIN.replace('#8068', '#7000')}`, { sha: '3'.repeat(40) });
  assert.deepEqual(checkRange({ commits: [own, theirs, third], branch, linkedTasks: linked }).problems.at(-1), 'not sub-issues of #8068: #7000');
  // The branch's own task must be among them: linked tasks alone are not the branch's work.
  const onlyTheirs = commit(`fix: carried 2\n\n${CHAIN.replace('#8068', '#9171')}`, { sha: '4'.repeat(40) });
  const noOwn = checkRange({ commits: [theirs, onlyTheirs], branch, linkedTasks: new Set(['#9170', '#9171']) });
  assert.equal(noOwn.verdict, 'fail');
  assert.ok(noOwn.problems.includes('no commit names the branch\'s own task #8068'), noOwn.problems.join('; '));
  // A linked task does not excuse a missing or malformed trailer on its commit.
  const broken = commit(`fix: carried, bad run\n\n${OTHER.replace('Agent-Run: manual', 'Agent-Run: ')}`, { sha: '5'.repeat(40) });
  const bad = checkRange({ commits: [own, broken], branch, linkedTasks: linked });
  assert.equal(bad.verdict, 'fail');
  assert.ok(bad.commits[1].problems.length > 0);
  const bare = commit('fix: carried, no trailers', { sha: '6'.repeat(40) });
  assert.equal(checkRange({ commits: [own, theirs, bare], branch, linkedTasks: linked }).verdict, 'fail');
  // Without a branch issue there is nothing to link from: the old rule holds.
  assert.equal(checkRange({ commits: [own, theirs], linkedTasks: linked }).verdict, 'fail');
  assert.equal(checkRange({ commits: [own, theirs], branch: 'agent/claude/identity-chain', linkedTasks: linked }).verdict, 'fail');
  // The file: one issue number per line, read as the trailer's #n form; anything else is refused.
  assert.deepEqual([...readLinkedTasks('9170\n\n 8920 \r\n')], ['#9170', '#8920']);
  for (const v of ['#9170', '0', '12a', '-1', '1'.repeat(9)]) assert.throws(() => readLinkedTasks(v), /--linked-tasks lists/);
});

test('a value from a commit message is printed as inert text', () => {
  assert.equal(shown('::error::x\n'), '"::error::x?"');
  assert.equal(shown('x'.repeat(100)).length, 82);
  const row = checkCommit(commit('fix: a\n\nAgent-Slot: ::set-env name=X::1\nAgent-Task: #1\nAgent-Run: manual\nAgent-Session: https://e.org'));
  assert.deepEqual(row.problems, ['Agent-Slot "::set-env name=X::1" is malformed']);
});

/** A fixture repository: `main` with one commit, and helpers to commit with a fixed clock. */
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'agent-provenance-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { ...process.env, GIT_AUTHOR_DATE: '2026-11-21T12:00:00Z', GIT_COMMITTER_DATE: '2026-11-21T12:00:00Z',
    GIT_CONFIG_NOSYSTEM: '1', HOME: dir };
  const git = (...a) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main', ...a], { cwd: dir, env, encoding: 'utf8' }).trim();
  let n = 0;
  const put = (message) => {
    writeFileSync(join(dir, `f${n++}.txt`), `${n}\n`);
    git('add', '.');
    git('commit', '--quiet', '-m', message);
    return git('rev-parse', 'HEAD');
  };
  git('init', '--quiet');
  put('main: first');
  git('checkout', '--quiet', '-b', 'agent/claude/8068-identity-chain');
  return { dir, git, put };
}

const run = (dir, argv) => {
  const lines = [];
  const status = main(argv, { cwd: dir, log: (l) => lines.push(l) });
  return { status, lines };
};

test('end to end: a chained branch passes and provenance.json names its slot, task, run, session and commits', (t) => {
  const { dir, put } = fixture(t);
  const sha = put(`feat: one\n\n${CHAIN}\nCo-Authored-By: Example <a@example.invalid>`);
  const out = join(dir, 'provenance.json');
  const { status, lines } = run(dir, ['--base', 'main', '--head', 'HEAD', '--branch', 'agent/claude/8068-identity-chain', '--out', out]);
  assert.equal(status, 0, lines.join('\n'));
  assert.equal(lines.at(-1), `agent-provenance: verdict=pass head=${sha} commits=1 source=local`);
  const doc = JSON.parse(readFileSync(out, 'utf8'));
  assert.deepEqual({ verdict: doc.verdict, slot: doc.slot, task: doc.task, runs: doc.runs, sessions: doc.sessions, shas: doc.commits.map((c) => c.sha) },
    { verdict: 'pass', slot: 'S08', task: '#8068', runs: ['manual'], sessions: ['https://claude.ai/code/session_01Fixture'], shas: [sha] });
});

test('end to end: a fixture commit without trailers fails the check, by sha, and the artifact still records it', (t) => {
  const { dir, put } = fixture(t);
  put(`feat: one\n\n${CHAIN}`);
  const bare = put('feat: two, with no trailers');
  const out = join(dir, 'provenance.json');
  const { status, lines } = run(dir, ['--base', 'main', '--head', 'HEAD', '--branch', 'agent/claude/8068-identity-chain', '--out', out, '--source', 'base']);
  assert.equal(status, 1);
  assert.ok(lines.includes(`agent-provenance: ${bare.slice(0, 12)} FAIL missing Agent-Slot; missing Agent-Task; missing Agent-Run; missing Agent-Session`), lines.join('\n'));
  assert.equal(lines.at(-1), `agent-provenance: verdict=fail head=${bare} commits=2 source=base`);
  const doc = JSON.parse(readFileSync(out, 'utf8'));
  assert.equal(doc.verdict, 'fail');
  assert.deepEqual(doc.commits.map((c) => [c.sha, c.problems.length]), [[doc.commits[0].sha, 0], [bare, 4]]);
});

test('end to end: a clean merge from main is exempt, a merge with its own content is not', (t) => {
  const { dir, git, put } = fixture(t);
  put(`feat: one\n\n${CHAIN}`);
  git('checkout', '--quiet', 'main');
  put('main: second');
  git('checkout', '--quiet', 'agent/claude/8068-identity-chain');
  git('merge', '--quiet', '--no-edit', 'main');
  let r = run(dir, ['--base', 'main', '--head', 'HEAD']);
  assert.equal(r.status, 0, r.lines.join('\n'));
  assert.match(r.lines.join('\n'), /clean merge, exempt/);
  writeFileSync(join(dir, 'evil.txt'), 'added in the merge\n');
  git('add', 'evil.txt');
  git('commit', '--quiet', '--amend', '--no-edit');
  r = run(dir, ['--base', 'main', '--head', 'HEAD']);
  assert.equal(r.status, 1, 'a merge that adds a file must carry the chain');
});

test('end to end (#9503): an automatic merge of main that both sides touched is exempt; the same merge with an edit is not', (t) => {
  const { dir, git, put } = fixture(t);
  put(`feat: one\n\n${CHAIN}`);
  git('checkout', '--quiet', 'main');
  writeFileSync(join(dir, 'shared.txt'), 'a\nb\nc\nd\ne\nf\ng\n');
  git('add', 'shared.txt');
  git('commit', '--quiet', '-m', 'main: the shared file');
  git('checkout', '--quiet', 'agent/claude/8068-identity-chain');
  git('merge', '--quiet', '--no-edit', 'main');
  git('checkout', '--quiet', 'main');
  writeFileSync(join(dir, 'shared.txt'), 'a main\nb\nc\nd\ne\nf\ng\n');
  git('add', 'shared.txt');
  git('commit', '--quiet', '-m', 'main: edit the top');
  git('checkout', '--quiet', 'agent/claude/8068-identity-chain');
  writeFileSync(join(dir, 'shared.txt'), 'a\nb\nc\nd\ne\nf\ng branch\n');
  git('add', 'shared.txt');
  git('commit', '--quiet', '-m', `feat: edit the bottom\n\n${CHAIN}`);
  git('merge', '--quiet', '--no-edit', 'main');
  // The premise: the combined diff names the file, so the empty-diff rule alone would not exempt it.
  assert.equal(git('diff-tree', '--cc', '--no-commit-id', '--name-only', '-r', 'HEAD'), 'shared.txt');
  let r = run(dir, ['--base', 'main', '--head', 'HEAD']);
  assert.equal(r.status, 0, r.lines.join('\n'));
  assert.match(r.lines.join('\n'), /clean merge, exempt/);
  writeFileSync(join(dir, 'shared.txt'), 'a main\nb\nc edited in the merge\nd\ne\nf\ng branch\n');
  git('add', 'shared.txt');
  git('commit', '--quiet', '--amend', '--no-edit');
  r = run(dir, ['--base', 'main', '--head', 'HEAD']);
  assert.equal(r.status, 1, 'a merge that edits beyond what git built must carry the chain');
});

test('end to end (#8606): a commit the --pr-merges file lists is exempt and reported as a pull request merge', (t) => {
  const { dir, put } = fixture(t);
  put(`feat: one\n\n${CHAIN}`);
  const merged = put('feat: another task (#8270)\n\nCo-authored-by: A <a@example.invalid>');
  const list = join(dir, 'pr-merges.txt');
  let r = run(dir, ['--base', 'main', '--head', 'HEAD', '--branch', 'agent/claude/8068-identity-chain']);
  assert.equal(r.status, 1, 'without the list the merge is an authored commit');
  writeFileSync(list, `${merged}\n`);
  r = run(dir, ['--base', 'main', '--head', 'HEAD', '--branch', 'agent/claude/8068-identity-chain', '--pr-merges', list]);
  assert.equal(r.status, 0, r.lines.join('\n'));
  assert.ok(r.lines.includes(`agent-provenance: ${merged.slice(0, 12)} pull request merged into this branch, exempt`), r.lines.join('\n'));
  writeFileSync(list, '');
  assert.equal(run(dir, ['--base', 'main', '--head', 'HEAD', '--pr-merges', list]).status, 1, 'an empty list exempts nothing');
  writeFileSync(list, 'not-a-sha\n');
  assert.equal(run(dir, ['--base', 'main', '--head', 'HEAD', '--pr-merges', list]).status, 2);
  assert.equal(run(dir, ['--base', 'main', '--head', 'HEAD', '--pr-merges', join(dir, 'absent.txt')]).status, 2);
});

test('end to end (#9513): a --linked-tasks file lets a carrier branch name its sub-issues\' tasks', (t) => {
  const { dir, put } = fixture(t);
  put(`feat: own\n\n${CHAIN}`);
  put(`fix: carried\n\n${CHAIN.replace('S08', 'S27').replace('#8068', '#9170')}`);
  const list = join(dir, 'linked-tasks.txt');
  const branch = ['--branch', 'agent/claude/8068-identity-chain'];
  const out = join(dir, 'provenance.json');
  assert.equal(run(dir, ['--base', 'main', '--head', 'HEAD', ...branch]).status, 1, 'without the list two tasks fail');
  writeFileSync(list, '9170\n');
  const r = run(dir, ['--base', 'main', '--head', 'HEAD', ...branch, '--linked-tasks', list, '--out', out]);
  assert.equal(r.status, 0, r.lines.join('\n'));
  const doc = JSON.parse(readFileSync(out, 'utf8'));
  assert.deepEqual([doc.slot, doc.task, doc.tasks], ['S08', '#8068', ['#8068', '#9170']]);
  writeFileSync(list, '');
  assert.equal(run(dir, ['--base', 'main', '--head', 'HEAD', ...branch, '--linked-tasks', list]).status, 1, 'an empty list links nothing');
  writeFileSync(list, '#9170\n');
  assert.equal(run(dir, ['--base', 'main', '--head', 'HEAD', ...branch, '--linked-tasks', list]).status, 2);
  assert.equal(run(dir, ['--base', 'main', '--head', 'HEAD', ...branch, '--linked-tasks', join(dir, 'absent.txt')]).status, 2);
});

test('end to end (#9257): a pull request merged into the branch with a merge commit brings its commits exempt', (t) => {
  const { dir, git, put } = fixture(t);
  put(`feat: one\n\n${CHAIN}`);
  git('checkout', '--quiet', '-b', 'agent/claude/9170-other', 'main');
  const theirs = put(`feat: other task\n\n${CHAIN.replace('S08', 'S27').replace('#8068', '#9170')}`);
  git('checkout', '--quiet', 'agent/claude/8068-identity-chain');
  git('merge', '--quiet', '--no-ff', '-m', 'Merge pull request #9225 from x/agent/claude/9170-other', 'agent/claude/9170-other');
  const merge = git('rev-parse', 'HEAD');
  const list = join(dir, 'pr-merges.txt');
  const args = ['--base', 'main', '--head', 'HEAD', '--branch', 'agent/claude/8068-identity-chain'];
  let r = run(dir, args);
  assert.equal(r.status, 1, 'without the list the other task counts');
  assert.ok(r.lines.some((l) => /^agent-provenance: FAIL the range names 2 slots: (S08, S27|S27, S08)$/.test(l)), r.lines.join('\n'));
  writeFileSync(list, `${merge}\n`);
  r = run(dir, [...args, '--pr-merges', list]);
  assert.equal(r.status, 0, r.lines.join('\n'));
  assert.ok(r.lines.includes(`agent-provenance: ${theirs.slice(0, 12)} brought by a pull request merged into this branch, exempt`), r.lines.join('\n'));
  assert.ok(r.lines.includes(`agent-provenance: ${merge.slice(0, 12)} pull request merged into this branch, exempt`), r.lines.join('\n'));
});

test('end to end: a branch outside agent/** is skipped without reading git, and still writes the artifact', (t) => {
  const { dir, put } = fixture(t);
  put('feat: no trailers');
  const out = join(dir, 'provenance.json');
  const r = run(dir, ['--base', 'main', '--head', 'HEAD', '--branch', 'claude/beautiful-pasteur-3mghp7-8068', '--out', out]);
  assert.equal(r.status, 0);
  assert.match(r.lines.at(-1), /^agent-provenance: verdict=skipped /);
  assert.equal(JSON.parse(readFileSync(out, 'utf8')).verdict, 'skipped');
});

test('usage and git errors exit 2 and write no artifact', (t) => {
  const { dir } = fixture(t);
  assert.equal(run(dir, ['--base', 'main']).status, 2);
  assert.equal(run(dir, ['--base', '--upload-pack=x', '--head', 'HEAD']).status, 2, 'an option-looking revision is refused');
  assert.equal(run(dir, ['--base', 'main', '--head', 'HEAD', '--source', 'elsewhere']).status, 2);
  assert.equal(run(dir, ['--base', 'main', '--head', 'nope']).status, 2);
  assert.equal(existsSync(join(dir, 'provenance.json')), false);
});

test('the workflow is advisory, runs on pull_request and merge_group, judges agent/** with the base copy, and keeps the artifact', () => {
  const wf = read('.github/workflows/agent-provenance.yml');
  assert.match(wf, /^on:\n {2}pull_request:\n[\s\S]*^ {2}merge_group:\n/m);
  assert.match(wf, /^ {4}name: provenance$/m);
  assert.match(wf, /^ {4}continue-on-error: true$/m, 'advisory until the owner makes it required (D8068)');
  assert.match(wf, /^permissions:\n {2}contents: read\n {2}pull-requests: read\n {2}issues: read\n/m);
  assert.match(wf, /git show "\$BASE_SHA:scripts\/ci\/agent-provenance\.mjs"/, 'the check that judges a branch comes from its base');
  assert.match(wf, /node "\$RUNNER_TEMP\/agent-provenance\.mjs" --base "\$RANGE_BASE" --head "\$RANGE_HEAD" --branch "\$BRANCH" --out "\$RUNNER_TEMP\/provenance\.json" --source "\$SOURCE" "\$\{extra\[@\]\}"/);
  // #8606: the API names a pull request's merge by its merge_commit_sha, and only a base copy that takes the list gets it.
  assert.match(wf, /gh api "repos\/\$REPO\/commits\/\$sha\/pulls" --jq "\[\.\[\] \| select\(\.merged_at != null and \.merge_commit_sha == \\"\$sha\\"\)/);
  assert.match(wf, /if grep -q -- "'--pr-merges'" "\$RUNNER_TEMP\/agent-provenance\.mjs"; then extra=\(--pr-merges "\$RUNNER_TEMP\/pr-merges\.txt"\); fi/);
  assert.match(wf, /name: provenance\n {10}path: \$\{\{ runner\.temp \}\}\/provenance\.json/);
  // #9513: the sub-issues of the branch's issue, read from the API; only a base copy that takes the list gets it.
  assert.match(wf, /gh api --paginate "repos\/\$REPO\/issues\/\$issue\/sub_issues" --jq '\.\[\]\.number'/);
  assert.match(wf, /if grep -q -- "'--linked-tasks'" "\$RUNNER_TEMP\/agent-provenance\.mjs"; then extra\+=\(--linked-tasks "\$RUNNER_TEMP\/linked-tasks\.txt"\); fi/);
  // The branch name is outsider text: it reaches the script through env only, never inside run:.
  assert.match(wf, /^ {10}PR_HEAD_REF: \$\{\{ github\.event\.pull_request\.head\.ref \}\}$/m);
  assert.equal((wf.match(/github\.(?:head_ref|event\.pull_request\.head\.ref)/g) || []).length, 1);
});

// ---- D8517 (#8517): the shadow report ------------------------------------------------------

/**
 * A fixture release range: `main` carries the previous deploy, then three squash commits that name
 * pull requests 11 (full chain), 12 (a partial chain) and 13 (no trailers: a human). Each pull
 * request's head lives on a local branch pr-N, and the stubbed fetch points FETCH_HEAD at it, so no
 * network and no GitHub API is touched.
 */
function releaseFixture(t, { legacyOn11 = false } = {}) {
  const { dir, git, put } = fixture(t);
  git('checkout', '--quiet', 'main');
  const previous = git('rev-parse', 'HEAD');
  const heads = {
    11: `feat: eleven\n\n${legacyOn11 ? CHAIN.replace('Agent-Session', LEGACY_SESSION) : CHAIN}`,
    12: 'feat: twelve\n\nAgent-Slot: S09\nAgent-Task: #8012',
    13: 'fix: thirteen, by a person',
  };
  for (const n of [11, 12, 13]) {
    git('checkout', '--quiet', '-b', `pr-${n}`, 'main');
    put(heads[n]);
    git('checkout', '--quiet', 'main');
    put(`squash of ${n} (#${n})`); // GitHub's squash carries no trailers of its own
  }
  const candidate = git('rev-parse', 'HEAD');
  const resolvePr = (n, sha) => {
    const fetchRef = (num) => git('fetch', '--quiet', '.', `pr-${num}`);
    return gitResolvePr({ cwd: dir, fetchRef })(n, sha);
  };
  return { dir, previous, candidate, resolvePr };
}

const shadow = (f, extra = []) => {
  const lines = [];
  const status = shadowMain(['--shadow', '--candidate', f.candidate, '--previous', f.previous, ...extra],
    { cwd: f.dir, log: (l) => lines.push(l), resolvePr: f.resolvePr, summaryFile: '' });
  return { status, text: lines.join('\n') };
};

test('shadow: a range with one passing, one failing and one human pull request prints three rows', (t) => {
  const f = releaseFixture(t);
  const { status, text } = shadow(f);
  assert.equal(status, 0);
  const rows = text.split('\n').filter((l) => /^\| #\d+ /.test(l));
  assert.equal(rows.length, 3, text);
  assert.match(rows[0], /^\| #11 \| S08 \| #8068 \| pass \| Agent-Session \| - \|$/);
  assert.match(rows[1], /^\| #12 \| S09 \| #8012 \| fail \| none \| .*missing Agent-Run/);
  assert.match(rows[2], /^\| #13 \| - \| - \| human \| - \| - \|$/);
  assert.match(text, /pass 1, fail 1, human 1, unavailable 0\./);
  assert.match(text, /this report never fails the release/);
});

test('shadow: the row says which session trailer form each commit used', (t) => {
  const { text } = shadow(releaseFixture(t, { legacyOn11: true }));
  assert.match(text, /^\| #11 \| S08 \| #8068 \| pass \| Claude-Session \| - \|$/m);
  // After the cutover the legacy form is a failure, and the row says so.
  const late = classifyPr({ number: 5, commits: [commit(`fix: a\n\n${CHAIN.replace('Agent-Session', LEGACY_SESSION)}`, { committedAt: CUTOVER })] });
  assert.equal(late.status, 'fail');
  assert.match(late.problems.join(';'), /accepted as Agent-Session only before/);
  const mixed = classifyPr({ number: 6, commits: [commit(`a\n\n${CHAIN}`), commit(`b\n\n${CHAIN.replace('Agent-Session', LEGACY_SESSION)}`, { sha: 'c'.repeat(40) })] });
  assert.deepEqual(mixed.forms, ['Agent-Session', 'Claude-Session']);
});

test('shadow: an unreadable pull request, a direct push and an unreadable range are printed as such, never thrown', (t) => {
  const rows = shadowRows({
    changes: [{ sha: 'a'.repeat(40), subject: 'feat: x (#7)' }, { sha: 'b'.repeat(40), subject: 'direct push, no number' },
      { sha: 'c'.repeat(40), subject: 'Merge pull request #9 from o/agent/x' }],
    resolvePr: (n) => { if (n === 7) throw new Error('fetch failed\nsecond line'); return []; },
  });
  assert.deepEqual(rows.map((r) => [r.pr, r.status]), [[7, 'unavailable'], [null, 'no-pr'], [9, 'unavailable']]);
  assert.match(rows[0].problems[0], /not readable \("fetch failed"\)/);
  const md = renderShadow({ candidate: 'a'.repeat(40), previous: '', rows });
  assert.match(md, /previous production deploy not found/);
  assert.match(md, /unavailable 3\./);
  const { dir } = fixture(t);
  const lines = [];
  assert.equal(shadowMain(['--shadow', '--candidate', 'nope'], { cwd: dir, log: (l) => lines.push(l) }), 0);
  assert.match(lines.join('\n'), /shadow report unavailable/);
  assert.equal(shadowMain(['--shadow', '--bogus', 'x'], { cwd: dir, log: () => {} }), 0);
});

test('shadow: a value from a commit message cannot break out of a summary table cell', () => {
  const row = classifyPr({ number: 1, commits: [commit('fix\n\nAgent-Slot: a|b`<x>\nAgent-Task: #1\nAgent-Run: manual\nAgent-Session: https://e.org')] });
  const md = renderShadow({ candidate: 'a'.repeat(40), previous: 'b'.repeat(40), rows: [{ sha: 'a', ...row }] });
  const line = md.split('\n').find((l) => l.startsWith('| #1 '));
  assert.equal(line.split('|').length, 8, line);
  assert.doesNotMatch(line, /[`<>]/);
});

test('shadow: the summary file receives the report, and the CLI exits 0 even when the range is unreadable', (t) => {
  const f = releaseFixture(t);
  const out = join(f.dir, 'summary.md');
  shadow(f, ['--summary', out]);
  assert.match(readFileSync(out, 'utf8'), /### Agent provenance \(shadow mode\)/);
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('./agent-provenance.mjs', import.meta.url)), '--shadow', '--candidate', 'deadbeef'],
    { cwd: f.dir, encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: '' } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /shadow report unavailable/);
});

// ---- D8692 (#8692): the merge-queue range is bound to its candidate -----------------------------

/**
 * The queue's candidate for a pull request head: one squash commit on `base` (main, or the candidate
 * ahead of it), built by `git merge --squash` as the queue's SQUASH method does. Leaves HEAD where it was.
 */
function candidateOf({ git }, base, head, n) {
  const back = git('rev-parse', '--abbrev-ref', 'HEAD');
  git('checkout', '--quiet', '--detach', base);
  git('merge', '--quiet', '--squash', head);
  git('commit', '--quiet', '-m', `squash of the pull request (#${n})`);
  const sha = git('rev-parse', 'HEAD');
  git('checkout', '--quiet', back);
  return sha;
}

const bind = (dir, base, head, candidate) => {
  const lines = [];
  const status = bindMain(['--bind', '--base', base, '--head', head, '--candidate', candidate], { cwd: dir, log: (l) => lines.push(l) });
  return { status, lines };
};
const BRANCH = 'agent/claude/8068-identity-chain';

test('bind: a candidate built from head A refuses the pull request once it moves to head B, naming both commits', (t) => {
  const f = fixture(t);
  const main0 = f.git('rev-parse', 'main');
  f.put(`feat: one\n\n${CHAIN}`);
  const a = f.put('feat: two, with no trailers'); // head A: what the queue squashed
  const candidate = candidateOf(f, main0, a, 1);
  assert.equal(bind(f.dir, main0, a, candidate).status, 0, 'head A is the head the candidate was built from');
  // The branch is rewritten to a fully chained head B after the candidate was built.
  f.git('reset', '--quiet', '--hard', 'HEAD~1');
  const b = f.put(`feat: two, now chained\n\n${CHAIN}`);
  assert.equal(run(f.dir, ['--base', main0, '--head', b, '--branch', BRANCH]).status, 0, 'B on its own would pass');
  const r = bind(f.dir, main0, b, candidate);
  assert.equal(r.status, 1, r.lines.join('\n'));
  assert.equal(r.lines.length, 1);
  const refusal = /^agent-provenance: REFUSED pull request head ([0-9a-f]{40}) is not the one candidate ([0-9a-f]{40}) was built from: base ([0-9a-f]{40}) merged with it gives tree [0-9a-f]{40}, the candidate's tree is ([0-9a-f]{40})$/.exec(r.lines[0]);
  assert.deepEqual(refusal?.slice(1), [b, candidate, main0, f.git('rev-parse', `${candidate}^{tree}`)], r.lines[0]);
  // A push on top of A moves the head as well.
  f.git('checkout', '--quiet', '-B', BRANCH, a);
  const c = f.put(`feat: three\n\n${CHAIN}`);
  assert.equal(bind(f.dir, main0, c, candidate).status, 1, 'a head that grew after the candidate is refused');
  assert.deepEqual(bindCandidate({ base: main0, head: a, candidate, cwd: f.dir }).problems, []);
});

test('bind: an unchanged head passes for a lone pull request and for one stacked behind another candidate', (t) => {
  const f = fixture(t);
  const main0 = f.git('rev-parse', 'main');
  const a1 = f.put(`feat: first pull request\n\n${CHAIN}`);
  f.git('checkout', '--quiet', '-b', 'agent/claude/8069-second', main0);
  const a2 = f.put(`feat: second pull request\n\n${CHAIN.replace('#8068', '#8069')}`);
  const c1 = candidateOf(f, main0, a1, 1);
  const c2 = candidateOf(f, c1, a2, 2); // queued behind the first: its base is the first candidate
  let r = bind(f.dir, main0, a1, c1);
  assert.equal(r.status, 0, r.lines.join('\n'));
  assert.equal(r.lines[0], `agent-provenance: bound head=${a1} to candidate=${c1} over base=${main0} tree=${f.git('rev-parse', `${c1}^{tree}`)}`);
  r = bind(f.dir, c1, a2, c2);
  assert.equal(r.status, 0, r.lines.join('\n'));
  // The range the job then checks is the stacked pull request's own commit, not the one ahead of it.
  r = run(f.dir, ['--base', c1, '--head', a2, '--branch', 'agent/claude/8069-second']);
  assert.equal(r.status, 0, r.lines.join('\n'));
  assert.ok(r.lines.at(-1).startsWith(`agent-provenance: verdict=pass head=${a2} commits=1 `));
  // The base binds too: the stacked candidate is not one commit on main, and the first candidate is not the second's.
  r = bind(f.dir, main0, a2, c2);
  assert.equal(r.status, 1);
  assert.ok(r.lines.includes(`agent-provenance: REFUSED candidate ${c2} is not one commit on the merge group base ${main0} (its parents: ${c1})`), r.lines.join('\n'));
  assert.equal(bind(f.dir, c1, a2, c1).status, 1, 'a candidate is not bound to a head it does not contain');
  // A merge commit on the base with the same tree is not the squash the queue writes.
  f.git('checkout', '--quiet', '--detach', c1);
  f.git('merge', '--quiet', '--no-ff', '--no-edit', a2);
  const merge = f.git('rev-parse', 'HEAD');
  f.git('checkout', '--quiet', 'agent/claude/8069-second');
  r = bind(f.dir, c1, a2, merge);
  assert.equal(r.status, 1, r.lines.join('\n'));
  assert.deepEqual(r.lines, [`agent-provenance: REFUSED candidate ${merge} is not one commit on the merge group base ${c1} (its parents: ${c1}, ${a2})`]);
});

test('bind (#8606): a branch with another pull request merged into it stays bound and keeps its exemption', (t) => {
  const f = fixture(t);
  const main0 = f.git('rev-parse', 'main');
  f.put(`feat: one\n\n${CHAIN}`);
  const merged = f.put('feat: another task (#8270)\n\nCo-authored-by: A <a@example.invalid>');
  const head = f.put(`feat: two\n\n${CHAIN}`);
  const candidate = candidateOf(f, main0, head, 1);
  assert.equal(bind(f.dir, main0, head, candidate).status, 0);
  const list = join(f.dir, 'pr-merges.txt');
  writeFileSync(list, `${merged}\n`);
  const r = run(f.dir, ['--base', main0, '--head', head, '--branch', BRANCH, '--pr-merges', list]);
  assert.equal(r.status, 0, r.lines.join('\n'));
  assert.ok(r.lines.includes(`agent-provenance: ${merged.slice(0, 12)} pull request merged into this branch, exempt`));
});

test('bind: a head that conflicts with the base is refused; a bad argument or an unknown commit exits 2', (t) => {
  const f = fixture(t);
  const main0 = f.git('rev-parse', 'main');
  writeFileSync(join(f.dir, 'f0.txt'), 'the branch says\n');
  f.git('commit', '--quiet', '-am', `feat: edit\n\n${CHAIN}`);
  const head = f.git('rev-parse', 'HEAD');
  const candidate = candidateOf(f, main0, head, 1);
  f.git('checkout', '--quiet', 'main');
  writeFileSync(join(f.dir, 'f0.txt'), 'main says\n');
  f.git('commit', '--quiet', '-am', 'main: edit');
  const main1 = f.git('rev-parse', 'HEAD');
  const r = bind(f.dir, main1, head, candidate);
  assert.equal(r.status, 1);
  assert.ok(r.lines.includes(`agent-provenance: REFUSED pull request head ${head} conflicts with base ${main1}, so candidate ${candidate} was not built from it`), r.lines.join('\n'));
  assert.equal(bind(f.dir, 'main', head, candidate).status, 2, 'a branch name is not a full sha');
  assert.equal(bind(f.dir, main0, 'f'.repeat(40), candidate).status, 2, 'an unknown commit is a git error');
  assert.equal(bindMain(['--bind', '--base', main0, '--head', head], { cwd: f.dir, log: () => {} }), 2, '--candidate is required');
  assert.equal(bindMain(['--bind', '--base', main0, '--head', head, '--candidate', candidate, '--branch', 'x'], { cwd: f.dir, log: () => {} }), 2);
});

test('bind: the merge_group path binds the fetched head to merge_group.head_sha and reads only the branch name from the API', () => {
  const wf = read('.github/workflows/agent-provenance.yml');
  assert.match(wf, /^ {10}MG_HEAD_SHA: \$\{\{ github\.event\.merge_group\.head_sha \}\}$/m);
  assert.equal((wf.match(/gh api "repos\/\$REPO\/pulls\/\$number"/g) || []).length, 1, 'one API read of the pull request');
  assert.match(wf, /branch=\$\(gh api "repos\/\$REPO\/pulls\/\$number" --jq \.head\.ref\)/);
  assert.doesNotMatch(wf, /--jq \.head\.sha/, 'the head is never the API\'s current one');
  assert.match(wf, /if \[\[ "\$EVENT" != pull_request \]\]; then head=\$\(git rev-parse FETCH_HEAD\); fi/);
  assert.match(wf, /grep -q -- "'--bind'" "\$bind" \|\| bind=scripts\/ci\/agent-provenance\.mjs\n {12}node "\$bind" --bind --base "\$base" --head "\$head" --candidate "\$MG_HEAD_SHA" \\\n {14}\|\| \{ echo "::error::pull request head \$head is not bound to merge group candidate \$MG_HEAD_SHA"; exit 1; \}/);
  // The bind runs before the range is handed to the later steps.
  assert.ok(wf.indexOf('--bind --base') < wf.indexOf('echo "head=$head"'));
  // The pull_request path still takes the event's head and refuses a moved one.
  assert.match(wf, /number="\$PR_NUMBER"; branch="\$PR_HEAD_REF"; base="\$PR_BASE_SHA"; head="\$PR_HEAD_SHA"/);
  assert.match(wf, /\[\[ "\$\(git rev-parse FETCH_HEAD\)" == "\$head" \]\] \|\| \{ echo "::error::the pull request head moved"; exit 1; \}/);
});
