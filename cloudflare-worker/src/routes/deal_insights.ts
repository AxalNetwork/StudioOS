/** D1151: deal-scoped, NDA-gated published team and shared venture records. */
import { Hono, type Context } from 'hono';
import type { Env, User } from '../types';
import { getCurrentUser } from '../auth';
import { userMayReadDeal } from './deals';
import { hasActiveDealNda, isDealStaff, ndaExempt } from '../services/dealAccess';
import { dealHiddenFrom } from '../services/dealPreparation';
import { dealTeamEvidence } from '../services/raiseEvidence';
import { effectiveFlags } from './public';
import { effectiveVisibility } from '../services/userSettings';
import { ARCHETYPES } from '../services/archetypeScoring';
import { RADAR_AXES } from '../services/skillsTaxonomySchema';
import { updateFigures } from './portfolio_updates';
import { MARKET_FIGURES, currentMarketFigures } from '../services/marketFigures';

const r = new Hono<{ Bindings: Env }>();
const notRecorded = (reason: string) => ({ state: 'not_recorded', reason });
// Section failures never turn into empty data or include a database error.
async function block(read: () => Promise<unknown>) {
  try { return { state: 'recorded', data: await read() }; }
  catch { return { state: 'unreadable', reason: 'Unreadable. Try again.' }; }
}
function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}
function priorRoles(raw: string | null) {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    return parsed.slice(0, 30).filter(x => x && typeof x === 'object').map(x => ({
      title: text(x.title), company: text(x.company ?? x.org), start: text(x.start), end: text(x.end),
    }));
  } catch { return null; }
}

async function team(env: Env, project: any, user: User) {
  let unreadableProfiles = false;
  const people = await block(async () => {
    const { results } = await env.DB.prepare(`SELECT u.id, u.uid, u.name, u.role, u.privacy_prefs,
      s.visibility, s.visibility_chosen_at, e.experience,
      CASE WHEN u.founder_id = ? THEN 'founder' ELSE m.role END AS team_role,
      CASE WHEN pub.published = 1 THEN snap.displayed_slug END AS archetype_slug
      FROM users u
      LEFT JOIN project_members m ON m.user_id = u.id AND m.project_id = ? AND m.status = 'accepted' AND m.removed_at IS NULL AND m.role <> 'advisor'
      LEFT JOIN user_settings s ON s.user_id = u.id
      LEFT JOIN user_profile_ext e ON e.user_id = u.id
      LEFT JOIN profile_archetype_publish pub ON pub.user_id = u.id
      LEFT JOIN profile_snapshots snap ON snap.id = (SELECT MAX(ps.id) FROM profile_snapshots ps WHERE ps.user_id = u.id AND ps.persona = u.role)
      WHERE COALESCE(u.is_active, 1) = 1 AND (u.founder_id = ? OR m.id IS NOT NULL)
      ORDER BY u.id LIMIT 201`).bind(project.founder_id, project.id, project.founder_id).all<any>();
    if (results.length > 200) throw new Error('Team limit');
    return results.flatMap(p => {
      if (effectiveVisibility(p.visibility, p.visibility_chosen_at) === 'private') return [];
      // Corrupt preferences withhold only this person, never default them public.
      try { if (p.privacy_prefs) JSON.parse(p.privacy_prefs); }
      catch { unreadableProfiles = true; return []; }
      const flags = effectiveFlags(p.privacy_prefs, p.role);
      if (!flags.name) return [];
      const archetype = Object.values(ARCHETYPES).flat().find(a => a.slug === p.archetype_slug);
      const roles = flags.background ? priorRoles(p.experience) : [];
      return [{ user_id: p.id, coverage_shared: !!flags.background, uid: p.uid, name: p.name, role: p.team_role,
        prior_roles: roles, ...(roles == null ? { prior_roles_state: 'unreadable', prior_roles_reason: 'Unreadable. Try again.' } : {}),
        archetype: archetype ? { slug: archetype.slug, label: archetype.label } : null }];
    });
  });
  const rows = people.state === 'recorded' ? people.data as any[] : null;
  const coverage = rows == null ? { state: 'unreadable', reason: 'Team publication is unreadable. Try again.' } : await block(async () => {
    // Blend as the radar does, but disclose only coarse bands of the TEAM MEAN.
    // An exact maximum is an individual's score even with multiple contributors.
    // A public name alone is insufficient: honor background publication as well.
    const ids = JSON.stringify(rows.filter(p => p.coverage_shared).map(p => p.user_id));
    const { results } = await env.DB.prepare(`WITH self AS (
      SELECT user_id, skill_id, self_level FROM user_skills WHERE user_id IN (SELECT value FROM json_each(?))
    ), peers AS (
      SELECT endorsee_id AS user_id, skill_id, AVG(level) AS level FROM skill_endorsements
      WHERE endorsee_id IN (SELECT value FROM json_each(?)) GROUP BY endorsee_id, skill_id
    ), pairs AS (SELECT user_id, skill_id FROM self UNION SELECT user_id, skill_id FROM peers),
    member_axes AS (
      SELECT p.user_id, s.category_slug, AVG(CASE WHEN peers.level IS NULL THEN self.self_level
        ELSE ROUND(0.4 * COALESCE(self.self_level, 0) + 0.6 * peers.level, 2) END) AS score
      FROM pairs p JOIN skills s ON s.id = p.skill_id AND s.is_active = 1
      LEFT JOIN self ON self.user_id = p.user_id AND self.skill_id = p.skill_id
      LEFT JOIN peers ON peers.user_id = p.user_id AND peers.skill_id = p.skill_id
      GROUP BY p.user_id, s.category_slug
    ) SELECT category_slug, COUNT(*) AS contributors, AVG(score) AS coverage FROM member_axes GROUP BY category_slug`)
      .bind(ids, ids).all<any>();
    return RADAR_AXES.map(axis => {
      const row = results.find(x => x.category_slug === axis.slug && x.contributors >= 2);
      return { slug: axis.slug, label: axis.label,
        coverage_band: row ? (row.coverage >= 3 ? 'covered' : row.coverage >= 1.5 ? 'partial' : 'gap') : null,
        reason: row ? null : 'Not recorded for at least two published team members' };
    });
  });
  // Internal IDs are used only for aggregate scoping, never in a person's public projection.
  const published = rows?.map(({ user_id: _id, coverage_shared: _shared, ...person }) => person);
  const advisors = await block(async () => {
    const result = await env.DB.prepare(`SELECT COUNT(*) AS count FROM project_members m
      JOIN users u ON u.id = m.user_id AND COALESCE(u.is_active, 1) = 1
      WHERE m.project_id = ? AND m.role = 'advisor' AND m.status = 'accepted' AND m.removed_at IS NULL`)
      .bind(project.id).first<{ count: number }>();
    if (!result) throw new Error('Advisor count unavailable');
    return { count: result.count, roles: result.count ? [{ role: 'Advisor', count: result.count }] : [], source: 'Accepted project memberships' };
  });
  const founderMarketFit = await block(() => dealTeamEvidence(env, project.id, user.id,
    isDealStaff(user) || ndaExempt(user, project.founder_id)));
  return { people: published ? { state: 'recorded', data: published,
      ...(unreadableProfiles ? { publication_state: 'unreadable', publication_reason: 'Some profile publication preferences are unreadable. Try again.' } : {}) } : people, coverage,
    advisors, founder_market_fit: founderMarketFit.state === 'recorded' ? founderMarketFit.data : founderMarketFit,
    values_band: { value: null, ...notRecorded('Every founder must have recorded consent to share a team values band. Consent is not recorded here yet.') } };
}

/**
 * D6171 (#6171): TAM, SAM and SOM with their source and date, from each
 * figure's current `market_figures` row (D6011). The source is the title of
 * the venture's own market source the founder named, which `sources` below
 * already lists, or fixed words: never a note, an input or a prompt.
 */
async function sizing(env: Env, project: any) {
  const { values, current } = await currentMarketFigures(env, project.id);
  const setters = [...new Set(MARKET_FIGURES.map(k => current[k]?.set_by).filter((x): x is number => x != null))];
  const { results: team } = setters.length ? await env.DB.prepare(`SELECT u.id FROM users u
    WHERE u.id IN (SELECT value FROM json_each(?)) AND (u.founder_id = ? OR EXISTS (SELECT 1 FROM project_members m
      WHERE m.user_id = u.id AND m.project_id = ? AND m.status = 'accepted' AND m.removed_at IS NULL))`)
    .bind(JSON.stringify(setters), project.founder_id, project.id).all<{ id: number }>() : { results: [] as { id: number }[] };
  const onTeam = new Set(team.map(t => Number(t.id)));
  return Object.fromEntries(MARKET_FIGURES.map(key => {
    const value = values[key];
    const row = current[key];
    if (value == null) return [key, { value: null, source: null, as_of: null, reason: 'Not recorded' }];
    if (!row) return [key, { value, source: null, as_of: null, reason: 'No source recorded for this figure' }];
    const as_of = String(row.set_at).slice(0, 10);
    if (row.source_title) return [key, { value, source: row.source_title, as_of, reason: null }];
    const byTeam = row.set_by != null && onTeam.has(Number(row.set_by));
    if (byTeam && row.method === 'typed') return [key, { value, source: 'typed', as_of, reason: null }];
    const reason = !byTeam
      ? (row.set_by == null ? 'No source named, and who entered it is not recorded' : 'Entered on the founder’s behalf; no source named')
      : `The founder’s own ${row.method === 'bottom_up' ? 'bottom-up' : 'top-down'} sizing; no source named`;
    return [key, { value, source: null, as_of, reason }];
  }));
}

async function market(env: Env, project: any) {
  return {
    sizing: await block(() => sizing(env, project)),
    sources: await block(async () => (await env.DB.prepare('SELECT title, url, kind FROM market_sources WHERE project_id = ? ORDER BY id').bind(project.id).all()).results),
    who_pays: await block(async () => (await env.DB.prepare(`SELECT name, description, source FROM customer_segments
      WHERE project_id = ? AND archived_at IS NULL ORDER BY id`).bind(project.id).all()).results),
    company_markets: await block(async () => (await env.DB.prepare(`SELECT name, state, decision, decided_on,
      demand_score, demand_source, regulation_score, regulation_source, partners_score, partners_source, cost_score, cost_source
      FROM markets WHERE project_id = ? ORDER BY id`).bind(project.id).all()).results),
    competitors: await block(async () => (await env.DB.prepare(`SELECT t.name_norm AS name, t.why_it_matters,
      t.price_position, t.depth_position FROM competitor_tracking t WHERE t.project_id = ? AND t.stopped_at IS NULL ORDER BY t.id`)
      .bind(project.id).all()).results),
    geography: notRecorded('Company markets are recorded; customer geographic distribution and geographic risk are not recorded here'),
    evidence: notRecorded('Shared evidence is not available in this view yet'),
  };
}

async function traction(env: Env, project: any, user: { id: number; role: string }) {
  const history = await block(async () => {
    // NDA is necessary, not a sharing grant. Drafts, private snapshots, legacy KPIs
    // and grants to a different investor are deliberately excluded for every role.
    const { results } = await env.DB.prepare(`SELECT id, period, metrics_json FROM portfolio_updates
      WHERE project_id = ? AND status = 'submitted' AND (
        EXISTS (SELECT 1 FROM update_recipients ur WHERE ur.update_id = portfolio_updates.id AND ur.user_id = ? AND ur.audience = 'investor')
        OR (? = 1 AND (CASE WHEN json_valid(audience_json) THEN json_type(audience_json, '$.investors') END) = 'true'))
      ORDER BY submitted_at DESC, id DESC`).bind(project.id, user.id, ['investor', 'admin', 'founder'].includes(user.role) ? 1 : 0).all<any>();
    const months = new Map<string, unknown[]>();
    for (const update of results) {
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(update.period) || months.has(update.period)) continue;
      // First/newest submitted revision is authoritative, including an empty revision.
      const figures = updateFigures(update).figures.filter(f => f.value != null && f.source);
      months.set(update.period, figures);
    }
    const now = new Date();
    return Array.from({ length: 12 }, (_, i) => {
      const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11 + i, 1)).toISOString().slice(0, 7);
      const figures = months.get(month) ?? [];
      return { month, state: figures.length ? 'reported' : 'not_reported', figures,
        reason: figures.length ? null : 'Not reported' };
    });
  });
  const sharedMetric = (key: string, reason: string) => {
    if (history.state !== 'recorded') return { value: null, state: history.state, reason: 'Shared figures are unreadable. Try again.' };
    const months = history.data as Array<{ figures: Array<{ key: string; value: number | null; source: string | null; as_of: string | null }> }>;
    for (const month of [...months].reverse()) {
      const figure = month.figures.find((f) => f.key === key && f.value != null && f.source);
      if (figure) return { ...figure, state: 'recorded' };
    }
    return { value: null, ...notRecorded(reason) };
  };
  const netRetention = sharedMetric('net_retention', 'No founder-shared NRR recorded');
  return { history, arr: sharedMetric('arr', 'No founder-shared ARR recorded; MRR is not annualised'),
    net_retention: netRetention,
    // Retain the old read-only placeholder name for older clients; no metric is stored as nrr.
    nrr: netRetention, evidence: notRecorded('Shared evidence is not available in this view yet') };
}

function handler(section: 'team' | 'market' | 'traction') {
  return async (c: Context<{ Bindings: Env }>) => {
    c.header('Cache-Control', 'private, no-store');
    const user = await getCurrentUser(c);
    if (!user) return c.json({ error: 'unauthorized' }, 401);
    const raw = c.req.param('id') ?? '';
    if (!/^[1-9][0-9]{0,14}$/.test(raw)) return c.json({ error: 'invalid_deal' }, 400);
    try {
      const id = Number(raw);
      // D5454: this router is mounted ahead of `deals`, whose guard therefore never runs for it.
      if (await dealHiddenFrom(c.env, id, 'transactional')) return c.json({ error: 'deal_not_found' }, 404);
      if (!await userMayReadDeal(c.env, user, id)) return c.json({ error: 'deal_not_found' }, 404);
      const project = await c.env.DB.prepare(`SELECT p.id, p.founder_id, p.name, p.sector, p.stage, p.tagline AS headline
        FROM deals d JOIN projects p ON p.id = d.project_id WHERE d.id = ? AND p.deleted_at IS NULL`).bind(id).first<any>();
      if (!project) return c.json({ error: 'deal_not_found' }, 404);
      // Canonical deal access is necessary, but external partners also need an NDA for these sections.
      // D4631: the exemption is the admin, or the caller's relationship to THIS deal (its own venture's founder),
      // never a primary role: a founder reading another venture's deal through an investor licence needs the NDA.
      if (!ndaExempt(user, project.founder_id) && !(await hasActiveDealNda(c.env, Number(user.id), project.founder_id))) {
        return c.json({ masked: true, reason: 'no_pairwise_nda',
          project: { name: project.name, sector: project.sector, stage: project.stage, headline: project.headline } });
      }
      const data = section === 'team' ? await team(c.env, project, user) : section === 'market' ? await market(c.env, project) : await traction(c.env, project, user);
      return c.json({ masked: false, ...data });
    } catch { return c.json({ error: 'unreadable', reason: 'Unreadable. Try again.' }, 503); }
  };
}
r.get('/:id/team', handler('team'));
r.get('/:id/market', handler('market'));
r.get('/:id/traction', handler('traction'));
export default r;
