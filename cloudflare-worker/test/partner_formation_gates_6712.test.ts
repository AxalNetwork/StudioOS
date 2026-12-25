/**
 * #6712 (D6712): GET /api/partner/formation/cases/:uid/filing-gates on the full migrated schema: who may read it, and that
 * it says exactly what D6706's submit rule checks. Every firm, person and case is made up.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/partner_formation_gates_6712.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import gates, { mount } from '../src/routes/partner_formation_gates.ts';
import partnerFormation from '../src/routes/partner_formation.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { offerCase } from '../src/services/formationAssignments.ts';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { formationScreeningFixture } from './_formation_screening_fixture.mjs';
import { d1Over } from './_d1_sqlite.mjs';

const SECRET = 'fixture-only-partner-formation-key-6712';
const ADMIN = 1, FOUNDER = 10, MEMBER_A = 21, MEMBER_B = 22;
const SHA = 'a'.repeat(64), SHA2 = 'b'.repeat(64);
const app = new Hono<any>();
app.route('/p', partnerFormation);
app.route('/p', gates);
app.onError((e, c) => c.json({ error: e.message }, (AUTH_ERROR_STATUSES[e.message] || 500) as any));

async function fixture(extra: Record<string, unknown> = { FORMATION_PARTNER_ACCESS_ENABLED: 'true' }) {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  const user = db.prepare('INSERT INTO users (id, role, name, email, is_active) VALUES (?, ?, ?, ?, 1)');
  user.run(ADMIN, 'admin', 'Case Owner', 'owner@example.test');
  user.run(FOUNDER, 'founder', 'Founder Person', 'founder@example.test');
  user.run(MEMBER_A, 'partner', 'Firm A staff', 'a@example.test');
  user.run(MEMBER_B, 'partner', 'Firm B staff', 'b@example.test');
  db.exec(`INSERT INTO formation_catalogue_versions (id, version) VALUES (901, 901);
    INSERT INTO formation_jurisdictions (id, version_id, country) VALUES (901, 901, 'DE');
    INSERT INTO formation_entity_forms (id, version_id, jurisdiction_id, form_key, label) VALUES (901, 901, 901, 'gmbh_fixture', 'Example form');
    INSERT INTO formation_cases (id, uid, user_id, intent, track, stage, waiting_on, hq_owner_user_id, form_key, catalogue_version_id)
      VALUES (1, 'fc', ${FOUNDER}, 'new_company', 'v2', 'details', 'founder', ${ADMIN}, 'gmbh_fixture', 901);`);
  for (const [id, uid] of [[1, 'fp_a'], [2, 'fp_b']] as const) {
    db.prepare('INSERT INTO partners (id, name, email) VALUES (?, ?, ?)').run(100 + id, `Firm ${uid}`, `${uid}@example.test`);
    db.prepare("INSERT INTO formation_partners (id, uid, partner_id, status, dpa_signed_on, restricted_places_json) VALUES (?, ?, ?, 'verified', '2026-01-01', '[]')").run(id, uid, 100 + id);
    db.prepare("INSERT INTO formation_partner_coverage (formation_partner_id, country, form_key, service, priority, is_on) VALUES (?, 'DE', 'gmbh_fixture', 'formation', 77, 1)").run(id);
    db.prepare("INSERT INTO formation_partner_credentials (formation_partner_id, country, licence_type, licence_number, regulator, valid_until) VALUES (?, 'DE', 'Example', ?, 'Example regulator', '2099-12-31')").run(id, `X-${uid}`);
  }
  db.exec(`INSERT INTO formation_partner_members (formation_partner_id, user_id, role) VALUES (1, ${MEMBER_A}, 'staff'), (2, ${MEMBER_B}, 'staff');`);
  const TOKENS = formationScreeningFixture(db, 1);
  const env = { TOKENS, DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development', ...extra } as any;
  const call = async (method: string, path: string, who: number) => {
    const token = await new SignJWT({ user_id: who }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
    const e = console.error; console.error = () => {};
    try {
      const res = await app.request('/p' + path, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, ...(method === 'POST' ? { body: '{}' } : {}) }, env);
      return { status: res.status, body: await res.json() as any };
    } finally { console.error = e; }
  };
  const offer = async () => {
    const r = await offerCase(env, { id: ADMIN, role: 'admin', email: 'owner@example.test' } as any, 'fc', { formation_partner_uid: 'fp_a', service: 'formation' });
    assert.equal(r.ok, true, JSON.stringify(r));
    return (r as any).assignment as string;
  };
  return { db, env, call, offer };
}
const READ = '/cases/fc/filing-gates';

test('it mounts beside the partner routes, and is off with them', async () => {
  assert.equal(mount.path, '/api/partner/formation');
  for (const extra of [{}, { FORMATION_PARTNER_ACCESS_ENABLED: 'true', BRANCH_CODE: 'acme' }]) {
    const { call } = await fixture(extra);
    const r = await call('GET', READ, MEMBER_A);
    assert.deepEqual([r.status, r.body.error], [404, 'partner_formation_off']);
    // On its own too: the partner router's switch may not run first.
    const alone = await gates.request('/cases/fc/filing-gates', {}, { ENVIRONMENT: 'development', ...extra } as any);
    assert.deepEqual([alone.status, (await alone.json() as any).error], [404, 'partner_formation_off']);
  }
});

test('another firm and the founder get 404, and an unanswered offer 403', async () => {
  const { call, offer } = await fixture();
  const a = await offer();
  assert.deepEqual((await call('GET', READ, MEMBER_A)).body.error, 'offer_not_accepted');
  assert.equal((await call('POST', `/offers/${a}/accept`, MEMBER_A)).status, 200);
  for (const who of [MEMBER_B, FOUNDER]) assert.deepEqual([(await call('GET', READ, who)).status], [404]);
  assert.equal((await call('GET', '/cases/nocase/filing-gates', MEMBER_A)).status, 404);
  assert.equal((await call('GET', READ, MEMBER_A)).status, 200);
});

test('approval counts only for the pack that is set now, and consents are counted without a name', async () => {
  const { db, call, offer } = await fixture();
  await call('POST', `/offers/${await offer()}/accept`, MEMBER_A);
  const person = Number((db.prepare('SELECT id FROM formation_case_people WHERE case_id = 1 LIMIT 1').get() as any).id);
  db.prepare('DELETE FROM formation_case_person_roles WHERE person_id IN (SELECT id FROM formation_case_people WHERE case_id = 1)').run();
  db.prepare("INSERT INTO formation_case_person_roles (person_id, role) VALUES (?, 'director')").run(person);
  db.prepare("UPDATE formation_case_people SET name = 'SECRET-NAME', consent_to_act_at = NULL WHERE case_id = 1").run();
  db.exec("INSERT INTO formation_filings (uid, case_id, kind, state, submitted_by_party) VALUES ('f1', 1, 'incorporation', 'prepared', 'partner')");
  let r = await call('GET', READ, MEMBER_A);
  assert.deepEqual(r.body, { files_this_case: true, appointees: { total: 1, without_consent: 1 }, filings: [{ uid: 'f1', pack_set: false, founder_approved_at: null }] });

  db.prepare("UPDATE formation_filings SET pack_sha256 = ?, founder_approved_sha256 = ?, founder_approved_at = '2026-12-01 09:00:00'").run(SHA, SHA);
  db.prepare("UPDATE formation_case_people SET consent_to_act_at = '2026-12-02 09:00:00' WHERE id = ?").run(person);
  r = await call('GET', READ, MEMBER_A);
  assert.equal(r.body.filings[0].founder_approved_at, '2026-12-01 09:00:00');
  assert.equal(r.body.appointees.without_consent, 0);
  db.prepare('UPDATE formation_filings SET pack_sha256 = ?').run(SHA2);
  assert.equal((await call('GET', READ, MEMBER_A)).body.filings[0].founder_approved_at, null, 'a new pack needs a new approval');
  assert.ok(!JSON.stringify(r.body).includes('SECRET-NAME'));
});

test('a failed read says so, never that nothing is missing', async () => {
  const { env, call, offer } = await fixture();
  await call('POST', `/offers/${await offer()}/accept`, MEMBER_A);
  const base = env.DB;
  env.DB = { ...base, batch: base.batch.bind(base), prepare(sql: string) { if (/FROM formation_filings WHERE case_id/.test(sql)) throw new Error('D1_ERROR: synthetic'); return base.prepare(sql); } };
  const r = await call('GET', READ, MEMBER_A);
  assert.deepEqual([r.status, r.body.error], [503, 'filing_gates_unreadable']);
});
