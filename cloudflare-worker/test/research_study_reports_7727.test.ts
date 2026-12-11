/** D7727 (#7727): the study report — assembly from stores, immutable numbered versions, files, and the checks read again. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { openSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import refs from '../src/routes/research_study_refs.ts';
import reports from '../src/routes/research_study_reports.ts';
import { STUDY_REPORT_PART_BYTES_MAX, mdText } from '../src/services/studyReport.ts';

const app = new Hono().route('/api/research/projects', refs).route('/api/research/projects', reports);
app.onError((e, c) => c.json({ error: e.message }, e.message === 'Unauthorized' ? 401 : 500));
const SECRET = 'unit-test-7727-synthetic-signing-key';
const OWNER = 701, OTHER = 702;
// Planted markers: none of these may ever reach a read, a version or a file.
const PRIVATE = ['INTERVIEWEE_NAME_MARK', 'INTERVIEW_NOTE_MARK', 'UNCONSENTED_WORDS_MARK', 'DISCARDED_INTERP_MARK', 'ROOM_PASSAGE_MARK', 'COMPANY_MARK'];

function fixture(t: any) {
  const db = openSchema();
  t.after(() => db.close());
  db.exec(`INSERT INTO founders(id,name,email) VALUES(3,'Fixture','owner@example.test'),(4,'Other','other@example.test');
    INSERT INTO users(id,email,name,role,founder_id,is_active) VALUES(701,'a@example.test','[Owner]','founder',3,1),(702,'b@example.test','[Other]','founder',4,1);
    INSERT INTO projects(id,uid,name,founder_id) VALUES(81,'venture-a','A',3);
    INSERT INTO research_projects(id,uid,owner_user_id,title,question,objective,created_by) VALUES
      (9,'study-one',701,'[Sample study]','Should we enter?','Decide entry',701),(10,'study-arch',701,'[Archived]','Q',NULL,701);
    UPDATE research_projects SET status='archived', archived_at=datetime('now') WHERE id=10;
    INSERT INTO research_studies(project_id,owner_user_id,product,venture_project_id,created_by) VALUES(9,701,'Ledger tool',81,701),(10,701,'P',NULL,701);
    INSERT INTO customer_segments(id,project_id,name,name_norm) VALUES(4,81,'Segment A','segment a');
    INSERT INTO research_study_segments(id,uid,project_id,name,validate_segment_id,position,created_by) VALUES(7,'segment-one',9,'Small firms',4,1,701);
    INSERT INTO discovery_interviews(id,project_id,kind,interviewee_name,interviewee_company,notes,quote_consent,pains_json,segment_id,stage,interview_date)
      VALUES(1,81,'interview','INTERVIEWEE_NAME_MARK','COMPANY_MARK','INTERVIEW_NOTE_MARK',1,'["CONSENTED_QUOTE_MARK"]',4,'done','2026-05-01'),
            (2,81,'interview','INTERVIEWEE_NAME_MARK','COMPANY_MARK','INTERVIEW_NOTE_MARK',0,'["UNCONSENTED_WORDS_MARK"]',4,'done','2026-05-02');
    INSERT INTO research_market_observations (id,source_id,metric_key,metric_label,geography_type,geography_code,period,value,unit,
      observation_status,retrieved_at,source_observation_key,vintage,supersedes_observation_id,statistical_unit,limitations) VALUES
      (1,'world-bank','population','Population','country','FRA','2024',68000000,'people','actual','2026-10-01T00:00:00Z','pop-fra-2024','v1',NULL,'person','LIMITATION_MARK');
    UPDATE research_market_sources SET export_allowed = 1, license_or_usage_note = 'USAGE_NOTE_MARK' WHERE id = 'world-bank';
    INSERT INTO market_sizing_versions(id,uid,project_id,version_number,formula_version,tam,sam,som,som_limit,horizon_months)
      VALUES(1,'sizing-version',81,1,2,100,90,80,'capacity',24);
    INSERT INTO market_sizing_version_inputs(version_id,input_key,value,unit,label,source_title,note) VALUES
      (1,'acv',120,'USD per year','entered','ACV_SOURCE_MARK',NULL),(1,'capacity',3,'deals per month','assumption',NULL,'Team of two');
    INSERT INTO competitor_price_observations (uid,competitor_name,competitor_domain,competitor_key,project_id,product,plan,charge_type,amount,currency,
      pricing_unit,billing_period,contract_term,region,captured_on,source_kind,source_url,source_use_confirmed,entered_by) VALUES
      ('b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2','Brightquill','brightquill.example','brightquill',81,'Workspace','Team','subscription','30','USD','per_seat','monthly','no_commitment','global','2026-10-01','official_page','https://brightquill.example/pricing',1,701);
    INSERT INTO research_study_alternatives(id,uid,project_id,kind,name,competitor_key,distribution,revision,created_by)
      VALUES(1,'alternative-one',9,'direct_competitor','Brightquill','brightquill','=HYPERLINK("http://x.invalid")',1,701);
    INSERT INTO research_project_findings(id,uid,project_id,owner_user_id,kind,text,proposed_text,answer_id,state,decided_by,created_by) VALUES
      (1,'f-support',9,701,'source_fact','SUPPORT_MARK',NULL,NULL,NULL,701,701),
      (2,'f-contra',9,701,'conclusion','CONTRA_MARK',NULL,NULL,NULL,701,701),
      (3,'f-eadwyn',9,701,'interpretation','ACCEPTED_INTERP_MARK','ACCEPTED_INTERP_MARK',NULL,'accepted',701,701),
      (4,'finding-gone',9,701,'interpretation','DISCARDED_INTERP_MARK','DISCARDED_INTERP_MARK',NULL,'discarded',701,701);
    INSERT INTO research_documents(id,uid,owner_user_id,title,r2_key) VALUES(31,'doc-own',701,'Own upload','k1'),(32,'doc-room',701,'Room deck','k2');
    INSERT INTO research_room_refs(document_id,owner_user_id,project_id,file_id,grant_id,added_at) VALUES(32,701,81,1,1,datetime('now'));
    INSERT INTO research_project_finding_citations(finding_id,n,document_id,document_uid,title,passage,page) VALUES
      (1,1,31,'doc-own','Own upload','OWN_PASSAGE_MARK',3),(1,2,32,'doc-room','Room deck','ROOM_PASSAGE_MARK',1);
    INSERT INTO research_study_questions(id,uid,project_id,topic,text,status,answer,position) VALUES
      (1,'question-one',9,'demand','Is there demand?','answered','Some',1);
    INSERT INTO research_study_links(uid,project_id,question_id,direction,target_kind,finding_id,finding_uid,finding_kind) VALUES
      ('link-support',9,1,'supports','finding',1,'f-support','source_fact'),('link-contra',9,1,'contradicts','finding',2,'f-contra','conclusion');
    INSERT INTO research_project_briefs(project_id,sections_json,version) VALUES(9,'[{"text":"# Heading attempt [a](javascript:alert(1)) <img src=x>","reviewed":true},{"text":"","reviewed":false},{"text":"","reviewed":false},{"text":"","reviewed":false},{"text":"","reviewed":false},{"text":"","reviewed":false},{"text":"","reviewed":false},{"text":"","reviewed":false}]',1);`);
  const env = { DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development' };
  async function call(path: string, opts: { method?: string; body?: any; who?: number; project?: string; support?: boolean } = {}) {
    const token = await new SignJWT({ user_id: opts.who ?? OWNER, role: 'founder', ...(opts.support ? { impersonated_by: 9000 } : {}) }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h')
      .sign(new TextEncoder().encode(SECRET));
    const res = await app.request(`/api/research/projects/${opts.project ?? 'study-one'}/study/${path}`, {
      method: opts.method ?? (opts.body ? 'POST' : 'GET'), headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      ...(opts.body ? { body: JSON.stringify(opts.body) } : {}) }, env);
    const text = await res.text();
    let body: any = text; try { body = JSON.parse(text); } catch { /* a file */ }
    return { status: res.status, body, text, headers: res.headers };
  }
  async function ref(kind: string, source_key: string, topic: string) {
    const r = await call('refs', { body: { kind, source_key, topic } });
    assert.equal(r.status, 201, kind + ' ' + JSON.stringify(r.body));
    return r.body.ref;
  }
  async function seedRefs() {
    await ref('discovery_interview', '81:1', 'demand');
    await ref('discovery_interview', '81:2', 'demand');
    await ref('market_observation', '1', 'size');
    await ref('sizing_version', 'sizing-version', 'size');
    const price = await ref('price_observation', 'b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2', 'pricing');
    const refId = (db.prepare('SELECT id FROM research_study_refs WHERE uid = ?').get(price.uid) as any).id;
    db.prepare(`INSERT INTO research_study_alternative_links(uid,project_id,alternative_id,field,ref_id,created_by) VALUES('alt-link-one',9,1,'price',?,701)`).run(refId);
  }
  const take = (who = OWNER, project = 'study-one', support = false) => call('report/versions', { method: 'POST', body: {}, who, project, support });
  return { db, env, call, seedRefs, take };
}

const noPrivate = (s: string) => { for (const m of PRIVATE) assert.ok(!s.includes(m), `leaked ${m}`); };

test('version 1 assembles every part from the stores, and its files carry what the issue lists and nothing private', async (t) => {
  const f = fixture(t);
  await f.seedRefs();
  const v1 = await f.take();
  assert.equal(v1.status, 201, JSON.stringify(v1.body));
  assert.equal(v1.body.version, 1);
  const read = await f.call('report/versions/1');
  assert.equal(read.status, 200);
  const P = read.body.parts;
  // Contradiction beside the support.
  const q = P.questions.answered[0];
  assert.deepEqual([q.evidence.supporting[0].target.text, q.evidence.contradicting[0].target.text], ['SUPPORT_MARK', 'CONTRA_MARK']);
  // Accepted interpretation labelled as Eadwyn's; the discarded one absent.
  assert.equal(P.findings.interpretations.length, 1);
  assert.match(P.findings.interpretations[0].by, /Eadwyn/);
  // A granted data-room document is cited by title only; an own upload keeps its passage (owner's answer A).
  const cites = P.findings.source_facts[0].citations;
  assert.deepEqual(cites.map((c: any) => [c.title, c.passage, c.data_room]), [['Own upload', 'OWN_PASSAGE_MARK', false], ['Room deck', null, true]]);
  const obs = P.observations.items[0].fields;
  assert.deepEqual([obs.value, obs.unit, obs.statistical_unit, obs.geography_code, obs.period, obs.published_at, obs.license_or_usage_note, obs.limitations],
    [68000000, 'people', 'person', 'FRA', '2024', null, 'USAGE_NOTE_MARK', 'LIMITATION_MARK']);
  const sizing = P.sizing.items[0];
  assert.equal(sizing.formula_version, 2);
  assert.deepEqual(sizing.inputs.map((i: any) => [i.input_key, i.source]), [['acv', 'ACV_SOURCE_MARK'], ['capacity', 'assumption']]);
  assert.equal(P.alternatives.items[0].prices[0].terms.billing_period, 'monthly');
  assert.equal(P.customer_evidence.groups[0].interviews_held, 2);
  assert.equal(P.brief.sections.length, 8);
  assert.equal(P.brief.sections[0].reviewed_label, 'Marked reviewed by the author');
  assert.equal(P.completeness.recorded, true);
  assert.ok(Array.isArray(P.needs_review.references));
  noPrivate(JSON.stringify(read.body));

  const md = await f.call('report/versions/1/export.md');
  assert.equal(md.status, 200);
  assert.match(md.headers.get('content-disposition') ?? '', /v1\.md/);
  for (const s of ['CONSENTED\\_QUOTE\\_MARK', 'SUPPORT\\_MARK', 'CONTRA\\_MARK', 'Contradicting evidence', 'USAGE\\_NOTE\\_MARK', 'LIMITATION\\_MARK',
    'formula version 2', 'source: assumption', 'ACV\\_SOURCE\\_MARK', 'billing period monthly', 'published date not given by the source',
    'Executive summary', 'Methodology', 'Marked reviewed by the author', 'Eadwyn', 'Room deck', 'OWN\\_PASSAGE\\_MARK', '- demand: contradicting evidence']) assert.ok(md.text.includes(s), `missing ${s}`);
  noPrivate(md.text);
  // A stored value adds no heading, link or HTML.
  assert.ok(md.text.includes('\\# Heading attempt \\[a\\]\\(javascript\\:alert\\(1\\)\\) &lt;img src\\=x&gt;'));
  assert.doesNotMatch(md.text, /^# Heading attempt/m);
  assert.doesNotMatch(md.text, /<img|\]\(javascript/);
  // Every brief heading, under its own heading line.
  const mdLines = new Set(md.text.split(/\r?\n/));
  for (const h of ['Executive summary', 'Key findings', 'Market context', 'Company comparison', 'Risks and uncertainty', 'Open questions', 'Sources', 'Methodology'])
    assert.ok(mdLines.has(`### ${h}`), `missing heading ${h}`);

  const csv = await f.call('report/versions/1/evidence.csv');
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-disposition') ?? '', /v1-evidence\.csv/);
  noPrivate(csv.text);
  const lines = csv.text.split('\r\n');
  // One line per cited item: 2 question links, 2 citations, 1 observation, 2 sizing inputs, 1 price, 1 consented quote.
  assert.equal(lines.length - 1, 9, csv.text);
  assert.ok(lines.every((l) => l.startsWith('1,') || l.startsWith('report_version')));
  assert.match(csv.text, /CONSENTED_QUOTE_MARK/);
  assert.equal(new Set(lines[0].split(',')).size, lines[0].split(',').length);
});

test('a granted data-room passage never enters a frozen row, and a document granted later loses its passage at read', async (t) => {
  const f = fixture(t);
  await f.take();
  const rows = JSON.stringify(f.db.prepare('SELECT body_json FROM research_study_report_parts').all());
  assert.ok(!rows.includes('ROOM_PASSAGE_MARK'));
  assert.ok(rows.includes('OWN_PASSAGE_MARK'));
  // The rule is read again: the upload is now a data-room reference, so version 1 prints its title only.
  f.db.exec(`INSERT INTO research_room_refs(document_id,owner_user_id,project_id,file_id,grant_id,added_at) VALUES(31,701,81,2,1,datetime('now'))`);
  const read = await f.call('report/versions/1');
  assert.deepEqual(read.body.parts.findings.source_facts[0].citations.map((c: any) => [c.passage, c.data_room]), [[null, true], [null, true]]);
  for (const file of ['export.md', 'evidence.csv']) assert.ok(!(await f.call('report/versions/1/' + file)).text.includes('OWN_PASSAGE'), file);
});

test('a cell a spreadsheet would read as a formula is written as text', async (t) => {
  const f = fixture(t);
  f.db.exec(`UPDATE research_project_findings SET text = '=SUM(1+1)' WHERE id = 1;
    UPDATE research_project_finding_citations SET title = '@cmd', passage = '+formula' WHERE finding_id = 1 AND n = 1`);
  assert.equal((await f.take()).status, 201);
  const csv = (await f.call('report/versions/1/evidence.csv')).text;
  assert.match(csv, /,'@cmd,/);
  assert.match(csv, /,'\+formula,/);
  assert.match(csv, /'=SUM\(1\+1\)/);
  assert.doesNotMatch(csv, /,[=+@][^,]/);
});

test('versions are immutable and numbered inside the insert; a later change makes version 2 and leaves version 1 as it was', async (t) => {
  const f = fixture(t);
  assert.equal((await f.take()).body.version, 1);
  const before = (await f.call('report/versions/1')).body;
  f.db.exec(`UPDATE research_studies SET product = 'Changed product' WHERE project_id = 9`);
  assert.equal((await f.take()).body.version, 2);
  const after1 = (await f.call('report/versions/1')).body;
  const v2 = (await f.call('report/versions/2')).body;
  assert.equal(after1.parts.scope.study.product, 'Ledger tool');
  assert.deepEqual(after1.parts, before.parts);
  assert.equal(v2.parts.scope.study.product, 'Changed product');
  assert.deepEqual([after1.later_version_exists, v2.later_version_exists], [true, false]);
  assert.throws(() => f.db.exec(`UPDATE research_study_reports SET taken_at = 'x' WHERE version = 1`), /study_report_immutable/);
  assert.throws(() => f.db.exec(`UPDATE research_study_report_parts SET body_json = '{}' WHERE position = 1`), /study_report_immutable/);
  assert.throws(() => f.db.exec(`INSERT INTO research_study_reports(uid,project_id,version,part_count,bytes,taken_by) VALUES('dupe-dupe',9,1,1,0,701)`), /UNIQUE/);
  const list = (await f.call('report/versions')).body.versions;
  assert.deepEqual(list.map((v: any) => v.version), [2, 1]);
});

test('concurrent takes get distinct, consecutive numbers', async (t) => {
  const f = fixture(t);
  const results = await Promise.all([f.take(), f.take(), f.take(), f.take()]);
  assert.deepEqual(results.map((r) => r.status), [201, 201, 201, 201]);
  assert.deepEqual(results.map((r) => r.body.version).sort(), [1, 2, 3, 4]);
  const rows = f.db.prepare('SELECT version, part_count, (SELECT count(*) FROM research_study_report_parts p WHERE p.report_id = r.id) AS n FROM research_study_reports r ORDER BY version').all() as any[];
  assert.deepEqual(rows.map((r) => [r.version, r.n]), [[1, 12], [2, 12], [3, 12], [4, 12]]);
});

test('a part over its cap is refused, naming the part; nothing is written', async (t) => {
  const f = fixture(t);
  const text = 'x'.repeat(4000);
  const values = Array.from({ length: 70 }, (_, i) => `('question-big-${i}',9,'demand','Q${i}','answered','${text}',${i + 2})`).join(',');
  f.db.exec(`INSERT INTO research_study_questions(uid,project_id,topic,text,status,answer,position) VALUES ${values}`);
  const r = await f.take();
  assert.equal(r.status, 413);
  assert.deepEqual([r.body.error, r.body.part], ['report_part_too_large', 'questions']);
  assert.ok(STUDY_REPORT_PART_BYTES_MAX < 70 * 4000);
  assert.equal((f.db.prepare('SELECT count(*) AS n FROM research_study_reports').get() as any).n, 0);
  assert.equal((f.db.prepare('SELECT count(*) AS n FROM research_study_report_parts').get() as any).n, 0);
});

test('withdrawn consent after the version: the read and both files show the withheld sentence', async (t) => {
  const f = fixture(t);
  await f.seedRefs();
  await f.take();
  assert.match(JSON.stringify((await f.call('report/versions/1')).body), /CONSENTED_QUOTE_MARK/);
  f.db.exec('UPDATE discovery_interviews SET quote_consent = 0 WHERE id = 1');
  const read = await f.call('report/versions/1');
  const md = await f.call('report/versions/1/export.md');
  const csv = await f.call('report/versions/1/evidence.csv');
  for (const s of [JSON.stringify(read.body), md.text, csv.text]) {
    assert.ok(!s.includes('CONSENTED_QUOTE_MARK'));
    assert.match(s, /Quote withheld/);
  }
  // The words were never stored in the frozen row.
  assert.doesNotMatch(JSON.stringify(f.db.prepare('SELECT body_json FROM research_study_report_parts').all()), /QUOTE_MARK|UNCONSENTED/);
});

test('lost venture access withholds customer evidence and the entry plan, with the reason', async (t) => {
  const f = fixture(t);
  await f.seedRefs();
  await f.take();
  f.db.exec('UPDATE projects SET founder_id = 4 WHERE id = 81');
  const P = (await f.call('report/versions/1')).body.parts;
  assert.deepEqual([P.customer_evidence.state, P.customer_evidence.reason], ['withheld', 'venture_not_readable']);
  assert.deepEqual([P.entry_plan.state, P.entry_plan.reason], ['withheld', 'venture_not_readable']);
  assert.match((await f.call('report/versions/1/export.md')).text, /## Customer evidence\n\nWithheld: venture not readable/);
  // Live too: a reference the owner can no longer read is listed with no content.
  const live = (await f.call('report')).body.parts;
  assert.equal(live.customer_evidence.state, 'withheld');
  assert.ok(live.observations.items.length === 1);
});

test('a source whose typed field bars export is withheld from both files, named', async (t) => {
  const f = fixture(t);
  await f.seedRefs();
  await f.take();
  f.db.exec(`UPDATE research_market_sources SET export_allowed = 0 WHERE id = 'world-bank'`);
  const md = (await f.call('report/versions/1/export.md')).text;
  const csv = (await f.call('report/versions/1/evidence.csv')).text;
  for (const s of [md, csv]) assert.ok(!s.includes('68000000') && !s.includes('LIMITATION'));
  assert.match(md, /withheld from export — source World Bank/);
  assert.match(csv, /withheld_source_bars_export/);
});

test('access: another member gets 404 everywhere, support cannot take, archived cannot take but still reads', async (t) => {
  const f = fixture(t);
  await f.take();
  for (const p of ['report', 'report/versions', 'report/versions/1', 'report/versions/1/export.md', 'report/versions/1/evidence.csv'])
    assert.equal((await f.call(p, { who: OTHER })).status, 404, p);
  assert.equal((await f.take(OTHER)).status, 404);
  assert.equal((await f.call('report/versions/9')).status, 404);
  assert.equal((await f.call('report/versions/0')).status, 404);
  const support = await f.take(OWNER, 'study-one', true);
  assert.deepEqual([support.status, support.body.error], [403, 'support_read_only']);
  assert.equal((await f.call('report/versions/1', { support: true })).status, 200);
  const archived = await f.take(OWNER, 'study-arch');
  assert.deepEqual([archived.status, archived.body.error], [409, 'project_archived']);
  // An archived project's versions still read: take one first, archive, then read.
  f.db.exec(`UPDATE research_projects SET status = 'archived', archived_at = datetime('now') WHERE id = 9`);
  assert.equal((await f.call('report/versions/1')).status, 200);
  assert.equal((await f.call('report/versions/1/export.md')).status, 200);
  assert.equal((await f.take()).status, 409);
});

test('receipts name the action, the version and the person, never report text', async (t) => {
  const f = fixture(t);
  await f.seedRefs();
  await f.take();
  await f.call('report/versions/1/export.md');
  await f.call('report/versions/1/evidence.csv');
  const rows = JSON.stringify(f.db.prepare(`SELECT action, details FROM activity_logs WHERE action LIKE 'research_study_report%'`).all());
  assert.match(rows, /research_study_report_version_taken/);
  assert.match(rows, /research_study_report_exported/);
  assert.match(rows, /\\"version\\":1/);
  for (const m of ['SUPPORT_MARK', 'CONSENTED_QUOTE_MARK', 'Ledger tool', 'Should we enter', 'USAGE_NOTE_MARK', ...PRIVATE]) assert.ok(!rows.includes(m), m);
});

test('mdText makes any stored value plain text', () => {
  assert.equal(mdText('# x'), '\\# x');
  assert.equal(mdText('[a](javascript:alert(1))'), '\\[a\\]\\(javascript\\:alert\\(1\\)\\)');
  assert.equal(mdText('<img src=x onerror=y>'), '&lt;img src\\=x onerror\\=y&gt;');
  assert.equal(mdText('line\n===\n- item'), 'line  \n\\=\\=\\=  \n\\- item');
  assert.equal(mdText(null), 'Not recorded');
});

// ── Regressions (S13, 2026-12-08): older versions, grants, consent, missing and partial evidence, repeated export ──

test('a data-room file removed from the Library leaves its passage out of the live read, a new version and both files', async (t) => {
  const f = fixture(t);
  // room_library.ts and research.ts delete the ref row and the document; the citation keeps its uid, title and copied passage.
  f.db.exec(`DELETE FROM research_room_refs WHERE document_id = 32; DELETE FROM research_documents WHERE id = 32;
    UPDATE research_project_finding_citations SET document_id = NULL WHERE document_uid = 'doc-room'`);
  const live = (await f.call('report')).body.parts.findings.source_facts[0].citations;
  assert.deepEqual(live.map((c: any) => [c.title, c.passage, c.document_removed ?? false]), [['Own upload', 'OWN_PASSAGE_MARK', false], ['Room deck', null, true]]);
  assert.equal((await f.take()).status, 201);
  assert.ok(!JSON.stringify(f.db.prepare('SELECT body_json FROM research_study_report_parts').all()).includes('ROOM_PASSAGE_MARK'));
  const md = (await f.call('report/versions/1/export.md')).text;
  const csv = (await f.call('report/versions/1/evidence.csv')).text;
  for (const s of [md, csv]) assert.ok(!s.includes('ROOM_PASSAGE_MARK'));
  assert.match(md, /Room deck, page 1 \\\(document removed: title only\\\)/);
  assert.match(csv, /document_removed_title_only/);
});

test('an own upload deleted after version 1: that version reads and exports its citation title only from then on', async (t) => {
  const f = fixture(t);
  assert.equal((await f.take()).status, 201);
  const own = (r: any) => r.body.parts.findings.source_facts[0].citations.find((c: any) => c.title === 'Own upload');
  assert.equal(own(await f.call('report/versions/1')).passage, 'OWN_PASSAGE_MARK', 'frozen while the upload exists');
  // The Library delete removes the document and nulls the citation's document_id; the copied passage stays in v1's row.
  f.db.exec(`DELETE FROM research_documents WHERE id = 31; UPDATE research_project_finding_citations SET document_id = NULL WHERE document_uid = 'doc-own'`);
  assert.ok(JSON.stringify(f.db.prepare('SELECT body_json FROM research_study_report_parts').all()).includes('OWN_PASSAGE_MARK'), 'the row is immutable');
  const read = own(await f.call('report/versions/1'));
  assert.deepEqual([read.passage, read.document_removed], [null, true]);
  const md = (await f.call('report/versions/1/export.md')).text;
  const csv = (await f.call('report/versions/1/evidence.csv')).text;
  for (const s of [md, csv]) assert.ok(!s.includes('OWN_PASSAGE_MARK') && !s.includes('OWN\\_PASSAGE\\_MARK'));
  assert.match(md, /Own upload, page 3 \\\(document removed: title only\\\)/);
  assert.match(csv, /document_removed_title_only/);
});

test('a revoked grant keeps the citation title only, in the live read and in an older version', async (t) => {
  const f = fixture(t);
  await f.take();
  f.db.exec(`UPDATE research_room_refs SET lost_at = datetime('now'), lost_reason = 'revoked' WHERE document_id = 32`);
  for (const p of ['report', 'report/versions/1']) {
    const cites = (await f.call(p)).body.parts.findings.source_facts[0].citations;
    assert.deepEqual(cites[1].passage, null, p);
    assert.equal(cites[1].data_room, true, p);
  }
  assert.equal((await f.take()).status, 201);
  for (const v of [1, 2]) for (const file of ['export.md', 'evidence.csv']) assert.ok(!(await f.call(`report/versions/${v}/${file}`)).text.includes('ROOM_PASSAGE'), `${v} ${file}`);
});

test('consent withdrawn between versions: version 1 withholds the quote, version 2 never had it, and consent given again restores only version 1', async (t) => {
  const f = fixture(t);
  await f.seedRefs();
  await f.take();
  f.db.exec('UPDATE discovery_interviews SET quote_consent = 0 WHERE id = 1');
  await f.take();
  const md1 = (await f.call('report/versions/1/export.md')).text;
  const md2 = (await f.call('report/versions/2/export.md')).text;
  assert.ok(!md1.includes('CONSENTED\\_QUOTE\\_MARK') && md1.includes('Quote withheld'));
  // Version 2 was assembled without consent: it froze no quote, so it prints neither the words nor a withheld line.
  assert.ok(!md2.includes('CONSENTED\\_QUOTE\\_MARK') && !md2.includes('Quote withheld'));
  f.db.exec('UPDATE discovery_interviews SET quote_consent = 1 WHERE id = 1');
  assert.match((await f.call('report/versions/1/export.md')).text, /CONSENTED\\_QUOTE\\_MARK/);
  assert.ok(!(await f.call('report/versions/2/export.md')).text.includes('CONSENTED'));
});

test('an observation removed after the version: the version keeps its pinned figure, the live read and a new version say it is gone', async (t) => {
  const f = fixture(t);
  await f.seedRefs();
  await f.take();
  f.db.exec('DELETE FROM research_market_observations WHERE id = 1');
  const v1 = (await f.call('report/versions/1')).body.parts.observations.items[0];
  assert.equal(v1.state, 'ok');
  assert.equal(v1.fields.value, 68000000);
  const live = (await f.call('report')).body.parts.observations.items[0];
  assert.notEqual(live.state, 'ok');
  assert.equal(live.fields, undefined);
  await f.take();
  const md2 = (await f.call('report/versions/2/export.md')).text;
  assert.ok(!md2.includes('68000000'));
  assert.match(md2, /market\\_observation \S+: /);
  assert.match((await f.call('report/versions/1/export.md')).text, /68000000 people/);
});

test('partial customer evidence is printed as partial: an unreadable interview is counted, never dropped silently', async (t) => {
  const f = fixture(t);
  await f.seedRefs();
  f.db.exec('DELETE FROM discovery_interviews WHERE id = 2');
  await f.take();
  const P = (await f.call('report/versions/1')).body.parts;
  assert.equal(P.customer_evidence.groups[0].interviews_held, 1);
  const unread = Object.entries(P.customer_evidence.withheld);
  assert.equal(unread.length, 1);
  assert.equal(unread[0][1], 1);
  const state = unread[0][0];
  const md = (await f.call('report/versions/1/export.md')).text;
  assert.ok(md.includes(`Not included: 1 reference ${state.replaceAll('_', ' ')}\\.`));
  const csv = (await f.call('report/versions/1/evidence.csv')).text;
  assert.ok(csv.includes(`customer_evidence,,unread_references,,${state},,1,`));
  noPrivate(md + csv);
});

test('repeated export of an older version is byte-identical, names that version, and leaves a receipt each time', async (t) => {
  const f = fixture(t);
  await f.seedRefs();
  await f.take();
  const first = { md: (await f.call('report/versions/1/export.md')).text, csv: (await f.call('report/versions/1/evidence.csv')).text };
  f.db.exec(`UPDATE research_studies SET product = 'Changed product' WHERE project_id = 9`);
  await f.take();
  const md = await f.call('report/versions/1/export.md');
  const csv = await f.call('report/versions/1/evidence.csv');
  assert.equal(md.text, first.md);
  assert.equal(csv.text, first.csv);
  assert.match(md.headers.get('content-disposition') ?? '', /-v1\.md"/);
  assert.match(md.text, /study report, version 1\n/);
  assert.ok(!md.text.includes('Changed product'));
  const n = (f.db.prepare(`SELECT count(*) AS n FROM activity_logs WHERE action = 'research_study_report_exported'`).get() as any).n;
  assert.equal(n, 4);
});
