/**
 * D7755 (#7755) — the console's model for column rules and promotion (boards FND-I10 to FND-I12), with no React: the
 * words for the Worker's codes (D7747, D7751), what a source's terms allow, how a write ended, and the one unsettled
 * promotion a source may have.
 *
 * The Worker's words. A refusal is still read by its code only, as this folder's README asks, so its body is never
 * printed. The sentences below are the Worker's own, word for word; the console's test reads the two route files and
 * fails when they differ. No count is made here: a figure the Worker did not send stays null and is drawn Not recorded.
 */
import { failureKind, refusalCode } from './importRun';
import { workerCount } from './mappingModel';

/* ------------------------------------------------------------------ the Worker's sentences, by code */

const SHARED = {
  support_session_refused: 'A support session cannot read or change Research imports.',
  invalid_json: 'The request was not valid JSON, so nothing was read or written.',
  body_too_large: 'The request is larger than this route accepts, so nothing was read or written.',
  source_key_invalid: 'Give a valid source key.',
  unknown_source: 'No column rules exist for that source key. A source gets them when its first run opens.',
};
/** `REFUSAL_SENTENCES` of routes/research_source_rules.ts. */
export const RULE_SENTENCES = Object.freeze({
  ...SHARED,
  column_required: 'Name the column.',
  unknown_column: 'That source has no such column.',
  change_required: 'Say what to change. Nothing was written.',
  class_fixed: 'A column\'s class was fixed when the source\'s first run opened. To change it, remove the source and apply it again.',
  role_invalid: 'That role is not one this list accepts.',
  destination_invalid: 'That destination is not one this list accepts.',
  destination_not_for_contact: 'A contact column is held privately and feeds nothing.',
  serve_invalid: 'Serve is true or false.',
  serve_contact_refused: 'A contact column is never served.',
  serve_needs_destination: 'A column held privately is not served. Give it a destination first.',
  serve_not_permitted: 'This source\'s terms do not allow this column to be served. The refusal names the reason.',
  source_name_invalid: 'Give the list name as text, or null.',
  source_name_unknown: 'That list name has no terms review row.',
  kinds_invalid: 'Allowed kinds are a list of the kinds this import can create or link, each once. A company, a funding round and an individual are only kept privately or rejected.',
  served_columns_not_permitted: 'Served columns would lose their permission under this change. Stop serving them first. Nothing was written.',
  state_changed: 'The source changed while this was being done. Read again. Nothing was written.',
  storage_unavailable: 'The store could not be reached, so nothing was changed. Try again.',
});
/** `REFUSAL_SENTENCES` of routes/research_source_promotions.ts: whole requests, and one record inside an answer. */
export const PROMOTION_SENTENCES = Object.freeze({
  ...SHARED,
  provider_record_id_required: 'Name the record by its provider record id.',
  filter_invalid: 'The offset is a whole number from 0.',
  no_list_name: 'This source has no list name, so nothing of it can be promoted.',
  no_review: 'This source’s list has no terms review, so nothing of it can be promoted.',
  verdict_not_allowed: 'This source’s list may not be shown, so nothing of it can be promoted.',
  no_published_address: 'This source’s list has no published address to cite, so nothing of it can be promoted.',
  flags_stale: 'Some records have not been checked by the current quality rules. Recompute the flags first. Nothing was written.',
  records_required: 'Name each record to promote once, by its provider record id.',
  too_many_records: 'A request may promote at most 20 records, and fewer when they carry many statements. Nothing was written.',
  idempotency_key_required: 'Give the request an idempotency key of 8 to 200 characters.',
  idempotency_key_reused: 'That idempotency key already promoted other records. Use a new key. Nothing was written.',
  state_changed: 'A decision, a record, the list or the catalogue changed while this was being done. Preview again. Nothing was written.',
  outcome_unknown: 'The store did not answer, so it is not known whether this was written. Send the same request again.',
  not_promoted: 'That record has no standing promotion. Nothing was written.',
  still_referenced: 'Something else names this catalogue entry, so it was not removed. The counts say what. Nothing was written.',
  reason_invalid: 'Give one of the listed reasons.',
  rows_outside_promotion: 'This list has rows or statements that were not promoted here, so it cannot be withdrawn here. Nothing was written.',
  storage_unavailable: 'The store could not be reached. Try again.',
  unresolved: 'No decision has been made on this record.',
  retained_private: 'This record is kept privately.',
  rejected: 'This record was rejected.',
  not_staged: 'No staged record has that provider record id.',
  kind_not_catalogue: 'A company, a funding round or an individual is never a Funds catalogue entry.',
  kind_not_allowed: 'This source may not promote records of this kind.',
  name_not_served: 'The record has no name that may be shown.',
  held_for_review: 'A catalogue entry already has this name or website. A person needs to decide whether they are the same.',
  uid_reserved: 'The id this record would get is reserved for another list.',
  uid_taken: 'The id this record would get is already in use.',
  uid_retired: 'The id this record would get was retired.',
  target_not_served: 'The entry this record links to is not shown in the catalogue, or is not promoted yet.',
  target_retired: 'The entry this record links to was moved to another id.',
  link_shared_website: 'The only ground for this link is a website that more than one record shares.',
  person_profile_link: 'The record points at one person’s profile, so it is not promoted.',
  fact_twice: 'Two columns of this record fill the same field.',
  already_promoted: 'This record is already promoted.',
});
/** `WITHDRAW_REASONS` of services/researchSourcePromotion.ts: the sentence members read. */
export const WITHDRAW_LABEL = Object.freeze({
  terms_changed: 'Withdrawn: the source’s terms no longer allow it to be shown.',
  publisher_request: 'Withdrawn: the publisher asked for it to be taken down.',
  promoted_in_error: 'Withdrawn: the list was published in error.',
  data_quality: 'Withdrawn: the records are not reliable enough to show.',
});
export const BLOCKER_LABEL = Object.freeze({
  contact_column: 'A contact column is never served', no_list_name: 'No list name, so no terms review',
  no_review: 'Terms not reviewed', verdict_not_allowed: 'The list’s terms do not allow it',
});
export const SKIP_LABEL = Object.freeze({
  column_not_served: 'Column not served', contact_shaped: 'Looks like contact details', person_profile_link: 'Links to one person’s profile',
  blank: 'Blank', not_text: 'Not text', too_long: 'Too long', not_organisation_page: 'Not an organisation’s page',
});
export const COMPUTED_FLAG_LABEL = Object.freeze({
  'computed:shared_website': 'One website on more than one record', 'computed:period_month_conflict': 'Period contradicts its own month',
  'computed:checkbox_conflict': 'Two checkbox answers contradict', 'computed:repeated_tag': 'Repeated tag',
  'computed:two_units': 'Money text: two units', 'computed:symbol_heading_conflict': 'Money text: symbol contradicts the heading',
  'computed:trailing_question_mark': 'Money text: trailing question mark', 'computed:contact_shaped': 'Contact-shaped value in a non-contact column',
});
export const REFERENCE_LABEL = Object.freeze({
  saved_funds: 'saved funds', raise_prospects: 'raise prospects', project_subjects: 'project subjects', report_rows: 'report rows',
  vehicle_facts: 'vehicle facts', other_statements: 'other statements', linked_records: 'linked records', other_origins: 'other promotions',
  uid_moves: 'id moves', network_links: 'network links', identity_records: 'identity records', organization_links: 'organisation links',
});

const CODE = /^[a-z][a-z0-9_:]{0,79}$/;
const own = (o, k) => (typeof k === 'string' && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : null);
/** A code's words, else the code itself when it has a code's shape, else nothing. */
export const codeWord = (labels, code) => own(labels, code) ?? (typeof code === 'string' && CODE.test(code) ? code : '');
const plain = (s) => s.replace(/_/g, ' ');
/** `directory:name` → "Directory · name", `fact:cheque` → "Fact · cheque", `none` → "Held privately". */
export function destinationWord(code) {
  if (code === 'none') return 'Held privately';
  if (typeof code !== 'string' || !CODE.test(code)) return '';
  const [area, field] = code.split(':');
  if (!field) return code;
  return `${area[0].toUpperCase()}${area.slice(1)} · ${field === 'manager_aum' ? 'manager AUM' : plain(field)}`;
}
export const roleWord = (code) => (typeof code === 'string' && CODE.test(code) ? plain(code) : '');

/* ------------------------------------------------------------------ how a request ended */

const GENERIC = 'This request was refused and nothing was written.';
export const NOT_ANSWERED = 'The Worker did not answer, so it is not known whether this was written.';
const STEP_UP = 'This change needs a recent step-up. Confirm with your authenticator and send it again. Nothing was written.';
const RATE = 'Too many requests in a minute. Wait a moment, then send it again. Nothing was written.';
const SIGNED_OUT = 'You are signed out. Sign in and read this page again.';
const ELEVATION = 'This needs the Super Admin elevation on HQ. Nothing was written.';

/** The counts a refusal names, as `[words, n]`: what still names an entry, rows from elsewhere, records unchecked. */
export function refusalCounts(e) {
  const names = e?.data?.names;
  if (!names || typeof names !== 'object') return [];
  const out = [];
  const add = (label, n) => { const c = workerCount(n); if (label && c !== null) out.push([label, c]); };
  if (names.counts && typeof names.counts === 'object') for (const [k, n] of Object.entries(names.counts)) add(own(REFERENCE_LABEL, k) ?? (CODE.test(k) ? k : ''), n);
  add('rows from elsewhere', names.rows);
  if (names.max_statements === undefined) add('statements from elsewhere', names.statements);
  add('records not checked', names.stale_records);
  return out;
}

/**
 * How a failed write reads. `unknown`: it may have been written, so it is never drawn as done or as failed.
 * `unsent`: it stopped at the gate or the rate limit, so the same request may go again. `refused`: the Worker said no.
 * `answeredStore`: a 503 `storage_unavailable` whose sentence says nothing was changed is the Worker's answer.
 */
export function writeFailure(e, sentences, { answeredStore = false } = {}) {
  const code = refusalCode(e);
  const kind = failureKind(e);
  if (kind === 'rate') return { state: 'unsent', code, sentence: RATE, counts: [] };
  if (kind === 'step_up') return { state: 'unsent', code, sentence: STEP_UP, counts: [] };
  if (kind === 'signed_out') return { state: 'unsent', code, sentence: SIGNED_OUT, counts: [] };
  if (kind === 'refused') return { state: 'unsent', code, sentence: own(sentences, code) ?? ELEVATION, counts: [] };
  if (kind === 'transport') {
    if (answeredStore && code === 'storage_unavailable') return { state: 'refused', code, sentence: sentences.storage_unavailable, counts: [] };
    return { state: 'unknown', code, sentence: code === 'outcome_unknown' ? own(sentences, code) ?? NOT_ANSWERED : NOT_ANSWERED, counts: [] };
  }
  const blocker = own(BLOCKER_LABEL, e?.data?.names?.reason);
  const sentence = own(sentences, code) ?? (code ? `${GENERIC} (${code})` : GENERIC);
  return { state: 'refused', code, sentence: blocker ? `${sentence} ${blocker}.` : sentence, counts: refusalCounts(e) };
}

/** How a failed read reads: `refused` (the gate), `answered` (the Worker said why, by code), else `unavailable`. */
export function readOutcome(e, sentences) {
  const kind = failureKind(e);
  if (kind === 'refused' || kind === 'step_up') return { state: 'refused' };
  const code = refusalCode(e);
  if (kind === 'refusal' && own(sentences, code)) return { state: 'answered', code, sentence: sentences[code], counts: refusalCounts(e) };
  return { state: 'unavailable' };
}

/* ------------------------------------------------------------------ a source's terms */

/**
 * What the terms on a source say, from the rules read. `held` is a person's decision that the list may not be shown;
 * `unavailable` is a read that failed or came back without them. The two never share a state.
 */
export function termsState(read) {
  if (read?.state !== 'ok') return read?.state === 'loading' || read?.state === 'idle' ? 'loading' : 'unavailable';
  const p = read.data?.publication;
  if (!p || typeof p !== 'object') return 'unavailable';
  if (!p.source_name) return 'no_list_name';
  if (!p.verdict) return 'no_review';
  return p.verdict === 'not allowed' ? 'held' : 'open';
}

/** Whether Serve may be offered for a column under the destination chosen: only where the Worker names no blocker. */
export const serveOffered = (column, destination) => column?.class !== 'contact' && column?.serve_blocked_by === null
  && typeof destination === 'string' && destination !== '' && destination !== 'none';

/** What a column's Serve reads: never offered, served now, set but stopped by the terms, or off with the Worker's reason. */
export function serveView(column) {
  if (column?.class === 'contact') return { state: 'never', text: 'Never offered', why: null };
  const why = own(BLOCKER_LABEL, column?.serve_blocked_by);
  if (column?.serve_now === true) return { state: 'yes', text: 'Yes', why: null };
  if (typeof column?.serve !== 'boolean' || column?.serve_blocked_by === undefined) return { state: 'unrecorded', text: null, why: null };
  if (column.serve) return { state: 'stopped', text: 'Set, not served now', why };
  return { state: 'no', text: 'No', why };
}

/** The body `POST /rules/column` takes: the source, the column and only what changed. Null when nothing did. */
export function columnBody(sourceKey, column, form) {
  const change = {};
  if ((form.role || null) !== (column.role ?? null)) change.role = form.role || null;
  if (form.destination !== column.destination) change.destination = form.destination;
  const serve = form.destination === 'none' || column.class === 'contact' ? false : form.serve;
  if (serve !== column.serve) change.serve = serve;
  return Object.keys(change).length ? { source_key: sourceKey, column: column.column, ...change } : null;
}

/** Flag rows as the Worker counted them. A rule it lists with no count carries no record once every record is checked. */
export function flagRows(flags, vocabulary) {
  const computed = flags?.computed && typeof flags.computed === 'object' ? flags.computed : null;
  const supplied = flags?.supplied && typeof flags.supplied === 'object' ? flags.supplied : null;
  if (!computed || !supplied) return null;
  const listed = Array.isArray(vocabulary?.computed_flags) ? vocabulary.computed_flags : [];
  const checked = workerCount(flags.stale_records) === 0;
  const codes = [...new Set([...Object.keys(computed), ...listed])];
  return [
    ...codes.map((code) => ({ code, word: codeWord(COMPUTED_FLAG_LABEL, code), from: 'Computed', n: workerCount(computed[code]), none: !(code in computed) && checked })),
    ...Object.keys(supplied).map((code) => ({ code, word: CODE.test(code) ? code : 'A supplied flag', from: 'Supplied with the file', n: workerCount(supplied[code]), none: false })),
  ];
}

/* ------------------------------------------------------------------ the preview and a promotion's result */

export const ACTION_LABEL = Object.freeze({ create: 'Create', link: 'Link', refused: 'Refused', already_promoted: 'Already promoted' });
const COUNTS = ['create', 'link', 'refused', 'already_promoted'];
const countsOf = (c) => Object.fromEntries(COUNTS.map((k) => [k, workerCount(c?.[k])]));

/** The preview in the Worker's figures. `nothing` only when the Worker counted no create and no link. */
export function previewView(answer) {
  const counts = countsOf(answer?.counts);
  const refusals = answer?.refusals && typeof answer.refusals === 'object' ? answer.refusals : null;
  return {
    counts, total: workerCount(answer?.total), offset: workerCount(answer?.offset), next: workerCount(answer?.next_offset),
    refusals: refusals ? Object.keys(refusals).map((code) => ({ code, word: codeWord(PROMOTION_SENTENCES, code), n: workerCount(refusals[code]) })) : null,
    held: refusals ? { n: workerCount(refusals.held_for_review), none: !('held_for_review' in refusals) } : null,
    records: Array.isArray(answer?.records) ? answer.records : [],
    // Would be written at values their decision was not made on, over the whole source. Null when the Worker sent no list.
    changed: Array.isArray(answer?.changed_since_review) ? answer.changed_since_review : null,
    moved: [
      ...(Array.isArray(answer?.restated_since_promotion) ? answer.restated_since_promotion : []).map((r) => ({ ...r, why: 'The source stated this record again since' })),
      ...(Array.isArray(answer?.redecided_since_promotion) ? answer.redecided_since_promotion : []).map((r) => ({ ...r, why: 'Its decision changed since' })),
    ],
    nothing: counts.create === 0 && counts.link === 0,
  };
}
export const offered = (record) => record?.action === 'create' || record?.action === 'link';

/**
 * What a promotion's answer proves. Complete only when the Worker read everything back; an answer without its own
 * figures proves nothing and is `unknown`, so the same request goes again.
 */
export function promotionResult(answer) {
  const written = workerCount(answer?.written);
  const back = answer?.read_back;
  if (written === null || !back || typeof back.complete !== 'boolean' || !Array.isArray(answer.records)) return { state: 'unknown' };
  const figures = { written, counts: countsOf(answer.counts), statements: workerCount(back.statements), expected: workerCount(back.expected) };
  if (answer.replayed === true) {
    figures.left = Array.isArray(answer.not_in_this_write) ? answer.not_in_this_write : [];
    return back.complete
      ? { state: 'replayed', tone: 'ok', text: 'Already written by the first request', ...figures }
      : { state: 'replayed', tone: 'warn', text: 'Written by the first request; not all of it stands now', ...figures };
  }
  if (written === 0) return { state: 'nothing', tone: 'neutral', text: 'Nothing was written', ...figures };
  return back.complete ? { state: 'complete', tone: 'ok', text: 'Complete · read back', ...figures } : { state: 'short', tone: 'warn', text: 'Written, but the read-back is short', ...figures };
}

/* ------------------------------------------------------------------ the one unsettled promotion of a source */

// A request whose outcome is unknown must go again with the same key and the same records, whatever the page does in
// between. Held in memory for this tab only: the ids are never stored, and after a reload the preview says what stands.
const unsettled = new Map();
const newKey = () => globalThis.crypto.randomUUID();
/** The attempt to send for these records: the source's unsettled one if it has one, else a new one with its own key. */
export const attemptFor = (sourceKey, ids) => unsettled.get(sourceKey) ?? Object.freeze({ source_key: sourceKey, provider_record_ids: Object.freeze([...ids]), idempotency_key: newKey() });
export const keepUnsettled = (attempt) => { unsettled.set(attempt.source_key, attempt); };
export const settle = (sourceKey) => { unsettled.delete(sourceKey); };
export const unsettledFor = (sourceKey) => unsettled.get(sourceKey) ?? null;

/* ------------------------------------------------------------------ the trail */

export const EVENT_LABEL = Object.freeze({ promoted: 'Promoted', undone: 'Undone', withdrawn: 'Withdrawn' });
/** The trail with each record's standing promotion marked: its newest event, when that event is `promoted`. */
export function trailRows(events) {
  const seen = new Set();
  return (Array.isArray(events) ? events : []).map((e) => {
    const id = typeof e?.provider_record_id === 'string' ? e.provider_record_id : null;
    const newest = id !== null && !seen.has(id);
    if (id !== null) seen.add(id);
    return { ...e, standing: newest && e.event === 'promoted' };
  });
}
/** The newest withdrawal on the trail, for a held source: who, when and the reason. */
export const lastWithdrawal = (events) => (Array.isArray(events) ? events : []).find((e) => e?.event === 'withdrawn') ?? null;
export const withdrawWord = (sourceKey) => `withdraw source ${sourceKey}`;
