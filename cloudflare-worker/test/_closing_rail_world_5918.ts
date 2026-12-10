/**
 * D5918 (#5918) — the synthetic closing room S12's Closing-drafts suites share: two deals, two checklists, envelopes,
 * five people, and the Closing rail router with the model, its quote and the clock injected. Authentication, SQL and
 * proposal storage are real. `opts.batch` runs just before each D1 batch (a write that lands between the route's read
 * and its guarded batch); `opts.deals` also mounts routes/deals.ts so the workspace's own reads can be compared.
 * Synthetic people and documents only. Not a test file: it registers no test.
 */
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { closingRailRoutes } from '../src/routes/closing_rail_run.ts';
import { OWNER_DUE_OPTION } from '../src/services/closingRail.ts';
import deals from '../src/routes/deals.ts';
import { __resetForTest } from '../src/services/aiRouter.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';

export const secret = 'unit-test-jwt-secret-0123456789-abcdef';
export const ADMIN = 1, LEAD = 2, OTHER_PARTNER = 3, INVESTOR = 4, ADMIN_B = 5, DEAL = 40, OTHER_DEAL = 41;
export const TODAY = '2026-12-09';

export type WorldOpts = { batch?: (db: DatabaseSync) => void; deals?: boolean };
export function world(output: () => unknown = () => ({}), hook: () => void = () => {}, opts: WorldOpts = {}) {
  __resetForTest();
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  db.exec(`
    INSERT INTO users (id, role, name, email, is_active) VALUES
      (1, 'admin', '[Sample Admin]', 'a@example.invalid', 1), (2, 'partner', '[Sample Lead]', 'l@example.invalid', 1),
      (3, 'partner', '[Other Partner]', 'o@example.invalid', 1), (4, 'investor', '[Sample Investor]', 'i@example.invalid', 1),
      (5, 'admin', '[Second Admin]', 'b@example.invalid', 1);
    INSERT INTO projects (id, name) VALUES (9, '[Sample Venture]'), (8, '[Other Venture]');
    INSERT INTO deals (id, project_id, status, lead_partner_id) VALUES (40, 9, 'active', 2), (41, 8, 'active', 3);
    INSERT INTO esign_envelopes (id, envelope_uuid, user_id, deal_id, document_type, document_title, document_body, body_sha256, created_by, status) VALUES
      (1, 'env-a', 1, 40, 'safe', '[SAFE for Sample Investor]', '[synthetic]', 'x', 1, 'partially_signed'),
      (2, 'env-b', 1, 40, 'side_letter', '[Side letter]', '[synthetic]', 'x', 1, 'voided'),
      (3, 'env-x', 1, 41, 'nda', '[OTHER DEAL NDA]', '[synthetic]', 'x', 1, 'sent');
    INSERT INTO esign_recipients (envelope_id, recipient_email, recipient_name, signing_token, token_expires_at, status, signed_at) VALUES
      (1, 'i@example.invalid', '[Sample Investor]', 't1', '2027-01-01', 'pending', NULL), (1, 'l@example.invalid', '[Sample Lead]', 't2', '2027-01-01', 'signed', '2026-12-01');
    INSERT INTO deal_closing_checklists (id, uid, deal_id, template_slug, applied_by) VALUES (5, 'cl-5', 40, 'safe', 1), (6, 'cl-6', 41, 'safe', 1);
    INSERT INTO deal_closing_checklist_items (id, uid, checklist_id, label, state, sort) VALUES
      (11, 'it-11', 5, '[Board consent]', 'pending', 1), (12, 'it-12', 5, '[KYC on all investors]', 'blocked', 2),
      (21, 'it-21', 6, '[OTHER DEAL ITEM]', 'pending', 1);
    INSERT INTO ic_decisions (id, uid, project_id, deal_id, title, status, created_by) VALUES
      (70, 'icd-70', 9, 40, '[IC decision]', 'decided', 1), (71, 'icd-71', 8, 41, '[OTHER IC decision]', 'decided', 1);
    INSERT INTO ic_conditions (id, uid, ic_decision_id, body, status, created_by) VALUES
      (81, 'cond-81', 70, '[KYC complete for every investor]', 'open', 1), (82, 'cond-82', 71, '[OTHER DEAL CONDITION]', 'open', 1);
  `);
  for (const id of [1, 2, 3, 4, 5]) db.prepare('INSERT INTO ai_topup_accounts (user_id, balance_microusd) VALUES (?, 5000000)').run(id);
  const seen: any[] = [];
  const app = new Hono();
  app.route('/api/ai/rail', closingRailRoutes({
    quote: async () => ({ ok: true, model: 'synthetic-model', hold_microusd: 100 }) as any,
    run: async (_env: any, input: any) => { seen.push(input); hook(); return { ok: true, output: JSON.stringify(output()), usage: { model: 'synthetic-model' } } as any; },
    today: () => TODAY,
  }));
  app.post('/api/ai/rail/run', (c) => c.json({ fell_through: true }));
  if (opts.deals) app.route('/api/deals', deals);
  app.onError((err: any, c) => c.json({ detail: err.message }, (AUTH_ERROR_STATUSES[err?.message ?? ''] ?? 500) as any));
  const d1: any = d1Over(db);
  const DB = opts.batch ? Object.assign(Object.create(d1), { batch: async (stmts: any[]) => { opts.batch!(db); return d1.batch(stmts); } }) : d1;
  const env: any = { DB, JWT_SECRET: secret, ENVIRONMENT: 'development' };
  async function call(who: number, path: string, body: unknown) {
    const token = await new SignJWT({ user_id: who }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(secret));
    const res = await app.request(`/api/ai/rail${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) }, env);
    return { status: res.status, body: await res.json() as any };
  }
  /** One request to any mounted path, e.g. the workspace's own `GET /api/deals/:id/closing-checklist`. */
  async function req(who: number, method: string, path: string, body?: unknown) {
    const token = await new SignJWT({ user_id: who }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(secret));
    const res = await app.request(path, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, env);
    const text = await res.text();
    let json: any = null; try { json = JSON.parse(text); } catch { /* asserted on text */ }
    return { status: res.status, body: json, text };
  }
  const item = (uid: string) => ({ ...(db.prepare('SELECT owner_user_id, owner_label, due_date FROM deal_closing_checklist_items WHERE uid = ?').get(uid) as any) });
  const n = (sql: string) => Number((db.prepare(sql).get() as any).n);
  return { db, env, call, req, seen, item, n };
}

export const ownerDue = (owner_user_id: number | null = LEAD, due_date: string | null = '2026-12-18') => ({ owner_user_id, owner_label: null, due_date, reason: '[synthetic]' });

export async function proposed(w: ReturnType<typeof world>, who = LEAD, itemUid = 'it-11') {
  const r = await w.call(who, '/run', { option: OWNER_DUE_OPTION, deal_id: DEAL, item_uid: itemUid });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.proposals[0].uid as string;
}

