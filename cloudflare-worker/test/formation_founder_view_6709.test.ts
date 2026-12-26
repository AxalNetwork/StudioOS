/** D6709 (#6709): the founder case read carries what is recorded and nothing else, through the real route and writers. Synthetic data. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { openSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import router from '../src/routes/formation_cases.ts';
import { transition } from '../src/services/formationCase.ts';
import { projectMoveStatements } from '../src/services/projectMove.ts';
import { filingRows, caseState, registrationFacts, afterRegistration } from '../../frontend/src/pages/incorporate/caseTrackerModel.js';

const SECRET = 'synthetic-founder-view-6709-only'.repeat(2);
const app = new Hono<any>();
app.route('/api/formation/cases', router);

function fixture(stage = 'submitted') {
  const db = openSchema();
  db.exec(`INSERT INTO founders (id, name, email) VALUES (10, 'Synthetic founder', 'founder@example.test');
    INSERT INTO users (id, name, email, role, founder_id) VALUES (10, 'Synthetic founder', 'founder@example.test', 'founder', 10),
      (11, 'Other founder', 'other@example.test', 'founder', NULL), (12, 'Synthetic HQ', 'hq@example.test', 'admin', NULL);
    INSERT INTO company_profiles (id, uid, company_name, legal_name) VALUES (10, 'company-6709', 'Working name', 'Synthetic Recorded Ltd');
    INSERT INTO projects (id, uid, name, founder_id, company_id) VALUES (10, 'project-6709', 'Synthetic project', 10, 10);
    INSERT INTO formation_catalogue_versions(id,version,status) VALUES (6709,6709,'draft');
    INSERT INTO formation_jurisdictions(id,version_id,country) VALUES (6709,6709,'GB');
    INSERT INTO formation_entity_forms(id,version_id,jurisdiction_id,form_key,label) VALUES (6709,6709,6709,'synthetic_form','Synthetic form');
    INSERT INTO formation_sources(id,kind,title,url) VALUES (6709,'registry','Synthetic evidence','https://example.test/pack');
    INSERT INTO documents (id, uid, title) VALUES (70, 'doc-cert', 'Certificate');`);
  db.prepare(`INSERT INTO formation_cases (id, uid, user_id, intent, project_id, track, stage, form_key, catalogue_version_id, partner_id, waiting_on)
    VALUES (1, 'case-6709', 10, 'convert_project', 10, 'v2', ?, 'synthetic_form', 6709, 77, 'registry')`).run(stage);
  const env = { DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development' } as any;
  const filing = (id: number, o: Record<string, unknown> = {}) => {
    const f = { state: 'submitted', kind: 'incorporation', authority_name: 'Synthetic Registry', reference: `REF-${id}`, submitted_on: '2026-12-01',
      attempt: id, recorded_after_the_fact: 1, ...o } as Record<string, any>;
    const keys = Object.keys(f);
    db.prepare(`INSERT INTO formation_filings (id, uid, case_id, ${keys.join(', ')}) VALUES (?, ?, 1, ${keys.map(() => '?').join(', ')})`).run(id, `filing-${id}`, ...Object.values(f));
  };
  const event = (filingId: number, revision: number, to: string, on: string | null, detail: unknown) => db.prepare(
    'INSERT INTO formation_filing_events (filing_id, from_state, to_state, to_revision, occurred_on, detail_json) VALUES (?, ?, ?, ?, ?, ?)')
    .run(filingId, 'submitted', to, revision, on, JSON.stringify(detail));
  const read = async (user = 10) => {
    const token = await new SignJWT({ user_id: user }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
    const res = await app.request('/api/formation/cases/case-6709', { headers: { authorization: `Bearer ${token}` } }, env);
    const text = await res.text();
    return { status: res.status, text, view: res.status === 200 ? JSON.parse(text) : null };
  };
  return { db, env, filing, event, read, close: () => db.close() };
}
const OPTIONAL = ['closed', 'registration', 'after_registration', 'expected_days'];

test('nothing recorded: no optional key, an explicit empty filings list, and never a duration', async () => {
  const f = fixture('preparing');
  try {
    f.filing(1, { state: 'prepared', submitted_on: null });
    const { view } = await f.read();
    for (const k of OPTIONAL) assert.equal(k in view.case, false, k);
    assert.deepEqual(view.case.filings, [], 'a filing being prepared is not a filing with the registry');
    assert.equal(caseState(view), null);
  } finally { f.close(); }
});

test('a registry question carries what was asked, only while it is open', async () => {
  const f = fixture('registry_query');
  try {
    f.filing(1, { state: 'queried', revision: 3 });
    f.event(1, 1, 'queried', '2026-12-02', { party: 'hq', note: 'An older question' });
    f.event(1, 3, 'queried', '2026-12-05', { party: 'hq', note: 'Which address is the office?', reason: 'INTERNAL-REASON', recorded_for_partner_id: 77 });
    const { view, text } = await f.read();
    assert.deepEqual(view.case.filings, [{ uid: 'filing-1', registry: 'Synthetic Registry', reference: 'REF-1', submitted_on: '2026-12-01',
      state: 'registry_query', query: 'Which address is the office?', query_on: '2026-12-05' }]);
    assert.doesNotMatch(text, /INTERNAL-REASON|recorded_for|An older question/);
    assert.equal(filingRows(view)![0].question, 'Which address is the office?');
    f.db.exec("UPDATE formation_filings SET state = 'submitted' WHERE id = 1");
    const after = (await f.read()).view.case.filings[0];
    assert.deepEqual([after.state, 'query' in after, 'query_on' in after], ['submitted', false, false]);
  } finally { f.close(); }
});

test('a rejection carries the recorded reason until another attempt replaces it', async () => {
  const f = fixture();
  try {
    f.filing(1, { state: 'rejected', decided_on: '2026-12-08', rejection_reason: 'The name is taken' });
    f.db.exec("INSERT INTO formation_case_events (case_id, party, kind, visibility, detail_json) VALUES (1, 'hq', 'refund_review_requested', 'hq_only', '{\"order_id\":1}')");
    const { view, text } = await f.read();
    assert.deepEqual(view.case.closed, { reason: 'rejected', at: '2026-12-08', recorded_reason: 'The name is taken', case_open: true });
    assert.equal(caseState(view)!.reason, 'The name is taken');
    assert.doesNotMatch(text, /refund_review/, 'an event only HQ reads stays with HQ');
    f.filing(2, { state: 'prepared', submitted_on: null });
    const next = (await f.read()).view;
    assert.equal('closed' in next.case, false);
    assert.equal(next.case.filings[0].state, 'rejected');
  } finally { f.close(); }
});

test('cancelled and declined cases say so, without the reason HQ typed', async () => {
  for (const [stored, shown] of [['cancelled', 'cancelled'], ['declined', 'not_taken'], ['abandoned', undefined]] as const) {
    const f = fixture('paid');
    try {
      f.db.prepare("UPDATE formation_cases SET closed_at = '2026-12-09 10:00:00', close_reason = ? WHERE id = 1").run(stored);
      f.db.exec("INSERT INTO formation_case_events (case_id, party, kind, visibility, detail_json) VALUES (1, 'hq', 'case_cancelled', 'hq_only', '{\"reason\":\"INTERNAL-REASON\"}')");
      const { view, text } = await f.read();
      assert.deepEqual(view.case.closed, shown ? { reason: shown, at: '2026-12-09 10:00:00' } : undefined);
      assert.doesNotMatch(text, /INTERNAL-REASON/);
    } finally { f.close(); }
  }
});

test('a held case says only that it is held, even with a rejected filing', async () => {
  const f = fixture();
  try {
    f.filing(1, { state: 'rejected', decided_on: '2026-12-08', rejection_reason: 'The name is taken' });
    f.db.exec("UPDATE formation_cases SET hold_reason = 'INTERNAL-REASON' WHERE id = 1");
    const { view, text } = await f.read();
    assert.deepEqual([view.case.held, 'closed' in view.case, 'hold_reason' in view.case], [true, false, false]);
    assert.equal(caseState(view)!.key, 'held');
    assert.deepEqual(view.case.filings, [{ uid: 'filing-1', registry: 'Synthetic Registry', reference: 'REF-1', submitted_on: '2026-12-01' }]);
    assert.equal(filingRows(view)![0].outcome!.word, 'With Axal');
    assert.doesNotMatch(text, /INTERNAL-REASON|rejected|name is taken/);
    f.db.exec("UPDATE formation_filings SET state = 'submitted' WHERE id = 1");
    assert.equal((await f.read()).text, text, 'a held case’s filings read the same whatever the registry decided');
    f.db.exec('UPDATE formation_cases SET hold_reason = NULL WHERE id = 1');
    assert.equal((await f.read()).view.case.filings[0].state, 'submitted');
  } finally { f.close(); }
});

test('an acceptance waits for HQ, then registration carries the record, the company and the seeded pack', async () => {
  const f = fixture();
  try {
    f.db.exec(`INSERT INTO formation_pack_items(version_id,form_id,item_key,phase,kind,acting_party,title,obligation_phase,source_id,checked_on,due_rule_json,event_kind,recurrence) VALUES
      (6709,6709,'annual_report','after_filing','step','founder','Annual report','ongoing',6709,'2026-11-01','{"offset_days":10}','annual_report','annual'),
      (6709,6709,'bank_account','after_filing','step','founder','Open a bank account','ongoing',NULL,NULL,NULL,'other','one_time')`);
    f.filing(1, { state: 'accepted', decided_on: '2026-12-10', registration_number: 'SYN-123', certificate_document_id: 70 });
    f.db.exec("INSERT INTO formation_case_documents (uid, case_id, filing_id, document_id, class, visible_to) VALUES ('cd-1', 1, 1, 70, 'certificate', 'hq_only')");
    const before = (await f.read()).view;
    assert.equal(before.case.filings[0].state, 'accepted_unconfirmed');
    assert.equal(filingRows(before)![0].outcome!.word, 'Accepted · Axal VC is confirming');
    assert.equal('registration' in before.case, false);

    assert.equal((await transition(f.env, 1, 'registered', { party: 'hq', userId: 12 }, { orderSet: { filed_on: '2026-12-10' } })).ok, true);
    const { view, text } = await f.read();
    assert.equal(view.case.filings[0].state, 'accepted');
    assert.deepEqual(view.case.registration, { registry: 'Synthetic Registry', number: 'SYN-123', registry_date: '2026-12-10',
      certificate_document_uid: null, legal_name: 'Synthetic Recorded Ltd', company_uid: 'company-6709' }, 'a certificate not shown to the founder is not named');
    assert.deepEqual(view.case.after_registration, [{ key: 'annual_report', title: 'Annual report', line: 'Due 2026-12-20' }, { key: 'bank_account', title: 'Open a bank account', line: null }]);
    assert.deepEqual([afterRegistration(view).bank, afterRegistration(view).election83b], [true, false]);
    f.db.exec("UPDATE formation_case_documents SET visible_to = 'all'");
    assert.equal(registrationFacts((await f.read()).view).certificate, 'doc-cert');
    assert.doesNotMatch(text, /partner|handoff_owner/);
    f.db.exec("UPDATE formation_case_stages SET evidence_json = NULL WHERE case_id = 1");
    assert.equal('after_registration' in (await f.read()).view.case, false, 'no recorded pack is "Not recorded", not an empty pack');
  } finally { f.close(); }
});

test('the registered company stays the one on the case’s order after the project moves to another company', async () => {
  const f = fixture('registered');
  try {
    // D5454 part 7: the company this project leaves keeps another one.
    f.db.exec("INSERT INTO projects (id, uid, name, company_id) VALUES (99, 'p-stays', 'Stays', 10)");
    f.db.exec(`INSERT INTO company_profiles (id, uid, company_name, legal_name) VALUES (11, 'company-other', 'Other', 'Unrelated Holdings Ltd');
      INSERT INTO projects (id, uid, name, founder_id, company_id) VALUES (12, 'project-second', 'Second project', 10, 10); -- a company keeps one (#5454)
      INSERT INTO incorporations (id, user_id, project_id, jurisdiction_id, company_name, amount_cents, currency, status, company_id) VALUES (5, 10, 10, 'uk_ltd', 'Working name', 40000, 'usd', 'filed', 10);
      INSERT INTO formation_case_orders (case_id, incorporation_id) VALUES (1, 5);`);
    f.filing(1, { state: 'accepted', decided_on: '2026-12-10', registration_number: 'SYN-1', certificate_document_id: 70 });
    const company = async () => { const r = (await f.read()).view.case.registration; return [r.legal_name, r.company_uid, r.number]; };
    assert.deepEqual(await company(), ['Synthetic Recorded Ltd', 'company-6709', 'SYN-1']);
    await f.env.DB.batch(projectMoveStatements(f.env, { projectId: 10, from: 10, to: 11, actorUserId: 10 }));
    assert.equal(f.db.prepare('SELECT company_id FROM projects WHERE id = 10').get().company_id, 11, 'the project moved');
    assert.deepEqual(await company(), ['Synthetic Recorded Ltd', 'company-6709', 'SYN-1']);
    f.db.exec('UPDATE incorporations SET company_id = NULL, subject_company_id = 10 WHERE id = 5');
    assert.equal((await company())[0], 'Synthetic Recorded Ltd', 'an order for an existing company names its subject');
    f.db.exec('DELETE FROM formation_case_orders');
    assert.equal((await company())[0], 'Unrelated Holdings Ltd', 'with no order, the project’s company');
  } finally { f.close(); }
});

test('another founder gets 404', async () => {
  const f = fixture();
  try { f.filing(1); assert.equal((await f.read(11)).status, 404); } finally { f.close(); }
});
