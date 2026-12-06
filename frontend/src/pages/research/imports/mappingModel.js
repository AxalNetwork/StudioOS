/**
 * D7753 part 2 (#7753) — the source import console's mapping model (boards FND-I07 to FND-I09 and FND-I12), with no
 * React: the words for the Worker's codes (D7746), the record as captured split into its fields and its private part,
 * a decision's body, a bulk mapping file read in memory, the Worker's refusals read by code, and the report's rows as
 * the Worker counted them.
 *
 * Private data. A record's values reach this module only from the one audited read (`POST /mappings/record`) and are
 * handed back to the page to draw; nothing here stores, logs or reports them. Every problem is a `MappingProblem`
 * whose message is a fixed sentence naming at most a row number and a column of the mapping file. A refusal is read
 * by its code and the ids the Worker names; its body is never printed. No count is made here: the report's figures are
 * the Worker's, and `sumsAgree` only checks that they add up.
 */
import { failureKind, refusalCode } from './importRun';

export { failureKind };

/* ------------------------------------------------------------------ the Worker's lists (D7746) */

// D7754 (#7754): the kind, decision, target-type, ground, reason-code and outcome lists are the Worker's, read from the
// `vocabulary` its list and record reads return (`vocabularyOf`). No copy is kept here; the Worker checks every code.
export const SHARED_WEBSITE = 'shared_website';
/** Entries one bulk list may carry (`MAPPING_LIMITS.MAX_LIST`), and a private note's length. */
export const MAX_LIST = 500;
export const NOTE_CHARS = 280;
/** One request starts at most this often while a record is looked up page by page (60 a minute per user). */
export const PACE_MS = 1_100;

export const KIND_LABEL = Object.freeze({
  manager: 'Manager', vehicle: 'Vehicle', accelerator: 'Accelerator', resource: 'Resource', company: 'Company',
  funding_round: 'Funding round', individual: 'Individual', unclassified: 'Kind not decided',
});
export const DECISION_LABEL = Object.freeze({ create: 'Create', link: 'Link', retain_private: 'Retain privately', reject: 'Reject', none: 'No decision' });
export const OUTCOME_LABEL = Object.freeze({
  created: 'Created', linked: 'Linked', retained_private: 'Retained privately', rejected: 'Rejected', unresolved: 'Unresolved',
  no_decision: 'Unresolved · no decision', awaiting_promotion: 'Unresolved · decided, awaiting promotion',
});
export const GROUND_LABEL = Object.freeze({
  name_key: 'Same name', manager_fund_number: 'Manager plus fund number', website_host: 'Same website host',
  retired_uid: 'A retired catalogue uid', operator_verified: 'Checked by a person',
});
export const REASON_LABEL = Object.freeze({
  not_an_investor: 'Not an investor', duplicate_in_source: 'A duplicate in its source', out_of_scope: 'Out of scope',
  insufficient_evidence: 'Not enough evidence', about_a_person: 'About a person', closed_or_defunct: 'Closed or defunct',
  verified_by_operator: 'Verified by the operator', other: 'Other',
});
export const FLAG_LABEL = Object.freeze({ shared_website: 'Shared website' });

const CODE = /^[a-z][a-z0-9_]{0,79}$/;
const SOURCE_KEY = /^[a-z][a-z0-9_.-]{0,99}$/;
/** A code as words: its label if it has one, else the code itself (a code is never free text). */
export const words = (labels, code) => (typeof code === 'string' && labels[code]) || (typeof code === 'string' && CODE.test(code) ? code : '');

/**
 * The Worker's lists from a read's `vocabulary` (`services/researchSourceMapping.ts` VOCABULARY), checked as codes.
 * Null when the read sent none or a malformed one: the page then offers no choice and says so, never a list of its own.
 */
export function vocabularyOf(read) {
  const v = read?.vocabulary;
  if (!v || typeof v !== 'object') return null;
  const codes = (a) => (Array.isArray(a) && a.length && a.every((x) => typeof x === 'string' && CODE.test(x)) ? Object.freeze([...a]) : null);
  const out = {
    kinds: codes(v.kinds), decisions: codes(v.decisions), targetTypes: codes(v.target_types), grounds: codes(v.grounds),
    reasonCodes: codes(v.reason_codes), outcomes: codes(v.outcomes), unresolved: codes(v.unresolved),
  };
  if (Object.values(out).some((x) => !x)) return null;
  const byKind = {};
  for (const k of out.kinds) {
    const d = codes(v.kind_decisions?.[k]);
    if (!d || !d.every((x) => out.decisions.includes(x))) return null;
    byKind[k] = d;
  }
  return Object.freeze({ ...out, kindDecisions: Object.freeze(byKind) });
}

/** The decisions a kind may take here, as the Worker listed them; none without its lists. */
export const allowedDecisions = (vocab, kind) => vocab?.kindDecisions?.[kind] ?? [];

/** The outcome a list row or a record reads, in the board's words. A create reads Created only once promoted. */
export function outcomeLabel(row) {
  if (!row) return '';
  if (row.outcome === 'unresolved' && row.unresolved) return OUTCOME_LABEL[row.unresolved] ?? OUTCOME_LABEL.unresolved;
  return OUTCOME_LABEL[row.outcome] ?? '';
}

/** The filter options the list offers: the Worker's codes and its two "none" words; null without its lists. */
export function filterOptions(vocab) {
  if (!vocab) return null;
  return {
    kind: Object.freeze([...vocab.kinds, 'unclassified']),
    decision: Object.freeze([...vocab.decisions, 'none']),
    outcome: Object.freeze([...vocab.outcomes, ...vocab.unresolved]),
  };
}
export const filterWord = (key, code) => {
  if (key === 'kind') return words(KIND_LABEL, code);
  if (key === 'decision') return words(DECISION_LABEL, code);
  if (key === 'outcome') return words(OUTCOME_LABEL, code);
  if (key === 'flag') return words(FLAG_LABEL, code);
  return typeof code === 'string' && SOURCE_KEY.test(code) ? code : '';
};

/** A count as the Worker sent it: a whole number at least 0, else null (drawn Not recorded, never 0). */
export const workerCount = (n) => (Number.isSafeInteger(n) && n >= 0 ? n : null);

/** "Showing 1–100 of 2,191", from the Worker's own offset and total; null when either is missing. */
export function pageLine({ offset, count = 0, total }) {
  const t = workerCount(total);
  const o = workerCount(offset);
  if (t == null || o == null) return null;
  if (!count) return `Showing 0 of ${t.toLocaleString('en-US')}`;
  return `Showing ${(o + 1).toLocaleString('en-US')}–${(o + count).toLocaleString('en-US')} of ${t.toLocaleString('en-US')}`;
}

/**
 * What a page of the list is (D7754): `rows`; `zero`, the Worker's total is 0; `past_end`, this page is empty while
 * the total is not (an offset past the last page, as after a removal); `unrecorded`, the total is missing.
 */
export function listPageState(data, rows) {
  const total = workerCount(data?.total);
  if (total == null) return 'unrecorded';
  if (rows.length) return 'rows';
  return total === 0 ? 'zero' : 'past_end';
}

/* ------------------------------------------------------------------ problems, as fixed sentences */

const rowOf = (i) => (Number.isSafeInteger(i) ? `Row ${i + 1}` : 'A row');
/**
 * A column name the page may print: one of the names this list knows, else "a column". A file with no header row
 * would put its first row's cells where the names go, so an unknown name is never echoed.
 */
const KNOWN_NAMES = new Set(['source_key', 'provider_record_id', 'kind', 'decision', 'ground', 'target_type', 'target_id', 'target_source_key', 'reason', 'note', 'target']);
const columnOf = (c) => (typeof c === 'string' && KNOWN_NAMES.has(c) ? c : 'a column');

export const SENTENCES = Object.freeze({
  unreadable: () => 'The mapping file could not be read in this browser. Nothing was sent.',
  empty: () => 'The mapping file holds no rows. Nothing was sent.',
  not_mapping: () => 'The mapping file is not a list of decisions: it is neither a CSV with a header row nor JSON entries. Nothing was sent.',
  unknown_column: (p) => `The mapping file has a column this list does not take: ${columnOf(p.column)}. Nothing was sent.`,
  missing_column: (p) => `The mapping file has no ${columnOf(p.column)} column. Nothing was sent.`,
  bad_row: (p) => `${rowOf(p.index)} of the mapping file is not in the expected shape. Nothing was sent.`,
  bad_cell: (p) => `${rowOf(p.index)}, column ${columnOf(p.column)} of the mapping file is not a short code or id. Nothing was sent.`,
  too_long: () => `The mapping file holds more than ${MAX_LIST} rows, more than one list may carry. Nothing was sent.`,
  kind_required: () => 'Say what the record is first.',
  lists_missing: () => 'The Worker sent no kind, decision or reason-code lists with this record, so no decision can be chosen here. Read the record again.',
  decision_required: () => 'Choose a decision first.',
  target_required: () => 'A link needs a target: choose a candidate.',
  reason_required: () => 'This decision needs a reason code.',
  note_too_long: () => `A note is at most ${NOTE_CHARS} characters.`,
  record_unknown: () => 'No staged record has this id. It may have been removed.',
  unexpected: () => 'Something went wrong in this browser. Nothing more was sent.',
});

/** A problem the page can show: its message is a fixed sentence and nothing else. */
export class MappingProblem extends Error {
  constructor(code, params = {}) {
    const make = SENTENCES[code] || SENTENCES.unexpected;
    super(make({ index: params.index, column: params.column }));
    this.name = 'MappingProblem';
    this.code = SENTENCES[code] ? code : 'unexpected';
    this.sentence = String(this.message);
  }
}
export const problemSentence = (e) => (e instanceof MappingProblem ? e.sentence : SENTENCES.unexpected());

/* ------------------------------------------------------------------ the Worker's refusals, by code */

const REFUSALS = Object.freeze({
  support_session_refused: 'Not available during a support session. Nothing is read or written.',
  filter_invalid: 'A filter is not one this list accepts.',
  unknown_record: 'No staged record has that id. Nothing was written.',
  kind_invalid: 'The Worker does not take that kind.',
  decision_invalid: 'The Worker does not take that decision.',
  decision_not_allowed_for_kind: 'A company, a funding round or an individual can only be retained privately or rejected here.',
  ground_invalid: 'The Worker does not take that ground.',
  ground_required: 'A link needs the ground it rests on.',
  ground_not_supported: 'That ground is not borne out by this record\'s candidates for that target.',
  reason_invalid: 'The Worker does not take that reason code.',
  reason_required: 'This decision needs a reason code.',
  note_invalid: `A note is at most ${NOTE_CHARS} characters.`,
  target_invalid: 'The target is not a catalogue uid or a staged record.',
  target_required: 'A link needs a target.',
  target_not_allowed: 'Only a link takes a target and a ground.',
  target_not_served: 'That uid is not a served catalogue row. Nothing was written.',
  target_uid_retired: 'That uid was retired. Link to the uid it moved to. Nothing was written.',
  target_unknown_record: 'The target names no staged record. Nothing was written.',
  self_link: 'A record cannot link to itself.',
  link_target_not_create: 'A link to a staged record needs that record to carry Create. Links do not chain.',
  link_kind_mismatch: 'A record can only link to a staged record of its own kind.',
  record_is_link_target: 'Other records link to this one, so it must stay a Create. Change those first.',
  record_promoted: 'This record was promoted, so its decision stands.',
  shared_website_ground: 'A shared website can never be the only ground for a link. Nothing was written.',
  shared_website_in_list: 'The list names a record whose website is shared. Decide that one alone. Nothing was applied.',
  entries_required: 'The list holds no entries.',
  list_too_long: `A list may carry at most ${MAX_LIST} entries. Nothing was applied.`,
  duplicate_entry: 'A record appears twice in the list. Nothing was applied.',
  preview_digest_required: 'Preview the list before applying it.',
  preview_stale: 'A named record changed since the preview. Preview again. Nothing was applied.',
  state_changed: 'Decisions or records changed while this was being done. Read again. Nothing was written.',
  body_too_large: 'The request is larger than the Worker accepts. Nothing was written.',
  invalid_json: 'The Worker could not read the request. Nothing was written.',
  storage_unavailable: 'The store could not be reached, so nothing was changed. Try again.',
  step_up_required: 'This change needs a recent step-up. Confirm with your authenticator and save again.',
});
const GENERIC = 'The Worker refused this request. Nothing was written by it.';

/** The ids a refusal names, as the page may print them: a row number, a source key and a provider record id. */
export function refusalNames(e) {
  const names = e?.data?.names;
  if (!names || typeof names !== 'object') return null;
  const out = {};
  if (Number.isSafeInteger(names.index) && names.index >= 0) out.row = names.index + 1;
  if (typeof names.source === 'string' && SOURCE_KEY.test(names.source)) out.source = names.source;
  if (typeof names.provider_record_id === 'string' && /^[\x21-\x7e]{1,200}$/.test(names.provider_record_id)) out.record = names.provider_record_id;
  return Object.keys(out).length ? out : null;
}

/** The sentence for a Worker refusal: our words for its code, then the row and ids it names. Never its body. */
export function refusalSentence(e) {
  const code = refusalCode(e);
  const base = code && REFUSALS[code] ? REFUSALS[code] : code ? `${GENERIC} (${code})` : GENERIC;
  const n = refusalNames(e);
  if (!n) return base;
  const at = [n.row ? `row ${n.row}` : null, n.source ? `source ${n.source}` : null, n.record ? `record ${n.record}` : null].filter(Boolean).join(', ');
  return `${base} (${at})`;
}

/** How a failed read reads to a page: refused (a 403 draws the existing notice), missing (404), or unavailable. */
export function readFailure(e) {
  const kind = failureKind(e);
  if (kind === 'refused') return 'refused';
  if (Number(e?.status) === 404) return 'missing';
  return 'unavailable';
}

/* ------------------------------------------------------------------ one record as captured */

/** A cell as the page draws it, or null when it is blank. Arrays read as their items; any other shape is named. */
export function cellText(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value.length ? value : null;
  if (Array.isArray(value)) {
    const items = value.filter((v) => v !== null && v !== undefined && v !== '').map((v) => (typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : '…'));
    return items.length ? items.join(' · ') : null;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '…';
}

/**
 * The record's fields in the source's column order, and its private part. A contact column (#7739 Q3 B) was left out
 * before upload, so it reads Withheld; were a contact cell ever stored it is masked until Show. Blank and absent are
 * kept apart: "Blank in the source" is an empty cell, "Not in this row" a column the row did not have.
 */
export function capturedFields(read) {
  const columns = Array.isArray(read?.columns) ? read.columns : [];
  const pairs = Array.isArray(read?.cells) ? read.cells : null;
  const cells = new Map();
  for (const p of pairs ?? []) if (Array.isArray(p) && typeof p[0] === 'string' && !cells.has(p[0])) cells.set(p[0], p[1]);
  const fields = [];
  const privatePart = [];
  const known = new Set();
  for (const c of columns) {
    if (!c || typeof c.column !== 'string') continue;
    known.add(c.column);
    const has = cells.has(c.column);
    const text = has ? cellText(cells.get(c.column)) : null;
    if (c.class === 'contact') {
      privatePart.push({ column: c.column, state: has && text !== null ? 'masked' : 'withheld', text: has ? text : null });
      continue;
    }
    fields.push({ column: c.column, class: c.class ?? null, role: c.role ?? null, state: !has ? 'absent' : text === null ? 'blank' : 'value', text });
  }
  for (const [column, value] of cells) {
    if (known.has(column)) continue;
    const text = cellText(value);
    fields.push({ column, class: null, role: null, state: text === null ? 'blank' : 'value', text });
  }
  return { fields, privatePart, bodyRead: pairs !== null };
}

/** The decision history, newest first, as the Worker stores it. */
export const historyNewestFirst = (history) => (Array.isArray(history) ? [...history].sort((a, b) => Number(b.id) - Number(a.id)) : []);

/** A candidate as the page offers it: why it was suggested, and why it cannot be chosen when it cannot. */
export function candidateView(c) {
  const staged = c.target_type === 'staged_record';
  const key = `${c.target_type}|${c.target_source_key ?? ''}|${c.target_id}|${c.ground}`;
  // A retired uid is offered under its old uid; the link names the uid it moved to, on the same ground (D7746).
  const moved = Boolean(c.retired && typeof c.moved_to === 'string' && c.moved_to);
  let blocked = null;
  if (c.retired && !moved) blocked = 'This uid was retired and the Worker names no uid it moved to, so it cannot be linked.';
  else if (c.shared_website) blocked = 'Shared website: this host is on more than one record or a platform, so it cannot be the only ground, and no list may carry this record.';
  const id = moved ? c.moved_to : c.target_id;
  return {
    key, staged, target: { type: c.target_type, id, ...(staged ? { source_key: c.target_source_key } : {}) },
    ground: c.ground, groundLabel: words(GROUND_LABEL, c.ground), sharedWebsite: Boolean(c.shared_website), blocked,
    where: staged ? `staged in ${c.target_source_key}` : moved ? `catalogue row (moved from ${c.target_id})` : 'catalogue row',
  };
}

/** What stops a decision before it is sent (the Worker checks it again), as a fixed sentence, or null. */
export function decisionGap(form, vocab) {
  if (!form.kind) return SENTENCES.kind_required();
  if (!form.decision || !allowedDecisions(vocab, form.kind).includes(form.decision)) return SENTENCES.decision_required();
  if (form.decision === 'link' && !form.candidate) return SENTENCES.target_required();
  if ((form.decision === 'retain_private' || form.decision === 'reject' || (form.decision === 'link' && form.verified)) && !form.reason) return SENTENCES.reason_required();
  if (typeof form.note === 'string' && form.note.length > NOTE_CHARS) return SENTENCES.note_too_long();
  return null;
}

/** The body `POST /mappings/decide` takes. Only a link carries a target and a ground. */
export function decisionBody(ref, form) {
  const link = form.decision === 'link';
  const note = typeof form.note === 'string' && form.note.trim() ? form.note : null;
  return {
    source_key: ref.source_key, provider_record_id: ref.provider_record_id, kind: form.kind, decision: form.decision,
    ...(link && form.candidate ? { target: form.candidate.target, ground: form.verified ? 'operator_verified' : form.candidate.ground } : {}),
    reason: form.reason || null,
    note,
  };
}

/* ------------------------------------------------------------------ a bulk mapping file, in memory */

export const MAPPING_COLUMNS = Object.freeze(['source_key', 'provider_record_id', 'kind', 'decision', 'ground', 'target_type', 'target_id', 'target_source_key', 'reason']);
const REQUIRED = Object.freeze(['source_key', 'provider_record_id', 'kind', 'decision']);
const ID = /^[\x21-\x7e][\x20-\x7e]{0,199}$/;

/** RFC 4180 rows: quoted fields, doubled quotes, CRLF or LF. */
function csvRows(text) {
  const rows = [];
  let row = []; let cell = ''; let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') quoted = false; else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

/** One entry from a row of named cells. Only codes and ids: a note is never read from a file. */
function entryOf(cells, index) {
  const at = (c) => (typeof cells[c] === 'string' ? cells[c].trim() : cells[c]);
  for (const c of MAPPING_COLUMNS) {
    const v = at(c);
    if (v === undefined || v === null || v === '') continue;
    if (typeof v !== 'string' || !ID.test(v)) throw new MappingProblem('bad_cell', { index, column: c });
  }
  for (const c of REQUIRED) if (!at(c)) throw new MappingProblem('bad_cell', { index, column: c });
  const entry = { source_key: at('source_key'), provider_record_id: at('provider_record_id'), kind: at('kind'), decision: at('decision') };
  if (at('ground')) entry.ground = at('ground');
  if (at('reason')) entry.reason = at('reason');
  if (at('target_type') || at('target_id')) {
    entry.target = { type: at('target_type') || null, id: at('target_id') || null, ...(at('target_source_key') ? { source_key: at('target_source_key') } : {}) };
  }
  return entry;
}

/**
 * The entries of a mapping file chosen on this device: a CSV whose header names the columns, or JSON (an array of
 * entries, or `{ entries }`). Read in memory and dropped with the Sheet; never stored, never re-offered.
 */
export function readMappingFile(text) {
  if (typeof text !== 'string') throw new MappingProblem('unreadable');
  const body = text.replace(/^﻿/, '').trim();
  if (!body) throw new MappingProblem('empty');
  let named;
  if (body[0] === '[' || body[0] === '{') {
    let doc;
    try { doc = JSON.parse(body); } catch { throw new MappingProblem('not_mapping'); }
    const list = Array.isArray(doc) ? doc : Array.isArray(doc?.entries) ? doc.entries : null;
    if (!list) throw new MappingProblem('not_mapping');
    named = list.map((e, index) => {
      if (!e || typeof e !== 'object' || Array.isArray(e)) throw new MappingProblem('bad_row', { index });
      const flat = { ...e };
      if (e.target && typeof e.target === 'object') {
        delete flat.target;
        flat.target_type = e.target.type; flat.target_id = e.target.id;
        if (e.target.source_key !== undefined) flat.target_source_key = e.target.source_key;
      }
      for (const k of Object.keys(flat)) if (!MAPPING_COLUMNS.includes(k)) throw new MappingProblem('unknown_column', { column: k });
      return flat;
    });
  } else {
    const rows = csvRows(body);
    const header = (rows.shift() ?? []).map((h) => h.trim());
    for (const h of header) if (!MAPPING_COLUMNS.includes(h)) throw new MappingProblem('unknown_column', { column: h });
    for (const c of REQUIRED) if (!header.includes(c)) throw new MappingProblem('missing_column', { column: c });
    named = rows.map((r, index) => {
      if (r.length > header.length) throw new MappingProblem('bad_row', { index });
      return Object.fromEntries(header.map((h, i) => [h, r[i] ?? '']));
    });
  }
  if (!named.length) throw new MappingProblem('empty');
  if (named.length > MAX_LIST) throw new MappingProblem('too_long');
  const entries = named.map((cells, index) => entryOf(cells, index));
  const tally = {};
  for (const e of entries) tally[e.decision] = (tally[e.decision] ?? 0) + 1;
  return { entries, rows: entries.length, byDecision: tally };
}

/* ------------------------------------------------------------------ finding a record by the store's own id */

// The address carries the store's opaque record id only; the record read takes the source key and provider record
// id in its body. The list page remembers each row it was shown, in memory, so opening a record from it asks nothing
// more. Opened straight from its address, the record is found by reading the list page by page, paced.
const shown = new Map();

/** Remember the rows a list page showed: store id → its two keys. In memory, for this tab's life only. */
export function rememberRows(rows) {
  for (const r of Array.isArray(rows) ? rows : []) {
    if (Number.isSafeInteger(r?.record_id)) shown.set(r.record_id, { source_key: r.source_key, provider_record_id: r.provider_record_id });
  }
}
export const rememberedRef = (id) => shown.get(Number(id)) ?? null;
export const forgetRows = () => shown.clear();

const defaultSleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

/** The two keys of the record with this store id, from the list read page by page; null when no row has it. */
export async function findRecordRef(list, id, { sleep = defaultSleep, pace = PACE_MS } = {}) {
  const want = Number(id);
  if (!Number.isSafeInteger(want) || want <= 0) return null;
  const known = rememberedRef(want);
  if (known) return known;
  let offset = 0;
  for (let page = 0; page < 1_000; page++) {
    if (page > 0) await sleep(pace);
    const answer = await list({ offset });
    const rows = Array.isArray(answer?.records) ? answer.records : [];
    rememberRows(rows);
    const hit = rows.find((r) => r.record_id === want);
    if (hit) return { source_key: hit.source_key, provider_record_id: hit.provider_record_id };
    const next = answer?.next_offset;
    if (!Number.isSafeInteger(next) || next <= offset) return null;
    offset = next;
  }
  return null;
}

/* ------------------------------------------------------------------ the reconciliation report, as counted */

const TALLY = Object.freeze(['staged', 'created', 'linked', 'retained_private', 'unresolved', 'no_decision', 'awaiting_promotion', 'rejected']);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** A tally as the Worker sent it; a count it did not send is null (Not recorded), never 0. */
export function tallyOf(t) {
  return Object.fromEntries(TALLY.map((k) => [k, num(t?.[k])]));
}

/** Whether the five outcomes add up to the staged total, and the two unresolved sub-counts to unresolved. */
export function sumsAgree(t) {
  const v = tallyOf(t);
  if (TALLY.some((k) => v[k] === null)) return null;
  return v.created + v.linked + v.retained_private + v.unresolved + v.rejected === v.staged && v.no_decision + v.awaiting_promotion === v.unresolved;
}

/** The report's per-source rows and per-source kind rows, in the Worker's figures. */
export function reportSources(summary) {
  const sources = Array.isArray(summary?.sources) ? summary.sources : [];
  return sources.filter((s) => typeof s?.source_key === 'string').map((s) => ({
    source_key: s.source_key,
    records: tallyOf(s.records),
    agrees: sumsAgree(s.records),
    kinds: Object.entries(s.kinds && typeof s.kinds === 'object' ? s.kinds : {}).map(([kind, t]) => ({ kind, ...tallyOf(t), agrees: sumsAgree(t) })),
    manifest: s.manifest ?? null,
  }));
}

/** The summary export: counts per source and kind, and the unit. No record id, no run id, no label. */
export function summaryExport(summary) {
  const sources = reportSources(summary).map((s) => ({
    source_key: s.source_key, records: s.records,
    kinds: Object.fromEntries(s.kinds.map(({ kind, agrees, ...t }) => [kind, t])),
  }));
  return JSON.stringify({ unit: 'records', note: 'Source records, not funds.', sources, links_without_staged_record: num(summary?.links_without_staged_record) }, null, 2);
}
