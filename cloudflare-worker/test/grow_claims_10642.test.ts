/**
 * D10642 part 2 (#10642): a Grow campaign's claims on the real schema and the mounted routes. Synthetic people and files.
 *
 *   OWNER      runs venture 7 and made the campaign; 'own-doc' is their own Library upload, with a recorded version
 *   COFOUNDER  edits venture 7; 'room-doc' is their live reference to a file in venture 9's data room, held at version 2
 *   ADVISOR    reads venture 7
 *   OTHER      runs venture 8
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/grow_claims_10642.test.ts
 */
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';

import { mount } from '../src/routes/grow_claims.ts';
import { CLAIM_CHANNELS, EVIDENCE_CLASSES, SYNTHETIC_LABEL } from '../src/services/growClaims.ts';
import { hardDeleteProject } from '../src/services/projectTrash.ts';
import { d1Over, onStatements } from './_d1_sqlite.mjs';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';

const JWT_SECRET = 'unit-test-jwt-secret-d10642-campaign-claims-0123456789';
const OWNER = 1, COFOUNDER = 2, ADVISOR = 3, OTHER = 4, ADMIN = 5;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const NOW = Date.UTC(2026, 11, 26, 12);
const day = (offset: number) => new Date(NOW + offset * 86_400_000).toISOString().slice(0, 10);
const HERO = 'In a 6-week pilot, 3 teams cut weekly reporting time by about a third.';

const app = new Hono<any>();
app.route(mount.path, mount.router);

function world(t: TestContext) {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  t.after(() => db.close());
  t.mock.method(console, 'error', () => {});
  t.mock.timers.reset(); t.mock.timers.enable({ apis: ['Date'], now: NOW });
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(`
    INSERT INTO founders (id, name, email) VALUES (10, 'Founder A', 'fa@example.test'), (20, 'Founder B', 'fb@example.test'), (30, 'Founder C', 'fc@example.test');
    INSERT INTO users (id, email, name, role, founder_id, is_active) VALUES
      (${OWNER}, 'owner@example.test', 'Olga Owner', 'founder', 10, 1), (${COFOUNDER}, 'co@example.test', 'Cal Cofounder', 'founder', NULL, 1),
      (${ADVISOR}, 'advisor@example.test', 'Ada Advisor', 'founder', NULL, 1), (${OTHER}, 'other@example.test', 'Oli Other', 'founder', 20, 1),
      (${ADMIN}, 'admin@example.test', 'Ari Admin', 'admin', NULL, 1);
    INSERT INTO projects (id, uid, name, founder_id) VALUES (7, 'p7', 'Kestrel Labs', 10), (8, 'p8', 'Heron Works', 20), (9, 'p9', 'Room Venture', 30);
    INSERT INTO project_members (project_id, user_id, role, status) VALUES (7, ${COFOUNDER}, 'cofounder', 'accepted'), (7, ${ADVISOR}, 'advisor', 'accepted');
    INSERT INTO grow_campaigns (id, uid, project_id, name, goal, created_by) VALUES
      (1, 'launch', 7, 'Waitlist launch', 'signups', ${OWNER}), (2, 'second', 7, 'Second', 'demos', ${COFOUNDER}), (3, 'heron', 8, 'Heron launch', 'signups', ${OTHER}),
      (4, 'unowned', 7, 'No owner on record', 'signups', NULL);
    INSERT INTO data_room_grants (id, uid, project_id, investor_user_id, granted_by_user_id, status) VALUES (1, 'g', 9, ${COFOUNDER}, ${OTHER}, 'active');
    INSERT INTO data_room_files (id, uid, project_id, name, visibility, r2_key, content_type, size_bytes) VALUES (11, 'f', 9, 'Pilot.md', 'open', 'room/v2', 'text/markdown', 10);
    INSERT INTO data_room_library_settings (project_id, allow_library, updated_at) VALUES (9, 1, '2026-12-01');
    INSERT INTO research_documents (id, uid, owner_user_id, title, kind, r2_key, index_state, indexed_at) VALUES
      (900, 'own-doc', ${OWNER}, 'Pilot results', 'report', 'research/own', 'indexed', '2026-12-01T00:00:00Z'),
      (901, 'room-doc', ${COFOUNDER}, 'Partner pilot', 'report', 'room/v2', 'indexed', '2026-12-02T00:00:00Z'),
      (902, 'old-doc', ${OWNER}, 'Older note', 'report', 'research/old', 'indexed', '2026-01-01T00:00:00Z');
    INSERT INTO research_room_refs (id, document_id, owner_user_id, project_id, file_id, grant_id, added_at) VALUES (1, 901, ${COFOUNDER}, 9, 11, 1, '2026-12-01');
    INSERT INTO research_document_versions (document_id, version_no, content_sha256, read_at) VALUES
      (900, 1, '${sha('own')}', '2026-12-01T00:00:00Z'), (901, 1, '${sha('room 1')}', '2026-12-01T00:00:00Z'), (901, 2, '${sha('room 2')}', '2026-12-02T00:00:00Z');
  `);
  const env: any = { JWT_SECRET, ENVIRONMENT: 'development', DB: d1Over(db) };
  const call = async (who: number, method: string, path: string, body?: Record<string, unknown>, over = {}) => {
    const token = await new SignJWT({ user_id: who, role: who === ADMIN ? 'admin' : 'founder' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
    const res = await app.fetch(new Request(`http://t/api/grow/claims${path}`, {
      method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body && typeof body === 'object' && !Array.isArray(body) ? { project: 7, ...body } : body),
    }), { ...env, ...over });
    const text = await res.text();
    return { status: res.status, text, body: JSON.parse(text) as any };
  };
  const post = (path: string, body: Record<string, unknown> = {}, who = OWNER) => call(who, 'POST', path, body);
  const ok = async (p: ReturnType<typeof post>) => { const r = await p; assert.ok(r.status < 300, `${r.status} ${r.text}`); return r.body; };
  const read = async (who = OWNER, campaign = 'launch', over = {}) => (await call(who, 'GET', `?project=7&campaign=${campaign}`, undefined, over)).body;
  const claim = async (uid: string, who = OWNER, campaign = 'launch') => (await read(who, campaign)).claims.find((c: any) => c.uid === uid);
  const make = async (label = 'Pilot time saving', body = {}, who = OWNER) => (await ok(post('', { campaign: 'launch', label, wording: HERO, ...body }, who))).uid as string;
  const place = async (uid: string, channel: string, wording: string, body = {}) => (await ok(post(`/${uid}/placements`, { base_revision: 1, channel, label: 'hero', wording, ...body }))).uid as string;
  const attach = (uid: string, body = {}, who = OWNER) => post(`/${uid}/evidence`, { class: 'measured', document_uid: 'own-doc', ...body }, who);
  const count = (table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as any).n;
  const audits = () => (db.prepare("SELECT action, details FROM activity_logs WHERE entity_type = 'grow.distribution' ORDER BY id").all() as any[]);
  return { db, env, call, post, ok, read, claim, make, place, attach, count, audits };
}

test('a claim keeps its exact wording and limits by revision; what nobody recorded is null', async (t) => {
  const w = world(t);
  const uid = await w.make('Pilot time saving', { channels: ['linkedin', 'homepage', 'linkedin'], audience: ' Ops leads, UK ', caveat: 'Small pilot; results vary.', call_to_action: '  ' });
  await w.ok(w.post(`/${uid}/revisions`, { base_revision: 1, wording: 'Shorter.' }, COFOUNDER));
  const c = await w.claim(uid);
  assert.deepEqual([c.current.revision, c.current.wording, c.current.wording_sha256, c.current.saved_by], [2, 'Shorter.', sha('Shorter.'), 'Cal Cofounder']);
  assert.deepEqual([c.current.channels, c.current.audience, c.current.caveat, c.current.call_to_action, c.current.next_action], [null, null, null, null, null], 'a revision is whole: nothing is carried over unseen');
  assert.deepEqual(c.earlier_revisions.map((r: any) => [r.revision, r.wording, r.channels, r.audience, r.caveat, r.call_to_action]), [[1, HERO, ['homepage', 'linkedin'], 'Ops leads, UK', 'Small pilot; results vary.', null]]);
  assert.throws(() => w.db.exec("UPDATE grow_campaign_claim_revisions SET wording = 'x'"), /never changed/);
});

test('an edit made on an older revision is refused and nothing is overwritten', async (t) => {
  const w = world(t);
  const uid = await w.make(); const placement = await w.place(uid, 'homepage', HERO);
  await w.ok(w.post(`/${uid}/revisions`, { base_revision: 1, wording: 'Second.' }));
  await w.ok(w.post(`/placements/${placement}/revisions`, { base_revision: 1, claim_revision: 2, wording: 'Second hero.' }));
  for (const [path, body] of [[`/${uid}/revisions`, {}], [`/placements/${placement}/revisions`, { claim_revision: 2 }], [`/${uid}/placements`, { channel: 'email', label: 'note' }]] as const) {
    const r = await w.post(path, { base_revision: 1, wording: 'Late.', ...body });
    assert.equal(r.status, 409, path);
  }
  assert.doesNotMatch(JSON.stringify(await w.read()), /Late\./);
  assert.equal(w.count('grow_campaign_claim_placements'), 1);
  assert.equal(w.audits().length, 4, 'a refused edit is not logged as a change');
});

test('each placement keeps its own wording, and several can share one channel', async (t) => {
  const w = world(t);
  const uid = await w.make('Pilot', { channels: ['homepage', 'email'] });
  const short = 'Three teams. Six weeks. A third less time on weekly reporting.';
  const hero = await w.place(uid, 'homepage', HERO);
  await w.place(uid, 'homepage', 'Feature copy.', { label: 'feature' });
  await w.place(uid, 'email', `Hi, ${HERO}`, { label: 'Launch note', subject: 'We tested it' });
  const post = await w.place(uid, 'linkedin', short, { label: 'post' });
  let c = await w.claim(uid);
  assert.deepEqual(c.placements.map((p: any) => [p.channel, p.label, p.current.wording, p.current.subject, p.same_wording_as_claim, p.channel_permitted]), [
    ['homepage', 'hero', HERO, null, true, true], ['homepage', 'feature', 'Feature copy.', null, false, true],
    ['email', 'Launch note', `Hi, ${HERO}`, 'We tested it', false, true], ['linkedin', 'post', short, null, false, false],
  ]);
  await w.ok(w.post(`/placements/${post}/revisions`, { base_revision: 1, claim_revision: 1, wording: 'New post.' }));
  await w.ok(w.post(`/${uid}/revisions`, { base_revision: 1, wording: 'New claim.' }));
  c = await w.claim(uid);
  assert.deepEqual(c.placements.map((p: any) => [p.current.wording, p.current.revision, p.claim_changed_since, p.same_wording_as_claim]), [
    [HERO, 1, true, false], ['Feature copy.', 1, true, false], [`Hi, ${HERO}`, 1, true, false], ['New post.', 2, true, false],
  ], 'neither edit rewrites another placement');
  assert.equal(c.placements[0].channel_permitted, null, 'no channels recorded is not a refusal');
  const edit = (claim_revision?: number) => w.post(`/placements/${hero}/revisions`, { base_revision: 1, claim_revision, wording: 'New claim.' });
  assert.equal((await edit(1)).status, 409, 'the claim changed while this was being written');
  assert.equal((await edit(3)).status, 409, 'nor a revision that does not exist');
  assert.deepEqual([(await edit()).status, (await edit()).body.field], [400, 'claim_revision']);
  assert.equal((await w.claim(uid)).placements[0].current.wording, HERO, 'nothing was saved');
  await w.ok(edit(2));
  const again = (await w.claim(uid)).placements[0];
  assert.deepEqual([again.current.claim_revision, again.claim_changed_since, again.same_wording_as_claim, again.earlier_revisions[0].wording], [2, false, true, HERO]);
  assert.equal((await w.post(`/${uid}/placements`, { base_revision: 2, channel: 'linkedin', label: 'p', wording: 'x', subject: 'No' })).body.field, 'subject');
});

test('evidence points at the attacher’s own document and its version, and serves no words, file or id to anyone else', async (t) => {
  const w = world(t);
  const uid = await w.make(); await w.place(uid, 'homepage', HERO);
  assert.deepEqual([(await w.claim(uid)).evidence, (await w.claim(uid)).placements[0].state], [null, 'evidence_missing'], 'no evidence is its own state, never a draft');
  await w.ok(w.attach(uid, { document_uid: 'room-doc', class: 'third_party_report', valid_until: day(0) }, COFOUNDER));
  const seen = (await w.claim(uid)).evidence;
  assert.deepEqual([seen.title, seen.version, seen.class, seen.valid_until, seen.lapsed, seen.attached_by, seen.unavailable, seen.source.state], ['Partner pilot', 2, 'third_party_report', day(0), false, 'Cal Cofounder', null, 'same'],
    'asked for the attacher, not for the reader; the last day still counts');
  assert.equal(seen.document_uid, null);
  assert.equal((await w.claim(uid, COFOUNDER)).evidence.document_uid, 'room-doc');
  assert.doesNotMatch(JSON.stringify(await w.read(ADVISOR)), /room-doc|room\/v2|r2_key|passage|content_sha256/);
  assert.equal((await w.attach(uid, { document_uid: 'room-doc' }, OWNER)).status, 404, 'another person’s document cannot be attached');
  assert.equal((await w.attach(uid, { document_uid: undefined })).body.field, 'document_uid', 'a measured claim needs a document');
  assert.throws(() => w.db.exec("UPDATE grow_campaign_claim_evidence SET valid_until = NULL"), /never changed/);
});

test('a document with no recorded version stays Not recorded, even after it gets one', async (t) => {
  const w = world(t);
  const old = await w.make(); const room = await w.make('Room');
  await w.ok(w.attach(old, { document_uid: 'old-doc' }));
  w.db.exec('DELETE FROM research_document_versions WHERE document_id = 901');
  await w.ok(w.attach(room, { document_uid: 'room-doc' }, COFOUNDER));
  w.db.exec(`INSERT INTO research_document_versions (document_id, version_no, content_sha256, read_at) VALUES (901, 1, '${sha('later')}', '2026-12-20T00:00:00Z'), (902, 1, '${sha('old')}', '2026-12-20T00:00:00Z')`);
  for (const uid of [old, room]) {
    const e = (await w.claim(uid)).evidence;
    assert.equal(e.version, null); assert.match(e.version_reason, /^Not recorded/); assert.match(e.valid_until_reason, /^Not recorded/);
  }
  assert.equal((await w.claim(room)).evidence.source.state, 'not_recorded', 'no guess about what it held');
});

test('a file the Library has not read yet gives no version', async (t) => {
  const w = world(t);
  const uid = await w.make();
  w.db.exec("UPDATE data_room_files SET r2_key = 'room/v3'");
  await w.ok(w.attach(uid, { document_uid: 'room-doc' }, COFOUNDER));
  const e = (await w.claim(uid)).evidence;
  assert.deepEqual([e.version, e.source.state], [null, 'not_read']);
});

test('a replaced file reads as changed; evidence that is gone, revoked or unreadable is never good', async (t) => {
  const w = world(t);
  const own = await w.make('Own'); const room = await w.make('Room');
  await w.ok(w.attach(own)); await w.ok(w.attach(room, { document_uid: 'room-doc' }, COFOUNDER));
  for (const uid of [own, room]) await w.place(uid, 'homepage', HERO);
  const state = async (uid: string, who = OWNER) => { const c = await w.claim(uid, who); return [c.placements[0].state, c.evidence.unavailable, c.evidence.source?.state ?? null]; };
  assert.deepEqual([await state(own), await state(room)], [['draft', null, 'same'], ['draft', null, 'same']]);

  w.db.exec(`INSERT INTO research_document_versions (document_id, version_no, content_sha256, read_at) VALUES (901, 3, '${sha('room 3')}', '2026-12-20T00:00:00Z')`);
  assert.deepEqual(await state(room), ['draft', null, 'changed']);

  w.db.exec("UPDATE data_room_grants SET status = 'revoked'");
  assert.deepEqual(await state(room, COFOUNDER), ['evidence_unavailable', 'revoked', null], 'asked on every read');
  assert.equal((await w.claim(room, COFOUNDER)).evidence.title, 'Partner pilot', 'the person who attached it still sees which one it was');
  const hidden = await w.claim(room, OWNER);
  assert.equal(hidden.evidence.title, null); assert.match(hidden.evidence.title_reason, /^Not shown/);
  assert.doesNotMatch(JSON.stringify(hidden), /Partner pilot/, 'a file’s name does not outlive the access behind it');
  assert.equal((await w.attach(own, { document_uid: 'room-doc' }, COFOUNDER)).body.reason, 'revoked');
  w.db.exec("UPDATE data_room_grants SET status = 'active'");
  assert.equal((await state(room))[0], 'draft', 'and nothing was stored');

  w.db.exec('DELETE FROM research_documents WHERE id = 900');
  assert.deepEqual(await state(own), ['evidence_unavailable', 'removed_from_library', null], 'a deleted own upload backs nothing');
  assert.match((await w.claim(own)).evidence.title_reason, /^Not recorded/);
  assert.equal((await state(room))[0], 'draft');

  const failing = await w.read(OWNER, 'launch', { DB: onStatements(w.env.DB, (sql: string) => { if (/FROM research_documents/.test(sql)) throw new Error('synthetic'); }) });
  assert.deepEqual(failing.claims.map((c: any) => c.placements[0].state), ['evidence_unreadable', 'evidence_unreadable']);
  assert.match(failing.claims[1].evidence.title_reason, /^Unreadable/);
});

test('evidence past its last day lapses its own claim’s placements, and newer evidence restores them', async (t) => {
  const w = world(t);
  const a = await w.make('A'); const b = await w.make('B');
  await w.ok(w.attach(a, { valid_until: day(-1) })); await w.ok(w.attach(b, { valid_until: day(1) }));
  for (const uid of [a, b]) await w.place(uid, 'homepage', HERO);
  const states = async () => (await w.read()).claims.map((c: any) => c.placements[0].state);
  assert.deepEqual(await states(), ['lapsed', 'draft']);
  await w.ok(w.attach(a, { valid_until: day(30) }));
  assert.deepEqual(await states(), ['draft', 'draft']);
  assert.deepEqual((await w.claim(a)).earlier_evidence.map((e: any) => [e.valid_until, e.lapsed]), [[day(-1), true]]);
  assert.equal((await w.attach(a, { valid_until: '2026-02-30' })).body.field, 'valid_until');
});

test('a synthetic demonstration needs no document and keeps its label on every placement', async (t) => {
  const w = world(t);
  const uid = await w.make('Example dashboard');
  await w.ok(w.attach(uid, { class: 'synthetic_demonstration', document_uid: null }));
  await w.place(uid, 'homepage', 'See a report.'); await w.place(uid, 'linkedin', 'A report.');
  const labels = async () => { const c = await w.claim(uid); return [c.synthetic_label, ...c.placements.map((p: any) => p.synthetic_label)]; };
  assert.deepEqual(await labels(), [SYNTHETIC_LABEL, SYNTHETIC_LABEL, SYNTHETIC_LABEL]);
  assert.equal((await w.claim(uid)).placements[0].state, 'draft');
  assert.equal((await w.attach(uid, { class: 'measured' })).status, 409, 'a real document does not take the label off');
  assert.deepEqual(await labels(), [SYNTHETIC_LABEL, SYNTHETIC_LABEL, SYNTHETIC_LABEL]);
  const real = await w.make('Real'); await w.ok(w.attach(real, { class: 'customer_quote_consented' }));
  const c = await w.claim(real);
  assert.equal(c.synthetic_label, null);
  assert.match(c.evidence.consent_reason, /^Not recorded/, 'the class is not proof of consent');
});

test('withdrawing one claim suspends its placements only, and asking again changes nothing', async (t) => {
  const w = world(t);
  const gone = await w.make('Response time'); const kept = await w.make('Pilot');
  for (const uid of [gone, kept]) { await w.ok(w.attach(uid)); await w.place(uid, 'homepage', HERO); await w.place(uid, 'email', 'Note.'); }
  const before = await w.claim(kept);
  assert.equal((await w.post(`/${gone}/withdraw`, { reason: ' ' })).body.field, 'reason');
  const first = await w.ok(w.post(`/${gone}/withdraw`, { reason: 'The log expired.' }));
  assert.equal(first.already_withdrawn, false);
  const withdrawn = await w.claim(gone);
  assert.deepEqual(withdrawn.placements.map((p: any) => [p.state, p.current.wording]), [['suspended', HERO], ['suspended', 'Note.']], 'the words are kept');
  assert.deepEqual([withdrawn.withdrawal.reason, withdrawn.withdrawal.by], ['The log expired.', 'Olga Owner']);
  assert.deepEqual(await w.claim(kept), before);
  assert.deepEqual(withdrawn.corrections, [], 'a withdrawal invents no correction');

  const logged = w.audits().length;
  const second = await w.ok(w.post(`/${gone}/withdraw`, { reason: 'Another reason.' }));
  assert.equal(second.already_withdrawn, true);
  assert.deepEqual((await w.claim(gone)).withdrawal, withdrawn.withdrawal);
  assert.equal(w.audits().length, logged);
  assert.throws(() => w.db.exec("UPDATE grow_campaign_claims SET withdraw_reason = 'x' WHERE withdrawn_at IS NOT NULL"), /never changed/);

  const placement = withdrawn.placements[0].uid;
  for (const [path, body] of [[`/${gone}/revisions`, { base_revision: 1, wording: 'x' }], [`/${gone}/placements`, { base_revision: 1, channel: 'email', label: 'x', wording: 'x' }], [`/placements/${placement}/revisions`, { base_revision: 1, wording: 'x' }], [`/${gone}/evidence`, { class: 'measured', document_uid: 'own-doc' }]] as const) {
    const r = await w.post(path, body);
    assert.equal(r.status, 409, path); assert.match(r.text, /This claim was withdrawn/, path);
  }
});

test('a withdrawal that lands between the read and the write stops the write', async (t) => {
  const w = world(t);
  const uid = await w.make(); const placement = await w.place(uid, 'homepage', HERO);
  const calls = [[`/${uid}/revisions`, { base_revision: 1, wording: 'x' }], [`/${uid}/placements`, { base_revision: 1, channel: 'email', label: 'x', wording: 'x' }], [`/placements/${placement}/revisions`, { base_revision: 1, claim_revision: 1, wording: 'x' }], [`/${uid}/evidence`, { class: 'measured', document_uid: 'own-doc' }]] as const;
  for (const [path, body] of calls) {
    const DB = onStatements(w.env.DB, (sql: string) => {
      if (/^\s*INSERT INTO grow_campaign/.test(sql)) w.db.exec("UPDATE grow_campaign_claims SET withdrawn_at = '2026-12-26 00:00:00', withdrawn_by = 1, withdraw_reason = 'raced' WHERE withdrawn_at IS NULL");
    });
    assert.equal((await w.call(OWNER, 'POST', path, body, { DB })).status, 409, path);
    w.db.exec('DROP TRIGGER IF EXISTS grow_campaign_claims_withdrawn_once; UPDATE grow_campaign_claims SET withdrawn_at = NULL, withdrawn_by = NULL, withdraw_reason = NULL');
  }
  assert.deepEqual(['grow_campaign_claim_revisions', 'grow_campaign_placement_revisions', 'grow_campaign_claim_placements', 'grow_campaign_claim_evidence'].map(w.count), [1, 1, 1, 0]);
});

test('the campaign owner withdraws; the venture’s founder does when no owner can', async (t) => {
  const w = world(t);
  const mine = await w.make();
  for (const who of [COFOUNDER, ADMIN]) assert.equal((await w.post(`/${mine}/withdraw`, { reason: 'x' }, who)).status, 403, String(who));
  assert.deepEqual([(await w.read(OWNER)).can_withdraw, (await w.read(COFOUNDER)).can_withdraw, (await w.read(ADVISOR)).can_withdraw], [true, false, false]);
  const second = await w.make('Second', { campaign: 'second' }); const unowned = await w.make('Unowned', { campaign: 'unowned' });
  assert.equal((await w.post(`/${second}/withdraw`, { reason: 'x' })).status, 403, 'its owner is still on the team');
  assert.equal((await w.post(`/${unowned}/withdraw`, { reason: 'x' }, COFOUNDER)).status, 403);
  assert.equal((await w.post(`/${unowned}/withdraw`, { reason: 'x' })).status, 200);
  w.db.exec(`UPDATE project_members SET status = 'removed' WHERE user_id = ${COFOUNDER}`);
  assert.equal((await w.post(`/${second}/withdraw`, { reason: 'x' }, COFOUNDER)).status, 403, 'an owner who left cannot');
  assert.equal((await w.post(`/${second}/withdraw`, { reason: 'x' })).status, 200);
});

test('external corrections are their own list, finished once by a person', async (t) => {
  const w = world(t);
  const uid = await w.make(); await w.place(uid, 'linkedin', 'Post.');
  await w.ok(w.post(`/${uid}/withdraw`, { reason: 'Expired.' }));
  const one = (await w.ok(w.post(`/${uid}/corrections`, { place: 'LinkedIn post, 12 December', correction: 'Delete the post by hand' }))).uid;
  await w.ok(w.post(`/${uid}/corrections`, { place: 'Partner newsletter', correction: 'Ask them to correct it' }, COFOUNDER));
  const list = async () => (await w.claim(uid)).corrections.map((k: any) => [k.place, k.state, k.done_by]);
  assert.deepEqual(await list(), [['LinkedIn post, 12 December', 'outstanding', null], ['Partner newsletter', 'outstanding', null]]);
  assert.equal((await w.ok(w.post(`/corrections/${one}/done`, {}, COFOUNDER))).already_done, false);
  assert.equal((await w.ok(w.post(`/corrections/${one}/done`))).already_done, true);
  assert.deepEqual(await list(), [['LinkedIn post, 12 December', 'done', 'Cal Cofounder'], ['Partner newsletter', 'outstanding', null]]);
  assert.equal((await w.claim(uid)).placements[0].state, 'suspended', 'a finished correction restores nothing');
});

test('an archived or ended campaign takes no new words, but can still be withdrawn and corrected', async (t) => {
  for (const [change, why] of [["archived_at = '2026-12-26'", /Archived campaigns/], ["status = 'ended'", /Ended campaigns/]] as const) {
    const w = world(t);
    const uid = await w.make(); await w.place(uid, 'homepage', HERO);
    w.db.exec(`UPDATE grow_campaigns SET ${change} WHERE id = 1`);
    for (const [path, body] of [['', { campaign: 'launch', label: 'x' }], [`/${uid}/revisions`, { base_revision: 1 }]] as const) {
      const r = await w.post(path, { wording: 'x', ...body });
      assert.equal(r.status, 409, path); assert.match(r.text, why, path);
    }
    assert.deepEqual([(await w.read()).can_edit, (await w.read()).can_correct], [false, true]);
    await w.ok(w.post(`/${uid}/withdraw`, { reason: 'Wrong.' }));
    await w.ok(w.post(`/${uid}/corrections`, { place: 'Homepage cache', correction: 'Purge it' }));
  }
});

test('an advisor reads and never writes; another venture sees and changes nothing', async (t) => {
  const w = world(t);
  const uid = await w.make(); const placement = await w.place(uid, 'homepage', HERO);
  const correction = (await w.ok(w.post(`/${uid}/corrections`, { place: 'x', correction: 'y' }))).uid;
  const paths = ['', `/${uid}/revisions`, `/${uid}/evidence`, `/${uid}/placements`, `/placements/${placement}/revisions`, `/${uid}/withdraw`, `/${uid}/corrections`, `/corrections/${correction}/done`];
  const body = { campaign: 'launch', label: 'x', wording: 'x', base_revision: 1, channel: 'email', class: 'synthetic_demonstration', reason: 'x', place: 'x', correction: 'x' };
  const before = JSON.stringify(await w.read());
  assert.equal((await w.read(ADVISOR)).claims[0].placements[0].current.wording, HERO);
  assert.equal((await w.read(ADVISOR)).can_edit, false);
  for (const path of paths) {
    assert.equal((await w.post(path, body, ADVISOR)).status, 403, path);
    assert.equal((await w.post(path, body, OTHER)).status, 403, path);
    const theirs = await w.post(path, { ...body, project: 8 }, OTHER);
    assert.equal(theirs.status, 404, `${path} through their own venture`);
    assert.match(theirs.text, path === '' ? /No such campaign/ : path.startsWith('/placements') ? /No such placement/ : path.startsWith('/corrections') ? /No such correction/ : /No such claim/, path);
  }
  assert.equal((await w.call(OTHER, 'GET', '?project=7&campaign=launch')).status, 403);
  assert.equal((await w.call(OTHER, 'GET', '?project=8&campaign=launch')).status, 404);
  assert.equal(JSON.stringify(await w.read()), before);
});

test('a body that is not a JSON object is refused and nothing is written', async (t) => {
  const w = world(t);
  for (const body of [null, [], 'x']) assert.equal((await w.call(OWNER, 'POST', '', body as any)).status, 400, JSON.stringify(body));
  assert.equal(w.count('grow_campaign_claims'), 0);
});

test('nothing served says approved, no log holds the words, and a deleted venture takes its claims', async (t) => {
  const w = world(t);
  const uid = await w.make(); await w.ok(w.attach(uid)); await w.place(uid, 'homepage', HERO);
  await w.ok(w.post(`/${uid}/corrections`, { place: 'Secret place', correction: 'Secret words' }));
  await w.ok(w.post(`/${uid}/withdraw`, { reason: 'Secret reason' }));
  const { approval_reason, ...rest } = await w.read();
  assert.match(approval_reason, /^Not recorded/);
  assert.doesNotMatch(JSON.stringify(rest), /approved/i);
  assert.deepEqual(w.audits().map((a) => a.action), ['grow_claim_created', 'grow_claim_evidence_attached', 'grow_claim_placement_added', 'grow_claim_correction_recorded', 'grow_claim_withdrawn']);
  assert.doesNotMatch(JSON.stringify(w.audits()), /Secret|pilot/i);
  await hardDeleteProject(w.env, 7);
  assert.equal(w.db.prepare('SELECT 1 FROM projects WHERE id = 7').get(), undefined);
  for (const table of ['grow_campaign_claims', 'grow_campaign_claim_revisions', 'grow_campaign_claim_evidence', 'grow_campaign_claim_placements', 'grow_campaign_placement_revisions', 'grow_campaign_claim_corrections']) assert.equal(w.count(table), 0, table);
});

test('the lists the Worker accepts are the lists the schema accepts', async (t) => {
  const w = world(t);
  const sql = (name: string) => (w.db.prepare('SELECT sql FROM sqlite_schema WHERE name = ?').get(name) as any).sql as string;
  const list = (table: string, allowed: RegExp) => allowed.exec(sql(table))![1].replace(/'/g, '').split(',');
  assert.deepEqual(list('grow_campaign_claim_placements', /channel IN \(([^)]*)\)/), [...CLAIM_CHANNELS]);
  assert.deepEqual(list('grow_campaign_claim_evidence', /evidence_class IN \(([^)]*)\)/), [...EVIDENCE_CLASSES]);
});
