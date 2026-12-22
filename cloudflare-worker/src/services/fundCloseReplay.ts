/**
 * D10653 (#10653) — the replay check of a fund period close: the fund's own
 * recorded events applied one at a time, in recorded order, reversed, and with
 * every event sent twice. Pure: no database and no clock.
 *
 * An event is applied by its `uid` once, whenever it arrives, and takes effect
 * by its own date, so the order of arrival changes nothing. A withdrawal may
 * arrive before the call it withdraws. A price is chosen by D4644's order
 * (date, then when it was recorded, then id), never by arrival.
 */
export type CloseEvent =
  | { uid: string; id: number; kind: 'call' | 'legacy_call'; ref: string; date: string; cents: number }
  | { uid: string; id: number; kind: 'withdrawal'; ref: string; date: string }
  | { uid: string; id: number; kind: 'receipt'; date: string; cents: number }
  | { uid: string; id: number; kind: 'distribution'; ref: string; date: string; cents: number }
  | { uid: string; id: number; kind: 'position'; ref: string; date: string }
  | { uid: string; id: number; kind: 'price'; ref: string; date: string; cents: number; recorded: string };

export type EventKind = CloseEvent['kind'];
/** The last event of each kind a frozen close had read, by id. A later one is not part of it. */
export type HighWater = Record<EventKind, number>;
export type Balances = { called: number; received: number; distributed: number; distributions: number; nav: number | null };
export const BALANCE_KEYS = ['called', 'received', 'distributed', 'distributions', 'nav'] as const;

export function highWaterOf(events: readonly CloseEvent[]): HighWater {
  const top: HighWater = { call: 0, legacy_call: 0, withdrawal: 0, receipt: 0, distribution: 0, position: 0, price: 0 };
  for (const e of events) if (e.id > top[e.kind]) top[e.kind] = e.id;
  return top;
}

type State = {
  seen: Set<string>;
  calls: Map<string, { date: string; cents: number }>;
  withdrawn: Map<string, string>;
  receipts: Array<{ date: string; cents: number }>;
  distributions: Array<{ ref: string; date: string; cents: number }>;
  positions: Map<string, string>;
  prices: Map<string, Array<Extract<CloseEvent, { kind: 'price' }>>>;
};

export function emptyState(): State {
  return { seen: new Set(), calls: new Map(), withdrawn: new Map(), receipts: [], distributions: [], positions: new Map(), prices: new Map() };
}

/** Apply one delivered event. A second delivery of the same event changes nothing. */
export function applyEvent(state: State, e: CloseEvent): void {
  const key = `${e.kind}:${e.uid}`;
  if (state.seen.has(key)) return;
  state.seen.add(key);
  switch (e.kind) {
    case 'call': case 'legacy_call': state.calls.set(e.ref, { date: e.date, cents: e.cents }); return;
    case 'withdrawal': state.withdrawn.set(e.ref, e.date); return;
    case 'receipt': state.receipts.push({ date: e.date, cents: e.cents }); return;
    case 'distribution': state.distributions.push({ ref: e.ref, date: e.date, cents: e.cents }); return;
    case 'position': state.positions.set(e.ref, e.date); return;
    case 'price': state.prices.set(e.ref, [...(state.prices.get(e.ref) ?? []), e]); return;
  }
}

/** The balances on `end`: a call withdrawn later still counts, a price dated later does not. */
export function balancesAt(state: State, end: string): Balances {
  const on = <T extends { date: string }>(rows: T[]) => rows.filter((r) => r.date <= end);
  const sum = (rows: Array<{ cents: number }>) => rows.reduce((s, r) => s + r.cents, 0);
  let called = 0;
  for (const [ref, call] of state.calls) {
    const gone = state.withdrawn.get(ref);
    if (call.date <= end && !(gone !== undefined && gone <= end)) called += call.cents;
  }
  const paid = on(state.distributions);
  let nav: number | null = 0; let held = 0;
  for (const [ref, bought] of state.positions) {
    if (bought > end) continue;
    held += 1;
    const best = on(state.prices.get(ref) ?? [])
      .sort((a, b) => b.date.localeCompare(a.date) || b.recorded.localeCompare(a.recorded) || b.id - a.id)[0];
    nav = nav === null || !best ? null : nav + best.cents;
  }
  return {
    called, received: sum(on(state.receipts)), distributed: sum(paid),
    distributions: new Set(paid.map((d) => d.ref)).size, nav: held ? nav : null,
  };
}

export const REPLAY_PASSES = ['recorded', 'reversed', 'twice'] as const;
export type ReplayPass = (typeof REPLAY_PASSES)[number];

export function deliver(events: readonly CloseEvent[], pass: ReplayPass): CloseEvent[] {
  if (pass === 'reversed') return [...events].reverse();
  if (pass === 'twice') return [...events, ...events];
  return [...events];
}

export function foldEvents(events: readonly CloseEvent[]): State {
  const state = emptyState();
  for (const e of events) applyEvent(state, e);
  return state;
}

/** One balance the replay must reproduce: this period's, or one an earlier close froze. */
export type Checkpoint = { label: string; end: string; balances: Balances; highWater: HighWater | null };
export type ReplayRow = { pass: ReplayPass; distributions: number; balance_change_minor: number; changed: string[] };

/**
 * The three passes against every checkpoint. An earlier close is replayed with
 * only the events it had read, so a later correction is not a change to it,
 * while a rewritten or removed event is.
 */
export function replay(events: readonly CloseEvent[], end: string, checkpoints: readonly Checkpoint[]): ReplayRow[] {
  return REPLAY_PASSES.map((pass) => {
    let change = 0; const changed: string[] = [];
    for (const point of checkpoints) {
      const known = point.highWater ? events.filter((e) => e.id <= point.highWater![e.kind]) : events;
      const got = balancesAt(foldEvents(deliver(known, pass)), point.end);
      for (const key of BALANCE_KEYS) {
        if (got[key] === point.balances[key]) continue;
        changed.push(`${point.label}: ${key}`);
        if (key !== 'distributions') change += Math.abs((got[key] ?? 0) - (point.balances[key] ?? 0));
      }
    }
    return { pass, distributions: balancesAt(foldEvents(deliver(events, pass)), end).distributions, balance_change_minor: change, changed };
  });
}
