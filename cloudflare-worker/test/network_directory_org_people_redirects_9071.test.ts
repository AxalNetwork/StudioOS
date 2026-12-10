/** #9071: people counts after a reviewed merge (D7674 part 3) agree with the organization page. Synthetic people and organisations only. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import directory from '../src/routes/network_directory.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

test.after(removeMigratedDatabases);
const SECRET = `${crypto.randomUUID()}${crypto.randomUUID()}`;
const MARKER = 'PLANTED-7674-MERGE-PRIVATE-MARKER';
const T0 = '2026-11-19T12:00:00.000Z';

/** Members 1 and 2, a plain admin 8 and a Super Admin 9; every one has a stepped-up TOTP session. */
function fixture() {
  const db = migratedDatabase();
  db.exec(`
    INSERT INTO users(id,email,name,role,is_active) VALUES
      (1,'member-one@example.test','Synthetic member one','founder',1),
      (2,'member-two@example.test','Synthetic member two','investor',1),
      (8,'admin@example.test','Synthetic admin','admin',1),
      (9,'super@example.test','Synthetic super admin','admin',1);
    INSERT INTO super_admins(user_id) VALUES (9);
    INSERT INTO network_directory_sources(uid,name,url) VALUES ('src-a','Synthetic source A','https://example.org/a'),('src-b','Synthetic source B','https://example.org/b');
  `);
  for (const id of [1, 2, 8, 9]) db.prepare(`INSERT INTO user_sessions(user_id,jti,factor,assurance_level,last_step_up_at) VALUES (?,?,'totp','totp',datetime('now'))`).run(id, 'synthetic-' + id);
  let seq = 0;
  const record = (entryUid: string | null, kind: string | null, disposition: string, observedAt: string, external: string | null = entryUid, source = 'src-a') => {
    const uid = 'rec-' + (++seq);
    db.prepare(`INSERT INTO network_directory_source_records(uid,source_uid,external_record_id,content_hash,decision_hash,entry_uid,entry_kind,disposition,observed_at)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(uid, source, 'ext-' + external, 'c' + seq, 'd' + seq, disposition === 'accept' ? entryUid : null, disposition === 'accept' ? kind : null, disposition, observedAt);
    db.prepare(`INSERT INTO network_directory_private_sources(source_record_uid,raw_json) VALUES (?,?)`).run(uid, JSON.stringify({ Email: MARKER + '@example.test', Note: MARKER }));
    return uid;
  };
  const entry = (uid: string, kind: string, name: string, publication = 'staged', extra: Record<string, unknown> = {}) => {
    const source = (extra.source as string) ?? 'src-a';
    db.prepare(`INSERT INTO network_directory_entries(uid,kind,source_uid,source_external_id,display_name,publication_status,observed_at,linked_user_id,link_verified_by,link_verified_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(uid, kind, source, 'ext-' + uid, name, publication, T0, (extra.user as number) ?? null, extra.user ? 9 : null, extra.user ? '2026-11-19' : null);
    return record(uid, kind, 'accept', T0, uid, source);
  };
  entry('org-alpha', 'organization', 'Alpha Example Ventures', 'published');                         // rec-1
  entry('org-alpha-dup', 'organization', 'Alpha Example Ventures LP', 'staged', { source: 'src-b' }); // rec-2
  entry('org-gamma', 'organization', 'Gamma Example Capital', 'published');                          // rec-3
  entry('org-delta', 'organization', 'Delta Example Partners', 'staged');                            // rec-4
  entry('person-ada', 'person', 'Ada Example', 'published', { user: 2 });                            // rec-5
  entry('person-ada-dup', 'person', 'Ada Example', 'published', { source: 'src-b' });               // rec-6
  entry('person-bo', 'person', 'Bo Example', 'staged');                                              // rec-7
  const aff = (uid: string, person: string, org: string, title: string | null = null) => {
    const rec = db.prepare('SELECT uid FROM network_directory_source_records WHERE entry_uid=? ORDER BY uid LIMIT 1').get(person) as any;
    db.prepare(`INSERT INTO network_directory_affiliations(uid,person_uid,organization_uid,source_record_uid,title,observed_at) VALUES (?,?,?,?,?,?)`)
      .run(uid, person, org, rec.uid, title, T0);
  };
  aff('aff-1', 'person-ada', 'org-alpha', 'Partner');
  aff('aff-2', 'person-ada-dup', 'org-alpha-dup', 'Partner');
  aff('aff-3', 'person-ada-dup', 'org-gamma', 'Advisor');

  const app = new Hono<any>().route('/api/network/directory', directory);
  app.onError((e, c) => c.json({ error: 'refused' }, (AUTH_ERROR_STATUSES[e.message] || 500) as any));
  const env = { DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development' } as any;
  async function call(path: string, method = 'GET', who: number | null = 1, body?: unknown, extra: Record<string, unknown> = {}) {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (who !== null) headers.Authorization = 'Bearer ' + await new SignJWT({ user_id: who, jti: 'synthetic-' + who, ...extra })
      .setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
    const pending: Promise<unknown>[] = [];
    const r = await app.request('https://unit.test/api/network/directory' + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }, env,
      { waitUntil(p: Promise<unknown>) { pending.push(p); }, passThroughOnException() {} } as any);
    await Promise.allSettled(pending);
    return { status: r.status, body: await r.json() as any };
  }
  const n = (sql: string) => Number((db.prepare(sql).get() as any).n);
  const rows = (sql: string) => (db.prepare(sql).all() as any[]).map(r => ({ ...r }));
  return { db, env, call, record, n, rows };
}

const key = (s: string) => 'synthetic-merge-' + s;
const merge = (into: string, k: string, extra: Record<string, unknown> = {}) => ({ into_uid: into, idempotency_key: key(k), reason: 'Same firm in two sources.', ...extra });

const counts = async (f: ReturnType<typeof fixture>, uids: string) => {
  const r = await f.call('/organizations/people-counts?uids=' + uids);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.counts;
};
/** The distinct people the organization's own page lists: the reference a count must agree with. */
const listed = async (f: ReturnType<typeof fixture>, uid: string) =>
  [...new Set((await f.call('/entries/' + uid)).body.affiliations.map((a: any) => a.person.uid))].sort();
const agree = async (f: ReturnType<typeof fixture>, uid: string, why: string) => {
  const people = await listed(f, uid);
  assert.equal((await counts(f, uid))[uid].people, people.length, `${why}: the count for ${uid} is the ${people.length} people its page lists (${people.join(', ')})`);
};
const publish = (f: ReturnType<typeof fixture>, uid: string) => f.db.prepare("UPDATE network_directory_entries SET publication_status='published' WHERE uid=?").run(uid);

test('an organisation merged into another adds its people to the canonical count, as its page lists them', async () => {
  const f = fixture();
  await agree(f, 'org-alpha', 'before any merge');
  assert.equal((await f.call('/admin/entries/org-alpha-dup/merge', 'POST', 9, merge('org-alpha', 'orgs'))).status, 201);
  assert.deepEqual(await listed(f, 'org-alpha'), ['person-ada', 'person-ada-dup']);
  assert.deepEqual((await counts(f, 'org-alpha'))['org-alpha'], { people: 2, current: 0, former: 0, unknown: 2 });
  await agree(f, 'org-gamma', 'an organisation the merge did not touch');
});

test('a person merged into another counts as that person, once, at every organisation either one was listed with', async () => {
  const f = fixture();
  assert.equal((await f.call('/admin/entries/org-alpha-dup/merge', 'POST', 9, merge('org-alpha', 'orgs'))).status, 201);
  assert.equal((await f.call('/admin/entries/person-ada-dup/merge', 'POST', 9, merge('person-ada', 'people'))).status, 201);
  // Ada is now held by aff-1 (as person-ada) and aff-2 (as person-ada-dup at the merged-away org): one person.
  assert.deepEqual((await counts(f, 'org-alpha,org-gamma')), {
    'org-alpha': { people: 1, current: 0, former: 0, unknown: 1 },
    'org-gamma': { people: 1, current: 0, former: 0, unknown: 1 },
  });
  await agree(f, 'org-alpha', 'after both merges');
  await agree(f, 'org-gamma', 'an organisation the merged-away person was listed with');
});

test('status across merged entries: current wins over former and unknown; a withdrawn claim and a hidden person never count', async () => {
  const f = fixture();
  f.db.exec(`UPDATE network_directory_affiliations SET is_current = 0 WHERE uid = 'aff-1';
             UPDATE network_directory_affiliations SET is_current = 1 WHERE uid = 'aff-2';`);
  assert.equal((await f.call('/admin/entries/org-alpha-dup/merge', 'POST', 9, merge('org-alpha', 'orgs'))).status, 201);
  assert.equal((await f.call('/admin/entries/person-ada-dup/merge', 'POST', 9, merge('person-ada', 'people'))).status, 201);
  assert.deepEqual((await counts(f, 'org-alpha'))['org-alpha'], { people: 1, current: 1, former: 0, unknown: 0 }, 'former at one entry, current at the merged one: current');
  // A withdrawn claim on the merged-away organisation stops counting.
  f.db.exec("UPDATE network_directory_affiliations SET verification_status = 'withdrawn' WHERE uid = 'aff-2'");
  assert.deepEqual((await counts(f, 'org-alpha'))['org-alpha'], { people: 1, current: 0, former: 1, unknown: 0 });
  // Bo (staged) listed at the merged-away organisation is not published, so neither its page nor its count names him.
  f.db.exec("INSERT INTO network_directory_affiliations(uid,person_uid,organization_uid,source_record_uid,title,observed_at) VALUES ('aff-9','person-bo','org-alpha-dup','rec-7','Analyst','2026-11-19T12:00:00.000Z')");
  await agree(f, 'org-alpha', 'a staged person at the merged-away organisation');
  publish(f, 'person-bo');
  await agree(f, 'org-alpha', 'once that person is published');
  assert.equal((await counts(f, 'org-alpha'))['org-alpha'].people, 2);
});

test('a merged-away organisation asked for by its old uid is left out, never counted as empty; the answer is counts only', async () => {
  const f = fixture();
  publish(f, 'org-alpha-dup');
  assert.equal((await counts(f, 'org-alpha-dup'))['org-alpha-dup'].people, 1, 'before the merge it is its own organisation');
  assert.equal((await f.call('/admin/entries/org-alpha-dup/merge', 'POST', 9, merge('org-alpha', 'orgs'))).status, 201);
  const r = await f.call('/organizations/people-counts?uids=org-alpha-dup,org-alpha');
  assert.deepEqual(Object.keys(r.body.counts), ['org-alpha'], 'the old uid is not a visible organisation');
  assert.equal(r.body.counts['org-alpha'].people, 2);
  assert.doesNotMatch(JSON.stringify(r.body), /Ada|person-|PLANTED/);
});

/** Every page of the member directory for `kind`, `limit` at a time: the uids in order and the total each page reported. */
const walk = async (f: ReturnType<typeof fixture>, kind: string, limit: number) => {
  const uids: string[] = [];
  const totals = new Set<number>();
  const pages: string[][] = [];
  let cursor: string | null = null;
  do {
    const r = await f.call(`/entries?kind=${kind}&limit=${limit}${cursor ? '&cursor=' + encodeURIComponent(cursor) : ''}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const page = r.body.entries.map((e: any) => e.uid);
    pages.push(page);
    uids.push(...page);
    totals.add(r.body.total);
    cursor = r.body.next_cursor;
  } while (cursor);
  return { uids, pages, total: [...totals] };
};

test('merged-person counts reconcile with the paged directory: each page counts what its pages list, and no merged-away entry is listed or counted', async () => {
  const f = fixture();
  publish(f, 'org-delta');
  f.db.exec(`INSERT INTO network_directory_affiliations(uid,person_uid,organization_uid,source_record_uid,title,is_current,observed_at) VALUES
    ('aff-4','person-ada-dup','org-delta','rec-6','Partner',1,'2026-11-19T12:00:00.000Z'),
    ('aff-5','person-ada','org-delta','rec-5','Partner',0,'2026-11-19T12:00:00.000Z')`);
  const check = async (why: string, people: number, orgs: number) => {
    for (const limit of [1, 2, 50]) {
      const o = await walk(f, 'organization', limit);
      const p = await walk(f, 'person', limit);
      assert.deepEqual(o.total, [orgs], `${why}: every organization page (limit ${limit}) reports the same total`);
      assert.deepEqual(p.total, [people], `${why}: every person page (limit ${limit}) reports the same total`);
      assert.equal(new Set(o.uids).size, orgs, `${why}: the organization pages (limit ${limit}) list each of the ${orgs} once`);
      assert.equal(new Set(p.uids).size, people, `${why}: the person pages (limit ${limit}) list each of the ${people} once`);
      const listedPeople = new Set(p.uids);
      for (const page of o.pages) {
        // The directory asks for the counts of the organizations on the page it shows (usePeopleCounts).
        const c = await counts(f, page.join(','));
        assert.deepEqual(Object.keys(c).sort(), [...page].sort(), `${why}: the counts answer exactly the organizations on the page`);
        for (const uid of page) {
          const at = await listed(f, uid);
          assert.equal(c[uid].people, at.length, `${why}: ${uid} counts the ${at.length} people its page lists (${at.join(', ')})`);
          assert.equal(c[uid].current + c[uid].former + c[uid].unknown, c[uid].people, `${why}: ${uid}'s statuses add up`);
          for (const person of at) assert.ok(listedPeople.has(person), `${why}: ${person}, counted at ${uid}, is on the person pages`);
        }
      }
    }
  };
  await check('before any merge', 2, 3);
  assert.equal((await f.call('/admin/entries/person-ada-dup/merge', 'POST', 9, merge('person-ada', 'people'))).status, 201);
  await check('after the person merge', 1, 3);
  // Delta held Ada twice (former as person-ada, current as person-ada-dup): one person, current.
  assert.deepEqual((await counts(f, 'org-delta'))['org-delta'], { people: 1, current: 1, former: 0, unknown: 0 });
  publish(f, 'org-alpha-dup');
  await check('with the duplicate organization published', 1, 4);
  assert.equal((await f.call('/admin/entries/org-alpha-dup/merge', 'POST', 9, merge('org-alpha', 'orgs'))).status, 201);
  await check('after the organization merge too', 1, 3);
  assert.deepEqual((await counts(f, 'org-alpha,org-gamma,org-delta')), {
    'org-alpha': { people: 1, current: 0, former: 0, unknown: 1 },
    'org-gamma': { people: 1, current: 0, former: 0, unknown: 1 },
    'org-delta': { people: 1, current: 1, former: 0, unknown: 0 },
  });
});
