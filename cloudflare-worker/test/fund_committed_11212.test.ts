/**
 * D11212 (#11212) — "committed" is what the LPs committed, on every fund read, and an LP with no account keeps its name.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/fund_committed_11212.test.ts
 *
 * The real routers on the complete migrated schema. Every person, fund and amount is synthetic.
 */
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import funds from '../src/routes/funds.ts';
import lpMaintenance from '../src/routes/fund_lp_maintenance.ts';
import simulator from '../src/routes/fund_simulator.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { schemaPath, SCHEMA_OPTIONS } from './_schema_once.mjs';

const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const SUPER = 9001, LP_USER = 9010;
const dir = mkdtempSync(join(tmpdir(), 'fund-committed-'));
let db: DatabaseSync;
before(() => {
  copyFileSync(schemaPath(), join(dir, 'fixture.sqlite'));
  db = new DatabaseSync(join(dir, 'fixture.sqlite'), SCHEMA_OPTIONS);
  const user = db.prepare("INSERT INTO users (id, role, name, email, email_verified, is_active, investor_tier) VALUES (?, ?, ?, ?, 1, 1, 'free')");
  user.run(SUPER, 'admin', 'Synthetic Super', 'super@example.test');
  user.run(LP_USER, 'investor', 'Lena Account', 'lena@example.test');
  db.exec(`INSERT INTO super_admins (user_id) VALUES (${SUPER});
    INSERT INTO user_sessions (user_id, jti, factor) VALUES (${SUPER}, 'totp-super', 'totp')`);
});
after(() => { db?.close(); rmSync(dir, { recursive: true, force: true }); });

const app = new Hono<any>().route('/api/funds', lpMaintenance).route('/api/funds', funds).route('/api/fund-sim', simulator);
async function send(path: string, method = 'GET', body?: unknown) {
  const jwt = await new SignJWT({ user_id: SUPER, role: 'admin', jti: 'totp-super' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h')
    .sign(new TextEncoder().encode(JWT_SECRET));
  const r: Response = await Promise.resolve(app.request(`/api${path}`, {
    method, headers: { 'content-type': 'application/json', Authorization: `Bearer ${jwt}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }, { DB: d1Over(db), JWT_SECRET, ENVIRONMENT: 'development' })).catch((e: unknown) => { if (e instanceof Response) return e; throw e; });
  const json = (await r.json().catch(() => ({}))) as any;
  assert.ok(r.status < 300, `${method} ${path}: ${r.status} ${JSON.stringify(json)}`);
  return json;
}
/** A fund with a $50,000,000 target, created and given its LPs through the routes the fund pages use. */
async function fundWith(name: string, lps: Array<Record<string, unknown>>) {
  await send('/funds', 'POST', { name, fund_size_cents: 5_000_000_000 });
  const id = Number((db.prepare('SELECT id FROM vc_funds WHERE name = ?').get(name) as any).id);
  for (const lp of lps) await send(`/funds/${id}/lps`, 'POST', lp);
  return id;
}
/** Every read of the fund's committed total, in cents. */
async function committed(id: number) {
  const reserves = await send(`/fund-sim/funds/${id}/reserves`);
  return {
    analytics: (await send(`/funds/${id}/analytics`)).fund.committed_cents,
    family: (await send('/funds/analytics')).items.find((f: any) => f.id === id).committed_cents,
    calls: (await send(`/funds/${id}/capital-calls`)).summary.committed_cents,
    reserves: reserves.fund.total_commitment * 100,
    summary: reserves.summary.total_commitment * 100,
    simulated: (await send(`/fund-sim/funds/${id}/reserves/simulate`, 'POST', {})).summary.total_commitment * 100,
  };
}
const all = (cents: number) => ({ analytics: cents, family: cents, calls: cents, reserves: cents, summary: cents, simulated: cents });

test('two LPs of $1,000,000 read as $2,000,000 committed everywhere, and a changed commitment changes it', async () => {
  const id = await fundWith('Committed Fund', [
    { name: 'LP One', email: 'one@example.test', commitment_amount: 1_000_000 }, { name: 'LP Two', email: 'two@example.test', commitment_amount: 1_000_000 }]);
  assert.deepEqual(await committed(id), all(200_000_000));
  assert.equal((await send(`/funds/${id}/analytics`)).fund.fund_size_cents, 5_000_000_000, 'the target is its own field');

  const lp = db.prepare("SELECT id FROM limited_partners WHERE fund_id = ? AND name = 'LP Two'").get(id) as any;
  await send(`/funds/${id}/lps/${lp.id}`, 'PATCH', { commitment_amount: 1_500_000 });
  assert.deepEqual(await committed(id), all(250_000_000));

  // An LP who left is not committed, and the legacy column is not read.
  db.prepare("UPDATE limited_partners SET status = 'redeemed' WHERE id = ?").run(lp.id);
  db.prepare('UPDATE vc_funds SET total_commitment = 7 WHERE id = ?').run(id);
  assert.deepEqual(await committed(id), all(100_000_000));
});

test('an LP with no account shows its recorded name on the distributions list and in the waterfall', async () => {
  const id = await fundWith('Named Fund', [{ name: 'Acme Family Office', email: 'acme@example.test', commitment_amount: 100 }]);
  db.prepare("INSERT INTO limited_partners (fund_id, user_id, name, email, commitment_amount, status) VALUES (?, ?, 'Old Register Name', 'old@example.test', 100, 'active')").run(id, LP_USER);
  db.prepare("INSERT INTO fund_distributions (fund_id, lp_id, amount_cents, distribution_type, status) SELECT fund_id, id, 500, 'profit_share', 'pending' FROM limited_partners WHERE fund_id = ?").run(id);
  const listed = (await send(`/funds/distributions?fund_id=${id}`)).items.map((d: any) => [d.lp_name, d.lp_email]).sort();
  assert.deepEqual(listed, [['Acme Family Office', 'acme@example.test'], ['Lena Account', 'lena@example.test']]);
  const rows = (await send(`/fund-sim/funds/${id}/waterfall/simulate`, 'POST', { exit_value: 5000 })).lp_rows;
  assert.deepEqual(rows.map((r: any) => r.name), ['Acme Family Office', 'Lena Account']);
});
