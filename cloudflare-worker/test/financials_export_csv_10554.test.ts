/** #10554 (D10554): the financial model's export says what it is.
 *
 * Until D10554 `GET /api/financials/:projectId/export.xlsx` answered CSV text
 * under an `.xlsx` path. The model is now served at `export.csv` as
 * `text/csv` with a `.csv` file name, and `export.xlsx` is a 308 to it for one
 * release. These tests pin the path, the Content-Type and the file name
 * together, that a typed project name or driver can never run as a formula,
 * and that the redirect carries no data and refuses whom the CSV route refuses, while the CSV route keeps its gates.
 * Real mounted router over the real SQLite schema; synthetic principals only.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import financials from '../src/routes/financials.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { tableFromBaseline } from './_baseline.mjs';

const JWT_SECRET = 'synthetic-10554-test-secret-not-a-credential';
const baseline = readFileSync(new URL('../sql/schema_baseline.sql', import.meta.url), 'utf8');
const FOUNDER = 1;
const OUTSIDER = 2;
const NAME = '=HYPERLINK("https://example.invalid"),Synthetic';

function fixture() {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  for (const name of ['users', 'projects', 'activity_logs']) db.exec(tableFromBaseline(baseline, name));
  db.exec('CREATE TABLE user_company_links (id INTEGER PRIMARY KEY, company_id INTEGER, user_id INTEGER)');
  db.exec('CREATE TABLE IF NOT EXISTS company_profiles (id INTEGER PRIMARY KEY, archived_at TEXT)');
  const user = db.prepare('INSERT INTO users (id, role, founder_id, email, name, is_active) VALUES (?, ?, ?, ?, ?, 1)');
  user.run(FOUNDER, 'founder', 100, 'fixture-1@example.invalid', 'Synthetic founder');
  user.run(OUTSIDER, 'founder', 200, 'fixture-2@example.invalid', 'Synthetic outsider');
  db.prepare('INSERT INTO projects (id, name, founder_id, company_id) VALUES (1, ?, 100, 10)').run(NAME);
  const env: any = { JWT_SECRET, ENVIRONMENT: 'development', DB: d1Over(db) };
  return { db, env };
}

const app = new Hono();
app.route('/api/financials', financials as any);
app.onError((err, c) => c.json({ detail: err.message }, (AUTH_ERROR_STATUSES[err.message] || 500) as any));

async function call(env: any, who: number | null, method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (who !== null) {
    const token = await new SignJWT({ user_id: who, role: 'founder' }).setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
    headers.Authorization = `Bearer ${token}`;
  }
  return app.request(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' }, env);
}

const drivers = { starting_cash: 12345, price_per_unit: 10, units_month_0: 5, monthly_growth_pct: 2, cac: 4, monthly_churn_pct: 3, salaries_monthly: 10, opex_monthly: 10, gross_margin_pct: 70, horizon_months: 24 };

test('export.csv answers text/csv under a .csv file name', async () => {
  const { db, env } = fixture();
  try {
    assert.equal((await call(env, FOUNDER, 'PUT', '/api/financials/1', { assumptions: drivers })).status, 200);
    const res = await call(env, FOUNDER, 'GET', '/api/financials/1/export.csv');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('Content-Type') || '', /^text\/csv\b/);
    const disposition = res.headers.get('Content-Disposition') || '';
    assert.match(disposition, /^attachment; filename="[^"]+\.csv"$/);
    assert.doesNotMatch(disposition, /xlsx/i);
    const body = await res.text();
    assert.match(body, /^Month,Units,Revenue,Gross Profit,Marketing,Fixed Cost,Net,Cash$/m);
    assert.match(body, /^starting_cash,12345$/m);
    // The sensitivity headers are the route's own text, not typed: no apostrophe.
    const header = body.split('\n').find((line) => /^Driver,.*\(runway mo\)/.test(line)) ?? '';
    assert.match(header, /^Driver(?:,[+-]\d+% \(runway mo\))+$/, 'every change column is a signed percentage');
    assert.match(header, /,-\d+% /); assert.match(header, /,\+\d+% /);
    assert.doesNotMatch(body, /'\+\d+% \(runway mo\)/);
  } finally { db.close(); }
});

test('a typed project name cannot run as a formula or split a row', async () => {
  const { db, env } = fixture();
  try {
    db.prepare('UPDATE projects SET name = ? WHERE id = 1').run(NAME);
    assert.equal((await call(env, FOUNDER, 'PUT', '/api/financials/1', { assumptions: drivers })).status, 200);
    const body = await (await call(env, FOUNDER, 'GET', '/api/financials/1/export.csv')).text();
    const first = body.split('\n')[0];
    // Quoted because the name holds a comma and quotes, so it stays one cell.
    assert.equal(first, `"# ${NAME.replace(/"/g, '""')} — Financial Model"`);
    for (const line of body.split('\n')) assert.doesNotMatch(line, /^[=+@]/, `cell starts a formula: ${line}`);
  } finally { db.close(); }
});

test('export.xlsx is a 308 to export.csv and carries no data', async () => {
  const { db, env } = fixture();
  try {
    assert.equal((await call(env, FOUNDER, 'PUT', '/api/financials/1', { assumptions: drivers })).status, 200);
    assert.equal((await call(env, null, 'GET', '/api/financials/1/export.xlsx')).status, 401);
    assert.ok([403, 404].includes((await call(env, OUTSIDER, 'GET', '/api/financials/1/export.xlsx')).status));
    const res = await call(env, FOUNDER, 'GET', '/api/financials/1/export.xlsx');
    assert.equal(res.status, 308);
    assert.equal(res.headers.get('Location'), '/api/financials/1/export.csv');
    assert.equal(res.headers.get('Content-Disposition'), null);
    assert.doesNotMatch(await res.text(), /starting_cash|Financial Model/);
  } finally { db.close(); }
});

test('export.csv keeps its gates: no session, another founder, and an unsaved model are refused', async () => {
  const { db, env } = fixture();
  try {
    assert.equal((await call(env, null, 'GET', '/api/financials/1/export.csv')).status, 401);
    assert.equal((await call(env, FOUNDER, 'GET', '/api/financials/1/export.csv')).status, 404, 'no saved model yet');
    assert.equal((await call(env, FOUNDER, 'PUT', '/api/financials/1', { assumptions: drivers })).status, 200);
    assert.ok([403, 404].includes((await call(env, OUTSIDER, 'GET', '/api/financials/1/export.csv')).status));
  } finally { db.close(); }
});
