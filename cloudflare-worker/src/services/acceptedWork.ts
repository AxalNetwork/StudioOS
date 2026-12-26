/**
 * D10615 (#10615): did a venture receive a usable result, and did it come back? The Accepted work view of
 * GET /api/admin/hq/analytics, counted from the dated verdicts on decision packets (#10613) and never from page views.
 *
 * Nothing is written here. A snapshot is a cutoff (a UTC midnight) plus the rules version. Each Monday's is stored by
 * `services/acceptedWorkRecords.ts` and answers as it was stored; any other day is counted when it is asked for. What
 * changed later is a correction recorded against the stored snapshot, which itself stays as it was.
 *
 * An account here is the founder who sent the packet. Its day 0 is the moment its first version was frozen. Every window
 * is half-open. One that has not ended at the cutoff is immature: left out of the denominator, never counted as no.
 *
 * What leaves is cohort weeks, counts, dates and reasons. No account id, name, venture, title or reason text.
 */
import type { Env } from '../types';
import { packetFactsBetween, type PacketFact } from './researchPackets';
import { msOf } from './firstOutputCohort';
import { mondayOf } from './personaSegments';
import { WHY, corrections, followUps, latestStored, storedSnapshot } from './acceptedWorkRecords';

export const RULES_VERSION = 1;
export const COHORT_WEEKS = 26;
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
const day = (ms: number) => iso(ms).slice(0, 10);
export const snapshotId = (cutoffMs: number) => `AW${RULES_VERSION}-${day(cutoffMs)}`;

const NO_MINUTES = 'A reviewer can write their minutes with a decision. A packet with a decision that has none is left out of the median.';
const NO_MACHINE = 'No record ties machine time to a packet.';
const NO_FOLLOW_UP = 'No follow-up answer is recorded for this cohort, so no account is counted as yes, no or unknown.';
const NOT_YET = 'No account in this cohort has reached day 14, so none has been asked yet.';
/** Follow-up is asked from day 14, and the window closes 28 days later. */
export const FOLLOW_UP_DAYS: [number, number] = [14, 42];
const NO_PURCHASES = 'No record holds what an institutional buyer was offered and decided.';
const NO_TEST_MARK = 'Counted by the admin role. No record marks a test account, so one held by a founder is not excluded.';
const NO_ENROLMENT = 'An account joins a cohort with its first request, and no record names one that withdrew before it.';
const NO_BUYER_MARK = 'No record marks an account as an institutional buyer.';

/** `YYYY-MM-DD`, a real day, no later than today: the UTC midnight it names. */
export function parseCutoff(raw: string | undefined, nowMs: number): number | null {
  const latest = Math.floor(nowMs / DAY) * DAY;
  if (raw === undefined || raw === '') return latest;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const ms = Date.parse(`${raw}T00:00:00Z`);
  return Number.isFinite(ms) && day(ms) === raw && ms <= latest ? ms : null;
}

/** The median of what was recorded, with how many were not. A missing observation is never a zero. */
export function medianOf(values: (number | null)[]): { median: number | null; missing: number } {
  const seen = values.filter((v): v is number => v !== null).sort((a, b) => a - b);
  const mid = seen.length >> 1;
  const median = !seen.length ? null : seen.length % 2 ? seen[mid] : (seen[mid - 1] + seen[mid]) / 2;
  return { median, missing: values.length - seen.length };
}

export type FollowUp = { asked: number; yes: number; no: number; window_closes_utc: string };
/** All three counts always show. The rate is withheld while any answer is unknown. */
export function continuationOf(f: FollowUp | null, reason = NO_FOLLOW_UP) {
  if (!f) return { recorded: false as const, reason };
  const answered = f.yes + f.no;
  const unknown = f.asked - answered;
  return { recorded: true as const, yes: f.yes, no: f.no, unknown, answered, asked: f.asked, window_closes_utc: f.window_closes_utc,
    rate: unknown === 0 && f.asked > 0 ? { numerator: f.yes, denominator: f.asked } : null };
}

export type FollowUpFact = { account_id: number; answer: 'yes' | 'no' | 'unknown'; recorded_at: string };

type Verdict = { version: number; kind: string; at: number; reopened: number; minutes: number | null };
type Packet = { frozen: { version: number; at: number }[]; verdicts: Verdict[] };
type Account = { id: number; role: string; t0: number; packets: Map<number, Packet> };

function accountsAt(facts: PacketFact[], cutoff: number): Account[] {
  const by = new Map<number, Account>();
  for (const f of facts) {
    const at = msOf(f.frozen_at);
    if (!(at < cutoff)) continue;
    const a = by.get(f.account_id) ?? by.set(f.account_id, { id: f.account_id, role: f.account_role, t0: at, packets: new Map() }).get(f.account_id)!;
    a.t0 = Math.min(a.t0, at);
    const p = a.packets.get(f.packet_id) ?? a.packets.set(f.packet_id, { frozen: [], verdicts: [] }).get(f.packet_id)!;
    if (!p.frozen.some((x) => x.version === f.version)) p.frozen.push({ version: f.version, at });
    const decided = f.decided_at === null ? NaN : msOf(f.decided_at);
    if (f.decision_kind && decided < cutoff) p.verdicts.push({ version: f.version, kind: f.decision_kind, at: decided, reopened: f.reopened_at === null ? Infinity : msOf(f.reopened_at), minutes: f.review_minutes });
  }
  return [...by.values()];
}

/**
 * Every cohort's counts at `cutoff`, with the reopenings and follow-up answers known before `known`. The two differ only
 * when a snapshot is counted again to see what was recorded later.
 */
export function foldAcceptedWork(facts: PacketFact[], cutoff: number, known = cutoff, answers: FollowUpFact[] = []) {
  const said = new Map<number, FollowUpFact['answer']>();
  for (const a of answers) if (msOf(a.recorded_at) < known) said.set(a.account_id, a.answer);
  const cohorts = new Map<string, Account[]>();
  for (const a of accountsAt(facts, cutoff)) {
    const id = mondayOf(a.t0);
    (cohorts.get(id) ?? cohorts.set(id, []).get(id)!).push(a);
  }
  return [...cohorts].sort(([x], [y]) => (x < y ? 1 : -1)).map(([id, all]) => {
    const staff = all.filter((a) => a.role === 'admin').length;
    const accounts = all.filter((a) => a.role === 'founder');
    const measure = (from: number, to: number) => ({ window_days: [from, to] as [number, number], numerator: 0, denominator: 0, immature: 0, first_mature_on: null as string | null });
    const first = measure(0, 7);
    const second = measure(7, 14);
    const verdict = { within_days: 7, completed: 0, mature_requests: 0, immature: 0 };
    let accepted = 0; let collapsed = 0; let open = 0; let rework = 0; let windowOpen = false;
    // The reviewer's minutes on each packet with a verdict, over all its verdicts. One blank leaves the packet unknown.
    const minutes: (number | null)[] = [];
    for (const a of accounts) {
      const wins: { packet: Packet; at: number }[] = [];
      for (const packet of a.packets.values()) {
        const asked = Math.min(...packet.frozen.map((f) => f.at));
        if (asked + 7 * DAY <= cutoff) {
          verdict.mature_requests += 1;
          if (packet.verdicts.some((v) => v.at < asked + 7 * DAY)) verdict.completed += 1;
        } else verdict.immature += 1;
        const standing = packet.verdicts.filter((v) => !(v.reopened < known));
        const latest = Math.max(...packet.frozen.map((f) => f.version));
        if (!standing.some((v) => v.version === latest)) open += 1;
        if (packet.verdicts.length) {
          minutes.push(packet.verdicts.reduce<number | null>((n, v) => (n === null || v.minutes === null ? null : n + v.minutes), 0));
          if (packet.verdicts.some((v) => v.kind === 'return')) rework += 1;
        }
        const at = Math.min(...standing.filter((v) => v.kind === 'accept').map((v) => v.at));
        if (Number.isFinite(at)) wins.push({ packet, at });
      }
      for (const w of wins.filter((x) => x.at < a.t0 + 14 * DAY)) {
        accepted += 1;
        collapsed += w.packet.frozen.filter((f) => f.at <= w.at).length - 1;
      }
      const early = wins.some((w) => w.at < a.t0 + 7 * DAY);
      const later = wins.some((w) => w.at >= a.t0 + 7 * DAY && w.at < a.t0 + 14 * DAY);
      for (const [m, hit] of [[first, early], [second, early && later]] as const) {
        const end = a.t0 + m.window_days[1] * DAY;
        if (end <= cutoff) { m.denominator += 1; if (hit) m.numerator += 1; continue; }
        m.immature += 1;
        // The first UTC-midnight cutoff at which this account counts.
        const on = day(Math.ceil(end / DAY) * DAY);
        if (m.first_mature_on === null || on < m.first_mature_on) m.first_mature_on = on;
      }
      if (a.t0 + 14 * DAY > cutoff) windowOpen = true;
    }
    const human = medianOf(minutes);
    const asked = accounts.filter((a) => a.t0 + FOLLOW_UP_DAYS[0] * DAY <= cutoff);
    const answered = (answer: string) => asked.filter((a) => said.get(a.id) === answer).length;
    const followUp = asked.some((a) => said.has(a.id)) ? { asked: asked.length, yes: answered('yes'), no: answered('no'),
      window_closes_utc: iso(Math.ceil((Math.max(...asked.map((a) => a.t0)) + FOLLOW_UP_DAYS[1] * DAY) / DAY) * DAY) } : null;
    const other = all.length - staff - accounts.length;
    return {
      id, population: 'founder' as const, accounts: accounts.length, excluded: all.length - accounts.length,
      accepted_packets: accepted, resubmissions_collapsed: collapsed, window_open: windowOpen,
      first_acceptance: first, different_packet: second, verdict,
      review: { open, reviews: minutes.length, rework, median_human_min: human.median, human_missing: human.missing, human_reason: NO_MINUTES, median_machine_min: null, machine_reason: NO_MACHINE },
      continuation: continuationOf(followUp, asked.length ? NO_FOLLOW_UP : NOT_YET),
      exclusions: [
        { reason: 'staff', label: 'Staff account', count: staff, note: NO_TEST_MARK },
        { reason: 'not_founder', label: 'Not a founder account', count: other, note: 'Investors, partners, advisors and accounts still choosing a role.' },
        { reason: 'withdrew', label: 'Withdrew before a first request', count: null, note: NO_ENROLMENT },
        { reason: 'institutional', label: 'Institutional buyer, counted under Purchase decisions', count: null, note: NO_BUYER_MARK },
      ],
    };
  });
}
export type CohortFigures = ReturnType<typeof foldAcceptedWork>[number];

/** A count, over its denominator when it has one. Null when nothing was recorded. */
export type Figure = { value: number | null; of: number | null };
/** The figures a correction can name. A cohort with no account left counts none. */
export function figuresOf(c: CohortFigures | undefined): Record<string, Figure> {
  const over = (m?: { numerator: number; denominator: number }) => ({ value: m?.numerator ?? 0, of: m?.denominator ?? 0 });
  const back = (key: 'yes' | 'no') => (c?.continuation.recorded ? { value: c.continuation[key], of: c.continuation.asked } : { value: null, of: null });
  return {
    'Open requests': { value: c?.review.open ?? 0, of: null },
    'Median human review': { value: c?.review.median_human_min ?? null, of: null },
    'Reviews with rework': { value: c?.review.rework ?? 0, of: c?.review.reviews ?? 0 },
    'Accepted packets': { value: c?.accepted_packets ?? 0, of: null },
    'First acceptance': over(c?.first_acceptance),
    'Different packet': over(c?.different_packet),
    'Verdict in 7 days': { value: c?.verdict.completed ?? 0, of: c?.verdict.mature_requests ?? 0 },
    'Came back, yes': back('yes'),
    'Came back, no': back('no'),
  };
}

/** The first Monday whose cohort is listed at `cutoff`. */
export const windowStart = (cutoff: number) => Date.parse(`${mondayOf(cutoff)}T00:00:00Z`) - COHORT_WEEKS * 7 * DAY;

const LIMITS = [
  'This deployment\'s own database only. A branch keeps its own packets, and none of them is counted here.',
  'Each Monday\'s counts are stored and stay as they were. Any other day is counted from today\'s rows, so a changed role or a deleted account can move it.',
  `Cohorts whose first request is older than ${COHORT_WEEKS} weeks are not listed.`,
];

/** Null: a cohort was asked for that this snapshot does not hold. */
export async function acceptedWork(env: Env, cutoff: number, nowMs: number, wanted: string[]) {
  const latest = Math.floor(nowMs / DAY) * DAY;
  const snapshot = { id: snapshotId(cutoff), cutoff_utc: iso(cutoff), rules_version: RULES_VERSION, stored_at: null as string | null, stale: cutoff < latest,
    latest: { id: snapshotId(latest), cutoff: day(latest) }, latest_stored: null as { id: string; cutoff: string } | null };
  let all: CohortFigures[];
  let changed: Awaited<ReturnType<typeof corrections>>;
  try {
    const stored = await storedSnapshot(env, day(cutoff));
    const [newest, rows, counted] = await Promise.all([latestStored(env, day(latest)), corrections(env, day(cutoff)),
      stored ? stored.cohorts : Promise.all([packetFactsBetween(env, iso(windowStart(cutoff)), iso(cutoff)), followUps(env)]).then(([facts, answers]) => foldAcceptedWork(facts, cutoff, cutoff, answers))]);
    all = counted;
    changed = rows;
    snapshot.stored_at = stored ? iso(msOf(stored.stored_at)) : null;
    if (newest) snapshot.latest_stored = { id: snapshotId(Date.parse(`${newest}T00:00:00Z`)), cutoff: newest };
  } catch (e) {
    const altered = (e as Error)?.message === 'accepted_work_snapshot_changed';
    return { available: false as const, unreadable: true as const, snapshot,
      reason: altered ? 'The stored snapshot no longer matches its fingerprint, so its counts are not shown.' : 'The dated verdicts could not be read from the database.' };
  }
  if (wanted.some((id) => !all.some((c) => c.id === id))) return null;
  const withAccounts = all.filter((c) => c.accounts > 0);
  const compared = wanted.length ? wanted : (withAccounts.length ? withAccounts : all).slice(0, 2).map((c) => c.id);
  return {
    available: true as const,
    snapshot,
    cohorts: all.map((c) => ({ id: c.id, population: c.population, accounts: c.accounts })),
    compared: compared.map((id) => all.find((c) => c.id === id)!),
    revisions: changed.filter((r) => compared.includes(r.cohort)).map((r) => ({ recorded_on: r.recorded_on, cohort: r.cohort, measure: r.measure,
      snapshot: snapshotId(Date.parse(`${r.cutoff}T00:00:00Z`)), cutoff: r.cutoff, was: { value: r.was_value, of: r.was_of }, now: { value: r.now_value, of: r.now_of }, why: WHY[r.why] })),
    follow_up_window: { days: FOLLOW_UP_DAYS },
    purchases: { recorded: false as const, population: 'institutional' as const, reason: NO_PURCHASES },
    limits: LIMITS,
  };
}
