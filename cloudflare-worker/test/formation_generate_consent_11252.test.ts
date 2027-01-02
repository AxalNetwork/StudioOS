/**
 * #11252 (D11252): HQ and the forming partner firm generate a formation case's documents, and record an appointee's
 * signed consent to act; either consent lets the filing go. Over the full migrated schema, through the mounted routers.
 * Synthetic people, firms and template bodies only.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/formation_generate_consent_11252.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import hqCases from '../src/routes/admin_formation_cases.ts';
import partnerFormation from '../src/routes/partner_formation.ts';
import founderDocuments from '../src/routes/formation_case_documents.ts';
import { readDocCase, sendForSignature } from '../src/services/formationDocuments.ts';
import { runEnvelopeEffects } from '../src/services/esignEffects.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';

const OWNER = 1, OTHER_ADMIN = 2, FOUNDER = 10, MEMBER = 21, MEMBER_B = 22;
const SHA = 'a'.repeat(64);
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const app = new Hono<any>();
app.route('/hq', hqCases); app.route('/p', partnerFormation); app.route('/f', founderDocuments);
app.onError((e, c) => c.json({ error: e.message }, (AUTH_ERROR_STATUSES[e.message] || 500) as any));
const silent = ['warn', 'log', 'error'] as const;

/** Case `fc` at preparing with one director (Dana) and one shareholder (Sam); firm A forms it, with both consents unless `consents` is false. */
function world(t: any, { consents = ['people', 'documents'] }: { consents?: string[] } = {}) {
  for (const m of silent) t.mock.method(console, m, () => {});
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  const user = db.prepare('INSERT INTO users (id, role, name, email, is_active, founder_id) VALUES (?, ?, ?, ?, 1, ?)');
  user.run(OWNER, 'admin', 'Case Owner', 'owner@example.test', null);
  user.run(OTHER_ADMIN, 'admin', 'Other Admin', 'other@example.test', null);
  user.run(FOUNDER, 'founder', 'Fay Founder', 'fay@example.test', 100);
  user.run(MEMBER, 'partner', 'Firm A staff', 'a@example.test', null);
  user.run(MEMBER_B, 'partner', 'Firm B staff', 'b@example.test', null);
  db.exec(`DELETE FROM super_admins;
    INSERT INTO projects (id, name, founder_id, slug) VALUES (1, 'Acme', 100, 'acme');
    INSERT INTO documents (id, project_id, title, doc_type, status, content) VALUES
      (51, 1, 'Filing pack', 'other', 'generated', NULL),
      (52, NULL, 'Signed consent.pdf', 'other', 'generated', '{"r2_key":"synthetic/52","sha256":"${'c'.repeat(64)}"}'),
      (53, 1, 'Internal note', 'other', 'generated', NULL), (54, 1, 'Not on the case', 'other', 'generated', NULL);
    INSERT INTO formation_catalogue_versions (id, version) VALUES (900, 900);
    INSERT INTO formation_jurisdictions (id, version_id, country) VALUES (900, 900, 'GB');
    INSERT INTO formation_entity_forms (id, version_id, jurisdiction_id, form_key, label) VALUES (900, 900, 900, 'gb_fixture', 'Example form');
    INSERT INTO formation_pack_items (version_id, form_id, item_key, phase, kind, acting_party, title, template_key, counsel_required, position) VALUES
      (900, 900, 'articles', 'before_filing', 'document', 'axal', 'Articles', 'fx_articles', 1, 0),
      (900, 900, 'consent_to_act', 'before_filing', 'document', 'founder', 'Consent to act', 'fx_consent', 1, 1);
    INSERT INTO incorporations (id, user_id, project_id, jurisdiction_id, company_name, registered_agent_name, registered_agent_address, amount_cents, status, paid_at)
      VALUES (7, ${FOUNDER}, 1, 'gb_fixture', 'Acme Ltd', 'Office Co', '1 Office Row', 5000, 'packet_processing', '2026-10-01 09:00:00');
    INSERT INTO formation_cases (id, uid, user_id, intent, project_id, track, stage, waiting_on, hq_owner_user_id, partner_id, form_key, catalogue_version_id)
      VALUES (1, 'fc', ${FOUNDER}, 'convert_project', 1, 'v2', 'preparing', 'hq', ${OWNER}, 101, 'gb_fixture', 900);
    INSERT INTO formation_case_orders (case_id, incorporation_id) VALUES (1, 7);
    INSERT INTO formation_case_people (id, uid, case_id, name, ownership_bps, is_entity, notice_email, residence_country, nationality, date_of_birth, notice_sent_at, notice_partner_id) VALUES
      (101, 'p_dana', 1, 'Dana Director', 6000, 0, 'dana@example.test', 'GB', 'GB', '1980-01-01', '2026-11-27 00:00:00', 101),
      (102, 'p_sam', 1, 'Sam Shareholder', 4000, 0, NULL, 'GB', 'GB', '1980-01-01', '2026-11-27 00:00:00', 101);
    INSERT INTO formation_case_person_roles (person_id, role) VALUES (101, 'director'), (102, 'shareholder');
    INSERT INTO formation_case_screenings (person_id, person_revision, checkpoint, severity, provider_lists, matches)
      SELECT id, revision, 'fixture', 'none', '[]', '[]' FROM formation_case_people;
    INSERT INTO formation_case_documents (uid, case_id, document_id, class, visible_to) VALUES
      ('cd_pack', 1, 51, 'other', 'all'), ('cd_signed', 1, 52, 'evidence', 'hq_partner'), ('cd_private', 1, 53, 'evidence', 'hq_only');`);
  for (const [id, who] of [[1, MEMBER], [2, MEMBER_B]]) {
    db.prepare('INSERT INTO partners (id, name, email) VALUES (?, ?, ?)').run(100 + id, `Firm ${id}`, `f${id}@example.test`);
    db.prepare("INSERT INTO formation_partners (id, uid, partner_id, status, dpa_signed_on, restricted_places_json) VALUES (?, ?, ?, 'verified', '2026-01-01', '[]')").run(id, `fp_${id}`, 100 + id);
    db.prepare("INSERT INTO formation_partner_members (formation_partner_id, user_id, role) VALUES (?, ?, 'staff')").run(id, who);
  }
  db.exec("INSERT INTO formation_case_assignments (uid, case_id, formation_partner_id, partner_id, service, state, offered_by, expires_at, decided_at) VALUES ('as1', 1, 1, 101, 'formation', 'accepted', 1, '2099-01-01 00:00:00', '2026-11-27 00:00:00')");
  for (const scope of consents) db.prepare("INSERT INTO formation_case_consents (case_id, kind, partner_id, scope, text_hash, lawful_basis_key, given_by) VALUES (1, 'share_with_partner', 101, ?, 'fixture', 'test', ?)").run(scope, FOUNDER);
  for (const [slug, body] of [['fx_articles', 'ARTICLES {{company_name}} {{people.director}}'], ['fx_consent', 'CONSENT {{person.name}} for {{company_name}}']]) {
    db.prepare("INSERT INTO legal_templates (slug, title, category, body_md, is_active, is_stub) VALUES (?, ?, 'formation', ?, 1, 0)").run(slug, slug, body);
    db.prepare(`INSERT INTO legal_reviews (object_kind, object_ref, version, version_sha256, review_type, jurisdiction, reviewer_id, requested_by, decision, decided_by, decided_at)
      VALUES ('template', ?, 1, ?, 'initial', 'GB', 1, 1, 'approved', 1, '2026-11-02T00:00:00Z')`).run(slug, sha(body));
  }
  const TOKENS = { get: async (key: string) => [{ source: key.split(':').at(-1), name: 'unrelated listed entity', aliases: [], ref: 'test-list', dob: null, nationality: null }] };
  const env: any = { DB: d1Over(db), JWT_SECRET: randomUUID(), TOKENS, ENVIRONMENT: 'development', FORMATION_PARTNER_ACCESS_ENABLED: 'true' };
  const one = (sql: string, ...a: any[]) => ({ ...db.prepare(sql).get(...a) }) as any;
  const count = (sql: string, ...a: any[]) => Number(one(`SELECT COUNT(*) AS n FROM ${sql}`, ...a).n);
  async function call(who: number, method: string, path: string, body?: any) {
    const jwt = await new SignJWT({ user_id: who }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(env.JWT_SECRET));
    const res = await app.request(path, { method, headers: { authorization: `Bearer ${jwt}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }, env);
    return { status: res.status, body: await res.json() as any };
  }
  const consented = () => one('SELECT consent_to_act_at AS at FROM formation_case_people WHERE id = 101').at;
  return { db, env, one, count, call, consented };
}
type World = ReturnType<typeof world>;
const refused = (r: { status: number; body: any }, status: number, code: string) => {
  assert.deepEqual([r.status, r.body.error], [status, code], JSON.stringify(r.body));
  assert.match(String(r.body.message), /^[A-Z].*\.$/, 'one written sentence');
  assert.doesNotMatch(r.body.message, /could not be made \(|_/);
};
const ok = (r: { status: number; body: any }) => { assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };

// Each party's two writes, so one test holds both to the same rules.
const PARTIES = [
  { name: 'HQ', who: OWNER, audit: 'formation_hq_generate_documents', consentAudit: 'formation_hq_consent_to_act',
    generate: (w: World, who = OWNER) => w.call(who, 'POST', '/hq/fc/generate-documents', {}),
    consent: (w: World, person: string, document: unknown, who = OWNER) => w.call(who, 'POST', '/hq/fc/consent-to-act', { person_uid: person, document_uid: document }) },
  { name: 'the firm', who: MEMBER, audit: 'formation_partner_documents_generated', consentAudit: 'formation_partner_consent_to_act',
    generate: (w: World, who = MEMBER) => w.call(who, 'POST', '/p/cases/fc/documents/generate', {}),
    consent: (w: World, person: string, document: unknown, who = MEMBER) => w.call(who, 'POST', `/p/cases/fc/people/${person}/consent-to-act`, { document_uid: document }) },
] as const;

/** The incorporation filing, with the founder's approval of its pack, taken to `submitted` by the firm. */
async function file(w: World) {
  const f = ok(await w.call(MEMBER, 'POST', '/p/cases/fc/filings', { kind: 'incorporation', pack_document_uid: 'cd_pack', pack_sha256: SHA })).filing.uid;
  w.db.exec("UPDATE formation_filings SET founder_approved_at = datetime('now'), founder_approved_sha256 = pack_sha256");
  const event = (body: any) => w.call(MEMBER, 'POST', `/p/cases/fc/filings/${f}/events`, body);
  return { ready: () => event({ event: 'ready_to_file' }), submit: () => event({ event: 'submitted', submitted_on: '2026-11-28' }) };
}

for (const p of PARTIES) {
  test(`#11252 ${p.name} generates the set, the founder sees the consent and sends it, and the signature lets the case be filed`, async (t) => {
    const w = world(t);
    const r = ok(await p.generate(w));
    assert.deepEqual(r.documents.map((d: any) => [d.template_key, d.person_uid, d.reused]), [['fx_articles', null, false], ['fx_consent', 'p_dana', false]]);
    for (const d of r.documents) assert.deepEqual(w.one('SELECT document_id, sha256 FROM formation_case_documents WHERE uid = ?', d.uid), { document_id: d.document_id, sha256: d.sha256 });
    assert.equal(w.one("SELECT d.content FROM documents d JOIN formation_case_documents c ON c.document_id = d.id WHERE c.template_key = 'fx_consent'").content, 'CONSENT Dana Director for Acme Ltd');
    const event = w.one("SELECT party, actor_user_id, visibility, detail_json FROM formation_case_events WHERE kind = 'documents_generated'");
    assert.deepEqual([event.party, event.actor_user_id, event.visibility], [p.who === OWNER ? 'hq' : 'partner', p.who, 'all']);
    assert.deepEqual(JSON.parse(event.detail_json), { generated: r.documents.map((d: any) => ({ uid: d.uid, template_key: d.template_key })) });
    assert.equal(w.count('admin_audit_log WHERE action = ? AND admin_user_id = ?', p.audit, p.who), 1);

    // A second run reuses both and says so; it adds no event.
    const again = ok(await p.generate(w));
    assert.deepEqual(again.documents.map((d: any) => [d.uid, d.reused]), r.documents.map((d: any) => [d.uid, true]));
    assert.equal(w.count("formation_case_events WHERE kind = 'documents_generated'"), 1);
    assert.equal(w.count('admin_audit_log WHERE action = ?', p.audit), 2);

    const seen = ok(await w.call(FOUNDER, 'GET', '/f/fc/documents')).documents.find((d: any) => d.template_key === 'fx_consent');
    assert.deepEqual(seen.person, { uid: 'p_dana', name: 'Dana Director' });
    const filing = await file(w);
    refused(await filing.ready(), 409, 'consent_to_act_required');

    const sent: any = await sendForSignature(w.env, (await readDocCase(w.env, 1))!, { documentUid: seen.uid, personUid: 'p_dana', purpose: 'consent_to_act' }, {
      send: async (_env, o) => {
        w.db.prepare(`INSERT INTO esign_envelopes (id, envelope_uuid, user_id, document_type, document_title, document_body, body_sha256, created_by, status, signed_r2_key, completed_at)
          VALUES (5, 'env5', NULL, ?, ?, ?, ?, ?, 'completed', 'esign/5.pdf', '2026-11-28 10:00:00')`).run(o.documentType, o.renderedBody.title, o.renderedBody.body, sha(o.renderedBody.body), o.adminUserId);
        w.db.prepare(`INSERT INTO legal_document_files (uid, kind, envelope_id, recipient_id, file_sha256, file_bytes, content_type, renderer, paper_sha256, r2_key)
          VALUES ('lf5', 'signed_copy', 5, 1, ?, 2048, 'application/pdf', 'pdf_lib', ?, 'esign/5.pdf')`).run('f'.repeat(64), 'e'.repeat(64));
        return { envelope_id: 5, envelope_uuid: 'env5', signing_url: 'https://axal.example/sign', email_sent: true };
      },
    });
    assert.equal(sent.ok, true, JSON.stringify(sent));
    await runEnvelopeEffects(w.env, 5, 'https://axal.example');
    assert.equal(w.consented(), '2026-11-28 10:00:00');
    assert.equal(ok(await filing.ready()).stage, 'ready_to_file');
    assert.equal(ok(await filing.submit()).stage, 'submitted');
  });

  test(`#11252 ${p.name} records a signed consent already on the case: the founder sees it and the case can be filed`, async (t) => {
    const w = world(t);
    const filing = await file(w);
    refused(await filing.ready(), 409, 'consent_to_act_required');
    refused(await p.consent(w, 'p_sam', 'cd_signed'), 409, 'not_an_appointee');
    refused(await p.consent(w, 'p_nobody', 'cd_signed'), 404, 'person_not_found');
    for (const bad of ['cd_none', undefined, 52]) refused(await p.consent(w, 'p_dana', bad), 400, 'document_not_on_case');
    assert.equal(w.consented(), null);
    ok(await p.consent(w, 'p_dana', 'cd_signed'));
    assert.ok(w.consented());
    assert.deepEqual(w.one("SELECT uid, class, visible_to, origin, person_id, sha256 FROM formation_case_documents WHERE document_id = 52"),
      { uid: 'cd_signed', class: 'evidence', visible_to: 'all', origin: 'consent_upload', person_id: 101, sha256: 'c'.repeat(64) }, 'the same row, now the consent');
    assert.ok(ok(await w.call(FOUNDER, 'GET', '/f/fc/documents')).documents.some((d: any) => d.uid === 'cd_signed' && d.person.uid === 'p_dana'));
    const event = w.one("SELECT party, actor_user_id, detail_json FROM formation_case_events WHERE kind = 'consent_to_act_recorded'");
    assert.deepEqual([event.party, event.actor_user_id, JSON.parse(event.detail_json)], [p.who === OWNER ? 'hq' : 'partner', p.who, { person_uid: 'p_dana', document_id: 52 }]);
    const audit = JSON.parse(w.one('SELECT filters_json AS details FROM admin_audit_log WHERE action = ?', p.consentAudit).details);
    assert.deepEqual([audit.case_uid, audit.person_uid, audit.document_uid], ['fc', 'p_dana', 'cd_signed']);
    refused(await p.consent(w, 'p_dana', 'cd_signed'), 409, 'consent_already_recorded');
    assert.equal(ok(await filing.ready()).stage, 'ready_to_file');
    assert.equal(ok(await filing.submit()).stage, 'submitted');
  });

  test(`#11252 ${p.name}: an unsigned generated text, or a signed copy e-sign brought back, is not an uploaded consent`, async (t) => {
    const w = world(t);
    const made = ok(await p.generate(w)).documents.find((d: any) => d.template_key === 'fx_consent');
    refused(await p.consent(w, 'p_dana', made.uid), 409, 'consent_not_an_upload');
    w.db.exec("UPDATE formation_case_documents SET origin = 'signed_copy' WHERE uid = 'cd_signed'");
    refused(await p.consent(w, 'p_dana', 'cd_signed'), 409, 'consent_not_an_upload');
    assert.equal(w.consented(), null);
  });

  test(`#11252 ${p.name}: a held or closed case, or one that changes meanwhile, writes nothing`, async (t) => {
    const w = world(t);
    const nothing = () => { assert.equal(w.count("formation_case_documents WHERE origin IS NOT NULL"), 0); assert.equal(w.count('documents'), 4); assert.equal(w.consented(), null); assert.equal(w.count('admin_audit_log'), 0); };
    w.db.exec("UPDATE formation_cases SET hold_reason = 'Counsel reviewing'");
    refused(await p.generate(w), 409, 'case_on_hold'); refused(await p.consent(w, 'p_dana', 'cd_signed'), 409, 'case_on_hold');
    w.db.exec('UPDATE formation_cases SET hold_reason = NULL');
    nothing();

    // The case, or the person, changes between the read and the batch.
    const { batch } = w.env.DB;
    const meanwhile = (sql: string) => { w.env.DB.batch = async (s: any) => { w.env.DB.batch = batch; w.db.exec(sql); return batch.call(w.env.DB, s); }; };
    meanwhile('UPDATE formation_cases SET revision = revision + 1');
    refused(await p.generate(w), 409, 'case_moved'); nothing();
    meanwhile('UPDATE formation_case_people SET revision = revision + 1');
    refused(await p.consent(w, 'p_dana', 'cd_signed'), 409, 'person_moved'); nothing();

    w.db.exec("UPDATE formation_cases SET closed_at = datetime('now')");
    for (const gone of [await p.generate(w), await p.consent(w, 'p_dana', 'cd_signed')]) assert.ok([404, 409].includes(gone.status), JSON.stringify(gone.body));
    nothing();
  });
}

test('#11252 HQ: only the case owner or a Super Admin; no one else, and not on another case\'s person', async (t) => {
  const w = world(t);
  const [hq] = PARTIES;
  refused(await hq.generate(w, OTHER_ADMIN), 403, 'case_owner_required');
  refused(await hq.consent(w, 'p_dana', 'cd_signed', OTHER_ADMIN), 403, 'case_owner_required');
  assert.equal((await hq.generate(w, FOUNDER)).status, 403);
  refused(await w.call(OWNER, 'POST', '/hq/fc/consent-to-act', { document_uid: 'cd_signed' }), 400, 'person_required');
  w.db.exec("INSERT INTO formation_cases (id, uid, user_id, intent, track, stage, waiting_on, hq_owner_user_id) VALUES (2, 'fc2', 10, 'new_company', 'v2', 'preparing', 'hq', 1)");
  refused(await w.call(OWNER, 'POST', '/hq/fc2/consent-to-act', { person_uid: 'p_dana', document_uid: 'cd_signed' }), 404, 'person_not_found');
  refused(await w.call(OWNER, 'POST', '/hq/fc2/generate-documents', {}), 409, 'case_has_no_form');
  w.db.exec("UPDATE formation_cases SET form_key = 'gb_fixture', catalogue_version_id = 900 WHERE id = 2");
  refused(await w.call(OWNER, 'POST', '/hq/fc2/generate-documents', {}), 409, 'case_has_no_order');
  w.db.exec("UPDATE formation_case_people SET case_id = 2 WHERE id = 101");
  refused(await w.call(OWNER, 'POST', '/hq/fc2/consent-to-act', { person_uid: 'p_dana', document_uid: 'cd_signed' }), 400, 'document_not_on_case');
});

test('#11252 the firm: another firm sees no case, both of the founder\'s consents are needed, and an HQ-only file cannot be named', async (t) => {
  const [, firm] = PARTIES;
  const w = world(t);
  for (const who of [MEMBER_B, FOUNDER]) { refused(await firm.generate(w, who), 404, 'case_not_found'); refused(await firm.consent(w, 'p_dana', 'cd_signed', who), 404, 'case_not_found'); }
  refused(await firm.consent(w, 'p_dana', 'cd_private'), 400, 'document_not_on_case');
  w.db.exec("UPDATE formation_case_assignments SET service = 'registered_agent'");
  refused(await firm.generate(w), 403, 'formation_firm_only'); refused(await firm.consent(w, 'p_dana', 'cd_signed'), 403, 'formation_firm_only');
  for (const consents of [['people'], ['documents'], []]) {
    const part = world(t, { consents });
    refused(await firm.generate(part), 403, 'consent_required'); refused(await firm.consent(part, 'p_dana', 'cd_signed'), 403, 'consent_required');
    assert.equal(part.count("formation_case_documents WHERE origin IS NOT NULL"), 0);
  }
  // The assignment ends between the check and the batch.
  const gone = world(t);
  const { batch } = gone.env.DB;
  for (const [run, code] of [[() => firm.generate(gone), 'case_moved'], [() => firm.consent(gone, 'p_dana', 'cd_signed'), 'person_moved']] as const) {
    gone.db.exec("UPDATE formation_case_assignments SET state = 'accepted'");
    gone.env.DB.batch = async (s: any) => { gone.env.DB.batch = batch; gone.db.exec("UPDATE formation_case_assignments SET state = 'withdrawn'"); return batch.call(gone.env.DB, s); };
    refused(await run(), 409, code);
  }
  assert.equal(gone.count("formation_case_documents WHERE origin IS NOT NULL"), 0);
  assert.equal(gone.consented(), null);
});

test('#11252 one signed page for two directors keeps the first person, and both consents are recorded', async (t) => {
  const w = world(t);
  w.db.exec("INSERT INTO formation_case_person_roles (person_id, role) VALUES (102, 'secretary')");
  const [hq] = PARTIES;
  ok(await hq.consent(w, 'p_dana', 'cd_signed')); ok(await hq.consent(w, 'p_sam', 'cd_signed'));
  assert.equal(w.one('SELECT person_id FROM formation_case_documents WHERE document_id = 52').person_id, 101);
  assert.equal(w.count('formation_case_people WHERE consent_to_act_at IS NOT NULL'), 2);
  assert.equal(w.count("formation_case_events WHERE kind = 'consent_to_act_recorded'"), 2);
});

test('#11252 another run that wrote a document first aborts this one whole; a template named twice is written once', async (t) => {
  const w = world(t);
  const [hq] = PARTIES;
  const { batch } = w.env.DB;
  w.env.DB.batch = async (s: any) => {
    w.env.DB.batch = batch;
    w.db.exec(`INSERT INTO documents (id, project_id, title, doc_type, status, content, template_name) VALUES (60, 1, 'Articles', 'other', 'generated', 'x', 'fx_articles');
      INSERT INTO formation_case_documents (uid, case_id, document_id, class, visible_to, origin, template_key) VALUES ('cd_first', 1, 60, 'other', 'all', 'generated', 'fx_articles')`);
    return batch.call(w.env.DB, s);
  };
  refused(await hq.generate(w), 409, 'case_moved');
  assert.equal(w.count("formation_case_documents WHERE origin = 'generated'"), 1);
  assert.equal(w.count("formation_case_events WHERE kind = 'documents_generated'") + w.count('admin_audit_log'), 0);
  assert.deepEqual(ok(await hq.generate(w)).documents.map((d: any) => [d.template_key, d.reused]), [['fx_articles', true], ['fx_consent', false]], 'the next run reuses it');

  const twice = world(t);
  twice.db.exec(`INSERT INTO formation_pack_items (version_id, form_id, item_key, phase, kind, acting_party, title, template_key, counsel_required, position)
    VALUES (900, 900, 'articles_again', 'before_filing', 'document', 'axal', 'Articles', 'fx_articles', 1, 2)`);
  const docs = ok(await hq.generate(twice)).documents;
  assert.deepEqual(docs.map((d: any) => d.template_key), ['fx_articles', 'fx_consent', 'fx_articles']);
  assert.equal(docs[0].uid, docs[2].uid);
  assert.equal(twice.count("documents WHERE template_name = 'fx_articles'"), 1);
});

test('#11252 a legacy form\'s venture document is put on the case, and the event names only what was generated', async (t) => {
  const w = world(t);
  w.db.exec(`UPDATE formation_entity_forms SET legacy_gate = '1', form_key = 'uk_ltd' WHERE id = 900; UPDATE formation_cases SET form_key = 'uk_ltd';
    UPDATE formation_pack_items SET template_key = 'uk_memorandum_of_association' WHERE form_id = 900 AND position = 0;
    UPDATE formation_pack_items SET template_key = 'uk_form_in01_kit', item_key = 'in01' WHERE form_id = 900 AND position = 1;
    INSERT INTO documents (id, project_id, title, doc_type, status, content, template_name) VALUES (61, 1, 'Memorandum', 'other', 'generated', 'made earlier', 'uk_memorandum_of_association');
    INSERT INTO legal_templates (slug, title, category, body_md, is_active, is_stub) VALUES ('uk_form_in01_kit', 'IN01', 'formation', 'IN01 {{company_name}}', 1, 0)
      ON CONFLICT(slug) DO UPDATE SET body_md = excluded.body_md, is_active = 1, is_stub = 0`);
  const docs = ok(await PARTIES[0].generate(w)).documents;
  assert.deepEqual(docs.map((d: any) => [d.template_key, d.reused, d.document_id === 61]), [['uk_memorandum_of_association', true, true], ['uk_form_in01_kit', false, false]]);
  assert.equal(docs[0].sha256, sha('made earlier'));
  const event = JSON.parse(w.one("SELECT detail_json FROM formation_case_events WHERE kind = 'documents_generated'").detail_json);
  assert.deepEqual(event.generated, [{ uid: docs[1].uid, template_key: 'uk_form_in01_kit' }]);
});
