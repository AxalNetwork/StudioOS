/**
 * #8776 (D8776 part 6, boards BLR09 to BLR09F) — a roadmap item's key results are read and edited without
 * touching progress, over the real migrated schema (`_build_reads.ts`, node:sqlite):
 *
 *   1. GET /api/founder/roadmap/:projectId gives each row its stored position, the token, the feeding source and
 *      the Worker's average (null, never 0, when no row has both sides); a failed or unreadable store is
 *      `key_results: null`, and the items still load;
 *   2. PATCH /api/cycles/build/roadmap/:id merges by stored position: an edit, a removal and a new row each keep
 *      every other row's `current` and unknown keys;
 *   3. it refuses a stale token (409), a change that lands between the check and the write (409), `current`,
 *      an unknown, repeated or reordered row, a target that is not a number, a row with no wording, a mixed
 *      body, another venture's item, a reader, and an item a Google Sheet or Notion feeds; none writes anything;
 *   4. the item's record shows the same lines and links the editor.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/roadmap_key_results_8776.test.ts
 *
 * Every item, venture and person here is synthetic.
 */
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { buildReads, PROJECT } from './_build_reads.ts';
import { d1Over } from './_d1_sqlite.mjs';
import build from '../src/routes/cycle_build.ts';
import cycleRecords from '../src/routes/cycle_records.ts';
import founderRoadmap from '../src/routes/founder_roadmap.ts';
import { keyResultLine, keyResultsProgress, KEY_RESULTS_MAX } from '../src/services/roadmapKeyResults.ts';

const OTHER = 202;
const FARMS = { text: 'Farms logging a harvest weekly', target: 40, current: 12, unit: 'farms', note: 'kept' };
const SYNCED = { text: 'Harvest entries synced without error', target: 98, current: null, unit: '%' };
const MINUTES = { text: 'Median minutes to log a harvest', target: 3, current: 5, unit: 'minutes' };

let h: Awaited<ReturnType<typeof buildReads>>;
let as: (userId: number, path: string, init?: RequestInit) => Promise<{ status: number; body: any }>;
/** Runs just before the key-result UPDATE executes: another writer landing between the check and the write. */
let beforeWrite: (() => void) | null = null;
/** While set, a statement naming this table throws, as a store that cannot be read does. */
let broken: string | null = null;

before(async () => {
  h = await buildReads(0);
  h.db.exec(`INSERT INTO projects(id, name, founder_id) VALUES (${OTHER}, 'Other venture', 22);
    INSERT INTO users(id, role, name, email, is_active) VALUES (3, 'partner', 'Synthetic partner', 'partner@example.invalid', 1);
    INSERT INTO integrations(id, uid, user_id, provider_key, display_name, status, auth_type) VALUES
      (71, 'int-71', 1, 'google_workspace', 'Google Workspace', 'active', 'oauth2'), (72, 'int-72', 1, 'notion', 'Notion', 'active', 'oauth2'),
      (73, 'int-73', 1, 'github', 'GitHub', 'active', 'oauth2');`);
  const real: any = d1Over(h.db);
  const DB = { ...real, prepare: (sql: string) => {
    if (broken && sql.includes(broken)) throw new Error('synthetic: store unavailable');
    const stmt = real.prepare(sql);
    if (!/^UPDATE roadmap_okrs SET key_results_json/.test(sql)) return stmt;
    return { ...stmt, bind: (...args: any[]) => { const bound = stmt.bind(...args); return { ...bound, run: async () => { beforeWrite?.(); return bound.run(); } }; } };
  } };
  const SECRET = 'synthetic-8776-key-results-only-not-a-real-credential';
  const app = new Hono<any>().route('/api/cycles', cycleRecords).route('/api/cycles/build', build).route('/api/founder/roadmap', founderRoadmap as any);
  const roles: Record<number, string> = { 1: 'founder', 2: 'founder', 3: 'partner' };
  as = async (userId, path, init = {}) => {
    const token = await new SignJWT({ user_id: userId, role: roles[userId] }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
    const r = await app.request(path, { ...init, headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/json' } }, { DB, JWT_SECRET: SECRET, ENVIRONMENT: 'development' } as any);
    return { status: r.status, body: await r.json() as any };
  };
});
after(() => h?.close());
beforeEach(() => {
  beforeWrite = null; broken = null;
  h.db.exec('DELETE FROM connector_fed_items; DELETE FROM roadmap_okrs; DELETE FROM activity_logs;');
  const add = h.db.prepare('INSERT INTO roadmap_okrs(id, project_id, objective, kanban_status, sort_order, quarter, key_results_json) VALUES (?, ?, ?, ?, ?, ?, ?)');
  add.run(57, PROJECT, 'Harvest log', 'next', 1, 'Q1 2027', JSON.stringify([FARMS, SYNCED, MINUTES]));
  add.run(58, PROJECT, 'Yield forecast', 'later', 2, null, null);
  add.run(90, OTHER, 'Not yours', 'now', 1, null, JSON.stringify([FARMS]));
});

const store = (id = 57) => (h.db.prepare('SELECT key_results_json AS j FROM roadmap_okrs WHERE id = ?').get(id) as any).j as string | null;
const rows = (id = 57) => JSON.parse(store(id) ?? 'null');
const item = async (id = 57, userId = 1) => {
  const r = await as(userId, `/api/founder/roadmap/${PROJECT}`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.items.find((i: any) => i.id === id);
};
const send = (id: number, body: unknown, userId = 1, project = PROJECT) =>
  as(userId, `/api/cycles/build/roadmap/${id}?project=${project}`, { method: 'PATCH', body: JSON.stringify(body) });
const edit = ({ position, text, target, unit }: any) => ({ position, text, target, unit });
const feed = (integration: number, kind: string, id = 57) => h.db.prepare(
  "INSERT INTO connector_fed_items(integration_id, project_id, module, kind, external_id, local_table, local_id) VALUES (?, ?, 'product_roadmap', ?, ?, 'roadmap_okrs', ?)",
).run(integration, PROJECT, kind, `ext-${integration}-${id}`, id);

test('1. the read: positions, the token, the source, and an average that is null rather than 0', async () => {
  const a = await item();
  assert.deepEqual(a.key_results, [FARMS, SYNCED, MINUTES].map(({ text, target, current, unit }, position) => ({ position, text, target, current, unit })));
  // 12/40 = 0.3 and 5/3 held to 1: the average of the two rows with both sides, not the canvas's 30%.
  assert.deepEqual([a.progress, a.progress_counted], [0.65, 2]);
  assert.equal(a.key_results_source, null);
  assert.match(a.key_results_token, /^[0-9a-f]{64}$/);

  const none = await item(58);
  assert.deepEqual([none.key_results, none.progress, none.progress_counted], [[], null, 0], 'no key results: an empty list, and no progress');
  assert.deepEqual(keyResultsProgress([SYNCED, { text: 'x', target: null, current: 4 }, { text: 'y', target: 0, current: 4 }]), { progress: null, counted: 0 });
  assert.deepEqual(keyResultsProgress([{ target: 40, current: 0 }]), { progress: 0, counted: 1 }, 'a recorded 0 is a real 0');

  h.db.prepare("UPDATE roadmap_okrs SET key_results_json = 'not json' WHERE id = 58").run();
  const unreadable = await item(58);
  assert.deepEqual([unreadable.key_results, unreadable.key_results_token, unreadable.progress], [null, null, null], 'unreadable is never an empty list');
  assert.equal((await item()).key_results.length, 3, 'one unreadable item leaves the others');

  broken = 'connector_fed_items';
  const failed = await as(1, `/api/founder/roadmap/${PROJECT}`);
  assert.equal(failed.status, 200, 'the items still load');
  assert.deepEqual(failed.body.items.map((i: any) => [i.id, i.quarter, i.key_results]), [[57, 'Q1 2027', null], [58, null, null]]);

  broken = null;
  const partner = await as(3, `/api/founder/roadmap/${PROJECT}`);
  assert.equal(partner.body.can_write, false);
  assert.equal(partner.body.items[0].key_results.length, 3, 'a reader reads the lines');
});

test('2. the token covers the whole stored value, progress included', async () => {
  const first = (await item()).key_results_token;
  assert.equal((await item()).key_results_token, first, 'the same value reads as the same token');
  h.db.prepare('UPDATE roadmap_okrs SET key_results_json = ? WHERE id = 57').run(JSON.stringify([{ ...FARMS, current: 13 }, SYNCED, MINUTES]));
  assert.notEqual((await item()).key_results_token, first, 'a changed current changes it');
});

test('3. an edit, a removal and a new row each leave every other row with its own progress', async () => {
  const a = await item();
  const [farms, , minutes] = a.key_results;
  // Row 1 goes, row 0 changes its unit, and a new one joins: row 2's progress stays on row 2.
  const saved = await send(57, { key_results_token: a.key_results_token, key_results: [
    { ...edit(farms), unit: 'growers' }, edit(minutes), { position: null, text: '  Yield logged  ', target: 7, unit: '' },
  ] });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.deepEqual(rows(), [{ ...FARMS, unit: 'growers' }, MINUTES, { text: 'Yield logged', target: 7, current: null, unit: null }]);
  // The answer is what was stored, ready to edit again.
  const now = await item();
  for (const key of ['key_results', 'key_results_token', 'progress', 'progress_counted']) assert.deepEqual(saved.body[key], now[key], key);
  assert.deepEqual(now.key_results.map((r: any) => [r.position, r.current]), [[0, 12], [1, 5], [2, null]]);
  const log = h.db.prepare('SELECT action, details, entity_id FROM activity_logs').all() as any[];
  assert.deepEqual(log.map((l) => [l.action, l.details, String(l.entity_id)]), [['build_roadmap_details_changed', 'Key results changed', '57']]);

  const same = await send(57, { key_results_token: now.key_results_token, key_results: now.key_results.map(edit) });
  assert.deepEqual([same.status, same.body.key_results_token], [200, now.key_results_token]);
  assert.equal((h.db.prepare('SELECT COUNT(*) AS n FROM activity_logs').get() as any).n, 1, 'an unchanged list logs no change');

  const cleared = await send(57, { key_results_token: now.key_results_token, key_results: [{ ...edit(now.key_results[0]), target: null }] });
  assert.equal(cleared.status, 200);
  assert.deepEqual(rows(), [{ ...FARMS, unit: 'growers', target: null }], 'an emptied target is null, and its progress stays');

  const start = await item(58);
  assert.equal((await send(58, { key_results_token: start.key_results_token, key_results: [{ position: null, text: 'First', target: null, unit: null }] })).status, 200);
  assert.deepEqual(rows(58), [{ text: 'First', target: null, current: null, unit: null }], 'the first key result on an item that had none');
});

test('4. a list that changed since it was read is a 409, and nothing is written', async () => {
  const a = await item();
  const body = { key_results_token: a.key_results_token, key_results: a.key_results.slice(1).map(edit) };
  const newer = JSON.stringify([{ ...FARMS, current: 20 }, SYNCED, MINUTES]);
  h.db.prepare('UPDATE roadmap_okrs SET key_results_json = ? WHERE id = 57').run(newer);
  const stale = await send(57, body);
  assert.deepEqual([stale.status, stale.body.error], [409, 'key_results_changed']);
  assert.match(stale.body.message, /Nothing was saved/);
  assert.equal(store(), newer);

  // The OKR editor lands after the token was checked and before the UPDATE runs.
  const b = await item();
  const between = JSON.stringify([{ ...FARMS, current: 21 }, SYNCED, MINUTES]);
  beforeWrite = () => { h.db.prepare('UPDATE roadmap_okrs SET key_results_json = ? WHERE id = 57').run(between); };
  const raced = await send(57, { key_results_token: b.key_results_token, key_results: b.key_results.slice(0, 2).map(edit) });
  assert.deepEqual([raced.status, raced.body.error], [409, 'key_results_changed']);
  assert.equal(store(), between, 'the other writer keeps its value');

  // A sync takes the item in the same gap.
  const c = await item();
  beforeWrite = () => { feed(71, 'roadmap_row'); };
  const taken = await send(57, { key_results_token: c.key_results_token, key_results: [] });
  assert.equal(taken.status, 409);
  assert.equal(store(), between);
  assert.equal((h.db.prepare('SELECT COUNT(*) AS n FROM activity_logs').get() as any).n, 0, 'a refused write is not logged');
});

test('5. progress, unknown rows, order and invalid values are refused, and nothing is written', async () => {
  const a = await item();
  const [r0, r1, r2] = a.key_results.map(edit);
  const stored = store();
  const refused: [string, unknown, string, number?, string?][] = [
    ['current sent', [{ ...r0, current: 40 }, r1, r2], 'progress_not_set_here', 0],
    ['an unknown position', [r0, { ...r1, position: 3 }], 'unknown_key_result', 1],
    ['a negative position', [{ ...r0, position: -1 }], 'unknown_key_result', 0],
    ['no position', [{ text: 'x', target: null, unit: null }], 'unknown_key_result', 0],
    ['reordered', [r1, r0, r2], 'key_results_order', 1],
    ['one stored row twice', [r0, r0], 'key_results_order', 1],
    ['a new row before a stored one', [{ position: null, text: 'New' }, r0], 'key_results_order', 1],
    ['a target in words', [{ ...r0, target: 'forty' }], 'key_result_target_not_a_number', 0, 'target'],
    ['a target as text', [{ ...r0, target: '40' }], 'key_result_target_not_a_number', 0, 'target'],
    ['no wording', [r0, { ...r1, text: '   ' }], 'key_result_needs_wording', 1, 'text'],
    ['too long', [{ ...r0, text: 'x'.repeat(301) }], 'key_result_too_long', 0, 'text'],
    ['a unit too long', [{ ...r0, unit: 'x'.repeat(41) }], 'key_result_too_long', 0, 'unit'],
    ['a unit that is not words', [{ ...r0, unit: 7 }], 'invalid_key_results', 0, 'unit'],
    ['too many', Array.from({ length: KEY_RESULTS_MAX + 1 }, () => ({ position: null, text: 'x' })), 'too_many_key_results'],
    ['not a list', { 0: r0 }, 'invalid_key_results'],
    ['a row that is not one', [null], 'invalid_key_results', 0],
  ];
  for (const [what, key_results, code, row, field] of refused) {
    const r = await send(57, { key_results_token: a.key_results_token, key_results });
    assert.deepEqual([r.status, r.body.error, r.body.row, r.body.field], [400, code, row, field], what);
    assert.equal(typeof r.body.message, 'string', what);
    assert.equal(store(), stored, `${what}: nothing written`);
  }
  assert.equal((await send(57, { key_results: [r0] })).body.error, 'key_results_token_required');
  assert.equal((await send(57, { key_results_token: a.key_results_token, key_results: [r0], title: 'Renamed' })).body.error, 'key_results_alone');
  assert.equal((h.db.prepare('SELECT objective FROM roadmap_okrs WHERE id = 57').get() as any).objective, 'Harvest log');
  assert.equal(store(), stored);
  assert.equal((await send(57, { title: 'Harvest log' })).status, 200);
  assert.equal(store(), stored, 'a body that names no key results leaves them alone');
});

test('6. long wording already stored is kept as it is, and only a change to it is held to the limit', async () => {
  const long = { text: 'y'.repeat(400), target: 1, current: 1, unit: 'z'.repeat(60) };
  h.db.prepare('UPDATE roadmap_okrs SET key_results_json = ? WHERE id = 57').run(JSON.stringify([long]));
  const a = await item();
  assert.equal((await send(57, { key_results_token: a.key_results_token, key_results: [{ ...edit(a.key_results[0]), target: 2 }] })).status, 200);
  assert.deepEqual(rows(), [{ ...long, target: 2 }]);
});

test('7. another venture, a reader, and a stored value that cannot be read are refused', async () => {
  const a = await item();
  const body = { key_results_token: a.key_results_token, key_results: [] };
  const before90 = store(90), before57 = store();
  assert.equal((await send(90, body)).status, 404, 'an item of another venture, under this one');
  assert.ok([403, 404].includes((await send(90, body, 1, OTHER)).status), 'under its own venture');
  assert.ok([403, 404].includes((await send(57, body, 2)).status), 'another founder');
  assert.equal((await send(57, body, 3)).status, 403, 'a partner reads, and does not write');
  assert.deepEqual([store(90), store()], [before90, before57]);

  h.db.prepare("UPDATE roadmap_okrs SET key_results_json = '{\"text\":1}' WHERE id = 57").run();
  const { keyResultsToken } = await import('../src/services/roadmapKeyResults.ts');
  const r = await send(57, { key_results_token: await keyResultsToken(store()), key_results: [] });
  assert.deepEqual([r.status, r.body.error], [409, 'key_results_unreadable']);
  assert.equal(store(), '{"text":1}');
});

test('8. an item a Google Sheet or Notion feeds is read only on the server too; a GitHub issue does not lock it', async () => {
  const stored = store();
  for (const [integration, kind, source, words] of [[71, 'roadmap_row', 'google_sheet', /Google Sheet/], [72, 'notion_fact', 'notion', /Notion/]] as const) {
    h.db.exec('DELETE FROM connector_fed_items');
    feed(integration, kind);
    const a = await item();
    assert.equal(a.key_results_source, source);
    assert.equal((await item(58)).key_results_source, null, 'only the fed item');
    const r = await send(57, { key_results_token: a.key_results_token, key_results: a.key_results.map(edit) });
    assert.deepEqual([r.status, r.body.error, r.body.source], [409, 'key_results_fed', source]);
    assert.match(r.body.message, words);
    assert.equal(store(), stored);
  }
  // An issue's ledger row beside a Sheet's does not hide the Sheet.
  h.db.exec('DELETE FROM connector_fed_items');
  feed(73, 'issue');
  feed(71, 'roadmap_row');
  const both = await item();
  assert.equal(both.key_results_source, 'google_sheet');
  assert.equal((await send(57, { key_results_token: both.key_results_token, key_results: [] })).body.error, 'key_results_fed');

  h.db.exec('DELETE FROM connector_fed_items');
  feed(73, 'issue');
  const gh = await item();
  assert.equal(gh.key_results_source, null);
  assert.equal((await send(57, { key_results_token: gh.key_results_token, key_results: gh.key_results.map(edit) })).status, 200);
  // A ledger row whose connection is gone feeds nothing any more.
  h.db.exec('PRAGMA foreign_keys = OFF');
  h.db.exec('DELETE FROM connector_fed_items');
  feed(999, 'notion_fact');
  const free = await item();
  assert.equal(free.key_results_source, null);
  assert.equal((await send(57, { key_results_token: free.key_results_token, key_results: free.key_results.map(edit) })).status, 200);
});

test('9. the item sheet shows the same lines and opens the editor', async () => {
  const row = async (id: number) => {
    const r = await as(1, `/api/cycles/build/modules/product-roadmap/records/${id}?project=${PROJECT}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body.side.find((s: any) => s.key === 'roadmap-view').rows[0];
  };
  const href = (id: number) => `/build/roadmap?project_id=${PROJECT}&view=quarters&item=${id}&edit=key-results`;
  assert.deepEqual(await row(57), { a: 'Key results', c: '65%', tone: 'vio', href: href(57),
    b: 'Farms logging a harvest weekly · 12 / 40 farms; Harvest entries synced without error · Not recorded / 98 %; Median minutes to log a harvest · 5 / 3 minutes' });
  assert.deepEqual(await row(58), { a: 'Key results', b: 'No key results recorded.', c: 'Not recorded', tone: 'grey', href: href(58) });
  h.db.prepare('UPDATE roadmap_okrs SET key_results_json = ? WHERE id = 58').run(JSON.stringify([SYNCED]));
  assert.equal((await row(58)).c, 'Progress not recorded', 'never 0%');
  assert.deepEqual([
    { text: 'A', target: null, current: 12, unit: 'farms' }, { text: 'B', target: 3, current: null, unit: null },
    { text: 'C', target: 40, current: 0, unit: 'farms' }, { text: 'D', target: null, current: null, unit: null },
  ].map(keyResultLine), ['A · 12 farms, target not recorded', 'B · Not recorded / 3', 'C · 0 / 40 farms', 'D · Progress and target not recorded']);
});
