/**
 * D7721 (#7721): the market sizing module's two kinds, each under its own source rule, checked on every read.
 *
 * - `sizing_version`: a saved sizing version (#7704). The gate is `canEditProjectData` from `routes/projects.ts`, the
 *   rule every `/api/market-sizing/projects/:projectId/versions*` read applies (editors only: an admin, the owning
 *   founder, an accepted owner or co-founder member; never an advisor or an investor). The pin is the version number;
 *   the venture's highest version number is the current one.
 * - `market_figure`: one `market_figures` row (D6011). The gate is `canAccessProject` (read) on a venture that is not
 *   deleted. The pin is the row; it is replaced when a later row exists or no longer agrees with the venture's own
 *   value, as `currentMarketFigure` decides (current version null: no row describes the value the venture holds).
 *
 * The venture is the one stored on the reference, read from the record when it was added, never from a request. A
 * page's ventures and the caller's memberships are each read once (`readMembershipFacts`, the owner's answer A), so a
 * page costs four statements per kind whatever its length. No figure is stored on the reference.
 */
import type { Env, User } from '../../types';
import type { StudyRefKind, StudyRefResolution } from './types';
import { canEditProjectData } from '../../routes/projects';
import { canAccessProject, readMembershipFacts, type MembershipFacts } from '../projectAccess';
import { MARKET_FIGURES, currentMarketFigure, type MarketFigureKey, type MarketFigureRow } from '../marketFigures';

type Venture = { id: number; founder_id: number | null; deleted_at: string | null; tam: unknown; sam: unknown; som: unknown };
const UID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const ID_RE = /^[1-9]\d{0,15}$/;
const json = (v: unknown[]) => JSON.stringify([...new Set(v)]);

async function venturesOf(env: Env, viewer: User, ids: (number | null)[]): Promise<{ ventures: Map<number, Venture>; facts: MembershipFacts }> {
  const want = ids.filter((id): id is number => Number.isSafeInteger(id) && Number(id) > 0);
  if (!want.length) return { ventures: new Map(), facts: { userId: Number(viewer.id), roles: new Map() } };
  const rows = (await env.DB.prepare(
    'SELECT id, founder_id, deleted_at, tam, sam, som FROM projects WHERE id IN (SELECT value FROM json_each(?))',
  ).bind(json(want)).all<Venture>()).results ?? [];
  const facts = await readMembershipFacts(env, Number(viewer.id), rows.map((r) => Number(r.id)));
  return { ventures: new Map(rows.map((r) => [Number(r.id), r])), facts };
}

type VersionRow = {
  uid: string; project_id: number; version_number: number; formula_version: number; scenario: string; tam: number; sam: number;
  som: number; som_limit: string; currency: string; reference_year: number | null; horizon_months: number; created_at: string;
};

const sizingVersion: StudyRefKind = {
  kind: 'sizing_version',
  topics: ['size'],
  available: true,
  summary_fields: [],
  async locate(env, viewer, sourceKey) {
    if (!UID_RE.test(sourceKey)) return null;
    const v = await env.DB.prepare(
      `SELECT v.uid, v.version_number, p.id AS project_id, p.founder_id FROM market_sizing_versions v JOIN projects p ON p.id = v.project_id WHERE v.uid = ?`,
    ).bind(sourceKey).first<{ uid: string; version_number: number; project_id: number; founder_id: number | null }>();
    if (!v || !(await canEditProjectData(env, { id: Number(v.project_id), founder_id: v.founder_id }, viewer))) return null;
    return { source_key: v.uid, venture_project_id: Number(v.project_id), pinned_version: String(v.version_number), label: `Sizing version ${v.version_number}` };
  },
  async resolve(env, viewer, refs) {
    const { ventures, facts } = await venturesOf(env, viewer, refs.map((r) => r.venture_project_id));
    const versions = (await env.DB.prepare(
      `SELECT uid, project_id, version_number, formula_version, scenario, tam, sam, som, som_limit, currency, reference_year, horizon_months, created_at
         FROM market_sizing_versions WHERE uid IN (SELECT value FROM json_each(?))`,
    ).bind(json(refs.map((r) => r.source_key))).all<VersionRow>()).results ?? [];
    const byUid = new Map(versions.map((v) => [v.uid, v]));
    const latest = new Map<number, number>();
    if (ventures.size) {
      const rows = (await env.DB.prepare(
        `SELECT project_id, MAX(version_number) AS n FROM market_sizing_versions WHERE project_id IN (SELECT value FROM json_each(?)) GROUP BY project_id`,
      ).bind(json([...ventures.keys()])).all<{ project_id: number; n: number }>()).results ?? [];
      for (const r of rows) latest.set(Number(r.project_id), Number(r.n));
    }
    const out = new Map<number, StudyRefResolution>();
    for (const r of refs) {
      const venture = r.venture_project_id == null ? undefined : ventures.get(r.venture_project_id);
      if (!venture) { out.set(r.id, { state: 'gone' }); continue; }
      if (!(await canEditProjectData(env, venture, viewer, facts))) { out.set(r.id, { state: 'refused' }); continue; }
      const v = byUid.get(r.source_key);
      if (!v || Number(v.project_id) !== Number(venture.id)) { out.set(r.id, { state: 'gone' }); continue; }
      const { uid: _uid, project_id: _pid, ...pinned } = v;
      const top = latest.get(Number(venture.id));
      out.set(r.id, { state: 'ok', label: `Sizing version ${v.version_number}`, pinned, pinned_version: r.pinned_version,
        current_version: top == null ? null : String(top) });
    }
    return out;
  },
};

type FigureRow = Pick<MarketFigureRow, 'id' | 'project_id' | 'figure' | 'value' | 'currency' | 'method' | 'source_title' | 'source_url' | 'set_at'>
  & { sizing_version_id: number | null };
const figureLabel = (f: string) => `${String(f).toUpperCase()} figure`;

const marketFigure: StudyRefKind = {
  kind: 'market_figure',
  topics: ['size'],
  available: true,
  summary_fields: [],
  async locate(env, viewer, sourceKey) {
    if (!ID_RE.test(sourceKey)) return null;
    const m = await env.DB.prepare(
      `SELECT m.id, m.figure, p.id AS project_id, p.founder_id, p.deleted_at FROM market_figures m JOIN projects p ON p.id = m.project_id WHERE m.id = ?`,
    ).bind(Number(sourceKey)).first<{ id: number; figure: string; project_id: number; founder_id: number | null; deleted_at: string | null }>();
    if (!m || m.deleted_at != null) return null;
    if (!(await canAccessProject(env, viewer, { id: Number(m.project_id), founder_id: m.founder_id }))) return null;
    return { source_key: String(m.id), venture_project_id: Number(m.project_id), pinned_version: String(m.id), label: figureLabel(m.figure) };
  },
  async resolve(env, viewer, refs) {
    const { ventures, facts } = await venturesOf(env, viewer, refs.map((r) => r.venture_project_id));
    const rows = (await env.DB.prepare(`SELECT id, project_id, figure, value, currency, method, source_title, source_url, set_at, sizing_version_id FROM market_figures WHERE id IN (SELECT value FROM json_each(?))`)
      .bind(json(refs.map((r) => Number(r.pinned_version)))).all<FigureRow>()).results ?? [];
    const byId = new Map(rows.map((m) => [Number(m.id), m]));
    // The latest row per venture and figure, the read `latestMarketFigures` makes, for every venture on the page at once.
    const latest = new Map<string, MarketFigureRow>();
    if (ventures.size) {
      const heads = (await env.DB.prepare(
        `SELECT m.* FROM market_figures m WHERE m.project_id IN (SELECT value FROM json_each(?))
           AND m.id = (SELECT MAX(x.id) FROM market_figures x WHERE x.project_id = m.project_id AND x.figure = m.figure)`,
      ).bind(json([...ventures.keys()])).all<MarketFigureRow>()).results ?? [];
      for (const h of heads) latest.set(`${h.project_id}:${h.figure}`, h);
    }
    const out = new Map<number, StudyRefResolution>();
    for (const r of refs) {
      const venture = r.venture_project_id == null ? undefined : ventures.get(r.venture_project_id);
      if (!venture) { out.set(r.id, { state: 'gone' }); continue; }
      const readable = await canAccessProject(env, viewer, venture, { membership: facts });
      if (!readable) { out.set(r.id, { state: 'refused' }); continue; }
      const m = byId.get(Number(r.pinned_version));
      if (venture.deleted_at != null || !m || Number(m.project_id) !== Number(venture.id)) { out.set(r.id, { state: 'gone' }); continue; }
      const figure = m.figure as MarketFigureKey;
      const cur = (MARKET_FIGURES as readonly string[]).includes(figure)
        ? currentMarketFigure(venture[figure], latest.get(`${venture.id}:${figure}`) ?? null) : null;
      const { id: _id, project_id: _pid, ...pinned } = m;
      out.set(r.id, { state: 'ok', label: figureLabel(figure), pinned: { ...pinned, value: m.value == null ? null : Number(m.value) },
        pinned_version: r.pinned_version, current_version: cur ? String(cur.id) : null });
    }
    return out;
  },
};

export const kinds: StudyRefKind[] = [sizingVersion, marketFigure];
