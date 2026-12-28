/**
 * D10823 (#10823): the pipeline card's last sent step and the sheet's sequence
 * line, on real migrated SQLite. A reply names the step the sequence stopped
 * at; a failed send is not a sent step; another venture's rows never appear.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/grow_prospect_sequence_10823.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import router from '../src/routes/grow_prospects.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { loadSchema } from './_schema_once.mjs';

const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const ALICE = 'a'.repeat(32), BOB = 'b'.repeat(32), FOREIGN = 'f'.repeat(32), E1 = '1'.repeat(32), E2 = '2'.repeat(32), E3 = '3'.repeat(32);
const app = new Hono<any>();
app.route('/api/grow/prospects', router);

const db = new DatabaseSync(':memory:');
db.exec('PRAGMA foreign_keys = ON;');
loadSchema(db);
db.exec(`INSERT INTO founders (id, name, email) VALUES (10, 'Founder A', 'fa@example.test'), (20, 'Founder B', 'fb@example.test');
  INSERT INTO users (id, email, name, role, founder_id) VALUES (1, 'founder@example.test', 'Fay Founder', 'founder', 10), (6, 'other@example.test', 'Oli Other', 'founder', 20);
  INSERT INTO projects (id, name, founder_id) VALUES (7, 'Kestrel Labs', 10), (8, 'Heron Works', 20);
  INSERT INTO contacts (id, uid, project_id, audience, name, email, status) VALUES
    (11, '${ALICE}', 7, 'customer', 'Alice Prospect', 'alice@example.test', 'contacted'),
    (12, '${BOB}', 7, 'customer', 'Bob Prospect', 'bob@example.test', 'new'),
    (13, '${FOREIGN}', 8, 'customer', 'Foreign Prospect', 'foreign@example.test', 'contacted');
  INSERT INTO outreach_sequences (id, uid, project_id, name, state, created_by) VALUES (1, '${'4'.repeat(32)}', 7, 'Ops leads outreach', 'active', 1), (2, '${'5'.repeat(32)}', 8, 'Foreign outreach', 'active', 6);
  INSERT INTO outreach_steps (sequence_id, position, channel, wait_days, subject, body) VALUES (1, 1, 'email', 0, 'One', 'First'), (1, 2, 'email', 3, 'Two', 'Second'), (2, 1, 'email', 0, 'One', 'First');
  INSERT INTO outreach_enrolments (uid, sequence_id, contact_id, current_step, state, recipient_tz, enrolled_by, created_at) VALUES
    ('${E1}', 1, 11, 2, 'active', 'UTC', 1, '2026-12-01 09:00:00'), ('${E3}', 2, 13, 2, 'active', 'UTC', 6, '2026-12-01 09:00:00');
  INSERT INTO mail_accounts (id, uid, user_id, provider, address) VALUES (1, '${'6'.repeat(32)}', 1, 'gmail', 'founder@example.test');`);
const sent = (uid: string, person: string | null, at: string | null, error: string | null = null) => db.prepare(
  `INSERT INTO mail_sent (uid, user_id, account_id, recipient, recipient_hash, subject, sent_at, error, person_ref) VALUES (?, 1, 1, 'alice@example.test', 'hash', 'One', ?, ?, ?)`).run(uid, at, error, person);
sent('s1', `sequence:${E1}:1`, '2026-12-07T10:00:00.000Z');
sent('s2', `sequence:${E1}:2`, null, 'The mailbox refused it.');
sent('s3', `sequence:${E3}:1`, '2026-12-08T10:00:00.000Z');
sent('s4', `sequence:${E2}:1`, '2026-12-08T11:00:00.000Z');
sent('s5', null, '2026-12-08T12:00:00.000Z');

const env = { JWT_SECRET, ENVIRONMENT: 'development', DB: d1Over(db) } as any;
async function get(path: string, over = env) {
  const token = await new SignJWT({ user_id: 1, role: 'founder' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const res = await app.fetch(new Request(`http://t/api/grow/prospects${path}`, { headers: { Authorization: `Bearer ${token}` } }), over, { waitUntil() {}, passThroughOnException() {} } as any);
  return { status: res.status, body: await res.json() as any };
}

test('a pipeline card carries the last sent step and its time, and nothing of the message', async () => {
  const r = await get('?project=7');
  assert.equal(r.status, 200);
  const cards = r.body.columns.flatMap((c: any) => c.cards);
  assert.deepEqual(Object.fromEntries(cards.map((c: any) => [c.name, c.step_sent])), { 'Alice Prospect': { step: 1, at: '2026-12-07T10:00:00.000Z' }, 'Bob Prospect': null });
  assert.doesNotMatch(JSON.stringify(r.body), /@example\.test|mailbox refused|Foreign/);
});

test('the sheet names the step a reply stopped the sequence at, and the sent steps', async () => {
  const before = await get(`/${ALICE}?project=7`);
  assert.deepEqual(before.body.steps_sent, [{ step: 1, at: '2026-12-07T10:00:00.000Z' }]);
  assert.equal(before.body.sequences.length, 1);
  assert.equal(before.body.sequences[0].step, 2);
  assert.notEqual(before.body.sequences[0].state, 'stopped_replied');
  db.prepare("INSERT INTO contact_replies (contact_id, direction, body, created_at) VALUES (11, 'inbound', 'Happy to see a demo.', '2026-12-09 10:00:00')").run();
  const after = await get(`/${ALICE}?project=7`);
  assert.deepEqual(after.body.sequences.map((s: any) => [s.name, s.state, s.step]), [['Ops leads outreach', 'stopped_replied', 2]]);
});

test('a step another venture’s sequence sent to the same contact row is not this venture’s', async () => {
  const odd = '9'.repeat(32);
  db.prepare(`INSERT INTO outreach_enrolments (uid, sequence_id, contact_id, current_step, state, recipient_tz, enrolled_by) VALUES (?, 2, 12, 2, 'active', 'UTC', 6)`).run(odd);
  sent('s6', `sequence:${odd}:1`, '2026-12-08T10:00:00.000Z');
  const r = await get(`/${BOB}?project=7`);
  assert.deepEqual([r.body.sequences, r.body.steps_sent], [[], []]);
  db.prepare('DELETE FROM outreach_enrolments WHERE uid = ?').run(odd);
});

test('no enrolment is an empty list; a sequence read that fails is null and the sheet still opens', async () => {
  const bob = await get(`/${BOB}?project=7`);
  assert.deepEqual([bob.body.sequences, bob.body.steps_sent], [[], []]);
  const broken = { ...env, DB: { ...env.DB, prepare: (sql: string) => { if (/venture_outreach_settings/.test(sql)) throw new Error('down'); return env.DB.prepare(sql); }, batch: (s: any) => env.DB.batch(s) } };
  const r = await get(`/${ALICE}?project=7`, broken);
  assert.equal(r.status, 200); assert.equal(r.body.sequences, null); assert.equal(r.body.name, 'Alice Prospect');
});

test('the sent-step read walks the person index, not the whole sent log', () => {
  const plan = (db.prepare(`EXPLAIN QUERY PLAN SELECT s.sent_at FROM outreach_enrolments e JOIN mail_sent s ON s.person_ref>='sequence:'||e.uid||':' AND s.person_ref<'sequence:'||e.uid||';' WHERE e.contact_id IN (11)`).all() as any[]).map((r) => r.detail).join('\n');
  assert.match(plan, /SEARCH s USING INDEX idx_mail_sent_person/);
});
