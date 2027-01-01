/**
 * Research · how many brief notes are still open, per client and in total, across every client the
 * caller holds a live advisor grant for (#9833, D9833).
 *
 * `GET /api/research/brief-notes/open-counts` answers the Research overview's
 * open-items card (RS-23 to RS-28, D8822), which no single read could count
 * before: `GET /brief-notes` needs one `?project=`.
 *
 * - **Counts only.** Each client is its project's uid and the number of the
 *   caller's own unsettled notes (`open = 1`). No note's section or body leaves.
 * - **Live grants only.** A client counts while the caller's grant over it is
 *   `active` and not past `expires_at`, the gate `GET /brief-notes` uses. An
 *   ended grant drops the client, with its notes, out of the answer.
 * - **The caller's own notes.** Every read is `owner_user_id = ?`, so another
 *   advisor's notes on the same client never count.
 * - **A real zero.** A client with a live grant and no open note is listed with
 *   `open: 0`. A failed read is a 503 refusal, never 0.
 *
 * Its own file so `research_client_prep.ts` stays as it is. It mounts at
 * `/api/research` ahead of `research.ts`'s router, as that file does; no other
 * route matches this path.
 */
import { Hono } from 'hono';
import type { Env } from '../types';
import { requireAuth } from '../auth';
import { refuse } from '../util/refusal';
import type { RouteMount } from '../util/routeRegistry';
import researchRoutes from './research';

const counts = new Hono<{ Bindings: Env }>();

const UNREADABLE = {
  code: 'brief_note_counts_unavailable',
  message: 'Open items could not be read just now. Nothing was counted; try again shortly.',
} as const;

counts.get('/brief-notes/open-counts', async (c) => {
  const user = await requireAuth(c);
  let rows: Array<{ project: string; open: number }>;
  try {
    const res = await c.env.DB.prepare(
      `SELECT p.uid AS project,
              (SELECT COUNT(*) FROM research_brief_notes n
                WHERE n.owner_user_id = g.advisor_user_id AND n.project_id = g.project_id AND n.open = 1) AS open
         FROM advisor_client_grants g
         JOIN projects p ON p.id = g.project_id AND p.deleted_at IS NULL
        WHERE g.advisor_user_id = ? AND g.status = 'active'
          AND (g.expires_at IS NULL OR datetime(g.expires_at) > datetime('now'))
        ORDER BY p.uid ASC`
    ).bind(user.id).all<{ project: string; open: number }>();
    rows = res.results || [];
  } catch (e) {
    return refuse(c, 503, { ...UNREADABLE, raw: e });
  }
  const clients = rows.map((r) => ({ project: r.project, open: Number(r.open) }));
  return c.json({ clients, total: clients.reduce((sum, r) => sum + r.open, 0) });
});

export const mount: RouteMount = { path: '/api/research', router: counts, before: [researchRoutes] };
export default counts;
