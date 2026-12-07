/**
 * D659 — the Validate cycle's reads: four figures, six cards, six record
 * tables. Mounted by `routes/cycle_validate.ts` at `/api/cycles/validate`.
 *
 * EVERY CARD READS ITS OWN STORES AND FAILS ON ITS OWN. Each card below is a
 * function of `(ctx)` that loads exactly the rows it draws, with no `.catch`
 * that would turn a failed read into an empty one: a throw reaches
 * `safeCard`, which makes that card `unreadable` and leaves the other five
 * as they are. The loaders the older pages use swallow errors (an empty pain
 * map rather than a broken one); this file asks them for `strict` reads.
 *
 * NOTHING IS STORED. Counts, statuses, shares, trends and the `next` line are
 * all computed here from records, the way `routes/founder_validate.ts`
 * computes its board. `next` names a number it counted, never a template.
 *
 * THE SPIN-OUT LAB READS THROUGH THE SAME FUNCTIONS. A Lab venture is an
 * ordinary `projects` row; its interviews, waitlist and pain groups are the
 * rows below. `labDiscovery` is the Lab discovery page's own funnel,
 * readiness and claim counts, moved here so the cycle read and the Lab page
 * give one answer (`frontend/src/lib/labDiscovery.js` is the page's copy and
 * the test holds the two equal).
 */
import type { Env } from '../types';
import { consentRequired } from './channels/types';
import {
  safeCard, safeFigure, seriesState, countState, PAGE_SIZE, pageNumber,
  type Card, type CardState, type Figure,
} from './cycleCards';
import {
  loadPainGroupModel, getPainGroupsView, normPhrase, resolvePhrase, safeParseStrings, severityLevel,
  type PainGroupModel, type PainGroupsView, type PainSeverityLevel,
} from './painGroups';
import { evidenceFor, verdictFor, laneFor, v1StateFor, VALIDATION_BAR } from '../routes/_founder_validate_helpers';
import {
  changedWithin, historyChangesAvailable, loadVerdictHistory, movedWithin, observationAt,
  parseObserved, recordVerdictChanges, RECENTLY_MOVED_DAYS,
} from './verdictHistory';
import { experimentsPart } from './validateExperiments';
import { seedSegmentFromIcp, WAITLIST_TARGET_KEY } from './validateWriters';
import { claimFills } from './fills/provenance';
import { currentMarketFigures, marketFigureHistory, type MarketFigureRow } from './marketFigures';
import { verdictCard, decisionRecords, DECISION_COLUMNS, DECISION_FILTERS, DECISION_SORTS } from './verdict';
import { likeNeedle } from '../util/likeSearch';

export const CYCLE = 'validate';
export const QUESTION = 'Is this worth building?';

// D690 decision 10: each list's title is the canvas's (CO:611-616). D685 §5.4
// named the interviews first; the other five follow it.
export const MODULES = [
  { slug: 'problem-discovery', name: 'Problem discovery', records_title: 'Pain themes' },
  { slug: 'customer-research', name: 'Customer research', records_title: 'Interviews' },
  { slug: 'ideal-customer-profile', name: 'Ideal customer profile', records_title: 'Segments' },
  { slug: 'market-intelligence', name: 'Market intelligence', records_title: 'Competitors tracked' },
  { slug: 'demand-signals', name: 'Demand and urgency signals', records_title: 'Signals' },
  { slug: 'experiments', name: 'Experiments and evidence', records_title: 'Hypotheses' },
  // D693 (#1704): Verdict is Validate's seventh module (board MV7).
  { slug: 'verdict', name: 'Verdict', records_title: 'Decisions' },
] as const;
export type ModuleSlug = (typeof MODULES)[number]['slug'];

/** The Lab's own gate, as `SpinoutLabDiscoveryPage` applies it. */
export const LAB_MIN_INTERVIEWS = 3;

/**
 * `canWrite` is the viewer's write gate (D690 decision 16). It is optional and
 * reads as false when absent, so a caller that builds its own `Ctx` (the MCP
 * context tool) gets no writer-only part.
 */
export type Ctx = { env: Env; projectId: number; today: string; canWrite?: boolean };

const href = (ctx: Ctx, slug: string) => `/validate/${slug}?project=${ctx.projectId}`;
/** D685 §5.4 — the setup modal's own route. */
const recordHref = (ctx: Ctx) => `/validate/record?project=${ctx.projectId}`;
/**
 * D6010 (#6010) — the market sizing tool, opened from Market intelligence for
 * this venture. Every step the market card names (a figure, a competitor, the
 * positioning map) is done there; the module page itself has no control for them.
 */
const sizingHref = (ctx: Ctx) => `/validate/market-intelligence/sizing?project=${ctx.projectId}`;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** `YYYY-MM-DD` `n` days before `today`. */
export function daysBefore(today: string, n: number): string {
  const t = Date.parse(`${today}T00:00:00Z`) - n * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// Loaders — strict: a failed read throws
// ---------------------------------------------------------------------------

export type InterviewRow = {
  id: number;
  interviewee_name: string | null;
  interviewee_role: string | null;
  interviewee_company: string | null;
  interview_date: string | null;
  icp_fit: string | null;
  quote_consent: number | null;
  pains_json: string | null;
  hypotheses_json: string | null;
  notes: string | null;
  stage: string | null;
  segment_id: number | null;
  invited_at: string | null;
  booked_at: string | null;
  done_at: string | null;
  channel: string | null;
  created_at: string | null;
};

export async function loadInterviews(ctx: Ctx): Promise<InterviewRow[]> {
  const res = await ctx.env.DB.prepare(
    `SELECT id, interviewee_name, interviewee_role, interviewee_company, interview_date,
            icp_fit, quote_consent, pains_json, hypotheses_json, notes,
            stage, segment_id, invited_at, booked_at, done_at, channel, created_at
       FROM discovery_interviews WHERE project_id = ? AND kind = 'interview' ORDER BY id`,
  ).bind(ctx.projectId).all<InterviewRow>();
  return res.results || [];
}

/**
 * HELD MEANS A CONVERSATION THAT HAPPENED. An interview with no `stage` was
 * logged before migration 440 gave it one, and the log form records a
 * conversation after it took place — so it reads as `done`. A lead, an
 * invitation or a booking is not an interview yet.
 */
export const isHeld = (iv: { stage: string | null }) => iv.stage == null || iv.stage === 'done';

/** The day a held interview took place, as the record states it. */
export function heldDate(iv: { done_at: string | null; interview_date: string | null; created_at: string | null }): string | null {
  const d = (iv.done_at || '').slice(0, 10) || String(iv.interview_date || '').trim().slice(0, 10) || (iv.created_at || '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null;
}

export async function loadSeverities(ctx: Ctx) {
  const res = await ctx.env.DB.prepare(
    `SELECT s.interview_id, s.phrase_norm, s.severity
       FROM interview_pain_severities s
       JOIN discovery_interviews i ON i.id = s.interview_id
      WHERE i.project_id = ? AND i.kind = 'interview'`,
  ).bind(ctx.projectId).all<{ interview_id: number; phrase_norm: string; severity: string }>();
  return res.results || [];
}

export type HypRow = {
  id: number; code: string; claim: string; sort_order: number; retired_at: string | null;
  sprint: string | null; owner_user_id: number | null; owner_name: string | null;
  inconclusive_at: string | null; updated_at: string | null;
};
export type LinkRow = { id: number; hypothesis_id: number; pain_group_id: number; direction: string; strength: string | null; created_at: string | null };

/**
 * The venture's open claims, or (D690 decision 10) its retired ones, which
 * only Experiments' `status:retired` filter asks for. Never both at once.
 */
export async function loadHypotheses(ctx: Ctx, which: 'open' | 'retired' = 'open'): Promise<{ hyps: HypRow[]; links: LinkRow[] }> {
  const hyps = await ctx.env.DB.prepare(
    `SELECT h.id, h.code, h.claim, h.sort_order, h.retired_at, h.sprint, h.owner_user_id,
            u.name AS owner_name, h.inconclusive_at, h.updated_at
       FROM hypotheses h LEFT JOIN users u ON u.id = h.owner_user_id
      WHERE h.project_id = ? AND ((? = 'open' AND h.retired_at IS NULL) OR (? = 'retired' AND h.retired_at IS NOT NULL))
      ORDER BY h.sort_order, h.id`,
  ).bind(ctx.projectId, which, which).all<HypRow>();
  const links = await ctx.env.DB.prepare(
    `SELECT l.id, l.hypothesis_id, l.pain_group_id, l.direction, l.strength, l.created_at
       FROM hypothesis_pain_links l JOIN hypotheses h ON h.id = l.hypothesis_id
      WHERE h.project_id = ? AND ((? = 'open' AND h.retired_at IS NULL) OR (? = 'retired' AND h.retired_at IS NOT NULL))`,
  ).bind(ctx.projectId, which, which).all<LinkRow>();
  return { hyps: hyps.results || [], links: links.results || [] };
}

// ---------------------------------------------------------------------------
// Pain themes, on three severity levels
// ---------------------------------------------------------------------------

export type Theme = {
  key: string;
  title: string;
  group_id: number | null;
  mentions: number;
  severe: number;
  real: number;
  mild: number;
  /** The level most interviews gave it; `null` when none judged it. */
  severity: PainSeverityLevel | null;
  first_mention: string | null;
  last_30d: number;
  prior_30d: number;
  supports: string[];
  /** D6006: the hypothesis codes this theme contradicts, beside `supports`. */
  contradicts: string[];
  /** D6006: each wording an interview said that lands here, once per interview and wording (`mentions` counts interviews). */
  phrases: number;
  /**
   * D6006: who said it, among the interviews counted in `mentions`. Distinct interviewee names and companies,
   * and how many of those interviews recorded none. `null` when not one of them recorded a name (or a company).
   */
  people: number | null;
  organisations: number | null;
  people_unrecorded: number;
  organisations_unrecorded: number;
};

/**
 * The pain map's themes, counted the way `painGroups.analyzePains` counts
 * them — one interview counts once per theme however many ways it named it —
 * with a severity split on Severe / Real / Mild instead of need / nice.
 */
export function themesOf(
  interviews: InterviewRow[],
  model: PainGroupModel,
  severities: Array<{ interview_id: number; phrase_norm: string; severity: string }>,
  today: string,
  supportsByGroup: Map<number, string[]> = new Map(),
  contradictsByGroup: Map<number, string[]> = new Map(),
): Theme[] {
  const sevBy = new Map<string, string>();
  for (const r of severities) sevBy.set(`${r.interview_id}\u0000${r.phrase_norm}`, r.severity);
  const cut30 = daysBefore(today, 30);
  const cut60 = daysBefore(today, 60);
  type Acc = { key: string; title: string; groupId: number | null; ivs: Set<number>; lv: Record<PainSeverityLevel, Set<number>>; first: string | null; recent: Set<number>; prior: Set<number>;
    phrases: number; people: Set<string>; orgs: Set<string>; noPerson: number; noOrg: number };
  const who = (v: string | null | undefined) => String(v ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  const acc = new Map<string, Acc>();
  for (const iv of interviews) {
    const seen = new Set<string>();
    const said = new Set<string>();
    const d = heldDate(iv);
    for (const phrase of safeParseStrings(iv.pains_json)) {
      const display = phrase.trim();
      const norm = normPhrase(display);
      if (!norm) continue;
      const r = resolvePhrase(norm, display, model);
      let a = acc.get(r.key);
      if (!a) {
        a = { key: r.key, title: r.title, groupId: r.groupId, ivs: new Set(), lv: { severe: new Set(), real: new Set(), mild: new Set() }, first: null, recent: new Set(), prior: new Set(),
          phrases: 0, people: new Set(), orgs: new Set(), noPerson: 0, noOrg: 0 };
        acc.set(r.key, a);
      }
      if (!said.has(norm)) { said.add(norm); a.phrases += 1; }
      if (!seen.has(r.key)) {
        seen.add(r.key);
        a.ivs.add(iv.id);
        const person = who(iv.interviewee_name), org = who(iv.interviewee_company);
        if (person) a.people.add(person); else a.noPerson += 1;
        if (org) a.orgs.add(org); else a.noOrg += 1;
        if (d) {
          if (a.first == null || d < a.first) a.first = d;
          if (d > cut30 && d <= today) a.recent.add(iv.id);
          else if (d > cut60 && d <= cut30) a.prior.add(iv.id);
        }
      }
      const level = severityLevel(sevBy.get(`${iv.id}\u0000${norm}`));
      if (level) a.lv[level].add(iv.id);
    }
  }
  return [...acc.values()].map((a) => {
    const severe = a.lv.severe.size; const real = a.lv.real.size; const mild = a.lv.mild.size;
    const top = Math.max(severe, real, mild);
    const severity: PainSeverityLevel | null = top === 0 ? null : severe === top ? 'severe' : real === top ? 'real' : 'mild';
    return {
      key: a.key, title: a.title, group_id: a.groupId, mentions: a.ivs.size,
      severe, real, mild, severity, first_mention: a.first,
      last_30d: a.recent.size, prior_30d: a.prior.size,
      supports: a.groupId != null ? (supportsByGroup.get(a.groupId) || []) : [],
      contradicts: a.groupId != null ? (contradictsByGroup.get(a.groupId) || []) : [],
      phrases: a.phrases,
      people: a.people.size ? a.people.size : null,
      organisations: a.orgs.size ? a.orgs.size : null,
      people_unrecorded: a.noPerson,
      organisations_unrecorded: a.noOrg,
    };
  }).sort((x, y) => y.mentions - x.mentions || x.title.localeCompare(y.title));
}

// ---------------------------------------------------------------------------
// Claims
// ---------------------------------------------------------------------------

/** D4586 v2 adds `contested`: the bar is met and the contradiction is material. Its lane is Testing. */
export const CLAIM_STATUSES = ['untested', 'testing', 'supported', 'contested', 'refuted', 'inconclusive', 'not_recorded'] as const;
export type ClaimStatus = (typeof CLAIM_STATUSES)[number];

export type Claim = {
  id: number; code: string; claim: string; status: ClaimStatus;
  evidence: number; strength: string | null; sprint: string | null;
  owner: string | null; updated_at: string | null;
  supporting: number; contradicting: number; fit_unrecorded: number;
  /**
   * D4586 coverage, beside the direction counts and never part of the status: interviews touching both directions,
   * distinct interviews touching the claim, and the distinct interviewees and organizations behind them (null: not
   * recorded on every one).
   */
  both: number; interviews: number; interviewees: number | null; organizations: number | null;
  /** The same evidence under v1, which the verdict history reads to tell a method change from new evidence (D4586 § 6). */
  v1: { verdict: string | null; lane: string };
  /** The founder's Inconclusive mark, which `history:last_week` dates. */
  inconclusive_at: string | null;
  links: LinkRow[];
  /** The board's verdict and lane, which the verdict history records (D704 decision 7). */
  verdict: string | null;
  lane: string;
};

const STRENGTH_RANK: Record<string, number> = { anecdote: 1, pattern: 2, measured: 3 };

/**
 * One status per claim. Supported and Refuted are the founder board's own
 * computed verdict; a founder's Inconclusive mark sits under them, so a
 * claim the evidence later decides leaves Inconclusive by itself. A claim
 * whose deciding interviews have no ICP fit recorded is `not_recorded`.
 */
export function claimsOf(hyps: HypRow[], links: LinkRow[], interviews: InterviewRow[], model: PainGroupModel): Claim[] {
  // The founder board's own hop: phrase → alias → group (`loadEvidenceBase`).
  const ivGroups = interviews.map((iv) => {
    const groups = new Set<number>();
    for (const p of safeParseStrings(iv.pains_json)) {
      const gid = model.aliasByNorm.get(normPhrase(p));
      if (gid) groups.add(gid);
    }
    return { icp_fit: iv.icp_fit, groups, name: iv.interviewee_name, company: iv.interviewee_company };
  });
  const linksBy = new Map<number, LinkRow[]>();
  for (const l of links) {
    if (!linksBy.has(l.hypothesis_id)) linksBy.set(l.hypothesis_id, []);
    linksBy.get(l.hypothesis_id)!.push(l);
  }
  return hyps.map((h) => {
    const ls = linksBy.get(h.id) || [];
    const e = evidenceFor(ls, ivGroups);
    const verdict = verdictFor(e);
    const lane = laneFor(verdict, e);
    const status = statusOf(verdict, lane, Boolean(h.inconclusive_at));
    let strength: string | null = null;
    for (const l of ls) {
      if (l.strength && (strength == null || (STRENGTH_RANK[l.strength] || 0) > (STRENGTH_RANK[strength] || 0))) strength = l.strength;
    }
    return {
      id: Number(h.id), code: h.code, claim: h.claim, status,
      evidence: e.supporting + e.contradicting, strength, sprint: h.sprint,
      owner: h.owner_name ?? null, updated_at: h.updated_at,
      supporting: e.supporting, contradicting: e.contradicting, fit_unrecorded: e.fitUnrecorded,
      both: e.both ?? 0, interviews: e.interviews ?? 0, interviewees: e.interviewees ?? null, organizations: e.organizations ?? null,
      v1: v1StateFor(e),
      inconclusive_at: h.inconclusive_at, links: ls, verdict, lane,
    };
  });
}

/**
 * A claim's status from its verdict and lane (D690 decision 16), so a past
 * observation in the verdict history reads in today's words. `inconclusive`
 * is the founder's mark, which sits under a decided verdict. `contested`
 * (D4586 v2) sits above it too: it is what the interviews show, and the
 * founder's mark cannot hide a material contradiction.
 */
export function statusOf(verdict: string | null, lane: string, inconclusive: boolean): ClaimStatus {
  return verdict === 'validated' ? 'supported'
    : verdict === 'invalidated' ? 'refuted'
      : verdict === 'contested' ? 'contested'
      : inconclusive ? 'inconclusive'
        : lane === 'none' ? 'untested'
          : lane === 'testing' ? 'testing'
            : 'not_recorded';
}

/** The Lab page's per-interview claims: `hypotheses_json` items by status. */
export function interviewClaimsOf(interviews: Array<{ hypotheses_json?: string | null; hypotheses?: unknown }>) {
  let total = 0; let validated = 0; let invalidated = 0;
  for (const iv of interviews) {
    const items = Array.isArray(iv.hypotheses) ? iv.hypotheses : safeParseJsonArray(iv.hypotheses_json);
    for (const h of items as any[]) {
      total += 1;
      if (h?.status === 'validated') validated += 1;
      if (h?.status === 'invalidated') invalidated += 1;
    }
  }
  return { total, validated, invalidated, inconclusive: total - validated - invalidated };
}

function safeParseJsonArray(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (typeof raw !== 'string' || !raw) return [];
  try { const v = JSON.parse(raw); return Array.isArray(v) ? v : []; } catch { return []; }
}

// ---------------------------------------------------------------------------
// The Spin-Out Lab's discovery figures, generalised
// ---------------------------------------------------------------------------

/**
 * `SpinoutLabDiscoveryPage`'s funnel, four-item readiness and claim counts,
 * computed from the same three reads the page makes: the interviews, the
 * customer waitlist (`audience = 'customer'`, as the page's waitlist route
 * filters) and the pain-group view. Kept line for line with
 * `frontend/src/lib/labDiscovery.js`; `cycle_validate_d659.test.ts` feeds both
 * the same rows and requires the same answer.
 */
export function labDiscovery(
  interviews: Array<{ pains_json?: string | null; hypotheses_json?: string | null; notes?: string | null }>,
  signups: Array<{ crm_status: string | null }>,
  painData: PainGroupsView | null,
  minInterviews: number = LAB_MIN_INTERVIEWS,
) {
  const ivs = interviews.map((iv) => ({ pains: safeParseJsonArray(iv.pains_json), hyps: safeParseJsonArray(iv.hypotheses_json), notes: iv.notes }));
  const claims = interviewClaimsOf(interviews);
  const painRows = [
    ...(painData?.groups || []).map((g: any) => ({ count: Number(g.count ?? 0) || 0 })),
    ...(painData?.ungrouped || []).map((u: any) => ({ count: Number(u.count) || 0 })),
  ].filter((p) => p.count > 0);
  const distinctPains = painRows.length
    || new Set(ivs.flatMap((iv) => iv.pains.map((p) => String(p).trim().toLowerCase()).filter(Boolean))).size;
  const contacted = signups.filter((s) => s.crm_status && s.crm_status !== 'new').length;
  const painConfirmed = ivs.filter((iv) => iv.pains.length > 0).length;
  const solutionFit = ivs.filter((iv) => iv.hyps.some((h: any) => h?.status === 'validated')).length;
  const reached = signups.length + ivs.length;
  const funnel = [
    { label: 'Reached', sub: 'Leads + interviews', n: reached },
    { label: 'Engaged', sub: 'Contacted or interviewed', n: contacted + ivs.length },
    { label: 'Pain confirmed', sub: 'Interviews with a logged pain', n: painConfirmed },
    { label: 'Solution-fit', sub: 'A hypothesis validated', n: solutionFit },
  ].map((f) => ({ ...f, pct: reached ? Math.round((f.n / reached) * 100) : 0 }));
  const notesCount = ivs.filter((iv) => (iv.notes || '').trim().length > 0).length;
  const readiness = [
    { label: `Minimum ${minInterviews} interviews logged`, ok: ivs.length >= minInterviews },
    { label: 'Top 3 pain points identified', ok: distinctPains >= 3 },
    { label: 'Notes attached to every interview', ok: ivs.length > 0 && notesCount === ivs.length },
    { label: 'At least one hypothesis validated', ok: claims.validated > 0 },
  ];
  return { hypotheses: claims, distinct_pains: distinctPains, funnel, readiness, notes_count: notesCount };
}

// ---------------------------------------------------------------------------
// Figures
// ---------------------------------------------------------------------------

/** A sparkline is drawn only through three or more recorded points. */
const sparkOrNone = (points: number[]) => (seriesState(points) === 'ok' ? points : []);

async function interviewsFigure(ctx: Ctx): Promise<Figure> {
  return safeFigure({ key: 'interviews_this_month', label: 'Interviews this month', unit: 'interviews', source: 'discovery_interviews' }, async () => {
    // Bucketed in SQL from the day each held interview took place.
    const row = await ctx.env.DB.prepare(
      `WITH held AS (
         SELECT COALESCE(substr(done_at, 1, 10), NULLIF(trim(interview_date), ''), substr(created_at, 1, 10)) AS d
           FROM discovery_interviews
          WHERE project_id = ? AND kind = 'interview' AND (stage IS NULL OR stage = 'done'))
       SELECT COUNT(*) AS total,
              SUM(CASE WHEN substr(d, 1, 7) = substr(?, 1, 7) AND d <= ? THEN 1 ELSE 0 END) AS this_month,
              SUM(CASE WHEN d > date(?, '-30 days') AND d <= ? THEN 1 ELSE 0 END) AS last30,
              SUM(CASE WHEN d > date(?, '-60 days') AND d <= date(?, '-30 days') THEN 1 ELSE 0 END) AS prior30
         FROM held`,
    ).bind(ctx.projectId, ctx.today, ctx.today, ctx.today, ctx.today, ctx.today, ctx.today)
      .first<{ total: number; this_month: number | null; last30: number | null; prior30: number | null }>();
    const weeks = await weeklyHeld(ctx, 8);
    const total = Number(row?.total ?? 0);
    if (total === 0) {
      return { value: null, delta_30d: null, spark: [], state: 'empty', as_of: ctx.today, reason: 'No interview logged yet' };
    }
    return {
      value: Number(row?.this_month ?? 0),
      delta_30d: Number(row?.last30 ?? 0) - Number(row?.prior30 ?? 0),
      spark: sparkOrNone(weeks),
      state: 'ok', as_of: ctx.today, reason: null,
    };
  });
}

/** Held interviews per week, oldest first, the last `n` weeks — in SQL. */
async function weeklyHeld(ctx: Ctx, n: number): Promise<number[]> {
  const res = await ctx.env.DB.prepare(
    `WITH held AS (
       SELECT COALESCE(substr(done_at, 1, 10), NULLIF(trim(interview_date), ''), substr(created_at, 1, 10)) AS d
         FROM discovery_interviews
        WHERE project_id = ? AND kind = 'interview' AND (stage IS NULL OR stage = 'done'))
     SELECT CAST((julianday(?) - julianday(d)) / 7 AS INTEGER) AS wk, COUNT(*) AS n
       FROM held
      WHERE julianday(d) <= julianday(?) AND julianday(?) - julianday(d) < ? * 7
      GROUP BY wk`,
  ).bind(ctx.projectId, ctx.today, ctx.today, ctx.today, n).all<{ wk: number; n: number }>();
  const out = new Array(n).fill(0);
  for (const r of res.results || []) {
    const wk = Number(r.wk);
    if (wk >= 0 && wk < n) out[n - 1 - wk] = Number(r.n);
  }
  return out;
}

/**
 * Waitlist sign-ups per week, oldest first, the last `n` weeks — in SQL.
 *
 * D690 decision 7 (#1692) — TWO STORES, EACH ROW ONCE. A customer who signed
 * up themselves is a `waitlist_signups` row (customer audience); a sign-up
 * the founder recorded by hand is a `demand_signals` row of kind `waitlist`,
 * counted once it is confirmed or counted. The bar and the "Waitlist sign-ups"
 * figure read both.
 */
export async function weeklySignups(ctx: Ctx, n: number): Promise<{ weeks: number[]; total: number; last30: number }> {
  const res = await ctx.env.DB.prepare(
    `SELECT CAST((julianday(?) - julianday(d)) / 7 AS INTEGER) AS wk, COUNT(*) AS n
       FROM (SELECT substr(created_at, 1, 10) AS d FROM waitlist_signups
              WHERE project_id = ? AND (audience IS NULL OR audience = 'customer')
             UNION ALL
             SELECT substr(signal_date, 1, 10) AS d FROM demand_signals
              WHERE project_id = ? AND kind = 'waitlist' AND status IN ('confirmed', 'counted'))
      WHERE julianday(d) <= julianday(?) AND julianday(?) - julianday(d) < ? * 7
      GROUP BY wk`,
  ).bind(ctx.today, ctx.projectId, ctx.projectId, ctx.today, ctx.today, n).all<{ wk: number; n: number }>();
  const tot = await ctx.env.DB.prepare(
    `SELECT COUNT(*) AS total, SUM(CASE WHEN d > date(?, '-30 days') THEN 1 ELSE 0 END) AS last30
       FROM (SELECT substr(created_at, 1, 10) AS d FROM waitlist_signups
              WHERE project_id = ? AND (audience IS NULL OR audience = 'customer')
             UNION ALL
             SELECT substr(signal_date, 1, 10) AS d FROM demand_signals
              WHERE project_id = ? AND kind = 'waitlist' AND status IN ('confirmed', 'counted'))`,
  ).bind(ctx.today, ctx.projectId, ctx.projectId).first<{ total: number; last30: number | null }>();
  const weeks = new Array(n).fill(0);
  for (const r of res.results || []) {
    const wk = Number(r.wk);
    if (wk >= 0 && wk < n) weeks[n - 1 - wk] = Number(r.n);
  }
  return { weeks, total: Number(tot?.total ?? 0), last30: Number(tot?.last30 ?? 0) };
}

/** Running total at the end of each week, from per-week additions and the total now. */
function cumulative(weeks: number[], totalNow: number): number[] {
  const out = new Array(weeks.length).fill(0);
  let running = totalNow;
  for (let i = weeks.length - 1; i >= 0; i -= 1) {
    out[i] = running;
    running -= weeks[i];
  }
  return out;
}

async function painThemesFigure(ctx: Ctx): Promise<Figure> {
  return safeFigure({ key: 'pain_themes', label: 'Pain themes', unit: 'themes', source: 'discovery_interviews · pain_groups' }, async () => {
    const [interviews, model, sev] = await Promise.all([loadInterviews(ctx), loadPainGroupModel(ctx.env, ctx.projectId, { strict: true }), loadSeverities(ctx)]);
    const themes = themesOf(interviews, model, sev, ctx.today);
    if (themes.length === 0) {
      return { value: null, delta_30d: null, spark: [], state: 'empty', as_of: ctx.today, reason: 'No pain logged yet' };
    }
    const cut30 = daysBefore(ctx.today, 30);
    const ends = Array.from({ length: 8 }, (_, i) => daysBefore(ctx.today, (7 - i) * 7));
    const spark = ends.map((end) => themes.filter((t) => t.first_mention != null && t.first_mention <= end).length);
    return {
      value: themes.length,
      delta_30d: themes.filter((t) => t.first_mention != null && t.first_mention > cut30).length,
      spark: sparkOrNone(spark), state: 'ok', as_of: ctx.today, reason: null,
    };
  });
}

async function hypothesesFigure(ctx: Ctx): Promise<Figure> {
  return safeFigure({ key: 'hypotheses_supported', label: 'Hypotheses supported', unit: 'supported', source: 'hypotheses' }, async () => {
    const [{ hyps, links }, interviews, model] = await Promise.all([loadHypotheses(ctx), loadInterviews(ctx), loadPainGroupModel(ctx.env, ctx.projectId, { strict: true })]);
    if (hyps.length > 0) {
      const claims = claimsOf(hyps, links, interviews, model);
      const supported = claims.filter((c) => c.status === 'supported').length;
      // The change over 30 days needs to know what was supported 30 days ago,
      // which only the verdict history records — and only from the day it
      // started. Before that it is not recorded, not zero.
      const history = await ctx.env.DB.prepare(
        `SELECT hypothesis_id, lane, observed_at FROM hypothesis_verdict_history
          WHERE project_id = ? ORDER BY observed_at, id`,
      ).bind(ctx.projectId).all<{ hypothesis_id: number; lane: string; observed_at: string }>();
      const obs = history.results || [];
      const cutoff = daysBefore(ctx.today, 30);
      const covered = obs.length > 0 && obs[0].observed_at.slice(0, 10) <= cutoff;
      const supportedAt = (day: string) => {
        const latest = new Map<number, string>();
        for (const o of obs) if (o.observed_at.slice(0, 10) <= day) latest.set(Number(o.hypothesis_id), o.lane);
        return [...latest.values()].filter((l) => l === 'validated').length;
      };
      return {
        value: supported, unit: `of ${claims.length}`,
        delta_30d: covered ? supported - supportedAt(cutoff) : null,
        spark: covered ? sparkOrNone(Array.from({ length: 8 }, (_, i) => supportedAt(daysBefore(ctx.today, (7 - i) * 7)))) : [],
        state: 'ok', as_of: ctx.today,
        reason: covered ? null : 'The change over 30 days is not recorded: verdict history starts later',
      };
    }
    // No project-level claim yet: the Lab's per-interview claims are the record.
    const lab = interviewClaimsOf(interviews);
    if (lab.total > 0) {
      return {
        value: lab.validated, unit: `of ${lab.total}`, delta_30d: null, spark: [], state: 'ok', as_of: ctx.today,
        reason: 'Counted from the claims logged on each interview; no history of them is recorded',
      };
    }
    return { value: null, delta_30d: null, spark: [], state: 'empty', as_of: ctx.today, reason: 'No hypothesis written yet' };
  });
}

async function waitlistFigure(ctx: Ctx): Promise<Figure> {
  return safeFigure({ key: 'waitlist_signups', label: 'Waitlist sign-ups', unit: 'sign-ups', source: 'waitlist_signups' }, async () => {
    const { weeks, total, last30 } = await weeklySignups(ctx, 8);
    if (total === 0) {
      return { value: null, delta_30d: null, spark: [], state: 'empty', as_of: ctx.today, reason: 'No waitlist sign-up yet' };
    }
    return { value: total, delta_30d: last30, spark: sparkOrNone(cumulative(weeks, total)), state: 'ok', as_of: ctx.today, reason: null };
  });
}

export async function figures(ctx: Ctx): Promise<Figure[]> {
  return Promise.all([interviewsFigure(ctx), painThemesFigure(ctx), hypothesesFigure(ctx), waitlistFigure(ctx)]);
}

// ---------------------------------------------------------------------------
// Cards
// ---------------------------------------------------------------------------

type CardBody = Omit<Card, 'slug' | 'name' | 'range' | 'caption'>;
const meta = (slug: ModuleSlug, range: string, caption: string, source: string) => ({
  slug, name: MODULES.find((m) => m.slug === slug)!.name, range, caption, source,
});

export async function problemDiscoveryCard(ctx: Ctx): Promise<Card> {
  return safeCard(meta('problem-discovery', 'All time', 'Pain themes by how many interviews mention each, shaded by severity.', 'Interviews and pain groups'), async (): Promise<CardBody> => {
    const [interviews, model, sev, { hyps, links }] = await Promise.all([
      loadInterviews(ctx), loadPainGroupModel(ctx.env, ctx.projectId, { strict: true }), loadSeverities(ctx), loadHypotheses(ctx),
    ]);
    const themes = themesOf(interviews, model, sev, ctx.today, supportsByGroup(hyps, links));
    if (themes.length === 0) {
      return { state: 'empty', series: null, next: { text: 'Record your first session', href: recordHref(ctx) }, reason: 'No interviews yet. Pain themes appear as interviews are logged.' };
    }
    const ungrouped = themes.filter((t) => t.group_id == null);
    const unjudged = themes.filter((t) => t.severity == null);
    const next = ungrouped.length > 0
      ? { text: `Group the ${plural(ungrouped.length, 'pain that sits', 'pains that sit')} in no theme`, href: href(ctx, 'problem-discovery') }
      : unjudged.length > 0
        ? { text: `Judge how much ${plural(unjudged.length, 'theme', 'themes')} hurt`, href: href(ctx, 'problem-discovery') }
        : null;
    return {
      state: countState(themes.length),
      series: { themes: themes.slice(0, 8).map((t) => ({ theme: t.title, mentions: t.mentions, severity: t.severity, severe: t.severe, real: t.real, mild: t.mild })), more: Math.max(0, themes.length - 8) },
      next, reason: null,
    };
  });
}

/** D6006: the open hypotheses each theme contradicts, by code. */
export const contradictsByGroup = (hyps: HypRow[], links: LinkRow[]) => supportsByGroup(hyps, links, 'contradicts');

export function supportsByGroup(hyps: HypRow[], links: LinkRow[], direction: 'supports' | 'contradicts' = 'supports'): Map<number, string[]> {
  const code = new Map(hyps.map((h) => [Number(h.id), h.code]));
  const out = new Map<number, string[]>();
  for (const l of links) {
    if (l.direction !== direction || !code.has(Number(l.hypothesis_id))) continue;
    if (!out.has(l.pain_group_id)) out.set(l.pain_group_id, []);
    out.get(l.pain_group_id)!.push(code.get(Number(l.hypothesis_id))!);
  }
  return out;
}

async function loadCustomerSignups(ctx: Ctx) {
  const res = await ctx.env.DB.prepare(
    `SELECT id, name, email, crm_status, created_at, promoted_interview_id
       FROM waitlist_signups WHERE project_id = ? AND audience = 'customer'
      ORDER BY created_at DESC, id DESC`,
  ).bind(ctx.projectId).all<{ id: number; name: string | null; email: string; crm_status: string | null; created_at: string | null; promoted_interview_id: number | null }>();
  return res.results || [];
}

/**
 * The recruiting pipeline, counted by the stage each record has REACHED.
 * Interviews carry their stage; the customer waitlist carries a CRM status
 * whose `invited` and `followed_up` are an invitation. A promoted sign-up is
 * already an interview and is counted there, once.
 */
export function pipelineOf(interviews: InterviewRow[], signups: Array<{ crm_status: string | null }>) {
  const st = (s: string | null) => (s == null ? 'done' : s);
  const done = interviews.filter((i) => st(i.stage) === 'done').length;
  const booked = done + interviews.filter((i) => i.stage === 'booked').length;
  const wlInvited = signups.filter((s) => s.crm_status === 'invited' || s.crm_status === 'followed_up').length;
  const wlNew = signups.filter((s) => s.crm_status == null || s.crm_status === 'new').length;
  const invited = booked + interviews.filter((i) => i.stage === 'invited').length + wlInvited;
  const lead = invited + interviews.filter((i) => i.stage === 'lead').length + wlNew;
  return { lead, invited, booked, done };
}

/**
 * D6001: the Stage filter's "Invited · no slot yet", the rows the card's
 * "Book the N invited leads" names. `researchRecords` filters the same rows in SQL.
 */
export const NO_SLOT = 'invited_no_slot';
export const waitingForSlot = (i: { stage: string | null; booked_at: string | null }) => i.stage === 'invited' && !i.booked_at;

export async function customerResearchCard(ctx: Ctx): Promise<Card> {
  return safeCard(meta('customer-research', 'Last 12 weeks', 'Interviews per week, beside the recruiting pipeline.', 'Interviews and the customer waitlist'), async (): Promise<CardBody> => {
    const [interviews, signups, weeks, painData] = await Promise.all([
      loadInterviews(ctx), loadCustomerSignups(ctx), weeklyHeld(ctx, 12),
      getPainGroupsView(ctx.env, ctx.projectId, { strict: true }),
    ]);
    if (interviews.length === 0 && signups.length === 0) {
      return { state: 'empty', series: null, next: { text: 'Record your first session', href: recordHref(ctx) }, reason: 'No interviews yet. Validate starts with the first conversation.' };
    }
    const funnel = pipelineOf(interviews, signups);
    const waitingSlot = interviews.filter(waitingForSlot).length;
    const newLeads = signups.filter((s) => s.crm_status == null || s.crm_status === 'new').length;
    const held = interviews.filter(isHeld).length;
    const next = waitingSlot > 0
      // D6001 (#6001): each link lands on the rows it names, the list filtered
      // to them or the Waitlist leads panel.
      ? { text: `Book the ${plural(waitingSlot, 'invited lead', 'invited leads')} with no slot yet`, href: `${href(ctx, 'customer-research')}&filter=stage:${NO_SLOT}` }
      : newLeads > 0
        ? { text: `Invite the ${plural(newLeads, 'new waitlist lead', 'new waitlist leads')}`, href: `${href(ctx, 'customer-research')}#waitlist-leads` }
        : held < LAB_MIN_INTERVIEWS
          ? { text: `Log ${plural(LAB_MIN_INTERVIEWS - held, 'more interview', 'more interviews')}`, href: href(ctx, 'customer-research') }
          : null;
    const state: CardState = seriesState(weeks);
    return {
      state: state === 'empty' ? 'too_little' : state,
      series: {
        weeks: weeks.map((n, i) => ({ week_start: daysBefore(ctx.today, (12 - i) * 7 - 1), interviews: n })),
        funnel,
        lab: labDiscovery(interviews, signups, painData),
      },
      next,
      reason: state === 'ok' ? null : `${plural(weeks.filter((w) => w > 0).length, 'week', 'weeks')} with an interview in the last 12. The chart appears at 3.`,
    };
  });
}

type SegmentRow = { id: number; name: string; source: string; updated_at: string | null; is_primary?: number | null };

export async function loadSegments(ctx: Ctx): Promise<SegmentRow[]> {
  const res = await ctx.env.DB.prepare(
    `SELECT id, name, source, updated_at, is_primary FROM customer_segments
      WHERE project_id = ? AND archived_at IS NULL ORDER BY id`,
  ).bind(ctx.projectId).all<SegmentRow>();
  return res.results || [];
}

export type SegmentSummary = {
  id: number | null; name: string; source: string | null;
  interviews: number; strong: number; partial: number; none: number; unrecorded: number;
  /** anecdote under three interviews, pattern from three; null with none. */
  evidence: 'anecdote' | 'pattern' | null;
  updated_at: string | null;
  /** D6007 (#6007): the venture's one primary ICP. */
  primary: boolean;
};

/**
 * Interviews by fit, per segment. EVIDENCE STOPS AT PATTERN: Measured needs a
 * measured signal tied to a segment, and no store links a demand signal or a
 * payment to a segment yet. Saying Measured from interview counts alone would
 * be the overclaim the canvas's own legend exists to prevent.
 */
export function segmentsOf(segments: SegmentRow[], interviews: InterviewRow[]) {
  const held = interviews.filter(isHeld);
  const summary = (id: number | null, name: string, source: string | null, updated: string | null, primary = false): SegmentSummary => {
    const ivs = held.filter((i) => (i.segment_id ?? null) === id);
    const n = ivs.length;
    return {
      id, name, source, interviews: n,
      strong: ivs.filter((i) => i.icp_fit === 'strong').length,
      partial: ivs.filter((i) => i.icp_fit === 'partial').length,
      none: ivs.filter((i) => i.icp_fit === 'none').length,
      unrecorded: ivs.filter((i) => i.icp_fit == null).length,
      evidence: n === 0 ? null : n < 3 ? 'anecdote' : 'pattern',
      updated_at: updated,
      primary,
    };
  };
  const known = new Set(segments.map((s) => Number(s.id)));
  const unassignedInterviews = held.filter((i) => i.segment_id == null || !known.has(Number(i.segment_id)));
  return {
    segments: segments.map((s) => summary(Number(s.id), s.name, s.source, s.updated_at, Number(s.is_primary) === 1)),
    unassigned: unassignedInterviews.length,
    unassignedInterviews,
  };
}

export async function icpCard(ctx: Ctx): Promise<Card> {
  return safeCard(meta('ideal-customer-profile', 'All time', 'Interviews by fit, for each segment.', 'Customer segments and interviews'), async (): Promise<CardBody> => {
    // The first segment is the founder's own confirmed ICP definition, copied
    // once (see `seedSegmentFromIcp`). Nothing else is ever written by a read.
    await seedSegmentFromIcp(ctx.env, ctx.projectId);
    const [segments, interviews] = await Promise.all([loadSegments(ctx), loadInterviews(ctx)]);
    if (segments.length === 0) {
      return { state: 'empty', series: null, next: { text: 'Start the profile', href: href(ctx, 'ideal-customer-profile') }, reason: 'No segment yet. Write who your customer is.' };
    }
    const { segments: rows, unassigned } = segmentsOf(segments, interviews);
    const assigned = rows.reduce((a, s) => a + s.interviews, 0);
    const thin = rows.filter((s) => s.interviews < 3).sort((a, b) => a.interviews - b.interviews)[0];
    const next = unassigned > 0
      ? { text: `Put the ${plural(unassigned, 'interview', 'interviews')} with no segment into one`, href: href(ctx, 'ideal-customer-profile') }
      : thin
        ? { text: `Interview ${3 - thin.interviews} more ${3 - thin.interviews === 1 ? 'person' : 'people'} from ${thin.name}`, href: href(ctx, 'ideal-customer-profile') }
        : null;
    return {
      state: countState(assigned),
      series: { segments: rows.map((s) => ({ id: s.id, name: s.name, strong: s.strong, partial: s.partial, weak: s.none, not_recorded: s.unrecorded })), unassigned },
      next,
      reason: assigned < 3 ? `${plural(assigned, 'interview', 'interviews')} placed in a segment so far. The chart appears at 3.` : null,
    };
  });
}

type MarketFigure = {
  value: number | null; source: string | null; reason: string | null;
  /** D6011: the date the current figure was set, its link and method, when a `market_figures` row holds them. */
  as_of: string | null; source_url: string | null; method: string | null;
};

/**
 * D6011 (#6011): each figure's latest `market_figures` row, while it still
 * describes the project's value; otherwise `projects.*` with no source.
 */
async function loadMarket(ctx: Ctx) {
  const { values, current } = await currentMarketFigures(ctx.env, ctx.projectId);
  const fig = (n: number | null, cur: MarketFigureRow | null): MarketFigure => {
    if (n == null || n <= 0) return { value: null, source: null, reason: 'No figure entered', as_of: null, source_url: null, method: null };
    // A figure saved before D6011, or by a writer that records no row yet.
    if (!cur) return { value: n, source: null, reason: 'No source recorded for this figure', as_of: null, source_url: null, method: null };
    const as_of = String(cur.set_at).slice(0, 10);
    return cur.source_title
      ? { value: n, source: cur.source_title, reason: null, as_of, source_url: cur.source_url, method: cur.method }
      : { value: n, source: null, reason: 'No source named when this figure was saved', as_of, source_url: null, method: cur.method };
  };
  return { tam: fig(values.tam, current.tam), sam: fig(values.sam, current.sam), som: fig(values.som, current.som) };
}

async function loadMarketReadiness(ctx: Ctx) {
  const marks = await ctx.env.DB.prepare(
    'SELECT item, marked_at FROM market_readiness_marks WHERE project_id = ?',
  ).bind(ctx.projectId).all<{ item: string; marked_at: string }>();
  const sources = await ctx.env.DB.prepare(
    'SELECT id, title, url, kind, created_at FROM market_sources WHERE project_id = ? ORDER BY id',
  ).bind(ctx.projectId).all<{ id: number; title: string; url: string | null; kind: string; created_at: string }>();
  const m = new Map((marks.results || []).map((r) => [r.item, r.marked_at]));
  return {
    positioning_map: m.get('positioning_map') ?? null,
    assumptions_reviewed: m.get('assumptions_reviewed') ?? null,
    sources: sources.results || [],
  };
}

export { loadMarketReadiness };

type TrackedCompetitor = { id: string; name: string; kind: string; latest_signal: string | null; latest_on: string | null; source_url: string | null; source_kind: string | null };

/**
 * The project's tracked list: every analysis's candidates, one per name.
 * D690 decision 8: a name the venture stopped tracking (`competitor_tracking`,
 * migration 460) leaves the list and the card's count; its rows stay.
 */
export async function loadTracked(ctx: Ctx): Promise<TrackedCompetitor[]> {
  const cands = await ctx.env.DB.prepare(
    `SELECT c.id, c.name, c.category, c.created_at
       FROM competitor_candidates c JOIN competitor_analyses a ON a.id = c.analysis_id
      WHERE a.project_id = ?
        AND NOT EXISTS (SELECT 1 FROM competitor_tracking t
                         WHERE t.project_id = a.project_id AND t.name_norm = substr(lower(trim(c.name)), 1, 120)
                           AND t.stopped_at IS NOT NULL)
      ORDER BY c.created_at, c.id`,
  ).bind(ctx.projectId).all<{ id: string; name: string; category: string; created_at: string }>();
  const sigs = await ctx.env.DB.prepare(
    `SELECT s.candidate_id, s.label, s.signal_type, COALESCE(s.observed_on, substr(s.created_at, 1, 10)) AS on_day,
            s.source_url, s.source_kind
       FROM competitor_signals s JOIN competitor_analyses a ON a.id = s.analysis_id
      WHERE a.project_id = ? ORDER BY on_day DESC, s.created_at DESC`,
  ).bind(ctx.projectId).all<{ candidate_id: string | null; label: string | null; signal_type: string; on_day: string | null; source_url: string | null; source_kind: string | null }>();
  const latest = new Map<string, any>();
  for (const s of sigs.results || []) if (s.candidate_id && !latest.has(s.candidate_id)) latest.set(s.candidate_id, s);
  const byName = new Map<string, TrackedCompetitor>();
  for (const c of cands.results || []) {
    const key = String(c.name || '').trim().toLowerCase();
    if (!key) continue;
    const s = latest.get(c.id);
    const prev = byName.get(key);
    if (prev && (!s || (prev.latest_on && s.on_day && prev.latest_on >= s.on_day))) continue;
    byName.set(key, {
      id: c.id, name: c.name, kind: c.category === 'adjacent' ? 'adjacent' : 'direct',
      latest_signal: s ? (s.label || s.signal_type) : null, latest_on: s ? s.on_day : null,
      source_url: s ? s.source_url : null, source_kind: s ? s.source_kind : null,
    });
  }
  return [...byName.values()];
}

export async function marketCard(ctx: Ctx): Promise<Card> {
  return safeCard(meta('market-intelligence', 'As recorded', 'Total, serviceable and obtainable market, each with its source.', 'Market figures and the competitor list'), async (): Promise<CardBody> => {
    const [market, tracked, readiness] = await Promise.all([loadMarket(ctx), loadTracked(ctx), loadMarketReadiness(ctx)]);
    const defined = [market.tam, market.sam, market.som].filter((f) => f.value != null).length;
    if (defined === 0 && tracked.length === 0) {
      return { state: 'empty', series: null, next: { text: 'Add the total market, with its source', href: sizingHref(ctx) }, reason: 'No market size yet.' };
    }
    const missing = market.tam.value == null ? 'total' : market.sam.value == null ? 'serviceable' : market.som.value == null ? 'obtainable' : null;
    const next = missing
      ? { text: `Add the ${missing} market`, href: sizingHref(ctx) }
      : tracked.length < 3
        ? { text: `Track ${3 - tracked.length} more ${3 - tracked.length === 1 ? 'competitor' : 'competitors'}`, href: sizingHref(ctx) }
        : !readiness.positioning_map
          ? { text: 'Complete the positioning map', href: sizingHref(ctx) }
          : null;
    return {
      state: 'ok',
      series: {
        tam: market.tam, sam: market.sam, som: market.som,
        competitors_tracked: tracked.length,
        readiness: { positioning_map: readiness.positioning_map != null, assumptions_reviewed: readiness.assumptions_reviewed != null, sources: readiness.sources.length },
      },
      next, reason: null,
    };
  });
}

/** The recorded demand signals and the paid pre-sales; `demandRecords` and the signals CSV (D6019) read both. */
export async function loadDemand(ctx: Ctx) {
  const signals = await ctx.env.DB.prepare(
    `SELECT id, kind, who, amount_cents, currency, period, signal_date, status, source_kind
       FROM demand_signals WHERE project_id = ? ORDER BY signal_date DESC, id DESC`,
  ).bind(ctx.projectId).all<{ id: number; kind: string; who: string | null; amount_cents: number | null; currency: string | null; period: string | null; signal_date: string; status: string; source_kind: string }>();
  // A paid deposit or pilot IS a pre-sale, and the revenue ledger already
  // holds it with its proof. Read, never copied.
  const paid = await ctx.env.DB.prepare(
    `SELECT id, revenue_type, customer, amount_cents, currency, received_on, verification
       FROM revenue_entries WHERE project_id = ? AND revenue_type IN ('deposit', 'pilot')
      ORDER BY received_on DESC, id DESC`,
  ).bind(ctx.projectId).all<{ id: number; revenue_type: string; customer: string; amount_cents: number; currency: string; received_on: string; verification: string }>();
  return { signals: signals.results || [], paid: paid.results || [] };
}

export async function readWaitlistBar(ctx: Ctx): Promise<number | null> {
  const row = await ctx.env.DB.prepare('SELECT target_value FROM metric_targets WHERE project_id = ? AND metric_key = ?')
    .bind(ctx.projectId, WAITLIST_TARGET_KEY).first<{ target_value: number }>();
  return row ? Number(row.target_value) : null;
}

export async function demandCard(ctx: Ctx): Promise<Card> {
  return safeCard(meta('demand-signals', 'Last 13 weeks', 'Waitlist sign-ups against the bar you set, and the share calling it a need-to-have.', 'Waitlist, demand signals and the revenue ledger'), async (): Promise<CardBody> => {
    const [{ weeks, total }, bar, demand, sev, interviews] = await Promise.all([
      weeklySignups(ctx, 13),
      readWaitlistBar(ctx),
      loadDemand(ctx), loadSeverities(ctx), loadInterviews(ctx),
    ]);
    // Need-to-have: of the interviews in which a severity was judged at all,
    // those that judged a pain Severe or Real (an old `need` reads as Severe).
    const projectIvs = new Set(interviews.map((i) => Number(i.id)));
    const judged = new Set<number>(); const need = new Set<number>();
    for (const s of sev) {
      if (!projectIvs.has(Number(s.interview_id))) continue;
      const lv = severityLevel(s.severity);
      if (!lv) continue;
      judged.add(Number(s.interview_id));
      if (lv === 'severe' || lv === 'real') need.add(Number(s.interview_id));
    }
    const counts: Record<string, number> = { loi: 0, pre_sale: 0, waitlist: 0, need_to_have: 0, would_pay: 0 };
    for (const s of demand.signals) if (s.status !== 'to_confirm' && s.kind in counts) counts[s.kind] += 1;
    counts.pre_sale += demand.paid.length;
    // Recurring and one-off terms are separate commitments. A Would pay
    // signal expresses interest and is excluded from committed value.
    const committed = new Map<string, Map<string, number>>();
    const addCommitment = (amount: number | null, currency: string | null, period: string | null) => {
      if (!Number.isSafeInteger(amount) || Number(amount) <= 0 || !currency) return;
      const code = currency.toUpperCase();
      const cadence = period ?? 'not_recorded';
      const buckets = committed.get(code) ?? new Map<string, number>();
      buckets.set(cadence, (buckets.get(cadence) ?? 0) + Number(amount));
      committed.set(code, buckets);
    };
    for (const signal of demand.signals) {
      if (signal.status === 'confirmed' && (signal.kind === 'loi' || signal.kind === 'pre_sale')) {
        addCommitment(signal.amount_cents, signal.currency, signal.period);
      }
    }
    for (const paid of demand.paid) {
      if (paid.verification === 'verified') addCommitment(paid.amount_cents, paid.currency, 'once');
    }
    const commitments = [...committed].sort(([a], [b]) => a.localeCompare(b)).flatMap(([currency, buckets]) =>
      [...buckets].sort(([a], [b]) => a.localeCompare(b)).map(([period, amount_cents]) => ({ currency, period, amount_cents })));
    const toConfirm = demand.signals.filter((s) => s.status === 'to_confirm').length;
    if (total === 0 && demand.signals.length === 0 && demand.paid.length === 0 && judged.size === 0) {
      return { state: 'empty', series: null, next: ctx.canWrite === false ? null : { text: 'Open the landing-page builder', href: `/build/brand?project_id=${ctx.projectId}` }, reason: 'No waitlist connected.' };
    }
    const next = ctx.canWrite === false ? null
      : bar == null ? { text: 'Set the bar for waitlist sign-ups', href: `${href(ctx, 'demand-signals')}#waitlist-bar` }
      : toConfirm > 0 ? { text: `Confirm the ${plural(toConfirm, 'signal', 'signals')} waiting`, href: href(ctx, 'demand-signals') }
      : null;
    const state = seriesState(weeks);
    return {
      state: state === 'empty' && (demand.signals.length > 0 || demand.paid.length > 0 || judged.size > 0) ? 'too_little' : state,
      series: {
        chart_ready: state === 'ok',
        signups: cumulative(weeks, total).map((n, i) => ({ week_start: daysBefore(ctx.today, (13 - i) * 7 - 1), total: n })),
        bar,
        bar_reason: bar == null ? 'No bar set' : null,
        need_to_have: judged.size > 0 ? { interviews: need.size, of: judged.size } : null,
        need_to_have_reason: judged.size > 0 ? null : 'No interview has a pain judged yet',
        signals: counts,
        committed: commitments,
      },
      next,
      reason: state === 'ok' ? null : `${plural(weeks.filter((w) => w > 0).length, 'week', 'weeks')} with a sign-up in the last 13. The line appears at 3.`,
    };
  });
}

export async function experimentsCard(ctx: Ctx): Promise<Card> {
  // D4585: the status and the weekly bars both count pain-theme links (the interview population the status uses); the
  // caption says so, since a claim's record also lists evidence linked directly.
  return safeCard(meta('experiments', 'Last 8 weeks', 'Hypotheses by status; interview-theme links added per week.', 'Hypotheses and their evidence'), async (): Promise<CardBody> => {
    const [{ hyps, links }, interviews, model] = await Promise.all([loadHypotheses(ctx), loadInterviews(ctx), loadPainGroupModel(ctx.env, ctx.projectId, { strict: true })]);
    const lab = interviewClaimsOf(interviews);
    if (hyps.length === 0 && lab.total === 0) {
      return { state: 'empty', series: null, next: { text: 'Write the claim you most need to be true', href: href(ctx, 'experiments') }, reason: 'No hypothesis yet.' };
    }
    const claims = claimsOf(hyps, links, interviews, model);
    const statuses = Object.fromEntries(CLAIM_STATUSES.map((s) => [s, claims.filter((c) => c.status === s).length]));
    // Evidence added per week, by strength — bucketed in SQL.
    const wk = await ctx.env.DB.prepare(
      `SELECT CAST((julianday(?) - julianday(substr(l.created_at, 1, 10))) / 7 AS INTEGER) AS wk,
              COALESCE(l.strength, 'not_recorded') AS strength, COUNT(*) AS n
         FROM hypothesis_pain_links l JOIN hypotheses h ON h.id = l.hypothesis_id
        WHERE h.project_id = ? AND h.retired_at IS NULL
          AND julianday(substr(l.created_at, 1, 10)) <= julianday(?)
          AND julianday(?) - julianday(substr(l.created_at, 1, 10)) < 56
        GROUP BY wk, strength`,
    ).bind(ctx.today, ctx.projectId, ctx.today, ctx.today).all<{ wk: number; strength: string; n: number }>();
    const weeks = Array.from({ length: 8 }, (_, i) => ({ week_start: daysBefore(ctx.today, (8 - i) * 7 - 1), anecdote: 0, pattern: 0, measured: 0, not_recorded: 0 }));
    for (const r of wk.results || []) {
      const i = 7 - Number(r.wk);
      if (i < 0 || i > 7) continue;
      const k = (['anecdote', 'pattern', 'measured'].includes(r.strength) ? r.strength : 'not_recorded') as 'anecdote' | 'pattern' | 'measured' | 'not_recorded';
      weeks[i][k] += Number(r.n);
    }
    const inSprint = claims.find((c) => c.sprint && c.status === 'testing');
    const untested = claims.find((c) => c.status === 'untested');
    const next = inSprint
      ? { text: `Close ${inSprint.sprint} with a result for ${inSprint.code}`, href: href(ctx, 'experiments') }
      : untested
        ? { text: `Link evidence to ${untested.code}`, href: href(ctx, 'experiments') }
        : null;
    const n = claims.length || lab.total;
    return {
      state: countState(n),
      series: { statuses, weeks, interview_claims: lab },
      next,
      reason: n < 3 ? `${plural(n, 'hypothesis', 'hypotheses')} so far. The chart appears at 3.` : null,
    };
  });
}

/**
 * The overview's cards, in `MODULES` order. The Verdict card is appended only
 * when the viewer may read decisions (D693 decision 7: a partner gets no
 * Verdict card), so a caller that does not say gets the six.
 */
export async function cards(ctx: Ctx, { decisions = false }: { decisions?: boolean } = {}): Promise<Card[]> {
  return Promise.all([
    problemDiscoveryCard(ctx), customerResearchCard(ctx), icpCard(ctx),
    marketCard(ctx), demandCard(ctx), experimentsCard(ctx),
    ...(decisions ? [verdictCard(ctx)] : []),
  ]);
}

export const CARD_FOR: Record<ModuleSlug, (ctx: Ctx) => Promise<Card>> = {
  'problem-discovery': problemDiscoveryCard,
  'customer-research': customerResearchCard,
  'ideal-customer-profile': icpCard,
  'market-intelligence': marketCard,
  'demand-signals': demandCard,
  experiments: experimentsCard,
  verdict: verdictCard,
};

// ---------------------------------------------------------------------------
// Module records — search, filters, sort, pages
// ---------------------------------------------------------------------------

export type RecordQuery = { q: string; filter: Record<string, string>; sort: string; page: number };
export type FilterSpec = { key: string; label: string; options: Array<{ value: string; label: string }> };
export type SortSpec = { key: string; label: string };
export type Records = {
  cols: string[]; rows: Array<Record<string, unknown>>; total: number; page: number; page_size: number;
  /** D690 decision 10: the canvas's filters and sorts, default sort first, as Raise sends them. */
  filters?: FilterSpec[];
  sorts?: SortSpec[];
  /**
   * D690 decision 16: what the bottom sections draw, each count over the
   * whole venture. The module read sends it beside `records`, not inside.
   */
  parts?: Record<string, unknown>;
  /** Experiments only: false when `fill_provenance` could not be read (#1523). */
  fills_recorded?: boolean;
};

/** `filter=key:value,key:value` → a map, each part charset-checked. */
export function parseFilter(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of String(raw ?? '').split(',')) {
    const [k, v] = part.split(':');
    if (!k || v == null) continue;
    if (!/^[a-z_]{1,32}$/.test(k) || !/^[A-Za-z0-9_ .-]{1,60}$/.test(v)) continue;
    out[k] = v;
  }
  return out;
}

export function recordQuery(params: { q?: unknown; filter?: unknown; sort?: unknown; page?: unknown }): RecordQuery {
  return {
    q: String(params.q ?? '').trim().slice(0, 120).toLowerCase(),
    filter: parseFilter(params.filter),
    sort: /^[a-z_]{1,32}$/.test(String(params.sort ?? '')) ? String(params.sort) : '',
    page: pageNumber(params.page),
  };
}

function paged(cols: string[], rows: Array<Record<string, unknown>>, page: number, extra: Pick<Records, 'filters' | 'sorts' | 'parts'> = {}): Records {
  const start = (page - 1) * PAGE_SIZE;
  return { cols, rows: rows.slice(start, start + PAGE_SIZE), total: rows.length, page, page_size: PAGE_SIZE, ...extra };
}

const has = (q: string, ...vals: Array<unknown>) => !q || vals.some((v) => String(v ?? '').toLowerCase().includes(q));

const opt = (value: string, label: string) => ({ value, label });
const NOT_RECORDED = opt('not_recorded', 'Not recorded');
const STRENGTHS = [opt('anecdote', 'Anecdote'), opt('pattern', 'Pattern'), opt('measured', 'Measured'), NOT_RECORDED];

/**
 * D690 decision 10 — each list's columns, filters and sorts, per the canvas
 * (CO:611-616). Experiments' Sprint options are the venture's own, added on
 * read. Customer research keeps its `booked` sort working for the recruiting
 * picker without listing it, and its `stage:pipeline`; D6001 lists the Stage filter.
 */
export const LISTS: Record<ModuleSlug, { cols: string[]; filters: FilterSpec[]; sorts: SortSpec[] }> = {
  'problem-discovery': {
    cols: ['Theme', 'Mentions', 'Severity', 'Trend', 'Supports'],
    filters: [
      { key: 'severity', label: 'Severity', options: [opt('severe', 'Severe'), opt('real', 'Real'), opt('mild', 'Mild'), opt('not_recorded', 'Not judged')] },
      { key: 'hypothesis', label: 'Hypothesis', options: [opt('linked', 'Linked'), opt('unlinked', 'Not linked')] },
      { key: 'icp', label: 'ICP only', options: [opt('yes', 'ICP only')] },
      { key: 'need', label: 'Need-to-have', options: [opt('yes', 'Need-to-have')] },
    ],
    sorts: [{ key: 'mentions', label: 'Mentions' }, { key: 'trend', label: 'Trend' }, { key: 'theme', label: 'Theme' }, { key: 'recent', label: 'Most recent' }],
  },
  'customer-research': {
    // D6000 (#6000, V3): Segment, Review and Informed follow State, so the consent columns (#4411) keep their places.
    cols: ['Interviewee', 'Company', 'Date', 'ICP fit', 'Recording consent', 'Quotes OK', 'State', 'Review', 'Informed'],
    filters: [
      // D6000 (#6000, V3): the whole venture's review queue and its failed transcriptions, by the latest session.
      { key: 'review', label: 'Review', options: [opt('needs_review', 'Needs review'), opt('failed', 'Transcription failed')] },
      { key: 'icp', label: 'ICP fit', options: [opt('strong', 'Strong'), opt('partial', 'Partial'), opt('none', 'None'), NOT_RECORDED] },
      // Deck-eligible is FVW's `quote_consent === true`: the same rows as Agreed.
      { key: 'recording_consent', label: 'Recording consent', options: [opt('given', 'Given'), opt('declined', 'Declined'), opt('not_asked', 'Not asked')] },
      { key: 'consent', label: 'Quotes OK', options: [opt('agreed', 'Agreed · deck-eligible'), opt('declined', 'Declined'), opt('not_asked', 'Not asked')] },
      // Video and audio calls are one "Call" (the owner, 2026-10-21): `call` matches both stored channels.
      { key: 'channel', label: 'Channel', options: [opt('in_person', 'In person'), opt('call', 'Call'), opt('text', 'Text chat')] },
      // D6001 (#6001): the stage each row is at now. An interview with no stage
      // is a conversation logged after it was held, so it is in Done, and says so.
      { key: 'stage', label: 'Stage', options: [opt('lead', 'Lead'), opt('invited', 'Invited'), opt('invited_no_slot', 'Invited · no slot yet'),
        opt('booked', 'Booked'), opt('done', 'Done · or no stage recorded')] },
    ],
    sorts: [{ key: 'newest', label: 'Newest' }, { key: 'oldest', label: 'Oldest' }, { key: 'name', label: 'Name' }],
  },
  'ideal-customer-profile': {
    // D6007 (#6007, V21): the Primary ICP column, last.
    cols: ['Segment', 'Interviews', 'Strong fit', 'Evidence', 'Updated', 'Primary ICP'],
    filters: [
      { key: 'evidence', label: 'Evidence', options: [opt('anecdote', 'Anecdote'), opt('pattern', 'Pattern'), NOT_RECORDED] },
      { key: 'fit', label: 'Fit', options: [opt('strong', 'Has a strong fit'), opt('none', 'No strong fit')] },
    ],
    sorts: [{ key: 'evidence', label: 'Evidence' }, { key: 'name', label: 'Name' }, { key: 'strong', label: 'Strong fit' }, { key: 'interviews', label: 'Interviews' }],
  },
  'market-intelligence': {
    cols: ['Company', 'Kind', 'Latest signal', 'Date', 'Source'],
    filters: [
      { key: 'kind', label: 'Kind', options: [opt('direct', 'Direct'), opt('adjacent', 'Adjacent')] },
      { key: 'signal', label: 'Signal', options: [opt('has', 'Has a signal'), opt('none', 'No signal')] },
    ],
    sorts: [{ key: 'latest', label: 'Latest signal' }],
  },
  'demand-signals': {
    cols: ['Signal', 'Who', 'Amount', 'Date', 'Counts'],
    filters: [
      { key: 'kind', label: 'Kind', options: [opt('loi', 'Letter of intent'), opt('pre_sale', 'Pre-sale'), opt('waitlist', 'Waitlist'), opt('need_to_have', 'Need-to-have'), opt('would_pay', 'Would pay')] },
      { key: 'period', label: 'Period', options: [opt('30', 'Last 30 days'), opt('90', 'Last 90 days')] },
    ],
    sorts: [{ key: 'newest', label: 'Newest' }],
  },
  experiments: {
    // D6016 (#6016, V7): the Hypotheses list in the canvas's columns. Relationships carries D4585's interview-only support
    // (support, contradiction and unknown fit together); Distinct sources counts interviews, organizations and other evidence.
    cols: ['Code', 'Claim', 'Evidence state', 'Relationships', 'Distinct sources', 'Sprint', 'Owner', 'Source'],
    filters: [
      { key: 'status', label: 'Status', options: [
        opt('untested', 'Untested'), opt('testing', 'Testing'), opt('supported', 'Supported'), opt('contested', 'Contested'), opt('refuted', 'Refuted'),
        opt('inconclusive', 'Inconclusive'), opt('not_recorded', 'Fit not recorded'), opt('retired', 'Retired'),
      ] },
      { key: 'sprint', label: 'Sprint', options: [] },
      { key: 'strength', label: 'Strength', options: STRENGTHS },
      { key: 'moved', label: 'Recently moved', options: [opt('recent', 'Recently moved')] },
      { key: 'history', label: 'History', options: [opt('last_week', 'As of last week'), opt('this_month', 'Changed this month')] },
    ],
    sorts: [{ key: 'updated', label: 'Updated' }, { key: 'status', label: 'Status' }, { key: 'code', label: 'Code' }],
  },
  // D693 (#1704): the Decisions table (CO:610). For's hypotheses are the
  // venture's own, added on read by `decisionRecords`. A getter: `verdict.ts`
  // reaches this module through `cycleActivity.ts`, so its constants may not
  // exist yet while this one loads.
  get verdict() {
    return {
      cols: DECISION_COLUMNS,
      filters: [
        { key: 'decision', label: 'Decision', options: DECISION_FILTERS.map((k) => opt(k, `${k[0].toUpperCase()}${k.slice(1)}`)) },
        { key: 'for', label: 'For', options: [opt('venture', 'The venture')] },
      ],
      sorts: DECISION_SORTS,
    };
  },
};

const listOf = (slug: ModuleSlug) => ({ filters: LISTS[slug].filters, sorts: LISTS[slug].sorts });

const SEVERITY_WORD: Record<PainSeverityLevel, string> = { severe: 'Severe', real: 'Real', mild: 'Mild' };

/**
 * D6006 (V17): why the theme at `i` ranks where it does, in the default order `themesOf` returns (most
 * interviews, then by name). Built from counts only, never from a quote, so it reads the same for every reader.
 * A tie names the name order that breaks it rather than implying the interviews decided it.
 */
export function rankReason(themes: Theme[], i: number, icpCount: number): string {
  const t = themes[i];
  const n = t.mentions;
  const tied = (i > 0 && themes[i - 1].mentions === n) || (i + 1 < themes.length && themes[i + 1].mentions === n);
  const parts: string[] = [];
  if (n === 0) parts.push('Named in no held interview');
  else if (i === 0 && !tied) parts.push('Most mentions');
  else parts.push(`${n} ${n === 1 ? 'mention' : 'mentions'}${n > 1 && t.last_30d === n ? `, ${n === 2 ? 'both' : 'all'} in the last 30 days` : ''}`);
  if (icpCount > 0) parts.push(`${icpCount} from ICP`);
  if (t.severity) parts.push(`mostly ${SEVERITY_WORD[t.severity]}`);
  if (tied && n > 0) parts.push('tied on mentions, ordered by name');
  return parts.join(' · ');
}

/** Decision 2's Quotes rule: what a non-writer reads in place of a phrase said without consent. */
export const QUOTE_WITHHELD = 'Quote withheld (no consent to quote)';

async function problemRecords(ctx: Ctx, rq: RecordQuery): Promise<Records> {
  const [interviews, model, sev, { hyps, links }, view] = await Promise.all([
    loadInterviews(ctx), loadPainGroupModel(ctx.env, ctx.projectId, { strict: true }), loadSeverities(ctx), loadHypotheses(ctx),
    getPainGroupsView(ctx.env, ctx.projectId, { strict: true }),
  ]);
  const writer = ctx.canWrite === true;
  // A phrase is a quote: a non-writer reads it only when an interview that
  // said it agreed to be quoted.
  const quotable = new Set<string>();
  for (const iv of interviews) {
    if (iv.quote_consent !== 1) continue;
    for (const p of safeParseStrings(iv.pains_json)) quotable.add(normPhrase(p));
  }
  const wording = (phrase: string) => (writer || quotable.has(normPhrase(phrase)) ? phrase : QUOTE_WITHHELD);
  // The view's own counts, never a second count of the same interviews.
  const groupBy = new Map(view.groups.map((g) => [Number(g.id), g]));
  const looseBy = new Map(view.ungrouped.map((u) => [u.phrase_norm, u]));
  const counted = (t: Theme) => {
    const g = t.group_id != null ? groupBy.get(Number(t.group_id)) : null;
    const u = t.group_id == null ? looseBy.get(t.key.slice('impl:'.length)) : null;
    const v = g ?? u;
    return {
      icp_count: v ? v.icp_count : 0, need_count: v ? v.need_count : 0, fit_unrecorded_count: v ? v.fit_unrecorded_count : 0,
      last_mention_at: v ? v.last_mention_at : null,
      wordings: g ? g.phrases.map((p) => wording(p.display_phrase)) : [wording(t.title)],
    };
  };
  // D6006: the rank is the theme's place in the whole venture's default order (most interviews first, then by
  // name), fixed before any search, filter or sort, so a filtered list keeps each theme's number.
  const ranked = themesOf(interviews, model, sev, ctx.today, supportsByGroup(hyps, links), contradictsByGroup(hyps, links));
  const rankOf = new Map(ranked.map((t, i) => [t.key, { rank: i + 1, reason: rankReason(ranked, i, counted(t).icp_count) }]));
  let rows = ranked
    .filter((t) => has(rq.q, t.title))
    .map((t) => ({ t, c: counted(t) }));
  const f = rq.filter;
  if (f.severity) rows = rows.filter(({ t }) => (f.severity === 'not_recorded' ? t.severity == null : t.severity === f.severity));
  if (f.hypothesis === 'linked') rows = rows.filter(({ t }) => t.supports.length > 0);
  if (f.hypothesis === 'unlinked') rows = rows.filter(({ t }) => t.supports.length === 0);
  if (f.icp === 'yes') rows = rows.filter(({ c }) => c.icp_count > 0);
  if (f.need === 'yes') rows = rows.filter(({ c }) => c.need_count > 0);
  if (rq.sort === 'trend') rows.sort((a, b) => (b.t.last_30d - b.t.prior_30d) - (a.t.last_30d - a.t.prior_30d));
  else if (rq.sort === 'theme') rows.sort((a, b) => a.t.title.localeCompare(b.t.title));
  // Most recent: newest mention first, a theme with no dated mention last.
  else if (rq.sort === 'recent') rows.sort((a, b) => (b.c.last_mention_at ?? '').localeCompare(a.c.last_mention_at ?? ''));

  // Each phrase that sits in no group, once per interview that said it.
  const unthemed: Array<{ interview_id: number; interviewee: string | null; date: string | null; phrase: string }> = [];
  for (const iv of interviews) {
    const seen = new Set<string>();
    for (const p of safeParseStrings(iv.pains_json)) {
      const display = p.trim();
      const norm = normPhrase(display);
      if (!norm || seen.has(norm) || resolvePhrase(norm, display, model).groupId != null) continue;
      seen.add(norm);
      unthemed.push({
        interview_id: Number(iv.id), interviewee: iv.interviewee_name, date: heldDate(iv),
        phrase: writer || iv.quote_consent === 1 ? display : QUOTE_WITHHELD,
      });
    }
  }
  unthemed.sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '') || b.interview_id - a.interview_id);
  const groups = view.groups;
  return paged(LISTS['problem-discovery'].cols, rows.map(({ t, c }) => ({
    id: t.group_id, theme: t.title, mentions: t.mentions, severity: t.severity,
    trend: t.last_30d - t.prior_30d, supports: t.supports.length ? t.supports : null,
    ...c,
    // D6006 (V17): a phrase in no theme still ranks, as its own row that opens no record.
    grouped: t.group_id != null,
    rank: rankOf.get(t.key)!.rank,
    rank_reason: rankOf.get(t.key)!.reason,
    // Sources beside mentions: who said it, and each wording said, once per interview.
    sources: {
      interviews: t.mentions, people: t.people, organisations: t.organisations,
      people_unrecorded: t.people_unrecorded, organisations_unrecorded: t.organisations_unrecorded,
    },
    phrases: t.phrases,
    // Open hypotheses this theme is linked to, by direction (a theme in no group links to none).
    supporting: t.supports.length,
    contradicting: t.contradicts.length,
    contradicts: t.contradicts.length ? t.contradicts : null,
  })), rq.page, {
    ...listOf('problem-discovery'),
    parts: {
      stats: {
        themes: groups.length,
        interviews: view.interview_total,
        ungrouped: view.ungrouped.length,
        // Null, not 0, when nothing of the kind was ever recorded.
        need_themes: view.severity_recorded ? groups.filter((g) => g.need_count > 0).length : null,
        icp_themes: view.icp_recorded ? groups.filter((g) => g.icp_count > 0).length : null,
        fit_unrecorded_themes: groups.filter((g) => g.fit_unrecorded_count > 0).length,
      },
      // Assign's list is a writer's tool; anyone else gets no part, not an empty one.
      ...(writer ? { themes: groups.map((g) => ({ id: Number(g.id), title: g.title })) } : {}),
      unthemed: unthemed.slice(0, PAGE_SIZE),
      unthemed_total: unthemed.length,
    },
  });
}

/**
 * D690 decision 9 — an interview's state, from its latest session (by id) and
 * its stage. The first rule that matches wins; every row has one. The Waiting
 * rules are the frontend's `openingStep(session) === 'channel'`.
 */
export const INTERVIEW_STATES = [
  'failed', 'recording', 'waiting_consent', 'consent_declined', 'waiting_messages', 'waiting_transcript', 'processing',
  'ready', 'reviewed', 'lead', 'invited', 'booked', 'logged',
] as const;
export type InterviewState = (typeof INTERVIEW_STATES)[number];

export function interviewState(
  session: { status: string | null; submitted_via: string | null; processing_stage: string | null; consent_status?: string | null } | null,
  stage: string | null,
): InterviewState {
  const st = session?.status ?? null;
  const via = String(session?.submitted_via ?? '').trim();
  const proc = session?.processing_stage ?? null;
  if (session) {
    if (proc === 'failed') return 'failed';
    if (st === 'recording' || st === 'paused') return 'recording';
    // D754 (#1893): a chat draft whose provider waits for the interviewee's consent.
    if (st === 'draft' && consentRequired(via) && session.consent_status === 'declined') return 'consent_declined';
    if (st === 'draft' && consentRequired(via) && session.consent_status !== 'given') return 'waiting_consent';
    if (st === 'draft' && (via === 'telegram' || via === 'whatsapp')) return 'waiting_messages';
    if (st === 'draft' && (via === 'zoom' || via === 'google_meet')) return 'waiting_transcript';
    if (proc === 'uploading' || proc === 'transcribing' || proc === 'summarising' || proc === 'placing'
      || st === 'stopped' || st === 'transcribing') return 'processing';
    if (st === 'transcribed' || st === 'structured') return 'ready';
    if (st === 'reviewed') return 'reviewed';
  }
  // No session past draft: the recruiting stage, or a conversation logged.
  if (stage === 'lead' || stage === 'invited' || stage === 'booked') return stage;
  return 'logged';
}

/** Whole minutes, at least one for anything recorded; null when nothing is. */
function durationMin(activeMs: number | null, recordingSec: number | null): number | null {
  const ms = Number(activeMs) > 0 ? Number(activeMs) : Number(recordingSec) > 0 ? Number(recordingSec) * 1000 : 0;
  return ms > 0 ? Math.max(1, Math.round(ms / 60_000)) : null;
}

/** #4411: permission to record is independent of permission to quote. */
export const RECORDING_CONSENT_METHODS: Record<string, string> = {
  verbal: 'Said yes out loud', written: 'In writing', in_app: 'In the app',
  pre_agreed: 'Agreed beforehand', chat_reply: 'Agreed in the chat',
};
export function recordingConsent(session?: { consent_status?: unknown; consent_method?: unknown } | null) {
  const status = session?.consent_status === 'given' ? 'given'
    : session?.consent_status === 'declined' ? 'declined' : 'not_asked';
  const method = status === 'given' && typeof session?.consent_method === 'string'
    && Object.hasOwn(RECORDING_CONSENT_METHODS, session.consent_method) ? session.consent_method : null;
  return { status, method };
}
export function recordingConsentText(session?: { consent_status?: unknown; consent_method?: unknown } | null): string {
  const { status, method } = recordingConsent(session);
  return status === 'given' ? method ? `Given · ${RECORDING_CONSENT_METHODS[method]}` : 'Given'
    : status === 'declined' ? 'Declined' : 'Not asked';
}

/** Customer research is the one table paged in SQL: it is the one that grows. */
async function researchRecords(ctx: Ctx, rq: RecordQuery): Promise<Records> {
  const f = rq.filter;
  const icp = ['strong', 'partial', 'none'].includes(f.icp) ? f.icp : f.icp === 'not_recorded' ? 'not_recorded' : '';
  const recording = ['given', 'declined', 'not_asked'].includes(f.recording_consent) ? f.recording_consent : '';
  const consent = ['agreed', 'declined', 'not_asked'].includes(f.consent) ? f.consent : '';
  // D685: `pipeline` is the recruiting picker's filter, the three stages still to come.
  const stage = ['lead', 'invited', NO_SLOT, 'booked', 'done', 'pipeline'].includes(f.stage) ? f.stage : '';
  const channel = ['in_person', 'call', 'video', 'phone', 'text', 'manual'].includes(f.channel) ? f.channel : '';
  const review = f.review === 'needs_review' || f.review === 'failed' ? f.review : '';
  const like = rq.q ? likeNeedle(rq.q, 0)! : '';
  // Every condition is a bound parameter; an empty one switches itself off.
  // The statement is literal twice over (count and page) rather than spliced.
  const binds = [ctx.projectId, like, like, like, icp, icp, icp, consent, consent, consent, consent, recording, recording, recording, recording, stage, stage, stage, stage, channel, channel, channel, review, review, review];
  const sort = rq.sort === 'oldest' || rq.sort === 'name' || rq.sort === 'booked' ? rq.sort : 'newest';
  const total = await ctx.env.DB.prepare(
    `SELECT COUNT(*) AS n
       FROM discovery_interviews i
       LEFT JOIN interview_sessions s
         ON s.id = (SELECT MAX(x.id) FROM interview_sessions x WHERE x.interview_id = i.id AND x.project_id = i.project_id)
      WHERE i.project_id = ? AND i.kind = 'interview'
        AND (? = '' OR lower(i.interviewee_name) LIKE ? ESCAPE '\\' OR lower(COALESCE(i.interviewee_company, '')) LIKE ? ESCAPE '\\')
        AND (? = '' OR (? = 'not_recorded' AND i.icp_fit IS NULL) OR i.icp_fit = ?)
        AND (? = '' OR (? = 'agreed' AND i.quote_consent = 1) OR (? = 'declined' AND i.quote_consent = 0) OR (? = 'not_asked' AND i.quote_consent IS NULL))
        AND (? = '' OR (? = 'given' AND s.consent_status = 'given') OR (? = 'declined' AND s.consent_status = 'declined') OR (? = 'not_asked' AND COALESCE(s.consent_status, 'not_recorded') NOT IN ('given', 'declined')))
        AND (? = '' OR COALESCE(i.stage, 'done') = ? OR (? = 'pipeline' AND i.stage IN ('lead', 'invited', 'booked'))
             OR (? = 'invited_no_slot' AND i.stage = 'invited' AND COALESCE(i.booked_at, '') = ''))
        AND (? = '' OR i.channel = ? OR (? = 'call' AND i.channel IN ('video', 'phone')))
        AND (? = '' OR (? = 'failed' AND s.processing_stage = 'failed')
             OR (? = 'needs_review' AND s.status IN ('transcribed', 'structured')
                 AND COALESCE(s.processing_stage, '') NOT IN ('failed', 'uploading', 'transcribing', 'summarising', 'placing')))`,
  ).bind(...binds).first<{ n: number }>();
  // The page, each interview beside its latest session (by id). A pains blob
  // that is not JSON counts as no pain, never as a failed read.
  const rows = await ctx.env.DB.prepare(
    `SELECT i.id, i.interviewee_name, i.interviewee_role, i.interviewee_company, i.icp_fit, i.quote_consent, i.channel, i.stage,
            i.recording_duration_sec,
            json_array_length(CASE WHEN json_valid(i.pains_json) THEN i.pains_json ELSE '[]' END) AS pains,
            COALESCE(substr(i.done_at, 1, 10), NULLIF(trim(i.interview_date), ''), substr(i.created_at, 1, 10)) AS d,
            s.id AS session_id, s.status AS session_status, s.submitted_via, s.processing_stage, s.active_ms, s.consent_status, s.consent_method
       FROM discovery_interviews i
       LEFT JOIN interview_sessions s
         ON s.id = (SELECT MAX(x.id) FROM interview_sessions x WHERE x.interview_id = i.id AND x.project_id = i.project_id)
      WHERE i.project_id = ? AND i.kind = 'interview'
        AND (? = '' OR lower(i.interviewee_name) LIKE ? ESCAPE '\\' OR lower(COALESCE(i.interviewee_company, '')) LIKE ? ESCAPE '\\')
        AND (? = '' OR (? = 'not_recorded' AND i.icp_fit IS NULL) OR i.icp_fit = ?)
        AND (? = '' OR (? = 'agreed' AND i.quote_consent = 1) OR (? = 'declined' AND i.quote_consent = 0) OR (? = 'not_asked' AND i.quote_consent IS NULL))
        AND (? = '' OR (? = 'given' AND s.consent_status = 'given') OR (? = 'declined' AND s.consent_status = 'declined') OR (? = 'not_asked' AND COALESCE(s.consent_status, 'not_recorded') NOT IN ('given', 'declined')))
        AND (? = '' OR COALESCE(i.stage, 'done') = ? OR (? = 'pipeline' AND i.stage IN ('lead', 'invited', 'booked'))
             OR (? = 'invited_no_slot' AND i.stage = 'invited' AND COALESCE(i.booked_at, '') = ''))
        AND (? = '' OR i.channel = ? OR (? = 'call' AND i.channel IN ('video', 'phone')))
        AND (? = '' OR (? = 'failed' AND s.processing_stage = 'failed')
             OR (? = 'needs_review' AND s.status IN ('transcribed', 'structured')
                 AND COALESCE(s.processing_stage, '') NOT IN ('failed', 'uploading', 'transcribing', 'summarising', 'placing')))
      ORDER BY CASE WHEN ? = 'booked' THEN CASE i.stage WHEN 'booked' THEN 0 WHEN 'invited' THEN 1 WHEN 'lead' THEN 2 ELSE 3 END END ASC,
               CASE WHEN ? = 'name' THEN lower(i.interviewee_name) END ASC,
               CASE WHEN ? = 'oldest' THEN d END ASC,
               CASE WHEN ? = 'newest' THEN d END DESC,
               CASE WHEN ? = 'oldest' THEN i.id END ASC,
               i.id DESC
      LIMIT ? OFFSET ?`,
  ).bind(...binds, sort, sort, sort, sort, sort, PAGE_SIZE, (rq.page - 1) * PAGE_SIZE).all<any>();
  // FVW's strip, over the whole log, whatever the filter or page.
  const stats = await ctx.env.DB.prepare(
    `SELECT COUNT(*) AS logged,
            SUM(CASE WHEN json_array_length(CASE WHEN json_valid(pains_json) THEN pains_json ELSE '[]' END) > 0 THEN 1 ELSE 0 END) AS with_pain,
            SUM(CASE WHEN quote_consent = 1 THEN 1 ELSE 0 END) AS consent_agreed,
            SUM(CASE WHEN quote_consent IS NULL THEN 1 ELSE 0 END) AS consent_not_asked
       FROM discovery_interviews WHERE project_id = ? AND kind = 'interview'`,
  ).bind(ctx.projectId).first<{ logged: number; with_pain: number | null; consent_agreed: number | null; consent_not_asked: number | null }>();
  const writer = ctx.canWrite === true;
  const v3 = await researchIndexParts(ctx, (rows.results || []).map((r) => Number(r.id)));
  return {
    cols: LISTS['customer-research'].cols,
    rows: (rows.results || []).map((r) => ({
      id: r.id, interviewee: r.interviewee_name, company: r.interviewee_company ?? null,
      role: r.interviewee_role ?? null,
      date: r.d ?? null, icp_fit: r.icp_fit ?? null,
      recording_consent: recordingConsent(r),
      consent: r.quote_consent === 1 ? 'agreed' : r.quote_consent === 0 ? 'declined' : null,
      channel: r.channel ?? null, stage: r.stage ?? 'done',
      pains: Number(r.pains ?? 0),
      duration_min: durationMin(r.active_ms ?? null, r.recording_duration_sec ?? null),
      state: interviewState(r.session_id == null ? null : { status: r.session_status, submitted_via: r.submitted_via, processing_stage: r.processing_stage, consent_status: r.consent_status }, r.stage ?? null),
      // The session itself is the writer's (decision 2); its state is everyone's.
      session_id: writer && r.session_id != null ? Number(r.session_id) : null,
      // D6000 (#6000, V3): the review state, the segment, and what the interview informed.
      ...v3.row(Number(r.id), interviewState(r.session_id == null ? null : { status: r.session_status, submitted_via: r.submitted_via, processing_stage: r.processing_stage, consent_status: r.consent_status }, r.stage ?? null)),
    })),
    total: Number(total?.n ?? 0), page: rq.page, page_size: PAGE_SIZE,
    ...listOf('customer-research'),
    parts: {
      stats: {
        logged: Number(stats?.logged ?? 0),
        with_pain: Number(stats?.with_pain ?? 0),
        consent_agreed: Number(stats?.consent_agreed ?? 0),
        consent_not_asked: Number(stats?.consent_not_asked ?? 0),
        ...v3.stats,
      },
    },
  };
}

/** D6000 (#6000, V3): a row's review state, from its interview state. */
export type ReviewState = 'needs_review' | 'reviewed' | 'no_session' | 'not_expected';
export function reviewState(state: InterviewState): ReviewState {
  return state === 'ready' ? 'needs_review' : state === 'reviewed' ? 'reviewed' : state === 'logged' ? 'no_session' : 'not_expected';
}

/**
 * D6000 (#6000, V3): the index's labelled counts over the whole venture, and
 * each page row's segment and what it informed. Every count names its
 * population and window. The review counts come from the same latest session
 * (by id) and the same `interviewState` the rows and the `review` filter use,
 * so the strip, the filter's total and the rows agree. A failed read throws,
 * and the whole table reads Unreadable: never a zero.
 */
async function researchIndexParts(ctx: Ctx, pageIds: number[]) {
  const [interviews, latest, segments, model, { hyps, links }, direct, findings] = await Promise.all([
    loadInterviews(ctx),
    ctx.env.DB.prepare(
      `SELECT i.id AS interview_id, s.id AS session_id, s.status, s.submitted_via, s.processing_stage, s.consent_status
         FROM discovery_interviews i
         LEFT JOIN interview_sessions s
           ON s.id = (SELECT MAX(x.id) FROM interview_sessions x WHERE x.interview_id = i.id AND x.project_id = i.project_id)
        WHERE i.project_id = ? AND i.kind = 'interview'`,
    ).bind(ctx.projectId).all<{ interview_id: number; session_id: number | null; status: string | null; submitted_via: string | null; processing_stage: string | null; consent_status: string | null }>(),
    loadSegments(ctx),
    loadPainGroupModel(ctx.env, ctx.projectId, { strict: true }),
    loadHypotheses(ctx),
    ctx.env.DB.prepare(
      `SELECT l.hypothesis_id, l.ref_id FROM hypothesis_evidence_links l JOIN hypotheses h ON h.id = l.hypothesis_id
        WHERE l.project_id = ? AND h.project_id = ? AND h.retired_at IS NULL AND l.kind = 'interview'`,
    ).bind(ctx.projectId, ctx.projectId).all<{ hypothesis_id: number; ref_id: string }>(),
    ctx.env.DB.prepare(
      `SELECT interview_id, COUNT(*) AS n FROM interview_findings WHERE project_id = ? GROUP BY interview_id`,
    ).bind(ctx.projectId).all<{ interview_id: number; n: number }>(),
  ]);
  const byId = new Map(interviews.map((iv) => [Number(iv.id), iv]));
  const states = new Map<number, InterviewState>();
  for (const l of latest.results || []) {
    const iv = byId.get(Number(l.interview_id));
    states.set(Number(l.interview_id), interviewState(l.session_id == null ? null : l, iv?.stage ?? null));
  }
  const count = (st: InterviewState) => [...states.values()].filter((x) => x === st).length;

  const monthFrom = `${ctx.today.slice(0, 7)}-01`;
  const last30From = daysBefore(ctx.today, 29);
  const held = interviews.filter(isHeld);
  const dates = held.map(heldDate);
  const within = (from: string) => dates.filter((d) => d != null && d >= from && d <= ctx.today).length;
  const segmentName = new Map(segments.map((sg) => [Number(sg.id), sg.name]));
  const assigned = held.filter((iv) => iv.segment_id != null && segmentName.has(Number(iv.segment_id))).length;

  const code = new Map(hyps.map((h) => [Number(h.id), h.code]));
  const hypsByGroup = new Map<number, Set<number>>();
  for (const l of links) {
    if (!code.has(Number(l.hypothesis_id))) continue;
    if (!hypsByGroup.has(Number(l.pain_group_id))) hypsByGroup.set(Number(l.pain_group_id), new Set());
    hypsByGroup.get(Number(l.pain_group_id))!.add(Number(l.hypothesis_id));
  }
  const directBy = new Map<number, Set<number>>();
  for (const l of direct.results || []) {
    const ivId = /^\d+$/.test(String(l.ref_id)) ? Number(l.ref_id) : NaN;
    if (!Number.isSafeInteger(ivId) || !code.has(Number(l.hypothesis_id))) continue;
    if (!directBy.has(ivId)) directBy.set(ivId, new Set());
    directBy.get(ivId)!.add(Number(l.hypothesis_id));
  }
  const title = new Map(model.groups.map((g) => [Number(g.id), g.title]));
  const findingsBy = new Map((findings.results || []).map((f) => [Number(f.interview_id), Number(f.n)]));
  const onPage = new Set(pageIds);
  const informed = new Map<number, { themes: Array<{ id: number; title: string }>; hypotheses: Array<{ id: number; code: string }> }>();
  for (const id of onPage) {
    const iv = byId.get(id);
    const groups = new Set<number>();
    for (const p of safeParseStrings(iv?.pains_json ?? null)) {
      const gid = model.aliasByNorm.get(normPhrase(p));
      if (gid != null && title.has(Number(gid))) groups.add(Number(gid));
    }
    const hs = new Set<number>(directBy.get(id) || []);
    for (const g of groups) for (const h of hypsByGroup.get(g) || []) hs.add(h);
    informed.set(id, {
      themes: [...groups].sort((a, b) => a - b).map((g) => ({ id: g, title: title.get(g)! })),
      hypotheses: [...hs].map((h) => ({ id: h, code: code.get(h)! })).sort((a, b) => a.code.localeCompare(b.code, 'en', { numeric: true }) || a.id - b.id),
    });
  }

  return {
    stats: {
      held_this_month: { value: within(monthFrom), from: monthFrom, to: ctx.today },
      held_last_30d: { value: within(last30From), from: last30From, to: ctx.today },
      /** Held interviews with no date recorded: in neither window, and named beside them. */
      held_undated: dates.filter((d) => d == null).length,
      awaiting_review: count('ready'),
      failed: count('failed'),
      booked: interviews.filter((iv) => iv.stage === 'booked').length,
      segment: { assigned, held: held.length },
    },
    row: (id: number, state: InterviewState) => {
      const iv = byId.get(id);
      const sid = iv?.segment_id != null && segmentName.has(Number(iv.segment_id)) ? Number(iv.segment_id) : null;
      const inf = informed.get(id) || { themes: [], hypotheses: [] };
      return {
        review: reviewState(state),
        segment: sid == null ? null : { id: sid, name: segmentName.get(sid)! },
        findings: findingsBy.get(id) ?? 0,
        themes: inf.themes,
        hypotheses: inf.hypotheses,
      };
    },
  };
}

const EVIDENCE_RANK: Record<string, number> = { measured: 3, pattern: 2, anecdote: 1 };

async function icpRecords(ctx: Ctx, rq: RecordQuery): Promise<Records> {
  const [segments, interviews] = await Promise.all([loadSegments(ctx), loadInterviews(ctx)]);
  const summary = segmentsOf(segments, interviews);
  let rows = summary.segments.filter((s) => has(rq.q, s.name));
  if (rq.filter.evidence) rows = rows.filter((s) => (rq.filter.evidence === 'not_recorded' ? s.evidence == null : s.evidence === rq.filter.evidence));
  if (rq.filter.fit === 'strong') rows = rows.filter((s) => s.strong > 0);
  if (rq.filter.fit === 'none') rows = rows.filter((s) => s.strong === 0);
  if (rq.sort === 'name') rows.sort((a, b) => a.name.localeCompare(b.name));
  else if (rq.sort === 'strong') rows.sort((a, b) => b.strong - a.strong);
  else if (rq.sort === 'interviews') rows.sort((a, b) => b.interviews - a.interviews);
  // Evidence, the canvas's default: strongest first, then the most interviews.
  else rows.sort((a, b) => (EVIDENCE_RANK[b.evidence ?? ''] ?? 0) - (EVIDENCE_RANK[a.evidence ?? ''] ?? 0) || b.interviews - a.interviews);
  return paged(LISTS['ideal-customer-profile'].cols, rows.map((s) => ({
    id: s.id, segment: s.name, interviews: s.interviews, strong_fit: s.strong, evidence: s.evidence, updated: s.updated_at,
    primary: s.primary,
  })), rq.page, {
    ...listOf('ideal-customer-profile'),
    ...(ctx.canWrite === true ? { parts: {
      segments: segments.map(({ id, name }) => ({ id, name })),
      unassigned_total: summary.unassigned,
      unassigned: summary.unassignedInterviews.slice().sort((a, b) =>
        (heldDate(b) ?? '').localeCompare(heldDate(a) ?? '') || b.id - a.id,
      ).slice(0, PAGE_SIZE).map((i) => ({ id: i.id, interviewee: i.interviewee_name, date: heldDate(i), fit: i.icp_fit })),
    } } : {}),
  });
}

/** D6007 (#6007, V24): Compare takes two to four segments. */
export const COMPARE_MIN = 2;
export const COMPARE_MAX = 4;
const TOP_THEMES = 3;

type Firmographic = { label: string; value: string };
const jsonList = <T>(raw: unknown, ok: (x: unknown) => x is T): T[] | null => {
  if (typeof raw !== 'string' || raw === '') return null;
  try {
    const v = JSON.parse(raw);
    const items = Array.isArray(v) ? v.filter(ok) : [];
    return items.length ? items : null;
  } catch { return null; }
};
export const firmographicsOf = (raw: unknown) => jsonList<Firmographic>(raw, (x): x is Firmographic =>
  !!x && typeof x === 'object' && typeof (x as Firmographic).label === 'string' && typeof (x as Firmographic).value === 'string');
export const disqualifiersOf = (raw: unknown) => jsonList<string>(raw, (x): x is string => typeof x === 'string' && x.trim() !== '');

export type ComparedSegment = {
  id: number; name: string; source: string | null; primary: boolean;
  steps: { who_they_are: string | null; context: string | null; job_to_be_done: string | null; urgency: string | null; value_promised: string | null };
  value_source: string | null;
  interviews: number; strong: number; partial: number; none: number; unrecorded: number;
  evidence: 'anecdote' | 'pattern' | null;
  top_themes: Array<{ title: string; mentions: number }>;
  disqualifiers: string[] | null;
  firmographics: Firmographic[] | null;
};

/**
 * D6007 (#6007, V24): two to four active segments side by side, in the order asked. Every value is the stored one:
 * an unwritten step, source or list is `null`, which the page reads as Not recorded. Fit and themes count the same
 * held interviews the module counts (`segmentsOf`); evidence stops at Pattern, as there. One query for the segments,
 * the module's interview and theme reads, and nothing written.
 */
export async function compareSegments(ctx: Ctx, ids: number[]): Promise<{ segments: ComparedSegment[]; missing: number[] }> {
  const asked = [...new Set(ids)];
  const [rowsRes, interviews, model] = await Promise.all([
    ctx.env.DB.prepare(
      `SELECT id, name, source, is_primary, who_they_are, context, job_to_be_done, urgency, value_promised, value_source,
              firmographics_json, disqualifiers_json, updated_at
         FROM customer_segments
        WHERE project_id = ? AND archived_at IS NULL AND id IN (SELECT CAST(value AS INTEGER) FROM json_each(?))`,
    ).bind(ctx.projectId, JSON.stringify(asked)).all<Record<string, unknown>>(),
    loadInterviews(ctx),
    loadPainGroupModel(ctx.env, ctx.projectId, { strict: true }),
  ]);
  const rows = new Map((rowsRes.results || []).map((r) => [Number(r.id), r]));
  const fits = new Map(segmentsOf((rowsRes.results || []).map((r) => ({
    id: Number(r.id), name: String(r.name), source: String(r.source ?? ''), updated_at: (r.updated_at as string | null) ?? null,
  })), interviews).segments.map((s) => [Number(s.id), s]));
  const titles = new Map(model.groups.map((g) => [Number(g.id), g.title]));
  const text = (v: unknown) => (v == null || String(v).trim() === '' ? null : String(v));
  const segments: ComparedSegment[] = [];
  for (const id of asked) {
    const r = rows.get(id);
    if (!r) continue;
    const fit = fits.get(id);
    const by = new Map<number, number>();
    for (const iv of interviews) {
      if (!isHeld(iv) || Number(iv.segment_id) !== id) continue;
      const seen = new Set<number>();
      for (const p of safeParseStrings(iv.pains_json)) {
        const gid = model.aliasByNorm.get(normPhrase(p));
        if (gid && !seen.has(Number(gid))) { seen.add(Number(gid)); by.set(Number(gid), (by.get(Number(gid)) ?? 0) + 1); }
      }
    }
    segments.push({
      id, name: String(r.name), source: text(r.source), primary: Number(r.is_primary) === 1,
      steps: {
        who_they_are: text(r.who_they_are), context: text(r.context), job_to_be_done: text(r.job_to_be_done),
        urgency: text(r.urgency), value_promised: text(r.value_promised),
      },
      value_source: text(r.value_source),
      interviews: fit?.interviews ?? 0, strong: fit?.strong ?? 0, partial: fit?.partial ?? 0, none: fit?.none ?? 0, unrecorded: fit?.unrecorded ?? 0,
      evidence: fit?.evidence ?? null,
      top_themes: [...by.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, TOP_THEMES)
        .map(([gid, mentions]) => ({ title: titles.get(gid) ?? 'Pain theme', mentions })),
      disqualifiers: disqualifiersOf(r.disqualifiers_json),
      firmographics: firmographicsOf(r.firmographics_json),
    });
  }
  return { segments, missing: asked.filter((id) => !rows.has(id)) };
}

async function marketRecords(ctx: Ctx, rq: RecordQuery): Promise<Records> {
  let rows = (await loadTracked(ctx)).filter((c) => has(rq.q, c.name, c.latest_signal));
  if (rq.filter.kind) rows = rows.filter((c) => c.kind === rq.filter.kind);
  if (rq.filter.signal === 'has') rows = rows.filter((c) => c.latest_signal != null);
  if (rq.filter.signal === 'none') rows = rows.filter((c) => c.latest_signal == null);
  if (rq.sort === 'name') rows.sort((a, b) => a.name.localeCompare(b.name));
  else rows.sort((a, b) => String(b.latest_on ?? '').localeCompare(String(a.latest_on ?? '')));
  return paged(LISTS['market-intelligence'].cols, rows.map((c) => ({
    id: /^[a-z0-9][a-z0-9_-]*$/.test(String(c.id)) ? c.id : null,
    company: c.name, kind: c.kind, latest_signal: c.latest_signal, date: c.latest_on,
    source: c.source_url ?? c.source_kind ?? null,
  })), rq.page, { ...listOf('market-intelligence'), parts: { market_history: await marketHistoryPart(ctx) } });
}

/** D6011 (#6011): the History part, every figure change with who and when. Unreadable is null, on its own. */
async function marketHistoryPart(ctx: Ctx) {
  try {
    return { rows: await marketFigureHistory(ctx.env, ctx.projectId) };
  } catch (e) {
    console.warn('[cycleValidate] market history unreadable:', (e as Error)?.message);
    return null;
  }
}

/**
 * The venture's customer waitlist sign-ups: id, name and date only. The address is never selected, so neither the
 * list nor the signals CSV (D6019) can carry it.
 */
export async function loadCustomerWaitlist(ctx: Ctx) {
  const res = await ctx.env.DB.prepare(
    `SELECT id, name, created_at FROM waitlist_signups
      WHERE project_id = ? AND (audience IS NULL OR audience = 'customer') ORDER BY created_at DESC, id DESC`,
  ).bind(ctx.projectId).all<{ id: number; name: string | null; created_at: string | null }>();
  return res.results || [];
}

export type DemandRow = { key: string; signal: string; who: string | null; amount_cents: number | null; currency: string | null; period: string | null; date: string | null; counts: string };

/** Demand and urgency signals' one population: recorded signals, paid pre-sales and waitlist sign-ups (D6019 shares it). */
export function demandRowsOf(
  demand: Awaited<ReturnType<typeof loadDemand>>,
  signups: Awaited<ReturnType<typeof loadCustomerWaitlist>>,
): DemandRow[] {
  return [
    ...demand.signals.map((s) => ({ key: `signal-${s.id}`, signal: s.kind, who: s.who, amount_cents: s.amount_cents, currency: s.currency, period: s.period, date: s.signal_date, counts: s.status })),
    ...demand.paid.map((p) => ({ key: `revenue-${p.id}`, signal: 'pre_sale', who: p.customer, amount_cents: p.amount_cents, currency: p.currency, period: 'once', date: p.received_on, counts: 'confirmed' })),
    // A sign-up's name is shown when they gave one; an address is not a name.
    ...signups.map((w) => ({ key: `waitlist-${w.id}`, signal: 'waitlist', who: w.name ?? null, amount_cents: null, currency: null, period: null, date: (w.created_at || '').slice(0, 10) || null, counts: 'counted' })),
  ];
}

async function demandRecords(ctx: Ctx, rq: RecordQuery): Promise<Records> {
  const [demand, signups] = await Promise.all([loadDemand(ctx), loadCustomerWaitlist(ctx)]);
  let rows = demandRowsOf(demand, signups);
  rows = rows.filter((r) => has(rq.q, r.signal, r.who));
  if (rq.filter.kind) rows = rows.filter((r) => r.signal === rq.filter.kind);
  if (rq.filter.period === '30' || rq.filter.period === '90') {
    const cut = daysBefore(ctx.today, Number(rq.filter.period));
    rows = rows.filter((r) => r.date != null && r.date > cut);
  }
  rows.sort((a, b) => (rq.sort === 'oldest' ? String(a.date ?? '').localeCompare(String(b.date ?? '')) : String(b.date ?? '').localeCompare(String(a.date ?? ''))));
  return paged(LISTS['demand-signals'].cols, rows.map((r) => ({
    id: r.key, signal: r.signal, who: r.who, amount_cents: r.amount_cents, currency: r.currency, period: r.period, date: r.date, counts: r.counts,
  })), rq.page, listOf('demand-signals'));
}

/**
 * Eadwyn's mark on one claim (D424, #1523), from the board's own reader
 * (`claimFills`): `eadwyn` for a claim it proposed and the founder accepted as
 * written, `eadwyn_edited` when the founder corrected it before accepting,
 * `null` for a founder's own claim (or one rewritten since), and
 * `unreadable` when `fill_provenance` could not be read, so a failed read never
 * passes for "every claim was typed by hand".
 */
export type ClaimProvenance = 'eadwyn' | 'eadwyn_edited' | 'unreadable' | null;

async function experimentRecords(ctx: Ctx, rq: RecordQuery): Promise<Records> {
  // Retired claims are read only for `status:retired`; the counts are always the open ones.
  const retired = rq.filter.status === 'retired';
  const [open, gone, interviews, model, sprints, evidence] = await Promise.all([
    loadHypotheses(ctx, 'open'), retired ? loadHypotheses(ctx, 'retired') : null,
    loadInterviews(ctx), loadPainGroupModel(ctx.env, ctx.projectId, { strict: true }),
    ctx.env.DB.prepare(
      `SELECT DISTINCT sprint FROM hypotheses
        WHERE project_id = ? AND retired_at IS NULL AND sprint IS NOT NULL AND trim(sprint) != '' ORDER BY sprint`,
    ).bind(ctx.projectId).all<{ sprint: string }>(),
    // D690 (#1692) step 3: a claim's evidence other than a pain link.
    ctx.env.DB.prepare(
      `SELECT id, hypothesis_id, kind, ref_id, direction, strength FROM hypothesis_evidence_links
        WHERE project_id = ? AND (kind != 'experiment' OR EXISTS (SELECT 1 FROM hypothesis_experiments x
          WHERE x.id = hypothesis_evidence_links.ref_id AND x.project_id = hypothesis_evidence_links.project_id
            AND x.status = 'done' AND trim(COALESCE(x.result, '')) != '')) ORDER BY id`,
    ).bind(ctx.projectId).all<{ id: number; hypothesis_id: number; kind: string; ref_id: string; direction: string; strength: string | null }>(),
  ]);
  const { hyps } = gone ?? open;
  const evidenceBy = new Map<number, Array<{ id: number; kind: string; ref_id: string; direction: string; strength: string | null }>>();
  for (const e of evidence.results || []) {
    const list = evidenceBy.get(Number(e.hypothesis_id)) ?? [];
    list.push(e);
    evidenceBy.set(Number(e.hypothesis_id), list);
  }
  // One read for every claim, never allowed to cost the table.
  let fillsRecorded = true;
  const fills = await claimFills(ctx.env, ctx.projectId, hyps).catch(() => {
    fillsRecorded = false;
    return new Map<number, { edited: boolean }>();
  });
  const provenanceOf = (id: number): ClaimProvenance => {
    if (!fillsRecorded) return 'unreadable';
    const f = fills.get(id);
    return f ? (f.edited ? 'eadwyn_edited' : 'eadwyn') : null;
  };
  const openClaims = claimsOf(open.hyps, open.links, interviews, model);
  const claims = gone ? claimsOf(gone.hyps, gone.links, interviews, model) : openClaims;
  // D704 decision 7: with the board page gone, this read keeps the verdict
  // history growing, as `buildBoard` did. Every live claim, before search,
  // filters and paging, and before the history is loaded; the writer writes
  // only on a change, logs no activity row, and never fails the read.
  await recordVerdictChanges(ctx.env, ctx.projectId, openClaims.map((c) => ({
    hypothesis_id: c.id, verdict: c.verdict, lane: c.lane, v1: c.v1,
  }))).catch(() => 0);
  const now = new Date();
  const movedSince = new Date(now.getTime() - RECENTLY_MOVED_DAYS * 86_400_000);
  const lastWeek = new Date(now.getTime() - 7 * 86_400_000);
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const history = await loadVerdictHistory(ctx.env, ctx.projectId, {
    claimIds: openClaims.map((c) => c.id), boundaries: [lastWeek],
  });

  // FVW's views over the verdict history (decision 16), before paging.
  const historyOf = (id: number) => history.byClaim.get(id) || [];
  const movedAvailable = historyChangesAvailable(history.coverage, movedSince);
  const monthAvailable = historyChangesAvailable(history.coverage, monthStart);
  const lastWeekAvailable = history.coverage.boundaries.some((value) => {
    const at = parseObserved(value);
    return at != null && Math.abs(at.getTime() - lastWeek.getTime()) < 1000;
  });
  const f = rq.filter;
  // D4586 § 6: a claim moved only by the methodology changing reads `method`, never as new evidence.
  type Row = { c: Claim; status: ClaimStatus; moved: 'recent' | 'method' | null };
  let rows: Row[] = claims.map((c) => ({ c, status: c.status, moved: movedAvailable ? movedWithin(historyOf(c.id), movedSince) : null }));
  // The views read unretired claims only.
  if (retired && (f.moved || f.history)) rows = [];
  if (f.moved === 'recent') rows = movedAvailable ? rows.filter((r) => r.moved != null) : [];
  if (f.history === 'last_week') {
    // Each claim's status in force seven days ago; a claim with no observation
    // that old is left out, never shown at today's status.
    rows = lastWeekAvailable ? rows.flatMap((r) => {
      const o = observationAt(historyOf(r.c.id), lastWeek);
      if (!o) return [];
      const marked = parseObserved(r.c.inconclusive_at);
      return [{ ...r, status: statusOf(o.verdict, o.lane, marked != null && marked.getTime() <= lastWeek.getTime()) }];
    }) : [];
  } else if (f.history === 'this_month') {
    rows = monthAvailable ? rows.filter((r) => changedWithin(historyOf(r.c.id), monthStart, 'verdict')) : [];
  }
  rows = rows.filter((r) => has(rq.q, r.c.code, r.c.claim));
  if (f.status && !retired) rows = rows.filter((r) => r.status === f.status);
  if (f.sprint) rows = rows.filter((r) => r.c.sprint === f.sprint);
  if (f.strength) rows = rows.filter((r) => (f.strength === 'not_recorded' ? r.c.strength == null : r.c.strength === f.strength));
  if (rq.sort === 'status') rows.sort((a, b) => CLAIM_STATUSES.indexOf(a.status) - CLAIM_STATUSES.indexOf(b.status));
  else if (rq.sort === 'code') rows.sort((a, b) => a.c.code.localeCompare(b.c.code, undefined, { numeric: true }));
  else rows.sort((a, b) => String(b.c.updated_at ?? '').localeCompare(String(a.c.updated_at ?? '')));

  const themeTitle = new Map(model.groups.map((g) => [Number(g.id), g.title]));
  const count = (s: ClaimStatus) => openClaims.filter((c) => c.status === s).length;
  const filters = LISTS.experiments.filters.map((x) => (x.key === 'sprint'
    ? { ...x, options: (sprints.results || []).map((r) => opt(r.sprint, r.sprint)) }
    : x));
  return {
    ...paged(LISTS.experiments.cols, rows.map(({ c, status, moved }) => ({
      id: c.id, hypothesis: `${c.code} · ${c.claim}`, status,
      evidence: c.evidence, strength: c.strength, sprint: c.sprint, owner: c.owner,
      // D4585 (#4585): `evidence` is the interviews the claim's status is computed from (its pain links). The claim's
      // other linked evidence (direct interviews, demand signals, metrics, experiments) is counted apart, by kind, so a
      // claim with a pre-sale and no interview reads "0 interviews, 1 other", never as having no evidence.
      interview_support: c.evidence,
      // D4586 (#4586): support, contradiction, unknown fit and breadth, together. An interview touching both directions
      // is in both counts and named once in `both`; `interviews` counts each interview once.
      supporting: c.supporting, contradicting: c.contradicting, fit_unrecorded: c.fit_unrecorded, both: c.both,
      interviews: c.interviews, interviewees: c.interviewees, organizations: c.organizations,
      linked_evidence: linkedCounts(evidenceBy.get(c.id) || []),
      provenance: provenanceOf(c.id),
      moved,
      ...(retired ? { retired: true } : {}),
      // Each pain link with its direction and strength, then each evidence link
      // (D690, #1692): `kind` is the record behind it and `ref_id` its id.
      links: [
        ...c.links.map((l) => ({
          id: Number(l.id), kind: 'pain', pain_group_id: Number(l.pain_group_id),
          theme: themeTitle.get(Number(l.pain_group_id)) ?? null, direction: l.direction, strength: l.strength ?? null,
        })),
        ...(evidenceBy.get(c.id) || []).map((e) => ({
          id: Number(e.id), kind: e.kind, ref_id: e.ref_id, direction: e.direction, strength: e.strength ?? null,
        })),
      ],
    })), rq.page, {
      filters, sorts: LISTS.experiments.sorts,
      parts: {
        experiments: await experimentsPart(ctx),
        stats: {
          hypotheses: openClaims.length,
          supported: count('supported'),
          // D4586 v2: past the bar with material contradiction; in the Testing lane but never "awaiting".
          contested: count('contested'),
          refuted: count('refuted'),
          awaiting: count('testing') + count('untested'),
          withheld: count('not_recorded'),
          fit_not_recorded: interviews.filter((i) => i.icp_fit == null).length,
          bar: VALIDATION_BAR,
          // D4585: what `supported`, `refuted` and each row's `evidence` count. Other linked evidence is `linked_evidence`.
          status_basis: 'interviews',
          // When the record starts, or null with none: a window opening before
          // it is not an answer, and the page says where the record starts.
          history_since: history.since,
          history_coverage: history.coverage,
          history_filter_available: f.moved === 'recent' ? movedAvailable
            : f.history === 'last_week' ? lastWeekAvailable
              : f.history === 'this_month' ? monthAvailable : null,
        },
        // Per open claim, how far its ICP support is from the bar.
        fit_gap: openClaims.filter((c) => c.status !== 'supported' && c.status !== 'contested' && c.status !== 'refuted').map((c) => ({
          id: c.id, code: c.code, supporting: c.supporting, bar: VALIDATION_BAR, fit_unrecorded: c.fit_unrecorded,
        })),
      },
    }),
    fills_recorded: fillsRecorded,
  };
}

/** D4585: a claim's evidence links by kind; these are outside the interview-only status calculation. */
export function linkedCounts(links: Array<{ kind: string }>) {
  const n = { interview: 0, signal: 0, metric: 0, experiment: 0 };
  for (const l of links) if (l.kind in n) n[l.kind as keyof typeof n] += 1;
  return n;
}

export const RECORDS_FOR: Record<ModuleSlug, (ctx: Ctx, rq: RecordQuery) => Promise<Records>> = {
  'problem-discovery': problemRecords,
  'customer-research': researchRecords,
  'ideal-customer-profile': icpRecords,
  'market-intelligence': marketRecords,
  'demand-signals': demandRecords,
  experiments: experimentRecords,
  verdict: decisionRecords,
};
