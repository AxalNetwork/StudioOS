/**
 * D9021 (#9021, part of #6006): the producer of Problem discovery's grouping proposals. It reads a venture's
 * unassigned pain phrases across its interviews, asks a model for candidate sets (1 to 100 phrases, one target
 * each), and stores each set through `proposeGrouping` (D8546) under a deterministic `source_key`.
 *
 * OFF, AND CLOSED WITHOUT AN APPROVED MODEL. Two things must both hold before anything is read, held or called:
 *   1. the switch `PAIN_GROUPING_PRODUCER` is exactly `on` (absent, as on every deployment today, is off);
 *   2. an approved grouping model is configured. NONE IS: the model and its cost cap are the owner's decision on
 *      #9021, so `groupingModel()` answers null in production and the trigger refuses `producer_unconfigured`.
 *      The only model this file can reach is one a test installs with `setGroupingModelForTests`.
 * A model whose quote is not a positive amount at or under `MAX_RUN_QUOTE_USD` is treated as unconfigured, so no
 * run is ever unmetered.
 *
 * METERED. One hold per run, at the model's quote, through the member's own budget (`reserveAiBudget`: a pause,
 * a run in review, the allowance and the member's spend limit). A refused hold calls nothing and stores nothing.
 * A model that throws is refunded; one that answers is settled at what it reports, never more than it was held.
 *
 * WHAT THE MODEL SEES AND MAY SAY. It reads the unassigned phrases (wording only: no interview, no interviewee)
 * and the venture's theme titles. Its answer is untrusted: a phrase it names that is not one of the unassigned
 * phrases is dropped; a phrase goes to one target per run (the first set that names it); a set that is empty,
 * names more than `MAX_GROUPING_MEMBERS` phrases, draws on more than `MAX_GROUPING_SOURCES` interviews, or names
 * a theme that is not this venture's is skipped; a new title is cut to `MAX_GROUPING_TITLE`. At most
 * `MAX_RUN_GROUPINGS` sets are stored per run.
 *
 * NOTHING MOVES. The producer's only write is `proposeGrouping`: a pending proposal. It writes no theme and no
 * alias; only a writer's accept does (D8546).
 *
 * REPLAY. A set's `source_key` is a digest of its target and its members (phrase and interviews), whatever order
 * the model gave them in. Running twice over the same answer stores nothing twice, and a set a writer discarded
 * is not proposed again.
 *
 * WHO. The caller's gate: the route lets venture writers (`canWrite`) in and nobody else.
 */
import type { Env } from '../types';
import { loadPainGroupModel, resolvePhrase, safeParseStrings } from './painGroups';
import {
  MAX_GROUPING_MEMBERS, MAX_GROUPING_SOURCES, MAX_GROUPING_TITLE, memberWording, proposeGrouping,
} from './painGroupingProposals';
import { billedUsdToMicro, memberChargeMultiplier, reserveAiBudget, settleAiReservation } from './aiBudget';
import { aiOrgKillSwitchState, budgetRefusalMessage } from './aiRouter';

/** The switch. Exactly `on` turns the trigger on; anything else, or nothing, is off. */
export const PRODUCER_SWITCH = 'PAIN_GROUPING_PRODUCER';
/** The most one run may be held at, in USD. A model quoting more (or nothing) is not configured. */
export const MAX_RUN_QUOTE_USD = 1;
/** The most unassigned phrases one run sends. */
export const MAX_RUN_PHRASES = 500;
/** The most sets one run stores. */
export const MAX_RUN_GROUPINGS = 20;
/** The prefix of every key this producer writes; the version changes only if the digest's input does. */
export const SOURCE_KEY_PREFIX = 'pgp:v1:';

export interface GroupingModelInput {
  phrases: Array<{ phrase: string }>;
  themes: Array<{ group_id: number; title: string }>;
}
/** What a model answers. `groupings` is read as untrusted: each `{ phrases: string[], group_id? , new_title? }`. */
export interface GroupingModelOutput { groupings: unknown; cost_usd?: number }
export interface GroupingModel {
  /** The approved model's id. */
  id: string;
  /** The most one call costs, in USD: what the run is held at. */
  quoteUsd: number;
  group(input: GroupingModelInput): Promise<GroupingModelOutput>;
}

let installed: GroupingModel | null = null;
/** Tests only: install the stubbed model. Production never calls this, so production has no model. */
export function setGroupingModelForTests(model: GroupingModel | null): void { installed = model; }

export const producerOn = (env: Env): boolean =>
  (env as unknown as Record<string, unknown>)[PRODUCER_SWITCH] === 'on';

/**
 * The approved grouping model, or null. No model is approved (#9021: the owner's model and cost decision), so
 * this is the test's stub or nothing. A model with no positive quote at or under the cap is nothing too.
 */
export function groupingModel(): GroupingModel | null {
  const m = installed;
  if (!m || typeof m.group !== 'function' || typeof m.id !== 'string' || !m.id) return null;
  const q = m.quoteUsd;
  return typeof q === 'number' && Number.isFinite(q) && q > 0 && q <= MAX_RUN_QUOTE_USD ? m : null;
}

export interface ProducerRefusal { ok: false; status: 402 | 403 | 409 | 502 | 503; code: string; message: string }
const refusal = (status: ProducerRefusal['status'], code: string, message: string): ProducerRefusal => ({ ok: false, status, code, message });

export type SkipReason = 'invalid_target' | 'unknown_theme' | 'no_members' | 'too_many_members' | 'too_many_sources' | 'over_run_limit' | 'not_stored';
export interface ProducerResult {
  ok: true;
  /** Proposals this run stored. */
  stored: number[];
  /** Proposals this run's sets already were (same key): nothing was stored for them. */
  replayed: number[];
  skipped: Array<{ index: number; reason: SkipReason }>;
  /** Whether a model was called. False when there was nothing to group. */
  called: boolean;
}

type Unassigned = Map<string, { phrase: string; interview_ids: number[] }>;

/** The venture's phrases no theme holds, by normalized form, each with every interview that said it (oldest first). */
export async function unassignedPhrases(env: Env, projectId: number): Promise<{ phrases: Unassigned; themes: GroupingModelInput['themes'] }> {
  const model = await loadPainGroupModel(env, projectId, { strict: true });
  const rows = (await env.DB.prepare(
    `SELECT id, pains_json FROM discovery_interviews WHERE project_id = ? AND kind = 'interview' ORDER BY id`,
  ).bind(projectId).all<{ id: number; pains_json: string | null }>()).results ?? [];
  const out: Unassigned = new Map();
  for (const r of rows) {
    for (const raw of safeParseStrings(r.pains_json)) {
      const w = memberWording(raw);
      if (!w || resolvePhrase(w.norm, w.display, model).groupId != null) continue;
      let have = out.get(w.norm);
      if (!have) {
        if (out.size >= MAX_RUN_PHRASES) continue;
        have = { phrase: w.display, interview_ids: [] };
        out.set(w.norm, have);
      }
      if (!have.interview_ids.includes(Number(r.id))) have.interview_ids.push(Number(r.id));
    }
  }
  return { phrases: out, themes: model.groups.map((g) => ({ group_id: Number(g.id), title: g.title })) };
}

async function sha256Hex(text: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** The set's key: its target and its members, in a fixed order, so the same set is the same key. */
export async function groupingSourceKey(
  target: { group_id: number } | { new_title: string },
  members: Array<{ norm: string; interview_ids: number[] }>,
): Promise<string> {
  const t = 'group_id' in target ? ['g', target.group_id] : ['t', target.new_title.trim().replace(/\s+/g, ' ').toLowerCase()];
  const m = members.map((x) => [x.norm, [...x.interview_ids].sort((a, b) => a - b)] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return SOURCE_KEY_PREFIX + await sha256Hex(JSON.stringify([t, m]));
}

/**
 * Run the producer once for a venture, as a writer the route already admitted. Refuses, calling nothing and
 * storing nothing, when the switch is off, no approved model is configured, AI is switched off platform-wide,
 * or the member's budget refuses the hold.
 */
export async function runGroupingProducer(env: Env, input: { projectId: number; userId: number }): Promise<ProducerResult | ProducerRefusal> {
  if (!producerOn(env)) return refusal(403, 'producer_off', 'Proposed groupings are not switched on.');
  const model = groupingModel();
  if (!model) return refusal(503, 'producer_unconfigured', 'Proposed groupings have no approved model yet. Nothing was run.');
  const kill = await aiOrgKillSwitchState(env);
  if (kill === 'on' || kill === 'unreadable') return refusal(503, 'kill_switch', 'AI is paused across the platform. Nothing was run.');

  const { phrases, themes } = await unassignedPhrases(env, input.projectId);
  if (!phrases.size) return { ok: true, stored: [], replayed: [], skipped: [], called: false };

  let multiplier: number;
  let held: Awaited<ReturnType<typeof reserveAiBudget>>;
  try {
    multiplier = await memberChargeMultiplier(env, input.userId);
    held = await reserveAiBudget(env, input.userId, billedUsdToMicro(model.quoteUsd, multiplier), new Date(),
      { context: { operation: 'pain_grouping', surface: 'ai' } });
  } catch {
    return refusal(503, 'budget_unreadable', 'Your AI allowance and top-up balance could not be checked. Nothing was run.');
  }
  if (!held.ok) {
    return refusal(held.refusal === 'ai_paused' ? 403 : 402, held.refusal,
      budgetRefusalMessage(held.refusal, held.refusal === 'spend_limit' ? held : null));
  }
  const reservation = held.reservation;

  let answer: GroupingModelOutput;
  try {
    answer = await model.group({ phrases: [...phrases.values()].map((p) => ({ phrase: p.phrase })), themes });
  } catch {
    await settleAiReservation(env, reservation, 0, true).catch(() => {});
    return refusal(502, 'producer_failed', 'The grouping model did not answer. Nothing was stored or charged.');
  }
  const reported = Number(answer?.cost_usd);
  const cost = Number.isFinite(reported) && reported >= 0 ? Math.min(reported, model.quoteUsd) : model.quoteUsd;
  try { await settleAiReservation(env, reservation, billedUsdToMicro(cost, multiplier)); }
  catch { console.warn('[pain-grouping-producer] the run could not be settled; the hold stands for review'); }

  const sets = Array.isArray(answer?.groupings) ? answer.groupings as unknown[] : null;
  if (!sets) return refusal(502, 'producer_unreadable', 'The grouping model\'s answer could not be read. Nothing was stored.');

  const themeIds = new Set(themes.map((t) => t.group_id));
  const used = new Set<string>();
  const out: ProducerResult = { ok: true, stored: [], replayed: [], skipped: [], called: true };
  for (let index = 0; index < sets.length; index++) {
    if (out.stored.length + out.replayed.length >= MAX_RUN_GROUPINGS) { out.skipped.push({ index, reason: 'over_run_limit' }); continue; }
    const s = (sets[index] && typeof sets[index] === 'object' ? sets[index] : {}) as Record<string, unknown>;
    const hasGroup = s.group_id != null;
    const title = typeof s.new_title === 'string' ? s.new_title.trim().slice(0, MAX_GROUPING_TITLE).trim() : '';
    if (hasGroup === !!title) { out.skipped.push({ index, reason: 'invalid_target' }); continue; }
    const groupId = Number(s.group_id);
    if (hasGroup && !themeIds.has(groupId)) { out.skipped.push({ index, reason: 'unknown_theme' }); continue; }
    const target = hasGroup ? { group_id: groupId } : { new_title: title };

    const members: Array<{ norm: string; phrase: string; interview_ids: number[] }> = [];
    const seen = new Set<string>();
    for (const raw of Array.isArray(s.phrases) ? s.phrases : []) {
      const w = memberWording(raw);
      const have = w ? phrases.get(w.norm) : undefined;
      if (!w || !have || used.has(w.norm) || seen.has(w.norm)) continue;
      seen.add(w.norm);
      members.push({ norm: w.norm, phrase: have.phrase, interview_ids: have.interview_ids });
    }
    if (!members.length) { out.skipped.push({ index, reason: 'no_members' }); continue; }
    if (members.length > MAX_GROUPING_MEMBERS) { out.skipped.push({ index, reason: 'too_many_members' }); continue; }
    if (new Set(members.flatMap((m) => m.interview_ids)).size > MAX_GROUPING_SOURCES) { out.skipped.push({ index, reason: 'too_many_sources' }); continue; }

    const r = await proposeGrouping(env, {
      projectId: input.projectId, userId: input.userId, target,
      members: members.flatMap((m) => m.interview_ids.map((interview_id) => ({ phrase: m.phrase, interview_id }))),
      sourceKey: await groupingSourceKey(target, members),
    });
    if (!r.ok) { out.skipped.push({ index, reason: 'not_stored' }); continue; }
    for (const m of members) used.add(m.norm);
    (r.replayed ? out.replayed : out.stored).push(r.proposal.id);
  }
  return out;
}
