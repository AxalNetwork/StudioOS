/**
 * D692 (#1701) — each cycle's phone root: One Next Thing.
 *
 * Every overview read (`routes/cycle_validate.ts`, `cycle_build.ts`,
 * `cycle_raise.ts`, `cycle_grow.ts`) returns three more parts beside its
 * figures and cards, in one shape, so a phone draws the four roots without a
 * Worker change of its own (D703):
 *
 *   focus  { rule, eyebrow, headline, why, cta: { label, href } | null, then }
 *   meter  { key, label, count, target, target_reason, display }
 *   index  [{ key, title, detail, value, href }]
 *
 * `index[].value` null draws Not recorded; `''` draws nothing at the right;
 * "Unreadable" says its source could not be read; any other string is the
 * value. Each part is null when it cannot be read, and a failed part never
 * fails the read (`part`).
 *
 * COMPUTED, NEVER TEMPLATED. Every number in a sentence is a stored value. A
 * missing value drops its clause, never prints a bracket, and never prints 0
 * for nothing recorded; a counted zero is a real 0.
 *
 * A FOCUS THAT ASKS FOR A WRITE GOES ONLY TO A WRITER. Anyone else gets the
 * card rule, which repeats a `next` their own cards already carry.
 *
 * Build's, Raise's and Grow's parts are here (D692 PR 1a). Validate's are in
 * `services/validateFocus.ts`, on these shapes and helpers (PR 1b).
 */
import type { Env, User } from '../types';
import type { Card, Figure } from './cycleCards';
import type { BuildFigure } from './buildCycleRecords';
import type { BuildSignals } from './buildAttention';
import {
  callsHistory, followUps, loadProspects, parseAllocation, type Ctx as RaiseCtx,
} from './raiseCycle';
import { roundCallsEnabled } from './roundCallPolicy';
import { checklist, type Ctx as GrowCtx } from './growCycle';
import { canAccessProject } from './projectAccess';
import { canWrite, type ProjectRef } from '../routes/_founder_validate_helpers';

// ---------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------

export type FocusRule =
  | 'first_interview' | 'review' | 'next_interview'
  // D4589 (#4589): Validate's shared next-action policy (`validateNextAction.ts`).
  | 'stopped' | 'missing_fit' | 'record_result' | 'next_test' | 'decision_ready' | 'plan_build' | 'unavailable'
  | 'first_feature' | 'connect_tools'
  // D6027 (#6027): Build's canvas order (BD1, BD2).
  | 'set_mvp_date' | 'unblock_must_haves' | 'filing_due' | 'review_plan' | 'reconnect_tool'
  // D8775 part 3 (BLV01): the first feature becomes a must-have.
  | 'make_must_have'
  | 'first_readiness' | 'call_for_capital'
  | 'first_kpi' | 'tell_customers'
  | 'card';

export interface Focus {
  rule: FocusRule;
  eyebrow: string;
  headline: string;
  why: string | null;
  cta: { label: string; href: string } | null;
  then: string | null;
  /** D4589: other actions the policy keeps in reach (Record a session, Record a new decision). */
  secondary?: Array<{ label: string; href: string }>;
  /** D4589: 'unavailable' when a fact the policy needs could not be read; the cta is then null. */
  state?: 'ok' | 'unavailable';
}

export interface Meter {
  key: string;
  label: string;
  count: number | null;
  target: number | null;
  target_reason: string | null;
  /** Recorded breakdown, including amounts outside the firm total. */
  detail?: string | null;
  /** The value text the canvas draws ("14 of 20", "$900k of $1.5M"), so the browser formats nothing. */
  display: string | null;
}

export interface IndexRow {
  key: string;
  title: string;
  detail: string;
  /** null: Not recorded. '': nothing at the right. "Unreadable": its source failed. */
  value: string | null;
  href: string;
}

export type Phone = { focus: Focus | null; meter: Meter | null; index: IndexRow[] | null };

export const UNREADABLE = 'Unreadable';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** One part of the read: its value, or null when it cannot be read. */
export async function part<T>(name: string, f: () => Promise<T>): Promise<T | null> {
  try {
    return await f();
  } catch (e) {
    console.warn('[cycleFocus] overview part unreadable:', name, (e as Error)?.message);
    return null;
  }
}

/** Trimmed, no leading "Then ", a capital first letter, and one closing period. */
export function sentence(text: string): string {
  const s = String(text ?? '').trim().replace(/^then\s+/i, '').replace(/[.\s]+$/, '');
  if (!s) return '';
  return `${s[0].toUpperCase()}${s.slice(1)}.`;
}

export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "12 Oct" from a date or timestamp, in UTC; null when it is not one. */
export const dayMonth = (v: string | null | undefined): string | null => {
  const raw = v == null ? '' : String(v);
  const d = raw ? new Date(raw.replace(' ', 'T') + (raw.length > 10 && !/[zZ]|[+-]\d\d:?\d\d$/.test(raw) ? 'Z' : '')) : null;
  return d && !Number.isNaN(d.valueOf()) ? d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }) : null;
};

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** "$610M", "$900k", "$1.5M": the client's `usdShort` (adapters/validate.js). Null stays null. */
export function usdShort(v: unknown): string | null {
  if (!num(v)) return null;
  const a = Math.abs(v);
  const t = (n: number) => (Math.round(n * 10) / 10).toString();
  if (a >= 1e9) return `$${t(v / 1e9)}B`;
  if (a >= 1e6) return `$${t(v / 1e6)}M`;
  if (a >= 1e3) return `$${t(v / 1e3)}k`;
  return `$${v.toLocaleString('en-US')}`;
}

/** #11264: the same short form in a round's own currency: "$900k", "EUR 900k". */
const moneyShort = (v: number, code: string | undefined): string | null =>
  (!code || code === 'USD' ? usdShort(v) : usdShort(v)?.replace('$', `${code} `) ?? null);

const CYCLE_WORD: Record<string, string> = { validate: 'Validate', build: 'Build', raise: 'Raise', grow: 'Grow' };
const inApp = (href: unknown) => typeof href === 'string' && /^\/(?!\/)/.test(href);

/** The card rule: the first card whose `next` stays in the app, or null. */
export function cardFocus(cycle: string, cards: Card[]): Focus | null {
  const first = (cards || []).find((c) => c?.next?.text && inApp(c.next.href));
  if (!first) return null;
  return {
    rule: 'card', eyebrow: `${CYCLE_WORD[cycle] ?? cycle} · Next`,
    headline: sentence(first.next!.text),
    why: first.caption || first.reason || null,
    cta: { label: first.next!.text, href: first.next!.href },
    then: null,
  };
}

/** A card's own row value: '' when it draws, "Unreadable" when it failed, null otherwise. */
export function cardValue(card: Card | undefined | null): string | null {
  if (!card) return null;
  if (card.state === 'ok' || card.state === 'too_little') return '';
  if (card.state === 'unreadable') return UNREADABLE;
  return null;
}

const figureOf = (figures: Figure[], key: string) => (figures || []).find((f) => f.key === key);
const cardOf = (cards: Card[], slug: string) => (cards || []).find((c) => c.slug === slug);

/** A row read from a figure: its value when ok, "Unreadable" when it failed, Not recorded otherwise. */
function figureValue(f: Figure | undefined, format: (v: any, f: Figure) => string | null): string | null {
  if (!f) return null;
  if (f.state === 'unreadable') return UNREADABLE;
  if (f.state !== 'ok' || f.value == null) return null;
  return format(f.value, f);
}

// ---------------------------------------------------------------------------
// Build
// ---------------------------------------------------------------------------

/** What `routes/cycle_build.ts` reads for each module: its card, rows and facts. */
export type BuildRead = {
  card: Card;
  rows: Array<{ id: string | number; keys?: Record<string, unknown> }>;
  facts?: Record<string, unknown>;
};
export type BuildProject = ProjectRef & { company_id: number | null; mvp_target_date: string | null };

const pairOf = (f: Figure | undefined): [number, number] | null => {
  const v = f && f.state === 'ok' && Array.isArray(f.value) ? (f.value as unknown as number[]).map(Number) : null;
  return v && num(v[0]) && num(v[1]) ? [v[0], v[1]] : null;
};

/**
 * D6027 (#6027): Build's next action, in the canvas's order (BD1, BD2), for a writer:
 *   0. nothing in Build is recorded: Add the first feature (#1652, unchanged);
 *   1. the MVP date is not recorded; 2. a must-have is blocked or overdue;
 *   3. a filing is overdue or due within 30 days; 4. Build Plan proposals wait
 *   for a decision; 5. a core system or tool is failing; 6. Connect a tool,
 *   only when the current step (the first card with a next) is Operating
 *   systems waiting on its first connection.
 * A rule fires only on a recorded fact. When none fires and a source a rule
 * reads could not be read, the focus is Unavailable (no cta), never the card
 * rule's "nothing else to do". Anyone who is not a writer gets the card rule.
 */
function buildFocus(project: BuildProject, writer: boolean, reads: BuildRead[], figures: Figure[], signals: BuildSignals | null): Focus | null {
  const cards = reads.map((r) => r.card);
  const systems = reads[5];
  // #1652's rule (D688 decision 8), moved here unchanged: nothing in Build is recorded.
  if (cards.every((entry, index) => entry.state === 'empty'
    || (index === 5 && project.company_id == null && entry.state === 'not_recorded' && Number(systems?.facts?.reviews ?? 0) === 0))) {
    return { rule: 'first_feature', eyebrow: 'Build · Next', headline: 'Add the first feature.', why: 'Nothing in Build is recorded yet. Each chart fills as you add to its module.', cta: { label: 'Add feature', href: cards[0].next?.href ?? `/build/solution-design?project=${project.id}&add=1` }, then: null };
  }
  if (!writer) return cardFocus('build', cards);
  const eyebrow = 'Build · Next';
  const href = (slug: string) => `/build/${slug}?project=${project.id}`;
  if (!signals) return { rule: 'unavailable', eyebrow, headline: 'The next step could not be worked out.', why: 'Build’s records could not be read. Try again.', cta: null, then: null, state: 'unavailable' };
  const must = pairOf(figureOf(figures, 'must_haves_done'));
  if (signals.mvpDate.state === 'not_recorded') {
    return { rule: 'set_mvp_date', eyebrow, headline: 'Set the MVP target date.',
      why: `No MVP target date is recorded, so Build cannot count the days to it.${must ? ` ${must[0]} of ${must[1]} must-haves done.` : ''}`,
      cta: { label: 'Set target', href: `${href('prototype-mvp')}#mvp-target-date` }, then: null };
  }
  const m = signals.mustHaves.value;
  if (m && (m.blocked > 0 || m.overdue > 0)) {
    const parts = [m.blocked ? `${m.blocked} blocked` : null, m.overdue ? `${m.overdue} overdue` : null].filter(Boolean).join(' and ');
    const date = dayMonth(signals.mvpDate.value);
    return { rule: 'unblock_must_haves', eyebrow,
      headline: m.blocked > 0 ? `Unblock ${plural(m.blocked, 'must-have', 'must-haves')}.` : `Finish ${plural(m.overdue, 'overdue must-have', 'overdue must-haves')}.`,
      why: `${sentence(`${parts} of ${m.total - m.done} open must-haves`)}${date ? ` MVP target ${date}.` : ''}`,
      cta: { label: 'Open must-haves', href: href('prototype-mvp') }, then: null };
  }
  const f = signals.filing.value;
  if (f) {
    return { rule: 'filing_due', eyebrow, headline: sentence(`Complete ${f.title}`), why: f.text ? sentence(f.text) : null,
      cta: { label: 'Open filing', href: href('company-creation') }, then: null };
  }
  const plan = signals.plan;
  if (plan.state === 'ready' && plan.status !== 'paused' && (plan.waiting ?? 0) > 0) {
    return { rule: 'review_plan', eyebrow, headline: sentence(`Decide on ${plural(plan.waiting!, 'Build Plan proposal', 'Build Plan proposals')}`),
      why: `${plan.accepted} accepted · ${plan.waiting} waiting for your decision. Nothing lands until you accept it.`,
      cta: { label: `Review ${plural(plan.waiting!, 'proposal', 'proposals')}`, href: plan.href }, then: null };
  }
  const t = signals.tool.value;
  if (t) {
    return { rule: 'reconnect_tool', eyebrow, headline: sentence(`Reconnect ${t.name}`),
      why: t.failing ? `${t.name} is failing${t.since ? ` since ${t.since}` : ''}. Build stops filling from it until it is reconnected.` : `${t.name} is no longer connected. Build stops filling from it until it is reconnected.`,
      cta: { label: `Reconnect ${t.name}`, href: t.href }, then: null };
  }
  // A rule above could not be read: no fallback may imply nothing is waiting there.
  const failed = [signals.mustHaves, signals.filing, signals.tool].some((e) => e.state === 'unreadable') || plan.state === 'unreadable';
  if (failed) return { rule: 'unavailable', eyebrow, headline: 'The next step could not be worked out.', why: 'Part of Build could not be read, so this does not mean nothing needs doing. Try again.', cta: null, then: null, state: 'unavailable' };
  // D8775 part 3 (BLV01): the first feature is linked to evidence and nobody is building it yet. It
  // waits behind every rule above, which each name something already late, failing or waiting on a decision.
  const trail = signals.trail;
  if (trail?.state === 'ready' && trail.current === 'must_have') {
    const answers = [trail.feature.pain_theme && `It answers ${trail.feature.pain_theme}`, trail.feature.hypothesis && `tests ${trail.feature.hypothesis}`].filter(Boolean).join(' and ');
    return {
      rule: 'make_must_have', eyebrow, headline: `Make ${trail.feature.title} a must-have.`,
      why: `${answers ? `${answers}. ` : ''}It is not on the MVP list yet, so nobody is building it.`,
      cta: { label: 'Open the feature', href: trail.href }, then: null,
    };
  }
  // Without a company a connected tool cannot feed the venture (D688 decision 6), so no connect rule.
  const step = cards.find((c) => c?.next?.text && /^\/(?!\/)/.test(c.next.href));
  if (step?.slug === 'operating-systems' && project.company_id != null && systems?.card.state === 'empty') {
    return {
      rule: 'connect_tools', eyebrow, headline: 'Connect the tools your company already runs on.',
      why: 'Operating systems is the next step, and it starts with a connection. Connected tools fill the roadmap, the MVP burn-up and your KPIs without typing.',
      cta: { label: 'Connect a tool', href: `/build/connect?project_id=${project.id}` }, then: null,
    };
  }
  return cardFocus('build', cards);
}

function buildMeter(figures: Figure[]): Meter | null {
  const must = pairOf(figureOf(figures, 'must_haves_done'));
  return must ? { key: 'must_haves_done', label: 'Must-haves done', count: must[0], target: must[1], target_reason: null, display: `${must[0]} of ${must[1]}` } : null;
}

function buildIndex(project: BuildProject, reads: BuildRead[], figures: Figure[]): IndexRow[] {
  const href = (slug: string) => `/build/${slug}?project=${project.id}`;
  const [solution, , , founding, company, systems] = reads;
  const facts = systems?.facts ?? {};
  const tools = Number(facts.tools_total);
  const toolsRow: IndexRow = systems?.card.state === 'unreadable'
    ? { key: 'tools', title: 'Tools', detail: 'Connected tools', value: UNREADABLE, href: `/build/operating-systems?project=${project.id}#tools` }
    : project.company_id == null || !num(tools) || tools === 0
      ? { key: 'tools', title: 'Tools', detail: 'Connected tools', value: null, href: `/build/operating-systems?project=${project.id}#tools` }
      : { key: 'tools', title: 'Tools', detail: `${Number(facts.tools_connected)} connected · ${Number(facts.tools_failing)} failing`, value: String(tools), href: `/build/operating-systems?project=${project.id}#tools` };
  // #1693's keys, never the cells: a stored pain theme or hypothesis, and an open filing's date.
  // #4603 part 2: the counts come from the read's facts when it gives them (the overview reads no feature rows).
  // #5067: `linked` is the module's own count (a pain theme OR a hypothesis) — this label agrees with it.
  const counted = num(Number(solution?.facts?.features)) && num(Number(solution?.facts?.linked));
  const features = counted ? Number(solution!.facts!.features) : (solution?.rows ?? []).length;
  const linked = counted ? Number(solution!.facts!.linked) : (solution?.rows ?? []).filter((r) => r.keys?.linked === 'yes').length;
  const solutionRow: IndexRow = solution?.card.state === 'unreadable'
    ? { key: 'solution-design', title: 'Solution design', detail: 'Features linked to a pain or hypothesis', value: UNREADABLE, href: href('solution-design') }
    : !features
      ? { key: 'solution-design', title: 'Solution design', detail: 'Features linked to a pain or hypothesis', value: null, href: href('solution-design') }
      : { key: 'solution-design', title: 'Solution design', detail: plural(linked, 'feature linked to a pain or hypothesis', 'features linked to a pain or hypothesis'), value: '', href: href('solution-design') };
  // #4603 part 2b: Company creation's count and next open filing come from its facts when the read gives them (the overview reads no record rows).
  const filed = num(Number(company?.facts?.filings));
  const filings = filed ? Number(company!.facts!.filings) : (company?.rows ?? []).length;
  const due = filed
    ? (typeof company!.facts!.next_filing_due === 'string' ? company!.facts!.next_filing_due : undefined)
    : (company?.rows ?? [])
      .filter((r) => r.keys?.state !== 'filed' && typeof r.keys?.due === 'string')
      .map((r) => String(r.keys!.due)).sort()[0];
  const companyRow: IndexRow = company?.card.state === 'unreadable'
    ? { key: 'company-creation', title: 'Company creation', detail: 'Next filing', value: UNREADABLE, href: href('company-creation') }
    : !filings
      ? { key: 'company-creation', title: 'Company creation', detail: 'Next filing', value: null, href: href('company-creation') }
      : { key: 'company-creation', title: 'Company creation', detail: due && dayMonth(due) ? `Next filing ${dayMonth(due)}` : 'Next filing', value: '', href: href('company-creation') };
  return [
    toolsRow,
    solutionRow,
    { key: 'prototype-mvp', title: 'Prototype / MVP', detail: 'Must-haves done', value: figureValue(figureOf(figures, 'must_haves_done'), (v) => `${v[0]} of ${v[1]}`), href: href('prototype-mvp') },
    { key: 'product-roadmap', title: 'Product roadmap', detail: 'Shipped this month', value: figureValue(figureOf(figures, 'roadmap_shipped'), (v) => String(v)), href: href('product-roadmap') },
    { key: 'founding-team', title: 'Founding team', detail: 'Split and vesting', value: cardValue(founding?.card), href: href('founding-team') },
    companyRow,
    { key: 'operating-systems', title: 'Operating systems', detail: 'Systems connected', value: figureValue(figureOf(figures, 'systems_connected'), (v) => `${v[0]} of ${v[1]}`), href: href('operating-systems') },
  ];
}

/**
 * Build's focus, meter and index, from the six module reads the overview
 * already holds (`reads`, in MODULES order) and its four figures. D6027: the
 * focus also reads `signals` (`services/buildAttention.ts`); its rules ask for
 * a write, so they go only to Build's writers (`canWrite`). Null signals (their
 * part failed) give a writer an Unavailable focus.
 */
export async function buildPhone(env: Env, project: BuildProject, viewer: User, reads: BuildRead[], buildFigures: BuildFigure[], signals: BuildSignals | null = null): Promise<Phone> {
  // Build's figures carry "<n> of <m>" as a pair; the readers below take them as they come.
  const figures = buildFigures as unknown as Figure[];
  const writer = canWrite(project, viewer);
  const [focus, meter, index] = await Promise.all([
    part('build focus', async () => buildFocus(project, writer, reads, figures, signals)),
    part('build meter', async () => buildMeter(figures)),
    part('build index', async () => buildIndex(project, reads, figures)),
  ]);
  return { focus, meter, index };
}

// ---------------------------------------------------------------------------
// Raise
// ---------------------------------------------------------------------------

// #4853: the deck's module page IS the Pitch Studio, which reads the venture as `project_id`
// (the same address `raiseCycle.ts` gives it).
const raiseHref = (ctx: RaiseCtx, slug: string) => (slug === 'pitch-deck'
  ? `/raise/pitch?project_id=${ctx.projectId}`
  : `/raise/${slug}?project=${ctx.projectId}`);

/**
 * Nothing in Raise is recorded: no readiness item, no saved narrative version,
 * no pitch deck, no data-room file, no base cap-table scenario, no use-of-funds
 * allocation and no prospect. One query, every store bound to the venture.
 */
async function raiseNothingRecorded(ctx: RaiseCtx): Promise<boolean> {
  const r = await ctx.env.DB.prepare(
    `SELECT
       EXISTS(SELECT 1 FROM readiness_items WHERE project_id = ?) AS readiness,
       EXISTS(SELECT 1 FROM spinout_deck_overrides WHERE project_id = ? AND version > 0) AS narrative,
       EXISTS(SELECT 1 FROM pitch_decks WHERE project_id = ?) AS decks,
       EXISTS(SELECT 1 FROM data_room_files WHERE project_id = ?) AS files,
       EXISTS(SELECT 1 FROM cap_table_scenarios WHERE project_id = ? AND COALESCE(is_variant, 0) = 0) AS cap,
       EXISTS(SELECT 1 FROM raise_prospects WHERE project_id = ?) AS prospects,
       (SELECT use_of_funds FROM projects WHERE id = ?) AS use_of_funds`,
  ).bind(ctx.projectId, ctx.projectId, ctx.projectId, ctx.projectId, ctx.projectId, ctx.projectId, ctx.projectId)
    .first<Record<string, number | string | null>>();
  if (!r) return false;
  const any = ['readiness', 'narrative', 'decks', 'files', 'cap', 'prospects'].some((k) => Number(r[k]) === 1);
  const alloc = parseAllocation(r.use_of_funds);
  return !any && !(alloc && alloc.some((v) => v > 0));
}

type CallsRead = { enabled: false } | { state: 'unreadable' } | { enabled: true; items: Array<{ effective_state: string }> };

async function raiseFocus(ctx: RaiseCtx, cards: Card[], calls: CallsRead): Promise<Focus | null> {
  if (await raiseNothingRecorded(ctx)) {
    return {
      rule: 'first_readiness', eyebrow: 'Raise · Next', headline: 'Score your readiness.',
      why: 'Nothing in Raise is recorded yet.',
      cta: { label: 'Score readiness', href: `/raise/fundraising-readiness?project=${ctx.projectId}&add=1` },
      then: null,
    };
  }
  // Only while round calls are on, and only while no call is open: with one
  // open, the next thing is its investors, not a second call (D692 decision 6).
  if (roundCallsEnabled(ctx.env) && 'items' in calls && !calls.items.some((i) => i.effective_state === 'open')) {
    const fu = followUps(await loadProspects(ctx.env, ctx.projectId), ctx.today);
    const n = fu.overdue + fu.due;
    return {
      rule: 'call_for_capital', eyebrow: 'Raise · Next', headline: 'Call for capital from investors who fit.',
      why: 'Verified investors whose thesis, stage and cheque fit see the round; each response lands in Capital relationships.',
      cta: { label: 'Call for Capital', href: `/raise/call?project_id=${ctx.projectId}` },
      then: n > 0 ? `Follow up with the ${plural(n, 'investor', 'investors')} due or overdue this week.` : null,
    };
  }
  return cardFocus('raise', cards);
}

/** Recorded signed or received money against the active round's target. */
function raiseMeter(figures: Figure[]): Meter | null {
  const f = figureOf(figures, 'committed');
  if (!f) return null;
  if (f.state !== 'ok' || f.value == null) return f.state === 'not_recorded'
    ? { key: 'committed', label: 'Signed or received', count: null, target: null, target_reason: null, display: null, detail: f.reason ?? null }
    : null;
  if (Array.isArray(f.value)) {
    const [amt, target] = (f.value as unknown as number[]).map(Number);
    if (!num(amt) || !num(target)) return null;
    return { key: 'committed', label: 'Signed or received', count: amt, target, target_reason: null, detail: f.reason ?? null, display: `${moneyShort(amt, f.currency)} of ${moneyShort(target, f.currency)}` };
  }
  const amt = Number(f.value);
  if (!num(amt)) return null;
  return { key: 'committed', label: 'Signed or received', count: amt, target: null, target_reason: 'no active round target is recorded', detail: f.reason ?? null, display: moneyShort(amt, f.currency) };
}

function raiseIndex(ctx: RaiseCtx, figures: Figure[], cards: Card[], calls: CallsRead): IndexRow[] {
  const rows: IndexRow[] = [];
  if (roundCallsEnabled(ctx.env)) {
    const items = 'items' in calls ? calls.items : null;
    rows.push({
      key: 'calls', title: 'Calls', detail: 'Calls for Capital',
      value: 'state' in calls ? UNREADABLE : items && items.length ? `${items.filter((i) => i.effective_state === 'open').length} open` : null,
      href: `/raise/capital-relationships/calls?project=${ctx.projectId}`,
    });
  }
  rows.push({
    key: 'fundraising-readiness', title: 'Fundraising readiness', detail: 'Readiness score',
    value: figureValue(figureOf(figures, 'readiness_score'), (v) => `${v} of 100`),
    href: raiseHref(ctx, 'fundraising-readiness'),
  });
  const narrative = cardOf(cards, 'investor-narrative');
  const versions = narrative?.state === 'ok' && Array.isArray(narrative.series)
    ? ((narrative.series as any[])[0]?.items || []).reduce((n: number, i: any) => n + (num(i?.value) ? i.value : 0), 0)
    : null;
  rows.push({
    key: 'investor-narrative', title: 'Investor narrative',
    detail: versions != null && versions > 0 ? plural(versions, 'saved version', 'saved versions') : 'Saved versions',
    value: narrative?.state === 'unreadable' ? UNREADABLE : versions != null && versions > 0 ? '' : null,
    href: raiseHref(ctx, 'investor-narrative'),
  });
  const deck = cardOf(cards, 'pitch-deck');
  const weeks = deck?.state === 'ok' && Array.isArray(deck.series) ? (deck.series as any[])[0]?.values : null;
  const thisWeek = Array.isArray(weeks) && weeks.length ? Number(weeks[weeks.length - 1]) : null;
  rows.push({
    key: 'pitch-deck', title: 'Pitch deck', detail: 'Views this week',
    value: deck?.state === 'unreadable' ? UNREADABLE : num(thisWeek) ? String(thisWeek) : null,
    href: raiseHref(ctx, 'pitch-deck'),
  });
  rows.push({ key: 'data-room', title: 'Data room', detail: 'Checklist coverage', value: cardValue(cardOf(cards, 'data-room')), href: raiseHref(ctx, 'data-room') });
  rows.push({ key: 'cap-table', title: 'Cap table', detail: 'Before and after the round', value: cardValue(cardOf(cards, 'cap-table')), href: raiseHref(ctx, 'cap-table') });
  rows.push({
    key: 'use-of-funds', title: 'Use of funds', detail: 'Runway',
    value: figureValue(figureOf(figures, 'runway_months'), (v) => `${v} mo`), href: raiseHref(ctx, 'use-of-funds'),
  });
  rows.push({
    key: 'capital-relationships', title: 'Capital relationships', detail: 'In active conversation',
    value: figureValue(figureOf(figures, 'investors_in_conversation'), (v) => String(v)), href: raiseHref(ctx, 'capital-relationships'),
  });
  return rows;
}

/** Raise's focus, meter and index. Every Raise reader already passes `canWrite`. */
export async function raisePhone(ctx: RaiseCtx, figures: Figure[], cards: Card[]): Promise<Phone> {
  const calls = (await callsHistory(ctx)) as CallsRead;
  const [focus, meter, index] = await Promise.all([
    part('raise focus', () => raiseFocus(ctx, cards, calls)),
    part('raise meter', async () => raiseMeter(figures)),
    part('raise index', async () => raiseIndex(ctx, figures, cards, calls)),
  ]);
  return { focus, meter, index };
}

// ---------------------------------------------------------------------------
// Grow
// ---------------------------------------------------------------------------

/**
 * Nothing in Grow is recorded (D692 decision 5, #1652's rule): no feedback at
 * any date, no channel, no recurring ledger row, no metrics snapshot, with a
 * company no roster row, no open role, no partner, no market, no compliance
 * obligation of any source (seeded ones included), no custom KPI (#1697's
 * migration 462), and nothing done on the checklist. Every store is bound to
 * the venture.
 */
async function growNothingRecorded(x: GrowCtx): Promise<boolean> {
  const pid = x.projectId;
  const r = await x.env.DB.prepare(
    `SELECT
       EXISTS(SELECT 1 FROM product_feedback WHERE project_id = ?) AS feedback,
       EXISTS(SELECT 1 FROM growth_channels WHERE project_id = ?) AS channels,
       EXISTS(SELECT 1 FROM revenue_entries WHERE project_id = ? AND revenue_type = 'recurring') AS recurring,
       EXISTS(SELECT 1 FROM project_metrics WHERE project_id = ?) AS snapshots,
       EXISTS(SELECT 1 FROM job_postings WHERE project_id = ? AND status IN ('open', 'published')) AS roles,
       EXISTS(SELECT 1 FROM growth_partners WHERE project_id = ?) AS partners,
       EXISTS(SELECT 1 FROM markets WHERE project_id = ?) AS markets,
       EXISTS(SELECT 1 FROM custom_kpis WHERE project_id = ?) AS custom_kpis,
       (SELECT company_id FROM projects WHERE id = ?) AS company_id`,
  ).bind(pid, pid, pid, pid, pid, pid, pid, pid, pid).first<Record<string, number | null>>();
  if (!r) return false;
  if (['feedback', 'channels', 'recurring', 'snapshots', 'roles', 'partners', 'markets', 'custom_kpis'].some((k) => Number(r[k]) === 1)) return false;
  // By project_id alone, which the baseline and 034 shapes both carry; a seeded obligation counts.
  if (await x.env.DB.prepare('SELECT 1 FROM compliance_events WHERE project_id = ? LIMIT 1').bind(pid).first()) return false;
  if (r.company_id != null) {
    const roster = await x.env.DB.prepare('SELECT EXISTS(SELECT 1 FROM company_people WHERE company_id = ?) AS n')
      .bind(r.company_id).first<{ n: number }>();
    if (Number(roster?.n) === 1) return false;
  }
  return !(await checklist(x.env, pid)).some((i) => i.done);
}

/**
 * The roadmap item with the most shipped customer feedback whose customer
 * asked to be told and has not been (migration 462's `notify_on_ship` and
 * `told_at`); ties go to the newest feedback. Null when there is none.
 */
async function customersToTell(x: GrowCtx): Promise<{ item: string; n: number } | null> {
  const r = await x.env.DB.prepare(
    `SELECT trim(roadmap_item_label) AS item, COUNT(*) AS n FROM product_feedback
      WHERE project_id = ? AND source = 'customer' AND status = 'shipped' AND notify_on_ship = 1 AND told_at IS NULL
        AND roadmap_item_label IS NOT NULL AND trim(roadmap_item_label) <> ''
      GROUP BY trim(roadmap_item_label) ORDER BY n DESC, MAX(created_at) DESC, MAX(id) DESC LIMIT 1`,
  ).bind(x.projectId).first<{ item: string; n: number }>();
  return r && Number(r.n) > 0 ? { item: String(r.item), n: Number(r.n) } : null;
}

/** "Run the <channel> experiment.": the soonest experiment planned today or later, on one of the venture's channels. */
async function nextExperiment(x: GrowCtx): Promise<string | null> {
  const r = await x.env.DB.prepare(
    `SELECT c.name FROM channel_experiments e JOIN growth_channels c ON c.id = e.channel_id
      WHERE c.project_id = ? AND e.run_on IS NOT NULL AND e.run_on >= ? ORDER BY e.run_on, e.id LIMIT 1`,
  ).bind(x.projectId, new Date(x.now).toISOString().slice(0, 10)).first<{ name: string }>();
  const name = r?.name?.trim();
  return name ? `Run the ${name} experiment.` : null;
}

async function growFocus(x: GrowCtx, writer: boolean, cards: Card[]): Promise<Focus | null> {
  if (writer && (await growNothingRecorded(x))) {
    return {
      rule: 'first_kpi', eyebrow: 'Grow · Next', headline: 'Enter the first KPI.',
      why: 'Nothing in Grow is recorded yet.',
      cta: { label: 'Enter a KPI', href: `/grow/focus?project_id=${x.projectId}` },
      then: null,
    };
  }
  // Closing the loop opens Product improvement, where Mark told lives: an
  // update reaches investors, the team and the network, never a customer (decision 7).
  const tell = writer ? await customersToTell(x) : null;
  if (tell) {
    return {
      rule: 'tell_customers', eyebrow: 'Grow · Next',
      headline: `Tell the ${plural(tell.n, 'customer', 'customers')} who asked that ${tell.item} shipped.`,
      why: 'Closing the loop on shipped feedback is the open item in Product improvement.',
      cta: { label: 'Open Product improvement', href: `/grow/product-improvement?project=${x.projectId}` },
      then: await nextExperiment(x),
    };
  }
  return cardFocus('grow', cards);
}

const usdWhole = (v: number) => `$${Math.round(v).toLocaleString('en-US')}`;

async function growIndex(x: GrowCtx, figures: Figure[], cards: Card[]): Promise<IndexRow[]> {
  const href = (slug: string) => `/grow/${slug}?project=${x.projectId}`;
  // The Updates tab's own filter (routes/cycle_grow.ts updatesHistory): sent, or submitted.
  let updates: string | null;
  try {
    const n = await x.env.DB.prepare(
      `SELECT COUNT(*) AS n FROM portfolio_updates WHERE project_id = ? AND (sent_at IS NOT NULL OR status = 'submitted')`,
    ).bind(x.projectId).first<{ n: number }>();
    updates = Number(n?.n ?? 0) > 0 ? String(Number(n!.n)) : null;
  } catch (e) {
    console.warn('[cycleFocus] grow updates unreadable:', (e as Error)?.message);
    updates = UNREADABLE;
  }
  const card = (slug: string, title: string, detail: string): IndexRow => ({ key: slug, title, detail, value: cardValue(cardOf(cards, slug)), href: href(slug) });
  return [
    { key: 'updates', title: 'Updates', detail: 'Updates shared', value: updates, href: `/grow/reporting?project=${x.projectId}` },
    card('product-improvement', 'Product improvement', 'Feedback themes by status'),
    card('distribution', 'Distribution', 'Cost per customer by channel'),
    {
      key: 'revenue-and-traction', title: 'Revenue and traction', detail: 'MRR',
      value: figureValue(figureOf(figures, 'mrr'), (v) => (num(Number(v)) ? usdWhole(Number(v)) : null)), href: href('revenue-and-traction'),
    },
    card('team-expansion', 'Team expansion', 'Headcount against plan'),
    card('partner-network', 'Partner network', 'Partners by stage'),
    card('market-expansion', 'Market expansion', 'Readiness by market'),
    card('durable-company-building', 'Durable company-building', 'Compliance, next 90 days'),
  ];
}

/**
 * Grow's focus and index; no meter (the canvas draws none). The write gate is
 * Grow's own (`canAccessProject(…, { write: true })`): it admits an owner or
 * co-founder member, a partner only as one (D889), and refuses an advisor member.
 */
export async function growPhone(x: GrowCtx, user: User, figures: Figure[], cards: Card[]): Promise<Phone> {
  const [focus, index] = await Promise.all([
    part('grow focus', async () => {
      const p = await x.env.DB.prepare('SELECT id, founder_id FROM projects WHERE id = ?')
        .bind(x.projectId).first<{ id: number; founder_id: number | null }>();
      const writer = !!p && (await canAccessProject(x.env, user, p, { write: true }));
      return growFocus(x, writer, cards);
    }),
    part('grow index', () => growIndex(x, figures, cards)),
  ]);
  return { focus, meter: null, index };
}

