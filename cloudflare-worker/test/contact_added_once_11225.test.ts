/**
 * #11225 — adding or inviting someone who is already a contact uses their contact, and never makes a second one.
 *
 *   1. Added twice: the same contact, one row, the same list total and counts; blanks are filled, nothing is replaced.
 *   2. Invited when already a contact: that contact moves from new to invited and holds the invitation in its log.
 *   3. A contact further along than invited is never moved back.
 *   4. The same person as another kind of contact, or on another venture, is another contact.
 *   5. Two requests at the same moment make one.
 *
 * The real router over the canonical tables, with the email provider answered here. Every person is made up.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import contacts from '../src/routes/contacts.ts';
import { tableFromBaseline } from './_baseline.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';

const SECRET = 'fixture-only-11225-01234567890123456789';
const baseline = readFileSync('cloudflare-worker/sql/schema_baseline.sql', 'utf8');
const migration = (f: string) => readFileSync(`cloudflare-worker/sql/migrations/${f}`, 'utf8');

function fixture() {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  for (const table of ['entities', 'users', 'founders', 'super_admins', 'user_sessions', 'user_company_links', 'projects', 'raise_prospects',
    'activity_logs', 'project_members', 'mi_pro_subscriptions', 'landing_pages']) db.exec(tableFromBaseline(baseline, table));
  db.exec(migration('277_user_recovery_state.sql'));
  db.exec(migration('127_contacts.sql'));
  db.exec(migration('128_contact_promotion.sql').split('\n').filter((l) => !/^\s*--/.test(l)).join('\n'));
  db.exec(migration('166_contact_attribution.sql'));
  db.exec(migration('386_contact_strength_organization.sql'));
  db.exec(`INSERT INTO founders(id,name,email) VALUES (1,'Owner','owner@example.test');
    INSERT INTO users(id,name,email,role,founder_id,is_active) VALUES (1,'Owner','owner@example.test','founder',1,1);
    INSERT INTO projects(id,uid,name,founder_id) VALUES (1,'energy','Energy',1),(2,'second','Second',1);`);
  const env: any = { DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'production', APP_URL: 'https://app.example.test',
    GMAIL_CLIENT_ID: 'id', GMAIL_CLIENT_SECRET: 'secret', GMAIL_REFRESH_TOKEN: 'refresh' };
  const app = new Hono<any>();
  app.route('/api/contacts', contacts);
  app.onError((e, c) => c.json({ error: e.message }, (AUTH_ERROR_STATUSES[e.message] || 500) as any));
  const call = async (method: string, path: string, body?: unknown) => {
    const token = await new SignJWT({ user_id: 1 }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
    const res = await app.request('/api/contacts' + path, { method, body: body === undefined ? undefined : JSON.stringify(body),
      headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) } }, env);
    return { status: res.status, body: await res.json() as any };
  };
  const add = (over: object = {}) => call('POST', '', { project_id: 1, email: 'nora@example.test', audience: 'customer', ...over });
  const invite = (over: object = {}) => call('POST', '/invite', { project_id: 1, email: 'nora@example.test', audience: 'customer', ...over });
  const rows = () => db.prepare('SELECT * FROM contacts ORDER BY id').all() as any[];
  const log = (id: number) => (db.prepare('SELECT direction, body FROM contact_replies WHERE contact_id = ? ORDER BY id').all(id) as any[]).map((r) => ({ ...r }));
  return { db, call, add, invite, rows, log };
}

/** The email provider, answered here: no message leaves the test. */
function mail(t: any) {
  const real = globalThis.fetch;
  let sent = 0;
  globalThis.fetch = (async (url: string) => {
    if (String(url).startsWith('https://oauth2.googleapis.com/')) return new Response(JSON.stringify({ access_token: 'token' }), { status: 200 });
    if (String(url).startsWith('https://gmail.googleapis.com/')) { sent += 1; return new Response('{}', { status: 200 }); }
    throw new Error('unexpected fetch ' + url);
  }) as any;
  t.after(() => { globalThis.fetch = real; });
  return () => sent;
}

test('someone added twice is one contact, and the totals do not move', async () => {
  const f = fixture();
  const first = await f.add();
  assert.deepEqual([first.status, first.body.existing], [201, undefined]);
  const before = (await f.call('GET', '')).body;
  const again = await f.add({ email: ' Nora@Example.test ' });
  assert.deepEqual([again.status, again.body.uid, again.body.existing], [200, first.body.uid, true]);
  assert.equal(f.rows().length, 1);
  const after = (await f.call('GET', '')).body;
  assert.deepEqual([after.total, after.counts], [before.total, before.counts]);
  assert.equal(after.total, 1);
});

test('a second add fills what was blank and replaces nothing', async () => {
  const f = fixture();
  await f.add({ message: 'Met at the fair' });
  const named = await f.add({ name: 'Nora', message: 'Other words' });
  assert.deepEqual([named.body.name, named.body.message], ['Nora', 'Met at the fair']);
  f.db.exec("UPDATE contacts SET status = 'qualified', last_activity_at = '2026-01-01T00:00:00.000Z'");
  const again = await f.add({ name: 'Someone else', source: 'fair' });
  assert.deepEqual([again.body.name, again.body.status, again.body.source], ['Nora', 'qualified', 'manual']);
  assert.ok(again.body.last_activity_at > '2026-01-02', 'the contact shows as touched');
});

test('a contact stored with capitals in the address is still found', async () => {
  const f = fixture();
  const { body } = await f.add();
  f.db.exec("UPDATE contacts SET email = 'Nora@Example.test'");
  assert.equal((await f.add()).body.uid, body.uid);
  assert.equal(f.rows().length, 1);
});

test('inviting a contact moves it from new to invited and logs the invitation on it', async (t) => {
  const f = fixture(); const sent = mail(t);
  const { body } = await f.add();
  const invited = await f.invite({ message: 'Join us' });
  assert.deepEqual([invited.status, invited.body.uid, invited.body.status, invited.body.email_sent, invited.body.existing], [200, body.uid, 'invited', true, true]);
  assert.deepEqual([f.rows().length, f.rows()[0].status], [1, 'invited']);
  assert.deepEqual(f.log(f.rows()[0].id), [{ direction: 'outbound', body: 'Invitation email sent:\nJoin us' }]);
  // Pressed again: a second email is the founder's choice, a second contact is not.
  assert.equal((await f.invite()).body.uid, body.uid);
  assert.deepEqual([f.rows().length, f.log(f.rows()[0].id).length, sent()], [1, 2, 2]);
});

test('someone never seen before is created by the invitation, as invited', async (t) => {
  const f = fixture(); mail(t);
  const r = await f.invite({ name: 'Nora' });
  assert.deepEqual([r.status, r.body.status, r.body.name, r.body.source, r.body.existing], [201, 'invited', 'Nora', 'invite', undefined]);
});

test('an invitation never moves a contact back', async (t) => {
  const f = fixture(); mail(t);
  await f.add();
  for (const status of ['contacted', 'replied', 'qualified', 'active', 'passed']) {
    f.db.prepare('UPDATE contacts SET status = ?').run(status);
    assert.equal((await f.invite()).body.status, status);
  }
});

test('another kind of contact, or another venture, keeps its own row', async () => {
  const f = fixture();
  const one = (await f.add()).body.uid;
  const investor = await f.add({ audience: 'investor' });
  const elsewhere = await f.add({ project_id: 2 });
  assert.deepEqual([investor.status, elsewhere.status], [201, 201]);
  assert.equal(new Set([one, investor.body.uid, elsewhere.body.uid]).size, 3);
  assert.deepEqual([(await f.add()).body.uid, (await f.add({ audience: 'investor' })).body.uid], [one, investor.body.uid], 'each is found again as itself');
  assert.equal(f.rows().length, 3);
  assert.equal(f.rows()[1].routed_to, 'raise');
});

test('with duplicates from before, the newest is used, as every other read does', async () => {
  const f = fixture();
  await f.add();
  f.db.exec("INSERT INTO contacts(uid,project_id,audience,email) VALUES ('later',1,'customer','nora@example.test')");
  assert.equal((await f.add()).body.uid, 'later');
  assert.equal(f.rows().length, 2);
});

test('two requests at the same moment make one contact', async () => {
  const f = fixture();
  const [a, b] = await Promise.all([f.add(), f.add()]);
  assert.equal(a.body.uid, b.body.uid);
  assert.equal(f.rows().length, 1);
  assert.deepEqual([a.status, b.status].sort(), [200, 201]);
});
