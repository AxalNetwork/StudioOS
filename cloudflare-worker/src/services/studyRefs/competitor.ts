/**
 * D7724 (#7724): the competitor module's three study-reference kinds, each under its own store's rule, checked on
 * every read.
 *
 * - `competitor_analysis`: a saved competitor analysis (#7176), pinned to its saved output version. Only the member
 *   who ran it reads it (`competitor_analyses.user_id`, the rule every `/api/competitors/:id` read applies). The pinned
 *   version is read from the current output when it is still current, else from the kept copy in
 *   `competitor_analysis_versions`; a version with no kept copy reads `unreadable` (`version_not_kept`).
 * - `price_observation`: one `competitor_price_observations` row (#7723). A row is immutable, so its uid is the pin.
 *   A correction is the newer state (`current_version` is the head of its correction chain); a withdrawal clears the
 *   amount and the link on the row itself and leaves no current version. Read under #7723's rule: a venture's price by
 *   whoever passes `canReadBoard` on a venture that is not deleted, an unattached price by the person who entered it.
 * - `study_alternative`: one of a study's alternatives (`research_study_alternatives`, this issue), pinned to its
 *   revision. Read by the research project's owner only. A removed alternative still resolves, marked removed; a
 *   revision an edit has replaced reads `unreadable` (`revision_superseded`) with the current revision, because only
 *   the current revision is kept.
 *
 * No person's name or id is returned in a pinned value. Each `resolve` reads a bounded number of statements per page.
 */
import type { User } from '../../types';
import type { StudyRefKind, StudyRefResolution } from './types';
import { canReadBoard, type ProjectRef } from '../../routes/_founder_validate_helpers';

const ANALYSIS_ID = /^[A-Za-z0-9_-]{1,64}$/;
const PRICE_UID = /^[0-9a-f]{32}$/;
const ALT_UID = /^[A-Za-z0-9_-]{8,64}$/;
const json = (v: unknown[]) => JSON.stringify([...new Set(v)]);
const sameUser = (a: unknown, b: unknown) => a != null && b != null && Number(a) === Number(b);

// ---------------------------------------------------------------------------
// competitor_analysis
// ---------------------------------------------------------------------------

type AnalysisRow = { id: string; user_id: number; title: string | null; mode: string; status: string; version: number | null; saved_at: string | null };
const CANDIDATE_MAX = 50;
const analysisLabel = (title: unknown) => (typeof title === 'string' && title.trim() ? title.trim().slice(0, 200) : 'Competitor analysis');
const candidateOf = (c: Record<string, unknown>) => ({
  name: typeof c.name === 'string' ? c.name : null, domain: typeof c.domain === 'string' ? c.domain : null,
  category: typeof c.category === 'string' ? c.category : null,
});
function parseObject(v: unknown): Record<string, unknown> | null {
  try { const o = JSON.parse(String(v)); return o && typeof o === 'object' && !Array.isArray(o) ? o : null; } catch { return null; }
}

const competitorAnalysis: StudyRefKind = {
  kind: 'competitor_analysis',
  topics: ['competition', 'pricing'],
  available: true,
  summary_fields: [],
  async locate(env, viewer, sourceKey) {
    if (!ANALYSIS_ID.test(sourceKey)) return null;
    const a = await env.DB.prepare(`SELECT a.id, a.title, COALESCE(o.version, 1) AS version FROM competitor_analyses a
      LEFT JOIN competitor_analysis_outputs o ON o.analysis_id = a.id WHERE a.id = ? AND a.user_id = ?`)
      .bind(sourceKey, viewer.id).first<{ id: string; title: string | null; version: number }>();
    if (!a) return null;
    return { source_key: a.id, venture_project_id: null, pinned_version: String(a.version), label: analysisLabel(a.title) };
  },
  async resolve(env, viewer, refs) {
    const rows = (await env.DB.prepare(`SELECT a.id, a.user_id, a.title, a.mode, a.status, COALESCE(o.version, 1) AS version,
        COALESCE(o.updated_at, a.updated_at) AS saved_at
      FROM competitor_analyses a LEFT JOIN competitor_analysis_outputs o ON o.analysis_id = a.id
      WHERE a.id IN (SELECT value FROM json_each(?))`).bind(json(refs.map((r) => r.source_key))).all<AnalysisRow>()).results ?? [];
    const byId = new Map(rows.map((r) => [r.id, r]));
    const own = rows.filter((r) => sameUser(r.user_id, viewer.id));
    const ownIds = new Set(own.map((r) => r.id));
    // Which refs read the current output and which a kept copy.
    const current: string[] = [];
    const kept: { id: string; version: number }[] = [];
    for (const r of refs) {
      const a = byId.get(r.source_key);
      if (!a || !ownIds.has(a.id)) continue;
      if (String(a.version) === r.pinned_version) current.push(a.id); else kept.push({ id: a.id, version: Number(r.pinned_version) });
    }
    const candidates = new Map<string, Record<string, unknown>[]>();
    if (current.length) {
      const cs = (await env.DB.prepare(`SELECT analysis_id, name, domain, category FROM competitor_candidates
        WHERE analysis_id IN (SELECT value FROM json_each(?)) ORDER BY analysis_id, position, id`)
        .bind(json(current)).all<Record<string, unknown>>()).results ?? [];
      for (const c of cs) candidates.set(String(c.analysis_id), [...(candidates.get(String(c.analysis_id)) ?? []), c]);
    }
    const snapshots = new Map<string, { snapshot_json: string; saved_at: string }>();
    if (kept.length) {
      const ss = (await env.DB.prepare(`SELECT v.analysis_id, v.version, v.snapshot_json, v.saved_at FROM competitor_analysis_versions v
        JOIN json_each(?) k ON json_extract(k.value, '$.id') = v.analysis_id AND json_extract(k.value, '$.version') = v.version`)
        .bind(JSON.stringify(kept)).all<{ analysis_id: string; version: number; snapshot_json: string; saved_at: string }>()).results ?? [];
      for (const s of ss) snapshots.set(`${s.analysis_id}:${s.version}`, s);
    }
    const out = new Map<number, StudyRefResolution>();
    for (const r of refs) {
      const a = byId.get(r.source_key);
      // A deleted analysis: gone to the member who added the reference (who ran it), refused to anyone else.
      if (!a) { out.set(r.id, sameUser(viewer.id, r.owner_user_id) ? { state: 'gone' } : { state: 'refused' }); continue; }
      if (!sameUser(a.user_id, viewer.id)) { out.set(r.id, { state: 'refused' }); continue; }
      const currentVersion = String(a.version);
      if (currentVersion === r.pinned_version) {
        const cs = candidates.get(a.id) ?? [];
        out.set(r.id, { state: 'ok', label: analysisLabel(a.title), pinned_version: r.pinned_version, current_version: currentVersion,
          pinned: { analysis_id: a.id, title: a.title, mode: a.mode, status: a.status, version: Number(a.version), saved_at: a.saved_at,
            candidate_count: cs.length, candidates: cs.slice(0, CANDIDATE_MAX).map(candidateOf) } });
        continue;
      }
      const snap = snapshots.get(`${a.id}:${Number(r.pinned_version)}`);
      const rec = snap ? parseObject(snap.snapshot_json) : null;
      if (!rec) { out.set(r.id, { state: 'unreadable', reason: 'version_not_kept', current_version: currentVersion }); continue; }
      const cs = Array.isArray(rec.candidates) ? rec.candidates.filter((c): c is Record<string, unknown> => !!c && typeof c === 'object') : [];
      out.set(r.id, { state: 'ok', label: analysisLabel(rec.title ?? a.title), pinned_version: r.pinned_version, current_version: currentVersion,
        pinned: { analysis_id: a.id, title: typeof rec.title === 'string' ? rec.title : null, mode: typeof rec.mode === 'string' ? rec.mode : null,
          status: typeof rec.status === 'string' ? rec.status : null, version: Number(r.pinned_version), saved_at: snap!.saved_at,
          candidate_count: cs.length, candidates: cs.slice(0, CANDIDATE_MAX).map(candidateOf) } });
    }
    return out;
  },
};

// ---------------------------------------------------------------------------
// price_observation
// ---------------------------------------------------------------------------

/** The terms two prices must share, all of them, to sit on one line. Region and capture date are shown, not matched. */
export const PRICE_LINE_TERMS = ['charge_type', 'pricing_unit', 'unit_quantity', 'unit_label', 'billing_period', 'contract_term', 'currency'] as const;

type PriceRow = Record<string, unknown> & {
  uid: string; project_id: number | null; entered_by: number | null; withdrawn_at: string | null; corrects_uid: string | null;
};
type Venture = ProjectRef & { deleted_at: string | null };

/** A price as a pin returns it: the stated terms, the capture date, the source. No person's id, no interview id. */
export function pinnedPrice(r: PriceRow) {
  const withdrawn = r.withdrawn_at != null;
  return {
    uid: r.uid, competitor_name: r.competitor_name, competitor_domain: r.competitor_domain ?? null, product: r.product, plan: r.plan,
    charge_type: r.charge_type, amount: withdrawn ? null : (r.amount ?? null), currency: r.currency, pricing_unit: r.pricing_unit,
    unit_quantity: r.unit_quantity ?? null, unit_label: r.unit_label ?? null, billing_period: r.billing_period,
    contract_term: r.contract_term, region: r.region, captured_on: r.captured_on, source_kind: r.source_kind,
    source_url: withdrawn ? null : (r.source_url ?? null), corrects: r.corrects_uid ?? null, withdrawn,
    withdrawn_reason: withdrawn ? (r.withdrawn_reason ?? null) : null,
  };
}

const priceLabel = (r: Record<string, unknown>) => `${String(r.competitor_name)} — ${String(r.product)} ${String(r.plan)}`.slice(0, 200);

/** #7723's read rule for one row: a venture's row through `canReadBoard`, an unattached row by its author. */
function mayReadPrice(row: { project_id: number | null; entered_by: number | null }, venture: Venture | undefined, viewer: User): boolean {
  if (row.project_id == null) return sameUser(row.entered_by, viewer.id);
  return !!venture && canReadBoard(venture, viewer);
}

const priceObservation: StudyRefKind = {
  kind: 'price_observation',
  topics: ['pricing', 'competition'],
  available: true,
  summary_fields: [],
  async locate(env, viewer, sourceKey) {
    if (!PRICE_UID.test(sourceKey)) return null;
    const row = await env.DB.prepare(`SELECT o.uid, o.project_id, o.entered_by, o.competitor_name, o.product, o.plan, p.founder_id, p.deleted_at
      FROM competitor_price_observations o LEFT JOIN projects p ON p.id = o.project_id WHERE o.uid = ?`).bind(sourceKey)
      .first<PriceRow & { founder_id: number | null; deleted_at: string | null }>();
    if (!row || (row.project_id != null && row.deleted_at != null)) return null;
    const venture = row.project_id == null ? undefined : { id: Number(row.project_id), founder_id: row.founder_id, deleted_at: row.deleted_at };
    if (!mayReadPrice(row, venture, viewer)) return null;
    return { source_key: row.uid, venture_project_id: row.project_id == null ? null : Number(row.project_id), pinned_version: row.uid, label: priceLabel(row) };
  },
  async resolve(env, viewer, refs) {
    const rows = (await env.DB.prepare(`SELECT uid, project_id, entered_by, competitor_name, competitor_domain, product, plan, charge_type,
        amount, currency, pricing_unit, unit_quantity, unit_label, billing_period, contract_term, region, captured_on, source_kind,
        source_url, corrects_uid, withdrawn_at, withdrawn_reason
      FROM competitor_price_observations WHERE uid IN (SELECT value FROM json_each(?))`)
      .bind(json(refs.map((r) => r.pinned_version))).all<PriceRow>()).results ?? [];
    const byUid = new Map(rows.map((r) => [r.uid, r]));
    const ventureIds = refs.map((r) => r.venture_project_id).filter((id): id is number => id != null);
    const ventures = new Map<number, Venture>();
    if (ventureIds.length) {
      const vs = (await env.DB.prepare('SELECT id, founder_id, deleted_at FROM projects WHERE id IN (SELECT value FROM json_each(?))')
        .bind(json(ventureIds)).all<Venture>()).results ?? [];
      for (const v of vs) ventures.set(Number(v.id), v);
    }
    // The correction chain from each pinned row, in one statement: the deepest row in the same scope is the newest state.
    const heads = new Map<string, PriceRow>();
    if (rows.length) {
      const chain = (await env.DB.prepare(`WITH RECURSIVE chain(start, uid, depth) AS (
          SELECT value, value, 0 FROM json_each(?)
          UNION ALL SELECT chain.start, o.uid, chain.depth + 1 FROM competitor_price_observations o JOIN chain ON o.corrects_uid = chain.uid
            WHERE chain.depth < 50)
        SELECT chain.start, chain.depth, o.uid, o.project_id, o.entered_by, o.withdrawn_at, o.corrects_uid
          FROM chain JOIN competitor_price_observations o ON o.uid = chain.uid ORDER BY chain.start, chain.depth`)
        .bind(json(rows.map((r) => r.uid))).all<PriceRow & { start: string; depth: number }>()).results ?? [];
      for (const c of chain) {
        const start = byUid.get(c.start);
        if (start && c.project_id === start.project_id && (start.project_id != null || sameUser(c.entered_by, start.entered_by))) heads.set(c.start, c);
      }
    }
    const out = new Map<number, StudyRefResolution>();
    for (const r of refs) {
      const row = byUid.get(r.pinned_version);
      const venture = r.venture_project_id == null ? undefined : ventures.get(r.venture_project_id);
      if (!row) {
        // Rows are deleted only with their venture. Gone to a viewer who could have read it, refused to anyone else.
        const couldRead = r.venture_project_id == null ? sameUser(viewer.id, r.owner_user_id) : !venture || canReadBoard(venture, viewer);
        out.set(r.id, couldRead ? { state: 'gone' } : { state: 'refused' });
        continue;
      }
      if (!mayReadPrice(row, venture, viewer)) { out.set(r.id, { state: 'refused' }); continue; }
      if (venture?.deleted_at != null) { out.set(r.id, { state: 'gone' }); continue; }
      const head = heads.get(row.uid) ?? row;
      out.set(r.id, { state: 'ok', label: priceLabel(row), pinned_version: r.pinned_version,
        current_version: head.withdrawn_at != null ? null : head.uid, pinned: pinnedPrice(row) });
    }
    return out;
  },
};

// ---------------------------------------------------------------------------
// study_alternative
// ---------------------------------------------------------------------------

/** The descriptive fields an alternative carries; each is `unsupported` in the comparison until a reference backs it. */
export const ALTERNATIVE_TEXT_FIELDS = ['target_customer', 'distribution', 'buying_process', 'implementation_cost', 'switching_cost',
  'reason_to_switch', 'differentiation_claim'] as const;

type AlternativeRow = Record<string, unknown> & { uid: string; owner_user_id: number; revision: number; removed_at: string | null; name: string };

const studyAlternative: StudyRefKind = {
  kind: 'study_alternative',
  topics: ['competition', 'pricing'],
  available: true,
  summary_fields: [],
  async locate(env, viewer, sourceKey) {
    if (!ALT_UID.test(sourceKey)) return null;
    const a = await env.DB.prepare(`SELECT a.uid, a.name, a.revision FROM research_study_alternatives a JOIN research_projects p ON p.id = a.project_id
      WHERE a.uid = ? AND p.owner_user_id = ? AND a.removed_at IS NULL`).bind(sourceKey, viewer.id).first<{ uid: string; name: string; revision: number }>();
    if (!a) return null;
    return { source_key: a.uid, venture_project_id: null, pinned_version: String(a.revision), label: a.name };
  },
  async resolve(env, viewer, refs) {
    const rows = (await env.DB.prepare(`SELECT a.uid, a.kind, a.name, a.competitor_key, s.directory_uid AS subject_directory_uid,
        a.target_customer, a.distribution, a.buying_process, a.implementation_cost, a.switching_cost, a.reason_to_switch,
        a.differentiation_claim, a.revision, a.updated_at, a.removed_at, p.owner_user_id
      FROM research_study_alternatives a JOIN research_projects p ON p.id = a.project_id
      LEFT JOIN research_project_subjects s ON s.id = a.subject_id
      WHERE a.uid IN (SELECT value FROM json_each(?))`).bind(json(refs.map((r) => r.source_key))).all<AlternativeRow>()).results ?? [];
    const byUid = new Map(rows.map((r) => [r.uid, r]));
    const out = new Map<number, StudyRefResolution>();
    for (const r of refs) {
      const a = byUid.get(r.source_key);
      // Deleted only with its project: gone to the owner who added the reference, refused to anyone else.
      if (!a) { out.set(r.id, sameUser(viewer.id, r.owner_user_id) ? { state: 'gone' } : { state: 'refused' }); continue; }
      if (!sameUser(a.owner_user_id, viewer.id)) { out.set(r.id, { state: 'refused' }); continue; }
      const removed = a.removed_at != null;
      const currentVersion = removed ? null : String(a.revision);
      if (String(a.revision) !== r.pinned_version) {
        out.set(r.id, { state: 'unreadable', reason: 'revision_superseded', current_version: currentVersion });
        continue;
      }
      const { owner_user_id: _o, uid: _u, ...pinned } = a;
      out.set(r.id, { state: 'ok', label: a.name, pinned_version: r.pinned_version, current_version: currentVersion,
        pinned: { ...pinned, removed } });
    }
    return out;
  },
};

export const kinds: StudyRefKind[] = [competitorAnalysis, priceObservation, studyAlternative];
