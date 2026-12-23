/**
 * D10626 part 3 (#10626, boards RMC-01 to RMC-07 and RMC-09): what a market estimate's screens say, with no React and no
 * arithmetic. Every figure is the Worker's (`/api/research/projects/:uid/study/estimates`, D10626-p2), a decimal written as
 * text, and is only grouped here: nothing is rounded, converted or filled in.
 */
import { studyHref } from './studyModel.js';

/** The sheet, one scenario of it, and one comparison over it, all under Size and scenarios: no new route. */
export function estimateHref(project, uid, { scenario = null, peers = null } = {}) {
  const q = new URLSearchParams({ estimate: uid });
  if (scenario) q.set('scenario', scenario);
  if (peers) q.set('peers', peers);
  return `${studyHref(project, 'size')}?${q}`;
}

/** "-1234567.50" as "−1,234,567.50": grouped, every digit kept. */
export function grouped(v) {
  const m = /^(-?)(\d+)(\.\d+)?$/.exec(String(v ?? ''));
  return m ? `${m[1] ? '−' : ''}${m[2].replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${m[3] ?? ''}` : null;
}
/** The four results that never look alike, and a value (RMC-04). A zero is a figure; the other three have none. */
export const RESULTS = Object.freeze({
  value: null,
  zero: { word: 'Zero', glyph: '0', look: 'border-solid border-axal-ink dark:border-gray-300' },
  not_recorded: { word: 'Not recorded', glyph: '○', look: 'border-dotted border-gray-500 italic' },
  withdrawn: { word: 'Withdrawn', glyph: '⊖', look: 'border-double border-[3px] border-gray-600 dark:border-gray-400' },
  no_comparable_peers: { word: 'No comparable peers', glyph: '∅', look: 'border-dotted border-axal-ink dark:border-gray-300' },
});
/** A result as text for a cell: its figure, or its word. An unknown kind is Not recorded, never a blank. */
export function resultText(r, unit = '') {
  const v = r?.value == null ? null : grouped(r.value);
  if (v != null && (r.kind === 'value' || r.kind === 'zero')) return unit === '%' ? `${v} %` : unit ? `${v} ${unit}` : v;
  return (RESULTS[r?.kind] ?? RESULTS.not_recorded).word;
}
export const termValue = (t, i = t.values.length - 1) => (t.withdrawn_on ? { kind: 'withdrawn', value: null } : t.values[i] == null ? { kind: 'not_recorded', value: null } : { kind: /^0+(\.0+)?$/.test(t.values[i]) ? 'zero' : 'value', value: t.values[i] });
export function termState(t) {
  if (t.withdrawn_on) return { key: 'withdrawn', glyph: '⊖', word: `Withdrawn ${t.withdrawn_on}` };
  if (t.disputed) return { key: 'disputed', glyph: '!', word: 'Disputed' };
  return { key: 'current', glyph: '✓', word: 'As read' };
}
const WHY = { disputed: 'is Disputed', withdrawn: 'was withdrawn by its source' };
/** Why this scenario may not go in a report, in words, or null. */
export function reportHold(s) {
  const b = s?.calculation?.report_blocked_by?.[0];
  if (!b) return null;
  const label = s.inputs.terms.find((t) => t.key === b.term)?.label ?? 'An assumption';
  return `Not ready for a report: ${label} ${WHY[b.reason] ?? 'needs review'}. Resolve it first.`;
}
export const scenarioName = (s, terms = null) => {
  if (!s.change) return `S-${s.number} · Original`;
  return `S-${s.number} · ${terms?.find((t) => t.key === s.change.term)?.label ?? s.change.term} changed`;
};
export function periodResult(p) {
  if (p.top_down.value == null) return { glyph: '○', word: 'Not recorded', tone: 'none' };
  if (p.within_range === true) return { glyph: '✓', word: 'Within range', tone: 'ok' };
  if (p.within_range === false) return { glyph: '≠', word: 'Outside range', tone: 'change' };
  return { glyph: '–', word: 'No range for this period', tone: 'none' };
}
export const gapWords = (g) => (g == null ? null : `${g.startsWith('-') ? '' : '+'}${grouped(g)} %`.replace('+0 %', '0 %'));
/** One line for the whole cross-check, so the picture is never the only way to read it. */
export function crossSummary(calc, unit) {
  return calc.periods.map((p) => `${p.period}: bottom-up ${resultText(p.bottom_up, unit)}, top-down ${resultText(p.top_down, unit)}`).join('. ') + '.';
}

// ───────────────────────────────────────────────────────────── peers

export const FACTS = Object.freeze([['vintage', 'Vintage'], ['region', 'Region'], ['basis', 'Basis'], ['scope', 'Scope'], ['currency', 'Currency'], ['period', 'Dates']]);
const REASONS = { pooled: 'pooled group figure', value: 'no figure recorded', scope: 'gross or net scope', period: 'dates' };
export const reasonWord = (r) => REASONS[r] ?? r;
export function peerResult(p) {
  if (p.result === 'compared') return { key: 'compared', glyph: '✓', word: 'Compared' };
  if (p.result === 'disputed') return { key: 'disputed', glyph: '!', word: 'Disputed' };
  return { key: 'not_compared', glyph: '⋯', word: `Not compared · ${p.differs.map(reasonWord).join(', ')}` };
}
const ORDER = { compared: 0, disputed: 1, not_compared: 2 };
export const orderedPeers = (peers) => [...(peers ?? [])].sort((a, b) => ORDER[a.result] - ORDER[b.result]);
export const excludedBy = (b) => Object.entries(b?.excluded_by ?? {}).filter(([, n]) => n > 0).map(([k, n]) => `${reasonWord(k)} ${n}`);
/** Peers with a figure on one scale for the picture; one without stays in the table. */
export function peerDots(b) {
  const rows = orderedPeers(b.peers).filter((p) => p.value != null).map((p) => ({ ...p, n: Number(p.value) }));
  if (!rows.length) return { min: 0, max: 1, rows };
  const lo = Math.min(...rows.map((r) => r.n)), hi = Math.max(...rows.map((r) => r.n));
  return { min: lo, max: hi, rows: rows.map((r) => ({ ...r, at: hi === lo ? 0.5 : (r.n - lo) / (hi - lo) })) };
}
export function readBetween(b) {
  const d = (b.peers ?? []).map((p) => p.read_on).filter(Boolean).sort();
  return d.length ? (d[0] === d.at(-1) ? `Sources read on ${d[0]}.` : `Sources read between ${d[0]} and ${d.at(-1)}.`) : 'No source date is recorded.';
}

// ───────────────────────────────────────────────────────────── the forms

const text = (v) => String(v ?? '').trim();
const orNull = (v) => text(v) || null;
const source = (label, url) => ({ label: text(label), ...(text(url) ? { url: text(url) } : {}) });
/** A figure typed with separators, as the plain decimal the Worker takes; what cannot be read is sent as typed, and refused there. */
export const plain = (v) => { const t = text(v); return t === '' ? null : /^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(t) ? t.replace(/,/g, '') : t; };
const keyOf = (label, taken) => {
  const base = (label.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^[^a-z]+|_+$/g, '') || 'term').slice(0, 36);
  let k = base; for (let i = 2; taken.has(k); i += 1) k = `${base}_${i}`;
  taken.add(k); return k;
};
export const blankTerm = (n = 3) => ({ label: '', unit: '', percent: false, grain: '', geography: '', window: '', source: '', url: '', read_on: '', rationale: '', values: Array(n).fill(''), low: '', high: '', disputed: false });
export const blankEstimate = () => ({ title: '', currency: 'EUR', unit: '', periods: ['', '', ''], terms: [blankTerm()], top: Array.from({ length: 3 }, () => ({ total: '', share: '', source: '', url: '', read_on: '' })) });
/** The body of a new estimate. The Worker checks every field; only an empty period of the cross-check is decided here, as null. */
export function estimateBody(f) {
  const taken = new Set();
  return {
    title: text(f.title), currency: text(f.currency), unit: text(f.unit),
    inputs: {
      periods: f.periods.map(text),
      terms: f.terms.map((t) => ({ key: keyOf(text(t.label), taken), label: text(t.label), unit: text(t.unit), percent: t.percent, grain: text(t.grain), geography: text(t.geography), window: text(t.window), source: source(t.source, t.url), read_on: text(t.read_on), rationale: text(t.rationale), values: t.values.map(plain), low: plain(t.low), high: plain(t.high), disputed: t.disputed })),
      top_down: f.top.map((x) => (text(x.total) || text(x.share) || text(x.source) ? { total: plain(x.total), share_percent: plain(x.share), source: source(x.source, x.url), read_on: text(x.read_on) } : null)),
    },
  };
}
export const blankChange = () => ({ value: '', low: '', high: '', source: '', url: '', read_on: '', rationale: '' });
export const changeBody = (term, f) => ({ term, value: plain(f.value), ...(text(f.low) || text(f.high) ? { low: plain(f.low), high: plain(f.high) } : {}), source: source(f.source, f.url), read_on: text(f.read_on), rationale: text(f.rationale) });
export function changeHold(f) {
  if (!text(f.value)) return 'Give the new value.';
  return !text(f.source) || !text(f.read_on) || !text(f.rationale) ? 'A changed value needs a source, the day it was read and a rationale.' : null;
}
export const blankPeer = () => ({ name: '', value: '', vintage: '', region: '', basis: '', scope: '', currency: '', period: '', source: '', url: '', read_on: '', pooled: false, disputed: false });
export const blankComparison = () => ({ metric: '', unit: '%', terms: { vintage: '', region: '', basis: '', scope: 'net', currency: '', period: '' }, peers: [blankPeer()] });
export const comparisonBody = (f) => ({
  metric: text(f.metric), unit: text(f.unit), terms: Object.fromEntries(FACTS.map(([k]) => [k, text(f.terms[k])])),
  peers: f.peers.map((p) => ({ name: text(p.name), value: plain(p.value), ...Object.fromEntries(FACTS.map(([k]) => [k, orNull(p[k])])), pooled: p.pooled, disputed: p.disputed, source: source(p.source, p.url), read_on: text(p.read_on) })),
});
