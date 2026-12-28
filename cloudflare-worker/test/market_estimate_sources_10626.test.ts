/**
 * D10626 part 4 (#10626): an assumption's source may be one of the caller's Library documents. Its scenario keeps the edition
 * it cites, and every read says whether that document has changed or been withdrawn since (#10614). Real schema, routes,
 * indexer and data-room rules; synthetic people and files.
 *
 *   'room-doc' HOLDER's live reference to a data-room file, which the founder can replace or withdraw
 *   'own-doc'  HOLDER's own upload, whose file is written once
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/market_estimate_sources_10626.test.ts
 */
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import estimates from '../src/routes/research_study_estimates.ts';
import { reconcileRoomRefs } from '../src/services/roomLibrary.ts';
import { embedAndUpsertById } from '../src/services/vectorize.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { loadSchema } from './_schema_once.mjs';

const KEY = `unit-${crypto.randomUUID()}-${crypto.randomUUID()}`;
const FOUNDER = 1, HOLDER = 3, OTHER = 4;
const app = new Hono<any>().route('/api/research/projects', estimates);

async function world(t: TestContext) {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  loadSchema(db);
  t.after(() => db.close());
  for (const m of ['error', 'warn', 'log'] as const) t.mock.method(console, m, () => {});
  const u = db.prepare("INSERT INTO users (id, role, founder_id, name, email, is_active, investor_tier, investor_subscription_status) VALUES (?, ?, ?, ?, ?, 1, 'professional', 'active')");
  u.run(FOUNDER, 'founder', 100, 'Founder', 'founder@co.example'); u.run(HOLDER, 'investor', null, 'Holder', 'holder@vc.example'); u.run(OTHER, 'investor', null, 'Other', 'other@vc.example');
  db.exec(`
    INSERT INTO projects (id, uid, name, founder_id) VALUES (7, 'p-room', 'Fixture venture', 100);
    INSERT INTO data_room_grants (id, uid, project_id, investor_user_id, granted_by_user_id, status) VALUES (1, 'g', 7, ${HOLDER}, ${FOUNDER}, 'active');
    INSERT INTO data_room_files (id, uid, project_id, name, visibility, r2_key, content_type, size_bytes) VALUES (11, 'f', 7, 'Survey.md', 'open', 'room/v1', 'text/markdown', 10);
    INSERT INTO data_room_library_settings (project_id, allow_library, updated_at) VALUES (7, 1, '2026-12-01');
    INSERT INTO research_documents (id, uid, owner_user_id, title, kind, r2_key, content_type, index_state) VALUES
      (900, 'own-doc', ${HOLDER}, 'Own upload', 'report', 'research/own', 'text/markdown', 'pending'),
      (901, 'room-doc', ${HOLDER}, 'Survey', 'diligence', 'room/v1', 'text/markdown', 'pending'),
      (902, 'their-doc', ${OTHER}, 'Theirs', 'report', 'research/theirs', 'text/markdown', 'indexed');
    INSERT INTO research_room_refs (id, document_id, owner_user_id, project_id, file_id, grant_id, added_at) VALUES (1, 901, ${HOLDER}, 7, 11, 1, '2026-12-01');
    INSERT INTO research_projects (id, uid, owner_user_id, title, question, created_by) VALUES (1, 'own', ${HOLDER}, 'T', 'Q', ${HOLDER});
    INSERT INTO research_studies (project_id, owner_user_id, product, created_by) VALUES (1, ${HOLDER}, 'P', ${HOLDER});`);
  const files: Record<string, string> = { 'research/own': '# Note\n\nEleven weeks.', 'room/v1': '# Survey\n\nAdoption was 18 per cent.' };
  const env: any = {
    JWT_SECRET: KEY, ENVIRONMENT: 'development', DB: d1Over(db),
    FILES: { get: async (key: string) => (key in files ? { arrayBuffer: async () => new TextEncoder().encode(files[key]).buffer } : null) },
    AI: { run: async () => ({ data: [Array.from({ length: 768 }, () => 0.02)] }) },
    VECTORIZE: { upsert: async () => {}, deleteByIds: async () => {}, query: async () => ({ matches: [] }) },
  };
  const index = async (id: number) => assert.equal(await embedAndUpsertById(env, 'research_doc' as any, id), true);
  await index(900); await index(901);
  /** The founder replaces the room file; `read` lets the Library follow it and index what it now holds. */
  const replace = async (key: string, body: string, read = true) => {
    files[key] = body;
    db.prepare('UPDATE data_room_files SET r2_key = ? WHERE id = 11').run(key);
    if (read) { await reconcileRoomRefs(env, HOLDER); await index(901); }
  };
  const token = await new SignJWT({ user_id: HOLDER }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(KEY));
  const raw = (method: string, path: string, body?: unknown) => app.request(`/api/research/projects/own/study/estimates${path}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, env);
  const call = async (...a: Parameters<typeof raw>) => { const r = await raw(...a); return { status: r.status, body: await r.json() as any }; };
  const ok = async (...a: Parameters<typeof raw>) => { const r = await call(...a); assert.ok(r.status < 300, JSON.stringify(r.body)); return r.body; };
  const refused = async (status: number, code: string, ...a: Parameters<typeof raw>) => { const r = await call(...a); assert.deepEqual([r.status, r.body.error], [status, code], JSON.stringify(r.body)); return r.body; };
  const scenario = async (e: string, s: string) => (await ok('GET', `/${e}/scenarios/${s}`)).scenario;
  return { db, env, index, replace, raw, call, ok, refused, scenario };
}
type W = Awaited<ReturnType<typeof world>>;
const term = (key: string, value: string, source: object = { label: '[Registry R1]' }, more: object = {}) => ({ key, label: `[${key}]`, unit: 'u', grain: 'account', geography: '[Region A]', window: 'FY2026', source, read_on: '2026-10-01', rationale: '[why]', values: [value, value, value], ...more });
const ROOM = { label: '[Survey S2]', document_uid: 'room-doc' }, OWN = { label: '[Own note]', document_uid: 'own-doc' };
// 100 accounts x 18% x 10 = 180.
const NEW = (adoption: object = ROOM) => ({ title: '[Market A]', currency: 'USD', unit: 'USD per year', inputs: { periods: ['a', 'b', 'c'], terms: [term('accounts', '100', OWN), term('adoption', '18', adoption, { percent: true, low: '12', high: '24' }), term('revenue', '10')], top_down: [null, null, null] } });
const make = (w: W, body: object = NEW()) => w.ok('POST', '', body) as Promise<{ estimate_uid: string; scenario_uid: string }>;
const CHANGE = (over: object = {}) => ({ term: 'adoption', value: '18', source: ROOM, read_on: '2026-11-01', rationale: '[newer edition]', ...over });
const adoption = (x: any) => x.inputs.terms[1];
const file = async (w: W, e: string, s: string) => {
  const [head, ...rows] = (await (await w.raw('GET', `/${e}/scenarios/${s}/export.csv`)).text()).trim().split('\r\n').map((l) => l.split(','));
  return (metric: string) => Object.fromEntries(head.map((h, i) => [h, rows.find((r) => r[3] === metric && r[4] === 'c')![i]]));
};

test('a linked source records the edition held now, and a source that names no document is stored as before', async (t) => {
  const w = await world(t);
  const { estimate_uid: e, scenario_uid: s } = await make(w);
  const x = await w.scenario(e, s), [accounts, adopt, revenue] = x.inputs.terms;
  assert.deepEqual(adopt.source, { label: '[Survey S2]', url: null, library: { document_uid: 'room-doc', version: 1, data_room: true } });
  assert.deepEqual(accounts.source.library, { document_uid: 'own-doc', version: null, data_room: false });
  assert.deepEqual([accounts.source_state.state, adopt.source_state.state, adopt.source_state.reason, adopt.source_state.cited.version], ['current', 'current', null, 1]);
  assert.deepEqual(revenue.source, { label: '[Registry R1]', url: null }, 'the shape every earlier fingerprint was made from');
  assert.equal('source_state' in revenue, false);
  assert.equal(x.calculation.base.value, '180');
  const stored = w.db.prepare('SELECT body_json FROM research_estimate_scenarios').get() as any;
  assert.doesNotMatch(stored.body_json, /source_state/, 'what a source is now is never saved');
});

test('a document that is not the caller’s, one that is withdrawn and one that cannot be checked are refused, and nothing is saved', async (t) => {
  const w = await world(t);
  await w.refused(404, 'document_not_found', 'POST', '', NEW({ label: 'x', document_uid: 'their-doc' }));
  await w.refused(404, 'document_not_found', 'POST', '', NEW({ label: 'x', document_uid: 'nowhere' }));
  await w.refused(400, 'invalid_estimate', 'POST', '', NEW({ label: 'x', document_uid: 7 }));
  // The edition is the Library's to say, never the caller's.
  await w.refused(400, 'invalid_estimate', 'POST', '', NEW({ ...ROOM, library: { document_uid: 'room-doc', version: 9, data_room: false } }));
  const { estimate_uid: e, scenario_uid: s } = await make(w, NEW({ label: '[Survey S2]' }));
  const DB = w.env.DB;
  w.env.DB = { ...DB, batch: DB.batch.bind(DB), prepare(sql: string) { if (/LEFT JOIN research_room_refs/.test(sql)) throw new Error('D1_ERROR: synthetic'); return DB.prepare(sql); } };
  await w.refused(503, 'source_unreadable', 'POST', `/${e}/scenarios`, { parent_uid: s, change: CHANGE({ value: '20' }) });
  w.env.DB = DB;
  w.db.exec("UPDATE data_room_grants SET status = 'revoked'");
  await w.refused(409, 'document_withdrawn', 'POST', `/${e}/scenarios`, { parent_uid: s, change: CHANGE({ value: '20' }) });
  await w.refused(409, 'document_withdrawn', 'POST', `/${e}/inputs`, { inputs: NEW().inputs });
  assert.deepEqual({ ...w.db.prepare('SELECT (SELECT COUNT(*) FROM research_estimate_scenarios) AS s, (SELECT COUNT(*) FROM research_market_estimates) AS e').get() }, { s: 1, e: 1 });
});

test('a newer edition makes the source stale; the scenario keeps its edition and its figures, and a new one uses the newer', async (t) => {
  const w = await world(t);
  const { estimate_uid: e, scenario_uid: s } = await make(w);
  const before = await w.scenario(e, s);
  await w.refused(409, 'nothing_changed', 'POST', `/${e}/scenarios`, { parent_uid: s, change: CHANGE() });
  // The same content under another key is not another edition.
  await w.replace('room/copy', '# Survey\n\nAdoption was 18 per cent.');
  assert.equal(adoption(await w.scenario(e, s)).source_state.state, 'current');
  await w.replace('room/v2', '# Survey\n\nRestated: adoption was 18 per cent of a wider base.');
  const x = await w.scenario(e, s), state = adoption(x).source_state;
  assert.deepEqual([state.state, state.cited.version, state.current.version], ['stale', 1, 2]);
  assert.match(state.current.read_at, /^\d{4}-\d{2}-\d{2}/);
  assert.deepEqual([x.fingerprint, x.calculation, adoption(x).source], [before.fingerprint, before.calculation, adoption(before).source]);
  assert.deepEqual(x.calculation.report_blocked_by, [], 'a stale source is told, not held');
  assert.deepEqual([(await file(w, e, s))('[adoption]').source_state, (await file(w, e, s))('[adoption]').value, (await file(w, e, s))('[revenue]').source_state], ['stale', '18', '']);
  // The newer edition may say the same number, and that is still a new scenario.
  const { scenario_uid: s2 } = await w.ok('POST', `/${e}/scenarios`, { parent_uid: s, change: CHANGE() });
  const y = await w.scenario(e, s2);
  assert.deepEqual([y.number, adoption(y).source.library.version, adoption(y).source_state.state, y.reproduced], [2, 2, 'current', true]);
  assert.equal(adoption(await w.scenario(e, s)).source_state.state, 'stale');
});

test('a file replaced but not read again is not called stale, and an edition nobody recorded is not called current', async (t) => {
  const w = await world(t);
  const { estimate_uid: e, scenario_uid: s } = await make(w);
  await w.replace('room/v2', '# Survey\n\nRestated.', false);
  assert.equal(adoption(await w.scenario(e, s)).source_state.state, 'not_read');
  // Linked while the Library has not read the file as it stands: there is no edition to name.
  const { scenario_uid: s2 } = await w.ok('POST', `/${e}/scenarios`, { parent_uid: s, change: CHANGE({ value: '20' }) });
  assert.equal(adoption(await w.scenario(e, s2)).source.library.version, null);
  await w.index(901);
  assert.deepEqual([adoption(await w.scenario(e, s)).source_state.state, adoption(await w.scenario(e, s2)).source_state.state], ['stale', 'not_recorded']);
});

test('a withdrawn document’s figure is not used, with its day and reason; a figure from another source lifts it', async (t) => {
  const w = await world(t);
  const { estimate_uid: e, scenario_uid: s } = await make(w);
  const before = await w.scenario(e, s);
  w.db.exec("UPDATE data_room_grants SET status = 'revoked'");
  const x = await w.scenario(e, s), state = adoption(x).source_state;
  const day = (w.db.prepare('SELECT lost_at FROM research_room_refs').get() as any).lost_at.slice(0, 10);
  assert.match(day, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual([state.state, state.reason, state.withdrawn_on, adoption(x).withdrawn_on], ['withdrawn', 'revoked', day, null]);
  assert.deepEqual([x.calculation.base, x.calculation.sensitivity, x.calculation.report_blocked_by], [{ kind: 'withdrawn', value: null }, null, [{ term: 'adoption', reason: 'withdrawn' }]]);
  assert.equal(x.fingerprint, before.fingerprint);
  const row = (await file(w, e, s));
  assert.deepEqual([row('[adoption]').value, row('[adoption]').result, row('[adoption]').read_on, row('[adoption]').source_state, row('Bottom-up estimate').value, row('Bottom-up estimate').result], ['', 'withdrawn', day, 'withdrawn', '', 'withdrawn']);
  // Taking it out of the Library does not bring the figure back; the day is then not known.
  w.db.exec('DELETE FROM research_room_refs; DELETE FROM research_documents WHERE id = 901');
  const gone = adoption(await w.scenario(e, s)).source_state;
  assert.deepEqual([gone.state, gone.reason, gone.withdrawn_on], ['withdrawn', 'removed_from_library', null]);
  // The same number, from a source that can be read.
  const { scenario_uid: s2 } = await w.ok('POST', `/${e}/scenarios`, { parent_uid: s, change: CHANGE({ source: { label: '[Registry R1]' } }) });
  const y = await w.scenario(e, s2);
  assert.deepEqual([y.calculation.base.value, y.calculation.report_blocked_by, 'source_state' in adoption(y)], ['180', [], false]);
});

test('while a source cannot be checked no figure is shown, on the sheet or in the file', async (t) => {
  const w = await world(t);
  const { estimate_uid: e, scenario_uid: s } = await make(w);
  const DB = w.env.DB;
  w.env.DB = { ...DB, batch: DB.batch.bind(DB), prepare(sql: string) { if (/LEFT JOIN research_room_refs/.test(sql)) throw new Error('D1_ERROR: synthetic'); return DB.prepare(sql); } };
  for (const path of ['', '/export.csv']) { const r = await w.refused(503, 'source_unreadable', 'GET', `/${e}/scenarios/${s}${path}`); assert.doesNotMatch(JSON.stringify(r), /180|"18"/); }
  // Only the editions could not be read: the document itself can, so its figure stands and says so.
  w.env.DB = { ...DB, batch: DB.batch.bind(DB), prepare(sql: string) { if (/FROM research_document_versions/.test(sql)) throw new Error('D1_ERROR: synthetic'); return DB.prepare(sql); } };
  const x = await w.scenario(e, s);
  assert.deepEqual([adoption(x).source_state.state, x.calculation.base.value], ['unreadable', '180']);
});

test('the caller’s own upload keeps its figure after it is deleted, because its file never changed', async (t) => {
  const w = await world(t);
  const { estimate_uid: e, scenario_uid: s } = await make(w);
  w.db.exec('DELETE FROM research_documents WHERE id = 900');
  const x = await w.scenario(e, s);
  assert.deepEqual([x.inputs.terms[0].source_state.state, x.calculation.base.value], ['current', '180']);
});
