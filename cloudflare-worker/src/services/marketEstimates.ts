/**
 * D10626 part 2 (#10626): what a market estimate may hold, and its rows. The arithmetic is `marketEstimateMath.ts`.
 *
 * Every input version, scenario and benchmark is written once and never edited (the tables refuse an update), with the
 * SHA-256 of its canonical JSON. A read checks that fingerprint and calculates again from the stored inputs, so a
 * scenario is reproduced each time it is opened, not remembered. The caller has already shown the study is theirs.
 *
 * Part 4: a source may name one of the caller's Library documents. The edition it cites is stored with it; whether that
 * document has changed or been withdrawn since (#10614) is asked on each read and laid over the figures, never saved.
 */
import type { Env } from '../types';
import { canonical, fingerprintOf } from './runwayBridge/assumptions';
import { citedSources, sourceVersion, withheldReason } from './citedPassages';
import { reconcileRoomRefs } from './roomLibrary';
import {
  FACTS, FORMULA, applyChange, calculate, compareBenchmark, compareText, isDecimal, isWithdrawn, reportRows,
  type Benchmark, type Change, type Facts, type Inputs, type Peer, type Source, type SourceState, type Term, type TopDown,
} from './marketEstimateMath';

export class EstimateRefusal extends Error {
  readonly status: 400 | 404 | 409 | 503;
  readonly code: string;
  constructor(status: 400 | 404 | 409 | 503, code: string, message: string) { super(message); this.status = status; this.code = code; }
}
const no = (status: 400 | 404 | 409 | 503, code: string, message: string) => new EstimateRefusal(status, code, message);
const bad = (message: string) => no(400, 'invalid_estimate', message);
export const LIMITS = { estimates: 50, inputs: 50, scenarios: 200, benchmarks: 50, terms: 8, periods: 6, peers: 200 } as const;

type Body = Record<string, unknown>;
const obj = (v: unknown, what: string, keys: readonly string[]): Body => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw bad(`${what} is not readable.`);
  const extra = Object.keys(v).find((k) => !keys.includes(k));
  if (extra) throw bad(`${what} has a field that is not recorded here: ${extra.slice(0, 40)}.`);
  return v as Body;
};
const text = (v: unknown, what: string, max: number): string => { const t = typeof v === 'string' ? v.trim() : ''; if (!t || t.length > max) throw bad(`${what} needs text of up to ${max} characters.`); return t; };
const maybe = (v: unknown, what: string, max: number) => (v === undefined || v === null || v === '' ? null : text(v, what, max));
const flag = (v: unknown, what: string) => { if (v === undefined) return false; if (typeof v !== 'boolean') throw bad(`${what} is yes or no.`); return v; };
/** A decimal, or null when nothing was recorded. "0" is a value; a blank is not, so a blank is refused. */
const number = (v: unknown, what: string, signed = false): string | null => { if (v === undefined || v === null) return null; if (!isDecimal(v, signed)) throw bad(`${what} is a decimal written as text, such as "12.5". Leave it out when it is not recorded.`); return v; };
const day = (v: unknown, what: string, today: string): string => {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`)) || new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) !== v || v > today) throw bad(`${what} is a day up to today, like 2026-10-02.`);
  return v;
};
/** `linkable` sources may name a Library document. Its edition is not the caller's to say: `linkSources` records it. */
function source(v: unknown, what: string, linkable = false): Source {
  const o = obj(v, what, linkable ? ['label', 'url', 'document_uid'] : ['label', 'url']);
  const url = maybe(o.url, `${what} address`, 2000);
  if (url) { let u: URL; try { u = new URL(url); } catch { throw bad(`${what} needs a web address, or none.`); } if (u.protocol !== 'https:' || u.username || u.password) throw bad(`${what} needs an https address, or none.`); }
  const document_uid = maybe(o.document_uid, `${what}’s Library document`, 100);
  return { label: text(o.label, what, 300), url, ...(document_uid ? { library: { document_uid, version: null, data_room: false } } : {}) };
}
function range(low: string | null, high: string | null, value: string | null, what: string) {
  if ((low === null) !== (high === null)) throw bad(`${what} needs both ends of its range, or neither.`);
  if (low !== null && high !== null && (value === null || compareText(low, value) > 0 || compareText(value, high) > 0)) throw bad(`${what} sits inside its own range.`);
}

export function readInputs(v: unknown, today: string): Inputs {
  const o = obj(v, 'The inputs', ['periods', 'terms', 'top_down']);
  if (!Array.isArray(o.periods) || o.periods.length < 3 || o.periods.length > LIMITS.periods) throw bad(`Give three to ${LIMITS.periods} periods, oldest first.`);
  const periods = o.periods.map((p) => text(p, 'A period', 40));
  if (new Set(periods).size !== periods.length) throw bad('A period is named twice.');
  if (!Array.isArray(o.terms) || !o.terms.length || o.terms.length > LIMITS.terms) throw bad(`An estimate has one to ${LIMITS.terms} assumptions.`);
  const terms = o.terms.map((x): Term => {
    const t = obj(x, 'An assumption', ['key', 'label', 'unit', 'percent', 'grain', 'geography', 'window', 'source', 'read_on', 'rationale', 'values', 'low', 'high', 'disputed', 'withdrawn_on']);
    if (typeof t.key !== 'string' || !/^[a-z][a-z0-9_]{0,39}$/.test(t.key)) throw bad('An assumption needs a key of small letters, digits or _.');
    const label = text(t.label, 'An assumption’s name', 120);
    if (!Array.isArray(t.values) || t.values.length !== periods.length) throw bad(`${label} needs one entry per period, null where nothing is recorded.`);
    const values = t.values.map((n) => number(n, label)), low = number(t.low, `${label}’s low`), high = number(t.high, `${label}’s high`);
    range(low, high, values.at(-1)!, label);
    return { key: t.key, label, unit: text(t.unit, `${label}’s unit`, 80), percent: flag(t.percent, 'Percent'), grain: text(t.grain, `${label}’s grain`, 80), geography: text(t.geography, `${label}’s geography`, 120),
      window: text(t.window, `${label}’s window`, 80), source: source(t.source, `${label}’s source`, true), read_on: day(t.read_on, `${label}’s read date`, today), rationale: text(t.rationale, `${label}’s rationale`, 1000),
      values, low, high, disputed: flag(t.disputed, 'Disputed'), withdrawn_on: t.withdrawn_on == null ? null : day(t.withdrawn_on, 'The day it was withdrawn', today) };
  });
  if (new Set(terms.map((t) => t.key)).size !== terms.length) throw bad('Two assumptions have the same key.');
  if (!Array.isArray(o.top_down) || o.top_down.length !== periods.length) throw bad('The cross-check needs one entry per period.');
  const top_down = o.top_down.map((x): TopDown => {
    if (x === null) return { total: null, share_percent: null, source: null, read_on: null };
    const t = obj(x, 'A cross-check', ['total', 'share_percent', 'source', 'read_on']);
    const total = number(t.total, 'The industry total'), share = number(t.share_percent, 'The share');
    if (total === null || share === null) throw bad('A cross-check needs an industry total and a share, or null for a period no edition covers.');
    if (compareText(share, '100') > 0) throw bad('A share is up to 100 per cent.');
    return { total, share_percent: share, source: source(t.source, 'The cross-check’s source'), read_on: day(t.read_on, 'The cross-check’s read date', today) };
  });
  return { formula: FORMULA, periods, terms, top_down };
}
export function readChange(v: unknown, parent: Inputs, today: string): Change {
  const o = obj(v, 'The change', ['term', 'value', 'low', 'high', 'source', 'read_on', 'rationale']);
  const term = parent.terms.find((t) => t.key === o.term);
  if (!term) throw no(404, 'assumption_not_found', 'That assumption is not in this scenario.');
  const value = number(o.value, 'The new value');
  if (value === null) throw bad('Give the new value.');
  if (o.source == null || o.rationale == null || o.read_on == null) throw no(400, 'change_needs_source', 'A changed value needs a source, the day it was read and a rationale.');
  const low = number(o.low, 'The low'), high = number(o.high, 'The high');
  range(low, high, value, term.label);
  return { term: term.key, old: term.values.at(-1)!, value, low, high, source: source(o.source, 'The source', true), read_on: day(o.read_on, 'The read date', today), rationale: text(o.rationale, 'The rationale', 1000) };
}
export function readBenchmark(v: unknown, today: string): Benchmark {
  const o = obj(v, 'The comparison', ['metric', 'unit', 'terms', 'peers']);
  const t = obj(o.terms, 'What peers must match', FACTS);
  if (!Array.isArray(o.peers) || o.peers.length > LIMITS.peers) throw bad(`A comparison holds up to ${LIMITS.peers} peers.`);
  const scope = (x: string | null) => { if (x !== null && x !== 'gross' && x !== 'net') throw bad('The scope is gross or net.'); return x; };
  const peers = o.peers.map((x): Peer => {
    const p = obj(x, 'A peer', ['name', 'value', ...FACTS, 'pooled', 'disputed', 'source', 'read_on']);
    const facts = Object.fromEntries(FACTS.map((f) => [f, maybe(p[f], `A peer’s ${f}`, 80)])) as Facts;
    scope(facts.scope);
    return { name: text(p.name, 'A peer’s name', 200), value: number(p.value, 'A peer’s figure', true), ...facts, pooled: flag(p.pooled, 'Pooled'), disputed: flag(p.disputed, 'Disputed'), source: source(p.source, 'A peer’s source'), read_on: day(p.read_on, 'A peer’s read date', today) };
  });
  if (new Set(peers.map((p) => p.name.toLowerCase())).size !== peers.length) throw bad('A peer is listed twice.');
  const terms = Object.fromEntries(FACTS.map((f) => [f, text(t[f], `The ${f} to match`, 80)])) as Benchmark['terms'];
  scope(terms.scope);
  return { metric: text(o.metric, 'The metric', 160), unit: text(o.unit, 'The metric’s unit', 80), terms, peers };
}

// ─────────────────────────────────────────────────────────────── rows

export type Scope = { projectId: number; userId: number };

/** Records on each source that names a Library document the edition the Library holds now. Refuses one the caller cannot read. */
async function linkSources(env: Env, s: Scope, sources: Source[]) {
  const links = sources.flatMap((x) => (x.library ? [x.library] : []));
  if (!links.length) return;
  await reconcileRoomRefs(env, s.userId).catch(() => 0);
  const held = await citedSources(env, s.userId, links);
  for (const link of links) {
    const d = held?.get(link.document_uid);
    if (!held || d?.withheld === 'unreadable' || (d && !d.versions)) throw no(503, 'source_unreadable', 'Your Library could not be checked, so nothing was saved. Try again in a moment.');
    if (!d) throw no(404, 'document_not_found', 'There is no such document in your Library.');
    if (d.withheld) throw no(409, 'document_withdrawn', 'You can no longer read that document, so it cannot be a source.');
    // A file the Library has not read as it stands now has no edition to name yet.
    link.version = d.read ? d.versions!.at(-1)?.version_no ?? null : null;
    link.data_room = d.room;
  }
}
/**
 * The terms with what each linked source is now. #10614 decides both questions: a passage it would withhold is a figure not
 * used here, and a document that holds other content is stale. If the check itself fails nothing is shown, because a
 * withdrawn figure must not come back during an outage.
 */
async function withSourceStates(env: Env, s: Scope, terms: Term[]): Promise<Term[]> {
  const links = terms.flatMap((t) => (t.source.library ? [t.source.library] : []));
  if (!links.length) return terms;
  if (links.some((l) => l.data_room)) await reconcileRoomRefs(env, s.userId).catch(() => 0);
  const held = await citedSources(env, s.userId, links);
  return terms.map((t) => {
    const link = t.source.library;
    if (!link) return t;
    const reason = withheldReason(link, held);
    if (reason === 'unreadable') throw no(503, 'source_unreadable', `The source of ${t.label} could not be checked, so these figures are not shown. Try again in a moment.`);
    if (reason) return { ...t, source_state: { state: 'withdrawn', reason, withdrawn_on: held?.get(link.document_uid)?.withdrawn_at?.slice(0, 10) ?? null, cited: null, current: null } };
    // The caller's own upload, since deleted: its file was written once, so what was read did not change (D10614).
    const v = sourceVersion(link, held) ?? { state: 'same' as const, cited: null, current: null };
    const state: SourceState['state'] = v.state === 'same' ? 'current' : v.state === 'changed' ? 'stale' : v.state;
    return { ...t, source_state: { state, reason: null, withdrawn_on: null, cited: v.cited, current: v.current } };
  });
}
type Estimate = { id: number; uid: string; title: string; currency: string; unit: string; created_at: string };
type Stored = { id: number; uid: string; fingerprint: string; body_json: string };
type InputRow = Stored & { version: number; formula: string; frozen_at: string };
type ScenarioRow = Stored & { input_id: number; number: number; parent_id: number | null; change_json: string | null; created_at: string; input_version: number; input_uid: string; parent_number: number | null; parent_uid: string | null; author: string | null };
const uid = () => crypto.randomUUID();

async function body<T>(r: Stored, what: string): Promise<T> {
  if ((await fingerprintOf(r.body_json)) !== r.fingerprint) throw no(409, 'fingerprint_mismatch', `${what} no longer matches its fingerprint, so its figures are not shown.`);
  return JSON.parse(r.body_json) as T;
}
export async function estimateOf(env: Env, s: Scope, u: string) {
  const e = await env.DB.prepare('SELECT id, uid, title, currency, unit, created_at FROM research_market_estimates WHERE uid = ? AND project_id = ?').bind(u, s.projectId).first<Estimate>();
  if (!e) throw no(404, 'estimate_not_found', 'There is no such estimate on this study.');
  return e;
}
const COUNT = {
  estimates: 'SELECT COUNT(*) AS n FROM research_market_estimates WHERE project_id = ?',
  inputs: 'SELECT COUNT(*) AS n FROM research_estimate_inputs WHERE estimate_id = ?',
  scenarios: 'SELECT COUNT(*) AS n FROM research_estimate_scenarios WHERE estimate_id = ?',
  benchmarks: 'SELECT COUNT(*) AS n FROM research_estimate_benchmarks WHERE estimate_id = ?',
} as const;
const count = async (env: Env, what: keyof typeof COUNT, id: number) => (await env.DB.prepare(COUNT[what]).bind(id).first<{ n: number }>())!.n;
const full = (what: string, max: number) => no(409, 'limit_reached', `This already holds ${max} ${what}.`);

export async function listEstimates(env: Env, s: Scope) {
  return (await env.DB.prepare(`SELECT e.uid, e.title, e.currency, e.unit, e.created_at, (SELECT COUNT(*) FROM research_estimate_scenarios x WHERE x.estimate_id = e.id) AS scenarios
      FROM research_market_estimates e WHERE e.project_id = ? ORDER BY e.id DESC`).bind(s.projectId).all()).results;
}

/** An input version and its original scenario, in one batch: neither is ever there without the other. */
async function freeze(env: Env, s: Scope, estimateUid: string, inputs: Inputs, before: D1PreparedStatement[]) {
  const json = canonical(inputs), print = await fingerprintOf(json), input = uid(), scenario = uid();
  await env.DB.batch([...before,
    env.DB.prepare(`INSERT INTO research_estimate_inputs (uid, estimate_id, version, formula, fingerprint, body_json, created_by)
      SELECT ?, e.id, COALESCE((SELECT MAX(version) FROM research_estimate_inputs WHERE estimate_id = e.id), 0) + 1, ?, ?, ?, ? FROM research_market_estimates e WHERE e.uid = ?`).bind(input, inputs.formula, print, json, s.userId, estimateUid),
    env.DB.prepare(`INSERT INTO research_estimate_scenarios (uid, estimate_id, input_id, number, fingerprint, body_json, created_by)
      SELECT ?, i.estimate_id, i.id, COALESCE((SELECT MAX(number) FROM research_estimate_scenarios WHERE estimate_id = i.estimate_id), 0) + 1, ?, ?, ? FROM research_estimate_inputs i WHERE i.uid = ?`).bind(scenario, print, json, s.userId, input),
  ]);
  return scenario;
}
export async function createEstimate(env: Env, s: Scope, v: Body, today: string) {
  const o = obj(v, 'The estimate', ['title', 'currency', 'unit', 'inputs']);
  if (typeof o.currency !== 'string' || !/^[A-Z]{3}$/.test(o.currency)) throw bad('The currency is three capital letters.');
  const title = text(o.title, 'The title', 200), unit = text(o.unit, 'The unit', 120), inputs = readInputs(o.inputs, today);
  await linkSources(env, s, inputs.terms.map((t) => t.source));
  if (await count(env, 'estimates', s.projectId) >= LIMITS.estimates) throw full('estimates', LIMITS.estimates);
  const u = uid();
  const scenario = await freeze(env, s, u, inputs, [env.DB.prepare('INSERT INTO research_market_estimates (uid, project_id, title, currency, unit, created_by) VALUES (?, ?, ?, ?, ?, ?)').bind(u, s.projectId, title, o.currency, unit, s.userId)]);
  return { estimate_uid: u, scenario_uid: scenario };
}
export async function addInputs(env: Env, s: Scope, estimateUid: string, v: Body, today: string) {
  const e = await estimateOf(env, s, estimateUid);
  const inputs = readInputs(obj(v, 'The inputs', ['inputs']).inputs, today);
  await linkSources(env, s, inputs.terms.map((t) => t.source));
  const print = await fingerprintOf(canonical(inputs));
  if (await env.DB.prepare('SELECT 1 AS yes FROM research_estimate_inputs WHERE estimate_id = ? AND fingerprint = ?').bind(e.id, print).first()) throw no(409, 'nothing_changed', 'An input version already holds exactly these assumptions.');
  if (await count(env, 'inputs', e.id) >= LIMITS.inputs) throw full('input versions', LIMITS.inputs);
  return { estimate_uid: e.uid, scenario_uid: await freeze(env, s, e.uid, inputs, []) };
}

const SCENARIO = `SELECT x.id, x.uid, x.input_id, x.number, x.parent_id, x.change_json, x.fingerprint, x.body_json, x.created_at, i.version AS input_version, i.uid AS input_uid, p.number AS parent_number, p.uid AS parent_uid, u.name AS author
  FROM research_estimate_scenarios x JOIN research_estimate_inputs i ON i.id = x.input_id LEFT JOIN research_estimate_scenarios p ON p.id = x.parent_id LEFT JOIN users u ON u.id = x.created_by`;
async function scenarioOf(env: Env, e: Estimate, u: unknown) {
  const r = typeof u === 'string' ? await env.DB.prepare(SCENARIO + ' WHERE x.uid = ? AND x.estimate_id = ?').bind(u, e.id).first<ScenarioRow>() : null;
  if (!r) throw no(404, 'scenario_not_found', 'There is no such scenario on this estimate.');
  return r;
}
export async function addScenario(env: Env, s: Scope, estimateUid: string, v: Body, today: string) {
  const o = obj(v, 'The scenario', ['parent_uid', 'change']);
  const e = await estimateOf(env, s, estimateUid);
  const parent = await scenarioOf(env, e, o.parent_uid);
  const from = await body<Inputs>(parent, `S-${parent.number}`);
  const change = readChange(o.change, from, today);
  await linkSources(env, s, [change.source]);
  // The same figure is a change only when it now rests on another edition, or its old source was withdrawn.
  const term = from.terms.find((t) => t.key === change.term)!, link = change.source.library, was = term.source.library;
  if (change.old !== null && compareText(change.old, change.value) === 0 && !(link && (link.document_uid !== was?.document_uid || link.version !== was.version))
    && !isWithdrawn((await withSourceStates(env, s, [term]))[0])) throw no(409, 'nothing_changed', 'That is the value this scenario already has.');
  if (await count(env, 'scenarios', e.id) >= LIMITS.scenarios) throw full('scenarios', LIMITS.scenarios);
  const json = canonical(applyChange(from, change)), u = uid();
  await env.DB.prepare(`INSERT INTO research_estimate_scenarios (uid, estimate_id, input_id, number, parent_id, change_json, fingerprint, body_json, created_by)
      SELECT ?, ?, ?, COALESCE(MAX(number), 0) + 1, ?, ?, ?, ?, ? FROM research_estimate_scenarios WHERE estimate_id = ?`)
    .bind(u, e.id, parent.input_id, parent.id, canonical(change), await fingerprintOf(json), json, s.userId, e.id).run();
  return { estimate_uid: e.uid, scenario_uid: u };
}
const head = (r: ScenarioRow) => ({
  uid: r.uid, number: r.number, input: { uid: r.input_uid, version: r.input_version }, parent: r.parent_id ? { uid: r.parent_uid, number: r.parent_number } : null,
  change: r.change_json ? JSON.parse(r.change_json) as Change : null, author: r.author, created_at: r.created_at, fingerprint: r.fingerprint,
});

const benchmarksOf = async (env: Env, e: Estimate) => {
  const rows = (await env.DB.prepare('SELECT id, uid, fingerprint, body_json, created_at FROM research_estimate_benchmarks WHERE estimate_id = ? ORDER BY id').bind(e.id).all<Stored & { created_at: string }>()).results;
  return Promise.all(rows.map(async (r) => ({ uid: r.uid, created_at: r.created_at, fingerprint: r.fingerprint, ...compareBenchmark(await body<Benchmark>(r, 'A comparison')) })));
};
export async function readEstimate(env: Env, s: Scope, u: string) {
  const e = await estimateOf(env, s, u);
  const [inputs, scenarios, benchmarks] = await Promise.all([
    env.DB.prepare('SELECT uid, version, formula, fingerprint, frozen_at FROM research_estimate_inputs WHERE estimate_id = ? ORDER BY version').bind(e.id).all<Omit<InputRow, 'id' | 'body_json'>>(),
    env.DB.prepare(SCENARIO + ' WHERE x.estimate_id = ? ORDER BY x.number').bind(e.id).all<ScenarioRow>(), benchmarksOf(env, e),
  ]);
  return { uid: e.uid, title: e.title, currency: e.currency, unit: e.unit, created_at: e.created_at, inputs: inputs.results, scenarios: scenarios.results.map(head),
    benchmarks: benchmarks.map((b) => ({ uid: b.uid, metric: b.metric, unit: b.unit, terms: b.terms, median: b.median, counts: b.counts, excluded_by: b.excluded_by, created_at: b.created_at })) };
}
/** One scenario, calculated again from what it stored, and shown to follow from its parent and its change. */
export async function readScenario(env: Env, s: Scope, estimateUid: string, u: string) {
  const e = await estimateOf(env, s, estimateUid);
  const r = await scenarioOf(env, e, u);
  const stored = await body<Inputs>(r, `S-${r.number}`);
  const from = await env.DB.prepare(r.parent_id ? 'SELECT id, uid, fingerprint, body_json FROM research_estimate_scenarios WHERE id = ?' : 'SELECT id, uid, fingerprint, body_json FROM research_estimate_inputs WHERE id = ?').bind(r.parent_id ?? r.input_id).first<Stored>();
  const origin = await body<Inputs>(from!, r.parent_id ? 'Its parent' : 'Its input version');
  const again = canonical(r.change_json ? applyChange(origin, JSON.parse(r.change_json) as Change) : origin);
  if ((await fingerprintOf(again)) !== r.fingerprint) throw no(409, 'not_reproduced', `S-${r.number} does not follow from the inputs and the change it records, so its figures are not shown.`);
  const inputs = { ...stored, terms: await withSourceStates(env, s, stored.terms) };
  const calculation = calculate(inputs);
  return { estimate: { uid: e.uid, title: e.title, currency: e.currency, unit: e.unit }, ...head(r), inputs, calculation, reproduced: true as const, rows: reportRows(inputs, calculation, e.unit, await benchmarksOf(env, e)) };
}
export async function addBenchmark(env: Env, s: Scope, estimateUid: string, v: Body, today: string) {
  const e = await estimateOf(env, s, estimateUid);
  const b = readBenchmark(v, today);
  if (await count(env, 'benchmarks', e.id) >= LIMITS.benchmarks) throw full('comparisons', LIMITS.benchmarks);
  const json = canonical(b), u = uid(), print = await fingerprintOf(json);
  await env.DB.prepare('INSERT INTO research_estimate_benchmarks (uid, estimate_id, fingerprint, body_json, created_by) VALUES (?, ?, ?, ?, ?)').bind(u, e.id, print, json, s.userId).run();
  return { uid: u, fingerprint: print, ...compareBenchmark(b) };
}
export async function readBenchmarkRow(env: Env, s: Scope, estimateUid: string, u: string) {
  const e = await estimateOf(env, s, estimateUid);
  const r = await env.DB.prepare('SELECT id, uid, fingerprint, body_json FROM research_estimate_benchmarks WHERE uid = ? AND estimate_id = ?').bind(u, e.id).first<Stored>();
  if (!r) throw no(404, 'comparison_not_found', 'There is no such comparison on this estimate.');
  return { uid: r.uid, fingerprint: r.fingerprint, ...compareBenchmark(await body<Benchmark>(r, 'This comparison')) };
}
