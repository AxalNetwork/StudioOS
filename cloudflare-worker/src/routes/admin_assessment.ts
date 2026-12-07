/**
 * Assessment runs for HQ and branch admins: the list of games and the list of
 * runs (D446), mounted at /api/admin/assessment before the catch-all
 * /api/admin router. Both are plain `requireAdmin` reads; nothing here writes.
 *
 * The authoring surface that lived here (games, chapters, items, archetypes,
 * badges, versions, publish and archive, preview, analytics and re-score) lost
 * its page when Assessment Studio was removed on 2026-10-21 (#2359). No
 * client, script or workflow called it after that, so it was deleted.
 * Existing games and runs stay readable here and in HQ Content and Branch
 * Programs; members' scoring lives in `routes/assessment.ts`.
 *
 * It used to claim a `/api/admin/*` Cf-Access perimeter "applied in index.ts",
 * which is the one file that records its removal — Task #33 took it out
 * because the Access app is apex-only while the SPA uses a relative API base,
 * so app.axal.vc/api/admin/* could not carry the assertion header.
 */
import { Hono } from 'hono';
import type { Env } from '../types';
import { requireAdmin } from '../auth';
import { ensureAssessmentSchema } from '../services/assessmentSchema';

const adminAssessment = new Hono<{ Bindings: Env }>();


adminAssessment.use('*', async (c, next) => {
  await ensureAssessmentSchema(c.env);
  await next();
});

async function admin(c: any) {
  try {
    return await requireAdmin(c);
  } catch (e) {
    const msg = (e as Error)?.message;
    return c.json({ error: msg || 'Admin required' }, msg === 'Unauthorized' ? 401 : 403);
  }
}

function parseJSON<T>(s: unknown, fallback: T): T {
  if (typeof s !== 'string' || s.trim() === '') return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
}

function shapeGame(g: any): any {
  return {
    id: g.id,
    slug: g.slug,
    track: g.track,
    title: g.title,
    subtitle: g.subtitle,
    description: g.description,
    target_role: g.target_role,
    theme: parseJSON(g.theme_json, {}),
    status: g.status,
    version: g.version,
    display_order: g.display_order,
    created_at: g.created_at,
    updated_at: g.updated_at,
  };
}

// ── GAMES ──────────────────────────────────────────────────────────────────
adminAssessment.get('/games', async (c) => {
  const u = await admin(c);
  if (u instanceof Response) return u;
  const res = await c.env.DB.prepare(`SELECT * FROM assessment_games ORDER BY display_order, id`).all<any>();
  return c.json({ games: (res.results || []).map(shapeGame) });
});

const SESSION_CAP = 200;

function finiteOrNull(value: unknown): number | null {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function shapeSession(row: any) {
  return {
    public_id: row.public_id ?? null,
    game_slug: row.game_slug ?? null,
    game_version: finiteOrNull(row.game_version),
    status: row.status ?? null,
    started_at: row.started_at ?? null,
    completed_at: row.completed_at ?? null,
    user_name: row.user_name ?? null,
    user_email: row.user_email ?? null,
    archetype_label: row.archetype_label ?? null,
  };
}

const SESSIONS_IN_CYCLE = `SELECT s.public_id, s.game_slug, s.game_version, s.status, s.started_at, s.completed_at,
            u.name AS user_name, u.email AS user_email, r.archetype_label
       FROM assessment_sessions s
       LEFT JOIN users u ON u.id = s.user_id
       LEFT JOIN assessment_results r ON r.session_id = s.id
      WHERE datetime(s.started_at) >= datetime(?)
        AND datetime(s.started_at) < datetime(?)
      ORDER BY s.started_at DESC
      LIMIT 201`;

const SESSIONS_ALL = `SELECT s.public_id, s.game_slug, s.game_version, s.status, s.started_at, s.completed_at,
            u.name AS user_name, u.email AS user_email, r.archetype_label
       FROM assessment_sessions s
       LEFT JOIN users u ON u.id = s.user_id
       LEFT JOIN assessment_results r ON r.session_id = s.id
      ORDER BY s.started_at DESC
      LIMIT 201`;

/**
 * D446 — the list BranchPrograms was missing. `?cycle=` is a cohort cycle id.
 * A session has no cycle column, so the filter keeps a run whose start falls
 * inside that cycle's start and end. There is no twin of this filter on
 * `routes/assessment.ts`.
 */
adminAssessment.get('/sessions', async (c) => {
  const u = await admin(c);
  if (u instanceof Response) return u;
  const rawCycle = c.req.query('cycle');
  const wantsCycle = typeof rawCycle === 'string' && rawCycle.trim() !== '';
  let cycleId: number | null = null;
  let windowStart: string | null = null;
  let windowEnd: string | null = null;
  if (wantsCycle) {
    if (!/^[1-9][0-9]{0,8}$/.test(rawCycle.trim())) {
      return c.json({ error: 'cycle_invalid', message: 'Name a cycle by its id. Nothing was listed.' }, 400);
    }
    cycleId = Number(rawCycle.trim());
    let cycle: { id: number; start_at: string | null; end_at: string | null } | null = null;
    try {
      cycle = await c.env.DB.prepare(
        'SELECT id, start_at, end_at FROM cohort_cycles WHERE id = ?',
      ).bind(cycleId).first<{ id: number; start_at: string | null; end_at: string | null }>();
    } catch (e) {
      console.error('[admin-assessment] could not read cohort_cycles', (e as Error).message);
      return c.json({
        available: false,
        reason: 'The cohort calendar could not be read, so runs cannot be limited to a cycle. This is not a claim that nobody has taken an assessment.',
      });
    }
    if (!cycle) {
      return c.json({
        available: true,
        filtered: false,
        cycle_id: cycleId,
        cycle_found: false,
        items: [],
        truncated: false,
        reason: 'No cycle with that id is on this database, so no runs are listed against it.',
      });
    }
    const start = typeof cycle.start_at === 'string' ? cycle.start_at.trim() : '';
    const end = typeof cycle.end_at === 'string' ? cycle.end_at.trim() : '';
    if (!start || !end) {
      return c.json({
        available: true,
        filtered: false,
        cycle_id: cycleId,
        cycle_found: true,
        filterable: false,
        items: [],
        truncated: false,
        reason: 'This cycle has no start or no end, so a run cannot be kept inside it. The list is not the unfiltered population.',
      });
    }
    windowStart = start;
    windowEnd = end;
  }
  try {
    const res = windowStart && windowEnd
      ? await c.env.DB.prepare(SESSIONS_IN_CYCLE).bind(windowStart, windowEnd).all<any>()
      : await c.env.DB.prepare(SESSIONS_ALL).all<any>();
    const rows = res.results || [];
    const truncated = rows.length > SESSION_CAP;
    return c.json({
      available: true,
      filtered: Boolean(windowStart && windowEnd),
      cycle_id: cycleId,
      ...(wantsCycle ? { cycle_found: true, filterable: true } : {}),
      items: rows.slice(0, SESSION_CAP).map(shapeSession),
      truncated,
    });
  } catch (e) {
    console.error('[admin-assessment] could not list sessions', (e as Error).message);
    return c.json({
      available: false,
      reason: 'Assessment runs could not be read on this database. This is not a claim that nobody has taken one.',
    });
  }
});

export default adminAssessment;
