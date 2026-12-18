/**
 * D6711 part 4 (#6711, P3 of #6680) — the notice producers (services/formationPartnerNoticeProducers.ts), on the full
 * migrated schema:
 *   - the founder withdrawing a consent records one deletion request for the firm it named, when that firm holds the
 *     case (accepted or completed); a firm that only has an offer, or that the consent did not name, gets none;
 *   - HQ closing the case records one for every firm holding it, whatever the service;
 *   - each request is `awaiting_counsel`, so the firm's own notice list stays empty until HQ sends it;
 *   - one unsent request per assignment: a second withdrawal or a later close adds nothing;
 *   - a refused write records nothing.
 *
 * Every firm, person and consent is made up.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/partner_formation_notices_p4_6711.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import partnerFormation from '../src/routes/partner_formation.ts';
import founderPeople from '../src/routes/formation_case_people.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { offerCase } from '../src/services/formationAssignments.ts';
import { writeHqCase } from '../src/services/formationHqActions.ts';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { formationScreeningFixture } from './_formation_screening_fixture.mjs';
import { d1Over } from './_d1_sqlite.mjs';

const SECRET = 'fixture-only-partner-notices-key-6711-p4';
const ADMIN = 1, FOUNDER = 10, MEMBER_A = 21, MEMBER_B = 22;
const A = 1, B = 2;
const FIRM_A = 101, FIRM_B = 102;

const app = new Hono<any>();
app.route('/p', partnerFormation);
app.route('/f', founderPeople);
app.onError((e, c) => c.json({ error: e.message }, (AUTH_ERROR_STATUSES[e.message] || 500) as any));

function fixture() {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  const user = db.prepare('INSERT INTO users (id, role, name, email, is_active, founder_id) VALUES (?, ?, ?, ?, 1, ?)');
  user.run(ADMIN, 'admin', 'Case Owner', 'owner@example.invalid', null);
  user.run(FOUNDER, 'founder', 'Founder Person', 'founder@example.invalid', 100);
  user.run(MEMBER_A, 'partner', 'Firm A staff', 'a@example.invalid', null);
  user.run(MEMBER_B, 'partner', 'Firm B staff', 'b@example.invalid', null);
  db.exec(`DELETE FROM super_admins;
    INSERT INTO projects (id, name, founder_id) VALUES (1, 'Example venture', 100);
    INSERT INTO formation_catalogue_versions (id, version) VALUES (901, 901);
    INSERT INTO formation_jurisdictions (id, version_id, country) VALUES (901, 901, 'DE');
    INSERT INTO formation_entity_forms (id, version_id, jurisdiction_id, form_key, label) VALUES (901, 901, 901, 'gmbh_fixture', 'Example form');
    INSERT INTO formation_cases (id, uid, user_id, intent, project_id, track, stage, waiting_on, hq_owner_user_id, form_key, catalogue_version_id)
      VALUES (1, 'fc', ${FOUNDER}, 'convert_project', 1, 'v2', 'details', 'founder', ${ADMIN}, 'gmbh_fixture', 901);`);
  for (const [id, uid] of [[A, 'fp_a'], [B, 'fp_b']] as const) {
    db.prepare('INSERT INTO partners (id, name, email) VALUES (?, ?, ?)').run(100 + id, `Firm ${uid}`, `${uid}@example.invalid`);
    db.prepare("INSERT INTO formation_partners (id, uid, partner_id, status, dpa_signed_on, restricted_places_json) VALUES (?, ?, ?, 'verified', '2026-01-01', '[]')").run(id, uid, 100 + id);
    for (const service of ['formation', 'registered_agent']) {
      db.prepare("INSERT INTO formation_partner_coverage (formation_partner_id, country, form_key, service, priority, is_on) VALUES (?, 'DE', 'gmbh_fixture', ?, 77, 1)").run(id, service);
    }
    db.prepare("INSERT INTO formation_partner_credentials (uid, formation_partner_id, country, licence_type, licence_number, regulator, valid_until) VALUES (?, ?, 'DE', 'Example', ?, 'Example regulator', '2099-12-31')").run(`lic_${uid}`, id, `X-${uid}`);
  }
  db.exec(`INSERT INTO formation_partner_members (formation_partner_id, user_id, role) VALUES (${A}, ${MEMBER_A}, 'staff'), (${B}, ${MEMBER_B}, 'staff');`);
  const tokens = formationScreeningFixture(db, 1);
  db.exec("UPDATE formation_case_people SET residence_country = 'DE', nationality = 'DE', date_of_birth = '1980-01-01' WHERE case_id = 1");
  const env = { TOKENS: tokens, DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development', FORMATION_PARTNER_ACCESS_ENABLED: 'true' } as any;
  const one = (sql: string, ...args: any[]) => ({ ...db.prepare(sql).get(...args) }) as any;
  const notices = () => db.prepare(
    `SELECT n.formation_partner_id AS firm, a.service, n.kind, n.delivery, n.requested_by, n.sent_at
       FROM formation_partner_notices n JOIN formation_case_assignments a ON a.id = n.assignment_id ORDER BY n.id`,
  ).all().map((r) => ({ ...r }));
  async function call(method: string, path: string, who: number, body?: any) {
    const token = await new SignJWT({ user_id: who }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h')
      .sign(new TextEncoder().encode(SECRET));
    const res = await app.request(path, {
      method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: body === undefined ? undefined : JSON.stringify(body),
    }, env);
    const text = await res.text();
    return { status: res.status, text, body: text ? JSON.parse(text) : null };
  }
  const admin = { id: ADMIN, role: 'admin', email: 'owner@example.invalid' } as any;
  async function offer(firm: string, service = 'formation') {
    const r = await offerCase(env, admin, 'fc', { formation_partner_uid: firm, service });
    assert.equal(r.ok, true, JSON.stringify(r));
    return (r as any).assignment as string;
  }
  async function accept(firm: string, member: number, service = 'formation') {
    const r = await call('POST', `/p/offers/${await offer(firm, service)}/accept`, member);
    assert.equal(r.status, 200, r.text);
  }
  const consent = (partnerId: number, scope: string) => Number(db.prepare(
    `INSERT INTO formation_case_consents (case_id, kind, partner_id, scope, text_hash, lawful_basis_key, given_by)
     VALUES (1, 'share_with_partner', ?, ?, 'fixture', 'test', ?) RETURNING id`,
  ).get(partnerId, scope, FOUNDER)!.id);
  const revision = () => Number(one('SELECT revision FROM formation_cases WHERE id = 1').revision);
  const withdraw = (id: number, rev = revision()) => call('POST', '/f/fc/withdraw', FOUNDER, { revision: rev, id });
  return { db, env, one, notices, call, offer, accept, consent, withdraw, revision, admin };
}

const ASKED = (firm: number, service: string, by: number) => ({
  firm, service, kind: 'deletion_request', delivery: 'awaiting_counsel', requested_by: by, sent_at: null,
});

test('withdrawing a consent asks the firm it named, once, and only when that firm holds the case', async () => {
  const f = fixture();
  await f.accept('fp_a', MEMBER_A);
  const people = f.consent(FIRM_A, 'people');
  const documents = f.consent(FIRM_A, 'documents');
  const otherFirm = f.consent(FIRM_B, 'people');

  const r = await f.withdraw(people);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(f.notices(), [ASKED(A, 'formation', FOUNDER)], 'firm A, which holds the case, is asked to delete what it read');

  assert.equal((await f.withdraw(documents)).status, 200);
  assert.equal(f.notices().length, 1, 'a second withdrawal adds nothing while the first request is still unsent');

  assert.equal((await f.withdraw(otherFirm)).status, 200);
  assert.equal(f.notices().length, 1, 'firm B holds no assignment, so its withdrawn consent asks nobody');

  // Recorded, not delivered: the firm's own list shows sent notices only (D6711-p2 § Notices).
  const listed = await f.call('GET', '/p/notices', MEMBER_A);
  assert.equal(listed.status, 200, listed.text);
  assert.deepEqual(listed.body.notices, [], 'an awaiting_counsel request never reaches the firm');

  // Before firm A is asked anything: a consent naming firm B, withdrawn, still asks nobody (not firm A instead).
  const g = fixture();
  await g.accept('fp_a', MEMBER_A);
  assert.equal((await g.withdraw(g.consent(FIRM_B, 'people'))).status, 200);
  assert.deepEqual(g.notices(), [], 'the request goes to the firm the consent named, never to the firm holding the case');
});

test('a firm with only an offer read a redacted case and is not asked; a completed firm is', async () => {
  const f = fixture();
  await f.offer('fp_b', 'registered_agent');
  assert.equal((await f.withdraw(f.consent(FIRM_B, 'people'))).status, 200);
  assert.deepEqual(f.notices(), [], 'an unanswered offer holds nothing');

  const g = fixture();
  await g.accept('fp_a', MEMBER_A);
  g.db.exec("UPDATE formation_case_assignments SET state = 'completed' WHERE formation_partner_id = 1");
  assert.equal((await g.withdraw(g.consent(FIRM_A, 'documents'))).status, 200);
  assert.deepEqual(g.notices(), [ASKED(A, 'formation', FOUNDER)], 'a firm that finished still holds what it read');
});

test('HQ closing the case asks every firm holding it, whatever the service, and not an open offer', async () => {
  const f = fixture();
  await f.accept('fp_a', MEMBER_A);
  await f.accept('fp_b', MEMBER_B, 'registered_agent');
  const r = await writeHqCase(f.env, f.admin, 'fc', 'cancel', { reason: 'The founder stopped the formation.' } as any);
  assert.equal((r as any).ok, true, JSON.stringify(r));
  assert.ok(f.one('SELECT closed_at FROM formation_cases WHERE id = 1').closed_at);
  assert.deepEqual(f.notices(), [ASKED(A, 'formation', ADMIN), ASKED(B, 'registered_agent', ADMIN)], 'one per firm, per service it held');
  for (const member of [MEMBER_A, MEMBER_B]) {
    assert.deepEqual((await f.call('GET', '/p/notices', member)).body.notices, [], 'still unsent, so still unseen');
  }

  // Firm B only offered the registered-agent service: it read a redacted case, so the close asks firm A alone.
  const g = fixture();
  await g.accept('fp_a', MEMBER_A);
  await g.offer('fp_b', 'registered_agent');
  assert.equal(((await writeHqCase(g.env, g.admin, 'fc', 'cancel', { reason: 'Stopped.' } as any)) as any).ok, true);
  assert.deepEqual(g.notices(), [ASKED(A, 'formation', ADMIN)]);
});

test('a close after a withdrawal adds nothing for a firm already asked', async () => {
  const f = fixture();
  await f.accept('fp_a', MEMBER_A);
  assert.equal((await f.withdraw(f.consent(FIRM_A, 'people'))).status, 200);
  const r = await writeHqCase(f.env, f.admin, 'fc', 'cancel', { reason: 'Closed after the withdrawal.' } as any);
  assert.equal((r as any).ok, true, JSON.stringify(r));
  assert.deepEqual(f.notices(), [ASKED(A, 'formation', FOUNDER)], 'one unsent request per assignment');
  // Once HQ sends it, a later producer may ask again.
  f.db.exec("UPDATE formation_partner_notices SET delivery = 'sent', sent_at = '2026-12-10 00:00:00'");
  f.db.exec("UPDATE formation_cases SET closed_at = NULL, close_reason = NULL WHERE id = 1");
  const again = await writeHqCase(f.env, f.admin, 'fc', 'cancel', { reason: 'Closed again.' } as any);
  assert.equal((again as any).ok, true, JSON.stringify(again));
  assert.equal(f.notices().length, 2);
});

test('a refused write records no request', async () => {
  const f = fixture();
  await f.accept('fp_a', MEMBER_A);
  const id = f.consent(FIRM_A, 'people');
  const stale = await f.withdraw(id, f.revision() - 1);
  assert.equal(stale.status, 409, stale.text);
  assert.equal(f.one('SELECT withdrawn_at FROM formation_case_consents WHERE id = ?', id).withdrawn_at, null);

  const noReason = await writeHqCase(f.env, f.admin, 'fc', 'cancel', {} as any);
  assert.equal((noReason as any).ok, false);
  assert.equal(f.one('SELECT closed_at FROM formation_cases WHERE id = 1').closed_at, null);
  assert.deepEqual(f.notices(), [], 'neither refused write asked a firm');
});
