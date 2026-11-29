/**
 * D6711 (#6711, P3 of #6680) — the partner firms' formation routes
 * (routes/partner_formation.ts) on the full migrated schema: offers, accept and
 * decline, my cases and the consent-scoped case read. One test per Done-when
 * item this part delivers:
 *   1. a member of firm A gets 404 on firm B's case and offer;
 *   2. before acceptance the read carries no name, email or document;
 *   3. without a consent naming this firm, people and documents are withheld after acceptance;
 *   4. a partner cannot change the form, fee lines or catalogue through any route;
 *   5. every people or documents read is in formation_case_access_log;
 * plus the off switch, the decline reason and the cross-border consent.
 *
 * Every firm, person and licence is made up; licence dates are far from today.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/partner_formation_6711.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import partnerFormation, { mount } from '../src/routes/partner_formation.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { offerCase } from '../src/services/formationAssignments.ts';
import { needsCrossBorder } from '../src/services/formationPartnerActions.ts';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { formationScreeningFixture } from './_formation_screening_fixture.mjs';
import { d1Over } from './_d1_sqlite.mjs';

const SECRET = 'fixture-only-partner-formation-key-6711';
const ADMIN = 1, FOUNDER = 10, MEMBER_A = 21, MEMBER_B = 22, OUTSIDER = 24;
const A = 1, B = 2;
const FIRM_A = 101, FIRM_B = 102;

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
    INSERT INTO formation_catalogue_versions (id, version) VALUES (901, 901);
    INSERT INTO formation_jurisdictions (id, version_id, country) VALUES (901, 901, 'DE');
    INSERT INTO formation_entity_forms (id, version_id, jurisdiction_id, form_key, label) VALUES (901, 901, 901, 'gmbh_fixture', 'Example form');
    INSERT INTO formation_fee_lines (version_id, form_id, line_key, label, payee, collected_by, currency, amount_cents, timing)
      VALUES (901, 901, 'registry', 'Registry fee', 'Example registry', 'payee', 'EUR', NULL, 'at_formation');
    INSERT INTO formation_cases (id, uid, user_id, intent, track, stage, waiting_on, hq_owner_user_id, form_key, catalogue_version_id)
      VALUES (1, 'fc', ${FOUNDER}, 'new_company', 'v2', 'details', 'founder', ${ADMIN}, 'gmbh_fixture', 901),
             (2, 'fc2', ${FOUNDER}, 'new_company', 'v2', 'details', 'founder', ${ADMIN}, 'gmbh_fixture', 901);`);
  for (const [id, uid] of [[A, 'fp_a'], [B, 'fp_b']] as const) {
    db.prepare('INSERT INTO partners (id, name, email) VALUES (?, ?, ?)').run(100 + id, `Firm ${uid}`, `${uid}@example.test`);
    db.prepare("INSERT INTO formation_partners (id, uid, partner_id, status, dpa_signed_on, restricted_places_json) VALUES (?, ?, ?, 'verified', '2026-01-01', '[]')").run(id, uid, 100 + id);
    db.prepare("INSERT INTO formation_partner_coverage (formation_partner_id, country, form_key, service, priority, is_on) VALUES (?, 'DE', 'gmbh_fixture', 'formation', 100, 1)").run(id);
    db.prepare("INSERT INTO formation_partner_credentials (formation_partner_id, country, licence_type, licence_number, regulator, valid_until) VALUES (?, 'DE', 'Example', 'X-1', 'Example regulator', '2099-12-31')").run(id);
  }
  db.exec(`INSERT INTO formation_partner_members (formation_partner_id, user_id, role) VALUES (${A}, ${MEMBER_A}, 'staff'), (${B}, ${MEMBER_B}, 'staff');`);
  const tokens = formationScreeningFixture(db, 1);
  formationScreeningFixture(db, 2);
  db.exec(`UPDATE formation_case_people SET residence_country = 'DE', nationality = 'DE', date_of_birth = '1980-01-01';
    INSERT INTO formation_case_documents (uid, case_id, document_id, class, visible_to)
      VALUES ('doc_shared', 1, 501, 'evidence', 'hq_partner'), ('doc_all', 1, 502, 'other', 'all'), ('doc_hq', 1, 503, 'evidence', 'hq_only');`);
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
  /** HQ offers case `uid` to `firm` (the D6710 route's service), and returns the assignment uid. */
  async function offer(uid: string, firm: string) {
    const r = await offerCase(env, admin, uid, { formation_partner_uid: firm });
    assert.equal(r.ok, true, JSON.stringify(r));
    return (r as any).assignment as string;
  }
  const consent = (partnerId: number, scope: string, kind = 'share_with_partner') => db.prepare(
    `INSERT INTO formation_case_consents (case_id, kind, partner_id, scope, text_hash, lawful_basis_key, given_by) VALUES (1, ?, ?, ?, 'fixture', 'test', ?)`,
  ).run(kind, partnerId, scope, FOUNDER);
  const noticed = (partnerId: number) => db.exec(`UPDATE formation_case_people SET notice_sent_at = '2026-11-27 00:00:00', notice_partner_id = ${partnerId} WHERE case_id = 1`);
  return { db, env, one, count, call, offer, consent, noticed };
}

const PRIVATE = ['Fixture case owner', 'Founder Person', 'founder@example.test', 'doc_shared', 'doc_all', 'doc_hq', '1980-01-01'];
const carriesNothingPrivate = (text: string, label: string) => {
  for (const s of PRIVATE) assert.equal(text.includes(s), false, `${label} carries ${s}`);
};

test('the routes mount at /api/partner/formation and answer 404 partner_formation_off unless switched on, and on a branch', async () => {
  assert.equal(mount.path, '/api/partner/formation');
  for (const env of [{}, { FORMATION_PARTNER_ACCESS_ENABLED: 'false' }, { FORMATION_PARTNER_ACCESS_ENABLED: 'true', BRANCH_CODE: 'acme' }]) {
    const { call, offer, count } = fixture(env);
    const a1 = await offer('fc', 'fp_a');
    for (const [m, p] of [['GET', '/offers'], ['POST', `/offers/${a1}/accept`], ['POST', `/offers/${a1}/decline`], ['GET', '/cases'], ['GET', '/cases/fc']]) {
      const r = await call(m, p, MEMBER_A, m === 'POST' ? { reason: 'x' } : undefined);
      assert.equal(r.status, 404, `${JSON.stringify(env)} ${m} ${p}`);
      assert.equal(r.body.error, 'partner_formation_off');
      assert.equal(typeof r.body.message, 'string');
    }
    assert.equal(count("SELECT COUNT(*) n FROM formation_case_assignments WHERE state = 'offered'"), 1);
  }
});

test("a member of firm A gets 404 on firm B's case and offer, and lists only its own", async () => {
  const { call, offer, one, count } = fixture();
  const a1 = await offer('fc', 'fp_a');
  const b2 = await offer('fc2', 'fp_b');
  const listA = await call('GET', '/offers', MEMBER_A);
  assert.equal(listA.status, 200, listA.text);
  assert.deepEqual(listA.body.offers.map((o: any) => [o.assignment, o.case_uid]), [[a1, 'fc']]);
  assert.deepEqual((await call('GET', '/offers', OUTSIDER)).body.offers, []);
  // Not partner-licensed: refused by name on a list, never shown another firm's offer.
  const founder = await call('GET', '/offers', FOUNDER);
  assert.equal(founder.status, 403);
  assert.equal(founder.body.error, 'partner_required');

  for (const who of [MEMBER_A, OUTSIDER, FOUNDER]) {
    const read = await call('GET', '/cases/fc2', who);
    assert.equal(read.status, 404, String(who));
    assert.equal(read.body.error, 'case_not_found');
  }
  const accept = await call('POST', `/offers/${b2}/accept`, MEMBER_A);
  assert.equal(accept.status, 404);
  assert.equal(accept.body.error, 'offer_not_found');
  const decline = await call('POST', `/offers/${b2}/decline`, MEMBER_A, { reason: 'Not ours.' });
  assert.equal(decline.body.error, 'offer_not_found');
  assert.equal(one('SELECT state FROM formation_case_assignments WHERE uid = ?', b2).state, 'offered');
  assert.equal(one('SELECT partner_id FROM formation_cases WHERE id = 2').partner_id, null);

  // Both firms accept their own; each sees only its case.
  assert.equal((await call('POST', `/offers/${a1}/accept`, MEMBER_A)).status, 200);
  assert.equal((await call('POST', `/offers/${b2}/accept`, MEMBER_B)).status, 200);
  assert.deepEqual((await call('GET', '/cases', MEMBER_A)).body.cases.map((c: any) => c.case_uid), ['fc']);
  assert.deepEqual((await call('GET', '/cases', MEMBER_B)).body.cases.map((c: any) => c.case_uid), ['fc2']);
  assert.equal((await call('GET', '/cases/fc2', MEMBER_A)).status, 404);
  assert.equal((await call('GET', '/cases/fc', MEMBER_B)).status, 404);
  assert.equal((await call('GET', '/cases/fc', MEMBER_A)).body.access, 'full');
  // An accepted offer cannot be answered again.
  assert.equal((await call('POST', `/offers/${a1}/decline`, MEMBER_A, { reason: 'Changed mind.' })).status, 404);
  assert.equal(count('SELECT COUNT(*) n FROM formation_case_access_log'), 0);
});

test('before acceptance the offer and the case read carry no name, email or document', async () => {
  const { call, offer, consent, noticed, count } = fixture();
  await offer('fc', 'fp_a');
  // Even a consent and a notice for the firm do not open people before acceptance.
  consent(FIRM_A, 'people'); consent(FIRM_A, 'documents'); noticed(FIRM_A);
  const list = await call('GET', '/offers', MEMBER_A);
  carriesNothingPrivate(list.text, 'offers');
  assert.equal(list.body.offers[0].people_count, 1);
  assert.equal(list.body.offers[0].country, 'DE');
  const read = await call('GET', '/cases/fc', MEMBER_A);
  assert.equal(read.status, 200, read.text);
  assert.equal(read.body.access, 'redacted');
  carriesNothingPrivate(read.text, 'redacted read');
  assert.deepEqual(read.body.people, { withheld: 'offer_not_accepted', count: 1 });
  assert.deepEqual(read.body.documents, { withheld: 'offer_not_accepted' });
  assert.equal(read.body.filings, undefined);
  assert.equal(count('SELECT COUNT(*) n FROM formation_case_access_log'), 0);
});

test('after acceptance, people and documents are withheld until a consent names this firm, and each read is logged', async () => {
  const { call, offer, consent, noticed, count, one } = fixture();
  const a1 = await offer('fc', 'fp_a');
  assert.equal((await call('POST', `/offers/${a1}/accept`, MEMBER_A)).status, 200);
  noticed(FIRM_A);
  const bare = await call('GET', '/cases/fc', MEMBER_A);
  assert.equal(bare.body.access, 'full');
  assert.deepEqual(bare.body.people, { withheld: 'consent_required', scope: 'people', cross_border: false, count: 1 });
  assert.deepEqual(bare.body.documents, { withheld: 'consent_required', scope: 'documents', cross_border: false });
  carriesNothingPrivate(bare.text, 'no consent');
  assert.equal(count('SELECT COUNT(*) n FROM formation_case_access_log'), 0);

  // A consent naming another firm gives firm A nothing.
  consent(FIRM_B, 'people'); consent(FIRM_B, 'documents');
  carriesNothingPrivate((await call('GET', '/cases/fc', MEMBER_A)).text, 'other firm consent');
  assert.equal(count('SELECT COUNT(*) n FROM formation_case_access_log'), 0);

  // People consent only: people returned and logged once; documents still withheld.
  consent(FIRM_A, 'people');
  const people = await call('GET', '/cases/fc', MEMBER_A);
  assert.equal(people.body.people.length, 1);
  assert.equal(people.body.people[0].name, 'Fixture case owner');
  assert.equal(people.body.people[0].notice_email, undefined);
  assert.equal(people.body.documents.withheld, 'consent_required');
  assert.deepEqual(one('SELECT case_id, viewer_user_id, what FROM formation_case_access_log'), { case_id: 1, viewer_user_id: MEMBER_A, what: 'people' });

  // Documents consent: only documents visible to partners, logged.
  consent(FIRM_A, 'documents');
  const docs = await call('GET', '/cases/fc', MEMBER_A);
  assert.deepEqual(docs.body.documents.map((d: any) => d.uid), ['doc_shared', 'doc_all']);
  assert.equal(docs.text.includes('doc_hq'), false);
  assert.equal(count("SELECT COUNT(*) n FROM formation_case_access_log WHERE what = 'people' AND viewer_user_id = ?", MEMBER_A), 2);
  assert.equal(count("SELECT COUNT(*) n FROM formation_case_access_log WHERE what = 'documents' AND viewer_user_id = ?", MEMBER_A), 1);

  // A withdrawn consent closes the scope again at once.
  one("UPDATE formation_case_consents SET withdrawn_at = '2026-11-28 00:00:00' WHERE partner_id = ? AND scope = 'people' RETURNING id", FIRM_A);
  const after = await call('GET', '/cases/fc', MEMBER_A);
  assert.equal(after.body.people.withheld, 'consent_required');
  assert.equal(count("SELECT COUNT(*) n FROM formation_case_access_log WHERE what = 'people'"), 2);
});

test('a read whose access-log row cannot be written returns nothing', async () => {
  const { call, offer, consent, noticed, db } = fixture();
  const a1 = await offer('fc', 'fp_a');
  assert.equal((await call('POST', `/offers/${a1}/accept`, MEMBER_A)).status, 200);
  noticed(FIRM_A); consent(FIRM_A, 'people');
  db.exec('DROP TABLE formation_case_access_log');
  const r = await call('GET', '/cases/fc', MEMBER_A);
  assert.equal(r.status, 503);
  assert.equal(r.body.error, 'partner_formation_unreadable');
  carriesNothingPrivate(r.text, 'failed log');
});

test('a person living outside the form country needs a cross-border consent naming the firm', async () => {
  const { call, offer, consent, noticed, db, env } = fixture();
  const a1 = await offer('fc', 'fp_a');
  assert.equal((await call('POST', `/offers/${a1}/accept`, MEMBER_A)).status, 200);
  noticed(FIRM_A); consent(FIRM_A, 'people');
  db.exec("UPDATE formation_case_people SET residence_country = 'fr' WHERE case_id = 1");
  assert.equal(await needsCrossBorder(env, 1, 'DE'), true);
  const r = await call('GET', '/cases/fc', MEMBER_A);
  assert.deepEqual(r.body.people, { withheld: 'consent_required', scope: 'people', cross_border: true, count: 1 });
  consent(FIRM_A, 'people', 'cross_border_transfer');
  assert.equal((await call('GET', '/cases/fc', MEMBER_A)).body.people.length, 1);
  // An unknown residence is treated as cross-border; a known same-country one is not.
  db.exec('UPDATE formation_case_people SET residence_country = NULL WHERE case_id = 1');
  assert.equal(await needsCrossBorder(env, 1, 'DE'), true);
  db.exec("UPDATE formation_case_people SET residence_country = 'de' WHERE case_id = 1");
  assert.equal(await needsCrossBorder(env, 1, 'DE'), false);
  assert.equal(await needsCrossBorder(env, 1, null), true);
});

test('a decline needs a reason, which is recorded; it frees the case and ends the redacted view', async () => {
  const { call, offer, one, count } = fixture();
  const a1 = await offer('fc', 'fp_a');
  for (const body of [{}, { reason: '   ' }, { reason: 'x'.repeat(2001) }]) {
    const r = await call('POST', `/offers/${a1}/decline`, MEMBER_A, body);
    assert.equal(r.status, 400);
    assert.equal(r.body.error, 'reason_required');
  }
  assert.equal((await call('POST', `/offers/${a1}/decline`, MEMBER_A, [])).body.error, 'invalid_body');
  const r = await call('POST', `/offers/${a1}/decline`, MEMBER_A, { reason: 'No capacity this month.' });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.state, 'declined');
  assert.equal(one('SELECT state, decided_by FROM formation_case_assignments WHERE uid = ?', a1).decided_by, MEMBER_A);
  const ev = JSON.parse(one("SELECT detail_json FROM formation_case_events WHERE kind = 'partner_offer_declined'").detail_json);
  assert.equal(ev.reason, 'No capacity this month.');
  assert.equal(count("SELECT COUNT(*) n FROM activity_logs WHERE action = 'formation_case.partner_offer_declined' AND user_id = ? AND json_extract(details, '$.reason') = 'No capacity this month.'", MEMBER_A), 1);
  assert.equal((await call('GET', '/cases/fc', MEMBER_A)).status, 404);
  assert.deepEqual((await call('GET', '/offers', MEMBER_A)).body.offers, []);
  assert.equal(one('SELECT partner_id FROM formation_cases WHERE id = 1').partner_id, null);
});

test('a partner cannot change the form, fee lines or catalogue through any route', async () => {
  const { call, offer, one, db } = fixture();
  const snapshot = () => JSON.stringify({
    kase: one('SELECT form_key, catalogue_version_id, stage, path FROM formation_cases WHERE id = 1'),
    fees: db.prepare('SELECT * FROM formation_fee_lines ORDER BY id').all(),
    forms: db.prepare('SELECT * FROM formation_entity_forms ORDER BY id').all(),
    versions: db.prepare('SELECT * FROM formation_catalogue_versions ORDER BY id').all(),
  });
  const before = snapshot();
  const a1 = await offer('fc', 'fp_a');
  const smuggled = { form_key: 'other_form', catalogue_version_id: 1, fee_lines: [{ line_key: 'registry', amount_cents: 1 }], stage: 'submitted' };
  assert.equal((await call('POST', `/offers/${a1}/accept`, MEMBER_A, smuggled)).status, 200);
  for (const [m, p] of [['GET', '/offers'], ['GET', '/cases'], ['GET', '/cases/fc']]) assert.equal((await call(m, p, MEMBER_A)).status, 200, p);
  // No route writes a case, its form, its fees or the catalogue.
  for (const [m, p] of [['PATCH', '/cases/fc'], ['PUT', '/cases/fc'], ['POST', '/cases/fc'], ['POST', '/cases/fc/form'],
    ['POST', '/cases/fc/fee-lines'], ['PATCH', '/catalogue'], ['POST', `/offers/${a1}`]]) {
    assert.equal((await call(m, p, MEMBER_A, smuggled)).status, 404, `${m} ${p}`);
  }
  const after = JSON.parse(snapshot());
  const was = JSON.parse(before);
  assert.deepEqual(after.fees, was.fees);
  assert.deepEqual(after.forms, was.forms);
  assert.deepEqual(after.versions, was.versions);
  assert.deepEqual({ ...after.kase }, { ...was.kase });
  assert.equal(one('SELECT partner_id FROM formation_cases WHERE id = 1').partner_id, FIRM_A);
});
