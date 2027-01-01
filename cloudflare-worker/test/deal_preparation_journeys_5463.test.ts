/**
 * D5463 (#5463, ADP-07 of #5453) — the Administrator Deal Preparation workflow as one system, through the mounted
 * routers and the migrated schema: `/api/admin/deals` for the admins, `/api/deals` and `/api/deal-releases` for the
 * readers. New work, written from the issue's acceptance list after the owner's 2026-12-15 decision to reconstruct;
 * nothing here is recovered from, or cites, the lost bundle.
 *
 * The packages' own suites prove each rule at its store (`deal_preparation_5454*`, `deal_drafts_5456*`,
 * `deal_package_*_5457*`, `deal_release_*5458`, `deal_audience_*`). This file does not repeat them. It proves what
 * only the joined workflow shows: that a deal the real publish created reaches the other deal readers as it should.
 *
 *   A   one private draft, saved in parts, resumed, reviewed twice and published; before release no reader outside
 *       the admin router names it, after release the invited readers are served exactly what the preview showed
 *   B   r1 live while a private r2 is edited: no reader sees r2; concurrent saves conflict; r1's approval is not r2's
 *   C   a source or a grant changes after approval, and again after publication: publish refuses, retrieval drops it
 *   D   the notice fails or times out after a publication: the release stands, the answer says so, a retry repairs
 *       only the delivery, and repeated requests duplicate nothing
 *   E   withdrawal ends distribution and leaves commitments, signed paper and the round stage byte for byte
 *   N1  every release action from another deployment reads as a missing preparation and writes nothing
 *   N2  every admin route refuses a partner, an investor, a founder, a frozen admin's writes and no session
 *   F1  a failure at each statement of each action's batch leaves every table as it was, and the same key then works
 *   F2  a commit whose answer is lost is answered from the ledger on retry, for every action
 *   F3  a failure of each read behind publish never publishes on a guess
 *   T1  a source's expiry at a year boundary, on a fixed clock
 *   P1  the queue's statement count does not grow with the number of drafts
 *   M1  the whole workflow makes no outbound request and needs no AI binding
 *
 * People, companies, documents and amounts are synthetic. `D5463.md` maps each acceptance row to its evidence and
 * says what was NOT RUN.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/deal_preparation_journeys_5463.test.ts
 */
import test, { after, before, mock } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { d1Over, onStatements } from './_d1_sqlite.mjs';
import { mount as adminMount } from '../src/routes/admin_deal_preparations.ts';
import { mount as readerMount } from '../src/routes/deal_release_reader.ts';
import deals from '../src/routes/deals.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';

const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const AUTHOR = 1, PARTNER = 2, REVIEWER = 6, SUPER = 7, FROZEN = 9;
const IVY = 20, IAN = 21, UNA = 22, FAY = 30;
const ROLE: Record<number, string> = { 1: 'admin', 2: 'partner', 6: 'admin', 7: 'admin', 9: 'admin', 20: 'investor', 21: 'investor', 22: 'investor', 30: 'founder' };
/** Everyone outside the admin router, by what they are to the deal. */
const READERS: Array<[string, number]> = [['partner', PARTNER], ['invited investor with an NDA', IVY], ['invited investor without one', IAN], ['uninvited investor', UNA], ['founder', FAY]];

const TITLE = 'Harbor Ledger Seed', SUMMARY = 'Ledger tooling for harbours.', STORY = 'Released narrative one.';
const NOTE = 'STAFF-NOTE-never-leaves';
const TERMS = { title: TITLE, summary: SUMMARY, description: STORY, sector: 'fintech', instrument: 'SAFE', currency: 'USD', target_raise: 1234567, minimum_check: 25000, internal_notes: NOTE };
const ITEMS = [
  { kind: 'data_room_file', ref: 'f-company', version: 1, purpose: 'publication_attachment' },
  { kind: 'raise_evidence_item', ref: 'e-revenue', version: 1, purpose: 'claim_support' },
];
const AUDIENCE = { audience: 'invited_nda', recipients: [IVY, IAN] };
/** Names of the package's sources: no reader's payload may carry one. */
const SOURCE_NAMES = ['Harbor overview.pdf', 'Harbor monthly revenue', 'f-company', 'e-revenue'];

function freshDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  db.exec(`
    INSERT INTO founders (id, name, email) VALUES (300, 'Fay Founder', 'fay@example.test');
    INSERT INTO users (id, role, name, email, is_active, founder_id, investor_tier) VALUES
      (1, 'admin', 'Ada Author', 'ada@example.test', 1, NULL, 'professional'), (2, 'partner', 'Pia Partner', 'pia@example.test', 1, NULL, 'professional'),
      (6, 'admin', 'Bea Reviewer', 'bea@example.test', 1, NULL, 'professional'), (7, 'admin', 'Cy Super', 'cy@example.test', 1, NULL, 'professional'),
      (9, 'admin', 'Fro Frozen', 'fro@example.test', 1, NULL, 'professional'),
      (20, 'investor', 'Ivy Investor', 'ivy@example.test', 1, NULL, 'professional'), (21, 'investor', 'Ian Investor', 'ian@example.test', 1, NULL, 'professional'),
      (22, 'investor', 'Una Outsider', 'una@example.test', 1, NULL, 'professional'), (30, 'founder', 'Fay Founder', 'fay@example.test', 1, 300, 'free');
    INSERT INTO super_admins (user_id) VALUES (7);
    INSERT INTO company_profiles (id, uid, company_name) VALUES (70, 'co-70', 'Harbor Ledger Inc'), (71, 'co-71', 'Other Issuer Inc');
    INSERT INTO projects (id, name, company_id, sector, founder_id) VALUES (10, 'Harbor Ledger', 70, 'fintech', 300), (11, 'Other Venture', 71, 'health', NULL);
    INSERT INTO pairwise_ndas (party_a_user_id, party_b_user_id, status) VALUES (30, 20, 'active');
    INSERT INTO data_room_folders (id, uid, project_id, name, visibility) VALUES (300, 'fo-company', 10, 'Company', 'open');
    INSERT INTO data_room_files (id, uid, project_id, folder_id, name, r2_key, visibility, access_tier, access_expires_at, source_kind, removed_at, updated_at) VALUES
      (401, 'f-company', 10, 300, 'Harbor overview.pdf', 'k1', 'open', 'invited', NULL, 'document', NULL, '2026-10-01 09:00:00');
    INSERT INTO data_room_grants (id, uid, project_id, investor_user_id, granted_by_user_id, status, folders_scoped) VALUES (601, 'g-ivy', 10, 20, 30, 'active', 0);
    INSERT INTO raise_evidence_items (uid, project_id, area, kind, source_table, source_ref, source_label, strength, observed_on, summary, snapshot_hash, state, visibility, private_reason, version, mutation_uid)
      VALUES ('e-revenue', 10, 'Data room', 'revenue', 'synthetic', 's1', 'connector', 'measured', '2026-10-10', 'Harbor monthly revenue', 'h', 'pinned', 'summary', NULL, 1, 'm1');
  `);
  return db;
}

const app = (() => {
  const a = new Hono();
  a.route(adminMount.path, adminMount.router as any);
  a.route(readerMount.path, readerMount.router as any);
  a.route('/api/deals', deals as any);
  a.onError((err: any, c) => {
    if (err instanceof Response) return err;
    const st = AUTH_ERROR_STATUSES[err?.message ?? ''];
    return st ? c.json({ detail: err.message }, st) : c.json({ detail: 'Internal server error', m: String(err?.message) }, 500);
  });
  return a;
})();

type Opts = { method?: string; body?: unknown; DB?: unknown; env?: Record<string, unknown> };
async function call(db: DatabaseSync, who: number | null, path: string, o: Opts = {}) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (who !== null) {
    headers.Authorization = `Bearer ${await new SignJWT({ user_id: who, role: ROLE[who] }).setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET))}`;
  }
  const res = await app.fetch(new Request(`http://x${path}`, {
    method: o.method ?? (o.body === undefined ? 'GET' : 'POST'), headers, body: o.body === undefined ? undefined : JSON.stringify(o.body),
  }), { JWT_SECRET, ENVIRONMENT: 'development', DB: o.DB ?? d1Over(db), ...o.env } as any);
  const text = await res.text();
  let body: any = null;
  try { body = JSON.parse(text); } catch { /* asserted on text */ }
  return { status: res.status, body, text };
}

// The workflow makes no request of its own: every test runs with fetch refusing, and M1 reads the count.
let outbound = 0;
const realFetch = globalThis.fetch;
before(() => { globalThis.fetch = (async () => { outbound += 1; throw new Error('no network in this suite'); }) as any; });
after(() => { globalThis.fetch = realFetch; });

const ADMIN = '/api/admin/deals';
let seq = 0;
const key = (tag: string) => `${tag}-${String(++seq).padStart(6, '0')}`;
const row = (db: DatabaseSync, sql: string, ...args: any[]) => db.prepare(sql).get(...args) as any;
const count = (db: DatabaseSync, table: string) => Number(row(db, `SELECT COUNT(*) AS n FROM ${table}`).n);
const lock = (db: DatabaseSync, uid: string) => Number(row(db, 'SELECT lock_version AS n FROM deal_preparations WHERE uid = ?', uid).n);
const working = (db: DatabaseSync, uid: string) => String(row(db, 'SELECT r.uid AS u FROM deal_preparations p JOIN deal_preparation_revisions r ON r.id = p.working_revision_id WHERE p.uid = ?', uid).u);
const ok = (r: { status: number; text: string }, status = 200) => { assert.equal(r.status, status, r.text); return r as any; };

/** Every table an action could write, row for row. */
const TABLES = ['deal_preparations', 'deal_preparation_revisions', 'deal_preparation_operations', 'deal_preparation_reviews', 'deal_preparation_releases',
  'deal_release_operations', 'deal_release_notice_intents', 'deals', 'commitments', 'legal_documents', 'deal_invitations', 'deal_transfers',
  'data_room_files', 'data_room_grants', 'raise_evidence_items', 'pairwise_ndas', 'notifications_inbox', 'admin_audit_log'];
const image = (db: DatabaseSync, tables = TABLES) => Object.fromEntries(tables.map((t) => [t, JSON.stringify(db.prepare(`SELECT * FROM ${t}`).all())]));

// The admin's presses, each through the router.
const save = (db: DatabaseSync, who: number, uid: string, changes: unknown, expected = lock(db, uid), o: Opts = {}) =>
  call(db, who, `${ADMIN}/${uid}`, { method: 'PATCH', body: { expected_revision: expected, operation_key: key('sv'), changes }, ...o });
const submit = (db: DatabaseSync, uid: string, who = AUTHOR, o: Opts = {}) => call(db, who, `${ADMIN}/${uid}/submit`, { body: { expected_revision: lock(db, uid), operation_key: key('su') }, ...o });
const review = (db: DatabaseSync, uid: string, decision = 'approve', reason?: string, revision_uid = working(db, uid)) =>
  call(db, REVIEWER, `${ADMIN}/${uid}/review`, { body: { decision, revision_uid, reason, operation_key: key('rv') } });
const publish = (db: DatabaseSync, uid: string, revision_uid = working(db, uid), o: Opts = {}) =>
  call(db, SUPER, `${ADMIN}/${uid}/publish`, { body: { revision_uid, operation_key: key('pb') }, ...o });
const retrieve = (db: DatabaseSync, who: number, dealId: number) => call(db, who, `/api/deal-releases/${dealId}`);

async function draft(db: DatabaseSync, content: Record<string, unknown> = { ...TERMS, audience_manifest: AUDIENCE, package_items: ITEMS }) {
  return String(ok(await call(db, AUTHOR, ADMIN, { body: { company_id: 70, project_id: 10, operation_key: key('cr'), content } }), 201).body.preparation_uid);
}
/** A draft taken to `approved`, or on to a live release. */
async function approved(db: DatabaseSync) {
  const uid = await draft(db);
  ok(await submit(db, uid));
  ok(await review(db, uid));
  return uid;
}
async function released(db: DatabaseSync) {
  const uid = await approved(db);
  const pub = ok(await publish(db, uid), 201);
  return { uid, release_uid: String(pub.body.release_uid), dealId: Number(row(db, 'SELECT deal_id AS n FROM deal_preparations WHERE uid = ?', uid).n) };
}

/** What each deal reader outside the admin router answers `who`, with the by-id routes for `ids`. */
async function surfaces(db: DatabaseSync, who: number, ids: number[]) {
  const paths = ['/api/deals', '/api/deals?scope=mine', '/api/deals?status=active', '/api/deals/funnel', '/api/deals/studio', '/api/deals/pass-analytics',
    '/api/deals/stage-analytics', '/api/deals/screening', '/api/deals/invitations/mine', '/api/deals/transfers'];
  for (const id of ids) {
    paths.push(`/api/deal-releases/${id}`, ...['', '/documents', '/evidence', '/data-room', '/commitments', '/activity', '/invitations', '/transfers', '/closing-checklist'].map((p) => `/api/deals/${id}${p}`));
  }
  const out: Array<{ path: string; status: number; text: string; body: any }> = [];
  for (const path of paths) out.push({ path, ...await call(db, who, path) });
  return out;
}
async function assertNowhere(db: DatabaseSync, ids: number[], needles: string[], when: string, readers = READERS) {
  for (const [label, who] of readers) {
    for (const s of await surfaces(db, who, ids)) {
      assert.notEqual(s.status, 500, `${when}: ${label} ${s.path} failed: ${s.text}`);
      for (const n of needles) assert.ok(!s.text.includes(n), `${when}: ${label} reads "${n}" on ${s.path}`);
    }
  }
}

// ---------------------------------------------------------------------------------------------------------- journeys

test('A · draft, resume, changes requested, resubmit, approve, preview, publish; no reader names it before, and each invited reader is served the preview after', async () => {
  const db = freshDb();
  try {
    // An incomplete draft, saved in parts and read back by a second admin.
    const uid = await draft(db, { title: TITLE });
    ok(await save(db, AUTHOR, uid, { summary: SUMMARY, description: STORY, sector: 'fintech', internal_notes: NOTE }));
    ok(await save(db, AUTHOR, uid, { instrument: 'SAFE', currency: 'USD', target_raise: TERMS.target_raise, minimum_check: TERMS.minimum_check }));
    const resumed = ok(await call(db, REVIEWER, `${ADMIN}/${uid}`)).body.preparation;
    assert.deepEqual([resumed.content.title, resumed.content.target_raise, resumed.content.audience_manifest ?? null], [TITLE, 1234567, null], 'the saved parts come back, and what was never entered is absent');
    assert.equal((await submit(db, uid)).body.error, 'audience_required', 'an incomplete draft is not submitted');
    ok(await save(db, AUTHOR, uid, { audience_manifest: AUDIENCE, package_items: ITEMS }));

    ok(await submit(db, uid));
    ok(await review(db, uid, 'request_changes', 'Say what the raise pays for.'));
    const first = working(db, uid);
    ok(await save(db, AUTHOR, uid, { brief_use_of_funds: 'Two engineers and a licence.' }));
    assert.notEqual(working(db, uid), first, 'the correction is a new revision');
    ok(await submit(db, uid));

    assert.equal(count(db, 'deals'), 0, 'a preparation in review owns no deal');
    await assertNowhere(db, [1], [TITLE, STORY, '1234567', NOTE, uid, ...SOURCE_NAMES], 'before release');

    ok(await review(db, uid));
    const preview = async (audience: string) => ok(await call(db, REVIEWER, `${ADMIN}/${uid}/preview?audience=${audience}&which=candidate`)).body;
    const withNda = await preview('nda_authorised');
    const withoutNda = await preview('invited_without_nda');
    ok(await publish(db, uid), 201);
    const dealId = Number(row(db, 'SELECT deal_id AS n FROM deal_preparations WHERE uid = ?', uid).n);

    const ivy = ok(await retrieve(db, IVY, dealId));
    const ian = ok(await retrieve(db, IAN, dealId));
    assert.deepEqual([ivy.body.projection, ian.body.projection], ['investor', 'marketplace_teaser']);
    // The preview's synthetic reader holds no room grant (D5458-p5), so it lists no evidence; every other key is the reader's.
    assert.deepEqual({ ...ivy.body.view.content, evidence: [] }, withNda.view.content, 'the reader with an NDA reads the candidate the reviewer previewed');
    assert.deepEqual(ian.body.view.content, withoutNda.view.content, 'the reader without one reads the previewed teaser');
    assert.equal(ivy.body.view.content.evidence.length, 2);
    for (const secret of [STORY, '1234567']) assert.ok(!ian.text.includes(secret), `the teaser carries ${secret}`);
    for (const who of [UNA, PARTNER, FAY]) assert.equal((await retrieve(db, who, dealId)).status, 404, `${ROLE[who]} ${who} is not in the audience`);
    await assertNowhere(db, [dealId], [NOTE, uid], 'after release');
    // The founder, and the invited investor holding the NDA and a room grant, read the room's file names in the deal's
    // activity (D6430), now that publishing invites the investors it names (#5458). Nobody else reads one.
    await assertNowhere(db, [dealId], SOURCE_NAMES, 'after release', READERS.filter(([, who]) => who !== FAY && who !== IVY));
    db.exec("UPDATE data_room_grants SET status = 'revoked' WHERE investor_user_id = 20");
    const closed = ok(await call(db, IVY, `/api/deals/${dealId}/activity`));
    for (const name of SOURCE_NAMES) assert.ok(!closed.text.includes(name), `without the grant the activity names ${name}`);
  } finally { db.close(); }
});

test('B · r1 stays live while r2 is private: no reader sees r2, a stale save conflicts, and neither r1\'s approval nor its release authorises r2', async () => {
  const db = freshDb();
  try {
    const { uid, dealId } = await released(db);
    const r1 = working(db, uid);
    const served = async () => Promise.all([IVY, IAN].map(async (w) => (await retrieve(db, w, dealId)).text));
    const before1 = await served();
    const R2 = { title: 'Glacier Working Title', description: 'Unreleased narrative two.', target_raise: 7654321 };
    const seen = lock(db, uid);
    ok(await save(db, AUTHOR, uid, R2, seen));
    const lost = await save(db, REVIEWER, uid, { target_raise: 1 }, seen);
    assert.deepEqual([lost.status, lost.body.error], [409, 'revision_conflict'], 'a terms-only save from the old revision is refused');
    assert.equal(ok(await call(db, AUTHOR, `${ADMIN}/${uid}`)).body.preparation.content.target_raise, 7654321, 'and the newer terms stand');

    assert.deepEqual(await served(), before1, 'both readers still read r1, byte for byte');
    await assertNowhere(db, [dealId], [R2.title, R2.description, '7654321'], 'while r2 is private');
    const terms = row(db, 'SELECT target_raise, description FROM deals WHERE id = ?', dealId);
    assert.deepEqual({ ...terms }, { target_raise: 1234567, description: STORY }, 'the deal row keeps the released terms');

    ok(await submit(db, uid));
    const r2 = working(db, uid);
    assert.equal((await review(db, uid, 'approve', undefined, r1)).body.error, 'stale_revision', 'r1 is not what is under review');
    assert.equal((await publish(db, uid, r2)).body.error, 'no_approval', 'r1\'s approval is not r2\'s');
    assert.equal((await publish(db, uid, r1)).body.error, 'revision_already_released');
    assert.deepEqual(await served(), before1);

    ok(await review(db, uid));
    ok(await publish(db, uid), 201);
    assert.equal(Number(row(db, 'SELECT deal_id AS n FROM deal_preparations WHERE uid = ?', uid).n), dealId, 'the deal keeps its id');
    assert.ok((await retrieve(db, IVY, dealId)).text.includes(R2.description));
    assert.deepEqual([count(db, 'deals'), count(db, 'deal_preparation_releases')], [1, 2]);
  } finally { db.close(); }
});

test('C · a source trashed, expired or unpinned after approval stops the publish; after publication it leaves the next retrieval, and no snapshot brings it back', async () => {
  const db = freshDb();
  try {
    const uid = await approved(db);
    const changes: Array<[string, string, string]> = [
      ['the file is trashed', "UPDATE data_room_files SET removed_at = '2026-12-01 00:00:00' WHERE id = 401", 'UPDATE data_room_files SET removed_at = NULL WHERE id = 401'],
      ['the file has expired', "UPDATE data_room_files SET access_expires_at = '2026-01-01 00:00:00' WHERE id = 401", 'UPDATE data_room_files SET access_expires_at = NULL WHERE id = 401'],
      ['the evidence is unpinned', "UPDATE raise_evidence_items SET state = 'unpinned' WHERE uid = 'e-revenue'", "UPDATE raise_evidence_items SET state = 'pinned' WHERE uid = 'e-revenue'"],
    ];
    for (const [what, change, undo] of changes) {
      db.exec(change);
      const was = image(db);
      const out = await publish(db, uid);
      assert.deepEqual([out.status, out.body.error], [409, 'release_not_ready'], `${what}: ${out.text}`);
      assert.deepEqual(out.body.blocking, ['sources_current'], what);
      assert.deepEqual(image(db), was, `${what}: nothing is written`);
      db.exec(undo);
    }
    ok(await publish(db, uid), 201);
    const dealId = Number(row(db, 'SELECT deal_id AS n FROM deal_preparations WHERE uid = ?', uid).n);
    const kinds = async () => ok(await retrieve(db, IVY, dealId)).body.view.content.evidence.map((e: any) => e.kind);
    assert.deepEqual(await kinds(), ['data_room_file', 'raise_evidence_item']);
    for (const [what, change, undo] of changes) {
      db.exec(change);
      assert.equal((await kinds()).length, 1, `${what}: the released package no longer delivers it`);
      db.exec(undo);
    }
    db.exec("UPDATE data_room_grants SET status = 'revoked' WHERE id = 601");
    assert.deepEqual(await kinds(), [], 'a revoked room grant withholds the whole package');
  } finally { db.close(); }
});

test('D · a failed, then unknown, notice leaves the release published and says so; a retry repairs only the delivery and nothing is duplicated', async () => {
  const db = freshDb();
  try {
    const { uid, dealId } = await released(db);
    const press = { recipients: [IVY, IAN], operation_key: key('nt') };
    const notice = () => call(db, SUPER, `${ADMIN}/${uid}/notices`, { body: press });
    const dispatch = (o: Opts = {}, body = {}) => call(db, SUPER, `${ADMIN}/${uid}/notices/dispatch`, { body, ...o });
    ok(await notice(), 201);
    ok(await notice());
    assert.equal(count(db, 'deal_release_notice_intents'), 2, 'a repeated press adds no intent');
    const settled = image(db, ['deals', 'deal_preparations', 'deal_preparation_releases', 'deal_preparation_reviews', 'deal_invitations', 'commitments']);

    // The platform's own notifier cannot write its inbox: it swallows the error, so the store must not read that as sent.
    db.exec("CREATE TRIGGER inbox_down BEFORE INSERT ON notifications_inbox BEGIN SELECT RAISE(ABORT, 'inbox down'); END");
    const failed = ok(await dispatch()).body;
    assert.deepEqual(failed.results.map((r: any) => r.state), ['failed', 'failed']);
    const shown = ok(await call(db, REVIEWER, `${ADMIN}/${uid}/reviews`)).body;
    assert.deepEqual(shown.deliveries.map((d: any) => [d.state, d.has_provider_ref]), [['failed', false], ['failed', false]]);
    assert.equal(ok(await retrieve(db, IVY, dealId)).body.projection, 'investor', 'the release is live whatever the notice did');
    db.exec('DROP TRIGGER inbox_down');

    // One recipient's outcome is lost between the claim and the answer: it is `unknown`, and only an explicit retry resends it.
    db.exec(`UPDATE deal_release_notice_intents SET state = 'unknown', attempts = attempts + 1 WHERE recipient_user_id = ${IAN}`);
    assert.deepEqual(ok(await dispatch()).body.results.map((r: any) => [r.recipient_user_id, r.state]), [[IVY, 'accepted']]);
    assert.equal(count(db, 'notifications_inbox'), 1);
    assert.deepEqual(ok(await dispatch({}, { retry_unknown: true })).body.results.map((r: any) => [r.recipient_user_id, r.state]), [[IAN, 'accepted']]);
    assert.deepEqual(ok(await dispatch({}, { retry_unknown: true })).body.results, [], 'an accepted notice is not sent again');
    assert.equal(count(db, 'notifications_inbox'), 2, 'one notice each');
    for (const n of db.prepare('SELECT * FROM notifications_inbox').all()) {
      for (const secret of [TITLE, STORY, '1234567', ...SOURCE_NAMES]) assert.ok(!JSON.stringify(n).includes(secret), `the notice names ${secret}`);
    }
    assert.deepEqual(image(db, Object.keys(settled)), settled, 'no delivery touched the deal, the release, an invitation or money');
  } finally { db.close(); }
});

test('E · withdrawal and archive end distribution; a commitment, signed paper and the round stage are untouched and stay with whoever holds them', async () => {
  for (const [action, state] of [['withdraw', 'withdrawn'], ['archive', 'archived']]) {
    const db = freshDb();
    try {
      const { uid, dealId, release_uid } = await released(db);
      db.exec(`INSERT INTO commitments (id, deal_id, investor_user_id, amount, status, created_at) VALUES (901, ${dealId}, ${IVY}, 50000, 'confirmed', '2026-12-01 09:00:00');
        INSERT INTO legal_documents (id, deal_id, type, status) VALUES (31, ${dealId}, 'subscription', 'signed')`);
      const listed = async (who: number) => ok(await call(db, who, '/api/deals')).body.map((d: any) => Number(d.id));
      assert.deepEqual([await listed(IVY), await listed(IAN), await listed(UNA)], [[dealId], [dealId], []], 'an invited release is listed only to the people on it (#5458)');
      const history = ['deals', 'commitments', 'legal_documents', 'deal_preparation_reviews', 'deal_preparation_revisions'];
      const was = image(db, history);
      ok(await call(db, SUPER, `${ADMIN}/${uid}/end`, { body: { action, release_uid, reason: 'The round is paused.', operation_key: key('en') } }));

      assert.equal(row(db, 'SELECT publication_state AS s FROM deal_preparations WHERE uid = ?', uid).s, state);
      assert.deepEqual(image(db, history), was, `${action} rewrites no deal, commitment, document, review or revision`);
      for (const who of [IVY, IAN, UNA]) assert.equal((await retrieve(db, who, dealId)).status, 404, `${action}: the package is no longer served to ${who}`);
      assert.deepEqual([await listed(IVY), await listed(IAN), await listed(UNA)], [[dealId], [dealId], []], 'it stays with its people: ending a release keeps its invitations (D5458-p9)');
      const ian = ok(await call(db, IAN, '/api/deals'));
      assert.equal(ian.body[0].nda_required, true);
      for (const term of [STORY, '1234567', '50000']) assert.ok(!ian.text.includes(term), `${action}: the list shows ${term} to an investor without the NDA`);
      const held = ok(await call(db, IVY, `/api/deals/${dealId}`)).body;
      assert.equal(Number(held.id), dealId);
      assert.equal((await call(db, UNA, `/api/deals/${dealId}`)).status, 403);
      assert.deepEqual(await publish(db, uid).then((r) => r.body.error), 'revision_already_released', 'the ended revision is not republished');
    } finally { db.close(); }
  }
});

// --------------------------------------------------------------------------------------------------------- negatives

/** Each release action's request, valid for this deployment at the moment it is built. */
function presses(db: DatabaseSync, uid: string, release_uid = 'no-such-release') {
  const revision_uid = working(db, uid);
  return {
    detail: { path: `/${uid}` }, revisions: { path: `/${uid}/revisions` }, reviews: { path: `/${uid}/reviews` },
    preview: { path: `/${uid}/preview?audience=nda_authorised&which=live` },
    save: { path: `/${uid}`, method: 'PATCH', body: { expected_revision: lock(db, uid), operation_key: key('sv'), changes: { title: 'Taken over' } } },
    submit: { path: `/${uid}/submit`, body: { expected_revision: lock(db, uid), operation_key: key('su') } },
    review: { path: `/${uid}/review`, body: { decision: 'approve', revision_uid, operation_key: key('rv') } },
    reopen: { path: `/${uid}/reopen`, body: { revision_uid, reason: 'Again.', operation_key: key('ro') } },
    publish: { path: `/${uid}/publish`, body: { revision_uid, operation_key: key('pb') } },
    end: { path: `/${uid}/end`, body: { action: 'withdraw', release_uid, reason: 'Stop.', operation_key: key('en') } },
    notices: { path: `/${uid}/notices`, body: { recipients: [IVY], operation_key: key('nt') } },
    dispatch: { path: `/${uid}/notices/dispatch`, body: {} },
  } as Record<string, { path: string; method?: string; body?: unknown }>;
}
const READS = ['detail', 'revisions', 'reviews', 'preview'];

test('N1 · from another deployment every route answers as if the preparation did not exist, and nothing is written', async () => {
  const db = freshDb();
  try {
    const stages: Array<[string, () => Promise<{ uid: string; release_uid?: string }>]> = [
      ['draft', async () => ({ uid: await draft(db) })],
      ['in review', async () => { const uid = String(row(db, 'SELECT uid FROM deal_preparations').uid); ok(await submit(db, uid)); return { uid }; }],
      ['approved', async () => { const uid = String(row(db, 'SELECT uid FROM deal_preparations').uid); ok(await review(db, uid)); return { uid }; }],
      ['published', async () => { const uid = String(row(db, 'SELECT uid FROM deal_preparations').uid); const p = ok(await publish(db, uid), 201); return { uid, release_uid: p.body.release_uid }; }],
    ];
    for (const [stage, enter] of stages) {
      const { uid, release_uid } = await enter();
      const was = image(db);
      const here = presses(db, uid, release_uid);
      for (const [name, req] of Object.entries(here)) {
        const env = { BRANCH_CODE: 'north' };
        const other = await call(db, SUPER, `${ADMIN}${req.path}`, { ...req, env });
        const missing = await call(db, SUPER, `${ADMIN}${req.path.replace(uid, '00000000-0000-4000-8000-000000000000')}`, { ...req, env });
        assert.equal(other.status, 404, `${stage} ${name}: ${other.text}`);
        assert.equal(other.text, missing.text, `${stage} ${name}: the answer says the preparation exists`);
      }
      assert.deepEqual(image(db), was, `${stage}: another deployment wrote something`);
      const queue = ok(await call(db, SUPER, ADMIN, { env: { BRANCH_CODE: 'north' } }));
      assert.ok(!queue.text.includes(uid), `${stage}: the other deployment's queue lists it`);
    }
  } finally { db.close(); }
});

test('N2 · a partner, an investor, a founder and no session are refused on every admin route; a frozen admin reads and writes nothing', async () => {
  const db = freshDb();
  try {
    const { uid, release_uid } = await released(db);
    db.exec(`INSERT INTO admin_notices (uid, user_id, kind, subject, body, respond_by, status) VALUES ('n-1', ${FROZEN}, 'other', 'Synthetic', 'Synthetic', '2026-12-01 00:00:00', 'overdue')`);
    const all = { ...presses(db, uid, release_uid), queue: { path: '' }, projects: { path: '/pickers/projects' }, leads: { path: '/pickers/leads' }, investors: { path: '/pickers/investors' },
      create: { path: '', body: { company_id: 71, project_id: 11, operation_key: key('cr'), content: { title: 'x' } } } } as Record<string, any>;
    const was = image(db);
    for (const who of [PARTNER, IVY, FAY, null]) {
      for (const [name, req] of Object.entries(all)) {
        const r = await call(db, who, `${ADMIN}${req.path}`, req);
        assert.equal(r.status, who === null ? 401 : 403, `${who} ${name}: ${r.status} ${r.text}`);
        for (const s of [TITLE, STORY, NOTE, release_uid]) assert.ok(!r.text.includes(s), `${who} ${name} names ${s}`);
      }
    }
    for (const [name, req] of Object.entries(all)) {
      const read = req.body === undefined;
      const r = await call(db, FROZEN, `${ADMIN}${req.path}`, req);
      assert.equal(r.status, read ? 200 : 423, `frozen admin ${name}: ${r.status} ${r.text}`);
    }
    assert.deepEqual(image(db), was);
    assert.ok(READS.every((n) => all[n].body === undefined));
  } finally { db.close(); }
});

// ------------------------------------------------------------------------------------------------------------ faults

/** A binding that records each statement's SQL and hands every batch to `onBatch`. */
function watched(db: DatabaseSync, onBatch: (list: any[], run: () => Promise<any>) => Promise<any>) {
  const DB: any = onStatements(d1Over(db), (sql: string, st: any) => { st.sql = sql; });
  const batch = DB.batch;
  DB.batch = (list: any[]) => onBatch(list, () => batch(list));
  return DB;
}

/** Every action that writes a batch, each with the state it starts from and its request. */
const ACTIONS: Array<[string, (db: DatabaseSync) => Promise<{ who: number; path: string; method?: string; body: any; done: number }>]> = [
  ['create', async () => ({ who: AUTHOR, path: '', done: 201, body: { company_id: 70, project_id: 10, operation_key: key('cr'), content: TERMS } })],
  ['save', async (db) => { const uid = await draft(db); return { who: AUTHOR, path: `/${uid}`, method: 'PATCH', done: 200, body: { expected_revision: lock(db, uid), operation_key: key('sv'), changes: { title: 'Second title' } } }; }],
  ['submit', async (db) => { const uid = await draft(db); return { who: AUTHOR, path: `/${uid}/submit`, done: 200, body: { expected_revision: lock(db, uid), operation_key: key('su') } }; }],
  ['approve', async (db) => { const uid = await draft(db); ok(await submit(db, uid)); return { who: REVIEWER, path: `/${uid}/review`, done: 200, body: { decision: 'approve', revision_uid: working(db, uid), operation_key: key('rv') } }; }],
  ['request changes', async (db) => { const uid = await draft(db); ok(await submit(db, uid)); return { who: REVIEWER, path: `/${uid}/review`, done: 200, body: { decision: 'request_changes', reason: 'Say more.', revision_uid: working(db, uid), operation_key: key('rv') } }; }],
  ['reopen', async (db) => { const uid = await approved(db); return { who: REVIEWER, path: `/${uid}/reopen`, done: 200, body: { revision_uid: working(db, uid), reason: 'One more change.', operation_key: key('ro') } }; }],
  ['publish', async (db) => { const uid = await approved(db); return { who: SUPER, path: `/${uid}/publish`, done: 201, body: { revision_uid: working(db, uid), operation_key: key('pb') } }; }],
  ['withdraw', async (db) => { const r = await released(db); return { who: SUPER, path: `/${r.uid}/end`, done: 200, body: { action: 'withdraw', release_uid: r.release_uid, reason: 'Paused.', operation_key: key('en') } }; }],
  ['notice', async (db) => { const r = await released(db); return { who: SUPER, path: `/${r.uid}/notices`, done: 201, body: { recipients: [IVY, IAN], operation_key: key('nt') } }; }],
];

test('F1 · a failure at any one statement of an action undoes all of it, the answer never claims success, and the same key then succeeds', async () => {
  const sizes: Record<string, number> = {};
  for (const [name, enter] of ACTIONS) {
    const db = freshDb();
    try {
      const act = await enter(db);
      const was = image(db);
      let size = 0;
      for (let at = 0; at === 0 || at < size; at += 1) {
        const DB = watched(db, (list, run) => {
          size = list.length;
          list[at] = { ...list[at], runSync: () => { throw new Error('injected write failure'); } };
          return run();
        });
        const r = await call(db, act.who, `${ADMIN}${act.path}`, { ...act, DB });
        assert.equal(r.status, 503, `${name} statement ${at}: ${r.status} ${r.text}`);
        assert.deepEqual(image(db), was, `${name} statement ${at}: a part of the action survived`);
      }
      assert.ok(size >= 3, `${name}: its writes are one batch, of ${size}`);
      sizes[name] = size;
      ok(await call(db, act.who, `${ADMIN}${act.path}`, act), act.done);
      assert.notDeepEqual(image(db), was, `${name}: the retry took effect`);
    } finally { db.close(); }
  }
  assert.deepEqual(Object.keys(sizes), ACTIONS.map(([n]) => n));
});

test('F2 · a commit whose answer is lost is reported from the ledger, and a retry under the same key adds nothing', async () => {
  for (const [name, enter] of ACTIONS) {
    const db = freshDb();
    try {
      const act = await enter(db);
      const DB = watched(db, async (_list, run) => { await run(); throw new Error('the answer was lost'); });
      const lost = await call(db, act.who, `${ADMIN}${act.path}`, { ...act, DB });
      const landed = image(db);
      assert.ok([act.done, 503].includes(lost.status), `${name}: ${lost.status} ${lost.text}`);
      const retry = ok(await call(db, act.who, `${ADMIN}${act.path}`, act));
      assert.equal(retry.body.replayed, true, `${name}: the retry found the committed action`);
      assert.deepEqual(image(db), landed, `${name}: the retry wrote something`);
    } finally { db.close(); }
  }
});

test('F3 · when any one read behind publish fails, it refuses with nothing written; only the read of its own outcome can fail after it lands, and then the same key finds it', async () => {
  const db = freshDb();
  try {
    const uid = await approved(db);
    const was = image(db);
    const revision_uid = working(db, uid);
    const operation_key = key('pb');
    let reads: string[] = [];
    let failAt = -1;
    const probe = async () => {
      reads = [];
      const DB = onStatements(d1Over(db), (sql: string, st: any) => {
        for (const m of ['all', 'first']) {
          const real = st[m];
          st[m] = async (...a: any[]) => { reads.push(sql.replace(/\s+/g, ' ')); if (reads.length - 1 === failAt) throw new Error('injected read failure'); return real(...a); };
        }
      });
      db.exec('SAVEPOINT probe');
      const r = await call(db, SUPER, `${ADMIN}/${uid}/publish`, { body: { revision_uid, operation_key }, DB });
      const now = image(db);
      const failed = reads[failAt];
      const retry = await call(db, SUPER, `${ADMIN}/${uid}/publish`, { body: { revision_uid, operation_key } });
      const settled = image(db);
      db.exec('ROLLBACK TO probe; RELEASE probe');
      return { r, now, failed, retry, settled };
    };
    const healthy = await probe();
    assert.equal(healthy.r.status, 201, healthy.r.text);
    const total = reads.length;
    // The facts a release rests on. A failure of any of these reads must refuse. (`admin_notices` is not one: D135
    // records in `src/auth.ts` that an unreadable notice table is not a freeze.)
    const GUARDS = ['deal_preparations', 'deal_preparation_revisions', 'deal_preparation_releases', 'deal_preparation_reviews', 'deal_release_operations', 'projects', 'company_profiles',
      'data_room_files', 'raise_evidence_items', 'data_room_grants', 'super_admins', 'users'];
    const refused = new Set<string>();
    let landedUnanswered = 0;
    for (failAt = 0; failAt < total; failAt += 1) {
      const { r, now, failed, retry, settled } = await probe();
      const guard = GUARDS.find((t) => new RegExp(`(FROM|JOIN) ${t}\\b`).test(failed));
      if (r.status === 201) {
        assert.equal(guard, undefined, `published although this read failed: ${failed}`);
        continue;
      }
      assert.ok(r.status >= 400, `${r.status} ${r.text}`);
      if (JSON.stringify(now) !== JSON.stringify(was)) {
        // The release committed and the ledger read that would have said so failed: never a claim that nothing happened.
        landedUnanswered += 1;
        assert.match(failed, /FROM deal_release_operations/);
        assert.doesNotMatch(r.text, /[Nn]othing/, r.text);
        assert.deepEqual([retry.status, retry.body.replayed], [200, true], retry.text);
        assert.deepEqual(settled, now, 'the retry wrote something');
        continue;
      }
      assert.equal(retry.status, 201, `the same key publishes once the read works: ${retry.text}`);
      if (guard) refused.add(guard);
    }
    assert.equal(landedUnanswered, 1, 'exactly one read follows the commit');
    for (const t of ['deal_preparations', 'deal_preparation_revisions', 'deal_preparation_reviews', 'projects', 'data_room_files', 'raise_evidence_items', 'users', 'super_admins']) {
      assert.ok(refused.has(t), `no failed read of ${t} was exercised; the probe has gone blind`);
    }
  } finally { db.close(); }
});

// --------------------------------------------------------------------------------------------- clock, cost, manual-only

test('T1 · a package file that expires at the end of the year is delivered in its last second and not in the next', async () => {
  const db = freshDb();
  try {
    const { dealId } = await released(db);
    db.exec("UPDATE data_room_files SET access_expires_at = '2027-12-31 23:59:59' WHERE id = 401");
    const kinds = async (iso: string) => {
      mock.timers.enable({ apis: ['Date'], now: Date.parse(iso) });
      try { return ok(await retrieve(db, IVY, dealId)).body.view.content.evidence.map((e: any) => e.kind); } finally { mock.timers.reset(); }
    };
    assert.deepEqual(await kinds('2027-12-31T23:59:58.000Z'), ['data_room_file', 'raise_evidence_item']);
    assert.deepEqual(await kinds('2027-12-31T23:59:59.000Z'), ['raise_evidence_item'], 'at the instant of expiry it is withheld');
    assert.deepEqual(await kinds('2028-01-01T00:00:00.000Z'), ['raise_evidence_item']);
  } finally { db.close(); }
});

test('P1 · the queue costs the same number of statements at 5 and at 125 drafts, and every draft is reachable by cursor', async () => {
  const db = freshDb();
  try {
    const cost: number[] = [];
    let made = 0;
    for (const target of [5, 125]) {
      for (; made < target; made += 1) {
        db.exec(`INSERT INTO projects (id, name, company_id) VALUES (${1000 + made}, 'Venture ${made}', 70)`);
        ok(await call(db, AUTHOR, ADMIN, { body: { company_id: 70, project_id: 1000 + made, operation_key: key('cr'), content: { title: `Draft ${made}` } } }), 201);
      }
      let ran = 0;
      const DB = onStatements(d1Over(db), (_sql: string, st: any) => {
        for (const m of ['all', 'first', 'run']) { const real = st[m]; st[m] = async (...a: any[]) => { ran += 1; return real(...a); }; }
      });
      const page = ok(await call(db, AUTHOR, `${ADMIN}?limit=25`, { DB })).body;
      cost.push(ran);
      assert.equal(page.total, target);
      const seen = new Set<string>(page.items.map((i: any) => i.uid));
      let cursor = page.next_cursor;
      for (let n = 0; cursor && n < 20; n += 1) {
        const next = ok(await call(db, AUTHOR, `${ADMIN}?limit=25&cursor=${encodeURIComponent(cursor)}`)).body;
        for (const i of next.items) { assert.ok(!seen.has(i.uid), 'a draft is listed twice'); seen.add(i.uid); }
        cursor = next.next_cursor;
      }
      assert.equal(seen.size, target, 'every draft is reachable');
    }
    assert.equal(cost[0], cost[1], `the page cost ${cost[0]} statements at 5 drafts and ${cost[1]} at 125`);
  } finally { db.close(); }
});

test('M1 · manual only: every journey above ran with no AI binding and made no outbound request', async () => {
  const db = freshDb();
  try {
    const from = outbound;
    await released(db);
    assert.equal(outbound, from, 'the workflow called out');
  } finally { db.close(); }
});
