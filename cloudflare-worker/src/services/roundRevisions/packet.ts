/**
 * D10647 part 5 (#10647): what a reviewer is shown and decides on, frozen when the revision is sent. Pure.
 *
 * A revision's terms never change, but what they add up to does: the cap table, the plan and the readiness list move on.
 * So the figures are copied when it is sent, and `moved` says whether the round would read differently now.
 */
import type { Terms } from './terms';

export type PacketGap = { label: string; holds_up: string };
export type Packet = {
  revision: number; terms: Terms;
  founders_before_pct: number | null;
  after: { founders_pct: number | null; pool_pct: number | null; new_investors_pct: number | null; fully_diluted_shares: number } | null;
  /** Why there is no figure after the round, and each term it waits for. */
  after_reason: string | null; missing: { key: string; name: string | null; sentence: string }[];
  horizon_months: number | null;
  gaps: { total: number; open: PacketGap[] };
};

type Unread = { state: 'unreadable'; reason: string };
type Side = { reason: string | null; figures: { founders: { pct: number | null }; pool_pct: number | null; new_investors_pct?: number | null; fully_diluted_shares: number } | null };
/** The parts of one revision's read that a packet copies. */
export type Read = {
  revision: number; terms: Terms | null; terms_reason: string | null;
  ownership: Unread | { state: 'ok'; before: Side; after: Side & { missing: { instrument_uid: string | null; name: string | null; term: string | null; state: string; sentence: string }[] } };
  uses: Unread | { state: string; horizon_months?: number | null };
  gaps: Unread | { state: 'ok'; items: { label: string; holds_up: string; state: string }[] };
};

/** The packet, or the reason there is none: a part that could not be read is never frozen as if it were blank. */
export function packetOf(d: Read): { ok: true; packet: Packet } | { ok: false; reason: string } {
  if (!d.terms) return { ok: false, reason: d.terms_reason ?? 'Its stored terms could not be read.' };
  const { ownership: o, uses, gaps } = d;
  if (o.state === 'unreadable') return { ok: false, reason: (o as Unread).reason };
  if (uses.state === 'unreadable') return { ok: false, reason: (uses as Unread).reason };
  if (gaps.state === 'unreadable') return { ok: false, reason: gaps.reason };
  const own = o as Exclude<Read['ownership'], Unread>, f = own.after.figures;
  return {
    ok: true,
    packet: {
      revision: d.revision, terms: d.terms, founders_before_pct: own.before.figures?.founders.pct ?? null,
      after: f && { founders_pct: f.founders.pct, pool_pct: f.pool_pct, new_investors_pct: f.new_investors_pct ?? null, fully_diluted_shares: f.fully_diluted_shares },
      after_reason: f ? null : own.after.reason, missing: own.after.missing.map((m) => ({ key: `${m.instrument_uid} ${m.term} ${m.state}`, name: m.name, sentence: m.sentence })),
      horizon_months: (uses as { horizon_months?: number | null }).horizon_months ?? null,
      gaps: { total: gaps.items.length, open: gaps.items.filter((g) => g.state !== 'done').map((g) => ({ label: g.label, holds_up: g.holds_up })) },
    },
  };
}

/** A stored packet, or null when it cannot be read. */
export function readPacket(raw: string | null): Packet | null {
  try {
    const p = JSON.parse(raw ?? '');
    return p && typeof p === 'object' && p.terms && Array.isArray(p.missing) && Array.isArray(p.gaps?.open) ? p as Packet : null;
  } catch { return null; }
}

/** The figures a decision rests on. Closing a readiness gap meanwhile is progress, not another round, so gaps are left out, and so is the wording of a reason. */
const basis = (p: Packet) => JSON.stringify([p.founders_before_pct, p.after && [p.after.founders_pct, p.after.pool_pct, p.after.new_investors_pct, p.after.fully_diluted_shares], p.missing.map((m) => m.key).sort(), p.horizon_months]);
export const moved = (then: Packet, now: Packet) => basis(then) !== basis(now);
