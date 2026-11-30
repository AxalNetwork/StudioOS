/**
 * D685 §5.12 (#1584), D692 (#1701) — what Validate's overview leads with on a
 * phone: one focus, the interviews meter, and the index rows. Read with the
 * overview (`routes/cycle_validate.ts`); nothing here is stored but the
 * target. The shapes and the shared helpers are `services/cycleFocus.ts`.
 *
 * THE FOCUS is the first rule that holds:
 *   1. the venture has no interview: record the first conversation;
 *   2. the newest session needs review (transcribed, or structured with
 *      pending placements) and the caller can write: review it. The why line
 *      counts what its placements would move, in pain themes (phrases resolved
 *      through the pain-group model, so two wordings of one theme count once)
 *      and hypotheses, never in placements. A pain that names one of the
 *      founder's themes counts as that theme, as Accept files it (D757);
 *   3. the caller can write: record the next customer conversation, with the
 *      meter's count in the why and the first other card's `next` as Then;
 *   4. anyone else: the first card's own `next`, or no focus. A reader who
 *      cannot write is never sent to a write.
 * D4589 (#4589) put these rules, and the Stop, missing fit, unrecorded
 * result, mixed evidence, decision-ready and Plan the build cases between 2
 * and 3, in one pure policy, `validateNextAction.ts`; `focusOf` reads its
 * facts. Desktop and phone draw the same result.
 *
 * THE METER is interviews this month against `metric_targets` key
 * `interviews_month_target`; with no target it carries the count and no bar.
 *
 * THE INDEX is the canvas's seven rows, each a stored value or Not recorded.
 * The Verdict row is added only for a decision reader (`canReadDecision`),
 * and its query runs only then: partners read the board, never the decision.
 */
import type { Env, User } from '../types';
import type { Card, Figure } from './cycleCards';
import { loadPainGroupModel, normPhrase, resolvePhrase } from './painGroups';
import { INTERVIEWS_TARGET_KEY } from './validateWriters';
import { canReadDecision, type ProjectRef } from '../routes/_founder_validate_helpers';
import { currentDecision } from './verdict';
import { claimsOf, loadHypotheses, loadInterviews } from './cycleValidate';
import { experimentObserved } from './validateEvidence';
import { nextAction, UNREAD, type ClaimFact, type ResultFact, type ReviewFact } from './validateNextAction';
import {
  cardFocus, dayMonth, plural, sentence, usdShort, UNREADABLE,
  type Focus, type IndexRow, type Meter,
} from './cycleFocus';

export type { Focus };


/** What a session's pending placements would move: distinct themes and hypotheses. */
export async function pendingMoves(env: Env, projectId: number, sessionId: number) {
  const rows = await env.DB.prepare(
    `SELECT kind, COALESCE(edited_payload_json, payload_json) AS payload FROM validate_proposals
      WHERE project_id = ? AND session_id = ? AND status = 'pending' AND run_id IS NOT NULL`,
  ).bind(projectId, sessionId).all<{ kind: string; payload: string }>();
  const list = rows.results || [];
  if (!list.length) return { placements: 0, themes: 0, hypotheses: 0 };
  const model = await loadPainGroupModel(env, projectId);
  const themes = new Set<string>();
  const hypotheses = new Set<number>();
  for (const r of list) {
    let p: Record<string, unknown> = {};
    try { p = JSON.parse(r.payload || '{}'); } catch { continue; }
    if (r.kind === 'pain_severity' && typeof p.phrase === 'string' && normPhrase(p.phrase)) {
      // D757 (#1897): a pain naming a theme is filed under it; one whose theme
      // has gone moves nothing, because Accept refuses it.
      if (p.pain_group_id != null) {
        if (Number.isSafeInteger(p.pain_group_id) && model.groups.some((g) => g.id === p.pain_group_id)) themes.add(`g:${p.pain_group_id}`);
      } else themes.add(resolvePhrase(normPhrase(p.phrase), p.phrase, model).key);
    }
    if (r.kind === 'evidence') {
      if (Number.isSafeInteger(p.hypothesis_id)) hypotheses.add(Number(p.hypothesis_id));
      if (Number.isSafeInteger(p.pain_group_id)) themes.add(`g:${p.pain_group_id}`);
    }
  }
  return { placements: list.length, themes: themes.size, hypotheses: hypotheses.size };
}

/** Who is asking, for the policy's decision and Plan the build gates (D4589). */
export type FocusViewer = { canReadDecision?: boolean; ownsVenture?: boolean };

/** One fact, or `UNREAD` when its read failed: a failed read is never an empty one. */
async function fact<T>(name: string, f: () => Promise<T>): Promise<T | typeof UNREAD> {
  try {
    return await f();
  } catch (e) {
    console.warn('[validateFocus] next-action fact unreadable:', name, (e as Error)?.message);
    return UNREAD;
  }
}

/**
 * The session waiting for review, as the policy's review fact (rule 2). Stable
 * queue order (D4587): newest recorded activity, then id. Every potentially
 * actionable row is inspected, so a newer completed or draft session, or a
 * structured one with nothing pending, never hides older review work.
 */
async function reviewFact(env: Env, projectId: number): Promise<ReviewFact | null> {
  return (await reviewQueue(env, projectId, 1)).items[0] ?? null;
}

/**
 * D5996 (#5996): the review queue itself, in that order, up to `limit` sessions; `more` says whether
 * another reviewable session may sit past them. The overview's Needs attention counts it; rule 2 reads its first.
 */
export async function reviewQueue(env: Env, projectId: number, limit: number): Promise<{ items: ReviewFact[]; more: boolean }> {
  const items: ReviewFact[] = [];
  const candidates = (await env.DB.prepare(
    `SELECT s.id, s.interview_id, s.status, COALESCE(s.stopped_at, s.updated_at, s.created_at) AS at, i.interviewee_name
       FROM interview_sessions s JOIN discovery_interviews i ON i.id = s.interview_id
      WHERE s.project_id = ? AND i.kind = 'interview' AND s.status IN ('transcribed', 'structured')
      ORDER BY COALESCE(s.stopped_at, s.updated_at, s.created_at) DESC, s.id DESC`,
  ).bind(projectId).all<{ id: number; interview_id: number; status: string; at: string | null; interviewee_name: string | null }>()).results ?? [];
  for (const s of candidates) {
    // Past the limit, a further candidate is not inspected (no further read): `more` says one may be waiting.
    if (items.length >= limit) return { items, more: true };
    const moves = s.status === 'structured' ? await pendingMoves(env, projectId, s.id) : null;
    if (s.status !== 'transcribed' && !(moves && moves.placements > 0)) continue;
    const who = s.interviewee_name?.trim() || 'your interviewee';
    const when = dayMonth(s.at);
    const parts = moves ? [moves.themes && plural(moves.themes, 'pain theme', 'pain themes'), moves.hypotheses && plural(moves.hypotheses, 'hypothesis', 'hypotheses')].filter(Boolean) : [];
    items.push({
      interviewId: Number(s.interview_id), sessionId: Number(s.id),
      headline: `Review the interview with ${who}${when ? ` from ${when}` : ''}.`,
      why: s.status === 'transcribed' ? 'It is transcribed but not yet placed.'
        : parts.length ? `Its findings would move ${parts.join(' and ')}.` : 'Its findings are waiting for you to accept or discard them.',
    });
  }
  return { items, more: false };
}

/**
 * The open claims with their interview evidence, as the Experiments card computes them.
 * D4589 part 2 (#4589): this is already the D4585/D4586 reader. `claimsOf` scores each claim with
 * `verdictFor`, which is `claimStatusV2` (D4586 part 3), over the population D4585 names as the
 * status basis: interviews reached through pain links (`status_basis: 'interviews'`). Directly
 * linked interviews, signals, metrics and experiments stay out of a claim's status until that
 * policy changes, so the policy and the Experiments list never disagree on a claim.
 */
export async function claimFacts(env: Env, projectId: number): Promise<ClaimFact[]> {
  const ctx = { env, projectId, today: new Date().toISOString().slice(0, 10) };
  const [{ hyps, links }, interviews, model] = await Promise.all([loadHypotheses(ctx), loadInterviews(ctx), loadPainGroupModel(env, projectId, { strict: true })]);
  return claimsOf(hyps, links, interviews, model).map((c) => ({
    id: c.id, code: c.code, status: c.status, supporting: c.supporting, contradicting: c.contradicting, fit_unrecorded: c.fit_unrecorded,
  }));
}

/**
 * Experiments marked done with no observed result, on open claims, oldest first.
 * D4589 part 2 (#4589): "observed" is D4586 § 4's `experimentObserved`, the one `evidenceFor`
 * and the decision's evidence bar use, so a result of only whitespace is no result on all three.
 * The SQL keeps done experiments only (a planned or running one is not an unfinished result);
 * the result test runs here, not in SQL, so it cannot drift from that definition.
 */
export async function resultFacts(env: Env, projectId: number): Promise<ResultFact[]> {
  const rows = await env.DB.prepare(
    `SELECT e.hypothesis_id, h.code, e.title, e.result FROM hypothesis_experiments e JOIN hypotheses h ON h.id = e.hypothesis_id
      WHERE e.project_id = ? AND h.project_id = ? AND h.retired_at IS NULL AND e.status = 'done'
      ORDER BY e.updated_at, e.id`,
  ).bind(projectId, projectId).all<{ hypothesis_id: number; code: string; title: string; result: string | null }>();
  return (rows.results || []).filter((r) => !experimentObserved(r.result)).slice(0, 5)
    .map((r) => ({ hypothesisId: Number(r.hypothesis_id), code: r.code, title: r.title }));
}

/**
 * The overview's `focus`: D4589's next-action policy (`validateNextAction.ts`)
 * over the facts read here. Each fact fails on its own and the policy then
 * says the step could not be worked out, never a step it did not check.
 */
export async function focusOf(
  env: Env, projectId: number, canWriteVenture: boolean, cards: Card[], figures: Figure[] = [], meter?: Meter | null,
  viewer: FocusViewer = {},
): Promise<Focus | null> {
  const canRead = viewer.canReadDecision ?? canWriteVenture;
  const interviews = await fact('interviews', async () => Number((await env.DB.prepare("SELECT COUNT(*) AS n FROM discovery_interviews WHERE project_id = ? AND kind = 'interview'")
    .bind(projectId).first<{ n: number }>())?.n ?? 0));
  const writer = canWriteVenture && interviews !== UNREAD && interviews > 0;
  const none = { review: null, decision: null, claims: [] as ClaimFact[], results: [] as ResultFact[] };
  const read = writer
    ? {
      review: await fact('review', () => reviewFact(env, projectId)),
      decision: canRead ? await fact('decision', async () => {
        const d = await currentDecision(env, projectId, 'venture');
        return d ? { id: Number(d.id), decision: d.decision, decided_at: d.decided_at ?? null } : null;
      }) : null,
      claims: await fact('claims', () => claimFacts(env, projectId)),
      results: await fact('results', () => resultFacts(env, projectId)),
    }
    : none;

  // Rule 9's why: the meter's count and target, read once, so the two never disagree.
  let meterTail = '';
  let then: string | null = null;
  if (writer) {
    const m = meter === undefined ? await meterOf(env, projectId, figures) : meter;
    const count = m?.count;
    meterTail = count == null ? ''
      : m!.target != null ? ` You are at ${count} of ${m!.target} this month.`
        : ` Interviews this month: ${count}.`;
    // Then: the first other card's next. Customer research's ("Log <n> more
    // interviews") would only repeat the CTA.
    const other = cards.find((c) => c.slug !== 'customer-research' && c.next?.text);
    then = other ? sentence(other.next!.text) || null : null;
  }
  return nextAction({
    projectId, canWrite: canWriteVenture, ownsVenture: viewer.ownsVenture ?? false, canReadDecision: canRead,
    interviews, ...read, meterTail, then,
    readerFocus: canWriteVenture ? null : cardFocus('validate', cards), dayMonth,
  });
}

/** Interviews this month against the stored target. Null count when the figure is unreadable. */
export async function meterOf(env: Env, projectId: number, figures: Figure[]): Promise<Meter> {
  const fig = figures.find((f) => f.key === 'interviews_this_month');
  const count = fig?.state === 'ok' ? Number(fig.value) : fig?.state === 'empty' ? 0 : null;
  const t = await env.DB.prepare('SELECT target_value FROM metric_targets WHERE project_id = ? AND metric_key = ?')
    .bind(projectId, INTERVIEWS_TARGET_KEY).first<{ target_value: number }>();
  const target = t?.target_value != null ? Number(t.target_value) : null;
  return {
    key: 'interviews_this_month', label: 'Interviews this month', count, target,
    target_reason: target == null ? 'No target set' : null,
    display: count == null ? null : target != null ? `${count} of ${target}` : String(count),
  };
}

/** Customer research's two counts: every interview, and those booked now. */
export async function indexCountsOf(env: Env, projectId: number) {
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS total, SUM(CASE WHEN stage = 'booked' THEN 1 ELSE 0 END) AS booked
       FROM discovery_interviews WHERE project_id = ? AND kind = 'interview'`,
  ).bind(projectId).first<{ total: number; booked: number | null }>();
  return { interviews_total: Number(row?.total ?? 0), booked: Number(row?.booked ?? 0) };
}

const DECISION_WORD: Record<string, string> = { proceed: 'Proceed', pivot: 'Pivot', stop: 'Stop' };

/**
 * The index: the canvas's rows in its order, each with a stored value or Not
 * recorded (value null) and a neutral detail. No Interviews row.
 */
export async function indexOf(env: Env, project: ProjectRef, user: User, figures: Figure[], cards: Card[]): Promise<IndexRow[]> {
  const pid = Number(project.id);
  const href = (slug: string) => `/validate/${slug}?project=${pid}`;
  const fig = (key: string) => figures.find((f) => f.key === key);
  const card = (slug: string) => cards.find((c) => c.slug === slug);
  const rows: IndexRow[] = [];

  const themes = fig('pain_themes');
  if (themes?.state === 'ok' && themes.value != null) {
    const k = Number(themes.delta_30d ?? 0);
    rows.push({ key: 'problem-discovery', title: 'Problem discovery', detail: `${plural(Number(themes.value), 'pain theme', 'pain themes')}${k > 0 ? ` · ${k} new` : ''}`, value: '', href: href('problem-discovery') });
  } else {
    rows.push({ key: 'problem-discovery', title: 'Problem discovery', detail: 'Pain themes', value: themes?.state === 'unreadable' ? UNREADABLE : null, href: href('problem-discovery') });
  }

  let counts: { interviews_total: number; booked: number } | null = null;
  let countsFailed = false;
  try { counts = await indexCountsOf(env, pid); } catch { countsFailed = true; }
  rows.push(counts && counts.interviews_total > 0
    ? { key: 'customer-research', title: 'Customer research', detail: `Recruiting · ${counts.booked} booked`, value: '', href: href('customer-research') }
    : { key: 'customer-research', title: 'Customer research', detail: 'Recruiting', value: countsFailed ? UNREADABLE : null, href: href('customer-research') });

  const icp = card('ideal-customer-profile');
  const segs = (icp?.state === 'ok' || icp?.state === 'too_little') && Array.isArray((icp.series as any)?.segments) ? (icp.series as any).segments.length : null;
  rows.push(segs != null && segs > 0
    ? { key: 'ideal-customer-profile', title: 'Ideal customer profile', detail: plural(segs, 'segment', 'segments'), value: '', href: href('ideal-customer-profile') }
    : { key: 'ideal-customer-profile', title: 'Ideal customer profile', detail: 'Segments', value: icp?.state === 'unreadable' ? UNREADABLE : null, href: href('ideal-customer-profile') });

  const market = card('market-intelligence');
  const sam = market?.state === 'ok' ? usdShort((market.series as any)?.sam?.value) : null;
  rows.push({ key: 'market-intelligence', title: 'Market intelligence', detail: 'Total, serviceable, obtainable', value: market?.state === 'unreadable' ? UNREADABLE : sam, href: href('market-intelligence') });

  const demand = card('demand-signals');
  const bar = (demand?.state === 'ok' || demand?.state === 'too_little') ? (demand.series as any)?.bar : null;
  rows.push(typeof bar === 'number' && Number.isFinite(bar)
    ? { key: 'demand-signals', title: 'Demand and urgency signals', detail: `Waitlist against the bar of ${bar}`, value: '', href: href('demand-signals') }
    : { key: 'demand-signals', title: 'Demand and urgency signals', detail: 'Waitlist against the bar', value: demand?.state === 'unreadable' ? UNREADABLE : null, href: href('demand-signals') });

  const hyp = fig('hypotheses_supported');
  rows.push({
    key: 'experiments', title: 'Experiments and evidence', detail: 'Hypotheses supported',
    value: hyp?.state === 'unreadable' ? UNREADABLE
      : hyp?.state === 'ok' && hyp.value != null && /^of \d+$/.test(String(hyp.unit)) ? `${hyp.value} ${hyp.unit}` : null,
    href: href('experiments'),
  });

  // Partners read the board, never the decision: the row, and its query, exist
  // only for a decision reader.
  if (canReadDecision(project, user)) {
    let value: string | null = null;
    let detail = 'Proceed, pivot or stop';
    try {
      // The venture's current given decision, through D693's one reader.
      const d = await currentDecision(env, pid, 'venture');
      if (d && DECISION_WORD[d.decision]) {
        const when = dayMonth(d.decided_at);
        detail = when ? `${DECISION_WORD[d.decision]} · ${when}` : DECISION_WORD[d.decision];
        value = '';
      }
    } catch (e) {
      console.warn('[validateFocus] decision unreadable:', (e as Error)?.message);
      value = UNREADABLE;
    }
    rows.push({ key: 'verdict', title: 'Verdict', detail, value, href: `/validate/verdict?project=${pid}` });
  }
  return rows;
}

