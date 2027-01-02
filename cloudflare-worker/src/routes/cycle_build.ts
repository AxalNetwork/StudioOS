/** D662 — Build overview and six module reads, from the founder's project. */
import { Hono } from 'hono';
import { lovableHandler } from '../services/lovable/launch';
import { readCapTable } from '../services/capTableToday';
import type { Env } from '../types';
import { requireAuth } from '../auth';
import { CONNECTOR_METADATA, REGISTRY, getDescriptor } from '../integrations/registry';
import { MODULE_LABELS, fedCounts } from '../integrations/fed';
import { acceptDesignProposal, dismissDesignProposal, solutionDesignFromCode } from '../integrations/providers/github/solutionDesign';
import { lovableRepositories } from '../integrations/providers/github/lovableMark';
import { lovablePart } from '../services/lovableAppLinks';
import { foundingTeamFromCode, mapLogin, unmapLogin } from '../integrations/providers/github/team';
import { acceptCompanyProposal, companyFromCode, dismissCompanyProposal } from '../integrations/providers/github/company';
import { acceptVercelProposal, companyFromVercel, dismissVercelProposal } from '../services/vercel/company';
import { validateConnectorSettings } from '../integrations/connectorRules';
import { dismissHealthEvent } from '../services/vercel/health';
import { UNREADABLE as VERCEL_UNREADABLE, hostingSystems, vercelRuntime } from '../services/vercel/hosting';
import { canReadBoard, canWrite, ownsVenture } from './_founder_validate_helpers';
import { isProjectManager } from '../services/projectAccess';
import type { Card } from '../services/cycleCards';
import { buildPhone, part } from '../services/cycleFocus';
import { buildAttention, buildSignals, readPlanPreview, unreadableAttention, unreadablePlan } from '../services/buildAttention';
import { featureTrail } from '../services/buildFeatureTrail';
import { addHolder, updateHolder, removeFounderHolder, HolderError } from '../services/capTableWrites';
import { logCycleWriteStatement, type BuildModuleSlug as ActivityBuildSlug } from '../services/cycleActivity';
import { posthogKpiTexts } from '../services/posthog/build';
import { createdId, featureCreateStatements, feedbackLink, mustHaveCreateStatements, roadmapCreateStatements } from '../services/buildCreates';
import { isProjectAgent, mayOwn } from '../services/buildOwners';
import { hasRecords } from '../services/records/index';
import { ownedRow } from '../services/records/owned';
import { MVP_VALUES, MVP_EFFORTS, MVP_STATUSES, deleteRoadmapItem, moveRoadmapItem, roadmapCreateChecks } from './progress';
import { FED_REFUSAL, KEY_RESULTS_CHANGED, keyResultsSource, keyResultsToken, keyResultsView, mergeKeyResults, storedKeyResults, writeKeyResults } from '../services/roadmapKeyResults';
import { refusalBody } from '../util/refusal';
import { isKpiKey, CUSTOM_PREFIX } from '../services/growKpis';
import { SYSTEM_STATE_LABEL, SYSTEM_STATE_ORDER, systemNeedsReconnect, systemStateOf } from '../services/systemsState';
import { connectionAction, connectionWhy, latestSyncFailed, notConnectedTools, systemsPart, systemsWithoutCompany, toolSyncLines, withLastFailures } from '../services/operatingSystemsView';
import { NO_COMPANY_REASON, lastGoodReads, projectBinding } from '../services/connectorBinding';
import { pageBuildRows, unreadableBuildCard, type BuildFigure, type BuildRecords, type Cell, type ChartSpec, type RecordRow } from '../services/buildCycleRecords';
import { mvpVercel, roadmapVercel } from '../services/vercel/buildReads';
import { csvCell } from '../services/capTableRegister';
import { csvResponse, stamp } from '../services/csv';
import { eraseRecordObjects } from '../services/recordErasure';
import { companyPapers, electionRows, entitySummary } from '../services/buildCompanyCreation';
import { suggestedFilings } from '../services/suggestedFilings';
import { isResolved, statesFor, STATE_LABELS, type OkrEdge, type OkrState } from '../services/okrGraph';

const app = new Hono<{ Bindings: Env }>();
// D690 (#1693): the fifth entry is the list's title, as the canvas titles it (CO:617-622).
export const BUILD_MODULES = [
  ['solution-design', 'Solution design', 'mvp_features and venture_risks', 'Features linked to a pain theme or a hypothesis, and risks by severity.', 'Features'],
  ['prototype-mvp', 'Prototype / MVP', 'mvp_features', 'Must-haves done over time against the total.', 'Must-haves'],
  ['product-roadmap', 'Product roadmap', 'roadmap_okrs and okr_column_moves', 'Items in Now, Next and Later; items shipped per month.', 'Roadmap items'],
  ['founding-team', 'Founding team', 'cap_table_holders and cap_table_vesting', 'The equity split and each founder’s vesting.', 'Founders'],
  ['company-creation', 'Company creation', 'formation_steps and entity_obligations', 'Formation steps and the next three filings.', 'Filings'],
  ['operating-systems', 'Operating systems', 'integration_companies and ritual_runs', 'Core systems by state; weekly reviews held.', 'Systems'],
] as const;
// D1418 (#3862): exported for the Studio catalogue (`services/studioModules.ts`); the routes keep reading it as MODULES.
const MODULES = BUILD_MODULES;
type Slug = typeof MODULES[number][0];
type Project = { id: number; founder_id: number | null; company_id: number | null; entity_id: number | null; mvp_target_date: string | null; incorporation_meta: string | null; cofounder_decision_meta: string | null; spinout_ip_meta: string | null };
type Filter = NonNullable<BuildRecords['filters']>[number];
type Sort = NonNullable<BuildRecords['sorts']>[number];
/**
 * A module's list (D690, #1693): its filters, its default sort (the canvas's,
 * sent first and applied when no sort is sent) and its ordinal keys, which
 * sort by their list and never by the alphabet.
 */
type ListSpec = { filters: Filter[]; sort: Sort; orders?: Record<string, readonly string[]> };
type ModuleRead = { card: Card; cols: BuildRecords['cols']; rows: RecordRow[]; list?: ListSpec; facts?: Record<string, unknown>; add?: BuildRecords['add']; parts?: Record<string, unknown>;
  /** #4603 part 2: set when the reader paged its rows in SQL; `rows` is then that page. */
  paged?: { total: number; page: number; page_size: number } };
type Query = { q?: string; filter?: string; sort?: string; page?: string };
/**
 * #4603 (D4603): what a module read is for. A module page needs everything,
 * its integration `parts` included (GitHub, Vercel, Lovable, proposals,
 * releases). The overview shows each module's card and facts and the phone's
 * focus, meter and index, which read cards, facts and rows only, so it reads
 * without the parts: that was 31 of its 52 statements, every one of them a
 * read the overview never showed.
 */
type ReadOpts = { parts: boolean; rows: boolean; query?: Query;
  /** #4603 part 2b: facts only the module page shows (Founding team's option pool), read from a store of their own. */
  pageFacts: boolean };
const FULL: ReadOpts = Object.freeze({ parts: true, rows: true, pageFacts: true });
/** #4603 part 2: the overview needs no record rows from a module that says its counts in facts. */
const OVERVIEW: ReadOpts = Object.freeze({ parts: false, rows: false, pageFacts: false });
const PAGE_SIZE = 25;
/** The page number exactly as `pageBuildRows` reads it. */
function pageOf(raw: unknown): number {
  const n = Number(raw ?? 1);
  return Number.isSafeInteger(n) && n > 0 ? Math.min(n, 100000) : 1;
}

function number(v: unknown): number { return Number(v ?? 0); }
function rows<T>(r: { results?: T[] | null }): T[] { return r.results ?? []; }
function record(id: number | string, cells: Record<string, Cell>, keys?: RecordRow['keys'], edit?: RecordRow['edit']): RecordRow {
  return { id, cells, ...(keys ? { keys } : {}), ...(edit ? { edit } : {}) };
}
function options(pairs: Array<[string, string]>): Filter['options'] { return pairs.map(([value, label]) => ({ value, label })); }
/** A free-text key's filter options: the values the rows hold, as today's one filter offered them. */
function optionsOf(list: RecordRow[], key: string, label: (value: string) => string = value => value): Filter['options'] {
  return [...new Set(list.map(row => row.keys?.[key]).filter((value): value is string => typeof value === 'string' && value !== '' && !/[:,]/.test(value)))].sort()
    .slice(0, 100).map(value => ({ value, label: label(value) }));
}

// The canvas's words for stored values (#1693 decision 2). Impact is
// added_value; Effort is effort, whose S, M and L read Low, Medium and High,
// and an old XL High. Review is an old must-have state and reads In progress.
const LEVEL: Record<string, string> = { high: 'High', medium: 'Medium', low: 'Low' };
const IMPACT_KEY: Record<string, string> = { High: 'high', Medium: 'medium', Low: 'low' };
const EFFORT_KEY: Record<string, string> = { S: 'low', M: 'medium', L: 'high', XL: 'high' };
const MUST_KEY: Record<string, string> = { Backlog: 'not_started', 'In Progress': 'in_progress', Review: 'in_progress', Done: 'done', Blocked: 'blocked' };
const MUST_LABEL: Record<string, string> = { blocked: 'Blocked', in_progress: 'In progress', not_started: 'Not started', done: 'Done' };
const COLUMN_LABEL: Record<string, string> = { now: 'Now', next: 'Next', later: 'Later', done: 'Done' };
const FILING_LABEL: Record<string, string> = { overdue: 'Overdue', due_soon: 'Due soon', upcoming: 'Upcoming', filed: 'Filed' };
const FEEDS_LABEL: Record<string, string> = { use_of_funds: 'Use of funds', kpis: 'KPIs', team: 'Team' };
const known = <T,>(map: Record<string, T>, key: unknown): T | null => typeof key === 'string' && Object.hasOwn(map, key) ? map[key] : null;
const longDate = (date: Date) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(date);
const percent = (n: number) => `${Math.round(n * 100) / 100}%`;
function addMonths(date: Date, months: number): Date {
  const out = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1));
  const last = new Date(Date.UTC(out.getUTCFullYear(), out.getUTCMonth() + 1, 0)).getUTCDate();
  out.setUTCDate(Math.min(date.getUTCDate(), last));
  return out;
}
/** "4y · cliff 1 Jan 2027", or "no cliff" when the cliff is 0. Null without a start date. */
function vestingText(start: unknown, cliff: unknown, total: unknown): string | null {
  const from = typeof start === 'string' ? dateOnly(start.slice(0, 10)) : null;
  if (!from) return null;
  const months = total == null ? null : Number(total), cliffMonths = cliff == null ? null : Number(cliff);
  const length = months != null && Number.isFinite(months) && months > 0 ? `${Math.round(months / 12 * 100) / 100}y` : 'length not recorded';
  const cliffText = cliffMonths == null || !Number.isFinite(cliffMonths) ? 'cliff not recorded'
    : cliffMonths === 0 ? 'no cliff' : `cliff ${longDate(addMonths(from, cliffMonths))}`;
  return `${length} · ${cliffText}`;
}
/** Whole days from today (UTC) to a date, or null with no date. */
function daysUntil(raw: unknown): number | null {
  const date = typeof raw === 'string' ? dateOnly(raw.slice(0, 10)) : null;
  if (!date) return null;
  const now = new Date();
  return Math.round((date.getTime() - Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())) / 86400000);
}
/**
 * A filing's state (#1693 decision 8): filed when done, overdue when past due,
 * due soon within 30 days, else upcoming.
 */
function filingState(done: boolean, due: unknown): 'filed' | 'upcoming' | 'due_soon' | 'overdue' {
  if (done) return 'filed';
  const days = daysUntil(due);
  return days == null ? 'upcoming' : days < 0 ? 'overdue' : days <= 30 ? 'due_soon' : 'upcoming';
}
function filingText(state: string, due: unknown, kind: unknown = null): string {
  if (state === 'filed') return kind === 'ein' ? 'Issued' : 'Filed';
  if (state !== 'due_soon') return FILING_LABEL[state];
  const days = daysUntil(due)!;
  return days === 0 ? 'Due today' : `Due in ${days} ${days === 1 ? 'day' : 'days'}`;
}
/**
 * The Due filter's window. A filed filing with a past date is in none of the
 * four, since it is neither overdue nor ahead.
 */
function dueWindow(state: string, due: unknown): string {
  const days = daysUntil(due);
  return state === 'overdue' ? 'overdue' : days == null ? 'none' : days < 0 ? 'past' : days <= 30 ? 'next_30' : 'later';
}
/**
 * D5066 (#5066): four explicit proof states, never the ambiguous dash this
 * replaced. Stored is a proof uploaded under `build-proof/`. Unreadable is a
 * key typed before 461, which opens nothing — #4600's upload/open
 * permissions and file validation are unchanged by this: a key outside that
 * prefix still gets no "Open proof" action (`companyCreation.actions` in
 * `services/records/build.ts`), it is just named honestly here instead of
 * "Key recorded". With no key at all: Not expected yet for a filing that is
 * not yet due or overdue (there is nothing to chase), Missing for one that
 * is filed, overdue or due within 30 days and still has no proof on record.
 */
function proofText(key: unknown, state: string): string {
  if (typeof key === 'string' && key) return key.startsWith('build-proof/') ? 'Stored' : 'Unreadable';
  return state === 'upcoming' ? 'Not expected yet' : 'Missing';
}
function filingKeys(state: string, due: unknown): RecordRow['keys'] {
  const day = typeof due === 'string' && dateOnly(due.slice(0, 10)) ? due.slice(0, 10) : null;
  return { state, due: day, due_window: dueWindow(state, due) };
}
function feedsOf(raw: unknown): string[] {
  try {
    const list = typeof raw === 'string' ? JSON.parse(raw) : null;
    return Array.isArray(list) ? [...new Set(list.filter((key): key is string => typeof key === 'string' && Object.hasOwn(FEEDS_LABEL, key)))] : [];
  } catch { return []; }
}
function syncOf(configJson: unknown): string {
  try {
    const config = typeof configJson === 'string' ? JSON.parse(configJson) : null;
    return ['live', 'hourly', 'daily', 'manual'].includes(config?.sync_frequency) ? config.sync_frequency : 'live';
  } catch { return 'live'; }
}
function card(slug: Slug, state: Card['state'], series: ChartSpec[], range = 'Now', reason: string | null = null, next: Card['next'] = null): Card {
  const spec = MODULES.find(m => m[0] === slug)!;
  return { slug, name: spec[1], caption: spec[3], state, series, range, reason, next };
}
function next(p: Project, slug: Slug, text: string | null, add = false): Card['next'] {
  return text ? { text, href: `/build/${slug}?project=${p.id}${add ? '&add=1' : ''}` } : null;
}
function figure(key: string, label: string, value: BuildFigure['value'], unit: string, source: string, state: BuildFigure['state'], reason: string | null = null): BuildFigure {
  return { key, label, value, unit, delta_30d: null, spark: [], source, as_of: null, state, reason };
}
function unreadableFigure(key: string, label: string, source: string): BuildFigure {
  return figure(key, label, null, 'count', source, 'unreadable', `${source} is unreadable.`);
}
function dateOnly(raw: unknown): Date | null {
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const date = new Date(`${raw}T00:00:00Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== raw ? null : date;
}
function failureDate(raw: unknown): string | null {
  const date = typeof raw === 'string' ? dateOnly(raw.slice(0, 10)) : null;
  return date ? new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(date) : null;
}
// Build's Connect a tool for one tool, keeping the venture (D686 §5.4): the
// sheet reads the project from `project_id`, so a link without it opens on
// whichever venture the page picks first.
function connectHref(providerKey: string, projectId: number): string {
  return `/build/connect?tool=${encodeURIComponent(providerKey)}&project_id=${encodeURIComponent(String(projectId))}`;
}
function reconnect(providerKey: string, failedAt: unknown, projectId: number, fallbackName = providerKey): Card['next'] {
  const name = getDescriptor(providerKey)?.display_name ?? fallbackName;
  const since = failureDate(failedAt);
  return { text: `Reconnect ${name}${since ? ` · failing since ${since}` : ''}`, href: connectHref(providerKey, projectId) };
}

const FEATURE_FROM = `FROM mvp_features f
       LEFT JOIN pain_groups pg ON pg.id = f.pain_group_id AND pg.project_id = f.project_id
       LEFT JOIN hypotheses h ON h.id = f.hypothesis_id AND h.project_id = f.project_id
      WHERE f.project_id = ?`;
const FEATURE_COLS = `SELECT f.id, f.title, f.added_value, f.effort, f.pain_group_id, f.hypothesis_id, f.description, f.scope,
            pg.title AS pain_theme, h.claim AS hypothesis,
            EXISTS (SELECT 1 FROM roadmap_okrs ro WHERE ro.project_id = f.project_id AND ro.feature_id = f.id) AS on_roadmap`;
/**
 * #4603 part 2 (D4603): a module list's keys as SQL. Each key is the exact
 * stored-value mapping its row's `keys` use; `orders` are its ordinal sorts
 * (the `ListSpec.orders` it answers); `readOrder` is the read's own ORDER BY,
 * which breaks ties as `pageBuildRows` breaks them. A key not in `keys`, a
 * search, or a sort on anything but an ordinal key reads every record and
 * pages in memory, as before.
 */
type ListSql = { keys: Record<string, string>; orders: Record<string, readonly string[]>; defaultSort: string; readOrder: string;
  /**
   * A key whose filter is not its sort expression: `pageBuildRows` lowercases a
   * filtered value but ranks it as stored. `values` are the only filter values
   * SQL answers; any other value pages in memory.
   */
  filters?: Record<string, { sql: string; values: readonly string[] }> };
type PageSql = { where: string; binds: string[]; order: string; page: number };

/** The SQL that answers this query's page, or null when it must be paged in memory. */
function listPageSql(list: ListSql, query: Query): PageSql | null {
  if ((query.q ?? '').trim()) return null;
  const where: string[] = []; const binds: string[] = [];
  for (const part of (query.filter ?? '').split(',').filter(Boolean)) {
    const at = part.indexOf(':');
    if (at <= 0) continue;
    const key = part.slice(0, at), wanted = part.slice(at + 1).toLocaleLowerCase();
    const own = list.filters && Object.hasOwn(list.filters, key) ? list.filters[key] : null;
    if (own ? !own.values.includes(wanted) : !Object.hasOwn(list.keys, key)) return null;
    where.push(' AND COALESCE(' + (own ? own.sql : list.keys[key]) + ", '') = ?");
    binds.push(wanted);
  }
  const sort = query.sort || list.defaultSort;
  const desc = sort.startsWith('-'); const key = desc ? sort.slice(1) : sort;
  if (!Object.hasOwn(list.orders, key) || !Object.hasOwn(list.keys, key)) return null;
  // Each value is a fixed key value from `orders`, never the query's.
  const rank = '(CASE ' + list.keys[key] + ' ' + list.orders[key].map((v, i) => `WHEN '${v}' THEN ${i}`).join(' ') + ' END)';
  // Unknown values last either way; ties in read order, as `pageBuildRows` keeps them.
  return { where: where.join(''), binds, order: '(' + rank + ' IS NULL), ' + rank + (desc ? ' DESC, ' : ' ASC, ') + list.readOrder, page: pageOf(query.page) };
}

/**
 * One SQL page of a list: its rows, and its total, a `COUNT(*)` with the same
 * predicates (or `all`, the unfiltered count the reader already holds).
 * `cols` and `from` are fixed fragments whose one placeholder is the project.
 */
async function sqlPage(env: Env, cols: string, from: string, sql: PageSql, projectId: number, all: number) {
  // Built from fixed fragments and a ListSql's keys only; every value is bound.
  const total = sql.where ? number((await env.DB.prepare('SELECT COUNT(*) AS n ' + from + sql.where).bind(projectId, ...sql.binds).first<{ n: number }>())?.n) : all;
  const found = rows(await env.DB.prepare(cols + ' ' + from + sql.where + ' ORDER BY ' + sql.order + ' LIMIT ? OFFSET ?')
    .bind(projectId, ...sql.binds, PAGE_SIZE, (sql.page - 1) * PAGE_SIZE).all<any>());
  return { found, paged: { total, page: sql.page, page_size: PAGE_SIZE } };
}

/** #6030: the evidence kind, as `featureRow`'s `keys.evidence` reads it. */
const EVIDENCE_SQL = "(CASE WHEN pg.title IS NOT NULL THEN 'pain' WHEN h.claim IS NOT NULL THEN 'hypothesis' ELSE 'none' END)";
export const EVIDENCE_KINDS = [['pain', 'Pain linked'], ['hypothesis', 'Hypothesis linked'], ['none', 'No evidence link']] as const;
const FEATURE_ORDERS = { impact: ['high', 'medium', 'low'], effort: ['low', 'medium', 'high'] } as const;
/** Solution design's list keys, the mapping the row's `keys` use (`LEVEL`, `IMPACT_KEY`, `EFFORT_KEY`). */
const FEATURE_LIST: ListSql = {
  keys: {
    // #5067: a hypothesis is a link too (the row already read it that way;
    // the filter and the chart had not).
    linked: "(CASE WHEN pg.title IS NOT NULL OR h.claim IS NOT NULL THEN 'yes' ELSE 'no' END)",
    // #6030 (BD7): the evidence filter names its link kind. A pain theme comes
    // first, so a feature linked to both is Pain linked; Hypothesis linked is
    // a feature whose only evidence is a hypothesis; No evidence link is neither.
    evidence: EVIDENCE_SQL,
    impact: "(CASE f.added_value WHEN 'High' THEN 'high' WHEN 'Medium' THEN 'medium' WHEN 'Low' THEN 'low' END)",
    effort: "(CASE f.effort WHEN 'S' THEN 'low' WHEN 'M' THEN 'medium' WHEN 'L' THEN 'high' WHEN 'XL' THEN 'high' END)",
  },
  orders: FEATURE_ORDERS, defaultSort: 'impact', readOrder: 'f.sort_order, f.id',
};

function featureRow(f: any, projectId?: number): RecordRow {
  const impact = known(IMPACT_KEY, f.added_value), effort = known(EFFORT_KEY, f.effort);
  // #6030 (BD7): one evidence cell, linking each record the feature cites. A
  // feature with neither a pain theme nor a hypothesis says so; its row offers
  // Link evidence. #5067: keys.linked still reads a pain theme OR a hypothesis.
  const pid = projectId ?? f.project_id;
  const q = pid != null ? `?project=${pid}` : '';
  const links: Array<{ text: string; href?: string }> = [];
  if (f.pain_theme != null) links.push({ text: `Pain · ${f.pain_theme}`, ...(f.pain_group_id != null ? { href: `/validate/problem-discovery/${f.pain_group_id}${q}` } : {}) });
  if (f.hypothesis != null) links.push({ text: `Hypothesis · ${f.hypothesis}`, ...(f.hypothesis_id != null ? { href: `/validate/experiments/${f.hypothesis_id}${q}` } : {}) });
  const evidence: Cell = links.length
    ? { text: links.map((l) => l.text).join(' · '), links }
    : { text: 'No evidence link', tone: 'warn' };
  const kind = f.pain_theme != null ? 'pain' : f.hypothesis != null ? 'hypothesis' : 'none';
  return record(f.id, {
    feature: f.title, evidence,
    impact: impact ? LEVEL[impact] : f.added_value ?? null, effort: effort ? LEVEL[effort] : f.effort ?? null,
  }, {
    linked: (f.pain_theme != null || f.hypothesis != null) ? 'yes' : 'no', evidence: kind, impact, effort,
    // #6030: the row's plan marks. Scope `core` is an MVP must-have; on_roadmap is an OKR naming it.
    scope: f.scope ?? null, must_have: f.scope === 'core' ? 'yes' : 'no', on_roadmap: Number(f.on_roadmap) > 0 ? 'yes' : 'no',
  },
  { title: f.title, description: f.description ?? null, pain_group_id: f.pain_group_id ?? null, hypothesis_id: f.hypothesis_id ?? null,
    added_value: f.added_value ?? null, effort: f.effort ?? null, scope: f.scope ?? null });
}

/** Every feature, in read order. The in-memory path, and what part 2's tests compare the SQL page against. */
export async function solutionFeatureRows(env: Env, projectId: number): Promise<RecordRow[]> {
  // A literal, so the schema guard reads its columns (the paged reads below are built and are not read by it).
  return rows(await env.DB.prepare(
    `SELECT f.id, f.title, f.added_value, f.effort, f.pain_group_id, f.hypothesis_id, f.description, f.scope,
            pg.title AS pain_theme, h.claim AS hypothesis,
            EXISTS (SELECT 1 FROM roadmap_okrs ro WHERE ro.project_id = f.project_id AND ro.feature_id = f.id) AS on_roadmap
       FROM mvp_features f
       LEFT JOIN pain_groups pg ON pg.id = f.pain_group_id AND pg.project_id = f.project_id
       LEFT JOIN hypotheses h ON h.id = f.hypothesis_id AND h.project_id = f.project_id
      WHERE f.project_id = ? ORDER BY f.sort_order, f.id`,
  ).bind(projectId).all<any>()).map((f) => featureRow(f, projectId));
}

async function solution(env: Env, p: Project, viewer: Viewer, opts: ReadOpts = FULL): Promise<ModuleRead> {
  // #4603 part 2: the card's counts are aggregates; neither the overview nor the card reads a feature row.
  // #5067: linked agrees with the row and the list filter — a pain theme OR a hypothesis.
  const counts = await env.DB.prepare(
    `SELECT COUNT(*) AS n, COALESCE(SUM(CASE WHEN pg.title IS NOT NULL OR h.claim IS NOT NULL THEN 1 ELSE 0 END), 0) AS linked,
            COALESCE(SUM(CASE WHEN pg.title IS NOT NULL THEN 1 ELSE 0 END), 0) AS pain,
            COALESCE(SUM(CASE WHEN pg.title IS NULL AND h.claim IS NOT NULL THEN 1 ELSE 0 END), 0) AS hypothesis
       FROM mvp_features f
       LEFT JOIN pain_groups pg ON pg.id = f.pain_group_id AND pg.project_id = f.project_id
       LEFT JOIN hypotheses h ON h.id = f.hypothesis_id AND h.project_id = f.project_id
      WHERE f.project_id = ?`,
  ).bind(p.id).first<{ n: number; linked: number; pain: number; hypothesis: number }>();
  const featureCount = number(counts?.n), linked = number(counts?.linked);
  const unlinked = featureCount - linked;
  const evidenceCount: Record<string, number> = { pain: number(counts?.pain), hypothesis: number(counts?.hypothesis), none: unlinked };
  // Risks are counted, never listed: the owner dropped the module page's `facts.risks` list (#4603 part 2, 2026-11-07).
  const bySeverity = new Map(rows(await env.DB.prepare(
    'SELECT severity, COUNT(*) AS n FROM venture_risks WHERE project_id = ? GROUP BY severity',
  ).bind(p.id).all<{ severity: string | null; n: number }>()).map(r => [r.severity, number(r.n)]));
  const severity = ['high', 'medium', 'low'].map(s => bySeverity.get(s) ?? 0);
  const riskCount = [...bySeverity.values()].reduce((a, b) => a + b, 0);
  const series: ChartSpec[] = [];
  if (featureCount) series.push({ kind: 'stack', rows: [{ label: 'Features', parts: [linked, unlinked] }], tones: ['v1', 'grey'], legend: [{ label: 'Linked', tone: 'v1' }, { label: 'Unlinked', tone: 'grey' }] });
  if (riskCount) series.push({ kind: 'stack', rows: [{ label: 'Risks', parts: severity }], tones: ['bad', 'warn', 'grey'], legend: ['High', 'Medium', 'Low'].map((label, i) => ({ label, tone: ['bad', 'warn', 'grey'][i] })) });
  let featureRows: RecordRow[] = [];
  let paged: ModuleRead['paged'];
  if (opts.rows) {
    const sql = opts.query ? listPageSql(FEATURE_LIST, opts.query) : null;
    if (sql) {
      const read = await sqlPage(env, FEATURE_COLS, FEATURE_FROM, sql, p.id, featureCount);
      featureRows = read.found.map((f) => featureRow(f, p.id));
      paged = read.paged;
    } else featureRows = await solutionFeatureRows(env, p.id);
  }
  const levels = options([['high', 'High'], ['medium', 'Medium'], ['low', 'Low']]);
  const any = featureCount || riskCount;
  return { card: card('solution-design', any ? 'ok' : 'empty', series, 'Now', any ? null : 'No features yet. Linked and unlinked features appear here.', any ? next(p, 'solution-design', unlinked ? `Link ${unlinked} features to a pain theme or hypothesis` : null) : next(p, 'solution-design', 'Add feature', true)),
    cols: [['feature', 'Feature'], ['evidence', 'Evidence link'], ['impact', 'Impact'], ['effort', 'Effort']].map(([key, label]) => ({ key, label })), rows: featureRows,
    // #6030 (BD7): the evidence filter, each option with its count from the aggregate above.
    list: { filters: [{ key: 'evidence', label: 'Evidence link', options: EVIDENCE_KINDS.map(([value, label]) => ({ value, label, count: evidenceCount[value] })) }, { key: 'impact', label: 'Impact', options: levels }, { key: 'effort', label: 'Effort', options: levels }],
      sort: { key: 'impact', label: 'Impact' }, orders: { impact: [...FEATURE_ORDERS.impact], effort: [...FEATURE_ORDERS.effort] } },
    ...(paged ? { paged } : {}),
    facts: { features: featureCount, linked }, ...(opts.parts ? { parts: { from_code: await fromCode(env, p.id), vercel_runtime: await runsOnVercel(env, p, viewer) } } : {}) };
}

/** D1097 (#2962): Solution design's "Runs on" from Vercel (VC4a). Its own read, Unreadable on its own. */
async function runsOnVercel(env: Env, p: Project, viewer: Viewer) {
  try { return await vercelRuntime(env, p, viewer, await projectMember(env, p, viewer)); }
  catch (error) {
    console.error('[cycle_build] vercel runtime read failed', (error as Error)?.message);
    return { state: 'unreadable', items: [], reason: VERCEL_UNREADABLE };
  }
}

/**
 * D782 (#2114): what GitHub brought to Solution design — Built with, the
 * proposals waiting for Accept or Dismiss, and the accepted notes. Its own
 * failure leaves the features and risks readable.
 */
async function fromCode(env: Env, projectId: number) {
  try { return { state: 'ok', ...(await solutionDesignFromCode(env, projectId)) }; }
  catch (error) {
    console.error('[cycle_build] solution_design_* read failed', error);
    return { state: 'unreadable', reason: 'What GitHub proposed could not be read.' };
  }
}

/**
 * #4603 part 2b (D4603): Prototype / MVP's must-haves. The row's `keys` and
 * these SQL keys are one mapping (`MUST_KEY`; a hypothesis only when its
 * claim is read), so the SQL page and `pageBuildRows` agree.
 */
const MUST_FROM = `FROM mvp_features f
       LEFT JOIN hypotheses h ON h.id = f.hypothesis_id AND h.project_id = f.project_id
       LEFT JOIN users u ON u.id = f.owner_user_id
      WHERE f.project_id = ? AND f.is_must_have = 1`;
const MUST_COLS = 'SELECT f.id, f.title, f.delivery_status, f.hypothesis_id, f.due_date, u.name AS owner, h.claim AS test_hypothesis';
const MUST_ORDERS = { state: ['blocked', 'in_progress', 'not_started', 'done'] } as const;
const MUST_LIST: ListSql = {
  keys: {
    state: "(CASE f.delivery_status WHEN 'Backlog' THEN 'not_started' WHEN 'In Progress' THEN 'in_progress' WHEN 'Review' THEN 'in_progress' WHEN 'Done' THEN 'done' WHEN 'Blocked' THEN 'blocked' END)",
    hypothesis: "(CASE WHEN h.claim IS NOT NULL THEN CAST(f.hypothesis_id AS TEXT) ELSE 'none' END)",
  },
  orders: MUST_ORDERS, defaultSort: 'state', readOrder: 'f.sort_order, f.id',
};
const mustHypothesis = (f: any): string => f.test_hypothesis != null ? String(f.hypothesis_id) : 'none';
function mustRow(f: any): RecordRow {
  const state = known(MUST_KEY, f.delivery_status);
  // D6031 (#6031): no `tests` cell. It showed the hypothesis's claim under "Tests" as if it were a test;
  // the hypothesis stays the Hypothesis filter's key, and the Test, Built and Tested cells come from `withMustMarks`.
  return record(f.id, { must_have: f.title, state: state ? MUST_LABEL[state] : f.delivery_status ?? null, owner: f.owner, due: f.due_date },
    { state, hypothesis: mustHypothesis(f) }, { due_date: f.due_date ?? null });
}

/**
 * D6031 (#6031, BD8): what each must-have's test sessions say, for these ids only (the page's 25, or every
 * must-have on the in-memory path, which reads them all anyway, in chunks under D1's bound-parameter limit): the latest session's title, newest dated
 * first and then undated by id, and how many done sessions recorded a finding. One statement over
 * `idx_mvp_test_sessions_feature`. A failed read is null, and only the Test and Tested cells say so.
 */
type MustTests = Map<number, { latest: string | null; evidenced: number }>;
/** D1 binds at most 100 parameters to a statement; the project takes one. */
const TEST_IDS_PER_READ = 90;
async function mustTests(env: Env, projectId: number, ids: number[]): Promise<MustTests | null> {
  const out: MustTests = new Map();
  try {
    for (let at = 0; at < ids.length; at += TEST_IDS_PER_READ) {
      const chunk = ids.slice(at, at + TEST_IDS_PER_READ);
      // The ids as bound placeholders, not `json_each`: D1 counts each `json_each` row as a row read (#4603's budget).
      const marks = chunk.map(() => '?').join(', ');
      const found = rows(await env.DB.prepare(
        `SELECT s.feature_id,
                SUM(CASE WHEN s.status = 'done' AND EXISTS (SELECT 1 FROM mvp_test_findings t WHERE t.session_id = s.id) THEN 1 ELSE 0 END) AS evidenced,
                (SELECT l.title FROM mvp_test_sessions l WHERE l.project_id = s.project_id AND l.feature_id = s.feature_id
                  ORDER BY l.held_on IS NULL, l.held_on DESC, l.id DESC LIMIT 1) AS latest
           FROM mvp_test_sessions s
          WHERE s.project_id = ? AND s.feature_id IN (${marks})
          GROUP BY s.feature_id`,
      ).bind(projectId, ...chunk).all<{ feature_id: number; evidenced: number; latest: string | null }>());
      for (const r of found) out.set(number(r.feature_id), { latest: r.latest ?? null, evidenced: number(r.evidenced) });
    }
    return out;
  } catch (error) {
    console.error('[cycle_build] mvp test sessions read failed', (error as Error)?.message);
    return null;
  }
}

const UNAVAILABLE: Cell = { text: 'Unavailable', tone: 'warn' };
const NOT_EXPECTED: Cell = { text: 'Not expected yet', tone: 'grey' };
/** Before a must-have is done, no proof is due yet; once it is done (or blocked, or in an unknown state), a missing one is Not recorded (null). */
const notYet = (state: string | null): Cell => state === 'not_started' || state === 'in_progress' ? NOT_EXPECTED : null;
/** A day from a date or a timestamp (Vercel's `in_production_since` is a timestamp). */
const dayOf = (raw: unknown): string | null => { const d = typeof raw === 'string' ? dateOnly(raw.slice(0, 10)) : null; return d ? longDate(d) : null; };

/**
 * D6031: Built, from what GitHub and Vercel brought (the module page's own `parts`, no further read), else
 * the must-have's delivery status. A GitHub part that could not be read makes Built Unavailable; it never
 * touches Tested, and Tested never touches Built.
 */
export function builtMark(id: number, state: string | null, github: any, vercel: any): Cell {
  if (!github || github.state === 'unreadable') return UNAVAILABLE;
  const fed = Array.isArray(github.must_haves) ? github.must_haves.find((m: any) => m.id === id) : null;
  if (fed?.state === 'built') {
    const shipped = vercel?.state === 'ok' && Array.isArray(vercel.must_haves) ? vercel.must_haves.find((m: any) => m.feature_id === id) : null;
    const since = dayOf(shipped?.in_production_since);
    return { text: since ? `Built · in production since ${since}` : 'Built', tone: 'ok' };
  }
  if (fed && (fed.state === 'in_progress' || fed.state === 'in_review')) return { text: fed.label, tone: 'v1' };
  if (state === 'done') return { text: 'Built', tone: 'ok' };
  return notYet(state);
}
/** D6031: Tested, from the must-have's own sessions and findings: a done session that recorded a finding. */
function testedMark(tests: MustTests | null, id: number, state: string | null): Cell {
  if (!tests) return UNAVAILABLE;
  return (tests.get(id)?.evidenced ?? 0) > 0 ? { text: 'Tested', tone: 'ok' } : notYet(state);
}
/** D6031: the Test cell names the latest session; with none, it says what Tested says. */
function testCell(tests: MustTests | null, id: number, state: string | null): Cell {
  if (!tests) return UNAVAILABLE;
  return tests.get(id)?.latest ?? notYet(state);
}
/** The rows with their Test and Tested cells, and Built when the page read its parts. */
function withMustMarks(list: RecordRow[], tests: MustTests | null, parts: { github: any; vercel: any } | null): RecordRow[] {
  return list.map(r => {
    const id = number(r.id), state = typeof r.keys?.state === 'string' ? r.keys.state : null;
    return { ...r, cells: { ...r.cells, test: testCell(tests, id, state), ...(parts ? { built: builtMark(id, state, parts.github, parts.vercel) } : {}), tested: testedMark(tests, id, state) } };
  });
}
/** The Hypothesis filter's options, from each must-have's hypothesis (every one, or one row per distinct hypothesis). */
function mustHypothesisOptions(list: any[]): Filter['options'] {
  const tests = new Map(list.filter(f => f.test_hypothesis != null).map(f => [String(f.hypothesis_id), String(f.test_hypothesis)]));
  return optionsOf(list.map(f => record(f.id ?? 0, {}, { hypothesis: mustHypothesis(f) })), 'hypothesis', id => id === 'none' ? 'No hypothesis' : tests.get(id) ?? id);
}

/** Every must-have, in read order. The in-memory path, and what part 2b's tests compare the SQL page against. */
export async function prototypeMustRows(env: Env, projectId: number): Promise<RecordRow[]> {
  return (await mustHaves(env, projectId)).map(mustRow);
}
async function mustHaves(env: Env, projectId: number): Promise<any[]> {
  // A literal, so the schema guard reads its columns (the paged read is built and is not read by it).
  return rows(await env.DB.prepare(
    `SELECT f.id, f.title, f.delivery_status, f.hypothesis_id, f.due_date, u.name AS owner, h.claim AS test_hypothesis
       FROM mvp_features f
       LEFT JOIN hypotheses h ON h.id = f.hypothesis_id AND h.project_id = f.project_id
       LEFT JOIN users u ON u.id = f.owner_user_id
      WHERE f.project_id = ? AND f.is_must_have = 1 ORDER BY f.sort_order, f.id`,
  ).bind(projectId).all<any>());
}

const BURN_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** A real day's ISO week: its Monday (`YYYY-MM-DD`) and its number. */
function isoWeekOf(day: Date): { monday: string; week: number } {
  const monday = new Date(day.valueOf() - ((day.getUTCDay() + 6) % 7) * 86400_000);
  const thursday = new Date(monday.valueOf() + 3 * 86400_000);
  const jan1 = Date.UTC(thursday.getUTCFullYear(), 0, 1);
  return { monday: monday.toISOString().slice(0, 10), week: 1 + Math.floor((thursday.valueOf() - jan1) / (7 * 86400_000)) };
}
/**
 * D6025 (#6025): the burn-up's points, from Done must-haves per day of completion. By month when
 * completions fall in three months or more (`2026-07`, dated the 1st, as before); otherwise by ISO
 * week (`W45`, dated its Monday) when they fall in three weeks or more; otherwise by day (`12 Nov`).
 * Only real days are grouped by week or day; a line still needs three real points, so fewer stays
 * `too_little` and no point is invented. Each point's value is the count in that period, in date order.
 */
export function burnupPoints(perDay: Array<[string, number]>): Array<{ date: string; label: string; n: number }> {
  const add = (into: Map<string, { date: string; label: string; n: number }>, key: string, date: string, label: string, n: number) => {
    const at = into.get(key);
    if (at) at.n += n; else into.set(key, { date, label, n });
  };
  const months = new Map<string, { date: string; label: string; n: number }>();
  for (const [day, n] of perDay) add(months, day.slice(0, 7), `${day.slice(0, 7)}-01`, day.slice(0, 7), n);
  const sorted = (m: Map<string, { date: string; label: string; n: number }>) => [...m.values()].sort((a, b) => a.date.localeCompare(b.date));
  if (months.size >= 3) return sorted(months);
  const weeks = new Map<string, { date: string; label: string; n: number }>();
  const days = new Map<string, { date: string; label: string; n: number }>();
  for (const [raw, n] of perDay) {
    const day = dateOnly(raw.slice(0, 10));
    if (!day) continue;
    const { monday, week } = isoWeekOf(day);
    add(weeks, monday, monday, `W${String(week).padStart(2, '0')}`, n);
    add(days, raw.slice(0, 10), raw.slice(0, 10), `${day.getUTCDate()} ${BURN_MONTHS[day.getUTCMonth()]}`, n);
  }
  return weeks.size >= 3 ? sorted(weeks) : days.size >= 3 ? sorted(days) : sorted(months);
}

async function prototype(env: Env, p: Project, viewer: Viewer, opts: ReadOpts = FULL): Promise<ModuleRead> {
  // #4603 part 2b: the card and facts are aggregates; neither the overview nor the card reads a must-have row.
  // #4603 part 3: one scan of the must-haves, grouped by state, hypothesis and day of completion (a Done
  // must-have's, when dated; D6025 made it the day, so the burn-up can fall back to weeks or days), gives the counts, the burn-up and the Hypothesis filter's options; each group's
  // claim is looked up once. `missing` is the page's dominant action (D6031, BD8): the next blocked
  // must-have, else the next one due (the earliest due date), else the first not done, each in read order
  // on a tie; as `[title, status]`. Three LIMIT 1 subqueries rather than one sorted scan, so each stops at
  // its first match: the blocked one on `idx_mvp_features_must_groups`, the due one on `idx_mvp_features_must_due`.
  const groups = rows(await env.DB.prepare(
    `SELECT g.status, g.hypothesis_id, h.claim AS test_hypothesis, g.day, g.n,
            COALESCE(
              (SELECT json_array(title, delivery_status) FROM mvp_features WHERE project_id = ? AND is_must_have = 1 AND delivery_status = 'Blocked'
                ORDER BY sort_order, id LIMIT 1),
              (SELECT json_array(title, delivery_status) FROM mvp_features WHERE project_id = ? AND is_must_have = 1 AND due_date > ''
                AND delivery_status IS NOT 'Done' ORDER BY due_date, sort_order, id LIMIT 1),
              (SELECT json_array(title, delivery_status) FROM mvp_features WHERE project_id = ? AND is_must_have = 1 AND delivery_status IS NOT 'Done'
                ORDER BY sort_order, id LIMIT 1)) AS missing,
            (SELECT COUNT(*) FROM mvp_features WHERE project_id = ? AND is_must_have = 1 AND due_date > '' AND due_date < ?
                AND delivery_status IS NOT 'Done') AS overdue
       FROM (SELECT delivery_status AS status, hypothesis_id,
                    CASE WHEN delivery_status = 'Done' AND done_at IS NOT NULL AND done_at <> '' THEN substr(done_at, 1, 10) END AS day,
                    COUNT(*) AS n
               FROM mvp_features WHERE project_id = ? AND is_must_have = 1
              GROUP BY delivery_status, hypothesis_id, day) g
       LEFT JOIN hypotheses h ON h.id = g.hypothesis_id AND h.project_id = ?`,
  ).bind(p.id, p.id, p.id, p.id, new Date().toISOString().slice(0, 10), p.id, p.id).all<{ status: string; hypothesis_id: unknown; test_hypothesis: string | null; day: string | null; n: number; missing: string | null; overdue: number | null }>());
  const total = groups.reduce((t, g) => t + number(g.n), 0);
  const doneCount = groups.filter(g => g.status === 'Done').reduce((t, g) => t + number(g.n), 0);
  const blockedCount = groups.filter(g => g.status === 'Blocked').reduce((t, g) => t + number(g.n), 0);
  const nextMust = ((raw) => { try { const v = raw ? JSON.parse(raw) : null; return Array.isArray(v) && typeof v[0] === 'string' ? { title: v[0], blocked: v[1] === 'Blocked' } : null; } catch { return null; } })(groups[0]?.missing);
  const nextText = nextMust ? `${nextMust.blocked ? 'Unblock' : 'Complete'} ${nextMust.title}` : null;
  // #6027 (D6027): overdue must-haves (not Done, a due date before today, UTC) for the overview's Needs attention
  // and focus: a scalar subquery of this statement, so no statement is added. `due_date < today` equals comparing its
  // first ten characters with today's ten; the range walks D6031's `idx_mvp_features_must_due`, so only must-haves
  // dated before today are read.
  const overdue = number(groups[0]?.overdue);
  // Done must-haves per month, week or day of completion (D6025).
  const points = burnupPoints(groups.filter(g => g.day != null).map(g => [String(g.day), number(g.n)]));
  let cumulative = 0;
  const dated: Array<{ date: string; value: number | null; label: string }> = points.map(point => ({ date: point.date, value: (cumulative += point.n), label: point.label }));
  const ship = dateOnly(p.mvp_target_date);
  if (ship) dated.push({ date: p.mvp_target_date!, value: null, label: 'Ship' });
  dated.sort((a, b) => a.date.localeCompare(b.date));
  const mark = ship ? dated.findIndex(point => point.label === 'Ship') : -1;
  const series = points.length >= 3 ? [{ kind: 'line', values: dated.map(point => point.value), target: total,
    labels: dated.map((point, at) => ({ at, label: point.label })),
    ...(mark >= 0 ? { mark, mark_label: `Ship ${p.mvp_target_date}` } : {}) }] : [];
  const state = total === 0 ? 'empty' : points.length < 3 ? 'too_little' : 'ok';
  let mustRows: RecordRow[] = [];
  let hypotheses: Filter['options'] = [];
  let paged: ModuleRead['paged'];
  // D1083 (#2948): From Lovable, the project's one app link, under From GitHub.
  // D1098 (#2963): From Vercel, the Live strip and each must-have's preview.
  // Read before the rows' marks, which take Built from GitHub and Vercel (D6031).
  const parts = opts.parts ? {
    github: await prototypeGithub(env, p),
    // D1082 (#2947, LV7): Build in Lovable's launch data rides under the same key, as `launch`.
    lovable: { ...(await lovablePart(env, p.id, 'build', [{ id: p.id, label: 'Prototype / MVP' }])), launch: await prototypeLovable(env, p, viewer) },
    vercel: await fromVercel('prototype_mvp', async () => mvpVercel(env, p.id, await projectMember(env, p, viewer))),
  } : null;
  if (opts.rows) {
    const sql = opts.query ? listPageSql(MUST_LIST, opts.query) : null;
    if (sql) {
      const read = await sqlPage(env, MUST_COLS, MUST_FROM, sql, p.id, total);
      mustRows = read.found.map(mustRow);
      paged = read.paged;
      // The filter offers every must-have's hypothesis, not the page's: the groups above carry each one.
      hypotheses = mustHypothesisOptions(groups);
    } else {
      const all = await mustHaves(env, p.id);
      mustRows = all.map(mustRow);
      hypotheses = mustHypothesisOptions(all);
    }
    mustRows = withMustMarks(mustRows, await mustTests(env, p.id, mustRows.map(r => number(r.id))), parts);
  }
  return { card: card('prototype-mvp', state, series, 'Since first completion', state === 'too_little' ? 'Fewer than three completion dates are recorded.' : state === 'empty' ? 'No must-haves yet. The burn-up toward the ship date appears here.' : null, state === 'empty' ? next(p, 'prototype-mvp', 'Add must-have', true) : next(p, 'prototype-mvp', nextText)),
    // D6031 (BD8): Test names the latest session; Built and Tested are each their own mark.
    cols: [['must_have', 'Must-have'], ['test', 'Test'], ['state', 'State'], ['owner', 'Owner'], ['due', 'Due'], ...(opts.parts ? [['built', 'Built']] : []), ['tested', 'Tested']].map(([key, label]) => ({ key, label })),
    rows: mustRows,
    list: { filters: [{ key: 'state', label: 'State', options: options(Object.entries(MUST_LABEL)) },
      { key: 'hypothesis', label: 'Hypothesis', options: hypotheses }],
    sort: { key: 'state', label: 'State' }, orders: { state: [...MUST_ORDERS.state] } },
    ...(paged ? { paged } : {}),
    // D6031: `blocked` is the summary line's third figure ("N of M must-haves complete · target <date> · N blocked");
    // `can_set_target` (the module page only) offers its Set control to a writer of `PATCH /project/target`.
    facts: { done: doneCount, total, blocked: blockedCount, overdue, target_date: p.mvp_target_date, ...(opts.pageFacts ? { can_set_target: canWrite(p, viewer) } : {}) },
    ...(parts ? { parts } : {}) };
}

/**
 * D1082 (#2947, LV7 and LV4): Build in Lovable beside Add must-have, for a
 * writer, and when Prototype / MVP was last opened in Lovable. A failed read
 * says so and keeps the module.
 */
async function prototypeLovable(env: Env, p: Project, viewer: Viewer) {
  try {
    const row = await env.DB.prepare(`SELECT MAX(opened_at) AS at FROM build_handoffs WHERE project_id = ? AND provider = 'lovable' AND record_table = 'projects' AND record_id = ?`)
      .bind(p.id, String(p.id)).first<{ at: string | null }>();
    return { state: 'ok', project_id: p.id, record: { kind: 'prototype', id: String(p.id) }, can_launch: canWrite(p, viewer), opened_at: row?.at ?? null };
  } catch {
    return { state: 'unreadable', reason: 'When this was last opened in Lovable could not be read.', project_id: p.id, record: { kind: 'prototype', id: String(p.id) }, can_launch: canWrite(p, viewer), opened_at: null };
  }
}

/** GitHub's state for a fed must-have, in the module's words (D782, #2112). */
const PR_STATE_LABEL: Record<string, string> = { planned: 'Planned', in_progress: 'In progress', in_review: 'In review', built: 'Built', dropped: 'Dropped' };
/** How many releases' checks the module lists, newest first; `releases_total` gives the rest's count. */
export const RELEASE_CHECKS_SHOWN = 12;

/**
 * D782 (#2112): Prototype / MVP's "From GitHub" part, from what the GitHub sync
 * wrote (`integrations/providers/github/mvp.ts`):
 *   - `must_haves`: each fed must-have with GitHub's state and its pull request
 *     link, a Dropped one included (it has left the must-haves; marking it a
 *     must-have again undoes that);
 *   - `releases`: each release's checks, newest first: the must-haves in it,
 *     then those not in it.
 * Its own read: a store this part cannot read makes the part Unreadable and
 * leaves the must-haves' table as it is.
 */
async function prototypeGithub(env: Env, p: Project) {
  try {
    const fed = rows(await env.DB.prepare(
      `SELECT id, title, pr_state, pr_url, is_must_have FROM mvp_features
        WHERE project_id = ? AND pr_state IS NOT NULL ORDER BY sort_order, id`,
    ).bind(p.id).all<any>());
    const checks = rows(await env.DB.prepare(
      `SELECT r.id AS release_id, r.repository, r.tag, r.name, r.published_at, r.url, k.in_release, f.id AS feature_id, f.title
         FROM mvp_release_checks k
         JOIN mvp_features f ON f.id = k.feature_id AND f.project_id = ?
         JOIN roadmap_releases r ON r.id = k.release_id AND r.project_id = f.project_id
        WHERE k.in_release IS NOT NULL
        ORDER BY r.published_at IS NULL, r.published_at DESC, r.id DESC, f.sort_order, f.id`,
    ).bind(p.id).all<any>());
    const byRelease = new Map<number, any>();
    for (const c of checks) {
      if (!byRelease.has(c.release_id)) {
        byRelease.set(c.release_id, { id: c.release_id, repository: c.repository, tag: c.tag, name: c.name ?? null, published_at: c.published_at ?? null,
          url: c.url ?? null, in: [] as Array<{ id: number; title: string }>, not_in: [] as Array<{ id: number; title: string }> });
      }
      byRelease.get(c.release_id)[number(c.in_release) === 1 ? 'in' : 'not_in'].push({ id: c.feature_id, title: c.title });
    }
    // D1084: a release's repository the founder marked "Synced with Lovable".
    const lovable = await lovableRepositories(env, p.id);
    const releases = [...byRelease.values()].map((r) => (lovable.has(r.repository) ? { ...r, synced_with: 'lovable' } : r));
    const empty = !fed.length && !releases.length;
    return {
      state: empty ? 'empty' : 'ok',
      must_haves: fed.map(f => ({ id: f.id, title: f.title, state: f.pr_state, label: PR_STATE_LABEL[f.pr_state] ?? null, url: f.pr_url ?? null, must_have: number(f.is_must_have) === 1 })),
      releases: releases.slice(0, RELEASE_CHECKS_SHOWN), releases_total: releases.length,
      reason: empty ? 'No pull request or release from GitHub yet. Connect GitHub and sync to bring them in.' : null,
    };
  } catch (error) {
    console.error('[cycle_build] mvp pull request state read failed', error);
    return { state: 'unreadable', must_haves: [], releases: [], releases_total: null, reason: 'GitHub\'s pull requests and release checks could not be read.' };
  }
}

/**
 * #4603 part 2b (D4603): Product roadmap's items. Column sorts by its stored
 * value (`pageBuildRows` ranks the key as stored) and filters by it lowercased
 * (as `pageBuildRows` compares). SQL's `LOWER` is ASCII-only, so only the four
 * column values filter in SQL: no non-ASCII character lowercases to a letter
 * of now, next, later or done, so `LOWER` and `toLocaleLowerCase` agree on them.
 * Theme and KPI are free text and filter in memory.
 */
/** The four columns, in board order: the list's ordinal sort, and what the writers accept (D690). */
const ROADMAP_COLUMNS = ['now', 'next', 'later', 'done'] as const;
/**
 * #6036 (D6036, BD25): Late is an item past its target date that is not Done; Unlinked is an item that
 * moves no feedback theme and no KPI. Each is ONE SQL expression, read by the facts' aggregate, by both
 * list paths (the SQL page and the in-memory one read the same column) and by the Late and Unlinked
 * filters, so the strip's count and the filtered list can never disagree. `a` is the table alias prefix.
 * A target date SQLite's `date()` cannot read is no date: never Late.
 */
const lateSql = (a: string) => `(CASE WHEN LOWER(COALESCE(${a}kanban_status, '')) <> 'done' AND date(${a}target_date) IS NOT NULL
      AND date(${a}target_date) < date('now') THEN 'yes' ELSE 'no' END)`;
const linkSql = (a: string) => `(CASE WHEN TRIM(COALESCE(${a}feedback_theme, '')) = '' AND TRIM(COALESCE(${a}kpi_key, '')) = '' THEN 'unlinked' ELSE 'linked' END)`;
const ROADMAP_FROM = `FROM roadmap_okrs o LEFT JOIN users u ON u.id = o.owner_user_id
      WHERE o.project_id = ?`;
const ROADMAP_COLS = 'SELECT o.id, o.objective, o.kanban_status, o.owner_user_id, o.target_date, o.kpi_key, o.feedback_theme, o.feature_id, u.name AS owner, '
  + `${lateSql('o.')} AS late, ${linkSql('o.')} AS link`;
const ROADMAP_LIST: ListSql = {
  keys: { column: 'o.kanban_status', late: lateSql('o.'), link: linkSql('o.') }, orders: { column: ROADMAP_COLUMNS }, defaultSort: 'column', readOrder: 'o.sort_order, o.id',
  filters: { column: { sql: 'LOWER(o.kanban_status)', values: ROADMAP_COLUMNS } },
};
/** #6036: what an item waits on (unresolved blockers' titles, in edge order) and how many items it blocks; its state is `okrGraph.ts`'s. */
type RoadmapLinks = { state: OkrState; waitsOn: string[]; blocks: number };
type RoadmapEdge = OkrEdge & { blocker: string | null; blocker_status: string | null };
/** Every dependency edge of the venture whose two ends are its own items, with the blocker's title and column: one read per module page. */
async function roadmapEdges(env: Env, projectId: number): Promise<RoadmapEdge[]> {
  return rows(await env.DB.prepare(
    `SELECT d.okr_id, d.blocks_okr_id, b.objective AS blocker, b.kanban_status AS blocker_status
       FROM okr_dependencies d
       JOIN roadmap_okrs b ON b.id = d.okr_id AND b.project_id = d.project_id
       JOIN roadmap_okrs t ON t.id = d.blocks_okr_id AND t.project_id = d.project_id
      WHERE d.project_id = ? ORDER BY d.id`,
  ).bind(projectId).all<RoadmapEdge>());
}
/** Each listed item's links. A blocker off this page still decides Blocked: its column came with its edge. */
function roadmapLinks(items: any[], edges: RoadmapEdge[]): Map<number, RoadmapLinks> {
  const nodes = new Map<number, { id: number; kanban_status: string | null }>();
  for (const e of edges) nodes.set(Number(e.okr_id), { id: Number(e.okr_id), kanban_status: e.blocker_status ?? null });
  for (const i of items) nodes.set(Number(i.id), { id: Number(i.id), kanban_status: i.kanban_status ?? null });
  const states = statesFor([...nodes.values()], edges);
  const out = new Map<number, RoadmapLinks>();
  for (const i of items) {
    const id = Number(i.id);
    const waitsOn = edges.filter(e => Number(e.blocks_okr_id) === id && !isResolved({ id: e.okr_id, kanban_status: e.blocker_status }))
      .map(e => (typeof e.blocker === 'string' && e.blocker.trim() ? e.blocker : `Item ${e.okr_id}`));
    // A Done item blocks nothing any more, whatever its edges say.
    const blocks = isResolved(i) ? 0 : edges.filter(e => Number(e.okr_id) === id).length;
    out.set(id, { state: states.get(id) ?? 'provisional', waitsOn, blocks });
  }
  return out;
}
const STATE_TONE: Record<OkrState, string> = { blocked: 'red', in_flight: 'blue', provisional: 'grey', done: 'green' };
const isPosthogKpi = (k: unknown) => typeof k === 'string' && k.startsWith('posthog-');
function roadmapRow(i: any, kpiWords: (k: unknown) => unknown, links: Map<number, RoadmapLinks>): RecordRow {
  const own = links.get(Number(i.id)) ?? { state: 'provisional' as OkrState, waitsOn: [], blocks: 0 };
  const late = i.late === 'yes';
  // #6036 (BD25): the State column says the word, what it waits on, and Late; never a colour alone.
  const stateText = [own.state === 'blocked' ? `Blocked · waits on ${own.waitsOn.join(', ')}` : STATE_LABELS[own.state],
    ...(own.blocks ? [`Blocks ${own.blocks}`] : []), ...(late ? ['Late'] : [])].join(' · ');
  // Moves reads the feedback theme an item answers and the KPI it moves.
  return record(i.id,
    { item: i.objective, column: i.kanban_status, state: { text: stateText, tone: late && own.state !== 'blocked' ? 'amber' : STATE_TONE[own.state] },
      moves: [i.feedback_theme, kpiWords(i.kpi_key)].filter(v => typeof v === 'string' && v.trim()).join(' · ') || null, owner: i.owner, date: i.target_date },
    { column: i.kanban_status ?? null, theme: i.feedback_theme ?? null, kpi: i.kpi_key ?? null,
      state: own.state, late: late ? 'yes' : 'no', link: i.link === 'unlinked' ? 'unlinked' : 'linked', blocks: own.blocks, waits_on: own.waitsOn.join(', ') || null },
    { objective: i.objective, kanban_status: i.kanban_status ?? null, owner_user_id: i.owner_user_id ?? null, target_date: i.target_date ?? null,
      kpi_key: i.kpi_key ?? null, feedback_theme: i.feedback_theme ?? null, feature_id: i.feature_id ?? null });
}
/** Every roadmap item, in read order. The in-memory path, and what part 2b's tests compare the SQL page against. */
export async function roadmapItemRows(env: Env, projectId: number): Promise<RecordRow[]> {
  const items = await roadmapItems(env, projectId);
  const kpiWords = await roadmapKpiWords(env, projectId, items.some(x => isPosthogKpi(x.kpi_key)));
  const links = roadmapLinks(items, await roadmapEdges(env, projectId));
  return items.map(i => roadmapRow(i, kpiWords, links));
}
async function roadmapItems(env: Env, projectId: number): Promise<any[]> {
  // A literal, so the schema guard reads its columns (the paged read is built and is not read by it).
  return rows(await env.DB.prepare(
    `SELECT o.id, o.objective, o.kanban_status, o.owner_user_id, o.target_date, o.kpi_key, o.feedback_theme, o.feature_id,
            u.name AS owner, ${lateSql('o.')} AS late, ${linkSql('o.')} AS link
       FROM roadmap_okrs o LEFT JOIN users u ON u.id = o.owner_user_id
      WHERE o.project_id = ? ORDER BY o.sort_order, o.id`,
  ).bind(projectId).all<any>());
}
/** D1606: a PostHog KPI reads its value and source, or why it has none, never its key. Read when any item names one, as before. */
async function roadmapKpiWords(env: Env, projectId: number, posthogNamed: boolean): Promise<(k: unknown) => unknown> {
  const posthog = posthogNamed ? await posthogKpiTexts(env, projectId) : new Map<string, string>();
  return (k: unknown) => (isPosthogKpi(k) ? posthog.get(k as string) ?? 'PostHog metric · Not recorded: no longer tracked' : k);
}

async function roadmap(env: Env, p: Project, viewer: Viewer, opts: ReadOpts = FULL): Promise<ModuleRead> {
  // #4603 part 2b: the card and facts are aggregates; neither the overview nor the card reads an item row.
  // The overview: one row per stored column value, with the Now/Next/Later/Done counts, the total, and whether any
  // item names a PostHog KPI. #4603 part 3: the module page also needs every Theme and KPI for its filters, so it
  // groups the one scan by column, theme and KPI instead of scanning again for them (one row per combination).
  // #6036 (BD25): each group also counts its Late and Unlinked items, so the strip's two figures are exact over
  // the whole list, paged or not, from the same scan (one aggregate, as D6034's backend list asks).
  type Group = { kanban_status: string; feedback_theme?: unknown; kpi_key?: unknown; n: number; posthog?: number; late: number; unlinked: number };
  const tallies = `SUM(CASE WHEN ${lateSql('')} = 'yes' THEN 1 ELSE 0 END) AS late, SUM(CASE WHEN ${linkSql('')} = 'unlinked' THEN 1 ELSE 0 END) AS unlinked`;
  const byColumn: Group[] = opts.rows
    ? rows(await env.DB.prepare(
      `SELECT kanban_status, feedback_theme, kpi_key, COUNT(*) AS n, ${tallies} FROM roadmap_okrs WHERE project_id = ?
        GROUP BY kanban_status, feedback_theme, kpi_key`,
    ).bind(p.id).all<Group>())
    : rows(await env.DB.prepare(
      `SELECT kanban_status, COUNT(*) AS n, MAX(CASE WHEN substr(kpi_key, 1, 8) = 'posthog-' THEN 1 ELSE 0 END) AS posthog, ${tallies}
         FROM roadmap_okrs WHERE project_id = ? GROUP BY kanban_status`,
    ).bind(p.id).all<Group>());
  const itemCount = byColumn.reduce((t, r) => t + number(r.n), 0);
  const lateCount = byColumn.reduce((t, r) => t + number(r.late), 0), unlinkedCount = byColumn.reduce((t, r) => t + number(r.unlinked), 0);
  const buckets = ROADMAP_COLUMNS.map(s => byColumn.filter(r => r.kanban_status === s).reduce((t, r) => t + number(r.n), 0));
  const posthogNamed = byColumn.some(r => (opts.rows ? isPosthogKpi(r.kpi_key) : number(r.posthog) === 1));
  // Items shipped per month: each month's distinct items moved to Done, one row per month.
  const months = new Map(rows(await env.DB.prepare(
    `SELECT substr(m.moved_at, 1, 7) AS month, COUNT(DISTINCT m.okr_id) AS n FROM okr_column_moves m
       JOIN roadmap_okrs o ON o.id = m.okr_id AND o.project_id = m.project_id
      WHERE m.project_id = ? AND m.to_status = 'done' AND datetime(m.moved_at) <= datetime('now')
      GROUP BY substr(m.moved_at, 1, 7)`,
  ).bind(p.id).all<{ month: string; n: number }>()).map(r => [String(r.month), number(r.n)]));
  const trend = [...months.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  const series: ChartSpec[] = itemCount ? [{ kind: 'stack', rows: ['Now', 'Next', 'Later', 'Done'].map((label, n) => ({ label, parts: [buckets[n]] })), tones: ['v1'] }] : [];
  if (trend.length) series.push({ kind: 'vbars', values: trend.map(([, n]) => n), labels: trend.map(([month], at) => ({ at, label: month })) });
  const thisMonth = new Date().toISOString().slice(0, 7);
  let itemRows: RecordRow[] = [];
  let themes: Filter['options'] = [], kpis: Filter['options'] = [];
  let paged: ModuleRead['paged'];
  if (opts.rows) {
    const sql = opts.query ? listPageSql(ROADMAP_LIST, opts.query) : null;
    const kpiWords = await roadmapKpiWords(env, p.id, posthogNamed);
    const edges = await roadmapEdges(env, p.id);
    if (sql) {
      const read = await sqlPage(env, ROADMAP_COLS, ROADMAP_FROM, sql, p.id, itemCount);
      const links = roadmapLinks(read.found, edges);
      itemRows = read.found.map(i => roadmapRow(i, kpiWords, links));
      paged = read.paged;
      // The Theme and KPI filters offer every item's values, not the page's: the groups above carry each one.
      const of = (key: 'theme' | 'kpi', column: 'feedback_theme' | 'kpi_key') =>
        optionsOf(byColumn.filter(g => g[column] != null).map((g, at) => record(at, {}, { [key]: g[column] as any })), key);
      themes = of('theme', 'feedback_theme'); kpis = of('kpi', 'kpi_key');
    } else {
      const items = await roadmapItems(env, p.id);
      const links = roadmapLinks(items, edges);
      itemRows = items.map(i => roadmapRow(i, kpiWords, links));
      themes = optionsOf(itemRows, 'theme'); kpis = optionsOf(itemRows, 'kpi');
    }
  }
  return { card: card('product-roadmap', itemCount ? 'ok' : 'empty', series, 'All time', itemCount ? null : 'No roadmap items yet. Now, Next and Later appear here.', itemCount ? next(p, 'product-roadmap', buckets[1] ? 'Move the next planned item into Now' : null) : next(p, 'product-roadmap', 'Add item', true)),
    cols: [['item', 'Item'], ['column', 'Column'], ['state', 'State'], ['moves', 'Moves'], ['owner', 'Owner'], ['date', 'Date']].map(([key, label]) => ({ key, label })),
    rows: itemRows,
    // #6036 (BD25): the strip's Late and Unlinked figures are these two filters, counted over the whole list.
    list: { filters: [{ key: 'column', label: 'Column', options: options(Object.entries(COLUMN_LABEL)) }, { key: 'theme', label: 'Theme', options: themes }, { key: 'kpi', label: 'KPI', options: kpis },
      { key: 'late', label: 'Late', options: [{ value: 'yes', label: 'Late', count: lateCount }] },
      { key: 'link', label: 'Links', options: [{ value: 'unlinked', label: 'Unlinked', count: unlinkedCount }, { value: 'linked', label: 'Linked', count: itemCount - unlinkedCount }] }],
      sort: { key: 'column', label: 'Column' }, orders: { column: [...ROADMAP_COLUMNS] } },
    ...(paged ? { paged } : {}),
    // #6036 (BD25): the figure strip: the four columns, shipped this month, Late and Unlinked, each over every item.
    facts: { items: itemCount, shipped_this_month: months.get(thisMonth) ?? 0,
      now: buckets[0], next: buckets[1], later: buckets[2], done: buckets[3], late: lateCount, unlinked: unlinkedCount },
    ...(opts.parts ? { parts: { github: await roadmapGithub(env, p), vercel: await fromVercel('product_roadmap', async () => roadmapVercel(env, p.id, RELEASES_SHOWN, await projectMember(env, p, viewer))) } } : {}) };
}

/** How many releases the strip shows, newest first; `releases_total` gives the rest's count. */
export const RELEASES_SHOWN = 12;
/** Items named under one release in the strip; `shipped` gives the full count. */
const SHIPPED_NAMED = 10;

/**
 * D782 (#2111): Product roadmap's "From GitHub" part, from what the GitHub sync
 * wrote (`integrations/providers/github/roadmap.ts`):
 *   - `groups`: each milestone title its items carry, with the milestone's due
 *     date as the group's target, soonest first, and each item's Shipped mark;
 *   - `releases`: the release rows, newest first, each with the items it shipped.
 * Its own read: a store this part cannot read makes the part Unreadable and
 * leaves the roadmap's table as it is.
 */
async function roadmapGithub(env: Env, p: Project) {
  try {
    const marked = rows(await env.DB.prepare(
      `SELECT o.id, o.objective, o.kanban_status, o.milestone_title, o.milestone_due, o.shipped_release_id,
              r.tag AS shipped_tag, r.url AS shipped_url
         FROM roadmap_okrs o LEFT JOIN roadmap_releases r ON r.id = o.shipped_release_id AND r.project_id = o.project_id
        WHERE o.project_id = ? AND (o.milestone_title IS NOT NULL OR o.shipped_release_id IS NOT NULL)
        ORDER BY o.sort_order, o.id`,
    ).bind(p.id).all<any>());
    const releases = rows(await env.DB.prepare(
      `SELECT id, repository, tag, name, published_at, url, prerelease FROM roadmap_releases WHERE project_id = ?
        ORDER BY published_at IS NULL, published_at DESC, id DESC LIMIT ?`,
    ).bind(p.id, RELEASES_SHOWN).all<any>());
    const total = number((await env.DB.prepare('SELECT COUNT(*) AS n FROM roadmap_releases WHERE project_id = ?').bind(p.id).first<{ n: number }>())?.n);
    const item = (o: any) => ({
      id: o.id, title: o.objective, column: COLUMN_LABEL[o.kanban_status] ?? null,
      shipped: o.shipped_release_id != null && o.shipped_tag ? { tag: o.shipped_tag, url: o.shipped_url ?? null } : null,
    });
    const byTitle = new Map<string, { title: string; due: string | null; items: ReturnType<typeof item>[] }>();
    for (const o of marked) {
      if (!o.milestone_title) continue;
      if (!byTitle.has(o.milestone_title)) byTitle.set(o.milestone_title, { title: o.milestone_title, due: null, items: [] });
      const g = byTitle.get(o.milestone_title)!;
      if (!g.due && o.milestone_due) g.due = o.milestone_due;
      g.items.push(item(o));
    }
    const groups = [...byTitle.values()].sort((a, b) => (a.due ?? '9999').localeCompare(b.due ?? '9999') || a.title.localeCompare(b.title))
      .map(g => ({ ...g, shipped: g.items.filter(i => i.shipped).length }));
    const strip = releases.map(r => {
      const shipped = marked.filter(o => o.shipped_release_id === r.id);
      return { id: r.id, repository: r.repository, tag: r.tag, name: r.name ?? null, published_at: r.published_at ?? null, url: r.url ?? null,
        prerelease: r.prerelease === 1, shipped: shipped.length, items: shipped.slice(0, SHIPPED_NAMED).map(o => ({ id: o.id, title: o.objective })) };
    });
    const empty = !groups.length && !total;
    return { state: empty ? 'empty' : 'ok', groups, releases: strip, releases_total: total,
      reason: empty ? 'No milestone or release from GitHub yet. Connect GitHub and sync to bring them in.' : null };
  } catch (error) {
    console.error('[cycle_build] roadmap_releases read failed', error);
    return { state: 'unreadable', groups: [], releases: [], releases_total: null, reason: 'GitHub\'s milestones and releases could not be read.' };
  }
}

/**
 * The option pool is not a founder (#1693 decision 14). D1018 (#2855): read
 * through the one cap table reader. On record, it is the pool's share of the
 * fully diluted count: options granted and unallocated. Otherwise it is the
 * saved model's `inputs_json.option_pool_pct` (the newest scenario that is not
 * a variant), marked Modelled. Null with neither, or no value.
 */
async function optionPool(env: Env, p: Project): Promise<{ pct: number | null; source: 'record' | 'model' | null }> {
  // #4603 part 3: Today's figures only, so a lean read (no holder kinds, no close uids, the model only as the fallback).
  const cap = await readCapTable(env, p.id, { lean: true });
  if (cap.source === 'record') {
    const total = cap.today.totals.shares_outstanding;
    const pool = (cap.start.start.pool_shares ?? 0) + cap.start.start.holders.filter(h => h.type === 'options').reduce((n, h) => n + h.shares, 0);
    // No pool class and no grant on record: no pool is recorded, which is not a pool of 0.
    if (cap.start.start.pool_shares == null && pool === 0) return { pct: null, source: 'record' };
    return { pct: total > 0 ? Math.round(10000 * pool / total) / 100 : null, source: 'record' };
  }
  if (cap.source === 'none') return { pct: null, source: null };
  const pool = (cap.model.inputs as any)?.option_pool_pct;
  return pool == null || pool === '' || !Number.isFinite(Number(pool)) ? { pct: null, source: null } : { pct: Number(pool), source: 'model' };
}

/** D6037 (#6037): existing founding stores, with failures isolated per part. */
async function foundingFacts(env: Env, p: Project, founders: any[], pool: {pct:number|null;source:string|null}) {
  const read = async (sql:string) => { try { return rows(await env.DB.prepare(sql).bind(p.id).all<any>()); } catch { return null; } };
  const [filings, agreements, contributions, holders, hiring] = await Promise.all([
    read("SELECT * FROM formation_steps WHERE project_id=? AND kind='83b' ORDER BY id DESC"),
    read("SELECT d.*, party.user_id AS party_user_id FROM documents d JOIN cofounder_agreement_parties party ON party.document_id=d.id WHERE d.project_id=? AND d.template_name='cofounder_agreement' ORDER BY d.created_at DESC,d.id DESC"),
    read('SELECT * FROM founder_contributions WHERE project_id=? ORDER BY on_date DESC,id DESC'),
    read('SELECT id,name,ownership_pct FROM cap_table_holders WHERE project_id=?'),
    read('SELECT id,title,team,target_start,status FROM job_postings WHERE project_id=? ORDER BY id DESC'),
  ]);
  // Recorded pool percentages include granted options; legacy holder percentages
  // do not identify that overlap. Do not subtract both as disjoint shares.
  const known = holders!=null && holders.every(h=>h.ownership_pct!=null) && pool.pct!=null && pool.source !== 'record';
  const remainder = known ? Math.round((100-holders!.reduce((n,h)=>n+Number(h.ownership_pct),0)-pool.pct!)*100)/100 : null;
  const valid = remainder != null && remainder >= 0 && remainder <= 100;
  return { option_pool_pct:pool.pct, option_pool_source:pool.source,
    unallocated_pct:valid?remainder:null,
    unallocated_reason:valid?null:pool.source==='record'?'Recorded pool includes granted options; its overlap with holder percentages is not recorded.':known?'Holder and pool percentages exceed 100%.':holders==null?'Holder percentages unavailable.':'Every holder percentage and the option pool must be recorded.',
    other_holders:holders?.filter(h=>!founders.some(f=>f.id===h.id)).map(h=>({name:h.name,equity:h.ownership_pct}))??null,
    signatures:null, agreement_reason:'The latest document status is recorded; individual party signatures are not stored. A signed-of-total count is not recorded.',
    hiring: hiring==null?{state:'unreadable',rows:null}:{state:'ok',rows:hiring},
    contributions: contributions==null?{state:'unreadable',rows:null}:{state:'ok',rows:contributions.filter(c=>founders.some(h=>h.id===c.holder_id)).map(c=>({...c,founder:founders.find(h=>h.id===c.holder_id)?.name}))},
    founders:founders.map(h=>{
      const filing=filings?.find(f=>f.for_holder_id===h.id);
      const agreement=h.user_id==null?null:agreements?.find(d=>d.party_user_id===h.user_id);
      const start=typeof h.start_date==='string'?dateOnly(h.start_date.slice(0,10)):null;
      const cliff=start&&h.cliff_months!=null?longDate(addMonths(start,Number(h.cliff_months))):null;
      const fully=start&&h.total_months!=null?longDate(addMonths(start,Number(h.total_months))):null;
      return {id:Number(h.id),name:h.name,role:h.founder_role,equity:h.ownership_pct,
        vesting:vestingText(h.start_date,h.cliff_months,h.total_months),start:h.start_date??null,cliff,fully,
        vested_pct:h.shares&&h.vested_shares!=null?Math.max(0,Math.min(100,Math.round(100*Number(h.vested_shares)/Number(h.shares)))):null,
        agreement:agreements==null?'Unavailable':!agreement?'Not recorded':agreement.status==='signed'?'Signed':'Awaiting',
        agreement_date:agreement?(agreement.status==='signed'?agreement.signed_at??null:agreement.created_at??null):null,
        filing:{text:filings==null?'Unavailable':!filing?'No 83(b) filing recorded':filing.state==='done'?'Filed':filing.due_date?`Due ${filing.due_date}`:'No due date recorded',
          href:filing?`/build/company-creation/step-${filing.id}?project=${p.id}`:`/build/company-creation?project=${p.id}`},
      };
    }),
  };
}

async function founding(env: Env, p: Project, viewer: Viewer, opts: ReadOpts = FULL): Promise<ModuleRead> {
  // Vesting belongs to a holder, but its own row is user-keyed. Both keys
  // must agree; a founder's other company's schedule must never be joined.
  // #4603 part 2b: founders only, the rows this reader keeps. The card draws
  // every founder (a segment and a vesting bar each), so every founder is read;
  // investors and option holders are not, nor is their agreement.
  const founderRows = rows(await env.DB.prepare(
    `SELECT h.id, h.name, h.founder_role, h.ownership_pct, h.shares, h.user_id,
            v.start_date, v.cliff_months, v.total_months, v.vested_shares,
            (SELECT d.status FROM documents d
              JOIN cofounder_agreement_parties party ON party.document_id = d.id
             WHERE d.project_id = h.project_id AND d.template_name = 'cofounder_agreement'
               AND party.user_id = h.user_id
             ORDER BY d.created_at DESC, d.id DESC LIMIT 1) AS agreement_status
       FROM cap_table_holders h
       LEFT JOIN cap_table_vesting v ON v.holder_id = h.id AND v.user_id = h.user_id
      WHERE h.project_id = ? AND h.founder_role IS NOT NULL ORDER BY h.id`,
  ).bind(p.id).all<any>());
  const pageFacts = opts.pageFacts ? await foundingFacts(env,p,founderRows,await optionPool(env,p)) : null;
  const equityKnown = founderRows.length && founderRows.every(h => h.ownership_pct != null);
  const series: ChartSpec[] = [];
  if (equityKnown) series.push({ kind: 'stack', rows: [{ label: 'Equity', parts: founderRows.map(h => number(h.ownership_pct)) }], tones: founderRows.map((_, i) => ['v1', 'v2', 'v3', 'grey'][i % 4]), legend: founderRows.map((h, i) => ({ label: h.name, tone: ['v1', 'v2', 'v3', 'grey'][i % 4] })) });
  const withVesting = founderRows.filter(h => h.start_date && h.total_months);
  if (withVesting.length) series.push({ kind: 'progress', items: withVesting.map(h => ({ label: `${h.name} · ${h.cliff_months ?? 'unknown'}m cliff`, pct: h.shares && h.vested_shares != null ? Math.min(100, Math.round(100 * number(h.vested_shares) / number(h.shares))) : null })) });
  const equityTotal = equityKnown ? founderRows.reduce((sum, h) => sum + number(h.ownership_pct), 0) : 0;
  // A founder's id is `h-<holder id>` (D-c). Agreement is Signed for a
  // signed document, Awaiting for any other status, else not recorded.
  const holderRows = founderRows.map(h => record(`h-${h.id}`, {
    founder: h.name, role: h.founder_role, equity: h.ownership_pct == null ? null : percent(number(h.ownership_pct)),
    vesting: vestingText(h.start_date, h.cliff_months, h.total_months),
    agreement: h.agreement_status == null ? null : h.agreement_status === 'signed' ? 'Signed' : 'Awaiting',
    filing: pageFacts?.founders.find(f=>f.id===Number(h.id))?.filing ?? null,
  }, { role: h.founder_role ?? null, equity: h.ownership_pct == null ? null : number(h.ownership_pct) },
  { role: h.founder_role ?? null, ownership_pct: h.ownership_pct ?? null }));
  const state = !founderRows.length ? 'empty' : !equityKnown ? 'not_recorded' : equityTotal > 0 || withVesting.length ? 'ok' : 'too_little';
  return { card: card('founding-team', state, series, 'Today', state === 'not_recorded' ? 'One or more founder ownership percentages are not recorded.' : state === 'empty' ? 'No founders yet. The equity split and vesting appear here.' : state === 'too_little' ? 'Ownership percentages sum to zero; no split can be drawn.' : null, state === 'empty' ? { text: 'Add founder', href: `/raise/cap-table?project=${p.id}` } : next(p, 'founding-team', founderRows.find(h => !h.start_date) ? 'Record founder vesting' : null)),
    cols: [['founder', 'Founder'], ['role', 'Role'], ['equity', 'Equity'], ['vesting', 'Vesting'], ['agreement', 'Agreement'], ['filing','83(b)']].map(([key, label]) => ({ key, label })),
    rows: holderRows,
    list: { filters: [{ key: 'role', label: 'Role', options: optionsOf(holderRows, 'role') }], sort: { key: '-equity', label: 'Equity' } },
    // #4603 part 2b: the option pool is a module-page fact (the overview and the phone read the card only), so the overview does not read the cap table.
    facts: { cofounder_decision: p.cofounder_decision_meta ? JSON.parse(p.cofounder_decision_meta) : null, agreement_reason: 'The latest document status for a founder is recorded; individual signing status is not.', ...(pageFacts ?? {}) },
    ...(opts.parts ? { parts: { github: await fromGithub('founding_team', async () => foundingTeamFromCode(env, p.id, await projectMember(env, p, viewer),
      founderRows.map(h => ({ id: Number(h.id), name: h.name ?? null })))) } } : {}) };
}

/**
 * D782 (#2115): who may read a contributor's login, its commit count, or an
 * owner's login: the venture's own founders and the company's members. An
 * admin or a partner reads the board, but not these: they are personal data.
 */
async function projectMember(env: Env, p: Project, viewer: Viewer): Promise<boolean> {
  if (ownsVenture(p, viewer as any)) return true;
  return p.company_id != null && !!await env.DB.prepare('SELECT 1 FROM user_company_links WHERE user_id = ? AND company_id = ?')
    .bind(viewer.id, p.company_id).first();
}

/** D782 (#2115): a module's part from GitHub. Its own failure leaves the module readable, and never names a login. */
async function fromGithub(module: 'founding_team' | 'company_creation', read: () => Promise<Record<string, unknown>>) {
  try { return { state: 'ok', ...(await read()) }; }
  catch (error) {
    console.error('[cycle_build] github %s read failed', module, (error as Error)?.message);
    return { state: 'unreadable', reason: 'What GitHub brought could not be read.' };
  }
}

/**
 * A module's part from Vercel. Its own failure leaves the module readable.
 * D1098 (#2963): Prototype / MVP and Product roadmap already set `state`, and the log names the module only.
 * D1099 (#2964): Company creation wraps the reader and names the failure.
 */
async function fromVercel(module: 'prototype_mvp' | 'product_roadmap' | 'company_creation', read: () => Promise<Record<string, unknown>>) {
  try {
    const part = await read();
    return module === 'company_creation' ? { state: 'ok', ...part } : part;
  } catch (error) {
    if (module === 'company_creation') console.error('[cycle_build] vercel company_creation read failed', (error as Error)?.message);
    else console.error('[cycle_build] vercel %s read failed', module);
    return { state: 'unreadable', reason: 'What Vercel brought could not be read.' };
  }
}

export async function company(env: Env, p: Project, viewer: Viewer, opts: ReadOpts = FULL): Promise<ModuleRead> {
  const steps = rows(await env.DB.prepare(
    'SELECT id, title, due_date, state, proof_file_key, kind, jurisdiction, for_holder_id FROM formation_steps WHERE project_id = ? ORDER BY sort_order, id',
  ).bind(p.id).all<any>());
  const order = await env.DB.prepare(
    `SELECT id, status, paid_at, packet_ready_at, filed_on, jurisdiction_id
       FROM incorporations WHERE project_id = ? AND status != 'pending_payment'
      ORDER BY created_at DESC, id DESC LIMIT 1`,
  ).bind(p.id).first<any>();
  let obligations: any[] = [];
  // D5066 (#5066): every open obligation reaches the list, not just the
  // first three — the generic page read below (`pageBuildRows`, D690/#1693)
  // already pages, filters and sorts every module's `rows`, so a real cap
  // here only hid rows that pagination already had a place for.
  if (p.entity_id != null) obligations = rows(await env.DB.prepare(
    `SELECT o.id, o.title, o.due_date, o.status, o.proof_file_key, o.kind, e.jurisdiction
       FROM entity_obligations o JOIN entities e ON e.id = o.entity_id
      WHERE o.entity_id = ? AND o.status = 'open' ORDER BY o.due_date, o.id`,
  ).bind(p.entity_id).all<any>());
  const series: ChartSpec[] = [];
  const labSteps = order ? [
    { label: 'Order paid', date: order.paid_at, done: !!order.paid_at },
    { label: 'Formation packet ready', date: order.packet_ready_at, done: !!order.packet_ready_at },
    { label: 'Filed with state', date: order.filed_on, done: !!order.filed_on },
  ] : [];
  const timelineSteps = [...labSteps, ...steps.map(s => ({ label: s.title, date: s.due_date, done: s.state === 'done' }))];
  if (timelineSteps.length >= 2) series.push({ kind: 'timeline', steps: timelineSteps });
  else if (timelineSteps.length === 1) series.push({ kind: 'rows', items: [{ label: timelineSteps[0].label, value: timelineSteps[0].date ?? 'Date not recorded' }] });
  if (obligations.length) series.push({ kind: 'rows', items: obligations.map(o => ({ label: o.title, value: o.due_date ?? 'Not recorded' })) });
  // State and Proof in the canvas's words (#1693 decision 8). A Lab step is
  // filed once its date is recorded and holds no proof; an obligation is open.
  const combined = [
    ...labSteps.map((s, n) => { const state = s.done ? 'filed' : 'upcoming';
      return record(`lab-${order.id}-${n}`, { filing: s.label, jurisdiction: order.jurisdiction_id, due: s.date, state: filingText(state, s.date), proof: null },
        filingKeys(state, s.date), { date: s.date ?? null }); }),
    ...steps.map(s => { const state = filingState(s.state === 'done', s.due_date);
      return record(`step-${s.id}`, { filing: s.title, jurisdiction: s.jurisdiction ?? null, due: s.due_date, state: filingText(state, s.due_date, s.kind), proof: proofText(s.proof_file_key, state) },
        filingKeys(state, s.due_date), { title: s.title, due_date: s.due_date ?? null, state: s.state, kind: s.kind ?? null, jurisdiction: s.jurisdiction ?? null, for_holder_id: s.for_holder_id ?? null }); }),
    ...obligations.map(o => { const state = filingState(false, o.due_date);
      return record(`obligation-${o.id}`, { filing: o.title, jurisdiction: o.jurisdiction, due: o.due_date, state: filingText(state, o.due_date), proof: proofText(o.proof_file_key, state) },
        filingKeys(state, o.due_date), { title: o.title, due_date: o.due_date ?? null, status: o.status }); }),
  ];
  // D5066 (#5066): the next action is the single highest-priority open item
  // across every actionable source this card combines — a Lab step, a
  // formation step or an entity obligation — never formation steps alone.
  // Overdue beats due soon beats any other open item; `combined`'s own
  // `keys.state`/`keys.due` (decision 8, above) are reused so the priority
  // here can never disagree with what the Due and State columns already
  // show. Ties keep `combined`'s own order (Lab, then step, then
  // obligation), then the earliest due date.
  const FILING_RANK: Record<string, number> = { overdue: 0, due_soon: 1, upcoming: 2 };
  const openFilings = combined.filter(r => r.keys!.state !== 'filed');
  const nextFiling = openFilings.length ? openFilings.slice().sort((a, b) => {
    const byRank = FILING_RANK[a.keys!.state as string] - FILING_RANK[b.keys!.state as string];
    if (byRank !== 0) return byRank;
    const ad = a.keys!.due as string | null, bd = b.keys!.due as string | null;
    return ad == null && bd == null ? 0 : ad == null ? 1 : bd == null ? -1 : ad.localeCompare(bd);
  })[0] : null;
  // #4603 part 2b: the phone index's Company creation row, as facts: how many
  // filings there are, and the earliest open filing's date (#1693's keys, as the
  // index read them from the rows). The overview then reads no record rows here;
  // the steps are still read, since the card's timeline draws every one.
  const nextFilingDue = combined.filter(r => r.keys?.state !== 'filed' && typeof r.keys?.due === 'string').map(r => String(r.keys!.due)).sort()[0] ?? null;
  return { card: card('company-creation', combined.length ? 'ok' : 'empty', series, 'Next filings', combined.length ? null : 'No filings yet. Formation steps and their dates appear here.', combined.length ? next(p, 'company-creation', nextFiling ? `Complete ${nextFiling.cells.filing}` : null) : next(p, 'company-creation', 'Add filing', true)),
    cols: [['filing', 'Filing'], ['jurisdiction', 'Jurisdiction'], ['due', 'Due'], ['state', 'State'], ['proof', 'Proof']].map(([key, label]) => ({ key, label })), rows: opts.rows ? combined : [],
    list: { filters: [{ key: 'state', label: 'State', options: options(Object.entries(FILING_LABEL)) },
      { key: 'due_window', label: 'Due', options: options([['overdue', 'Overdue'], ['next_30', 'Next 30 days'], ['later', 'Later'], ['none', 'No date']]) }],
    sort: { key: 'due', label: 'Due' }, orders: { state: ['overdue', 'due_soon', 'upcoming', 'filed'] } },
    facts: { ip: p.spinout_ip_meta ? JSON.parse(p.spinout_ip_meta) : null, incorporation: p.incorporation_meta ? JSON.parse(p.incorporation_meta) : null,
      filings: combined.length, next_filing_due: nextFilingDue,
      // #6027 (D6027): the card's next filing, for the overview's Needs attention and focus. Null with none open.
      next_filing: nextFiling ? { id: nextFiling.id, title: typeof nextFiling.cells.filing === 'string' ? nextFiling.cells.filing : null, due: nextFiling.keys!.due ?? null,
        state: nextFiling.keys!.state, text: typeof nextFiling.cells.state === 'string' ? nextFiling.cells.state : null } : null,
      // #6038 (D6038, BD25, BD26, BD29): the module page's company-first blocks, each read and failing on its own.
      // The overview reads none of them (#4603's budget), so its card is the module page's card, unchanged.
      ...(opts.pageFacts ? {
        entity: await entitySummary(env, p, order ?? null, steps),
        elections: await electionRows(env, p, viewer, steps),
        papers: await companyPapers(env, p, viewer),
        // #8259 (D8259, BD28): the pack's filings not yet added or dismissed, failing on its own.
        suggestions: await suggestedFilings(env, p, order ?? null, steps),
      } : {}) },
    ...(opts.parts ? { parts: {
      github: await fromGithub('company_creation', async () => companyFromCode(env, p.id, await projectMember(env, p, viewer))),
      vercel: await fromVercel('company_creation', async () => companyFromVercel(env, p.id, await projectMember(env, p, viewer))),
    } } : {}) };
}

const SYSTEM_KINDS = ['bank', 'accounting', 'payroll', 'crm', 'workspace'] as const;
type SystemKind = typeof SYSTEM_KINDS[number];
const SYSTEM_LABEL: Record<SystemKind, string> = { bank: 'Bank', accounting: 'Accounting', payroll: 'Payroll', crm: 'CRM', workspace: 'Workspace' };
// D5065: the states, their labels and their order come from services/systemsState.ts,
// so this module's rows, tiles and card cannot disagree with the record.
const SYSTEM_STATE: Record<string, string> = Object.fromEntries(SYSTEM_STATE_ORDER.map(state => [state, SYSTEM_STATE_LABEL[state]]));
type Viewer = Awaited<ReturnType<typeof requireAuth>>;
export function fitsKind(kind: SystemKind, providerKey: string): boolean {
  return kind === 'workspace' ? ['google_calendar', 'microsoft_365'].includes(providerKey)
    : kind === 'crm' && CONNECTOR_METADATA[providerKey]?.category === 'CRM';
}
async function workspaceConnected(env: Env, userId: number, providerKey: string): Promise<boolean> {
  if (providerKey === 'google_calendar') return !!await env.DB.prepare('SELECT 1 FROM google_oauth_tokens WHERE user_id = ?').bind(userId).first();
  if (providerKey === 'microsoft_365') return !!await env.DB.prepare('SELECT 1 FROM microsoft_oauth_tokens WHERE user_id = ?').bind(userId).first();
  return false;
}
async function operating(env: Env, p: Project, viewer: Viewer, opts: ReadOpts = FULL): Promise<ModuleRead> {
  // The company's enabled mapping is the only source. A member's personal
  // connector list would include tools withheld from this company.
  const mapped = p.company_id == null ? 0 : number((await env.DB.prepare(
    'SELECT COUNT(*) AS n FROM project_core_systems WHERE project_id = ?',
  ).bind(p.id).first<{ n: number }>())?.n);
  const connectors = p.company_id == null ? [] : rows(await env.DB.prepare(
    `SELECT s.kind, s.used_by, i.id, i.user_id, i.provider_key, i.display_name, i.status, i.last_synced_at, i.last_error_at
       FROM project_core_systems s
       JOIN integrations i ON i.id = s.integration_id
       JOIN integration_companies ic ON ic.integration_id = i.id AND ic.company_id = ? AND ic.enabled = 1
       JOIN user_company_links ucl ON ucl.company_id = ic.company_id AND ucl.user_id = i.user_id
      WHERE s.project_id = ?`,
  ).bind(p.company_id, p.id).all<any>());
  const workspace = p.company_id == null ? null : await env.DB.prepare(
    `SELECT s.provider_key, s.updated_by, s.used_by FROM project_core_systems s
       JOIN user_company_links ucl ON ucl.user_id = s.updated_by AND ucl.company_id = ?
      WHERE s.project_id = ? AND s.kind = 'workspace'`,
  ).bind(p.company_id, p.id).first<{ provider_key: string; updated_by: number; used_by: string | null }>();
  if (workspace && await workspaceConnected(env, workspace.updated_by, workspace.provider_key)) connectors.push({
    kind: 'workspace', used_by: workspace.used_by, user_id: workspace.updated_by,
    provider_key: workspace.provider_key, display_name: getDescriptor(workspace.provider_key)?.display_name,
    status: 'active', last_synced_at: null, last_error_at: null,
  });
  const byKind = new Map(connectors.map(c => [c.kind, c]));
  // Each kind's stored row, connected or not: Used by, Feeds, and the Sync
  // the caller may set (#1693 decision 5). Sync is the caller's own mapped
  // connection's setting, or, with none mapped, the choice waiting for one.
  const stored = new Map(p.company_id == null ? [] : rows(await env.DB.prepare(
    `SELECT s.kind, s.used_by, s.feeds_json, s.sync_request, s.integration_id, i.user_id AS integration_user_id, i.config_json
       FROM project_core_systems s LEFT JOIN integrations i ON i.id = s.integration_id
      WHERE s.project_id = ?`,
  ).bind(p.id).all<any>()).map(r => [r.kind, r]));
  const systemEdit = (k: SystemKind): RecordRow['edit'] => {
    const row = stored.get(k), feeds = feedsOf(row?.feeds_json);
    const editable = k !== 'workspace' && (row?.integration_id == null || row.integration_user_id === viewer.id);
    return { used_by: row?.used_by ?? null, feeds, ...(editable ? { sync: row?.integration_id == null ? row?.sync_request ?? null : syncOf(row.config_json) } : {}) };
  };
  // #4603 part 2b: the company's tools are listed only in the Tools part. Without
  // it (the overview) they are counted, and only the failing ones are read, for
  // the card's Reconnect; who the viewer is to the company is read only for it too.
  const viewerMember = opts.parts && p.company_id != null && !!await env.DB.prepare(
    'SELECT 1 FROM user_company_links WHERE user_id = ? AND company_id = ?',
  ).bind(viewer.id, p.company_id).first();
  const tools = !opts.parts || p.company_id == null ? [] : rows(await env.DB.prepare(
    `SELECT i.id, i.user_id, i.provider_key, i.status, i.last_synced_at, i.last_error_at, u.name AS owner_name
       FROM integrations i
       JOIN integration_companies ic ON ic.integration_id = i.id AND ic.company_id = ? AND ic.enabled = 1
       JOIN user_company_links ucl ON ucl.company_id = ic.company_id AND ucl.user_id = i.user_id
       LEFT JOIN users u ON u.id = i.user_id
      WHERE i.provider_key NOT IN ('google_calendar','microsoft_365') ORDER BY i.id`,
  ).bind(p.company_id).all<any>());
  // D5078: why each failing tool or system failed, from its latest failed sync (the parts only; one statement, none when nothing fails).
  if (opts.parts) await withLastFailures(env, [...tools, ...connectors]);
  const toolCounts = p.company_id == null ? null : opts.parts
    ? { total: tools.length, connected: tools.filter(tool => tool.status === 'active').length, failing: tools.filter(tool => tool.status === 'error').length }
    : await env.DB.prepare(
      `SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN i.status = 'active' THEN 1 ELSE 0 END), 0) AS connected,
              COALESCE(SUM(CASE WHEN i.status = 'error' THEN 1 ELSE 0 END), 0) AS failing
         FROM integrations i
         JOIN integration_companies ic ON ic.integration_id = i.id AND ic.company_id = ? AND ic.enabled = 1
         JOIN user_company_links ucl ON ucl.company_id = ic.company_id AND ucl.user_id = i.user_id
        WHERE i.provider_key NOT IN ('google_calendar','microsoft_365')`,
    ).bind(p.company_id).first<{ total: number; connected: number; failing: number }>().then(r => ({ total: number(r?.total), connected: number(r?.connected), failing: number(r?.failing) }));
  // The card's Reconnect names the first failing tool the registry knows (`getDescriptor`, an exact
  // lookup over REGISTRY's keys), in the list's order: one row, the keys bound as a JSON list.
  const failingTools = opts.parts ? tools.filter(tool => tool.status === 'error') : p.company_id == null ? [] : rows(await env.DB.prepare(
    `SELECT i.id, i.provider_key, i.status, i.last_error_at
       FROM integrations i
       JOIN integration_companies ic ON ic.integration_id = i.id AND ic.company_id = ? AND ic.enabled = 1
       JOIN user_company_links ucl ON ucl.company_id = ic.company_id AND ucl.user_id = i.user_id
      WHERE i.provider_key NOT IN ('google_calendar','microsoft_365') AND i.status = 'error'
        AND i.provider_key IN (SELECT value FROM json_each(?)) ORDER BY i.id LIMIT 1`,
  ).bind(p.company_id, JSON.stringify(REGISTRY.map(d => d.key))).all<any>());
  // D5078 (#5078, BD12): each tool's action by its state (Connected → Manage, Failing or Reconnect
  // required → Reconnect, the owner's only), and why it is not connected, in words.
  const toolRows = tools.map((tool, index) => {
    const descriptor = getDescriptor(tool.provider_key);
    const metadata = CONNECTOR_METADATA[tool.provider_key];
    const href = descriptor && /^[a-z0-9_]{1,80}$/.test(descriptor.key) ? connectHref(descriptor.key, p.id) : null;
    const toolState = systemStateOf(tool, tool.status);
    const { action, reason } = connectionAction(tool, toolState, viewer.id, !!viewerMember, href);
    return record(`tool-${index}`, {
      tool: descriptor?.display_name ?? 'Unknown tool', category: metadata?.category ?? 'Not recorded',
      state: SYSTEM_STATE_LABEL[toolState],
      last_sync: tool.last_synced_at ?? null,
      failed_at: tool.last_error_at ?? null,
      feeds: metadata?.feeds.map(key => MODULE_LABELS[key] ?? key).join(' · ') || 'Not recorded',
      owner: tool.user_id === viewer.id ? 'You' : viewerMember ? tool.owner_name ?? null : null,
      action: action ? { text: action.text, href: action.href } : null,
      reason: [connectionWhy(tool, toolState, tool.user_id === viewer.id || !!viewerMember), reason].filter(Boolean).join(' ') || null,
    }, { state: toolState, intent: action?.intent ?? 'none' });
  });
  const failingTool = failingTools.find(tool => getDescriptor(tool.provider_key));
  // Code and Hosting are shown only in the Tools part, so the overview (OVERVIEW) does not read them.
  const code = !opts.parts || p.company_id == null ? null : await codeSystems(env, p, viewer, viewerMember);
  // D5078 (#5078): the sync lines of every enabled tool, not GitHub's only, bounded and labelled as the latest.
  const syncs = !opts.parts || p.company_id == null ? null
    : await toolSyncLines(env, tools, (userId: number) => userId === viewer.id || !!viewerMember);
  // D1097 (#2962): Vercel as the Hosting system, beside GitHub's Code system. Its own read, Unreadable on its own.
  let hosting: any = null;
  if (opts.parts) {
    try { hosting = await hostingSystems(env, p, viewer, viewerMember, connectHref('vercel', p.id)); }
    catch { hosting = { state: 'unreadable', systems: [], reason: VERCEL_UNREADABLE, syncs: { state: 'unreadable', rows: [], reason: null } }; }
  }

  const rituals = rows(await env.DB.prepare(
    `SELECT run_date, state FROM ritual_runs WHERE project_id = ?
      AND run_date >= date('now', '-84 days') ORDER BY run_date, id`,
  ).bind(p.id).all<any>());
  const stateOf = (k: SystemKind) => systemStateOf(byKind.get(k) ?? null, byKind.get(k)?.status);
  const connected = SYSTEM_KINDS.filter(k => stateOf(k) === 'connected').length;
  const tiles = SYSTEM_KINDS.map(k => ({ label: SYSTEM_LABEL[k], state: stateOf(k) }));
  const reviews = rituals.map(r => r.state === 'done');
  const series: ChartSpec[] = [{ kind: 'tiles', items: tiles }];
  if (reviews.length) series.push({ kind: 'dots', values: reviews, label: 'Weekly reviews held' });
  // D5065: a system whose connection is mapped but no longer active needs the
  // same recovery action as a failing one, so the card offers it rather than
  // falling through to a tool or to nothing.
  const failing = SYSTEM_KINDS.find(k => stateOf(k) === 'failing') ?? SYSTEM_KINDS.find(k => systemNeedsReconnect(stateOf(k)));
  const failedSystem = failing ? byKind.get(failing) : null;
  // D5065: "failing since <date>" is only true of a failing system. A revoked
  // or disabled connection can still carry the `last_error_at` of an earlier
  // failure, and naming that date would say it is failing on the same card
  // that says it needs reconnecting.
  const failedSince = failing && stateOf(failing) === 'failing' ? failedSystem?.last_error_at : null;
  const toolNext = failingTool ? reconnect(failingTool.provider_key, failingTool.last_error_at, p.id) : null;
  // #6027 (D6027): the failing system or tool the card's Reconnect names, as a fact for Needs attention and focus.
  const reconnectFact = failedSystem
    ? { name: getDescriptor(failedSystem.provider_key)?.display_name ?? SYSTEM_LABEL[failing!], since: failureDate(failedSince), href: connectHref(failedSystem.provider_key, p.id), failing: stateOf(failing!) === 'failing' }
    : failingTool ? { name: getDescriptor(failingTool.provider_key)!.display_name, since: failureDate(failingTool.last_error_at), href: connectHref(failingTool.provider_key, p.id), failing: true } : null;
  const empty = p.company_id != null && mapped === 0 && rituals.length === 0 && toolCounts!.total === 0;
  // D8774 (BLS08 A): with no company, the owner's one action is to link one, inside Build, and come back to the setup.
  // Anyone else is told whose it is in Connect a tool; the card offers them nothing they cannot do.
  const linkNext = p.company_id == null && isProjectManager(viewer, p) ? { text: 'Link to a company', href: linkCompanyHref(p.id) } : null;
  return { card: card('operating-systems', p.company_id == null ? 'not_recorded' : empty ? 'empty' : 'ok', p.company_id == null || empty ? [] : series, 'Last 12 weeks', p.company_id == null ? NO_COMPANY_REASON : empty ? 'No systems connected yet. Each system and its state appear here.' : null, p.company_id == null ? linkNext : empty ? { text: 'Connect a system', href: `/build/connect?project_id=${p.id}` } : failedSystem ? reconnect(failedSystem.provider_key, failedSince, p.id, SYSTEM_LABEL[failing!]) : toolNext),
    cols: [['system', 'System'], ['provider', 'Provider'], ['state', 'State'], ['last_sync', 'Last sync'], ['used_by', 'Used by']].map(([key, label]) => ({ key, label })),
    // Used by shows the recorded Used by, else what the system feeds.
    rows: SYSTEM_KINDS.map(k => { const c = byKind.get(k), edit = systemEdit(k)!; const state = stateOf(k);
      return record(k, { system: SYSTEM_LABEL[k], provider: c ? (c.user_id === viewer.id ? c.display_name : getDescriptor(c.provider_key)?.display_name) ?? c.provider_key : null, state: SYSTEM_STATE[state], last_sync: c?.last_synced_at ?? null,
        used_by: (edit.used_by as string | null) ?? ((edit.feeds as string[]).map(key => FEEDS_LABEL[key]).join(' · ') || null) }, { state }, edit); }),
    list: { filters: [{ key: 'state', label: 'State', options: options(Object.entries(SYSTEM_STATE)) }], sort: { key: 'state', label: 'State' },
      orders: { state: [...SYSTEM_STATE_ORDER] } },
    facts: { connected, mapped, reviews: rituals.length, total: SYSTEM_KINDS.length, tools_connected: toolCounts?.connected ?? null,
      tools_failing: toolCounts?.failing ?? null, tools_total: toolCounts?.total ?? null, reconnect: p.company_id == null ? null : reconnectFact },
    ...(opts.parts ? { parts: {
      // D5078 (#5078, BD20 A/B): the five systems, one state each driving its line and its action; no rows without a company.
      systems: p.company_id == null ? systemsWithoutCompany() : systemsPart(SYSTEM_KINDS.map(k => {
        const c = byKind.get(k);
        return { kind: k, label: SYSTEM_LABEL[k], workspace: k === 'workspace',
          connection: c ? { ...c, owner_name: tools.find(tool => c.id != null && tool.id === c.id)?.owner_name ?? null } : null };
      }), viewer.id, !!viewerMember, p.id),
      tools: {
      cols: [['tool','Tool'],['category','Category'],['state','State'],['last_sync','Last good sync'],['failed_at','Failed at'],['feeds','Feeds'],['owner','Owner'],['action','Action'],['reason','Why']].map(([key,label]) => ({key,label})),
      rows: toolRows, total: p.company_id == null ? null : toolRows.length,
      // D5078 (#5078, BD12): the Build-feeding tools the company has not connected, with what each would feed and Connect.
      not_connected: p.company_id == null ? [] : notConnectedTools(tools.map(tool => String(tool.provider_key)), p.id),
      state: p.company_id == null ? 'not_recorded' : 'ok', reason: p.company_id == null ? NO_COMPANY_REASON : null,
      note: 'Google Calendar and Microsoft 365 are personal connections and are listed only in Connect a tool.',
      // D8774: with no company, the viewer's own GitHub is named at account scope only: connected, and feeding nothing here.
      code: code?.code ?? { state: 'not_recorded', systems: [], reason: NO_COMPANY_REASON, account: opts.parts ? await accountGithub(env, viewer.id) : null },
      syncs: syncs ?? { state: 'not_recorded', rows: [], reason: NO_COMPANY_REASON },
      hosting,
    } } } : {}) };

}

/** How many sync lines Tools shows, newest first (D5078: `services/operatingSystemsView.ts` reads them). */
export { SYNC_LINES } from '../services/operatingSystemsView';
const repositoriesOf = (configJson: string | null): string[] => {
  try { const cfg = JSON.parse(configJson || '{}'); return Array.isArray(cfg.repositories) ? cfg.repositories.filter((r: unknown): r is string => typeof r === 'string') : []; }
  catch { return []; }
};

/**
 * D782 (#2113): GitHub is Operating systems' Code system, read from each
 * GitHub connection enabled for the project's company, never written into
 * `project_core_systems`. A hand-mapped system stays in the systems table;
 * this one is labelled as coming from the connection.
 *
 * Repository names follow the Tools rule for the owner's name: the owner and
 * the company's members see them, anyone else reads null. What a connection
 * fed counts its ledger rows in this project only (`fedCounts`).
 */
async function codeSystems(env: Env, p: Project, viewer: Viewer, viewerMember: boolean) {
  const github = rows(await env.DB.prepare(
    `SELECT i.id, i.user_id, i.status, i.last_synced_at, i.last_error_at, i.config_json, u.name AS owner_name
       FROM integrations i
       JOIN integration_companies ic ON ic.integration_id = i.id AND ic.company_id = ? AND ic.enabled = 1
       JOIN user_company_links ucl ON ucl.company_id = ic.company_id AND ucl.user_id = i.user_id
       LEFT JOIN users u ON u.id = i.user_id
      WHERE i.provider_key = 'github' ORDER BY i.id`,
  ).bind(p.company_id).all<any>());
  const sees = (userId: number) => userId === viewer.id || viewerMember;
  await withLastFailures(env, github);
  const codeAction = (g: any) => {
    const conn = { ...g, provider_key: 'github' }, state = systemStateOf(g, g.status);
    const { action, reason } = connectionAction(conn, state, viewer.id, viewerMember, connectHref('github', p.id));
    return { action: action ? { text: action.text, href: action.href } : null, reason: [connectionWhy(conn, state, sees(g.user_id)), reason].filter(Boolean).join(' ') || null };
  };
  // D8774: when each connection last read THIS venture, one statement for them all.
  const reads = await lastGoodReads(env, github, p.id, (id) => sees(Number(github.find(g => Number(g.id) === id)?.user_id)));
  const systems = await Promise.all(github.map(async (g) => {
    const repositories = repositoriesOf(g.config_json);
    const counted = await fedCounts(env, g.id, 'github', null, p.id);
    const fed = counted.filter(m => (m.count ?? 0) > 0);
    // Every row here is enabled for the venture's company (the JOIN above), so the company scope holds;
    // the venture scope and the read decide whether it feeds this venture.
    const binding = projectBinding({
      providerKey: 'github', status: g.status, latestSyncFailed: latestSyncFailed(g), companyId: p.company_id, companyEnabled: true, projectId: p.id, configJson: g.config_json,
      lastGoodRead: reads.get(Number(g.id)) ?? null, fedTotal: counted.reduce((n, m) => n + (m.count ?? 0), 0), sees: sees(g.user_id),
    });
    return {
      kind: 'code', system: 'Code', provider: 'GitHub', source: 'connection', source_label: 'From the GitHub connection',
      state: g.status === 'active' ? 'Connected' : g.status === 'error' ? 'Failing' : 'Not connected',
      binding,
      last_sync: g.last_synced_at ?? null, failed_at: g.last_error_at ?? null,
      repositories: sees(g.user_id) ? repositories : null, repositories_total: repositories.length,
      feeds: fed.map(m => ({ module: m.module, label: m.label, href: m.href ? `${m.href}?project_id=${p.id}` : null, count: m.count })),
      owner: g.user_id === viewer.id ? 'You' : viewerMember ? g.owner_name ?? null : null,
      // D5078: the Code system's action follows its state, as every tool row's does.
      ...codeAction(g),
    };
  }));
  // D8774: none enabled for the company; the viewer's own GitHub, if any, is connected at account scope only.
  const account = systems.length ? null : await accountGithub(env, viewer.id);
  return { code: { state: systems.length ? 'ok' : 'empty', systems, account,
    reason: systems.length ? null : account ? 'Your GitHub is connected to your account but not turned on for this venture’s company, so it feeds nothing here.' : 'No GitHub connection is enabled for this company.' } };
}

/** D8774: where the owner links a venture to a company, inside Build, returning to the setup (BLS02). */
const linkCompanyHref = (projectId: number) => `/build/connect?project_id=${encodeURIComponent(String(projectId))}&link=company`;

/** The viewer's own GitHub at account scope: its state, never its config. Null when they have none. */
async function accountGithub(env: Env, userId: number): Promise<{ provider: 'GitHub'; state: 'connected' | 'failing' | 'disconnected' } | null> {
  const row = await env.DB.prepare("SELECT status FROM integrations WHERE user_id = ? AND provider_key = 'github' ORDER BY id LIMIT 1").bind(userId).first<{ status: string }>();
  if (!row) return null;
  const state = systemStateOf(row, row.status);
  return { provider: 'GitHub', state: state === 'connected' ? 'connected' : state === 'failing' ? 'failing' : 'disconnected' };
}

const READS: Record<Slug, (env: Env, p: Project, viewer: Viewer, opts?: ReadOpts) => Promise<ModuleRead>> = {
  'solution-design': solution, 'prototype-mvp': prototype, 'product-roadmap': roadmap,
  'founding-team': founding, 'company-creation': company, 'operating-systems': operating,
};

async function safeRead(slug: Slug, env: Env, project: Project, viewer: Viewer, opts: ReadOpts = FULL): Promise<ModuleRead> {
  try { return await READS[slug](env, project, viewer, opts); }
  catch (error) {
    const spec = MODULES.find(m => m[0] === slug)!;
    console.error('[cycle_build] %s read failed', spec[2], error);
    return { card: unreadableBuildCard(slug, spec[1], spec[2], spec[3]), cols: [], rows: [] };
  }
}

export async function context(c: any): Promise<Project | Response> {
  const user = await requireAuth(c);
  const raw = c.req.query('project');
  if (!raw || !/^\d+$/.test(raw) || Number(raw) < 1) return c.json({ detail: 'Valid project is required' }, 400);
  const p = await c.env.DB.prepare(
    'SELECT id, founder_id, company_id, entity_id, mvp_target_date, incorporation_meta, cofounder_decision_meta, spinout_ip_meta FROM projects WHERE id = ? AND deleted_at IS NULL',
  ).bind(Number(raw)).first() as Project | null;
  if (!p) return c.json({ detail: 'Project not found' }, 404);
  if (!canReadBoard(p, user)) return c.json({ detail: 'Forbidden' }, 403);
  return p;
}

app.get('/overview', async c => {
  const project = await context(c);
  if (project instanceof Response) return project;
  const viewer = await requireAuth(c);
  // #4603: cards, facts and rows only; no module's integration parts (the overview never shows them).
  const results = await Promise.all(MODULES.map(m => safeRead(m[0], c.env, project, viewer, OVERVIEW)));
  const prototype = results[1], roadmap = results[2], systems = results[5];
  const pFacts = prototype.facts, rFacts = roadmap.facts, sFacts = systems.facts;
  const pBad = prototype.card.state === 'unreadable';
  const rBad = roadmap.card.state === 'unreadable';
  const sBad = systems.card.state === 'unreadable';
  const must = pBad ? unreadableFigure('must_haves_done', 'Must-haves done', 'mvp_features')
    : number(pFacts?.total) === 0 ? figure('must_haves_done', 'Must-haves done', null, 'of', 'mvp_features', 'not_recorded', 'No must-haves marked.')
      : figure('must_haves_done', 'Must-haves done', [number(pFacts?.done), number(pFacts?.total)], 'of', 'mvp_features', 'ok');
  const target = dateOnly(pFacts?.target_date);
  const today = new Date();
  const days = target ? Math.ceil((target.getTime() - Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate())) / 86400000) : null;
  const mvp = pBad ? unreadableFigure('days_to_mvp', 'Days to the MVP date', 'projects')
    : figure('days_to_mvp', 'Days to the MVP date', days, 'days', 'projects.mvp_target_date', days == null ? 'not_recorded' : 'ok', days == null ? 'No MVP target date has been recorded.' : null);
  const shipped = rBad ? unreadableFigure('roadmap_shipped', 'Roadmap shipped this month', 'okr_column_moves')
    : number(rFacts?.items) === 0 ? figure('roadmap_shipped', 'Roadmap shipped this month', null, 'items', 'okr_column_moves', 'not_recorded', 'No roadmap items recorded yet.')
      : figure('roadmap_shipped', 'Roadmap shipped this month', number(rFacts?.shipped_this_month), 'items', 'okr_column_moves', 'ok');
  const connected = sBad ? unreadableFigure('systems_connected', 'Systems connected', 'integration_companies')
    : project.company_id == null ? figure('systems_connected', 'Systems connected', null, 'of', 'integration_companies', 'not_recorded', 'This venture is not in a company yet.')
      : number(sFacts?.mapped) === 0 ? figure('systems_connected', 'Systems connected', null, 'of', 'integration_companies', 'not_recorded', 'No systems mapped yet.')
        : figure('systems_connected', 'Systems connected', [number(sFacts?.connected), 5], 'of', 'integration_companies', 'ok');
  const cards = results.map(r => r.card);
  // D6027 (#6027): each figure names the module it comes from (BD1's status strip).
  const figures = ([[must, 'prototype-mvp'], [mvp, 'prototype-mvp'], [shipped, 'product-roadmap'], [connected, 'operating-systems']] as const)
    .map(([f, module]) => ({ ...f, module }));
  // D6027: the Build Plan preview (the founders' and an admin's, as D1065 reads it), then the
  // signals focus and Needs attention share. Each part fails on its own, as focus, meter and index do.
  const plan = (await part('build plan', () => readPlanPreview(c.env, project.id, ownsVenture(project, viewer) || viewer.role === 'admin'))) ?? unreadablePlan(project.id);
  // D8775 part 3 (BLV01): the first feature's trail from evidence to pitch; a failed read is its own `unreadable`.
  const trail = (await part('build trail', () => featureTrail(c.env, project.id))) ?? { state: 'unreadable' as const };
  const built = await part('build signals', async () => buildSignals(project, results, plan));
  const signals = built && { ...built, trail };
  const attention = (signals && await part('build attention', async () => buildAttention(project.id, canWrite(project, viewer), signals))) ?? unreadableAttention();
  // D692 (#1701): the phone's focus, meter and index, each failing on its own. Desktop and phone read the same focus.
  return c.json({ cycle: 'build', question: 'Can this become a real company?', figures, cards, attention, plan, trail,
    ...(await buildPhone(c.env, project, viewer, results, [must, mvp, shipped, connected], signals)) });
});

app.get('/modules/:slug', async c => {
  const slug = c.req.param('slug') as Slug;
  if (!Object.hasOwn(READS, slug)) return c.json({ detail: 'Module not found' }, 404);
  const project = await context(c);
  if (project instanceof Response) return project;
  const query: Query = { q: c.req.query('q'), filter: c.req.query('filter'), sort: c.req.query('sort'), page: c.req.query('page') };
  const result = await safeRead(slug, c.env, project, await requireAuth(c), { ...FULL, query });
  const spec = MODULES.find(m => m[0] === slug)!;
  // The canvas's filters, then its default sort first (the page shows
  // sorts[0] as the current one), then each column both ways.
  const list = result.cols.length ? result.list : undefined;
  const filters = list?.filters ?? [];
  const bySort = result.cols.flatMap(col => [{ key: col.key, label: col.label }, { key: `-${col.key}`, label: `${col.label} descending` }]);
  const sorts = list ? [list.sort, ...bySort.filter(s => s.key !== list.sort.key).map(s => s.label === list.sort.label ? { ...s, label: `${s.label} ascending` } : s)] : bySort;
  return c.json({ module: { slug, name: spec[1], records_title: spec[4] }, card: result.card, records: { cols: result.cols,
    ...(result.paged ? { rows: result.rows, ...result.paged } : pageBuildRows(result.rows, query, PAGE_SIZE, { orders: list?.orders, defaultSort: list?.sort.key })), filters, sorts,
    ...(result.add ? { add: result.add } : {}), linkable: hasRecords('build') }, ...(result.facts ? { facts: result.facts } : {}), ...(result.parts ? { parts: result.parts } : {}) });
});

/**
 * D6043 (#6043): the most rows one export writes. Past it the export refuses
 * with 413 and the matching count, so a file is never silently short; a
 * search or a filter narrows it. #4603 bounds what a read pulls per page; an
 * export is the one read that wants every matching row, so it is bounded
 * here instead, at a size well past any venture's list today.
 */
export const EXPORT_ROW_CAP = 5000;
const NOT_RECORDED = 'Not recorded';
/** A cell as the export writes it: its words, never a file; an empty cell is Not recorded. */
function exportText(cell: Cell): string {
  const t = cell == null ? '' : typeof cell === 'object' ? cell.text : String(cell);
  return t === '' ? NOT_RECORDED : t;
}

/**
 * D6043 (#6043): a module's records list as CSV. The page read's columns, its
 * search, filters and sort (`pageBuildRows`, the in-memory path D4603's SQL
 * pages agree with), and its access gate (`context`). Every matching row up to
 * EXPORT_ROW_CAP; proof files are never read, the Proof column says their state.
 */
app.get('/modules/:slug/export', async c => {
  const slug = c.req.param('slug') as Slug;
  if (!Object.hasOwn(READS, slug)) return c.json({ detail: 'Module not found' }, 404);
  const project = await context(c);
  if (project instanceof Response) return project;
  // The page's own read (its parts too: Prototype / MVP's Built column is drawn from GitHub and
  // Vercel), with no `query`, so the reader returns every row and the page's paging filters them.
  const result = await safeRead(slug, c.env, project, await requireAuth(c), FULL);
  if (result.card.state === 'unreadable') return c.json({ detail: `${MODULES.find(m => m[0] === slug)![1]} is unreadable. Try again later.` }, 503);
  const list = result.cols.length ? result.list : undefined;
  const query = { q: c.req.query('q'), filter: c.req.query('filter'), sort: c.req.query('sort'), page: '1' };
  const matched = pageBuildRows(result.rows, query, EXPORT_ROW_CAP, { orders: list?.orders, defaultSort: list?.sort.key });
  if (matched.total > EXPORT_ROW_CAP) return c.json({ detail: `This list has ${matched.total} matching rows; an export writes at most ${EXPORT_ROW_CAP}. Narrow it with a search or a filter.`, total: matched.total, cap: EXPORT_ROW_CAP }, 413);
  const body = [result.cols.map(col => csvCell(col.label)).join(','),
    ...matched.rows.map(row => result.cols.map(col => csvCell(exportText(row.cells[col.key] ?? null))).join(','))].join('\r\n');
  return csvResponse(body, `${slug}-${project.id}-${stamp()}.csv`, { 'Cache-Control': 'no-store', 'X-Export-Rows': String(matched.total) });
});

// The existing MVP, OKR, cap table and obligation writers remain canonical for
// their original columns. These narrow writes expose only the D662 additions.
async function writeContext(c: any): Promise<{ project: Project; user: Awaited<ReturnType<typeof requireAuth>> } | Response> {
  const project = await context(c);
  if (project instanceof Response) return project;
  const user = await requireAuth(c);
  if (!canWrite(project, user)) return c.json({ detail: 'Forbidden' }, 403);
  return { project, user };
}
/**
 * D690 (#1695 decision 13): a record action runs the same write as its route.
 * A write reads its request through `WriteCall`, which the route's own context
 * satisfies; `actionCall()` gives an action's record id and body the same
 * shape and answers as the route would.
 */
export type WriteCall = { env: Env; req: { json(): Promise<unknown>; param(key: string): string | undefined; header?(key: string): string | undefined }; json(body: unknown, status?: number): Response };
export type WriteCtx = { project: Project; user: Viewer };
export function actionCall(env: Env, params: Record<string, string>, body: unknown): WriteCall {
  return { env, req: { json: async () => body, param: key => params[key] },
    json: (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } }) };
}
/** The venture a record action writes to. The record route has already checked it and the write gate. */
export async function writeProject(env: Env, projectId: number): Promise<Project | null> {
  return await env.DB.prepare(
    'SELECT id, founder_id, company_id, entity_id, mvp_target_date, incorporation_meta, cofounder_decision_meta, spinout_ip_meta FROM projects WHERE id = ? AND deleted_at IS NULL',
  ).bind(projectId).first<Project>();
}
async function jsonBody(c: any): Promise<Record<string, unknown> | null> {
  const raw = await c.req.json().catch(() => null);
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : null;
}
function positiveId(v: unknown): number | null {
  if (!/^[1-9]\d*$/.test(String(v ?? ''))) return null;
  const n = Number(v);
  return Number.isSafeInteger(n) ? n : null;
}
function text(v: unknown, max = 200): string | null | false {
  if (v == null || v === '') return null;
  if (typeof v !== 'string' || !v.trim() || v.trim().length > max) return false;
  return v.trim();
}
function dateValue(v: unknown): string | null | false {
  if (v == null || v === '') return null;
  return dateOnly(v) ? v as string : false;
}
/**
 * D8776 (#8776, owner question 2, option A): an item's quarter, written on the Product roadmap item as `Q1 2027`.
 * `2027-Q1`, `q1 2027` and `Q1-2027` are the same quarter; anything else is refused rather than stored as a
 * group of its own on Quarters, dependencies and scenarios. Undefined is never returned: absent is the caller's.
 */
export function quarterValue(v: unknown): string | null | false {
  if (v == null || v === '') return null;
  if (typeof v !== 'string') return false;
  const s = v.trim();
  if (!s) return null;
  const qy = /^Q([1-4])[\s-]*(20\d{2})$/i.exec(s);
  const yq = /^(20\d{2})[\s-]*Q([1-4])$/i.exec(s);
  if (qy) return `Q${qy[1]} ${qy[2]}`;
  if (yq) return `Q${yq[2]} ${yq[1]}`;
  return false;
}
/**
 * D690 (#1693 decision 15): every write logs one entity row through
 * logCycleWrite's statement form, in the write's own batch, under today's
 * action names. A write that changes no record logs `project`, which no Build
 * record id equals. No summary names a person, an email, a URL or a file.
 */
function logged(env: Env, projectId: number, userId: number, module: Slug, entityId: string | number, action: string, summary: string) {
  return logCycleWriteStatement(env, { projectId, userId, cycle: 'build', module, entityId, action, summary });
}
function loggedInserted(env: Env, projectId: number, userId: number, module: Slug, table: 'formation_steps', prefix: string, action: string, summary: string) {
  return logCycleWriteStatement(env, { projectId, userId, cycle: 'build', module, readback: { table, by: 'max', prefix }, action, summary });
}
const STEP_STATE: Record<string, string> = { todo: 'to do', doing: 'doing', done: 'done' };

app.patch('/project/target', async c => {
  const ctx = await writeContext(c); if (ctx instanceof Response) return ctx;
  const body = await jsonBody(c);
  if (!body || !Object.hasOwn(body, 'mvp_target_date')) return c.json({ detail: 'mvp_target_date required' }, 400);
  const target = dateValue(body.mvp_target_date);
  if (target === false) return c.json({ detail: 'Use a valid YYYY-MM-DD date' }, 400);
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE projects SET mvp_target_date = ? WHERE id = ?').bind(target, ctx.project.id),
    logged(c.env, ctx.project.id, ctx.user.id, 'solution-design', 'project', 'build_mvp_target_changed', target ? `MVP target date set to ${target}` : 'MVP target date cleared'),
  ]);
  return c.json({ mvp_target_date: target });
});

app.post('/project/ip-copy', async c => {
  const ctx = await writeContext(c); if (ctx instanceof Response) return ctx;
  const body = await jsonBody(c);
  const applicationId = positiveId(body?.application_id);
  if (!applicationId) return c.json({ detail: 'application_id required' }, 400);
  // An application is personal. Only its own applicant may copy its answers;
  // the caller chooses the project explicitly when owning more than one.
  const application = await c.env.DB.prepare(
    `SELECT answers_json FROM spinout_applications
      WHERE id = ? AND user_id = ? AND status = 'accepted'`,
  ).bind(applicationId, ctx.user.id).first<{ answers_json: string | null }>();
  if (!application?.answers_json) return c.json({ detail: 'Accepted application not found' }, 404);
  let answer: Record<string, unknown>;
  try { answer = JSON.parse(application.answers_json); } catch { return c.json({ detail: 'Application answers unreadable' }, 503); }
  const ip = { origin: answer.origin ?? null, institution: answer.institution ?? null,
    research_group: answer.research_group ?? null, tto_status: answer.tto_status ?? null,
    ip: Array.isArray(answer.ip) ? answer.ip : [] };
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE projects SET spinout_ip_meta = ? WHERE id = ?').bind(JSON.stringify(ip), ctx.project.id),
    logged(c.env, ctx.project.id, ctx.user.id, 'company-creation', 'project', 'build_ip_copied', 'IP details copied from an accepted application'),
  ]);
  return c.json({ ip });
});

// D690 (#1695 decisions 2, 3, 7 and 16). Impact is `added_value`; Effort is
// `effort` (Low, Medium and High write S, M and L); a state writes
// `delivery_status`. Each is checked against MVP scope's own sets.
const IMPACT_IN: Record<string, string> = { high: 'High', medium: 'Medium', low: 'Low' };
const EFFORT_IN: Record<string, string> = { low: 'S', medium: 'M', high: 'L', s: 'S', m: 'M', l: 'L', xl: 'XL' };
const STATE_IN: Record<string, string> = { not_started: 'Backlog', in_progress: 'In Progress', done: 'Done', blocked: 'Blocked' };
/** A canvas word, or the stored value, mapped into its column's set: undefined when absent, false when invalid. */
function mvpValue(body: Record<string, unknown>, key: string, map: Record<string, string>, set: Set<string>): string | undefined | false {
  if (!Object.hasOwn(body, key)) return undefined;
  const raw = typeof body[key] === 'string' ? (body[key] as string).trim() : '';
  const v = set.has(raw) ? raw : known(map, raw.toLowerCase()) ?? known(map, raw.toLowerCase().replace(/[\s-]+/g, '_'));
  return v && set.has(v) ? v : false;
}
function scopeValue(body: Record<string, unknown>): 'core' | 'out' | null | undefined | false {
  if (!Object.hasOwn(body, 'scope')) return undefined;
  if (body.scope == null) return null;
  return body.scope === 'core' || body.scope === 'out' ? body.scope : false;
}
/** A pain theme or hypothesis a body names, checked by `ownedRow`: a foreign id answers 404 (decision 16). */
async function linkedIds(c: any, p: Project, body: Record<string, unknown>, existing: { pain_group_id?: unknown; hypothesis_id?: unknown } = {}) {
  const read = (key: 'pain_group_id' | 'hypothesis_id') => Object.hasOwn(body, key) ? (body[key] == null ? null : positiveId(body[key]) ?? false) : (existing[key] ?? null) as number | null;
  const painId = read('pain_group_id'), hypothesisId = read('hypothesis_id');
  if (painId === false || hypothesisId === false) return c.json({ detail: 'Invalid feature field' }, 400) as Response;
  if (painId != null && Object.hasOwn(body, 'pain_group_id') && !await ownedRow(c.env, 'pain_groups', painId, p.id)) return c.json({ detail: 'Pain theme belongs to another project or does not exist' }, 404) as Response;
  if (hypothesisId != null && Object.hasOwn(body, 'hypothesis_id') && !await ownedRow(c.env, 'hypotheses', hypothesisId, p.id)) return c.json({ detail: 'Hypothesis belongs to another project or does not exist' }, 404) as Response;
  return { painId, hypothesisId };
}
/**
 * D8775 (#8775, Q1 option A): an owner or reviewer is on the project's team (#3994's roster) or in its
 * company. Before, only the company's members counted, so a project team with no company link had no one.
 */
const NOT_ON_TEAM = 'is not on this project’s team or in its company';
async function ownerChecked(c: any, p: Project, raw: unknown, role = 'Owner'): Promise<number | null | Response> {
  if (raw == null) return null;
  const ownerId = positiveId(raw);
  if (!ownerId) return c.json({ detail: `Invalid ${role.toLowerCase()}` }, 400);
  return await mayOwn(c.env, p.id, ownerId) ? ownerId : c.json({ detail: `${role} ${NOT_ON_TEAM}` }, 400);
}
/**
 * D8775 (Q2 option A): who builds a must-have. An agent is one of the project's own active agents, and
 * only with a named person reviewing; the agent drafts, the person reviews. `undefined` keys keep what is stored.
 */
async function builderChecked(c: any, p: Project, body: Record<string, unknown>, existing: { reviewer_user_id?: unknown; builder_agent_id?: unknown } = {}):
  Promise<{ reviewer: number | null; agent: number | null } | Response> {
  const has = (k: string) => Object.hasOwn(body, k);
  let reviewer = (existing.reviewer_user_id ?? null) as number | null, agent = (existing.builder_agent_id ?? null) as number | null;
  if (has('reviewer_user_id')) {
    const r = await ownerChecked(c, p, body.reviewer_user_id === '' ? null : body.reviewer_user_id, 'Reviewer'); if (r instanceof Response) return r;
    reviewer = r;
  }
  if (has('builder_agent_id')) {
    const raw = body.builder_agent_id === '' ? null : body.builder_agent_id;
    if (raw == null) agent = null;
    else {
      const id = positiveId(raw);
      if (!id) return c.json({ detail: 'Invalid builder' }, 400);
      if (!await isProjectAgent(c.env, p.id, id)) return c.json({ detail: 'The builder is not an active agent on this project’s team' }, 400);
      agent = id;
    }
  }
  if (agent != null && reviewer == null) return c.json({ detail: 'An agent builds only with a named person reviewing. Choose a reviewer.' }, 400);
  return { reviewer, agent };
}
/**
 * A Linked URL (decision 7): https on figma.com, www.figma.com or github.com
 * only. A GitHub issue or pull request also stores its ledger key.
 */
export function featureLink(raw: unknown): { kind: 'figma' | 'github'; url: string; external_ref: string | null } | null {
  let u: URL;
  try { u = new URL(String(raw ?? '')); } catch { return null; }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
  if (u.hostname === 'figma.com' || u.hostname === 'www.figma.com') return { kind: 'figma', url: u.toString(), external_ref: null };
  if (u.hostname !== 'github.com') return null;
  const m = /^\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/(issues|pull)\/([1-9][0-9]{0,9})\/?$/.exec(u.pathname);
  return { kind: 'github', url: u.toString(), external_ref: m ? `${m[3] === 'issues' ? 'issue' : 'pull'}:${m[1]}/${m[2]}#${m[4]}` : null };
}

app.post('/features', async c => {
  const ctx = await writeContext(c); if (ctx instanceof Response) return ctx;
  const body = await jsonBody(c); if (!body) return c.json({ detail: 'Body required' }, 400);
  const title = text(body.title), description = text(body.description, 2000);
  const impact = mvpValue(body, 'impact', IMPACT_IN, MVP_VALUES), effort = mvpValue(body, 'effort', EFFORT_IN, MVP_EFFORTS), scope = scopeValue(body);
  if (!title || description === false || impact === false || effort === false || scope === false) return c.json({ detail: 'A feature needs a title; Impact is High, Medium or Low, Effort Low, Medium or High' }, 400);
  const links = await linkedIds(c, ctx.project, body); if (links instanceof Response) return links;
  const results = await c.env.DB.batch(featureCreateStatements(c.env, {
    projectId: ctx.project.id, userId: ctx.user.id, title, description, impact: impact ?? 'Medium', effort: effort ?? 'M',
    scope: scope ?? null, painId: links.painId, hypothesisId: links.hypothesisId,
  }));
  return c.json({ id: createdId(results) }, 201);
});

// D782 (#2114): the founder's decision on a proposal GitHub made. Nothing is written without Accept.
function proposalId(c: any): number | null {
  const raw = c.req.param('id');
  return /^[1-9][0-9]{0,15}$/.test(raw) && Number.isSafeInteger(Number(raw)) ? Number(raw) : null;
}
const DECIDED = { not_found: [404, 'Proposal not found'], decided: [409, 'That proposal was already accepted or dismissed.'] } as const;

app.post('/solution-design/proposals/:id/accept', async c => {
  const ctx = await writeContext(c); if (ctx instanceof Response) return ctx;
  const id = proposalId(c); if (id == null) return c.json({ detail: 'Proposal not found' }, 404);
  const out = await acceptDesignProposal(c.env, ctx.project.id, id, ctx.user.id, [logCycleWriteStatement(c.env, {
    projectId: ctx.project.id, userId: ctx.user.id, cycle: 'build', module: 'solution-design', entityId: null,
    action: 'build_design_note_accepted', summary: 'Architecture note accepted from GitHub' })]);
  if (out !== 'ok') return c.json({ detail: DECIDED[out][1] }, DECIDED[out][0]);
  return c.json({ ok: true });
});

app.post('/solution-design/proposals/:id/dismiss', async c => {
  const ctx = await writeContext(c); if (ctx instanceof Response) return ctx;
  const id = proposalId(c); if (id == null) return c.json({ detail: 'Proposal not found' }, 404);
  const out = await dismissDesignProposal(c.env, ctx.project.id, id, ctx.user.id, [logCycleWriteStatement(c.env, {
    projectId: ctx.project.id, userId: ctx.user.id, cycle: 'build', module: 'solution-design', entityId: null,
    action: 'build_design_proposal_dismissed', summary: 'Architecture proposal from GitHub dismissed' })]);
  if (out !== 'ok') return c.json({ detail: DECIDED[out][1] }, DECIDED[out][0]);
  return c.json({ ok: true });
});

// D1097 (#2962): the founder dismisses an open Vercel health event. It stays dismissed: the next sync finds it open and opens nothing new.
const HEALTH_DISMISS = {
  not_found: [404, 'That health event is not on this venture.'],
  closed: [409, 'That health event has closed, so there is nothing to dismiss.'],
  already: [409, 'That health event is already dismissed.'],
} as const;

app.delete('/vercel/health-events/:id', async c => {
  const ctx = await writeContext(c); if (ctx instanceof Response) return ctx;
  const id = proposalId(c); if (id == null) return c.json({ detail: HEALTH_DISMISS.not_found[1] }, 404);
  const out = await dismissHealthEvent(c.env, ctx.project.id, id, ctx.user.id, [logCycleWriteStatement(c.env, {
    projectId: ctx.project.id, userId: ctx.user.id, cycle: 'build', module: 'operating-systems', entityId: null,
    action: 'build_vercel_health_dismissed', summary: 'A Vercel health event dismissed' })]);
  if (out !== 'ok') return c.json({ detail: HEALTH_DISMISS[out][1] }, HEALTH_DISMISS[out][0]);
  return c.json({ ok: true });
});

// D782 (#2115): the founder maps a GitHub login to a founder, once; it is never guessed.
// The activity line never names the login: it is personal data.
const LOGIN_OUTCOME = {
  unknown_login: [404, 'That login has not arrived from GitHub for this venture.'],
  unknown_founder: [404, 'That founder is not on this venture’s cap table.'],
  not_mapped: [404, 'That login is not matched to a founder.'],
} as const;

app.post('/founding-team/github-logins', async c => {
  const ctx = await writeContext(c); if (ctx instanceof Response) return ctx;
  const body = await jsonBody(c);
  const holderId = positiveId(body?.holder_id);
  if (!holderId || typeof body?.login !== 'string') return c.json({ detail: 'login and holder_id required' }, 400);
  const out = await mapLogin(c.env, ctx.project.id, body.login, holderId, ctx.user.id, [logCycleWriteStatement(c.env, {
    projectId: ctx.project.id, userId: ctx.user.id, cycle: 'build', module: 'founding-team', entityId: `h-${holderId}`,
    action: 'build_github_login_matched', summary: 'A GitHub login matched to a founder' })]);
  if (out !== 'ok') return c.json({ detail: LOGIN_OUTCOME[out][1] }, LOGIN_OUTCOME[out][0]);
  return c.json({ ok: true });
});

app.delete('/founding-team/github-logins/:login', async c => {
  const ctx = await writeContext(c); if (ctx instanceof Response) return ctx;
  const out = await unmapLogin(c.env, ctx.project.id, c.req.param('login'), [logCycleWriteStatement(c.env, {
    projectId: ctx.project.id, userId: ctx.user.id, cycle: 'build', module: 'founding-team', entityId: null,
    action: 'build_github_login_unmatched', summary: 'A GitHub login unmatched from its founder' })]);
  if (out !== 'ok') return c.json({ detail: LOGIN_OUTCOME[out][1] }, LOGIN_OUTCOME[out][0]);
  return c.json({ ok: true });
});

// D782 (#2115): the founder's decision on the IP step GitHub proposed. Nothing is written without Accept.
app.post('/company-creation/proposals/:id/accept', async c => {
  const ctx = await writeContext(c); if (ctx instanceof Response) return ctx;
  const id = proposalId(c); if (id == null) return c.json({ detail: 'Proposal not found' }, 404);
  const out = await acceptCompanyProposal(c.env, ctx.project.id, id, ctx.user.id, [logCycleWriteStatement(c.env, {
    projectId: ctx.project.id, userId: ctx.user.id, cycle: 'build', module: 'company-creation', entityId: null,
    action: 'build_ip_step_accepted', summary: 'Filing added from GitHub: move the code into the company’s organisation' })]);
  if (out !== 'ok') return c.json({ detail: DECIDED[out][1] }, DECIDED[out][0]);
  return c.json({ ok: true });
});

app.post('/company-creation/proposals/:id/dismiss', async c => {
  const ctx = await writeContext(c); if (ctx instanceof Response) return ctx;
  const id = proposalId(c); if (id == null) return c.json({ detail: 'Proposal not found' }, 404);
  const out = await dismissCompanyProposal(c.env, ctx.project.id, id, ctx.user.id, [logCycleWriteStatement(c.env, {
    projectId: ctx.project.id, userId: ctx.user.id, cycle: 'build', module: 'company-creation', entityId: null,
    action: 'build_ip_step_dismissed', summary: 'Proposed filing from GitHub dismissed' })]);
  if (out !== 'ok') return c.json({ detail: DECIDED[out][1] }, DECIDED[out][0]);
  return c.json({ ok: true });
});

// D1099 (#2964): the founder's decision on the step Vercel's facts proposed. Accept changes nothing on Vercel.
app.post('/company-creation/vercel-proposals/:id/accept', async c => {
  const ctx = await writeContext(c); if (ctx instanceof Response) return ctx;
  const id = proposalId(c); if (id == null) return c.json({ detail: 'Proposal not found' }, 404);
  const out = await acceptVercelProposal(c.env, ctx.project.id, id, ctx.user.id, [logCycleWriteStatement(c.env, {
    projectId: ctx.project.id, userId: ctx.user.id, cycle: 'build', module: 'company-creation', entityId: null,
    action: 'build_hosting_step_accepted', summary: 'Filing added from Vercel: move the production project to the company’s team on a paid plan' })]);
  if (out !== 'ok') return c.json({ detail: DECIDED[out][1] }, DECIDED[out][0]);
  return c.json({ ok: true });
});

app.post('/company-creation/vercel-proposals/:id/dismiss', async c => {
  const ctx = await writeContext(c); if (ctx instanceof Response) return ctx;
  const id = proposalId(c); if (id == null) return c.json({ detail: 'Proposal not found' }, 404);
  const out = await dismissVercelProposal(c.env, ctx.project.id, id, ctx.user.id, [logCycleWriteStatement(c.env, {
    projectId: ctx.project.id, userId: ctx.user.id, cycle: 'build', module: 'company-creation', entityId: null,
    action: 'build_hosting_step_dismissed', summary: 'Proposed filing from Vercel dismissed' })]);
  if (out !== 'ok') return c.json({ detail: DECIDED[out][1] }, DECIDED[out][0]);
  return c.json({ ok: true });
});

app.post('/must-haves', async c => {
  const ctx = await writeContext(c); if (ctx instanceof Response) return ctx;
  const body = await jsonBody(c); if (!body) return c.json({ detail: 'Body required' }, 400);
  // D8775 (#8775): a feature chosen from Solution design becomes the must-have on its own row.
  if (body.feature_id != null && body.feature_id !== '') return promoteFeature(c, ctx, body);
  const title = text(body.title), due = dateValue(body.due_date);
  const state = mvpValue(body, 'state', STATE_IN, MVP_STATUSES);
  if (!title || due === false || state === false) return c.json({ detail: 'A must-have needs a title; State is Not started, In progress, Done or Blocked' }, 400);
  const links = mustLinks(c, body); if (links instanceof Response) return links;
  const ids = await linkedIds(c, ctx.project, { hypothesis_id: body.hypothesis_id ?? null }); if (ids instanceof Response) return ids;
  const owner = await ownerChecked(c, ctx.project, body.owner_user_id); if (owner instanceof Response) return owner;
  const builder = await builderChecked(c, ctx.project, body); if (builder instanceof Response) return builder;
  const status = state ?? 'Backlog';
  const results = await c.env.DB.batch(mustHaveCreateStatements(c.env, {
    projectId: ctx.project.id, userId: ctx.user.id, title, hypothesisId: ids.hypothesisId, status, owner, due, links,
    reviewer: builder.reviewer, agent: builder.agent,
  }));
  return c.json({ id: createdId(results) }, 201);
});
function mustLinks(c: any, body: Record<string, unknown>): Array<NonNullable<ReturnType<typeof featureLink>>> | Response {
  const rawLinks = body.links == null ? [] : body.links;
  if (!Array.isArray(rawLinks) || rawLinks.length > 2) return c.json({ detail: 'Up to two links' }, 400);
  const links = rawLinks.map(featureLink);
  if (links.some(l => l == null)) return c.json({ detail: 'A link is an https Figma or GitHub URL' }, 400);
  return links as Array<NonNullable<typeof links[number]>>;
}
/**
 * D8775 (#8775, BLV02/BLV02B): Make it a must-have. The feature's own row becomes the must-have, so its
 * pain theme, hypothesis (and so its success bar), description, risks and sessions are carried, not
 * retyped. A title or hypothesis the body names replaces the carried one; an owner, due date, state,
 * reviewer and builder are set as Add must-have sets them. `roadmap` (now, next or later) also adds the
 * linked roadmap item, in the same batch, under the roadmap's own free-tier cap. A feature that is
 * already a must-have is a 409, so nothing is made twice.
 */
/** The feature record's Make it a must-have (`records/build.ts`): the same promotion, for the record's own id. */
async function promoteRecordFeature(c: WriteCall, ctx: WriteCtx): Promise<Response> {
  const body = await jsonBody(c) ?? {};
  return promoteFeature(c, ctx, { ...body, feature_id: c.req.param('id') });
}
async function promoteFeature(c: WriteCall, ctx: WriteCtx, body: Record<string, unknown>): Promise<Response> {
  const id = positiveId(body.feature_id); if (!id) return c.json({ detail: 'Invalid feature' }, 400);
  const f = await c.env.DB.prepare(
    'SELECT id, title, is_must_have, hypothesis_id, pain_group_id, owner_user_id, due_date, delivery_status, reviewer_user_id, builder_agent_id FROM mvp_features WHERE id = ? AND project_id = ?',
  ).bind(id, ctx.project.id).first<any>();
  if (!f) return c.json({ detail: 'Feature belongs to another project or does not exist' }, 404);
  if (Number(f.is_must_have) === 1) return c.json({ detail: 'That feature is already a must-have.' }, 409);
  const title = body.title == null || body.title === '' ? f.title : text(body.title);
  const due = Object.hasOwn(body, 'due_date') ? dateValue(body.due_date) : f.due_date;
  const state = mvpValue(body, 'state', STATE_IN, MVP_STATUSES);
  const column = body.roadmap == null || body.roadmap === '' ? null : body.roadmap;
  if (!title || due === false || state === false) return c.json({ detail: 'A must-have needs a title; State is Not started, In progress, Done or Blocked' }, 400);
  if (column !== null && (typeof column !== 'string' || !['now', 'next', 'later'].includes(column))) return c.json({ detail: 'Roadmap is Now, Next or Later' }, 400);
  const links = mustLinks(c, body); if (links instanceof Response) return links;
  const ids = await linkedIds(c, ctx.project, body.hypothesis_id == null || body.hypothesis_id === '' ? {} : { hypothesis_id: body.hypothesis_id }, f); if (ids instanceof Response) return ids;
  const owner = body.owner_user_id == null || body.owner_user_id === '' ? f.owner_user_id ?? null : await ownerChecked(c, ctx.project, body.owner_user_id);
  if (owner instanceof Response) return owner;
  const builder = await builderChecked(c, ctx.project, body, f); if (builder instanceof Response) return builder;
  if (column) {
    try { await roadmapCreateChecks(c.env, ctx.user, ctx.project.id, { objective: title, kanban_status: column }); }
    catch (e) { if (e instanceof Response) return e; throw e; }
  }
  const seen = new Set(((await c.env.DB.prepare('SELECT url FROM mvp_feature_links WHERE feature_id = ?').bind(id).all<{ url: string }>()).results ?? []).map(l => l.url));
  // `done_at` is migration 441's triggers': a promotion straight to Done is dated like any other.
  await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE mvp_features SET is_must_have = 1, title = ?, hypothesis_id = ?, delivery_status = ?, owner_user_id = ?, due_date = ?,
        reviewer_user_id = ?, builder_agent_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND project_id = ? AND is_must_have IS NOT 1`)
      .bind(title, ids.hypothesisId, state ?? f.delivery_status ?? 'Backlog', owner, due ?? null, builder.reviewer, builder.agent, id, ctx.project.id),
    ...[...new Map(links.filter(l => !seen.has(l.url)).map(l => [l.url, l])).values()].map(l => c.env.DB.prepare(
      'INSERT INTO mvp_feature_links (feature_id, kind, url, external_ref, created_by) VALUES (?, ?, ?, ?, ?)').bind(id, l.kind, l.url, l.external_ref, ctx.user.id)),
    logged(c.env, ctx.project.id, ctx.user.id, 'prototype-mvp', id, 'build_must_have_promoted', 'Feature made a must-have, with its pain theme and hypothesis'),
    ...(column ? roadmapCreateStatements(c.env, {
      projectId: ctx.project.id, userId: ctx.user.id, title, column: column as 'now' | 'next' | 'later', sortOrder: await columnEnd(c.env, ctx.project.id, column),
      owner, due: due ?? null, kpi: null, theme: null, featureId: id, waitsOn: null,
    }) : []),
  ]);
  const item = column ? await c.env.DB.prepare('SELECT MAX(id) AS id FROM roadmap_okrs WHERE project_id = ? AND feature_id = ?').bind(ctx.project.id, id).first<{ id: number }>() : null;
  return c.json({ id, promoted: true, roadmap_item_id: item?.id ?? null }, 200);
}

app.patch('/features/:id', async c => {
  const ctx = await writeContext(c); if (ctx instanceof Response) return ctx;
  return patchFeature(c, ctx);
});
async function patchFeature(c: WriteCall, ctx: WriteCtx): Promise<Response> {
  const id = positiveId(c.req.param('id'));
  if (!id) return c.json({ detail: 'Invalid feature id' }, 400);
  const existing = await c.env.DB.prepare(
    'SELECT title, description, added_value, effort, scope, delivery_status, pain_group_id, hypothesis_id, is_must_have, owner_user_id, due_date, reviewer_user_id, builder_agent_id FROM mvp_features WHERE id = ? AND project_id = ?',
  ).bind(id, ctx.project.id).first<any>();
  if (!existing) return c.json({ detail: 'Feature not found' }, 404);
  const body = await jsonBody(c);
  if (!body) return c.json({ detail: 'Body required' }, 400);
  const title = Object.hasOwn(body, 'title') ? text(body.title) : existing.title;
  const description = Object.hasOwn(body, 'description') ? text(body.description, 2000) : existing.description;
  const impact = mvpValue(body, 'impact', IMPACT_IN, MVP_VALUES), effort = mvpValue(body, 'effort', EFFORT_IN, MVP_EFFORTS);
  const state = mvpValue(body, 'state', STATE_IN, MVP_STATUSES), scope = scopeValue(body);
  const ownerId = Object.hasOwn(body, 'owner_user_id') ? (body.owner_user_id == null ? null : positiveId(body.owner_user_id)) : existing.owner_user_id;
  const due = Object.hasOwn(body, 'due_date') ? dateValue(body.due_date) : existing.due_date;
  const must = Object.hasOwn(body, 'is_must_have') ? body.is_must_have : existing.is_must_have;
  if (!title || description === false || impact === false || effort === false || state === false || scope === false
    || ownerId === false || due === false || ![true, false, 0, 1, null].includes(must as never)) return c.json({ detail: 'Invalid feature field' }, 400);
  if (Object.hasOwn(body, 'owner_user_id') && body.owner_user_id != null && ownerId == null) return c.json({ detail: 'Invalid owner' }, 400);
  const links = await linkedIds(c, ctx.project, body, existing); if (links instanceof Response) return links;
  // D8775: a changed owner is someone on the project's team or in its company; one already stored stays.
  if (Object.hasOwn(body, 'owner_user_id') && ownerId != null && Number(ownerId) !== Number(existing.owner_user_id)) {
    const owner = await ownerChecked(c, ctx.project, ownerId); if (owner instanceof Response) return owner;
  }
  const builder = await builderChecked(c, ctx.project, body, existing); if (builder instanceof Response) return builder;
  // `done_at` is migration 441's triggers': dated on the move to Done, cleared on a reopen.
  await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE mvp_features SET title = ?, description = ?, added_value = ?, effort = ?, scope = ?, delivery_status = ?,
        pain_group_id = ?, hypothesis_id = ?, is_must_have = ?, owner_user_id = ?, due_date = ?, reviewer_user_id = ?, builder_agent_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND project_id = ?`)
      .bind(title, description, impact ?? existing.added_value, effort ?? existing.effort, scope === undefined ? existing.scope : scope, state ?? existing.delivery_status,
        links.painId, links.hypothesisId, must == null ? null : Number(must), ownerId, due, builder.reviewer, builder.agent, id, ctx.project.id),
    logged(c.env, ctx.project.id, ctx.user.id, 'solution-design', id, 'build_feature_details_changed', 'Feature details changed'),
  ]);
  return c.json({ ok: true, id });
}

app.post('/risks', async c => {
  const ctx = await writeContext(c); if (ctx instanceof Response) return ctx;
  return postRisk(c, ctx);
});
async function postRisk(c: WriteCall, ctx: WriteCtx): Promise<Response> {
  const body = await jsonBody(c);
  const title = text(body?.title); const mitigation = text(body?.mitigation, 2000);
  const severity = body?.severity;
  if (!title || mitigation === false || !['high', 'medium', 'low'].includes(String(severity))) return c.json({ detail: 'Valid title and severity required' }, 400);
  const ownerId = body?.owner_user_id == null ? null : positiveId(body.owner_user_id);
  if (body?.owner_user_id != null && !ownerId) return c.json({ detail: 'Invalid owner' }, 400);
  if (ownerId) {
    const member = await c.env.DB.prepare('SELECT 1 FROM user_company_links WHERE company_id = ? AND user_id = ?').bind(ctx.project.company_id, ownerId).first();
    if (!member) return c.json({ detail: 'Owner is not a member of this company' }, 400);
  }
  // D690 (#1695 decision 1): a feature's Add a risk ties the risk to it.
  const featureId = body ? await ownedId(c, ctx.project, body, 'feature_id', 'mvp_features', 'feature') : undefined;
  if (featureId instanceof Response) return featureId;
  const [result] = await c.env.DB.batch([
    c.env.DB.prepare('INSERT INTO venture_risks (project_id, title, severity, owner_user_id, mitigation, created_by, feature_id) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(ctx.project.id, title, severity, ownerId, mitigation, ctx.user.id, featureId ?? null),
    // A risk tied to no feature changes no record; one tied to a feature logs on it.
    logged(c.env, ctx.project.id, ctx.user.id, 'solution-design', featureId ?? 'project', 'build_risk_created', `Risk added, ${severity} severity`),
  ]);
  const id = Number(result.meta.last_row_id);
  return c.json({ id }, 201);
}

app.patch('/risks/:id', async c => {
  const ctx = await writeContext(c); if (ctx instanceof Response) return ctx;
  return patchRisk(c, ctx);
});
async function patchRisk(c: WriteCall, ctx: WriteCtx): Promise<Response> {
  const id = positiveId(c.req.param('id'));
  const existing = id && await c.env.DB.prepare('SELECT title, severity, mitigation, state, feature_id FROM venture_risks WHERE id = ? AND project_id = ?').bind(id, ctx.project.id).first<any>();
  if (!existing) return c.json({ detail: 'Risk not found' }, 404);
  const body = await jsonBody(c); if (!body) return c.json({ detail: 'Body required' }, 400);
  const title = Object.hasOwn(body, 'title') ? text(body.title) : existing.title;
  const mitigation = Object.hasOwn(body, 'mitigation') ? text(body.mitigation, 2000) : existing.mitigation;
  const severity = body.severity ?? existing.severity; const state = body.state ?? existing.state;
  if (!title || mitigation === false || !['high', 'medium', 'low'].includes(String(severity)) || !['open', 'mitigating', 'closed'].includes(String(state))) return c.json({ detail: 'Invalid risk field' }, 400);
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE venture_risks SET title = ?, mitigation = ?, severity = ?, state = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND project_id = ?').bind(title, mitigation, severity, state, id, ctx.project.id),
    logged(c.env, ctx.project.id, ctx.user.id, 'solution-design', existing.feature_id ?? 'project', 'build_risk_changed', `Risk changed: ${severity} severity, ${state}`),
  ]);
  return c.json({ ok: true, id });
}

/**
 * D6033 (#6033, BD25): Solution design's risks as a list, 25 a page, read on its own.
 * The module read keeps its counts only (#4603 part 2, 2026-11-07), so this read
 * adds no statement to it. It has the module read's gate (`context`), lists the
 * risks tied to no feature too (an accepted Build Plan risk writes none,
 * buildPlanAccept.ts), and gives a writer the owners and features Add offers.
 */
export const RISKS_PER_PAGE = 25;
const RISK_STATES = ['open', 'mitigating', 'closed'] as const;
const RISK_ROW_FROM = `FROM venture_risks r
       LEFT JOIN users u ON u.id = r.owner_user_id
       LEFT JOIN mvp_features f ON f.id = r.feature_id AND f.project_id = r.project_id
      WHERE r.project_id = ?
        AND (? = '' OR r.state = ?)
        AND (? = '' OR (? = 'tied' AND r.feature_id IS NOT NULL) OR (? = 'untied' AND r.feature_id IS NULL))`;
const RISK_TOTAL_SQL = 'SELECT COUNT(*) AS n ' + RISK_ROW_FROM;
const RISK_PAGE_SQL = `SELECT r.id, r.title, r.severity, r.state, r.mitigation, r.owner_user_id, u.name AS owner, f.id AS feature_id, f.title AS feature,
        EXISTS (SELECT 1 FROM build_plan_items i WHERE i.project_id = r.project_id AND i.landed_table = 'venture_risks' AND i.landed_id = CAST(r.id AS TEXT)) AS from_plan
       ` + RISK_ROW_FROM + `
      ORDER BY CASE r.severity WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, CASE r.state WHEN 'closed' THEN 1 ELSE 0 END, r.id
      LIMIT ? OFFSET ?`;
app.get('/risks', async c => {
  const project = await context(c); if (project instanceof Response) return project;
  const viewer = await requireAuth(c);
  const state = c.req.query('state') ?? '';
  const feature = c.req.query('feature') ?? '';
  const rawPage = c.req.query('page') ?? '1';
  if (state && !(RISK_STATES as readonly string[]).includes(state)) return c.json({ error: 'invalid_state', detail: 'State is open, mitigating or closed' }, 400);
  if (feature && !['tied', 'untied'].includes(feature)) return c.json({ error: 'invalid_feature', detail: 'Feature is tied or untied' }, 400);
  if (!/^[1-9]\d{0,5}$/.test(rawPage)) return c.json({ error: 'invalid_page', detail: 'Page is a whole number from 1' }, 400);
  const page = Number(rawPage);
  const filter = [state, state, feature, feature, feature];
  const writes = canWrite(project, viewer);
  // Five reads, each on its own; none is in the module read (D6033).
  const [counts, total, found, owners, features] = await Promise.all([
    c.env.DB.prepare(`SELECT COUNT(*) AS all_n,
        COALESCE(SUM(CASE WHEN state = 'open' THEN 1 ELSE 0 END), 0) AS open_n,
        COALESCE(SUM(CASE WHEN state = 'mitigating' THEN 1 ELSE 0 END), 0) AS mitigating_n,
        COALESCE(SUM(CASE WHEN state = 'closed' THEN 1 ELSE 0 END), 0) AS closed_n,
        COALESCE(SUM(CASE WHEN feature_id IS NOT NULL THEN 1 ELSE 0 END), 0) AS tied_n,
        COALESCE(SUM(CASE WHEN severity = 'high' THEN 1 ELSE 0 END), 0) AS high_n,
        COALESCE(SUM(CASE WHEN severity = 'medium' THEN 1 ELSE 0 END), 0) AS medium_n,
        COALESCE(SUM(CASE WHEN severity = 'low' THEN 1 ELSE 0 END), 0) AS low_n
       FROM venture_risks WHERE project_id = ?`).bind(project.id).first<Record<string, unknown>>(),
    c.env.DB.prepare(RISK_TOTAL_SQL).bind(project.id, ...filter).first<{ n: number }>(),
    c.env.DB.prepare(RISK_PAGE_SQL).bind(project.id, ...filter, RISKS_PER_PAGE, (page - 1) * RISKS_PER_PAGE).all<any>(),
    // A writer's Add offers the company's members and the venture's features; a reader is sent neither.
    c.env.DB.prepare('SELECT u.id, u.name FROM user_company_links l JOIN users u ON u.id = l.user_id WHERE l.company_id = ? AND ? = 1 ORDER BY lower(u.name), u.id')
      .bind(project.company_id ?? -1, writes ? 1 : 0).all<any>(),
    c.env.DB.prepare('SELECT id, title FROM mvp_features WHERE project_id = ? AND ? = 1 ORDER BY lower(title), id LIMIT 500').bind(project.id, writes ? 1 : 0).all<any>(),
  ]);
  const n = (v: unknown) => Number(v ?? 0) || 0;
  const k = (counts ?? {}) as Record<string, unknown>;
  const matched = n(total?.n);
  return c.json({
    rows: ((found.results ?? []) as any[]).map(r => ({
      id: Number(r.id), title: r.title, severity: r.severity, state: r.state,
      mitigation: typeof r.mitigation === 'string' && r.mitigation.trim() ? r.mitigation.trim() : null,
      owner: r.owner_user_id == null ? null : { you: Number(r.owner_user_id) === Number(viewer.id), name: r.owner ?? null },
      feature: r.feature_id == null ? null : { id: Number(r.feature_id), title: r.feature },
      from_plan: n(r.from_plan) === 1,
    })),
    total: matched, page, per_page: RISKS_PER_PAGE, pages: Math.max(1, Math.ceil(matched / RISKS_PER_PAGE)),
    counts: {
      all: n(k.all_n), open: n(k.open_n), mitigating: n(k.mitigating_n), closed: n(k.closed_n),
      tied: n(k.tied_n), untied: n(k.all_n) - n(k.tied_n),
      high: n(k.high_n), medium: n(k.medium_n), low: n(k.low_n),
    },
    can_write: writes,
    ...(writes ? { choices: {
      owners: ((owners.results ?? []) as any[]).map(u => ({ value: String(u.id), label: u.name ?? 'Unnamed member' })),
      features: ((features.results ?? []) as any[]).map(f => ({ value: String(f.id), label: f.title })),
    } } : {}),
  });
});

// D690 (#1695 decision 4). An item's KPI is one of the venture's, read
// through `growKpis.ts`: another venture's `custom-<uid>` is a 404 (decision
// 16), any other key off the list a 400. Old rows keep the key they hold.
async function kpiChecked(c: WriteCall, p: Project, body: Record<string, unknown>): Promise<string | null | undefined | Response> {
  if (!Object.hasOwn(body, 'kpi_key')) return undefined;
  if (body.kpi_key == null || body.kpi_key === '') return null;
  const key = typeof body.kpi_key === 'string' ? body.kpi_key.trim() : '';
  if (await isKpiKey(c.env, p.id, key)) return key;
  return key.startsWith(CUSTOM_PREFIX) ? c.json({ detail: 'KPI belongs to another project or does not exist' }, 404) : c.json({ detail: 'Choose a KPI from the list' }, 400);
}
/** An id a body names in `store`, checked by `ownedRow`: undefined when absent, null when cleared. */
async function ownedId(c: WriteCall, p: Project, body: Record<string, unknown>, key: string, store: 'mvp_features' | 'roadmap_okrs', noun: string): Promise<number | null | undefined | Response> {
  if (!Object.hasOwn(body, key)) return undefined;
  if (body[key] == null) return null;
  const id = positiveId(body[key]);
  if (!id) return c.json({ detail: `Invalid ${noun}` }, 400);
  return await ownedRow(c.env, store, id, p.id) ? id : c.json({ detail: `${noun.charAt(0).toUpperCase()}${noun.slice(1)} belongs to another project or does not exist` }, 404);
}
/** The end of a column, where an added or moved item lands. */
async function columnEnd(env: Env, projectId: number, column: string): Promise<number> {
  const row = await env.DB.prepare('SELECT COALESCE(MAX(sort_order) + 1, 0) AS n FROM roadmap_okrs WHERE project_id = ? AND kanban_status = ?')
    .bind(projectId, column).first<{ n: number }>();
  return Number(row?.n ?? 0);
}
app.post('/roadmap', async c => {
  const ctx = await writeContext(c); if (ctx instanceof Response) return ctx;
  return postRoadmap(c, ctx);
});
async function postRoadmap(c: WriteCall, ctx: WriteCtx): Promise<Response> {
  const body = await jsonBody(c); if (!body) return c.json({ detail: 'Body required' }, 400);
  const column = body.column == null ? 'next' : body.column;
  if (typeof column !== 'string' || !['now', 'next', 'later'].includes(column)) return c.json({ detail: 'Column is Now, Next or Later' }, 400);
  let checked: Awaited<ReturnType<typeof roadmapCreateChecks>>;
  // The free-tier cap is the roadmap's own, thrown as `ensureTier` throws it.
  try { checked = await roadmapCreateChecks(c.env, ctx.user, ctx.project.id, { objective: body.title, kanban_status: column }); }
  catch (e) { if (e instanceof Response) return e; throw e; }
  if ('error' in checked) return c.json({ detail: 'An item needs a title' }, 400);
  const title = text(body.title), theme = text(body.feedback_theme), due = dateValue(body.target_date);
  if (!title || theme === false || due === false) return c.json({ detail: 'Invalid roadmap field' }, 400);
  const kpi = await kpiChecked(c, ctx.project, body); if (kpi instanceof Response) return kpi;
  const featureId = await ownedId(c, ctx.project, body, 'feature_id', 'mvp_features', 'feature'); if (featureId instanceof Response) return featureId;
  const waitsOn = await ownedId(c, ctx.project, body, 'waits_on_id', 'roadmap_okrs', 'item'); if (waitsOn instanceof Response) return waitsOn;
  const owner = await ownerChecked(c, ctx.project, body.owner_user_id); if (owner instanceof Response) return owner;
  const results = await c.env.DB.batch(roadmapCreateStatements(c.env, {
    projectId: ctx.project.id, userId: ctx.user.id, title, column: column as 'now' | 'next' | 'later', sortOrder: await columnEnd(c.env, ctx.project.id, column),
    owner, due, kpi: kpi ?? null, theme, featureId: featureId ?? null, waitsOn: waitsOn ?? null,
  }));
  return c.json({ id: createdId(results) }, 201);
}

app.patch('/roadmap/:id', async c => {
  const ctx = await writeContext(c); if (ctx instanceof Response) return ctx;
  return patchRoadmap(c, ctx);
});
async function patchRoadmap(c: WriteCall, ctx: WriteCtx): Promise<Response> {
  const id = positiveId(c.req.param('id'));
  const existing = id && await c.env.DB.prepare(
    'SELECT objective, kanban_status, owner_user_id, target_date, kpi_key, feedback_theme, feature_id, quarter FROM roadmap_okrs WHERE id = ? AND project_id = ?',
  ).bind(id, ctx.project.id).first<any>();
  if (!existing) return c.json({ detail: 'Roadmap item not found' }, 404);
  const body = await jsonBody(c); if (!body) return c.json({ detail: 'Body required' }, 400);
  const has = (key: string) => Object.hasOwn(body, key);
  if (has('key_results')) return patchKeyResults(c, ctx, id!, body);
  const title = has('title') ? text(body.title) : existing.objective;
  const column = has('column') ? body.column : undefined;
  const ownerId = has('owner_user_id') ? (body.owner_user_id == null ? null : positiveId(body.owner_user_id)) : existing.owner_user_id;
  const due = has('target_date') ? dateValue(body.target_date) : existing.target_date;
  const theme = has('feedback_theme') ? text(body.feedback_theme) : existing.feedback_theme;
  // D8776 (#8776): the quarter is set here, on the item, so Quarters, dependencies and scenarios can place it.
  const quarter = has('quarter') ? quarterValue(body.quarter) : existing.quarter;
  if (quarter === false) return c.json({ detail: 'Write the quarter as Q1 2027' }, 400);
  if (!title || due === false || theme === false || (body.owner_user_id != null && !ownerId)
    || (column !== undefined && !(ROADMAP_COLUMNS as readonly unknown[]).includes(column))) return c.json({ detail: 'Invalid roadmap field' }, 400);
  const kpi = await kpiChecked(c, ctx.project, body); if (kpi instanceof Response) return kpi;
  const featureId = await ownedId(c, ctx.project, body, 'feature_id', 'mvp_features', 'feature'); if (featureId instanceof Response) return featureId;
  // D8775: the item's owner is on the project's team or in its company, as Add item's is.
  if (has('owner_user_id') && ownerId && Number(ownerId) !== Number(existing.owner_user_id)) {
    const owner = await ownerChecked(c, ctx.project, ownerId); if (owner instanceof Response) return owner;
  }
  // A body that only moves the item is the move, which logs itself.
  if (column === undefined || ['title', 'owner_user_id', 'target_date', 'kpi_key', 'feedback_theme', 'feature_id', 'quarter'].some(has)) {
    const newTheme = theme && theme !== existing.feedback_theme ? theme : null;
    await c.env.DB.batch([
      c.env.DB.prepare('UPDATE roadmap_okrs SET objective = ?, owner_user_id = ?, target_date = ?, kpi_key = ?, feedback_theme = ?, feature_id = ?, quarter = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND project_id = ?')
        .bind(title, ownerId, due, kpi === undefined ? existing.kpi_key : kpi, theme, featureId === undefined ? existing.feature_id : featureId, quarter, id, ctx.project.id),
      ...(newTheme ? [feedbackLink(c.env, ctx.project.id, id!, title, newTheme)] : []),
      logged(c.env, ctx.project.id, ctx.user.id, 'product-roadmap', id!, 'build_roadmap_details_changed',
        ['title', 'feedback_theme', 'feature_id'].some(has) ? 'Item details changed'
          : ['owner_user_id', 'target_date', 'kpi_key'].some(has) || !has('quarter') ? 'Owner, date or KPI changed' : 'Quarter changed'),
    ]);
  }
  // The column goes through the roadmap's own move, so `okr_column_moves` still feeds "shipped this month".
  if (typeof column === 'string' && column !== existing.kanban_status) {
    await moveRoadmapItem(c.env, { existing: { id: id!, project_id: ctx.project.id, kanban_status: existing.kanban_status, objective: title },
      userId: ctx.user.id, kanbanStatus: column, sortOrder: await columnEnd(c.env, ctx.project.id, column) });
  }
  return c.json({ ok: true, id });
}
/**
 * D8776 part 6 (#8776, BLR09): an item's key results, `{ key_results: [{ position, text, target, unit }],
 * key_results_token }` as `GET /api/founder/roadmap/:projectId` gave them. It is a write of its own: the body
 * carries nothing else, so a 409 never leaves half of it stored. `services/roadmapKeyResults.ts` holds the rules.
 */
async function patchKeyResults(c: WriteCall, ctx: WriteCtx, id: number, body: Record<string, unknown>): Promise<Response> {
  const refuse = (status: number, code: string, message: string, extra: Record<string, unknown> = {}) => c.json(refusalBody({ code, message, extra }), status);
  if (Object.keys(body).some(key => key !== 'key_results' && key !== 'key_results_token')) return refuse(400, 'key_results_alone', 'Save key results on their own, without other fields.');
  if (typeof body.key_results_token !== 'string' || !body.key_results_token) return refuse(400, 'key_results_token_required', 'Reload the key results before you save them.');
  const row = await c.env.DB.prepare('SELECT key_results_json FROM roadmap_okrs WHERE id = ? AND project_id = ?').bind(id, ctx.project.id).first<{ key_results_json: string | null }>();
  if (!row) return refuse(404, 'roadmap_item_not_found', 'Roadmap item not found');
  const source = await keyResultsSource(c.env, id);
  if (source) return refuse(409, 'key_results_fed', FED_REFUSAL[source], { source });
  const before = row.key_results_json ?? null;
  if (body.key_results_token !== await keyResultsToken(before)) return refuse(409, 'key_results_changed', KEY_RESULTS_CHANGED);
  const stored = storedKeyResults(before);
  if (!stored) return refuse(409, 'key_results_unreadable', 'The stored key results could not be read, so nothing was saved over them.');
  const out = mergeKeyResults(stored, body.key_results);
  if ('refusal' in out) {
    const { code, message, ...where } = out.refusal;
    return refuse(400, code, message, where);
  }
  const after = JSON.stringify(out.merged);
  // Nothing changed: nothing is written, and the activity log records no change.
  if (after === JSON.stringify(stored)) return c.json({ ok: true, id, ...await keyResultsView(before, null) });
  if (!await writeKeyResults(c.env, { projectId: ctx.project.id, itemId: id, before, after })) return refuse(409, 'key_results_changed', KEY_RESULTS_CHANGED);
  // Logged after the write, not in a batch with it: a batch would log a change the conditional UPDATE refused.
  await logged(c.env, ctx.project.id, ctx.user.id, 'product-roadmap', id, 'build_roadmap_details_changed', 'Key results changed').run();
  return c.json({ ok: true, id, ...await keyResultsView(after, null) });
}

// D690 (#1695 decision 6): a founder is a holder the cap-table code writes.
// `addHolder()` and `updateHolder()` run their own batch, keep the cap
// table's plan gate (a 402 Response) and log nothing, so the route logs its
// `build.founding-team` row right after they return.
const VESTING_PRESETS: Record<string, { total_months: number; cliff_months: number }> = {
  '4y_1y_cliff': { total_months: 48, cliff_months: 12 }, '4y_no_cliff': { total_months: 48, cliff_months: 0 },
};
const AGREEMENT_NEXT = { label: 'Draft the co-founder agreement', href: '/raise/legal-engine/founders' };
function holderFailed(c: any, e: unknown) {
  if (e instanceof HolderError) return c.json({ detail: e.sentence }, e.status as any);
  if (e instanceof Response) return e; // the plan gate's 402, with its upgrade body
  throw e;
}
/** The vesting a founder body asks for: undefined when it names none, false when it is invalid. */
function vestingOf(body: Record<string, unknown>): { start_date: string; total_months: number; cliff_months: number } | null | undefined | false {
  if (!Object.hasOwn(body, 'vesting')) return undefined;
  if (body.vesting == null) return null;
  const start = typeof body.vesting_start === 'string' && dateOnly(body.vesting_start) ? body.vesting_start : null;
  const preset = typeof body.vesting === 'string' && Object.hasOwn(VESTING_PRESETS, body.vesting) ? VESTING_PRESETS[body.vesting] : null;
  const custom = body.vesting === 'custom' ? { total_months: Number(body.total_months), cliff_months: Number(body.cliff_months) } : null;
  const months = preset ?? custom;
  if (!start || !months || !Number.isInteger(months.total_months) || months.total_months < 1
    || !Number.isInteger(months.cliff_months) || months.cliff_months < 0 || months.cliff_months > months.total_months) return false;
  return { start_date: start, ...months };
}
/** 100 less every other holder's recorded percentage and the base scenario's pool. */
export async function unallocated(env: Env, p: Project, exceptHolder: number | null): Promise<number> {
  const held = await env.DB.prepare('SELECT COALESCE(SUM(ownership_pct), 0) AS n FROM cap_table_holders WHERE project_id = ? AND id IS NOT ?')
    .bind(p.id, exceptHolder).first<{ n: number }>();
  return Math.round((100 - Number(held?.n ?? 0) - ((await optionPool(env, p)).pct ?? 0)) * 100) / 100;
}
async function equityChecked(c: any, p: Project, pct: unknown, exceptHolder: number | null): Promise<number | null | undefined | Response> {
  if (pct === undefined) return undefined;
  if (pct === null) return null;
  const n = Number(pct);
  if (typeof pct !== 'number' || !Number.isFinite(n) || n <= 0 || n >= 100) return c.json({ detail: 'Equity must be between 0 and 100' }, 400);
  const left = await unallocated(c.env, p, exceptHolder);
  if (n > left) return c.json({ detail: `That takes the cap table over 100%. The unallocated share is ${left}%.` }, 400);
  return n;
}

app.post('/founders', async c => {
  const ctx = await writeContext(c); if (ctx instanceof Response) return ctx;
  const body = await jsonBody(c); if (!body) return c.json({ detail: 'Body required' }, 400);
  const role = text(body.role, 100), email = text(body.email, 320);
  if (role === false || email === false) return c.json({ detail: 'Invalid founder field' }, 400);
  const vesting = vestingOf(body);
  if (vesting === false) return c.json({ detail: 'Vesting needs a start date and a preset or its months' }, 400);
  const pct = await equityChecked(c, ctx.project, body.equity_pct, null);
  if (pct instanceof Response) return pct;
  let out: { id: string };
  try {
    out = await addHolder(c.env, { projectId: ctx.project.id, actor: ctx.user as any, name: String(body.name ?? ''), email, group: 'founders', instrument: 'common',
      ownership_pct: pct ?? null, founder_role: role, vesting: vesting ?? null });
  } catch (e) { return holderFailed(c, e); }
  await logCycleWriteStatement(c.env, { projectId: ctx.project.id, userId: ctx.user.id, cycle: 'build', module: 'founding-team', entityId: out.id,
    action: 'build_founder_created', summary: role ? `Founder added as ${role}` : 'Founder added' }).run();
  return c.json({ id: out.id, next: AGREEMENT_NEXT }, 201);
});

app.patch('/founders/:id', async c => {
  const ctx = await writeContext(c); if (ctx instanceof Response) return ctx;
  return patchFounder(c, ctx);
});
async function patchFounder(c: WriteCall, ctx: WriteCtx): Promise<Response> {
  const id = positiveId(String(c.req.param('id')).replace(/^h-/, ''));
  if (!id || !(await c.env.DB.prepare('SELECT 1 FROM cap_table_holders WHERE id = ? AND project_id = ?').bind(id, ctx.project.id).first())) return c.json({ detail: 'Holder not found' }, 404);
  const body = await jsonBody(c);
  if (!body) return c.json({ detail: 'Body required' }, 400);
  const role = Object.hasOwn(body, 'role') ? text(body.role, 100) : undefined;
  if (role === false) return c.json({ detail: 'Invalid role' }, 400);
  const holderFields = ['name', 'email', 'equity_pct', 'vesting'].filter(k => Object.hasOwn(body, k));
  if (role === undefined && !holderFields.length) return c.json({ detail: 'Nothing to change' }, 400);
  // The cap table's own fields go through `updateHolder()` and its gate; a role alone keeps today's.
  if (holderFields.length) {
    const vesting = vestingOf(body);
    if (vesting === false) return c.json({ detail: 'Vesting needs a start date and a preset or its months' }, 400);
    const email = Object.hasOwn(body, 'email') ? text(body.email, 320) : undefined;
    if (email === false) return c.json({ detail: 'Invalid founder field' }, 400);
    const pct = await equityChecked(c, ctx.project, body.equity_pct, id);
    if (pct instanceof Response) return pct;
    try {
      await updateHolder(c.env, { projectId: ctx.project.id, actor: ctx.user as any, id: `h-${id}`,
        ...(Object.hasOwn(body, 'name') ? { name: String(body.name ?? '') } : {}), ...(email !== undefined ? { email } : {}),
        ...(pct !== undefined ? { ownership_pct: pct } : {}), ...(vesting !== undefined ? { vesting } : {}) });
    } catch (e) { return holderFailed(c, e); }
  }
  const log = logged(c.env, ctx.project.id, ctx.user.id, 'founding-team', `h-${id}`, 'build_founder_role_changed',
    role === undefined ? 'Split or vesting changed' : role ? `Role set to ${role}` : 'Role cleared');
  await c.env.DB.batch(role === undefined ? [log] : [
    c.env.DB.prepare('UPDATE cap_table_holders SET founder_role = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND project_id = ?').bind(role, id, ctx.project.id),
    log,
  ]);
  return c.json({ ok: true, id: `h-${id}` });
}

// D690 (#1695 decision 8). A filing keeps `formation_steps.state`: Filed is
// `done`, Upcoming and Due soon are `todo` (Due soon needs a date), and the
// stored `todo`, `doing` and `done` still pass. Add filing has no title
// field, so the title is the kind's label, and an 83(b) for a founder is
// "83(b) election · <name>". The Filing cell stays the stored title.
const FILING_KINDS: Record<string, string> = {
  formation: 'Formation', ein: 'EIN', '83b': '83(b) election', annual_report: 'Annual report', franchise_tax: 'Franchise tax', other: 'Other',
};
const FILING_STATE_IN: Record<string, string> = { upcoming: 'todo', due_soon: 'todo', filed: 'done', todo: 'todo', doing: 'doing', done: 'done' };
const FILING_IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{8,128}$/;
type FilingFields = { kind?: string | null; jurisdiction?: string | null; holderId?: number | null; holderName?: string | null; state?: string };
/** The new filing fields a body carries, each undefined when absent. */
async function filingFields(c: WriteCall, p: Project, body: Record<string, unknown>, due: string | null): Promise<FilingFields | Response> {
  const out: FilingFields = {};
  if (Object.hasOwn(body, 'kind')) {
    if (body.kind != null && (typeof body.kind !== 'string' || !Object.hasOwn(FILING_KINDS, body.kind))) return c.json({ detail: 'Kind is Formation, EIN, 83(b) election, Annual report, Franchise tax or Other' }, 400);
    out.kind = (body.kind as string | null) ?? null;
  }
  if (Object.hasOwn(body, 'jurisdiction')) {
    const j = text(body.jurisdiction, 100);
    if (j === false) return c.json({ detail: 'Invalid jurisdiction' }, 400);
    out.jurisdiction = j;
  }
  if (Object.hasOwn(body, 'for_holder_id')) {
    if (body.for_holder_id == null) out.holderId = null;
    else {
      const holderId = positiveId(String(body.for_holder_id).replace(/^h-/, ''));
      const holder = holderId
        ? await c.env.DB.prepare('SELECT name FROM cap_table_holders WHERE id = ? AND project_id = ?').bind(holderId, p.id).first<{ name: string }>() : null;
      if (!holder) return c.json({ detail: 'Holder belongs to another project or does not exist' }, 404);
      out.holderId = holderId; out.holderName = holder.name;
    }
  }
  if (Object.hasOwn(body, 'state')) {
    const state = typeof body.state === 'string' && Object.hasOwn(FILING_STATE_IN, body.state) ? FILING_STATE_IN[body.state] : null;
    if (!state) return c.json({ detail: 'State is Upcoming, Filed or Due soon' }, 400);
    if (body.state === 'due_soon' && !due) return c.json({ detail: 'Due soon needs a due date' }, 400);
    out.state = state;
  }
  return out;
}

app.post('/formation-steps', async c => {
  const ctx = await writeContext(c); if (ctx instanceof Response) return ctx;
  return postFormationStep(c, ctx);
});
async function postFormationStep(c: WriteCall, ctx: WriteCtx): Promise<Response> {
  const idempotencyKey = c.req.header?.('Idempotency-Key')?.trim() || null;
  if (idempotencyKey && !FILING_IDEMPOTENCY_KEY.test(idempotencyKey)) {
    return c.json({ error: 'idempotency_key_invalid', message: 'Send an idempotency key of 8 to 128 letters, digits, - or _.' }, 400);
  }
  if (idempotencyKey) {
    const existing = await c.env.DB.prepare(
      'SELECT id FROM formation_steps WHERE project_id = ? AND created_by = ? AND idempotency_key = ?',
    ).bind(ctx.project.id, ctx.user.id, idempotencyKey).first<{ id: number }>();
    if (existing) return c.json({ id: Number(existing.id), replayed: true });
  }
  const body = await jsonBody(c);
  if (!body) return c.json({ detail: 'Body required' }, 400);
  const due = dateValue(body.due_date);
  if (due === false) return c.json({ detail: 'Valid title and due date required' }, 400);
  const fields = await filingFields(c, ctx.project, body, due); if (fields instanceof Response) return fields;
  const kindLabel = fields.kind ? FILING_KINDS[fields.kind] : null;
  const named = Object.hasOwn(body, 'title') && body.title != null && body.title !== '' ? text(body.title) : null;
  const title = named ?? (fields.kind === '83b' && fields.holderName ? `${kindLabel} · ${fields.holderName}` : kindLabel);
  if (!title || named === false) return c.json({ detail: 'Valid title and due date required' }, 400);
  if (!idempotencyKey) {
    const [result] = await c.env.DB.batch([
      c.env.DB.prepare('INSERT INTO formation_steps (project_id, title, due_date, state, kind, jurisdiction, for_holder_id, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(ctx.project.id, title, due, fields.state ?? 'todo', fields.kind ?? null, fields.jurisdiction ?? null, fields.holderId ?? null, ctx.user.id),
      // An 83(b) row reads "83(b) election", never the founder's name (decision 15).
      loggedInserted(c.env, ctx.project.id, ctx.user.id, 'company-creation', 'formation_steps', 'step-', 'build_formation_step_created', kindLabel ? `Filing added: ${kindLabel}` : 'Filing added'),
    ]);
    return c.json({ id: Number(result.meta.last_row_id) }, 201);
  }
  const summary = kindLabel ? `Filing added: ${kindLabel}` : 'Filing added';
  const [insert] = await c.env.DB.batch([
    c.env.DB.prepare(`INSERT INTO formation_steps (project_id, title, due_date, state, kind, jurisdiction, for_holder_id, created_by, idempotency_key)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(project_id, created_by, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`)
      .bind(ctx.project.id, title, due, fields.state ?? 'todo', fields.kind ?? null, fields.jurisdiction ?? null, fields.holderId ?? null, ctx.user.id, idempotencyKey),
    c.env.DB.prepare(`INSERT INTO activity_logs (project_id, user_id, entity_type, entity_id, action, details, actor)
      SELECT ?, ?, 'build.company-creation', 'step-' || CAST(f.id AS TEXT), 'build_formation_step_created', ?, ?
      FROM formation_steps f WHERE f.project_id = ? AND f.created_by = ? AND f.idempotency_key = ?
      AND NOT EXISTS (SELECT 1 FROM activity_logs a WHERE a.project_id = f.project_id
        AND a.entity_type = 'build.company-creation' AND a.entity_id = 'step-' || CAST(f.id AS TEXT)
        AND a.action = 'build_formation_step_created')`)
      .bind(ctx.project.id, ctx.user.id, summary, `user:${ctx.user.id}`, ctx.project.id, ctx.user.id, idempotencyKey),
  ]);
  const row = await c.env.DB.prepare(
    'SELECT id FROM formation_steps WHERE project_id = ? AND created_by = ? AND idempotency_key = ?',
  ).bind(ctx.project.id, ctx.user.id, idempotencyKey).first<{ id: number }>();
  if (!row) throw new Error('Formation step idempotency row missing after create');
  const created = Number(insert.meta.changes ?? 0) === 1;
  return c.json({ id: Number(row.id), ...(created ? {} : { replayed: true }) }, created ? 201 : 200);
}

// #6041: remove a roadmap item added by mistake. The PATCH's gate (`writeContext`) and its ownership check (the
// item must be this venture's); the delete itself, with the item's dependency edges, is progress.ts' one.
app.delete('/roadmap/:id', async c => {
  const ctx = await writeContext(c); if (ctx instanceof Response) return ctx;
  return deleteRoadmap(c, ctx);
});
async function deleteRoadmap(c: WriteCall, ctx: WriteCtx): Promise<Response> {
  const id = positiveId(c.req.param('id'));
  const existing = id && await c.env.DB.prepare('SELECT objective FROM roadmap_okrs WHERE id = ? AND project_id = ?')
    .bind(id, ctx.project.id).first<{ objective: string }>();
  if (!existing) return c.json({ detail: 'Roadmap item not found' }, 404);
  await deleteRoadmapItem(c.env, { projectId: ctx.project.id, id: id!, objective: existing.objective, userId: ctx.user.id });
  return c.json({ ok: true, deleted: id });
}

// #6041 (owner's answer A): remove a founder added by mistake, through the cap table's own code
// (`removeFounderHolder`): only one with nothing attached; otherwise a 409 naming what is attached.
app.delete('/founders/:id', async c => {
  const ctx = await writeContext(c); if (ctx instanceof Response) return ctx;
  return deleteFounder(c, ctx);
});
async function deleteFounder(c: WriteCall, ctx: WriteCtx): Promise<Response> {
  const id = positiveId(String(c.req.param('id')).replace(/^h-/, ''));
  const existing = id && await c.env.DB.prepare("SELECT name FROM cap_table_holders WHERE id = ? AND project_id = ? AND (kind = 'founder' OR founder_role IS NOT NULL)")
    .bind(id, ctx.project.id).first<{ name: string }>();
  if (!existing) return c.json({ detail: 'Holder not found' }, 404);
  try { await removeFounderHolder(c.env, { projectId: ctx.project.id, actor: ctx.user as any, id: `h-${id}` }); }
  catch (e) { return holderFailed(c, e); }
  await logged(c.env, ctx.project.id, ctx.user.id, 'founding-team', `h-${id}`, 'build_founder_deleted', `Founder removed: ${existing.name}`).run();
  return c.json({ ok: true, deleted: `h-${id}` });
}

// #6041: remove a filing the venture added by mistake. Only the venture's own steps (formation_steps): a Lab
// order's step and an entity obligation are never in that table, so they cannot be named here. The step's
// checklist rows go in the same batch; its proof file is removed from storage after the row is gone, best effort,
// as a replaced proof is (records/build.ts).
app.delete('/formation-steps/:id', async c => {
  const ctx = await writeContext(c); if (ctx instanceof Response) return ctx;
  return deleteFormationStep(c, ctx);
});
async function deleteFormationStep(c: WriteCall, ctx: WriteCtx): Promise<Response> {
  const id = positiveId(c.req.param('id'));
  const existing = id && await c.env.DB.prepare('SELECT title, proof_file_key FROM formation_steps WHERE id = ? AND project_id = ?')
    .bind(id, ctx.project.id).first<{ title: string; proof_file_key: string | null }>();
  if (!existing) return c.json({ detail: 'Formation step not found' }, 404);
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM formation_step_checks WHERE step_id = ?').bind(id),
    c.env.DB.prepare('DELETE FROM formation_steps WHERE id = ? AND project_id = ?').bind(id, ctx.project.id),
    logged(c.env, ctx.project.id, ctx.user.id, 'company-creation', `step-${id}`, 'build_formation_step_deleted', `Filing deleted: ${existing.title}`),
  ]);
  if (existing.proof_file_key && c.env.FILES) {
    // D6651: the venture removing its own filing goes through the one record-erasure path.
    try { await eraseRecordObjects(c.env.FILES, existing.proof_file_key, 'owner_removed', { db: c.env.DB }); }
    catch (e) { console.warn('[cycle_build] deleted filing proof not removed:', (e as Error)?.message); }
  }
  return c.json({ ok: true, deleted: id });
}

app.patch('/formation-steps/:id', async c => {
  const ctx = await writeContext(c); if (ctx instanceof Response) return ctx;
  return patchFormationStep(c, ctx);
});
async function patchFormationStep(c: WriteCall, ctx: WriteCtx): Promise<Response> {
  const id = positiveId(c.req.param('id'));
  const existing = id && await c.env.DB.prepare(
    'SELECT title, due_date, state, proof_file_key, kind, jurisdiction, for_holder_id FROM formation_steps WHERE id = ? AND project_id = ?',
  ).bind(id, ctx.project.id).first<any>();
  if (!existing) return c.json({ detail: 'Formation step not found' }, 404);
  const body = await jsonBody(c); if (!body) return c.json({ detail: 'Body required' }, 400);
  const title = Object.hasOwn(body, 'title') ? text(body.title) : existing.title;
  const due = Object.hasOwn(body, 'due_date') ? dateValue(body.due_date) : existing.due_date;
  const proof = Object.hasOwn(body, 'proof_file_key') ? text(body.proof_file_key, 500) : existing.proof_file_key;
  if (!title || due === false || proof === false) return c.json({ detail: 'Invalid formation field' }, 400);
  const fields = await filingFields(c, ctx.project, body, due); if (fields instanceof Response) return fields;
  const state = fields.state ?? existing.state;
  await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE formation_steps SET title = ?, due_date = ?, state = ?, size_bytes = CASE WHEN proof_file_key IS ? THEN size_bytes END, size_missing_at = CASE WHEN proof_file_key IS ? THEN size_missing_at END, size_unmeasurable_at = CASE WHEN proof_file_key IS ? THEN size_unmeasurable_at END, proof_file_key = ?, kind = ?, jurisdiction = ?, for_holder_id = ?,
        updated_at = CURRENT_TIMESTAMP WHERE id = ? AND project_id = ?`)
      .bind(title, due, state, proof, proof, proof, proof, fields.kind === undefined ? existing.kind : fields.kind, fields.jurisdiction === undefined ? existing.jurisdiction : fields.jurisdiction,
        fields.holderId === undefined ? existing.for_holder_id : fields.holderId, id, ctx.project.id),
    logged(c.env, ctx.project.id, ctx.user.id, 'company-creation', `step-${id}`, 'build_formation_step_changed', `Filing changed, ${STEP_STATE[String(state)]}`),
  ]);
  return c.json({ ok: true, id });
}

app.patch('/obligations/:id/proof', async c => {
  const ctx = await writeContext(c); if (ctx instanceof Response) return ctx;
  const id = positiveId(c.req.param('id'));
  if (!id || !ctx.project.entity_id) return c.json({ detail: 'Obligation not found' }, 404);
  const obligation = await c.env.DB.prepare('SELECT 1 FROM entity_obligations WHERE id = ? AND entity_id = ?')
    .bind(id, ctx.project.entity_id).first();
  if (!obligation) return c.json({ detail: 'Obligation not found' }, 404);
  const body = await jsonBody(c);
  if (!body || !Object.hasOwn(body, 'proof_file_key')) return c.json({ detail: 'proof_file_key required' }, 400);
  const key = text(body.proof_file_key, 500);
  if (key === false) return c.json({ detail: 'Invalid proof key' }, 400);
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE entity_obligations SET size_bytes = CASE WHEN proof_file_key IS ? THEN size_bytes END, size_missing_at = CASE WHEN proof_file_key IS ? THEN size_missing_at END, size_unmeasurable_at = CASE WHEN proof_file_key IS ? THEN size_unmeasurable_at END, proof_file_key = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND entity_id = ?')
      .bind(key, key, key, key, id, ctx.project.entity_id),
    logged(c.env, ctx.project.id, ctx.user.id, 'company-creation', `obligation-${id}`, 'build_obligation_proof_changed', key ? 'Proof key recorded' : 'Proof key cleared'),
  ]);
  return c.json({ ok: true, id });
});


/**
 * Per kind, the caller's own enabled connections a kind can name, whether it
 * already names one, and its Used by (D686 §5.4). `GET /systems/choices`
 * answers it, and Operating systems' form-options read the same function
 * (D690, #1695). Kinds and booleans only: no other member's connector names.
 */
export async function systemChoices(env: Env, project: Project, user: Viewer) {
  const own = rows(await env.DB.prepare(
    `SELECT i.uid, i.provider_key FROM integrations i
       JOIN integration_companies ic ON ic.integration_id = i.id AND ic.company_id = ? AND ic.enabled = 1
       JOIN user_company_links ucl ON ucl.company_id = ic.company_id AND ucl.user_id = i.user_id
      WHERE i.user_id = ? ORDER BY i.id`,
  ).bind(project.company_id, user.id).all<{ uid: string; provider_key: string }>());
  const workspace: string[] = [];
  for (const provider of ['google_calendar', 'microsoft_365']) if (await workspaceConnected(env, user.id, provider)) workspace.push(provider);
  // Which kinds already name a connector, and their Used by, so Connect a
  // tool's "Use as your <kind>" offers only an unmapped kind and keeps what
  // the row says (D686 §5.4). Kinds and booleans only: no connector names.
  const current = new Map(rows(await env.DB.prepare(
    'SELECT kind, integration_id, provider_key, used_by FROM project_core_systems WHERE project_id = ?',
  ).bind(project.id).all<{ kind: string; integration_id: number | null; provider_key: string | null; used_by: string | null }>()).map(r => [r.kind, r]));
  return SYSTEM_KINDS.map(kind => ({
    kind, label: SYSTEM_LABEL[kind],
    mapped: current.get(kind)?.integration_id != null || current.get(kind)?.provider_key != null,
    used_by: current.get(kind)?.used_by ?? null,
    choices: kind === 'workspace' ? workspace.map(provider_key => ({ uid: null, provider_key, display_name: getDescriptor(provider_key)?.display_name ?? provider_key, category: 'Calendar and workspace' }))
      : own.filter(i => fitsKind(kind, i.provider_key)).map(i => ({ ...i, display_name: getDescriptor(i.provider_key)?.display_name ?? i.provider_key, category: CONNECTOR_METADATA[i.provider_key]?.category })),
  }));
}

app.get('/systems/choices', async c => {
  const project = await context(c); if (project instanceof Response) return project;
  const user = await requireAuth(c);
  if (!project.company_id) return c.json({ detail: 'Project has no company' }, 409);
  const member = await c.env.DB.prepare('SELECT 1 FROM user_company_links WHERE user_id = ? AND company_id = ?').bind(user.id, project.company_id).first();
  if (!member) return c.json({ error: 'not_in_company', detail: 'You are not in this project’s company.' }, 403);
  return c.json({ kinds: await systemChoices(c.env, project, user) });
});

const SYNC_CHOICES = ['live', 'hourly', 'daily', 'manual'] as const;
/** A connection's sync, merged into its own `config_json` as `PATCH /api/connectors/:uid/config` merges it. */
function syncWrite(env: Env, integrationId: number, ownerId: number, sync: string) {
  return env.DB.prepare(
    `UPDATE integrations SET config_json = json_set(CASE WHEN json_valid(config_json) THEN config_json ELSE '{}' END, '$.sync_frequency', ?),
            updated_at = CURRENT_TIMESTAMP WHERE id = ? AND user_id = ?`,
  ).bind(sync, integrationId, ownerId);
}

/**
 * D690 (#1695 decisions 10 and 5). A connector key maps that connector; sent
 * as null it unmaps (a Workspace row is deleted); absent, the mapping stays.
 * `used_by`, `feeds` and `sync` change only when the body carries them. A
 * sync goes to the mapped connection's own setting, and only its owner may
 * set it; with no connection it waits in `sync_request` for one, and a
 * mapping the caller makes takes the caller's own waiting choice.
 */
app.put('/systems/:kind', async c => {
  const ctx = await writeContext(c); if (ctx instanceof Response) return ctx;
  return putSystem(c, ctx);
});
async function putSystem(c: WriteCall, ctx: WriteCtx): Promise<Response> {
  const rawKind = c.req.param('kind') ?? '';
  if (!(SYSTEM_KINDS as readonly string[]).includes(rawKind)) return c.json({ error: 'invalid_kind', detail: 'Unknown system kind' }, 400);
  const kind = rawKind as SystemKind;
  if (!ctx.project.company_id) return c.json({ detail: 'Project has no company' }, 409);
  const member = await c.env.DB.prepare('SELECT 1 FROM user_company_links WHERE user_id = ? AND company_id = ?')
    .bind(ctx.user.id, ctx.project.company_id).first();
  if (!member) return c.json({ error: 'not_in_company', detail: 'You are not in this project’s company.' }, 403);
  const body = await jsonBody(c), usedBy = text(body?.used_by, 200);
  if (!body || usedBy === false) return c.json({ detail: 'Invalid mapping' }, 400);
  const has = (key: string) => Object.hasOwn(body, key);
  let feeds: string[] | null | undefined;
  if (has('feeds')) {
    if (body.feeds != null && (!Array.isArray(body.feeds) || body.feeds.some(f => typeof f !== 'string' || !Object.hasOwn(FEEDS_LABEL, f)))) return c.json({ detail: 'Feeds are use_of_funds, kpis or team' }, 400);
    feeds = body.feeds == null ? null : [...new Set(body.feeds as string[])];
  }
  const sync = has('sync') ? body.sync : undefined;
  if (sync !== undefined && (typeof sync !== 'string' || !(SYNC_CHOICES as readonly string[]).includes(sync))) return c.json({ detail: 'Sync is live, hourly, daily or manual' }, 400);
  const stored = await c.env.DB.prepare(
    `SELECT s.integration_id, s.provider_key, s.used_by, s.feeds_json, s.sync_request, s.sync_request_by, i.user_id AS owner_id, i.provider_key AS integration_provider
       FROM project_core_systems s LEFT JOIN integrations i ON i.id = s.integration_id
      WHERE s.project_id = ? AND s.kind = ?`,
  ).bind(ctx.project.id, kind).first<any>();
  const keepUsedBy = has('used_by') ? usedBy : stored?.used_by ?? null;
  const keepFeeds = feeds === undefined ? stored?.feeds_json ?? null : feeds == null ? null : JSON.stringify(feeds);
  let integrationId: number | null = null, providerKey: string | null = null;
  const keyed = kind === 'workspace' ? has('provider_key') : has('integration_uid') || has('integration_id');
  let mappedNow: { id: number; provider_key: string } | null = null;
  if (kind === 'workspace') {
    if (body.integration_uid != null || body.integration_id != null) return c.json({ error: 'kind_mismatch', detail: 'That connector is not a workspace tool.' }, 400);
    if (body.provider_key != null) {
      if (typeof body.provider_key !== 'string' || !fitsKind(kind, body.provider_key)) return c.json({ error: 'kind_mismatch', detail: 'That connector is not a workspace tool.' }, 400);
      providerKey = body.provider_key;
      if (!await workspaceConnected(c.env, ctx.user.id, providerKey)) return c.json({ error: 'workspace_not_connected', detail: 'Connect Google Calendar or Microsoft 365 first.' }, 403);
    }
  } else {
    if (body.provider_key != null) return c.json({ error: 'kind_mismatch', detail: `That connector is not a ${kind} tool.` }, 400);
    if (body.integration_uid != null && body.integration_id != null) return c.json({ detail: 'Choose one connector key' }, 400);
    if (body.integration_uid != null || body.integration_id != null) {
      const uid = body.integration_uid == null ? null : text(body.integration_uid, 200);
      const id = body.integration_id == null ? null : positiveId(body.integration_id);
      if ((body.integration_uid != null && !uid) || (body.integration_id != null && !id)) return c.json({ detail: 'Invalid mapping' }, 400);
      const enabled = await c.env.DB.prepare(
        `SELECT i.id, i.provider_key FROM integrations i JOIN integration_companies ic ON ic.integration_id = i.id
          JOIN user_company_links ucl ON ucl.company_id = ic.company_id AND ucl.user_id = i.user_id
         WHERE ((? IS NOT NULL AND i.uid = ?) OR (? IS NOT NULL AND i.id = ?))
           AND i.user_id = ? AND ic.company_id = ? AND ic.enabled = 1`,
      ).bind(uid, uid, id, id, ctx.user.id, ctx.project.company_id).first<{ id: number; provider_key: string }>();
      if (!enabled) return c.json({ detail: 'Connector not enabled for this company or not owned by you' }, 403);
      if (!fitsKind(kind, enabled.provider_key)) return c.json({ error: 'kind_mismatch', detail: `That connector is not a ${kind} tool.` }, 400);
      integrationId = enabled.id;
      mappedNow = enabled;
    } else if (!keyed) integrationId = stored?.integration_id ?? null; // no connector key: the mapping stays
  }
  const log = logged(c.env, ctx.project.id, ctx.user.id, 'operating-systems', kind, 'build_system_mapping_changed', `${SYSTEM_LABEL[kind]} mapping changed`);
  if (kind === 'workspace') {
    // Workspace has no connection row, so a `sync` for it is ignored.
    if (kind === 'workspace' && providerKey == null && keyed) {
      await c.env.DB.batch([c.env.DB.prepare('DELETE FROM project_core_systems WHERE project_id = ? AND kind = ?').bind(ctx.project.id, kind), log]);
      return c.json({ ok: true, kind });
    }
    if (!keyed) {
      // Its row needs its provider: with none stored there is nothing to keep the Feeds on.
      if (!stored) return c.json({ ok: true, kind, stored: false });
      await c.env.DB.batch([c.env.DB.prepare('UPDATE project_core_systems SET used_by = ?, feeds_json = ?, updated_at = CURRENT_TIMESTAMP WHERE project_id = ? AND kind = ?')
        .bind(keepUsedBy, keepFeeds, ctx.project.id, kind), log]);
      return c.json({ ok: true, kind });
    }
    await c.env.DB.batch([c.env.DB.prepare(
      `INSERT INTO project_core_systems (project_id, kind, integration_id, provider_key, used_by, feeds_json, updated_by)
       VALUES (?, ?, NULL, ?, ?, ?, ?) ON CONFLICT(project_id, kind) DO UPDATE SET
         integration_id = NULL, provider_key = excluded.provider_key, used_by = excluded.used_by, feeds_json = excluded.feeds_json,
         updated_by = excluded.updated_by, updated_at = CURRENT_TIMESTAMP`,
    ).bind(ctx.project.id, kind, providerKey, keepUsedBy, keepFeeds, ctx.user.id), log]);
    return c.json({ ok: true, kind });
  }
  // The sync (decision 5). A body without `sync` is never refused here.
  const writes: ReturnType<Env['DB']['prepare']>[] = [];
  let request: string | null = stored?.sync_request ?? null, requestBy: number | null = stored?.sync_request_by ?? null;
  if (mappedNow) {
    // A choice waiting for a connection reaches it only when its owner made it; it clears either way.
    const waiting = request && requestBy === ctx.user.id ? request : null;
    const chosen = typeof sync === 'string' ? sync : waiting;
    if (chosen) {
      if (!validateConnectorSettings(mappedNow.provider_key, { sync_frequency: chosen }).ok) return c.json({ detail: 'Invalid sync' }, 400);
      writes.push(syncWrite(c.env, mappedNow.id, Number(ctx.user.id), chosen));
    }
    request = null; requestBy = null;
  } else if (typeof sync === 'string') {
    if (integrationId != null) {
      if (Number(stored?.owner_id) !== Number(ctx.user.id)) return c.json({ error: 'not_your_connection', detail: 'Only the connection’s owner changes its sync.' }, 403);
      if (!validateConnectorSettings(String(stored?.integration_provider ?? ''), { sync_frequency: sync }).ok) return c.json({ detail: 'Invalid sync' }, 400);
      writes.push(syncWrite(c.env, integrationId, Number(ctx.user.id), sync));
    } else { request = sync; requestBy = Number(ctx.user.id); }
  }
  const change = c.env.DB.prepare(
    `INSERT INTO project_core_systems (project_id, kind, integration_id, provider_key, used_by, feeds_json, sync_request, sync_request_by, updated_by)
     VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?) ON CONFLICT(project_id, kind) DO UPDATE SET
       integration_id = excluded.integration_id, provider_key = excluded.provider_key, used_by = excluded.used_by,
       feeds_json = excluded.feeds_json, sync_request = excluded.sync_request, sync_request_by = excluded.sync_request_by,
       updated_by = excluded.updated_by, updated_at = CURRENT_TIMESTAMP`,
  ).bind(ctx.project.id, kind, integrationId, keepUsedBy, keepFeeds, request, requestBy, ctx.user.id);
  await c.env.DB.batch([change, ...writes, log]);
  return c.json({ ok: true, kind });
}

// D690 (#1695 decision 13): the writes a record action runs. Declared as plain
// functions so each route and its helpers read as one handler.
export { patchFeature, promoteRecordFeature, postRisk, patchRisk, postRoadmap, patchRoadmap, deleteRoadmap, patchFounder, deleteFounder, postFormationStep, patchFormationStep, deleteFormationStep, putSystem };

// D1082 (#2947): Build in Lovable — the draft, the check, the launch and LV4's
// "Opened in Lovable on" read (services/lovable/launch.ts). The Worker never calls Lovable.
app.post('/lovable/draft', lovableHandler('build', 'draft'));
app.post('/lovable/check', lovableHandler('build', 'check'));
app.post('/lovable/launch', lovableHandler('build', 'launch'));
app.get('/lovable/launches', lovableHandler('build', 'launches'));

export default app;
// Build's module slugs, so services/cycleActivity.ts refuses a module that does not exist (D690).
// That file keeps its own copy of the six (D707: it may not import a route);
// it is this list exactly, or this fails to compile.
const SAME_BUILD_SLUGS: [Slug] extends [ActivityBuildSlug] ? ([ActivityBuildSlug] extends [Slug] ? true : never) : never = true;
void SAME_BUILD_SLUGS;
