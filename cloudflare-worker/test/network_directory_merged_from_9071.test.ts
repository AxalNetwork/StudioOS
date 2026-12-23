/** #9071 (D9071 part 6): what the entry read says of a merged-away reference. Synthetic people and organisations only. */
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

/** Merge `from` into `into`, then date that merge, so a test can tell one merge's date from another's. */
const mergeOn = async (f: ReturnType<typeof fixture>, from: string, into: string, at: string) => {
  const r = await f.call(`/admin/entries/${from}/merge`, 'POST', 9, merge(into, from));
  assert.equal(r.status, 201, JSON.stringify(r.body));
  f.db.prepare('UPDATE network_directory_merges SET created_at = ? WHERE from_uid = ?').run(at, from);
};
const read = async (f: ReturnType<typeof fixture>, uid: string) => {
  const r = await f.call('/entries/' + uid);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};

test('a published entry merged away is named with the date of its merge', async () => {
  const f = fixture();
  await mergeOn(f, 'org-gamma', 'org-alpha', '2026-11-15 23:30:00');
  const old = await read(f, 'org-gamma');
  assert.equal(old.entry.uid, 'org-alpha');
  assert.equal(old.redirected_from, 'org-gamma');
  assert.deepEqual(old.merged_from, { uid: 'org-gamma', name: 'Gamma Example Capital', merged_on: '2026-11-15' },
    'the reference, name and date only: no reason, operator or merge reference');
});

test('an entry that was staged or suppressed gives its merge date and never its name', async () => {
  const f = fixture();
  await mergeOn(f, 'org-alpha-dup', 'org-alpha', '2026-11-16 08:00:00');
  assert.deepEqual((await read(f, 'org-alpha-dup')).merged_from, { uid: 'org-alpha-dup', name: null, merged_on: '2026-11-16' });
  f.db.exec("UPDATE network_directory_entries SET publication_status='suppressed' WHERE uid='org-gamma'");
  await mergeOn(f, 'org-gamma', 'org-alpha', '2026-11-17 08:00:00');
  assert.deepEqual((await read(f, 'org-gamma')).merged_from, { uid: 'org-gamma', name: null, merged_on: '2026-11-17' });
});

test('after two merges a reference opens the last entry with its own merge’s name and date', async () => {
  const f = fixture();
  await mergeOn(f, 'org-alpha-dup', 'org-alpha', '2026-11-16 08:00:00');
  await mergeOn(f, 'org-alpha', 'org-gamma', '2026-11-20 08:00:00');
  const first = await read(f, 'org-alpha-dup');
  assert.equal(first.entry.uid, 'org-gamma');
  assert.deepEqual(first.merged_from, { uid: 'org-alpha-dup', name: null, merged_on: '2026-11-16' });
  assert.deepEqual((await read(f, 'org-alpha')).merged_from, { uid: 'org-alpha', name: 'Alpha Example Ventures', merged_on: '2026-11-20' });
});

test('a direct read has no merged record, even for an entry others were merged into', async () => {
  const f = fixture();
  await mergeOn(f, 'org-alpha-dup', 'org-alpha', '2026-11-16 08:00:00');
  for (const uid of ['org-alpha', 'org-gamma']) {
    const direct = await read(f, uid);
    assert.equal(direct.redirected_from, null, uid);
    assert.equal(direct.merged_from, null, uid);
  }
});
