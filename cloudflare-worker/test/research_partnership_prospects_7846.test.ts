/**
 * D7846 (#7846): partnership prospects — create, read, list, update, close and export, owner-scoped, behind the
 * Companies rule, over the canonical migrated schema. Every account, company, venture and link here is invented.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/research_partnership_prospects_7846.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { loadSchema, SCHEMA_OPTIONS } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import prospects, { mount } from '../src/routes/research_partnership_prospects.ts';
import { identityForRead } from '../src/services/competitorDirectoryLink.ts';
import {
  PROSPECT_LIMITS, NOT_RECORDED, WITHHELD_NOT_AUTHOR, exportCells, parsePatch, readOwn, updateProspect,
} from '../src/services/researchPartnershipProspects.ts';

const SECRET = 'unit-test-jwt-secret-7846-0123456789-abcdef';
const OWNER = 784601;
const OTHER = 784602;
const ADMIN = 784603;
const INVESTOR = 784604;
const ADVISOR = 784605;
const OWNER_FOUNDER = 784651;
const OTHER_FOUNDER = 784652;
const V_OWN = 784661;
const V_OTHER = 784662;

function fixture() {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  db.exec('DELETE FROM research_company_directory; DELETE FROM research_company_facts;');
  db.exec(`INSERT INTO founders(id,name,email) VALUES (${OWNER_FOUNDER},'Synthetic owner','7846-owner@example.invalid'),
    (${OTHER_FOUNDER},'Synthetic other','7846-other@example.invalid')`);
  db.exec(`INSERT INTO users(id,email,name,role,is_active,founder_id) VALUES
    (${OWNER},'7846-owner@example.invalid','Synthetic owner','founder',1,${OWNER_FOUNDER}),
    (${OTHER},'7846-other@example.invalid','Synthetic other','founder',1,${OTHER_FOUNDER}),
    (${ADMIN},'7846-admin@example.invalid','Synthetic admin','admin',1,NULL),
    (${INVESTOR},'7846-investor@example.invalid','Synthetic investor','investor',1,NULL),
    (${ADVISOR},'7846-advisor@example.invalid','Synthetic advisor','advisor',1,NULL)`);
  db.exec(`INSERT INTO projects(id,name,founder_id) VALUES (${V_OWN},'Synthetic own venture',${OWNER_FOUNDER}),
    (${V_OTHER},'Synthetic other venture',${OTHER_FOUNDER})`);
  const add = db.prepare(`INSERT INTO research_company_directory(uid,name,website,country,source_url,source_name,source_license,as_of)
    VALUES (?,?,?,'Portugal','https://synthetic.example/source','Synthetic directory','Synthetic terms','2026-10-01')`);
  add.run('co-alder', 'Synthetic Alder Works', 'https://alder.example');
  add.run('co-birch', 'Synthetic Birch Labs', 'https://birch.example');
  add.run('co-cedar', 'Synthetic Cedar Grid', 'https://cedar.example');
  add.run('co-withdrawn', 'Synthetic Withdrawn Co', 'https://withdrawn.example');
  add.run('co-excluded', 'Synthetic Excluded Co', 'https://excluded.example');
  db.exec(`INSERT INTO research_company_reviews(uid,status,reason_code,admin_note,reviewer,reviewed_on) VALUES
    ('co-withdrawn','withdrawn','source_withdrawn','PRIVATE_SENTINEL',1,'2026-11-01'),
    ('co-excluded','excluded','out_of_scope','PRIVATE_SENTINEL',1,'2026-11-01')`);
  const app = new Hono().route(mount.path, prospects);
  app.onError((e, c) => c.json({ detail: e.message === 'Unauthorized' ? 'Unauthorized' : 'Unavailable' }, e.message === 'Unauthorized' ? 401 : 500));
  return { db, app, env: { DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development' } as any };
}
type F = ReturnType<typeof fixture>;

async function call(f: F, who: number | null, method: string, path: string, body?: unknown, opts: { support?: boolean } = {}) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (who)
    headers.Authorization = `Bearer ${await new SignJWT({ user_id: who, ...(opts.support ? { impersonated_by: ADMIN } : {}) })
      .setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET))}`;
  const res = await f.app.request(`/api/research/partnership-prospects${path}`, {
    method, headers, ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
  }, f.env);
  const text = await res.text();
  let parsed: any = text;
  try { parsed = JSON.parse(text); } catch { /* CSV */ }
  return { status: res.status, body: parsed, headers: res.headers };
}
const create = (f: F, body: Record<string, unknown>, who = OWNER) => call(f, who, 'POST', '', body);
const rows = (db: DatabaseSync) => db.prepare('SELECT * FROM research_partnership_prospects ORDER BY id').all() as any[];
const tableSnapshot = (db: DatabaseSync) =>
  JSON.stringify([rows(db), db.prepare('SELECT * FROM research_partnership_prospect_links ORDER BY id').all()]);
const networkCounts = (db: DatabaseSync) =>
  (db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'network\\_%' ESCAPE '\\'`).all() as any[])
    .map((t) => `${t.name}:${(db.prepare(`SELECT COUNT(*) AS n FROM "${t.name}"`).get() as any).n}`).join(',');

test('create from a directory uid: proposed, saved name kept, links dated and member-supplied, never fetched', async () => {
  const f = fixture();
  const before = networkCounts(f.db);
  const realFetch = globalThis.fetch;
  let fetched = 0;
  globalThis.fetch = (async () => { fetched += 1; throw new Error('no fetch'); }) as any;
  try {
    const r = await create(f, {
      company_uid: 'co-alder', objective: 'integration', venture_id: V_OWN, rationale: 'Their routing API fits ours.',
      notes: 'Ask about the sandbox.', next_action: 'Read the API docs', due_on: '2027-01-15',
      links: [{ url: 'https://alder.example/partners', label: 'Partner page' }, 'http://alder.example/api'],
    });
    assert.equal(r.status, 201);
    assert.equal(r.body.created, true);
    const p = r.body.prospect;
    assert.equal(p.partnership_state, 'proposed');
    assert.equal(p.partnership_state_label, 'Proposed');
    assert.equal(p.company.saved_name, 'Synthetic Alder Works');
    assert.equal(p.company.state, 'listed');
    assert.equal(p.venture_id, V_OWN);
    assert.equal(p.status, 'open');
    assert.equal(p.closed_on, null);
    assert.equal(p.next_action_due, '2027-01-15');
    assert.equal(p.rationale, 'Their routing API fits ours.');
    assert.equal(p.version, 1);
    assert.deepEqual(p.links.map((l: any) => [l.url, l.label, l.supplied_by, l.fetched]), [
      ['https://alder.example/partners', 'Partner page', 'member', false],
      ['http://alder.example/api', null, 'member', false],
    ]);
    assert.match(p.links[0].added_on, /^\d{4}-\d{2}-\d{2}$/);
    const stored = rows(f.db)[0];
    assert.equal(stored.owner_user_id, OWNER);
    assert.equal(stored.rationale_author_id, OWNER);
    assert.equal(stored.notes_author_id, OWNER);
    assert.equal(fetched, 0, 'no link is fetched');
    assert.equal(networkCounts(f.db), before, 'no network_* row is written');
  } finally {
    globalThis.fetch = realFetch;
    f.db.close();
  }
});

test('a second create for the same venture, company and objective returns the first unchanged, also when closed', async () => {
  const f = fixture();
  try {
    const first = await create(f, { company_uid: 'co-alder', objective: 'other', objective_other: 'Joint research', venture_id: V_OWN });
    assert.equal(first.status, 201);
    const snap = tableSnapshot(f.db);
    const again = await create(f, { company_uid: 'co-alder', objective: 'other', objective_other: 'A different description', venture_id: V_OWN, notes: 'new' });
    assert.equal(again.status, 200);
    assert.equal(again.body.created, false);
    assert.equal(again.body.prospect.uid, first.body.prospect.uid);
    assert.equal(again.body.prospect.objective_other, 'Joint research');
    assert.equal(tableSnapshot(f.db), snap, 'nothing changes');
    const closed = await call(f, OWNER, 'POST', `/${first.body.prospect.uid}/close`, { version: 1 });
    assert.equal(closed.status, 200);
    assert.equal(closed.body.prospect.status, 'closed');
    const snapClosed = tableSnapshot(f.db);
    const third = await create(f, { company_uid: 'co-alder', objective: 'other', objective_other: 'x', venture_id: V_OWN });
    assert.equal(third.body.created, false);
    assert.equal(third.body.prospect.status, 'closed', 'a closed prospect is not reopened by a create');
    assert.equal(tableSnapshot(f.db), snapClosed);
    // No venture and a venture are two keys; another objective is another key.
    assert.equal((await create(f, { company_uid: 'co-alder', objective: 'other', objective_other: 'y' })).body.created, true);
    assert.equal((await create(f, { company_uid: 'co-alder', objective: 'referral', venture_id: V_OWN })).body.created, true);
    assert.equal(rows(f.db).length, 3);
  } finally {
    f.db.close();
  }
});

test('the company: absent, withdrawn and excluded give the one not-found answer; a venture must be writable', async () => {
  const f = fixture();
  try {
    const answers = [];
    for (const uid of ['co-missing', 'co-withdrawn', 'co-excluded']) {
      const r = await create(f, { company_uid: uid, objective: 'distribution' });
      assert.equal(r.status, 404, uid);
      answers.push(JSON.stringify(r.body));
    }
    assert.equal(new Set(answers).size, 1, 'the same answer for every unserved record');
    assert.doesNotMatch(answers[0], /PRIVATE_SENTINEL|withdrawn|excluded/);
    const other = await create(f, { company_uid: 'co-alder', objective: 'distribution', venture_id: V_OTHER });
    assert.equal(other.status, 404);
    assert.equal(other.body.error, 'venture_not_found');
    const missing = await create(f, { company_uid: 'co-alder', objective: 'distribution', venture_id: 999999 });
    assert.deepEqual(missing.body, other.body, 'a venture that does not exist answers as one you cannot write to');
    assert.equal(rows(f.db).length, 0);
  } finally {
    f.db.close();
  }
});

test('input: closed objective set, other needs a description, http or https links only, a date only, no state on create', async () => {
  const f = fixture();
  try {
    const cases: [Record<string, unknown>, number, string][] = [
      [{ company_uid: 'co-alder', objective: 'relationship' }, 400, 'invalid_objective'],
      [{ company_uid: 'co-alder', objective: 'other' }, 422, 'objective_other_required'],
      [{ company_uid: 'co-alder', objective: 'referral', links: ['ftp://alder.example/file'] }, 422, 'link_not_http'],
      [{ company_uid: 'co-alder', objective: 'referral', links: ['javascript:alert(1)'] }, 422, 'link_not_http'],
      [{ company_uid: 'co-alder', objective: 'referral', links: ['not a url'] }, 422, 'invalid_link'],
      [{ company_uid: 'co-alder', objective: 'referral', links: ['http:alder.example'] }, 422, 'link_not_http'],
      [{ company_uid: 'co-alder', objective: 'referral', due_on: '2027-02-30' }, 400, 'invalid_date'],
      [{ company_uid: 'co-alder', objective: 'referral', due_on: '2027-01-15T10:00:00Z' }, 400, 'invalid_date'],
      [{ company_uid: 'co-alder', objective: 'referral', partnership_state: 'publicly_reported' }, 422, 'partnership_state_on_create'],
      [{ company_uid: 'co-alder', objective: 'referral', links: Array.from({ length: PROSPECT_LIMITS.links + 1 }, (_, i) => `https://a.example/${i}`) }, 422, 'too_many_links'],
    ];
    for (const [body, status, code] of cases) {
      const r = await create(f, body);
      assert.equal(r.status, status, code);
      assert.equal(r.body.error, code, JSON.stringify(body));
    }
    assert.equal(rows(f.db).length, 0);
  } finally {
    f.db.close();
  }
});

test('partnership state: publicly reported needs link and passage, privately confirmed a note, authorized overlap never', async () => {
  const f = fixture();
  try {
    const p = (await create(f, { company_uid: 'co-birch', objective: 'co_marketing' })).body.prospect;
    const patch = (body: Record<string, unknown>) => call(f, OWNER, 'PATCH', `/${p.uid}`, body);
    const v = () => rows(f.db)[0].version;
    assert.equal((await patch({ version: v(), partnership_state: 'publicly_reported', state_basis_url: 'https://news.example/a' })).body.error, 'partnership_basis_required');
    assert.equal((await patch({ version: v(), partnership_state: 'publicly_reported', state_basis_passage: 'They announced it.' })).body.error, 'partnership_basis_required');
    assert.equal((await patch({ version: v(), partnership_state: 'publicly_reported', state_basis_url: 'mailto:x@example.invalid', state_basis_passage: 'x' })).body.error, 'link_not_http');
    assert.equal((await patch({ version: v(), partnership_state: 'privately_confirmed' })).body.error, 'partnership_note_required');
    const overlap = await patch({ version: v(), partnership_state: 'authorized_overlap', state_basis_note: 'n', state_basis_url: 'https://x.example', state_basis_passage: 'p' });
    assert.equal(overlap.status, 422);
    assert.equal(overlap.body.error, 'partnership_state_not_available');
    assert.equal(rows(f.db)[0].partnership_state, 'proposed');
    assert.equal(v(), 1, 'a refused update writes nothing');
    const pub = await patch({ version: 1, partnership_state: 'publicly_reported', state_basis_url: 'https://news.example/a', state_basis_passage: 'Birch named Alder its partner.' });
    assert.equal(pub.status, 200);
    assert.deepEqual(pub.body.prospect.partnership_state_basis, {
      url: 'https://news.example/a', passage: 'Birch named Alder its partner.', note: null, supplied_by: 'member', checked: false,
    });
    const conf = await patch({ version: 2, partnership_state: 'privately_confirmed', state_basis_note: 'Confirmed on a call.' });
    assert.equal(conf.status, 200);
    assert.deepEqual([conf.body.prospect.partnership_state_basis.url, conf.body.prospect.partnership_state_basis.note], [null, 'Confirmed on a call.']);
    const back = await patch({ version: 3, partnership_state: 'proposed' });
    assert.deepEqual(back.body.prospect.partnership_state_basis, { url: null, passage: null, note: null, supplied_by: null, checked: false });
    // The store also refuses what the route refuses.
    assert.throws(() => f.db.prepare(`UPDATE research_partnership_prospects SET partnership_state='publicly_reported'`).run(), /CHECK/);
  } finally {
    f.db.close();
  }
});

test('a stale update is refused with the current record and writes nothing, links included', async () => {
  const f = fixture();
  try {
    const p = (await create(f, { company_uid: 'co-alder', objective: 'referral', links: ['https://alder.example/one'] })).body.prospect;
    const ok = await call(f, OWNER, 'PATCH', `/${p.uid}`, { version: 1, next_action: 'Call them' });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.prospect.version, 2);
    const snap = tableSnapshot(f.db);
    const stale = await call(f, OWNER, 'PATCH', `/${p.uid}`, {
      version: 1, next_action: 'Overwrite', links_add: ['https://alder.example/two'], links_remove: [p.links[0].id],
    });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.error, 'version_stale');
    assert.equal(stale.body.prospect.next_action, 'Call them');
    assert.equal(stale.body.prospect.version, 2);
    assert.equal(tableSnapshot(f.db), snap);
    assert.equal((await call(f, OWNER, 'PATCH', `/${p.uid}`, { next_action: 'No version' })).body.error, 'version_required');
    const links = await call(f, OWNER, 'PATCH', `/${p.uid}`, { version: 2, links_add: [{ url: 'https://alder.example/two', label: 'Two' }], links_remove: [p.links[0].id] });
    assert.equal(links.status, 200);
    assert.deepEqual(links.body.prospect.links.map((l: any) => l.url), ['https://alder.example/two']);
    for (const key of ['company_uid', 'venture_id'])
      assert.equal((await call(f, OWNER, 'PATCH', `/${p.uid}`, { version: 3, [key]: 'x' })).body.error, 'field_not_editable', key);
  } finally {
    f.db.close();
  }
});

test('close and reopen: closed carries the date, reopening is an explicit update', async () => {
  const f = fixture();
  try {
    const p = (await create(f, { company_uid: 'co-alder', objective: 'implementation' })).body.prospect;
    const closed = await call(f, OWNER, 'POST', `/${p.uid}/close`, { version: 1 });
    assert.equal(closed.body.prospect.status, 'closed');
    assert.match(closed.body.prospect.closed_on, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal((await call(f, OWNER, 'POST', `/${p.uid}/close`, {})).body.error, 'version_required');
    const reopened = await call(f, OWNER, 'PATCH', `/${p.uid}`, { version: 2, status: 'open' });
    assert.equal(reopened.body.prospect.status, 'open');
    assert.equal(reopened.body.prospect.closed_on, null);
  } finally {
    f.db.close();
  }
});

test('a company later withdrawn or renamed keeps its saved name and shows its current state', async () => {
  const f = fixture();
  try {
    const a = (await create(f, { company_uid: 'co-alder', objective: 'referral' })).body.prospect;
    const b = (await create(f, { company_uid: 'co-birch', objective: 'referral' })).body.prospect;
    const c = (await create(f, { company_uid: 'co-cedar', objective: 'referral' })).body.prospect;
    f.db.exec(`UPDATE research_company_directory SET name='Synthetic Alder Renamed' WHERE uid='co-alder'`);
    f.db.exec(`INSERT INTO research_company_reviews(uid,status,reason_code,admin_note,reviewer,reviewed_on) VALUES
      ('co-birch','withdrawn','source_withdrawn','PRIVATE_SENTINEL',1,'2026-11-02'),
      ('co-cedar','held','quality_hold','PRIVATE_SENTINEL',1,'2026-11-02')`);
    const ra = (await call(f, OWNER, 'GET', `/${a.uid}`)).body;
    assert.deepEqual([ra.prospect.company.saved_name, ra.prospect.company.current_name, ra.prospect.company.renamed], ['Synthetic Alder Works', 'Synthetic Alder Renamed', true]);
    const rb = (await call(f, OWNER, 'GET', `/${b.uid}`)).body;
    assert.deepEqual([rb.prospect.company.saved_name, rb.prospect.company.state, rb.prospect.company.current_name], ['Synthetic Birch Labs', 'withdrawn', null]);
    assert.equal(rb.partner_discovery.state, 'not_available');
    assert.equal(rb.overlap.state, 'unknown');
    const rc = (await call(f, OWNER, 'GET', `/${c.uid}`)).body;
    assert.equal(rc.prospect.company.state, 'held');
    assert.doesNotMatch(JSON.stringify([ra, rb, rc]), /PRIVATE_SENTINEL/);
    const list = (await call(f, OWNER, 'GET', '')).body;
    assert.deepEqual(list.items.map((i: any) => [i.company.saved_name, i.company.state]).sort(), [
      ['Synthetic Alder Works', 'listed'], ['Synthetic Birch Labs', 'withdrawn'], ['Synthetic Cedar Grid', 'held'],
    ]);
  } finally {
    f.db.close();
  }
});

test('detail read: partner-discovery supported and unknown criteria with no score', async () => {
  const f = fixture();
  try {
    f.db.exec(`INSERT INTO research_company_facts (company_uid, fact_key, attribute, value, statement_type, source_url, publisher,
      passage, published_at, retrieved_at, reviewed_at, reviewed_by, state, manifest_name)
      VALUES ('co-alder','al-cap','capability','Route optimisation','company_statement','https://alder.example/cap','Alder site',
      'Alder optimises routes.','2026-09-01','2026-11-02','2026-11-20','Synthetic reviewer','found','fixture-7846')`);
    const p = (await create(f, { company_uid: 'co-alder', objective: 'integration' })).body.prospect;
    const r = await call(f, OWNER, 'GET', `/${p.uid}`);
    assert.equal(r.status, 200);
    const pd = r.body.partner_discovery;
    assert.equal(pd.state, 'read');
    assert.deepEqual(pd.supported.map((s: any) => s.field), ['capability']);
    assert.deepEqual(pd.unknown.map((s: any) => s.field), ['customer_segment', 'markets_served', 'partner_path']);
    assert.doesNotMatch(JSON.stringify(r.body), /score|Synthetic reviewer/i);
  } finally {
    f.db.close();
  }
});

test('overlap: the caller’s own analyses only, how it matched, and unknown is never none', async () => {
  const f = fixture();
  try {
    const p = (await create(f, { company_uid: 'co-alder', objective: 'integration' })).body.prospect;
    const none = (await call(f, OWNER, 'GET', `/${p.uid}`)).body.overlap;
    assert.equal(none.state, 'no_link_found');
    f.db.exec(`INSERT INTO competitor_analyses(id,user_id,title,subject_uid) VALUES
      ('an-other',${OTHER},'Not yours','co-alder'),
      ('an-web',${OWNER},'Courier tools',NULL),
      ('an-name',${OWNER},'Routing names',NULL),
      ('an-subject',${OWNER},'About Alder','co-alder')`);
    f.db.exec(`INSERT INTO competitor_candidates(id,analysis_id,name,domain,url) VALUES
      ('c1','an-web','Something else','www.alder.example',NULL),
      ('c2','an-name','synthetic  alder works',NULL,NULL),
      ('c3','an-other','Synthetic Alder Works','alder.example',NULL)`);
    const o = (await call(f, OWNER, 'GET', `/${p.uid}`)).body.overlap;
    assert.equal(o.state, 'possible_overlap');
    assert.deepEqual(o.matches.map((m: any) => [m.analysis_id, m.role, m.matched_by]).sort(), [
      ['an-name', 'competitor', 'name'], ['an-subject', 'subject', 'directory_record'], ['an-web', 'competitor', 'website'],
    ]);
    assert.doesNotMatch(JSON.stringify(o), /an-other|Not yours/);
    // A failed directory read with no subject match is unknown, never none.
    f.db.exec(`DELETE FROM competitor_analyses WHERE id='an-subject'`);
    const realPrepare = f.env.DB.prepare.bind(f.env.DB);
    f.env.DB.prepare = (sql: string) => (/website FROM/.test(sql) && /json_each/.test(sql) ? (() => { throw new Error('read failed'); })() : realPrepare(sql));
    const unknown = (await call(f, OWNER, 'GET', `/${p.uid}`)).body.overlap;
    assert.equal(unknown.state, 'unknown');
    assert.deepEqual(unknown.matches, []);
    f.env.DB.prepare = (sql: string) => (/FROM competitor_analyses/.test(sql) ? (() => { throw new Error('read failed'); })() : realPrepare(sql));
    assert.equal((await call(f, OWNER, 'GET', `/${p.uid}`)).body.overlap.state, 'unknown');
  } finally {
    f.db.close();
  }
});

test('overlap: a stored competitor link decides as the Competitors page reads it; an unresolved one is never matched by name', async () => {
  const f = fixture();
  try {
    const read = async (uid: string) => {
      const p = (await create(f, { company_uid: uid, objective: 'integration' })).body.prospect;
      return async () => (await call(f, OWNER, 'GET', `/${p.uid}`)).body.overlap;
    };
    const alder = await read('co-alder'), birch = await read('co-birch');
    f.db.exec(`INSERT INTO competitor_analyses(id,user_id,title) VALUES ('an-linked',${OWNER},'Brand names')`);
    const add = f.db.prepare('INSERT INTO competitor_candidates(id,analysis_id,name,domain,directory_uid,directory_resolution) VALUES (?,?,?,?,?,?)');
    add.run('c1', 'an-linked', 'AlderBrand', null, 'co-alder', 'member');
    add.run('c2', 'an-linked', 'Synthetic Birch Labs', null, null, 'unresolved');
    // What the Competitors page says of the same rows.
    const page = await identityForRead(f.env.DB, f.db.prepare('SELECT * FROM competitor_candidates ORDER BY id').all() as any[]);
    assert.deepEqual(page.rows.map((r) => [r.directory_uid, r.directory_state]), [['co-alder', 'linked'], [null, 'none']]);

    const linked = await alder();
    assert.equal(linked.state, 'possible_overlap');
    assert.deepEqual(linked.matches, [{ analysis_id: 'an-linked', analysis_title: 'Brand names', role: 'competitor',
      matched_by: 'stored_link', matched_by_label: 'A competitor in your analysis is linked to this directory record' }]);
    assert.deepEqual([(await birch()).state, (await birch()).matches], ['no_link_found', []]);

    // The stored link's record cannot be read: unknown, never none.
    const realPrepare = f.env.DB.prepare.bind(f.env.DB);
    f.env.DB.prepare = (sql: string) => (/FROM research_record_domains/.test(sql) ? (() => { throw new Error('read failed'); })() : realPrepare(sql));
    const failed = await alder();
    assert.deepEqual([failed.state, failed.matches], ['unknown', []]);
    assert.match(failed.reason, /directory could not be read/);
  } finally {
    f.db.close();
  }
});

test('overlap: more analyses than are read is unknown, never none; exactly the limit still answers', async () => {
  const f = fixture();
  try {
    const p = (await create(f, { company_uid: 'co-alder', objective: 'integration' })).body.prospect;
    const overlap = async () => (await call(f, OWNER, 'GET', `/${p.uid}`)).body.overlap;
    f.db.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 100)
      INSERT INTO competitor_analyses(id,user_id,title,subject_uid,updated_at) SELECT 'an-' || i, ${OWNER}, 'Newer', NULL, '2026-12-02 00:00:00' FROM n`);
    assert.equal((await overlap()).state, 'no_link_found');
    f.db.exec(`INSERT INTO competitor_analyses(id,user_id,title,subject_uid,updated_at) VALUES ('an-old',${OWNER},'About Alder','co-alder','2026-12-01 00:00:00')`);
    const o = await overlap();
    assert.deepEqual([o.state, o.matches], ['unknown', []]);
    assert.match(o.reason, /more than 100 saved analyses/);
    // A match among the ones that were read is still a match.
    f.db.exec(`UPDATE competitor_analyses SET subject_uid = 'co-alder' WHERE id = 'an-1'`);
    assert.deepEqual((await overlap()).matches.map((m: any) => m.analysis_id), ['an-1']);
  } finally {
    f.db.close();
  }
});

test('the link limit counts only links this prospect holds as removed', async () => {
  const f = fixture();
  try {
    const urls = (tag: string, n: number) => Array.from({ length: n }, (_, i) => `https://alder.example/${tag}-${i}`);
    const p = (await create(f, { company_uid: 'co-alder', objective: 'referral', links: urls('a', 20) })).body.prospect;
    const other = (await create(f, { company_uid: 'co-alder', objective: 'integration', links: urls('o', 1) })).body.prospect;
    const patch = (body: object) => call(f, OWNER, 'PATCH', `/${p.uid}`, { version: 1, ...body });
    const own = p.links[0].id;
    for (const [links_remove, add] of [[Array.from({ length: 20 }, (_, i) => 900000 + i), 20], [[other.links[0].id], 1], [[own, own], 2]] as [number[], number][]) {
      const r = await patch({ links_remove, links_add: urls('b', add) });
      assert.deepEqual([r.status, r.body.error], [422, 'too_many_links'], JSON.stringify(links_remove.slice(0, 2)));
    }
    const ok = await patch({ links_remove: [own], links_add: urls('c', 1) });
    assert.deepEqual([ok.status, ok.body.prospect.links.length], [200, 20]);
  } finally {
    f.db.close();
  }
});

test('list is paged and the caller’s own; another account’s prospect, an admin’s included, is not found everywhere', async () => {
  const f = fixture();
  try {
    for (const uid of ['co-alder', 'co-birch', 'co-cedar']) await create(f, { company_uid: uid, objective: 'referral' });
    const theirs = (await create(f, { company_uid: 'co-alder', objective: 'referral' }, OTHER)).body.prospect;
    const page1 = (await call(f, OWNER, 'GET', '?limit=2')).body;
    assert.deepEqual([page1.items.length, page1.total, page1.next_offset], [2, 3, 2]);
    const page2 = (await call(f, OWNER, 'GET', '?limit=2&offset=2')).body;
    assert.deepEqual([page2.items.length, page2.next_offset], [1, null]);
    assert.equal((await call(f, OWNER, 'GET', '?limit=0')).body.error, 'invalid_limit');
    assert.equal((await call(f, OWNER, 'GET', '?status=open')).body.total, 3);
    const missing = await call(f, OWNER, 'GET', '/pp_doesnotexist000000000000');
    for (const who of [OWNER, ADMIN]) {
      const snap = tableSnapshot(f.db);
      const read = await call(f, who, 'GET', `/${theirs.uid}`);
      assert.equal(read.status, 404, `read as ${who}`);
      assert.deepEqual(read.body, missing.body);
      assert.equal((await call(f, who, 'PATCH', `/${theirs.uid}`, { version: 1, next_action: 'x' })).status, 404);
      assert.equal((await call(f, who, 'POST', `/${theirs.uid}/close`, { version: 1 })).status, 404);
      assert.equal(tableSnapshot(f.db), snap);
      const csv = (await call(f, who, 'GET', '/export')).body as string;
      assert.equal(csv.trim().split(/\r?\n/).length - 1, who === OWNER ? 3 : 0, `export rows as ${who}`);
      assert.equal((await call(f, who, 'GET', '')).body.items.some((i: any) => i.uid === theirs.uid), false);
    }
  } finally {
    f.db.close();
  }
});

test('the Companies rule refuses before anything is read; a support session reads and never writes', async () => {
  const f = fixture();
  try {
    const p = (await create(f, { company_uid: 'co-alder', objective: 'referral' })).body.prospect;
    for (const [method, path, body] of [
      ['GET', '', undefined], ['GET', '/vocabulary', undefined], ['GET', '/export', undefined], ['GET', `/${p.uid}`, undefined],
      ['GET', '/pp_missing0000000000', undefined], ['POST', '', { company_uid: 'co-alder', objective: 'referral' }],
      ['POST', '', { company_uid: 'co-missing', objective: 'referral' }],
      ['PATCH', `/${p.uid}`, { version: 1 }], ['POST', `/${p.uid}/close`, { version: 1 }],
    ] as const) {
      const r = await call(f, INVESTOR, method, path, body);
      assert.equal(r.status, 403, `${method} ${path}`);
      assert.equal(r.body.error, 'companies_licence_required');
    }
    assert.equal((await call(f, null, 'GET', '')).status, 401);
    const snap = tableSnapshot(f.db);
    const read = await call(f, OWNER, 'GET', `/${p.uid}`, undefined, { support: true });
    assert.equal(read.status, 200);
    for (const [method, path, body] of [
      ['POST', '', { company_uid: 'co-birch', objective: 'referral' }],
      ['PATCH', `/${p.uid}`, { version: 1, next_action: 'x' }],
      ['POST', `/${p.uid}/close`, { version: 1 }],
    ] as const) {
      const r = await call(f, OWNER, method, path, body, { support: true });
      assert.equal(r.status, 403, `${method} ${path}`);
      assert.equal(r.body.error, 'support_session_refused');
    }
    assert.equal(tableSnapshot(f.db), snap);
    // An advisor is admitted by the Companies rule and keeps prospects of their own.
    assert.equal((await create(f, { company_uid: 'co-alder', objective: 'referral' }, ADVISOR)).status, 201);
  } finally {
    f.db.close();
  }
});

test('export: formula-safe, missing values in words, rationale and notes only for their author, refused past its cap', async () => {
  const f = fixture();
  try {
    await create(f, { company_uid: 'co-alder', objective: 'other', objective_other: '=HYPERLINK("http://evil.example")', notes: '+SUM(A1)', rationale: 'Plain reason' });
    await create(f, { company_uid: 'co-birch', objective: 'referral' });
    const r = await call(f, OWNER, 'GET', '/export');
    assert.equal(r.status, 200);
    assert.match(r.headers.get('Content-Type') || '', /text\/csv/);
    assert.match(r.headers.get('Content-Disposition') || '', /partnership-prospects-\d{4}-\d{2}-\d{2}\.csv/);
    const csv = r.body as string;
    const [header] = csv.split(/\r?\n/);
    assert.match(header, /Partnership state/);
    assert.doesNotMatch(csv, /relationship/i);
    assert.doesNotMatch(csv, /(^|,)"?=HYPERLINK/m);
    assert.doesNotMatch(csv, /(^|,)"?\+SUM/m);
    assert.match(csv, /'=HYPERLINK|'\+SUM/);
    assert.match(csv, new RegExp(`${NOT_RECORDED}`));
    assert.match(csv, /Plain reason/);
    // A row whose rationale another account wrote is withheld, not left empty.
    const row: any = { ...rows(f.db)[0], rationale_author_id: OTHER };
    const cells = exportCells(row, OWNER, undefined);
    assert.equal(cells[13], WITHHELD_NOT_AUTHOR);
    assert.deepEqual([cells[8], cells[9], cells[4], cells[10]], [NOT_RECORDED, NOT_RECORDED, '=HYPERLINK("http://evil.example")', 'Not applicable']);
    assert.equal(cells[2], 'Could not be read');
    // Past the cap: refused, no file.
    const insert = f.db.prepare(`INSERT INTO research_partnership_prospects (uid, owner_user_id, company_uid, company_saved_name, objective,
      created_at, updated_at) VALUES (?, ?, 'co-cedar', 'Synthetic Cedar Grid', 'referral', '2026-12-01', '2026-12-01')`);
    for (let i = 0; i < PROSPECT_LIMITS.exportCap; i += 1) f.db.prepare(
      `INSERT INTO research_partnership_prospects (uid, owner_user_id, venture_project_id, company_uid, company_saved_name, objective, created_at, updated_at)
       VALUES (?, ?, ?, 'co-cedar', 'Synthetic Cedar Grid', 'referral', '2026-12-01', '2026-12-01')`).run(`pp_bulk_${String(i).padStart(6, '0')}`, OWNER, 100000 + i);
    void insert;
    const over = await call(f, OWNER, 'GET', '/export');
    assert.equal(over.status, 413);
    assert.equal(over.body.error, 'export_too_large');
    assert.doesNotMatch(over.headers.get('Content-Type') || '', /csv/);
    assert.equal(over.headers.get('Content-Disposition'), null);
  } finally {
    f.db.close();
  }
});

test('no field, column, label or export header says relationship; nothing sends a message or writes network_*', () => {
  const route = readFileSync(new URL('../src/routes/research_partnership_prospects.ts', import.meta.url), 'utf8');
  const service = readFileSync(new URL('../src/services/researchPartnershipProspects.ts', import.meta.url), 'utf8');
  const migration = readFileSync(new URL('../sql/migrations/202612221445_7846_research_partnership_prospects.sql', import.meta.url), 'utf8');
  for (const [name, text] of [['route', route], ['service', service]] as const) {
    assert.doesNotMatch(text, /relationship/i, name);
    assert.doesNotMatch(text, /INSERT INTO network_|UPDATE network_|sendEmail|sendMessage|notify\(/, name);
    assert.doesNotMatch(text, /\bfetch\(/, `${name} fetches nothing`);
  }
  assert.doesNotMatch(migration.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n'), /relationship/i);
});

test('the version fence holds when the record changes between the read and the write, links included', async () => {
  const f = fixture();
  try {
    const p = (await create(f, { company_uid: 'co-alder', objective: 'referral', links: ['https://alder.example/one'] })).body.prospect;
    const readAtV1 = (await readOwn(f.env, OWNER, p.uid))!;
    // Another tab writes first.
    assert.equal((await call(f, OWNER, 'PATCH', `/${p.uid}`, { version: 1, next_action: 'Other tab' })).status, 200);
    const snap = tableSnapshot(f.db);
    const out = await updateProspect(f.env, OWNER, readAtV1, parsePatch({
      version: 1, next_action: 'Late write', links_add: ['https://alder.example/two'], links_remove: [p.links[0].id],
    }));
    assert.equal(out.ok, false);
    assert.equal((out as any).current.next_action, 'Other tab');
    assert.equal(tableSnapshot(f.db), snap, 'neither the row nor its links change');
  } finally {
    f.db.close();
  }
});
