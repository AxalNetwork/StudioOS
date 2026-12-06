/**
 * D9784 (#9784, D4860-p6): HQ › Platform › Incidents, the console's read of what `/status` publishes.
 *
 *   GET /api/admin/platform/incidents  the incidents published in the last 90 days, newest first, each with
 *                                      its updates and who published it (`created_by` as a name).
 *
 * Super Admin only (`requireSuperAdmin`: a read needs the elevation, not a step-up). A read that fails is a
 * 503 refusal (`incidents_unreadable`), never an empty list: the public `GET /api/public/status` still treats
 * a failed read as no incidents, and its contract is unchanged. The writes stay at
 * `POST /api/public/status/incidents` and `POST /api/public/status/incidents/:id/updates` (`routes/public.ts`),
 * behind `requireSuperAdminWriteBar`, each with one audit row.
 */
import { Hono } from 'hono';
import type { Env } from '../types';
import { requireSuperAdmin } from '../auth';
import { refuse } from '../util/refusal';
import type { RouteMount } from '../util/routeRegistry';

const r = new Hono<{ Bindings: Env }>();

/** The same window `/status` shows. */
export const INCIDENT_WINDOW_DAYS = 90;
const LIMIT = 50;

type IncRow = {
  id: number; title: string; status: string; severity: string; affected_services: string | null;
  created_at: string; resolved_at: string | null; created_by: number | null; created_by_name: string | null;
};
type UpdRow = { id: number; incident_id: number; status: string; body: string; created_at: string; created_by: number | null; created_by_name: string | null };

const person = (id: number | null, name: string | null) => (id == null ? null : { id, name: name || null });
const services = (raw: string | null): string[] => {
  if (!raw) return [];
  try { const v = JSON.parse(raw); return Array.isArray(v) ? v.map(String) : []; } catch { return []; }
};

r.get('/', async (c) => {
  await requireSuperAdmin(c);
  try {
    const inc = (await c.env.DB.prepare(
      `SELECT i.id, i.title, i.status, i.severity, i.affected_services, i.created_at, i.resolved_at, i.created_by,
              u.name AS created_by_name
         FROM status_incidents i LEFT JOIN users u ON u.id = i.created_by
        WHERE datetime(i.created_at) >= datetime('now', ?) ORDER BY i.created_at DESC, i.id DESC LIMIT ?`,
    ).bind(`-${INCIDENT_WINDOW_DAYS} days`, LIMIT).all<IncRow>()).results ?? [];
    const ids = inc.map((x) => x.id);
    const upd = ids.length ? (await c.env.DB.prepare(
      `SELECT s.id, s.incident_id, s.status, s.body, s.created_at, s.created_by, u.name AS created_by_name
         FROM status_incident_updates s LEFT JOIN users u ON u.id = s.created_by
        WHERE s.incident_id IN (SELECT value FROM json_each(?)) ORDER BY s.created_at ASC, s.id ASC`,
    ).bind(JSON.stringify(ids)).all<UpdRow>()).results ?? [] : [];
    const byIncident = new Map<number, UpdRow[]>();
    for (const u of upd) byIncident.set(u.incident_id, [...(byIncident.get(u.incident_id) ?? []), u]);
    return c.json({
      window_days: INCIDENT_WINDOW_DAYS,
      incidents: inc.map((x) => ({
        id: x.id, title: x.title, status: x.status, severity: x.severity, affected_services: services(x.affected_services),
        created_at: x.created_at, resolved_at: x.resolved_at, created_by: person(x.created_by, x.created_by_name),
        updates: (byIncident.get(x.id) ?? []).map((u) => ({
          id: u.id, status: u.status, body: u.body, created_at: u.created_at, created_by: person(u.created_by, u.created_by_name),
        })),
      })),
    });
  } catch (e) {
    return refuse(c, 503, {
      code: 'incidents_unreadable', raw: e, audience: 'admin',
      message: 'The published incidents could not be read. This is not an empty list; try again.',
    });
  }
});

export const mount: RouteMount = { path: '/api/admin/platform/incidents', router: r };
export default r;
