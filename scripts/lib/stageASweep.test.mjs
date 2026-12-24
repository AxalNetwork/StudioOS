// D8507 (#8507) — hosted Stage A's receipt and sweep (`stageASweep.mjs`), and the workflow that runs them.
//   1. the sweep selects only the run's own Stage A names, never another run's, production's or a lookalike;
//   2. the receipt cannot widen the selection, and a torn last line is dropped and counted;
//   3. a list that could not be read is never counted as zero left;
//   4. the workflow: a receipt per run kept even on failure, an `if: always()` sweep in the same environment,
//      a sweep-only dispatch for an earlier run, the harness pinned to `github.sha`, and the harness writes
//      a receipt line for every kind it creates;
//   5. D10415: a kind is read only when its inventory is provably whole (paged to an empty page, or by exact
//      name); a cut, repeated, unparseable or failed listing is unread, which counts as left.
//
//   node --test scripts/lib/stageASweep.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  MAX_PAGES, RECEIPT_KINDS, expectedNames, howRead, isRunName, leftCount, lookupState, pagedInventory, parseReceipt, readInventory, receiptLine,
  selectForSweep,
} from './stageASweep.mjs';
import { stageANames, stageASections, toCreate } from './stageARun.mjs';

const RUN = 'a12345678';
const OTHER = 'a12345679';
const TOML = readFileSync(new URL('../../wrangler.toml', import.meta.url), 'utf8');
const IDS = { d1: '11111111-2222-3333-4444-555555555555', kv: { TOKENS: 'a'.repeat(32), RATE_LIMITS: 'b'.repeat(32), OAUTH_KV: 'c'.repeat(32) } };

/** Everything one run creates, as the account would list it. */
function runResources(run) {
  const n = stageANames(run);
  const t = toCreate(stageASections(TOML, run, IDS));
  return {
    worker: [n.worker], d1: [t.d1], kv: n.kv.map((k, i) => ({ title: k.title, id: String(i).repeat(32) })),
    queue: t.queues, bucket: t.buckets, workflow: t.workflows,
  };
}
/** What production and the other environments hold: none of it may ever be selected. */
const PRODUCTION = {
  worker: ['studioos', 'studioos-preview', 'studioos-meeting-bot', 'studioos-s4594', `studioos-s4594-${RUN}x`, `xstudioos-s4594-${RUN}`],
  d1: ['studioos-db', 'studioos-db-preview', 'studioos-rehearsal-a12345678-dst', `studioos-rehearsal-${RUN}-src-old`, 'studioos-rehearsal-other-src'],
  kv: [{ title: 'studioos-tokens', id: 'f'.repeat(32) }, { title: `studioos-s4594-${RUN}-sessions`, id: 'e'.repeat(32) }],
  queue: ['studioos-agent-queue', 'studioos-agent-queue-preview', 'studioos-agent-queue-preview-dlq', `studioos-agent-queue-s4594-${RUN}-old`],
  bucket: ['studioos-files', 'studioos-files-preview', `studioos-files-s4594-${RUN}0`],
  workflow: ['studioos-agent-workflow', 'studioos-agent-workflow-preview'],
};
const merge = (...xs) => Object.fromEntries(Object.keys(xs[0]).map((k) => [k, xs.flatMap((x) => x[k])]));

test('selection: every resource the run creates is selected, and nothing else', () => {
  const mine = runResources(RUN);
  const listed = merge(mine, runResources(OTHER), PRODUCTION);
  const { delete: del, unread } = selectForSweep({ run: RUN, listed });
  assert.deepEqual(unread, []);
  const want = Object.entries(mine).flatMap(([kind, xs]) => xs.map((x) => `${kind}:${kind === 'kv' ? x.title : x}`)).sort();
  assert.deepEqual(del.map((d) => `${d.kind}:${d.name}`).sort(), want);
  assert.ok(del.length >= 8, `a run creates at least a Worker, a database, three KV namespaces and its queues (${del.length})`);
  for (const d of del) assert.ok(d.name.includes(RUN), `${d.name} carries the run`);
  assert.equal(del[0].kind, 'worker', 'the Worker goes first, so nothing is left bound to a deleted resource');
  assert.equal(del.at(-1).kind, 'd1', 'the database goes last');
  for (const d of del.filter((x) => x.kind === 'kv')) assert.match(d.id, /^[0-9a-f]{32}$/, 'a KV namespace is deleted by its id');
});

test('selection: another run, production, preview and lookalikes are never selected', () => {
  const { delete: del } = selectForSweep({ run: RUN, listed: merge(runResources(OTHER), PRODUCTION) });
  assert.deepEqual(del, []);
  for (const [kind, xs] of Object.entries(PRODUCTION)) for (const x of xs) assert.equal(isRunName(RUN, kind, kind === 'kv' ? x.title : x), false, `${kind} ${JSON.stringify(x)}`);
  assert.equal(isRunName(RUN, 'queue', 'studioos-agent-queue-s4594-a12345678'), true);
  assert.equal(isRunName(RUN, 'nonsense', 'studioos-s4594-a12345678'), false, 'an unknown kind selects nothing');
  assert.equal(isRunName('bad run', 'worker', 'studioos-s4594-bad run'), false);
  assert.throws(() => selectForSweep({ run: '', listed: {} }), /run id/);
  assert.throws(() => selectForSweep({ run: 'x'.repeat(21), listed: {} }), /run id/);
});

test('selection: full names keep the run boundaries and queue-only DLQ suffix', () => {
  for (const run of ['abc123', 'z'.repeat(20)]) {
    const n = stageANames(run);
    const names = { worker: n.worker, d1: n.d1.name, kv: n.kv[0].title,
      queue: `studioos-a-b-s4594-${run}`, bucket: `studioos-files-s4594-${run}`,
      workflow: `studioos-agent-workflow-s4594-${run}` };
    for (const [kind, name] of Object.entries(names)) {
      assert.equal(isRunName(run, kind, name), true, `${kind} accepts a valid run boundary`);
      for (const suffix of ['x', '\n', '\r\n']) {
        assert.equal(isRunName(run, kind, name + suffix), false, `${kind} refuses an appended suffix`);
      }
      assert.equal(isRunName(run, kind, name + '-dlq'), kind === 'queue', 'only queues accept DLQs');
      assert.equal(isRunName(run + '\n', kind, name), false, 'a full run id is required');
    }
    assert.equal(isRunName(run + '\n', 'worker', n.worker + '\n'), false, 'a newline cannot be part of the run or name');
  }
});

test('receipt: lines round-trip, are refused for a name that is not the run\'s, and cannot widen the sweep', () => {
  const at = new Date('2026-11-25T00:00:00Z');
  const line = receiptLine(RUN, { kind: 'kv', name: `studioos-s4594-${RUN}-tokens`, id: 'a'.repeat(32) }, at);
  assert.equal(line, `{"run":"${RUN}","kind":"kv","name":"studioos-s4594-${RUN}-tokens","id":"${'a'.repeat(32)}","at":"2026-11-25T00:00:00.000Z"}\n`);
  assert.throws(() => receiptLine(RUN, { kind: 'worker', name: 'studioos' }), /not run/);
  assert.throws(() => receiptLine(RUN, { kind: 'database', name: `studioos-s4594-${RUN}` }), /kind/);
  for (const kind of RECEIPT_KINDS) assert.ok(Object.hasOwn(runResources(RUN), kind), `${kind} is a listed kind`);

  const edited = [
    line,
    `{"run":"${RUN}","kind":"worker","name":"studioos","id":null}`,
    `{"run":"${OTHER}","kind":"worker","name":"studioos-s4594-${OTHER}","id":null}`,
    `{"run":"${RUN}","kind":"worker","name":"studioos-s4594-${RUN}","id":null}`,
    `{"run":"${RUN}","kind":"queue","name":"studioos-agent-q`, // torn last write
  ].join('\n');
  const r = parseReceipt(edited, RUN);
  assert.deepEqual(r.entries.map((e) => e.name), [`studioos-s4594-${RUN}-tokens`, `studioos-s4594-${RUN}`]);
  assert.equal(r.torn, 1);
  assert.deepEqual(r.refused, ['studioos', `studioos-s4594-${OTHER}`]);

  // Even fed straight to the selection, a receipt that names production selects nothing it does not list as the run's.
  const { delete: del, gone } = selectForSweep({ run: RUN, listed: PRODUCTION, receipt: [{ kind: 'worker', name: 'studioos', id: null }, ...r.entries] });
  assert.deepEqual(del, []);
  assert.deepEqual(gone.sort(), ['kv:studioos-s4594-a12345678-tokens', 'worker:studioos', 'worker:studioos-s4594-a12345678'].sort(), 'named but no longer listed: already gone');
});

test('receipt: a namespace the listing shows without an id takes the receipt\'s id', () => {
  const title = `studioos-s4594-${RUN}-tokens`;
  const { delete: del } = selectForSweep({ run: RUN, listed: { worker: [], d1: [], kv: [{ title }], queue: [], bucket: [], workflow: [] }, receipt: [{ kind: 'kv', name: title, id: 'd'.repeat(32) }] });
  assert.deepEqual(del, [{ kind: 'kv', name: title, id: 'd'.repeat(32) }]);
});

test('left: zero only when every list was read and none of the run\'s names remain', () => {
  const empty = { worker: [], d1: [], kv: [], queue: [], bucket: [], workflow: [] };
  assert.equal(leftCount({ run: RUN, listed: merge(empty, PRODUCTION, runResources(OTHER)) }).left, 0);
  const one = leftCount({ run: RUN, listed: { ...empty, queue: [`studioos-agent-queue-s4594-${RUN}-dlq`] } });
  assert.deepEqual([one.left, one.still], [1, [`queue:studioos-agent-queue-s4594-${RUN}-dlq`]]);
  const unread = leftCount({ run: RUN, listed: { ...empty, bucket: undefined } });
  assert.deepEqual([unread.left, unread.unread], [1, ['bucket']], 'a list that could not be read is never zero');
});

/**
 * A stand-in account behind `wrangler`: `have` is `runResources`' shape. Queues and buckets print one page of
 * `page` rows only, as the tool does; `fail` maps a command prefix to the answer it gives instead.
 */
function account(have, { page = 20, perPage = 2, fail = {} } = {}) {
  const calls = [];
  const ok = (stdout) => ({ status: 0, stdout, stderr: '' });
  const no = (stderr) => ({ status: 1, stdout: '', stderr });
  const call = (argv) => {
    const cmd = argv.join(' ');
    calls.push(cmd);
    for (const [prefix, answer] of Object.entries(fail)) if (cmd.startsWith(prefix)) return answer;
    const name = argv.find((a) => a.startsWith('studioos-'));
    if (cmd.startsWith('deployments list')) return have.worker.includes(name) ? ok('Created: x') : no('A request failed.\n  This Worker does not exist on your account. [code: 10007]');
    if (cmd === 'd1 list --json') return ok(JSON.stringify(have.d1.map((x) => ({ name: x, uuid: 'u' }))));
    if (cmd === 'kv namespace list') return ok(JSON.stringify(have.kv));
    if (cmd === 'queues list') return ok(have.queue.slice(0, page).map((x) => `│ id │ ${x} │`).join('\n'));
    if (cmd.startsWith('queues info')) return have.queue.includes(name) ? ok(`Queue Name: ${name}\nQueue ID: q`) : no(`Queue "${name}" does not exist.`);
    if (cmd === 'r2 bucket list') return ok(have.bucket.slice(0, page).map((x) => `name: ${x}`).join('\n\n'));
    if (cmd.startsWith('r2 bucket info')) return have.bucket.includes(name) ? ok(JSON.stringify({ name })) : no('A request failed.\n  The specified bucket does not exist. [code: 10006]');
    if (cmd.startsWith('workflows list --json')) { const p = Number(argv.at(-1)); return ok(JSON.stringify(have.workflow.slice((p - 1) * perPage, p * perPage).map((x) => ({ name: x })))); }
    throw new Error(`an unexpected command: ${cmd}`);
  };
  return { call, calls };
}
const EMPTY = { worker: [], d1: [], kv: [], queue: [], bucket: [], workflow: [] };
const filler = (kind) => Array.from({ length: 45 }, (_, i) => `studioos-${kind}-other-${i}`);
const read = (have, opts) => readInventory({ expected: expectedNames(TOML, RUN), call: account(have, opts).call });

test('inventory: a run resource past the first page of any listing is still selected, and nothing else is', () => {
  const mine = runResources(RUN);
  const crowd = { ...EMPTY, queue: filler('q'), bucket: filler('b'), workflow: filler('w') };
  const listed = read(merge(crowd, mine));
  const { delete: del, unread } = selectForSweep({ run: RUN, listed });
  assert.deepEqual(unread, []);
  const want = Object.entries(mine).flatMap(([kind, xs]) => xs.map((x) => `${kind}:${kind === 'kv' ? x.title : x}`)).sort();
  assert.deepEqual(del.map((d) => `${d.kind}:${d.name}`).sort(), want);
  assert.deepEqual(howRead(listed), { worker: 'by name', d1: 'paged to the end', kv: 'paged to the end', queue: 'by name', bucket: 'by name', workflow: 'paged to the end' });
  assert.equal(leftCount({ run: RUN, listed: read(crowd) }).left, 0, 'an account without the run reads as zero left');
});

test('inventory: pages are whole only when the last one is empty, none repeats and all were read', () => {
  const full = ['a', 'b'];
  assert.deepEqual([pagedInventory([full, ['c'], []]).complete, pagedInventory([[]]).complete], [true, true]);
  for (const pages of [[full], [full, ['c']], [full, full, []], [full, null], [null], []]) assert.equal(pagedInventory(pages).complete, false, JSON.stringify(pages));
  assert.equal(pagedInventory([full, null]).why, 'a page could not be read');
  assert.equal(howRead({ workflow: pagedInventory([full]) }).workflow, 'unread: the last page read was not empty', 'the summary says why');
  // A tool that ignores --page answers the same page for ever: unread, after two calls.
  const same = account(EMPTY, { fail: { 'workflows list': { status: 0, stdout: '[{"name":"studioos-x"}]', stderr: '' } } });
  assert.equal(readInventory({ expected: expectedNames(TOML, RUN), call: same.call }).workflow.complete, false);
  assert.equal(same.calls.filter((c) => c.startsWith('workflows')).length, 2);
  assert.equal(read({ ...EMPTY, workflow: Array.from({ length: MAX_PAGES * 2 }, (_, i) => `studioos-w-${i}`) }).workflow.complete, false, 'the page limit is not an end');
});

test('inventory: a listing that failed or cannot be parsed is unread, never zero left', () => {
  const bad = { exit: { status: 1, stdout: '', stderr: 'Authentication error [code: 10000]' }, text: { status: 0, stdout: 'not json', stderr: '' }, object: { status: 0, stdout: '{}', stderr: '' }, shape: { status: 0, stdout: '[{"id":"x"}]', stderr: '' }, killed: { status: null, stdout: '', stderr: '' } };
  for (const [kind, cmd] of [['d1', 'd1 list'], ['kv', 'kv namespace list'], ['workflow', 'workflows list']]) {
    for (const [what, answer] of Object.entries(bad)) {
      const after = leftCount({ run: RUN, listed: read(EMPTY, { fail: { [cmd]: answer } }) });
      assert.deepEqual([after.left, after.unread], [1, [kind]], `${kind}: ${what}`);
    }
  }
  for (const [kind, cmd] of [['queue', 'queues list'], ['bucket', 'r2 bucket list']]) assert.deepEqual(leftCount({ run: RUN, listed: read(EMPTY, { fail: { [cmd]: bad.exit } }) }).unread, [kind]);
});

test('inventory: only the tool\'s own "does not exist" is absent; any other lookup answer is unread', () => {
  const name = `studioos-agent-queue-s4594-${RUN}`;
  const no = (stderr, status = 1) => ({ status, stdout: '', stderr });
  assert.equal(lookupState('queue', name, no(`Queue "${name}" does not exist. To create it, run: x`)), 'absent');
  assert.equal(lookupState('worker', name, no('does not exist [code: 10007]')), 'absent');
  assert.equal(lookupState('bucket', name, no('does not exist [code: 10006]')), 'absent');
  for (const kind of ['queue', 'worker', 'bucket']) {
    for (const r of [no('Authentication error [code: 10000]'), no('npx: wrangler not found', 127), no('The account does not exist'), no('[code: 10007] [code: 10006]', null), no(''), undefined]) assert.equal(lookupState(kind, name, r), 'unread', `${kind}: ${r?.stderr}`);
  }
  assert.equal(lookupState('queue', name, no(`Queue "${name}-dlq" does not exist.`)), 'unread', 'another queue\'s answer');
  assert.equal(lookupState('queue', name, { status: 0, stdout: `Queue Name: ${name}-dlq`, stderr: '' }), 'unread', 'the name filter answered another queue');
  assert.equal(lookupState('bucket', name, { status: 0, stdout: 'x', stderr: '' }), 'unread');
  for (const [kind, cmd] of [['worker', 'deployments list'], ['queue', 'queues info'], ['bucket', 'r2 bucket info']]) assert.deepEqual(leftCount({ run: RUN, listed: read(EMPTY, { fail: { [cmd]: no('A request failed. [code: 7003]') } }) }).unread, [kind]);
});

test('inventory: what an incomplete read did find is deleted, and a shown name counts as present when its lookup failed', () => {
  const mine = runResources(RUN);
  const denied = { status: 1, stdout: '', stderr: 'Authentication error [code: 10000]' };
  const shown = selectForSweep({ run: RUN, listed: read(mine, { fail: { 'r2 bucket info': denied } }) });
  assert.deepEqual(shown.unread, []);
  assert.deepEqual(shown.delete.filter((d) => d.kind === 'bucket').map((d) => d.name).sort(), [...mine.bucket].sort());
  const cut = selectForSweep({ run: RUN, listed: { ...EMPTY, workflow: pagedInventory([mine.workflow]) } });
  assert.deepEqual([cut.unread, cut.delete.map((d) => d.kind)], [['workflow'], mine.workflow.map(() => 'workflow')]);
});

test('inventory: a name only the receipt holds is looked up; one that is not the run\'s never is', () => {
  const old = `studioos-retired-queue-s4594-${RUN}`;
  const expected = expectedNames(TOML, RUN, [{ kind: 'queue', name: old }, { kind: 'queue', name: 'studioos-agent-queue' }]);
  assert.ok(expected.queue.includes(old));
  assert.equal(expected.queue.includes('studioos-agent-queue'), false);
  const listed = readInventory({ expected, call: account({ ...EMPTY, queue: [...filler('q'), old] }).call });
  assert.deepEqual(selectForSweep({ run: RUN, listed }).delete, [{ kind: 'queue', name: old }]);
});

const WF = readFileSync(new URL('../../.github/workflows/agent-stage-a.yml', import.meta.url), 'utf8');
const job = (name) => {
  const marker = `\n  ${name}:\n`;
  const start = WF.indexOf(marker);
  assert.notEqual(start, -1, `job ${name}`);
  return WF.slice(start + marker.length).split(/\n  [a-z][a-z-]*:\n/, 1)[0];
};

test('workflow: the sweep job runs always, after Stage A, in the same environment, and fails on anything left', () => {
  const a = job('stage-a');
  const s = job('sweep');
  assert.match(s, /^ {4}needs: stage-a$/m);
  assert.match(s, /^ {4}if: \$\{\{ always\(\) \}\}$/m, 'runs after a pass, a failure, a cancellation or a timeout');
  const env = (j) => /^ {4}environment: (\S+)$/m.exec(j)?.[1];
  assert.ok(env(a), 'Stage A names an environment');
  assert.equal(env(s), env(a), 'the sweep holds the same credentials as the run it sweeps');
  assert.match(s, /node scripts\/agent-stage-a-sweep\.mjs --run "a\$\{RUN_ID\}" --receipt /);
  assert.match(s, /name: agent-stage-a-receipt[\s\S]*run-id: \$\{\{ steps\.which\.outputs\.github_run_id \}\}/, 'the receipt of the run being swept');
  assert.match(s, /Fetch the receipt\n\s+continue-on-error: true/, 'a missing receipt does not stop the sweep');
  assert.match(s, /Resources left: /);
  assert.match(s, /actions: read/, 'reading another run\'s artifact');
  assert.doesNotMatch(s, /continue-on-error: true\n\s+uses: actions\/upload|- name: Sweep\n\s+continue-on-error/, 'the sweep step itself fails the job');
});

test('workflow: a receipt per run kept even on failure, a sweep-only dispatch, the harness pinned', () => {
  const a = job('stage-a');
  assert.match(a, /--receipt "\$RUNNER_TEMP\/agent-stage-a-receipt\.jsonl"/);
  assert.match(a, /- name: Keep the receipt\n\s+if: always\(\)\n\s+uses: actions\/upload-artifact@[0-9a-f]{40}[^\n]*\n\s+with:\n\s+name: agent-stage-a-receipt/);
  assert.match(WF, /workflow_dispatch:\n\s+inputs:\n\s+sweep_run_id:/);
  assert.match(a, /^ {4}if: \$\{\{ inputs\.sweep_run_id == '' \}\}$/m, 'a sweep-only dispatch creates nothing');
  assert.match(job('sweep'), /case "\$id" in ''\|\*\[!0-9\]\*\) /, 'the dispatched id is digits or the job stops');
  for (const j of [a, job('sweep')]) {
    assert.match(j, /actions\/checkout@[0-9a-f]{40}[^\n]*\n\s+with:\n\s+ref: \$\{\{ github\.sha \}\}/, 'the harness revision is pinned');
    assert.match(j, /Harness: \\`\$\{GITHUB_SHA\}\\`/, 'and the summary states it');
  }
  assert.doesNotMatch(WF, /^\s+(schedule|push|pull_request):/m, 'still dispatch only');
});

test('harness: a receipt line is written for every kind Stage A creates, the Worker before its deploy', () => {
  const src = readFileSync(new URL('../agent-stage-a.mjs', import.meta.url), 'utf8');
  for (const kind of RECEIPT_KINDS) assert.match(src, new RegExp(`receipt\\('${kind}'`), `${kind}`);
  assert.ok(src.indexOf("receipt('worker'") < src.indexOf("wrangler(['deploy', '--config', FLAT_PATH])"), 'a killed deploy is still swept');
  assert.match(src, /harness: HARNESS/, 'the summary names the commit the harness ran from');
});
