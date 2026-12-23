/**
 * D7847 (#7847): the people of a partnership prospect over the canonical migrated schema — the reviewed link first,
 * own-book clues only without one, and a pointer only by the owner's confirm. Every person, company, address and
 * organisation here is invented.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/research_partnership_prospect_people_7847.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { loadSchema, SCHEMA_OPTIONS } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import people, { mount } from '../src/routes/research_partnership_prospect_people.ts';
import { PEOPLE_LIMITS, clueReasons } from '../src/services/researchPartnershipProspectPeople.ts';

const SECRET = 'unit-test-jwt-secret-7847-0123456789-abcdef';
const OWNER = 784701;
const OTHER = 784702;
const ADMIN = 784703;
const INVESTOR = 784704;
const SUPER = 784705;
const TABLE = 'research_partnership_prospect_people';
const AT = '2026-12-01T00:00:00.000Z';

function fixture() {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  db.exec('DELETE FROM research_company_directory;');
  db.exec(`INSERT INTO users(id,email,name,role,is_active) VALUES
    (${OWNER},'7847-owner@example.invalid','Synthetic owner','founder',1),
    (${OTHER},'7847-other@example.invalid','Synthetic other','founder',1),
    (${ADMIN},'7847-admin@example.invalid','Synthetic admin','admin',1),
    (${INVESTOR},'7847-investor@example.invalid','Synthetic investor','investor',1),
    (${SUPER},'7847-super@example.invalid','Synthetic super admin','admin',1);
    INSERT INTO super_admins(user_id) VALUES (${SUPER});`);
  const company = db.prepare(`INSERT INTO research_company_directory(uid,name,website,country,source_url,source_name,source_license,as_of)
    VALUES (?,?,?,'Portugal','https://synthetic.example/source','Synthetic directory','Synthetic terms','2026-10-01')`);
  company.run('co-alder', 'Synthetic Alder Group', 'https://www.alder.example/about');
  company.run('co-alder-two', 'Synthetic Alder Works', 'https://alder-two.example');
  company.run('co-mail', 'Synthetic Mail Co', 'https://gmail.com');
  const prospect = db.prepare(`INSERT INTO research_partnership_prospects (id,uid,owner_user_id,company_uid,company_saved_name,objective,created_at,updated_at)
    VALUES (?,?,?,?,?,'referral','${AT}','${AT}')`);
  prospect.run(1, 'pp_alder_own', OWNER, 'co-alder', 'Synthetic Alder Works');
  prospect.run(2, 'pp_alder_two', OWNER, 'co-alder-two', 'Synthetic Alder Works');
  prospect.run(3, 'pp_alder_other', OTHER, 'co-alder', 'Synthetic Alder Works');
  prospect.run(4, 'pp_alder_admin', ADMIN, 'co-alder', 'Synthetic Alder Works');
  prospect.run(5, 'pp_mail_own', OWNER, 'co-mail', 'Synthetic Mail Co');
  const book = db.prepare('INSERT INTO network_connections(id,user_id,name,company,title,email) VALUES (?,?,?,?,?,?)');
  book.run(11, OWNER, 'Ana Example', '  synthetic   ALDER works ', 'Head of Partnerships', null);
  book.run(12, OWNER, 'Bo Example', 'Synthetic Alder Group', null, 'bo@alder.example');
  book.run(13, OWNER, 'Cy Example', 'Elsewhere', null, 'cy@Alder.Example');
  book.run(14, OWNER, 'Di Example', 'Unrelated Co', null, 'di@gmail.com');
  book.run(15, OWNER, 'Ed Example', null, null, null);
  book.run(21, OTHER, 'Private Other', 'Synthetic Alder Works', null, 'private@alder.example');
  const app = new Hono().route(mount.path, people);
  app.onError((e, c) => c.json({ detail: e.message === 'Unauthorized' ? 'Unauthorized' : 'Unavailable' }, e.message === 'Unauthorized' ? 401 : 500));
  return { db, app, env: { DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development' } as any };
}
type F = ReturnType<typeof fixture>;

/** The Network side: Alder's organisation with a current, a former and an undated person, each linked to a book row. */
function network(f: F) {
  f.db.exec(`INSERT INTO network_directory_sources(uid,name,url) VALUES ('src-a','Synthetic source A','https://example.org/a')`);
  const entry = (uid: string, kind: string, name: string, publication = 'published') => {
    f.db.prepare(`INSERT INTO network_directory_entries(uid,kind,source_uid,source_external_id,display_name,publication_status,observed_at) VALUES (?,?,'src-a',?,?,?,'${AT}')`)
      .run(uid, kind, `ext-${uid}`, name, publication);
    f.db.prepare(`INSERT INTO network_directory_source_records(uid,source_uid,external_record_id,content_hash,decision_hash,entry_uid,entry_kind,disposition,observed_at)
      VALUES (?,'src-a',?,'c','d',?,?,'accept','${AT}')`).run(`rec-${uid}`, `ext-${uid}`, uid, kind);
  };
  entry('org-alder', 'organization', 'Alder Directory Organisation');
  entry('per-ana', 'person', 'Ana Directory');
  entry('per-di', 'person', 'Di Directory');
  entry('per-ed', 'person', 'Ed Directory');
  entry('per-stranger', 'person', 'Stranger Directory');
  entry('per-other', 'person', 'Other Directory');
  entry('per-hidden', 'person', 'Hidden Directory', 'staged');
  const aff = f.db.prepare(`INSERT INTO network_directory_affiliations(uid,person_uid,organization_uid,source_record_uid,title,is_current,relation_kind,observed_at)
    VALUES (?,?,'org-alder',?,?,?,'employment','${AT}')`);
  aff.run('aff-ana', 'per-ana', 'rec-per-ana', 'Partner lead', 1);
  aff.run('aff-di', 'per-di', 'rec-per-di', null, 0);
  aff.run('aff-ed', 'per-ed', 'rec-per-ed', null, null);
  aff.run('aff-stranger', 'per-stranger', 'rec-per-stranger', null, 1);
  aff.run('aff-other', 'per-other', 'rec-per-other', null, 1);
  aff.run('aff-hidden', 'per-hidden', 'rec-per-hidden', null, 1);
  bookLink(f, '11', OWNER, 'per-ana');
  bookLink(f, '14', OWNER, 'per-di');
  bookLink(f, '15', OWNER, 'per-ed');
  bookLink(f, '13', OWNER, 'per-hidden');
  bookLink(f, '21', OTHER, 'per-other');
  bridge(f);
}
const bookLink = (f: F, id: string, owner: number, person: string, kind = 'network_connections') =>
  f.db.prepare(`INSERT INTO network_directory_book_links(book_kind,book_record_id,owner_user_id,person_uid,linked_by_user_id,linked_at) VALUES (?,?,?,?,?,'${AT}')`)
    .run(kind, id, owner, person, owner);
const bridge = (f: F) =>
  f.db.exec(`INSERT INTO network_directory_research_links(uid,organization_uid,company_directory_uid,target_kind,source_record_uid,reviewed_by_user_id,reviewed_at,evidence_url)
    VALUES ('link-alder','org-alder','co-alder','company','rec-org-alder',${ADMIN},'${AT}','https://example.org/evidence')`);

async function call(f: F, who: number | null, method: string, path: string, body?: unknown, opts: { support?: boolean } = {}) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (who)
    headers.Authorization = `Bearer ${await new SignJWT({ user_id: who, ...(opts.support ? { impersonated_by: ADMIN } : {}) })
      .setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET))}`;
  const res = await f.app.request(`${mount.path}${path}`, {
    method, headers, ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
  }, f.env);
  return { status: res.status, body: (await res.json()) as any };
}
const ref = (id: number | string, kind = 'network_connections') => ({ book_kind: kind, book_record_id: String(id) });
const read = (f: F, uid = 'pp_alder_own', who = OWNER) => call(f, who, 'GET', `/${uid}/people`);
const confirm = (f: F, id: number | string, uid = 'pp_alder_own', who = OWNER) => call(f, who, 'POST', `/${uid}/people`, ref(id));
const dismiss = (f: F, id: number | string, uid = 'pp_alder_own', who = OWNER) => call(f, who, 'POST', `/${uid}/people/dismissals`, ref(id));
const remove = (f: F, id: number | string, uid = 'pp_alder_own', who = OWNER) => call(f, who, 'DELETE', `/${uid}/people/network_connections/${id}`);
const ids = (r: any) => r.body.suggestions.items.map((i: any) => i.book_record_id);
const stored = (db: DatabaseSync) => db.prepare(`SELECT * FROM ${TABLE} ORDER BY id`).all().map((r: any) => ({ ...r }));

/** Every row count in the database except this issue's table: what a write here may not change. */
function elsewhere(db: DatabaseSync) {
  const tables = (db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`).all() as any[]).map((t) => t.name).filter((t) => t !== TABLE);
  return tables.map((t) => `${t}:${(db.prepare(`SELECT COUNT(*) AS n FROM "${t}"`).get() as any).n}`).join(',');
}

/** One loaded database for the file; each test runs in a savepoint and leaves nothing behind. */
const shared = fixture();
test.after(() => shared.db.close());
async function withFixture(run: (f: F) => Promise<void>) {
  shared.db.exec('SAVEPOINT one_test');
  try {
    await run(shared);
  } finally {
    shared.db.exec('ROLLBACK TO one_test; RELEASE one_test');
  }
}

test('with no reviewed link: own-book clues, each with its reasons, marked as clues with no organisation', () => withFixture(async (f) => {
  const r = await read(f);
  assert.equal(r.status, 200);
  const s = r.body.suggestions;
  assert.equal(s.source, 'own_book_clues');
  assert.equal(s.organization_uid, null);
  assert.equal(s.organization_name, null);
  assert.deepEqual(s.items.map((i: any) => [i.book_record_id, i.reasons.map((x: any) => x.reason)]), [
    ['11', ['company_saved_name']],
    ['12', ['company_current_name', 'email_website_host']],
    ['13', ['email_website_host']],
  ]);
  assert.ok(s.items.every((i: any) => i.reasons.every((x: any) => x.label) && i.directory_person_uid === null));
  assert.deepEqual([s.total, s.complete, s.dismissed], [3, true, 0]);
  assert.deepEqual(s.items[0].person, { name: 'Ana Example', company: '  synthetic   ALDER works ', title: 'Head of Partnerships' });
  assert.doesNotMatch(JSON.stringify(r.body), /@/, 'no address is returned');
  assert.deepEqual(r.body.people, []);
  assert.deepEqual(r.body.not_included.map((n: any) => n.book_kind), ['contacts']);
}));

test('a shared mail provider is never a clue, also when it is the company’s own recorded host', () => withFixture(async (f) => {
  const r = await read(f, 'pp_mail_own');
  assert.equal(r.status, 200);
  assert.deepEqual(ids(r), []);
  assert.equal(r.body.suggestions.complete, true, 'nobody matched is a complete answer');
}));

test('match keys and reviewed domains of #7825 join the clues, a rejected domain does not, and a key is never shown', () => withFixture(async (f) => {
  f.db.exec(`INSERT INTO research_record_names(record_kind,record_uid,name_type,name,source_name) VALUES ('company','co-alder','match_key','alder secret key','Synthetic'),
      ('company','co-alder-two','match_key','Elsewhere','Synthetic');
    INSERT INTO research_record_domains(record_kind,record_uid,host,review_state,reviewed_on,reviewer,proof_url) VALUES
      ('company','co-alder','alder-labs.example','reviewed','2026-12-01',1,'https://example.org/p'),
      ('company','co-alder','alder-old.example','rejected','2026-12-01',1,'https://example.org/p')`);
  const add = f.db.prepare('INSERT INTO network_connections(id,user_id,name,company,email) VALUES (?,?,?,?,?)');
  add.run(16, OWNER, 'Fay Example', 'Alder  Secret Key', null);
  add.run(17, OWNER, 'Gil Example', null, 'gil@alder-labs.example');
  add.run(18, OWNER, 'Hal Example', null, 'hal@alder-old.example');
  const r = await read(f);
  const byId = new Map(r.body.suggestions.items.map((i: any) => [i.book_record_id, i.reasons.map((x: any) => x.reason)]));
  assert.deepEqual(byId.get('16'), ['company_match_key']);
  assert.deepEqual(byId.get('17'), ['email_reviewed_domain']);
  assert.equal(byId.has('18'), false);
  assert.doesNotMatch(JSON.stringify(r.body.suggestions.items.map((i: any) => i.reasons)), /secret/i);
}));

test('a blank company matches nothing, and a company no longer served keeps only its saved name', () => withFixture(async (f) => {
  const none = { saved: null, current: null, keys: new Set<string>(), host: null, reviewedHosts: new Set<string>() };
  assert.deepEqual(clueReasons({ company: ' ', email: 'not-an-address' }, none), []);
  f.db.exec(`INSERT INTO research_company_reviews(uid,status,reason_code,admin_note,reviewer,reviewed_on) VALUES ('co-alder','withdrawn','source_withdrawn','x',1,'2026-11-01')`);
  f.db.exec(`INSERT INTO research_record_names(record_kind,record_uid,name_type,name,source_name) VALUES ('company','co-alder','match_key','Elsewhere','Synthetic')`);
  assert.deepEqual(ids(await read(f)), ['11']);
}));

test('with a reviewed link: the organisation’s people in the caller’s own book, as returned, and no clue', () => withFixture(async (f) => {
  network(f);
  f.db.exec(`INSERT INTO network_directory_entries(uid,kind,source_uid,source_external_id,display_name,publication_status,observed_at)
    VALUES ('per-elsewhere','person','src-a','ext-9','Elsewhere Directory','published','${AT}')`);
  bookLink(f, '12', OWNER, 'per-elsewhere');
  bookLink(f, '13', OTHER, 'per-stranger'); // another account's link never reads as the caller's
  const r = await read(f);
  assert.equal(r.status, 200);
  const s = r.body.suggestions;
  assert.equal(s.source, 'reviewed_link');
  assert.equal(s.organization_uid, 'org-alder');
  assert.equal(s.organization_name, 'Alder Directory Organisation');
  assert.deepEqual(s.items.map((i: any) => [i.book_record_id, i.directory_person_uid, i.affiliations[0].current, i.reasons]), [
    ['11', 'per-ana', 'current', []], ['14', 'per-di', 'former', []], ['15', 'per-ed', 'unknown', []],
  ]);
  assert.deepEqual(s.items[0].affiliations, [{
    title: 'Partner lead', relation: 'employment', current: 'current', start_date: null, end_date: null,
    verification: 'unverified_source_claim', observed_at: AT,
  }]);
  assert.deepEqual(s.items[0].person_source, { name: 'Synthetic source A', observed_at: AT });
  assert.equal(s.items[0].person.name, 'Ana Example', 'the name is the book’s');
  assert.doesNotMatch(JSON.stringify(r.body), /Stranger|Other|Hidden/);
}));

test('a book row deleted since its link is not suggested; a merged person or organisation answers its canonical entry', () => withFixture(async (f) => {
  network(f);
  f.db.exec('DELETE FROM network_connections WHERE id = 14');
  assert.deepEqual(ids(await read(f)), ['11', '15']);
  f.db.exec(`INSERT INTO network_directory_entries(uid,kind,source_uid,source_external_id,display_name,publication_status,observed_at) VALUES
      ('per-ana-2','person','src-a','ext-2','Ana Canonical','published','${AT}'),('org-alder-2','organization','src-a','ext-3','Alder Canonical','published','${AT}')`);
  const merge = f.db.prepare(`INSERT INTO network_directory_merges(uid,idempotency_key,kind,from_uid,to_uid,from_publication_status,reason,actor_user_id) VALUES (?,?,?,?,?,'published','Same',${ADMIN})`);
  const redirect = f.db.prepare('INSERT INTO network_directory_redirects(from_uid,to_uid,merge_uid) VALUES (?,?,?)');
  for (const [uid, kind, from, to] of [['m-1', 'person', 'per-ana', 'per-ana-2'], ['m-2', 'organization', 'org-alder', 'org-alder-2']]) {
    merge.run(uid, `key-${uid}-000`, kind, from, to);
    redirect.run(from, to, uid);
  }
  const s = (await read(f)).body.suggestions;
  assert.equal(s.organization_uid, 'org-alder-2');
  assert.equal(s.items[0].directory_person_uid, 'per-ana-2');
}));

test('a link that is withdrawn, needs review or names an organisation members cannot open is no reviewed link', () => withFixture(async (f) => {
  network(f);
  const plain = async (label: string) => {
    const s = (await read(f)).body.suggestions;
    assert.equal(s.source, 'own_book_clues', label);
    assert.equal(s.organization_uid, null, label);
    assert.equal(s.organization_name, null, label);
    assert.deepEqual(s.items.map((i: any) => i.book_record_id), ['11', '12', '13'], label);
    // The person uid still comes back for a linked row, and never for a person members cannot open.
    assert.deepEqual(s.items.map((i: any) => i.directory_person_uid), ['per-ana', null, null], label);
  };
  for (const status of ['withdrawn', 'needs_review']) {
    f.db.exec(`UPDATE network_directory_research_links SET status = '${status}'`);
    await plain(status);
  }
  f.db.exec(`UPDATE network_directory_research_links SET status = 'reviewed'`);
  assert.equal((await read(f)).body.suggestions.source, 'reviewed_link');
  f.db.exec(`UPDATE network_directory_entries SET publication_status = 'suppressed' WHERE uid = 'org-alder'`);
  await plain('not served');
}));

test('confirming writes one row of this table with who and when, and nothing anywhere else; a second confirm changes nothing', () => withFixture(async (f) => {
  network(f);
  const before = elsewhere(f.db);
  const first = await confirm(f, 11);
  assert.equal(first.status, 201);
  assert.equal(first.body.created, true);
  const row = stored(f.db);
  assert.equal(row.length, 1);
  const { id, decided_at, ...rest } = row[0];
  assert.deepEqual(rest, { prospect_id: 1, owner_user_id: OWNER, book_kind: 'network_connections', book_record_id: '11', state: 'confirmed', decided_by_user_id: OWNER });
  assert.ok(id && !Number.isNaN(Date.parse(decided_at)));
  assert.deepEqual(first.body.person, {
    book_kind: 'network_connections', book_record_id: '11', state: 'in_book', state_label: 'In your book',
    person: { name: 'Ana Example', company: '  synthetic   ALDER works ', title: 'Head of Partnerships' },
    directory_person_uid: 'per-ana', confirmed_by_user_id: OWNER, confirmed_at: decided_at,
  });
  const again = await confirm(f, 11);
  assert.equal(again.status, 200);
  assert.equal(again.body.created, false);
  assert.deepEqual(stored(f.db), row);
  const r = await read(f);
  assert.deepEqual(r.body.people, [first.body.person]);
  assert.deepEqual(ids(r), ['14', '15'], 'a confirmed person is no longer a suggestion');
  assert.equal(elsewhere(f.db), before, 'no other table gains or loses a row');
}));

test('a read writes nothing: a suggestion is never a pointer until it is confirmed', () => withFixture(async (f) => {
  network(f);
  const before = elsewhere(f.db);
  await read(f);
  assert.deepEqual(stored(f.db), []);
  assert.equal(elsewhere(f.db), before);
}));

test('a dismissed suggestion stays dismissed, on that prospect only; a confirmed person is not dismissed', () => withFixture(async (f) => {
  const d = await dismiss(f, 11);
  assert.equal(d.status, 200);
  assert.deepEqual([d.body.dismissed, d.body.book_record_id], [true, '11']);
  const row = stored(f.db);
  assert.equal(row[0].state, 'dismissed');
  assert.deepEqual((await dismiss(f, 11)).body, d.body);
  assert.deepEqual(stored(f.db), row);
  const r = await read(f);
  assert.deepEqual(ids(r), ['12', '13']);
  assert.equal(r.body.suggestions.dismissed, 1);
  assert.deepEqual(r.body.people, []);
  assert.deepEqual(ids(await read(f, 'pp_alder_two')), ['11'], 'another prospect with the same name keeps its own suggestions');
  assert.equal((await remove(f, 11)).status, 404, 'a dismissal is not a pointer');
  assert.deepEqual(ids(await read(f)), ['12', '13']);
  await confirm(f, 12);
  const refused = await dismiss(f, 12);
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error, 'person_confirmed');
  // The reviewed link does not bring a dismissed person back.
  network(f);
  assert.deepEqual(ids(await read(f)), ['14', '15']);
}));

test('the member can still confirm someone they dismissed', () => withFixture(async (f) => {
  await dismiss(f, 11);
  const r = await confirm(f, 11);
  assert.equal(r.status, 201);
  assert.deepEqual(stored(f.db).map((s) => s.state), ['confirmed']);
}));

test('two prospects whose companies share a name stay separate', () => withFixture(async (f) => {
  network(f);
  const one = await read(f);
  const two = await read(f, 'pp_alder_two');
  assert.equal(one.body.suggestions.source, 'reviewed_link');
  assert.equal(two.body.suggestions.source, 'own_book_clues');
  assert.equal(two.body.suggestions.organization_uid, null);
  assert.deepEqual(ids(two), ['11']);
  await confirm(f, 11);
  assert.deepEqual((await read(f, 'pp_alder_two')).body.people, []);
}));

test('a pointer can be removed; a person deleted from the book reads as removed and the pointer can still go', () => withFixture(async (f) => {
  network(f);
  await confirm(f, 11);
  await confirm(f, 12);
  const gone = await remove(f, 12);
  assert.equal(gone.status, 200);
  assert.deepEqual(gone.body, { removed: true, book_kind: 'network_connections', book_record_id: '12' });
  assert.equal((await remove(f, 12)).status, 404);
  f.db.exec('DELETE FROM network_connections WHERE id = 11');
  const [p] = (await read(f)).body.people;
  assert.deepEqual([p.state, p.state_label, p.person, p.directory_person_uid], ['removed', 'Removed from your book', null, null]);
  assert.equal((await confirm(f, 11)).status, 404);
  assert.equal((await remove(f, 11)).status, 200);
  assert.deepEqual(stored(f.db), []);
}));

test('references: partner_book_contacts and contacts are refused on every write, and an id must be a book row’s', () => withFixture(async (f) => {
  for (const [method, path] of [['POST', '/pp_alder_own/people'], ['POST', '/pp_alder_own/people/dismissals']]) {
    const send = async (body: unknown) => { const r = await call(f, OWNER, method, path, body); return [r.status, r.body.error]; };
    assert.deepEqual(await send(ref(11, 'partner_book_contacts')), [422, 'book_kind_refused']);
    assert.deepEqual(await send(ref(11, 'contacts')), [422, 'venture_contacts_not_available']);
    for (const id of ['011', '0', '-1', '1.5', 'x', '', '9999999999999999', '99999999999999999'])
      assert.deepEqual(await send(ref(id)), [400, 'invalid_book_record'], id);
    assert.deepEqual(await send('{'), [400, 'invalid_body']);
    assert.deepEqual(await send({ ...ref(11), pad: 'x'.repeat(PEOPLE_LIMITS.body) }), [413, 'body_too_large']);
  }
  assert.equal((await call(f, OWNER, 'DELETE', '/pp_alder_own/people/partner_book_contacts/11')).body.error, 'book_kind_refused');
  assert.deepEqual(stored(f.db), []);
}));

test('another account’s prospect or book row is the one not-found answer, staff included, and staff see only their own book', () => withFixture(async (f) => {
  network(f);
  await confirm(f, 11);
  const kept = stored(f.db);
  const missing = await read(f, 'pp_missing_one');
  assert.equal(missing.status, 404);
  for (const who of [OTHER, ADMIN, SUPER]) {
    for (const r of [await read(f, 'pp_alder_own', who), await confirm(f, 21, 'pp_alder_own', who), await dismiss(f, 21, 'pp_alder_own', who), await remove(f, 11, 'pp_alder_own', who)]) {
      assert.equal(r.status, 404, String(who));
      assert.deepEqual(r.body, missing.body);
    }
  }
  for (const r of [await confirm(f, 21), await dismiss(f, 21), await confirm(f, 999)]) {
    assert.equal(r.status, 404);
    assert.deepEqual(r.body, missing.body);
  }
  assert.equal((await confirm(f, 11, 'pp_alder_admin', ADMIN)).status, 404);
  assert.deepEqual(stored(f.db), kept);
  assert.deepEqual(ids(await read(f, 'pp_alder_admin', ADMIN)), []);
  assert.deepEqual(ids(await read(f, 'pp_alder_other', OTHER)), ['21']);
  f.db.exec(`UPDATE network_directory_research_links SET status = 'withdrawn'`);
  assert.deepEqual(ids(await read(f, 'pp_alder_admin', ADMIN)), [], 'a staff account’s clues come from its own book');
}));

test('the Companies rule refuses first; no sign-in is 401; a support session reads and writes nothing', () => withFixture(async (f) => {
  await confirm(f, 11);
  const kept = stored(f.db);
  const writes = [['POST', '/pp_alder_own/people', ref(12)], ['POST', '/pp_alder_own/people/dismissals', ref(12)], ['DELETE', '/pp_alder_own/people/network_connections/11', undefined]] as const;
  for (const [method, path, body] of writes) {
    const support = await call(f, OWNER, method, path, body, { support: true });
    assert.equal(support.status, 403);
    assert.equal(support.body.error, 'support_session_refused');
    assert.equal((await call(f, INVESTOR, method, path, body)).status, 403);
    assert.equal((await call(f, null, method, path, body)).status, 401);
  }
  assert.equal((await call(f, INVESTOR, 'GET', '/pp_alder_own/people')).status, 403);
  assert.equal((await call(f, null, 'GET', '/pp_alder_own/people')).status, 401);
  const r = await call(f, OWNER, 'GET', '/pp_alder_own/people', undefined, { support: true });
  assert.equal(r.status, 200);
  assert.equal(r.body.people.length, 1);
  assert.deepEqual(stored(f.db), kept);
}));

test('a prospect keeps a bounded number of people, and a re-confirm at the limit still answers', () => withFixture(async (f) => {
  const add = f.db.prepare(`INSERT INTO ${TABLE}(prospect_id,owner_user_id,book_kind,book_record_id,state,decided_by_user_id,decided_at) VALUES (1,${OWNER},'network_connections',?,'confirmed',${OWNER},'${AT}')`);
  for (let i = 0; i < PEOPLE_LIMITS.pointers - 1; i += 1) add.run(String(5000 + i));
  assert.equal((await confirm(f, 11)).status, 201);
  const over = await confirm(f, 12);
  assert.deepEqual([over.status, over.body.error], [422, 'too_many_people']);
  assert.equal((await confirm(f, 11)).status, 200);
}));

test('past the suggestion cap the read says it is not complete and gives the true total', () => withFixture(async (f) => {
  const add = f.db.prepare(`INSERT INTO network_connections(user_id,name,company) VALUES (${OWNER},?,'Synthetic Alder Works')`);
  for (let i = 0; i < PEOPLE_LIMITS.suggestions; i += 1) add.run(`Person ${i}`);
  const s = (await read(f)).body.suggestions;
  assert.deepEqual([s.items.length, s.total, s.complete], [PEOPLE_LIMITS.suggestions, PEOPLE_LIMITS.suggestions + 3, false]);
}));

test('a book longer than the scan limit says not everyone was checked', () => withFixture(async (f) => {
  f.db.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${PEOPLE_LIMITS.bookScan})
    INSERT INTO network_connections(user_id,name) SELECT ${OWNER}, 'Zed ' || i FROM n`);
  const s = (await read(f)).body.suggestions;
  assert.deepEqual([s.total, s.complete], [3, false]);
}));

test('a write that fails is refused as unsaved', () => withFixture(async (f) => {
  f.db.exec(`DROP TABLE ${TABLE}`);
  const r = await confirm(f, 11);
  assert.deepEqual([r.status, r.body.error], [503, 'prospect_people_unwritable']);
}));

test('a failed read of any store is unavailable, never an empty list', async () => {
  for (const table of ['network_directory_research_links', 'network_directory_book_links', 'network_directory_affiliations', 'network_connections', TABLE]) {
    await withFixture(async (f) => {
      network(f);
      f.db.exec(`DROP TABLE ${table}`);
      const r = await read(f);
      assert.equal(r.status, 503, table);
      assert.equal(r.body.error, 'prospect_people_unreadable', table);
      assert.doesNotMatch(JSON.stringify(r.body), /no such table/, table);
    });
  }
});

test('reading, confirming, dismissing and removing make no outbound request', () => withFixture(async (f) => {
  network(f);
  const real = globalThis.fetch;
  let fetched = 0;
  globalThis.fetch = (async () => { fetched += 1; throw new Error('no fetch'); }) as any;
  try {
    await read(f);
    await confirm(f, 11);
    await dismiss(f, 14);
    await remove(f, 11);
    assert.equal(fetched, 0);
  } finally {
    globalThis.fetch = real;
  }
}));
