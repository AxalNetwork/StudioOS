import { readJsonObject } from '../util/jsonBody';
import { optionalId, optionalNumber, optionalText, requiredId, validateCreateFields } from '../util/createFields';
import { dealActivitySources } from '../services/dealActivitySources';
import { notifyInvitationAnswer } from '../services/dealInvitationAnswer';
import { investorPreviewRefusal } from '../util/investorPreview';
import { holdsLicence, heldLicences } from '../services/accountLicences';
import { dealAudience, dealAudiences, hasActiveDealNda, investorHasDealRelationship, isDealOwner, isDealStaff, namesInvestors, ndaExempt, type DealAudience } from '../services/dealAccess';
import { Hono } from 'hono';
import type { Env, User } from '../types';
import { schedulePush } from '../integrations/autopush';
import { getSQL } from '../db';
import { investorActiveCompany } from './_investorProjectScope';
import { openConditionsOnDeal } from './ic';
import { STARTUP_NOT_PUBLIC_STATUSES } from '../services/startupProfileVisibility';
import { activeCompanyFor } from '../middleware/activeCompany';
import { selectJwt, requireAuth, requireRole, requireApprovedKyc, requireAdmin, canAccessFounderResource } from '../auth';
import { allTermsWithheldFrom, dealsUnlistedTo, teaserRow, termsWithheldFrom } from '../services/dealDiscovery';
import { dealHiddenFrom, editorialKeys, hiddenDealIds, hiddenJson, preparationManagesDeal, PREPARATION_MANAGED_TERMS, readReleasedTerms, withoutHidden } from '../services/dealPreparation';
import { assertAdminAct } from '../services/fundAdminAccess';
import { isPassReason, passReasonLabel, PASS_REASON_KEYS, PASS_REASON_UNRECORDED } from '../services/dealPassTaxonomy';
import { buildPassBreakdown, buildStageFunnel, DEAL_METRIC_UNAVAILABLE } from '../services/dealAnalytics';
import { ensureDealPassSchema, stageRecordingStartedAt } from '../services/dealStageHistory';
import { newUid, nowIso } from './_t13t14t15_helpers';
import { logAdminAction } from '../services/adminAudit';
import { logDealRoomAction } from '../services/dealRoomAudit';
import { INTAKE_LINE, LEAD_ADMIN_ONLY, NOT_YOUR_ROUND, canMoveRound, readStudioLens } from '../services/dealStudioLens';
import { closingWorkspaceRefusal } from '../services/dealClosingAccess';
import { refuse } from '../util/refusal';
import { investorEvidence, RaiseEvidenceError, staffEvidence } from '../services/raiseEvidence';
import {
  DEAL_MOVED, DEAL_STATUSES, DB_NOW, MOVE_COLUMNS, PASS_THROUGH_ROUTE, PASSED_STATUS, PIPELINE as DEAL_PIPELINE,
  createDeal, initialStatus, runMove, writeFields, type MoveColumn,
} from '../services/dealTransitions';

const deals = new Hono<{ Bindings: Env }>();

// D5454 (#5454): the private preparation boundary. A deal whose preparation metadata is not positively released
// answers every by-id route here, reads and writes alike, exactly as a deal that does not exist. The id is parsed
// the way each route parses it (`parseInt`), so `/12abc` cannot slip past as a different id. It runs before the
// route's own gate and reads no caller, so it grants nothing and the auth inventory reads each route's gate alone.
// The only rows it can answer for are deals with unknown or corrupt preparation metadata (a never-released draft
// owns no deal row), and the reply names nothing.
deals.use('/:id/*', async (c, next) => {
  const id = parseInt(c.req.param('id'));
  if (!Number.isSafeInteger(id) || id <= 0) return next();
  if (await dealHiddenFrom(c.env, id, 'transactional')) return c.json({ error: 'Deal not found' }, 404);
  return next();
});

// Task #4, #127, D4632 — the stages, and the one policy for birth and moves.
const PIPELINE: readonly string[] = DEAL_PIPELINE;

// SQLite datetime('now') yields 'YYYY-MM-DD HH:MM:SS' in UTC — normalise so
// `new Date` parses it as UTC rather than local.
function normTs(s: any): number | null {
  if (!s) return null;
  const raw = String(s);
  const iso = raw.includes('T') ? raw : raw.replace(' ', 'T') + 'Z';
  const t = new Date(iso).getTime();
  return Number.isFinite(t) ? t : null;
}

function daysInStage(row: any): number | null {
  const ref = normTs(row.stage_changed_at || row.updated_at || row.created_at);
  if (ref === null) return null;
  const d = Math.floor((Date.now() - ref) / 86_400_000);
  return d > 0 ? d : 0;
}

// Mirror FastAPI _serialize_deal: attach progress_pct + days_in_stage.
function enrichDeal(row: any): any {
  const target = row.target_raise ?? row.amount;
  const committed = row.capital_committed;
  const progress = target != null && Number.isFinite(Number(target)) && Number(target) > 0
    && committed != null && Number.isFinite(Number(committed))
    ? Math.round((Number(committed) / Number(target)) * 1000) / 10 : null;
  return { ...row, currency: row.currency ?? 'USD', progress_pct: progress, days_in_stage: daysInStage(row) };
}

const isPrivilegedRole = (user: User) =>
  user.role === 'admin' || holdsLicence(user, 'partner') || holdsLicence(user, 'investor');

/** Internal deal-team fields never leave staff responses. */
export function serializeDeal(row: any, role: string): any {
  const result = enrichDeal(row);
  if (role !== 'admin' && role !== 'partner') {
    delete result.notes;
    delete result.pass_reason;
    delete result.pass_note;
    delete result.passed_by_user_id;
  }
  return result;
}

deals.get('/', async (c) => {
  const user = await requireAuth(c);
  const status = c.req.query('status');
  // Investors can narrow the firm-wide funnel to "my deals". The relationship
  // predicate deliberately matches canReadDeal below so every listed card has
  // a working, authorized deal-room destination.
  const scope = c.req.query('scope');
  const sql = getSQL(c.env);
  // D4631 part 2: which list the caller reads follows the deal audience policy (services/dealAccess.ts) by the
  // licences they hold, never the primary role alone. Deal staff (the admin, or the partner licence) read the
  // studio's whole list; a holder of the investor licence reads the marketplace, each row marked by their own
  // relationship to that deal (`dealAudiences`); anyone else reads only their own venture's deals (the `owner`
  // relationship). Whatever the list, each row leaves through `serializeDeal` by the staff licence.
  const staff = isDealStaff(user);
  const investorReader = !staff && holdsLicence(user, 'investor');
  const isPrivileged = staff || investorReader;
  // IDOR guard: founders can only list deals on their own projects.
  let rows: any;
  // Task #16 — surface founder_user_id on the listing so investors/admins can
  // render the per-founder TrustScoreBadge inline next to FounderRiskBadge
  // without an extra round-trip per row.
  if (isPrivileged) {
    rows = status
      ? await sql`SELECT d.*, (SELECT COALESCE(SUM(cm.amount), 0) FROM commitments cm WHERE cm.deal_id = d.id AND cm.status = 'confirmed') AS capital_committed, p.name as project_name, p.sector as project_sector, pr.name as partner_name, lp.name as lead_partner_name, f.id as founder_user_id, p.founder_id AS row_founder_id FROM deals d LEFT JOIN projects p ON d.project_id = p.id LEFT JOIN partners pr ON d.partner_id = pr.id LEFT JOIN users lp ON lp.id = d.lead_partner_id LEFT JOIN users f ON f.founder_id = p.founder_id WHERE d.status = ${status} AND (p.id IS NULL OR p.deleted_at IS NULL) ORDER BY d.created_at DESC`
      : await sql`SELECT d.*, (SELECT COALESCE(SUM(cm.amount), 0) FROM commitments cm WHERE cm.deal_id = d.id AND cm.status = 'confirmed') AS capital_committed, p.name as project_name, p.sector as project_sector, pr.name as partner_name, lp.name as lead_partner_name, f.id as founder_user_id, p.founder_id AS row_founder_id FROM deals d LEFT JOIN projects p ON d.project_id = p.id LEFT JOIN partners pr ON d.partner_id = pr.id LEFT JOIN users lp ON lp.id = d.lead_partner_id LEFT JOIN users f ON f.founder_id = p.founder_id WHERE (p.id IS NULL OR p.deleted_at IS NULL) ORDER BY d.created_at DESC`;
    // Task #82 — annotate each deal with is_member (is this investor in the
    // dealroom?) so the SPA can render "View room" vs "Join room", and apply
    // the optional scope=mine relationship filter.
    if (investorReader) {
      await ensureInvestorPaywallSchema(c.env);
      // Company scoping, stage 6. The deal LIST above is deliberately NOT
      // narrowed — browsing open deals is a marketplace, and an investor is
      // meant to see deals they have no relationship with yet. What narrows is
      // every claim about THIS firm: whether they are in the room, and the
      // `scope=mine` filter. A dealroom joined under their other company must
      // read as "Join room" here, not as membership.
      //
      // `companyId === null` (no company selected, or a forged header) leaves
      // all three reads unnarrowed, and a relationship row with
      // `company_id IS NULL` stays visible under every company — the same
      // reading `projectInActiveCompany` uses.
      const companyId = await investorActiveCompany(c, user);
      const memberRows = companyId === null
        ? await sql`SELECT deal_id FROM investor_dealroom_members WHERE investor_user_id = ${user.id}`
        : await sql`SELECT deal_id FROM investor_dealroom_members WHERE investor_user_id = ${user.id} AND (company_id = ${companyId} OR company_id IS NULL)`;
      const memberSet = new Set<number>((memberRows as any[]).map((r) => Number(r.deal_id)));
      // D1237: a room request is not deal access. D4631 part 2: `can_read` is the caller's deal audience for that
      // row (their own venture, or an invitation or commitment), in one batch; never inferred from membership.
      const audiences = await dealAudiences(c.env, user, (rows as any[]).map((d) => ({ id: Number(d.id), founder_id: d.row_founder_id ?? null })));
      rows = (rows as any[]).map((d) => ({ ...d, is_member: memberSet.has(Number(d.id)) ? 1 : 0, can_read: (audiences.get(Number(d.id)) ?? 'none') !== 'none' }));
      if (scope === 'mine') {
        const invitedRows = companyId === null
          ? await sql`SELECT deal_id FROM deal_invitations WHERE investor_user_id = ${user.id}`
          : await sql`SELECT deal_id FROM deal_invitations WHERE investor_user_id = ${user.id} AND (company_id = ${companyId} OR company_id IS NULL)`;
        const committedRows = companyId === null
          ? await sql`SELECT deal_id FROM commitments WHERE investor_user_id = ${user.id}`
          : await sql`SELECT deal_id FROM commitments WHERE investor_user_id = ${user.id} AND (company_id = ${companyId} OR company_id IS NULL)`;
        const readable = new Set<number>([
          ...(invitedRows as any[]).map((r) => Number(r.deal_id)),
          ...(committedRows as any[]).map((r) => Number(r.deal_id)),
        ]);
        rows = (rows as any[]).filter((d) => readable.has(Number(d.id)));
      }
    }
  } else {
    // The `owner` relationship needs the founder licence as well as a founder id (canAccessFounderResource).
    if (!user.founder_id || !holdsLicence(user, 'founder')) { await sql.end(); return c.json([]); }
    // The founder branch is an inlined ownership query, so it carries the
    // company clause directly — the same `(p.company_id = ? OR p.company_id IS
    // NULL)` the five loaders and the project picker use. Without it a founder
    // would see deals for projects the picker had already stopped showing.
    const founderCompanyId = await investorActiveCompany(c, user);
    rows = status
      ? (founderCompanyId === null
        ? await sql`SELECT d.*, (SELECT COALESCE(SUM(cm.amount), 0) FROM commitments cm WHERE cm.deal_id = d.id AND cm.status = 'confirmed') AS capital_committed, p.name as project_name, p.sector as project_sector, pr.name as partner_name, f.id as founder_user_id FROM deals d LEFT JOIN projects p ON d.project_id = p.id LEFT JOIN partners pr ON d.partner_id = pr.id LEFT JOIN users f ON f.founder_id = p.founder_id WHERE d.status = ${status} AND p.founder_id = ${user.founder_id} AND p.deleted_at IS NULL ORDER BY d.created_at DESC`
        : await sql`SELECT d.*, (SELECT COALESCE(SUM(cm.amount), 0) FROM commitments cm WHERE cm.deal_id = d.id AND cm.status = 'confirmed') AS capital_committed, p.name as project_name, p.sector as project_sector, pr.name as partner_name, f.id as founder_user_id FROM deals d LEFT JOIN projects p ON d.project_id = p.id LEFT JOIN partners pr ON d.partner_id = pr.id LEFT JOIN users f ON f.founder_id = p.founder_id WHERE d.status = ${status} AND p.founder_id = ${user.founder_id} AND (p.company_id = ${founderCompanyId} OR p.company_id IS NULL) AND p.deleted_at IS NULL ORDER BY d.created_at DESC`)
      : (founderCompanyId === null
        ? await sql`SELECT d.*, (SELECT COALESCE(SUM(cm.amount), 0) FROM commitments cm WHERE cm.deal_id = d.id AND cm.status = 'confirmed') AS capital_committed, p.name as project_name, p.sector as project_sector, pr.name as partner_name, f.id as founder_user_id FROM deals d LEFT JOIN projects p ON d.project_id = p.id LEFT JOIN partners pr ON d.partner_id = pr.id LEFT JOIN users f ON f.founder_id = p.founder_id WHERE p.founder_id = ${user.founder_id} AND p.deleted_at IS NULL ORDER BY d.created_at DESC`
        : await sql`SELECT d.*, (SELECT COALESCE(SUM(cm.amount), 0) FROM commitments cm WHERE cm.deal_id = d.id AND cm.status = 'confirmed') AS capital_committed, p.name as project_name, p.sector as project_sector, pr.name as partner_name, f.id as founder_user_id FROM deals d LEFT JOIN projects p ON d.project_id = p.id LEFT JOIN partners pr ON d.partner_id = pr.id LEFT JOIN users f ON f.founder_id = p.founder_id WHERE p.founder_id = ${user.founder_id} AND (p.company_id = ${founderCompanyId} OR p.company_id IS NULL) AND p.deleted_at IS NULL ORDER BY d.created_at DESC`);
  }
  await sql.end();
  // D5454: a never-released or unknown preparation never lists; a withdrawn/archived release lists only to deal
  // staff, the venture's owner and an investor already related to it (`can_read`).
  const privateIds = await hiddenDealIds(c.env, 'transactional');
  rows = withoutHidden(rows as any[], privateIds, (d: any) => d.id);
  // The founder branch above reads only the caller's own ventures, so it keeps them.
  if (investorReader) {
    const unlisted = await hiddenDealIds(c.env, 'discovery');
    rows = (rows as any[]).filter((d: any) => !unlisted.has(Number(d.id)) || d.can_read === true);
    // D5458 part 6: on a release to an invited audience, an investor without the venture's NDA reads the teaser.
    const teaser = await termsWithheldFrom(c.env, user, (rows as any[]).map((d: any) => ({ id: Number(d.id), founder_id: d.row_founder_id ?? null })));
    if (teaser.size) rows = (rows as any[]).map((d: any) => (teaser.has(Number(d.id)) ? teaserRow(d) : d));
  }
  // D4631: the studio's internal fields leave to staff by licence, not by primary role.
  // `row_founder_id` decided the row's audience; it is an internal key and never leaves.
  return c.json((rows as any[]).map(({ row_founder_id: _founder, ...row }) => serializeDeal(row, isDealStaff(user) ? 'admin' : 'member')));
});

// ---------------------------------------------------------------------------
// Task #4 — Funnel aggregates for the Deal Flow cards (privileged roles only).
// ---------------------------------------------------------------------------
deals.get('/funnel', async (c) => {
  const user = await requireAuth(c);
  if (!isPrivilegedRole(user)) return c.json({ stages: [], total: 0 });
  // D5454: counted over the same population the caller's list shows.
  const hidden = hiddenJson(await dealsUnlistedTo(c.env, user));
  // D5458 part 7: a deal whose terms wait for the venture's NDA is counted, and adds nothing to a stage's amounts.
  const withheld = hiddenJson(await allTermsWithheldFrom(c.env, user));
  const sql = getSQL(c.env);
  const rows = await sql`
    SELECT d.status AS stage,
           COUNT(*) AS count,
           COALESCE(SUM(CASE WHEN w.value IS NULL THEN COALESCE(d.target_raise, d.amount, 0) ELSE 0 END), 0) AS total_target,
           COALESCE(SUM(CASE WHEN w.value IS NULL THEN (SELECT COALESCE(SUM(cm.amount), 0) FROM commitments cm WHERE cm.deal_id = d.id AND cm.status = 'confirmed') ELSE 0 END), 0) AS total_committed,
           COUNT(w.value) AS terms_withheld,
           SUM(CASE WHEN d.created_at >= datetime('now', '-7 days') THEN 1 ELSE 0 END) AS added_7d
    FROM deals d
    LEFT JOIN projects p ON p.id = d.project_id
    LEFT JOIN json_each(${withheld}) w ON CAST(w.value AS INTEGER) = d.id
    WHERE (p.id IS NULL OR p.deleted_at IS NULL)
      AND d.id NOT IN (SELECT CAST(value AS INTEGER) FROM json_each(${hidden}))
    GROUP BY d.status`;
  await sql.end();
  const byStage: Record<string, any> = {};
  for (const r of rows as any[]) byStage[r.stage] = r;
  const stages = [...PIPELINE, 'rejected'].map((stage) => {
    const r = byStage[stage] || {};
    return {
      stage,
      count: Number(r.count || 0),
      total_target: Number(r.total_target || 0),
      total_committed: Number(r.total_committed || 0),
      terms_withheld: Number(r.terms_withheld || 0),
      added_7d: Number(r.added_7d || 0),
    };
  });
  return c.json({ stages, total: stages.reduce((n, s) => n + s.count, 0) });
});

// ---------------------------------------------------------------------------
// D1242 (#3255) — the Studio lens: every round for an admin or an Operating
// Partner, with its lead, its investors and who set a Not raising round so.
// Registered above `/:id`.
// ---------------------------------------------------------------------------
deals.get('/studio', async (c) => {
  const user = await requireRole(c, 'partner');
  return c.json(await readStudioLens(c.env, user));
});

// ---------------------------------------------------------------------------
// Task #127 — pass + stage analytics. Registered above `/:id` so the literal
// paths are not swallowed by the id route.
// ---------------------------------------------------------------------------

/**
 * Why we passed. Pass data is the fund's memory: revisiting a valuation pass a
 * year later is the point of recording it, so this endpoint is a query surface
 * first and a chart second — `?reason=` returns the deals behind a bucket.
 */
deals.get('/pass-analytics', async (c) => {
  const user = await requireAuth(c);
  if (!isPrivilegedRole(user)) return c.json({ detail: 'Forbidden' }, 403);
  await ensureDealPassSchema(c.env);
  // D5454: the counts and the deals behind a bucket leave out what the caller's list leaves out.
  const hidden = hiddenJson(await dealsUnlistedTo(c.env, user));
  const sql = getSQL(c.env);

  // D1242 (#2423 item 6): a round intake scoring set to Not raising is not a
  // pass, so it is counted apart, never as a pass "before a reason was
  // required". `services/dealStudioLens.ts` reads the same evidence.
  const counts = await sql`
    SELECT d.pass_reason AS pass_reason, COUNT(*) AS count
      FROM deals d
      LEFT JOIN projects p ON p.id = d.project_id
     WHERE d.status = ${PASSED_STATUS}
       AND (p.id IS NULL OR p.deleted_at IS NULL)
       AND d.id NOT IN (SELECT CAST(value AS INTEGER) FROM json_each(${hidden}))
       AND NOT (d.passed_by_user_id IS NULL
                AND NOT EXISTS (SELECT 1 FROM deal_stage_events e WHERE e.deal_id = d.id AND e.to_stage = ${PASSED_STATUS} AND e.actor_user_id IS NOT NULL)
                AND EXISTS (SELECT 1 FROM activity_logs a WHERE a.project_id = d.project_id AND a.action = 'auto_scored' AND a.details LIKE ${INTAKE_LINE}))
     GROUP BY d.pass_reason`;
  const breakdown = buildPassBreakdown(counts as any[]);
  const [intake] = await sql`
    SELECT COUNT(*) AS n
      FROM deals d
      LEFT JOIN projects p ON p.id = d.project_id
     WHERE d.status = ${PASSED_STATUS}
       AND (p.id IS NULL OR p.deleted_at IS NULL)
       AND d.id NOT IN (SELECT CAST(value AS INTEGER) FROM json_each(${hidden}))
       AND d.passed_by_user_id IS NULL
       AND NOT EXISTS (SELECT 1 FROM deal_stage_events e WHERE e.deal_id = d.id AND e.to_stage = ${PASSED_STATUS} AND e.actor_user_id IS NOT NULL)
       AND EXISTS (SELECT 1 FROM activity_logs a WHERE a.project_id = d.project_id AND a.action = 'auto_scored' AND a.details LIKE ${INTAKE_LINE})`;

  // A reason the caller did not ask about returns no deals rather than all of
  // them — an unfiltered dump of every pass is a different, larger disclosure.
  const reason = c.req.query('reason');
  let matches: any[] = [];
  if (reason && isPassReason(reason)) {
    matches = (await sql`
      SELECT d.id, d.uid, d.pass_reason, d.pass_note, d.passed_at,
             p.name AS project_name, p.sector AS project_sector,
             u.name AS passed_by_name
        FROM deals d
        LEFT JOIN projects p ON p.id = d.project_id
        LEFT JOIN users u ON u.id = d.passed_by_user_id
       WHERE d.status = ${PASSED_STATUS} AND d.pass_reason = ${reason}
         AND (p.id IS NULL OR p.deleted_at IS NULL)
         AND d.id NOT IN (SELECT CAST(value AS INTEGER) FROM json_each(${hidden}))
       ORDER BY d.passed_at DESC
       LIMIT 100`) as any[];
  } else if (reason === PASS_REASON_UNRECORDED) {
    matches = (await sql`
      SELECT d.id, d.uid, d.pass_reason, d.pass_note, d.passed_at,
             p.name AS project_name, p.sector AS project_sector,
             u.name AS passed_by_name
        FROM deals d
        LEFT JOIN projects p ON p.id = d.project_id
        LEFT JOIN users u ON u.id = d.passed_by_user_id
       WHERE d.status = ${PASSED_STATUS} AND d.pass_reason IS NULL
         AND (p.id IS NULL OR p.deleted_at IS NULL)
         AND d.id NOT IN (SELECT CAST(value AS INTEGER) FROM json_each(${hidden}))
         AND NOT (d.passed_by_user_id IS NULL
                  AND NOT EXISTS (SELECT 1 FROM deal_stage_events e WHERE e.deal_id = d.id AND e.to_stage = ${PASSED_STATUS} AND e.actor_user_id IS NOT NULL)
                  AND EXISTS (SELECT 1 FROM activity_logs a WHERE a.project_id = d.project_id AND a.action = 'auto_scored' AND a.details LIKE ${INTAKE_LINE}))
       ORDER BY COALESCE(d.passed_at, d.updated_at) DESC
       LIMIT 100`) as any[];
  }

  await sql.end();
  // D4631: the pass taxonomy (counts and reasons) is a shared aggregate; the pass's own note and who passed are the
  // studio's, so they leave only to deal staff.
  if (!isDealStaff(user)) matches = matches.map(({ pass_note: _note, passed_by_name: _by, ...rest }) => rest);
  return c.json({
    total: breakdown.total,
    buckets: breakdown.buckets,
    unrecorded: breakdown.unrecorded,
    // Named explicitly so the UI can say WHY a bucket has no reason rather
    // than leaving the operator to assume the data is merely missing.
    unrecorded_note: breakdown.unrecorded > 0
      ? 'These deals were passed before a reason was required. They are not backfilled — a guessed reason would corrupt the record.'
      : null,
    // D1242: rounds intake scoring set to Not raising, which are not passes.
    intake_not_raising: Number((intake as any)?.n ?? 0),
    reason: reason || null,
    deals: matches,
  });
});

/**
 * Stage funnel over RECORDED transitions.
 *
 * `recording_started_at` is not decoration. Stage history begins at migration
 * 176; a conversion rate presented without it reads as the fund's whole
 * history when it may be a fortnight of it.
 */
deals.get('/stage-analytics', async (c) => {
  const user = await requireAuth(c);
  if (!isPrivilegedRole(user)) return c.json({ detail: 'Forbidden' }, 403);
  await ensureDealPassSchema(c.env);
  const sql = getSQL(c.env);

  const raw = c.req.query('days');
  const parsed = Number.parseInt(String(raw ?? ''), 10);
  const days = Number.isFinite(parsed) && parsed > 0 && parsed <= 3650 ? parsed : 90;

  const started = await stageRecordingStartedAt(sql);
  const events = (await sql.unsafe(
    `SELECT deal_id, from_stage, to_stage, kind, days_in_from, created_at
       FROM deal_stage_events
      WHERE created_at >= datetime('now', ?)
      ORDER BY created_at`,
    [`-${days} days`],
  )) as any[];

  await sql.end();
  // D5454: transitions of a deal the caller's list leaves out are not counted.
  const counted = withoutHidden(events, await dealsUnlistedTo(c.env, user), (e: any) => e.deal_id);
  const funnel = buildStageFunnel(PIPELINE, counted as any);
  return c.json({
    window_days: days,
    recording_started_at: started,
    // The window can legitimately reach back further than the data does. Say
    // so, rather than letting an empty early period read as a quiet quarter.
    covers_full_window: !!started && !!events.length
      && (Date.now() - new Date(String(started).replace(' ', 'T') + 'Z').getTime()) >= days * 86_400_000,
    unavailable: started ? null : DEAL_METRIC_UNAVAILABLE.stage_history,
    stages: funnel,
    events_counted: counted.length,
    // Stated, not omitted: the design's source-quality table has no backing.
    source_quality_unavailable: DEAL_METRIC_UNAVAILABLE.source_quality,
  });
});

/**
 * Deals · Screening — canvas **ID2**, the desk behind `/deals/screening`.
 *
 * D1260 (#3283, part 7 of #2428; owner question 8 A): SCREENING READS THE
 * SCORECARD. This route used to send the Lab scorer's newest official
 * snapshot per deal (`score_snapshots`: a total, a tier, six dimensions and,
 * for admins, its anomaly flags). Those scores come from the founder's own
 * sliders, and the Lab scorer stays for practice only. No investor-facing
 * page reads them now: the page draws each deal's scorecard strip from
 * `POST /api/venture-scores/batch`, which applies the deal relationship, the
 * founder's switch and the NDA itself.
 *
 * What this route still sends is the desk: the deals the reader may see,
 * by the same rule as before. Admins and Operating Partners see every deal;
 * an investor sees only deals they are invited to or committed on (D1254).
 * There is no score, tier, rubric or flag in the reply.
 */
deals.get('/screening', async (c) => {
  const user = await requireAuth(c);
  if (user.role !== 'admin' && !holdsLicence(user, 'partner') && !holdsLicence(user, 'investor')) return c.json({ detail: 'Forbidden' }, 403);
  const sql = getSQL(c.env);
  let desk: unknown;
  try {
    // D4631: anyone who is not deal staff is narrowed to their own relationships, whatever their primary role.
    const narrowed = !isDealStaff(user);
    let rows = narrowed ? await sql`
      SELECT d.id AS deal_id, d.status AS deal_status, p.name AS company, p.sector
        FROM deals d JOIN projects p ON p.id = d.project_id
       WHERE p.deleted_at IS NULL AND (
         EXISTS (SELECT 1 FROM deal_invitations i WHERE i.deal_id = d.id AND i.investor_user_id = ${user.id})
         OR EXISTS (SELECT 1 FROM commitments k WHERE k.deal_id = d.id AND k.investor_user_id = ${user.id})
       ) ORDER BY d.created_at DESC LIMIT 200` : await sql`
      SELECT d.id AS deal_id, d.status AS deal_status, p.name AS company, p.sector
        FROM deals d JOIN projects p ON p.id = d.project_id
       WHERE p.deleted_at IS NULL ORDER BY d.created_at DESC LIMIT 200`;
    // D5454: a never-released or unknown preparation is no deal on the desk.
    rows = withoutHidden(rows as any[], await hiddenDealIds(c.env, 'transactional'), (r: any) => r.deal_id);
    if (narrowed) {
      // D1254 preserves the deal reader's invited-or-committed rule, including
      // historical deals/commitments. The open-deal rule for trust is separate.
      const allowed = await userReadableDealIds(c.env, user, (rows as any[]).map(row => Number(row.deal_id)));
      rows = (rows as any[]).filter(row => allowed.has(Number(row.deal_id)));
    }
    desk = {
      available: true,
      total_deals: (rows as any[]).length,
      rows: (rows as any[]).map((r) => ({ deal_id: Number(r.deal_id), company: r.company ?? null, sector: r.sector ?? null, deal_status: r.deal_status ?? null })),
    };
  } catch {
    desk = { available: false, reason: 'The deals could not be read.' };
  }
  await sql.end();
  return c.json({
    desk,
    // Said outright, so a reader of the old reply's shape is not left guessing.
    scores: 'Each deal\'s scores are its venture scorecard: POST /api/venture-scores/batch for the strip, GET /api/venture-scores/deal/:id for the panel.',
    ...DEAL_METRIC_UNAVAILABLE,
  });
});

const DEAL_CREATE_FIELDS = {
  project_id: requiredId,
  partner_id: optionalId,
  status: optionalText(200),
  notes: optionalText(4000),
  amount: optionalNumber,
  source: optionalText(120),
  currency: optionalText(200),
};

deals.post('/', async (c) => {
  const user = await requireAuth(c);
  const data = await readJsonObject(c);
  if (data instanceof Response) return data;
  const invalid = validateCreateFields(c, data, DEAL_CREATE_FIELDS);
  if (invalid) return invalid;
  const currency = data.currency === undefined ? 'USD' : String(data.currency).trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) return c.json({ code: 'invalid_currency', detail: 'Use a three-letter currency code.' }, 400);
  // Bank proof and receipt matching still operate in USD; no FX is implied.
  if (currency !== 'USD') return c.json({ code: 'currency_not_supported', detail: 'New deals currently use USD. Other currencies require currency-aware bank workflows.' }, 400);
  await ensureDealPassSchema(c.env);
  const sql = getSQL(c.env);
  const p = await sql`SELECT id, founder_id FROM projects WHERE id = ${data.project_id}`;
  if (p.length === 0) { await sql.end(); return c.json({ error: 'Project not found' }, 404); }
  // IDOR guard: founders may only create deals against their own project.
  if (!canAccessFounderResource(user, (p[0] as any).founder_id)) {
    await sql.end();
    return c.json({ error: 'Forbidden' }, 403);
  }
  // D463 — where the deal came from. Free text: the source taxonomy is the
  // owner's call, and a CHECK written before it would enshrine a guess.
  const source = data.source != null ? String(data.source).trim().slice(0, 120) || null : null;
  // D614, D4632: an unknown status, a pass, and (for a founder) any stage but
  // `applied` are refused, naming why. A founder never names the partner.
  const staff = String((user as any)?.role) === 'admin';
  const born = initialStatus(data.status, staff);
  if ('refuse' in born) { await sql.end(); return c.json(born.refuse.body, born.refuse.status); }
  if (!staff && data.partner_id != null && data.partner_id !== '') {
    await sql.end();
    return c.json({ error: 'partner_staff_only', detail: 'The studio assigns the partner. Nothing was saved.' }, 403);
  }
  await sql.end();
  // Task #127 — the deal's arrival is its first stage entry, written with it.
  const dealId = await createDeal(c.env, {
    project_id: data.project_id, partner_id: staff ? data.partner_id || null : null, notes: data.notes || null,
    amount: data.amount || null, source, currency,
  }, born.status, (user as any)?.id ?? null);
  const deal = await c.env.DB.prepare('SELECT * FROM deals WHERE id = ?').bind(dealId).first();
  return c.json(deal, 201);
});

// ---------------------------------------------------------------------------
// Task #4 — Admin-only "Draft Deal": create a fully-specified deal.
// ---------------------------------------------------------------------------
deals.post('/draft', async (c) => {
  const user = await requireAdmin(c);
  const data = await readJsonObject(c);
  if (data instanceof Response) return data;
  const invalid = validateCreateFields(c, data, {
    ...DEAL_CREATE_FIELDS,
    lead_partner_id: optionalId,
    description: optionalText(4000),
    website: optionalText(2048),
    target_raise: optionalNumber,
    minimum_check: optionalNumber,
    valuation_cap: optionalNumber,
    carry_pct: optionalNumber,
    management_fee_pct: optionalNumber,
    instrument: optionalText(200),
    spv_jurisdiction: optionalText(200),
    closing_deadline: optionalText(40),
  });
  if (invalid) return invalid;
  const currency = data.currency === undefined ? 'USD' : String(data.currency).trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) return c.json({ code: 'invalid_currency', detail: 'Use a three-letter currency code.' }, 400);
  // Bank proof and receipt matching still operate in USD; no FX is implied.
  if (currency !== 'USD') return c.json({ code: 'currency_not_supported', detail: 'New deals currently use USD. Other currencies require currency-aware bank workflows.' }, 400);
  await ensureDealPassSchema(c.env);
  const sql = getSQL(c.env);
  const p = await sql`SELECT id FROM projects WHERE id = ${data.project_id}`;
  if (p.length === 0) { await sql.end(); return c.json({ error: 'Project not found' }, 404); }
  await sql.end();
  // Task #127, D4632 — a deal may not be BORN passed (a pass needs its reason,
  // so draft it and then pass it), and an unknown stage is refused, not
  // silently drafted as `applied`.
  const born = initialStatus(data.status, true);
  if ('refuse' in born) return c.json(born.refuse.body, born.refuse.status);
  // D463 — the source is recorded at draft. Free text: the taxonomy is the
  // owner's call (which sources exist, and which count as the Lab).
  const source = data.source != null ? String(data.source).trim().slice(0, 120) || null : null;
  const dealId = await createDeal(c.env, {
    project_id: data.project_id, partner_id: data.partner_id || null, lead_partner_id: data.lead_partner_id || null,
    notes: data.notes || null, description: data.description || null, website: data.website || null,
    amount: data.amount ?? null, target_raise: data.target_raise ?? null, minimum_check: data.minimum_check ?? null,
    valuation_cap: data.valuation_cap ?? null, carry_pct: data.carry_pct ?? null, management_fee_pct: data.management_fee_pct ?? null,
    instrument: data.instrument || null, spv_jurisdiction: data.spv_jurisdiction || null, closing_deadline: data.closing_deadline || null,
    capital_committed: 0, source, currency,
  }, born.status, (user as any)?.id ?? null);
  const deal = await c.env.DB.prepare('SELECT * FROM deals WHERE id = ?').bind(dealId).first();
  return c.json(enrichDeal(deal), 201);
});

// ---------------------------------------------------------------------------
// Task #4 — Pickers for the admin forms.
// ---------------------------------------------------------------------------
deals.get('/lead-partners', async (c) => {
  await requireRole(c, 'partner');
  const sql = getSQL(c.env);
  const rows = await sql`SELECT id, name, email, role FROM users WHERE role IN ('admin', 'partner') AND is_active = 1 ORDER BY name`;
  await sql.end();
  return c.json(rows);
});

deals.get('/investors', async (c) => {
  await requireAdmin(c);
  const sql = getSQL(c.env);
  const rows = await sql`SELECT id, name, email FROM users WHERE role = 'investor' AND is_active = 1 ORDER BY name`;
  await sql.end();
  return c.json(rows);
});

// ---------------------------------------------------------------------------
// Task #4 — Investor's own invitation inbox. MUST precede /:id.
// ---------------------------------------------------------------------------
deals.get('/invitations/mine', async (c) => {
  await requireRole(c, 'investor');
  const user = await requireAuth(c);
  // D4631 part 2: the inbox is the firm the caller acts for, as the list's `scope=mine` and the deal page read it:
  // the verified active company's invitations and those that name no firm. No company selected (or one the caller
  // does not hold) reads every invitation of their own, as before.
  const companyId = await investorActiveCompany(c, user);
  const sql = getSQL(c.env);
  const rows = companyId === null
    ? await sql`
    SELECT di.id, di.uid, di.deal_id, di.company_id, di.status, di.message, di.created_at, di.responded_at,
           p.name AS project_name, d.status AS deal_status
    FROM deal_invitations di
    LEFT JOIN deals d ON d.id = di.deal_id
    LEFT JOIN projects p ON p.id = d.project_id
    WHERE di.investor_user_id = ${user.id}
    ORDER BY di.created_at DESC`
    : await sql`
    SELECT di.id, di.uid, di.deal_id, di.company_id, di.status, di.message, di.created_at, di.responded_at,
           p.name AS project_name, d.status AS deal_status
    FROM deal_invitations di
    LEFT JOIN deals d ON d.id = di.deal_id
    LEFT JOIN projects p ON p.id = d.project_id
    WHERE di.investor_user_id = ${user.id} AND (di.company_id = ${companyId} OR di.company_id IS NULL)
    ORDER BY di.created_at DESC`;
  await sql.end();
  // D5454: an invitation on a deal that is not released is no invitation the investor can open.
  return c.json(withoutHidden(rows as any[], await hiddenDealIds(c.env, 'transactional'), (r: any) => r.deal_id));
});

// D462 — every recorded transfer this caller may read, in one list. The
// Closing zone's Wires view reads it rather than N per-deal calls. An
// investor sees the transfers on deals they were invited to or committed to
// (the same predicate as scope=mine), and of those only the ones recorded
// against their own closing line (D6866-p3, owner 2026-12-10); a partner or
// admin sees what was recorded. Registered before `/:id` so the literal is
// not read as an id.
deals.get('/transfers', async (c) => {
  const user = await requireAuth(c);
  if (!isPrivilegedRole(user)) return c.json({ detail: 'Forbidden' }, 403);
  const sql = getSQL(c.env);
  // The column list is written out in both branches rather than interpolated:
  // this file's `sql` tag binds every ${} as a VALUE, so a column list must
  // never travel through it.
  // D4631: only deal staff read every transfer; anyone else reads their own deals' transfers, whatever their
  // primary role. (Which firm a transfer belongs to is #4633's: `company_id` is the recording firm today.)
  const rows = !isDealStaff(user)
    ? await sql`
      SELECT t.uid, t.deal_id, t.amount_cents, t.reference, t.phone_verified, t.note,
             t.recorded_by, t.recorded_at, u.name AS recorded_by_name, p.name AS project_name,
             t.company_id, cp.company_name AS company_name,
             t.phone_verified_by, pv.name AS phone_verified_by_name
        FROM deal_transfers t
        LEFT JOIN users u ON u.id = t.recorded_by
        LEFT JOIN users pv ON pv.id = t.phone_verified_by
        LEFT JOIN company_profiles cp ON cp.id = t.company_id
        LEFT JOIN deals d ON d.id = t.deal_id
        LEFT JOIN projects p ON p.id = d.project_id
       WHERE t.deal_id IN (
         SELECT deal_id FROM deal_invitations WHERE investor_user_id = ${user.id}
         UNION SELECT deal_id FROM commitments WHERE investor_user_id = ${user.id}
       )
         AND t.closing_line_uid IN (SELECT cl.uid FROM closing_lines cl WHERE cl.investor_user_id = ${user.id})
       ORDER BY t.recorded_at DESC LIMIT 500`
    : await sql`
      SELECT t.uid, t.deal_id, t.amount_cents, t.reference, t.phone_verified, t.note,
             t.recorded_by, t.recorded_at, u.name AS recorded_by_name, p.name AS project_name,
             t.company_id, cp.company_name AS company_name,
             t.phone_verified_by, pv.name AS phone_verified_by_name
        FROM deal_transfers t
        LEFT JOIN users u ON u.id = t.recorded_by
        LEFT JOIN users pv ON pv.id = t.phone_verified_by
        LEFT JOIN company_profiles cp ON cp.id = t.company_id
        LEFT JOIN deals d ON d.id = t.deal_id
        LEFT JOIN projects p ON p.id = d.project_id
       ORDER BY t.recorded_at DESC LIMIT 500`;
  await sql.end();
  // D5454: the same rule as the by-id routes.
  return c.json({ items: withoutHidden(rows as any[], await hiddenDealIds(c.env, 'transactional'), (r: any) => r.deal_id).map(withFirm) });
});

// D630 (#1388) — the deal-room quota, read without joining anything: used
// against cap, and the rooms the caller is in. Registered before `/:id` so
// the literal is not read as an id. The count is the one the join refuses on
// (every firm); the member list is narrowed by the active firm the same way
// the deal list's `is_member` is, so the header and the list agree on whether
// this firm is in the room.
deals.get('/dealroom/quota', async (c) => {
  const user = (await requireAuth(c)) as InvestorUser;
  if (!holdsLicence(user, 'investor') && !DEALROOM_BYPASS_ROLES.has(String(user.role))) {
    return c.json({ error: 'investor_only' }, 403);
  }
  await ensureInvestorPaywallSchema(c.env);
  const cap = dealroomCap(user);
  const used = await dealroomsUsed(c.env, user.id);
  // D4631 part 4: the firm narrowing follows the held Investor licence, as the deal list's `is_member` does.
  const companyId = holdsLicence(user, 'investor') ? await investorActiveCompany(c, user) : null;
  const rows = companyId === null
    ? await c.env.DB.prepare(`SELECT deal_id FROM investor_dealroom_members WHERE investor_user_id = ?`).bind(user.id).all()
    : await c.env.DB.prepare(`SELECT deal_id FROM investor_dealroom_members WHERE investor_user_id = ? AND (company_id = ? OR company_id IS NULL)`).bind(user.id, companyId).all();
  const tier = effectiveInvestorTier(user);
  const unlimited = !(cap < DEALROOM_UNLIMITED_AT);
  // D1334: the next tier up (Free → Plus → Pro → Institutional).
  const upgradeTo = unlimited ? null : nextInvestorTier(tier);
  return c.json({
    used,
    cap: unlimited ? null : cap,
    unlimited,
    full: !unlimited && used >= cap,
    tier,
    upgrade_to: upgradeTo,
    // The room cap of the plan named above, or null when it is unlimited — so
    // the page names what the next plan gives rather than typing a number.
    upgrade_cap: upgradeTo && INVESTOR_QUOTAS[upgradeTo].dealroom_max < DEALROOM_UNLIMITED_AT
      ? INVESTOR_QUOTAS[upgradeTo].dealroom_max
      : null,
    member_deal_ids: ((rows as any).results || []).map((r: any) => Number(r.deal_id)),
  });
});

deals.get('/:id', async (c) => {
  const user = await requireAuth(c);
  const id = parseInt(c.req.param('id'));
  const sql = getSQL(c.env);
  const rows = await sql`SELECT d.*, (SELECT COALESCE(SUM(cm.amount), 0) FROM commitments cm WHERE cm.deal_id = d.id AND cm.status = 'confirmed') AS capital_committed, p.name as project_name, p.sector as project_sector, p.founder_id as project_founder_id, p.uid AS profile_uid, p.status AS profile_status, p.deleted_at AS profile_deleted_at, pr.name as partner_name, lp.name as lead_partner_name, f.id as founder_user_id FROM deals d LEFT JOIN projects p ON d.project_id = p.id LEFT JOIN partners pr ON d.partner_id = pr.id LEFT JOIN users lp ON lp.id = d.lead_partner_id LEFT JOIN users f ON f.founder_id = p.founder_id WHERE d.id = ${id}`;
  if (rows.length === 0) { await sql.end(); return c.json({ error: 'Deal not found' }, 404); }
  if (!(await canReadDeal(c.env, user, id, (rows[0] as any).project_founder_id))) {
    await sql.end();
    return c.json({ detail: 'Forbidden: you do not own this deal' }, 403);
  }
  await sql.end();
  const { profile_uid: profileUid, profile_status: profileStatus, profile_deleted_at: profileDeletedAt, ...row } = rows[0];
  const deal = serializeDeal(row, isDealStaff(user) ? 'admin' : 'member');
  // D5458 part 7: before the venture's NDA, an investor on an invited release reads the teaser here too.
  const withheld = (await termsWithheldFrom(c.env, user, [{ id, founder_id: (rows[0] as any).project_founder_id }])).has(id);
  const shown: any = withheld ? teaserRow(deal) : deal;
  if (freeInvestorReader(user, (rows[0] as any).project_founder_id)) {
    let own = null;
    let ownUnreadable = false;
    try {
      own = await c.env.DB.prepare(
        `SELECT amount, status, created_at FROM commitments WHERE deal_id = ? AND investor_user_id = ?
         AND status IN ('pending','confirmed') ORDER BY id DESC LIMIT 1`
      ).bind(id, user.id).first();
    } catch { ownUnreadable = true; }
    // A new field cannot accidentally expand a Free reader's response.
    return c.json({ id: shown.id, project_name: shown.project_name, project_sector: shown.project_sector,
      status: shown.status, currency: shown.currency ?? 'USD', instrument: shown.instrument,
      target_raise: shown.target_raise ?? shown.amount ?? null, capital_committed: shown.capital_committed,
      progress_pct: shown.progress_pct, closing_deadline: shown.closing_deadline,
      my_commitment: own ?? null, my_commitment_unreadable: ownUnreadable, plan_limited: true, ...(withheld ? { nda_required: true } : {}) });
  }
  const companyProfileUrl = typeof profileUid === 'string' && /^[a-z0-9_-]+$/i.test(profileUid) && profileDeletedAt == null
    && !STARTUP_NOT_PUBLIC_STATUSES.includes(String(profileStatus ?? '').toLowerCase())
    ? `/startups/${encodeURIComponent(profileUid)}`
    : null;
  const founderId = row.project_founder_id;
  let releasedTerms: Awaited<ReturnType<typeof readReleasedTerms>> | { status: 'nda_required' };
  try {
    const allowed = !withheld && (ndaExempt(user, founderId) || await hasActiveDealNda(c.env, Number(user.id), founderId));
    releasedTerms = allowed ? await readReleasedTerms(c.env, id, row.project_id) : { status: 'nda_required' };
  } catch {
    releasedTerms = { status: 'unavailable' };
  }
  return c.json({ ...shown, company_profile_url: companyProfileUrl, released_terms: releasedTerms });
});

deals.put('/:id', async (c) => {
  // Task #4 — deal mutation is an operator (partner/admin) action; investors
  // are limited to commitments + invitation responses.
  const user = await requireRole(c, 'partner');
  const id = parseInt(c.req.param('id'));
  const data = await readJsonObject(c);
  if (data instanceof Response) return data;
  await ensureDealPassSchema(c.env);
  const sql = getSQL(c.env);
  const rows = await sql`SELECT id, status, stage_changed_at, amount, lead_partner_id FROM deals WHERE id = ${id}`;
  if (rows.length === 0) { await sql.end(); return c.json({ error: 'Deal not found' }, 404); }

  // D1242: an Operating Partner writes only to a round they lead, and only an
  // admin changes who leads it; refused before anything is written.
  if (!canMoveRound(user, (rows[0] as any).lead_partner_id)) { await sql.end(); return c.json(NOT_YOUR_ROUND, 403); }
  if (data.lead_partner_id !== undefined && String((user as any)?.role) !== 'admin') {
    await sql.end();
    return c.json(LEAD_ADMIN_ONLY, 403);
  }

  // D5454: once a preparation manages the deal, its editorial terms change only through a reviewed release.
  if (editorialKeys(data).length && await preparationManagesDeal(c.env, id)) {
    await sql.end();
    return c.json(PREPARATION_MANAGED_TERMS.body, PREPARATION_MANAGED_TERMS.status);
  }

  // A denomination change would relabel historical commitments/transfers.
  if (data.currency !== undefined) {
    await sql.end();
    return c.json({ code: 'currency_fixed', detail: 'Currency is set when a deal is created and cannot be relabelled.' }, 409);
  }

  // D469 — THE AMOUNT CHANGES ONLY FOR AN ADMIN. `requireRole('partner')`
  // admits partners and admins, and both could rewrite a deal's amount here.
  // A partner's `amount` is REFUSED, before anything else in the request is
  // written, rather than silently dropped: a dropped field reads to the
  // caller as a saved one. Status, partner and notes keep the partner gate.
  const isAdminCaller = String((user as any)?.role) === 'admin';
  if (data.amount !== undefined && !isAdminCaller) {
    await sql.end();
    return c.json({
      error: 'deal_amount_admin_only',
      message: 'Only an admin changes a deal’s amount. Nothing in this request was saved.',
    }, 403);
  }

  if (data.status !== undefined) {
    if (!DEAL_STATUSES.includes(String(data.status))) {
      await sql.end();
      return c.json({ detail: `Unknown deal status '${data.status}'` }, 400);
    }
    // Task #127 — a pass may not be recorded through this route: one door
    // into the terminal stage, and it asks for the reason.
    if (String(data.status) === PASSED_STATUS) {
      await sql.end();
      return c.json({ ...PASS_THROUGH_ROUTE.body, detail: 'Record a pass through POST /api/deals/:id/pass — a reason is required.' }, PASS_THROUGH_ROUTE.status);
    }
  }

  // D4632 — every field below is written by ONE statement, so the request
  // lands whole or not at all (D469's partial writes are gone). With a stage
  // change, that statement and its history row are conditional on the stage
  // and stage_changed_at read above: a move that landed meanwhile leaves this
  // request with nothing written and a 409. A status equal to the current
  // one is not a move (a retried PUT writes no second history row).
  const before = rows[0] as any;
  const fields: Partial<Record<MoveColumn, unknown>> = {};
  const text = (v: unknown, max: number) => (v ? String(v).slice(0, max) : null);
  if (data.partner_id !== undefined) fields.partner_id = data.partner_id;
  if (data.notes !== undefined) fields.notes = data.notes;
  if (data.amount !== undefined) fields.amount = data.amount;
  // D463 — the terms are editable after the draft, by the same operator the
  // draft admitted. Each field is written only when its key is present, so a
  // partial edit cannot blank a term it did not send.
  if (data.lead_partner_id !== undefined) fields.lead_partner_id = data.lead_partner_id || null;
  for (const k of ['target_raise', 'minimum_check', 'valuation_cap', 'carry_pct', 'management_fee_pct'] as const) {
    if (data[k] !== undefined) fields[k] = data[k] ?? null;
  }
  if (data.instrument !== undefined) fields.instrument = text(data.instrument, 120);
  if (data.spv_jurisdiction !== undefined) fields.spv_jurisdiction = text(data.spv_jurisdiction, 120);
  if (data.closing_deadline !== undefined) fields.closing_deadline = text(data.closing_deadline, 40);
  if (data.website !== undefined) fields.website = text(data.website, 300);
  if (data.description !== undefined) fields.description = text(data.description, 20000);
  // The source is free text for the same reason it is at draft.
  if (data.source !== undefined) fields.source = data.source ? String(data.source).trim().slice(0, 120) : null;
  const moving = !!data.status && String(data.status) !== String(before.status);
  const written: string[] = [];
  let writeError: unknown = null;
  let moved = true;
  try {
    if (moving) {
      moved = await runMove(c.env, {
        dealId: id, from: { status: String(before.status), stage_changed_at: before.stage_changed_at ?? null },
        to: String(data.status), kind: 'set', actorUserId: (user as any)?.id ?? null, fields,
      });
    } else {
      await writeFields(c.env, id, fields);
    }
    if (moved) written.push(...(moving ? ['status'] : []), ...MOVE_COLUMNS.filter((k) => Object.hasOwn(fields, k)));
  } catch (err) {
    writeError = err;
  }
  if (!moved) return c.json(DEAL_MOVED.body, DEAL_MOVED.status);

  // D469 — an admin's edit to a deal that is not theirs (its lead partner is
  // someone else, or nobody) is recorded through logAdminAction: which deal,
  // which fields, the amount before and after when it moved, and whether the
  // whole request landed. The error, if any, is rethrown after this.
  if (isAdminCaller) {
    if (Number(before.lead_partner_id) !== Number((user as any).id)) {
      const fields = Object.keys(data || {}).filter((k) => data[k] !== undefined).sort();
      await logAdminAction(c.env, Number((user as any).id), String((user as any).email || ''), 'deal_update_by_admin', {
        deal_id: id,
        lead_partner_id: before.lead_partner_id ?? null,
        fields,
        ...(written.includes('amount') ? { amount_from: before.amount ?? null, amount_to: data.amount } : {}),
        complete: writeError === null,
        // A request that stopped part way names what did commit.
        ...(writeError !== null ? { written: [...written].sort() } : {}),
      });
    }
  }
  if (writeError !== null) throw writeError;

  const [updated] = await sql`SELECT d.*, (SELECT COALESCE(SUM(cm.amount), 0) FROM commitments cm WHERE cm.deal_id = d.id AND cm.status = 'confirmed') AS capital_committed, p.name as project_name, p.sector as project_sector, pr.name as partner_name, lp.name as lead_partner_name FROM deals d LEFT JOIN projects p ON d.project_id = p.id LEFT JOIN partners pr ON d.partner_id = pr.id LEFT JOIN users lp ON lp.id = d.lead_partner_id WHERE d.id = ${id}`;

  // Phase 0.2 notify — surface stage changes to the founder behind the project.
  try {
    if (data.status) {
      const own = await sql`
        SELECT f.id AS founder_user_id, p.name AS project_name
        FROM deals d
        LEFT JOIN projects p ON p.id = d.project_id
        LEFT JOIN users f ON f.founder_id = p.founder_id
        WHERE d.id = ${id}
      `;
      const founderUserId = own[0]?.founder_user_id;
      const projectName = own[0]?.project_name || 'your project';
      if (founderUserId) {
        const { notify } = await import('../services/notify');
        await notify(c.env, {
          userId: founderUserId,
          type: 'deal_stage_change',
          title: `${projectName}: deal stage → ${data.status}`,
          body: 'A partner updated the deal stage on your project.',
          link: '/deals',
          payload: { deal_id: updated.id, status: updated.status },
          channels: ['in_app', 'email', 'slack'],
          category: 'deal_stage_change',
        });
      }
    }
  } catch (e) { console.warn('[deals] notify deal_stage_change failed', e); }

  // Task #2 — best-effort HubSpot sync on stage change. Resolve the
  // founder's user_id from the deal, then hand off to `schedulePush` which
  // fires the push on executionCtx.waitUntil AND writes an
  // integration_logs row so "View logs" reflects every background push.
  if (data.status) {
    try {
      const own2 = (await sql`
        SELECT f.id AS founder_user_id
        FROM deals d
        LEFT JOIN projects p ON p.id = d.project_id
        LEFT JOIN users f ON f.founder_id = p.founder_id
        WHERE d.id = ${id}
      `) as Array<{ founder_user_id: number | null }>;
      const founderUserId = own2[0]?.founder_user_id ?? null;
      if (founderUserId) {
        const founderUser: User = { id: founderUserId } as User;
        schedulePush({
          c, user: founderUser, providerKey: 'hubspot',
          payload: { deal_id: id },
          eventType: 'auto_push:deal_stage_change',
        });
        // Task #4 — mirror to Salesforce when active. Same payload shape.
        schedulePush({
          c, user: founderUser, providerKey: 'salesforce',
          payload: { deal_id: id },
          eventType: 'auto_push:deal_stage_change',
        });
      }
    } catch (e) { console.warn('[deals] crm stage-change hook failed', e); }
  }

  await sql.end();
  return c.json(enrichDeal(updated));
});

// ---------------------------------------------------------------------------
// Task #4 — Advance a deal to the next pipeline stage (operator action).
// ---------------------------------------------------------------------------
deals.post('/:id/advance', async (c) => {
  const user = await requireRole(c, 'partner');
  const previewRefusal = investorPreviewRefusal(c, user);
  if (previewRefusal) return previewRefusal;
  const id = parseInt(c.req.param('id'));
  await ensureDealPassSchema(c.env);
  const sql = getSQL(c.env);
  const rows = await sql`SELECT status, stage_changed_at, lead_partner_id FROM deals WHERE id = ${id}`;
  if (rows.length === 0) { await sql.end(); return c.json({ error: 'Deal not found' }, 404); }
  // D1242: an Operating Partner moves only the rounds they lead.
  if (!canMoveRound(user, (rows[0] as any).lead_partner_id)) { await sql.end(); return c.json(NOT_YOUR_ROUND, 403); }
  const cur = String((rows[0] as any).status);
  // D4632: a client names the stage it is advancing FROM. A retry of an
  // advance that already landed then finds another stage and moves nothing,
  // instead of advancing the round a second time.
  const body = await c.req.json().catch(() => ({} as any));
  if (body?.from != null && String(body.from) !== cur) return c.json(DEAL_MOVED.body, DEAL_MOVED.status);
  const idx = PIPELINE.indexOf(cur);
  if (idx < 0 || idx >= PIPELINE.length - 1) {
    await sql.end();
    return c.json({ detail: 'Deal cannot advance further' }, 400);
  }
  const next = PIPELINE[idx + 1];
  // Task #127, D4632 — the history row and the move are one conditional batch
  // (services/dealTransitions.ts): both or neither.
  const ok = await runMove(c.env, {
    dealId: id, from: { status: cur, stage_changed_at: (rows[0] as any).stage_changed_at ?? null },
    to: next, kind: 'advance', actorUserId: (user as any)?.id ?? null,
  });
  if (!ok) return c.json(DEAL_MOVED.body, DEAL_MOVED.status);
  const [updated] = await sql`SELECT d.*, (SELECT COALESCE(SUM(cm.amount), 0) FROM commitments cm WHERE cm.deal_id = d.id AND cm.status = 'confirmed') AS capital_committed, p.name as project_name, p.sector as project_sector, lp.name as lead_partner_name FROM deals d LEFT JOIN projects p ON d.project_id = p.id LEFT JOIN users lp ON lp.id = d.lead_partner_id WHERE d.id = ${id}`;

  // Notify the owning founder about the stage change.
  try {
    const own = await sql`SELECT f.id AS founder_user_id, p.name AS project_name FROM deals d LEFT JOIN projects p ON p.id = d.project_id LEFT JOIN users f ON f.founder_id = p.founder_id WHERE d.id = ${id}`;
    const founderUserId = (own[0] as any)?.founder_user_id;
    if (founderUserId) {
      const { notify } = await import('../services/notify');
      await notify(c.env, {
        userId: founderUserId,
        type: 'deal_stage_change',
        title: `${(own[0] as any)?.project_name || 'Your project'}: deal stage → ${next}`,
        body: 'A partner advanced the deal stage on your project.',
        link: `/deals/${id}`,
        payload: { deal_id: id, status: next },
        channels: ['in_app', 'email', 'slack'],
        category: 'deal_stage_change',
      });
    }
  } catch (e) { console.warn('[deals] advance notify failed', e); }

  await sql.end();
  return c.json(enrichDeal(updated));
});

// ---------------------------------------------------------------------------
// Task #127 — Pass. The only route that writes the terminal stage.
// ---------------------------------------------------------------------------
deals.post('/:id/pass', async (c) => {
  const user = await requireRole(c, 'partner');
  const previewRefusal = investorPreviewRefusal(c, user);
  if (previewRefusal) return previewRefusal;
  const id = parseInt(c.req.param('id'));
  const body = await c.req.json().catch(() => ({} as any));
  const reason = (body as any)?.reason;

  // Validated before the row is read, and before anything is written. A pass
  // is not a state the platform should be able to reach while the operator is
  // still deciding why — that is how the "why" ends up empty.
  if (!isPassReason(reason)) {
    return c.json({
      detail: 'A pass requires a reason from the taxonomy.',
      allowed: [...PASS_REASON_KEYS],
    }, 400);
  }
  const note = typeof (body as any)?.note === 'string' ? (body as any).note.trim() : '';

  await ensureDealPassSchema(c.env);
  const sql = getSQL(c.env);
  const rows = await sql`SELECT status, stage_changed_at, lead_partner_id FROM deals WHERE id = ${id}`;
  if (rows.length === 0) { await sql.end(); return c.json({ error: 'Deal not found' }, 404); }
  // D1242: a studio pass closes the round for every investor, so an Operating
  // Partner records one only on a round they lead.
  if (!canMoveRound(user, (rows[0] as any).lead_partner_id)) { await sql.end(); return c.json(NOT_YOUR_ROUND, 403); }
  const cur = String((rows[0] as any).status);
  if (cur === PASSED_STATUS) {
    await sql.end();
    // Not an error worth a 500 and not silently idempotent either: passing a
    // passed deal a second time would overwrite the first reason, which is the
    // record this whole route exists to protect.
    return c.json({ detail: 'This deal has already been passed.' }, 409);
  }

  // D4632 — the history row and the pass (status, reason, note, who and
  // when) are one batch, conditional on the stage read above. A pass or a move
  // that landed meanwhile leaves this one with nothing written: two passes in
  // flight cannot overwrite each other's reason.
  const ok = await runMove(c.env, {
    dealId: id, from: { status: cur, stage_changed_at: (rows[0] as any).stage_changed_at ?? null },
    to: PASSED_STATUS, kind: 'pass', actorUserId: (user as any)?.id ?? null,
    fields: { pass_reason: reason, pass_note: note || null, passed_at: DB_NOW, passed_by_user_id: (user as any)?.id ?? null },
  });
  if (!ok) return c.json(DEAL_MOVED.body, DEAL_MOVED.status);

  const [updated] = await sql`SELECT d.*, (SELECT COALESCE(SUM(cm.amount), 0) FROM commitments cm WHERE cm.deal_id = d.id AND cm.status = 'confirmed') AS capital_committed, p.name as project_name, p.sector as project_sector, lp.name as lead_partner_name FROM deals d LEFT JOIN projects p ON d.project_id = p.id LEFT JOIN users lp ON lp.id = d.lead_partner_id WHERE d.id = ${id}`;

  // The founder is told the outcome, never the internal reason. The taxonomy
  // is the fund's own shorthand — "Team" delivered as a notification is a
  // judgement the operator did not choose to send, and the note is written for
  // an investment committee, not for the company.
  try {
    const own = await sql`SELECT f.id AS founder_user_id, p.name AS project_name FROM deals d LEFT JOIN projects p ON p.id = d.project_id LEFT JOIN users f ON f.founder_id = p.founder_id WHERE d.id = ${id}`;
    const founderUserId = (own[0] as any)?.founder_user_id;
    if (founderUserId) {
      const { notify } = await import('../services/notify');
      await notify(c.env, {
        userId: founderUserId,
        type: 'deal_stage_change',
        title: `${(own[0] as any)?.project_name || 'Your project'}: the fund has passed`,
        body: 'A partner closed this deal. Your partner contact can talk you through it.',
        link: `/deals/${id}`,
        payload: { deal_id: id, status: PASSED_STATUS },
        channels: ['in_app', 'email'],
        category: 'deal_stage_change',
      });
    }
  } catch (e) { console.warn('[deals] pass notify failed', e); }

  await sql.end();
  return c.json({ ...enrichDeal(updated), pass_reason_label: passReasonLabel(reason) });
});

// ---------------------------------------------------------------------------
// Task #4 — Deal Room: documents, data-room zip, commitments, activity.
// ---------------------------------------------------------------------------
type ReadCtx =
  | { error: Response; user?: undefined; sql?: undefined; deal?: undefined }
  | { error?: undefined; user: User; sql: ReturnType<typeof getSQL>; deal: any; audience: DealAudience };

// Deal-room read authorization, kept in lockstep with the FastAPI
// `_ensure_deal_read_access` helper:
// - admin/partner: full access (studio-wide staff)
// - founder: only their own project (canAccessFounderResource)
// - investor: relationship-gated — invited to this deal OR holds a commitment.
//   Deal rooms carry UNMASKED founder data, so investors get NO blanket access
//   (2026-06-25 audit). NOTE: the predicate is intentionally invited-OR-committed
//   and does NOT include investor_dealroom_members, because Postgres (the dev
//   backend) has no such table — the two backends must decide identically.
async function canReadDeal(env: Env, user: User, dealId: number, projectFounderId: any): Promise<boolean> {
  // #2460 narrows the generic founder guard; deal-room policy is separate
  // and deliberately retains the existing partner reader pending #2450.
  // D4631: the same rule as `dealAudience` (services/dealAccess.ts): staff by licence, the venture's founder,
  // or an invited or committed investor. Written out here so the reader's own relationship query stays in sight.
  if (isDealStaff(user)) return true;
  if (canAccessFounderResource(user as any, projectFounderId)) return true;
  if (holdsLicence(user, 'investor')) return investorHasDealRelationship(env, (user as any).id, dealId);
  return false;
}

/**
 * D609 — the deal reader rule, for the routes outside this file that hang
 * data off a deal (reference checks). The same predicate as
 * `loadDealForRead`, without its response shaping: admins and partners read
 * any deal, a founder their own project's, an investor only a deal they are
 * invited to or committed on. False when the deal does not exist.
 */
export async function userMayReadDeal(env: Env, user: User, dealId: number): Promise<boolean> {
  if (!Number.isInteger(dealId) || dealId <= 0) return false;
  const sql = getSQL(env);
  try {
    const rows = await sql`SELECT p.founder_id AS project_founder_id FROM deals d LEFT JOIN projects p ON d.project_id = p.id WHERE d.id = ${dealId}`;
    if (rows.length === 0) return false;
    return await canReadDeal(env, user, dealId, (rows[0] as any).project_founder_id);
  } finally {
    await sql.end();
  }
}

/** Bulk deal authorization for admin/partner/investor score readers.
 * Same staff and invited-or-committed rule as userMayReadDeal; other roles
 * retain the single-deal ownership path and are refused by this bulk surface.
 */
export async function userReadableDealIds(env: Env, user: User, dealIds: number[]): Promise<Set<number>> {
  const ids = [...new Set(dealIds.filter(id => Number.isInteger(id) && id > 0))];
  if (!ids.length) return new Set();
  if (user.role !== 'admin' && !holdsLicence(user, 'partner') && !holdsLicence(user, 'investor')) return new Set();
  const rows = await env.DB.prepare(`
    SELECT d.id FROM deals d
     WHERE d.id IN (SELECT CAST(value AS INTEGER) FROM json_each(?))
       AND (? IN ('admin','partner') OR (
         ? = 'investor' AND (
           EXISTS (SELECT 1 FROM deal_invitations i WHERE i.deal_id = d.id AND i.investor_user_id = ?)
           OR EXISTS (SELECT 1 FROM commitments k WHERE k.deal_id = d.id AND k.investor_user_id = ?)
         )
       ))
  `).bind(JSON.stringify(ids), user.role === 'admin' ? 'admin' : holdsLicence(user, 'partner') ? 'partner' : 'investor',
    user.role === 'admin' ? 'admin' : holdsLicence(user, 'partner') ? 'partner' : 'investor', user.id, user.id).all<{ id: number }>();
  return new Set((rows.results || []).map(row => Number(row.id)));
}

async function loadDealForRead(c: any, id: number): Promise<ReadCtx> {
  const user = await requireAuth(c);
  const sql = getSQL(c.env);
  const rows = await sql`SELECT d.*, (SELECT COALESCE(SUM(cm.amount), 0) FROM commitments cm WHERE cm.deal_id = d.id AND cm.status = 'confirmed') AS capital_committed, p.name AS project_name, p.founder_id AS project_founder_id FROM deals d LEFT JOIN projects p ON d.project_id = p.id WHERE d.id = ${id}`;
  if (rows.length === 0) { await sql.end(); return { error: c.json({ error: 'Deal not found' }, 404) }; }
  const audience = await dealAudience(c.env, user, id, (rows[0] as any).project_founder_id);
  if (audience === 'none') {
    await sql.end();
    return { error: c.json({ detail: 'Forbidden: you do not own this deal' }, 403) };
  }
  return { user, sql, deal: rows[0] as any, audience };
}

deals.get('/:id/documents', async (c) => {
  const id = parseInt(c.req.param('id'));
  const ctx = await loadDealForRead(c, id);
  if (ctx.error) return ctx.error;
  const { sql, deal, user } = ctx;
  if (!deal.project_id) { await sql.end(); return c.json([]); }
  // D4631: the venture's document list is behind the venture's NDA, as its team, market and traction sections are.
  // The platform admin and the venture's own founder are exempt; an investor without an active NDA is told why, not given [].
  if (!ndaExempt(user, deal.project_founder_id) && !(await hasActiveDealNda(c.env, Number(user.id), deal.project_founder_id))) {
    await sql.end();
    return c.json({ error: 'nda_required', masked: true, reason: 'no_pairwise_nda', detail: 'Sign the venture\'s NDA to see its documents.' }, 403);
  }
  // D6186 (#6186): no route serves a `documents` row's text (`legal.ts` `safeDoc` redacts it), so each row says
  // why it cannot be opened; `in_paper` marks one sent through e-sign, which the Deal paper card opens instead.
  const docs = await sql`SELECT id, uid, title, doc_type, status, created_at, migrated_to_esign_id IS NOT NULL AS in_paper FROM documents WHERE project_id = ${deal.project_id} ORDER BY created_at DESC`;
  await sql.end();
  return c.json((docs as any[]).map((d) => ({ ...d, in_paper: Number(d.in_paper) === 1 })));
});

// D1265 (#3288): the deal page's Evidence block. An investor the deal admits (invited or committed)
// reads the venture's shared evidence through `investorEvidence`, which applies the NDA and each
// item's sharing; the founder reads the whole pack at /raise/evidence. Each open logs `open_evidence`.
// D6167 (#6167): by D4631's audience. Staff (the admin, a partner-licence holder) read the same investor
// projection through `staffEvidence`, logged as `open_evidence_staff`; the NDA exempts the admin and binds a
// partner. Only the venture's own founder is pointed to Raise › Evidence (`investor_only`); anyone else the
// read admits without the investor licence is told the evidence is not open to them (`evidence_closed`).
deals.get('/:id/evidence', async (c) => {
  const id = parseInt(c.req.param('id'));
  const ctx = await loadDealForRead(c, id);
  if (ctx.error) return ctx.error;
  const { sql, deal, user, audience } = ctx;
  await sql.end();
  if (audience === 'staff') {
    if (!deal.project_id) return c.json({ detail: 'Deal not found' }, 404);
    try {
      const nda = ndaExempt(user, deal.project_founder_id) || await hasActiveDealNda(c.env, Number(user.id), deal.project_founder_id);
      return c.json(await staffEvidence(c.env, Number(deal.project_id), Number(user.id), nda));
    } catch {
      return c.json({ code: 'unreadable', detail: 'The evidence could not be read. Try again.' }, 503);
    }
  }
  if (audience === 'owner') {
    return c.json({ code: 'investor_only', detail: 'This is the investor’s read of the evidence. The founder reads it in Raise › Evidence.' }, 403);
  }
  if (!holdsLicence(user, 'investor')) {
    return c.json({ code: 'evidence_closed', detail: 'The founder’s evidence is not open to you on this deal.' }, 403);
  }
  if (!deal.project_id) return c.json({ detail: 'Deal not found' }, 404);
  try {
    return c.json(await investorEvidence(c.env, Number(deal.project_id), (user as any).id));
  } catch (e) {
    if (e instanceof RaiseEvidenceError) return c.json({ code: e.code, detail: e.sentence }, e.status);
    return c.json({ code: 'unreadable', detail: 'The evidence could not be read. Try again.' }, 503);
  }
});

deals.get('/:id/data-room', async (c) => {
  await requireAuth(c);
  return c.json({ detail: 'This export is retired. Use the shared data room with its grants and NDA checks.' }, 410);
});

// D1155 (#3060, DL15): who reads which commitment, and never another person's note.
//   - an investor: their own rows, with their own note;
//   - the deal's founder, an Admin (and a Super Admin, who is an admin) and an
//     Operating Partner: every row by name, amount and status, never the note.
//     The Operating Partner keeps the studio-wide read (#2421 owner question 7,
//     A), without notes; before D1155 they read the confirmed total only, and
//     the founder and admins read every investor's note;
//   - any other reader `loadDealForRead` admits: the confirmed total only.
// `loadDealForRead` already keeps a founder to their own deal.
deals.get('/:id/commitments', async (c) => {
  const id = parseInt(c.req.param('id'));
  const ctx = await loadDealForRead(c, id);
  if (ctx.error) return ctx.error;
  const { sql, user, audience } = ctx;
  // D4631: who is named follows the caller's relationship to THIS deal, not their primary role.
  // D4633: an investor's own commitments under ONE firm, the one the commit
  // and withdrawal routes act under (the active firm, else the only one).
  // Each row names its firm and whether it belongs to that context. D5355:
  // production held no pre-firm rows, so a NULL row is not carried into a
  // later selected firm's context. It remains readable only while the
  // resolved context is the investor's own name (companyId is NULL).
  if (audience === 'investor') {
    const firm = await transferFirm(c, user, COMMITMENT_FIRM_REQUIRED);
    if ('refuse' in firm) { await sql.end(); return firm.refuse; }
    const rows = await sql`SELECT c.id, c.uid, c.deal_id, c.investor_user_id, c.company_id, cp.company_name, c.amount, c.status, c.notes, c.route_preference, c.created_at, u.name AS investor_name
      FROM commitments c LEFT JOIN users u ON u.id = c.investor_user_id LEFT JOIN company_profiles cp ON cp.id = c.company_id
      WHERE c.deal_id = ${id} AND c.investor_user_id = ${user.id} AND c.company_id IS ${firm.companyId} ORDER BY c.created_at DESC`;
    await sql.end();
    return c.json((rows as any[]).map((r) => {
      return { ...r, company_name: r.company_name ?? null, firm_context: firm.companyId, in_context: true, legacy: false };
    }));
  }
  if (namesInvestors(audience)) {
    // D4633: each row names the firm it is held for (null: recorded before commitments named one).
    const rows = await sql`SELECT c.id, c.uid, c.deal_id, c.investor_user_id, c.company_id, cp.company_name, c.amount, c.status, c.route_preference, c.created_at, u.name AS investor_name
      FROM commitments c LEFT JOIN users u ON u.id = c.investor_user_id LEFT JOIN company_profiles cp ON cp.id = c.company_id WHERE c.deal_id = ${id} ORDER BY c.created_at DESC`;
    await sql.end();
    return c.json(rows);
  }
  const rows = await sql`SELECT COALESCE(SUM(amount), 0) AS total FROM commitments WHERE deal_id = ${id} AND status = 'confirmed'`;
  await sql.end();
  return c.json({ total: Number(rows[0]?.total ?? 0) });
});

deals.post('/:id/commitments', async (c) => {
  const user = await requireRole(c, 'investor');
  const previewRefusal = investorPreviewRefusal(c, user);
  if (previewRefusal) return previewRefusal;
  await requireApprovedKyc(c);
  const id = Number(c.req.param('id'));
  const data = await readJsonObject(c);
  if (data instanceof Response) return data;
  const amount = Number(data.amount);
  if (!Number.isFinite(amount) || amount <= 0) return c.json({ detail: 'Commitment amount must be positive' }, 400);
  const db = c.env.DB;
  const deal = await db.prepare('SELECT d.id, d.status, d.minimum_check, p.founder_id FROM deals d LEFT JOIN projects p ON p.id = d.project_id WHERE d.id = ?').bind(id).first<any>();
  if (!deal) return c.json({ error: 'Deal not found' }, 404);
  if (deal.status !== 'active') return c.json({ detail: 'Deal is not open for commitments' }, 409);
  const firm = await transferFirm(c, user);
  if ('refuse' in firm) return firm.refuse;
  const companyId = firm.companyId;
  const invited = await db.prepare(`SELECT 1 FROM deal_invitations WHERE deal_id = ? AND investor_user_id = ?
    AND (company_id IS ? OR company_id IS NULL) LIMIT 1`).bind(id, user.id, companyId).first();
  if (!invited) return c.json({ detail: 'You must be invited to this deal before committing capital' }, 403);
  // After the invitation: the minimum is a term, and only an investor on the deal is told it.
  if (amount < Number(deal.minimum_check || 0)) return c.json({ detail: 'Amount is below the deal minimum' }, 400);
  const confirmed = await db.prepare(`SELECT id FROM commitments WHERE deal_id = ? AND investor_user_id = ?
    AND company_id IS ? AND status = 'confirmed' LIMIT 1`).bind(id, user.id, companyId).first();
  if (confirmed) return c.json({ detail: 'Withdraw the confirmed commitment before replacing it' }, 409);
  const uid = newUid();
  const notes = data.notes == null ? null : String(data.notes).slice(0, 4000);
  // D6195: the investor's route preference, a preference only (the studio sets the
  // closing line's route). Sent as null it clears; left out of the body it is
  // kept, so a change of amount alone never wipes it. Never defaulted to Direct.
  const pref = routePreferenceOf(data);
  if (pref.error) return c.json({ error: 'invalid_route_preference', detail: pref.error }, 400);
  const results = await db.batch([
    db.prepare(`UPDATE commitments SET amount = ?, notes = ?,
      route_preference = CASE WHEN ? = 1 THEN ? ELSE route_preference END WHERE id =
      (SELECT MIN(id) FROM commitments WHERE deal_id = ? AND investor_user_id = ? AND company_id IS ? AND status = 'pending')
      AND EXISTS (SELECT 1 FROM deals WHERE id = ? AND status = 'active' AND COALESCE(minimum_check, 0) <= ?)
      AND NOT EXISTS (SELECT 1 FROM commitments WHERE deal_id = ? AND investor_user_id = ? AND company_id IS ? AND status = 'confirmed')`)
      .bind(amount, notes, pref.given ? 1 : 0, pref.value, id, user.id, companyId, id, amount, id, user.id, companyId),
    db.prepare(`INSERT INTO commitments (uid, deal_id, investor_user_id, company_id, amount, status, notes, route_preference)
      SELECT ?, ?, ?, ?, ?, 'pending', ?, ? WHERE NOT EXISTS
      (SELECT 1 FROM commitments WHERE deal_id = ? AND investor_user_id = ? AND company_id IS ? AND status IN ('pending','confirmed'))
      AND EXISTS (SELECT 1 FROM deals WHERE id = ? AND status = 'active' AND COALESCE(minimum_check, 0) <= ?)`)
      .bind(uid, id, user.id, companyId, amount, notes, pref.value, id, user.id, companyId, id, amount),
    db.prepare(`UPDATE deals SET capital_committed = (SELECT COALESCE(SUM(amount), 0) FROM commitments WHERE deal_id = ? AND status = 'confirmed') WHERE id = ?`).bind(id, id),
  ]);
  if (!results[0].meta?.changes && !results[1].meta?.changes) return c.json({ detail: 'Deal or commitment changed; refresh before retrying' }, 409);
  const saved = await db.prepare(`SELECT uid, route_preference FROM commitments WHERE deal_id = ? AND investor_user_id = ? AND company_id IS ? AND status = 'pending' ORDER BY id LIMIT 1`).bind(id, user.id, companyId).first<any>();
  await logDealRoomAction(c.env, user, 'deal_commitment_pending', id, { company_id: companyId, commitment_uid: saved?.uid ?? null });
  const committed = { ok: true, uid: saved?.uid, route_preference: saved?.route_preference ?? null };
  // D5458 part 7: the round's total is a term, so it waits for the venture's NDA here too.
  if ((await termsWithheldFrom(c.env, user, [{ id, founder_id: deal.founder_id }])).has(id)) return c.json({ ...committed, capital_committed: null, nda_required: true });
  const total = await db.prepare(`SELECT COALESCE(SUM(amount), 0) AS total FROM commitments WHERE deal_id = ? AND status = 'confirmed'`).bind(id).first<any>();
  return c.json({ ...committed, capital_committed: total?.total ?? 0 });
});

/** D6195: the route preferences an investor may record (the closing line's routes are the studio's, D1205). */
export const ROUTE_PREFERENCES = ['direct', 'syndicate', 'fund'] as const;
/** `{ given, value }` from a commit body, or `{ error }`. Absent: not given. null or '': cleared. */
export function routePreferenceOf(data: any): { given: boolean; value: string | null; error?: string } {
  if (!data || typeof data !== 'object' || !('route_preference' in data)) return { given: false, value: null };
  const raw = data.route_preference;
  if (raw === null || raw === '') return { given: true, value: null };
  if (typeof raw === 'string' && (ROUTE_PREFERENCES as readonly string[]).includes(raw)) return { given: true, value: raw };
  return { given: false, value: null, error: 'A route preference is direct, syndicate, fund or none. Nothing was changed.' };
}

// D4632 — RETIRED. A withdrawal records its reason with its status and its
// audit row in one batch, and that is POST /:id/commitments/:uid/withdrawal
// (deal_workroom.ts) only. This door wrote no reason and logged after the
// write; no page calls it. It answers 410 and changes nothing.
deals.post('/:id/commitments/:uid/withdraw', async (c) => {
  await requireRole(c, 'investor');
  return c.json({
    error: 'route_retired',
    detail: 'Withdraw through POST /api/deals/:id/commitments/:uid/withdrawal, with the reason. Nothing was changed.',
  }, 410);
});

/**
 * #6193 (D6193, DL14): every activity row carries a `kind`, which the page's Deal, Documents and Diligence
 * chips filter on. A row this read does not class is `deal`.
 */
export const ACTIVITY_KINDS = ['deal', 'documents', 'diligence'] as const;

/**
 * D1152 (#3057, DL14) — WHO IS NAMED IN THE ACTIVITY follows the commitments
 * read above: an admin and the deal's own founder read every investor by
 * name and amount. Anyone else reads their own rows as "You …", another
 * investor's commitment as "An investor committed" with no name and no
 * amount, and never another investor's invitation. `mine` marks the
 * caller's own rows, for the page's Mine filter.
 */
deals.get('/:id/activity', async (c) => {
  if ((await selectJwt(c))?.payload.impersonated_by) return c.json({error:'support_session_refused'},403);
  const id = parseInt(c.req.param('id'));
  const ctx = await loadDealForRead(c, id);
  if (ctx.error) return ctx.error;
  const { sql, deal, user, audience } = ctx;
  // D1155 (DL15): an Operating Partner reads the activity in full, as the commitments read.
  // D4631: named for this deal's staff and its own founder, by relationship, not by primary role.
  const named = namesInvestors(audience);
  const money = (amount: unknown) => (amount == null ? 'Not recorded' : `${Math.round(Number(amount)).toLocaleString()} ${deal.currency ?? 'USD'}`);
  const events: any[] = [];
  events.push({ type: 'created', kind: 'deal', label: 'Deal created', at: deal.created_at, mine: false });
  if (deal.stage_changed_at) events.push({ type: 'stage', kind: 'deal', label: `Moved to ${deal.status}`, at: deal.stage_changed_at, mine: false });
  const commits = await sql`SELECT c.amount, c.created_at, c.investor_user_id, u.name AS investor_name FROM commitments c LEFT JOIN users u ON u.id = c.investor_user_id WHERE c.deal_id = ${id} ORDER BY c.created_at DESC`;
  for (const r of commits as any[]) {
    const mine = Number(r.investor_user_id) === Number(user.id);
    const label = named ? `${r.investor_name || 'An investor'} committed ${money(r.amount)}`
      : mine ? `You committed ${money(r.amount)}` : 'An investor committed';
    events.push({ type: 'commitment', kind: 'deal', label, at: r.created_at, mine });
  }
  const invites = await sql`SELECT di.status, di.created_at, di.responded_at, di.investor_user_id, u.name AS investor_name FROM deal_invitations di LEFT JOIN users u ON u.id = di.investor_user_id WHERE di.deal_id = ${id} ORDER BY di.created_at DESC`;
  for (const r of invites as any[]) {
    const mine = Number(r.investor_user_id) === Number(user.id);
    if (!named && !mine) continue;
    const label = named
      ? `${r.investor_name || 'An investor'} invited${r.status !== 'invited' ? ` — ${r.status}` : ''}`
      : r.status === 'interested' ? 'You said you’re interested' : r.status === 'passed' ? 'You passed' : 'You were invited';
    events.push({ type: 'invitation', kind: 'deal', label, at: r.responded_at || r.created_at, mine });
  }
  // #6193 (D6193): DOCUMENTS, from the venture's document catalogue, behind the same NDA rule as
  // GET /:id/documents (D4631). A reader without the NDA reads no document rows; the page says so.
  // Each source below is read on its own: a failed one adds one row saying so, never silence.
  if (deal.project_id) {
    try {
      if (ndaExempt(user, deal.project_founder_id) || await hasActiveDealNda(c.env, Number(user.id), deal.project_founder_id)) {
        const docs = await sql`SELECT title, created_at FROM documents WHERE project_id = ${deal.project_id} ORDER BY created_at DESC LIMIT 50`;
        for (const r of docs as any[]) events.push({ type: 'document', kind: 'documents', label: `Document added: ${r.title || 'Untitled'}`, at: r.created_at, mine: false });
      }
    } catch {
      events.push({ type: 'unreadable', kind: 'documents', label: 'Document activity could not be read', at: null, mine: false });
    }
    // #6193 (D6193): DILIGENCE, from the venture's diligence cases and their answered requests. A case is
    // read by its owner and its reviewers (the stage read's rule) or a platform admin, never by another
    // investor; nobody is named, and a request's own text is not shown.
    try {
      const admin = user.role === 'admin' ? 1 : 0;
      const cases = await sql`SELECT d.id, d.created_at, d.owner_user_id FROM dd_cases d
        WHERE d.subject_type = 'project' AND d.subject_id = ${deal.project_id} AND d.status != 'archived'
          AND (${admin} = 1 OR d.owner_user_id = ${user.id} OR EXISTS (SELECT 1 FROM dd_reviewers v WHERE v.case_id = d.id AND v.user_id = ${user.id}))`;
      const ids = (cases as any[]).map((r) => Number(r.id));
      const answers = ids.length
        ? await sql`SELECT responded_at FROM dd_requests WHERE case_id IN (SELECT value FROM json_each(${JSON.stringify(ids)})) AND responded_at IS NOT NULL ORDER BY responded_at DESC LIMIT 50`
        : [];
      for (const r of cases as any[]) {
        const mine = Number(r.owner_user_id) === Number(user.id);
        events.push({ type: 'diligence_case', kind: 'diligence', label: mine ? 'You opened a diligence case' : 'Diligence case opened', at: r.created_at, mine });
      }
      for (const r of answers as any[]) events.push({ type: 'diligence_answer', kind: 'diligence', label: 'The founder answered a diligence request', at: r.responded_at, mine: false });
    } catch {
      events.push({ type: 'unreadable', kind: 'diligence', label: 'Diligence activity could not be read', at: null, mine: false });
    }
  }
  if (deal.project_id) events.push(...await dealActivitySources(c, deal, user));
  await sql.end();
  events.sort((a, b) => (normTs(b.at) || 0) - (normTs(a.at) || 0));
  return c.json(events);
});

// ---------------------------------------------------------------------------
// D462 — the Closing stage's money and paper (migration 335).
//
// TRANSFERS. A transfer OUT to a company, recorded — the platform records the
// movement of money and does not move it. Money is integer cents. An OPEN IC
// condition on the deal (migration 334) refuses the write: that refusal is
// the whole reason the conditions store exists, and lifting it is marking the
// condition met or waived in the commit room, never an override here.
//
// THE CLOSING CHECKLIST. One per deal, applied from a `legal_templates` row
// (the SAFE, stock-purchase and subscription agreements are the closing
// paper). THE DEFAULT ITEM SET IS THE OWNER'S CALL: applying a template
// creates the checklist and items are added by hand until the owner names
// the defaults — the zone says so on screen rather than seeding a list
// nobody signed off.
// ---------------------------------------------------------------------------

/**
 * D467 — THE FIRM A TRANSFER IS RECORDED FOR (migration 340).
 *
 * `deals` carries no company, so the firm comes from the caller, and it is
 * only ever a firm the caller can be shown to act for:
 *   - the VERIFIED active company (`activeCompanyFor` checks the switcher's
 *     header against `user_company_links`; a forged or stale id is null);
 *   - otherwise their only firm, when they belong to exactly one — there is
 *     nothing to choose between, so this is not a guess;
 *   - a caller in several firms who has not chosen one is REFUSED, never
 *     filed under the first link or the primary one;
 *   - a caller in no firm records NULL, which reads as "Firm not recorded".
 */
/**
 * A transfer row with its firm stated. A NULL `company_id` — every row written
 * before migration 340, and any recorded by a caller in no firm — is "not
 * recorded", never a firm (and never the recorder's firm today).
 */
function withFirm(row: any): any {
  if (!row) return row;
  const recorded = row.company_id != null;
  return {
    ...row,
    company_id: recorded ? Number(row.company_id) : null,
    company_name: recorded ? (row.company_name ?? null) : null,
    firm_not_recorded: recorded ? null : 'No firm is recorded for this transfer.',
  };
}

const COMMITMENT_FIRM_REQUIRED = {
  error: 'firm_required',
  message: 'You belong to more than one firm. Choose the firm in the company switcher to read your commitment to this deal.',
};
async function transferFirm(c: any, user: User, refusal?: Record<string, string>): Promise<{ companyId: number | null } | { refuse: Response }> {
  const active = await activeCompanyFor(c, user);
  if (active != null) return { companyId: active };
  const links = await c.env.DB.prepare(
    'SELECT DISTINCT company_id FROM user_company_links WHERE user_id = ? AND company_id IS NOT NULL LIMIT 2'
  ).bind(user.id).all();
  const ids = ((links?.results || []) as Array<{ company_id: number }>).map((r) => Number(r.company_id));
  if (ids.length === 0) return { companyId: null };
  if (ids.length === 1) return { companyId: ids[0] };
  if (refusal) return { refuse: c.json(refusal, 400) };
  return {
    refuse: c.json({
      error: 'transfer_firm_required',
      message: 'You belong to more than one firm. Choose the firm this transfer is for in the company switcher, then record it again. Nothing was recorded.',
    }, 400),
  };
}

// D6866-p3 (#6866, owner 2026-12-10): an investor reads only the transfers they are party to, the ones recorded
// against their own closing line; staff (GP and HQ) and the venture's founder read every transfer on the deal.
// A transfer recorded with no closing line names no investor, so no investor reads it. Two written-out statements,
// as `/transfers` has: this file's `sql` tag binds every ${} as a value.
deals.get('/:id/transfers', async (c) => {
  const id = parseInt(c.req.param('id'));
  const ctx = await loadDealForRead(c, id);
  if (ctx.error) return ctx.error;
  const { sql, user, audience } = ctx;
  const own = audience === 'investor';
  const rows = own
    ? await sql`
    SELECT t.uid, t.deal_id, t.amount_cents, t.reference, t.phone_verified, t.note,
           t.recorded_by, t.recorded_at, u.name AS recorded_by_name,
           t.company_id, cp.company_name AS company_name,
           t.phone_verified_by, pv.name AS phone_verified_by_name
      FROM deal_transfers t LEFT JOIN users u ON u.id = t.recorded_by
      LEFT JOIN users pv ON pv.id = t.phone_verified_by
      LEFT JOIN company_profiles cp ON cp.id = t.company_id
     WHERE t.deal_id = ${id}
       AND t.closing_line_uid IN (SELECT cl.uid FROM closing_lines cl WHERE cl.investor_user_id = ${user.id})
     ORDER BY t.recorded_at DESC`
    : await sql`
    SELECT t.uid, t.deal_id, t.amount_cents, t.reference, t.phone_verified, t.note,
           t.recorded_by, t.recorded_at, u.name AS recorded_by_name,
           t.company_id, cp.company_name AS company_name,
           t.phone_verified_by, pv.name AS phone_verified_by_name
      FROM deal_transfers t LEFT JOIN users u ON u.id = t.recorded_by
      LEFT JOIN users pv ON pv.id = t.phone_verified_by
      LEFT JOIN company_profiles cp ON cp.id = t.company_id
     WHERE t.deal_id = ${id} ORDER BY t.recorded_at DESC`;
  await sql.end();
  return c.json({ items: (rows as any[]).map(withFirm), scope: own ? 'own' : 'deal' });
});

// D1155 (#3060, DL17a): whether an open IC condition holds wires on this
// deal, read before an Admin opens Record a wire. The same gate the record
// route enforces (`openConditionsOnDeal`). A condition on a decision the
// caller cannot see (D467) holds the wire without a count; a failed read is
// 503, never "nothing holds it".
deals.get('/:id/transfer-gate', async (c) => {
  const user = await requireRole(c, 'admin');
  const id = parseInt(c.req.param('id'));
  if (!Number.isInteger(id) || id <= 0) return c.json({ error: 'Deal not found' }, 404);
  const deal = await c.env.DB.prepare('SELECT id FROM deals WHERE id = ?').bind(id).first();
  if (!deal) return c.json({ error: 'Deal not found' }, 404);
  try {
    const gate = await openConditionsOnDeal(c.env, user, id);
    return c.json({ held: gate.visible > 0 || gate.hidden > 0, open_conditions: gate.visible > 0 ? gate.visible : null });
  } catch (e) {
    console.error('[deals] transfer gate read failed:', (e as Error)?.name);
    return c.json({ error: 'transfer_gate_unreadable', message: 'Whether an IC condition holds wires on this deal could not be read. Try again.' }, 503);
  }
});

deals.post('/:id/transfers', async (c) => {
  // D1215 (#3212, #2424 owner question 6): recording a transfer is money
  // evidence, an Admin's act (`closing.evidence`). An Operating Partner keeps
  // the closing checklist's ticks and no longer records money; the deal's
  // investors read it.
  const user = await requireRole(c, 'partner');
  const previewRefusal = investorPreviewRefusal(c, user);
  if (previewRefusal) return previewRefusal;
  if (user.role !== 'admin') {
    return c.json({
      error: 'admin_records_transfers',
      message: 'An Admin records transfers. An Operating Partner ticks the closing checklist. Nothing was recorded.',
    }, 403);
  }
  await assertAdminAct(c, user, 'closing.evidence');
  const id = parseInt(c.req.param('id'));
  const data = await c.req.json().catch(() => ({} as any));
  const sql = getSQL(c.env);
  const rows = await sql`SELECT id FROM deals WHERE id = ${id}`;
  if (rows.length === 0) { await sql.end(); return c.json({ error: 'Deal not found' }, 404); }

  // THE GATE. An open condition refuses the transfer — a condition that lived
  // only in the minutes is a condition nobody enforces, and this is where it
  // is enforced.
  //
  // D467: the count the caller is told is the conditions they may see
  // (`icDecisionScope`). Another firm's open condition still refuses the wire,
  // but the refusal names no count and no firm. A failed read refuses too: it
  // used to be read as 0 and let the transfer through.
  let gate: { visible: number; hidden: number };
  try {
    gate = await openConditionsOnDeal(c.env, user, id);
  } catch (e) {
    await sql.end();
    console.error('[deals] transfer gate read failed:', (e as Error)?.message);
    return c.json({
      error: 'transfer_gate_unreadable',
      message: 'The deal’s IC conditions could not be read, so the transfer was not recorded. Try again in a moment.',
    }, 503);
  }
  if (gate.visible > 0) {
    const open = gate.visible;
    await sql.end();
    return c.json({
      error: 'open_conditions_block_transfer',
      message: `${open} open IC condition${open === 1 ? '' : 's'} on this deal. Resolve ${open === 1 ? 'it' : 'them'} in the commit room before recording a transfer.`,
      open_conditions: open,
    }, 409);
  }
  if (gate.hidden > 0) {
    await sql.end();
    return c.json({
      error: 'open_conditions_block_transfer',
      message: 'An open IC condition on this deal, on a decision you cannot see, blocks the transfer. Its committee resolves it in the commit room.',
    }, 409);
  }

  const amountCents = typeof data?.amount_cents === 'number' ? data.amount_cents : Number.NaN;
  if (!Number.isInteger(amountCents) || amountCents <= 0) {
    await sql.end();
    return c.json({
      error: 'transfer_amount_invalid',
      message: 'Record the amount in integer cents — the platform stores money as cents, never a float.',
    }, 400);
  }
  const reference = data?.reference != null ? String(data.reference).trim().slice(0, 200) || null : null;
  const note = data?.note != null ? String(data.note).trim().slice(0, 2000) || null : null;
  const phoneVerified = data?.phone_verified === true ? 1 : 0;
  // D6889 (#6889): who confirmed the wire instructions by phone, when it was
  // phone-verified: an Admin's user id, or nothing (Not recorded). Never taken
  // from the recorder, and never kept on a transfer that was not verified.
  let phoneVerifiedBy: number | null = null;
  if (data?.phone_verified_by != null && data.phone_verified_by !== '') {
    const v = data.phone_verified_by;
    if (!phoneVerified) {
      await sql.end();
      return c.json({
        error: 'phone_verifier_without_verification',
        message: 'A phone verifier is recorded only on a transfer confirmed by phone. Tick phone-verified or leave the verifier out. Nothing was recorded.',
      }, 400);
    }
    const verifier = typeof v === 'number' && Number.isSafeInteger(v) && v > 0
      ? await c.env.DB.prepare("SELECT id FROM users WHERE id = ? AND role = 'admin'").bind(v).first<{ id: number }>()
      : null;
    if (!verifier) {
      await sql.end();
      return c.json({
        error: 'phone_verifier_invalid',
        message: 'The phone verifier is an Admin, named by their user id. Nothing was recorded.',
      }, 400);
    }
    phoneVerifiedBy = Number(verifier.id);
  }
  const firm = await transferFirm(c, user);
  if ('refuse' in firm) { await sql.end(); return firm.refuse; }
  // D1215: the closing line this transfer serves, when one is named: a line
  // of an open closing on this deal, or nothing is recorded.
  const lineUid = data?.closing_line_uid == null || data.closing_line_uid === '' ? null : String(data.closing_line_uid);
  if (lineUid !== null) {
    const line = await c.env.DB.prepare(
      `SELECT 1 AS yes FROM closing_lines l JOIN closings cl ON cl.id = l.closing_id
        WHERE l.uid = ? AND cl.deal_id = ? AND cl.status = 'open'`
    ).bind(lineUid, id).first();
    if (!line) {
      await sql.end();
      return c.json({ error: 'closing_line_not_found', message: 'No line of an open closing on this deal has that id. Nothing was recorded.' }, 404);
    }
  }
  const uid = newUid();
  const ins = lineUid === null
    ? await c.env.DB.prepare(
      `INSERT INTO deal_transfers (uid, deal_id, amount_cents, reference, phone_verified, phone_verified_by, note, recorded_by, recorded_at, company_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(uid, id, amountCents, reference, phoneVerified, phoneVerifiedBy, note, user.id, nowIso(), firm.companyId).run()
    : await c.env.DB.prepare(
      `INSERT INTO deal_transfers (uid, deal_id, amount_cents, reference, phone_verified, phone_verified_by, note, recorded_by, recorded_at, company_id, closing_line_uid)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(uid, id, amountCents, reference, phoneVerified, phoneVerifiedBy, note, user.id, nowIso(), firm.companyId, lineUid).run();
  await sql.end();
  await logDealRoomAction(c.env, user, 'deal_transfer_recorded', id, { transfer_uid: uid, amount_cents: amountCents, company_id: firm.companyId, phone_verified_by: phoneVerifiedBy });
  const row = await c.env.DB.prepare(
    `SELECT t.*, u.name AS recorded_by_name, cp.company_name AS company_name, pv.name AS phone_verified_by_name
       FROM deal_transfers t LEFT JOIN users u ON u.id = t.recorded_by
       LEFT JOIN users pv ON pv.id = t.phone_verified_by
       LEFT JOIN company_profiles cp ON cp.id = t.company_id WHERE t.id = ?`
  ).bind((ins as any).meta?.last_row_id).first<any>();
  return c.json({ item: withFirm(row) }, 201);
});

/** The checklist a deal's closing runs on, with its items — or null. D6157: the closing overview reads it too. */
export async function closingChecklistForDeal(env: any, dealId: number): Promise<any> {
  const list = await env.DB.prepare(
    'SELECT * FROM deal_closing_checklists WHERE deal_id = ?'
  ).bind(dealId).first();
  if (!list) return null;
  const items = await env.DB.prepare(
    `SELECT i.uid, i.label, i.state, i.note, i.sort, i.done_at, i.done_by, u.name AS done_by_name,
            i.owner_user_id, ou.name AS owner_name, i.owner_label, i.due_date
       FROM deal_closing_checklist_items i LEFT JOIN users u ON u.id = i.done_by
       LEFT JOIN users ou ON ou.id = i.owner_user_id
      WHERE i.checklist_id = ? ORDER BY i.sort ASC, i.id ASC`
  ).bind(list.id).all();
  return { ...list, items: items.results || [] };
}

deals.get('/:id/closing-checklist', async (c) => {
  const id = parseInt(c.req.param('id'));
  const ctx = await loadDealForRead(c, id);
  if (ctx.error) return ctx.error;
  const { sql } = ctx;
  const list = await closingChecklistForDeal(c.env, id);
  await sql.end();
  // Absent is a state with a name, not a 404: the zone renders the
  // apply-template action over it.
  return c.json({ checklist: list });
});

// The closing paper the canvas names. Validated against legal_templates at
// apply time, so a retired template stops applying rather than erroring.
const CLOSING_TEMPLATE_SLUGS = new Set(['safe', 'spa', 'subscription']);

deals.post('/:id/closing-checklist/apply', async (c) => {
  const user = await requireRole(c, 'partner');
  const previewRefusal = investorPreviewRefusal(c, user);
  if (previewRefusal) return previewRefusal;
  const id = parseInt(c.req.param('id'));
  const data = await c.req.json().catch(() => ({} as any));
  const slug = String(data?.template_slug || '');
  const sql = getSQL(c.env);
  const rows = await sql`SELECT id, lead_partner_id FROM deals WHERE id = ${id}`;
  if (rows.length === 0) { await sql.end(); return c.json({ error: 'Deal not found' }, 404); }
  // D4631: a deal's closing checklist is changed by whoever may move the round (as PUT, advance and pass).
  if (!canMoveRound(user, (rows[0] as any).lead_partner_id)) { await sql.end(); return c.json(NOT_YOUR_ROUND, 403); }
  if (!CLOSING_TEMPLATE_SLUGS.has(slug)) {
    await sql.end();
    return c.json({
      error: 'closing_template_unknown',
      message: 'A closing checklist applies one of the closing templates: the SAFE, the stock purchase agreement, or the subscription agreement.',
    }, 400);
  }
  const template = await c.env.DB.prepare(
    'SELECT slug, title, is_active FROM legal_templates WHERE slug = ?'
  ).bind(slug).first<any>();
  if (!template || !template.is_active) {
    await sql.end();
    return c.json({
      error: 'closing_template_inactive',
      message: 'That template is not active in the legal library.',
    }, 400);
  }
  const existing = await c.env.DB.prepare(
    'SELECT uid FROM deal_closing_checklists WHERE deal_id = ?'
  ).bind(id).first<any>();
  if (existing) {
    await sql.end();
    return c.json({
      error: 'closing_checklist_exists',
      message: 'This deal already has a closing checklist. Add items to it rather than applying a second template.',
    }, 409);
  }
  // No default items are seeded: the default set is the owner's call, and the
  // zone says so beside the empty checklist rather than inventing one.
  await c.env.DB.prepare(
    'INSERT INTO deal_closing_checklists (uid, deal_id, template_slug, applied_by, applied_at) VALUES (?, ?, ?, ?, ?)'
  ).bind(newUid(), id, slug, user.id, nowIso()).run();
  await sql.end();
  return c.json({ checklist: await closingChecklistForDeal(c.env, id) }, 201);
});

// D6156 (#6156) — a checklist item's owner and due date, and the history of
// every write to it. Each field is absent (leave it), null (clear it) or a
// value; rows written before migration 202611140938 read null, never a default.
const CHECKLIST_STATES = ['pending', 'done', 'blocked', 'skipped'];
type OwnerDue = { owner_user_id?: number | null; owner_label?: string | null; due_date?: string | null };

function isCalendarDate(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

/** The owner and due fields a checklist write carries, validated, or the refusal. */
async function checklistOwnerDue(env: any, data: any): Promise<{ fields: OwnerDue } | { refuse: { error: string; message: string } }> {
  const fields: OwnerDue = {};
  if (data?.owner_user_id !== undefined) {
    if (data.owner_user_id === null || data.owner_user_id === '') fields.owner_user_id = null;
    else {
      const n = Number(data.owner_user_id);
      const found = Number.isInteger(n) && n > 0
        ? await env.DB.prepare('SELECT id FROM users WHERE id = ?').bind(n).first()
        : null;
      if (!found) return { refuse: { error: 'checklist_owner_unknown', message: 'The owner is a platform user. Name a user who exists, or write the owner as a label.' } };
      fields.owner_user_id = n;
    }
  }
  if (data?.owner_label !== undefined) {
    fields.owner_label = data.owner_label == null ? null : String(data.owner_label).trim().slice(0, 120) || null;
  }
  if (data?.due_date !== undefined) {
    if (data.due_date === null || data.due_date === '') fields.due_date = null;
    else if (typeof data.due_date === 'string' && isCalendarDate(data.due_date)) fields.due_date = data.due_date;
    else return { refuse: { error: 'checklist_due_date_invalid', message: 'A due date is a calendar date, written YYYY-MM-DD.' } };
  }
  return { fields };
}

/** The note a checklist write carries: absent, cleared, or text. */
function checklistNote(data: any): string | null | undefined {
  if (data?.note === undefined) return undefined;
  return data.note == null ? null : String(data.note).slice(0, 2000);
}

deals.post('/:id/closing-checklist/items', async (c) => {
  const user = await requireRole(c, 'partner');
  const previewRefusal = investorPreviewRefusal(c, user);
  if (previewRefusal) return previewRefusal;
  const id = parseInt(c.req.param('id'));
  const lead = await c.env.DB.prepare('SELECT lead_partner_id FROM deals WHERE id = ?').bind(id).first<{ lead_partner_id: number | null }>();
  if (lead && !canMoveRound(user, lead.lead_partner_id)) return c.json(NOT_YOUR_ROUND, 403);
  const data = await c.req.json().catch(() => ({} as any));
  const label = data?.label != null ? String(data.label).trim().slice(0, 300) : '';
  if (!label) {
    return c.json({
      error: 'checklist_item_label_required',
      message: 'A checklist item is the thing counsel checks — name it.',
    }, 400);
  }
  const ownerDue = await checklistOwnerDue(c.env, data);
  if ('refuse' in ownerDue) return c.json(ownerDue.refuse, 400);
  const f = ownerDue.fields;
  const note = checklistNote(data) ?? null;
  const sql = getSQL(c.env);
  const rows = await sql`SELECT id FROM deals WHERE id = ${id}`;
  if (rows.length === 0) { await sql.end(); return c.json({ error: 'Deal not found' }, 404); }
  const list = await c.env.DB.prepare('SELECT id FROM deal_closing_checklists WHERE deal_id = ?').bind(id).first<any>();
  if (!list) {
    await sql.end();
    return c.json({
      error: 'closing_checklist_missing',
      message: 'Apply a closing template first — the checklist it creates is what items attach to.',
    }, 400);
  }
  const sort = await c.env.DB.prepare(
    'SELECT COALESCE(MAX(sort), 0) + 1 AS next FROM deal_closing_checklist_items WHERE checklist_id = ?'
  ).bind(list.id).first<{ next: number }>();
  const itemUid = newUid();
  const at = nowIso();
  // The item and its first event land in one batch, or neither does.
  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO deal_closing_checklist_items
         (uid, checklist_id, label, state, note, sort, owner_user_id, owner_label, due_date, created_at)
       VALUES (?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?)`
    ).bind(itemUid, list.id, label, note, sort?.next || 1, f.owner_user_id ?? null, f.owner_label ?? null, f.due_date ?? null, at),
    c.env.DB.prepare(
      `INSERT INTO deal_closing_checklist_events
         (uid, item_id, actor_user_id, from_state, to_state, note, at, owner_user_id, owner_label, due_date)
       SELECT ?, id, ?, NULL, 'pending', ?, ?, owner_user_id, owner_label, due_date
         FROM deal_closing_checklist_items WHERE uid = ?`
    ).bind(newUid(), user.id, note, at, itemUid),
  ]);
  await sql.end();
  return c.json({ checklist: await closingChecklistForDeal(c.env, id) }, 201);
});

deals.patch('/:id/closing-checklist/items/:itemUid', async (c) => {
  // D4631, kept by D6156: role partner plus canMoveRound sets state, owner, due date and note alike.
  const user = await requireRole(c, 'partner');
  const data = await c.req.json().catch(() => ({} as any));
  if (data?.state !== undefined || data?.owner_user_id !== undefined || data?.owner_label !== undefined || data?.due_date !== undefined) {
    const previewRefusal = investorPreviewRefusal(c, user);
    if (previewRefusal) return previewRefusal;
  }
  const id = parseInt(c.req.param('id'));
  const lead = await c.env.DB.prepare('SELECT lead_partner_id FROM deals WHERE id = ?').bind(id).first<{ lead_partner_id: number | null }>();
  if (lead && !canMoveRound(user, lead.lead_partner_id)) return c.json(NOT_YOUR_ROUND, 403);
  const itemUid = c.req.param('itemUid');
  const stateGiven = data?.state !== undefined;
  const state = stateGiven ? String(data.state ?? '') : '';
  if (stateGiven && !CHECKLIST_STATES.includes(state)) {
    return c.json({
      error: 'checklist_item_state_invalid',
      message: 'A checklist item is pending, done, blocked or skipped.',
    }, 400);
  }
  const ownerDue = await checklistOwnerDue(c.env, data);
  if ('refuse' in ownerDue) return c.json(ownerDue.refuse, 400);
  const f = ownerDue.fields;
  const note = checklistNote(data);
  if (!stateGiven && note === undefined && Object.keys(f).length === 0) {
    return c.json({
      error: 'checklist_item_change_required',
      message: 'Send a state, an owner, a due date or a note to change.',
    }, 400);
  }
  const sql = getSQL(c.env);
  const rows = await sql`SELECT id FROM deals WHERE id = ${id}`;
  if (rows.length === 0) { await sql.end(); return c.json({ error: 'Deal not found' }, 404); }
  const item = await c.env.DB.prepare(
    `SELECT i.id, i.checklist_id, i.state FROM deal_closing_checklist_items i
       JOIN deal_closing_checklists l ON l.id = i.checklist_id
      WHERE i.uid = ? AND l.deal_id = ?`
  ).bind(itemUid, id).first<any>();
  if (!item) { await sql.end(); return c.json({ error: 'Item not found' }, 404); }
  const fromState = String(item.state);
  const toState = stateGiven ? state : fromState;
  const done = toState === 'done';
  const at = nowIso();
  // One static statement: each optional field is a bound "was it sent" flag
  // and its value, so the query text never carries an interpolation. The
  // event is written first and both statements are guarded on the state read
  // above, so a write that raced another lands neither row.
  // The event carries the owner and due date as they stand AFTER this write:
  // the sent value where one was sent, the stored one otherwise.
  const has = (v: unknown) => (v === undefined ? 0 : 1);
  const results = await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO deal_closing_checklist_events
         (uid, item_id, actor_user_id, from_state, to_state, note, at, owner_user_id, owner_label, due_date)
       SELECT ?, id, ?, ?, ?, ?, ?,
              CASE WHEN ? = 1 THEN ? ELSE owner_user_id END,
              CASE WHEN ? = 1 THEN ? ELSE owner_label END,
              CASE WHEN ? = 1 THEN ? ELSE due_date END
         FROM deal_closing_checklist_items WHERE id = ? AND state = ?`
    ).bind(
      newUid(), user.id, fromState, toState, note ?? null, at,
      has(f.owner_user_id), f.owner_user_id ?? null,
      has(f.owner_label), f.owner_label ?? null,
      has(f.due_date), f.due_date ?? null,
      item.id, fromState,
    ),
    c.env.DB.prepare(
      `UPDATE deal_closing_checklist_items SET
         state = ?,
         done_by = CASE WHEN ? = 1 THEN ? ELSE done_by END,
         done_at = CASE WHEN ? = 1 THEN ? ELSE done_at END,
         note = CASE WHEN ? = 1 THEN ? ELSE note END,
         owner_user_id = CASE WHEN ? = 1 THEN ? ELSE owner_user_id END,
         owner_label = CASE WHEN ? = 1 THEN ? ELSE owner_label END,
         due_date = CASE WHEN ? = 1 THEN ? ELSE due_date END
       WHERE id = ? AND state = ?`
    ).bind(
      toState,
      stateGiven ? 1 : 0, done ? user.id : null,
      stateGiven ? 1 : 0, done ? at : null,
      has(note), note ?? null,
      has(f.owner_user_id), f.owner_user_id ?? null,
      has(f.owner_label), f.owner_label ?? null,
      has(f.due_date), f.due_date ?? null,
      item.id, fromState,
    ),
  ]);
  await sql.end();
  if (!(results as any[])[1]?.meta?.changes) {
    return c.json({
      error: 'checklist_item_changed',
      message: 'The item changed while you were editing it. Refresh and try again.',
    }, 409);
  }
  return c.json({ checklist: await closingChecklistForDeal(c.env, id) });
});

// D6156 — the Audit tab: every write to this deal's checklist items, oldest
// first, under the checklist's own read rule. D9072 (#9072, D6158 Q1 = A): this
// read is the closing workspace's own, so a partner reads it only for a round
// they lead (`closingWorkspaceRefusal`); the founder and a related investor
// keep the deal's read rule.
deals.get('/:id/closing-checklist/events', async (c) => {
  const id = parseInt(c.req.param('id'));
  const ctx = await loadDealForRead(c, id);
  if (ctx.error) return ctx.error;
  const { sql } = ctx;
  const closingRefusal = await closingWorkspaceRefusal(c.env, ctx.user, ctx.deal, ctx.audience);
  if (closingRefusal) { await sql.end(); return refuse(c, 403, closingRefusal); }
  const rows = await c.env.DB.prepare(
    `SELECT e.uid, i.uid AS item_uid, i.label AS item_label, e.actor_user_id, u.name AS actor_name,
            e.from_state, e.to_state, e.note, e.at,
            e.owner_user_id, ou.name AS owner_name, e.owner_label, e.due_date
       FROM deal_closing_checklist_events e
       JOIN deal_closing_checklist_items i ON i.id = e.item_id
       JOIN deal_closing_checklists l ON l.id = i.checklist_id
       LEFT JOIN users u ON u.id = e.actor_user_id
       LEFT JOIN users ou ON ou.id = e.owner_user_id
      WHERE l.deal_id = ? ORDER BY e.id ASC LIMIT 2000`
  ).bind(id).all<any>();
  await sql.end();
  return c.json({ events: rows.results || [] });
});

// ---------------------------------------------------------------------------
// Task #4 — Invitations (admin issue/list, investor respond).
// ---------------------------------------------------------------------------
deals.get('/:id/invitations', async (c) => {
  await requireAdmin(c);
  const id = parseInt(c.req.param('id'));
  const sql = getSQL(c.env);
  const rows = await sql`SELECT di.id, di.uid, di.deal_id, di.investor_user_id, di.status, di.message, di.email_opt_in, di.created_at, di.responded_at, u.name AS investor_name, u.email AS investor_email FROM deal_invitations di LEFT JOIN users u ON u.id = di.investor_user_id WHERE di.deal_id = ${id} ORDER BY di.created_at DESC`;
  // D1149: requests use the legacy room row but grant no access. Staff can
  // see whom to invite; an issued invitation replaces the pending request.
  const requests = await sql`SELECT 'request-' || m.id AS id, m.deal_id, m.investor_user_id, 'requested' AS status, m.joined_at AS created_at, u.name AS investor_name, u.email AS investor_email FROM investor_dealroom_members m JOIN users u ON u.id = m.investor_user_id WHERE m.deal_id = ${id} AND u.role = 'investor' AND NOT EXISTS (SELECT 1 FROM deal_invitations i WHERE i.deal_id = m.deal_id AND i.investor_user_id = m.investor_user_id) AND NOT EXISTS (SELECT 1 FROM commitments k WHERE k.deal_id = m.deal_id AND k.investor_user_id = m.investor_user_id) ORDER BY m.joined_at DESC`;
  await sql.end();
  return c.json([...rows, ...requests]);
});

deals.post('/:id/invitations', async (c) => {
  const admin = await requireAdmin(c);
  const id = parseInt(c.req.param('id'));
  const data = await readJsonObject(c);
  if (data instanceof Response) return data;
  const sql = getSQL(c.env);
  const rows = await sql`SELECT d.status, p.name AS project_name FROM deals d LEFT JOIN projects p ON p.id = d.project_id WHERE d.id = ${id}`;
  if (rows.length === 0) { await sql.end(); return c.json({ error: 'Deal not found' }, 404); }
  const status = String((rows[0] as any).status);
  if (status !== 'active' && status !== 'scored') {
    await sql.end();
    return c.json({ detail: 'Investors can only be invited to Active or Scored deals' }, 400);
  }
  const company = (rows[0] as any).project_name || `Deal #${id}`;
  const ids: number[] = Array.isArray(data.investor_user_ids) ? data.investor_user_ids : [];
  const sendEmail = !!data.send_email;
  let created = 0;
  for (const iid of ids) {
    const u = await sql`SELECT id, role FROM users WHERE id = ${iid}`;
    if (u.length === 0 || !(await heldLicences(c.env.DB, u[0] as any)).includes('investor')) continue;
    let inserted: any[] = [];
    try {
      inserted = await sql`INSERT INTO deal_invitations (deal_id, investor_user_id, invited_by_user_id, message, email_opt_in, status) VALUES (${id}, ${iid}, ${admin.id}, ${data.message || null}, ${sendEmail ? 1 : 0}, 'invited') ON CONFLICT (deal_id, investor_user_id) DO NOTHING RETURNING id`;
    } catch { continue; }
    // Duplicate invite (ON CONFLICT no-op) — don't double-count or re-notify.
    if (!inserted.length) continue;
    created++;
    await logDealRoomAction(c.env, admin, 'deal_investor_invited', id, { investor_user_id: iid, email_opt_in: sendEmail });
    try {
      const { notify } = await import('../services/notify');
      await notify(c.env, {
        userId: iid,
        type: 'deal_invitation',
        title: `You're invited to review ${company}`,
        body: data.message || `${admin.name} invited you to review a deal.`,
        link: `/deals/${id}`,
        payload: { deal_id: id },
        channels: sendEmail ? ['in_app', 'email'] : ['in_app'],
        category: 'deals',
      });
    } catch (e) { console.warn('[deals] invitation notify failed', e); }
  }
  await sql.end();
  return c.json({ ok: true, invited: created });
});

deals.post('/:id/invitations/respond', async (c) => {
  const user = await requireRole(c, 'investor');
  const previewRefusal = investorPreviewRefusal(c, user);
  if (previewRefusal) return previewRefusal;
  const id = parseInt(c.req.param('id'));
  const data = await readJsonObject(c);
  if (data instanceof Response) return data;
  const resp = data.response;
  if (resp !== 'interested' && resp !== 'passed') return c.json({ detail: "response must be 'interested' or 'passed'" }, 400);
  const sql = getSQL(c.env);
  const rows = await sql`SELECT id, invited_by_user_id FROM deal_invitations WHERE deal_id = ${id} AND investor_user_id = ${user.id}`;
  if (rows.length === 0) { await sql.end(); return c.json({ error: 'No invitation found for this deal' }, 404); }
  await sql`UPDATE deal_invitations SET status = ${resp}, responded_at = datetime('now') WHERE deal_id = ${id} AND investor_user_id = ${user.id}`;

  // D6425: the same notice a Deal flow pass that answers the invitation sends.
  await notifyInvitationAnswer(c.env, { inviterId: (rows[0] as any).invited_by_user_id, investorName: user.name, dealId: id, response: resp });

  await sql.end();
  return c.json({ ok: true, status: resp });
});

// ---------------------------------------------------------------------------
// Task #6 (W-1) — Investor dealroom membership with per-tier cap.
// Free      — 1 dealroom
// Professional — 5 dealrooms
// Institutional — unlimited (1_000_000 sentinel)
// On overflow returns 402 with code:'quota_dealrooms_exhausted' so the
// frontend can show the upgrade modal.
// ---------------------------------------------------------------------------
import {
  ensureInvestorPaywallSchema,
  effectiveInvestorTier,
  INVESTOR_QUOTAS,
  nextInvestorTier,
  type InvestorUser,
} from '../middleware/requireInvestorTier';

// Bypass roles can join any number of dealrooms — they're acting in an
// admin/partner/advisor capacity and never count against an investor cap.
const DEALROOM_BYPASS_ROLES = new Set<string>(['admin', 'partner', 'advisor']);

/**
 * D4631 part 4 (the owner's answer A, following #4472's): the deal-room cap follows the held Investor licence and
 * that licence's own plan, whatever the primary role, as the investor plan gates do (D4729). The admin is never
 * capped; a caller who holds Investor is capped by their Investor plan; a bypass primary without it is not capped.
 */
function dealroomUncapped(user: InvestorUser): boolean {
  if (String(user.role) === 'admin') return true;
  if (holdsLicence(user as User, 'investor')) return false;
  return DEALROOM_BYPASS_ROLES.has(String(user.role));
}

/**
 * D4631 part 4: the Free-tier projection of a deal follows the held Investor licence and its own plan, whatever the
 * primary role. It applies only where the caller reads this deal as an investor (`dealAudience`): deal staff and the
 * venture's own founder keep their projections. Called only after `canReadDeal` admitted the caller, so a reader
 * who is neither staff nor this venture's owner holds Investor and is this deal's investor.
 */
function freeInvestorReader(user: User, projectFounderId: number | null | undefined): boolean {
  if (isDealStaff(user) || isDealOwner(user, projectFounderId)) return false;
  return effectiveInvestorTier(user as InvestorUser) === 'free';
}

/**
 * The caller's deal-room cap: Infinity for a bypass role.
 *
 * Task #24 — cap is sourced from `users.investor_dealroom_max` (the
 * canonical column written by the Stripe webhook + dev-upgrade
 * helpers + admin-grant codepaths). The billing webhook bumps that
 * column to 1_000_000 when a user becomes Institutional, so reading
 * the column directly guarantees Institutional users are never
 * gated even if the tier-derived default in INVESTOR_QUOTAS drifts
 * out of sync. Falls back to the tier default when the column is
 * null (e.g. legacy rows that pre-date 027_investor_paywall.sql and
 * somehow escaped the schema-bootstrap default of 5).
 *
 * D630 moved it here from the join so the quota read and the join cannot
 * disagree about the number.
 */
function dealroomCap(user: InvestorUser): number {
  if (dealroomUncapped(user)) return Number.POSITIVE_INFINITY;
  const colCap = (user as { investor_dealroom_max?: number | null }).investor_dealroom_max;
  const tier = effectiveInvestorTier(user);
  const tierCap = INVESTOR_QUOTAS[tier].dealroom_max;
  // A stale paid-plan column cannot enlarge Free's one-room allowance.
  if (tier === 'free') return tierCap;
  return Number.isFinite(colCap as number) && (colCap as number) > 0 ? Number(colCap) : tierCap;
}

/** Rooms the caller has joined, across every firm — what the join counts. */
async function dealroomsUsed(env: Env, userId: number): Promise<number> {
  const cnt = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM investor_dealroom_members WHERE investor_user_id = ?`
  ).bind(userId).first<{ n: number }>();
  return Number(cnt?.n ?? 0);
}

/**
 * A cap at or above this reads as "Unlimited". Institutional is stored as the
 * 1_000_000 sentinel (INVESTOR_QUOTAS), and nobody joins a million rooms.
 */
const DEALROOM_UNLIMITED_AT = 1_000_000;

deals.post('/:id/dealroom/join', async (c) => {
  const user = (await requireAuth(c)) as InvestorUser;
  await ensureInvestorPaywallSchema(c.env);
  const isBypass = dealroomUncapped(user);
  if (!holdsLicence(user, 'investor') && !isBypass) {
    return c.json({ error: 'investor_only' }, 403);
  }
  const dealId = Number(c.req.param('id'));
  if (!Number.isFinite(dealId)) return c.json({ error: 'bad_id' }, 400);
  // D1237 review: request only a live room, matching the panel and the list's
  // project-deletion filter. Unavailable and unknown deals share a refusal.
  const deal = await c.env.DB.prepare(`SELECT d.id FROM deals d LEFT JOIN projects p ON p.id = d.project_id
    WHERE d.id = ? AND d.status IN ('applied', 'scored', 'active', 'funded')
      AND (p.id IS NULL OR p.deleted_at IS NULL)`).bind(dealId).first<{ id: number }>();
  // D5458 part 6: a deal the caller's list leaves out is answered as one that does not exist.
  if (!deal || (await dealsUnlistedTo(c.env, user)).has(dealId)) return c.json({ error: 'deal_not_found' }, 404);

  const companyId = await investorActiveCompany(c, user);
  const existingRequest = () => c.env.DB.prepare(
    `SELECT company_id FROM investor_dealroom_members WHERE investor_user_id = ? AND deal_id = ?`
  ).bind(user.id, dealId).first<{ company_id: number | null }>();
  const alreadyRequested = (row: { company_id: number | null }) => {
    if (companyId !== null && row.company_id != null && Number(row.company_id) !== companyId) {
      return c.json({ error: 'room_requested_for_other_firm', message: 'This room was requested under another firm. Leave it from that firm before requesting it here.' }, 409);
    }
    return c.json({ ok: true, requested: true, already_requested: true });
  };
  // The schema has one request per investor/deal. Never claim another firm's
  // row as a successful join; legacy NULL rows retain their existing visibility.
  const existing = await existingRequest();
  if (existing) return alreadyRequested(existing);

  const tier = effectiveInvestorTier(user);
  const cap = dealroomCap(user);
  const used = await dealroomsUsed(c.env, user.id);
  const quotaRefusal = (count: number) => c.json({
    error: 'quota_exceeded', code: 'quota_dealrooms_exhausted',
    message: `You have requested the maximum of ${cap} dealroom${cap === 1 ? '' : 's'} on the ${tier} plan.`,
    used: count, cap, tier, upgrade_to: nextInvestorTier(tier),
    checkout_path: '/api/billing/investor/checkout',
  }, 402);
  if (used >= cap) return quotaRefusal(used);
  try {
    // D1237: record the verified firm and check the global allowance in the
    // INSERT itself, so concurrent requests cannot both consume the final slot.
    const inserted = await c.env.DB.prepare(
      `INSERT INTO investor_dealroom_members (investor_user_id, deal_id, company_id)
       SELECT ?, ?, ? WHERE ? = 1 OR
         (SELECT COUNT(*) FROM investor_dealroom_members WHERE investor_user_id = ?) < ?`
    ).bind(user.id, dealId, companyId, isBypass ? 1 : 0, user.id, isBypass ? 0 : cap).run();
    if (Number(inserted.meta?.changes ?? 0) === 0) return quotaRefusal(await dealroomsUsed(c.env, user.id));
  } catch (e) {
    if (/UNIQUE/i.test((e as Error).message || '')) {
      const raced = await existingRequest();
      if (raced) return alreadyRequested(raced);
    }
    throw e;
  }
  // The request is recorded with its actor, beside the legacy room row.
  await logDealRoomAction(c.env, user, 'deal_invitation_requested', dealId, { company_id: companyId });
  return c.json({ ok: true, requested: true, used: used + 1, cap, tier });
});

deals.delete('/:id/dealroom/leave', async (c) => {
  const user = await requireAuth(c);
  // Mirror the bypass list from the join endpoint — admin/partner/advisor
  // who joined a dealroom must also be able to leave it.
  if (!holdsLicence(user, 'investor') && !DEALROOM_BYPASS_ROLES.has(String(user.role))) {
    return c.json({ error: 'investor_only' }, 403);
  }
  const dealId = Number(c.req.param('id'));
  if (!Number.isFinite(dealId)) return c.json({ error: 'bad_id' }, 400);
  const companyId = await investorActiveCompany(c, user);
  const del = await c.env.DB.prepare(
    `DELETE FROM investor_dealroom_members WHERE investor_user_id = ? AND deal_id = ?
       AND (? IS NULL OR company_id = ? OR company_id IS NULL) RETURNING company_id`
  ).bind(user.id, dealId, companyId, companyId).all<{ company_id: number | null }>();
  // D630 — a leave that removed a membership is recorded with its actor. A
  // leave of a room the caller was not in changed nothing, so it logs nothing.
  const removed = del.results?.[0];
  if (removed) {
    await logDealRoomAction(c.env, user, 'dealroom_left', dealId, { company_id: removed.company_id });
  }
  return c.json({ ok: true });
});

export default deals;
