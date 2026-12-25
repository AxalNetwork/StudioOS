/**
 * D10637-p1 (#10637, HG01) — Grow › Talent's unmet delivery needs, and Defer.
 *
 *   GET  /api/grow/talent-gaps?project=<id>   the venture's company's functions that are a gap or thin, each with
 *                                             its current deferral, and whether this person may defer
 *   POST /api/grow/talent-gaps/defer          { project, function_name, until, reason, replaces }
 *
 * WHO. `requireAuth`, then `canAccessProject` on the venture. Coverage belongs
 * to the venture's company (`projects.company_id`, as Talent's headcount reads
 * it), so the read also needs membership of that company (`viewerIsMember`,
 * Team's own rule) and Defer needs its editors (`companyWriteDenial`): never
 * HQ without a seat, a support session or an archived company.
 *
 * NOT HERE. Reassigning (#10630), the role request, an invitation or a
 * message. Rules: services/talentGaps.ts.
 */
import { Hono, type Context } from 'hono';
import type { Env, User } from '../types';
import { requireAuth } from '../auth';
import { ARCHIVED_MESSAGE, archivedRefusal, companyWriteDenial, isArchived, isSupportSession, viewerIsMember } from '../services/companyAccess';
import { canAccessProject } from '../services/projectAccess';
import { deferGap, readTalentGaps } from '../services/talentGaps';
import { readJsonObject } from '../util/jsonBody';
import { refuse } from '../util/refusal';
import type { RouteMount } from '../util/routeRegistry';

type C = Context<{ Bindings: Env }>;
type Company = { id: number; uid: string; company_name: string; archived_at: string | null };
const talentGaps = new Hono<{ Bindings: Env }>();

const REFUSALS: Record<string, string> = {
  project_required: 'Choose a venture.',
  venture_not_found: 'This venture is not available.',
  not_a_member: 'Only members of this company can read who covers its work.',
  no_company: 'This venture has no company, so it has no coverage to defer.',
  function_required: 'Name the responsibility to defer.',
  date_invalid: 'Choose a day to come back to this.',
  date_not_future: 'Choose a day after today.',
  reason_required: 'Say why this can wait.',
  reason_too_long: 'A reason is up to 500 characters.',
  replaces_invalid: 'Reload the list before trying again.',
  gap_not_found: 'This responsibility is no longer a gap.',
  deferral_changed: 'Someone else has deferred this since you opened it.',
};
const said = (c: C, status: 400 | 403 | 404 | 409, code: string) => refuse(c, status, { code, message: REFUSALS[code] });

/** The venture this person may read, and its company when they are a member of it. */
export async function scope(c: C, user: User, raw: unknown): Promise<{ company: Company | null } | Response> {
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id <= 0) return said(c, 400, 'project_required');
  const p = await c.env.DB.prepare('SELECT id, founder_id, company_id FROM projects WHERE id = ? AND deleted_at IS NULL')
    .bind(id).first<{ id: number; founder_id: number | null; company_id: number | null }>();
  if (!p || !(await canAccessProject(c.env, user, p, { write: false }))) return said(c, 404, 'venture_not_found');
  const company = p.company_id == null ? null
    : await c.env.DB.prepare('SELECT id, uid, company_name, archived_at FROM company_profiles WHERE id = ?').bind(p.company_id).first<Company>();
  if (company && !(await viewerIsMember(c.env, company.id, user))) return said(c, 403, 'not_a_member');
  return { company };
}

const answer = async (c: C, user: User, company: Company | null) => {
  const read_at = new Date().toISOString();
  if (!company) return c.json({ company: null, read_at, tracked: null, covered: 0, gaps: [], coverage_saved_at: null, can_defer: false, defer_blocked: REFUSALS.no_company });
  const [gaps, denial] = await Promise.all([
    readTalentGaps(c.env, company.id), isSupportSession(c).then((support) => companyWriteDenial(c.env, company, user, support)),
  ]);
  const blocked = isArchived(company) ? ARCHIVED_MESSAGE : denial?.message ?? null;
  return c.json({ company: { uid: company.uid, name: company.company_name }, read_at, ...gaps, can_defer: !blocked, defer_blocked: blocked });
};
const unreadable = (c: C, raw: unknown) => {
  if ((raw as Error)?.message === 'Unauthorized') throw raw;
  return refuse(c, 503, { code: 'coverage_unreadable', message: 'Coverage could not be read. Try again.', raw });
};

talentGaps.get('/', async (c) => {
  try {
    const user = await requireAuth(c);
    const s = await scope(c, user, c.req.query('project'));
    return s instanceof Response ? s : await answer(c, user, s.company);
  } catch (e) { return unreadable(c, e); }
});

talentGaps.post('/defer', async (c) => {
  try {
    const user = await requireAuth(c);
    const body = await readJsonObject<Record<string, unknown>>(c);
    if (body instanceof Response) return body;
    const s = await scope(c, user, body.project);
    if (s instanceof Response) return s;
    if (!s.company) return said(c, 409, 'no_company');
    const denial = await companyWriteDenial(c.env, s.company, user, await isSupportSession(c));
    if (denial) return refuse(c, 403, { code: denial.code, message: denial.message });
    if (isArchived(s.company)) return archivedRefusal(c);
    const r = await deferGap(c.env, s.company.id, Number(user.id), body);
    return r.ok ? await answer(c, user, s.company) : said(c, r.status, r.error);
  } catch (e) { return unreadable(c, e); }
});

export default talentGaps;
export const mount: RouteMount = { path: '/api/grow/talent-gaps', router: talentGaps };
