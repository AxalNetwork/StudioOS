/**
 * #9817 part 3 — "Draft limits with Eadwyn" on Pipeline › Negotiations (PP-11): what it reads, what it may answer,
 * and the check that answer passes before it is stored as a rail proposal (`ai_rail_proposals`, D780).
 *
 * IT READS, for the whole firm: each lane's saved limit, how many negotiations are open in it, and the days since each
 * one's last recorded move. Numbers only: no client, title, price or term. No history of a lane is stored, so the
 * answer may not say how long a lane has been over its limit, or that it is getting better or worse.
 *
 * IT ANSWERS one entry per lane: a limit the lane's own write would take, or null, and a reason. Every number in a
 * reason is one it was given or the limit it suggests. One lane missing, unknown or wrong drops the whole answer.
 *
 * IT WRITES NO LIMIT. The person accepts, which fills the sheet's fields, and presses Save on each lane.
 */
import type { RunOptions } from './aiRouter';
import { AI_SURFACE } from './aiSurfaces';
import { reasonFrom } from './agents/capacityProposals';

export const LIMIT_DRAFT_PAGE = 'Partner · Negotiations';
export const LIMIT_DRAFT_OPTION = 'propose:lane-limits';
export const limitDraftRecord = (partnerId: number) => `partner:${partnerId}`;
/** The board's own threshold for a stalled negotiation. */
const STALLED_DAYS = 7;

export type LaneFacts = { limit: number | null; open: number; stalled: number; no_move_recorded: number; days_since_last_move: number[] };
export type LimitFacts = { stalled_after_days: number; lanes: Record<string, LaneFacts> };
export type LimitDraft = Record<string, { from: number | null; suggested_limit: number | null; reason: string }>;

export function limitFacts(lanes: readonly string[], limits: Record<string, number | null>, open: readonly { stage: string; days: number | null }[]): LimitFacts {
  return {
    stalled_after_days: STALLED_DAYS,
    lanes: Object.fromEntries(lanes.map((lane) => {
      const rows = open.filter((r) => r.stage === lane);
      const days = rows.map((r) => r.days).filter((d): d is number => d !== null).sort((a, b) => b - a);
      return [lane, { limit: limits[lane] ?? null, open: rows.length, stalled: days.filter((d) => d >= STALLED_DAYS).length, no_move_recorded: rows.length - days.length, days_since_last_move: days }];
    })),
  };
}

/** `valid` is the limit write's own rule. Null when any lane is missing, unknown or refused. */
export function limitDraftFrom(output: unknown, facts: LimitFacts, valid: (limit: unknown) => boolean): LimitDraft | null {
  let said: any;
  try { said = JSON.parse(String(output).replace(/^[^{]*/, '').replace(/[^}]*$/, ''))?.lanes; } catch { return null; }
  const lanes = Object.keys(facts.lanes);
  if (!said || typeof said !== 'object' || Object.keys(said).length !== lanes.length) return null;
  const draft: LimitDraft = {};
  for (const lane of lanes) {
    const limit = said[lane]?.suggested_limit;
    if (limit !== null && !valid(limit)) return null;
    const reason = reasonFrom(said[lane]?.reason, facts, limit === null ? [] : [limit]);
    if (!reason) return null;
    draft[lane] = { from: facts.lanes[lane].limit, suggested_limit: limit, reason };
  }
  return draft;
}

const SYSTEM = [
  'You suggest how many negotiations a services firm should have open at once in each stage of its pipeline. A person decides; you never save anything.',
  'For each lane you see the limit now (null means none), how many are open, how many had no recorded move for stalled_after_days days or more, how many have no move recorded, and the days since each last recorded move.',
  'You see today only. No history is stored, so never say how long a lane has been over its limit or that anything is rising, falling or usual.',
  'No recorded move does not mean the client went quiet: say "no recorded move", never "silent".',
  'Return one JSON object only: {"lanes":{"<lane>":{"suggested_limit":<whole number from 0, or null>,"reason":"…"}}}, with every lane given and no other.',
  'Use null when the numbers do not support a suggestion, and say why. To keep a limit, repeat it.',
  'Each reason is one plain sentence. Use only the numbers given.',
].join('\n');

export function limitDraftRun(userId: number, page: string, record: string, facts: LimitFacts): RunOptions {
  return {
    task: 'rail_reason', userId, temperature: 0, maxTokens: 700, surface: AI_SURFACE.partnerNegotiations,
    rail: { page, option: LIMIT_DRAFT_OPTION, record }, systemPrompt: SYSTEM,
    messages: [{ role: 'user' as const, content: JSON.stringify(facts) }],
  };
}
