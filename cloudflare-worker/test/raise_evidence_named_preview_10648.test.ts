/** D10648 part 2 (#10648): See as an investor for one named grant is that investor's own read. Real SQLite, production
 *  schema and migrations; all people and figures are synthetic. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { d1Over } from './_d1_sqlite.mjs';
import router from '../src/routes/cycle_raise.ts';
import { buildCandidates, acceptItem, setSharing, investorEvidence, previewEvidence, previewEvidenceForGrant } from '../src/services/raiseEvidence.ts';
import { loadSchema } from './_schema_once.mjs';

const DDL = (() => {
  const db = new DatabaseSync(':memory:', { enableDoubleQuotedStringLiterals: true }); loadSchema(db);
  const ddl = db.prepare("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 ELSE 2 END").all().map((r: any) => r.sql); db.close(); return ddl;
})();
const secret = 't'.repeat(64); // in-memory test signing seed only

function world() {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true }); for (const sql of DDL) db.exec(sql);
  db.exec(`INSERT INTO users(id,name,email,role,founder_id,is_active,spinout_lab_active,kyc_status,display_name) VALUES
   (1,'Synthetic Founder','one@example.invalid','founder',100,1,0,NULL,NULL),(3,'Synthetic Admin','three@example.invalid','admin',NULL,1,0,NULL,NULL),
   (5,'Synthetic Investor','five@example.invalid','investor',NULL,1,0,'approved','Synthetic Fund'),(7,'Second Investor','seven@example.invalid','investor',NULL,1,0,'approved',NULL),(6,'Revoked Investor','six@example.invalid','investor',NULL,1,0,'approved',NULL);
   INSERT INTO projects(id,uid,name,founder_id,company_id) VALUES(1,'venture-one','Synthetic Venture',100,10);
   INSERT INTO company_profiles(id,uid,company_name) VALUES(10,'company-one','Synthetic One');
   INSERT INTO user_company_links(uid,user_id,company_id) VALUES('one',1,10),('three',3,10);`);
  const env: any = { DB: d1Over(db), JWT_SECRET: secret, ENVIRONMENT: 'development' };
  const ctx: any = { env, user: db.prepare('SELECT * FROM users WHERE id=1').get(), projectId: 1, companyId: 10, founder: true };
  const app = new Hono<any>(); app.route('/api/cycles/raise', router);
  return { db, env, ctx, app };
}
type World = ReturnType<typeof world>;
function seed(w: World, table: string, values: Record<string, unknown>) {
  if (!/^[a-z_0-9]+$/.test(table)) throw new Error('bad fixture table');
  const row = { ...values }; for (const c of w.db.prepare('PRAGMA table_info(' + table + ')').all() as any[]) if (c.notnull && !c.pk && c.dflt_value == null && !(c.name in row)) row[c.name] = /INT|REAL|NUM/.test(c.type) ? 1 : c.name === 'uid' ? table + '-' + String(values.id ?? 'one') : 'synthetic';
  const keys = Object.keys(row); for (const k of keys) if (!/^[a-z_0-9]+$/.test(k)) throw new Error('bad fixture column');
  w.db.prepare('INSERT INTO ' + table + '(' + keys.join(',') + ') VALUES(' + keys.map(() => '?').join(',') + ')').run(...keys.map(k => row[k] as any));
}
function sources(w: World) {
  seed(w, 'integrations', { id: 1, user_id: 1, provider_key: 'mercury', status: 'active' });
  seed(w, 'data_room_files', { id: 1, uid: 'file-one', project_id: 1, name: 'PRIVATE FILE NAME', r2_key: 'PRIVATE KEY', visibility: 'nda', access_tier: 'invited' });
  seed(w, 'mercury_raise_facts', { id: 1, integration_id: 1, project_id: 1, kind: 'runway', fact_key: 'runway', value: 8, months: 3, amount_cents: 123400, label: 'product', as_of: '2026-09-02' });
  seed(w, 'mercury_raise_proposals', { id: 2, integration_id: 1, project_id: 1, kind: 'statement', source_key: 'statement-one', status: 'accepted', local_table: 'data_room_files', local_id: 1, payload_json: JSON.stringify({ month: '2026-09', account_id: 'PRIVATE ACCOUNT', last_four: '9876' }) });
  seed(w, 'discovery_interviews', { id: 1, project_id: 1, interviewee_name: 'PRIVATE INTERVIEWEE', interview_date: '2026-09-07', pains_json: '[]', quote_consent: 1, notes: 'PRIVATE QUOTE', icp_fit: 'strong' });
  seed(w, 'project_metrics', { id: 1, project_id: 1, snapshot_date: '2026-09-10', source: 'manual', mrr: 1840, cash_balance: 987654321 });
}
const proposalOf = (w: World, kind: string) => w.db.prepare(`SELECT uid,payload_json FROM ai_rail_proposals WHERE status='proposed' AND json_extract(payload_json,'$.kind')=? LIMIT 1`).get(kind) as any;
async function share(w: World, kind: string, visibility: 'private' | 'summary' | 'after_nda') {
  const q = proposalOf(w, kind); assert.ok(q, 'candidate ' + kind);
  let item: any = await acceptItem(w.ctx, q.uid, JSON.parse(q.payload_json).snapshot_hash);
  if (item.visibility !== visibility) item = await setSharing(w.ctx, item.uid, { version: item.version, visibility });
  return item;
}
const grant = (w: World, investor: number, extra: Record<string, unknown> = {}) => seed(w, 'data_room_grants', { id: investor, uid: 'grant-' + investor, project_id: 1, investor_user_id: investor, granted_by_user_id: 1, status: 'active', ...extra });
const nda = (w: World, investor: number) => seed(w, 'pairwise_ndas', { party_a_user_id: 1, party_b_user_id: investor, status: 'active' });
const opens = (w: World) => Number((w.db.prepare("SELECT COUNT(*) n FROM data_room_access_log WHERE action='open_evidence'").get() as any).n);
async function call(w: World, who: number, tail: string) {
  const auth = 'Bearer ' + await new SignJWT({ user_id: who }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(secret));
  const r = await w.app.request('/api/cycles/raise' + tail, { headers: { 'X-Company-Id': '10', Authorization: auth } }, w.env);
  return { status: r.status, cache: r.headers.get('Cache-Control'), body: await r.json() as any };
}
const PATH = '/evidence/preview?project=1&grant=';
const plain = (v: unknown) => JSON.parse(JSON.stringify(v));
/** The investor's own read, without what only the preview adds. */
const theirs = (v: any) => { const { preview, grant_uid, open, via, all_folders, committed, ...rest } = plain(v); return rest; };
const kinds = (v: any) => v.items.rows.map((r: any) => r.kind).sort();
async function pack() {
  const w = world(); sources(w); await buildCandidates(w.ctx);
  await share(w, 'kpi-snapshot', 'after_nda'); await share(w, 'icp-fit', 'summary'); await share(w, 'bank-statement', 'after_nda'); await share(w, 'consented-quote', 'private');
  w.db.exec('UPDATE data_room_files SET folder_id = 1 WHERE id = 1'); seed(w, 'data_room_folders', { id: 1, uid: 'fold-1', project_id: 1, name: 'PRIVATE FOLDER' }); seed(w, 'data_room_folders', { id: 2, uid: 'fold-2', project_id: 1, name: 'Other' });
  return w;
}
const scopeTo = (w: World, investor: number, folder: number) => { w.db.exec(`UPDATE data_room_grants SET folders_scoped = 1 WHERE id = ${investor}`); seed(w, 'data_room_grant_folders', { grant_id: investor, folder_id: folder }); };

test('two investors with different folders each preview as exactly what they read, and neither preview is an open', async () => {
  const w = await pack(); grant(w, 5); nda(w, 5); grant(w, 7); nda(w, 7); scopeTo(w, 7, 2);
  const wide: any = await previewEvidenceForGrant(w.ctx, 'grant-5'), narrow: any = await previewEvidenceForGrant(w.ctx, 'grant-7');
  assert.equal(opens(w), 0);
  assert.deepEqual(kinds(wide), ['bank-statement', 'icp-fit', 'kpi-snapshot']); assert.deepEqual(kinds(narrow), ['icp-fit', 'kpi-snapshot'], 'the file in a folder outside the grant is not named or counted');
  assert.ok(!/bank-statement|PRIVATE/.test(JSON.stringify(narrow)));
  assert.deepEqual([wide.all_folders, narrow.all_folders, wide.via, wide.committed], [true, false, ['data_room'], false]);
  assert.deepEqual(theirs(wide), plain(await investorEvidence(w.env, 1, 5))); assert.deepEqual(theirs(narrow), plain(await investorEvidence(w.env, 1, 7)));
  scopeTo(w, 7, 1); assert.deepEqual(kinds(await previewEvidenceForGrant(w.ctx, 'grant-7')), kinds(wide), 'a widened grant shows at once');
  assert.deepEqual(kinds(await previewEvidence(w.ctx, true)), kinds(wide), 'the general preview is unchanged');
});
test('the NDA is the recorded one: unsigned or ended shows coverage only', async () => {
  const w = await pack(); grant(w, 5);
  const before: any = await previewEvidenceForGrant(w.ctx, 'grant-5'); assert.deepEqual([before.nda_signed, before.items, before.claims], [false, null, null]); assert.equal(before.coverage.state, 'recorded');
  nda(w, 5); assert.equal((await previewEvidenceForGrant(w.ctx, 'grant-5') as any).nda_signed, true);
  w.db.exec("UPDATE pairwise_ndas SET valid_until = '2020-01-01'"); assert.equal((await previewEvidenceForGrant(w.ctx, 'grant-5') as any).nda_signed, false);
});
test('a committed-only file shows for the investor who committed, and not for the one who did not', async () => {
  const w = await pack(); w.db.exec("UPDATE data_room_files SET access_tier = 'committed'"); for (const i of [5, 7]) { grant(w, i); nda(w, i); }
  seed(w, 'raise_prospects', { id: 1, project_id: 1, stage: 'committed', email: 'five@example.invalid' });
  const yes: any = await previewEvidenceForGrant(w.ctx, 'grant-5'), no: any = await previewEvidenceForGrant(w.ctx, 'grant-7');
  assert.deepEqual([yes.committed, no.committed], [true, false]); assert.ok(kinds(yes).includes('bank-statement')); assert.ok(!kinds(no).includes('bank-statement'));
});
test('a revoked or ended grant, or a closed account, reads nothing; one still on a sent round call reads what it opens', async () => {
  for (const change of ["UPDATE data_room_grants SET status = 'revoked'", "UPDATE data_room_grants SET expires_at = '2020-01-01'", 'UPDATE users SET is_active = 0 WHERE id = 5']) {
    const w = await pack(); grant(w, 5); nda(w, 5); w.db.exec(change);
    const r: any = await previewEvidenceForGrant(w.ctx, 'grant-5'); assert.deepEqual(Object.keys(r).sort(), ['grant_uid', 'open', 'preview', 'reason'], change); assert.equal(r.open, false);
  }
  const w = await pack(); grant(w, 5, { status: 'revoked' }); nda(w, 5);
  seed(w, 'round_calls', { id: 1, project_id: 1, state: 'sent', instrument: 'safe' }); seed(w, 'round_call_recipients', { call_id: 1, investor_user_id: 5, origin: 'chosen' });
  const r: any = await previewEvidenceForGrant(w.ctx, 'grant-5'); assert.deepEqual([r.open, r.via, r.all_folders], [true, ['round_call'], false]); assert.ok(!kinds(r).includes('bank-statement')); assert.deepEqual(theirs(r), plain(await investorEvidence(w.env, 1, 5)));
});
test('the route: the venture’s founder only, by a grant of this venture, and never with an NDA the caller states', async () => {
  const w = await pack(); grant(w, 5); nda(w, 5); seed(w, 'data_room_grants', { id: 9, uid: 'grant-other', project_id: 2, investor_user_id: 5, granted_by_user_id: 1, status: 'active' });
  const ok = await call(w, 1, PATH + 'grant-5'); assert.deepEqual([ok.status, ok.cache, ok.body.nda_signed, ok.body.grant_uid], [200, 'no-store', true, 'grant-5']); assert.ok(!/Synthetic Fund|five@example|investor_user_id/.test(JSON.stringify(ok.body)));
  for (const [tail, status, code] of [['grant-other', 404, 'not_found'], ['5', 404, 'not_found'], ['', 400, 'invalid'], ['a%20b', 400, 'invalid'], ['grant-5&nda=1', 400, 'invalid']] as const) { const r = await call(w, 1, PATH + tail); assert.deepEqual([r.status, r.body.error], [status, code], tail); }
  assert.equal((await call(w, 3, PATH + 'grant-5')).status, 403); assert.notEqual((await call(w, 5, PATH + 'grant-5')).status, 200, 'the investor cannot use it'); await assert.rejects(previewEvidenceForGrant({ ...w.ctx, founder: false }, 'grant-5'), (e: any) => e.code === 'forbidden');
  assert.equal(opens(w), 0);
  for (const table of ['data_room_grant_folders', 'raise_prospects', 'data_room_grants']) { const f = await pack(); grant(f, 5); nda(f, 5); scopeTo(f, 5, 1); f.db.exec(`ALTER TABLE ${table} RENAME TO gone`); assert.equal((await call(f, 1, PATH + 'grant-5')).status, 503, table + ' unreadable is said, never shown as less access'); }
});
