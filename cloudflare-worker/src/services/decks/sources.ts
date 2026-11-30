/**
 * D896 (#2675, part 2 of #2434) — DECK_SOURCES: every figure a pitch-deck card
 * can show, read from a store StudioOS already has, with its source, date and
 * grade.
 *
 * ONE SLOT PER ROW. Each adapter owns a fixed list of slots, so "31 of 40
 * slots" means the same 40 for every venture. A slot whose store holds nothing
 * is `not_recorded`, with the module that fills it; it is never 0. A store that
 * fails to read marks its slots `unreadable`. Mercury's four slots are
 * `withheld` from anyone but the venture's own founder (D840: only the founder
 * reads its bank, from their own connection); a withheld slot is not a slot for
 * that reader, so it is left out of the count rather than called missing.
 *
 * NO MODEL RUNS HERE, and nothing is written. Every value is a column, a count
 * or a date that code read; the deck's wording is a later part's proposal.
 *
 * GRADES. `sourceAndGrade(origin)` is the one place a store's origin becomes a
 * Source label and a default grade, until SCORING (#2428) lands its "Source to
 * default grade" mapping; then that function changes and every part follows.
 *
 * CONNECTED TOOLS (D1601, #3880). PostHog, HubSpot and Linear each fill one
 * adapter: `product` from the facts PostHog's feeds store, `pipeline` and
 * `shipping` from live, read-only counts through the founder's own HubSpot
 * and Linear. Each reads under one deadline (`CONNECTOR_DEADLINE_MS`); past
 * it, its slots are unreadable and the others still answer. A tool that is
 * not connected, or not switched on for the venture's company, is not
 * recorded. HubSpot and Linear are the founder's, as Mercury is: `withheld`
 * for any other reader. Counts only: no person, deal, issue title or email is
 * read into an item.
 *
 * SCORING ROWS are off unless the founder includes them (owner question 4,
 * drawn A): a band, never a number. Neither band is defined yet (#2428 owns the
 * scorecard band, #2433 the Product-market fit band), so both read
 * `not_recorded` today, and `score_snapshots.total_score` is never read.
 *
 * All SQL is bound; none is interpolated.
 */
import { liveFiles } from '../dataRoomTrash';
import type { Env } from '../../types';
import { claimsOf, loadHypotheses, loadInterviews } from '../cycleValidate';
import { getPainGroupsView, loadPainGroupModel } from '../painGroups';
import { FUND_SECTIONS, parseAllocation } from '../raiseCycle';
import { citableFigures } from '../mercury/raiseFeeds';
import { PROJECTION_FOOTNOTE, PROJECTION_LABEL, RECORD_SOURCES } from './recordSources';
import { projectEnabled } from '../../integrations/companyScope';
import type { IntegrationRow } from '../../integrations/registry';
import { posthogDeckFacts, posthogDeckLink, type PosthogDeckFact, type PosthogDeckFactKey } from '../posthog/deckFacts';
import { linearReadsFor, type LinearReads } from '../linear/reads';
import { hubspotPipelineCounts, type HubspotFetch } from './hubspotCounts';
import { CONTENT_CALENDAR_TABLE, contentCountFrom } from '../growWriters';

export type SourceLabel = 'Connector' | 'Document' | 'Recorded' | 'Signed' | 'Typed';
export type Grade = 'Measured' | 'Reviewed' | 'Sourced' | 'Stated' | 'Projected' | 'Not recorded';
// D1536: the grades, the binding type and its sanitizer live in `binding.ts`, which reads
// nothing, so a module that only shapes slides (`slideModel.ts`) need not import this one.
import { GRADES, sanitizeBinding, type Binding } from './binding';
export { GRADES, sanitizeBinding, type Binding };

/** Where a value came from, as the store tells it. */
export type Origin =
  | 'connector'         // a connected tool wrote it (Stripe, Mercury, GitHub, Carta)
  | 'platform_count'    // counted from platform records
  | 'recorded_session'  // a recorded interview session
  | 'logged_by_hand'    // an interview the founder logged by hand
  | 'file'              // typed, with a file behind it
  | 'counsel_approved'  // set or approved by someone other than the founder
  | 'linked_document'   // D1567: a Notion page, Google Doc or Form answer read through its connector
  | 'linked_typed'      // D1567: a row or cell the founder typed in Notion or a Google Sheet
  | 'typed';            // the founder typed it, with no source

/** #2434's "Sources a card binds to" table, in one function the parts share. */
export function sourceAndGrade(origin: Origin): { source: SourceLabel; grade: Exclude<Grade, 'Not recorded' | 'Projected'> } {
  switch (origin) {
    case 'connector': return { source: 'Connector', grade: 'Measured' };
    case 'platform_count': return { source: 'Recorded', grade: 'Measured' };
    case 'recorded_session': return { source: 'Recorded', grade: 'Measured' };
    case 'logged_by_hand': return { source: 'Recorded', grade: 'Sourced' };
    case 'file': return { source: 'Document', grade: 'Sourced' };
    case 'counsel_approved': return { source: 'Document', grade: 'Reviewed' };
    // D1567 (#3814): what a document suite holds was written by a person, so it
    // is never Measured, even though a connector carried it here.
    case 'linked_document': return { source: 'Document', grade: 'Sourced' };
    case 'linked_typed': return { source: 'Typed', grade: 'Stated' };
    default: return { source: 'Typed', grade: 'Stated' };
  }
}

export type Area = 'validate' | 'build' | 'raise' | 'grow' | 'team' | 'scoring';
export const AREAS: Array<{ id: Area; label: string }> = [
  { id: 'validate', label: 'Validate' }, { id: 'build', label: 'Build' }, { id: 'raise', label: 'Raise' },
  { id: 'grow', label: 'Grow' }, { id: 'team', label: 'Team' }, { id: 'scoring', label: 'Scoring' },
];

export type Unit = 'count' | 'usd' | 'cents' | 'percent' | 'months' | 'date' | 'text';
export type SlotState = 'recorded' | 'not_recorded' | 'unreadable' | 'withheld';

export type SourceItem = {
  source_key: string;
  area: Area;
  /** The module that holds the value, and so the one that fills it when missing. */
  module: string;
  label: string;
  value: number | string | null;
  unit: Unit;
  /** A second value read with the first ("9 of 12": `of` is 12). */
  of?: number | null;
  as_of: string | null;
  grade: Grade;
  source: SourceLabel | null;
  href: string;
  record_ref: string | null;
  snapshot_hash: string | null;
  state: SlotState;
  /** Scoring rows: shown only when the founder includes them. */
  optional?: boolean;
  /** D1520: a forecast's label and footnote, on every recorded slot of a projection adapter. Never dropped. */
  projection?: { label: string; footnote: string };
};

export type SourceCtx = {
  env: Env;
  projectId: number;
  /** `YYYY-MM-DD`, the day windows ("in 90 days") count back from. */
  today: string;
  /** The founder's own Mercury connection; null when the reader is not the founder, or has none. */
  mercury: { integrationId: number } | { withheld: true } | null;
  /** D1601: the connected tools' fetch and deadline. Production leaves both out; a test passes its fake. */
  connectors?: { fetcher?: HubspotFetch; deadlineMs?: number };
};

/**
 * `area`, `module` and `href` override the adapter's own, for a connector whose
 * slots are filled from several modules' "From Notion" or "From Google" (D1567).
 */
export type Slot = { key: string; label: string; unit: Unit; optional?: boolean; area?: Area; module?: string; href?: (pid: number) => string };
export type Read = { value: number | string | null; of?: number | null; as_of?: string | null; origin: Origin; record_ref?: string | null };
export type Adapter = {
  id: string;
  area: Area;
  module: string;
  /** D1520: a forecast. Every slot it fills is graded Projected and carries the Projection label, whatever origin it reports. */
  projection?: boolean;
  href: (pid: number) => string;
  slots: Slot[];
  /** Reads every slot it owns; a slot it leaves out is not recorded. */
  read: (ctx: SourceCtx) => Promise<Partial<Record<string, Read | 'withheld'>>>;
};

const q = (path: string) => (pid: number) => `${path}?project=${pid}`;
const day = (v: unknown) => {
  const s = String(v ?? '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
};
const num = (v: unknown) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const daysBefore = (today: string, n: number) => new Date(Date.parse(`${today}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
const maxDay = (values: unknown[]) => values.map(day).filter(Boolean).sort().pop() ?? null;
const all = async <T>(env: Env, sql: string, ...binds: unknown[]) => ((await env.DB.prepare(sql).bind(...binds).all<T>()).results || []) as T[];
const first = <T>(env: Env, sql: string, ...binds: unknown[]) => env.DB.prepare(sql).bind(...binds).first<T>();

// ─────────────────────────────────────────────────────────────── Validate

const interviews: Adapter = {
  id: 'interviews', area: 'validate', module: 'Validate › Customer research', href: q('/validate/customer-research'),
  slots: [{ key: 'validate.interviews', label: 'Interviews', unit: 'count' }, { key: 'validate.strong_fit', label: 'Strong fit', unit: 'count' }],
  async read({ env, projectId }) {
    // Held means a conversation that happened (cycleValidate `isHeld`). A
    // session imported from a Notion page or a Google Doc is notes someone
    // wrote, not a recording, so it does not make the count Measured (D1567).
    const rows = await all<{ id: number; icp_fit: string | null; held: string | null; recorded: number }>(env,
      `SELECT i.id, i.icp_fit, COALESCE(substr(i.done_at, 1, 10), substr(i.interview_date, 1, 10), substr(i.created_at, 1, 10)) AS held,
              EXISTS (SELECT 1 FROM interview_sessions s WHERE s.interview_id = i.id AND s.status <> 'draft'
                        AND COALESCE(s.submitted_via, '') NOT IN ('notion', 'google_docs')) AS recorded
         FROM discovery_interviews i WHERE i.project_id = ? AND i.kind = 'interview' AND (i.stage IS NULL OR i.stage = 'done')`, projectId);
    if (!rows.length) return {};
    // A count is only as strong as its weakest member: one hand-logged interview makes it Sourced.
    const origin = (set: typeof rows): Origin => (set.every((r) => Number(r.recorded) === 1) ? 'recorded_session' : 'logged_by_hand');
    const strong = rows.filter((r) => r.icp_fit === 'strong');
    const out: Record<string, Read> = {
      'validate.interviews': { value: rows.length, as_of: maxDay(rows.map((r) => r.held)), origin: origin(rows), record_ref: `discovery_interviews:${rows.length}` },
    };
    // Fit nobody recorded is not "no strong fit".
    if (rows.some((r) => r.icp_fit != null)) {
      out['validate.strong_fit'] = { value: strong.length, as_of: maxDay(rows.map((r) => r.held)), origin: origin(strong.length ? strong : rows), record_ref: `discovery_interviews:${rows.length}` };
    }
    return out;
  },
};

const painThemes: Adapter = {
  id: 'pain_themes', area: 'validate', module: 'Validate › Problem discovery', href: q('/validate/problem-discovery'),
  slots: [{ key: 'validate.top_pain', label: 'Top pain theme', unit: 'count' }],
  async read({ env, projectId }) {
    const view = await getPainGroupsView(env, projectId, { strict: true });
    const top = [...(view.groups || [])].filter((g) => Number(g.count) > 0)
      .sort((a, b) => Number(b.count) - Number(a.count) || a.sort_order - b.sort_order)[0];
    if (!top) return {};
    const at = await first<{ at: string | null }>(env, 'SELECT MAX(updated_at) AS at FROM pain_groups WHERE id = ? AND project_id = ?', top.id, projectId);
    return { 'validate.top_pain': { value: Number(top.count), of: num(view.interview_total), as_of: day(at?.at), origin: 'platform_count', record_ref: `pain_groups:${top.id}` } };
  },
};

const claims: Adapter = {
  id: 'claims', area: 'validate', module: 'Validate › Experiments', href: q('/validate/experiments'),
  slots: [{ key: 'validate.claims_validated', label: 'Claims validated', unit: 'count' }],
  async read(ctx) {
    const vctx = { env: ctx.env, projectId: ctx.projectId, today: ctx.today };
    const { hyps, links } = await loadHypotheses(vctx);
    if (!hyps.length) return {};
    const list = claimsOf(hyps, links, await loadInterviews(vctx), await loadPainGroupModel(ctx.env, ctx.projectId, { strict: true }));
    const validated = list.filter((c) => c.verdict === 'validated');
    return { 'validate.claims_validated': { value: validated.length, of: list.length, as_of: maxDay(hyps.map((h) => h.updated_at)), origin: 'platform_count', record_ref: `hypotheses:${list.length}` } };
  },
};

const demand: Adapter = {
  id: 'demand', area: 'validate', module: 'Validate › Demand signals', href: q('/validate/demand-signals'),
  slots: [{ key: 'validate.lois', label: 'Letters of intent', unit: 'count' }, { key: 'validate.demand', label: 'Other demand signals', unit: 'count' }],
  async read({ env, projectId }) {
    // Confirmed or counted only: a signal still "to confirm" is not demand yet.
    const rows = await all<{ id: number; kind: string; signal_date: string | null; updated_at: string | null; filed: number }>(env,
      `SELECT id, kind, signal_date, updated_at, (evidence_file_key IS NOT NULL) AS filed FROM demand_signals
        WHERE project_id = ? AND status IN ('confirmed', 'counted')`, projectId);
    const one = (set: typeof rows): Read | null => (set.length
      ? { value: set.length, as_of: maxDay(set.map((r) => r.signal_date || r.updated_at)), origin: set.every((r) => Number(r.filed) === 1) ? 'file' : 'typed', record_ref: `demand_signals:${set.map((r) => r.id).sort((a, b) => a - b).join(',')}` }
      : null);
    const out: Record<string, Read> = {};
    const lois = one(rows.filter((r) => r.kind === 'loi'));
    const other = one(rows.filter((r) => r.kind !== 'loi'));
    if (lois) out['validate.lois'] = lois;
    if (other) out['validate.demand'] = other;
    return out;
  },
};

const competitors: Adapter = {
  id: 'competitors', area: 'validate', module: 'Validate › Market intelligence', href: q('/validate/market-intelligence'),
  slots: [{ key: 'validate.competitors', label: 'Competitors tracked', unit: 'count' }],
  async read({ env, projectId }) {
    const r = await first<{ n: number; at: string | null }>(env,
      'SELECT COUNT(*) AS n, MAX(updated_at) AS at FROM competitor_tracking WHERE project_id = ? AND stopped_at IS NULL', projectId);
    if (!Number(r?.n)) return {};
    return { 'validate.competitors': { value: Number(r!.n), as_of: day(r!.at), origin: 'file', record_ref: `competitor_tracking:${r!.n}` } };
  },
};

// ─────────────────────────────────────────────────────────────── Build

const mustHaves: Adapter = {
  id: 'must_haves', area: 'build', module: 'Build › Prototype / MVP', href: q('/build/prototype-mvp'),
  slots: [{ key: 'build.must_haves', label: 'Must-haves done', unit: 'count' }],
  async read({ env, projectId }) {
    const r = await first<{ total: number; done: number; linked: number; at: string | null }>(env,
      `SELECT COUNT(*) AS total, SUM(CASE WHEN delivery_status = 'Done' THEN 1 ELSE 0 END) AS done,
              SUM(CASE WHEN pr_state IS NOT NULL THEN 1 ELSE 0 END) AS linked, MAX(COALESCE(done_at, updated_at)) AS at
         FROM mvp_features WHERE project_id = ? AND is_must_have = 1 AND COALESCE(scope, 'core') <> 'out'`, projectId);
    const total = Number(r?.total) || 0;
    if (!total) return {};
    return { 'build.must_haves': { value: Number(r!.done) || 0, of: total, as_of: day(r!.at), origin: Number(r!.linked) === total ? 'connector' : 'typed', record_ref: `mvp_features:${total}` } };
  },
};

const roadmap: Adapter = {
  id: 'roadmap', area: 'build', module: 'Build › Product roadmap', href: q('/build/product-roadmap'),
  slots: [{ key: 'build.releases_90d', label: 'Releases in 90 days', unit: 'count' }, { key: 'build.roadmap', label: 'Roadmap objectives', unit: 'count' }],
  async read({ env, projectId, today }) {
    const out: Record<string, Read> = {};
    const rel = await first<{ n: number; at: string | null }>(env,
      'SELECT COUNT(*) AS n, MAX(published_at) AS at FROM roadmap_releases WHERE project_id = ? AND COALESCE(prerelease, 0) = 0 AND substr(published_at, 1, 10) >= ?',
      projectId, daysBefore(today, 90));
    // GitHub connected with no release in the window is a measured 0; no release ever is not recorded.
    const any = await first<{ n: number }>(env, 'SELECT COUNT(*) AS n FROM roadmap_releases WHERE project_id = ?', projectId);
    if (Number(any?.n)) out['build.releases_90d'] = { value: Number(rel?.n) || 0, as_of: day(rel?.at) ?? today, origin: 'connector', record_ref: `roadmap_releases:90d` };
    const okr = await first<{ n: number; at: string | null }>(env, 'SELECT COUNT(*) AS n, MAX(updated_at) AS at FROM roadmap_okrs WHERE project_id = ?', projectId);
    if (Number(okr?.n)) out['build.roadmap'] = { value: Number(okr!.n), as_of: day(okr!.at), origin: 'typed', record_ref: `roadmap_okrs:${okr!.n}` };
    return out;
  },
};

const github: Adapter = {
  id: 'github', area: 'build', module: 'Build › Product roadmap', href: q('/build/connect'),
  slots: [{ key: 'build.commits_90d', label: 'Commits in 90 days', unit: 'count' }],
  async read({ env, projectId }) {
    const r = await first<{ commits: number; people: number; at: string | null }>(env,
      'SELECT SUM(commits_90d) AS commits, COUNT(DISTINCT login) AS people, MAX(updated_at) AS at FROM github_contributors WHERE project_id = ?', projectId);
    if (!Number(r?.people)) return {};
    return { 'build.commits_90d': { value: Number(r!.commits) || 0, of: Number(r!.people), as_of: day(r!.at), origin: 'connector', record_ref: `github_contributors:${r!.people}` } };
  },
};

// ─────────────────────────────────────────────────────────────── Raise

const round: Adapter = {
  id: 'round', area: 'raise', module: 'Raise › Round planner', href: q('/raise/capital-relationships/calls'),
  slots: [
    { key: 'raise.round_target', label: 'Round', unit: 'usd' },
    { key: 'raise.round_close', label: 'Close', unit: 'date' },
    { key: 'raise.round_terms', label: 'Instrument', unit: 'text' },
  ],
  async read({ env, projectId }) {
    const out: Record<string, Read> = {};
    const r = await first<{ id: number; target_amount: number | null; close_date: string | null; updated_at: string | null }>(env,
      "SELECT id, target_amount, close_date, updated_at FROM raise_rounds WHERE project_id = ? AND status = 'active' ORDER BY id DESC LIMIT 1", projectId);
    // The latest round call; its terms are Reviewed only while counsel's approval covers them (roundCalls.ts).
    const call = await first<{ id: number; instrument: string | null; approved: number; updated_at: string | null }>(env,
      `SELECT id, instrument, updated_at,
              (counsel_approved_hash IS NOT NULL AND counsel_approved_hash = terms_hash AND counsel_approved_by IS NOT NULL
               AND counsel_approved_at IS NOT NULL AND counsel_approval_reference IS NOT NULL) AS approved
         FROM round_calls WHERE project_id = ? ORDER BY id DESC LIMIT 1`, projectId);
    const origin: Origin = Number(call?.approved) === 1 ? 'counsel_approved' : 'typed';
    if (r && num(r.target_amount) != null && Number(r.target_amount) > 0) out['raise.round_target'] = { value: Number(r.target_amount), as_of: day(r.updated_at), origin, record_ref: `raise_rounds:${r.id}` };
    if (r && day(r.close_date)) out['raise.round_close'] = { value: day(r.close_date), as_of: day(r.updated_at), origin, record_ref: `raise_rounds:${r.id}` };
    if (call?.instrument) out['raise.round_terms'] = { value: call.instrument, as_of: day(call.updated_at), origin, record_ref: `round_calls:${call.id}` };
    return out;
  },
};

const capTable: Adapter = {
  id: 'cap_table', area: 'raise', module: 'Raise › Cap table', href: q('/raise/cap-table'),
  slots: [{ key: 'raise.cap_table', label: 'Cap table holders', unit: 'count' }, { key: 'raise.vesting', label: 'Vesting schedules', unit: 'count' }],
  async read({ env, projectId }) {
    const out: Record<string, Read> = {};
    // Carta writes holders without a project (carta.ts); the deck reads them by the founder's user, as the Demo Day deck does.
    const holders = await all<{ id: number; carta: number; updated_at: string | null }>(env,
      `SELECT h.id, (h.source = 'connector_carta' OR h.carta_stakeholder_id IS NOT NULL) AS carta, h.updated_at FROM cap_table_holders h
        WHERE h.project_id = ? OR (h.project_id IS NULL AND h.user_id IN (SELECT u.id FROM users u JOIN projects p ON p.founder_id = u.founder_id WHERE p.id = ?))`,
      projectId, projectId);
    if (!holders.length) return out;
    const origin: Origin = holders.every((h) => Number(h.carta) === 1) ? 'connector' : 'typed';
    out['raise.cap_table'] = { value: holders.length, as_of: maxDay(holders.map((h) => h.updated_at)), origin, record_ref: `cap_table_holders:${holders.length}` };
    const v = await all<{ id: number; carta: number; updated_at: string | null }>(env,
      `SELECT v.id, (v.source = 'connector_carta' OR v.carta_vesting_id IS NOT NULL) AS carta, v.updated_at FROM cap_table_vesting v
        WHERE v.holder_id IN (SELECT h.id FROM cap_table_holders h WHERE h.project_id = ?
          OR (h.project_id IS NULL AND h.user_id IN (SELECT u.id FROM users u JOIN projects p ON p.founder_id = u.founder_id WHERE p.id = ?)))`,
      projectId, projectId);
    if (v.length) out['raise.vesting'] = { value: v.length, as_of: maxDay(v.map((r) => r.updated_at)), origin: v.every((r) => Number(r.carta) === 1) ? 'connector' : 'typed', record_ref: `cap_table_vesting:${v.length}` };
    return out;
  },
};

const useOfFunds: Adapter = {
  id: 'use_of_funds', area: 'raise', module: 'Raise › Use of funds', href: q('/raise/use-of-funds'),
  slots: [{ key: 'raise.use_of_funds', label: 'Use of funds', unit: 'text' }],
  async read({ env, projectId }) {
    const p = await first<{ use_of_funds: string | null; updated_at: string | null }>(env, 'SELECT use_of_funds, updated_at FROM projects WHERE id = ?', projectId);
    const alloc = parseAllocation(p?.use_of_funds);
    if (!alloc) return {};
    const text = alloc.map((pct, i) => (pct > 0 ? `${FUND_SECTIONS[i].label} ${pct}%` : null)).filter(Boolean).join(' · ');
    return { 'raise.use_of_funds': { value: text, as_of: day(p?.updated_at), origin: 'typed', record_ref: `projects:${projectId}:use_of_funds` } };
  },
};

const narrative: Adapter = {
  id: 'narrative', area: 'raise', module: 'Raise › Investor narrative', href: q('/raise/investor-narrative'),
  slots: [{ key: 'raise.narrative', label: 'Narrative versions', unit: 'count' }],
  async read({ env, projectId }) {
    const r = await first<{ n: number; latest: number | null; at: string | null }>(env,
      'SELECT COUNT(*) AS n, MAX(version) AS latest, MAX(updated_at) AS at FROM narrative_version_meta WHERE project_id = ?', projectId);
    if (!Number(r?.n)) return {};
    return { 'raise.narrative': { value: Number(r!.n), as_of: day(r!.at), origin: 'typed', record_ref: `narrative_version_meta:v${r!.latest}` } };
  },
};

// ─────────────────────────────────────────────────────────────── Grow

const METRIC_SLOTS: Array<Slot & { col: 'mrr' | 'arr' | 'monthly_churn_pct' | 'paying_accounts' }> = [
  { key: 'grow.mrr', label: 'MRR', unit: 'usd', col: 'mrr' },
  { key: 'grow.arr', label: 'ARR', unit: 'usd', col: 'arr' },
  { key: 'grow.churn', label: 'Churn, monthly', unit: 'percent', col: 'monthly_churn_pct' },
  { key: 'grow.paying_customers', label: 'Paying customers', unit: 'count', col: 'paying_accounts' },
];

const revenue: Adapter = {
  id: 'revenue', area: 'grow', module: 'Grow › Revenue and traction', href: q('/grow/revenue-and-traction'),
  slots: METRIC_SLOTS,
  async read({ env, projectId }) {
    const rows = await all<Record<string, unknown> & { id: number; snapshot_date: string; source: string | null }>(env,
      'SELECT id, snapshot_date, source, mrr, arr, monthly_churn_pct, paying_accounts FROM project_metrics WHERE project_id = ? ORDER BY snapshot_date DESC, id DESC', projectId);
    const out: Record<string, Read> = {};
    for (const s of METRIC_SLOTS) {
      // Stripe's latest snapshot first; the founder's typed one only when Stripe has none.
      const row = rows.find((r) => r.source === 'stripe' && num(r[s.col]) != null) || rows.find((r) => r.source !== 'stripe' && num(r[s.col]) != null);
      if (row) out[s.key] = { value: num(row[s.col]), as_of: day(row.snapshot_date), origin: row.source === 'stripe' ? 'connector' : 'typed', record_ref: `project_metrics:${row.id}` };
    }
    return out;
  },
};

const MERCURY_SLOTS: Array<Slot & { fact: string }> = [
  { key: 'grow.mercury_revenue', label: 'Revenue last month', unit: 'cents', fact: 'revenue_last_month' },
  { key: 'grow.mercury_growth', label: 'Growth · m/m', unit: 'percent', fact: 'revenue_growth' },
  { key: 'grow.net_burn', label: 'Net burn', unit: 'cents', fact: 'net_burn' },
  { key: 'grow.runway', label: 'Runway', unit: 'months', fact: 'runway' },
];

const mercury: Adapter = {
  id: 'mercury', area: 'grow', module: 'Grow › Revenue and traction', href: q('/grow/revenue-and-traction'),
  slots: MERCURY_SLOTS,
  async read({ env, projectId, mercury: m }) {
    if (m && 'withheld' in m) return Object.fromEntries(MERCURY_SLOTS.map((s) => [s.key, 'withheld' as const]));
    if (!m) return {};
    const { figures } = await citableFigures(env, m.integrationId, projectId);
    const facts = await all<{ id: number; as_of: string }>(env, 'SELECT id, as_of FROM mercury_raise_facts WHERE integration_id = ? AND project_id = ?', m.integrationId, projectId);
    const asOf = new Map(facts.map((f) => [Number(f.id), day(f.as_of)]));
    const out: Record<string, Read> = {};
    for (const s of MERCURY_SLOTS) {
      const f = figures.find((x) => x.key === s.fact);
      if (f && f.value != null) out[s.key] = { value: f.value, as_of: asOf.get(Number(f.fact_id)) ?? null, origin: 'connector', record_ref: `mercury_raise_facts:${f.fact_id}` };
    }
    return out;
  },
};

const updates: Adapter = {
  id: 'updates', area: 'grow', module: 'Grow › Investor updates', href: q('/grow/reporting'),
  slots: [{ key: 'grow.investor_updates', label: 'Investor updates sent', unit: 'count' }],
  async read({ env, projectId }) {
    const r = await first<{ n: number; at: string | null }>(env,
      "SELECT COUNT(*) AS n, MAX(COALESCE(sent_at, submitted_at)) AS at FROM portfolio_updates WHERE project_id = ? AND (sent_at IS NOT NULL OR status = 'submitted')", projectId);
    if (!Number(r?.n)) return {};
    return { 'grow.investor_updates': { value: Number(r!.n), as_of: day(r!.at), origin: 'typed', record_ref: `portfolio_updates:${r!.n}` } };
  },
};

// ─────────────────────────────────────────────────────────────── Connected tools (D1601)

/** How long one connected tool's adapter may read before its slots are unreadable. */
export const CONNECTOR_DEADLINE_MS = 3000;

/** Runs `read` with a signal that aborts at the deadline; past it, the read throws. */
export async function withDeadline<T>(ms: number, read: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ctl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => { ctl.abort(); reject(new Error('deadline')); }, ms); });
  try { return await Promise.race([read(ctl.signal), late]); } finally { clearTimeout(timer); }
}

const deadlineOf = (ctx: SourceCtx) => ctx.connectors?.deadlineMs ?? CONNECTOR_DEADLINE_MS;

/**
 * The founder reads their own HubSpot and Linear (D840, as Mercury). The
 * routes decide that once, in `mercuryFor`: a withheld Mercury is a reader
 * who is not the founder, or is in a support session or another company.
 */
const founderReads = (ctx: SourceCtx) => !(ctx.mercury && 'withheld' in ctx.mercury);
const withheldAll = (slots: Slot[]) => Object.fromEntries(slots.map((s) => [s.key, 'withheld' as const]));

/** The founder's own active connection to `provider`, switched on for the venture's company; null otherwise. */
async function founderConnection(env: Env, projectId: number, provider: 'hubspot' | 'linear'): Promise<IntegrationRow | null> {
  const row = await first<IntegrationRow>(env,
    `SELECT i.* FROM integrations i JOIN users u ON u.id = i.user_id JOIN projects p ON p.founder_id = u.founder_id
      WHERE p.id = ? AND i.provider_key = ? AND i.status = 'active' ORDER BY i.id DESC LIMIT 1`, projectId, provider);
  return row && await projectEnabled(env, Number(row.id), projectId) ? row : null;
}

const POSTHOG_MODULE = 'Connectors › PostHog';
const PRODUCT_SLOTS: Array<Slot & { fact: PosthogDeckFactKey }> = [
  { key: 'grow.activation_rate', label: 'Activation rate', unit: 'percent', fact: 'activation_rate' },
  { key: 'grow.retention_w4', label: 'Retention, week 4', unit: 'percent', fact: 'retention_w4' },
  { key: 'grow.wau', label: 'Weekly active users', unit: 'count', fact: 'wau' },
];

/** The stored PostHog facts as slots; a fact with no value is left out, so its slot is not recorded. */
export function productReads(facts: readonly PosthogDeckFact[]): Record<string, Read> {
  const out: Record<string, Read> = {};
  for (const s of PRODUCT_SLOTS) {
    const f = facts.find((x) => x.key === s.fact);
    if (f && num(f.value) != null) out[s.key] = { value: num(f.value), as_of: day(f.as_of), origin: 'connector', record_ref: `posthog:${f.ref}` };
  }
  return out;
}

const product: Adapter = {
  id: 'product', area: 'grow', module: POSTHOG_MODULE, href: () => '/account/connectors/posthog',
  slots: PRODUCT_SLOTS,
  async read(ctx) {
    return withDeadline(deadlineOf(ctx), async () => {
      const link = await posthogDeckLink(ctx.env, ctx.projectId);
      return link ? productReads(await posthogDeckFacts(ctx.env, link)) : {};
    });
  },
};

const PIPELINE_SLOTS: Slot[] = [
  { key: 'grow.open_deals', label: 'Open deals', unit: 'count' },
  { key: 'grow.pipeline_value', label: 'Pipeline value', unit: 'usd' },
  { key: 'grow.crm_customers', label: 'Customers in CRM', unit: 'count' },
];

const pipeline: Adapter = {
  id: 'pipeline', area: 'grow', module: 'Connectors › HubSpot', href: () => '/account/connectors/hubspot',
  slots: PIPELINE_SLOTS,
  async read(ctx) {
    if (!founderReads(ctx)) return withheldAll(PIPELINE_SLOTS);
    return withDeadline(deadlineOf(ctx), async (signal) => {
      const row = await founderConnection(ctx.env, ctx.projectId, 'hubspot');
      if (!row) return {};
      const c = await hubspotPipelineCounts(ctx.env, row, { fetcher: ctx.connectors?.fetcher, signal });
      const one = (value: number, what: string): Read => ({ value, as_of: ctx.today, origin: 'connector', record_ref: `hubspot:${row.id}:${what}` });
      return { 'grow.open_deals': one(c.open_deals, 'open_deals'), 'grow.pipeline_value': one(c.pipeline_value, 'pipeline_value'), 'grow.crm_customers': one(c.customers, 'customers') };
    });
  },
};

/** The most pages of completed issues one read counts; past them the count is a floor (`:capped`). */
export const SHIPPING_PAGES = 10;
const SHIPPING_SLOTS: Slot[] = [
  { key: 'build.shipped_90d', label: 'Issues shipped in 90 days', unit: 'count' },
  { key: 'build.cycle_velocity', label: 'Issues shipped per week, 4-week mean', unit: 'count' },
];

/** Completed issues counted page by page: shipped in 90 days, the 4-week weekly mean, and whether the count stopped at its cap. */
export async function shippingCounts(reads: Pick<LinearReads, 'listCompleted'>, today: string): Promise<{ shipped: number; velocity: number; capped: boolean }> {
  const since90 = daysBefore(today, 90);
  const since28 = daysBefore(today, 28);
  const done = new Map<string, string>();
  let cursor: string | null = null;
  let capped = true;
  for (let page = 0; page < SHIPPING_PAGES; page += 1) {
    const got = await reads.listCompleted({ days: 90, cursor });
    for (const i of got.issues) { const d = day(i.completed_at); if (d) done.set(i.id, d); }
    if (got.done) { capped = false; break; }
    if (!got.next) break;
    cursor = got.next;
  }
  const days = [...done.values()];
  const recent = days.filter((d) => d >= since28).length;
  return { shipped: days.filter((d) => d >= since90).length, velocity: Math.round((recent / 4) * 10) / 10, capped };
}

const shipping: Adapter = {
  id: 'shipping', area: 'build', module: 'Connectors › Linear', href: () => '/account/connectors/linear',
  slots: SHIPPING_SLOTS,
  async read(ctx) {
    if (!founderReads(ctx)) return withheldAll(SHIPPING_SLOTS);
    return withDeadline(deadlineOf(ctx), async () => {
      const row = await founderConnection(ctx.env, ctx.projectId, 'linear');
      if (!row) return {};
      const c = await shippingCounts(await linearReadsFor(ctx.env, row, { fetcher: ctx.connectors?.fetcher as any }), ctx.today);
      const ref = (what: string) => `linear:${row.id}:${what}${c.capped ? ':capped' : ''}`;
      return {
        'build.shipped_90d': { value: c.shipped, as_of: ctx.today, origin: 'connector', record_ref: ref('shipped_90d') },
        'build.cycle_velocity': { value: c.velocity, as_of: ctx.today, origin: 'connector', record_ref: ref('cycle_velocity') },
      };
    });
  },
};

// ─────────────────────────────────────────────────────────────── Team

const team: Adapter = {
  id: 'team', area: 'team', module: 'Build › Founding team', href: q('/build/founding-team'),
  slots: [
    { key: 'team.founders', label: 'Founders on the cap table', unit: 'count' },
    { key: 'team.skills', label: 'Skills', unit: 'text' },
    { key: 'team.archetypes', label: 'Archetypes', unit: 'text' },
  ],
  async read({ env, projectId }) {
    const out: Record<string, Read> = {};
    const f = await all<{ id: number; carta: number; updated_at: string | null }>(env,
      `SELECT id, (source = 'connector_carta' OR carta_stakeholder_id IS NOT NULL) AS carta, updated_at FROM cap_table_holders
        WHERE project_id = ? AND founder_role IS NOT NULL`, projectId);
    if (f.length) out['team.founders'] = { value: f.length, as_of: maxDay(f.map((r) => r.updated_at)), origin: f.every((r) => Number(r.carta) === 1) ? 'connector' : 'platform_count', record_ref: `cap_table_holders:founders:${f.length}` };
    const skills = await all<{ axis: string; w: number; at: string | null }>(env,
      // The venture's people: its founder's account and its accepted owners and cofounders.
      `SELECT axis, SUM(weighted) AS w, MAX(computed_at) AS at FROM skill_evidence
        WHERE user_id IN (SELECT u.id FROM users u JOIN projects p ON p.founder_id = u.founder_id WHERE p.id = ?
          UNION SELECT m.user_id FROM project_members m WHERE m.project_id = ? AND m.status = 'accepted' AND m.role IN ('owner', 'cofounder'))
        GROUP BY axis HAVING SUM(weighted) > 0 ORDER BY w DESC, axis LIMIT 3`,
      projectId, projectId);
    if (skills.length) out['team.skills'] = { value: skills.map((s) => s.axis).join(' · '), as_of: maxDay(skills.map((s) => s.at)), origin: 'platform_count', record_ref: `skill_evidence:${skills.length}` };
    // Published only: an archetype its person has not published never reaches a deck.
    const arch = await all<{ label: string; at: string | null }>(env,
      `SELECT a.archetype_label AS label, a.computed_at AS at FROM profile_archetypes a
         JOIN profile_archetype_publish pub ON pub.user_id = a.user_id AND pub.published = 1
        WHERE a.user_id IN (SELECT u.id FROM users u JOIN projects p ON p.founder_id = u.founder_id WHERE p.id = ?
          UNION SELECT m.user_id FROM project_members m WHERE m.project_id = ? AND m.status = 'accepted' AND m.role IN ('owner', 'cofounder'))
          AND a.archetype_label IS NOT NULL
          AND a.id = (SELECT MAX(b.id) FROM profile_archetypes b WHERE b.user_id = a.user_id)`,
      projectId, projectId);
    if (arch.length) out['team.archetypes'] = { value: [...new Set(arch.map((a) => a.label))].join(' · '), as_of: maxDay(arch.map((a) => a.at)), origin: 'typed', record_ref: `profile_archetypes:${arch.length}` };
    return out;
  },
};

// ─────────────────────────────────────────────────────────────── Notion and Google (D1567)
//
// Owner decision J = B (2026-11-01): Notion and Google sources ship in Phase D.
// Neither adapter calls Notion or Google. Each reads what the founder's own
// connection already landed in this venture's stores (D1085–D1095), by the
// origin those writers stamp, so a deck can bind it with its date. A page, a
// Doc or a Form answer is Sourced; a database row or a Sheet cell the founder
// typed is Stated. Neither is ever Measured: a person wrote it, and the
// connector only carried it. A slot with nothing landed is `not_recorded`.

const linkedCount = async (env: Env, sql: string, ...binds: unknown[]) => {
  const r = await first<{ n: number; at: string | null }>(env, sql, ...binds);
  return Number(r?.n) ? { n: Number(r!.n), at: day(r!.at) } : null;
};

const notionSource: Adapter = {
  id: 'notion', area: 'validate', module: 'Validate › Customer research', href: q('/validate/customer-research'),
  slots: [
    { key: 'validate.notion_interviews', label: 'Interviews from Notion pages', unit: 'count' },
    { key: 'validate.notion_research', label: 'Research pages from Notion', unit: 'count', module: 'Validate › Market intelligence', href: q('/validate/market-intelligence') },
    { key: 'build.notion_design_notes', label: 'Design notes from Notion', unit: 'count', area: 'build', module: 'Build › Solution design', href: q('/build/solution-design') },
    { key: 'grow.notion_content', label: 'Content planned in Notion', unit: 'count', area: 'grow', module: 'Grow › Distribution', href: q('/grow/distribution') },
  ],
  async read({ env, projectId }) {
    const out: Record<string, Read> = {};
    const iv = await linkedCount(env,
      `SELECT COUNT(*) AS n, MAX(created_at) AS at FROM interview_sessions WHERE project_id = ? AND submitted_via = 'notion' AND status <> 'draft'`, projectId);
    if (iv) out['validate.notion_interviews'] = { value: iv.n, as_of: iv.at, origin: 'linked_document', record_ref: `interview_sessions:notion:${iv.n}` };
    const rs = await linkedCount(env, `SELECT COUNT(*) AS n, MAX(created_at) AS at FROM market_sources WHERE project_id = ? AND kind = 'notion'`, projectId);
    if (rs) out['validate.notion_research'] = { value: rs.n, as_of: rs.at, origin: 'linked_document', record_ref: `market_sources:notion:${rs.n}` };
    const dn = await linkedCount(env,
      `SELECT COUNT(*) AS n, MAX(created_at) AS at FROM solution_design_notes WHERE project_id = ? AND source_path LIKE 'notion/%'`, projectId);
    if (dn) out['build.notion_design_notes'] = { value: dn.n, as_of: dn.at, origin: 'linked_document', record_ref: `solution_design_notes:notion:${dn.n}` };
    // The content calendar is read through its writer (growWriters), the only module that names its table.
    const ct = await contentCountFrom(env, projectId, 'notion');
    if (ct.n) out['grow.notion_content'] = { value: ct.n, as_of: day(ct.at), origin: 'linked_typed', record_ref: `${CONTENT_CALENDAR_TABLE}:notion:${ct.n}` };
    return out;
  },
};

const googleSource: Adapter = {
  id: 'google', area: 'validate', module: 'Validate › Customer research', href: q('/validate/customer-research'),
  slots: [
    { key: 'validate.google_doc_interviews', label: 'Interviews from Google Docs', unit: 'count' },
    { key: 'validate.google_forms', label: 'Google Forms responses confirmed', unit: 'count', module: 'Validate › Demand signals', href: q('/validate/demand-signals') },
    { key: 'build.google_design_notes', label: 'Spec docs from Google Docs', unit: 'count', area: 'build', module: 'Build › Solution design', href: q('/build/solution-design') },
    { key: 'grow.google_sheets_days', label: 'Metric days from Google Sheets', unit: 'count', area: 'grow', module: 'Grow › Revenue and traction', href: q('/grow/revenue-and-traction') },
  ],
  async read({ env, projectId }) {
    const out: Record<string, Read> = {};
    const iv = await linkedCount(env,
      `SELECT COUNT(*) AS n, MAX(created_at) AS at FROM interview_sessions WHERE project_id = ? AND submitted_via = 'google_docs' AND status <> 'draft'`, projectId);
    if (iv) out['validate.google_doc_interviews'] = { value: iv.n, as_of: iv.at, origin: 'linked_document', record_ref: `interview_sessions:google_docs:${iv.n}` };
    // Confirmed or counted only, as `demand` reads: a response still "to confirm" is not demand yet.
    const fm = await linkedCount(env,
      `SELECT COUNT(*) AS n, MAX(COALESCE(signal_date, updated_at)) AS at FROM demand_signals
        WHERE project_id = ? AND source_kind = 'google_forms' AND status IN ('confirmed', 'counted')`, projectId);
    if (fm) out['validate.google_forms'] = { value: fm.n, as_of: fm.at, origin: 'linked_document', record_ref: `demand_signals:google_forms:${fm.n}` };
    const dn = await linkedCount(env,
      `SELECT COUNT(*) AS n, MAX(created_at) AS at FROM solution_design_notes WHERE project_id = ? AND source_path LIKE 'google_docs/%'`, projectId);
    if (dn) out['build.google_design_notes'] = { value: dn.n, as_of: dn.at, origin: 'linked_document', record_ref: `solution_design_notes:google_docs:${dn.n}` };
    const sh = await linkedCount(env,
      `SELECT COUNT(*) AS n, MAX(snapshot_date) AS at FROM project_metrics WHERE project_id = ? AND source = 'google_sheets'`, projectId);
    if (sh) out['grow.google_sheets_days'] = { value: sh.n, as_of: sh.at, origin: 'linked_typed', record_ref: `project_metrics:google_sheets:${sh.n}` };
    return out;
  },
};

// ─────────────────────────────────────────────────────────────── Scoring

const scoring: Adapter = {
  id: 'scoring', area: 'scoring', module: 'Raise › Fundraising readiness', href: q('/raise/fundraising-readiness'),
  slots: [
    { key: 'scoring.scorecard_band', label: 'Scorecard band', unit: 'text', optional: true },
    { key: 'scoring.pmf_band', label: 'Product-market fit', unit: 'text', optional: true },
  ],
  // Neither band is defined yet (#2428, #2433); a score is never read in its place.
  async read() { return {}; },
};

/** D1602: file figures stay Document / Sourced until a verified approval exists. */
export const dataroom: Adapter = {
  id: 'dataroom', area: 'raise', module: 'Raise › Data room', href: q('/raise/data-room'),
  slots: [
    { key: 'dataroom.revenue_plan', label: 'Revenue plan', unit: 'usd' },
    { key: 'dataroom.headcount_plan', label: 'Headcount plan', unit: 'count' },
    { key: 'dataroom.contract_count', label: 'Signed contracts', unit: 'count' },
  ],
  async read({ env, projectId }) {
    const rows = await env.DB.prepare(`SELECT v.* FROM dataroom_deck_values v
      JOIN data_room_files f ON f.uid = v.file_uid AND f.project_id = v.project_id
      WHERE v.project_id = ? AND f.deck_source = 1 AND f.deck_extract_state = 'done'
        AND v.file_version = f.deck_source_revision${await liveFiles(env.DB, 'f')}
      ORDER BY v.as_of DESC, v.file_uid ASC`).bind(projectId).all<any>();
    const out: Partial<Record<string, Read>> = {};
    for (const row of rows.results || []) {
      if (!this.slots.some(s => s.key === row.slot) || out[row.slot]) continue;
      // A dated, current revision only; CSV's p0 explicitly means unpaged.
      if (!Number.isFinite(row.value) || !/^\d{4}-\d{2}-\d{2}$/.test(row.as_of)) continue;
      out[row.slot] = { value: row.value, as_of: row.as_of, origin: 'file',
        record_ref: `dataroom:${row.file_uid}:v${row.file_version}:p${row.page ?? 0}` };
    }
    return out;
  },
};

// ─────────────────────────────────────────────────────────────── AI-native

/**
 * #3876 (S1, 2026-11-04): the slots the AI-native templates' tiles bind to
 * (TPL-01 to 12, `templateLibrary.ts` AI_TILES) that no store holds yet. Each
 * reads Not recorded, never 0 and never a model's guess, until a record holds
 * it; the stores they need are filed by S1 (D3876). No read runs.
 */
const aiNative: Adapter = {
  id: 'ai_native', area: 'grow', module: 'Grow › Revenue and traction', href: q('/grow/revenue-and-traction'),
  slots: [
    { key: 'validate.pilots', label: 'Pilots', unit: 'count', area: 'validate', module: 'Validate › Demand signals', href: q('/validate/demand-signals') },
    { key: 'validate.tasks_without_correction', label: 'Tasks completed without a correction', unit: 'percent', area: 'validate', module: 'Validate › Demand signals', href: q('/validate/demand-signals') },
    { key: 'grow.active_accounts', label: 'Active accounts', unit: 'count' },
    { key: 'grow.runs_per_week', label: 'Runs a week', unit: 'count' },
    { key: 'grow.accepted_without_edits', label: 'Accepted without edits', unit: 'percent' },
    { key: 'grow.cac', label: 'CAC', unit: 'usd' },
    { key: 'grow.ltv', label: 'LTV', unit: 'usd' },
    { key: 'grow.compute_per_customer', label: 'Compute per customer', unit: 'usd' },
    { key: 'grow.gross_margin', label: 'Gross margin', unit: 'percent' },
    { key: 'grow.gross_margin_after_compute', label: 'Gross margin after compute', unit: 'percent' },
  ],
  async read() { return {}; },
};

export const DECK_SOURCES: Adapter[] = [
  interviews, painThemes, claims, demand, competitors,
  mustHaves, roadmap, github, shipping,
  round, capTable, useOfFunds, narrative,
  revenue, mercury, updates, product, pipeline,
  team, notionSource, googleSource, scoring, dataroom,
  // #3876: the AI-native templates' tiles, Not recorded until a store holds them.
  aiNative,
  // D1520 (#3772): market size, the competition table, round terms, use of funds by section, the projection, the narrative's words.
  ...RECORD_SOURCES,
];

/** A short, stable hash of what a binding saw: same value, same date, same record. */
export async function snapshotHash(sourceKey: string, recordRef: string | null, value: unknown, asOf: string | null): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify([sourceKey, recordRef, value ?? null, asOf]));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest.slice(0, 12), (b) => b.toString(16).padStart(2, '0')).join('');
}

export type Coverage = {
  slots: number;
  filled: number;
  by_grade: Record<(typeof GRADES)[number], number>;
  not_recorded: number;
  unreadable: number;
};

/** Counts only record-filled slots; a withheld slot is not a slot for this reader. */
export function coverageOf(items: SourceItem[]): Coverage {
  const by_grade = { Measured: 0, Reviewed: 0, Sourced: 0, Stated: 0, Projected: 0 };
  let not_recorded = 0;
  let unreadable = 0;
  for (const it of items) {
    if (it.state === 'withheld') continue;
    if (it.state === 'recorded' && it.grade !== 'Not recorded') by_grade[it.grade] += 1;
    else if (it.state === 'unreadable') unreadable += 1;
    else not_recorded += 1;
  }
  const filled = GRADES.reduce((n, g) => n + by_grade[g], 0);
  return { slots: filled + not_recorded + unreadable, filled, by_grade, not_recorded, unreadable };
}

/**
 * Every slot of every adapter, read. Scoring slots only when `includeScoring`.
 * D1543 (#3781): `only` names the adapters to read (by id), for an element
 * that needs a few of them; the grades and snapshots are the same mapping.
 */
export async function readSources(ctx: SourceCtx, opts: { includeScoring?: boolean; only?: readonly string[] } = {}): Promise<{ items: SourceItem[]; coverage: Coverage }> {
  const items: SourceItem[] = [];
  for (const a of DECK_SOURCES) {
    if (opts.only && !opts.only.includes(a.id)) continue;
    const slots = a.slots.filter((s) => !s.optional || opts.includeScoring);
    if (!slots.length) continue;
    let got: Partial<Record<string, Read | 'withheld'>> | null;
    try { got = await a.read(ctx); } catch { got = null; }
    for (const s of slots) {
      const base = { source_key: s.key, area: s.area ?? a.area, module: s.module ?? a.module, label: s.label, unit: s.unit, href: (s.href ?? a.href)(ctx.projectId), ...(s.optional ? { optional: true } : {}) };
      const r = got?.[s.key];
      if (r === 'withheld' || r == null || r.value == null) {
        const state: SlotState = got == null ? 'unreadable' : r === 'withheld' ? 'withheld' : 'not_recorded';
        items.push({ ...base, value: null, as_of: null, grade: 'Not recorded', source: null, record_ref: null, snapshot_hash: null, state });
        continue;
      }
      const mapped = sourceAndGrade(r.origin);
      const source = mapped.source;
      // D1520: a projection is Projected whatever its origin says; it can never pass for Measured.
      const grade: Grade = a.projection ? 'Projected' : mapped.grade;
      const record_ref = r.record_ref ?? null;
      const as_of = r.as_of ?? null;
      items.push({
        ...base, value: r.value, ...(r.of != null ? { of: r.of } : {}), as_of, grade, source, record_ref,
        ...(a.projection ? { projection: { label: PROJECTION_LABEL, footnote: PROJECTION_FOOTNOTE } } : {}),
        snapshot_hash: await snapshotHash(s.key, record_ref, [r.value, r.of ?? null], as_of), state: 'recorded',
      });
    }
  }
  return { items, coverage: coverageOf(items) };
}

/** Every binding a version's slides carry, with where it sits. */
export function bindingsOf(slides: unknown): Array<{ slide: number; field: string | null; binding: Binding }> {
  const out: Array<{ slide: number; field: string | null; binding: Binding }> = [];
  const ok = (b: any): b is Binding => b && typeof b === 'object' && typeof b.source_key === 'string' && b.source_key.length > 0;
  (Array.isArray(slides) ? slides : []).forEach((s: any, i) => {
    if (ok(s?.binding)) out.push({ slide: i, field: null, binding: s.binding });
    for (const f of Array.isArray(s?.fields) ? s.fields : []) if (ok(f?.binding)) out.push({ slide: i, field: String(f.key ?? ''), binding: f.binding });
    for (const [j, b] of (Array.isArray(s?.blocks) ? s.blocks : []).entries()) {
      if (ok(b?.binding)) out.push({ slide: i, field: `block:${j}`, binding: b.binding });
      // D898: a chart binds each of its series.
      for (const [k, sr] of (Array.isArray(b?.series) ? b.series : []).entries()) if (ok(sr?.binding)) out.push({ slide: i, field: `block:${j}:series:${k}`, binding: sr.binding });
    }
  });
  return out;
}

export type RefreshRow = {
  slide: number;
  field: string | null;
  source_key: string;
  bound: { as_of: string | null; grade: string | null; snapshot_hash: string | null };
  /** `stale`: the store holds a different value now; `gone`: it holds none; `unknown`: it could not be read for this reader. */
  state: 'fresh' | 'stale' | 'gone' | 'unknown';
  current: SourceItem | null;
};

/** Compares each binding's snapshot with its store; writes nothing. */
export function compareBindings(bindings: ReturnType<typeof bindingsOf>, items: SourceItem[]): RefreshRow[] {
  const byKey = new Map(items.map((it) => [it.source_key, it]));
  return bindings.map(({ slide, field, binding }) => {
    const cur = byKey.get(binding.source_key) ?? null;
    const recorded = cur && cur.state === 'recorded' ? cur : null;
    const state = !recorded ? (cur?.state === 'unreadable' || cur?.state === 'withheld' ? 'unknown' : 'gone')
      : recorded.snapshot_hash === (binding.snapshot_hash ?? null) ? 'fresh' : 'stale';
    return {
      slide, field, source_key: binding.source_key,
      bound: { as_of: binding.as_of ?? null, grade: binding.grade ?? null, snapshot_hash: binding.snapshot_hash ?? null },
      state, current: cur,
    };
  });
}
