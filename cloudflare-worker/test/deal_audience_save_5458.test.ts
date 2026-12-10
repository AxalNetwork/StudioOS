/**
 * D5458-p4 (#5458, ADP-04) — the editor saves a revision's audience (`audience_manifest`) through the same versioned
 * PATCH as every other field, and the reviewed release consumes it. Until now the save refused the key
 * (`not_editable_here`) and the release tests inserted the manifest directly. Everything goes through the router
 * over the migrated schema. Synthetic data only.
 *
 *   S1  an admin saves an invited audience with the expected revision; it reads back; submit, a second admin's
 *       approval and a Super Admin's publish then release exactly those recipients
 *   S2  a malformed audience is refused field by field with D5457's parser code and saves nothing
 *   S3  two admins edit one revision: the stale audience save conflicts, names the field and changes nothing
 *   S4  the gates hold: a partner, a frozen admin and a revision in review cannot save an audience
 *   S5  changing the audience after approval needs a reopen and its own approval; the old approval publishes nothing
 *   S6  the author who saved the audience cannot approve it; an inactive recipient blocks publication
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/deal_audience_save_5458.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import adminDealPreparations from '../src/routes/admin_deal_preparations.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';

const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const AUTHOR = 1, REVIEWER = 6, SUPER = 7, PARTNER = 2;
const IVY = 20, IAN = 21, UNA = 22;
const ROLE: Record<number, string> = { 1: 'admin', 6: 'admin', 7: 'admin', 2: 'partner', 20: 'investor', 21: 'investor', 22: 'investor', 30: 'founder' };
const CO = 70, PROJ = 10;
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
      (7, 'admin', 'Cy Super', 'cy@example.test', 1, NULL), (2, 'partner', 'Pia Partner', 'pia@example.test', 1, NULL),
      (20, 'investor', 'Ivy Investor', 'ivy@example.test', 1, NULL), (21, 'investor', 'Ian Investor', 'ian@example.test', 1, NULL),
      (22, 'investor', 'Una Outsider', 'una@example.test', 1, NULL), (30, 'founder', 'Fay Founder', 'fay@example.test', 1, 300);
    INSERT INTO super_admins (user_id) VALUES (7);
    INSERT INTO founders (id, name, email) VALUES (300, 'Fay Founder', 'fay@example.test');
    INSERT INTO company_profiles (id, uid, company_name) VALUES (70, 'co-70', 'Harbor Ledger Inc');
    INSERT INTO projects (id, name, company_id, sector, founder_id) VALUES (10, 'Harbor Ledger', 70, 'fintech', 300);
    INSERT INTO pairwise_ndas (party_a_user_id, party_b_user_id, status) VALUES (30, 20, 'active');
  `);
  return db;
}

const app = (() => {
  const a = new Hono();
  a.route('/api/admin/deals', adminDealPreparations as any);
  a.onError((err: any, c) => {
    const st = AUTH_ERROR_STATUSES[err?.message ?? ''];
    return st ? c.json({ detail: err.message }, st) : c.json({ detail: 'Internal server error', m: String(err?.message) }, 500);
  });
  return a;
})();

async function call(db: DatabaseSync, who: number, path: string, init: { method?: string; body?: unknown } = {}) {
  const tok = await new SignJWT({ user_id: who, role: ROLE[who] }).setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const res = await app.fetch(new Request(`http://x/api/admin/deals${path}`, {
    method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
    headers: { 'content-type': 'application/json', Authorization: `Bearer ${tok}` },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  }), { JWT_SECRET, ENVIRONMENT: 'development', DB: d1Over(db) } as any);
  const text = await res.text();
  let body: any = null;
  try { body = JSON.parse(text); } catch { /* asserted on text */ }
  return { status: res.status, body, text };
}

let seq = 0;
const key = (tag = 'op') => `${tag}-${String(++seq).padStart(6, '0')}`;
const row = (db: DatabaseSync, sql: string, ...args: any[]) => db.prepare(sql).get(...args) as any;
const lock = (db: DatabaseSync, uid: string) => Number(row(db, 'SELECT lock_version AS n FROM deal_preparations WHERE uid = ?', uid).n);
const working = (db: DatabaseSync, uid: string) => String(row(db, 'SELECT r.uid AS u FROM deal_preparations p JOIN deal_preparation_revisions r ON r.id = p.working_revision_id WHERE p.uid = ?', uid).u);
const revisions = (db: DatabaseSync) => Number(row(db, 'SELECT COUNT(*) AS n FROM deal_preparation_revisions').n);
const releases = (db: DatabaseSync) => Number(row(db, 'SELECT COUNT(*) AS n FROM deal_preparation_releases').n);

/** A private draft with complete terms and no audience yet, created and saved by `who` through the router. */
async function draft(db: DatabaseSync, who = AUTHOR) {
  const post = await call(db, who, '', { body: { company_id: CO, project_id: PROJ, operation_key: key('c'), content: BASE } });
  assert.equal(post.status, 201, post.text);
  return post.body.preparation_uid as string;
}
const saveAudience = (db: DatabaseSync, who: number, uid: string, audience: unknown, expected = lock(db, uid)) =>
  call(db, who, `/${uid}`, { method: 'PATCH', body: { expected_revision: expected, operation_key: key('a'), changes: { audience_manifest: audience } } });
const submit = (db: DatabaseSync, uid: string, who = AUTHOR) => call(db, who, `/${uid}/submit`, { body: { expected_revision: lock(db, uid), operation_key: key('s') } });
const approve = (db: DatabaseSync, uid: string, who = REVIEWER, revision_uid = working(db, uid)) =>
  call(db, who, `/${uid}/review`, { body: { decision: 'approve', revision_uid, operation_key: key('r') } });
const publish = (db: DatabaseSync, uid: string, revision_uid = working(db, uid)) => call(db, SUPER, `/${uid}/publish`, { body: { revision_uid, operation_key: key('p') } });

test('S1 · a saved invited audience reads back, then submit, approval and publish release exactly those recipients', async () => {
  const db = freshDb();
  try {
    const uid = await draft(db);
    const before = await submit(db, uid);
    assert.deepEqual([before.status, before.body.error], [422, 'audience_required'], 'no audience, no submission');
    const saved = await saveAudience(db, AUTHOR, uid, { audience: 'invited_nda', recipients: [IAN, IVY] });
    assert.equal(saved.status, 200, saved.text);
    const detail = await call(db, AUTHOR, `/${uid}`);
    // Owner, 2026-12-10: recipient order does not count, so the saved list is in ascending id order (D5458-p4).
    assert.deepEqual(detail.body.preparation.content.audience_manifest, { audience: 'invited_nda', recipients: [IVY, IAN] });
    assert.equal((await submit(db, uid)).status, 200);
    assert.equal((await approve(db, uid)).status, 200);
    const pub = await publish(db, uid);
    assert.equal(pub.status, 201, pub.text);
    const release = row(db, 'SELECT r.content_json AS c FROM deal_preparation_releases x JOIN deal_preparation_revisions r ON r.id = x.revision_id');
    assert.deepEqual(JSON.parse(release.c).audience_manifest, { audience: 'invited_nda', recipients: [IVY, IAN] }, 'the release is the saved audience');
  } finally { db.close(); }
});

test('S2 · a malformed audience is refused field by field with the parser code, and nothing is saved', async () => {
  const db = freshDb();
  try {
    const uid = await draft(db);
    const n = revisions(db); const v = lock(db, uid);
    const bad: [unknown, string][] = [
      ['invited', 'audience_not_object'], [[IVY], 'audience_not_object'],
      [{ audience: 'invited', investors: [IVY] }, 'audience_unknown_field'],
      [{ audience: 'everyone', recipients: [IVY] }, 'audience_unknown'],
      [{ audience: 'marketplace_teaser', recipients: [IVY] }, 'recipients_on_teaser'],
      [{ audience: 'invited', recipients: Array.from({ length: 26 }, (_, i) => 100 + i) }, 'recipients_over_bound'],
      [{ audience: 'invited', recipients: [IVY, IVY] }, 'recipient_duplicate'],
      [{ audience: 'invited', recipients: ['20'] }, 'recipients_invalid'], [{ audience: 'invited', recipients: [0] }, 'recipients_invalid'],
      [{ audience: 'invited', recipients: 20 }, 'recipients_invalid'],
    ];
    for (const [audience, code] of bad) {
      const out = await saveAudience(db, AUTHOR, uid, audience);
      assert.deepEqual([out.status, out.body?.error, out.body?.fields?.audience_manifest], [422, 'invalid_fields', code], JSON.stringify(audience));
    }
    assert.deepEqual([revisions(db), lock(db, uid)], [n, v], 'no refused audience wrote a revision');
    // The bounds themselves save: 25 recipients, and a teaser naming no one.
    const max = await saveAudience(db, AUTHOR, uid, { audience: 'invited', recipients: Array.from({ length: 25 }, (_, i) => 100 + i) });
    assert.equal(max.status, 200, max.text);
    const teaser = await saveAudience(db, AUTHOR, uid, { audience: 'marketplace_teaser' });
    assert.equal(teaser.status, 200, teaser.text);
    assert.deepEqual((await call(db, AUTHOR, `/${uid}`)).body.preparation.content.audience_manifest, { audience: 'marketplace_teaser', recipients: [] });
    const clear = await saveAudience(db, AUTHOR, uid, null);
    assert.equal(clear.status, 200, clear.text);
    assert.equal((await call(db, AUTHOR, `/${uid}`)).body.preparation.content.audience_manifest, null, 'null clears the audience');
    assert.deepEqual([(await submit(db, uid)).body.error], ['audience_required'], 'a cleared audience cannot be submitted');
  } finally { db.close(); }
});

test('S3 · two admins edit one revision: the stale audience save conflicts, names the field and changes nothing', async () => {
  const db = freshDb();
  try {
    const uid = await draft(db);
    const start = lock(db, uid);
    const first = await saveAudience(db, AUTHOR, uid, { audience: 'invited', recipients: [IVY] }, start);
    assert.equal(first.status, 200, first.text);
    const stale = await saveAudience(db, REVIEWER, uid, { audience: 'invited', recipients: [UNA] }, start);
    assert.deepEqual([stale.status, stale.body.error], [409, 'revision_conflict'], stale.text);
    assert.deepEqual(stale.body.fields.map((f: any) => f.key), ['audience_manifest']);
    assert.deepEqual((await call(db, AUTHOR, `/${uid}`)).body.preparation.content.audience_manifest, { audience: 'invited', recipients: [IVY] });
  } finally { db.close(); }
});

test('S4 · a partner, a frozen admin and a revision in review cannot save an audience', async () => {
  const db = freshDb();
  try {
    const uid = await draft(db);
    await saveAudience(db, AUTHOR, uid, { audience: 'invited', recipients: [IVY] });
    const n = revisions(db);
    const partner = await saveAudience(db, PARTNER, uid, { audience: 'invited', recipients: [UNA] });
    assert.equal(partner.status, 403, partner.text);
    db.exec(`INSERT INTO admin_notices (uid, user_id, kind, subject, body, respond_by, status) VALUES ('n-frozen', ${REVIEWER}, 'other', 'Synthetic', 'Synthetic', '2020-01-01 00:00:00', 'overdue')`);
    const frozen = await saveAudience(db, REVIEWER, uid, { audience: 'invited', recipients: [UNA] });
    assert.deepEqual([frozen.status, frozen.body?.detail], [423, 'admin_frozen'], frozen.text);
    assert.equal((await submit(db, uid)).status, 200);
    const inReview = await saveAudience(db, AUTHOR, uid, { audience: 'invited', recipients: [UNA] });
    assert.deepEqual([inReview.status, inReview.body.error], [409, 'preparation_not_editable'], inReview.text);
    assert.equal(revisions(db), n, 'no refused save wrote a revision');
  } finally { db.close(); }
});

test('S5 · an audience changed after approval needs a reopen and its own approval; the old approval publishes nothing', async () => {
  const db = freshDb();
  try {
    const uid = await draft(db);
    await saveAudience(db, AUTHOR, uid, { audience: 'invited', recipients: [IVY] });
    await submit(db, uid);
    const r1 = working(db, uid);
    assert.equal((await approve(db, uid)).status, 200);
    const reopen = await call(db, AUTHOR, `/${uid}/reopen`, { body: { revision_uid: r1, reason: 'Add Ian.', operation_key: key('o') } });
    assert.equal(reopen.status, 200, reopen.text);
    const widened = await saveAudience(db, AUTHOR, uid, { audience: 'invited', recipients: [IVY, IAN] });
    assert.equal(widened.status, 200, widened.text);
    const r2 = working(db, uid);
    assert.notEqual(r2, r1);
    const old = await publish(db, uid, r1);
    assert.equal(old.status, 409, old.text);
    const unapproved = await publish(db, uid, r2);
    assert.deepEqual([unapproved.status, unapproved.body.error], [409, 'no_approval'], unapproved.text);
    assert.equal(releases(db), 0, 'nothing was released');
    await submit(db, uid);
    assert.equal((await approve(db, uid)).status, 200);
    assert.equal((await publish(db, uid, r2)).status, 201);
  } finally { db.close(); }
});

test('S6 · the admin who saved the audience cannot approve it, and an inactive recipient blocks publication', async () => {
  const db = freshDb();
  try {
    const uid = await draft(db, REVIEWER);
    await saveAudience(db, AUTHOR, uid, { audience: 'invited', recipients: [IVY, IAN] });
    await submit(db, uid, REVIEWER);
    const self = await approve(db, uid, AUTHOR);
    assert.deepEqual([self.status, self.body.error], [403, 'self_approval'], 'the audience revision is the saver\'s own');
    assert.equal((await approve(db, uid, SUPER)).status, 200);
    db.exec(`UPDATE users SET is_active = 0 WHERE id = ${IAN}`);
    const blocked = await publish(db, uid);
    assert.deepEqual([blocked.status, blocked.body.error], [409, 'release_not_ready'], blocked.text);
    assert.equal(releases(db), 0);
  } finally { db.close(); }
});

test('S7 · the same recipients in another order are no change: no revision, a replay under the same key, and an approval that still publishes', async () => {
  const db = freshDb();
  try {
    const uid = await draft(db);
    assert.equal((await saveAudience(db, AUTHOR, uid, { audience: 'invited', recipients: [IAN, IVY] })).status, 200);
    const n = revisions(db); const v = lock(db, uid); const w = working(db, uid);
    const reordered = await saveAudience(db, AUTHOR, uid, { audience: 'invited', recipients: [IVY, IAN] });
    assert.equal(reordered.status, 200, reordered.text);
    assert.deepEqual([revisions(db), lock(db, uid), working(db, uid)], [n, v, w], 'a reorder writes no revision');
    // One operation key sent twice, the second time with the recipients reversed, is a replay, not a reuse.
    const op = key('a');
    const body = (recipients: number[]) => ({ expected_revision: lock(db, uid), operation_key: op, changes: { audience_manifest: { audience: 'invited', recipients: [...recipients, UNA] } } });
    const first = await call(db, AUTHOR, `/${uid}`, { method: 'PATCH', body: body([IVY, IAN]) });
    assert.equal(first.status, 200, first.text);
    const m = revisions(db);
    const again = await call(db, AUTHOR, `/${uid}`, { method: 'PATCH', body: { ...body([IAN, IVY]), expected_revision: v } });
    assert.equal(again.status, 200, again.text);
    assert.equal(revisions(db), m, 'the replay writes nothing');
    // After approval the state rule is unchanged (any save needs a reopen), and the approval still publishes.
    await submit(db, uid);
    const approved = working(db, uid);
    assert.equal((await approve(db, uid)).status, 200);
    const late = await saveAudience(db, AUTHOR, uid, { audience: 'invited', recipients: [UNA, IAN, IVY] });
    assert.deepEqual([late.status, late.body.error], [409, 'preparation_not_editable'], late.text);
    assert.equal(working(db, uid), approved, 'the approved revision is still the working one');
    const pub = await publish(db, uid, approved);
    assert.equal(pub.status, 201, pub.text);
    // The order is numeric, not textual: 100 sorts after 9.
    const other = await draft(db);
    assert.equal((await saveAudience(db, AUTHOR, other, { audience: 'invited', recipients: [100, 9] })).status, 200);
    assert.deepEqual((await call(db, AUTHOR, `/${other}`)).body.preparation.content.audience_manifest.recipients, [9, 100]);
  } finally { db.close(); }
});
