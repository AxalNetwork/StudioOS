/**
 * D6711 part 2 (#6711, P3 of #6680) — the partner firms' case writes, firm
 * read and notices (routes/partner_formation.ts, services/formationPartnerWrites.ts)
 * on the full migrated schema:
 *   - the off switch and the branch refuse every new route;
 *   - firm A gets 404 on firm B's case on every write; an unanswered offer is 403;
 *   - verification needs the people consent; naming a document the documents consent;
 *   - a request goes to the founder only, of a listed kind; a note to HQ only;
 *   - a fact flag is a case event and changes no catalogue row;
 *   - filings: 'submitted' is refused without the founder's approval and the
 *     appointees' consent; 'accepted' without number, date and certificate;
 *     the company is written only when HQ confirms (D6698);
 *   - the firm reads only its own coverage and licences, without priorities;
 *   - a notice is shown and acknowledged only once sent, and only by its firm;
 *   - no route changes the form, fee lines or catalogue; no write logs a read.
 *
 * Every firm, person, licence and document is made up.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/partner_formation_p2_6711.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import partnerFormation from '../src/routes/partner_formation.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { offerCase } from '../src/services/formationAssignments.ts';
import { writeHqCase } from '../src/services/formationHqActions.ts';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { formationScreeningFixture } from './_formation_screening_fixture.mjs';
import { d1Over } from './_d1_sqlite.mjs';

const SECRET = 'fixture-only-partner-formation-key-6711-p2';
const ADMIN = 1, FOUNDER = 10, MEMBER_A = 21, MEMBER_B = 22, OUTSIDER = 24;
const A = 1, B = 2;
const FIRM_A = 101, FIRM_B = 102;
const SHA = 'a'.repeat(64), SHA2 = 'b'.repeat(64);

const app = new Hono<any>();
app.route('/p', partnerFormation);
app.onError((e, c) => c.json({ error: e.message }, (AUTH_ERROR_STATUSES[e.message] || 500) as any));

function fixture(envExtra: Record<string, unknown> = { FORMATION_PARTNER_ACCESS_ENABLED: 'true' }) {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  const user = db.prepare('INSERT INTO users (id, role, name, email, is_active, founder_id) VALUES (?, ?, ?, ?, 1, ?)');
  user.run(ADMIN, 'admin', 'Case Owner', 'owner@example.test', null);
  user.run(FOUNDER, 'founder', 'Founder Person', 'founder@example.test', 100);
  user.run(MEMBER_A, 'partner', 'Firm A staff', 'a@example.test', null);
  user.run(MEMBER_B, 'partner', 'Firm B staff', 'b@example.test', null);
  user.run(OUTSIDER, 'partner', 'No firm', 'none@example.test', null);
  db.exec(`DELETE FROM super_admins;
    INSERT INTO projects (id, name, founder_id) VALUES (1, 'Example venture', 100);
    INSERT INTO formation_catalogue_versions (id, version) VALUES (901, 901);
    INSERT INTO formation_jurisdictions (id, version_id, country) VALUES (901, 901, 'DE');
    INSERT INTO formation_entity_forms (id, version_id, jurisdiction_id, form_key, label) VALUES (901, 901, 901, 'gmbh_fixture', 'Example form');
    INSERT INTO formation_fee_lines (version_id, form_id, line_key, label, payee, collected_by, currency, amount_cents, timing)
      VALUES (901, 901, 'registry', 'Registry fee', 'Example registry', 'payee', 'EUR', NULL, 'at_formation');
    INSERT INTO formation_form_facts (version_id, form_id, fact_key, value, status, blocking) VALUES (901, 901, 'registry_fee', '100', 'provisional', 0);
    INSERT INTO formation_cases (id, uid, user_id, intent, project_id, track, stage, waiting_on, hq_owner_user_id, form_key, catalogue_version_id)
      VALUES (1, 'fc', ${FOUNDER}, 'convert_project', 1, 'v2', 'details', 'founder', ${ADMIN}, 'gmbh_fixture', 901),
             (2, 'fc2', ${FOUNDER}, 'new_company', NULL, 'v2', 'details', 'founder', ${ADMIN}, 'gmbh_fixture', 901);
    INSERT INTO documents (id, project_id, title, doc_type, status) VALUES
      (503, 1, 'HQ only', 'other', 'generated'), (504, 1, 'Pack', 'other', 'generated'), (505, 1, 'Certificate', 'other', 'generated'),
      (506, 1, 'Second pack', 'other', 'generated');`);
  for (const [id, uid] of [[A, 'fp_a'], [B, 'fp_b']] as const) {
    db.prepare('INSERT INTO partners (id, name, email) VALUES (?, ?, ?)').run(100 + id, `Firm ${uid}`, `${uid}@example.test`);
    db.prepare("INSERT INTO formation_partners (id, uid, partner_id, status, dpa_signed_on, restricted_places_json) VALUES (?, ?, ?, 'verified', '2026-01-01', '[]')").run(id, uid, 100 + id);
    db.prepare("INSERT INTO formation_partner_coverage (uid, formation_partner_id, country, form_key, service, priority, is_on) VALUES (?, ?, 'DE', 'gmbh_fixture', 'formation', 77, 1)").run(`cov_${uid}`, id);
    db.prepare("INSERT INTO formation_partner_coverage (formation_partner_id, country, form_key, service, priority, is_on) VALUES (?, 'DE', 'gmbh_fixture', 'registered_agent', 77, 1)").run(id);
    db.prepare("INSERT INTO formation_partner_credentials (uid, formation_partner_id, country, licence_type, licence_number, regulator, valid_until) VALUES (?, ?, 'DE', 'Example', ?, 'Example regulator', '2099-12-31')").run(`lic_${uid}`, id, `X-${uid}`);
  }
  db.exec(`INSERT INTO formation_partner_members (formation_partner_id, user_id, role) VALUES (${A}, ${MEMBER_A}, 'staff'), (${B}, ${MEMBER_B}, 'staff');`);
  const tokens = formationScreeningFixture(db, 1);
  formationScreeningFixture(db, 2);
  db.exec(`UPDATE formation_case_people SET residence_country = 'DE', nationality = 'DE', date_of_birth = '1980-01-01';
    UPDATE formation_case_people SET uid = 'person1' WHERE case_id = 1;
    UPDATE formation_case_people SET uid = 'person2' WHERE case_id = 2;
    INSERT INTO formation_case_documents (uid, case_id, document_id, class, visible_to)
      VALUES ('doc_hq', 1, 503, 'evidence', 'hq_only'), ('doc_pack', 1, 504, 'other', 'all'), ('doc_cert', 1, 505, 'evidence', 'hq_partner'),
             ('doc_pack2', 1, 506, 'other', 'hq_partner');`);
  db.prepare(`INSERT INTO incorporations (id, user_id, project_id, jurisdiction_id, company_name, registered_agent_name, registered_agent_address,
    amount_cents, status, paid_at, stripe_payment_intent) VALUES (1, ?, 1, 'us_de_ccorp', 'Example', 'Agent', '1 Example Way', 500, 'packet_processing', '2026-09-10', 'pi_fixture')`).run(FOUNDER);
  db.exec('INSERT INTO formation_case_orders (case_id, incorporation_id) VALUES (1, 1)');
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
  async function offer(uid: string, firm: string, service = 'formation') {
    const r = await offerCase(env, admin, uid, { formation_partner_uid: firm, service });
    assert.equal(r.ok, true, JSON.stringify(r));
    return (r as any).assignment as string;
  }
  const consent = (partnerId: number, scope: string) => db.prepare(
    `INSERT INTO formation_case_consents (case_id, kind, partner_id, scope, text_hash, lawful_basis_key, given_by) VALUES (1, 'share_with_partner', ?, ?, 'fixture', 'test', ?)`,
  ).run(partnerId, scope, FOUNDER);
  const noticed = (partnerId: number) => db.exec(`UPDATE formation_case_people SET notice_sent_at = '2026-11-27 00:00:00', notice_partner_id = ${partnerId} WHERE case_id = 1`);
  /** Firm A accepts case fc; optionally with the founder's consents for both scopes. */
  async function accepted(consents = true) {
    const a1 = await offer('fc', 'fp_a');
    const r = await call('POST', `/offers/${a1}/accept`, MEMBER_A);
    assert.equal(r.status, 200, r.text);
    noticed(FIRM_A);
    if (consents) { consent(FIRM_A, 'people'); consent(FIRM_A, 'documents'); }
  }
  return { db, env, one, count, call, offer, consent, noticed, accepted, admin };
}

const ok = (r: { status: number; text: string; body: any }) => { assert.equal(r.status, 200, r.text); return r.body; };
const refused = (r: { status: number; text: string; body: any }, status: number, code: string) => {
  assert.equal(r.status, status, r.text);
  assert.equal(r.body.error, code, r.text);
  assert.equal(typeof r.body.message, 'string');
};

const WRITES: Array<[string, string, any]> = [
  ['POST', '/cases/fc/people/person1/verification', { state: 'verified', reference: 'REF-1' }],
  ['POST', '/cases/fc/requests', { kind: 'answer', title: 'Your trade name' }],
  ['POST', '/cases/fc/notes', { text: 'For HQ.' }],
  ['POST', '/cases/fc/fact-flags', { fact_key: 'registry_fee', note: 'The registry changed its fee.' }],
  ['POST', '/cases/fc/filings', { kind: 'incorporation' }],
  ['POST', '/cases/fc/filings/nofiling/pack', { pack_document_uid: 'doc_pack', pack_sha256: SHA }],
  ['POST', '/cases/fc/filings/nofiling/events', { event: 'withdrawn', reason: 'x' }],
];

test('every part-2 route answers 404 partner_formation_off unless switched on, and on a branch', async () => {
  for (const env of [{}, { FORMATION_PARTNER_ACCESS_ENABLED: '1' }, { FORMATION_PARTNER_ACCESS_ENABLED: 'true', BRANCH_CODE: 'acme' }]) {
    const { call } = fixture(env);
    for (const [m, p, b] of [...WRITES, ['GET', '/firm', undefined], ['GET', '/notices', undefined], ['POST', '/notices/n1/acknowledge', {}]] as const) {
      refused(await call(m, p, MEMBER_A, b), 404, 'partner_formation_off');
    }
  }
});

test("firm B and outsiders get 404 on firm A's case on every write; an unanswered offer is 403; nothing is written", async () => {
  const { call, offer, accepted, count } = fixture();
  const events = () => count('SELECT COUNT(*) n FROM formation_case_events');
  const unanswered = await offer('fc2', 'fp_b');
  assert.ok(unanswered);
  await accepted();
  const before = events();
  for (const [m, p, b] of WRITES) {
    for (const who of [MEMBER_B, OUTSIDER, FOUNDER]) refused(await call(m, p, who, b), 404, 'case_not_found');
    // Firm B's own case, offered and not accepted: it knows the case, it cannot work on it.
    refused(await call(m, p.replace('/cases/fc/', '/cases/fc2/').replace('person1', 'person2'), MEMBER_B, b), 403, 'offer_not_accepted');
  }
  refused(await call('POST', '/cases/nocase/notes', MEMBER_A, { text: 'x' }), 404, 'case_not_found');
  assert.equal(events(), before);
  assert.equal(count('SELECT COUNT(*) n FROM formation_filings'), 0);
  assert.equal(count('SELECT COUNT(*) n FROM formation_case_requests'), 0);
  assert.equal(count("SELECT COUNT(*) n FROM formation_case_people WHERE verification_state <> 'unverified'"), 0);
});

test('verification needs the people consent naming this firm, a listed state and a reference', async () => {
  const { call, accepted, consent, one, count } = fixture();
  await accepted(false);
  const path = '/cases/fc/people/person1/verification';
  refused(await call('POST', path, MEMBER_A, { state: 'verified', reference: 'REF-1' }), 403, 'consent_required');
  consent(FIRM_B, 'people');
  refused(await call('POST', path, MEMBER_A, { state: 'verified', reference: 'REF-1' }), 403, 'consent_required');
  consent(FIRM_A, 'people');
  refused(await call('POST', path, MEMBER_A, { state: 'unverified', reference: 'REF-1' }), 400, 'verification_state_invalid');
  refused(await call('POST', path, MEMBER_A, { state: 'verified' }), 400, 'verification_reference_required');
  refused(await call('POST', path, MEMBER_A, { state: 'failed', reference: '  ' }), 400, 'verification_reference_required');
  refused(await call('POST', path, MEMBER_A, { state: 'verified', reference: 'x'.repeat(201) }), 400, 'verification_reference_invalid');
  refused(await call('POST', '/cases/fc/people/person2/verification', MEMBER_A, { state: 'verified', reference: 'REF-1' }), 404, 'person_not_found');
  const rev = one("SELECT revision FROM formation_case_people WHERE uid = 'person1'").revision;
  const r = ok(await call('POST', path, MEMBER_A, { state: 'verified', reference: 'REF-1' }));
  assert.deepEqual({ person: r.person, state: r.verification_state }, { person: 'person1', state: 'verified' });
  const p = one("SELECT verification_state, verification_reference, verified_by_party, verified_at, revision FROM formation_case_people WHERE uid = 'person1'");
  assert.deepEqual([p.verification_state, p.verification_reference, p.verified_by_party, p.revision], ['verified', 'REF-1', 'partner', rev]);
  assert.ok(p.verified_at);
  ok(await call('POST', path, MEMBER_A, { state: 'pending' }));
  assert.equal(one("SELECT verified_at FROM formation_case_people WHERE uid = 'person1'").verified_at, null);
  const ev = one("SELECT party, visibility, detail_json FROM formation_case_events WHERE kind = 'person_verification_recorded' ORDER BY id LIMIT 1");
  assert.deepEqual([ev.party, ev.visibility, JSON.parse(ev.detail_json).state], ['partner', 'hq_partner', 'verified']);
  assert.equal(count("SELECT COUNT(*) n FROM activity_logs WHERE action = 'formation_partner_verification' AND user_id = ?", MEMBER_A), 2);
  // The person on case fc2 was never touched.
  assert.equal(one("SELECT verification_state FROM formation_case_people WHERE uid = 'person2'").verification_state, 'unverified');
});

test('a request goes to the founder only, of a listed kind; a note goes to HQ only; a fact flag touches no fact', async () => {
  const { call, accepted, one, count, db } = fixture();
  await accepted();
  refused(await call('POST', '/cases/fc/requests', MEMBER_A, { kind: 'payment', title: 'Pay us' }), 400, 'kind_invalid');
  refused(await call('POST', '/cases/fc/requests', MEMBER_A, { kind: 'answer' }), 400, 'title_required');
  refused(await call('POST', '/cases/fc/requests', MEMBER_A, { kind: 'answer', title: 'x', filing_uid: 'nofiling' }), 400, 'filing_not_on_case');
  const r = ok(await call('POST', '/cases/fc/requests', MEMBER_A, { kind: 'answer', title: 'Your trade name', asked_of: 'hq', asked_of_user_id: MEMBER_B }));
  assert.equal(r.request.kind, 'answer');
  const q = one('SELECT asked_by_party, asked_by_user_id, asked_of_party, asked_of_user_id FROM formation_case_requests');
  assert.deepEqual([q.asked_by_party, q.asked_by_user_id, q.asked_of_party, q.asked_of_user_id], ['partner', MEMBER_A, 'founder', FOUNDER]);
  assert.equal(one('SELECT waiting_on FROM formation_cases WHERE id = 1').waiting_on, 'founder');

  refused(await call('POST', '/cases/fc/notes', MEMBER_A, {}), 400, 'text_required');
  refused(await call('POST', '/cases/fc/notes', MEMBER_A, { text: 'x'.repeat(4001) }), 400, 'text_too_long');
  ok(await call('POST', '/cases/fc/notes', MEMBER_A, { text: 'The registry is slow this week.', visibility: 'all' }));
  const note = one("SELECT party, visibility, actor_user_id, detail_json FROM formation_case_events WHERE kind = 'note'");
  assert.deepEqual([note.party, note.visibility, note.actor_user_id, JSON.parse(note.detail_json).text], ['partner', 'hq_partner', MEMBER_A, 'The registry is slow this week.']);

  const facts = JSON.stringify(db.prepare('SELECT * FROM formation_form_facts ORDER BY id').all());
  refused(await call('POST', '/cases/fc/fact-flags', MEMBER_A, { fact_key: 'no_such_fact', note: 'Old.' }), 404, 'fact_not_found');
  refused(await call('POST', '/cases/fc/fact-flags', MEMBER_A, { fact_key: 'registry_fee' }), 400, 'note_invalid');
  refused(await call('POST', '/cases/fc/fact-flags', MEMBER_A, { fact_key: 'registry_fee', note: 'x'.repeat(1001) }), 400, 'note_invalid');
  ok(await call('POST', '/cases/fc/fact-flags', MEMBER_A, { fact_key: 'registry_fee', note: 'The registry raised its fee.', value: '1', status: 'recorded' }));
  const flag = one("SELECT party, visibility, detail_json FROM formation_case_events WHERE kind = 'partner_fact_flagged'");
  assert.deepEqual([flag.party, flag.visibility, JSON.parse(flag.detail_json).fact_key], ['partner', 'hq_partner', 'registry_fee']);
  assert.equal(JSON.stringify(db.prepare('SELECT * FROM formation_form_facts ORDER BY id').all()), facts);
  assert.equal(count("SELECT COUNT(*) n FROM activity_logs WHERE action = 'formation_partner_fact_flagged' AND user_id = ?", MEMBER_A), 1);
  // No write here reads people or documents, so none is in the access log.
  assert.equal(count('SELECT COUNT(*) n FROM formation_case_access_log'), 0);
});

test("only the case's formation firm records filings, naming documents under the documents consent", async () => {
  const { call, accepted, offer, db, count } = fixture();
  await accepted(false);
  // Firm B holds another service on the case: full access, not the formation firm.
  const b = await offer('fc', 'fp_b', 'registered_agent');
  ok(await call('POST', `/offers/${b}/accept`, MEMBER_B));
  refused(await call('POST', '/cases/fc/filings', MEMBER_B, { kind: 'incorporation' }), 403, 'formation_firm_only');
  refused(await call('POST', '/cases/fc/filings', MEMBER_A, { kind: 'incorporation', pack_document_uid: 'doc_pack', pack_sha256: SHA }), 403, 'consent_required');
  db.prepare(`INSERT INTO formation_case_consents (case_id, kind, partner_id, scope, text_hash, lawful_basis_key, given_by) VALUES (1, 'share_with_partner', ?, 'documents', 'f', 't', ?)`).run(FIRM_A, FOUNDER);
  refused(await call('POST', '/cases/fc/filings', MEMBER_A, { kind: 'incorporation', pack_document_uid: 'doc_hq', pack_sha256: SHA }), 400, 'document_not_on_case');
  refused(await call('POST', '/cases/fc/filings', MEMBER_A, { kind: 'stamp_duty' }), 400, 'kind_invalid');
  refused(await call('POST', '/cases/fc/filings', MEMBER_A, { kind: 'incorporation', pack_sha256: SHA }), 400, 'pack_needs_document_and_sha256');
  db.exec("UPDATE formation_cases SET hold_reason = 'manual_review' WHERE id = 1");
  refused(await call('POST', '/cases/fc/filings', MEMBER_A, { kind: 'incorporation' }), 409, 'case_on_hold');
  db.exec('UPDATE formation_cases SET hold_reason = NULL WHERE id = 1');
  const f = ok(await call('POST', '/cases/fc/filings', MEMBER_A, { kind: 'incorporation', pack_document_uid: 'doc_pack', pack_sha256: SHA, submitted_by_party: 'hq' }));
  assert.deepEqual([f.filing.kind, f.filing.state, f.filing.founder_approved], ['incorporation', 'prepared', false]);
  assert.equal(count("SELECT COUNT(*) n FROM formation_filings WHERE submitted_by_party = 'partner' AND created_by = ?", MEMBER_A), 1);
  refused(await call('POST', '/cases/fc/filings', MEMBER_A, { kind: 'incorporation' }), 409, 'filing_live');
});

test("'submitted' needs the founder's approval and every appointee's consent; 'accepted' needs number, date and certificate; HQ confirms the company", async () => {
  const { call, accepted, db, one, count, env, admin } = fixture();
  await accepted();
  db.exec("UPDATE formation_cases SET stage = 'preparing', waiting_on = 'partner' WHERE id = 1");
  const uid = ok(await call('POST', '/cases/fc/filings', MEMBER_A, { kind: 'incorporation' })).filing.uid;
  const ev = (body: any) => call('POST', `/cases/fc/filings/${uid}/events`, MEMBER_A, body);
  refused(await ev({ event: 'ready_to_file' }), 409, 'pack_missing');
  refused(await ev({ event: 'filed' }), 400, 'filing_event_invalid');
  refused(await call('POST', '/cases/fc/filings/nofiling/events', MEMBER_A, { event: 'submitted' }), 404, 'filing_not_found');

  // The pack: set, and the founder is asked to approve it by its hash.
  const pack = ok(await call('POST', `/cases/fc/filings/${uid}/pack`, MEMBER_A, { pack_document_uid: 'doc_pack', pack_sha256: SHA }));
  assert.equal(pack.filing.pack_sha256, SHA);
  const ask = one('SELECT kind, asked_of_party, asked_by_party, bound_sha256, state FROM formation_case_requests WHERE uid = ?', pack.approval_request);
  assert.deepEqual([ask.kind, ask.asked_of_party, ask.asked_by_party, ask.bound_sha256, ask.state], ['approval', 'founder', 'partner', SHA, 'open']);

  refused(await ev({ event: 'submitted', submitted_on: '2026-10-01' }), 409, 'founder_approval_required');
  refused(await ev({ event: 'ready_to_file' }), 409, 'founder_approval_required');
  db.exec("UPDATE formation_filings SET founder_approved_at = datetime('now'), founder_approved_sha256 = pack_sha256");
  // An appointee without consent to act holds the filing back.
  db.exec("INSERT INTO formation_case_person_roles (person_id, role) SELECT id, 'director' FROM formation_case_people WHERE uid = 'person1'");
  refused(await ev({ event: 'submitted', submitted_on: '2026-10-01' }), 409, 'consent_to_act_required');
  refused(await ev({ event: 'ready_to_file' }), 409, 'consent_to_act_required');
  db.exec("UPDATE formation_case_people SET consent_to_act_at = '2026-09-30 10:00:00' WHERE uid = 'person1'");
  // A new pack clears the founder's approval again.
  ok(await call('POST', `/cases/fc/filings/${uid}/pack`, MEMBER_A, { pack_document_uid: 'doc_pack2', pack_sha256: SHA2 }));
  refused(await ev({ event: 'submitted', submitted_on: '2026-10-01' }), 409, 'founder_approval_required');
  assert.equal(one("SELECT state FROM formation_case_requests WHERE bound_sha256 = ?", SHA).state, 'cancelled');
  db.exec("UPDATE formation_filings SET founder_approved_at = datetime('now'), founder_approved_sha256 = pack_sha256");

  assert.equal(ok(await ev({ event: 'ready_to_file' })).stage, 'ready_to_file');
  const sub = ok(await ev({ event: 'submitted', submitted_on: '2026-10-01', reference: 'R-1' }));
  assert.deepEqual([sub.filing.state, sub.stage], ['submitted', 'submitted']);
  // Each stage move tells the founder (notifyCaseStage), as HQ's moves do.
  assert.equal(count("SELECT COUNT(*) n FROM notifications_inbox WHERE user_id = ? AND type = 'formation_stage_changed'", FOUNDER), 2);

  const acceptance = { event: 'accepted', registry_date: '2026-10-04', registration_number: 'EX-001', certificate_document_uid: 'doc_cert' };
  for (const [field, code] of [['registry_date', 'registry_date_invalid'], ['registration_number', 'registration_number_required'], ['certificate_document_uid', 'certificate_required']]) {
    const b: any = { ...acceptance }; delete b[field];
    refused(await ev(b), 400, code);
  }
  refused(await ev({ ...acceptance, certificate_document_uid: 'doc_hq' }), 400, 'document_not_on_case');
  refused(await ev({ ...acceptance, registry_date: '2026-09-01' }), 400, 'registry_date_before_submission');
  const acc = ok(await ev(acceptance));
  assert.deepEqual([acc.filing.state, acc.filing.registration_number, acc.awaiting_hq_confirmation, acc.stage], ['accepted', 'EX-001', true, null]);
  // The company waits for HQ: the case stays at submitted, waiting on HQ, and no company exists yet.
  assert.deepEqual(one('SELECT stage, waiting_on FROM formation_cases WHERE id = 1'), { stage: 'submitted', waiting_on: 'hq' });
  assert.equal(count('SELECT COUNT(*) n FROM company_profiles'), 0);
  const recorded = JSON.parse(one("SELECT detail_json FROM formation_filing_events WHERE to_state = 'accepted'").detail_json);
  assert.deepEqual([recorded.party, recorded.awaiting_hq_confirmation, recorded.recorded_for_partner_id], ['partner', true, FIRM_A]);

  const hq = await writeHqCase(env, admin, 'fc', 'confirm-registration', { filing_uid: uid, recorded_for_partner_id: FIRM_A, reason: 'Checked the certificate.' });
  assert.equal(hq.ok, true, JSON.stringify(hq));
  assert.equal(one('SELECT stage FROM formation_cases WHERE id = 1').stage, 'registered');
  assert.equal(one('SELECT registration_number FROM company_profiles').registration_number, 'EX-001');
  assert.equal(count("SELECT COUNT(*) n FROM activity_logs WHERE action = 'formation_partner_filing_event' AND user_id = ?", MEMBER_A), 3);
});

test('a partner cannot change the form, fee lines or catalogue through any part-2 route', async () => {
  const { call, accepted, one, db } = fixture();
  await accepted();
  const snapshot = () => JSON.stringify({
    kase: one('SELECT form_key, catalogue_version_id, path, intent FROM formation_cases WHERE id = 1'),
    fees: db.prepare('SELECT * FROM formation_fee_lines ORDER BY id').all(),
    caseFees: db.prepare('SELECT * FROM formation_case_fee_lines ORDER BY id').all(),
    forms: db.prepare('SELECT * FROM formation_entity_forms ORDER BY id').all(),
    facts: db.prepare('SELECT * FROM formation_form_facts ORDER BY id').all(),
    versions: db.prepare('SELECT * FROM formation_catalogue_versions ORDER BY id').all(),
    coverage: db.prepare('SELECT * FROM formation_partner_coverage ORDER BY id').all(),
  });
  const before = snapshot();
  const smuggled = { form_key: 'other_form', catalogue_version_id: 1, fee_lines: [{ line_key: 'registry', amount_cents: 1 }], stage: 'registered', priority: 1 };
  const uid = ok(await call('POST', '/cases/fc/filings', MEMBER_A, { ...smuggled, kind: 'tax_registration' })).filing.uid;
  for (const [m, p, b] of [
    ['POST', '/cases/fc/people/person1/verification', { state: 'verified', reference: 'REF-1' }],
    ['POST', '/cases/fc/requests', { kind: 'answer', title: 'A question' }],
    ['POST', '/cases/fc/notes', { text: 'For HQ.' }],
    ['POST', '/cases/fc/fact-flags', { fact_key: 'registry_fee', note: 'Changed.' }],
    ['POST', `/cases/fc/filings/${uid}/pack`, { pack_document_uid: 'doc_pack', pack_sha256: SHA }],
    ['POST', `/cases/fc/filings/${uid}/events`, { event: 'withdrawn', reason: 'Filed by the founder.' }],
    ['GET', '/firm', undefined],
  ] as const) {
    ok(await call(m, p, MEMBER_A, b === undefined ? undefined : { ...smuggled, ...b }));
  }
  for (const [m, p] of [['PATCH', '/firm'], ['POST', '/firm/coverage'], ['POST', '/cases/fc/fee-lines'], ['POST', '/cases/fc/form'], ['POST', '/cases/fc/messages']]) {
    assert.equal((await call(m, p, MEMBER_A, smuggled)).status, 404, `${m} ${p}`);
  }
  assert.equal(snapshot(), before);
});

test('the firm reads its own coverage and licences, without priorities or prices', async () => {
  const { call, db } = fixture();
  db.exec("INSERT INTO formation_partner_credentials (uid, formation_partner_id, country, licence_type, licence_number, regulator, valid_until) VALUES ('lic_old', 1, 'AT', 'Example', 'X-old', 'Example regulator', '2001-01-01')");
  refused(await call('GET', '/firm', FOUNDER), 403, 'partner_required');
  assert.deepEqual(ok(await call('GET', '/firm', OUTSIDER)).firms, []);
  const r = await call('GET', '/firm', MEMBER_A);
  const firms = ok(r).firms;
  assert.deepEqual(firms.map((f: any) => [f.uid, f.name, f.role]), [['fp_a', 'Firm fp_a', 'staff']]);
  assert.deepEqual(firms[0].coverage.map((c: any) => c.service).sort(), ['formation', 'registered_agent']);
  assert.equal(firms[0].coverage.find((c: any) => c.service === 'formation').is_on, true);
  assert.deepEqual(firms[0].licences.map((l: any) => [l.uid, l.current]), [['lic_old', false], ['lic_fp_a', true]]);
  assert.equal(r.text.includes('fp_b'), false);
  assert.equal(r.text.includes('priority'), false);
  assert.equal(r.text.includes('cost_minor'), false);
});

test('a deletion or return request is shown and acknowledged once it is sent, and only by its firm', async () => {
  const { call, accepted, db, one, count } = fixture();
  await accepted();
  const assignment = one("SELECT id FROM formation_case_assignments WHERE formation_partner_id = 1").id;
  db.prepare(`INSERT INTO formation_partner_notices (uid, case_id, assignment_id, formation_partner_id, kind, delivery, sent_at, requested_by)
    VALUES ('n_held', 1, ?, 1, 'deletion_request', 'awaiting_counsel', NULL, ?), ('n_sent', 1, ?, 1, 'return_request', 'sent', '2026-11-30 00:00:00', ?)`)
    .run(assignment, ADMIN, assignment, ADMIN);
  refused(await call('GET', '/notices', FOUNDER), 403, 'partner_required');
  assert.deepEqual(ok(await call('GET', '/notices', MEMBER_A)).notices.map((n: any) => [n.uid, n.kind, n.case_uid]), [['n_sent', 'return_request', 'fc']]);
  assert.deepEqual(ok(await call('GET', '/notices', MEMBER_B)).notices, []);
  refused(await call('POST', '/notices/n_held/acknowledge', MEMBER_A, {}), 404, 'notice_not_found');
  refused(await call('POST', '/notices/n_sent/acknowledge', MEMBER_B, {}), 404, 'notice_not_found');
  refused(await call('POST', '/notices/n_sent/acknowledge', MEMBER_A, { note: 'x'.repeat(2001) }), 400, 'note_invalid');
  ok(await call('POST', '/notices/n_sent/acknowledge', MEMBER_A, { note: 'Returned the originals.' }));
  const n = one("SELECT acknowledged_by, acknowledged_at, acknowledgement_note FROM formation_partner_notices WHERE uid = 'n_sent'");
  assert.deepEqual([n.acknowledged_by, n.acknowledgement_note], [MEMBER_A, 'Returned the originals.']);
  assert.ok(n.acknowledged_at);
  refused(await call('POST', '/notices/n_sent/acknowledge', MEMBER_A, {}), 409, 'notice_acknowledged');
  assert.equal(count("SELECT COUNT(*) n FROM formation_case_events WHERE kind = 'partner_notice_acknowledged' AND visibility = 'hq_only'"), 1);
  // A revoked member no longer sees or answers the firm's notices.
  db.exec(`UPDATE formation_partner_members SET revoked_at = '2026-12-01 00:00:00' WHERE user_id = ${MEMBER_A}`);
  assert.deepEqual(ok(await call('GET', '/notices', MEMBER_A)).notices, []);
});

test('a membership revoked between the check and the batch writes nothing', async () => {
  const { call, accepted, db, count, env } = fixture();
  await accepted();
  const real = env.DB.batch.bind(env.DB);
  env.DB.batch = async (stmts: any[]) => {
    db.exec(`UPDATE formation_partner_members SET revoked_at = '2026-12-01 00:00:00' WHERE user_id = ${MEMBER_A}`);
    return real(stmts);
  };
  const before = count('SELECT COUNT(*) n FROM formation_case_events');
  refused(await call('POST', '/cases/fc/notes', MEMBER_A, { text: 'Late note.' }), 409, 'case_moved');
  refused(await call('POST', '/cases/fc/fact-flags', MEMBER_A, { fact_key: 'registry_fee', note: 'Late.' }), 404, 'case_not_found');
  assert.equal(count('SELECT COUNT(*) n FROM formation_case_events'), before);
});
