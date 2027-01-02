/**
 * D10626 part 2 (#10626): the arithmetic of a market estimate and a peer comparison. No I/O, no clock, no rounding.
 *
 * RULES
 *   · Values are decimal text and every sum is exact, so the same inputs give the same answer on any machine.
 *   · Zero, not recorded, withdrawn and no comparable peers are four results. None of them is ever drawn as another.
 *   · Nothing is converted, annualised or filled in. A window that differs from the others is reported.
 *   · A peer is compared only when all six facts match. A median comes from the compared peers' own figures, never from a
 *     pooled or published group result.
 */
export const FORMULA = 'product/1';
export type Kind = 'value' | 'zero' | 'not_recorded' | 'withdrawn' | 'no_comparable_peers';
export type Result = { kind: Kind; value: string | null };
/** Part 4: the caller's own Library document, as it stood when the source was given. `version` is null when no edition was known. */
export type LibraryLink = { document_uid: string; version: number | null; data_room: boolean };
/** `library` is present only on a source that names one, so an estimate saved before it keeps its fingerprint. */
export type Source = { label: string; url: string | null; library?: LibraryLink };
/** Part 4: what a linked source is now. Read each time, never stored. */
export type SourceState = {
  state: 'current' | 'stale' | 'withdrawn' | 'not_recorded' | 'not_read' | 'unreadable';
  /** Why the document can no longer be read, and since when; the day is null when it is not known. */
  reason: string | null; withdrawn_on: string | null;
  cited: { version: number; read_at: string } | null; current: { version: number; read_at: string } | null;
};
export type Term = {
  key: string; label: string; unit: string; percent: boolean; grain: string; geography: string; window: string; source: Source; read_on: string; rationale: string;
  /** One value per period, in the order of `periods`; null when none was recorded. */
  values: (string | null)[]; low: string | null; high: string | null; disputed: boolean; withdrawn_on: string | null;
  /** Only on a term as it is served, and only when its source is a Library document. */
  source_state?: SourceState;
};
/** Recorded as withdrawn, or its Library document can no longer be read. Either way its value is not used. */
export const isWithdrawn = (t: Term) => Boolean(t.withdrawn_on) || t.source_state?.state === 'withdrawn';
export type TopDown = { total: string | null; share_percent: string | null; source: Source | null; read_on: string | null };
/** The periods run oldest to newest; the last is the one the estimate is for. */
export type Inputs = { formula: string; periods: string[]; terms: Term[]; top_down: TopDown[] };

// ─────────────────────────────────────────────────────────────── exact decimals

type Dec = { n: bigint; scale: number };
const p10 = (k: number) => 10n ** BigInt(k);
export const isDecimal = (v: unknown, signed = false): v is string => typeof v === 'string' && (signed ? /^-?\d{1,15}(\.\d{1,6})?$/ : /^\d{1,15}(\.\d{1,6})?$/).test(v);
const dec = (s: string): Dec => { const neg = s.startsWith('-'); const [i, f = ''] = s.replace('-', '').split('.'); const n = BigInt(i + f); return { n: neg ? -n : n, scale: f.length }; };
const mul = (a: Dec, b: Dec): Dec => ({ n: a.n * b.n, scale: a.scale + b.scale });
const align = (a: Dec, b: Dec): [bigint, bigint, number] => { const s = Math.max(a.scale, b.scale); return [a.n * p10(s - a.scale), b.n * p10(s - b.scale), s]; };
const cmp = (a: Dec, b: Dec) => { const [x, y] = align(a, b); return x < y ? -1 : x > y ? 1 : 0; };
export function show(d: Dec): string {
  const neg = d.n < 0n, t = (neg ? -d.n : d.n).toString().padStart(d.scale + 1, '0');
  const i = d.scale ? t.slice(0, -d.scale) : t, f = d.scale ? t.slice(-d.scale).replace(/0+$/, '') : '';
  return `${neg ? '-' : ''}${i}${f ? `.${f}` : ''}`;
}
export const compareText = (a: string, b: string) => cmp(dec(a), dec(b));
const resultOf = (d: Dec): Result => ({ kind: d.n === 0n ? 'zero' : 'value', value: show(d) });
const missing = (kind: 'not_recorded' | 'withdrawn'): Result => ({ kind, value: null });
const has = (r: Result): r is Result & { value: string } => r.value !== null;

// ─────────────────────────────────────────────────────────────── the estimate

function product(terms: Term[], valueOf: (t: Term) => string | null): Result {
  if (terms.some(isWithdrawn)) return missing('withdrawn');
  let total: Dec = { n: 1n, scale: 0 };
  for (const t of terms) {
    const v = valueOf(t);
    if (v === null) return missing('not_recorded');
    const d = dec(v);
    total = mul(total, t.percent ? { n: d.n, scale: d.scale + 2 } : d);
  }
  return resultOf(total);
}
const topDownOf = (t: TopDown): Result => (t.total === null || t.share_percent === null ? missing('not_recorded') : resultOf(mul(dec(t.total), { ...dec(t.share_percent), scale: dec(t.share_percent).scale + 2 })));
/** (bottom-up − top-down) ÷ top-down, in per cent to one decimal, half away from zero. Null when there is nothing to divide by. */
function gapOf(b: Result, t: Result): string | null {
  if (!has(b) || !has(t)) return null;
  const [x, y] = align(dec(b.value), dec(t.value));
  if (y === 0n) return null;
  const twice = (x - y) * 2000n, abs = twice < 0n ? -twice : twice;
  const tenths = (abs + y) / (2n * y);
  return show({ n: twice < 0n ? -tenths : tenths, scale: 1 });
}

export function calculate(inputs: Inputs) {
  const last = inputs.periods.length - 1;
  const at = (i: number) => product(inputs.terms, (t) => t.values[i]);
  const base = at(last);
  // One term moved at a time, across its source's stated range, with the others held at base.
  const swings = !has(base) ? [] : inputs.terms.filter((t) => t.low !== null && t.high !== null).map((t) => {
    const low = product(inputs.terms, (x) => (x === t ? x.low : x.values[last])).value!, high = product(inputs.terms, (x) => (x === t ? x.high : x.values[last])).value!;
    return { term: t.key, low, high };
  });
  const spread = (s: { low: string; high: string }): Dec => { const [h, l, scale] = align(dec(s.high), dec(s.low)); return { n: h - l, scale }; };
  const widest = swings.reduce<typeof swings[number] | null>((a, b) => (!a || cmp(spread(b), spread(a)) > 0 ? b : a), null);
  const windows = [...new Set(inputs.terms.map((t) => t.window))];
  return {
    formula: inputs.formula, period: inputs.periods[last], base,
    sensitivity: widest ? { low: widest.low, high: widest.high, driven_by: widest.term, by_term: swings } : null,
    periods: inputs.periods.map((period, i) => {
      const bottom_up = at(i), top_down = topDownOf(inputs.top_down[i]);
      return { period, bottom_up, top_down, gap_percent: gapOf(bottom_up, top_down),
        // The range is stated for the estimate's own period, so only that one can be inside or outside it.
        within_range: i === last && widest && has(top_down) ? compareText(top_down.value, widest.low) >= 0 && compareText(top_down.value, widest.high) <= 0 : null };
    }),
    warnings: windows.length > 1 ? [{ code: 'windows_differ', windows }] : [],
    report_blocked_by: inputs.terms.flatMap((t) => (isWithdrawn(t) ? [{ term: t.key, reason: 'withdrawn' }] : t.disputed ? [{ term: t.key, reason: 'disputed' }] : [])),
  };
}
export type Calculation = ReturnType<typeof calculate>;

export type Change = { term: string; old: string | null; value: string; low: string | null; high: string | null; source: Source; read_on: string; rationale: string };
/** The parent's inputs with one assumption changed, in the estimate's own period. The parent is not touched. */
export function applyChange(parent: Inputs, c: Change): Inputs {
  const last = parent.periods.length - 1;
  return { ...parent, terms: parent.terms.map((t) => (t.key !== c.term ? t : {
    ...t, values: t.values.map((v, i) => (i === last ? c.value : v)), low: c.low, high: c.high, source: c.source, read_on: c.read_on, rationale: c.rationale, disputed: false, withdrawn_on: null,
  })) };
}

// ─────────────────────────────────────────────────────────────── peers

export const FACTS = ['vintage', 'region', 'basis', 'currency', 'period', 'scope'] as const;
export type Fact = (typeof FACTS)[number];
export type Facts = Record<Fact, string | null>;
export type Peer = Facts & { name: string; value: string | null; pooled: boolean; disputed: boolean; source: Source; read_on: string };
export type Benchmark = { metric: string; unit: string; terms: Record<Fact, string>; peers: Peer[] };
type Reason = Fact | 'pooled' | 'value';

const same = (a: string | null, b: string) => a !== null && a.trim().toLowerCase() === b.trim().toLowerCase();
export function compareBenchmark(b: Benchmark) {
  const peers = b.peers.map((p) => {
    const differs: Reason[] = [...(p.pooled ? ['pooled' as const] : []), ...FACTS.filter((f) => !same(p[f], b.terms[f])), ...(p.value === null ? ['value' as const] : [])];
    return { ...p, differs, result: differs.length ? 'not_compared' as const : p.disputed ? 'disputed' as const : 'compared' as const };
  });
  const compared = peers.filter((p) => p.result === 'compared');
  const values = compared.map((p) => dec(p.value!)).sort(cmp);
  const mid = values.length >> 1;
  let median: Result = { kind: 'no_comparable_peers', value: null };
  if (values.length % 2) median = resultOf(values[mid]);
  else if (values.length) { const [x, y, s] = align(values[mid - 1], values[mid]); median = resultOf({ n: (x + y) * 5n, scale: s + 1 }); }
  // Each peer left out is counted once, under the first fact that differs, so the counts add up to the excluded total.
  const excluded_by = Object.fromEntries((['pooled', ...FACTS, 'value'] as Reason[]).map((r) => [r, peers.filter((p) => p.differs[0] === r).length]));
  return {
    metric: b.metric, unit: b.unit, terms: b.terms, median, peers, excluded_by,
    counts: { tracked: peers.length, compared: compared.length, disputed: peers.filter((p) => p.result === 'disputed').length, excluded: peers.filter((p) => p.result === 'not_compared').length },
  };
}

// ─────────────────────────────────────────────────────────────── the report and its export

export type Row = { metric: string; period: string | null; value: string | null; unit: string; result: Kind; source: string | null; read_on: string | null; tracked: number | null; compared: number | null; excluded: number | null;
  /** Peers in dispute on a comparison; 1 or 0 on an assumption; null on a calculated row. */ disputed: number | null;
  /** An assumption's Library source now; null when it names none, and on every other row. */ source_state: SourceState['state'] | null };
/** One list for the report and the file, so the two cannot disagree. A row with no value says why in `result`. */
export function reportRows(inputs: Inputs, calc: Calculation, unit: string, benchmarks: ReturnType<typeof compareBenchmark>[]): Row[] {
  const none = { tracked: null, compared: null, excluded: null, disputed: null, source_state: null };
  const last = inputs.periods.length - 1;
  return [
    ...inputs.terms.map((t): Row => {
      const r: Result = isWithdrawn(t) ? missing('withdrawn') : t.values[last] === null ? missing('not_recorded') : resultOf(dec(t.values[last]!));
      return { metric: t.label, period: inputs.periods[last], value: r.value, unit: t.unit, result: r.kind, source: t.source.label, read_on: t.withdrawn_on ?? t.source_state?.withdrawn_on ?? t.read_on, ...none, disputed: t.disputed ? 1 : 0, source_state: t.source_state?.state ?? null };
    }),
    ...calc.periods.flatMap((p, i): Row[] => [
      { metric: 'Bottom-up estimate', period: p.period, value: p.bottom_up.value, unit, result: p.bottom_up.kind, source: null, read_on: null, ...none },
      { metric: 'Top-down total', period: p.period, value: p.top_down.value, unit, result: p.top_down.kind, source: inputs.top_down[i].source?.label ?? null, read_on: inputs.top_down[i].read_on, ...none },
    ]),
    ...benchmarks.map((b): Row => ({ metric: `${b.metric} · median of compared peers`, period: b.terms.period, value: b.median.value, unit: b.unit, result: b.median.kind, source: null, read_on: null, tracked: b.counts.tracked, compared: b.counts.compared, excluded: b.counts.excluded, disputed: b.counts.disputed, source_state: null })),
  ];
}
