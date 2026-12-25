/**
 * D10615 (#10615): did a venture receive a usable result, and did it come back? The Accepted work view of
 * GET /api/admin/hq/analytics, counted from the dated verdicts on decision packets (#10613) and never from page views.
 *
 * Nothing is written. A snapshot is a cutoff (a UTC midnight) plus the rules version, so the same cutoff reads the same
 * dated rows. A verdict reopened after a snapshot leaves that snapshot as it was and is listed as a revision against it.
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

export const RULES_VERSION = 1;
export const COHORT_WEEKS = 26;
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
const day = (ms: number) => iso(ms).slice(0, 10);
export const snapshotId = (cutoffMs: number) => `AW${RULES_VERSION}-${day(cutoffMs)}`;

const NO_MINUTES = 'No record holds how long a reviewer spent. The minutes on a packet are the sender\'s own work, so they are not used here.';
const NO_MACHINE = 'No record ties machine time to a packet.';
const NO_FOLLOW_UP = 'No record holds a follow-up answer, so no account can be counted as yes, no or unknown.';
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
export function continuationOf(f: FollowUp | null) {
  if (!f) return { recorded: false as const, reason: NO_FOLLOW_UP };
  const answered = f.yes + f.no;
  const unknown = f.asked - answered;
  return { recorded: true as const, yes: f.yes, no: f.no, unknown, answered, asked: f.asked, window_closes_utc: f.window_closes_utc,
    rate: unknown === 0 && f.asked > 0 ? { numerator: f.yes, denominator: f.asked } : null };
}

type Verdict = { version: number; kind: string; at: number; reopened: number };
type Packet = { frozen: { version: number; at: number }[]; verdicts: Verdict[] };
type Account = { role: string; t0: number; packets: Map<number, Packet> };

function accountsAt(facts: PacketFact[], cutoff: number): Account[] {
  const by = new Map<number, Account>();
  for (const f of facts) {
    const at = msOf(f.frozen_at);
    if (!(at < cutoff)) continue;
    const a = by.get(f.account_id) ?? by.set(f.account_id, { role: f.account_role, t0: at, packets: new Map() }).get(f.account_id)!;
    a.t0 = Math.min(a.t0, at);
    const p = a.packets.get(f.packet_id) ?? a.packets.set(f.packet_id, { frozen: [], verdicts: [] }).get(f.packet_id)!;
    if (!p.frozen.some((x) => x.version === f.version)) p.frozen.push({ version: f.version, at });
    const decided = f.decided_at === null ? NaN : msOf(f.decided_at);
    if (f.decision_kind && decided < cutoff) p.verdicts.push({ version: f.version, kind: f.decision_kind, at: decided, reopened: f.reopened_at === null ? Infinity : msOf(f.reopened_at) });
  }
  return [...by.values()];
}

/**
 * Every cohort's counts at `cutoff`, with reopenings known before `known`. The two differ only when a snapshot is counted
 * again to see what a later correction changed.
 */
export function foldAcceptedWork(facts: PacketFact[], cutoff: number, known = cutoff) {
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
    let accepted = 0; let collapsed = 0; let open = 0; let rework = 0; let reviews = 0; let windowOpen = false;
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
        if (packet.verdicts.length) { reviews += 1; if (packet.verdicts.some((v) => v.kind === 'return')) rework += 1; }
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
    const human = medianOf(Array<number | null>(reviews).fill(null));
    const other = all.length - staff - accounts.length;
    return {
      id, population: 'founder' as const, accounts: accounts.length, excluded: all.length - accounts.length,
      accepted_packets: accepted, resubmissions_collapsed: collapsed, window_open: windowOpen,
      first_acceptance: first, different_packet: second, verdict,
      review: { open, reviews, rework, median_human_min: human.median, human_missing: human.missing, human_reason: NO_MINUTES, median_machine_min: null, machine_reason: NO_MACHINE },
      continuation: continuationOf(null),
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

const REVISED: [string, (c: CohortFigures) => { value: number; of: number | null }][] = [
  ['Accepted packets', (c) => ({ value: c.accepted_packets, of: null })],
  ['First acceptance', (c) => ({ value: c.first_acceptance.numerator, of: c.first_acceptance.denominator })],
  ['Different packet', (c) => ({ value: c.different_packet.numerator, of: c.different_packet.denominator })],
];

/**
 * What a verdict reopened later changed in the last snapshot before it. The snapshot is counted twice at its own cutoff,
 * without and with that day's reopenings; each figure that differs is one line. The snapshot is not rewritten.
 */
export function revisionsOf(facts: PacketFact[], cutoff: number) {
  const days = [...new Set(facts.map((f) => (f.reopened_at === null ? NaN : msOf(f.reopened_at))).filter((t) => t < cutoff)
    .map((t) => Math.floor(t / DAY) * DAY))].sort((a, b) => b - a);
  return days.flatMap((snap) => {
    const before = new Map(foldAcceptedWork(facts, snap).map((c) => [c.id, c]));
    return foldAcceptedWork(facts, snap, snap + DAY).flatMap((now) => REVISED.flatMap(([measure, read]) => {
      const a = read(before.get(now.id)!); const b = read(now);
      return a.value === b.value ? [] : [{ recorded_on: day(snap), cohort: now.id, measure, snapshot: snapshotId(snap), was: a, now: b,
        why: 'A reviewer\'s accept was reopened after this snapshot.' }];
    }));
  });
}

const LIMITS = [
  'This deployment\'s own database only. A branch keeps its own packets, and none of them is counted here.',
  'Roles are read as they are now, and a deleted account leaves every count, so an old cutoff can read lower than it once did.',
  `Cohorts whose first request is older than ${COHORT_WEEKS} weeks are not listed.`,
];

/** Null: a cohort was asked for that this snapshot does not hold. */
export async function acceptedWork(env: Env, cutoff: number, nowMs: number, wanted: string[]) {
  const latest = Math.floor(nowMs / DAY) * DAY;
  const snapshot = { id: snapshotId(cutoff), cutoff_utc: iso(cutoff), rules_version: RULES_VERSION, stale: cutoff < latest,
    latest: { id: snapshotId(latest), cutoff: day(latest) } };
  const from = Date.parse(`${mondayOf(cutoff)}T00:00:00Z`) - COHORT_WEEKS * 7 * DAY;
  let facts: PacketFact[];
  try {
    facts = await packetFactsBetween(env, iso(from), iso(cutoff));
  } catch {
    return { available: false as const, unreadable: true as const, reason: 'The dated verdicts could not be read from the database.', snapshot };
  }
  const all = foldAcceptedWork(facts, cutoff);
  if (wanted.some((id) => !all.some((c) => c.id === id))) return null;
  const withAccounts = all.filter((c) => c.accounts > 0);
  const compared = wanted.length ? wanted : (withAccounts.length ? withAccounts : all).slice(0, 2).map((c) => c.id);
  return {
    available: true as const,
    snapshot,
    cohorts: all.map((c) => ({ id: c.id, population: c.population, accounts: c.accounts })),
    compared: compared.map((id) => all.find((c) => c.id === id)!),
    revisions: revisionsOf(facts, cutoff).filter((r) => compared.includes(r.cohort)),
    follow_up_window: { recorded: false as const, reason: NO_FOLLOW_UP },
    purchases: { recorded: false as const, population: 'institutional' as const, reason: NO_PURCHASES },
    limits: LIMITS,
  };
}
