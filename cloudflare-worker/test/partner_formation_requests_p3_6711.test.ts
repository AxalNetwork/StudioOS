/**
 * D6711 part 3 (#6711, P3 of #6680) — a partner firm's follow-through on its
 * requests to the founder (routes/partner_formation_requests.ts), on the full
 * migrated schema: the read with each answer under its consent and in the
 * access log, then accept, return and cancel through D6695's writers.
 *
 * Every firm, person and document is made up.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/partner_formation_requests_p3_6711.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import partnerFormation from '../src/routes/partner_formation.ts';
import partnerFormationRequests, { mount } from '../src/routes/partner_formation_requests.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { offerCase } from '../src/services/formationAssignments.ts';
import { answerRequest, openRequest } from '../src/services/formationRequests.ts';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { formationScreeningFixture } from './_formation_screening_fixture.mjs';
import { d1Over } from './_d1_sqlite.mjs';

const SECRET = 'fixture-only-partner-formation-key-6711-p3';
const ADMIN = 1, FOUNDER = 10, MEMBER_A = 21, MEMBER_B = 22, COLLEAGUE_A = 23, OUTSIDER = 24;
const A = 1, B = 2;
const FIRM_A = 101;

const app = new Hono<any>();
app.route('/p', partnerFormation);
app.route('/p', partnerFormationRequests);
app.onError((e, c) => c.json({ error: e.message }, (AUTH_ERROR_STATUSES[e.message] || 500) as any));

function fixture(envExtra: Record<string, unknown> = { FORMATION_PARTNER_ACCESS_ENABLED: 'true' }) {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  const user = db.prepare('INSERT INTO users (id, role, name, email, is_active, founder_id) VALUES (?, ?, ?, ?, 1, ?)');
  user.run(ADMIN, 'admin', 'Case Owner', 'owner@example.test', null);
  user.run(FOUNDER, 'founder', 'Founder Person', 'founder@example.test', 100);
  user.run(MEMBER_A, 'partner', 'Firm A staff', 'a@example.test', null);
  user.run(MEMBER_B, 'partner', 'Firm B staff', 'b@example.test', null);
  user.run(COLLEAGUE_A, 'partner', 'Firm A colleague', 'a2@example.test', null);
  user.run(OUTSIDER, 'partner', 'No firm', 'none@example.test', null);
  db.exec(`DELETE FROM super_admins;
    INSERT INTO formation_catalogue_versions (id, version) VALUES (901, 901);
    INSERT INTO formation_jurisdictions (id, version_id, country) VALUES (901, 901, 'DE');
    INSERT INTO formation_entity_forms (id, version_id, jurisdiction_id, form_key, label) VALUES (901, 901, 901, 'gmbh_fixture', 'Example form');
    INSERT INTO formation_cases (id, uid, user_id, intent, project_id, track, stage, waiting_on, hq_owner_user_id, form_key, catalogue_version_id)
      VALUES (1, 'fc', ${FOUNDER}, 'convert_project', 1, 'v2', 'details', 'founder', ${ADMIN}, 'gmbh_fixture', 901),
             (2, 'fc2', ${FOUNDER}, 'new_company', NULL, 'v2', 'details', 'founder', ${ADMIN}, 'gmbh_fixture', 901);
    INSERT INTO documents (id, project_id, title, doc_type, status) VALUES (601, 1, 'Founder upload', 'other', 'signed');`);
  for (const [id, uid] of [[A, 'fp_a'], [B, 'fp_b']] as const) {
    db.prepare('INSERT INTO partners (id, name, email) VALUES (?, ?, ?)').run(100 + id, `Firm ${uid}`, `${uid}@example.test`);
    db.prepare("INSERT INTO formation_partners (id, uid, partner_id, status, dpa_signed_on, restricted_places_json) VALUES (?, ?, ?, 'verified', '2026-01-01', '[]')").run(id, uid, 100 + id);
    db.prepare("INSERT INTO formation_partner_coverage (formation_partner_id, country, form_key, service, priority, is_on) VALUES (?, 'DE', 'gmbh_fixture', 'formation', 100, 1)").run(id);
    db.prepare("INSERT INTO formation_partner_credentials (formation_partner_id, country, licence_type, licence_number, regulator, valid_until) VALUES (?, 'DE', 'Example', 'X-1', 'Example regulator', '2099-12-31')").run(id);
  }
  db.exec(`INSERT INTO formation_partner_members (formation_partner_id, user_id, role)
    VALUES (${A}, ${MEMBER_A}, 'staff'), (${B}, ${MEMBER_B}, 'staff'), (${A}, ${COLLEAGUE_A}, 'staff');`);
  const tokens = formationScreeningFixture(db, 1);
  formationScreeningFixture(db, 2);
  db.exec("UPDATE formation_case_people SET residence_country = 'DE', nationality = 'DE', date_of_birth = '1980-01-01'");
  const env = { TOKENS: tokens, DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development', ...envExtra } as any;
  const one = (sql: string, ...args: any[]) => ({ ...db.prepare(sql).get(...args) }) as any;
  const count = (sql: string, ...args: any[]) => Number(one(sql, ...args).n);
  async function call(method: string, path: string, who: number, body?: any) {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + await new SignJWT({ user_id: who }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET)),
    };
    const res = await app.request('/p' + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }, env);
    const text = await res.text();
    let parsed: any = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = { unparsed: text }; }
    return { status: res.status, text, body: parsed };
  }
  const admin = { id: ADMIN, role: 'admin', email: 'owner@example.test' } as any;
  async function offer(uid: string, firm: string) {
    const r = await offerCase(env, admin, uid, { formation_partner_uid: firm });
    assert.equal(r.ok, true, JSON.stringify(r));
    return (r as any).assignment as string;
  }
  const consent = (partnerId: number, scope: string) => db.prepare(
    `INSERT INTO formation_case_consents (case_id, kind, partner_id, scope, text_hash, lawful_basis_key, given_by) VALUES (1, 'share_with_partner', ?, ?, 'fixture', 'test', ?)`,
  ).run(partnerId, scope, FOUNDER);
  const noticed = (partnerId: number) => db.exec(`UPDATE formation_case_people SET notice_sent_at = '2026-11-27 00:00:00', notice_partner_id = ${partnerId} WHERE case_id = 1`);
  /** Firm A accepts case fc. */
  async function accepted() {
    const a1 = await offer('fc', 'fp_a');
    const r = await call('POST', `/offers/${a1}/accept`, MEMBER_A);
    assert.equal(r.status, 200, r.text);
    noticed(FIRM_A);
  }
  /** A request asked of the founder on case `caseId` by `by` (a partner, or HQ). */
  async function ask(kind: string, title: string, by = MEMBER_A, party: 'partner' | 'hq' = 'partner', caseId = 1) {
    const r = await openRequest(env, caseId, { askedOf: 'founder', kind, title, ...(kind === 'approval' ? { boundSha256: 'a'.repeat(64) } : {}) },
      { party, userId: by, email: null });
    assert.equal(r.ok, true, JSON.stringify(r));
    return (r as any).request as { id: number; uid: string };
  }
  const answer = async (id: number, input: Record<string, unknown>) => {
    const r = await answerRequest(env, id, input, { party: 'founder', userId: FOUNDER });
    assert.equal(r.ok, true, JSON.stringify(r));
  };
  return { db, env, one, count, call, offer, consent, accepted, ask, answer };
}

const ok = (r: { status: number; text: string; body: any }) => { assert.equal(r.status, 200, r.text); return r.body; };
const refused = (r: { status: number; text: string; body: any }, status: number, code: string) => {
  assert.equal(r.status, status, r.text);
  assert.equal(r.body.error, code, r.text);
  assert.equal(typeof r.body.message, 'string');
};
const byTitle = (list: any[], title: string) => list.find((q) => q.title === title);

test('the routes mount under /api/partner/formation and answer 404 partner_formation_off unless switched on, and on a branch', async () => {
  assert.equal(mount.path, '/api/partner/formation');
  for (const extra of [{}, { FORMATION_PARTNER_ACCESS_ENABLED: 'false' }, { FORMATION_PARTNER_ACCESS_ENABLED: 'true', BRANCH_CODE: 'acme' }]) {
    const { call, ask, count } = fixture(extra);
    const q = await ask('answer', 'Trade name');
    for (const [m, p] of [['GET', '/cases/fc/requests'], ...['accept', 'return', 'cancel'].map((d) => ['POST', `/cases/fc/requests/${q.uid}/${d}`])]) {
      refused(await call(m, p, MEMBER_A, m === 'POST' ? { reason: 'x' } : undefined), 404, 'partner_formation_off');
    }
    assert.equal(count("SELECT COUNT(*) n FROM formation_case_requests WHERE state = 'open'"), 1);
  }
});

test("firm B, outsiders and the founder get 404 on firm A's case; an unanswered offer is 403; another firm's or HQ's request is not found", async () => {
  const { call, offer, ask, one } = fixture();
  const pending = await offer('fc', 'fp_a');
  refused(await call('GET', '/cases/fc/requests', MEMBER_A), 403, 'offer_not_accepted');
  ok(await call('POST', `/offers/${pending}/accept`, MEMBER_A));
  const mine = await ask('answer', 'Trade name');
  const hqs = await ask('answer', 'HQ question', ADMIN, 'hq');
  for (const who of [MEMBER_B, OUTSIDER, FOUNDER]) {
    refused(await call('GET', '/cases/fc/requests', who), 404, 'case_not_found');
    refused(await call('POST', `/cases/fc/requests/${mine.uid}/cancel`, who), 404, 'case_not_found');
  }
  // Firm B on its own case cannot reach firm A's request through it.
  const b2 = await offer('fc2', 'fp_b');
  ok(await call('POST', `/offers/${b2}/accept`, MEMBER_B));
  assert.deepEqual(ok(await call('GET', '/cases/fc2/requests', MEMBER_B)).requests, []);
  refused(await call('POST', `/cases/fc2/requests/${mine.uid}/cancel`, MEMBER_B), 404, 'request_not_found');
  // HQ's request on firm A's own case is not the firm's.
  const list = ok(await call('GET', '/cases/fc/requests', MEMBER_A)).requests;
  assert.deepEqual(list.map((q: any) => q.uid), [mine.uid]);
  refused(await call('POST', `/cases/fc/requests/${hqs.uid}/cancel`, MEMBER_A), 404, 'request_not_found');
  assert.equal(one('SELECT state FROM formation_case_requests WHERE uid = ?', hqs.uid).state, 'open');
  assert.equal(one('SELECT state FROM formation_case_requests WHERE uid = ?', mine.uid).state, 'open');
});

test('without the consent its kind needs an answer is withheld by scope; unanswered is null; only returned answers are logged', async () => {
  const { call, accepted, ask, answer, db } = fixture();
  await accepted();
  const text = await ask('answer', 'Trade name');
  const doc = await ask('document', 'Shareholder list');
  const who = await ask('identity', 'Director identity');
  await ask('answer', 'Still open');
  await answer(text.id, { text: 'Example Trading' });
  await answer(doc.id, { text: 'Attached.', documentId: 601 });
  await answer(who.id, { text: 'Passport checked in person.' });

  const list = ok(await call('GET', '/cases/fc/requests', MEMBER_A)).requests;
  assert.equal(list.length, 4);
  assert.equal(byTitle(list, 'Trade name').answer.text, 'Example Trading');
  assert.deepEqual(byTitle(list, 'Shareholder list').answer, { withheld: 'consent_required', scope: 'documents', cross_border: false });
  assert.deepEqual(byTitle(list, 'Director identity').answer, { withheld: 'consent_required', scope: 'people', cross_border: false });
  assert.equal(byTitle(list, 'Still open').answer, null);
  assert.equal(byTitle(list, 'Trade name').asked_by_me, true);
  const raw = JSON.stringify(list);
  for (const s of ['Attached.', 'Passport checked']) assert.equal(raw.includes(s), false, `withheld answer leaks ${s}`);
  // The documents id as a value of its own, not three digits inside a random 32-hex uid (which
  // made a bare includes('601') fail about one run in fifty).
  assert.doesNotMatch(raw, /(?<![\w.-])601(?![\w.])/, 'withheld answer leaks the documents id 601');
  assert.deepEqual(db.prepare('SELECT what FROM formation_case_access_log WHERE case_id = 1 ORDER BY id').all().map((r: any) => r.what), ['answers']);

  // Nothing answered yet on a fresh fixture: nothing is logged.
  const fresh = fixture();
  await fresh.accepted();
  await fresh.ask('answer', 'Open');
  ok(await fresh.call('GET', '/cases/fc/requests', MEMBER_A));
  assert.equal(fresh.count('SELECT COUNT(*) n FROM formation_case_access_log'), 0);
});

test('with the consents the answers carry the case-document uid and the identity text, and each kind read is logged', async () => {
  const { call, accepted, ask, answer, consent, db, one } = fixture();
  await accepted();
  consent(FIRM_A, 'people'); consent(FIRM_A, 'documents');
  const doc = await ask('document', 'Shareholder list');
  const who = await ask('identity', 'Director identity');
  await answer(doc.id, { text: 'Attached.', documentId: 601 });
  const appr = await ask('approval', 'Approve the hash');
  await answer(appr.id, { sha256: 'a'.repeat(64) });
  await answer(who.id, { text: 'Passport checked in person.' });
  const caseDoc = one('SELECT uid FROM formation_case_documents WHERE case_id = 1 AND document_id = 601').uid;
  const list = ok(await call('GET', '/cases/fc/requests', MEMBER_A)).requests;
  assert.equal(byTitle(list, 'Shareholder list').answer.document, caseDoc);
  assert.equal(byTitle(list, 'Shareholder list').answer.text, 'Attached.');
  assert.equal(byTitle(list, 'Director identity').answer.text, 'Passport checked in person.');
  // An approval answered by its hash alone is answered, with no text: not the same as unanswered.
  assert.equal(byTitle(list, 'Approve the hash').state, 'accepted');
  assert.equal(byTitle(list, 'Approve the hash').answer.text, null);
  assert.equal(typeof byTitle(list, 'Approve the hash').answer.answered_at, 'string');
  assert.equal(JSON.stringify(list).includes('"601"') || JSON.stringify(list).includes(':601'), false, 'the raw documents id is returned');
  assert.deepEqual(db.prepare('SELECT what FROM formation_case_access_log WHERE case_id = 1 AND viewer_user_id = ? ORDER BY what').all(MEMBER_A).map((r: any) => r.what),
    ['answers', 'documents', 'people']);
});

test('accept, return and cancel go through the request writers; only the asker decides; the states and reasons hold', async () => {
  const { call, accepted, ask, answer, consent, one } = fixture();
  await accepted();
  const q = await ask('answer', 'Trade name');
  const state = (uid: string) => one('SELECT state, partner_reference, return_reason FROM formation_case_requests WHERE uid = ?', uid);

  refused(await call('POST', `/cases/fc/requests/${q.uid}/accept`, MEMBER_A), 409, 'request_not_answered');
  await answer(q.id, { text: 'Example Trading' });
  // A colleague in the same firm reads it but does not decide it.
  assert.equal(ok(await call('GET', '/cases/fc/requests', COLLEAGUE_A)).requests[0].asked_by_me, false);
  refused(await call('POST', `/cases/fc/requests/${q.uid}/accept`, COLLEAGUE_A), 403, 'not_the_asker');
  refused(await call('POST', `/cases/fc/requests/${q.uid}/return`, MEMBER_A, {}), 400, 'reason_required');
  refused(await call('POST', `/cases/fc/requests/${q.uid}/return`, MEMBER_A, { reason: 'x'.repeat(2001) }), 400, 'reason_too_long');
  refused(await call('POST', `/cases/fc/requests/${q.uid}/accept`, MEMBER_A, { partner_reference: 'R-1' }), 400, 'reference_only_on_identity');
  assert.equal(state(q.uid).state, 'answered');

  const back = ok(await call('POST', `/cases/fc/requests/${q.uid}/return`, MEMBER_A, { reason: 'Use the registered name.' }));
  assert.equal(back.request.state, 'returned');
  assert.equal(state(q.uid).return_reason, 'Use the registered name.');
  await answer(q.id, { text: 'Example Trading GmbH' });
  assert.equal(ok(await call('POST', `/cases/fc/requests/${q.uid}/accept`, MEMBER_A)).request.state, 'accepted');
  refused(await call('POST', `/cases/fc/requests/${q.uid}/cancel`, MEMBER_A), 409, 'request_closed');

  const c = await ask('answer', 'Withdrawn question');
  assert.equal(ok(await call('POST', `/cases/fc/requests/${c.uid}/cancel`, MEMBER_A)).request.state, 'cancelled');
  assert.equal(state(c.uid).state, 'cancelled');

  // An identity check is accepted with the firm's reference, and only under the people consent.
  const who = await ask('identity', 'Director identity');
  refused(await call('POST', `/cases/fc/requests/${who.uid}/accept`, MEMBER_A, { partner_reference: 'KYC-7' }), 403, 'consent_required');
  assert.equal(state(who.uid).state, 'open');
  consent(FIRM_A, 'people');
  refused(await call('POST', `/cases/fc/requests/${who.uid}/accept`, MEMBER_A, {}), 400, 'partner_reference_required');
  refused(await call('POST', `/cases/fc/requests/${who.uid}/accept`, MEMBER_A, { partner_reference: 'x'.repeat(201) }), 400, 'partner_reference_invalid');
  assert.equal(ok(await call('POST', `/cases/fc/requests/${who.uid}/accept`, MEMBER_A, { partner_reference: 'KYC-7' })).request.state, 'accepted');
  assert.equal(state(who.uid).partner_reference, 'KYC-7');
});

test('a revoked member or a closed case reaches nothing, and the firm keeps a former colleague’s request', async () => {
  const { call, accepted, ask, db, one } = fixture();
  await accepted();
  const q = await ask('answer', 'Colleague question', COLLEAGUE_A);
  db.exec(`UPDATE formation_partner_members SET revoked_at = '2026-12-01 00:00:00' WHERE user_id = ${COLLEAGUE_A}`);
  refused(await call('GET', '/cases/fc/requests', COLLEAGUE_A), 404, 'case_not_found');
  assert.deepEqual(ok(await call('GET', '/cases/fc/requests', MEMBER_A)).requests.map((r: any) => r.uid), [q.uid]);
  db.exec("UPDATE formation_cases SET closed_at = '2026-12-02 00:00:00' WHERE id = 1");
  refused(await call('GET', '/cases/fc/requests', MEMBER_A), 404, 'case_not_found');
  refused(await call('POST', `/cases/fc/requests/${q.uid}/cancel`, MEMBER_A), 404, 'case_not_found');
  assert.equal(one('SELECT state FROM formation_case_requests WHERE uid = ?', q.uid).state, 'open');
});

test('this router keeps its own switch when mounted alone', async () => {
  const alone = new Hono<any>();
  alone.route('/p', partnerFormationRequests);
  alone.onError((e, c) => c.json({ error: e.message }, (AUTH_ERROR_STATUSES[e.message] || 500) as any));
  for (const extra of [{}, { FORMATION_PARTNER_ACCESS_ENABLED: 'true', BRANCH_CODE: 'acme' }]) {
    const { env } = fixture(extra);
    const res = await alone.request('/p/cases/fc/requests', { method: 'GET' }, env);
    assert.equal(res.status, 404);
    assert.equal((await res.json() as any).error, 'partner_formation_off');
  }
});

test("only a partner's request is the firm's, and a member of two firms sees only the firm holding the case", async () => {
  const { call, accepted, ask, db, one, env } = fixture();
  await accepted();
  const mine = await ask('answer', 'Firm question');
  // The same member, asking as counsel, is not asking for the firm.
  const asCounsel = await openRequest(
    env, 1, { askedOf: 'founder', kind: 'answer', title: 'Counsel question' }, { party: 'counsel', userId: MEMBER_A, email: null });
  assert.equal(asCounsel.ok, true, JSON.stringify(asCounsel));
  // Firm B once held the case (its assignment ended) and its member asked then; MEMBER_A is also in firm B.
  db.exec(`INSERT INTO formation_case_assignments (case_id, formation_partner_id, partner_id, service, state, offered_by, offered_at, expires_at)
             VALUES (1, ${B}, 102, 'registered_agent', 'withdrawn', ${ADMIN}, '2026-11-01 00:00:00', '2026-11-08 00:00:00');
           INSERT INTO formation_partner_members (formation_partner_id, user_id, role) VALUES (${B}, ${MEMBER_A}, 'staff');`);
  const old = await ask('answer', 'Old firm question', MEMBER_B);
  const list = ok(await call('GET', '/cases/fc/requests', MEMBER_A)).requests;
  assert.deepEqual(list.map((q: any) => q.uid), [mine.uid]);
  for (const uid of [(asCounsel as any).request.uid, old.uid]) {
    refused(await call('POST', `/cases/fc/requests/${uid}/cancel`, MEMBER_A), 404, 'request_not_found');
    assert.equal(one('SELECT state FROM formation_case_requests WHERE uid = ?', uid).state, 'open');
  }
});
