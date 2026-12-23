/**
 * D7753 part 2 (#7753) — the source import console's records, decisions, bulk mapping and report (FND-I07 to FND-I09,
 * FND-I12), driven by a stub that keeps the mapping routes' contract (D7746) over invented records generated here.
 * Every value carries a marker, so a test can prove where values never go. No data file is committed.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/research_source_mappings_7753.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import StagedRecords from '../src/pages/research/imports/StagedRecords.jsx';
import SourceRecord from '../src/pages/research/imports/SourceRecord.jsx';
import SourceImportReport from '../src/pages/research/imports/SourceImportReport.jsx';
import ConsoleTabs from '../src/pages/research/imports/ConsoleTabs.jsx';
import { mappingQuery } from '../src/lib/api/researchSourceMappings.js';
import {
  MAX_LIST, MappingProblem, PACE_MS, allowedDecisions, filterOptions, vocabularyOf, candidateView, capturedFields, decisionBody, decisionGap, findRecordRef, forgetRows, historyNewestFirst,
  outcomeLabel, readMappingFile, refusalSentence, rememberRows, reportSources, summaryExport, sumsAgree,
} from '../src/pages/research/imports/mappingModel.js';

const ROOT = resolve(import.meta.dirname, '..', '..');
const MARK = 'QXMARK7753M';          // in every invented value
const NOTE = 'QXNOTE7753N';          // in every invented private note
const read = (p) => readFileSync(resolve(ROOT, p), 'utf8');

// D7754: the Worker's `vocabulary`, as `GET /mappings` and `POST /mappings/record` send it, read from the service file
// so the fake answers exactly what the Worker would.
const SVC = read('cloudflare-worker/src/services/researchSourceMapping.ts');
const svcList = (name) => {
  const open = `export const ${name} = Object.freeze([`;
  const from = SVC.indexOf(open);
  assert.ok(from >= 0, `${name} is exported by the Worker`);
  return [...SVC.slice(from + open.length, SVC.indexOf(']', from + open.length)).matchAll(/'([a-z_]+)'/g)].map((x) => x[1]);
};
const SVC_DECISIONS = svcList('DECISIONS');
const VOCAB_ANSWER = {
  kinds: svcList('KINDS'), decisions: SVC_DECISIONS, target_types: svcList('TARGET_TYPES'), grounds: svcList('GROUNDS'),
  reason_codes: svcList('REASON_CODES'), outcomes: svcList('OUTCOMES'), unresolved: svcList('UNRESOLVED_KINDS'),
  kind_decisions: {
    manager: SVC_DECISIONS, vehicle: SVC_DECISIONS, accelerator: SVC_DECISIONS, resource: SVC_DECISIONS,
    company: ['retain_private', 'reject'], funding_round: ['retain_private', 'reject'], individual: ['retain_private', 'reject'],
  },
};
const VOCAB = vocabularyOf({ vocabulary: VOCAB_ANSWER });

/* ------------------------------------------------------------------ invented records and a stub Worker (D7746) */

/** Invented staged records: two sources, a shared website on two invented organisations, a round, a person. */
function inventedStore() {
  const records = [];
  let id = 100;
  const add = (source_key, provider_record_id, label, host, extra = {}) => records.push({
    record_id: ++id, source_key, provider_record_id, label: `${label} ${MARK}`, host, flags: [], ...extra,
  });
  for (let i = 0; i < 230; i++) add('invented_funds', `f-${String(i).padStart(4, '0')}`, `Invented Fund ${i}`, `fund${i}.example.invalid`);
  add('invented_funds', 'f-shared-1', 'Invented Harbour Org', 'shared.example.invalid');
  add('invented_rounds', 'r-0001', 'Invented Round', null);
  add('invented_rounds', 'r-shared-2', 'Invented Quay Org', 'shared.example.invalid');
  for (const r of records) if (r.host === 'shared.example.invalid') r.flags = ['shared_website'];
  return records;
}

class Refusal extends Error {
  constructor(status, code, names = {}) {
    super(`Refused: ${MARK} this body text must never be printed`);
    this.status = status; this.code = code; this.data = { code, message: `${MARK} raw message`, names };
  }
}

/** The mapping routes, in memory, keeping the rules the console meets: kinds, reasons, shared website, outcomes. */
function stubWorker() {
  const staged = inventedStore();
  const served = new Set(['cat-invented-1']);
  const links = new Map();
  const history = [];
  const calls = [];
  const key = (s, i) => `${s}\u001f${i}`;
  const byKey = new Map(staged.map((r) => [key(r.source_key, r.provider_record_id), r]));
  const outcome = (r) => {
    const l = links.get(key(r.source_key, r.provider_record_id));
    if (!l) return { outcome: 'unresolved', unresolved: 'no_decision', resolved_uid: null };
    if (l.decision === 'create') return l.promoted_uid ? { outcome: 'created', unresolved: null, resolved_uid: l.promoted_uid } : { outcome: 'unresolved', unresolved: 'awaiting_promotion', resolved_uid: null };
    if (l.decision === 'link') return served.has(l.target_id) ? { outcome: 'linked', unresolved: null, resolved_uid: l.target_id } : { outcome: 'unresolved', unresolved: 'awaiting_promotion', resolved_uid: null };
    return { outcome: l.decision === 'reject' ? 'rejected' : 'retained_private', unresolved: null, resolved_uid: null };
  };
  const row = (r) => {
    const l = links.get(key(r.source_key, r.provider_record_id));
    return { source_key: r.source_key, provider_record_id: r.provider_record_id, record_id: r.record_id, label: r.label, kind: l?.kind ?? null,
      decision: l?.decision ?? null, ...outcome(r), flags: r.flags, candidates: r.host ? 1 : 0, revision: l?.revision ?? 0 };
  };
  const check = (e, index) => {
    const at = index === undefined ? {} : { index };
    const r = byKey.get(key(e.source_key, e.provider_record_id));
    if (!r) throw new Refusal(404, 'unknown_record', { ...at, source: e.source_key, provider_record_id: e.provider_record_id });
    const ref = { ...at, source: e.source_key, provider_record_id: e.provider_record_id };
    if (!VOCAB_ANSWER.kind_decisions[e.kind]) throw new Refusal(400, 'kind_invalid', ref);
    if (!VOCAB_ANSWER.kind_decisions[e.kind].includes(e.decision)) throw new Refusal(422, 'decision_not_allowed_for_kind', ref);
    if (['retain_private', 'reject'].includes(e.decision) && !e.reason) throw new Refusal(400, 'reason_required', ref);
    if (e.decision === 'link' && e.ground === 'website_host' && r.flags.includes('shared_website')) throw new Refusal(422, 'shared_website_ground', ref);
    return r;
  };
  const write = (e) => {
    const k = key(e.source_key, e.provider_record_id);
    const prev = links.get(k);
    const same = prev && prev.kind === e.kind && prev.decision === e.decision && (prev.reason_code ?? null) === (e.reason ?? null) && (prev.target_id ?? null) === (e.target?.id ?? null);
    if (same) return false;
    const revision = (prev?.revision ?? 0) + 1;
    links.set(k, { kind: e.kind, decision: e.decision, ground_code: e.ground ?? null, target_type: e.target?.type ?? null, target_id: e.target?.id ?? null, reason_code: e.reason ?? null, note: e.note ?? null, revision, decided_by_user_id: 9001, decided_at: '2026-11-29T10:00:00.000Z' });
    history.push({ id: history.length + 1, source_key: e.source_key, provider_record_id: e.provider_record_id, event: 'decided', revision, kind: e.kind, decision: e.decision, ground_code: e.ground ?? null, target_type: e.target?.type ?? null, target_id: e.target?.id ?? null, reason_code: e.reason ?? null, actor_user_id: 9001, at: `2026-11-29T10:0${history.length}:00.000Z` });
    return true;
  };
  const api = {
    list: async (filters = {}) => {
      calls.push({ route: 'GET /mappings', address: `/research-source-imports/mappings${mappingQuery(filters)}` });
      const rows = staged.map(row).filter((r) => (!filters.source || r.source_key === filters.source) && (!filters.outcome || r.outcome === filters.outcome || r.unresolved === filters.outcome));
      const start = filters.offset ?? 0;
      return { records: rows.slice(start, start + 100), total: rows.length, offset: start, next_offset: start + 100 < rows.length ? start + 100 : null, vocabulary: VOCAB_ANSWER };
    },
    record: async (body) => {
      calls.push({ route: 'POST /mappings/record', body });
      const r = byKey.get(key(body.source_key, body.provider_record_id));
      if (!r) throw new Refusal(404, 'unknown_record');
      const l = links.get(key(r.source_key, r.provider_record_id));
      return {
        record: { ...row(r), shared_website: r.flags.includes('shared_website') },
        columns: [{ column: 'name', class: 'fact', role: 'name' }, { column: 'website', class: 'fact', role: 'website' }, { column: 'blurb', class: 'prose', role: null }, { column: 'stage', class: 'fact', role: null }, { column: 'email', class: 'contact', role: null }],
        cells: [['name', r.label], ['website', r.host ? `${r.host} ${MARK}` : ''], ['blurb', `Invented words ${MARK}`]],
        versions: [{ id: r.record_id, stated_row_hash: 'a'.repeat(64), body_sha256: 'b'.repeat(64), hash_checked: 0, captured_at: null, first_run_uid: null }],
        supplied_flags: [],
        decision: l ? { ...l } : null,
        candidates: r.host === 'shared.example.invalid'
          ? [{ target_type: 'catalogue_fund', target_id: 'cat-invented-1', target_source_key: null, ground: 'website_host', shared_website: true, retired: false, moved_to: null }]
          : [{ target_type: 'catalogue_fund', target_id: 'cat-invented-1', target_source_key: null, ground: 'name_key', shared_website: false, retired: false, moved_to: null }],
        history: history.filter((h) => h.source_key === r.source_key && h.provider_record_id === r.provider_record_id),
        vocabulary: VOCAB_ANSWER,
      };
    },
    decide: async (body) => {
      calls.push({ route: 'POST /mappings/decide', body });
      const r = check(body);
      const written = write(body);
      return { written: written ? 1 : 0, batch_uid: written ? 'batch-1' : null, unchanged: !written, record: row(r) };
    },
    bulkPreview: async (body) => {
      calls.push({ route: 'POST /mappings/bulk/preview', body });
      const rs = body.entries.map((e, i) => check(e, i));
      for (const r of rs) if (r.flags.includes('shared_website')) throw new Refusal(422, 'shared_website_in_list', { source: r.source_key, provider_record_id: r.provider_record_id });
      return { writes: 'none', entries: body.entries.length, would_change: body.entries.length, unchanged: 0, preview_digest: 'd'.repeat(64) };
    },
    bulkApply: async (body) => {
      calls.push({ route: 'POST /mappings/bulk/apply', body });
      if (body.preview_digest !== 'd'.repeat(64)) throw new Refusal(409, 'preview_stale');
      body.entries.forEach((e, i) => check(e, i));
      let written = 0;
      for (const e of body.entries) if (write(e)) written++;
      return { written, unchanged: body.entries.length - written, batch_uid: 'batch-2' };
    },
    report: async () => {
      calls.push({ route: 'GET /mappings/report' });
      const sources = {};
      for (const r of staged) {
        const o = outcome(r); const l = links.get(key(r.source_key, r.provider_record_id));
        const kinds = (sources[r.source_key] ??= { total: tally(), kinds: {} }).kinds;
        for (const t of [sources[r.source_key].total, (kinds[l?.kind ?? 'unclassified'] ??= tally())]) { t.staged++; t[o.outcome]++; if (o.unresolved) t[o.unresolved]++; }
      }
      return {
        summary: { unit: 'records', sources: Object.entries(sources).map(([k, v]) => ({ source_key: k, records: v.total, kinds: v.kinds, manifest: { run_uid: `run-${MARK}`, run_status: 'complete', records: { expected: v.total.staged, staged: v.total.staged, stored_versions: v.total.staged, matches: true }, columns: { expected: 5, stored: 5, matches: true }, cells: { expected: 10, counted: null, matches: null } } })), links_without_staged_record: 0 },
        lines: staged.map((r) => ({ source_key: r.source_key, provider_record_id: `${r.provider_record_id}-${MARK}` })), lines_total: staged.length, offset: 0, next_offset: null,
      };
    },
  };
  return { api, calls, staged };
}
const tally = () => ({ staged: 0, created: 0, linked: 0, retained_private: 0, rejected: 0, unresolved: 0, no_decision: 0, awaiting_promotion: 0 });

/* ------------------------------------------------------------------ the lists are the Worker's */

test('the kinds, decisions, grounds, reason codes and outcomes are the Worker\'s lists, read from its answer (D7754)', () => {
  // Mutations checked: a list copied back into the model; vocabularyOf accepting a malformed list; allowedDecisions
  // ignoring the Worker's per-kind lists; filterOptions dropping the "none" words.
  const model = read('frontend/src/pages/research/imports/mappingModel.js');
  for (const name of ['KINDS', 'DECISIONS', 'KIND_DECISIONS', 'GROUNDS', 'REASON_CODES', 'OUTCOMES', 'UNRESOLVED_KINDS']) {
    assert.doesNotMatch(model, new RegExp(`export const ${name}\\b`), `${name} is not kept in the client`);
  }
  assert.doesNotMatch(model, /'not_an_investor'|'funding_round'|'manager_fund_number'/, 'no Worker code is listed in the client');
  assert.ok(VOCAB, 'the Worker\'s answer is read');
  assert.deepEqual([...VOCAB.kinds], VOCAB_ANSWER.kinds);
  assert.deepEqual([...VOCAB.reasonCodes], VOCAB_ANSWER.reason_codes);
  for (const k of ['company', 'funding_round', 'individual']) assert.deepEqual([...allowedDecisions(VOCAB, k)], ['retain_private', 'reject']);
  for (const k of ['manager', 'vehicle', 'accelerator', 'resource']) assert.deepEqual([...allowedDecisions(VOCAB, k)], SVC_DECISIONS);
  assert.deepEqual([...allowedDecisions(null, 'manager')], [], 'no lists, no decision offered');
  assert.equal(vocabularyOf({}), null);
  assert.equal(vocabularyOf({ vocabulary: { ...VOCAB_ANSWER, kinds: ['Manager <b>'] } }), null, 'a list that is not codes is refused');
  assert.equal(vocabularyOf({ vocabulary: { ...VOCAB_ANSWER, kind_decisions: { ...VOCAB_ANSWER.kind_decisions, company: ['promote'] } } }), null, 'a decision not in the list is refused');
  const f = filterOptions(VOCAB);
  assert.deepEqual([...f.kind], [...VOCAB_ANSWER.kinds, 'unclassified']);
  assert.deepEqual([...f.decision], [...SVC_DECISIONS, 'none']);
  assert.deepEqual([...f.outcome], [...VOCAB_ANSWER.outcomes, ...VOCAB_ANSWER.unresolved]);
  assert.equal(filterOptions(null), null);
  assert.match(SVC, /MAX_LIST: 500,/);
  assert.equal(MAX_LIST, 500);
});

/* ------------------------------------------------------------------ the list (FND-I07) */

test('the list filters by codes only and prints the Worker\'s counts and page line', async () => {
  const { api } = stubWorker();
  const page = await api.list({ source: 'invented_funds' });
  assert.equal(page.total, 231);
  assert.equal(page.records.length, 100);
  assert.equal(page.next_offset, 100);
  assert.equal(mappingQuery({ source: 'invented_funds', kind: 'vehicle', outcome: 'awaiting_promotion', offset: 100 }), '?source=invented_funds&kind=vehicle&outcome=awaiting_promotion&offset=100');
  // Free text never reaches an address: anything that is not a code or a source key is dropped.
  assert.equal(mappingQuery({ source: `Invented ${MARK}`, kind: 'vehicle OR 1', flag: MARK, decision: 'none', search: 'x' }), '?decision=none');
  assert.equal(mappingQuery({}), '');
  assert.equal(outcomeLabel({ outcome: 'unresolved', unresolved: 'no_decision' }), 'Unresolved · no decision');
  assert.equal(outcomeLabel({ outcome: 'unresolved', unresolved: 'awaiting_promotion' }), 'Unresolved · decided, awaiting promotion');
  assert.equal(outcomeLabel({ outcome: 'created' }), 'Created');
});

test('a record opened by its store id is found page by page, paced, and only offsets travel in the address', async () => {
  forgetRows();
  const { api, calls, staged } = stubWorker();
  const want = staged.find((r) => r.provider_record_id === 'r-0001');
  const sleeps = [];
  const queries = [];
  const ref = await findRecordRef((q) => { queries.push(q); return api.list(q); }, want.record_id, { sleep: async (ms) => { sleeps.push(ms); } });
  assert.deepEqual(ref, { source_key: 'invented_rounds', provider_record_id: 'r-0001' });
  assert.deepEqual(queries, [{ offset: 0 }, { offset: 100 }, { offset: 200 }]);
  assert.deepEqual(sleeps, [PACE_MS, PACE_MS]);
  for (const c of calls) assert.match(c.address, /^\/research-source-imports\/mappings(\?offset=\d+)?$/);
  // Remembered from the pages read: asking again makes no request.
  const before = calls.length;
  assert.deepEqual(await findRecordRef(api.list, want.record_id), ref);
  assert.equal(calls.length, before);
  // No such id: null after the last page, never a guess.
  forgetRows();
  assert.equal(await findRecordRef(api.list, 999_999, { sleep: async () => {} }), null);
  assert.equal(await findRecordRef(api.list, 'not-an-id'), null);
});

/* ------------------------------------------------------------------ one record (FND-I08) */

test('a record shows as captured: blank and absent apart, a contact column withheld, a stored contact masked', async () => {
  const { api, staged } = stubWorker();
  const r = staged[0];
  const data = await api.record({ source_key: r.source_key, provider_record_id: r.provider_record_id });
  const { fields, privatePart, bodyRead } = capturedFields(data);
  assert.equal(bodyRead, true);
  assert.deepEqual(fields.map((f) => [f.column, f.state]), [['name', 'value'], ['website', 'value'], ['blurb', 'value'], ['stage', 'absent']]);
  assert.deepEqual(privatePart, [{ column: 'email', state: 'withheld', text: null }]);
  const blank = capturedFields({ ...data, cells: [['name', ''], ['website', null], ['blurb', ['', null]], ['email', `x@${MARK}.invalid`], ['extra', 'kept']] });
  assert.deepEqual(blank.fields.map((f) => [f.column, f.state]), [['name', 'blank'], ['website', 'blank'], ['blurb', 'blank'], ['stage', 'absent'], ['extra', 'value']]);
  assert.equal(blank.privatePart[0].state, 'masked');
  assert.equal(capturedFields({ ...data, cells: null }).bodyRead, false);
});

/* ------------------------------------------------------------------ decisions (FND-I09) */

test('a reviewer takes a record from unresolved to linked, retained privately, rejected and a create awaiting promotion', async () => {
  const { api, calls, staged } = stubWorker();
  const r = staged[5];
  const ref = { source_key: r.source_key, provider_record_id: r.provider_record_id };
  let data = await api.record(ref);
  assert.equal(outcomeLabel(data.record), 'Unresolved · no decision');
  const cand = candidateView(data.candidates[0]);
  assert.equal(cand.blocked, null);

  const steps = [
    [{ kind: 'vehicle', decision: 'link', candidate: cand, verified: false, reason: '', note: '' }, 'Linked'],
    // The Sheet keeps the candidate chosen earlier; a decision other than Link still sends no target.
    [{ kind: 'vehicle', decision: 'retain_private', candidate: cand, verified: false, reason: 'out_of_scope', note: `Private ${NOTE}` }, 'Retained privately'],
    [{ kind: 'vehicle', decision: 'reject', candidate: null, verified: false, reason: 'not_an_investor', note: '' }, 'Rejected'],
    [{ kind: 'vehicle', decision: 'create', candidate: null, verified: false, reason: '', note: '' }, 'Unresolved · decided, awaiting promotion'],
  ];
  for (const [form, word] of steps) {
    assert.equal(decisionGap(form, VOCAB), null);
    const answer = await api.decide(decisionBody(ref, form));
    assert.equal(outcomeLabel(answer.record), word);
  }
  data = await api.record(ref);
  assert.deepEqual(historyNewestFirst(data.history).map((h) => h.decision), ['create', 'reject', 'retain_private', 'link']);
  // Only a link carries a target and a ground; a note travels only in the POST body.
  const sent = calls.filter((c) => c.route === 'POST /mappings/decide').map((c) => c.body);
  assert.deepEqual(sent[0].target, { type: 'catalogue_fund', id: 'cat-invented-1' });
  assert.equal(sent[0].ground, 'name_key');
  for (const b of sent.slice(1)) { assert.equal('target' in b, false); assert.equal('ground' in b, false); }
  assert.equal(sent[1].note, `Private ${NOTE}`);
  assert.equal(sent[0].note, null);
});

test('each decision that needs a reason asks for one, and a company or round is offered Retain or Reject only', async () => {
  assert.equal(decisionGap({ kind: '', decision: '' }, VOCAB), 'Say what the record is first.');
  assert.equal(decisionGap({ kind: 'vehicle', decision: '' }, VOCAB), 'Choose a decision first.');
  assert.equal(decisionGap({ kind: 'vehicle', decision: 'link', candidate: null }, VOCAB), 'A link needs a target: choose a candidate.');
  for (const decision of ['retain_private', 'reject']) assert.equal(decisionGap({ kind: 'manager', decision, reason: '' }, VOCAB), 'This decision needs a reason code.');
  assert.equal(decisionGap({ kind: 'vehicle', decision: 'link', candidate: { target: {}, ground: 'name_key' }, verified: true, reason: '' }, VOCAB), 'This decision needs a reason code.');
  assert.equal(decisionGap({ kind: 'company', decision: 'create' }, VOCAB), 'Choose a decision first.');
  assert.equal(decisionGap({ kind: 'vehicle', decision: 'create', note: 'x'.repeat(281) }, VOCAB), 'A note is at most 280 characters.');
  // The Worker refuses it too; the page shows its refusal in our words.
  const { api, staged } = stubWorker();
  const round = staged.find((r) => r.provider_record_id === 'r-0001');
  await assert.rejects(api.decide({ source_key: round.source_key, provider_record_id: round.provider_record_id, kind: 'funding_round', decision: 'create' }), (e) => {
    assert.equal(refusalSentence(e), 'A company, a funding round or an individual can only be retained privately or rejected here. (source invented_rounds, record r-0001)');
    return true;
  });
});

test('a shared-website candidate carries its warning, cannot be chosen, and the Worker\'s refusal is shown when sent alone', async () => {
  const { api, staged } = stubWorker();
  const r = staged.find((x) => x.provider_record_id === 'f-shared-1');
  const data = await api.record({ source_key: r.source_key, provider_record_id: r.provider_record_id });
  assert.equal(data.record.shared_website, true);
  const cand = candidateView(data.candidates[0]);
  assert.equal(cand.sharedWebsite, true);
  assert.match(cand.blocked, /^Shared website: .*cannot be the only ground/);
  // Were it sent anyway, the Worker refuses it, and the page prints our sentence, never the body.
  await assert.rejects(api.decide(decisionBody({ source_key: r.source_key, provider_record_id: r.provider_record_id }, { kind: 'vehicle', decision: 'link', candidate: { ...cand, blocked: null }, verified: false })), (e) => {
    const s = refusalSentence(e);
    assert.equal(s, 'A shared website can never be the only ground for a link. Nothing was written. (source invented_funds, record f-shared-1)');
    assert.doesNotMatch(s, new RegExp(MARK));
    return true;
  });
  // A retired candidate links to where it moved, on its own ground.
  const moved = candidateView({ target_type: 'catalogue_fund', target_id: 'oldkey', target_source_key: null, ground: 'retired_uid', shared_website: false, retired: true, moved_to: 'cat-new' });
  assert.deepEqual([moved.target.id, moved.ground, moved.blocked], ['cat-new', 'retired_uid', null]);
});

/* ------------------------------------------------------------------ bulk mapping (FND-I09) */

test('a bulk file is read in memory, previewed, then applied with the preview\'s digest; the result is ids and counts only', async () => {
  const { api, calls, staged } = stubWorker();
  const rows = staged.slice(0, 40);
  const csv = ['source_key,provider_record_id,kind,decision,reason', ...rows.map((r, i) => `${r.source_key},${r.provider_record_id},vehicle,${i % 4 ? 'reject' : 'create'},${i % 4 ? 'out_of_scope' : ''}`)].join('\r\n');
  const list = readMappingFile(csv);
  assert.equal(list.rows, 40);
  assert.deepEqual(list.byDecision, { create: 10, reject: 30 });
  const preview = await api.bulkPreview({ entries: list.entries });
  assert.equal(preview.writes, 'none');
  const result = await api.bulkApply({ entries: list.entries, preview_digest: preview.preview_digest });
  assert.deepEqual([result.written, result.unchanged], [40, 0]);
  assert.deepEqual(calls.map((c) => c.route), ['POST /mappings/bulk/preview', 'POST /mappings/bulk/apply']);
  // The same list again writes nothing.
  assert.equal((await api.bulkApply({ entries: list.entries, preview_digest: preview.preview_digest })).written, 0);
  // JSON entries read the same.
  const json = readMappingFile(JSON.stringify({ entries: [{ source_key: 'invented_funds', provider_record_id: 'f-0001', kind: 'vehicle', decision: 'link', ground: 'name_key', target: { type: 'catalogue_fund', id: 'cat-invented-1' } }] }));
  assert.deepEqual(json.entries[0].target, { type: 'catalogue_fund', id: 'cat-invented-1' });
});

test('a bulk list naming a shared-website record is refused whole, and a bad file stops in a fixed sentence', async () => {
  const { api } = stubWorker();
  const list = readMappingFile(`source_key,provider_record_id,kind,decision\ninvented_funds,f-0001,vehicle,create\ninvented_funds,f-shared-1,vehicle,create\n`);
  await assert.rejects(api.bulkPreview({ entries: list.entries }), (e) => {
    assert.equal(refusalSentence(e), 'The list names a record whose website is shared. Decide that one alone. Nothing was applied. (source invented_funds, record f-shared-1)');
    return true;
  });
  const sentence = (text) => { try { readMappingFile(text); } catch (e) { assert.ok(e instanceof MappingProblem); return e.message; } return null; };
  assert.equal(sentence(''), 'The mapping file holds no rows. Nothing was sent.');
  assert.equal(sentence(`{ "entries": [${MARK}`), 'The mapping file is not a list of decisions: it is neither a CSV with a header row nor JSON entries. Nothing was sent.');
  assert.equal(sentence('source_key,provider_record_id,kind,decision,note\na,b,vehicle,create,secret'), 'The mapping file has a column this list does not take: note. Nothing was sent.');
  assert.equal(sentence(`source_key,provider_record_id,kind,decision,${MARK} name with @ sign\n`), 'The mapping file has a column this list does not take: a column. Nothing was sent.');
  // A file with no header row: its first row's cells are never echoed as column names.
  assert.equal(sentence(`invented_funds,f-1,vehicle,create\n`), 'The mapping file has a column this list does not take: a column. Nothing was sent.');
  assert.equal(sentence('source_key,provider_record_id,decision\n'), 'The mapping file has no kind column. Nothing was sent.');
  assert.equal(sentence(`source_key,provider_record_id,kind,decision\ninvented_funds,f-1,vehicle,"create\n${MARK} more"`), 'Row 1, column decision of the mapping file is not a short code or id. Nothing was sent.');
  assert.equal(sentence(`source_key,provider_record_id,kind,decision\ninvented_funds,,vehicle,create`), 'Row 1, column provider_record_id of the mapping file is not a short code or id. Nothing was sent.');
  assert.equal(sentence(['source_key,provider_record_id,kind,decision', ...Array.from({ length: 501 }, (_, i) => `s,${i},vehicle,create`)].join('\n')), 'The mapping file holds more than 500 rows, more than one list may carry. Nothing was sent.');
  assert.equal(sentence(JSON.stringify([{ source_key: 's', provider_record_id: 'p', kind: 'vehicle', decision: 'create', note: `${NOTE}` }])), 'The mapping file has a column this list does not take: note. Nothing was sent.');
});

/* ------------------------------------------------------------------ the report (FND-I12) */

test('the report prints the Worker\'s five counts per source and kind; they sum; nothing missing reads 0; the export is counts only', async () => {
  const { api, staged } = stubWorker();
  for (const r of staged.slice(0, 12)) await api.decide({ source_key: r.source_key, provider_record_id: r.provider_record_id, kind: 'vehicle', decision: 'reject', reason: 'out_of_scope' });
  const answer = await api.report();
  const sources = reportSources(answer.summary);
  const funds = sources.find((s) => s.source_key === 'invented_funds');
  assert.deepEqual([funds.records.staged, funds.records.rejected, funds.records.unresolved, funds.records.no_decision], [231, 12, 219, 219]);
  assert.equal(funds.agrees, true);
  assert.deepEqual(funds.kinds.map((k) => [k.kind, k.staged]), [['vehicle', 12], ['unclassified', 219]]);
  // A count the Worker did not send is null (Not recorded), never 0; and a total that does not add up says so.
  const thin = reportSources({ sources: [{ source_key: 'x', records: { staged: 3, created: 1 } }] })[0];
  assert.equal(thin.records.linked, null);
  assert.equal(thin.agrees, null);
  assert.equal(sumsAgree({ staged: 3, created: 1, linked: 1, retained_private: 0, unresolved: 0, rejected: 0, no_decision: 0, awaiting_promotion: 0 }), false);
  const exported = summaryExport(answer.summary);
  assert.doesNotMatch(exported, new RegExp(MARK), 'no run id, record id or label in the export');
  assert.doesNotMatch(exported, /provider_record_id|record_id|run_uid|label/);
  assert.equal(JSON.parse(exported).sources.find((s) => s.source_key === 'invented_funds').records.staged, 231);
});

/* ------------------------------------------------------------------ private data */

test('the planted marker reaches no console call, storage write, address, thrown problem or refusal sentence', async () => {
  const seen = [];
  const original = { ...console };
  for (const m of ['log', 'info', 'warn', 'error', 'debug']) console[m] = (...a) => { seen.push(['console', a.map(String).join(' ')]); };
  const store = { setItem: (k, v) => seen.push(['storage', `${k}=${v}`]), getItem: () => null, removeItem: () => {} };
  const had = { localStorage: globalThis.localStorage, sessionStorage: globalThis.sessionStorage };
  globalThis.localStorage = store; globalThis.sessionStorage = store;
  try {
    const { api, calls, staged } = stubWorker();
    forgetRows();
    const r = staged[3];
    await findRecordRef(api.list, r.record_id, { sleep: async () => {} });
    const data = await api.record({ source_key: r.source_key, provider_record_id: r.provider_record_id });
    capturedFields(data);
    await api.decide(decisionBody({ source_key: r.source_key, provider_record_id: r.provider_record_id }, { kind: 'vehicle', decision: 'retain_private', reason: 'other', note: `n ${NOTE}` }));
    for (const bad of [`${MARK}`, `source_key,provider_record_id,kind,decision\n${MARK},${MARK},${MARK} x,${MARK}`]) {
      try { readMappingFile(bad); } catch (e) { seen.push(['thrown', e.message]); }
    }
    try { await api.decide({ source_key: r.source_key, provider_record_id: r.provider_record_id, kind: 'vehicle', decision: 'reject' }); } catch (e) { seen.push(['refusal', refusalSentence(e)]); }
    for (const c of calls) if (c.address) seen.push(['address', c.address]);
    rememberRows(await api.list({}).then((p) => p.records));
  } finally {
    Object.assign(console, original);
    globalThis.localStorage = had.localStorage; globalThis.sessionStorage = had.sessionStorage;
  }
  assert.ok(seen.some(([k]) => k === 'thrown') && seen.some(([k]) => k === 'refusal') && seen.some(([k]) => k === 'address'));
  for (const [where, text] of seen) {
    assert.doesNotMatch(text, new RegExp(`${MARK}|${NOTE}`), `${where} carries a record value: ${text}`);
    assert.notEqual(where, 'storage');
    assert.notEqual(where, 'console');
  }
});

test('the client sends ids, notes and lists only in POST bodies; its one query is built from codes', () => {
  const api = read('frontend/src/lib/api/researchSourceMappings.js');
  const paths = [...api.matchAll(/request\((`[^`]+`|'[^']+')/g)].map((m) => m[1]);
  assert.deepEqual(paths, [
    `\`/research-source-imports/mappings\${mappingQuery(filters)}\``, `\`/research-source-imports/mappings/report\${offsetOf(offset)}\``,
    "'/research-source-imports/mappings/record'", "'/research-source-imports/mappings/decide'",
    "'/research-source-imports/mappings/bulk/preview'", "'/research-source-imports/mappings/bulk/apply'",
  ]);
  // Every method is a route the mapping router mounts.
  const router = read('cloudflare-worker/src/routes/research_source_mappings.ts');
  for (const [verb, route] of [['get', '/mappings'], ['get', '/mappings/report'], ['post', '/mappings/record'], ['post', '/mappings/decide'], ['post', '/mappings/bulk/preview'], ['post', '/mappings/bulk/apply']]) {
    assert.ok(router.includes(`r.${verb}('${route}'`), `${verb} ${route} is mounted`);
  }
  assert.match(router, /export const mount: RouteMount = \{ path: '\/api\/research-source-imports'/);
  // The pages put nothing from a record in an address: the only record parameter is the store's numeric id.
  for (const f of ['StagedRecords.jsx', 'SourceRecord.jsx', 'SourceImportReport.jsx', 'BulkMapping.jsx']) {
    const src = read(`frontend/src/pages/research/imports/${f}`);
    for (const m of src.matchAll(/to=\{`([^`]+)`\}/g)) assert.match(m[1], /^\/research\/(source-imports\/(records\/\$\{r\.record_id\}|runs\/\$\{encodeURIComponent\([a-z_.]+\)\})|funds\/catalog\/\$\{encodeURIComponent\([a-z._]+\)\})$/, `${f}: ${m[1]}`);
    assert.doesNotMatch(src, /document\.title/);
    assert.doesNotMatch(src, /useSearchParams|navigator\.clipboard/);
  }
});

/* ------------------------------------------------------------------ first frames */

test('each new page draws its first frame: the gate marks, the views and a skeleton, never a zero or an empty list', () => {
  const h = React.createElement;
  const at = (path, route, el) => renderToStaticMarkup(h(MemoryRouter, { initialEntries: [path] }, h(Routes, null, h(Route, { path: route, element: h(el) }))));
  const list = at('/research/source-imports/records', '/research/source-imports/records', StagedRecords);
  assert.match(list, /Staged records/);
  assert.match(list, /Super admin only/);
  assert.match(list, /Loading staged records/);
  assert.match(list, /No free-text search and no export/);
  assert.doesNotMatch(list, /0<\/b> staged records/);
  const one = at('/research/source-imports/records/101', '/research/source-imports/records/:id', SourceRecord);
  assert.match(one, /Record 101/);
  assert.match(one, /Finding the record/);
  assert.doesNotMatch(one, /No decision has been recorded/);
  const rep = at('/research/source-imports/report', '/research/source-imports/report', SourceImportReport);
  assert.match(rep, /Reconciliation report/);
  assert.match(rep, /Counting outcomes/);
  assert.doesNotMatch(rep, /Nothing to report|Export summary counts<\/button>/);
  const tabs = renderToStaticMarkup(h(MemoryRouter, null, h(ConsoleTabs, { current: 'records' })));
  assert.match(tabs, /aria-current="page"[^>]*>Staged records/);
  // D7755 built Columns and Promote over #7747's and #7751's routes: every view is a link.
  assert.match(tabs, /href="\/research\/source-imports\/columns"[^>]*>Columns/);
  assert.match(tabs, /href="\/research\/source-imports\/promote"[^>]*>Promote/);
  assert.doesNotMatch(tabs, /aria-disabled/);
});
