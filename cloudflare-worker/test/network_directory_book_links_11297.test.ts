/** D11297 (#11297): a member's private link from their own contact to a directory person, and My relationships, over the migrated schema. Synthetic people only. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import links, { mount } from '../src/routes/network_directory_book_links.ts';
import directory from '../src/routes/network_directory.ts';
import { deleteLinkedinOnly } from '../src/services/linkedinConnections.ts';
import { decideReview } from '../src/services/linkedinCsvImport.ts';
import { ACTIVE_COMPANY_HEADER } from '../src/middleware/activeCompany.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

test.after(removeMigratedDatabases);
const SECRET = 'synthetic-11297-links-secret-'.repeat(3);
const SIDE_EFFECTS = ['partner_relationships', 'notifications_inbox', 'network_intro_requests', 'user_company_links', 'company_people', 'network_directory_overlays', 'admin_audit_log', 'activity_logs'];

/** Member 1 founded ventures 1 (company 71) and 2 (company 72); member 2 founded venture 3; 4 shares member 1's ventures;
 *  8 is an admin who also holds a founder licence. */
function fixture() {
  const db = migratedDatabase();
  db.exec(`
    INSERT INTO founders(id,name,email) VALUES (11,'Synthetic one','member-one@example.test'),(12,'Synthetic two','member-two@example.test'),(18,'Synthetic admin','admin@example.test');
    INSERT INTO users(id,email,name,role,is_active,founder_id) VALUES
      (1,'member-one@example.test','Synthetic member one','founder',1,11),
      (2,'member-two@example.test','Synthetic member two','founder',1,12),
      (3,'member-three@example.test','Synthetic member three','investor',1,11),
      (8,'admin@example.test','Synthetic admin','admin',1,18),
      (4,'cofounder@example.test','Synthetic co-founder','founder',1,11);
    INSERT INTO account_licences(user_id,licence,source) VALUES (8,'founder','synthetic');
    INSERT INTO company_profiles(id,uid,company_name) VALUES (71,'co-71','Synthetic company 71'),(72,'co-72','Synthetic company 72');
    INSERT INTO user_company_links(uid,user_id,company_id) VALUES ('ucl-71',1,71),('ucl-72',1,72);
    INSERT INTO projects(id,uid,name,founder_id,company_id) VALUES (1,'p-1','Venture one',11,71),(2,'p-2','Venture two',11,72),(3,'p-3','Venture three',12,NULL),(4,'p-4','Admin venture',18,NULL);
    INSERT INTO network_connections(id,user_id,name,company,email) VALUES
      (101,1,'Ada E.','Alpha Example','ada@example.test'),(102,1,'Bo 100% E.',NULL,NULL),(103,1,'Ada E. (old)','Alpha Example',NULL),(201,2,'Two’s contact','Beta',NULL);
    INSERT INTO contacts(id,uid,project_id,audience,name,email,organization) VALUES
      (101,'c-101',1,'investor','Cy at venture one','cy@example.test','Gamma Example'),(102,'c-102',2,'customer',NULL,'only-email@example.test',NULL),
      (301,'c-301',3,'customer','Venture three contact','three@example.test',NULL),(401,'c-401',4,'customer','Admin venture contact','four@example.test',NULL);
    INSERT INTO network_directory_sources(uid,name,url) VALUES ('src-a','Synthetic source A','https://example.org/a');
  `);
  for (const id of [1, 2, 3, 4, 8]) db.prepare(`INSERT INTO user_sessions(user_id,jti,factor,assurance_level,last_step_up_at) VALUES (?,?,'totp','totp',datetime('now'))`).run(id, 'synthetic-' + id);
  const entry = (uid: string, name: string, kind = 'person', publication = 'published') => db.prepare(`INSERT INTO network_directory_entries(uid,kind,source_uid,source_external_id,display_name,sectors_json,publication_status,verification_status,observed_at)
      VALUES (?,?,'src-a',?,?,'[]',?,'unverified_source_claim','2026-11-19T12:00:00.000Z')`).run(uid, kind, 'ext-' + uid, name, publication);
  entry('per-ada', 'Ada Example'); entry('per-bo', 'Bo Example'); entry('per-cy', 'Cy Example');
  entry('per-staged', 'Staged Example', 'person', 'staged'); entry('org-alpha', 'Alpha Example Ventures', 'organization');
  const merge = (from: string, to: string) => {
    db.prepare("UPDATE network_directory_entries SET publication_status='archived' WHERE uid=?").run(from);
    db.prepare(`INSERT INTO network_directory_merges(uid,idempotency_key,kind,from_uid,to_uid,from_publication_status,reason,actor_user_id)
      VALUES (?,?,'person',?,?,'published','Same person in two sources.',8)`).run('merge-' + from, 'synthetic-' + from, from, to);
    db.prepare('INSERT INTO network_directory_redirects(from_uid,to_uid,merge_uid) VALUES (?,?,?)').run(from, to, 'merge-' + from);
  };
  const app = new Hono<any>().route(mount.path, links).route('/api/network/directory', directory);
  app.onError((e, c) => c.json({ error: 'refused' }, (AUTH_ERROR_STATUSES[e.message] || 500) as any));
  const env = { DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development' } as any;
  async function call(path: string, method = 'GET', who: number | null = 1, body?: unknown, opts: { claims?: Record<string, unknown>; company?: number } = {}) {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (opts.company) headers[ACTIVE_COMPANY_HEADER] = String(opts.company);
    if (who !== null) headers.Authorization = 'Bearer ' + await new SignJWT({ user_id: who, jti: 'synthetic-' + who, ...opts.claims })
      .setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
    const r = await app.request('https://unit.test/api/network/directory' + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }, env,
      { waitUntil() {}, passThroughOnException() {} } as any);
    return { status: r.status, body: await r.json() as any };
  }
  const link = (person: string, kind: string, id: string, who = 1, extra: Record<string, unknown> = {}, opts = {}) =>
    call('/book-links', 'POST', who, { person_uid: person, book_kind: kind, book_record_id: id, confirmed: true, ...extra }, opts);
  const rows = (sql: string) => db.prepare(sql).all().map((r: any) => ({ ...r }));
  return { db, env, call, link, merge, rows };
}
const own = 'network_connections';
const stored = (f: ReturnType<typeof fixture>) => f.rows('SELECT book_kind, book_record_id, owner_user_id, person_uid, linked_by_user_id FROM network_directory_book_links ORDER BY owner_user_id, book_kind, book_record_id');

test('one confirmed link: it writes one row, changes neither record and creates no tie, message or notice', async () => {
  const f = fixture();
  const evidence = () => JSON.stringify([...SIDE_EFFECTS, own, 'contacts', 'network_directory_entries'].map(t => f.rows(`SELECT * FROM ${t}`)));
  const before = evidence();
  const unconfirmed = await f.link('per-ada', own, '101', 1, { confirmed: undefined });
  assert.deepEqual([unconfirmed.status, unconfirmed.body.error ?? unconfirmed.body.code], [400, 'confirmation_required']);
  assert.equal((await f.link('per-ada', own, '101', 1, { confirmed: 'yes' })).status, 400);
  assert.deepEqual(stored(f), [], 'nothing is linked before the confirmed step');

  const made = await f.link('per-ada', own, '101');
  assert.deepEqual([made.status, made.body.created, made.body.person_uid, made.body.contact.name], [201, true, 'per-ada', 'Ada E.']);
  const again = await f.link('per-ada', own, '101');
  assert.deepEqual([again.status, again.body.created], [200, false]);
  assert.deepEqual(stored(f), [{ book_kind: own, book_record_id: '101', owner_user_id: 1, person_uid: 'per-ada', linked_by_user_id: 1 }]);
  assert.equal(evidence(), before);
});

test('a contact is linked to one person at a time, and only to a published person', async () => {
  const f = fixture();
  await f.link('per-ada', own, '101');
  const other = await f.link('per-bo', own, '101');
  assert.equal(other.status, 409);
  assert.equal(other.body.error, 'contact_already_linked');
  assert.deepEqual(other.body.linked, { available: true, uid: 'per-ada', name: 'Ada Example' });
  assert.equal(stored(f)[0].person_uid, 'per-ada');
  assert.deepEqual([(await f.link('per-staged', own, '102')).status, (await f.link('per-none', own, '102')).status], [404, 404]);
  assert.equal((await f.link('org-alpha', own, '102')).body.error, 'link_person_only');
  assert.equal((await f.link('per-ada', 'partner_book_contacts', '102')).body.error, 'invalid_book_kind');
  assert.equal((await f.link('per-ada', own, '102 OR 1')).body.error, 'invalid_contact');
  assert.equal(stored(f).length, 1);
});

test('only the caller’s own contacts can be linked: another member’s, a company not open, and staff are refused alike', async () => {
  const f = fixture();
  for (const [who, kind, id] of [[1, own, '201'], [2, own, '101'], [1, 'contacts', '301'], [3, 'contacts', '101'], [8, 'contacts', '401'], [1, own, '999']] as const) {
    const r = await f.link('per-ada', kind, id, who);
    assert.deepEqual([r.status, r.body.error], [404, 'contact_not_found'], `${who} ${kind} ${id}`);
  }
  assert.equal((await f.link('per-ada', 'contacts', '102', 1, {}, { company: 71 })).status, 404, 'venture two belongs to company 72');
  assert.deepEqual(stored(f), []);
  assert.equal((await f.link('per-ada', 'contacts', '102', 1, {}, { company: 72 })).status, 201);
  assert.equal((await f.call('/book-links', 'GET', 1, undefined, { company: 71 })).body.total, 0);
  assert.equal((await f.call('/book-links', 'GET', 1, undefined, { company: 72 })).body.total, 1);
  assert.equal((await f.call('/book-links')).body.entries[0].contacts[0].name, 'only-email@example.test', 'an unnamed contact shows its address');
});

test('the same record number in the two books is two contacts', async () => {
  const f = fixture();
  await f.link('per-ada', own, '101'); await f.link('per-cy', 'contacts', '101');
  const mine = (await f.call('/book-links')).body;
  assert.deepEqual(mine.entries.map((e: any) => [e.uid, e.contacts.map((k: any) => k.name)]), [['per-ada', ['Ada E.']], ['per-cy', ['Cy at venture one']]]);
  assert.deepEqual((await f.call('/book-links/contacts/101', 'DELETE')).body, { removed: true });
  assert.deepEqual(stored(f).map(r => r.book_kind), [own]);
});

test('two founders of one venture each link its contact for themselves, and neither sees the other’s', async () => {
  const f = fixture();
  assert.equal((await f.link('per-ada', 'contacts', '101')).status, 201);
  assert.equal((await f.call('/book-links', 'GET', 4)).body.total, 0);
  assert.equal((await f.call('/book-links/contacts?q=Cy', 'GET', 4)).body.contacts[0].linked, null);
  assert.equal((await f.link('per-bo', 'contacts', '101', 4)).status, 201, 'the other founder’s link is not a conflict');
  assert.deepEqual((await f.call('/book-links')).body.entries.map((e: any) => e.uid), ['per-ada']);
  assert.deepEqual((await f.call('/book-links', 'GET', 4)).body.entries.map((e: any) => e.uid), ['per-bo']);
  assert.deepEqual((await f.call('/book-links/contacts/101', 'DELETE', 4)).body, { removed: true });
  assert.deepEqual(stored(f).map(r => r.owner_user_id), [1]);
});

test('no other member and no support session learns that a link exists', async () => {
  const f = fixture();
  await f.link('per-ada', own, '101');
  for (const who of [2, 3, 8]) {
    const mine = (await f.call('/book-links', 'GET', who)).body;
    assert.deepEqual([mine.total, mine.entries, mine.unavailable.total], [0, [], 0]);
    assert.deepEqual((await f.call('/book-links/people/per-ada', 'GET', who)).body.contacts, []);
    assert.deepEqual((await f.call(`/book-links/${own}/101`, 'DELETE', who)).body, { removed: false });
  }
  assert.doesNotMatch(JSON.stringify((await f.call('/entries/per-ada', 'GET', 2)).body), /link|Ada E\./);
  const support = { claims: { impersonated_by: 8 } };
  for (const [path, method, body] of [['/book-links', 'GET'], ['/book-links/contacts', 'GET'], ['/book-links/people/per-ada', 'GET'], ['/book-links/people/per-none', 'GET'],
    ['/book-links', 'POST', { person_uid: 'per-bo', book_kind: own, book_record_id: '102', confirmed: true }], [`/book-links/${own}/101`, 'DELETE']] as const) {
    const r = await f.call(path, method, 1, body, support);
    assert.deepEqual([r.status, r.body.error], [403, 'support_session_refused'], `${method} ${path}`);
    assert.equal((await f.call(path, method, null, body)).status, 401);
  }
  assert.deepEqual(stored(f).map(r => r.book_record_id), ['101']);
});

test('a link to a merged person is read as the entry it was merged into, and is not rewritten', async () => {
  const f = fixture();
  await f.link('per-ada', own, '101'); await f.link('per-bo', own, '102');
  f.merge('per-ada', 'per-bo');
  const mine = (await f.call('/book-links')).body;
  assert.equal(mine.total, 1, 'one person, though two contacts link to them');
  assert.deepEqual([mine.entries[0].uid, mine.entries[0].contacts.map((k: any) => k.book_record_id)], ['per-bo', ['101', '102']]);
  assert.equal((await f.call('/book-links/people/per-ada')).body.person_uid, 'per-bo');
  assert.equal((await f.call('/book-links/people/per-ada')).body.contacts.length, 2);
  assert.equal((await f.link('per-bo', own, '101')).body.created, false, 'already linked to the same person');
  assert.equal((await f.link('per-ada', own, '103')).body.person_uid, 'per-bo', 'a new link is kept on the entry that is shown');
  assert.deepEqual(stored(f).map(r => r.person_uid), ['per-ada', 'per-bo', 'per-bo']);
});

test('a person the directory no longer shows leaves the list and the count, unnamed, and the link can be removed', async () => {
  const f = fixture();
  await f.link('per-ada', own, '101'); await f.link('per-bo', own, '102');
  f.db.prepare("UPDATE network_directory_entries SET publication_status='suppressed' WHERE uid='per-ada'").run();
  const mine = (await f.call('/book-links')).body;
  assert.deepEqual([mine.total, mine.entries.map((e: any) => e.uid)], [1, ['per-bo']]);
  assert.deepEqual([mine.unavailable.total, mine.unavailable.contacts.map((k: any) => k.name)], [1, ['Ada E.']]);
  const pick = await f.call('/book-links/contacts?q=Ada');
  assert.deepEqual(pick.body.contacts.find((k: any) => k.book_record_id === '101').linked, { available: false, uid: null, name: null });
  assert.doesNotMatch(JSON.stringify([mine, pick.body]), /per-ada|Ada Example/);
  assert.equal((await f.call('/book-links/people/per-ada')).status, 404);
  assert.deepEqual((await f.call(`/book-links/${own}/101`, 'DELETE')).body, { removed: true });
  assert.deepEqual((await f.call(`/book-links/${own}/101`, 'DELETE')).body, { removed: false });
  assert.equal((await f.call('/book-links')).body.unavailable.total, 0);
});

test('My relationships pages by cursor under one true total, and searches the person’s or the contact’s name', async () => {
  const f = fixture();
  await f.link('per-ada', own, '101'); await f.link('per-bo', own, '102'); await f.link('per-cy', 'contacts', '101');
  const one = (await f.call('/book-links?limit=2')).body;
  assert.deepEqual([one.total, one.entries.map((e: any) => e.uid)], [3, ['per-ada', 'per-bo']]);
  const two = (await f.call(`/book-links?limit=2&cursor=${encodeURIComponent(one.next_cursor)}`)).body;
  assert.deepEqual([two.total, two.entries.map((e: any) => e.uid), two.next_cursor], [3, ['per-cy'], null]);
  const found = async (q: string) => { const b = (await f.call('/book-links?q=' + encodeURIComponent(q))).body; return [b.total, ...b.entries.map((e: any) => e.uid)]; };
  assert.deepEqual(await found('Cy Ex'), [1, 'per-cy']);
  assert.deepEqual(await found('venture one'), [1, 'per-cy'], 'the member’s own name for them');
  assert.deepEqual(await found('100%'), [1, 'per-bo'], 'a percent sign is matched as typed');
  assert.deepEqual(await found('zed'), [0]);
  assert.equal((await f.call('/book-links?limit=0')).body.error, 'invalid_limit');
  assert.equal((await f.call('/book-links?cursor=%3C')).body.error, 'invalid_cursor');
});

test('each contact carries its own follow-ups and last activity, from the book it is in', async () => {
  const f = fixture();
  await f.link('per-ada', own, '101'); await f.link('per-cy', 'contacts', '101');
  f.db.exec(`
    INSERT INTO network_contact_notes(uid,owner_user_id,contact_id,body,created_at) VALUES ('n1',1,101,'Synthetic','2026-10-01 09:00:00');
    INSERT INTO network_contact_tasks(uid,owner_user_id,contact_id,title,due_on,done_at) VALUES ('t1',1,101,'A','2026-12-03',NULL),('t2',1,101,'B','2026-12-02',NULL),('t3',1,101,'C','2026-01-01','2026-10-28 09:00:00');
    INSERT INTO contact_tasks(contact_id,title,due_date,done) VALUES (101,'D','',0),(101,'E','2026-01-01',1);
    INSERT INTO contact_replies(contact_id,body,created_at) VALUES (101,'Synthetic','2026-11-05 09:00:00');`);
  const [ada, cy] = (await f.call('/book-links')).body.entries.map((e: any) => e.contacts[0]);
  assert.deepEqual([ada.open_follow_ups, ada.next_due_on, ada.last_activity_at], [2, '2026-12-02', '2026-10-28 09:00:00']);
  assert.deepEqual([cy.open_follow_ups, cy.next_due_on, cy.last_activity_at], [1, null, '2026-11-05 09:00:00']);
  await f.link('per-bo', own, '102');
  const bo = (await f.call('/book-links/people/per-bo')).body.contacts[0];
  assert.deepEqual([bo.open_follow_ups, bo.last_activity_at], [0, null], 'nothing recorded is null');
});

test('the picker lists only the caller’s own contacts, with a true total and what each is linked to', async () => {
  const f = fixture();
  await f.link('per-ada', own, '101');
  const all = (await f.call('/book-links/contacts')).body;
  assert.equal(all.total, 5);
  assert.deepEqual(all.contacts.map((k: any) => `${k.book_kind}:${k.book_record_id}`).sort(), ['contacts:101', 'contacts:102', `${own}:101`, `${own}:102`, `${own}:103`]);
  assert.deepEqual(all.contacts.filter((k: any) => k.linked).map((k: any) => [k.book_record_id, k.linked.uid]), [['101', 'per-ada']]);
  assert.deepEqual((await f.call('/book-links/contacts?q=gamma')).body.contacts.map((k: any) => k.name), ['Cy at venture one'], 'by organization');
  for (let i = 0; i < 25; i++) f.db.prepare('INSERT INTO network_connections(user_id,name) VALUES (1,?)').run('Many ' + i);
  const many = (await f.call('/book-links/contacts?q=many')).body;
  assert.deepEqual([many.total, many.contacts.length], [25, 20]);
  assert.equal((await f.call('/book-links/contacts', 'GET', 8)).body.total, 0, 'an admin has no venture contacts of their own');
});

test('deleting an imported contact removes its link, and nobody else’s', async () => {
  const f = fixture();
  f.db.exec(`INSERT INTO contact_sources(owner_user_id,contact_table,contact_id,source,created_row) VALUES (1,'${own}',101,'linkedin_csv',1)`);
  await f.link('per-ada', own, '101'); await f.link('per-bo', own, '102'); await f.link('per-cy', 'contacts', '101');
  assert.equal(await deleteLinkedinOnly(f.env, 1), 1);
  assert.deepEqual(stored(f).map(r => [r.book_kind, r.book_record_id]), [['contacts', '101'], [own, '102']]);
});

test('a contact row deleted any other way is neither listed nor counted', async () => {
  const f = fixture();
  await f.link('per-ada', own, '101');
  f.db.exec('DELETE FROM network_connections WHERE id=101');
  const mine = (await f.call('/book-links')).body;
  assert.deepEqual([mine.total, mine.unavailable.total], [0, 0]);
  assert.deepEqual((await f.call('/book-links/people/per-ada')).body.contacts, []);
});

test('merging two of the member’s contacts keeps the link: the dropped one’s moves, the kept one’s own wins', async () => {
  for (const keptHasLink of [false, true]) {
    const f = fixture();
    await f.link('per-ada', own, '103');
    if (keptHasLink) await f.link('per-bo', own, '101');
    f.db.exec(`INSERT INTO contact_match_reviews(uid,owner_user_id,contact_id,candidate_table,candidate_id,reason) VALUES ('rev-1',1,103,'${own}',101,'email')`);
    assert.equal((await decideReview(f.env, 1, 'rev-1', 'merge')).status, 'merged');
    assert.deepEqual(stored(f).map(r => [r.book_record_id, r.person_uid]), [['101', keptHasLink ? 'per-bo' : 'per-ada']]);
  }
});

test('the link service writes only the link table and never reads the operator-only cells', () => {
  const code = ['services/networkDirectoryBookLinks.ts', 'routes/network_directory_book_links.ts']
    .map(p => readFileSync(new URL('../src/' + p, import.meta.url), 'utf8')).join('\n').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.deepEqual([...code.matchAll(/(?:INSERT(?: OR \w+)? INTO|DELETE FROM|\bUPDATE) (\w+)/g)].map(m => m[1]), ['network_directory_book_links', 'network_directory_book_links']);
  assert.doesNotMatch(code, /network_directory_private_sources|partner_book_contacts/);
});
