/**
 * #10460 (D10460) — a follow-on offer is stored in its round's currency, at
 * that currency's own minor unit.
 *
 * WHAT IS PINNED (routes/contacts.ts and routes/portfolio_pro_rata.ts):
 *   - on a EUR round, an offer added by hand, a holder imported from the cap
 *     table, and an edit all store and return EUR (main stored the USD default);
 *   - on a JPY round (zero decimals), the offer and the amount taken are not
 *     multiplied by 100;
 *   - a row whose currency differs from its round's is listed by the admin-only
 *     read (ids and two codes) and is not changed by any read; the founder gets
 *     403 there;
 *   - the investor's read does not format a mismatched row.
 * Synthetic venture and holders only.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/pro_rata_offer_currency_10460.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';

import proRata, { OFFER_CURRENCY_MISMATCH } from '../src/routes/portfolio_pro_rata.ts';
import contacts from '../src/routes/contacts.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { loadSchema } from './_schema_once.mjs';

const JWT_SECRET = 'unit-test-jwt-secret-10460-pro-rata-currency-0123456789';
const ADMIN = 1, HOLDER = 2, OTHER = 3, OUTSIDER = 4;

function fixture() {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  loadSchema(db);
  const u = db.prepare(`INSERT INTO users (id, role, founder_id, name, email, is_active, investor_tier, investor_subscription_status)
    VALUES (?, ?, ?, ?, ?, 1, ?, 'active')`);
  u.run(ADMIN, 'admin', null, 'Ada', 'ada@axal.example', 'free');
  u.run(HOLDER, 'investor', null, 'Hal', 'Hal@Angel.example', 'professional');
  u.run(OTHER, 'investor', null, 'Oli', 'oli@angel.example', 'professional');
  u.run(OUTSIDER, 'investor', null, 'Ola', 'ola@angel.example', 'professional');
  db.exec(`
    INSERT INTO projects (id, uid, name, founder_id) VALUES (7, 'p7', 'Venture Seven', 70), (8, 'p8', 'Venture Eight', 80), (9, 'p9', 'Venture Nine', 90);
    INSERT INTO deals (id, project_id, status) VALUES (70, 7, 'active'), (71, 7, 'funded'), (80, 8, 'funded'), (90, 9, 'funded');
    INSERT INTO investor_dealroom_members (investor_user_id, deal_id) VALUES (${HOLDER}, 71), (${HOLDER}, 80), (${HOLDER}, 90), (${OTHER}, 71);
    INSERT INTO commitments (id, deal_id, investor_user_id, amount, status) VALUES
      (1, 71, ${HOLDER}, 1000, 'confirmed'), (2, 80, ${HOLDER}, 1000, 'confirmed'), (3, 90, ${HOLDER}, 1000, 'confirmed'), (4, 71, ${OTHER}, 1000, 'confirmed');
    INSERT INTO raise_rounds (id, uid, project_id, name, target_amount, close_date, status) VALUES
      (1, 'r7', 7, 'Series A', 5000000, '2026-12-15', 'active'),
      (2, 'r8', 8, 'Seed extension', 1000000, NULL, 'active'),
      (3, 'r9', 9, 'Seed', 800000, '2025-06-30', 'closed');
    INSERT INTO raise_pro_rata (uid, project_id, round_id, holder_name, holder_email, prior_stake_pct, state, offer_cents, respond_by) VALUES
      ('h7', 7, 1, 'Hal', 'hal@angel.example', 6.2, 'offered', 31000000, '2026-11-30'),
      ('o7', 7, 1, 'Oli', 'oli@angel.example', 9.9, 'offered', 99900000, '2026-11-20'),
      ('h8', 8, 2, 'Hal', 'hal@angel.example', 4.0, 'offered', NULL, NULL);
  `);
  return db;
}

const app = new Hono<any>();
app.route('/api/portfolio-pro-rata', proRata);

async function call(db: DatabaseSync, userId: number, path: string) {
  const role = (db.prepare('SELECT role FROM users WHERE id = ?').get(userId) as any)?.role ?? 'founder';
  const token = await new SignJWT({ user_id: userId, role }).setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  let res: Response;
  try {
    res = await app.fetch(new Request(`http://t/api/portfolio-pro-rata${path}`, { headers: { Authorization: `Bearer ${token}` } }),
      { JWT_SECRET, ENVIRONMENT: 'development', DB: d1Over(db) } as any);
  } catch (e) { if (e instanceof Response) res = e; else throw e; }
  const text = await res.text();
  let body: any = null; try { body = JSON.parse(text); } catch { body = text; }
  return { status: res.status, body };
}

// ── The founder records the offer on the round manager (routes/contacts.ts) ──
const FOUNDER = 5;
async function founderCall(db: DatabaseSync, method: string, path: string, body?: unknown) {
  const tok = await new SignJWT({ user_id: FOUNDER, role: 'founder' }).setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const res = await contacts.request(path, {
    method, headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }, { JWT_SECRET, ENVIRONMENT: 'development', DB: d1Over(db) });
  return { status: res.status, body: (await res.json().catch(() => null)) as any };
}

/** The venture-8 round (FOUNDER's) in `code`, and the founder on it. */
function world(code: string) {
  const db = fixture();
  db.prepare(`INSERT INTO users (id, role, founder_id, name, email, is_active) VALUES (?, 'founder', 80, 'Fay', 'fay@co.example', 1)`).run(FOUNDER);
  db.prepare('UPDATE raise_rounds SET currency = ? WHERE id = 2').run(code);
  db.exec(`DELETE FROM raise_pro_rata WHERE round_id = 2;
    INSERT INTO cap_table_holders (user_id, project_id, name, email, ownership_pct) VALUES (4, 8, 'Imported Holder', 'imported@angel.example', 3.5);`);
  return db;
}
const row = (db: DatabaseSync, id: number) => db.prepare('SELECT currency, offer_cents, taking_cents FROM raise_pro_rata WHERE id = ?').get(id) as any;

test('#10460 a EUR round: added, imported and edited offers are EUR', async () => {
  const db = world('EUR');
  const added = await founderCall(db, 'POST', '/raise-pro-rata', { holder_name: 'Hal', holder_email: 'hal@angel.example', prior_stake_pct: 4, offer_amount: 1200.5 });
  assert.equal(added.status, 201, JSON.stringify(added.body));
  assert.deepEqual([added.body.currency, added.body.offer_cents], ['EUR', 120050]);
  const imported = await founderCall(db, 'POST', '/raise-pro-rata', { seed_from_cap_table: true });
  assert.equal(imported.status, 201);
  assert.equal((db.prepare("SELECT currency FROM raise_pro_rata WHERE holder_email = 'imported@angel.example'").get() as any).currency, 'EUR');
  const edited = await founderCall(db, 'PUT', `/raise-pro-rata/${added.body.id}`, { offer_amount: 900, notes: 'called' });
  assert.deepEqual([edited.body.currency, edited.body.offer_cents], ['EUR', 90000]);
});

test('#10460 a JPY round: the offer and the amount taken are whole yen, never multiplied by 100', async () => {
  const db = world('JPY');
  const added = await founderCall(db, 'POST', '/raise-pro-rata', { holder_name: 'Hal', holder_email: 'hal@angel.example', prior_stake_pct: 4, offer_amount: 5000 });
  assert.deepEqual([added.body.currency, added.body.offer_cents], ['JPY', 5000]);
  const took = await founderCall(db, 'PUT', `/raise-pro-rata/${added.body.id}`, { state: 'taking', taking_amount: 3000 });
  assert.equal(took.status, 200);
  assert.deepEqual([row(db, added.body.id).taking_cents, took.body.taking_cents], [3000, 3000]);
  const notes = await founderCall(db, 'PUT', `/raise-pro-rata/${added.body.id}`, { notes: 'kept' });
  assert.equal(notes.body.taking_cents, 3000, 'an edit that leaves the amount keeps its minor units');
});

test('#10460 a row in another currency than its round: listed for the admin, unchanged by reads, not formatted for the investor', async () => {
  const db = world('EUR');
  db.exec(`INSERT INTO raise_pro_rata (id, uid, project_id, round_id, holder_name, holder_email, prior_stake_pct, state, offer_cents, respond_by, currency)
    VALUES (900, 'mm', 8, 2, 'Hal', 'hal@angel.example', 4.0, 'offered', 500000, '2026-12-01', 'USD');`);
  const before = row(db, 900);
  const admin = await (async () => {
    const tok = await new SignJWT({ user_id: ADMIN, role: 'admin' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
    const res = await contacts.request('/raise-pro-rata-currency-mismatches', { headers: { Authorization: `Bearer ${tok}` } }, { JWT_SECRET, ENVIRONMENT: 'development', DB: d1Over(db) });
    return { status: res.status, body: await res.json() as any };
  })();
  assert.equal(admin.status, 200);
  assert.deepEqual(admin.body.items, [{ id: 900, currency: 'USD', round_currency: 'EUR' }]);
  assert.equal((await founderCall(db, 'GET', '/raise-pro-rata-currency-mismatches')).status, 403);
  const inv = await call(db, HOLDER, '/p8');
  assert.equal(inv.status, 200, JSON.stringify(inv.body));
  assert.equal(inv.body.offer.readable, false);
  assert.equal(inv.body.offer.reason, OFFER_CURRENCY_MISMATCH);
  assert.equal(inv.body.offer.amount_cents, null);
  assert.deepEqual(row(db, 900), before, 'no read rewrites the row');
});
