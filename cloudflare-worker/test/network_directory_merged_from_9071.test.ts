/** D9071 part 6 (#9071): what the entry read says about a followed merged-away reference. Synthetic organisations only. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readEntry } from '../src/services/networkDirectory.ts';
import { mergeEntries, mergeInput } from '../src/services/networkDirectoryMerge.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

test.after(removeMigratedDatabases);

function fixture() {
  const db = migratedDatabase();
  db.exec(`INSERT INTO users(id,email,name,role,is_active) VALUES (9,'super@example.test','Synthetic super admin','admin',1);
    INSERT INTO network_directory_sources(uid,name,url) VALUES ('src-a','Synthetic source A','https://example.org/a');`);
  const org = (uid: string, name: string, publication: string) => db.prepare(
    `INSERT INTO network_directory_entries(uid,kind,source_uid,source_external_id,display_name,publication_status,observed_at) VALUES (?,'organization','src-a',?,?,?,'2026-11-01T00:00:00.000Z')`,
  ).run(uid, 'ext-' + uid, name, publication);
  org('org-old', 'Old Example Partners', 'published');
  org('org-mid', 'Middle Example Partners', 'published');
  org('org-end', 'End Example Partners', 'published');
  org('org-staged', 'PLANTED staged name', 'staged');
  org('org-suppressed', 'PLANTED suppressed name', 'suppressed');
  const env = { DB: d1Over(db) } as any;
  /** A reviewed merge through the real service, dated to `day` so two merges never share a date. */
  async function merge(from: string, into: string, day: string) {
    await mergeEntries(env, 9, from, mergeInput({ into_uid: into, idempotency_key: `synthetic-${from}-${into}`, reason: 'Same firm in two sources.' }));
    const changed = db.prepare('UPDATE network_directory_merges SET created_at = ? WHERE from_uid = ?').run(day + ' 23:30:00', from);
    assert.equal(Number(changed.changes), 1, 'the merge was recorded');
  }
  return { db, env, merge };
}

test('a followed old link names the published record it was and the day of its merge', async () => {
  const f = fixture();
  await f.merge('org-old', 'org-end', '2026-11-15');
  const r = await readEntry(f.env, 'org-old');
  assert.equal(r.entry.uid, 'org-end');
  assert.equal(r.redirected_from, 'org-old', 'the redirect field is unchanged');
  assert.deepEqual(r.merged_from, { uid: 'org-old', name: 'Old Example Partners', merged_on: '2026-11-15' });
});

test('a record members could not see gives its merge day and never its name', async () => {
  const f = fixture();
  await f.merge('org-staged', 'org-end', '2026-11-16');
  await f.merge('org-suppressed', 'org-end', '2026-11-17');
  assert.deepEqual((await readEntry(f.env, 'org-staged')).merged_from, { uid: 'org-staged', name: null, merged_on: '2026-11-16' });
  assert.deepEqual((await readEntry(f.env, 'org-suppressed')).merged_from, { uid: 'org-suppressed', name: null, merged_on: '2026-11-17' });
});

test('a record the source had withdrawn was hidden from members, so its name is not served, before or after the merge', async () => {
  const f = fixture();
  f.db.exec("UPDATE network_directory_entries SET verification_status = 'withdrawn' WHERE uid = 'org-old'");
  await assert.rejects(readEntry(f.env, 'org-old'), { code: 'entry_not_found' }, 'members could not open it before the merge');
  await f.merge('org-old', 'org-end', '2026-11-15');
  assert.deepEqual((await readEntry(f.env, 'org-old')).merged_from, { uid: 'org-old', name: null, merged_on: '2026-11-15' });
  await f.merge('org-mid', 'org-end', '2026-11-16');
  f.db.exec("UPDATE network_directory_entries SET verification_status = 'withdrawn' WHERE uid = 'org-mid'");
  assert.equal((await readEntry(f.env, 'org-mid')).merged_from?.name, null, 'withdrawn after its merge');
});

test('after two merges in a row the old link lands on the end with its own merge, not the later one', async () => {
  const f = fixture();
  await f.merge('org-old', 'org-mid', '2026-11-10');
  await f.merge('org-mid', 'org-end', '2026-11-20');
  const r = await readEntry(f.env, 'org-old');
  assert.equal(r.entry.uid, 'org-end');
  assert.deepEqual(r.merged_from, { uid: 'org-old', name: 'Old Example Partners', merged_on: '2026-11-10' });
  assert.deepEqual((await readEntry(f.env, 'org-mid')).merged_from, { uid: 'org-mid', name: 'Middle Example Partners', merged_on: '2026-11-20' });
});

test('a direct read has no merged record, even on an entry others were merged into', async () => {
  const f = fixture();
  await f.merge('org-old', 'org-end', '2026-11-15');
  const r = await readEntry(f.env, 'org-end');
  assert.equal(r.redirected_from, null);
  assert.equal(r.merged_from, null);
});
