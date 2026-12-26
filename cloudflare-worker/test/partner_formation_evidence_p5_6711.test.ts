/**
 * D6711 part 5 (#6711, P3 of #6680) — a partner firm's evidence upload and its
 * own read of it (routes/partner_formation_evidence.ts,
 * services/formationPartnerEvidence.ts), on the full migrated schema, with the
 * three partner routers mounted by the real mount planner:
 *   - a file over the other routers' 8 KB cap is stored, and their cap stays;
 *   - the switch and the branch refuse both routes; other firms get 404, an
 *     unanswered offer 403, and nothing is stored;
 *   - only a PDF of a listed class, with the identity statement;
 *   - the stored row names no project or company and is not the founder's;
 *   - a pack or certificate uploaded as evidence reaches the founder once a filing names it;
 *   - the same file twice is one record; a failed write leaves no file and no row,
 *     and a write that committed behind an error keeps its file;
 *   - a read needs the documents consent and is logged before the bytes go.
 *
 * Every firm, person and document is made up. R2 is in memory.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/partner_formation_evidence_p5_6711.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import * as base from '../src/routes/partner_formation.ts';
import * as evidence from '../src/routes/partner_formation_evidence.ts';
import * as requests from '../src/routes/partner_formation_requests.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { planMounts } from '../src/util/routeRegistry.ts';
import { offerCase } from '../src/services/formationAssignments.ts';
import { evidenceFileName } from '../src/services/formationPartnerEvidence.ts';
import { recordClassOf } from '../src/services/recordErasure.ts';
import { memR2 } from './_mem_r2.mjs';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { formationScreeningFixture } from './_formation_screening_fixture.mjs';
import { d1Over } from './_d1_sqlite.mjs';

const SECRET = 'fixture-only-partner-formation-key-6711-p5';
const ADMIN = 1, FOUNDER = 10, MEMBER_A = 21, MEMBER_B = 22, OUTSIDER = 24;
const A = 1, B = 2;
const FIRM_A = 101, FIRM_B = 102;
const MB = 1024 * 1024;

const app = new Hono<any>();
const planned = planMounts([base, evidence, requests].map((m, i) => ({ file: ['partner_formation', 'partner_formation_evidence', 'partner_formation_requests'][i], mount: m.mount })) as any);
for (const p of planned) app.route(p.path, p.router);
app.onError((e, c) => c.json({ error: e.message }, (AUTH_ERROR_STATUSES[e.message] || 500) as any));

const pdf = (text = 'example receipt', size = 0, name = 'receipt.pdf') => {
  const start = new TextEncoder().encode('%PDF-1.4 ' + text);
  const bytes = new Uint8Array(Math.max(size, start.length));
  bytes.set(start);
  return new File([bytes], name, { type: 'application/pdf' });
};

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
  const files = memR2() as any;
  const held = new Set<string>();
  const [memPut, memDelete] = [files.put, files.delete];
  files.put = async (k: string, ...a: any[]) => { const r = await memPut(k, ...a); if (r) held.add(k); return r; };
  files.delete = async (k: string | string[]) => { for (const x of [k].flat()) held.delete(x); return memDelete(k); };
  const env = { TOKENS: tokens, FILES: files, DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development', ...envExtra } as any;
  const one = (sql: string, ...args: any[]) => ({ ...db.prepare(sql).get(...args) }) as any;
  const count = (sql: string, ...args: any[]) => Number(one(sql, ...args).n);
  async function call(method: string, path: string, who: number, body?: any) {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + await new SignJWT({ user_id: who }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET)),
    };
    const res = await app.request('/api/partner/formation' + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }, env);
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
  async function send(who: number, fields: Record<string, any> = {}, uid = 'fc', claims: Record<string, unknown> = {}) {
    const fd = new FormData();
    const all: Record<string, any> = { file: pdf(), class: 'evidence', not_identity_document: 'true', ...fields };
    for (const [k, v] of Object.entries(all)) if (v !== undefined) v instanceof File ? fd.append(k, v) : fd.append(k, String(v));
    return raw('POST', `/cases/${uid}/evidence`, who, fd, claims);
  }
  async function raw(method: string, path: string, who: number, body?: any, claims: Record<string, unknown> = {}) {
    const auth = 'Bearer ' + await new SignJWT({ user_id: who, ...claims }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
    const res = await app.request('/api/partner/formation' + path, { method, headers: { Authorization: auth }, body }, env);
    const bytes = new Uint8Array(await res.arrayBuffer());
    const text = new TextDecoder().decode(bytes);
    let parsed: any = null;
    try { parsed = JSON.parse(text); } catch { /* a file */ }
    return { status: res.status, headers: res.headers, bytes, text, body: parsed };
  }
  const keys = () => [...held];
  return { db, files, keys, send, raw, env, one, count, call, offer, consent, noticed, accepted, admin };
}

const ok = (r: { status: number; text: string; body: any }) => { assert.equal(r.status, 200, r.text); return r.body; };
const refused = (r: { status: number; text: string; body: any }, status: number, code: string) => {
  assert.equal(r.status, status, r.text);
  assert.equal(r.body.error, code, r.text);
  assert.equal(typeof r.body.message, 'string');
};


const stored = (r: { status: number; text: string; body: any }) => { assert.equal(r.status, 201, r.text); return r.body.document; };
const rows = (f: ReturnType<typeof fixture>) => [
  f.count('SELECT COUNT(*) n FROM documents'), f.count('SELECT COUNT(*) n FROM formation_case_documents'),
  f.count("SELECT COUNT(*) n FROM formation_case_events WHERE kind = 'partner_evidence_uploaded'"), f.keys().length];

test('a file far over the other routers\' 8 KB cap is stored whole; their cap still holds', async () => {
  const f = fixture();
  await f.accepted();
  const doc = stored(await f.send(MEMBER_A, { file: pdf('big', 2 * MB) }));
  assert.equal(f.keys().length, 1);
  assert.match(f.keys()[0], /^formation-evidence\/fc\/[0-9a-f-]{36}\.pdf$/);
  assert.equal(recordClassOf(f.keys()[0]), 'files-formation-evidence');
  const back = await f.raw('GET', `/cases/fc/evidence/${doc.uid}/file`, MEMBER_A);
  assert.equal(back.bytes.byteLength, 2 * MB);
  refused(await f.call('POST', '/cases/fc/notes', MEMBER_A, { text: 'x'.repeat(9000) }), 413, 'payload_too_large');
  ok(await f.call('GET', '/cases/fc', MEMBER_A));
});

test('both routes answer 404 partner_formation_off unless switched on, and on a branch', async () => {
  for (const env of [{ FORMATION_PARTNER_ACCESS_ENABLED: undefined }, { FORMATION_PARTNER_ACCESS_ENABLED: '1' }, { FORMATION_PARTNER_ACCESS_ENABLED: 'true', BRANCH_CODE: 'acme' }]) {
    const f = fixture(env);
    refused(await f.send(MEMBER_A), 404, 'partner_formation_off');
    refused(await f.raw('GET', '/cases/fc/evidence/x/file', MEMBER_A), 404, 'partner_formation_off');
    assert.equal(f.keys().length, 0);
  }
});

test('another firm, an outsider and the founder get 404, an unanswered offer 403, a revoked member 404; nothing is stored', async () => {
  const f = fixture();
  await f.offer('fc2', 'fp_b');
  await f.accepted();
  const doc = stored(await f.send(MEMBER_A));
  const before = rows(f);
  for (const who of [MEMBER_B, OUTSIDER, FOUNDER]) {
    refused(await f.send(who), 404, 'case_not_found');
    refused(await f.raw('GET', `/cases/fc/evidence/${doc.uid}/file`, who), 404, 'case_not_found');
  }
  refused(await f.send(MEMBER_B, {}, 'fc2'), 403, 'offer_not_accepted');
  refused(await f.send(MEMBER_A, {}, 'nocase'), 404, 'case_not_found');
  f.db.exec(`UPDATE formation_partner_members SET revoked_at = datetime('now') WHERE user_id = ${MEMBER_A}`);
  refused(await f.send(MEMBER_A, { file: pdf('later') }), 404, 'case_not_found');
  assert.deepEqual(rows(f), before);
});

test('only a PDF of a listed class, with the identity statement, up to 10 MB', async () => {
  const f = fixture();
  await f.accepted();
  const before = rows(f);
  for (const [fields, status, code] of [
    [{ class: undefined }, 400, 'class_invalid'], [{ class: 'other' }, 400, 'class_invalid'], [{ class: 'identity' }, 400, 'class_invalid'],
    [{ class: 'filing_pack' }, 400, 'class_set_by_filing'], [{ class: 'certificate' }, 400, 'class_set_by_filing'],
    [{ not_identity_document: undefined }, 400, 'identity_statement_required'], [{ not_identity_document: 'false' }, 400, 'identity_statement_required'],
    [{ file: undefined }, 400, 'file_required'], [{ file: 'a string' }, 400, 'file_required'],
    [{ file: new File([], 'empty.pdf') }, 400, 'file_required'],
    [{ file: new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], 'photo.pdf', { type: 'application/pdf' }) }, 415, 'file_type'],
    [{ file: pdf('x', 10 * MB + 1) }, 413, 'file_too_large'], [{ file: pdf('x', 11 * MB) }, 413, 'file_too_large'],
  ] as const) refused(await f.send(MEMBER_A, fields as any), status, code);
  refused(await f.raw('POST', '/cases/fc/evidence', MEMBER_A, 'not a form'), 400, 'invalid_form');
  assert.deepEqual(rows(f), before);
  stored(await f.send(MEMBER_A, { file: pdf('x', 10 * MB) }));
  f.env.FILES = undefined;
  refused(await f.send(MEMBER_A, { file: pdf('no store') }), 503, 'storage_unavailable');
});

test('the row names no project or company, HQ and the firm see it, the founder does not; the event says what was stated', async () => {
  const f = fixture();
  await f.accepted();
  const doc = stored(await f.send(MEMBER_A, { class: 'registry_receipt', file: pdf('r', 0, '../a"b\r\n;é receipt.PDF') }));
  assert.deepEqual([doc.class, doc.filing, doc.file_name], ['registry_receipt', null, '..ab receipt.pdf']);
  const r = f.one(`SELECT d.project_id, d.company_id, d.uploaded_by, d.content, cd.visible_to, cd.added_by, cd.sha256, cd.case_id
    FROM formation_case_documents cd JOIN documents d ON d.id = cd.document_id WHERE cd.uid = ?`, doc.uid);
  assert.deepEqual([r.project_id, r.company_id, r.uploaded_by, r.visible_to, r.added_by, r.case_id], [null, null, MEMBER_A, 'hq_partner', MEMBER_A, 1]);
  assert.equal(r.sha256, doc.sha256);
  assert.equal(JSON.parse(r.content).r2_key, f.keys()[0]);
  const ev = f.one("SELECT party, visibility, detail_json FROM formation_case_events WHERE kind = 'partner_evidence_uploaded'");
  assert.deepEqual([ev.party, ev.visibility], ['partner', 'hq_partner']);
  assert.deepEqual(JSON.parse(ev.detail_json), { document_uid: doc.uid, class: 'registry_receipt', sha256: doc.sha256, stated_not_identity_document: true });
  assert.equal(f.count("SELECT COUNT(*) n FROM activity_logs WHERE action = 'formation_partner_evidence_uploaded' AND user_id = ?", MEMBER_A), 1);
  const listed = ok(await f.call('GET', '/cases/fc', MEMBER_A));
  assert.ok(JSON.stringify(listed.documents).includes(doc.uid));
  // No answer carries where the file is kept.
  assert.ok(!JSON.stringify([doc, listed]).includes('formation-evidence/'));
  assert.equal(evidenceFileName(null), 'evidence.pdf');
});

test('a pack uploaded as evidence becomes the founder\'s to see once a filing names it; evidence may name a filing of the case', async () => {
  const f = fixture();
  await f.accepted();
  const doc = stored(await f.send(MEMBER_A, { file: pdf('pack') }));
  const filing = ok(await f.call('POST', '/cases/fc/filings', MEMBER_A, { kind: 'incorporation' })).filing.uid;
  ok(await f.call('POST', `/cases/fc/filings/${filing}/pack`, MEMBER_A, { pack_document_uid: doc.uid, pack_sha256: doc.sha256 }));
  const pack = f.one(`SELECT cd.visible_to, cd.document_id = (SELECT document_id FROM formation_case_documents WHERE uid = ?) AS same
    FROM formation_case_documents cd WHERE cd.class = 'filing_pack'`, doc.uid);
  assert.deepEqual([pack.visible_to, pack.same], ['all', 1]);
  const receipt = stored(await f.send(MEMBER_A, { class: 'registry_receipt', filing_uid: filing, file: pdf('receipt') }));
  assert.equal(receipt.filing, filing);
  // The same bytes for a filing are not the copy that names none.
  const linked = stored(await f.send(MEMBER_A, { filing_uid: filing, file: pdf('pack') }));
  assert.deepEqual([linked.filing, linked.uid !== doc.uid], [filing, true]);
  refused(await f.send(MEMBER_A, { filing_uid: 'nofiling', file: pdf('z') }), 400, 'filing_not_on_case');
  // A firm that holds another service of the case does not record its filings.
  f.db.exec("UPDATE formation_case_assignments SET service = 'registered_agent' WHERE case_id = 1");
  refused(await f.send(MEMBER_A, { filing_uid: filing, file: pdf('z') }), 403, 'formation_firm_only');
});

test('the same file twice is one record, in turn or at once; another class is its own', async () => {
  const f = fixture();
  await f.accepted();
  const first = stored(await f.send(MEMBER_A));
  const after = rows(f);
  const again = ok(await f.send(MEMBER_A));
  assert.deepEqual([again.already_stored, again.document.uid], [true, first.uid]);
  assert.deepEqual(rows(f), after);
  stored(await f.send(MEMBER_A, { class: 'registry_query' }));
  // A repeat stores nothing, so there is nothing to erase.
  const erased = () => f.count("SELECT COUNT(*) n FROM record_suppression_ledger WHERE reason = 'unreferenced'");
  assert.equal(erased(), 0);
  // The same file lands in another call while this one is storing its copy: one record, and this copy goes.
  const put = f.files.put;
  let inner: any = null;
  f.files.put = async (...a: any[]) => { const r = await put(...a); f.files.put = put; inner = await f.send(MEMBER_A, { file: pdf('twin') }); return r; };
  const outer = ok(await f.send(MEMBER_A, { file: pdf('twin') }));
  assert.deepEqual([outer.already_stored, outer.document.uid], [true, stored(inner).uid]);
  assert.equal(erased(), 1);
  assert.equal(f.keys().length, 3);
});

test('a write refused after the file is stored leaves no file; a committed one behind an error keeps it', async () => {
  const f = fixture();
  await f.accepted();
  const before = rows(f);
  // The firm is taken off the case between the access check and the write.
  const put = f.files.put.bind(f.files);
  f.files.put = async (...a: any[]) => { const r = await put(...a); f.db.exec("UPDATE formation_case_assignments SET state = 'withdrawn' WHERE case_id = 1"); return r; };
  refused(await f.send(MEMBER_A), 409, 'case_moved');
  assert.deepEqual(rows(f), before);
  assert.equal(f.count("SELECT COUNT(*) n FROM record_suppression_ledger WHERE reason = 'unreferenced' AND record_class = 'files-formation-evidence'"), 1);
  f.files.put = put;
  f.db.exec("UPDATE formation_case_assignments SET state = 'accepted' WHERE case_id = 1");

  const batch = f.env.DB.batch.bind(f.env.DB);
  const failEvidence = (commit: boolean) => { f.env.DB.batch = async (s: any[]) => {
    if (s.length !== 5) return batch(s);
    if (commit) await batch(s);
    throw new Error('D1_ERROR: connection lost');
  }; };
  failEvidence(false);
  refused(await f.send(MEMBER_A), 503, 'partner_formation_unreadable');
  assert.deepEqual(rows(f), before);
  failEvidence(true);
  refused(await f.send(MEMBER_A), 503, 'partner_formation_unreadable');
  assert.equal(f.keys().length, 1);
  f.env.DB.batch = batch;
  // The retry finds the record the lost answer wrote.
  assert.equal(ok(await f.send(MEMBER_A)).already_stored, true);
  assert.equal(f.keys().length, 1);
});

test('a file belongs to the firm it was uploaded for, not to a firm its uploader once worked at', async () => {
  const f = fixture();
  await f.accepted();
  const forA = stored(await f.send(MEMBER_A));
  // The case passes to firm B, and the same person now works there.
  f.db.exec(`UPDATE formation_case_assignments SET state = 'withdrawn' WHERE case_id = 1;
    UPDATE formation_cases SET partner_id = ${FIRM_B} WHERE id = 1;
    INSERT INTO formation_case_assignments (uid, case_id, formation_partner_id, partner_id, service, state, offered_by, expires_at)
      VALUES ('b-forms', 1, ${B}, ${FIRM_B}, 'formation', 'accepted', ${ADMIN}, '2099-01-01 00:00:00');
    UPDATE formation_partner_members SET revoked_at = datetime('now') WHERE user_id = ${MEMBER_A};
    INSERT INTO formation_partner_members (formation_partner_id, user_id, role) VALUES (${B}, ${MEMBER_A}, 'staff')`);
  f.noticed(FIRM_B); f.consent(FIRM_B, 'people'); f.consent(FIRM_B, 'documents');
  for (const who of [MEMBER_A, MEMBER_B]) refused(await f.raw('GET', `/cases/fc/evidence/${forA.uid}/file`, who), 404, 'evidence_not_found');
  // The same bytes for firm B are B's own record, and B opens it.
  const forB = stored(await f.send(MEMBER_A));
  assert.notEqual(forB.uid, forA.uid);
  assert.equal((await f.raw('GET', `/cases/fc/evidence/${forB.uid}/file`, MEMBER_B)).status, 200);
  // The case returns to firm A: B's file, uploaded by A's former member, stays B's.
  f.db.exec(`UPDATE formation_case_assignments SET state = 'withdrawn' WHERE uid = 'b-forms';
    UPDATE formation_cases SET partner_id = ${FIRM_A} WHERE id = 1;
    INSERT INTO formation_case_assignments (uid, case_id, formation_partner_id, partner_id, service, state, offered_by, expires_at)
      VALUES ('a-again', 1, ${A}, ${FIRM_A}, 'formation', 'accepted', ${ADMIN}, '2099-01-01 00:00:00');
    INSERT INTO formation_partner_members (formation_partner_id, user_id, role) VALUES (${A}, ${OUTSIDER}, 'staff')`);
  f.noticed(FIRM_A);
  assert.equal((await f.raw('GET', `/cases/fc/evidence/${forA.uid}/file`, OUTSIDER)).status, 200);
  refused(await f.raw('GET', `/cases/fc/evidence/${forB.uid}/file`, OUTSIDER), 404, 'evidence_not_found');
});

test('a firm that holds only another service neither uploads nor opens, and is not told the founder refused', async () => {
  const f = fixture();
  await f.accepted();
  const doc = stored(await f.send(MEMBER_A));
  f.db.exec(`INSERT INTO formation_case_assignments (uid, case_id, formation_partner_id, partner_id, service, state, offered_by, expires_at)
    VALUES ('b-agent', 1, ${B}, ${FIRM_B}, 'registered_agent', 'accepted', ${ADMIN}, '2099-01-01 00:00:00')`);
  const before = rows(f);
  refused(await f.send(MEMBER_B, { file: pdf('agent') }), 403, 'formation_firm_only');
  refused(await f.raw('GET', `/cases/fc/evidence/${doc.uid}/file`, MEMBER_B), 403, 'formation_firm_only');
  assert.deepEqual(rows(f), before);
});

test('an upload is lost when the member stops acting for the forming firm while the file is stored', async () => {
  const left = `UPDATE formation_partner_members SET revoked_at = datetime('now') WHERE user_id = ${MEMBER_A} AND formation_partner_id = ${A};`;
  const passed = `UPDATE formation_case_assignments SET state = 'withdrawn' WHERE case_id = 1 AND formation_partner_id = ${A};
    UPDATE formation_cases SET partner_id = ${FIRM_B} WHERE id = 1; UPDATE formation_case_assignments SET service = 'formation' WHERE uid = 'b-agent';`;
  // Only their membership ends, or the case also passes to the other firm they work for.
  for (const during of [left, left + passed]) {
    const f = fixture();
    await f.accepted();
    // The member also works for firm B, which holds another service, so they still reach the case.
    f.db.exec(`INSERT INTO formation_case_assignments (uid, case_id, formation_partner_id, partner_id, service, state, offered_by, expires_at)
        VALUES ('b-agent', 1, ${B}, ${FIRM_B}, 'registered_agent', 'accepted', ${ADMIN}, '2099-01-01 00:00:00');
      INSERT INTO formation_partner_members (formation_partner_id, user_id, role) VALUES (${B}, ${MEMBER_A}, 'staff')`);
    const before = rows(f);
    const put = f.files.put.bind(f.files);
    f.files.put = async (k: string, ...a: any[]) => { const r = await put(k, ...a); f.db.exec(during); return r; };
    refused(await f.send(MEMBER_A), 409, 'case_moved');
    assert.deepEqual(rows(f), before);
  }
});

test('a support session cannot upload in the member\'s name', async () => {
  const f = fixture();
  await f.accepted();
  const before = rows(f);
  refused(await f.send(MEMBER_A, {}, 'fc', { impersonated_by: ADMIN }), 403, 'support_session');
  assert.deepEqual(rows(f), before);
});

test('a read needs the documents consent, is logged before the bytes, and opens only the firm\'s own evidence', async () => {
  const f = fixture();
  await f.accepted(false);
  const doc = stored(await f.send(MEMBER_A));
  const path = `/cases/fc/evidence/${doc.uid}/file`;
  const log = () => f.count("SELECT COUNT(*) n FROM formation_case_access_log WHERE what = 'documents'");
  refused(await f.raw('GET', path, MEMBER_A), 403, 'consent_required');
  f.consent(FIRM_A, 'people');
  f.consent(FIRM_B, 'documents');
  refused(await f.raw('GET', path, MEMBER_A), 403, 'consent_required');
  assert.equal(log(), 0);
  f.consent(FIRM_A, 'documents');
  const r = await f.raw('GET', path, MEMBER_A);
  assert.equal(r.status, 200);
  assert.equal(r.text, '%PDF-1.4 example receipt');
  assert.deepEqual(['content-type', 'content-disposition', 'x-content-type-options', 'cache-control'].map((h) => r.headers.get(h)),
    ['application/pdf', 'attachment; filename="receipt.pdf"', 'nosniff', 'private, no-store']);
  assert.equal(log(), 1);
  // Case documents that are not a firm's upload, one of another case, and an unknown one: not found, not logged.
  for (const uid of ['doc_pack', 'doc_hq', 'nodoc']) refused(await f.raw('GET', `/cases/fc/evidence/${uid}/file`, MEMBER_A), 404, 'evidence_not_found');
  // A document this member added some other way is not evidence.
  f.db.exec(`UPDATE documents SET uploaded_by = ${MEMBER_A} WHERE id = 504`);
  refused(await f.raw('GET', '/cases/fc/evidence/doc_pack/file', MEMBER_A), 404, 'evidence_not_found');
  // The firm holds the other case too: consent is per case, so this case's address does not open that case's file.
  f.db.exec(`INSERT INTO formation_case_assignments (uid, case_id, formation_partner_id, partner_id, service, state, offered_by, offered_at, expires_at)
    SELECT 'other-case', 2, formation_partner_id, partner_id, service, state, offered_by, offered_at, expires_at FROM formation_case_assignments WHERE case_id = 1`);
  f.db.exec(`UPDATE formation_case_documents SET case_id = 2 WHERE uid = '${doc.uid}'`);
  refused(await f.raw('GET', path, MEMBER_A), 404, 'evidence_not_found');
  f.db.exec(`UPDATE formation_case_documents SET case_id = 1, visible_to = 'hq_only' WHERE uid = '${doc.uid}'`);
  refused(await f.raw('GET', path, MEMBER_A), 404, 'evidence_not_found');
  // A colleague's upload is the firm's, also after they left.
  f.db.exec(`UPDATE formation_case_documents SET visible_to = 'hq_partner' WHERE uid = '${doc.uid}';
    INSERT INTO formation_partner_members (formation_partner_id, user_id, role, revoked_at) VALUES (${A}, ${OUTSIDER}, 'staff', datetime('now'));
    UPDATE documents SET uploaded_by = ${OUTSIDER} WHERE template_name = 'formation_partner_evidence'`);
  assert.equal((await f.raw('GET', path, MEMBER_A)).status, 200);
  // The log cannot be written: no bytes, and the file is not even fetched.
  let fetched = 0;
  const get = f.files.get.bind(f.files);
  f.files.get = async (k: string) => { fetched += 1; return get(k); };
  f.db.exec("CREATE TRIGGER no_log BEFORE INSERT ON formation_case_access_log BEGIN SELECT RAISE(ABORT, 'log down'); END");
  refused(await f.raw('GET', path, MEMBER_A), 503, 'partner_formation_unreadable');
  assert.equal(fetched, 0);
  f.db.exec('DROP TRIGGER no_log');
  await f.files.delete(f.keys()[0]);
  refused(await f.raw('GET', path, MEMBER_A), 503, 'evidence_file_missing');
});
