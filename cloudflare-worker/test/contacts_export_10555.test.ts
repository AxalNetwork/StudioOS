/**
 * D10555 (#10555): GET /api/contacts/book/export.csv, the member's own contacts
 * as CSV. Synthetic people on the migrated schema.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/contacts_export_10555.test.ts
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import contactImports from '../src/routes/contact_imports.ts';
import { BOOK_EXPORT_HEADER, BOOK_EXPORT_MAX, BOOK_PAGE, bookExportRows } from '../src/services/linkedinCsvImport.ts';
import { csvRows } from '../src/services/decks/dataroomFormats.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

after(removeMigratedDatabases);
const JWT_SECRET = 'synthetic-d10555-only-not-a-real-credential'.repeat(2);

function fixture() {
  const db = migratedDatabase();
  const u = db.prepare('INSERT INTO users(id, role, name, email, is_active) VALUES (?, ?, ?, ?, 1)');
  u.run(2, 'founder', 'Synthetic member 2', 'synthetic-2@example.invalid');
  u.run(3, 'partner', 'Synthetic member 3', 'synthetic-3@example.invalid');
  u.run(4, 'admin', 'Synthetic admin 4', 'synthetic-4@example.invalid');
  const nc = db.prepare("INSERT INTO network_connections(id,user_id,name,email,company,title,source,linkedin_url,connected_on,created_at) VALUES (?,?,?,?,?,?,?,?,?,'2026-10-01 09:00:00')");
  nc.run(21, 2, 'Synthetic Ada', 'ada@example.invalid', 'Acme, "Ltd"', 'CTO', 'linkedin_csv', 'https://www.linkedin.com/in/synthetic-ada', '2024-03-12');
  nc.run(22, 2, 'Synthetic Bob', null, null, null, 'manual', null, null);
  nc.run(23, 2, '=HYPERLINK("https://example.invalid")', null, 'Acme', '+1 lead', 'csv', null, null);
  nc.run(31, 3, 'Their Ada', 'theirs@example.invalid', 'Acme', null, 'linkedin_csv', null, null);
  const src = db.prepare("INSERT INTO contact_sources(owner_user_id,contact_table,contact_id,source,created_row) VALUES (?,'network_connections',?,?,1)");
  src.run(2, 21, 'linkedin_csv'); src.run(2, 21, 'csv'); src.run(2, 22, 'typed'); src.run(2, 23, 'csv'); src.run(3, 31, 'linkedin_csv');
  db.exec("INSERT INTO network_contact_notes(uid,owner_user_id,contact_id,body) VALUES ('n1',2,21,'Synthetic private note'),('n2',3,22,'Not the owner')");
  db.exec("INSERT INTO network_contact_tasks(uid,owner_user_id,contact_id,title,due_on,done_at) VALUES ('t1',2,21,'Synthetic task title','2026-11-20',NULL),('t2',2,21,'Done','2026-10-01','2026-10-02'),('t3',3,22,'Foreign','2026-01-01',NULL)");
  const env: any = { DB: d1Over(db), JWT_SECRET, ENVIRONMENT: 'development' };
  return { db, env, app: new Hono<any>().route('/api/contacts', contactImports), close: () => db.close() };
}
type F = ReturnType<typeof fixture>;

async function get(f: F, who: number | null, path: string, extra: Record<string, unknown> = {}) {
  const jwt = who && await new SignJWT({ user_id: who, ...extra }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  return f.app.request(`/api/contacts/book${path}`, { headers: jwt ? { Authorization: `Bearer ${jwt}` } : {} }, f.env);
}
const table = async (res: Response) => csvRows(await res.text());

test('the file holds the member\'s own rows: blank where nothing is recorded, 0 where a count is zero, no cell a formula', async () => {
  const f = fixture();
  try {
    const res = await get(f, 2, '/export.csv');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('Content-Type')!, /^text\/csv/);
    assert.match(res.headers.get('Content-Disposition')!, /^attachment; filename="my-contacts-\d{4}-\d\d-\d\d\.csv"$/);
    assert.equal(res.headers.get('Cache-Control'), 'private, no-store');
    assert.equal(res.headers.get('X-Export-Rows'), '3');
    assert.deepEqual(await table(res), [
      [...BOOK_EXPORT_HEADER],
      ['\'=HYPERLINK("https://example.invalid")', '', 'Acme', "'+1 lead", '', '', '2026-10-01 09:00:00', 'csv', '0', '0', ''],
      ['Synthetic Ada', 'ada@example.invalid', 'Acme, "Ltd"', 'CTO', 'https://www.linkedin.com/in/synthetic-ada', '2024-03-12', '2026-10-01 09:00:00', 'csv; linkedin_csv', '1', '1', '2026-11-20'],
      ['Synthetic Bob', '', '', '', '', '', '2026-10-01 09:00:00', 'typed', '0', '0', ''],
    ]);
  } finally { f.close(); }
});

test('no other member\'s row, note or follow-up is in the file, for an admin too, and no note text is', async () => {
  const f = fixture();
  try {
    const mine = await (await get(f, 2, '/export.csv')).text();
    assert.doesNotMatch(mine, /Their Ada|theirs@|private note|task title/);
    assert.deepEqual((await table(await get(f, 3, '/export.csv'))).slice(1).map((r) => r[0]), ['Their Ada']);
    const admin = await get(f, 4, '/export.csv?user_id=2');
    assert.equal(admin.headers.get('X-Export-Rows'), '0');
    assert.deepEqual(await table(admin), [[...BOOK_EXPORT_HEADER]], 'an admin gets their own, empty book');
  } finally { f.close(); }
});

test('signed out is 401 and a support session is refused', async () => {
  const f = fixture();
  try {
    assert.equal((await get(f, null, '/export.csv')).status, 401);
    const s = await get(f, 2, '/export.csv', { impersonated_by: 99 });
    assert.equal(s.status, 403);
    assert.equal((await s.json() as any).error, 'support_session');
  } finally { f.close(); }
});

test('the list, its total and the file name the same people in the same order, for every search and filter, across pages', async () => {
  const f = fixture();
  try {
    const nc = f.db.prepare("INSERT INTO network_connections(user_id,name,company,source) VALUES (2,?,?,'manual')");
    for (let i = 0; i < BOOK_PAGE + 5; i += 1) nc.run(`person ${i % 7}`, i % 2 ? 'Acme' : null);
    for (const query of ['', 'q=acme', 'q=PERSON', 'q=%25', 'source=csv', 'source=linkedin_csv', 'source=typed', 'follow_up=open', 'source=csv&follow_up=open&q=ada', 'q=nobody']) {
      const listed: string[] = [];
      let total = 0;
      for (let page = 1; ; page += 1) {
        const body = await (await get(f, 2, `?${query}&page=${page}`)).json() as any;
        total = body.total;
        if (!body.contacts.length) break;
        listed.push(...body.contacts.map((c: any) => `${c.name}|${c.company ?? ''}|${c.notes}|${c.open_tasks}`));
      }
      const res = await get(f, 2, `/export.csv?${query}`);
      const file = (await table(res)).slice(1).map((r) => `${r[0].replace(/^'/, '')}|${r[2]}|${r[8]}|${r[9]}`);
      assert.deepEqual(file, listed, query);
      assert.equal(file.length, total, query);
      assert.equal(res.headers.get('X-Export-Rows'), String(total), query);
    }
    const bad = await get(f, 2, '/export.csv?source=unknown');
    assert.deepEqual([bad.status, (await bad.json() as any).error], [400, 'invalid_filter']);
  } finally { f.close(); }
});

test('a book over the cap is refused, never cut short; a book of exactly the cap is whole', async () => {
  const f = fixture();
  try {
    assert.equal(BOOK_EXPORT_MAX, 20_000);
    assert.equal((await bookExportRows(f.env, 2, '', {}, 3)).length, 3);
    await assert.rejects(bookExportRows(f.env, 2, '', {}, 2), (e: any) => e.status === 413 && e.code === 'export_too_large' && /up to 2 contacts/.test(e.sentence));
  } finally { f.close(); }
});
