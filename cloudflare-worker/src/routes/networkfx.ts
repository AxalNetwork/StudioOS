import { jsonList } from '../util/boundParams';
import { readJsonObject } from '../util/jsonBody';
import { optionalFormId, optionalFormInteger, optionalText, requiredText, validateCreateFields } from '../util/createFields';
import { Hono } from 'hono';
import { MATCH_DEPS, MatchRefused, matchRows } from '../services/ai/matchRows';
import type { Env } from '../types';
import { getSQL } from '../db';
import { requireAuth, requireApprovedKyc } from '../auth';
import { ensureWorkflowSchema } from '../services/workflowSchema';
import { aiQuotaGate, recordSharedServiceAction } from '../services/aiQuota';
import { bindingKey } from '../util/schemaBootstrap';
import { logDealRoomAction } from '../services/dealRoomAudit';
import { run as runAI } from '../services/aiRouter';
import { AI_SURFACE } from '../services/aiSurfaces';
import { railFor, refuseRun } from '../util/railContext';
import { holdsLicence } from '../services/accountLicences';
import { likeNeedle } from '../util/likeSearch';

const networkfx = new Hono<{ Bindings: Env }>();

// Compounding multipliers in basis points: L1=10000 (100%), L2=5000 (50%), L3=2500 (25%)
const COMPOUNDING_BPS = [10000, 5000, 2500];
const MAX_LEVEL = 3;

const MIGRATED = new WeakMap<object, boolean>();
async function ensureSchema(env: Env) {
  if (MIGRATED.get(bindingKey(env))) return;
  const stmts = [
    `CREATE TABLE IF NOT EXISTS referral_chains (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      root_referrer_id INTEGER NOT NULL,
      level INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      multiplier_bps INTEGER NOT NULL DEFAULT 10000,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_chain_unique ON referral_chains(root_referrer_id, user_id)`,
    `CREATE INDEX IF NOT EXISTS idx_chain_user ON referral_chains(user_id)`,
    `CREATE INDEX IF NOT EXISTS idx_chain_root ON referral_chains(root_referrer_id)`,
    `CREATE TABLE IF NOT EXISTS syndicates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      description TEXT,
      created_by INTEGER NOT NULL,
      deal_id INTEGER,
      target_cents INTEGER,
      min_commitment_cents INTEGER NOT NULL DEFAULT 100000,
      status TEXT DEFAULT 'open',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      closed_at TIMESTAMP
    )`,
    `CREATE INDEX IF NOT EXISTS idx_syndicates_status ON syndicates(status)`,
    `CREATE INDEX IF NOT EXISTS idx_syndicates_deal ON syndicates(deal_id)`,
    `CREATE TABLE IF NOT EXISTS syndicate_members (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      syndicate_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      commitment_cents INTEGER NOT NULL,
      status TEXT DEFAULT 'committed',
      joined_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_syndmember_unique ON syndicate_members(syndicate_id, user_id)`,
    `CREATE INDEX IF NOT EXISTS idx_syndmember_user ON syndicate_members(user_id)`,
    `CREATE TABLE IF NOT EXISTS marketplace_profiles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL UNIQUE,
      title TEXT,
      bio TEXT,
      skills TEXT,
      hourly_rate_cents INTEGER,
      availability TEXT DEFAULT 'available',
      rating REAL DEFAULT 0,
      review_count INTEGER DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE INDEX IF NOT EXISTS idx_mp_avail ON marketplace_profiles(availability)`,
    `CREATE INDEX IF NOT EXISTS idx_mp_rating ON marketplace_profiles(rating)`,
  ];
  for (const s of stmts) { try { await env.DB.prepare(s).run(); } catch {} }
  // Shared with pipeline, legalcap and dashboard — see migration 177.
  await ensureWorkflowSchema(env);
  MIGRATED.set(bindingKey(env), true);
}

function safeJson<T>(s: any, def: T): T { try { return s ? JSON.parse(s) : def; } catch { return def; } }
const logAction = (env: Env, actionType: string, performedBy: number | null, details: any = {}) =>
  recordSharedServiceAction(env, actionType, performedBy, details);
/**
 * D766 (#2094): a member's press through the router (`rail_match`, the
 * network pages' kind), held, guarded and charged, with its page, option and
 * record (D765). `guardText` is what the member wrote, when the prompt also
 * carries rows read from the store. `refused` answers a run the router refused;
 * `text` is null when the model could not be reached, and the press keeps its
 * non-AI path.
 */
async function llmText(c: any, userId: number, option: string, record: string | null, system: string, prompt: string, guardText?: string): Promise<{ text: string | null; model: string | null; refused: Response | null }> {
  const r = await runAI(c.env, {
    task: 'rail_match', userId, maxTokens: 350,
    messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }],
    ...(guardText != null ? { guardText } : {}),
    surface: AI_SURFACE.networkEffects,
    rail: railFor(c, { page: 'network-effects', option }, record),
  });
  if (r.ok) return { text: (r.output || '').trim() || null, model: r.usage.model, refused: null };
  return { text: null, model: null, refused: refuseRun(c, r) };
}

// ============================================================
// COMPOUNDING REFERRALS
// ============================================================

/**
 * Build the referral chain for a newly-referred user. Walks up to MAX_LEVEL ancestors.
 * Called from network.ts when a referral is registered.
 */
export async function buildReferralChain(env: Env, newUserId: number, directReferrerId: number) {
  await ensureSchema(env);
  let currentReferrerId: number | null = directReferrerId;
  for (let level = 1; level <= MAX_LEVEL && currentReferrerId; level++) {
    try {
      await env.DB.prepare(
        `INSERT OR IGNORE INTO referral_chains (root_referrer_id, level, user_id, multiplier_bps) VALUES (?, ?, ?, ?)`
      ).bind(currentReferrerId, level, newUserId, COMPOUNDING_BPS[level - 1]).run();
    } catch {}
    // Walk up: who referred currentReferrerId?
    const r: any = await env.DB.prepare(`SELECT referrer_id FROM referrals WHERE referred_id = ?`).bind(currentReferrerId).first();
    currentReferrerId = r?.referrer_id || null;
  }
}

/**
 * Pay compounding bonuses (L2, L3) when a base commission fires for the L1 referrer.
 * baseAmountCents is the L1 amount; L2 gets 50%, L3 gets 25%.
 * Idempotent via the existing UNIQUE INDEX on commissions(user_id, source_type, source_id).
 */
export async function fireCompoundingBonuses(env: Env, referredUserId: number, baseAmountCents: number, sourceType: string, sourceId: string) {
  await ensureSchema(env);
  // Find chain entries for this user where level >= 2
  const chain = await env.DB.prepare(
    `SELECT root_referrer_id, level, multiplier_bps FROM referral_chains WHERE user_id = ? AND level >= 2 ORDER BY level`
  ).bind(referredUserId).all();
  for (const row of (chain.results || []) as any[]) {
    const bonusCents = Math.floor((baseAmountCents * row.multiplier_bps) / 10000);
    if (bonusCents <= 0) continue;
    const bonusSourceId = `${sourceId}:L${row.level}`;
    try {
      await env.DB.prepare(
        `INSERT OR IGNORE INTO commissions (user_id, referral_id, amount_cents, source_type, source_id, status, description) VALUES (?, NULL, ?, ?, ?, 'accrued', ?)`
      ).bind(row.root_referrer_id, bonusCents, sourceType + '_compound', bonusSourceId, `Compounding L${row.level} bonus from ${sourceType}`).run();
    } catch {}
  }
}

networkfx.get('/referrals/compounding', async (c) => {
  const user = await requireAuth(c);
  await ensureSchema(c.env);
  const sql = getSQL(c.env);
  const chain = await sql`
    SELECT rc.*, u.name, u.email, u.kyc_status
    FROM referral_chains rc JOIN users u ON u.id = rc.user_id
    WHERE rc.root_referrer_id = ${user.id} ORDER BY rc.level, rc.created_at
  `;
  const bonuses = await sql`
    SELECT * FROM commissions WHERE user_id = ${user.id} AND source_type LIKE '%_compound' ORDER BY created_at DESC
  `;
  const summary = await sql`
    SELECT
      SUM(CASE WHEN source_type LIKE '%_compound' THEN amount_cents ELSE 0 END) as compound_cents,
      SUM(CASE WHEN source_type NOT LIKE '%_compound' THEN amount_cents ELSE 0 END) as direct_cents
    FROM commissions WHERE user_id = ${user.id}
  `;
  const byLevel: Record<number, any[]> = { 1: [], 2: [], 3: [] };
  for (const r of chain as any[]) { if (byLevel[r.level]) byLevel[r.level].push(r); }
  await sql.end();
  return c.json({
    levels: byLevel,
    counts: { L1: byLevel[1].length, L2: byLevel[2].length, L3: byLevel[3].length },
    bonuses_cents: parseInt(summary[0]?.compound_cents) || 0,
    direct_cents: parseInt(summary[0]?.direct_cents) || 0,
    bonuses,
    multipliers_bps: { L1: COMPOUNDING_BPS[0], L2: COMPOUNDING_BPS[1], L3: COMPOUNDING_BPS[2] },
  });
});

// ============================================================
// SYNDICATES
// ============================================================

const positiveId = (value: unknown) => (typeof value === 'number' || typeof value === 'string')
  && /^[1-9]\d*$/.test(String(value)) && Number.isSafeInteger(Number(value))
  ? Number(value) : null;

async function invitedDealProject(env: Env, userId: number, dealId: number | null, projectId: number | null) {
  return env.DB.prepare(
    `SELECT d.project_id FROM deals d
      JOIN projects p ON p.id = d.project_id
      JOIN deal_invitations i ON i.deal_id = d.id
      WHERE i.investor_user_id = ? AND i.status IN ('invited', 'interested')
        AND p.deleted_at IS NULL AND (? IS NULL OR d.id = ?) AND (? IS NULL OR p.id = ?)
      LIMIT 1`,
  ).bind(userId, dealId, dealId, projectId, projectId).first<{ project_id: number }>();
}

networkfx.get('/syndicates', async (c) => {
  const user = await requireAuth(c);
  // D6200: an invitation to this exact deal authorizes a count-only view.
  const rawDeal = c.req.query('deal_id');
  if (rawDeal != null) {
    const dealId = positiveId(rawDeal);
    if (dealId == null) return c.json({ error: 'bad_deal_id', detail: 'Choose a valid deal.' }, 400);
    if (!holdsLicence(user, 'investor')) return c.json([]);
    await ensureSchema(c.env);
    const rows = await c.env.DB.prepare(
      `SELECT s.id, s.name, u.name AS creator_name, s.status, s.target_cents, s.min_commitment_cents,
              (SELECT COUNT(*) FROM syndicate_members m WHERE m.syndicate_id = s.id) AS members,
              EXISTS (SELECT 1 FROM syndicate_members m WHERE m.syndicate_id = s.id AND m.user_id = ?) AS is_member,
              s.created_by = ? AS is_lead
         FROM syndicates s LEFT JOIN users u ON u.id = s.created_by
        WHERE s.status = 'open' AND EXISTS (
          SELECT 1 FROM deals d JOIN projects p ON p.id = d.project_id
          JOIN deal_invitations i ON i.deal_id = d.id
          WHERE d.id = ? AND d.project_id = s.deal_id AND p.deleted_at IS NULL
            AND i.investor_user_id = ? AND i.status IN ('invited', 'interested')
        ) ORDER BY s.id DESC LIMIT 100`,
    ).bind(user.id, user.id, dealId, user.id).all();
    return c.json(rows.results ?? []);
  }
  await ensureSchema(c.env);
  const status = c.req.query('status');
  // D630 (#1388) — the syndicates linked to one company, for the deal room's
  // syndicate drawer. `syndicates.deal_id` holds a PROJECT id: the create form
  // offers projects, and `GET /syndicates/:id` reads it back from `projects`.
  // The filter is named for what the column holds, not for its name.
  const rawProject = c.req.query('project_id');
  const projectId = rawProject != null ? Number(rawProject) : null;
  if (rawProject != null && !(Number.isInteger(projectId) && (projectId as number) > 0)) {
    return c.json({ error: 'bad_project_id', detail: 'project_id must be a positive whole number.' }, 400);
  }
  const sql = getSQL(c.env);
  const rows = await sql`
    SELECT s.*, u.name AS creator_name FROM syndicates s LEFT JOIN users u ON u.id = s.created_by
    WHERE (${projectId} IS NULL OR s.deal_id = ${projectId})
      AND (${status || null} IS NULL OR s.status = ${status || null})
      AND (${user.role} = 'admin' OR s.created_by = ${user.id} OR EXISTS (
        SELECT 1 FROM syndicate_members mine WHERE mine.syndicate_id = s.id AND mine.user_id = ${user.id}
      ))
    ORDER BY s.created_at DESC LIMIT 100`;
  const ids = (rows as any[]).map(r => r.id);
  let memberMap: Record<number, any> = {};
  if (ids.length) {
    const memRows = await c.env.DB.prepare(
      `SELECT syndicate_id, COUNT(*) as members, COALESCE(SUM(commitment_cents), 0) as committed FROM syndicate_members WHERE syndicate_id IN (SELECT value FROM json_each(?)) GROUP BY syndicate_id`
    ).bind(jsonList(ids)).all();
    for (const r of (memRows.results || []) as any[]) memberMap[r.syndicate_id] = { members: r.members, committed_cents: r.committed };
  }
  const enriched = (rows as any[]).map(r => ({ ...r, ...(memberMap[r.id] || { members: 0, committed_cents: 0 }) }));
  await sql.end();
  return c.json(enriched);
});

networkfx.get('/syndicates/:id', async (c) => {
  const user = await requireAuth(c);
  await ensureSchema(c.env);
  const id = parseInt(c.req.param('id'));
  const sql = getSQL(c.env);
  const rows = await sql`SELECT s.*, u.name as creator_name FROM syndicates s LEFT JOIN users u ON u.id = s.created_by WHERE s.id = ${id}`;
  if (!rows.length) { await sql.end(); return c.json({ error: 'Not found' }, 404); }
  const lead = Number(rows[0].created_by) === Number(user.id);
  // D9018: the caller's own row, read for everyone (an admin or lead may also be
  // a member). It answers the member check and becomes `my_line`; it is keyed
  // on the caller's id, so no other member's line can reach it.
  const own = await sql`SELECT commitment_cents, status, joined_at FROM syndicate_members WHERE syndicate_id = ${id} AND user_id = ${user.id}`;
  if (!lead && user.role !== 'admin' && !own.length) { await sql.end(); return c.json({ error: 'Only the lead, members and admins can read this syndicate.' }, 403); }
  const myLine = own.length
    ? { commitment_cents: Number((own[0] as any).commitment_cents) || 0, status: (own[0] as any).status ?? null, joined_at: (own[0] as any).joined_at ?? null }
    : null;
  const members = lead ? await sql`SELECT m.*, u.name FROM syndicate_members m JOIN users u ON u.id = m.user_id WHERE syndicate_id = ${id} ORDER BY joined_at` : [];
  let project = null;
  if ((rows[0] as any).deal_id) {
    const p = await sql`SELECT id, name, sector, stage, status FROM projects WHERE id = ${(rows[0] as any).deal_id}`;
    if (p.length) project = p[0];
  }
  const totals = await sql`SELECT COUNT(*) as n, COALESCE(SUM(commitment_cents), 0) as committed FROM syndicate_members WHERE syndicate_id = ${id}`;
  await sql.end();
  return c.json({ ...rows[0], project, members, show_member_names: lead, my_line: myLine, member_count: parseInt(totals[0]?.n) || 0, committed_cents: parseInt(totals[0]?.committed) || 0 });
});

networkfx.post('/syndicates', async (c) => {
  const user = await requireApprovedKyc(c);
  const data = await readJsonObject(c);
  if (data instanceof Response) return data;
  const invalid = validateCreateFields(c, data, {
    name: requiredText(200),
    description: optionalText(4000),
    deal_id: optionalFormId,
    target_cents: optionalFormInteger,
    min_commitment_cents: optionalFormInteger,
  });
  if (invalid) return invalid;
  await ensureSchema(c.env);
  const targetCents = data.target_cents ? Math.max(0, parseInt(data.target_cents)) : null;
  const minCents = data.min_commitment_cents ? Math.max(1, parseInt(data.min_commitment_cents)) : 100000;
  const dealId = data.deal_id ? parseInt(data.deal_id) : null;
  const sql = getSQL(c.env);
  const [s] = await sql`INSERT INTO syndicates (name, description, created_by, deal_id, target_cents, min_commitment_cents, status) VALUES (${data.name}, ${data.description || null}, ${user.id}, ${dealId}, ${targetCents}, ${minCents}, 'open') RETURNING *`;
  await sql.end();
  await logAction(c.env, 'syndicate_created', user.id, { syndicate_id: s.id });
  return c.json(s, 201);
});

networkfx.post('/syndicates/:id/join', async (c) => {
  const user = await requireApprovedKyc(c);
  await ensureSchema(c.env);
  const id = positiveId(c.req.param('id'));
  if (id == null) return c.json({ error: 'Choose a valid syndicate.' }, 400);
  let data: any;
  try { data = await c.req.json(); } catch { return c.json({ error: 'Invalid JSON' }, 400); }
  const commitmentCents = positiveId(data?.commitment_cents);
  if (commitmentCents == null) return c.json({ error: 'Enter a positive amount in whole cents.' }, 400);
  const dealId = data?.deal_id == null ? null : positiveId(data.deal_id);
  if (data?.deal_id != null && dealId == null) return c.json({ error: 'Choose a valid deal.' }, 400);

  const sRow = await c.env.DB.prepare('SELECT status, deal_id, min_commitment_cents, created_by FROM syndicates WHERE id = ?').bind(id)
    .first<{ status: string; deal_id: number | null; min_commitment_cents: number; created_by: number }>();
  if (!sRow || (dealId != null && sRow.deal_id == null)
    || (sRow.deal_id != null && (!holdsLicence(user, 'investor')
      || !await invitedDealProject(c.env, user.id, dealId, sRow.deal_id)))) {
    return c.json({ error: 'This syndicate is not available for this deal.' }, 404);
  }
  if (sRow.status !== 'open') return c.json({ error: 'Syndicate is not open' }, 400);
  if (commitmentCents < sRow.min_commitment_cents) return c.json({ error: 'Commitment is below the syndicate minimum.' }, 400);
  if (sRow.created_by === user.id) return c.json({ error: 'Cannot join your own syndicate' }, 400);

  // Atomic insert via UNIQUE index — duplicate join returns 409
  try {
    const joined = await c.env.DB.prepare(
      `INSERT INTO syndicate_members (syndicate_id, user_id, commitment_cents)
       SELECT s.id, ?, ? FROM syndicates s WHERE s.id = ? AND s.status = 'open'
         AND s.min_commitment_cents <= ? AND s.created_by <> ?
         AND (s.deal_id IS NULL OR EXISTS (
           SELECT 1 FROM deals d JOIN projects p ON p.id = d.project_id
           JOIN deal_invitations i ON i.deal_id = d.id
           WHERE d.project_id = s.deal_id AND p.deleted_at IS NULL
             AND i.investor_user_id = ? AND i.status IN ('invited', 'interested')
             AND (? IS NULL OR d.id = ?)
         ))`,
    ).bind(user.id, commitmentCents, id, commitmentCents, user.id, user.id, dealId, dealId).run();
    if (!joined.meta.changes) return c.json({ error: 'The syndicate is no longer open to you. Nothing was recorded.' }, 409);
  } catch (e: any) {
    if (String(e?.message || '').toLowerCase().includes('unique')) return c.json({ error: 'Already joined this syndicate' }, 409);
    throw e;
  }
  await logAction(c.env, 'syndicate_joined', user.id, { syndicate_id: id });

  // Pledges are not receipts. Reaching the target does not fund a syndicate.
  return c.json({ ok: true });
});

networkfx.post('/syndicates/:id/close', async (c) => {
  const user = await requireAuth(c);
  await ensureSchema(c.env);
  const id = parseInt(c.req.param('id'));
  const s: any = await c.env.DB.prepare(`SELECT created_by, status, deal_id FROM syndicates WHERE id = ?`).bind(id).first();
  // D630 (#1388) — each refusal is a sentence the drawer prints as given.
  if (!s) return c.json({ error: 'syndicate_not_found', detail: 'This syndicate does not exist. Nothing was closed.' }, 404);
  if (s.created_by !== user.id && user.role !== 'admin') {
    return c.json({ error: 'syndicate_close_forbidden', detail: 'Only the syndicate’s creator or an admin can close it. Nothing was closed.' }, 403);
  }
  if (s.status === 'closed') {
    return c.json({ error: 'syndicate_already_closed', detail: 'This syndicate is already closed. Nothing changed.' }, 409);
  }
  // Closing ends pledging; it makes no claim that any money was received.
  await c.env.DB.prepare(`UPDATE syndicates SET status = 'closed', closed_at = CURRENT_TIMESTAMP WHERE id = ? AND status != 'closed'`).bind(id).run();
  await logAction(c.env, 'syndicate_closed', user.id, { syndicate_id: id });
  await logDealRoomAction(c.env, user, 'syndicate_closed', id, { from_status: s.status, project_id: s.deal_id }, 'syndicate');
  return c.json({ ok: true, status: 'closed' });
});

// D765 (#2090), D720 §9: a model call, so a press (POST), never a read.
networkfx.post('/syndicates/:id/recommendations', async (c) => {
  const user = await requireAuth(c);
  await ensureSchema(c.env);
  const gate = await aiQuotaGate(c.env, user.id);
  if (!gate.ok) return c.json({ error: gate.error }, gate.status);
  const id = parseInt(c.req.param('id'));
  const sql = getSQL(c.env);
  const sRows = await sql`SELECT * FROM syndicates WHERE id = ${id}`;
  if (!sRows.length) { await sql.end(); return c.json({ error: 'Syndicate not found' }, 404);  }
  const synd: any = sRows[0];
  // RBAC: only creator, syndicate members, or admin can pull AI candidate lists (avoids investor-list scraping)
  if (synd.created_by !== user.id && user.role !== 'admin') {
    const m = await sql`SELECT 1 FROM syndicate_members WHERE syndicate_id = ${id} AND user_id = ${user.id} LIMIT 1`;
    if (!m.length) { await sql.end(); return c.json({ error: 'Forbidden — only the syndicate creator, members, or admins can request recommendations' }, 403); }
  }
  // Pull top investors by deal_flow score for this syndicate's deal (if any), excluding already-joined members and the creator
  let recs: any[] = [];
  if (synd.deal_id) {
    recs = await sql`
      SELECT u.id, u.name, u.role, ms.score, ms.explanation
      FROM match_scores ms JOIN users u ON u.id = ms.user_id
      WHERE ms.deal_id = ${synd.deal_id} AND ms.score_type = 'deal_flow'
        AND u.kyc_status = 'approved'
        AND u.id != ${synd.created_by}
        AND u.id NOT IN (SELECT user_id FROM syndicate_members WHERE syndicate_id = ${id})
      ORDER BY ms.score DESC LIMIT 10
    `;
  } else {
    recs = await sql`
      SELECT u.id, u.name, u.role, NULL as score, NULL as explanation
      FROM users u
      WHERE u.kyc_status = 'approved' AND u.role IN ('partner', 'investor', 'admin')
        AND u.id != ${synd.created_by}
        AND u.id NOT IN (SELECT user_id FROM syndicate_members WHERE syndicate_id = ${id})
      ORDER BY u.id DESC LIMIT 10
    `;
  }
  await sql.end();
  const ai = await llmText(c, user.id, 'recommend:syndicate', `syndicate:${id}`,
    'You are a venture-studio analyst. Suggest a brief 2-sentence rationale for forming this syndicate and what kind of investor would be ideal.',
    `Syndicate: name="${synd.name}", description="${synd.description || ''}", target=$${synd.target_cents ? synd.target_cents/100 : 'open'}, min=$${synd.min_commitment_cents/100}, deal_id=${synd.deal_id || 'none'}.`);
  if (ai.refused) return ai.refused;
  await logAction(c.env, 'ai_call', user.id, { kind: 'syndicate_recs', syndicate_id: id });
  return c.json({ rationale: ai.text || 'AI analysis unavailable.', candidates: recs, model: ai.text ? ai.model : 'unavailable' });
});

// ============================================================
// MARKETPLACE
// ============================================================

networkfx.get('/marketplace/me', async (c) => {
  const user = await requireAuth(c);
  await ensureSchema(c.env);
  const sql = getSQL(c.env);
  const rows = await sql`SELECT * FROM marketplace_profiles WHERE user_id = ${user.id}`;
  await sql.end();
  if (!rows.length) return c.json({ user_id: user.id, title: '', bio: '', skills: [], hourly_rate_cents: null, availability: 'available', rating: 0, review_count: 0, exists: false });
  const p: any = rows[0];
  return c.json({ ...p, skills: safeJson(p.skills, []), exists: true });
});

networkfx.put('/marketplace/me', async (c) => {
  const user = await requireAuth(c);
  await ensureSchema(c.env);
  let data: any;
  try { data = await c.req.json(); } catch { return c.json({ error: 'Invalid JSON' }, 400); }
  const skills = JSON.stringify(Array.isArray(data.skills) ? data.skills.slice(0, 30).map((s: any) => String(s).slice(0, 50)) : []);
  const title = (data.title || '').toString().slice(0, 200);
  const bio = (data.bio || '').toString().slice(0, 2000);
  const rate = data.hourly_rate_cents ? Math.max(0, parseInt(data.hourly_rate_cents)) : null;
  const avail = ['available', 'booked'].includes(data.availability) ? data.availability : 'available';
  await c.env.DB.prepare(`
    INSERT INTO marketplace_profiles (user_id, title, bio, skills, hourly_rate_cents, availability, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(user_id) DO UPDATE SET title=excluded.title, bio=excluded.bio, skills=excluded.skills, hourly_rate_cents=excluded.hourly_rate_cents, availability=excluded.availability, updated_at=CURRENT_TIMESTAMP
  `).bind(user.id, title, bio, skills, rate, avail).run();
  await logAction(c.env, 'marketplace_profile_updated', user.id);
  return c.json({ ok: true });
});

networkfx.get('/marketplace/search', async (c) => {
  await requireAuth(c);
  await ensureSchema(c.env);
  const skill = c.req.query('skill');
  const role = c.req.query('role');
  const availability = c.req.query('availability');
  const minRating = c.req.query('min_rating');
  const sql = getSQL(c.env);
  let rows: any[];
  // Build query with prepared params for safety
  let whereClauses = ['1=1'];
  const params: any[] = [];
  if (role) { whereClauses.push('u.role = ?'); params.push(role); }
  if (availability) { whereClauses.push('mp.availability = ?'); params.push(availability); }
  if (minRating) { whereClauses.push('mp.rating >= ?'); params.push(parseFloat(minRating)); }
  if (skill) { whereClauses.push("mp.skills LIKE ? ESCAPE '\\'"); params.push(likeNeedle(skill, 0)); }
  const queryStr = `SELECT mp.*, u.name, u.email, u.role FROM marketplace_profiles mp JOIN users u ON u.id = mp.user_id WHERE ${whereClauses.join(' AND ')} ORDER BY mp.rating DESC, mp.review_count DESC LIMIT 50`;
  const result = await c.env.DB.prepare(queryStr).bind(...params).all();
  rows = (result.results || []).map((r: any) => ({ ...r, skills: safeJson(r.skills, []) }));
  await sql.end();
  return c.json(rows);
});

networkfx.post('/marketplace/request-intro', async (c) => {
  const user = await requireApprovedKyc(c);
  await ensureSchema(c.env);
  let data: any;
  try { data = await c.req.json(); } catch { return c.json({ error: 'Invalid JSON' }, 400); }
  const targetUserId = parseInt(data?.target_user_id);
  if (!targetUserId) return c.json({ error: 'target_user_id required' }, 400);
  if (targetUserId === user.id) return c.json({ error: 'Cannot request intro to yourself' }, 400);
  const message = (data?.message || '').toString().slice(0, 1000);
  const projectId = data?.project_id ? parseInt(data.project_id) : null;

  // Verify target has a marketplace profile
  const target: any = await c.env.DB.prepare(`SELECT u.name, u.email FROM marketplace_profiles mp JOIN users u ON u.id = mp.user_id WHERE u.id = ?`).bind(targetUserId).first();
  if (!target) return c.json({ error: 'Target is not on the marketplace' }, 404);

  // Auto-create a workflow task for an admin to handle the intro.
  // Find or create a strategic workflow for "Marketplace Intros"
  let wf: any = await c.env.DB.prepare(`SELECT id FROM workflows WHERE template_key = 'marketplace.intros' AND project_id IS NULL LIMIT 1`).first();
  if (!wf) {
    const r: any = await c.env.DB.prepare(`INSERT INTO workflows (type, title, description, status, template_key, owner_user_id) VALUES ('strategic', 'Marketplace Intro Requests', 'Pending intro/booking requests from the operator/advisor marketplace.', 'active', 'marketplace.intros', ?) RETURNING id`).bind(user.id).first();
    wf = r;
  }
  await c.env.DB.prepare(`INSERT INTO workflow_tasks (workflow_id, title, description, status, ai_assisted, metadata) VALUES (?, ?, ?, 'todo', 0, ?)`)
    .bind(wf.id, `Intro: ${user.email} → ${target.name || target.email}`, message || `Requested intro to operator/advisor (user #${targetUserId})${projectId ? ` for project #${projectId}` : ''}.`, JSON.stringify({ kind: 'intro', requester_id: user.id, target_id: targetUserId, project_id: projectId })).run();
  await logAction(c.env, 'marketplace_intro_request', user.id, { target_user_id: targetUserId, project_id: projectId });
  return c.json({ ok: true, workflow_id: wf.id });
});

networkfx.post('/marketplace/match', async (c) => {
  const user = await requireAuth(c);
  await ensureSchema(c.env);
  const gate = await aiQuotaGate(c.env, user.id);
  if (!gate.ok) return c.json({ error: gate.error }, gate.status);
  let data: any;
  try { data = await c.req.json(); } catch { return c.json({ error: 'Invalid JSON' }, 400); }
  const need = (data?.need || '').toString().slice(0, 1000);
  if (!need) return c.json({ error: '"need" required (free-text description)' }, 400);
  // Pull all available marketplace profiles. A person is named, never emailed.
  const result = await c.env.DB.prepare(`SELECT mp.*, u.name, u.role FROM marketplace_profiles mp JOIN users u ON u.id = mp.user_id WHERE mp.availability = 'available' ORDER BY mp.rating DESC LIMIT 30`).all();
  const profiles = (result.results || []).map((r: any) => ({ ...r, skills: safeJson(r.skills, []) }));
  // #3938 part 2 (D1478 task 4, job NE1, §4.2 fix 15): retrieve (bge-m3), rank (the reranker),
  // then one line each on why (`services/ai/matchRows.ts`). The guard reads the member's need;
  // the profiles are other members' own words, already on the platform.
  const rail = railFor(c, { page: 'network-effects', option: 'match:marketplace' }, null);
  const deps = MATCH_DEPS.make(c.env, { userId: user.id, surface: AI_SURFACE.networkEffects, rail, guardText: need }, 'NE1');
  const candidates = profiles.map((p: any) => ({
    key: String(p.user_id),
    text: [p.name, p.title, p.role, Array.isArray(p.skills) && p.skills.length ? `Skills: ${p.skills.join(', ')}` : null].filter(Boolean).join('. '),
  }));
  let res;
  try { res = await matchRows(need, candidates, deps, { top: 3 }); } catch (e) {
    if (e instanceof MatchRefused) return refuseRun(c, e.result)!;
    throw e;
  }
  await logAction(c.env, 'ai_call', user.id, { kind: 'marketplace_match' });
  const byId = new Map(profiles.map((p: any) => [String(p.user_id), p]));
  // Fallback when nothing could be matched: top 3 by rating, with the rule-based line.
  let recs: any[] = res.rows.map((r) => ({ user_id: Number(r.key), reason: r.line }));
  if (!recs.length) recs = profiles.slice(0, 3).map((p: any) => ({ user_id: p.user_id, reason: `Top-rated ${p.role}: ${p.title || ''}` }));
  const hydrated = recs.map((r: any) => ({ ...r, profile: byId.get(String(r.user_id)) || null })).filter((r: any) => r.profile);
  const model = res.steps.ranked || res.steps.written ? 'retrieve, rank, write' : 'rule-based';
  return c.json({ need, recommendations: hydrated, steps: res.steps, model });
});

// ============================================================
// EFFECTS DASHBOARD SUMMARY
// ============================================================

networkfx.get('/effects', async (c) => {
  const user = await requireAuth(c);
  await ensureSchema(c.env);
  const sql = getSQL(c.env);
  const sourceStatus = new Map<string, 'ready' | 'unreadable'>();
  const read = async <T,>(label: string, fn: () => Promise<T>, fallback: T): Promise<T> => {
    try { const value = await fn(); sourceStatus.set(label, 'ready'); return value; }
    catch (e: any) { console.error('[networkfx] effects', label, String(e?.message || e)); sourceStatus.set(label, 'unreadable'); return fallback; }
  };
  const [compoundEarnings, directEarnings, chainCounts, activeSyndicates, mySyndicates, marketplaceCount] = await Promise.all([
    read('compoundEarnings', () => sql`SELECT COALESCE(SUM(amount_cents), 0) as c FROM commissions WHERE user_id = ${user.id} AND source_type LIKE '%_compound'`, [] as any[]),
    read('directEarnings', () => sql`SELECT COALESCE(SUM(amount_cents), 0) as c FROM commissions WHERE user_id = ${user.id} AND source_type NOT LIKE '%_compound'`, [] as any[]),
    read('chainCounts', () => sql`SELECT level, COUNT(*) as n FROM referral_chains WHERE root_referrer_id = ${user.id} GROUP BY level`, [] as any[]),
    read('activeSyndicates', () => sql`SELECT COUNT(*) as n FROM syndicates WHERE status = 'open'`, [] as any[]),
    read('mySyndicates', () => sql`SELECT COUNT(*) as n FROM syndicate_members WHERE user_id = ${user.id}`, [] as any[]),
    read('marketplaceCount', () => sql`SELECT COUNT(*) as n FROM marketplace_profiles WHERE availability = 'available'`, [] as any[]),
  ]);
  await sql.end();
  const chains: Record<string, number> = { L1: 0, L2: 0, L3: 0 };
  for (const r of chainCounts as any[]) { chains[`L${r.level}`] = r.n; }
  const figure = (label: string, raw: unknown): number | null => {
    if (sourceStatus.get(label) !== 'ready') return null;
    const parsed = Number.parseInt(String(raw ?? 0), 10);
    return Number.isFinite(parsed) ? parsed : 0;
  };
  return c.json({
    compound_earnings_cents: figure('compoundEarnings', compoundEarnings[0]?.c),
    direct_earnings_cents: figure('directEarnings', directEarnings[0]?.c),
    chain_counts: sourceStatus.get('chainCounts') === 'ready' ? chains : null,
    active_syndicates: figure('activeSyndicates', activeSyndicates[0]?.n),
    my_syndicates: figure('mySyndicates', mySyndicates[0]?.n),
    marketplace_available: figure('marketplaceCount', marketplaceCount[0]?.n),
    source_status: Object.fromEntries(sourceStatus),
  });
});

export default networkfx;
