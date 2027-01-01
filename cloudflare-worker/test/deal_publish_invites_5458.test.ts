/**
 * D5458 part 9 (#5458) — the owner's decision of 2026-12-28, "Publishing invites them": publishing a release to an invited
 * audience invites the people it names, and a later release takes back the unanswered invitation of somebody it leaves out.
 *
 * Every release here goes through the mounted admin routes, and every read through the investor's own. No test writes the
 * invitation it is about: that is how the gap was missed before. Synthetic people only.
 *
 *   I1  a named investor opens the release, with no other step; nobody else does, and nobody is told
 *   I2  the next release: added, kept, answered, committed, and left out
 *   I3  an invitation an admin made by hand is never taken back, and never doubled
 *   I4  a release that names nobody changes no invitation
 *   I5  a refused or failed publish invites nobody; the same key again changes nothing
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/deal_publish_invites_5458.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import adminDealPreparations from '../src/routes/admin_deal_preparations.ts';
import deals from '../src/routes/deals.ts';
import { canonicalJson } from '../src/services/dealPackageManifest.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';

const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const AUTHOR = 1, REVIEWER = 6, SUPER = 7, IVY = 20, IAN = 21, UNA = 22, COM = 23;
const BASE = {
  title: 'Harbor Ledger Seed', summary: 'Ledger tooling for harbours.', description: 'A seed round for Harbor Ledger.', sector: 'fintech',
  instrument: 'SAFE', currency: 'USD', target_raise: 1000000, minimum_check: 25000,
};

function freshDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  db.exec(`
    INSERT INTO users (id, role, name, email, is_active, founder_id) VALUES
      (1, 'admin', 'Ada Author', 'ada@example.test', 1, NULL), (6, 'admin', 'Bea Reviewer', 'bea@example.test', 1, NULL),
      (7, 'admin', 'Cy Super', 'cy@example.test', 1, NULL),
      (20, 'investor', 'Ivy Investor', 'ivy@example.test', 1, NULL), (21, 'investor', 'Ian Investor', 'ian@example.test', 1, NULL),
      (22, 'investor', 'Una Outsider', 'una@example.test', 1, NULL), (23, 'investor', 'Cam Committed', 'cam@example.test', 1, NULL),
      (30, 'founder', 'Fay Founder', 'fay@example.test', 1, 300);
    INSERT INTO super_admins (user_id) VALUES (7);
    INSERT INTO founders (id, name, email) VALUES (300, 'Fay Founder', 'fay@example.test');
    INSERT INTO company_profiles (id, uid, company_name) VALUES (70, 'co-70', 'Harbor Ledger Inc');
    INSERT INTO projects (id, name, company_id, sector, founder_id) VALUES (10, 'Harbor Ledger', 70, 'fintech', 300);
  `);
  return db;
}

const app = (() => {
  const a = new Hono<any>();
  a.route('/api/admin/deals', adminDealPreparations as any);
  a.route('/api/deals', deals as any);
  a.onError((err: any, c) => c.json({ detail: err.message }, (AUTH_ERROR_STATUSES[err?.message ?? ''] ?? 500) as any));
  return a;
})();
type World = { db: DatabaseSync; d1: any };
const world = (): World => { const db = freshDb(); return { db, d1: d1Over(db) }; };
async function call(w: World, who: number, path: string, body?: unknown) {
  const token = await new SignJWT({ user_id: who }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const res = await app.request(path, { method: body === undefined ? 'GET' : 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) },
    { DB: w.d1, JWT_SECRET, ENVIRONMENT: 'development' });
  const text = await res.text();
  let parsed: any = null;
  try { parsed = JSON.parse(text); } catch { /* the text is in the message */ }
  return { status: res.status, body: parsed, text };
}
let seq = 0;
const key = (tag: string) => `${tag}-${String(++seq).padStart(6, '0')}`;
const row = (w: World, sql: string, ...args: any[]) => w.db.prepare(sql).get(...args) as any;
const working = (w: World, uid: string) => String(row(w, 'SELECT r.uid AS u FROM deal_preparations p JOIN deal_preparation_revisions r ON r.id = p.working_revision_id WHERE p.uid = ?', uid).u);
/** Who is invited, and what they answered. */
const invited = (w: World, dealId: number) => Object.fromEntries((w.db.prepare('SELECT investor_user_id AS id, status FROM deal_invitations WHERE deal_id = ? ORDER BY investor_user_id').all(dealId) as any[]).map((r) => [r.id, r.status]));

/** The next revision with this audience, submitted and approved through the routes. The package itself is written as a stored revision. */
async function approved(w: World, audience: Record<string, unknown>, uid?: string): Promise<string> {
  if (!uid) {
    const c = await call(w, AUTHOR, '/api/admin/deals', { company_id: 70, project_id: 10, content: { title: BASE.title }, new_round: false, operation_key: key('create') });
    assert.equal(c.status, 201, c.text);
    uid = String(c.body.preparation_uid);
  }
  const p = row(w, 'SELECT id, company_id, project_id FROM deal_preparations WHERE uid = ?', uid), no = Number(row(w, 'SELECT MAX(revision_no) AS n FROM deal_preparation_revisions WHERE preparation_id = ?', p.id).n) + 1;
  const json = canonicalJson({ ...BASE, audience_manifest: audience, package_items: [] }), rev = `rev-${uid.slice(0, 8)}-${no}`;
  w.db.prepare(`INSERT INTO deal_preparation_revisions (uid, preparation_id, revision_no, company_id, project_id, content_json, content_sha256, created_by_user_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(rev, p.id, no, p.company_id, p.project_id, json, createHash('sha256').update(json).digest('hex'), AUTHOR);
  w.db.prepare('UPDATE deal_preparations SET working_revision_id = (SELECT id FROM deal_preparation_revisions WHERE uid = ?), lock_version = lock_version + 1 WHERE id = ?').run(rev, p.id);
  const s = await call(w, AUTHOR, `/api/admin/deals/${uid}/submit`, { expected_revision: Number(row(w, 'SELECT lock_version AS n FROM deal_preparations WHERE uid = ?', uid).n), operation_key: key('submit') });
  assert.equal(s.status, 200, s.text);
  const a = await call(w, REVIEWER, `/api/admin/deals/${uid}/review`, { decision: 'approve', revision_uid: working(w, uid), operation_key: key('approve') });
  assert.equal(a.status, 200, a.text);
  return uid;
}
const publish = (w: World, uid: string, operation_key = key('publish')) => call(w, SUPER, `/api/admin/deals/${uid}/publish`, { revision_uid: working(w, uid), operation_key });
async function release(w: World, audience: Record<string, unknown>, uid?: string): Promise<{ uid: string; dealId: number }> {
  const it = await approved(w, audience, uid), out = await publish(w, it);
  assert.equal(out.status, 201, out.text);
  return { uid: it, dealId: Number(row(w, 'SELECT deal_id AS n FROM deal_preparations WHERE uid = ?', it).n) };
}
const opens = async (w: World, who: number, dealId: number) => (await call(w, who, `/api/deals/${dealId}`)).status;

test('I1 · a named investor opens the release with no other step; nobody else does, and nobody is told', async () => {
  for (const audience of ['invited', 'invited_nda']) {
    const w = world(), { dealId } = await release(w, { audience, recipients: [IVY, IAN] });
    assert.deepEqual([await opens(w, IVY, dealId), await opens(w, IAN, dealId), await opens(w, UNA, dealId)], [200, 200, 403], audience);
    assert.deepEqual((await call(w, IVY, '/api/deals')).body.map((d: any) => d.id), [dealId], audience);
    assert.deepEqual((await call(w, UNA, '/api/deals')).body.map((d: any) => d.id), [], audience);
    // Who invited them, and that they asked for no email, as for one an admin makes by hand.
    assert.deepEqual({ ...row(w, 'SELECT invited_by_user_id, message, email_opt_in, status, responded_at, company_id FROM deal_invitations WHERE investor_user_id = ?', IVY) },
      { invited_by_user_id: SUPER, message: null, email_opt_in: 0, status: 'invited', responded_at: null, company_id: null });
    assert.equal(Number(row(w, "SELECT COUNT(*) AS n FROM notifications WHERE user_id IN (20, 21)").n), 0, 'publishing sends nothing');
    // They can answer it.
    assert.equal((await call(w, IVY, `/api/deals/${dealId}/invitations/respond`, { response: 'interested' })).status, 200);
    w.db.close();
  }
});

test('I2 · the next release adds, keeps, and takes back only an unanswered invitation', async () => {
  const w = world(), first = await release(w, { audience: 'invited', recipients: [IVY, IAN, COM] });
  const { uid, dealId } = first;
  // Named twice, somebody keeps the very invitation they had.
  const mine = () => ({ ...row(w, 'SELECT * FROM deal_invitations WHERE deal_id = ? AND investor_user_id = ?', dealId, IAN) }), had = mine();
  await release(w, { audience: 'invited', recipients: [IAN, IVY, COM] }, uid);
  assert.deepEqual(mine(), had);
  // Ian is left out without an answer. Ivy answered, and Cam has committed.
  assert.equal((await call(w, IVY, `/api/deals/${dealId}/invitations/respond`, { response: 'passed' })).status, 200);
  w.db.prepare("INSERT INTO commitments (deal_id, investor_user_id, amount, status) VALUES (?, ?, 50000, 'confirmed')").run(dealId, COM);
  const again = await release(w, { audience: 'invited', recipients: [UNA] }, uid);
  assert.equal(again.dealId, dealId, 'the same deal');
  assert.deepEqual(invited(w, dealId), { [IVY]: 'passed', [UNA]: 'invited', [COM]: 'invited' });
  assert.deepEqual([await opens(w, IAN, dealId), await opens(w, UNA, dealId), await opens(w, COM, dealId)], [403, 200, 200]);
  // Named again, Ian is invited again, and an answer that somebody gave is not asked for twice.
  await release(w, { audience: 'invited_nda', recipients: [IAN, IVY] }, uid);
  assert.deepEqual(invited(w, dealId), { [IVY]: 'passed', [IAN]: 'invited', [COM]: 'invited' });
  // What the release before the last one gave is taken back as well.
  await release(w, { audience: 'invited', recipients: [IVY] }, uid);
  assert.deepEqual(invited(w, dealId), { [IVY]: 'passed', [COM]: 'invited' });
  w.db.close();
});

test('I3 · an invitation an admin made by hand is never taken back, and never doubled', async () => {
  const w = world(), { uid, dealId } = await release(w, { audience: 'invited', recipients: [IVY] });
  const hand = await call(w, REVIEWER, `/api/deals/${dealId}/invitations`, { investor_user_ids: [UNA, IVY], message: 'Have a look.' });
  assert.deepEqual([hand.status, hand.body.invited], [200, 1], 'Ivy has one already');
  const before = { ...row(w, 'SELECT * FROM deal_invitations WHERE investor_user_id = ?', UNA) };
  await release(w, { audience: 'invited', recipients: [UNA, IAN] }, uid);
  assert.deepEqual({ ...row(w, 'SELECT * FROM deal_invitations WHERE investor_user_id = ?', UNA) }, before, 'the release that names her changes nothing in it');
  await release(w, { audience: 'invited', recipients: [IAN] }, uid);
  assert.deepEqual(invited(w, dealId), { [UNA]: 'invited', [IAN]: 'invited' });
  // The same Super Admin who publishes may also invite somebody by hand, at another time.
  assert.equal((await call(w, SUPER, `/api/deals/${dealId}/invitations`, { investor_user_ids: [COM] })).body.invited, 1);
  w.db.prepare("UPDATE deal_invitations SET created_at = datetime(created_at, '-1 hour') WHERE investor_user_id = ?").run(COM);
  await release(w, { audience: 'invited', recipients: [IVY] }, uid);
  assert.deepEqual(invited(w, dealId), { [IVY]: 'invited', [UNA]: 'invited', [COM]: 'invited' });
  w.db.close();
});

test('I4 · another deal and a release that names nobody change no invitation', async () => {
  const w = world(), { uid, dealId } = await release(w, { audience: 'invited', recipients: [IVY, IAN] });
  // The same person on another deal, by the same Super Admin at the same moment.
  const at = row(w, 'SELECT published_at AS t FROM deal_preparation_releases').t;
  w.db.exec("INSERT INTO deals (id, project_id, status) VALUES (900, 10, 'active')");
  w.db.prepare("INSERT INTO deal_invitations (deal_id, investor_user_id, invited_by_user_id, status, created_at) VALUES (900, ?, ?, 'invited', ?)").run(IAN, SUPER, at);
  await release(w, { audience: 'invited', recipients: [IVY] }, uid);
  assert.deepEqual([invited(w, dealId), invited(w, 900)], [{ [IVY]: 'invited' }, { [IAN]: 'invited' }]);
  // No policy allows a release to the marketplace yet, so one is refused. The people of the last release keep their invitation.
  const teaser = await approved(w, { audience: 'marketplace_teaser', recipients: [] }, uid), out = await publish(w, teaser);
  assert.deepEqual([out.status, out.body.error], [409, 'release_not_ready'], out.text);
  assert.deepEqual(invited(w, dealId), { [IVY]: 'invited' });
  w.db.close();
});

test('I5 · a refused or failed publish invites nobody, and the same key again changes nothing', async () => {
  const w = world(), uid = await approved(w, { audience: 'invited', recipients: [IVY] });
  const count = () => Number(row(w, 'SELECT COUNT(*) AS n FROM deal_invitations').n);
  const refused = await call(w, REVIEWER, `/api/admin/deals/${uid}/publish`, { revision_uid: working(w, uid), operation_key: key('publish') });
  assert.deepEqual([refused.status, count()], [403, 0]);
  // An account that ends between the checks and the write: the batch runs and finds no operation row.
  const real = w.d1.batch.bind(w.d1);
  w.d1.batch = async (stmts: any[]) => { w.db.exec('UPDATE users SET is_active = 0 WHERE id = 20'); try { return await real(stmts); } finally { w.db.exec('UPDATE users SET is_active = 1 WHERE id = 20'); } };
  const raced = await publish(w, uid);
  assert.deepEqual([raced.status, raced.body.error, count()], [409, 'release_not_ready', 0], raced.text);
  w.d1.batch = real;
  // An invitation that cannot be written undoes the whole release.
  w.db.exec("CREATE TRIGGER no_invites BEFORE INSERT ON deal_invitations BEGIN SELECT RAISE(ABORT, 'no'); END");
  const failed = await publish(w, uid);
  assert.deepEqual([failed.status, failed.body.error, row(w, 'SELECT publication_state AS s FROM deal_preparations').s, row(w, 'SELECT COUNT(*) AS n FROM deals').n], [503, 'action_not_committed', 'unreleased', 0], failed.text);
  w.db.exec('DROP TRIGGER no_invites');
  const k = key('publish'), done = await publish(w, uid, k);
  assert.deepEqual([done.status, count()], [201, 1], done.text);
  w.db.exec('DELETE FROM deal_invitations');
  const replay = await publish(w, uid, k);
  assert.deepEqual([replay.status, replay.body.release_uid, count()], [200, done.body.release_uid, 0], 'a replay reports the first answer and writes nothing');
  w.db.close();
});
