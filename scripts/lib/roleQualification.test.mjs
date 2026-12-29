/**
 * D8688 (#8688): `roleQualification.mjs` — the fail-closed target rule against
 * the real `wrangler.toml`, synthetic addresses, build ids, a row's result and
 * the matrix's publishable text. No database and no clock: `now` is passed in.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  assertIsolatedTarget, buildIds, fixtureId, isPublishable, matrixMarkdown, overallResult, productionDatabases,
  readPhoneFile, rowResult, strictVerdict, syntheticEmail, targetRefusals, unpublishable, ROW_IDS, STEPS,
} from './roleQualification.mjs';

const toml = readFileSync(new URL('../../wrangler.toml', import.meta.url), 'utf8');
const production = productionDatabases(toml);
const NOW = Date.parse('2026-11-27T12:00:00Z');
const local = (over = {}) => ({ environment: 'development', database: {}, remote: false, accounts: [syntheticEmail('founder-a')], ...over });
const codes = (t) => targetRefusals(t, production).map((r) => r.code);

test('wrangler.toml\'s production D1 is found in both the top level and [env.production]', () => {
  assert.ok(production.length >= 2, 'both DB bindings are read');
  assert.ok(production.every((p) => p.name === 'studioos-db' && /^[0-9a-f-]{36}$/.test(p.id)));
  // Mutation checked: the env.production header not matched → one binding only, and the first assertion fails.
});

test('a local in-process target holding only synthetic accounts passes', () => {
  assert.deepEqual(codes(local()), []);
  assert.equal(assertIsolatedTarget(local(), production), true);
});

test('production, an unset or unknown environment, and production\'s D1 are each refused by name', () => {
  assert.deepEqual(codes(local({ environment: 'production' })), ['production_environment']);
  assert.deepEqual(codes(local({ environment: '' })), ['environment_unset']);
  assert.deepEqual(codes(local({ environment: 'staging-ish' })), ['unknown_environment']);
  assert.deepEqual(codes(local({ database: { name: 'studioos-db' } })), ['production_database']);
  assert.deepEqual(codes(local({ database: { name: 'studioos-db-copy', id: production[0].id } })), ['production_database']);
  assert.throws(() => assertIsolatedTarget(local({ environment: 'production' }), production), (e) => e.reasons?.[0]?.code === 'production_environment');
});

test('a hosted or preview target needs a fresh isolated preflight', () => {
  const remote = local({ environment: 'preview', remote: true, database: { name: 'studioos-db-preview' }, now: NOW });
  assert.deepEqual(codes(remote), ['not_isolated']);
  assert.deepEqual(codes({ ...remote, preflight: { verdict: 'unverified', observed_at: '2026-11-27T11:00:00Z' } }), ['not_isolated']);
  assert.deepEqual(codes({ ...remote, preflight: { verdict: 'isolated', observed_at: '2026-11-25T11:00:00Z' } }), ['preflight_stale']);
  assert.deepEqual(codes({ ...remote, preflight: { verdict: 'isolated', observed_at: '2026-11-28T11:00:00Z' } }), ['preflight_stale'], 'a preflight from the future is not fresh');
  assert.deepEqual(codes({ ...remote, preflight: { verdict: 'isolated', observed_at: '2026-11-27T11:00:00Z' } }), []);
});

test('a database with any non-synthetic account, or whose accounts were not read, is refused', () => {
  assert.deepEqual(codes(local({ accounts: [syntheticEmail('a'), 'member-row-without-the-domain'] })), ['non_synthetic_accounts']);
  assert.deepEqual(codes(local({ accounts: undefined })), ['accounts_unread']);
  assert.deepEqual(codes(local({ accounts: [] })), [], 'an empty database is isolated');
});

test('synthetic addresses use the reserved domain and refuse a key that is not a plain slug', () => {
  assert.match(syntheticEmail('Founder-A'), /^founder-a@qualification\.invalid$/);
  assert.throws(() => syntheticEmail('a b'));
  assert.throws(() => syntheticEmail(''));
});

test('build ids name the commit and the app and Worker trees separately, and mark a dirty tree', () => {
  const answers = {
    'rev-parse HEAD': 'a'.repeat(40), 'rev-parse HEAD:frontend/src': 'b'.repeat(40), 'rev-parse HEAD:cloudflare-worker/src': 'c'.repeat(40),
    'status --porcelain -- frontend/src': ' M frontend/src/x.js', 'status --porcelain -- cloudflare-worker/src': '',
  };
  assert.deepEqual(buildIds((args) => answers[args.join(' ')] ?? ''), { commit: 'a'.repeat(12), app: `${'b'.repeat(12)}+dirty`, worker: 'c'.repeat(12) });
  assert.deepEqual(buildIds(() => { throw new Error('no git'); }), { commit: 'unknown', app: 'unknown', worker: 'unknown' });
});

const steps = (over = {}) => Object.fromEntries(STEPS.map((s) => [s, { result: 'pass', evidence: 'ok', ...(over[s] || {}) }]));

test('a row passes only when every step passes; a fail wins over a missing step', () => {
  assert.equal(rowResult(steps()), 'pass');
  assert.equal(rowResult(steps({ reload: { result: 'missing' } })), 'incomplete');
  assert.equal(rowResult(steps({ reload: { result: 'missing' }, scope: { result: 'fail' } })), 'fail');
  assert.equal(rowResult({}), 'incomplete');
  assert.equal(overallResult({ steps: steps(), phone_390: { result: 'pass' } }), 'pass');
  assert.equal(overallResult({ steps: steps(), phone_390: { result: 'not run' } }), 'incomplete');
  assert.equal(overallResult({ steps: steps(), phone_390: { result: 'fail' } }), 'fail');
});

test('the matrix refuses addresses, links and token-like values, and prints one row per scenario', () => {
  assert.equal(isPublishable('the draft is listed (version 2)'), true);
  for (const bad of [syntheticEmail('x'), 'see https://example.invalid/x', 'Bearer abc', 'eyJhbGciOiJIUzI1NiJ9', 'x'.repeat(40)]) assert.equal(isPublishable(bad), false, bad);
  const row = { intended_role: 'Founder', authenticated_role: 'founder', workspace: 'Company A', scope: 'Venture A', steps: steps(), phone_390: { result: 'not run', evidence: 'no browser' }, preview_only: false, missing_steps: [], evidence: [] };
  assert.deepEqual(unpublishable([row]), []);
  assert.deepEqual(unpublishable([{ ...row, evidence: [syntheticEmail('x')] }]), [`Founder: ${syntheticEmail('x')}`]);
  const md = matrixMarkdown({ build: { commit: 'c', app: 'a', worker: 'w' }, mode: 'local', rows: [row] });
  assert.match(md, /\| Founder \| founder \| Company A \| Venture A \| pass \| pass \| pass \| pass \| pass \| not run \| no \| \*\*incomplete\*\* \|/);
  const escaped = matrixMarkdown({ build: {}, mode: 'local', rows: [{ ...row, workspace: 'A\\|B' }] });
  assert.ok(escaped.includes(String.raw`A\\\|B`));
});

test('a failed step is a failed row whatever is missing or unreadable beside it (D10244)', () => {
  assert.equal(rowResult({ start: { result: 'fail' }, reload: { result: 'pass' } }), 'fail', 'absent steps do not soften a failure');
  assert.equal(rowResult(steps({ start: { result: 'fail' }, draft: { result: 'timed out' } })), 'fail');
  assert.equal(rowResult(steps({ draft: { result: 'timed out' } })), 'incomplete', 'an unknown result is never a pass');
  assert.equal(overallResult({ steps: { start: { result: 'fail' } }, phone_390: { result: 'pass' } }), 'fail');
});

const BUILD = { commit: 'c'.repeat(12), app: 'a'.repeat(12), worker: 'b'.repeat(12) };
const FIXTURE = fixtureId('synthetic scenarios');
const apiRow = (id, over = {}) => ({ id, preview_only: false, steps: steps(), ...(id === 'pending' ? { refusals: [{ surface: 'deal flow', status: 403 }] } : {}), ...over });
const phoneRaw = (over = {}) => ({
  ...BUILD, fixture: FIXTURE, browser: 'chromium 1.2.3',
  ...Object.fromEntries(ROW_IDS.map((id) => [id, { result: 'pass', evidence: 'the screen holds at 390' }])), ...over,
});
const without = (o, key) => Object.fromEntries(Object.entries(o).filter(([k]) => k !== key));
const strictRun = (over = {}) => ({ rows: ROW_IDS.map((id) => apiRow(id)), phone: readPhoneFile(phoneRaw()), build: BUILD, fixture: FIXTURE, outside_requests: 0, ...over });
const why = (run) => {
  const v = strictVerdict(run);
  assert.equal(v.accepted, v.reasons.length === 0);
  return [...new Set(v.reasons.map((r) => r.code))];
};
const rowsWith = (id, over) => ROW_IDS.map((x) => apiRow(x, x === id ? over : {}));

test('strict accepts only six rows once each, 30 passing steps and six 390 px passes of the same run (D10244)', () => {
  const v = strictVerdict(strictRun());
  assert.deepEqual(v, { accepted: true, api_steps_passed: 30, api_steps_required: 30, reasons: [] });
  assert.deepEqual(why(), ['build_unknown', 'build_not_committed', 'outside_requests', 'row_missing', 'phone_missing'], 'nothing at all is not accepted');
});

test('strict refuses missing, duplicated, unknown, incomplete, failed and preview rows, each by name (D10244)', () => {
  const incomplete = { steps: steps({ reload: { result: 'missing' } }) };
  const six = strictVerdict(strictRun({ rows: ROW_IDS.map((id) => apiRow(id, incomplete)) }));
  assert.equal(six.accepted, false);
  assert.equal(six.api_steps_passed, 24);
  assert.deepEqual([...new Set(six.reasons.map((r) => r.code))], ['step_missing']);
  assert.equal(six.reasons.length, 6, 'each incomplete row is named');
  assert.deepEqual(why(strictRun({ rows: ROW_IDS.slice(0, 5).map((id) => apiRow(id)) })), ['row_missing']);
  assert.deepEqual(why(strictRun({ rows: [...ROW_IDS, 'founder'].map((id) => apiRow(id)) })), ['row_duplicated']);
  assert.deepEqual(why(strictRun({ rows: [...ROW_IDS, 'guest'].map((id) => apiRow(id)) })), ['row_unknown']);
  const oneShort = strictVerdict(strictRun({ rows: rowsWith('advisor', { steps: steps({ scope: { result: 'fail' } }) }) }));
  assert.equal(oneShort.api_steps_passed, 29);
  assert.deepEqual(oneShort.reasons, [{ code: 'step_failed', message: 'advisor, scope: failed.' }]);
  assert.deepEqual(why(strictRun({ rows: rowsWith('admin', { steps: without(steps(), 'draft') }) })), ['step_missing']);
  assert.deepEqual(why(strictRun({ rows: rowsWith('partner', { preview_only: true }) })), ['preview_only']);
  assert.deepEqual(why(strictRun({ rows: rowsWith('partner', { preview_only: undefined }) })), ['preview_only'], 'a row that does not say is not an actual-role row');
});

test('strict refuses a pending control that was never refused (D10244)', () => {
  assert.deepEqual(why(strictRun({ rows: rowsWith('pending', { refusals: [] }) })), ['pending_not_refused']);
  assert.deepEqual(why(strictRun({ rows: rowsWith('pending', { refusals: undefined }) })), ['pending_not_refused']);
  assert.deepEqual(why(strictRun({ rows: rowsWith('pending', { refusals: [{ surface: 'deal flow', status: 200 }] }) })), ['pending_not_refused']);
});

test('strict refuses a run it cannot name: no commit, uncommitted source, or an outside request (D10244)', () => {
  const named = (over) => { const build = { ...BUILD, ...over }; return strictRun({ build, phone: readPhoneFile(phoneRaw(build)) }); };
  assert.deepEqual(why(named({ commit: 'unknown' })), ['build_unknown']);
  assert.deepEqual(why(named({ app: `${BUILD.app}+dirty` })), ['build_not_committed']);
  assert.deepEqual(why(named({ worker: `${BUILD.worker}+dirty` })), ['build_not_committed']);
  assert.deepEqual(why(strictRun({ outside_requests: 1 })), ['outside_requests']);
  assert.deepEqual(why(strictRun({ outside_requests: undefined })), ['outside_requests'], 'uncounted is not zero');
});

test('strict refuses a 390 px file from another run, one that does not say, and one with other rows (D10244)', () => {
  const phone = (raw) => strictRun({ phone: readPhoneFile(raw) });
  assert.deepEqual(why(strictRun({ phone: null })), ['phone_missing']);
  for (const key of ['commit', 'app', 'worker', 'fixture']) {
    assert.deepEqual(why(phone(phoneRaw({ [key]: 'd'.repeat(12) }))), ['phone_other_run'], key);
    assert.deepEqual(why(phone(without(phoneRaw(), key))), ['phone_unidentified'], key);
  }
  for (const browser of [undefined, '', '  ', 42]) assert.deepEqual(why(phone(phoneRaw({ browser }))), ['phone_unidentified'], String(browser));
  assert.deepEqual(why(phone(phoneRaw({ guest: { result: 'pass', evidence: 'x' } }))), ['phone_row_unknown']);
  assert.deepEqual(why(phone(without(phoneRaw(), 'partner'))), ['phone_row_missing']);
  assert.deepEqual(why(phone(phoneRaw({ partner: { result: 'fail', evidence: 'x' } }))), ['phone_failed']);
});

test('a 390 px file keeps its identity apart from its rows, and one that is not rows is refused (D10244)', () => {
  const file = readPhoneFile(phoneRaw({ guest: { result: 'fail', evidence: 'x' } }));
  assert.deepEqual(Object.keys(file.rows), [...ROW_IDS]);
  assert.deepEqual(file.unknown, ['guest']);
  assert.deepEqual(file.identity, { ...BUILD, fixture: FIXTURE, browser: 'chromium 1.2.3' });
  assert.deepEqual(readPhoneFile({ admin: { result: 'pass', evidence: 'x' } }).identity, {}, 'a file from before D10244 still merges in the reporting mode');
  for (const bad of [null, [], 'x', { admin: { result: 'not run', evidence: 'x' } }, { admin: { result: 'pass' } }]) assert.throws(() => readPhoneFile(bad), JSON.stringify(bad));
  assert.match(fixtureId('a'), /^[0-9a-f]{12}$/);
  assert.notEqual(fixtureId('a'), fixtureId('b'));
});
