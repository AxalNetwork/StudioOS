/**
 * #6866 (D6866, D6158) — one invented closing room for acceptance tests of the
 * Deals › Closing workspace (Checklist, Paper, Conditions, Transfer, Audit).
 *
 * Shared so #5918's Closing-drafts tests can seed the same room later: import
 * `CX` (every id), `seedClosingRoom()` (a fresh in-memory D1 holding the room),
 * `closingAcceptanceApp()` (the four routers the workspace reads, mounted at
 * their production paths, behind an onError shaped like `index.ts`'s) and
 * `callAs()` (one signed request as a persona).
 *
 * The room, all invented (synthetic names, `.invalid` emails, made-up figures):
 *   - deal CX.DEAL on venture CX.PROJECT, round "Seed (fixture)", led by CX.LEAD;
 *   - CX.ADMIN; CX.LEAD (partner, `deals.lead_partner_id`); CX.INVESTOR and
 *     CX.CO_INVESTOR (committed and invited to the round); CX.UNRELATED
 *     (investor on CX.OTHER_DEAL only); CX.NON_MEMBER (partner, leads nothing);
 *     CX.FOUNDER (the venture's founder);
 *   - envelopes: CX.ENV_SIGNED (completed; CX.INVESTOR signed) and
 *     CX.ENV_AWAITING (sent by CX.LEAD; CX.CO_INVESTOR has not signed);
 *   - a checklist (template `safe`) with three items carrying an owner and a
 *     due date, each with its first `deal_closing_checklist_events` row;
 *   - an IC decision on the deal (created by CX.ADMIN, CX.LEAD voted) with one
 *     open, one met and one waived condition;
 *   - one recorded transfer (CX.TRANSFER_UID), on CX.INVESTOR's closing line;
 *   - an open closing (CX.CLOSING_UID) with one line per commitment, and its
 *     `opened` and `route_set` closing events.
 *
 * The schema is the real one: `schema_baseline.sql` plus the closing
 * migrations the routes read, as the D6889 and D9154 tests build it.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { d1Over } from './_d1_sqlite.mjs';
import deals from '../src/routes/deals.ts';
import closings from '../src/routes/closings.ts';
import ic from '../src/routes/ic.ts';
import esign from '../src/routes/esign.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';

const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8');
const MIG = (f: string) => read(`cloudflare-worker/sql/migrations/${f}`);

export const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';

/** Every id the room uses. Numbers sit in a 68xx block no other fixture uses. */
export const CX = {
  ADMIN: 6801,
  LEAD: 6802,
  INVESTOR: 6803,
  CO_INVESTOR: 6804,
  UNRELATED: 6805,
  NON_MEMBER: 6806,
  FOUNDER: 6807,
  SUPPORT_OPERATOR: 6808,
  FOUNDER_ROW: 6870,
  PROJECT: 6860,
  OTHER_PROJECT: 6861,
  DEAL: 6866,
  OTHER_DEAL: 6867,
  COMMITMENT_INVESTOR: 68101,
  COMMITMENT_CO_INVESTOR: 68102,
  COMMITMENT_UNRELATED: 68103,
  /** Commitment amounts (the `commitments.amount` column, whole currency units). */
  AMOUNT_INVESTOR: 240000,
  AMOUNT_CO_INVESTOR: 115000,
  AMOUNT_UNRELATED: 61000,
  ENV_SIGNED: 6851,
  ENV_AWAITING: 6852,
  CHECKLIST_UID: 'cx6866-checklist',
  ITEM_CONSENT: 'cx6866-item-consent',
  ITEM_SAFE: 'cx6866-item-safe',
  ITEM_WIRE: 'cx6866-item-wire',
  DECISION_ID: 6890,
  DECISION_UID: 'cx6866-decision',
  COND_OPEN: 'cx6866-cond-open',
  COND_MET: 'cx6866-cond-met',
  COND_WAIVED: 'cx6866-cond-waived',
  TRANSFER_UID: 'cx6866-transfer-1',
  /** An invented amount that appears nowhere else in the room, so a leak is findable in a body's text. */
  TRANSFER_CENTS: 13579246,
  CLOSING_ID: 6880,
  CLOSING_UID: 'cx6866-closing',
  LINE_INVESTOR: 'cx6866-line-investor',
  LINE_CO_INVESTOR: 'cx6866-line-co-investor',
} as const;

export const ROLE: Record<number, string> = {
  [CX.ADMIN]: 'admin',
  [CX.LEAD]: 'partner',
  [CX.INVESTOR]: 'investor',
  [CX.CO_INVESTOR]: 'investor',
  [CX.UNRELATED]: 'investor',
  [CX.NON_MEMBER]: 'partner',
  [CX.FOUNDER]: 'founder',
  [CX.SUPPORT_OPERATOR]: 'admin',
};

export const NAME: Record<number, string> = {
  [CX.ADMIN]: 'Aster Fixture-Admin',
  [CX.LEAD]: 'Lumen Fixture-Lead',
  [CX.INVESTOR]: 'Iris Fixture-Investor',
  [CX.CO_INVESTOR]: 'Corin Fixture-CoInvestor',
  [CX.UNRELATED]: 'Umber Fixture-Unrelated',
  [CX.NON_MEMBER]: 'Nell Fixture-Partner',
  [CX.FOUNDER]: 'Fenn Fixture-Founder',
  [CX.SUPPORT_OPERATOR]: 'Sorrel Fixture-Support',
};

const email = (id: number) => `${NAME[id].toLowerCase().replace(/[^a-z]+/g, '.')}@closing-6866.invalid`;

/**
 * The rail's own tables (#5918, S12): proposals, AI balances and the Eadwyn persona, for a test that mounts the
 * Closing-drafts router through `closingAcceptanceApp(extra)`. Off by default, so #6866's own reads are unchanged.
 */
export const RAIL_MIGRATIONS = [
  '419_ai_caps_topups.sql', '486_ai_credits_token_packs.sql', '506_ai_rail_proposals.sql',
  '694_ai_rail_proposals_page_index.sql', '712_team_agents.sql', '202611021724_team_agents_persona.sql',
] as const;

/** A fresh in-memory database holding the room; `rail` adds the rail's tables and two AI balances (#5918). */
export function seedClosingRoom(opts: { rail?: boolean } = {}): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  db.exec(read('cloudflare-worker/sql/schema_baseline.sql'));
  for (const f of [
    '312_fund_call_ledger.sql', '334_ic_conditions_and_minutes.sql', '335_deal_transfers_and_closing_checklists.sql',
    '340_deal_transfer_company.sql', '410_safe_issuances.sql', '599_deal_currency.sql',
    '202611140938_6156_deals_v2_owner_due_history.sql', '202611161505_6195_commitment_route_preference.sql',
  ]) db.exec(MIG(f));
  db.exec('ALTER TABLE raise_prospects ADD COLUMN amount_cents INTEGER');
  db.exec(MIG('612_closings.sql'));
  db.exec(MIG('202611151545_6198_closing_sender_declarations.sql'));
  db.exec(MIG('202611161150_6889_deal_transfer_phone_verifier.sql'));
  db.exec(MIG('579_reporting_duties.sql')); // D6199: the investor's own part of the closing read
  db.exec(MIG('633_staged_signing.sql'));
  db.exec(MIG('277_user_recovery_state.sql')); // requireAuth hydrates it

  db.prepare('INSERT INTO founders (id, name, email) VALUES (?, ?, ?)').run(CX.FOUNDER_ROW, NAME[CX.FOUNDER], email(CX.FOUNDER));
  const u = db.prepare('INSERT INTO users (id, role, name, email, founder_id) VALUES (?, ?, ?, ?, ?)');
  for (const id of Object.keys(ROLE).map(Number)) u.run(id, ROLE[id], NAME[id], email(id), id === CX.FOUNDER ? CX.FOUNDER_ROW : null);

  db.prepare('INSERT INTO projects (id, name, founder_id) VALUES (?, ?, ?)').run(CX.PROJECT, 'Quillfern Fixture Labs', CX.FOUNDER_ROW);
  db.prepare('INSERT INTO projects (id, name, founder_id) VALUES (?, ?, NULL)').run(CX.OTHER_PROJECT, 'Other Fixture Venture');
  db.prepare(`INSERT INTO deals (id, uid, project_id, status, instrument, lead_partner_id, closing_deadline)
              VALUES (?, 'cx6866-deal', ?, 'active', 'safe', ?, '2027-01-29')`).run(CX.DEAL, CX.PROJECT, CX.LEAD);
  db.prepare(`INSERT INTO deals (id, uid, project_id, status, instrument, lead_partner_id)
              VALUES (?, 'cx6866-other-deal', ?, 'active', 'spa', NULL)`).run(CX.OTHER_DEAL, CX.OTHER_PROJECT);
  const inv = db.prepare('INSERT INTO deal_invitations (deal_id, investor_user_id) VALUES (?, ?)');
  inv.run(CX.DEAL, CX.INVESTOR);
  inv.run(CX.DEAL, CX.CO_INVESTOR);
  inv.run(CX.OTHER_DEAL, CX.UNRELATED);
  const cm = db.prepare(`INSERT INTO commitments (id, uid, deal_id, investor_user_id, amount, status) VALUES (?, ?, ?, ?, ?, 'confirmed')`);
  cm.run(CX.COMMITMENT_INVESTOR, 'cx6866-cm-investor', CX.DEAL, CX.INVESTOR, CX.AMOUNT_INVESTOR);
  cm.run(CX.COMMITMENT_CO_INVESTOR, 'cx6866-cm-co-investor', CX.DEAL, CX.CO_INVESTOR, CX.AMOUNT_CO_INVESTOR);
  cm.run(CX.COMMITMENT_UNRELATED, 'cx6866-cm-unrelated', CX.OTHER_DEAL, CX.UNRELATED, CX.AMOUNT_UNRELATED);

  // Paper: one executed envelope the investor signed, one sent by the lead that the co-investor has not signed.
  const env = db.prepare(`INSERT INTO esign_envelopes (id, envelope_uuid, user_id, deal_id, document_type, document_title, document_body,
                            body_sha256, status, created_by, created_at, completed_at)
                          VALUES (?, ?, NULL, ?, 'safe', ?, 'Invented fixture body.', 'cx6866-sha', ?, ?, ?, ?)`);
  env.run(CX.ENV_SIGNED, 'cx6866-env-signed', CX.DEAL, 'SAFE — Iris Fixture-Investor', 'completed', CX.ADMIN, '2026-11-20 09:00:00', '2026-11-21 10:00:00');
  env.run(CX.ENV_AWAITING, 'cx6866-env-awaiting', CX.DEAL, 'SAFE — Corin Fixture-CoInvestor', 'sent', CX.LEAD, '2026-11-22 09:00:00', null);
  const rec = db.prepare(`INSERT INTO esign_recipients (envelope_id, user_id, recipient_email, recipient_name, signing_token, token_expires_at, signed_at, status)
                          VALUES (?, ?, ?, ?, ?, '2027-12-31 00:00:00', ?, ?)`);
  rec.run(CX.ENV_SIGNED, CX.INVESTOR, email(CX.INVESTOR), NAME[CX.INVESTOR], 'cx6866-token-signed', '2026-11-21 10:00:00', 'signed');
  rec.run(CX.ENV_AWAITING, CX.CO_INVESTOR, email(CX.CO_INVESTOR), NAME[CX.CO_INVESTOR], 'cx6866-token-awaiting', null, 'pending');
  db.prepare(`INSERT INTO esign_audit_events (envelope_id, ts, signer_id, signer_email, action) VALUES (?, '2026-11-21 10:00:00', ?, ?, 'signed')`)
    .run(CX.ENV_SIGNED, CX.INVESTOR, email(CX.INVESTOR));

  // Checklist: three items, each with an owner and a due date, and each item's first event.
  db.prepare(`INSERT INTO deal_closing_checklists (uid, deal_id, template_slug, applied_by, applied_at) VALUES (?, ?, 'safe', ?, '2026-11-18 09:00:00')`)
    .run(CX.CHECKLIST_UID, CX.DEAL, CX.LEAD);
  const item = db.prepare(`INSERT INTO deal_closing_checklist_items (uid, checklist_id, label, state, sort, owner_user_id, owner_label, due_date, created_at)
                           VALUES (?, (SELECT id FROM deal_closing_checklists WHERE uid = ?), ?, ?, ?, ?, ?, ?, '2026-11-18 09:05:00')`);
  item.run(CX.ITEM_CONSENT, CX.CHECKLIST_UID, 'Board consent (fixture)', 'pending', 1, CX.LEAD, null, '2026-12-01');
  item.run(CX.ITEM_SAFE, CX.CHECKLIST_UID, 'SAFE countersigned (fixture)', 'pending', 2, null, 'Fixture counsel', '2027-01-15');
  item.run(CX.ITEM_WIRE, CX.CHECKLIST_UID, 'Wire instructions confirmed (fixture)', 'pending', 3, CX.ADMIN, null, '2027-01-20');
  const ev = db.prepare(`INSERT INTO deal_closing_checklist_events (uid, item_id, actor_user_id, from_state, to_state, at, owner_user_id, owner_label, due_date)
                         SELECT ?, id, ?, NULL, 'pending', '2026-11-18 09:05:00', owner_user_id, owner_label, due_date
                           FROM deal_closing_checklist_items WHERE uid = ?`);
  for (const it of [CX.ITEM_CONSENT, CX.ITEM_SAFE, CX.ITEM_WIRE]) ev.run(`${it}-ev0`, CX.LEAD, it);

  // Conditions: one decision on the deal, created by the admin, the lead voted on it.
  db.prepare(`INSERT INTO ic_decisions (id, uid, project_id, deal_id, title, status, decision, created_by, created_at)
              VALUES (?, ?, ?, ?, 'Invest in Quillfern Fixture Labs', 'decided', 'approve', ?, '2026-11-15 12:00:00')`)
    .run(CX.DECISION_ID, CX.DECISION_UID, CX.PROJECT, CX.DEAL, CX.ADMIN);
  db.prepare(`INSERT INTO ic_votes (ic_decision_id, user_id, vote) VALUES (?, ?, 'yes')`).run(CX.DECISION_ID, CX.LEAD);
  const cond = db.prepare(`INSERT INTO ic_conditions (uid, ic_decision_id, body, status, created_by, created_at, resolved_at, resolved_by, owner_user_id)
                           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  cond.run(CX.COND_OPEN, CX.DECISION_ID, 'Fixture: updated cap table received', 'open', CX.ADMIN, '2026-11-15 12:01:00', null, null, CX.LEAD);
  cond.run(CX.COND_MET, CX.DECISION_ID, 'Fixture: IP assignment signed', 'met', CX.ADMIN, '2026-11-15 12:02:00', '2026-11-19 10:00:00', CX.ADMIN, null);
  cond.run(CX.COND_WAIVED, CX.DECISION_ID, 'Fixture: second reference call', 'waived', CX.ADMIN, '2026-11-15 12:03:00', '2026-11-19 11:00:00', CX.ADMIN, null);

  // Transfer: one recorded by the admin, against CX.INVESTOR's closing line (D6866-p3: CX.INVESTOR is party to it,
  // CX.CO_INVESTOR is not).
  db.prepare(`INSERT INTO deal_transfers (uid, deal_id, amount_cents, reference, phone_verified, recorded_by, recorded_at, closing_line_uid)
              VALUES (?, ?, ?, 'CX-WIRE-0001', 1, ?, '2026-11-25T10:00:00Z', ?)`).run(CX.TRANSFER_UID, CX.DEAL, CX.TRANSFER_CENTS, CX.ADMIN, CX.LINE_INVESTOR);

  // The closing record: open, one line per commitment, and its events.
  db.prepare(`INSERT INTO closings (id, uid, deal_id, project_id, round_label, instrument, template_slug, currency, status, deadline, created_by, created_at)
              VALUES (?, ?, ?, ?, 'Seed (fixture)', 'safe', 'safe', 'USD', 'open', '2027-01-29', ?, '2026-11-18 09:00:00')`)
    .run(CX.CLOSING_ID, CX.CLOSING_UID, CX.DEAL, CX.PROJECT, CX.ADMIN);
  const line = db.prepare(`INSERT INTO closing_lines (uid, closing_id, commitment_id, investor_user_id, amount_cents, currency, envelope_id, status, created_by)
                           VALUES (?, ?, ?, ?, ?, 'USD', ?, 'open', ?)`);
  line.run(CX.LINE_INVESTOR, CX.CLOSING_ID, CX.COMMITMENT_INVESTOR, CX.INVESTOR, CX.AMOUNT_INVESTOR * 100, CX.ENV_SIGNED, CX.ADMIN);
  line.run(CX.LINE_CO_INVESTOR, CX.CLOSING_ID, CX.COMMITMENT_CO_INVESTOR, CX.CO_INVESTOR, CX.AMOUNT_CO_INVESTOR * 100, CX.ENV_AWAITING, CX.ADMIN);
  db.prepare(`INSERT INTO closing_events (closing_id, line_id, actor_user_id, event, created_at) VALUES (?, NULL, ?, 'opened', '2026-11-18 09:00:00')`)
    .run(CX.CLOSING_ID, CX.ADMIN);
  db.prepare(`INSERT INTO closing_events (closing_id, line_id, actor_user_id, event, created_at)
              VALUES (?, (SELECT id FROM closing_lines WHERE uid = ?), ?, 'route_set', '2026-11-19 09:00:00')`)
    .run(CX.CLOSING_ID, CX.LINE_INVESTOR, CX.ADMIN);
  if (opts.rail) {
    for (const f of RAIL_MIGRATIONS) db.exec(MIG(f));
    const bal = db.prepare('INSERT INTO ai_topup_accounts (user_id, balance_microusd) VALUES (?, 5000000)');
    for (const id of [CX.ADMIN, CX.LEAD]) bal.run(id);
  }
  return db;
}

/** The workspace's routers at their production mount paths, with an onError shaped like `index.ts`'s. */
export function closingAcceptanceApp(extra?: (app: Hono<any>) => void): Hono<any> {
  const app = new Hono<any>();
  extra?.(app);
  app.route('/api/deals', deals);
  app.route('/api/closings', closings);
  app.route('/api/ic', ic);
  app.route('/api/legal/esign', esign);
  app.onError((err: any, c) => {
    if (err instanceof Response) return err;
    const status = AUTH_ERROR_STATUSES[err?.message ?? ''];
    if (status) return c.json({ detail: err.message }, status);
    return c.json({ detail: 'Internal server error' }, 500);
  });
  return app;
}

export function closingEnv(db: DatabaseSync): any {
  return { JWT_SECRET, ENVIRONMENT: 'development', DB: d1Over(db) };
}

export async function tokenFor(userId: number, opts: { support?: boolean } = {}): Promise<string> {
  return new SignJWT({ user_id: userId, role: ROLE[userId], ...(opts.support ? { impersonated_by: CX.SUPPORT_OPERATOR } : {}) })
    .setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h')
    .sign(new TextEncoder().encode(JWT_SECRET));
}

export type CallResult = { status: number; body: any; text: string };

/** One request as `as`, answered with its status, parsed body and raw text (to search for a leak). */
export async function callAs(
  app: Hono<any>, db: DatabaseSync, method: string, path: string, as: number, body?: unknown, opts: { support?: boolean } = {},
): Promise<CallResult> {
  const res = await app.request(path, {
    method,
    headers: { Authorization: `Bearer ${await tokenFor(as, opts)}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }, closingEnv(db));
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: json, text };
}

/** Rows as plain objects. */
export function rows(db: DatabaseSync, sql: string, ...binds: any[]): any[] {
  return JSON.parse(JSON.stringify(db.prepare(sql).all(...binds)));
}
