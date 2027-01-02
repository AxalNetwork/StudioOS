/**
 * D10615 part 5 (#10615, canvas HQA-12 to HQA-18): what the Follow-up answers page reads. Which founder accounts have
 * reached day 14, what each has said, what it has sent since, and Eadwyn's draft of the question.
 *
 * SUPER ADMIN ONLY, and the one place in HQ Analytics that names an account and its venture (the owner's answer to Q2).
 * `services/acceptedWorkRecords.ts` writes an answer; nothing here does. Packets sent since day 14 are shown to help
 * the Super Admin ask. They never choose an answer.
 *
 * The draft sends the model dates and nothing else: no name, venture, title or reason. The greeting is added here.
 */
import type { Env, User } from '../types';
import { quoteRun, run, type RailContext } from './aiRouter';
import { AI_SURFACE } from './aiSurfaces';
import { mondayOf } from './personaSegments';
import { msOf } from './firstOutputCohort';
import { COHORT_WEEKS, FOLLOW_UP_DAYS, windowStart } from './acceptedWork';
import type { Answer } from './acceptedWorkRecords';

const DAY = 86_400_000;
const WEEK = 7 * DAY;
const iso = (ms: number) => new Date(ms).toISOString();
const day = (ms: number) => iso(ms).slice(0, 10);
const monday = (ms: number) => Date.parse(`${mondayOf(ms)}T00:00:00Z`);
/** The first weekly snapshot that can know of something recorded at `ms`: a snapshot counts what came before it. */
export const nextSnapshot = (ms: number) => monday(ms) + WEEK;
const all = async <T>(stmt: D1PreparedStatement) => ((await stmt.all<T>()).results ?? []) as T[];

function groupBy<K, T>(items: T[], keyOf: (item: T) => K): Map<K, T[]> {
  const by = new Map<K, T[]>();
  for (const item of items) { const k = keyOf(item); (by.get(k) ?? by.set(k, []).get(k)!).push(item); }
  return by;
}

type PacketRow = { account_id: number; name: string | null; founder_id: number | null; sent_at: string };
type AnswerRow = { account_id: number; answer: Answer; recorded_at: string; recorded_by: number | null; by_name: string | null };
type VentureRow = { founder_id: number; name: string | null };

export type Said = { answer: Answer; recorded_at: string; by: string | null; by_you: boolean };
export type FollowUpAccount = {
  id: number; name: string | null; ventures: string[]; first_request_at: string; day14_at: string; reached: boolean;
  packets_since: number; latest_packet_at: string | null; latest: Said | null;
};
export type FollowUpCohort = { id: string; window_closes_utc: string | null; closed: boolean; asked: number; answered: number; accounts: FollowUpAccount[] };

const said = (r: AnswerRow, viewer: number): Said => ({ answer: r.answer, recorded_at: iso(msOf(r.recorded_at)), by: r.by_name, by_you: r.recorded_by === viewer });

/** One account from the first version of each of its packets. A resubmission is not new work, so it is not counted. */
function accountOf(rows: PacketRow[], answers: AnswerRow[], ventures: VentureRow[], nowMs: number, viewer: number): FollowUpAccount {
  const sent = rows.map((r) => msOf(r.sent_at)).sort((a, b) => a - b);
  const day14 = sent[0] + FOLLOW_UP_DAYS[0] * DAY;
  const since = sent.filter((at) => at >= day14);
  const [who] = rows;
  const last = answers.at(-1);
  return {
    id: who.account_id, name: who.name,
    ventures: who.founder_id === null ? [] : ventures.filter((v) => v.founder_id === who.founder_id && v.name).map((v) => v.name!),
    first_request_at: iso(sent[0]), day14_at: iso(day14), reached: day14 <= nowMs,
    packets_since: since.length, latest_packet_at: since.length ? iso(since.at(-1)!) : null,
    latest: last ? said(last, viewer) : null,
  };
}

const settled = (a: FollowUpAccount) => a.latest !== null && a.latest.answer !== 'unknown';

/** Every founder account in the cohorts the next snapshot will hold, newest cohort first, oldest request first in each. */
export async function followUpCohorts(env: Env, nowMs: number, viewer: number): Promise<FollowUpCohort[]> {
  const from = iso(windowStart(nextSnapshot(nowMs)));
  const [packets, answers, ventures] = await Promise.all([
    all<PacketRow>(env.DB.prepare(`SELECT p.owner_user_id AS account_id, u.name, u.founder_id, MIN(datetime(v.frozen_at)) AS sent_at
        FROM research_packet_versions v JOIN research_packets k ON k.id = v.packet_id JOIN research_projects p ON p.id = k.project_id
        JOIN users u ON u.id = p.owner_user_id AND u.role = 'founder' GROUP BY k.id ORDER BY sent_at, k.id`)),
    all<AnswerRow>(env.DB.prepare(`SELECT f.account_user_id AS account_id, f.answer, f.recorded_at, f.recorded_by, b.name AS by_name
        FROM hq_account_follow_ups f LEFT JOIN users b ON b.id = f.recorded_by ORDER BY f.id`)),
    all<VentureRow>(env.DB.prepare(`SELECT j.founder_id, j.name FROM projects j WHERE j.deleted_at IS NULL AND j.founder_id IN
        (SELECT u.founder_id FROM users u JOIN research_projects p ON p.owner_user_id = u.id JOIN research_packets k ON k.project_id = p.id WHERE u.role = 'founder') ORDER BY j.id`)),
  ]);
  const byAccount = groupBy(packets, (r) => r.account_id);
  const saidBy = groupBy(answers, (r) => r.account_id);
  const accounts = [...byAccount].map(([id, rows]) => accountOf(rows, saidBy.get(id) ?? [], ventures, nowMs, viewer)).filter((a) => a.first_request_at >= from);
  return [...groupBy(accounts, (a) => mondayOf(Date.parse(a.first_request_at)))].sort(([x], [y]) => (x < y ? 1 : -1)).map(([id, members]) => {
    const asked = members.filter((a) => a.reached);
    // The same day the Accepted work tab names: 42 days after the last first request asked about, at the next midnight.
    const closes = asked.length ? Math.ceil((Math.max(...asked.map((a) => Date.parse(a.first_request_at))) + FOLLOW_UP_DAYS[1] * DAY) / DAY) * DAY : null;
    return { id, window_closes_utc: closes === null ? null : iso(closes), closed: closes !== null && closes <= nowMs, asked: asked.length, answered: asked.filter(settled).length, accounts: members };
  });
}

/** How many accounts still need a yes or a no. The Accepted work tab shows this number and no name. */
export const toAnswer = (cohorts: FollowUpCohort[]) => cohorts.reduce((n, c) => n + c.asked - c.answered, 0);

export type AnswerSpan = Said & { counts: { first: string; last: string | null } | null };
/**
 * The weekly snapshots each answer counts in, newest answer first. One replaced before the next Monday counts in none,
 * and none counts once its cohort is older than the weeks a snapshot holds.
 */
export function spansOf(answers: Said[], cohort: string): AnswerSpan[] {
  const end = Date.parse(`${cohort}T00:00:00Z`) + COHORT_WEEKS * WEEK;
  return answers.map((a, i) => {
    const first = nextSnapshot(Date.parse(a.recorded_at));
    const replaced = answers[i + 1];
    const last = replaced ? Math.min(nextSnapshot(Date.parse(replaced.recorded_at)) - WEEK, end) : null;
    return { ...a, counts: first > end || (last !== null && last < first) ? null : { first: day(first), last: last === null ? null : day(last) } };
  }).reverse();
}

export type OneAccount = { account: FollowUpAccount; cohort: string; first_accepted_at: string | null; answers: AnswerSpan[] };
/** One founder account and every answer about it, or null when no founder with a request for review has this id. */
export async function followUpAccount(env: Env, accountId: number, nowMs: number, viewer: number): Promise<OneAccount | null> {
  const rows = await all<PacketRow>(env.DB.prepare(`SELECT p.owner_user_id AS account_id, u.name, u.founder_id, MIN(datetime(v.frozen_at)) AS sent_at
      FROM research_packet_versions v JOIN research_packets k ON k.id = v.packet_id JOIN research_projects p ON p.id = k.project_id
      JOIN users u ON u.id = p.owner_user_id AND u.role = 'founder' WHERE p.owner_user_id = ? GROUP BY k.id ORDER BY sent_at, k.id`).bind(accountId));
  if (!rows.length) return null;
  const [answers, ventures, accepted] = await Promise.all([
    all<AnswerRow>(env.DB.prepare(`SELECT f.account_user_id AS account_id, f.answer, f.recorded_at, f.recorded_by, b.name AS by_name
        FROM hq_account_follow_ups f LEFT JOIN users b ON b.id = f.recorded_by WHERE f.account_user_id = ? ORDER BY f.id`).bind(accountId)),
    all<VentureRow>(env.DB.prepare('SELECT founder_id, name FROM projects WHERE founder_id = ? AND deleted_at IS NULL ORDER BY id').bind(rows[0].founder_id)),
    env.DB.prepare(`SELECT MIN(datetime(d.recorded_at)) AS at FROM research_packet_decisions d JOIN research_packets k ON k.id = d.packet_id
        JOIN research_projects p ON p.id = k.project_id LEFT JOIN research_packet_reopenings o ON o.decision_id = d.id
       WHERE p.owner_user_id = ? AND d.kind = 'accept' AND o.id IS NULL`).bind(accountId).first<{ at: string | null }>(),
  ]);
  const account = accountOf(rows, answers, ventures, nowMs, viewer);
  const cohort = mondayOf(Date.parse(account.first_request_at));
  return { account, cohort, first_accepted_at: accepted?.at ? iso(msOf(accepted.at)) : null, answers: spansOf(answers.map((r) => said(r, viewer)), cohort) };
}

/* ------------------------------------------------------------ Eadwyn's draft */

const SYSTEM = [
  'You draft one short question that a studio operator sends to a founder, asking whether the founder came back to StudioOS for another piece of work.',
  'Two to four sentences, plain text, no greeting and no sign-off. Say that a yes or no is enough, and ask what got in the way if the answer is no.',
  'Use only the facts given. Never invent a figure, a name, a date, a promise or a quote. Never say or guess whether they came back.',
  'Reply with JSON only: {"text": "..."}.',
].join(' ');

/** The dates the model is given. Names, ventures and packet titles are never in it. */
export const questionFacts = (one: OneAccount) => [
  `First request for review sent on: ${one.account.first_request_at.slice(0, 10)}`,
  one.first_accepted_at ? `First packet accepted on: ${one.first_accepted_at.slice(0, 10)}` : 'No packet of theirs is recorded as accepted.',
  `Asking about the time since: ${one.account.day14_at.slice(0, 10)}`,
].join('\n');

/** The `text` of the model's JSON reply, or null. Read here: the introductions' parser would link this route to members' mail and bank code (D752). */
function questionOf(output: unknown): string | null {
  const raw = String(output ?? '');
  const start = raw.indexOf('{'), end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const text: unknown = JSON.parse(raw.slice(start, end + 1))?.text;
    return typeof text === 'string' && text.trim() ? text.trim().slice(0, 1000) : null;
  } catch { return null; }
}

export type QuestionResult =
  | { ok: true; estimate: { hold_microusd: number; model: string } }
  | { ok: true; draft: { text: string; proposal: true; model: string | null } }
  | { ok: false; refusal: string | null; error?: string };

/** The quote, or the run. Nothing is stored and nothing is sent. */
export async function draftQuestion(env: Env, user: User, one: OneAccount, rail: RailContext, estimate: boolean): Promise<QuestionResult> {
  const opts = {
    task: 'mail_draft' as const, userId: Number(user.id), maxTokens: 300,
    messages: [{ role: 'system' as const, content: SYSTEM }, { role: 'user' as const, content: questionFacts(one) }],
  };
  if (estimate) {
    const q = await quoteRun(env, { ...opts, surface: AI_SURFACE.hqFollowUps, rail });
    return q.ok ? { ok: true, estimate: { hold_microusd: q.hold_microusd, model: q.model } } : { ok: false, refusal: q.refusal, error: q.error };
  }
  const out = await run(env, { ...opts, surface: AI_SURFACE.hqFollowUps, rail });
  if (out.refusal || !out.ok) return { ok: false, refusal: out.refusal ?? null, error: out.error };
  const text = questionOf(out.output);
  if (!text) return { ok: false, refusal: null };
  return { ok: true, draft: { text: `${one.account.name ? `Hello ${one.account.name},` : 'Hello,'} ${text}`, proposal: true, model: out.usage?.model ?? null } };
}
