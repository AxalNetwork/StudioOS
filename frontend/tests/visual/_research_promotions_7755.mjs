/**
 * D7755 (#7755) — an in-memory stand-in for the routes the console's Columns, Promote and Report boards read (D7746,
 * D7747, D7751), over invented sources and records. Its codes, limits and sentences are read from the Worker's own
 * files, so it answers in the Worker's words. Used by `research_source_promotions_7755.spec.mjs` here and by
 * `frontend/test/research_source_promotions_7755.test.mjs`.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..', '..', '..');
const read = (p) => readFileSync(resolve(ROOT, p), 'utf8');
/** The object or array literal after `marker`, evaluated with the names it uses. Repository source only. */
function literal(source, marker, scope = {}) {
  const at = source.indexOf(marker);
  if (at < 0) throw new Error(`${marker} is not in the Worker file`);
  const start = at + marker.length;
  const end = source.indexOf(marker.endsWith('{') ? '\n}' : ']', start);
  const text = `${marker.at(-1)}${source.slice(start, end)}${marker.endsWith('{') ? '\n}' : ']'}`.replace(/ as const/g, '');
  return new Function(...Object.keys(scope), `return (${text});`)(...Object.values(scope));
}
const rulesRoute = read('cloudflare-worker/src/routes/research_source_rules.ts');
const promoRoute = read('cloudflare-worker/src/routes/research_source_promotions.ts');
const importRoute = read('cloudflare-worker/src/routes/research_source_imports.ts');
const promoService = read('cloudflare-worker/src/services/researchSourcePromotion.ts');
const rulesService = read('cloudflare-worker/src/services/researchSourceRules.ts');
const observations = read('cloudflare-worker/src/services/researchFundObservations.ts');

const SENTENCES_AT = 'export const REFUSAL_SENTENCES: Readonly<Record<string, string>> = Object.freeze({';
const IMPORT_SENTENCES = literal(importRoute, SENTENCES_AT, { MAPPING_LIMITS: {}, IMPORT_LIMITS: {}, RUN_LIMITS: {} });
export const LIMITS = literal(promoService, 'export const PROMOTION_LIMITS = Object.freeze({');
export const WORKER = {
  ruleSentences: literal(rulesRoute, SENTENCES_AT, { IMPORT_SENTENCES }),
  promotionSentences: literal(promoRoute, SENTENCES_AT, { IMPORT_SENTENCES, PROMOTION_LIMITS: LIMITS }),
  withdrawReasons: literal(promoService, 'export const WITHDRAW_REASONS: Readonly<Record<string, string>> = Object.freeze({'),
  cellSkips: literal(promoService, 'export const CELL_SKIPS = Object.freeze(['),
  sourceRefusals: literal(promoService, 'export const SOURCE_REFUSALS = Object.freeze(['),
  recordRefusals: literal(promoService, 'export const RECORD_REFUSALS = Object.freeze(['),
  roles: literal(rulesService, 'export const ROLES = Object.freeze(['),
  directory: literal(rulesService, 'export const DIRECTORY_DESTINATIONS = Object.freeze(['),
  computed: Object.values(literal(rulesService, 'export const COMPUTED_FLAGS = Object.freeze({', {}) ?? {}),
  facts: [...literal(observations, 'export const TEXT_FACTS = ['), ...literal(observations, 'export const MONEY_FACTS = [')],
};

export const RUN = '6a0e0d0c-0000-4000-8000-00000000000b';
/** In every invented field value a record holds. The Worker sends none here, so it may appear nowhere. */
export const MARK = 'QXMARK7755';
const AT = '2026-12-22T10:33:00.000Z';

const column = (name, cls, role, destination, serve) => ({ column: name, class: cls, role, destination, serve, bad: 0 });
function store() {
  return {
    invented_funds: { list: 'Invented Fund List', verdict: 'cite only', kinds: ['manager', 'vehicle'], left_out: 7,
      columns: [column('Fund name', 'fact', 'name', 'directory:name', true), column('Website', 'fact', 'website', 'directory:website', true),
        { ...column('Ticket', 'fact', 'money', 'fact:initial_cheque', false), bad: 2 }, column('Size', 'fact', 'money', 'directory:fund_size', true),
        column('Description', 'prose', null, 'fact:interests', false), column('Notes', 'fact', null, 'none', false), column('Contact email', 'contact', null, 'none', false)],
      records: [...Array.from({ length: 23 }, (_, i) => ({ id: `fun-${String(i).padStart(4, '0')}`, kind: 'vehicle', plan: 'create', secret: `${MARK} name ${i}` })),
        { id: 'lnk-0001', kind: 'manager', plan: 'link', target: 'cat-invented-1' },
        { id: 'zzz-held', kind: 'vehicle', plan: 'create', refusal: 'held_for_review' }, { id: 'zzz-open', kind: null, plan: null, refusal: 'unresolved' },
        { id: 'zzz-target', kind: 'manager', plan: 'link', refusal: 'target_not_served' }] },
    invented_held: { list: 'Invented Held List', verdict: 'not allowed', kinds: ['manager', 'vehicle'], left_out: 0,
      columns: [column('Name', 'fact', 'name', 'directory:name', true)], records: [{ id: 'hld-0001', kind: 'manager', plan: 'create', refusal: 'unresolved' }] },
    invented_kept: { list: 'Invented Kept List', verdict: 'republish allowed', kinds: ['manager', 'vehicle'], left_out: null,
      columns: [column('Name', 'fact', 'name', 'directory:name', false), column('About', 'prose', null, 'fact:interests', false)],
      records: [{ id: 'kpt-0001', kind: 'company', plan: null, refusal: 'retained_private' }, { id: 'kpt-0002', kind: 'vehicle', plan: null, refusal: 'retained_private' },
        { id: 'kpt-0003', kind: null, plan: null, refusal: 'unresolved' }, { id: 'kpt-0004', kind: 'manager', plan: null, refusal: 'rejected' }] },
    invented_rounds: { list: null, verdict: null, kinds: ['manager', 'vehicle'], left_out: null,
      columns: [column('Company', 'fact', 'name', 'none', false), column('Amount', 'fact', 'money', 'none', false)],
      records: [{ id: 'rnd-0001', kind: 'funding_round', plan: null, refusal: 'retained_private' }] },
  };
}

class Refuse extends Error { constructor(status, code, names = {}, words = WORKER.promotionSentences) { super(code); Object.assign(this, { status, code, names, words }); } }

/** `answer(method, path, query, body)` → `{ status, json }`; `path` is below `/api/research-source-imports`. */
export function createStandIn() {
  const sources = store();
  const origins = new Map();
  const requests = new Map();
  const events = [{ id: 1, source: 'invented_held', event: 'withdrawn', provider_record_id: null, catalogue_uid: null, mode: null, reason_code: 'publisher_request', actor_user_id: 9001, at: AT }];
  const calls = [];
  const key = (s, id) => `${s}/${id}`;
  const log = (source, e) => events.unshift({ id: events.length + 1, source, mode: null, reason_code: null, catalogue_uid: null, provider_record_id: null, actor_user_id: 9001, at: AT, ...e });
  const blocker = (c, s) => (c.class === 'contact' ? 'contact_column' : !s.list ? 'no_list_name' : !s.verdict ? 'no_review'
    : (c.class === 'fact' ? ['cite only', 'republish allowed'] : ['republish allowed']).includes(s.verdict) ? null : 'verdict_not_allowed');
  const of = (k, words) => { const s = sources[k]; if (!s) throw new Refuse(404, 'unknown_source', { source: k }, words); return s; };
  const plan = (k, r) => {
    const origin = origins.get(key(k, r.id));
    const base = { provider_record_id: r.id, action: 'refused', refusal: r.refusal ?? null, uid: null, kind: r.kind, row_fields: [], statements: [], skipped: {}, fund_size_cents_written: false };
    if (origin) return { ...base, action: 'already_promoted', refusal: null, uid: origin.uid };
    if (r.refusal) return base;
    if (r.plan === 'link') return { ...base, action: 'link', uid: r.target, statements: [{ fact: 'interests', column: 'Notes' }] };
    return { ...base, action: 'create', uid: `invented-funds-${r.id}`, row_fields: ['name', 'website'], statements: [{ fact: 'stated_fund_capital', column: 'Size' }], skipped: { column_not_served: ['Ticket'] } };
  };
  const tally = (list) => {
    const counts = { create: 0, link: 0, refused: 0, already_promoted: 0 }; const refusals = {};
    for (const p of list) { counts[p.action]++; if (p.refusal) refusals[p.refusal] = (refusals[p.refusal] ?? 0) + 1; }
    return { counts, refusals };
  };
  const guard = (k) => {
    const s = of(k, WORKER.promotionSentences);
    if (!s.list) throw new Refuse(422, 'no_list_name', { source: k });
    if (!s.verdict) throw new Refuse(422, 'no_review', { source: k });
    if (s.verdict === 'not allowed') throw new Refuse(422, 'verdict_not_allowed', { source: k });
    if (s.stale) throw new Refuse(409, 'flags_stale', { source: k, stale_records: s.stale });
    return s;
  };
  const outcome = (k, r) => {
    if (r.refusal === 'retained_private') return ['retained_private'];
    if (r.refusal === 'rejected') return ['rejected'];
    if (r.plan === 'link' && !r.refusal) return ['linked'];
    if (r.plan === null) return ['unresolved', 'no_decision'];
    return origins.has(key(k, r.id)) ? ['created'] : ['unresolved', 'awaiting_promotion'];
  };
  const outcomes = (k, records) => {
    const t = { staged: 0, created: 0, linked: 0, retained_private: 0, rejected: 0, unresolved: 0, no_decision: 0, awaiting_promotion: 0 };
    for (const r of records) { t.staged++; for (const o of outcome(k, r)) t[o]++; }
    return t;
  };
  const routes = {
    'GET /mappings/report': () => ({ summary: { unit: 'records', links_without_staged_record: 0, sources: Object.entries(sources).map(([k, s]) => ({
      source_key: k, records: outcomes(k, s.records),
      kinds: Object.fromEntries([...new Set(s.records.map((r) => r.kind ?? 'unclassified'))].map((kind) => [kind, outcomes(k, s.records.filter((r) => (r.kind ?? 'unclassified') === kind))])),
      manifest: { run_uid: RUN, run_status: 'complete', records: { expected: s.records.length, staged: s.records.length, stored_versions: s.records.length, matches: true },
        columns: { expected: s.columns.length, stored: s.columns.length, matches: true }, cells: { expected: 9, counted: 9, matches: true } } })) },
    lines: [], lines_total: 0, offset: 0, next_offset: null }),
    [`GET /runs/${RUN}`]: () => ({ run: { uid: RUN, status: 'complete', sources: Object.entries(sources).map(([k, s]) => ({ source_key: k, expected_records: s.records.length, excluded_person_records: s.left_out })) }, members: [], held_chunks: [], next_offset: null }),
    'GET /rules/vocabulary': () => ({ destinations: ['none', ...WORKER.directory, ...WORKER.facts.map((f) => `fact:${f}`)], roles: [...WORKER.roles, 'checkbox_yes', 'checkbox_no'],
      kinds: ['manager', 'vehicle', 'accelerator', 'resource'], default_kinds: ['manager', 'vehicle'], computed_flags: WORKER.computed, rule_version: 'computed-7747.1' }),
    'GET /rules': (q) => {
      const s = of(q.source, WORKER.ruleSentences);
      return { source_key: q.source, publication: { source_name: s.list, verdict: s.verdict, allowed_kinds: s.kinds, set_by_user_id: s.list ? 9001 : null, set_at: s.list ? AT : null },
        columns: s.columns.map((c, order) => ({ column: c.column, order, class: c.class, treatment: c.class === 'contact' ? 'withheld' : 'stored', role: c.role, destination: c.destination,
          serve: c.serve, serve_now: c.serve && blocker(c, s) === null, serve_blocked_by: blocker(c, s), cells_not_eligible_to_serve: c.bad })),
        held_privately: s.columns.filter((c) => c.destination === 'none').map((c) => c.column),
        flags: { supplied: { source_note: 3 }, computed: { 'computed:shared_website': 18, 'computed:contact_shaped': 2 }, rule_version: 'computed-7747.1', checked_records: s.records.length - (s.stale ?? 0), stale_records: s.stale ?? 0 },
        not_promotable: {} };
    },
    'POST /rules/column': (_q, b) => {
      const s = of(b.source_key, WORKER.ruleSentences); const c = s.columns.find((x) => x.column === b.column);
      const next = { ...c, ...('role' in b ? { role: b.role } : {}), ...('destination' in b ? { destination: b.destination } : {}), ...('serve' in b ? { serve: b.serve } : {}) };
      if (next.serve && next.destination === 'none') throw new Refuse(422, 'serve_needs_destination', { column: b.column }, WORKER.ruleSentences);
      if (next.serve && blocker(c, s)) throw new Refuse(422, 'serve_not_permitted', { column: b.column, reason: blocker(c, s) }, WORKER.ruleSentences);
      Object.assign(c, next);
      return { ok: true, source_key: b.source_key, column: b.column, role: c.role, destination: c.destination, serve: c.serve, changed: true };
    },
    'POST /rules/source': (_q, b) => {
      const s = of(b.source_key, WORKER.ruleSentences);
      const known = { 'Invented Fund List': 'cite only', 'Invented Held List': 'not allowed', 'Invented Kept List': 'republish allowed' };
      if ('source_name' in b) {
        if (b.source_name !== null && !known[b.source_name]) throw new Refuse(422, 'source_name_unknown', {}, WORKER.ruleSentences);
        const losing = s.columns.filter((c) => c.serve && blocker(c, { list: b.source_name, verdict: known[b.source_name] ?? null })).map((c) => c.column);
        if (losing.length) throw new Refuse(409, 'served_columns_not_permitted', { columns: losing }, WORKER.ruleSentences);
        s.list = b.source_name; s.verdict = known[b.source_name] ?? null;
      }
      if ('allowed_kinds' in b) s.kinds = b.allowed_kinds;
      return { ok: true, source_key: b.source_key, source_name: s.list, verdict: s.verdict, allowed_kinds: s.kinds };
    },
    'POST /rules/flags/recompute': (_q, b) => { of(b.source_key).stale = 0; return { ok: true, source_key: b.source_key, rule_version: 'computed-7747.1', found: 20, inserted: 0, codes: {} }; },
    'GET /promotions/vocabulary': () => ({ source_refusals: WORKER.sourceRefusals, record_refusals: WORKER.recordRefusals, cell_skips: WORKER.cellSkips, withdraw_reasons: Object.keys(WORKER.withdrawReasons), limits: LIMITS }),
    'GET /promotions/preview': (q) => {
      const s = guard(q.source); const all = s.records.map((r) => plan(q.source, r)); const offset = Number(q.offset ?? 0);
      return { writes: 'none', source_key: q.source, source_name: s.list, total: all.length, offset, next_offset: offset + 100 < all.length ? offset + 100 : null, ...tally(all),
        records: all.slice(offset, offset + 100), changed_since_review: all.filter((p) => (p.action === 'create' || p.action === 'link') && s.changed?.includes(p.provider_record_id)).map(({ provider_record_id, action }) => ({ provider_record_id, action })),
        restated_since_promotion: [], redecided_since_promotion: [] };
    },
    'GET /promotions/history': (q) => ({ source_key: q.source, events: events.filter((e) => e.source === q.source).map(({ source, ...e }) => e) }),
    'POST /promotions': (_q, b) => {
      const back = (n) => ({ origins: n, rows: n, statements: n, expected: n, complete: true });
      const earlier = requests.get(b.idempotency_key);
      if (earlier) {
        if (earlier.join() !== [...b.provider_record_ids].join()) throw new Refuse(409, 'idempotency_key_reused');
        return { written: 0, replayed: true, source_key: b.source_key, counts: { create: 0, link: 0, refused: 0, already_promoted: earlier.length }, refusals: {},
          records: earlier.map((id) => plan(b.source_key, sources[b.source_key].records.find((r) => r.id === id))), not_in_this_write: [], read_back: back(earlier.length) };
      }
      const s = guard(b.source_key);
      if (b.provider_record_ids.length > LIMITS.MAX_RECORDS) throw new Refuse(413, 'too_many_records', { records: b.provider_record_ids.length, max: LIMITS.MAX_RECORDS });
      const planned = b.provider_record_ids.map((id) => plan(b.source_key, s.records.find((r) => r.id === id)));
      const writes = planned.filter((p) => p.action === 'create' || p.action === 'link');
      for (const p of writes) {
        const mode = p.action === 'create' ? 'created' : 'linked';
        origins.set(key(b.source_key, p.provider_record_id), { uid: p.uid, mode });
        log(b.source_key, { event: 'promoted', provider_record_id: p.provider_record_id, catalogue_uid: p.uid, mode });
      }
      if (writes.length) requests.set(b.idempotency_key, [...b.provider_record_ids]);
      return { written: writes.length, replayed: false, source_key: b.source_key, ...tally(planned), records: planned, unmapped: { stage: 0, geography: 0 }, read_back: back(writes.length) };
    },
    'POST /promotions/undo': (_q, b) => {
      const k = key(b.source_key, b.provider_record_id); const o = origins.get(k);
      if (!o) throw new Refuse(404, 'not_promoted', { source: b.source_key, provider_record_id: b.provider_record_id });
      if (b.provider_record_id === 'fun-0001') throw new Refuse(409, 'still_referenced', { uid: o.uid, counts: { saved_funds: 3 } });
      origins.delete(k);
      log(b.source_key, { event: 'undone', provider_record_id: b.provider_record_id, catalogue_uid: o.uid, mode: o.mode });
      return { source_key: b.source_key, provider_record_id: b.provider_record_id, uid: o.uid, mode: o.mode, removed: { origin: 1, statements: 1, row: o.mode === 'created' ? 1 : 0 } };
    },
    'POST /promotions/withdraw': (_q, b) => {
      const s = of(b.source_key); const written = s.verdict !== 'not allowed';
      if (written) { s.verdict = 'not allowed'; log(b.source_key, { event: 'withdrawn', reason_code: b.reason_code }); }
      return { withdrawn: true, written, source_key: b.source_key, source_name: s.list, ...(s.other_lists ? { other_lists: s.other_lists } : {}) };
    },
  };
  /** Set `fail(method, path, body)` to answer something else: return `{ status, json }`, or `'after'` to do the work and then lose the answer. */
  const self = { sources, calls, fail: null };
  self.answer = (method, path, query = {}, body = null) => {
    calls.push({ method, path, query, body });
    const forced = self.fail?.(method, path, body);
    if (forced && forced !== 'after') return forced;
    const route = routes[`${method} ${path}`];
    if (!route) return { status: 404, json: { error: 'not_found', message: 'No such route.' } };
    try {
      const json = route(query, body);
      return forced === 'after' ? refusal(503, 'outcome_unknown') : { status: 200, json };
    } catch (e) {
      if (!(e instanceof Refuse)) throw e;
      return refusal(e.status, e.code, e.names, e.words);
    }
  };
  return self;
}
/** A refusal as `util/refusal.ts` builds it. */
export function refusal(status, code, names = {}, words = WORKER.promotionSentences) {
  return { status, json: { names, error: code, message: words[code] ?? 'refused', detail: words[code] ?? 'refused' } };
}
