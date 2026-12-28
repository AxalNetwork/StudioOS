import { holdsLicence } from '../services/accountLicences';
/**
 * Contacts — unified inbound relationship hub (founder side).
 *
 * Generalizes landing-page `waitlist_signups` into a managed CRM: every landing
 * CTA (or founder-initiated invite) becomes a `contacts` row tagged by audience,
 * with a status pipeline, reply log, and follow-up tasks. Routing on ingest
 * sends customers toward Customer Discovery, investors toward the raise pipeline,
 * and everyone else (partner/advisor/cofounder) into the network pipeline.
 *
 * Mounted at /api/contacts. Founder-owned (admin bypasses). The table is created
 * lazily (mirroring brand.ts) so it exists at runtime before the 120 migration
 * is applied; the migration is the canonical record.
 */
import { Hono } from 'hono';
import { projectInActiveCompany } from '../services/tenancyScope';
import { resolveActiveCompany, ACTIVE_COMPANY_HEADER } from '../middleware/activeCompany';
import type { Context } from 'hono';
import type { Env, User } from '../types';
import { requireAuth, requireRole, selectJwt } from '../auth';
import { isAdmin, mapError as baseMapError, nowIso, newUid } from './_t13t14t15_helpers';
import { sendContactInviteEmail } from '../services/email';
import { ensureAdvisorProfilesSchema } from '../services/advisorProfilesSchema';
import { FREE_TIER_LIMITS, userMeetsTier } from '../middleware/requireTier';
import {
  ensureDiscoveryInterviewFeaturedColumn,
  ensureDiscoveryValidationRatingColumns,
} from '../services/discoveryInterviewSchema';
import { hashEmail } from '../util/hashEmail';
import {
  computeRoundProgress, rollUpTranches, computeProRata, postRoundStake,
} from '../services/roundMath';
import { bindingKey } from '../util/schemaBootstrap';
import { jsonList } from '../util/boundParams';
import { LIST_PAGE_DEFAULT, decodeCursor, encodeCursor, listLimit, trimPage } from '../util/keyset';
import { logCycleWrite } from '../services/cycleActivity';
import { exemptionInput, unpublishRoundLinks, unpublishes } from '../services/decks/roundExemption';
import { roundExemptionOf } from '../services/decks/publish';
import { refuse } from '../util/refusal';
import { INVITE_ROLE_REASON, PROSPECT_INVITE_GAP_HOURS, canInviteProspect, inviteCutoff, prospectInviteStates } from '../services/prospectInvites';
import { CapitalAccessError, capitalInvestor, capitalMemberProjectIds, capitalOwner, capitalPage, capitalRequestPath, capitalStaff, capitalStudioSummary } from '../services/capRelAccess';
import { normalizeEmail } from '../util/accountEmail';
import { exponentOf, majorToMinor } from '../../../frontend/src/lib/money.js';
import { commitmentColumns, commitmentMajor, commitmentToken } from '../services/prospectCommitment';

const r = new Hono<{ Bindings: Env }>();
function mapError(c: Context<{ Bindings: Env }>, error: unknown) {
  if (error instanceof CapitalAccessError) return c.json({ detail: error.sentence, code: error.code }, error.status as any);
  if (/\/raise-(?:prospects|round|closes|pro-rata|updates)(?:\/|$)/.test(capitalRequestPath(c.req.path)) &&
      !(error instanceof Response) && !(error instanceof Error && ['Unauthorized', 'Forbidden'].includes(error.message))) {
    return c.json({ detail: c.req.method === 'GET' ? 'Capital relationships could not be read. Try again.' : 'Capital relationships could not be saved. Try again.', code: 'capital_unreadable' }, 503);
  }
  return baseMapError(c, error);
}
async function capitalRestricted(c: Context<{ Bindings: Env }>, user: User) {
  return capitalStaff(user) || !!(await selectJwt(c))?.payload.impersonated_by;
}

// Legacy pipeline URLs inherit D1191 too; a reason never unlocks ordinary GETs.
r.use('*', async (c, next) => {
  try {
    if (!/\/raise-(?:prospects|round|closes|pro-rata|updates)(?:\/|$)/.test(capitalRequestPath(c.req.path))) return next();
    const user = await requireAuth(c);
    if ((await selectJwt(c))?.payload.impersonated_by) return c.json({ detail: 'Use your own staff account and a reasoned support read.', code: 'support_session_refused' }, 403);
    if (capitalStaff(user)) {
      if (c.req.method === 'GET' && capitalRequestPath(c.req.path).endsWith('/raise-prospects')) {
        const raw = c.req.query('project_id');
        if (raw != null && !/^[1-9][0-9]{0,9}$/.test(raw)) return c.json({ detail: 'Invalid project' }, 400);
        return c.json({ ...(await capitalStudioSummary(c.env, raw == null ? null : Number(raw), capitalPage(c.req.query('page')))), items: [] });
      }
      return c.json({ detail: c.req.method === 'GET' ? 'Give a reason for a read-only support view.' : 'Staff cannot change the pipeline.',
        code: c.req.method === 'GET' ? 'support_read_required' : 'admin_read_only' }, 403);
    }
    return next();
  } catch (error) {
    if (error instanceof CapitalAccessError) return c.json({ detail: error.sentence, code: error.code }, error.status as any);
    if (error instanceof Error && ['Unauthorized', 'Forbidden'].includes(error.message)) return mapError(c, error);
    return c.json({ detail: 'Capital access could not be checked. Try again.', code: 'capital_access_unreadable' }, 503);
  }
});

// mentor is a first-class landing-page audience (see PAGE_AUDIENCE_SET in
// brand.ts) but was missing here, so mentor leads were coerced to 'customer' at
// ingest. Adding it lets mentor leads flow through and route to Advisory.
export const CONTACT_AUDIENCES = ['customer', 'investor', 'partner', 'advisor', 'mentor', 'cofounder'];
export const CONTACT_STATUSES = ['new', 'invited', 'contacted', 'replied', 'qualified', 'active', 'passed'];

/** Investor raise-pipeline stages a promoted investor prospect moves through. */
export const RAISE_STAGES = ['to_contact', 'contacted', 'meeting', 'diligence', 'committed', 'passed'];

/**
 * Audience → founder destination the contact should feed. The map is complete
 * so no captured lead silently defaults to the generic Network inbox:
 *   customer → discovery   investor → raise       advisor/mentor → advisory
 *   cofounder → team       partner  → marketplace
 * Unknown audiences still fall back to 'network'. The Contacts inbox renders
 * these keys via ROUTED_LABEL; destination pages surface them with
 * IncomingLeadsStrip (filtered by audience, robust to legacy routed_to rows).
 */
export function routeFor(audience: string): string {
  switch (audience) {
    case 'customer': return 'discovery';
    case 'investor': return 'raise';
    case 'advisor':
    case 'mentor': return 'advisory';
    case 'cofounder': return 'team';
    case 'partner': return 'marketplace';
    default: return 'network';
  }
}

/** D1 autoincrement id from an INSERT result (meta shape varies across libs). */
function lastInsertId(res: { meta?: { last_row_id?: number } }): number {
  const id = res.meta?.last_row_id;
  return typeof id === 'number' ? id : 0;
}

/** Rows changed by an UPDATE — used for the flip-from-NULL concurrency guard. */
function changedRows(res: { meta?: { changes?: number } }): number {
  return Number(res.meta?.changes ?? 0);
}

/** Best-effort activity log — never blocks the promote write. */
async function logPromotion(env: Env, user: User, projectId: number, detail: string): Promise<void> {
  try {
    const project = await env.DB.prepare('SELECT name FROM projects WHERE id = ?').bind(projectId).first<{ name: string }>();
    const actor = await hashEmail(user.email);
    await env.DB.prepare(
      `INSERT INTO activity_logs (action, details, actor, user_id, project_id) VALUES (?, ?, ?, ?, ?)`,
    ).bind('contact_promoted', `Project ${project?.name ?? projectId}: ${detail}`, actor, user.id, projectId).run();
  } catch { /* activity logging must never block the write */ }
}

type ContactRow = {
  id: number; uid: string; project_id: number; audience: string; routed_to: string;
  name: string | null; email: string; cta: string | null; message: string | null;
  source: string | null; landing_page_id: number | null; status: string;
  promoted_to: string | null; promoted_ref_id: number | null; last_activity_at: string | null;
  strength?: string | null; organization?: string | null;
  created_at: string; updated_at: string;
};

/** The canvas's strength set (D551, migration 386). NULL is "not recorded", never cool. */
export const CONTACT_STRENGTHS = ['strong', 'warm', 'cool'] as const;
const CONTACT_D551_COLUMNS = [
  ['strength', `TEXT CHECK (strength IS NULL OR strength IN ('strong', 'warm', 'cool'))`],
  ['organization', 'TEXT'],
  ['country', 'TEXT'], // D8253: ISO 3166-1 alpha-2 of a prospect or customer; null = not tagged
] as const;

const ENSURED = new WeakMap<object, boolean>();
async function ensureSchema(env: Env): Promise<void> {
  if (ENSURED.get(bindingKey(env))) return;
  const stmts = [
    `CREATE TABLE IF NOT EXISTS contacts (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       uid TEXT UNIQUE NOT NULL,
       project_id INTEGER NOT NULL,
       audience TEXT NOT NULL,
       routed_to TEXT NOT NULL DEFAULT 'network',
       name TEXT, email TEXT NOT NULL,
       cta TEXT, message TEXT, source TEXT,
       landing_page_id INTEGER,
       status TEXT NOT NULL DEFAULT 'new',
       promoted_to TEXT,
       promoted_ref_id INTEGER,
       -- Lead attribution (migration 166). utm_json is an allowlisted,
       -- length-clipped {utm_source,utm_medium,utm_campaign,utm_term,
       -- utm_content} blob; referrer is the capturing page's document.referrer.
       utm_json TEXT,
       referrer TEXT,
       -- Strength and organisation (migration 386, D551).
       strength TEXT CHECK (strength IS NULL OR strength IN ('strong', 'warm', 'cool')),
       organization TEXT,
       country TEXT,
       last_activity_at TEXT,
       created_at TEXT NOT NULL DEFAULT (datetime('now')),
       updated_at TEXT NOT NULL DEFAULT (datetime('now'))
     )`,
    `CREATE INDEX IF NOT EXISTS idx_contacts_project ON contacts(project_id, audience)`,
    `CREATE INDEX IF NOT EXISTS idx_contacts_status ON contacts(status)`,
    `CREATE TABLE IF NOT EXISTS contact_replies (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       contact_id INTEGER NOT NULL REFERENCES contacts(id),
       direction TEXT NOT NULL DEFAULT 'inbound',
       body TEXT,
       created_by INTEGER,
       created_at TEXT NOT NULL DEFAULT (datetime('now'))
     )`,
    `CREATE INDEX IF NOT EXISTS idx_contact_replies_contact ON contact_replies(contact_id)`,
    `CREATE TABLE IF NOT EXISTS contact_tasks (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       contact_id INTEGER NOT NULL REFERENCES contacts(id),
       title TEXT NOT NULL,
       due_date TEXT,
       done INTEGER NOT NULL DEFAULT 0,
       created_by INTEGER,
       created_at TEXT NOT NULL DEFAULT (datetime('now'))
     )`,
    `CREATE INDEX IF NOT EXISTS idx_contact_tasks_contact ON contact_tasks(contact_id)`,
    // Task #32 — investor raise pipeline. One row per promoted investor
    // prospect; the promoted contact links here via promoted_ref_id.
    `CREATE TABLE IF NOT EXISTS raise_prospects (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       uid TEXT UNIQUE NOT NULL,
       project_id INTEGER NOT NULL,
       contact_id INTEGER,
       name TEXT, email TEXT, firm TEXT,
       stage TEXT NOT NULL DEFAULT 'to_contact',
       notes TEXT,
       created_at TEXT NOT NULL DEFAULT (datetime('now')),
       updated_at TEXT NOT NULL DEFAULT (datetime('now'))
     )`,
    `CREATE INDEX IF NOT EXISTS idx_raise_prospects_project ON raise_prospects(project_id)`,
    `CREATE INDEX IF NOT EXISTS idx_raise_prospects_contact ON raise_prospects(contact_id)`,
    // Raise Pipeline v1 — active round per project + investor updates. Canonical
    // record is migration 145; this bootstrap self-heals a DB baselined earlier.
    `CREATE TABLE IF NOT EXISTS raise_rounds (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       uid TEXT UNIQUE NOT NULL,
       project_id INTEGER NOT NULL,
       name TEXT,
       target_amount REAL,
       close_date TEXT,
       status TEXT NOT NULL DEFAULT 'active',
       notes TEXT,
       created_at TEXT NOT NULL DEFAULT (datetime('now')),
       updated_at TEXT NOT NULL DEFAULT (datetime('now'))
     )`,
    `CREATE INDEX IF NOT EXISTS idx_raise_rounds_project ON raise_rounds(project_id)`,
    `CREATE UNIQUE INDEX IF NOT EXISTS uq_raise_rounds_active ON raise_rounds(project_id) WHERE status = 'active'`,
    `CREATE TABLE IF NOT EXISTS raise_investor_updates (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       uid TEXT UNIQUE NOT NULL,
       project_id INTEGER NOT NULL,
       round_id INTEGER,
       subject TEXT NOT NULL,
       body TEXT,
       recipients_count INTEGER NOT NULL DEFAULT 0,
       created_by INTEGER,
       created_at TEXT NOT NULL DEFAULT (datetime('now'))
     )`,
    `CREATE INDEX IF NOT EXISTS idx_raise_updates_project ON raise_investor_updates(project_id)`,
    // Round Manager (#129) — closes/tranches + pro-rata rights. Canonical
    // record is migration 169; this bootstrap self-heals an earlier DB.
    `CREATE TABLE IF NOT EXISTS raise_closes (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       uid TEXT UNIQUE NOT NULL,
       project_id INTEGER NOT NULL,
       round_id INTEGER NOT NULL,
       name TEXT NOT NULL,
       sequence INTEGER NOT NULL DEFAULT 0,
       state TEXT NOT NULL DEFAULT 'planned',
       target_date TEXT,
       closed_date TEXT,
       notes TEXT,
       currency TEXT NOT NULL DEFAULT 'USD',
       created_at TEXT NOT NULL DEFAULT (datetime('now')),
       updated_at TEXT NOT NULL DEFAULT (datetime('now'))
     )`,
    `CREATE INDEX IF NOT EXISTS idx_raise_closes_round ON raise_closes(round_id, sequence)`,
    `CREATE INDEX IF NOT EXISTS idx_raise_closes_project ON raise_closes(project_id)`,
    `CREATE TABLE IF NOT EXISTS raise_pro_rata (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       uid TEXT UNIQUE NOT NULL,
       project_id INTEGER NOT NULL,
       round_id INTEGER NOT NULL,
       holder_name TEXT NOT NULL,
       holder_email TEXT,
       prior_stake_pct REAL NOT NULL DEFAULT 0,
       taking_amount REAL,
       taking_cents INTEGER,
       currency TEXT NOT NULL DEFAULT 'USD',
       state TEXT NOT NULL DEFAULT 'offered',
       offered_at TEXT,
       responded_at TEXT,
       notes TEXT,
       created_at TEXT NOT NULL DEFAULT (datetime('now')),
       updated_at TEXT NOT NULL DEFAULT (datetime('now')),
       offer_cents INTEGER CHECK (offer_cents IS NULL OR (offer_cents > 0 AND offer_cents <= 1000000000000000)),
       respond_by TEXT CHECK (respond_by IS NULL OR respond_by GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]')
     )`,
    `CREATE INDEX IF NOT EXISTS idx_raise_pro_rata_round ON raise_pro_rata(round_id)`,
    `CREATE UNIQUE INDEX IF NOT EXISTS uq_raise_pro_rata_holder ON raise_pro_rata(round_id, holder_email) WHERE holder_email IS NOT NULL`,
  ];
  for (const s of stmts) await env.DB.prepare(s).run();
  // Round Manager (#129) — self-heal the round/allocation columns on
  // EXISTING tables. Canonical adds are the ALTERs in migration 169;
  // same PRAGMA-guarded pattern as `amount` below. D1190 (migration 607): the
  // target in cents and the round's currency. Migration 607's triggers keep the
  // cents in step with the dollars; a database healed here has no triggers, and
  // the commitments read falls back to the dollars when the cents are NULL.
  try {
    const info = await env.DB.prepare(`PRAGMA table_info(raise_rounds)`).all<{ name: string }>();
    const have = new Set((info.results || []).map((x) => x.name));
    // D4086 (migration 202611022116): the round's exemption, NULL when not recorded, no default.
    for (const [col, decl] of [['pro_rata_reserved', 'REAL'], ['pre_money', 'REAL'], ['target_cents', 'INTEGER'], ['currency', "TEXT NOT NULL DEFAULT 'USD'"],
      ['exemption', "TEXT CHECK (exemption IS NULL OR exemption IN ('506b', '506c', 'reg_cf', 'reg_s', 'other'))"]] as const) {
      if (!have.has(col)) {
        try { await env.DB.prepare(`ALTER TABLE raise_rounds ADD COLUMN ${col} ${decl}`).run(); }
        catch (e) { console.warn('[contacts] ALTER raise_rounds column failed (likely already applied)', col, e); }
      }
    }
  } catch (e) { console.warn('[contacts] raise_rounds round-manager bootstrap failed', e); }
  try {
    const info = await env.DB.prepare(`PRAGMA table_info(raise_prospects)`).all<{ name: string }>();
    const have = new Set((info.results || []).map((x) => x.name));
    // D663 (migration 442): the next step, when it is due, and the warm path.
    // D691 (migration 463): the Research directory fund a prospect is.
    // D1190 (migration 607): the amount in cents and its currency.
    for (const [col, decl] of [['close_id', 'INTEGER'], ['commit_status', 'TEXT'], ['instrument', 'TEXT'], ['next_step', 'TEXT'], ['next_step_due', 'TEXT'], ['warm_path', 'TEXT'], ['research_fund_uid', 'TEXT'], ['amount_cents', 'INTEGER'], ['currency', "TEXT NOT NULL DEFAULT 'USD'"], ['round_call_uid', 'TEXT'],
      // D6076 (migration 202612221327_6076): the commitment, apart from the indicative check.
      ['commitment_minor', 'INTEGER'], ['commitment_currency', 'TEXT'], ['commitment_file_id', 'INTEGER'], ['commitment_received_on', 'TEXT'], ['commitment_revision', 'INTEGER NOT NULL DEFAULT 0']] as const) {
      if (!have.has(col)) {
        try { await env.DB.prepare(`ALTER TABLE raise_prospects ADD COLUMN ${col} ${decl}`).run(); }
        catch (e) { console.warn('[contacts] ALTER raise_prospects column failed (likely already applied)', col, e); }
      }
    }
  } catch (e) { console.warn('[contacts] raise_prospects round-manager bootstrap failed', e); }
  // Task #32 — self-heal promoted_ref_id on an EXISTING prod contacts table
  // (CREATE TABLE IF NOT EXISTS never adds columns to a table that already
  // exists). Canonical add is migration 128; this is the runtime safety net.
  try {
    const info = await env.DB.prepare(`PRAGMA table_info(contacts)`).all<{ name: string }>();
    const have = new Set((info.results || []).map((x) => x.name));
    if (!have.has('promoted_ref_id')) {
      try { await env.DB.prepare(`ALTER TABLE contacts ADD COLUMN promoted_ref_id INTEGER`).run(); }
      catch (e) { console.warn('[contacts] ALTER promoted_ref_id failed (likely already applied)', e); }
    }
  } catch (e) { console.warn('[contacts] promoted_ref_id bootstrap failed', e); }
  // Raise Pipeline v1 — self-heal `amount` (check size) on an EXISTING
  // raise_prospects table. Canonical add is the ALTER in migration 145; this
  // PRAGMA-guarded runtime check is the reference pattern for ALTERs (see
  // documentation/architecture/GOTCHAS.md "Migrations & schema").
  try {
    const info = await env.DB.prepare(`PRAGMA table_info(raise_prospects)`).all<{ name: string }>();
    const have = new Set((info.results || []).map((x) => x.name));
    if (!have.has('amount')) {
      try { await env.DB.prepare(`ALTER TABLE raise_prospects ADD COLUMN amount REAL`).run(); }
      catch (e) { console.warn('[contacts] ALTER raise_prospects.amount failed (likely already applied)', e); }
    }
  } catch (e) { console.warn('[contacts] raise_prospects.amount bootstrap failed', e); }
  // Lead attribution — self-heal utm_json/referrer on an EXISTING contacts
  // table. Canonical add is migration 166; same PRAGMA-guarded pattern as
  // promoted_ref_id above (see documentation/architecture/GOTCHAS.md "Migrations & schema").
  try {
    const info = await env.DB.prepare(`PRAGMA table_info(contacts)`).all<{ name: string }>();
    const have = new Set((info.results || []).map((x) => x.name));
    for (const [col, decl] of [['utm_json', 'TEXT'], ['referrer', 'TEXT']] as const) {
      if (!have.has(col)) {
        try { await env.DB.prepare(`ALTER TABLE contacts ADD COLUMN ${col} ${decl}`).run(); }
        catch (e) { console.warn('[contacts] ALTER contacts column failed (likely already applied)', col, e); }
      }
    }
  } catch (e) { console.warn('[contacts] attribution bootstrap failed', e); }
  // Strength and organisation (D551) — self-heal on an EXISTING contacts table.
  // Canonical add is migration 386; same PRAGMA-guarded pattern as above.
  try {
    const info = await env.DB.prepare(`PRAGMA table_info(contacts)`).all<{ name: string }>();
    const have = new Set((info.results || []).map((x) => x.name));
    for (const [col, decl] of CONTACT_D551_COLUMNS) {
      if (!have.has(col)) {
        try { await env.DB.prepare(`ALTER TABLE contacts ADD COLUMN ${col} ${decl}`).run(); }
        catch (e) { console.warn('[contacts] ALTER contacts column failed (likely already applied)', col, e); }
      }
    }
  } catch (e) { console.warn('[contacts] strength/organization bootstrap failed', e); }
  ENSURED.set(bindingKey(env), true);
}

/**
 * Ingest a captured lead into the Contacts hub. Called from the public landing
 * subscribe handler (brand.ts) and from founder-initiated invites. Best-effort:
 * callers should not let a Contacts failure break the capture response.
 */
export async function ingestContact(
  env: Env,
  opts: {
    projectId: number; landingPageId?: number | null; email: string; name?: string | null;
    audience?: string | null; cta?: string | null; message?: string | null; source?: string | null;
    status?: string;
    /** Allowlisted utm_* map from the capturing page's querystring. */
    utm?: Record<string, string> | null;
    /** document.referrer of the capturing page. */
    referrer?: string | null;
  },
): Promise<void> {
  await ensureSchema(env);
  await prepareContactInsert(env, opts).statement.run();
}

/** D4492: the canonical contact insert, prepared for a caller’s atomic consent/audit batch. */
export function prepareContactInsert(
  env: Env,
  opts: {
    projectId: number; landingPageId?: number | null; email: string; name?: string | null;
    audience?: string | null; cta?: string | null; message?: string | null; source?: string | null;
    status?: string;
    /** Allowlisted utm_* map from the capturing page's querystring. */
    utm?: Record<string, string> | null;
    /** document.referrer of the capturing page. */
    referrer?: string | null;
    /** #11225: write nothing when this venture already has this address as this kind of contact. */
    unlessRecorded?: boolean;
  },
): { uid: string; audience: string; statement: D1PreparedStatement } {
  const audience = opts.audience && CONTACT_AUDIENCES.includes(opts.audience) ? opts.audience : 'customer';
  const uid = newUid();
  // Attribution is stored as a JSON blob rather than five columns: the set of
  // useful keys changes with whatever the founder runs campaigns on, and a
  // blob keeps that from being a migration each time. It is written only from
  // the allowlisted+clipped map the caller built, never raw request input.
  const utmJson = opts.utm && Object.keys(opts.utm).length ? JSON.stringify(opts.utm) : null;
  const email = String(opts.email).toLowerCase();
  const statement = env.DB.prepare(
    `INSERT INTO contacts (uid, project_id, audience, routed_to, name, email, cta, message, source, landing_page_id, status, utm_json, referrer, last_activity_at, created_at, updated_at)
     SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      WHERE ? = 0 OR NOT EXISTS (SELECT 1 FROM contacts WHERE project_id = ? AND LOWER(email) = ? AND audience = ?)`
  ).bind(
    uid, opts.projectId, audience, routeFor(audience),
    opts.name || null, email,
    opts.cta || null, opts.message || null, opts.source || 'landing',
    opts.landingPageId ?? null,
    opts.status && CONTACT_STATUSES.includes(opts.status) ? opts.status : 'new',
    utmJson, opts.referrer || null,
    nowIso(), nowIso(), nowIso(),
    opts.unlessRecorded ? 1 : 0, opts.projectId, email, audience,
  );
  return { uid, audience, statement };
}

/**
 * #11225 — the one contact a founder's Add or Invite is about. Someone this venture already has as this kind of contact
 * keeps their row, with its replies, tasks and promotion: blanks are filled, a `new` contact that is invited becomes
 * `invited`, and nothing else is replaced. The check and the insert are one statement, so two requests at once make one
 * row. With duplicates from before this, the newest is used, as the Raise pipeline does.
 *
 * The kind is part of the match, as in a Call for Capital: it decides where the contact goes and who may see it. The
 * public signup form does not come here: it has its own check per page, and a visitor never changes a recorded contact.
 */
async function addContactOnce(
  env: Env, opts: { projectId: number; email: string; name?: unknown; audience?: string | null; cta?: string | null; message?: string | null; source: string; status?: string },
): Promise<{ row: ContactRow | null; existing: boolean }> {
  const insert = prepareContactInsert(env, { ...opts, name: opts.name as string | null, unlessRecorded: true });
  const created = Number((await insert.statement.run()).meta?.changes ?? 0) === 1;
  const row = await env.DB.prepare('SELECT * FROM contacts WHERE project_id = ? AND LOWER(email) = ? AND audience = ? ORDER BY id DESC LIMIT 1')
    .bind(opts.projectId, opts.email, insert.audience).first<ContactRow>();
  if (created || !row) return { row, existing: false };
  const at = nowIso();
  await env.DB.prepare(
    `UPDATE contacts SET name = COALESCE(NULLIF(name, ''), ?), message = COALESCE(NULLIF(message, ''), ?),
       status = CASE WHEN status = 'new' AND ? = 'invited' THEN 'invited' ELSE status END, last_activity_at = ?, updated_at = ? WHERE id = ?`,
  ).bind(opts.name || null, opts.message || null, opts.status ?? null, at, at, row.id).run();
  return { row: await env.DB.prepare('SELECT * FROM contacts WHERE id = ?').bind(row.id).first<ContactRow>(), existing: true };
}

/** The caller's active company for this request, verified once and memoised. */
async function activeCompanyFor(c: Context<{ Bindings: Env }>, user: User): Promise<number | null> {
  const cached = (c as any).get?.(ACTIVE_COMPANY_KEY);
  if (cached !== undefined) return cached as number | null;
  const id = await resolveActiveCompany(c.env, user, c.req.header(ACTIVE_COMPANY_HEADER));
  (c as any).set?.(ACTIVE_COMPANY_KEY, id);
  return id;
}
const ACTIVE_COMPANY_KEY = '__activeCompanyId';

/**
 * Generic Contacts: founder-owned ids narrowed to the active company, or all
 * non-pipeline contacts for staff. D1191's raise-* branch instead unions owned
 * ventures with accepted editor memberships, and never gives staff `all`.
 *
 * Company scoping, stage 3. This is the one surface in the rollout that is not
 * a project LOADER — it is the id list twenty-one handlers filter by, so
 * narrowing it here scopes all of them at once and no handler changes shape.
 *
 * `'all'` is admin and stays unscoped, exactly as `companyScope` leaves admin
 * unscoped. The array branch is the ownership path, and it is the only place
 * the company rule may apply: `projects.company_id` is the FOUNDER's company,
 * an id no other role's own firm can ever equal.
 *
 * Filtered in code with `projectInActiveCompany` rather than in the SQL so it
 * cannot drift from the loaders the other four files use — one predicate,
 * one meaning, tested against the SQL clause it mirrors.
 *
 * NOTE ON THE LAB. `requireRaiseUser` admits an ACTIVE Spin-Out Lab member
 * (role `exploring`, `spinout_lab_active = 1`) to the raise workflow. They
 * reach this function through the array branch like any other owner, so their
 * projects narrow by company the same way — which is correct, and touches
 * nothing inside the Lab itself.
 */
async function ownedProjectScope(c: Context<{ Bindings: Env }>, user: User): Promise<'all' | number[]> {
  if (/\/raise-(?:prospects|round|closes|pro-rata|updates)(?:\/|$)/.test(capitalRequestPath(c.req.path))) {
    if (capitalStaff(user) || capitalInvestor(user)) return [];
    const rows = user.founder_id && capitalOwner({ id: 0, founder_id: user.founder_id }, user)
      ? await c.env.DB.prepare('SELECT id, company_id FROM projects WHERE founder_id = ? AND deleted_at IS NULL')
        .bind(user.founder_id).all<{ id: number; company_id: number | null }>() : { results: [] };
    if ((rows as { success?: boolean }).success === false || !Array.isArray(rows.results)) throw new CapitalAccessError(503, 'capital_access_unreadable', 'Venture access could not be checked. Try again.');
    const companyId = await activeCompanyFor(c, user);
    const own = (rows.results || []).filter(project => projectInActiveCompany(companyId, project)).map(project => Number(project.id));
    // Owner: round/tranche/pro-rata settings and sending updates. The owner
    // confirmed co-founders may record each investor's commitment fields.
    const ownerOnly = c.req.method === 'DELETE' || (c.req.method !== 'GET' && /\/raise-(?:round|closes|pro-rata|updates)(?:\/|$)/.test(capitalRequestPath(c.req.path)));
    if (ownerOnly) return own;
    // Owner-seeded memberships cannot undo that owner's company selection.
    // Memberships in somebody else's venture still ignore unrelated companies.
    const ownedIds = new Set(rows.results.map(project => Number(project.id)));
    const members = (await capitalMemberProjectIds(c.env, user)).filter(id => !ownedIds.has(id));
    return [...new Set([...own, ...members])];
  }
  if (isAdmin(user)) return 'all';
  if (!user.founder_id) return [];
  const rows = await c.env.DB.prepare(
    'SELECT id, company_id FROM projects WHERE founder_id = ? AND deleted_at IS NULL',
  ).bind(user.founder_id).all<{ id: number; company_id: number | null }>();
  const companyId = await activeCompanyFor(c, user);
  return (rows.results || [])
    .filter((x) => projectInActiveCompany(companyId, x))
    .map((x) => Number(x.id));
}

/**
 * Raise-pipeline auth. Founders own the raise workflow, but ACTIVE Spin-Out
 * Lab members (role `exploring` + spinout_lab_active=1) run their Week-4
 * raise through the lab Capital page too. Safe because every raise handler
 * scopes by ownedProjectScope(), which keys off founder_id — an explorer only
 * ever sees their own projects. Role alone is NOT enough: `exploring` is also
 * the pre-admission holding role, and those accounts must not get the lab
 * exception (mirrors advisors.ts).
 */
async function requireRaiseUser(c: Context<{ Bindings: Env }>): Promise<User> {
  const user = await requireAuth(c);
  if (user.role === 'admin' || holdsLicence(user, 'founder')) return user;
  if (user.role === 'exploring' && Number((user as any).spinout_lab_active ?? 0) === 1) return user;
  if (!capitalInvestor(user) && (await capitalMemberProjectIds(c.env, user)).length > 0) return user;
  throw new Error('Forbidden');
}

async function loadOwned(c: Context<{ Bindings: Env }>, uid: string, user: User): Promise<ContactRow | 'notfound' | 'forbidden'> {
  if (await capitalRestricted(c, user)) {
    const privateContact = await c.env.DB.prepare(
      "SELECT 1 FROM contacts c WHERE c.uid = ? AND (c.audience = 'investor' OR c.promoted_to = 'raise' OR EXISTS (SELECT 1 FROM raise_prospects p WHERE p.contact_id = c.id))",
    ).bind(uid).first();
    if (privateContact) return 'forbidden';
  }
  const row = await c.env.DB.prepare('SELECT * FROM contacts WHERE uid = ?').bind(uid).first<ContactRow>();
  if (!row) return 'notfound';
  if (isAdmin(user)) return row;
  const scope = await ownedProjectScope(c, user);
  if (scope === 'all' || (Array.isArray(scope) && scope.includes(row.project_id))) return row;
  return 'forbidden';
}

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/** Non-negative finite number or null — check sizes / round targets. */
function normAmount(v: unknown): number | null {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/**
 * Resolve which project a raise-round/update call targets.
 * - explicit project_id → must be in the founder's scope ('forbidden' if not);
 * - omitted + founder owns exactly one project → that project;
 * - omitted + founder owns none → null (caller returns an empty result);
 * - omitted + multiple projects, or admin ('all') → 'ambiguous' (400).
 */
function resolveProjectId(scope: 'all' | number[], pidRaw: string | undefined | null):
  number | null | 'ambiguous' | 'forbidden' {
  if (pidRaw !== undefined && pidRaw !== null && pidRaw !== '') {
    const pid = Number(pidRaw);
    if (!Number.isFinite(pid)) return 'ambiguous';
    if (scope !== 'all' && !scope.includes(pid)) return 'forbidden';
    return pid;
  }
  if (scope === 'all') return 'ambiguous';
  if (scope.length === 0) return null;
  if (scope.length === 1) return scope[0];
  return 'ambiguous';
}

/**
 * Create a raise prospect and (when an email is present) create-or-link the
 * underlying Contacts-hub row — the reverse direction of /:uid/promote, so a
 * form/CSV-created prospect still has a real contact record behind it and a
 * later promote of that contact short-circuits on promoted_ref_id instead of
 * duplicating the prospect. Returns 'duplicate' when the project already
 * tracks a prospect with this email, 'invalid' on bad input.
 */
export async function createProspect(
  env: Env,
  projectId: number,
  input: { name?: unknown; email?: unknown; firm?: unknown; amount?: unknown; stage?: unknown; notes?: unknown; commit_status?: unknown; check_minor?: number; currency?: string },
  auditUserId?: number,
): Promise<{ prospect: any } | 'duplicate' | 'invalid'> {
  const name = input.name ? String(input.name).trim().slice(0, 200) : null;
  const email = input.email ? String(input.email).trim().toLowerCase() : null;
  if (email && !EMAIL_RE.test(email)) return 'invalid';
  if (!name && !email) return 'invalid';
  const firm = input.firm ? String(input.firm).trim().slice(0, 200) : null;
  const notes = input.notes ? String(input.notes).slice(0, 4000) : null;
  // D10474 (#10474): an indicative check arrives as whole minor units with its currency (the Pipeline import).
  // It is stored in the typed `amount_cents` and `currency` (migration 607), and `amount` keeps its major units in
  // step for the readers of the old column. Every other caller sends `amount` and no currency, as before.
  const checkExp = input.check_minor != null ? exponentOf(input.currency) : null;
  if (input.check_minor != null && (checkExp == null || !Number.isSafeInteger(input.check_minor) || input.check_minor < 0)) return 'invalid';
  const typedCurrency = input.currency != null ? (exponentOf(input.currency) != null ? String(input.currency) : null) : null;
  if (input.currency != null && typedCurrency == null) return 'invalid';
  const amount = checkExp != null ? Number(input.check_minor) / 10 ** checkExp : normAmount(input.amount);
  const stage = typeof input.stage === 'string' && RAISE_STAGES.includes(input.stage) ? input.stage : 'to_contact';

  if (email) {
    const dup = await env.DB.prepare('SELECT id FROM raise_prospects WHERE project_id = ? AND email = ?')
      .bind(projectId, email).first<{ id: number }>();
    if (dup) return 'duplicate';
  }

  const uid = newUid();
  const commitStatus = stage === 'committed' && COMMIT_STATUSES.includes(String(input.commit_status)) ? String(input.commit_status) : null;
  const insert = typedCurrency == null
    ? env.DB.prepare(
      `INSERT INTO raise_prospects (uid, project_id, contact_id, name, email, firm, stage, amount, notes, commit_status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(uid, projectId, null, name, email, firm, stage, amount, notes, commitStatus, nowIso(), nowIso())
    : env.DB.prepare(
      `INSERT INTO raise_prospects (uid, project_id, contact_id, name, email, firm, stage, amount, currency, notes, commit_status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(uid, projectId, null, name, email, firm, stage, amount, typedCurrency, notes, commitStatus, nowIso(), nowIso());
  // D10474: migration 607's insert trigger copies `amount * 100` into `amount_cents`, which is wrong for a currency
  // without two decimals; the exact minor units are written after it, in the same batch.
  const cents = checkExp != null
    ? [env.DB.prepare('UPDATE raise_prospects SET amount_cents = ? WHERE uid = ? AND project_id = ?').bind(input.check_minor, uid, projectId)]
    : [];
  // D1191: the legacy writer's new actor audit cannot fail after committing
  // its prospect. Other callers keep their existing writer-specific audit.
  let res;
  if (auditUserId == null) res = cents.length ? (await env.DB.batch([insert, ...cents]))[0] : await insert.run();
  else {
    try {
      [res] = await env.DB.batch([
        insert,
        ...cents,
        env.DB.prepare("INSERT INTO activity_logs (project_id, user_id, entity_type, entity_id, action, details, actor) SELECT ?, ?, 'raise.capital-relationships', CAST(id AS TEXT), 'prospect_created', 'Investor prospect added', ? FROM raise_prospects WHERE uid = ? AND project_id = ?")
          .bind(projectId, auditUserId, `user:${auditUserId}`, uid, projectId),
      ]);
    } catch { throw new CapitalAccessError(503, 'capital_write_unavailable', 'The investor could not be saved. Try again.'); }
  }
  const prospectId = lastInsertId(res);
  let contactId: number | null = null;

  if (email) {
    // Contacts is the relationship hub — reuse an existing row for this
    // project+email, otherwise ingest a fresh investor contact. Only claim the
    // promoted link when it is unclaimed (never clobber e.g. a discovery link).
    let contact = await env.DB.prepare(
      'SELECT * FROM contacts WHERE project_id = ? AND email = ? ORDER BY id DESC LIMIT 1',
    ).bind(projectId, email).first<ContactRow>();
    if (!contact) {
      await ingestContact(env, { projectId, email, name, audience: 'investor', source: 'raise', status: 'qualified' });
      contact = await env.DB.prepare(
        'SELECT * FROM contacts WHERE project_id = ? AND email = ? ORDER BY id DESC LIMIT 1',
      ).bind(projectId, email).first<ContactRow>();
    }
    if (contact) {
      contactId = contact.id;
      if (contact.promoted_ref_id == null) {
        await env.DB.prepare(
          `UPDATE contacts SET promoted_to='raise', promoted_ref_id=?, status='qualified', last_activity_at=?, updated_at=?
            WHERE id=? AND promoted_ref_id IS NULL`,
        ).bind(prospectId, nowIso(), nowIso(), contact.id).run();
      }
      await env.DB.prepare('UPDATE raise_prospects SET contact_id=?, updated_at=? WHERE id=?')
        .bind(contact.id, nowIso(), prospectId).run();
    }
  }

  const prospect = await env.DB.prepare('SELECT * FROM raise_prospects WHERE id = ?').bind(prospectId).first<any>();
  return { prospect: prospect || { id: prospectId, project_id: projectId, contact_id: contactId, name, email, firm, stage, amount, notes } };
}

/**
 * #4611 finding 8 — THE PROJECT FILTER RUNS BEFORE THE PAGE, AND THE COUNTS
 * ARE NOT THE PAGE'S.
 *
 * This handler used to answer one bounded page — `LIMIT 500`, no cursor — and
 * build `counts` by walking that page. `FounderNetworkRelationships` then threw
 * away every row whose `project_id` was not the selected startup. So the
 * relationship book of a founder whose account holds more than 500 contacts
 * showed whichever of the selected startup's contacts happened to fall inside
 * the newest 500 ACROSS ALL their startups, and the stat block above it counted
 * that accident. A founder with 600 contacts on startup A and 40 on startup B
 * could open B's book and be told it was empty.
 *
 * Three things change, and they are separable:
 *
 * 1. `project_id` IS A SERVER FILTER NOW, applied inside `where` — so inside
 *    the authorized scope and before `LIMIT`. An id outside the caller's scope
 *    is refused as `project_not_authorized`, in the same words whether the
 *    project belongs to somebody else or does not exist, so the refusal
 *    confirms nothing.
 * 2. `counts` AND `total` COME FROM THEIR OWN AGGREGATE over the whole filtered
 *    set, never from `items`. They do not move when the page does. `counts` is
 *    per audience, as before; `total` is every row the filter matches.
 * 3. CONTINUATION, through #4701's own `util/keyset.ts` rather than a second
 *    cursor format: `limit` (`listLimit`, default and maximum 200) and an
 *    opaque `cursor`, with `next_cursor` and `has_more` in the response. The
 *    cursor is keyset, not an offset — `(sort key, id)` against the same
 *    `COALESCE(last_activity_at, created_at) DESC, id DESC` order — so a row
 *    written between two page reads cannot shift the window and hide a
 *    contact. `id DESC` is new and is what makes that order TOTAL: the sort
 *    key alone is not unique, and a non-total order has no keyset cursor.
 *    A malformed cursor is `decodeCursor`'s 400, never a silent restart at
 *    page one.
 *
 * The 500 that was here was never a page size; it was the cap standing in for
 * paging. The response keeps `items` and `counts` where they were, so a caller
 * that reads neither the cursor nor the total behaves as before within the
 * first page — it just no longer gets 500 rows at once.
 */
export const CONTACTS_PAGE_DEFAULT = LIST_PAGE_DEFAULT;

/** The page's last row as the cursor for the next one: its sort key, then its id. */
export function contactsCursor(row: { last_activity_at?: string | null; created_at?: string | null; id: number } | undefined): string | null {
  if (!row) return null;
  return encodeCursor([String(row.last_activity_at || row.created_at || ''), Number(row.id)]);
}

// GET /api/contacts — founder inbox (filter by audience / status / routed_to /
// project_id), one keyset page at a time, with whole-scope counts beside it.
r.get('/', async (c) => {
  try {
    const user = await requireRole(c, 'founder');
    await ensureSchema(c.env);
    const scope = await ownedProjectScope(c, user);
    // Filters are qualified with the `c.` alias — the leads query LEFT JOINs
    // landing_pages, which shares the project_id and audience column names.
    let where = '1=1';
    const params: any[] = [];
    if (await capitalRestricted(c, user)) where += " AND c.audience != 'investor' AND COALESCE(c.promoted_to, '') != 'raise' AND NOT EXISTS (SELECT 1 FROM raise_prospects p WHERE p.contact_id = c.id)";
    if (scope !== 'all') {
      if (scope.length === 0) return c.json({ items: [], counts: {}, total: 0, has_more: false, next_cursor: null, scope: 'authorized projects' });
      where += ' AND c.project_id IN (SELECT value FROM json_each(?))';
      params.push(jsonList(scope));
    }
    // THE PROJECT FILTER, INSIDE THE AUTHORIZED SCOPE AND BEFORE THE LIMIT.
    // `scope` has already narrowed `where` to projects this caller may read,
    // so this only narrows further; an id outside it is refused rather than
    // quietly widening or quietly emptying the page.
    const projectRaw = c.req.query('project_id');
    let projectId: number | null = null;
    if (projectRaw != null && String(projectRaw).trim() !== '') {
      projectId = Number(projectRaw);
      if (!Number.isSafeInteger(projectId) || projectId < 1) return c.json({ error: 'project_invalid', detail: 'Give project_id as a whole number.' }, 400);
      if (scope !== 'all' && !scope.includes(projectId)) return c.json({ error: 'project_not_authorized', detail: 'That startup is not one you can read contacts for.' }, 403);
      where += ' AND c.project_id = ?';
      params.push(projectId);
    }
    const audience = c.req.query('audience');
    const status = c.req.query('status');
    const routed = c.req.query('routed_to');
    if (audience) { where += ' AND c.audience = ?'; params.push(audience); }
    if (status) { where += ' AND c.status = ?'; params.push(status); }
    if (routed) { where += ' AND c.routed_to = ?'; params.push(routed); }

    // THE AGGREGATE IS ITS OWN STATEMENT, over `where` without the cursor, so
    // neither the total nor the per-audience counts change when the page does.
    // It runs before the page: a caller reading only page two still gets the
    // whole scope's counts, which is the acceptance criterion.
    const totals = await c.env.DB.prepare(
      `SELECT c.audience AS audience, COUNT(*) AS n FROM contacts c WHERE ${where} GROUP BY c.audience`,
    ).bind(...params).all<{ audience: string | null; n: number }>();
    const counts: Record<string, number> = {};
    let total = 0;
    for (const row of totals.results || []) {
      const n = Number(row.n || 0);
      total += n;
      if (row.audience) counts[row.audience] = n;
    }

    const limit = listLimit(c.req.query('limit'));
    // `decodeCursor` THROWS A 400 Response for a malformed cursor rather than
    // reading it as the first page — #4701's rule, and the one that keeps a
    // paginated walk from silently restarting at page one for ever.
    const from = decodeCursor(c.req.query('cursor'), 2);
    const page = params.slice();
    let keyset = '';
    if (from) {
      // Strictly after the cursor row in `(key DESC, id DESC)`: an earlier key,
      // or the same key with a lower id. Bound, never interpolated.
      keyset = ' AND (COALESCE(c.last_activity_at, c.created_at) < ? OR (COALESCE(c.last_activity_at, c.created_at) = ? AND c.id < ?))';
      page.push(String(from[0]), String(from[0]), Number(from[1]));
    }

    // LEFT JOIN the source landing page so destination pages can show WHICH
    // template a lead signed up through ("Inbound leads · Brand & Pages").
    // Manually-added / invited contacts have no landing_page_id and come back
    // with NULL attribution — the UI treats that as "added directly".
    // THE FOLLOW-UP ROLLUP (D551), in this one statement rather than one read
    // per contact: the next open task's due date, how many tasks are open,
    // and when the last reply was logged. A contact with none of them comes
    // back with NULL / 0, which the pages read as "Not recorded" / "none open".
    // `limit + 1` rows asked for, `limit` returned: the extra row is how
    // `has_more` is known without a second count, and it is dropped below.
    const rows = await c.env.DB.prepare(
      `SELECT c.*, lp.template_kit AS landing_template_kit, lp.name AS landing_page_name,
              ct.next_task_due AS next_task_due, COALESCE(ct.open_tasks, 0) AS open_tasks,
              cr.last_reply_at AS last_reply_at
         FROM contacts c
         LEFT JOIN landing_pages lp ON lp.id = c.landing_page_id
         LEFT JOIN (SELECT contact_id,
                           MIN(CASE WHEN TRIM(COALESCE(due_date, '')) <> '' THEN due_date END) AS next_task_due,
                           COUNT(*) AS open_tasks
                      FROM contact_tasks WHERE done = 0 GROUP BY contact_id) ct ON ct.contact_id = c.id
         LEFT JOIN (SELECT contact_id, MAX(created_at) AS last_reply_at
                      FROM contact_replies GROUP BY contact_id) cr ON cr.contact_id = c.id
        WHERE ${where}${keyset}
        ORDER BY COALESCE(c.last_activity_at, c.created_at) DESC, c.id DESC LIMIT ?`
    ).bind(...page, limit + 1).all<ContactRow & { landing_template_kit: string | null; landing_page_name: string | null }>();
    const { rows: items, hasMore } = trimPage(
      (rows.results || []) as (ContactRow & { landing_template_kit: string | null; landing_page_name: string | null })[],
      limit,
    );
    return c.json({
      items,
      counts,
      // EXPLICIT SCOPES, which is the other half of the finding: `total` and
      // `counts` are the whole filtered set and `items.length` is this page.
      // A reader that prints one as the other is printing a page count under a
      // whole-collection label, which is what the audit found on three screens.
      total,
      page_size: items.length,
      has_more: hasMore,
      next_cursor: hasMore ? contactsCursor(items[items.length - 1]) : null,
      limit,
      scope: projectId != null ? 'one project' : scope === 'all' ? 'every project' : 'authorized projects',
    });
  } catch (e) { return mapError(c, e); }
});

// POST /api/contacts — founder manually adds a contact (own project)
r.post('/', async (c) => {
  try {
    const user = await requireRole(c, 'founder');
    await ensureSchema(c.env);
    const body = await c.req.json().catch(() => ({} as any));
    if (await capitalRestricted(c, user) && body.audience === 'investor') return c.json({ detail: 'Staff cannot change the investor pipeline.', code: 'admin_read_only' }, 403);
    const projectId = Number(body.project_id);
    const email = String(body.email || '').trim().toLowerCase();
    if (!Number.isFinite(projectId) || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      return c.json({ detail: 'project_id and a valid email are required' }, 400);
    }
    const scope = await ownedProjectScope(c, user);
    if (scope !== 'all' && !scope.includes(projectId)) return c.json({ detail: 'Forbidden' }, 403);
    const { row, existing } = await addContactOnce(c.env, {
      projectId, email, name: body.name, audience: body.audience,
      cta: body.cta, message: body.message, source: body.source || 'manual',
    });
    return existing ? c.json({ ...row, existing: true }) : c.json(row, 201);
  } catch (e) { return mapError(c, e); }
});

// POST /api/contacts/invite — founder sends an invitation (creates an 'invited'
// contact, or uses the one already there (#11225), AND delivers a real invitation email). Delivery failures are surfaced
// explicitly via `email_sent`/`email_error` on the response — never swallowed —
// while the contact row is still created so the founder can retry from the hub.
r.post('/invite', async (c) => {
  try {
    const user = await requireRole(c, 'founder');
    await ensureSchema(c.env);
    const body = await c.req.json().catch(() => ({} as any));
    // D6052 (#6052): a raise prospect is invited through this same path.
    if (body.prospect_id != null) return await invitePipelineProspect(c, user, body);
    if (await capitalRestricted(c, user) && body.audience === 'investor') return c.json({ detail: 'Staff cannot change the investor pipeline.', code: 'admin_read_only' }, 403);
    const projectId = Number(body.project_id);
    const email = String(body.email || '').trim().toLowerCase();
    if (!Number.isFinite(projectId) || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      return c.json({ detail: 'project_id and a valid email are required' }, 400);
    }
    const scope = await ownedProjectScope(c, user);
    if (scope !== 'all' && !scope.includes(projectId)) return c.json({ detail: 'Forbidden' }, 403);
    const message = body.message ? String(body.message).slice(0, 2000) : '';
    const { row, existing } = await addContactOnce(c.env, {
      projectId, email, name: body.name, audience: body.audience,
      cta: 'invite', message: message || null, source: 'invite', status: 'invited',
    });

    // Deliver the invitation email. The founder is the sender (Reply-To) so the
    // recipient's reply reaches them directly; From stays on noreply@axal.vc.
    const project = await c.env.DB.prepare('SELECT name FROM projects WHERE id = ?').bind(projectId).first<{ name: string }>();
    const link = c.env.APP_URL || c.env.PUBLIC_BASE_URL || 'https://axal.vc';
    let emailSent = false;
    let emailError: string | null = null;
    try {
      emailSent = await sendContactInviteEmail(
        c.env, email, row?.name || body.name || '', user.name || 'Axal StudioOS',
        user.email || '', project?.name || '', link, message,
      );
      if (!emailSent) emailError = 'Email provider is not configured or rejected the message';
    } catch (e: any) {
      emailError = e?.message || 'Unknown error sending invite email';
    }
    // Only stamp the activity log once the invite has actually gone out, so the
    // contact history never claims a delivery that failed.
    if (emailSent && row) {
      await c.env.DB.prepare('INSERT INTO contact_replies (contact_id, direction, body, created_by, created_at) VALUES (?, ?, ?, ?, ?)')
        .bind(row.id, 'outbound', message ? `Invitation email sent:\n${message}` : 'Invitation email sent.', user.id, nowIso()).run();
      await c.env.DB.prepare('UPDATE contacts SET last_activity_at=?, updated_at=? WHERE id=?').bind(nowIso(), nowIso(), row.id).run();
    }
    return c.json({ ...row, ...(existing ? { existing: true } : {}), email_sent: emailSent, ...(emailError ? { email_error: emailError } : {}) }, existing ? 200 : 201);
  } catch (e) { return mapError(c, e); }
});

/**
 * D6052 (#6052): invite a raise prospect who has no Axal account. The venture's founder only (D1191 keeps
 * staff and support sessions out of the investor pipeline). The address is the prospect's own; one typed here
 * fills a prospect that has none and never replaces one it has. Each attempt writes one
 * `raise_prospect_invites` row (who invited whom) and one `activity_logs` row in a single batch. A sent
 * invitation blocks another for the same prospect for PROSPECT_INVITE_GAP_HOURS; the `contact_invite_send`
 * bucket (middleware/rateLimit.ts) caps the route per founder. Nobody joins a call's audience here.
 */
async function invitePipelineProspect(c: Context<{ Bindings: Env }>, user: User, body: any): Promise<Response> {
  if (await capitalRestricted(c, user)) return refuse(c, 403, { code: 'admin_read_only', message: 'Staff cannot change the investor pipeline.' });
  const projectId = Number(body.project_id), prospectId = Number(body.prospect_id);
  if (!Number.isSafeInteger(projectId) || projectId <= 0 || !Number.isSafeInteger(prospectId) || prospectId <= 0) {
    return refuse(c, 400, { code: 'invalid_prospect', message: 'Choose a venture and an investor from its pipeline.' });
  }
  const scope = await ownedProjectScope(c, user);
  const project = await c.env.DB.prepare('SELECT id, name, founder_id FROM projects WHERE id = ? AND deleted_at IS NULL')
    .bind(projectId).first<{ id: number; name: string | null; founder_id: number | null }>();
  if (!project || (scope !== 'all' && !scope.includes(projectId))) return refuse(c, 404, { code: 'project_not_found', message: 'That venture is not yours.' });
  if (!canInviteProspect(user, project)) return refuse(c, 403, { code: 'invite_role_refused', message: INVITE_ROLE_REASON });
  const prospect = await c.env.DB.prepare('SELECT id, name, email, contact_id FROM raise_prospects WHERE id = ? AND project_id = ?')
    .bind(prospectId, projectId).first<{ id: number; name: string | null; email: string | null; contact_id: number | null }>();
  if (!prospect) return refuse(c, 404, { code: 'prospect_not_found', message: 'That investor is not in this venture’s pipeline.' });
  const recorded = String(prospect.email || '').trim().toLowerCase();
  const typed = String(body.email || '').trim().toLowerCase();
  if (recorded && typed && typed !== recorded) {
    return refuse(c, 409, { code: 'prospect_email_differs', message: 'The pipeline holds another address for this investor. Change it there first.' });
  }
  const email = recorded || typed;
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return refuse(c, 400, { code: 'email_required', message: 'Type the investor’s email address.' });
  const verified = await c.env.DB.prepare("SELECT 1 FROM users WHERE LOWER(email) = ? AND role = 'investor' AND is_active = 1 AND kyc_status = 'approved' LIMIT 1").bind(normalizeEmail(email)).first();
  if (verified) return refuse(c, 409, { code: 'already_on_axal', message: 'This investor is already verified on Axal. Choose them from your pipeline.' });
  const at = nowIso();
  const recent = await c.env.DB.prepare('SELECT invited_at FROM raise_prospect_invites WHERE prospect_id = ? AND email_sent = 1 AND datetime(invited_at) > datetime(?) ORDER BY invited_at DESC LIMIT 1')
    .bind(prospectId, inviteCutoff(at)).first<{ invited_at: string }>();
  if (recent) {
    return refuse(c, 429, { code: 'invite_recent', message: `This investor was invited in the last ${PROSPECT_INVITE_GAP_HOURS} hours. Try again later.`, extra: { invited_at: recent.invited_at } });
  }

  if (!recorded) await c.env.DB.prepare("UPDATE raise_prospects SET email = ?, updated_at = ? WHERE id = ? AND project_id = ? AND (email IS NULL OR TRIM(email) = '')").bind(email, at, prospectId, projectId).run();
  let contact = prospect.contact_id == null ? null
    : await c.env.DB.prepare('SELECT * FROM contacts WHERE id = ? AND project_id = ?').bind(prospect.contact_id, projectId).first<ContactRow>();
  if (contact) {
    if (contact.status === 'new') await c.env.DB.prepare("UPDATE contacts SET status = 'invited', updated_at = ? WHERE id = ?").bind(at, contact.id).run();
  } else {
    const created = prepareContactInsert(c.env, { projectId, email, name: prospect.name, audience: 'investor', cta: 'invite', source: 'invite', status: 'invited' });
    await created.statement.run();
    contact = await c.env.DB.prepare('SELECT * FROM contacts WHERE uid = ?').bind(created.uid).first<ContactRow>();
    if (contact) await c.env.DB.prepare('UPDATE raise_prospects SET contact_id = ? WHERE id = ? AND contact_id IS NULL').bind(contact.id, prospectId).run();
  }

  const message = body.message ? String(body.message).slice(0, 2000) : '';
  const link = c.env.APP_URL || c.env.PUBLIC_BASE_URL || 'https://axal.vc';
  let emailSent = false;
  let emailError: string | null = null;
  try {
    emailSent = await sendContactInviteEmail(c.env, email, prospect.name || '', user.name || 'Axal StudioOS', user.email || '', project.name || '', link, message);
    if (!emailSent) emailError = 'Email provider is not configured or rejected the message';
  } catch (e: any) {
    emailError = e?.message || 'Unknown error sending invite email';
  }
  const uid = newUid();
  const statements = [
    c.env.DB.prepare('INSERT INTO raise_prospect_invites (uid, project_id, prospect_id, contact_id, email, invited_by, invited_at, email_sent) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(uid, projectId, prospectId, contact?.id ?? null, email, user.id, at, emailSent ? 1 : 0),
    c.env.DB.prepare('INSERT INTO activity_logs (action, details, actor, user_id, project_id, entity_type, entity_id) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind('raise_prospect_invited', JSON.stringify({ invite_uid: uid, prospect_id: prospectId, email_sent: emailSent }), await hashEmail(user.email || ''), user.id, projectId, 'raise_prospect', String(prospectId)),
  ];
  if (emailSent && contact) {
    statements.push(
      c.env.DB.prepare('INSERT INTO contact_replies (contact_id, direction, body, created_by, created_at) VALUES (?, ?, ?, ?, ?)')
        .bind(contact.id, 'outbound', message ? `Invitation email sent:\n${message}` : 'Invitation email sent.', user.id, at),
      c.env.DB.prepare('UPDATE contacts SET last_activity_at = ?, updated_at = ? WHERE id = ?').bind(at, at, contact.id),
    );
  }
  await c.env.DB.batch(statements);
  return c.json({ ...(contact || {}), email_sent: emailSent, ...(emailError ? { email_error: emailError } : {}),
    invite: { uid, prospect_id: prospectId, invited_at: emailSent ? at : null, email_sent: emailSent } }, 201);
}

// GET /api/contacts/raise-prospects/invites?project_id= — D6052 (#6052): each prospect's invitation state
// for the Call for Capital's audience step, and whether this viewer may invite. Registered before
// /raise-prospects/:id so the static segment wins. Returns no address.
r.get('/raise-prospects/invites', async (c) => {
  try {
    const user = await requireRaiseUser(c);
    await ensureSchema(c.env);
    const raw = c.req.query('project_id') || '';
    if (!/^[1-9][0-9]{0,9}$/.test(raw)) return refuse(c, 400, { code: 'invalid_project', message: 'Choose a venture.' });
    const projectId = Number(raw);
    const scope = await ownedProjectScope(c, user);
    if (scope !== 'all' && !scope.includes(projectId)) return refuse(c, 404, { code: 'project_not_found', message: 'That venture is not yours.' });
    const project = await c.env.DB.prepare('SELECT founder_id FROM projects WHERE id = ? AND deleted_at IS NULL').bind(projectId).first<{ founder_id: number | null }>();
    if (!project) return refuse(c, 404, { code: 'project_not_found', message: 'That venture is not yours.' });
    const allowed = canInviteProspect(user, project) && !(await capitalRestricted(c, user));
    return c.json({ can_invite: allowed, reason: allowed ? null : INVITE_ROLE_REASON, gap_hours: PROSPECT_INVITE_GAP_HOURS,
      items: await prospectInviteStates(c.env, projectId, nowIso()) });
  } catch (e) { return mapError(c, e); }
});

// GET /api/contacts/raise-prospects — investor raise pipeline (own projects).
// Registered BEFORE /:uid so the static segment wins the Hono route match.
r.get('/raise-prospects', async (c) => {
  try {
    const user = await requireRaiseUser(c);
    await ensureSchema(c.env);
    const scope = await ownedProjectScope(c, user);
    let where = '1=1';
    const params: any[] = [];
    if (scope !== 'all') {
      if (scope.length === 0) return c.json({ items: [], stages: RAISE_STAGES });
      where += ' AND project_id IN (SELECT value FROM json_each(?))';
      params.push(jsonList(scope));
    }
    const pid = c.req.query('project_id');
    if (pid) { where += ' AND project_id = ?'; params.push(Number(pid)); }
    const rows = await c.env.DB.prepare(
      `SELECT * FROM raise_prospects WHERE ${where} ORDER BY updated_at DESC LIMIT 500`,
    ).bind(...params).all<any>();
    // D6076: what a commitment dialog opened on this row sends back, so a stale save is refused.
    const items: any[] = (rows.results || []).map((p) => ({ ...p, commitment_token: commitmentToken(p) }));
    // D6077 (#6077): a one-venture read also carries each investor's Fit, Source
    // (`via_call`) and last contact, derived as the Cycle table derives them, so
    // Pipeline can filter and sort on them. The venture is the one the scoped
    // rows came from; a read across ventures is not enriched ('not_read'). A
    // failure leaves the prospects readable and says so ('unreadable').
    const { prospectSignals } = await import('../services/raiseCycle');
    const { roundCallsEnabled } = await import('../services/roundCallPolicy');
    let signals: 'ok' | 'not_read' | 'unreadable' = 'not_read';
    if (pid && items.length) {
      try {
        const by = await prospectSignals(c.env, Number(items[0].project_id));
        for (const it of items) Object.assign(it, by.get(Number(it.id)) ?? { fit: 'not_recorded', via_call: false, last_contact: null });
        signals = 'ok';
      } catch { signals = 'unreadable'; }
    } else if (pid) signals = 'ok';
    return c.json({ items, stages: RAISE_STAGES, signals, round_calls: roundCallsEnabled(c.env) });
  } catch (e) { return mapError(c, e); }
});

// PUT /api/contacts/raise-prospects/:id — update stage / notes / firm / name.
r.put('/raise-prospects/:id', async (c) => {
  try {
    const user = await requireRaiseUser(c);
    await ensureSchema(c.env);
    const id = Number(c.req.param('id'));
    const ref = await c.env.DB.prepare('SELECT id, project_id FROM raise_prospects WHERE id = ?').bind(id).first<{ id: number; project_id: number }>();
    if (!ref) return c.json({ detail: 'Not found' }, 404);
    const scope = await ownedProjectScope(c, user);
    if (scope !== 'all' && !scope.includes(Number(ref.project_id))) return c.json({ detail: 'Forbidden' }, 403);
    const body = await c.req.json().catch(() => ({} as any));
    const { updateLegacyProspect } = await import('../services/raiseProspectWriters');
    return c.json(await updateLegacyProspect(c.env, { projectId: ref.project_id, userId: user.id, prospectId: id, body }));
  } catch (e) { return mapError(c, e); }
});

// POST /api/contacts/raise-prospects — add an investor prospect directly from
// the pipeline (form). Creates-or-links the underlying Contacts-hub row.
r.post('/raise-prospects', async (c) => {
  try {
    const user = await requireRaiseUser(c);
    await ensureSchema(c.env);
    const body = await c.req.json().catch(() => ({} as any));
    const projectId = Number(body.project_id);
    if (!Number.isFinite(projectId)) return c.json({ detail: 'project_id is required' }, 400);
    const scope = await ownedProjectScope(c, user);
    if (scope !== 'all' && !scope.includes(projectId)) return c.json({ detail: 'Forbidden' }, 403);
    const { addLegacyProspect } = await import('../services/raiseProspectWriters');
    const out = await addLegacyProspect(c.env, { projectId, userId: user.id, body });
    if (out === 'invalid') return c.json({ detail: 'A name or a valid email is required' }, 400);
    if (out === 'duplicate') return c.json({ detail: 'This project already tracks a prospect with that email' }, 409);
    return c.json(out.prospect, 201);
  } catch (e) { return mapError(c, e); }
});

// POST /api/contacts/raise-prospects/import — CSV import (parsed client-side).
// Rows are capped at 50 per request (each row costs several D1 calls; the SPA
// chunks bigger files). Per-row failures are reported, never silently dropped.
r.post('/raise-prospects/import', async (c) => {
  try {
    const user = await requireRaiseUser(c);
    await ensureSchema(c.env);
    const body = await c.req.json().catch(() => ({} as any));
    const projectId = Number(body.project_id);
    if (!Number.isFinite(projectId)) return c.json({ detail: 'project_id is required' }, 400);
    const scope = await ownedProjectScope(c, user);
    if (scope !== 'all' && !scope.includes(projectId)) return c.json({ detail: 'Forbidden' }, 403);
    const rows = Array.isArray(body.rows) ? body.rows : null;
    if (!rows || rows.length === 0) return c.json({ detail: 'rows is required' }, 400);
    if (rows.length > 50) return c.json({ detail: 'Import at most 50 rows per request' }, 400);
    let created = 0;
    const skipped: { row: number; reason: string }[] = [];
    for (let i = 0; i < rows.length; i++) {
      const { addLegacyProspect } = await import('../services/raiseProspectWriters');
      let out;
      try { out = await addLegacyProspect(c.env, { projectId, userId: user.id, body: rows[i] || {} }); }
      catch (error) {
        if (!(error instanceof CapitalAccessError) || error.code !== 'capital_write_unavailable') throw error;
        // Earlier rows have saved successfully. Report their exact count and
        // every unsaved row through the import's existing skipped-row contract.
        for (let remaining = i; remaining < rows.length; remaining++) skipped.push({ row: remaining + 1, reason: 'Not saved: storage is unavailable. Try again.' });
        break;
      }
      if (out === 'invalid') { skipped.push({ row: i + 1, reason: 'A name or a valid email is required' }); continue; }
      if (out === 'duplicate') { skipped.push({ row: i + 1, reason: 'Already in the pipeline' }); continue; }
      created++;
    }
    return c.json({ created, skipped, total: rows.length });
  } catch (e) { return mapError(c, e); }
});

// GET /api/contacts/raise-prospects/:id — drawer detail incl. the linked
// Contacts-hub record (via contact_id) so the SPA can render the contact card.
r.get('/raise-prospects/:id', async (c) => {
  try {
    const user = await requireRaiseUser(c);
    await ensureSchema(c.env);
    const id = Number(c.req.param('id'));
    const ref = await c.env.DB.prepare('SELECT id, project_id FROM raise_prospects WHERE id = ?').bind(id).first<{ id: number; project_id: number }>();
    if (!ref) return c.json({ detail: 'Not found' }, 404);
    const scope = await ownedProjectScope(c, user);
    if (scope !== 'all' && !scope.includes(Number(ref.project_id))) return c.json({ detail: 'Forbidden' }, 403);
    const row = await c.env.DB.prepare('SELECT * FROM raise_prospects WHERE id = ? AND project_id = ?').bind(id, ref.project_id).first<any>();
    let contact: any = null;
    if (row.contact_id != null) {
      contact = await c.env.DB.prepare(
        'SELECT uid, name, email, audience, status, source, last_activity_at, created_at FROM contacts WHERE id = ? AND project_id = ?',
      ).bind(row.contact_id, row.project_id).first<any>();
    }
    return c.json({ ...row, contact: contact || null });
  } catch (e) { return mapError(c, e); }
});

// GET /api/contacts/raise-round — the project's active round + raised total
// (raised = SUM(amount) over committed prospects; explicit, never a stored
// counter that can drift).
r.get('/raise-round', async (c) => {
  try {
    const user = await requireRaiseUser(c);
    await ensureSchema(c.env);
    const scope = await ownedProjectScope(c, user);
    const pid = resolveProjectId(scope, c.req.query('project_id'));
    if (pid === 'forbidden') return c.json({ detail: 'Forbidden' }, 403);
    if (pid === 'ambiguous') return c.json({ detail: 'project_id is required' }, 400);
    if (pid === null) return c.json({ round: null, raised: 0, committed_count: 0 });
    const round = await c.env.DB.prepare(
      `SELECT * FROM raise_rounds WHERE project_id = ? AND status = 'active'`,
    ).bind(pid).first<any>();
    // The legacy header and round funnel both count explicitly signed/wired allocations.
    const allocations = await loadAllocations(c.env, pid, round?.currency);
    const firm = allocations.filter((a) => a.status === 'signed' || a.status === 'wired');
    return c.json({
      round: round || null,
      raised: firm.reduce((sum, a) => sum + (a.amount ?? 0), 0),
      committed_count: firm.length,
      progress: computeRoundProgress(allocations, round?.target_amount ?? null),
    });
  } catch (e) { return mapError(c, e); }
});

// PUT /api/contacts/raise-round — upsert the project's single active round.
// SELECT→UPDATE-else-INSERT; the partial unique index (project_id WHERE
// status='active') backstops races — the losing INSERT re-reads the winner.
r.put('/raise-round', async (c) => {
  try {
    const user = await requireRaiseUser(c);
    await ensureSchema(c.env);
    const body = await c.req.json().catch(() => ({} as any));
    const scope = await ownedProjectScope(c, user);
    const pid = resolveProjectId(scope, body.project_id !== undefined ? String(body.project_id) : undefined);
    if (pid === 'forbidden') return c.json({ detail: 'Forbidden' }, 403);
    if (pid === 'ambiguous' || pid === null) return c.json({ detail: 'project_id is required' }, 400);
    const name = body.name !== undefined ? (body.name ? String(body.name).trim().slice(0, 200) : null) : undefined;
    const target = body.target_amount !== undefined ? normAmount(body.target_amount) : undefined;
    const close = body.close_date !== undefined
      ? (body.close_date && /^\d{4}-\d{2}-\d{2}$/.test(String(body.close_date)) ? String(body.close_date) : null)
      : undefined;
    const notes = body.notes !== undefined ? (body.notes ? String(body.notes).slice(0, 4000) : null) : undefined;
    // D1193 (#3127, CRL10): one currency per venture, the round's (#2457 owner question 5).
    if (body.currency !== undefined && !/^[A-Z]{3}$/.test(String(body.currency ?? ''))) return c.json({ detail: 'currency is three capital letters, such as USD' }, 400);
    const currency = body.currency !== undefined ? String(body.currency) : undefined;
    // D4086: the exemption is the founder's own statement; left out it is kept, null clears it, nothing is defaulted.
    const ex = exemptionInput(body.exemption);
    if ('error' in ex) return c.json({ detail: ex.error }, 400);
    const exemption = ex.value;
    // D1193: the round's changes show in Capital relationships › Activity, by field name, never a figure.
    const changed = [name !== undefined && 'name', target !== undefined && 'target', currency !== undefined && 'currency',
      close !== undefined && 'close date', notes !== undefined && 'notes', exemption !== undefined && 'exemption'].filter(Boolean).join(', ');
    const logRound = (summary: string) => logCycleWrite(c.env, { projectId: pid, userId: Number(user.id), cycle: 'raise', module: 'capital-relationships', entityId: null, action: 'round_updated', summary });

    const existing = await c.env.DB.prepare(
      `SELECT * FROM raise_rounds WHERE project_id = ? AND status = 'active'`,
    ).bind(pid).first<any>();
    if (existing) {
      const prevExemption = roundExemptionOf(existing.exemption);
      await c.env.DB.prepare(
        `UPDATE raise_rounds SET name=?, target_amount=?, close_date=?, notes=?, currency=?, exemption=?, updated_at=? WHERE id=?`,
      ).bind(
        name !== undefined ? name : existing.name,
        target !== undefined ? target : existing.target_amount,
        close !== undefined ? close : existing.close_date,
        notes !== undefined ? notes : existing.notes,
        currency !== undefined ? currency : (existing.currency ?? 'USD'),
        exemption !== undefined ? exemption : prevExemption,
        nowIso(), existing.id,
      ).run();
      if (changed) await logRound(`Round settings changed: ${changed}`);
      // D4086: a round now recorded under anything but 506(c) takes its decks' published links down.
      let unpublished = 0;
      if (exemption !== undefined && unpublishes(prevExemption, exemption)) {
        unpublished = await unpublishRoundLinks(c.env, { projectId: pid, roundUid: String(existing.uid), exemption: exemption!, byUserId: Number(user.id) });
      }
      const fresh = await c.env.DB.prepare('SELECT * FROM raise_rounds WHERE id = ?').bind(existing.id).first<any>();
      return c.json(unpublished ? { ...fresh, unpublished_links: unpublished } : fresh);
    }
    try {
      const res = await c.env.DB.prepare(
        `INSERT INTO raise_rounds (uid, project_id, name, target_amount, close_date, status, notes, currency, exemption, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?)`,
      ).bind(newUid(), pid, name ?? null, target ?? null, close ?? null, notes ?? null, currency ?? 'USD', exemption ?? null, nowIso(), nowIso()).run();
      await logRound('Round set up');
      const fresh = await c.env.DB.prepare('SELECT * FROM raise_rounds WHERE id = ?').bind(lastInsertId(res)).first<any>();
      return c.json(fresh, 201);
    } catch {
      // Lost the one-active-round race — return the winner.
      const winner = await c.env.DB.prepare(
        `SELECT * FROM raise_rounds WHERE project_id = ? AND status = 'active'`,
      ).bind(pid).first<any>();
      if (winner) return c.json(winner);
      throw new Error('Failed to save the round');
    }
  } catch (e) { return mapError(c, e); }
});

// ---------- Round Manager (#129): closes/tranches + pro-rata ----------

const CLOSE_STATES = ['planned', 'open', 'closed'];
export const COMMIT_STATUSES = ['soft', 'signed', 'wired'];
export const INSTRUMENTS = ['safe', 'note', 'equity'];
const PRO_RATA_STATES = ['offered', 'taking', 'waived', 'expired'];

/**
 * D6908: the offer to one holder, in minor units (`offer_amount` in the round's
 * units). `undefined` leaves it as it is; '' or null clears it; anything not
 * a positive amount is refused by the caller. D10460 (#10460): converted at the
 * currency's own exponent (D5029's one list, `money.js`), not a fixed 100, so a
 * zero-decimal currency is not multiplied by 100.
 */
function offerCents(v: unknown, currency: string): number | null | undefined | 'bad' {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0 || n > 10_000_000_000_000) return 'bad';
  const minor = majorToMinor(n, currency);
  return minor == null || minor <= 0 ? 'bad' : minor;
}

/** D10460: an amount taken in minor units at the row's currency exponent, or null. */
function takingMinor(amount: unknown, currency: string): number | null {
  if (amount == null || amount === '') return null;
  const n = Number(amount);
  if (!Number.isFinite(n) || n < 0 || n > 10_000_000_000_000) return null;
  return majorToMinor(n, currency);
}

/** D10460: the round's currency, when it is one the money layer lists; null otherwise. */
const roundCurrency = (code: unknown): string | null => {
  const c = typeof code === 'string' ? code.trim().toUpperCase() : '';
  return exponentOf(c) == null ? null : c;
};

function ymd(v: unknown): string | null {
  if (v == null || v === '') return null;
  const s = String(v).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

/**
 * Allocations for the round funnel. A prospect at stage='committed' IS
 * an allocation; only an explicitly recorded status contributes to totals.
 * Missing amounts remain null and are reported separately from zero.
 * D6076: the amount is the saved commitment, or the check where none was ever
 * saved; a commitment in another currency than the round is never added in.
 */
async function loadAllocations(env: Env, projectId: number, currency: unknown): Promise<Array<{
  amount: number | null; status: 'soft' | 'signed' | 'wired' | null; close_id: number | null;
}>> {
  const rows = await env.DB.prepare(
    `SELECT ${commitmentColumns()}, commit_status, close_id FROM raise_prospects
      WHERE project_id = ? AND stage = 'committed'`,
  ).bind(projectId).all<any>();
  return (rows.results || []).map((x: any) => ({
    amount: commitmentMajor(x, roundCurrency(currency) ?? 'USD'),
    status: (COMMIT_STATUSES.includes(String(x.commit_status)) ? x.commit_status : null) as 'soft' | 'signed' | 'wired' | null,
    close_id: x.close_id == null ? null : Number(x.close_id),
  }));
}

// GET /api/contacts/raise-closes — tranches of the active round, each
// with its own subtotal, plus the round-level funnel.
r.get('/raise-closes', async (c) => {
  try {
    const user = await requireRaiseUser(c);
    await ensureSchema(c.env);
    const scope = await ownedProjectScope(c, user);
    const pid = resolveProjectId(scope, c.req.query('project_id'));
    if (pid === 'forbidden') return c.json({ detail: 'Forbidden' }, 403);
    if (pid === 'ambiguous') return c.json({ detail: 'project_id is required' }, 400);
    if (pid === null) return c.json({ round: null, closes: [], progress: null, unassigned: null });

    const round = await c.env.DB.prepare(
      `SELECT * FROM raise_rounds WHERE project_id = ? AND status = 'active'`,
    ).bind(pid).first<any>();
    if (!round) return c.json({ round: null, closes: [], progress: null, unassigned: null });

    const [closeRows, allocations] = await Promise.all([
      c.env.DB.prepare(
        `SELECT * FROM raise_closes WHERE round_id = ? ORDER BY sequence, id`,
      ).bind(round.id).all<any>(),
      loadAllocations(c.env, pid, round.currency),
    ]);
    const { tranches, unassigned } = rollUpTranches(
      (closeRows.results || []).map((x: any) => ({
        id: Number(x.id), name: String(x.name), state: x.state,
        target_date: x.target_date, closed_date: x.closed_date,
      })),
      allocations,
    );
    // Merge the rollup back onto the stored rows so the client gets uid
    // and notes alongside the computed subtotals.
    const byId = new Map(tranches.map(t => [t.id, t]));
    const closes = (closeRows.results || []).map((x: any) => ({ ...x, ...(byId.get(Number(x.id)) || {}) }));
    return c.json({
      round,
      closes,
      progress: computeRoundProgress(allocations, round.target_amount ?? null),
      unassigned,
    });
  } catch (e) { return mapError(c, e); }
});

// POST /api/contacts/raise-closes — add a tranche to the active round.
r.post('/raise-closes', async (c) => {
  try {
    const user = await requireRaiseUser(c);
    await ensureSchema(c.env);
    const body = await c.req.json().catch(() => ({} as any));
    const scope = await ownedProjectScope(c, user);
    const pid = resolveProjectId(scope, body.project_id !== undefined ? String(body.project_id) : undefined);
    if (pid === 'forbidden') return c.json({ detail: 'Forbidden' }, 403);
    if (pid === 'ambiguous' || pid === null) return c.json({ detail: 'project_id is required' }, 400);
    const name = body.name ? String(body.name).trim().slice(0, 200) : '';
    if (!name) return c.json({ detail: 'name is required' }, 400);
    const state = CLOSE_STATES.includes(String(body.state)) ? String(body.state) : 'planned';

    const round = await c.env.DB.prepare(
      `SELECT id FROM raise_rounds WHERE project_id = ? AND status = 'active'`,
    ).bind(pid).first<{ id: number }>();
    if (!round) return c.json({ detail: 'Set up the round before adding closes' }, 400);
    const seqRow = await c.env.DB.prepare(
      `SELECT COALESCE(MAX(sequence), -1) + 1 AS next FROM raise_closes WHERE round_id = ?`,
    ).bind(round.id).first<{ next: number }>();

    const res = await c.env.DB.prepare(
      `INSERT INTO raise_closes (uid, project_id, round_id, name, sequence, state, target_date, closed_date, notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      newUid(), pid, round.id, name,
      body.sequence != null ? Number(body.sequence) : Number(seqRow?.next || 0),
      state, ymd(body.target_date), ymd(body.closed_date),
      body.notes ? String(body.notes).slice(0, 4000) : null, nowIso(), nowIso(),
    ).run();
    // D1193 (CRL10): a new close shows in Capital relationships › Activity.
    await logCycleWrite(c.env, { projectId: pid, userId: Number(user.id), cycle: 'raise', module: 'capital-relationships', entityId: null, action: 'close_added', summary: `Close added: ${name}` });
    const fresh = await c.env.DB.prepare('SELECT * FROM raise_closes WHERE id = ?').bind(lastInsertId(res)).first<any>();
    return c.json(fresh, 201);
  } catch (e) { return mapError(c, e); }
});

// PUT /api/contacts/raise-closes/:id — edit a tranche.
r.put('/raise-closes/:id', async (c) => {
  try {
    const user = await requireRaiseUser(c);
    await ensureSchema(c.env);
    const body = await c.req.json().catch(() => ({} as any));
    const scope = await ownedProjectScope(c, user);
    const row = await c.env.DB.prepare('SELECT * FROM raise_closes WHERE id = ?')
      .bind(Number(c.req.param('id'))).first<any>();
    if (!row) return c.json({ detail: 'Not found' }, 404);
    // Ownership: the close must belong to a project the caller owns.
    if (scope !== 'all' && !scope.includes(Number(row.project_id))) return c.json({ detail: 'Forbidden' }, 403);

    const state = body.state !== undefined
      ? (CLOSE_STATES.includes(String(body.state)) ? String(body.state) : row.state)
      : row.state;
    // Marking a close 'closed' with no date stamps today — a closed
    // tranche without a date is not a useful record.
    const closedDate = body.closed_date !== undefined
      ? ymd(body.closed_date)
      : (state === 'closed' && !row.closed_date ? new Date().toISOString().slice(0, 10) : row.closed_date);

    await c.env.DB.prepare(
      `UPDATE raise_closes SET name=?, sequence=?, state=?, target_date=?, closed_date=?, notes=?, updated_at=? WHERE id=?`,
    ).bind(
      body.name !== undefined ? String(body.name).trim().slice(0, 200) || row.name : row.name,
      body.sequence !== undefined ? Number(body.sequence) : row.sequence,
      state,
      body.target_date !== undefined ? ymd(body.target_date) : row.target_date,
      closedDate,
      body.notes !== undefined ? (body.notes ? String(body.notes).slice(0, 4000) : null) : row.notes,
      nowIso(), row.id,
    ).run();
    await logCycleWrite(c.env, { projectId: Number(row.project_id), userId: Number(user.id), cycle: 'raise', module: 'capital-relationships', entityId: null, action: 'close_updated', summary: `Close changed: ${row.name}` });
    const fresh = await c.env.DB.prepare('SELECT * FROM raise_closes WHERE id = ?').bind(row.id).first<any>();
    return c.json(fresh);
  } catch (e) { return mapError(c, e); }
});

// GET /api/contacts/raise-pro-rata — existing holders' rights in the
// active round. Entitlements are COMPUTED per request (roundMath.ts) so
// they can never drift from the round size; only the holder's prior
// stake and their decision are stored.
r.get('/raise-pro-rata', async (c) => {
  try {
    const user = await requireRaiseUser(c);
    await ensureSchema(c.env);
    const scope = await ownedProjectScope(c, user);
    const pid = resolveProjectId(scope, c.req.query('project_id'));
    if (pid === 'forbidden') return c.json({ detail: 'Forbidden' }, 403);
    if (pid === 'ambiguous') return c.json({ detail: 'project_id is required' }, 400);
    if (pid === null) return c.json({ round: null, holders: [], result: null });

    const round = await c.env.DB.prepare(
      `SELECT * FROM raise_rounds WHERE project_id = ? AND status = 'active'`,
    ).bind(pid).first<any>();
    if (!round) return c.json({ round: null, holders: [], result: null });

    const rows = await c.env.DB.prepare(
      `SELECT * FROM raise_pro_rata WHERE round_id = ? ORDER BY prior_stake_pct DESC, id`,
    ).bind(round.id).all<any>();
    const stored = rows.results || [];
    // D366: a figure the round does not record is null with its reason, never
    // a 0 fed into the arithmetic. A round with no target has no entitlement
    // (target × stake); a post-round stake needs the pre-money, the target and
    // what the holder takes. A holder who waived or expired takes nothing, which
    // is a recorded fact; an undecided holder's cheque is not recorded yet.
    const known = (v: any): number | null => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
    const target = known(round.target_amount) != null && Number(round.target_amount) > 0 ? Number(round.target_amount) : null;
    const preMoney = known(round.pre_money) != null && Number(round.pre_money) > 0 ? Number(round.pre_money) : null;
    const NO_TARGET = 'The round has no target amount on record, so no entitlement can be computed.';
    const computed = computeProRata(
      stored.filter((h: any) => known(h.prior_stake_pct) != null).map((h: any) => ({
        key: String(h.uid),
        prior_stake_pct: Number(h.prior_stake_pct),
        taking: h.taking_amount == null ? null : Number(h.taking_amount),
        state: h.state,
      })),
      target ?? 0,
      round.pro_rata_reserved == null ? null : Number(round.pro_rata_reserved),
    );
    const result = target == null
      ? { ...computed, rows: computed.rows.map(r => ({ ...r, entitlement: null, entitlement_raw: null, scaled: false })),
          round_size: null, entitlement_total: null, rule: null, entitlement_not_recorded: NO_TARGET }
      : computed;
    // Stitch the computed entitlement onto each stored row.
    const byKey = new Map(result.rows.map((x: any) => [x.key, x]));
    const holders = stored.map((h: any) => {
      const calc: any = byKey.get(String(h.uid));
      const stake = known(h.prior_stake_pct);
      const taking = h.taking_amount != null ? known(h.taking_amount)
        : (h.state === 'waived' || h.state === 'expired') ? 0 : null;
      const entitlementMissing = target == null ? NO_TARGET
        : stake == null ? 'This holder\'s prior stake is not recorded.' : null;
      const stakeMissing = stake == null ? 'This holder\'s prior stake is not recorded.'
        : preMoney == null ? 'The round has no pre-money valuation on record.'
        : target == null ? 'The round has no target amount on record.'
        : taking == null ? 'This holder has not recorded what they are taking.' : null;
      return {
        ...h,
        entitlement: entitlementMissing ? null : calc?.entitlement ?? null,
        entitlement_raw: entitlementMissing ? null : calc?.entitlement_raw ?? null,
        scaled: entitlementMissing ? false : calc?.scaled ?? false,
        entitlement_not_recorded: entitlementMissing,
        post_round_stake_pct: stakeMissing ? null : postRoundStake(stake!, taking!, preMoney!, target!),
        post_round_stake_not_recorded: stakeMissing,
      };
    });
    return c.json({ round, holders, result });
  } catch (e) { return mapError(c, e); }
});

// POST /api/contacts/raise-pro-rata — add a holder to the pro-rata list.
// `seed_from_cap_table: true` imports every cap-table holder instead.
r.post('/raise-pro-rata', async (c) => {
  try {
    const user = await requireRaiseUser(c);
    await ensureSchema(c.env);
    const body = await c.req.json().catch(() => ({} as any));
    const scope = await ownedProjectScope(c, user);
    const pid = resolveProjectId(scope, body.project_id !== undefined ? String(body.project_id) : undefined);
    if (pid === 'forbidden') return c.json({ detail: 'Forbidden' }, 403);
    if (pid === 'ambiguous' || pid === null) return c.json({ detail: 'project_id is required' }, 400);
    const round = await c.env.DB.prepare(
      `SELECT id, currency FROM raise_rounds WHERE project_id = ? AND status = 'active'`,
    ).bind(pid).first<{ id: number; currency: string | null }>();
    if (!round) return c.json({ detail: 'Set up the round before tracking pro-rata' }, 400);
    // D10460: every offer is stored in its round's currency.
    const currency = roundCurrency(round.currency);
    if (!currency) return refuse(c, 400, { code: 'round_currency_unknown', message: 'The round’s currency is not one the platform lists, so no offer can be recorded in it.' });

    if (body.seed_from_cap_table) {
      // Import the current cap table as a starting point. Existing rows
      // are left alone — a founder's edits outrank a stale snapshot.
      const holders = await c.env.DB.prepare(
        `SELECT name, email, ownership_pct FROM cap_table_holders
          WHERE project_id = ? AND ownership_pct IS NOT NULL AND ownership_pct > 0
          ORDER BY ownership_pct DESC LIMIT 100`,
      ).bind(pid).all<any>().catch(() => ({ results: [] as any[] }));
      let added = 0, skipped = 0;
      for (const h of (holders.results || [])) {
        const email = h.email ? String(h.email).toLowerCase().slice(0, 200) : null;
        if (email) {
          const dup = await c.env.DB.prepare(
            `SELECT 1 FROM raise_pro_rata WHERE round_id = ? AND LOWER(holder_email) = ? LIMIT 1`,
          ).bind(round.id, email).first();
          if (dup) { skipped++; continue; }
        }
        await c.env.DB.prepare(
          `INSERT INTO raise_pro_rata (uid, project_id, round_id, holder_name, holder_email, prior_stake_pct, state, offered_at, created_at, updated_at, currency)
           VALUES (?, ?, ?, ?, ?, ?, 'offered', NULL, ?, ?, ?)`,
        ).bind(
          newUid(), pid, round.id, String(h.name || 'Holder').slice(0, 200), email,
          Number(h.ownership_pct) || 0, nowIso(), nowIso(), currency,
        ).run();
        added++;
      }
      return c.json({ ok: true, added, skipped }, 201);
    }

    const name = body.holder_name ? String(body.holder_name).trim().slice(0, 200) : '';
    if (!name) return c.json({ detail: 'holder_name is required' }, 400);
    const stake = Number(body.prior_stake_pct);
    if (!Number.isFinite(stake) || stake < 0 || stake > 100) {
      return c.json({ detail: 'prior_stake_pct must be between 0 and 100' }, 400);
    }
    const offer = offerCents(body.offer_amount, currency);
    if (offer === 'bad') return c.json({ detail: 'offer_amount must be a positive amount' }, 400);
    const res = await c.env.DB.prepare(
      `INSERT INTO raise_pro_rata (uid, project_id, round_id, holder_name, holder_email, prior_stake_pct, state, offered_at, notes, created_at, updated_at,
                                   offer_cents, respond_by, currency)
       VALUES (?, ?, ?, ?, ?, ?, 'offered', ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      newUid(), pid, round.id, name,
      body.holder_email ? String(body.holder_email).toLowerCase().slice(0, 200) : null,
      stake, ymd(body.offered_at), body.notes ? String(body.notes).slice(0, 4000) : null,
      nowIso(), nowIso(), offer ?? null, ymd(body.respond_by), currency,
    ).run();
    const fresh = await c.env.DB.prepare('SELECT * FROM raise_pro_rata WHERE id = ?').bind(lastInsertId(res)).first<any>();
    return c.json(fresh, 201);
  } catch (e) { return mapError(c, e); }
});

// GET /api/contacts/raise-pro-rata-currency-mismatches — D10460: the offers
// whose currency differs from their round's, for the owner to review. Admin
// only; ids and the two codes, nothing else; nothing is rewritten.
r.get('/raise-pro-rata-currency-mismatches', async (c) => {
  try {
    await requireRole(c, 'admin');
    await ensureSchema(c.env);
    const rows = await c.env.DB.prepare(
      `SELECT p.id, p.currency, r.currency AS round_currency FROM raise_pro_rata p
         JOIN raise_rounds r ON r.id = p.round_id
        WHERE p.currency <> r.currency ORDER BY p.id LIMIT 500`,
    ).all<{ id: number; currency: string; round_currency: string }>();
    return c.json({ items: (rows.results || []).map((x) => ({ id: Number(x.id), currency: x.currency, round_currency: x.round_currency })) });
  } catch (e) { return mapError(c, e); }
});

// PUT /api/contacts/raise-pro-rata/:id — record an offer or a response.
r.put('/raise-pro-rata/:id', async (c) => {
  try {
    const user = await requireRaiseUser(c);
    await ensureSchema(c.env);
    const body = await c.req.json().catch(() => ({} as any));
    const scope = await ownedProjectScope(c, user);
    const row = await c.env.DB.prepare('SELECT * FROM raise_pro_rata WHERE id = ?')
      .bind(Number(c.req.param('id'))).first<any>();
    if (!row) return c.json({ detail: 'Not found' }, 404);
    if (scope !== 'all' && !scope.includes(Number(row.project_id))) return c.json({ detail: 'Forbidden' }, 403);

    const state = body.state !== undefined
      ? (PRO_RATA_STATES.includes(String(body.state)) ? String(body.state) : row.state)
      : row.state;
    const stake = body.prior_stake_pct !== undefined ? Number(body.prior_stake_pct) : null;
    if (stake != null && (!Number.isFinite(stake) || stake < 0 || stake > 100)) {
      return c.json({ detail: 'prior_stake_pct must be between 0 and 100' }, 400);
    }
    // A holder who waives is not also taking money — clear the amount
    // rather than leaving a contradictory row behind.
    const taking = state === 'waived' || state === 'expired'
      ? null
      : (body.taking_amount !== undefined ? normAmount(body.taking_amount) : row.taking_amount);
    // Any state change away from 'offered' is a response; stamp it once.
    const responded = state !== 'offered' && !row.responded_at ? nowIso() : row.responded_at;

    // D6908: the offer to this holder and the day to answer by, as the founder records them.
    // D10460: in the row's own currency, which the edit keeps.
    const rowCurrency = roundCurrency(row.currency);
    if (!rowCurrency) return refuse(c, 400, { code: 'round_currency_unknown', message: 'This offer’s currency is not one the platform lists, so it cannot be changed here.' });
    const offer = offerCents(body.offer_amount, rowCurrency);
    if (offer === 'bad') return c.json({ detail: 'offer_amount must be a positive amount' }, 400);
    if (body.respond_by !== undefined && body.respond_by !== null && body.respond_by !== '' && !ymd(body.respond_by)) {
      return c.json({ detail: 'respond_by must be a day, YYYY-MM-DD' }, 400);
    }
    // D10460: migration 607's trigger fills `taking_cents` at a fixed 100 when
    // `taking_amount` changes; the second statement of the batch, which runs
    // after it, writes it again at the row currency's own exponent.
    await c.env.DB.batch([c.env.DB.prepare(
      `UPDATE raise_pro_rata SET holder_name=?, holder_email=?, prior_stake_pct=?, taking_amount=?, state=?, offered_at=?, responded_at=?, notes=?,
              offer_cents=?, respond_by=?, updated_at=? WHERE id=?`,
    ).bind(
      body.holder_name !== undefined ? String(body.holder_name).trim().slice(0, 200) || row.holder_name : row.holder_name,
      body.holder_email !== undefined ? (body.holder_email ? String(body.holder_email).toLowerCase().slice(0, 200) : null) : row.holder_email,
      stake != null ? stake : row.prior_stake_pct,
      taking, state,
      body.offered_at !== undefined ? ymd(body.offered_at) : row.offered_at,
      responded,
      body.notes !== undefined ? (body.notes ? String(body.notes).slice(0, 4000) : null) : row.notes,
      offer === undefined ? row.offer_cents ?? null : offer,
      body.respond_by !== undefined ? ymd(body.respond_by) : row.respond_by ?? null,
      nowIso(), row.id,
    ), c.env.DB.prepare('UPDATE raise_pro_rata SET taking_cents = ? WHERE id = ?').bind(takingMinor(taking, rowCurrency), row.id)]);
    const fresh = await c.env.DB.prepare('SELECT * FROM raise_pro_rata WHERE id = ?').bind(row.id).first<any>();
    return c.json(fresh);
  } catch (e) { return mapError(c, e); }
});

// D1057 (#2927, #2427 finding 7): ONE UPDATES STORE. An investor update posted
// from the Raise pipeline is a `portfolio_updates` row with status `pipeline`,
// beside Grow's Share an update rows, instead of a row in a second table that
// nothing else read. Its pipeline recipients are `update_recipients` rows with
// no account and no delivery, the way Share an update records a pipeline
// investor it cannot send to. Nothing here emails anyone, as before:
//   · status `pipeline` is not `submitted`, so no investor inbox, compliance
//     read, deck or focus count reads it as a report sent;
//   · its audience grants nobody (`audience_json` null), so D889's rule shows
//     it to its founder and admins only.
// `raise_investor_updates` takes no new rows. The rows already there stay
// where they are and are read here, marked `pipeline_legacy`, so no history
// goes missing; D1057 says how they move.
const PIPELINE_NOT_SENT = 'Recorded on the Raise pipeline; not emailed';

// GET /api/contacts/raise-updates — investor updates posted from the pipeline.
r.get('/raise-updates', async (c) => {
  try {
    const user = await requireRaiseUser(c);
    await ensureSchema(c.env);
    const scope = await ownedProjectScope(c, user);
    const pid = resolveProjectId(scope, c.req.query('project_id'));
    if (pid === 'forbidden') return c.json({ detail: 'Forbidden' }, 403);
    if (pid === 'ambiguous') return c.json({ detail: 'project_id is required' }, 400);
    if (pid === null) return c.json({ items: [] });
    const posted = await c.env.DB.prepare(
      `SELECT u.uid, u.project_id, u.title AS subject, u.body, u.author_user_id AS created_by, u.created_at,
              (SELECT COUNT(*) FROM update_recipients r WHERE r.update_id = u.id) AS recipients_count
         FROM portfolio_updates u WHERE u.project_id = ? AND u.status = 'pipeline'
        ORDER BY u.created_at DESC, u.id DESC LIMIT 100`,
    ).bind(pid).all<any>();
    const legacy = await c.env.DB.prepare(
      `SELECT uid, project_id, subject, body, created_by, created_at, recipients_count
         FROM raise_investor_updates WHERE project_id = ? ORDER BY created_at DESC, id DESC LIMIT 100`,
    ).bind(pid).all<any>();
    const items = [
      ...(posted.results || []).map((x: any) => ({ ...x, recipients_count: Number(x.recipients_count) || 0, source: 'pipeline' })),
      ...(legacy.results || []).map((x: any) => ({ ...x, source: 'pipeline_legacy' })),
    ].sort((x, y) => String(y.created_at).localeCompare(String(x.created_at))).slice(0, 100);
    // D654: an update sent from Grow › Share an update is also an investor
    // update sent, read from its own `portfolio_updates` row — never copied.
    let shared: any[] = [];
    try {
      const s = await c.env.DB.prepare(
        `SELECT u.uid, u.title, u.period, u.sent_at,
                (SELECT COUNT(*) FROM update_recipients r WHERE r.update_id = u.id AND r.audience = 'investor') AS investors,
                (SELECT COUNT(*) FROM update_recipients r WHERE r.update_id = u.id AND r.audience = 'investor' AND r.delivered_via IS NOT NULL) AS delivered
           FROM portfolio_updates u WHERE u.project_id = ? AND u.sent_at IS NOT NULL ORDER BY u.sent_at DESC LIMIT 100`,
      ).bind(pid).all<any>();
      shared = (s.results || []).map((x: any) => ({ ...x, source: 'share_update', link: `/updates/${x.uid}` }));
    } catch { shared = []; }
    return c.json({ items, shared_updates: shared });
  } catch (e) { return mapError(c, e); }
});

// POST /api/contacts/raise-updates — record an investor update. The update is
// a `portfolio_updates` row (status `pipeline`, D1057) and is logged to every
// linked contact's timeline as an outbound reply (mirrors the invite
// precedent). It is NOT emailed — the UI says so explicitly rather than
// pretending delivery happened.
r.post('/raise-updates', async (c) => {
  try {
    const user = await requireRaiseUser(c);
    await ensureSchema(c.env);
    const body = await c.req.json().catch(() => ({} as any));
    const scope = await ownedProjectScope(c, user);
    const pid = resolveProjectId(scope, body.project_id !== undefined ? String(body.project_id) : undefined);
    if (pid === 'forbidden') return c.json({ detail: 'Forbidden' }, 403);
    if (pid === 'ambiguous' || pid === null) return c.json({ detail: 'project_id is required' }, 400);
    const subject = body.subject ? String(body.subject).trim().slice(0, 200) : '';
    if (!subject) return c.json({ detail: 'subject is required' }, 400);
    const text = body.body ? String(body.body).slice(0, 10000) : null;

    const recipients = await c.env.DB.prepare(
      `SELECT id, contact_id, name, email FROM raise_prospects WHERE project_id = ? AND stage != 'passed'`,
    ).bind(pid).all<{ id: number; contact_id: number | null; name: string | null; email: string | null }>();
    const recips = recipients.results || [];

    const uid = newUid();
    const at = nowIso();
    const res = await c.env.DB.prepare(
      `INSERT INTO portfolio_updates (uid, project_id, author_user_id, period, title, body, status, created_at, updated_at)
       VALUES (?, ?, ?, NULL, ?, ?, 'pipeline', ?, ?)`,
    ).bind(uid, pid, user.id, subject, text, at, at).run();
    const updateId = lastInsertId(res);
    if (recips.length > 0) {
      await c.env.DB.batch(recips.map((p) => c.env.DB.prepare(
        `INSERT INTO update_recipients (update_id, audience, user_id, email, label, delivered_via, not_delivered_reason, created_at)
         VALUES (?, 'investor', NULL, ?, ?, NULL, ?, ?)`,
      ).bind(updateId, p.email ? String(p.email).toLowerCase() : null, p.name || null, PIPELINE_NOT_SENT, at)));
    }

    // Best-effort timeline log on each linked contact — batched into one D1
    // round-trip; a logging failure never rolls back the update itself.
    let loggedContacts = 0;
    const withContact = recips.filter((p) => p.contact_id != null);
    if (withContact.length > 0) {
      try {
        const logBody = `Investor update — ${subject}${text ? `\n\n${text.slice(0, 2000)}` : ''}`;
        await c.env.DB.batch(withContact.map((p) =>
          c.env.DB.prepare(
            'INSERT INTO contact_replies (contact_id, direction, body, created_by, created_at) VALUES (?, ?, ?, ?, ?)',
          ).bind(p.contact_id, 'outbound', logBody, user.id, nowIso()),
        ));
        loggedContacts = withContact.length;
      } catch (e) { console.warn('[contacts] raise-update timeline log failed', e); }
    }

    return c.json({
      uid, project_id: pid, subject, body: text, recipients_count: recips.length, created_by: user.id, created_at: at,
      source: 'pipeline', logged_contacts: loggedContacts,
    }, 201);
  } catch (e) { return mapError(c, e); }
});

// GET /api/contacts/:uid — detail with replies + tasks
r.get('/:uid', async (c) => {
  try {
    const user = await requireRole(c, 'founder');
    await ensureSchema(c.env);
    const row = await loadOwned(c, c.req.param('uid'), user);
    if (row === 'notfound') return c.json({ detail: 'Not found' }, 404);
    if (row === 'forbidden') return c.json({ detail: 'Forbidden' }, 403);
    const replies = await c.env.DB.prepare('SELECT id, direction, body, created_by, created_at FROM contact_replies WHERE contact_id = ? ORDER BY created_at ASC').bind(row.id).all<any>();
    const tasks = await c.env.DB.prepare('SELECT id, title, due_date, done, created_at FROM contact_tasks WHERE contact_id = ? ORDER BY done ASC, created_at ASC').bind(row.id).all<any>();
    return c.json({ ...row, replies: replies.results || [], tasks: tasks.results || [] });
  } catch (e) { return mapError(c, e); }
});

/**
 * `strength` and `organization` from a PUT body (D551). A key that is absent
 * leaves the stored value; `null` or `''` clears it. A strength outside the
 * canvas's set is refused rather than dropped, so a typo never reads as a save.
 */
export function contactProfilePatch(body: any, row: { strength?: string | null; organization?: string | null }):
  { strength: string | null; organization: string | null } | { error: string } {
  let strength = row.strength ?? null;
  if (body && Object.hasOwn(body, 'strength')) {
    const v = body.strength == null ? '' : String(body.strength).trim().toLowerCase();
    if (v === '') strength = null;
    else if ((CONTACT_STRENGTHS as readonly string[]).includes(v)) strength = v;
    else return { error: 'strength_invalid' };
  }
  let organization = row.organization ?? null;
  if (body && Object.hasOwn(body, 'organization')) {
    const v = body.organization == null ? '' : String(body.organization).trim().slice(0, 200);
    organization = v === '' ? null : v;
  }
  return { strength, organization };
}

// PUT /api/contacts/:uid — update status / name / audience, and (D551) the
// strength and organisation. Owner only: loadOwned refuses another founder's
// contact with 403.
r.put('/:uid', async (c) => {
  try {
    const user = await requireRole(c, 'founder');
    await ensureSchema(c.env);
    const row = await loadOwned(c, c.req.param('uid'), user);
    if (row === 'notfound') return c.json({ detail: 'Not found' }, 404);
    if (row === 'forbidden') return c.json({ detail: 'Forbidden' }, 403);
    const body = await c.req.json().catch(() => ({} as any));
    if (await capitalRestricted(c, user) && body.audience === 'investor') return c.json({ detail: 'Staff cannot change the investor pipeline.', code: 'admin_read_only' }, 403);
    let status = row.status;
    if (body.status && CONTACT_STATUSES.includes(body.status)) status = body.status;
    let audience = row.audience;
    let routed = row.routed_to;
    if (body.audience && CONTACT_AUDIENCES.includes(body.audience)) { audience = body.audience; routed = routeFor(audience); }
    const name = body.name !== undefined ? (body.name ? String(body.name).slice(0, 200) : null) : row.name;
    const profile = contactProfilePatch(body, row);
    if ('error' in profile) return c.json({ detail: 'strength must be strong, warm or cool', code: profile.error, field: 'strength' }, 400);
    await c.env.DB.prepare(
      `UPDATE contacts SET status=?, audience=?, routed_to=?, name=?, strength=?, organization=?, last_activity_at=?, updated_at=? WHERE id=?`
    ).bind(status, audience, routed, name, profile.strength, profile.organization, nowIso(), nowIso(), row.id).run();
    const fresh = await c.env.DB.prepare('SELECT * FROM contacts WHERE id = ?').bind(row.id).first<ContactRow>();
    return c.json(fresh);
  } catch (e) { return mapError(c, e); }
});

// POST /api/contacts/:uid/reply — log an inbound/outbound reply
r.post('/:uid/reply', async (c) => {
  try {
    const user = await requireRole(c, 'founder');
    await ensureSchema(c.env);
    const row = await loadOwned(c, c.req.param('uid'), user);
    if (row === 'notfound') return c.json({ detail: 'Not found' }, 404);
    if (row === 'forbidden') return c.json({ detail: 'Forbidden' }, 403);
    const body = await c.req.json().catch(() => ({} as any));
    const direction = body.direction === 'outbound' ? 'outbound' : 'inbound';
    await c.env.DB.prepare('INSERT INTO contact_replies (contact_id, direction, body, created_by, created_at) VALUES (?, ?, ?, ?, ?)')
      .bind(row.id, direction, body.body ? String(body.body).slice(0, 8000) : null, user.id, nowIso()).run();
    // Inbound replies advance a fresh contact to 'replied'.
    const newStatus = direction === 'inbound' && ['new', 'invited', 'contacted'].includes(row.status) ? 'replied' : row.status;
    await c.env.DB.prepare('UPDATE contacts SET status=?, last_activity_at=?, updated_at=? WHERE id=?').bind(newStatus, nowIso(), nowIso(), row.id).run();
    return c.json({ ok: true });
  } catch (e) { return mapError(c, e); }
});

// POST /api/contacts/:uid/tasks — add a follow-up task
r.post('/:uid/tasks', async (c) => {
  try {
    const user = await requireRole(c, 'founder');
    await ensureSchema(c.env);
    const row = await loadOwned(c, c.req.param('uid'), user);
    if (row === 'notfound') return c.json({ detail: 'Not found' }, 404);
    if (row === 'forbidden') return c.json({ detail: 'Forbidden' }, 403);
    const body = await c.req.json().catch(() => ({} as any));
    const title = body.title ? String(body.title).slice(0, 300) : null;
    if (!title) return c.json({ detail: 'title required' }, 400);
    await c.env.DB.prepare('INSERT INTO contact_tasks (contact_id, title, due_date, created_by, created_at) VALUES (?, ?, ?, ?, ?)')
      .bind(row.id, title, body.due_date ? String(body.due_date).slice(0, 32) : null, user.id, nowIso()).run();
    return c.json({ ok: true }, 201);
  } catch (e) { return mapError(c, e); }
});

// POST /api/contacts/:uid/tasks/:taskId/toggle — flip a task done/undone
r.post('/:uid/tasks/:taskId/toggle', async (c) => {
  try {
    const user = await requireRole(c, 'founder');
    await ensureSchema(c.env);
    const row = await loadOwned(c, c.req.param('uid'), user);
    if (row === 'notfound') return c.json({ detail: 'Not found' }, 404);
    if (row === 'forbidden') return c.json({ detail: 'Forbidden' }, 403);
    const taskId = Number(c.req.param('taskId'));
    const t = await c.env.DB.prepare('SELECT id, done FROM contact_tasks WHERE id = ? AND contact_id = ?').bind(taskId, row.id).first<{ id: number; done: number }>();
    if (!t) return c.json({ detail: 'Not found' }, 404);
    await c.env.DB.prepare('UPDATE contact_tasks SET done = ? WHERE id = ?').bind(t.done ? 0 : 1, taskId).run();
    return c.json({ ok: true, done: t.done ? 0 : 1 });
  } catch (e) { return mapError(c, e); }
});

// POST /api/contacts/:uid/promote — create/link a REAL downstream record.
//
// Customers → a Customer Discovery interview (discovery_interviews); investors
// → a raise-pipeline prospect (raise_prospects). Idempotent: a re-promote (or
// double-click / retry) returns the existing linked record instead of creating
// a duplicate. The contact links back via promoted_ref_id (interpreted through
// promoted_to). Concurrency is guarded by only letting the request that flips
// promoted_ref_id from NULL win; the loser deletes its just-created row and
// returns the winner's — mirroring the waitlist→interview promote in
// routes/progress.ts. Advisors → an Advisory Suite directory profile (plus an
// invitation email). Others (partner/cofounder) have no downstream module and
// stay in Contacts.
r.post('/:uid/promote', async (c) => {
  try {
    const user = await requireRole(c, 'founder');
    await ensureSchema(c.env);
    const row = await loadOwned(c, c.req.param('uid'), user);
    if (row === 'notfound') return c.json({ detail: 'Not found' }, 404);
    if (row === 'forbidden') return c.json({ detail: 'Forbidden' }, 403);
    const db = c.env.DB;

    // ---- Customer → Customer Discovery interview ----
    if (row.audience === 'customer') {
      await ensureDiscoveryInterviewFeaturedColumn(c.env);
      await ensureDiscoveryValidationRatingColumns(c.env);

      // Idempotent — return the existing interview unless the link dangles
      // (interview since deleted → fall through and re-create).
      if (row.promoted_to === 'discovery' && row.promoted_ref_id) {
        const existing = await db.prepare('SELECT * FROM discovery_interviews WHERE id = ?')
          .bind(row.promoted_ref_id).first<any>();
        if (existing) {
          const fresh = await db.prepare('SELECT * FROM contacts WHERE id = ?').bind(row.id).first<ContactRow>();
          return c.json({ ...fresh, record: existing, already_promoted: true });
        }
      }

      // Free-tier cap mirrors create-interview / waitlist-promote so the button
      // is not a tier-cap bypass. Explicit 402 — never a silent fallback.
      if (holdsLicence(user, 'founder') && !userMeetsTier(user, 'growth')) {
        const cnt = await db.prepare("SELECT COUNT(*) AS n FROM discovery_interviews WHERE project_id = ? AND kind = 'interview'")
          .bind(row.project_id).first<{ n: number }>();
        if (Number(cnt?.n ?? 0) >= FREE_TIER_LIMITS.discoveryInterviews) {
          return c.json({ detail: `Free tier is capped at ${FREE_TIER_LIMITS.discoveryInterviews} customer interviews. Upgrade to Validate + Build to promote more.` }, 402);
        }
      }

      const intervieweeName = (row.name && row.name.trim()) ? row.name.trim() : row.email;
      const notes = `Promoted from Contacts (${row.source || 'landing'}). Contact: ${row.email}`;
      const res = await db.prepare(
        `INSERT INTO discovery_interviews
           (project_id, interviewee_name, interviewee_role, interview_date,
            notes, hypotheses_json, pains_json, featured,
            validation_rating, validation_comment, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        row.project_id, intervieweeName, null, nowIso().slice(0, 10),
        notes, '[]', '[]', 0, null, null, nowIso(), nowIso(),
      ).run();
      const newId = lastInsertId(res);

      const upd = await db.prepare(
        `UPDATE contacts SET promoted_to='discovery', promoted_ref_id=?, status='qualified', last_activity_at=?, updated_at=?
          WHERE id=? AND (promoted_ref_id IS NULL OR promoted_ref_id = ?)`,
      ).bind(newId, nowIso(), nowIso(), row.id, row.promoted_ref_id).run();
      if (changedRows(upd) === 0) {
        // Lost the race — drop our interview and return the winner's link.
        await db.prepare('DELETE FROM discovery_interviews WHERE id = ?').bind(newId).run();
        const winner = await db.prepare('SELECT * FROM contacts WHERE id = ?').bind(row.id).first<ContactRow>();
        const winnerRec = winner?.promoted_ref_id
          ? await db.prepare('SELECT * FROM discovery_interviews WHERE id = ?').bind(winner.promoted_ref_id).first<any>()
          : null;
        return c.json({ ...winner, record: winnerRec, already_promoted: true });
      }

      await logPromotion(c.env, user, row.project_id, `promoted ${row.email} to a customer interview`);
      const fresh = await db.prepare('SELECT * FROM contacts WHERE id = ?').bind(row.id).first<ContactRow>();
      const record = await db.prepare('SELECT * FROM discovery_interviews WHERE id = ?').bind(newId).first<any>();
      return c.json({ ...fresh, record });
    }

    // ---- Investor → the canonical prospect writer ----
    if (row.audience === 'investor') {
      const { promoteLegacyInvestor } = await import('../services/raiseProspectWriters');
      const promoted = await promoteLegacyInvestor(c.env, { projectId: row.project_id, userId: user.id, contactId: row.id });
      if (!promoted.already_promoted) await logPromotion(c.env, user, row.project_id, 'promoted an investor to the raise pipeline');
      return c.json(promoted);
    }

    // ---- Advisor → Advisory Suite directory profile ----
    if (row.audience === 'advisor') {
      await ensureAdvisorProfilesSchema(c.env);

      // Idempotent — return the existing profile unless the link dangles
      // (profile since deleted → fall through and re-create).
      if (row.promoted_to === 'advisory' && row.promoted_ref_id) {
        const existing = await db.prepare('SELECT * FROM advisor_profiles WHERE id = ?')
          .bind(row.promoted_ref_id).first<any>();
        if (existing) {
          const fresh = await db.prepare('SELECT * FROM contacts WHERE id = ?').bind(row.id).first<ContactRow>();
          return c.json({ ...fresh, record: existing, already_promoted: true });
        }
      }

      // Advisor profiles are founder-scoped. Derive the owner from the contact's
      // project, falling back to the promoting founder — refuse rather than
      // create an orphan invisible to every directory view.
      const project = await db.prepare('SELECT name, founder_id, company_id FROM projects WHERE id = ?')
        .bind(row.project_id).first<{ name: string | null; founder_id: number | null; company_id: number | null }>();
      const founderId = project?.founder_id ?? user.founder_id ?? null;
      if (!founderId) return c.json({ detail: 'Cannot resolve an owner for this advisor.' }, 400);
      // Company scoping, stage 9: the new profile lands in the same company as
      // the project it came from, falling back to the promoter's active one —
      // the same order the owner is derived in, two lines up. Neither
      // available means NULL, which reads as "under every company"; guessing a
      // company here would file the advisor under a firm nobody named.
      const advisorCompanyId = project?.company_id ?? await activeCompanyFor(c, user);

      const advisorName = (row.name && row.name.trim()) ? row.name.trim() : row.email;
      // Promotion from the Contacts waitlist is the Brand & Landing pipeline, a
      // trusted source — the advisor's email stays visible in the directory.
      const res = await db.prepare(
        `INSERT INTO advisor_profiles
           (founder_id, name, email, source, status, source_contact_id, created_at, updated_at, company_id)
         VALUES (?, ?, ?, 'brand-landing', 'active', ?, ?, ?, ?)`,
      ).bind(founderId, advisorName, row.email, row.id, nowIso(), nowIso(), advisorCompanyId).run();
      const newId = lastInsertId(res);

      const upd = await db.prepare(
        `UPDATE contacts SET promoted_to='advisory', promoted_ref_id=?, status='qualified', last_activity_at=?, updated_at=?
          WHERE id=? AND (promoted_ref_id IS NULL OR promoted_ref_id = ?)`,
      ).bind(newId, nowIso(), nowIso(), row.id, row.promoted_ref_id).run();
      if (changedRows(upd) === 0) {
        // Lost the race — drop our profile and return the winner's link.
        await db.prepare('DELETE FROM advisor_profiles WHERE id = ?').bind(newId).run();
        const winner = await db.prepare('SELECT * FROM contacts WHERE id = ?').bind(row.id).first<ContactRow>();
        const winnerRec = winner?.promoted_ref_id
          ? await db.prepare('SELECT * FROM advisor_profiles WHERE id = ?').bind(winner.promoted_ref_id).first<any>()
          : null;
        return c.json({ ...winner, record: winnerRec, already_promoted: true });
      }

      // Invite the advisor to join (reuse the /contacts/invite email path). A
      // send failure never rolls back the profile — surface email_sent /
      // email_error so the founder can retry, mirroring POST /invite.
      const link = c.env.APP_URL || c.env.PUBLIC_BASE_URL || 'https://axal.vc';
      const inviteMsg = `You've been invited to join ${project?.name || 'the venture'} as an advisor.`;
      let emailSent = false;
      let emailError: string | null = null;
      try {
        emailSent = await sendContactInviteEmail(
          c.env, row.email, advisorName, user.name || 'Axal StudioOS',
          user.email || '', project?.name || '', link, inviteMsg,
        );
        if (!emailSent) emailError = 'Email provider is not configured or rejected the message';
      } catch (e: any) {
        emailError = e?.message || 'Unknown error sending invite email';
      }

      await logPromotion(c.env, user, row.project_id, `promoted ${row.email} to the advisory directory`);
      const fresh = await db.prepare('SELECT * FROM contacts WHERE id = ?').bind(row.id).first<ContactRow>();
      const record = await db.prepare('SELECT * FROM advisor_profiles WHERE id = ?').bind(newId).first<any>();
      return c.json({ ...fresh, record, email_sent: emailSent, ...(emailError ? { email_error: emailError } : {}) });
    }

    return c.json({ detail: 'This audience has no promotion target; manage it here.' }, 400);
  } catch (e) { return mapError(c, e); }
});

export default r;

// D653: statements execute in the SAME atomic batch as the recipient response.
// A unique response nonce is the claim; every statement also rechecks the call
// and investor. No new CRM is introduced and retries reuse existing entries.
export function roundCallPipelineStatements(env: Env, opts: {
  callId: number; projectId: number; investorId: number; name: string; email: string;
  at: string; claim: string; commitmentCents: number | null;
}): D1PreparedStatement[] {
  const email = opts.email.toLowerCase();
  const guard = "EXISTS(SELECT 1 FROM round_call_recipients rr JOIN round_calls rc ON rc.id=rr.call_id JOIN users ru ON ru.id=rr.investor_user_id WHERE rr.call_id=? AND rr.investor_user_id=? AND rr.response_claim=? AND rc.state='sent' AND rc.target_close>=? AND ru.role='investor' AND ru.is_active=1 AND ru.kyc_status='approved')";
  const claim = [opts.callId, opts.investorId, opts.claim, opts.at.slice(0,10)];
  // New stores use cents; the canonical Raise pipeline stores dollar amounts.
  const amount = opts.commitmentCents == null ? null : opts.commitmentCents / 100;
  return [
    env.DB.prepare("INSERT INTO raise_rounds(uid,project_id,name,target_amount,close_date,status,created_at,updated_at) SELECT ?,project_id,name,amount_cents/100.0,target_close,'active',?,? FROM round_calls WHERE id=? AND NOT EXISTS(SELECT 1 FROM raise_rounds WHERE project_id=? AND status='active') AND " + guard)
      .bind(newUid(),opts.at,opts.at,opts.callId,opts.projectId,...claim),
    env.DB.prepare("UPDATE round_calls SET round_id=(SELECT id FROM raise_rounds WHERE project_id=? AND status='active' ORDER BY id DESC LIMIT 1) WHERE id=? AND round_id IS NULL AND " + guard)
      .bind(opts.projectId,opts.callId,...claim),
    env.DB.prepare("INSERT INTO contacts(uid,project_id,audience,routed_to,name,email,source,status,last_activity_at,created_at,updated_at) SELECT ?,?,'investor','raise',?,?,'round_call','qualified',?,?,? WHERE NOT EXISTS(SELECT 1 FROM contacts WHERE project_id=? AND LOWER(email)=? AND audience='investor') AND " + guard)
      .bind(newUid(),opts.projectId,opts.name,email,opts.at,opts.at,opts.at,opts.projectId,email,...claim),
    env.DB.prepare("INSERT INTO raise_prospects(uid,project_id,contact_id,name,email,stage,created_at,updated_at) SELECT ?,?,id,?,?,'contacted',?,? FROM contacts WHERE project_id=? AND LOWER(email)=? AND audience='investor' AND NOT EXISTS(SELECT 1 FROM raise_prospects WHERE project_id=? AND LOWER(email)=?) AND " + guard + " ORDER BY id LIMIT 1")
      .bind(newUid(),opts.projectId,opts.name,email,opts.at,opts.at,opts.projectId,email,opts.projectId,email,...claim),
    env.DB.prepare("UPDATE raise_prospects SET contact_id=COALESCE(contact_id,(SELECT id FROM contacts WHERE project_id=? AND LOWER(email)=? AND audience='investor' ORDER BY id LIMIT 1)),stage=CASE WHEN ? IS NOT NULL THEN 'committed' WHEN stage='to_contact' THEN 'contacted' ELSE stage END,amount=CASE WHEN ? IS NOT NULL AND COALESCE(commit_status,'') NOT IN ('signed','wired') THEN ? ELSE amount END,commit_status=CASE WHEN ? IS NOT NULL AND COALESCE(commit_status,'') NOT IN ('signed','wired') THEN 'soft' ELSE commit_status END,updated_at=? WHERE project_id=? AND LOWER(email)=? AND " + guard)
      .bind(opts.projectId,email,amount,amount,amount,amount,opts.at,opts.projectId,email,...claim),
    env.DB.prepare("UPDATE contacts SET last_activity_at=?,updated_at=? WHERE project_id=? AND LOWER(email)=? AND audience='investor' AND " + guard)
      .bind(opts.at,opts.at,opts.projectId,email,...claim),
  ];
}
