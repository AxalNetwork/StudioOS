/**
 * D9406 (#9406, child of #5026) — HQ's CSV exports of package offer decisions and package versions.
 *
 *   · decisions: one row per decision event on the licence's offers, oldest first; header-only with
 *     X-Export-Rows: 0 for a licence with no offers; 404 not_found for an unknown licence;
 *   · versions: one row per version and program, with who published and retired it from the audit rows;
 *   · every value CSV-escaped, including a leading = + - @ (formula injection);
 *   · money as integer cents with its currency, a missing fee empty and never 0, nothing summed;
 *   · a plain admin is refused; each export writes one audit row with its row count and nothing else.
 *
 * Real SQLite with the production schema and every migration. Names, ids and reasons are made up.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/package_exports_9406.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';

import offersRoute from '../src/routes/admin_package_offers.ts';
import packagesRoute from '../src/routes/admin_licence_packages.ts';
import { OFFER_DECISIONS_HEADER, PACKAGE_VERSIONS_HEADER } from '../src/services/packageExports.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { withThrownResponses } from '../src/util/thrownResponse.ts';
import { loadSchema } from './_schema_once.mjs';

const JWT_SECRET = 'unit-test-jwt-secret-9406-0123456789-abcdef'; // synthetic test fixture
const SUPER = 1, PLAIN_ADMIN = 2;
const LIC = 'lic_north', EMPTY = 'lic_empty';

const BUILT_DDL = (() => {
  const db = new DatabaseSync(':memory:', { enableDoubleQuotedStringLiterals: true });
  loadSchema(db);
  return (db.prepare(`SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'
    ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 ELSE 2 END`).all() as any[]).map((r) => r.sql as string);
})();

function fixture() {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  for (const s of BUILT_DDL) { try { db.exec(s); } catch { /* a view or trigger naming an object replayed later */ } }
  const u = db.prepare('INSERT INTO users (id, role, name, email, is_active) VALUES (?, ?, ?, ?, 1)');
  u.run(SUPER, 'admin', 'Sue Super', 'sue@example.test');
  u.run(PLAIN_ADMIN, 'admin', 'Pat Plain', 'pat@example.test');
  db.prepare('INSERT INTO super_admins (user_id) VALUES (?)').run(SUPER);
  for (const id of [SUPER, PLAIN_ADMIN]) {
    db.prepare("INSERT INTO user_sessions (user_id, jti, factor, assurance_level, created_at) VALUES (?, ?, 'totp', 'totp', datetime('now'))").run(id, `totp-${id}`);
  }
  const lic = db.prepare('INSERT INTO territory_licences (id, uid, licence_ref, legal_entity_name, brand_name, status) VALUES (?, ?, ?, ?, ?, ?)');
  lic.run(1, LIC, 'AXL-001', 'Studio North SAS', 'Studio North', 'active');
  lic.run(2, EMPTY, 'AXL-002', 'Studio East SAS', 'Studio East', 'active');

  // The catalogue: core v1 (retired by v2's publish), core v2 (active), each with programs; v3 a draft with none.
  const pkg = db.prepare(`INSERT INTO program_packages (uid, package_key, version, name, status, currency, base_annual_fee_cents,
    effective_from, effective_to, created_at, created_by) VALUES (?, 'core', ?, 'Core', ?, 'EUR', ?, ?, ?, ?, ?)`);
  // Inserted as drafts: the migration's triggers freeze an active or retired version's programs.
  pkg.run('pk1', 1, 'draft', 1_200_000, '2026-01-01', '2026-06-30', '2025-12-01 10:00:00', 'user:1');
  pkg.run('pk2', 2, 'draft', 1_500_000, '2026-07-01', null, '2026-06-01 10:00:00', 'user:1');
  pkg.run('pk3', 3, 'draft', 1_600_000, '2027-01-01', null, '2026-11-01 10:00:00', 'user:1');
  const item = db.prepare('INSERT INTO program_package_items (package_uid, program_key, included_by_default, position) VALUES (?, ?, ?, ?)');
  item.run('pk1', 'perks', 1, 1);
  item.run('pk2', 'perks', 1, 1);
  item.run('pk2', 'learning', 0, 2);
  db.prepare("UPDATE program_packages SET status = 'retired' WHERE uid = 'pk1'").run();
  db.prepare("UPDATE program_packages SET status = 'active' WHERE uid = 'pk2'").run();
  db.prepare(`INSERT INTO activity_logs (user_id, action, details, created_at) VALUES (?, 'licence_package_published', ?, ?)`)
    .run(SUPER, JSON.stringify({ package_key: 'core', version: 1, retired_version: null, reason: 'First catalogue.' }), '2025-12-15 09:00:00');
  db.prepare(`INSERT INTO activity_logs (user_id, action, details, created_at) VALUES (?, 'licence_package_published', ?, ?)`)
    .run(SUPER, JSON.stringify({ package_key: 'core', version: 2, retired_version: 1, reason: '=HYPERLINK("http://x","price review")' }), '2026-06-20 09:00:00');
  // Another key's audit row is never read into this one.
  db.prepare(`INSERT INTO activity_logs (user_id, action, details, created_at) VALUES (?, 'licence_package_retired', ?, ?)`)
    .run(PLAIN_ADMIN, JSON.stringify({ package_key: 'growth', version: 2, reason: 'Other key.' }), '2026-06-21 09:00:00');

  // Two offers on the North licence, one on a key nobody accepted; their events in order.
  const offer = db.prepare(`INSERT INTO licence_package_offers (uid, licence_uid, package_uid, package_key, package_version, package_name,
    pricing_recommendation_uid, country_pricing_snapshot_uid, currency, recommended_annual_fee_cents, accepted_annual_fee_cents, state,
    override_reason, starts_on, ends_on, composition_json, recommendation_json, created_at, created_by, create_key, create_hash,
    decided_at, decided_by, revision, acceptance_json)
    VALUES (?, ?, 'pk2', 'core', 2, 'Core', 'rec1', 'snap1', 'EUR', ?, ?, ?, ?, '2026-07-01', '2027-06-30', '{}', '{}', ?, ?, ?, 'h', ?, ?, ?, ?)`);
  offer.run('off_a', LIC, 1_500_000, 1_350_000, 'accepted', 'Negotiated at the October review.', '2026-07-02 10:00:00', SUPER, 'k1', '2026-07-05 10:00:00', SUPER, 2, '{}');
  offer.run('off_b', LIC, 1_500_000, null, 'declined', null, '2026-08-01 10:00:00', SUPER, 'k2', '2026-08-03 10:00:00', SUPER, 2, null);
  const ev = db.prepare('INSERT INTO licence_package_events (uid, offer_uid, licence_uid, action, actor_user_id, reason, detail_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  ev.run('e1', 'off_a', LIC, 'created', SUPER, 'Drafted, after the call', JSON.stringify({ package_uid: 'pk2' }), '2026-07-02 10:00:00');
  ev.run('e2', 'off_a', LIC, 'offered', SUPER, 'Sent to the studio', JSON.stringify({ from_state: 'draft', revision: 1 }), '2026-07-03 10:00:00');
  ev.run('e3', 'off_a', LIC, 'accepted', SUPER, '+1 from the board, "final"\nsigned', JSON.stringify({ outcome: 'accepted', currency: 'EUR', accepted_annual_fee_cents: 1_350_000, revision: 2 }), '2026-07-05 10:00:00');
  ev.run('e4', 'off_b', LIC, 'created', SUPER, '@studio asked for a second option', JSON.stringify({}), '2026-08-01 10:00:00');
  ev.run('e5', 'off_b', LIC, 'declined', SUPER, '-not this year', JSON.stringify({ from_state: 'offered', revision: 2 }), '2026-08-03 10:00:00');
  return db;
}

const app = new Hono<any>();
app.route('/api/admin/licences', offersRoute);
app.route('/api/admin/licence-packages', packagesRoute);
const envOf = (db: DatabaseSync) => ({ JWT_SECRET, ENVIRONMENT: 'development', DB: d1Over(db) } as any);

async function call(db: DatabaseSync, who: number, path: string) {
  const token = await new SignJWT({ user_id: who, role: 'admin', jti: `totp-${who}` }).setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const saved = [console.warn, console.error]; console.warn = () => {}; console.error = () => {};
  try {
    const res = await withThrownResponses(() => app.request(path, { headers: { Authorization: `Bearer ${token}` } }, envOf(db)));
    const text = await res.text();
    let json: any = null; try { json = JSON.parse(text); } catch { /* CSV */ }
    return { status: res.status, headers: res.headers, text, json };
  } finally { [console.warn, console.error] = saved; }
}

/** RFC 4180, as a spreadsheet reads it: quoted fields may hold commas, quotes ("") and newlines. */
function parse(csv: string): string[][] {
  const rows: string[][] = []; let row: string[] = []; let cell = ''; let quoted = false;
  for (let i = 0; i < csv.length; i++) {
    const ch = csv[i];
    if (quoted) {
      if (ch === '"' && csv[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') quoted = false; else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\r' && csv[i + 1] === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; i++; }
    else cell += ch;
  }
  row.push(cell); rows.push(row);
  return rows;
}
const auditRows = (db: DatabaseSync, action: string) =>
  (db.prepare('SELECT filters_json FROM admin_audit_log WHERE action = ?').all(action) as any[]).map((r) => JSON.parse(r.filters_json));
const counts = (db: DatabaseSync) => Object.fromEntries(['licence_package_offers', 'licence_package_events', 'program_packages', 'program_package_items', 'territory_licences']
  .map((t) => [t, Number((db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as any).n)]));

const D = `/api/admin/licences/${LIC}/package-offers/export.csv`;
const V = '/api/admin/licence-packages/core/versions/export.csv';

test('decisions: one row per event, oldest first, with the states each moved between and the fee it carried', async () => {
  const db = fixture();
  const before = counts(db);
  const r = await call(db, SUPER, D);
  assert.equal(r.status, 200, r.text);
  assert.match(r.headers.get('Content-Type') || '', /text\/csv/);
  assert.equal(r.headers.get('Cache-Control'), 'private, no-store');
  assert.match(r.headers.get('Content-Disposition') || '', /package-decisions-AXL-001-\d{4}-\d{2}-\d{2}\.csv/);
  const [head, ...rows] = parse(r.text);
  assert.deepEqual(head, [...OFFER_DECISIONS_HEADER]);
  assert.equal(r.headers.get('X-Export-Rows'), '5');
  const c = (n: string) => head.indexOf(n);
  const pick = (row: string[], ...names: string[]) => names.map((n) => row[c(n)]);
  assert.deepEqual(rows.map((x) => pick(x, 'offer_uid', 'action', 'from_state', 'to_state', 'revision')), [
    ['off_a', 'created', '', 'draft', '0'],
    ['off_a', 'offered', 'draft', 'offered', '1'],
    ['off_a', 'accepted', 'offered', 'accepted', '2'],
    ['off_b', 'created', '', 'draft', '0'],
    ['off_b', 'declined', 'offered', 'declined', '2'],
  ]);
  // Integer cents with the currency, the accepted fee only on the acceptance; never summed.
  assert.deepEqual(rows.map((x) => pick(x, 'fee_kind', 'annual_fee_cents', 'currency')), [
    ['recommended', '1500000', 'EUR'], ['recommended', '1500000', 'EUR'], ['accepted', '1350000', 'EUR'],
    ['recommended', '1500000', 'EUR'], ['recommended', '1500000', 'EUR'],
  ]);
  assert.deepEqual(rows.map((x) => x[c('actor_user_id')]), ['1', '1', '1', '1', '1']);
  assert.deepEqual(counts(db), before, 'the export writes no business row');
});

test('every value is escaped: commas, quotes, newlines, and a leading = + - @ never runs as a formula', async () => {
  // Mutation checked: `toSafeCsv` swapped for `toCsv` → the leading +, @ and - reach a spreadsheet as formulas.
  const db = fixture();
  const d = parse((await call(db, SUPER, D)).text);
  const reasons = d.slice(1).map((x) => x[d[0].indexOf('reason')]);
  assert.deepEqual(reasons, ['Drafted, after the call', 'Sent to the studio', `'+1 from the board, "final"\nsigned`, `'@studio asked for a second option`, `'-not this year`]);
  const v = parse((await call(db, SUPER, V)).text);
  const why = v.slice(1).map((x) => x[v[0].indexOf('publish_reason')]);
  assert.ok(why.includes(`'=HYPERLINK("http://x","price review")`), 'an audit reason typed as a formula is defused');
  assert.ok(why.includes('First catalogue.'));
});

test('a licence with no offers exports a header-only CSV; an unknown licence is 404 not_found', async () => {
  // Mutation checked: the byUid check removed → an unknown licence answers 200 with a header.
  const db = fixture();
  const r = await call(db, SUPER, `/api/admin/licences/${EMPTY}/package-offers/export.csv`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('X-Export-Rows'), '0');
  assert.deepEqual(parse(r.text), [[...OFFER_DECISIONS_HEADER]]);
  const nope = await call(db, SUPER, '/api/admin/licences/lic_nope/package-offers/export.csv');
  assert.equal(nope.status, 404);
  assert.equal(nope.json?.error, 'not_found');
  assert.equal(auditRows(db, 'licence_package_offers.exported').length, 1, 'only the export that answered is audited');
});

test('versions: one row per version and program; who published and retired it, from the audit rows; a draft has none', async () => {
  // Mutation checked: a publish's `retired_version` ignored → v1's retired_by and retired_at are empty.
  const db = fixture();
  const r = await call(db, SUPER, V);
  assert.equal(r.status, 200, r.text);
  assert.match(r.headers.get('Content-Disposition') || '', /package-versions-core-\d{4}-\d{2}-\d{2}\.csv/);
  const [head, ...rows] = parse(r.text);
  assert.deepEqual(head, [...PACKAGE_VERSIONS_HEADER]);
  assert.equal(r.headers.get('X-Export-Rows'), String(rows.length));
  const c = (n: string) => head.indexOf(n);
  const pick = (row: string[], ...names: string[]) => names.map((n) => row[c(n)]);
  assert.deepEqual(rows.map((x) => pick(x, 'version', 'status', 'program_key', 'included_by_default', 'base_annual_fee_cents', 'currency')), [
    ['1', 'retired', 'perks', 'yes', '1200000', 'EUR'],
    ['2', 'active', 'perks', 'yes', '1500000', 'EUR'],
    ['2', 'active', 'learning', 'no', '1500000', 'EUR'],
    ['3', 'draft', '', '', '1600000', 'EUR'],
  ]);
  assert.deepEqual(pick(rows[0], 'published_by', 'published_at', 'retired_by', 'retired_at'), ['1', '2025-12-15 09:00:00', '1', '2026-06-20 09:00:00'],
    'publishing v2 retired v1, by the same person, at the same time');
  assert.deepEqual(pick(rows[3], 'published_by', 'published_at', 'retired_by', 'retire_reason'), ['', '', '', ''], 'nobody published the draft: empty, never a guess');
  assert.equal(rows.some((x) => x[c('retire_reason')] === 'Other key.'), false, 'another key’s audit row is never read');
  assert.equal(rows[3][c('effective_to')], '', 'an open-ended version has no end date');
  const nope = await call(db, SUPER, '/api/admin/licence-packages/nokey/versions/export.csv');
  assert.equal(nope.status, 404);
  assert.equal(nope.json?.error, 'not_found');
});

test('a plain admin is refused both exports, and nothing is audited for them', async () => {
  // Mutation checked: requireSuperAdmin swapped for requireAdmin on the decisions export → a plain admin gets the CSV.
  const db = fixture();
  for (const path of [D, V]) {
    const r = await call(db, PLAIN_ADMIN, path);
    assert.equal(r.status, 403, `${path}: ${r.status}`);
    assert.doesNotMatch(r.text, /offer_uid|package_key,version/);
  }
  assert.equal(auditRows(db, 'licence_package_offers.exported').length + auditRows(db, 'licence_packages.exported').length, 0);
});

test('each export writes one audit row with its row count, and nothing else', async () => {
  // Mutation checked: the logAdminAction call removed from the versions export → no audit row.
  const db = fixture();
  const logs = () => Number((db.prepare('SELECT COUNT(*) AS n FROM activity_logs').get() as any).n);
  const before = logs();
  await call(db, SUPER, D);
  await call(db, SUPER, V);
  assert.deepEqual(auditRows(db, 'licence_package_offers.exported'), [{ licence_uid: LIC, rows: 5 }]);
  assert.deepEqual(auditRows(db, 'licence_packages.exported'), [{ package_key: 'core', rows: 4 }]);
  assert.equal(logs() - before, 2, 'one activity row per export');
});

test('export.csv is never read as an offer id or a version', async () => {
  // Hono matches in registration order, so each export route sits above its `/:offer` or `/:version` sibling.
  const db = fixture();
  assert.match((await call(db, SUPER, D)).headers.get('Content-Type') || '', /text\/csv/);
  assert.match((await call(db, SUPER, V)).headers.get('Content-Type') || '', /text\/csv/);
});

test('a fee the record does not carry is an empty cell, never 0', async () => {
  // Mutation checked: a missing accepted fee read as 0 (`?? 0`) → the cell reads "0".
  const db = fixture();
  db.prepare("UPDATE licence_package_events SET detail_json = ? WHERE uid = 'e3'").run(JSON.stringify({ outcome: 'accepted', revision: 2 }));
  const [head, ...rows] = parse((await call(db, SUPER, D)).text);
  const accepted = rows.find((x) => x[head.indexOf('action')] === 'accepted')!;
  assert.deepEqual([accepted[head.indexOf('fee_kind')], accepted[head.indexOf('annual_fee_cents')]], ['', '']);
  assert.equal(accepted[head.indexOf('currency')], 'EUR', 'the currency is still the offer’s');
});
