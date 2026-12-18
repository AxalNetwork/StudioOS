/**
 * #10452 (D10452) — the browser funnel is never tied to an account. Three guards, each checked against main's real
 * schema and source and against a scratch case that must trip it:
 *
 *   (a) `funnel_events` has no column named like a user, account, email, IP or phone key — on the fully migrated
 *       schema and on the lazy DDL in `services/funnelEventsSchema.ts`;
 *   (b) no SQL in `cloudflare-worker/src` names `funnel_events` together with `users` or another account table, or
 *       a JOIN, and none compares `anon_id` / `session_id` to an account column;
 *   (c) only the allow-listed files name `funnel_events` at all.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/funnel_no_identity_join_10452.test.ts
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { resolve, dirname, relative, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

after(() => removeMigratedDatabases());

const here = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(here, '../src');

/** The only files under `cloudflare-worker/src` that may name the table (D10452). */
export const FUNNEL_TABLE_ALLOW = [
  'index.ts', // the nightly 180-day purge
  'services/funnelEventsSchema.ts', // the lazy DDL
  'routes/track.ts', // the consented write
  'services/pricingSelectionCohort.ts', // the selection read
];

/** Column-name parts that would make a row identify a person or an account. */
const IDENTITY_PARTS = new Set(['user', 'users', 'userid', 'uid', 'account', 'accounts', 'member', 'members', 'email', 'mail', 'ip', 'ipaddress', 'phone', 'msisdn', 'customer', 'founder', 'investor', 'partner', 'login']);
/** Tables that hold accounts or people. */
const ACCOUNT_TABLES = /\b(users|accounts?|members?|user_\w+|account_\w+|founders|investors|partners|advisors|legal_acceptances|activity_logs|sessions|financial_events)\b/;

export function identityColumns(cols: string[]): string[] {
  return cols.filter((c) => c.toLowerCase().split(/[^a-z0-9]+/).some((p) => IDENTITY_PARTS.has(p)));
}

/** Every string or template literal in a source file. Crude but sufficient: SQL here is always a literal. */
function literals(src: string): string[] {
  const out: string[] = [];
  const re = /`(?:\\[\s\S]|[^`\\])*`|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"/g;
  for (const m of src.matchAll(re)) out.push(m[0]);
  return out;
}

/** (b) — the literals in one file that tie the funnel to an account. */
export function identityJoins(src: string): string[] {
  const found: string[] = [];
  const all = literals(src);
  for (const lit of all) {
    if (/\bfunnel_events\b/.test(lit) && (/\bJOIN\b/i.test(lit) || ACCOUNT_TABLES.test(lit))) found.push(lit.slice(0, 120));
    // `session_id` is a column of many tables (interviews, channels); it is the funnel's only in SQL that names the
    // funnel or its anon_id.
    if (!/\b(funnel_events|anon_id)\b/.test(lit)) continue;
    if (/\b(anon_id|session_id)\s*(=|IN\b|IS\b)\s*[\w.]*\b(user_id|account_id|id|email|uid)\b/i.test(lit)
      || /\b(user_id|account_id|email|uid)\s*(=|IN\b|IS\b)\s*[\w.]*\b(anon_id|session_id)\b/i.test(lit)) found.push(lit.slice(0, 120));
  }
  return found;
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : /\.(ts|js|mjs)$/.test(n) ? [p] : [];
  });
}
const SOURCES = walk(SRC).filter((p) => !p.endsWith('.generated.ts') && !p.endsWith('_registry.ts'))
  .map((p) => ({ path: relative(SRC, p).split('\\').join('/'), text: readFileSync(p, 'utf8') }));

const columnsOf = (db: DatabaseSync) => (db.prepare('PRAGMA table_info(funnel_events)').all() as any[]).map((c) => String(c.name));

test('(a) funnel_events carries no identity column, on the migrated schema and in the lazy DDL', () => {
  const migrated = columnsOf(migratedDatabase());
  assert.ok(migrated.includes('anon_id') && migrated.includes('created_at'), 'not the funnel table');
  assert.deepEqual(identityColumns(migrated), []);
  const ddl = readFileSync(resolve(SRC, 'services/funnelEventsSchema.ts'), 'utf8').match(/CREATE TABLE IF NOT EXISTS funnel_events \([^"]+\)/)?.[0];
  assert.ok(ddl, 'the lazy DDL was not found');
  const lazy = new DatabaseSync(':memory:');
  lazy.exec(ddl);
  assert.deepEqual(columnsOf(lazy).sort(), migrated.slice().sort(), 'the lazy DDL and the migrations disagree');
  assert.deepEqual(identityColumns(columnsOf(lazy)), []);
});

test('(a) trips on a scratch schema that adds an account key', () => {
  const scratch = migratedDatabase();
  for (const col of ['user_id', 'email', 'ip_address', 'account_id', 'phone']) scratch.exec(`ALTER TABLE funnel_events ADD COLUMN ${col} TEXT`);
  assert.deepEqual(identityColumns(columnsOf(scratch)).sort(), ['account_id', 'email', 'ip_address', 'phone', 'user_id']);
  assert.deepEqual(identityColumns(['anon_id', 'session_id', 'referrer', 'invite_type', 'utm_campaign', 'props']), []);
});

test('(b) no SQL in the Worker ties funnel_events or anon_id to an account', () => {
  const offenders = SOURCES.flatMap((f) => identityJoins(f.text).map((l) => `${f.path}: ${l}`));
  assert.deepEqual(offenders, []);
});

test('(b) trips on a JOIN, an account table beside the funnel, or an anon_id compared to an account column', () => {
  assert.equal(identityJoins('const q = `SELECT f.* FROM funnel_events f JOIN users u ON u.id = f.ref`;').length, 1);
  assert.equal(identityJoins("db.prepare('SELECT * FROM funnel_events WHERE anon_id IN (SELECT uid FROM users)')").length, 1);
  assert.equal(identityJoins('`SELECT 1 FROM funnel_events f, x WHERE f.session_id = x.user_id`').length, 2, 'beside an account column');
  assert.deepEqual(identityJoins('`SELECT g.* FROM segments g JOIN interview_sessions s ON s.id = g.session_id`'), [], "another table's session_id");
  assert.equal(identityJoins('`SELECT * FROM funnel_events, activity_logs`').length, 1);
  assert.equal(identityJoins('`SELECT 1 FROM x WHERE x.anon_id = u.user_id`').length, 1);
  assert.equal(identityJoins('`SELECT 1 FROM x WHERE u.email = f.anon_id`').length, 1);
  assert.deepEqual(identityJoins('`SELECT event, anon_id FROM funnel_events WHERE event IN (?, ?)`'), []);
});

test('(c) only the allow-listed files name funnel_events', () => {
  const naming = SOURCES.filter((f) => /\bfunnel_events\b/.test(f.text)).map((f) => f.path).sort();
  assert.deepEqual(naming.filter((p) => !FUNNEL_TABLE_ALLOW.includes(p)), [], 'a file outside the allow-list reads the funnel');
  for (const p of FUNNEL_TABLE_ALLOW) assert.ok(naming.includes(p), `${p} is allow-listed but no longer names the table: shorten the list`);
});

test('(c) trips on a file outside the allow-list', () => {
  const extra = [...SOURCES, { path: 'services/somethingElse.ts', text: 'env.DB.prepare(`SELECT COUNT(*) FROM funnel_events`)' }];
  const naming = extra.filter((f) => /\bfunnel_events\b/.test(f.text)).map((f) => f.path);
  assert.deepEqual(naming.filter((p) => !FUNNEL_TABLE_ALLOW.includes(p)), ['services/somethingElse.ts']);
});
