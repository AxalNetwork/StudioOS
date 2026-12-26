/**
 * D9830 part 2 (#9830): which draft a version belongs to. The backfill over ambiguous history, and the mounted routes on
 * the real migrated schema. Synthetic rows only; no model runs.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/mail_draft_family_9830.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import mail from '../src/routes/mail_drafts.ts';
import { FAMILY_MAX, LIST_MAX, insertDraft, parentAsk } from '../src/services/mail/drafts.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';

const DIR = 'cloudflare-worker/sql/migrations';
const FILE = readdirSync(DIR).find((f) => f.endsWith('_9830_mail_draft_family.sql'))!;
const id = (n: string) => n.padEnd(32, '0');
const PERSON = 'interviewee:11';

test('the backfill records a draft only where every link to its first version is whole', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE mail_drafts (id INTEGER PRIMARY KEY, uid TEXT NOT NULL UNIQUE, user_id INTEGER NOT NULL, person_ref TEXT NOT NULL, parent_uid TEXT)');
  const add = db.prepare('INSERT INTO mail_drafts (uid, user_id, person_ref, parent_uid) VALUES (?, ?, ?, ?)');
  const rows: Array<[string, number, string, string | null, string | null]> = [
    ['r', 1, 'p:1', null, 'r'], ['r2', 1, 'p:1', 'r', 'r'], ['r3', 1, 'p:1', 'r2', 'r'], ['r2b', 1, 'p:1', 'r', 'r'], // a chain and a branch
    ['alone', 1, 'p:1', null, 'alone'],
    ['orphan', 1, 'p:1', 'deleted', null], ['orphan2', 1, 'p:1', 'orphan', null], // a parent that is gone, and what followed it
    ['x', 1, 'p:1', 'y', null], ['y', 1, 'p:1', 'x', null], ['self', 1, 'p:1', 'self', null], // circles
    ['theirs', 2, 'p:1', 'r', null], ['theirs2', 2, 'p:1', 'theirs', null], // another member's parent
    ['moved', 1, 'p:2', 'r', null], // another person's parent
  ];
  // Children first: the answer must not depend on the order rows were stored in.
  for (const [uid, user, person, parent] of [...rows].reverse()) add.run(uid, user, person, parent);
  db.exec(readFileSync(`${DIR}/${FILE}`, 'utf8'));
  const got = new Map(db.prepare('SELECT uid, family_uid FROM mail_drafts').all().map((r: any) => [r.uid, r.family_uid]));
  for (const [uid, , , , family] of rows) assert.equal(got.get(uid), family, uid);
});

test('the forward fix gives versions an older Worker saved their family, changes no recorded one, and runs twice', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE mail_drafts (id INTEGER PRIMARY KEY, uid TEXT NOT NULL UNIQUE, user_id INTEGER NOT NULL, person_ref TEXT NOT NULL, parent_uid TEXT)');
  db.exec(readFileSync(`${DIR}/${FILE}`, 'utf8'));
  const rows: Array<[string, number, string, string | null, string | null, string | null]> = [
    ['r', 1, 'p:1', null, 'r', 'r'], ['r2', 1, 'p:1', 'r', null, 'r'], ['r3', 1, 'p:1', 'r2', null, 'r'], // revised while the release was stopped
    ['new', 1, 'p:1', null, null, 'new'],
    ['left', 1, 'p:1', null, 'gone', 'gone'], ['left2', 1, 'p:1', 'left', null, 'gone'], // its first version was deleted: the recorded family stands
    ['cut', 1, 'p:1', 'gone2', 'gone2', 'gone2'], ['cut2', 1, 'p:1', 'cut', null, 'gone2'],
    ['lost', 1, 'p:1', 'nowhere', null, null], ['theirs', 2, 'p:1', 'r', null, null], ['moved', 1, 'p:2', 'r', null, null],
  ];
  const add = db.prepare('INSERT INTO mail_drafts (uid, user_id, person_ref, parent_uid, family_uid) VALUES (?, ?, ?, ?, ?)');
  for (const [uid, user, person, parent, family] of [...rows].reverse()) add.run(uid, user, person, parent, family);
  db.exec('DROP INDEX idx_mail_drafts_family');
  const fix = readFileSync(`cloudflare-worker/sql/forward-fixes/${FILE.replace(/\.sql$/, '.fix.sql')}`, 'utf8');
  for (const run of ['first', 'second']) {
    db.exec(fix);
    const got = new Map(db.prepare('SELECT uid, family_uid FROM mail_drafts').all().map((r: any) => [r.uid, r.family_uid]));
    for (const [uid, , , , , family] of rows) assert.equal(got.get(uid), family, `${run}: ${uid}`);
    assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'idx_mail_drafts_family'").get(), run);
  }
});

const SECRET = 'synthetic-9830-only-not-a-real-credential'.repeat(2);
async function world() {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  for (const n of [2, 3]) db.prepare("INSERT INTO users(id, role, founder_id, name, email, is_active) VALUES (?, 'founder', ?, ?, ?, 1)").run(n, n * 100, `Synthetic ${n}`, `s${n}@example.invalid`);
  const env: any = { DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development' };
  const app = new Hono<any>().route('/api/mail', mail);
  const put = (uid: string, over: Record<string, unknown> = {}) => {
    const r: any = { uid: id(uid), user_id: 2, person_ref: PERSON, parent_uid: null, family_uid: null, created_at: '2026-10-10 09:00:00', ...over };
    db.prepare(`INSERT INTO mail_drafts (uid, user_id, person_ref, intent, tone, length, subject, body, parent_uid, family_uid, created_at) VALUES (?, ?, ?, 'thank_follow_up', 'warm', 'short', 'S', 'B', ?, ?, ?)`)
      .run(r.uid, r.user_id, r.person_ref, r.parent_uid, r.family_uid, r.created_at);
  };
  const call = async (method: string, path: string, user = 2) => {
    const jwt = await new SignJWT({ user_id: user }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
    const r = await app.request(`/api/mail${path}`, { method, headers: { Authorization: `Bearer ${jwt}` } }, env);
    return { status: r.status, body: await r.json() as any };
  };
  return { db, env, put, call };
}
const uids = (r: any) => r.body.versions.map((v: any) => v.uid);

test('a draft keeps its identity as its first and middle versions go, for a branch too', async () => {
  const w = await world();
  w.put('a1', { family_uid: id('a1') });
  w.put('a2', { parent_uid: id('a1'), family_uid: id('a1') });
  w.put('a3', { parent_uid: id('a2'), family_uid: id('a1') });
  w.put('a4', { parent_uid: id('a1'), family_uid: id('a1') });
  w.put('b1', { family_uid: id('b1') });
  assert.deepEqual(uids(await w.call('GET', `/drafts/${id('a3')}/family`)), ['a1', 'a2', 'a3', 'a4'].map(id), 'oldest first, one second included');
  for (const gone of ['a1', 'a2']) assert.equal((await w.call('DELETE', `/drafts/${id(gone)}`)).status, 200);
  for (const left of ['a3', 'a4']) {
    const r = await w.call('GET', `/drafts/${id(left)}/family`);
    assert.deepEqual([r.body.family_uid, r.body.complete, uids(r)], [id('a1'), true, [id('a3'), id('a4')]]);
  }
  // The revision of a saved edit is named, so a second save between the confirm and the press can be seen.
  w.db.prepare('UPDATE mail_drafts SET edit_revision = 2 WHERE uid = ?').run(id('a4'));
  assert.deepEqual((await w.call('GET', `/drafts/${id('a3')}/family`)).body.versions.map((v: any) => [v.edited, v.edit_revision]), [[false, 0], [true, 2]]);
  const list = await w.call('GET', `/drafts?person=${encodeURIComponent(PERSON)}`);
  assert.deepEqual(list.body.drafts.map((d: any) => d.family_uid), [id('b1'), id('a1'), id('a1')]);
  assert.equal(list.body.more, false);
});

test('a version with no record names only itself, and nobody reads another member\'s draft', async () => {
  const w = await world();
  w.put('c1', { parent_uid: id('c0') });
  w.put('c2', { parent_uid: id('c1') });
  const r = await w.call('GET', `/drafts/${id('c1')}/family`);
  assert.deepEqual([r.body.family_uid, uids(r)], [null, [id('c1')]]);
  // A first version the Worker before this one stored has no record and is still its own draft.
  w.put('d1');
  assert.deepEqual((await w.call('GET', `/drafts/${id('d1')}/family`)).body.family_uid, id('d1'));
  // Another member's rows are out of reach, even when they carry the same record.
  w.put('d2', { user_id: 3, parent_uid: id('d1'), family_uid: id('d1') });
  assert.deepEqual(uids(await w.call('GET', `/drafts/${id('d1')}/family`)), [id('d1')]);
  assert.deepEqual(uids(await w.call('GET', `/drafts/${id('d2')}/family`, 3)), [id('d2')]);
  for (const uid of [id('d2'), id('none'), 'x']) assert.equal((await w.call('GET', `/drafts/${uid}/family`)).status, 404);
  assert.equal((await w.call('DELETE', `/drafts/${id('d2')}`)).status, 404);
});

test('a revision takes its parent\'s draft as read before the run, and none from a parent with none', async () => {
  const w = await world();
  const user: any = { id: 2 };
  const ask: any = { person: PERSON, intent: { key: 'thank_follow_up' }, tone: 'warm', length: 'short', refs: [], blocks: [], project: null };
  const made = (parent: any) => insertDraft(w.env, user, { ask, sources: [], blocks: [], subject: 'S', body: 'B', parentUid: parent?.uid ?? null, familyUid: parent?.family, instruction: null, model: null, promptTokens: null, completionTokens: null, chargedMicro: null });
  const first = await made(null);
  assert.equal(first.family_uid, first.uid);
  const parent = (await parentAsk(w.env, user, first.uid))!;
  const second = await made(parent.row);
  // The first version is deleted while the third is being written.
  const from = (await parentAsk(w.env, user, second.uid))!;
  await w.call('DELETE', `/drafts/${first.uid}`); await w.call('DELETE', `/drafts/${second.uid}`);
  assert.equal((await made(from.row)).family_uid, first.uid);
  w.put('e1', { parent_uid: id('e0') });
  assert.equal((await made((await parentAsk(w.env, user, id('e1')))!.row)).family_uid, null, 'never guessed');
});

test('a list past its limit says there is more, and a family read past its limit says it is not complete', async () => {
  const w = await world();
  for (let i = 0; i <= LIST_MAX; i += 1) w.put(`f${String(i).padStart(3, '0')}`, { parent_uid: i ? id('f000') : null, family_uid: id('f000') });
  const list = await w.call('GET', '/drafts');
  assert.deepEqual([list.body.drafts.length, list.body.more], [LIST_MAX, true]);
  const whole = await w.call('GET', `/drafts/${id('f000')}/family`);
  assert.deepEqual([whole.body.versions.length, whole.body.complete], [LIST_MAX + 1, true], 'every version, past the list\'s limit');
  assert.equal('body' in whole.body.versions[0], false, 'no text in this read');
  for (let i = LIST_MAX + 1; i <= FAMILY_MAX; i += 1) w.put(`f${String(i).padStart(3, '0')}`, { parent_uid: id('f000'), family_uid: id('f000') });
  const long = await w.call('GET', `/drafts/${id('f000')}/family`);
  assert.deepEqual([long.body.versions.length, long.body.complete], [FAMILY_MAX, false]);
});
