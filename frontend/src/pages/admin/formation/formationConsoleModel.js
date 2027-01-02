/**
 * D6701 (#6701, H5 of #6680) — the rules and words of HQ's formation console
 * (boards HQI-01 to HQI-04 and HQI-10 to HQI-13 of
 * `design/incoming/HQ Formation Console Page.dc.html`): the queue, one case,
 * its action sheets and the filings board. Pure: no React, no request, no
 * clock (every "now" is the read's own `read_at`), so each rule is tested
 * without mounting.
 *
 * WHAT IS READ (services/formationQueue.ts, routes/admin_formation_cases.ts):
 * the queue row carries the case's reference, form, stage, party clocks and
 * whether it has an HQ owner. Since D11177 it also carries the names of its
 * company, project and partner firm, and never a person's; a name that is not
 * there says whether it is not recorded or could not be read. Counts and ages are the
 * Worker's; nothing here counts what it did not read.
 *
 * The Worker decides every action. `caseActions`, `eventChoices` and
 * `confirmPending` only say, before a button is pressed, what it would refuse
 * (services/formationHqActions.ts, formationFilings.ts, formationAssignments.ts).
 */
import { countryName, dayText, sameUser } from './formationEditorsModel.js';

/** The queue's saved views in the canvas's order. `all` includes closed cases, so it is not called "All open". */
export const VIEWS = Object.freeze([
  { key: 'all', label: 'All cases' },
  { key: 'unassigned', label: 'Unassigned' },
  { key: 'waiting_on_hq', label: 'Waiting on HQ' },
  { key: 'screening_review', label: 'Screening review' },
  { key: 'partner_late', label: 'Partner late' },
  { key: 'with_registry', label: 'With the registry' },
  { key: 'registry_question', label: 'Registry question' },
  { key: 'waiting_on_founder', label: 'Waiting on founder' },
  { key: 'closing', label: 'Closing' },
]);
export const viewLabel = (key) => VIEWS.find((v) => v.key === key)?.label || key;

/** A view's count as the Worker gave it, or null (never 0) when the reply has none. */
export function viewCount(reply, key) {
  const n = reply?.views?.[key];
  return Number.isInteger(n) ? n : null;
}

/** The Worker's three bands (formationQueue.ts AGE_BANDS): a word and a glyph, never colour alone. */
export const BANDS = Object.freeze({
  new: { label: 'Up to 2 days', tone: 'muted', glyph: '○' },
  aging: { label: 'Over 2 days', tone: 'amber', glyph: '◷' },
  late: { label: 'Over 7 days', tone: 'red', glyph: '▲' },
});

/** Who a case waits on: the canvas's letter beside the word. */
export const PARTIES = Object.freeze({
  founder: { glyph: 'F', label: 'Founder' },
  hq: { glyph: 'H', label: 'HQ' },
  partner: { glyph: 'P', label: 'Partner' },
  counsel: { glyph: 'C', label: 'Counsel' },
  registry: { glyph: 'R', label: 'Registry' },
  nobody: { glyph: '–', label: 'Nobody' },
});
export const partyLabel = (key) => PARTIES[key]?.label || words(key) || 'Not recorded';

export const INTENTS = Object.freeze({
  new_company: 'New company', convert_project: 'Convert a project', incorporate_company: 'Incorporate a company',
});
export const ROUTES = Object.freeze({ simple: 'Simple', specialist: 'Specialist' });
export const TRACKS = Object.freeze({ v2: 'New', legacy_v1: 'Legacy order' });
export const REQUEST_KINDS = Object.freeze({
  document: 'Provide a document', answer: 'Provide information', signature: 'Sign', identity: 'Verify identity', payment: 'Pay',
});
export const REQUEST_STATES = Object.freeze({
  open: { label: 'Open', tone: 'amber', glyph: '◷' },
  answered: { label: 'Answered', tone: 'violet', glyph: '◐' },
  returned: { label: 'Sent back', tone: 'amber', glyph: '↩' },
  accepted: { label: 'Accepted', tone: 'green', glyph: '✓' },
  cancelled: { label: 'Cancelled', tone: 'muted', glyph: '–' },
});
export const FILING_KINDS = Object.freeze({
  name_reservation: 'Name reservation', incorporation: 'Incorporation', tax_registration: 'Tax registration', vat: 'VAT', payroll: 'Payroll',
  beneficial_owner_register: 'Beneficial owner register', foreign_investment_notice: 'Foreign investment notice', other: 'Other filing',
});
export const FILING_STATES = Object.freeze({
  prepared: { label: 'Prepared', tone: 'muted', glyph: '○' },
  submitted: { label: 'Submitted', tone: 'violet', glyph: '↗' },
  queried: { label: 'Registry question', tone: 'amber', glyph: '?' },
  accepted: { label: 'Accepted', tone: 'green', glyph: '✓' },
  rejected: { label: 'Rejected', tone: 'red', glyph: '✕' },
  withdrawn: { label: 'Withdrawn', tone: 'muted', glyph: '–' },
});
export const DOCUMENT_CLASSES = Object.freeze({
  filing_pack: 'Filing pack', certificate: 'Certificate', registry_receipt: 'Registry receipt', registry_query: 'Registry question',
  rejection_notice: 'Rejection notice', evidence: 'Evidence', other: 'Other',
});
export const VISIBLE_TO = Object.freeze({ all: 'HQ, the partner and the founder', hq_partner: 'HQ and the partner', hq_only: 'HQ only' });

/** "partner_offer_expired" → "Partner offer expired"; '' for nothing. A sentence a person typed is left as it is. */
export function words(key) {
  const raw = String(key ?? '').trim();
  const s = raw.includes(' ') ? raw : raw.replace(/[_-]+/g, ' ').trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : '';
}

/* ------------------------------------------------------------------ *
 * Stages: the canvas's eleven over the Worker's fourteen
 * ------------------------------------------------------------------ */

export const STAGE_WORDS = Object.freeze({
  draft: 'Draft', options_shown: 'Options shown', chosen: 'Form chosen', structure_review: 'Structure review', details: 'Details',
  quoted: 'Quoted', paid: 'Paid', preparing: 'Preparing', ready_to_file: 'Ready to file', submitted: 'With the registry',
  registry_query: 'Registry question', registered: 'Registered', activating: 'Activating', handed_off: 'Handed off',
});

/**
 * The playbook's eleven stages as a display grouping of the case's own stages.
 * It adds no value to the backend: a row with no `from` is a stage the case
 * keeps no record of, and says so. `proof` is the document class that is the
 * row's evidence.
 */
export const PLAYBOOK = Object.freeze([
  { n: 1, name: 'Client intake', from: ['draft'] },
  { n: 2, name: 'Ownership and identity', from: [] },
  { n: 3, name: 'Location and management', from: [] },
  { n: 4, name: 'Business activities', from: [] },
  { n: 5, name: 'Existing assets and obligations', from: [] },
  { n: 6, name: 'Financing and governance', from: [] },
  { n: 7, name: 'Structure selection', from: ['options_shown', 'chosen', 'structure_review'], proof: 'choice' },
  { n: 8, name: 'Formation preparation', from: ['details', 'quoted', 'paid', 'preparing', 'ready_to_file'], proof: 'filing_pack' },
  { n: 9, name: 'Registration and ownership', from: ['submitted', 'registry_query', 'registered'], proof: 'certificate' },
  { n: 10, name: 'Operational activation', from: ['activating'] },
  { n: 11, name: 'Ongoing ownership', from: ['handed_off'] },
]);
const ORDER = PLAYBOOK.flatMap((p) => p.from);
export const playbookRow = (stage) => PLAYBOOK.find((p) => p.from.includes(stage)) || null;

/** "Stage 9 of 11 · Registration and ownership", or the legacy order's own words. */
export function stageLine(row) {
  if (row?.legacy) return { top: `Legacy · ${(STAGE_WORDS[row.stage] || words(row.stage)).toLowerCase()}`, name: 'Two-step order' };
  const p = playbookRow(row?.stage);
  return p ? { top: `Stage ${p.n} of ${PLAYBOOK.length}`, name: p.name } : { top: STAGE_WORDS[row?.stage] || words(row?.stage) || 'Stage not recorded', name: '' };
}

/**
 * The eleven rows of the case's stage grid. `state` is current, done, ahead or
 * unrecorded; `evidence` is stored, missing, not_started, unrecorded or hidden
 * (a reader who is given counts only is not told which documents exist).
 */
export function stageGrid(data) {
  const kase = data?.case;
  if (!kase || !Array.isArray(data.stages)) return null;
  const records = new Map(data.stages.filter((s) => s?.record).map((s) => [s.stage, s.record]));
  const at = ORDER.indexOf(kase.stage);
  const docs = Array.isArray(data.documents) ? data.documents : null;
  return PLAYBOOK.map((p) => {
    if (!p.from.length) return { ...p, state: 'unrecorded', evidence: 'unrecorded', role: null, owner: null, completed: null };
    const current = p.from.includes(kase.stage);
    const last = ORDER.indexOf(p.from[p.from.length - 1]);
    const state = current ? 'current' : at > last ? 'done' : 'ahead';
    // The stage's latest record: the one it stands on now, else the last of the group that has one.
    const own = p.from.filter((s) => records.has(s));
    const rec = records.get(current && records.has(kase.stage) ? kase.stage : own[own.length - 1]) || null;
    let evidence = state === 'ahead' ? 'not_started' : 'unrecorded';
    if (state !== 'ahead' && p.proof === 'choice') evidence = data.choice ? 'stored' : 'missing';
    else if (state !== 'ahead' && p.proof) evidence = !docs ? 'hidden' : docs.some((d) => d.class === p.proof) ? 'stored' : 'missing';
    return {
      ...p, state, evidence,
      role: rec?.responsible_role ?? null, owner: rec?.owner_user_id ?? null,
      completed: state === 'done' ? rec?.completed_at ?? null : null,
    };
  });
}

/* ------------------------------------------------------------------ *
 * The queue
 * ------------------------------------------------------------------ */

export const PAGE_SIZE = 25;

/** "6 days", "1 day", "under a day", or null when no age was recorded. */
export function daysText(n) {
  if (!Number.isFinite(n)) return null;
  return n < 1 ? 'under a day' : `${n} day${n === 1 ? '' : 's'}`;
}

/** The HQ owner cell. The queue read says whether a case has an owner and whether it is you; it does not name anyone. */
export function ownerState(row) {
  if (row?.mine) return 'you';
  if (row?.assigned) return 'assigned';
  return 'unassigned';
}

/** The query one queue read sends; an empty filter is left out by the client. */
export const queueParams = ({ view, country, partner, route, track, page }) => ({
  view, country, partner, route, track, limit: PAGE_SIZE, offset: (Math.max(1, page) - 1) * PAGE_SIZE,
});

/** "Showing 1–25 of 40", from the Worker's own total. */
export function showing(reply) {
  const total = Number(reply?.total ?? 0);
  const shown = (reply?.items || []).length;
  const from = shown ? Number(reply.offset || 0) + 1 : 0;
  const size = Number(reply?.limit || PAGE_SIZE);
  return {
    from, to: shown ? from + shown - 1 : 0, total,
    page: Math.floor(Number(reply?.offset || 0) / size) + 1, pages: Math.max(1, Math.ceil(total / size)),
  };
}

/** The filters' own choices: what the catalogue and the rows read so far hold, plus the one chosen. */
export function filterChoices(values, chosen) {
  return [...new Set([...values, chosen].filter((v) => v !== null && v !== undefined && v !== '').map(String))].sort();
}

/**
 * D11177: one of a case's names (`project`, `company` or `partner`): the name,
 * or whether its absence is unrecorded or unread (`names_unreadable`).
 */
export function caseName(row, kind, unreadable) {
  const name = row?.[`${kind}_name`];
  if (name) return { name };
  return { state: (unreadable || []).includes(kind) ? 'unavailable' : 'not_recorded' };
}

/** The firm on a case, with its number beside the name; the number alone when no firm name was read. */
export function partnerText(row) {
  if (row?.partner_id == null) return null;
  return row.partner_name ? `${row.partner_name} · Partner #${row.partner_id}` : `Partner #${row.partner_id}`;
}

export const VERIFICATION = Object.freeze({
  verified: { label: 'Verified', tone: 'green', glyph: '✓' },
  pending: { label: 'Pending', tone: 'amber', glyph: '◷' },
  failed: { label: 'Failed', tone: 'red', glyph: '▲' },
  unverified: { label: 'Not verified', tone: 'muted', glyph: '○' },
});

/** Hundredths of a percent as a percentage: 0 is a recorded 0%, and a value that was not read is null. */
export const shareText = (bps) => (Number.isInteger(bps) ? `${bps / 100}%` : null);

/** A form's name from the published catalogue; its key when the catalogue has no such form or was not read. */
export function formName(row, forms) {
  if (!row?.form_key) return null;
  return (forms || []).find((f) => f.key === row.form_key)?.label || row.form_key;
}
export const countryText = (code) => (code ? countryName(code) : null);

/* ------------------------------------------------------------------ *
 * Who may act, and on what
 * ------------------------------------------------------------------ */

/** Only the case's HQ owner or a Super Admin acts (`case_owner_required`). */
export const canAct = (kase, superAdmin) => Boolean(superAdmin || kase?.mine);
/** An unassigned case can be claimed by any HQ admin. */
export const canAssign = (kase, superAdmin) => Boolean(kase && !kase.closed && (canAct(kase, superAdmin) || !kase.assigned));

const latest = (data, kind = 'incorporation') => (Array.isArray(data?.filings) ? data.filings : [])
  .filter((f) => f.kind === kind).reduce((a, f) => (!a || Number(f.attempt) >= Number(a.attempt) ? f : a), null);
export const incorporationFiling = (data) => latest(data);

/** An accepted incorporation filing on a case the registry step has not left: HQ still confirms it. */
export function confirmPending(data) {
  const f = latest(data);
  const k = data?.case;
  return f?.state === 'accepted' && k?.track === 'v2' && !k.closed && ['ready_to_file', 'submitted', 'registry_query'].includes(k.stage) ? f : null;
}

/** A legacy order recorded as filed with no registry number yet. */
export function legacyFactsMissing(data) {
  const k = data?.case;
  if (!k?.legacy || k.closed || k.stage !== 'registered' || !Array.isArray(data.filings)) return false;
  const f = latest(data);
  return !f || ['rejected', 'withdrawn'].includes(f.state);
}

/**
 * Every action of the case, in the canvas's order: `why` is null when it is
 * open, else the reason it is not, in words.
 */
export function caseActions(data, superAdmin) {
  const k = data?.case;
  if (!k) return [];
  const act = canAct(k, superAdmin);
  const mine = act ? null : 'Only the assigned HQ owner or a Super Admin can act on this case.';
  const closed = k.closed ? 'This case is closed.' : null;
  const held = k.on_hold ? 'This case is on hold. Release it first.' : null;
  const legacy = k.legacy ? 'A legacy order has no partner.' : null;
  const f = latest(data);
  const open = ['prepared', 'submitted', 'queried'];
  const filings = Array.isArray(data.filings) ? data.filings : [];
  return [
    { key: 'request', label: 'Open a request', why: closed || mine },
    { key: 'record', label: 'Record for the partner', why: closed || mine || legacy || held
      || (k.partner_id == null ? 'No partner has accepted this case.' : null)
      || (filings.some((x) => open.includes(x.state)) ? null : 'No filing is open on this case.') },
    { key: 'confirm', label: 'Confirm registration', why: closed || mine || held
      || (confirmPending(data) ? null : 'No accepted filing awaits confirmation.') || (k.partner_id == null ? 'No partner has accepted this case.' : null) },
    { key: 'legacy', label: 'Record registry facts', why: closed || mine || (legacyFactsMissing(data) ? null : 'The registry facts are not missing on a filed legacy order.') },
    { key: 'assign', label: k.assigned ? 'Change the HQ owner' : 'Assign an HQ owner', why: closed || (canAssign(k, superAdmin) ? null : mine) },
    { key: 'offer', label: 'Offer to a partner', why: closed || mine || legacy || held
      || (k.form_key ? null : 'No company form is chosen yet.') || (k.partner_id == null ? null : 'A partner holds this case. Reassign it instead.') },
    { key: 'reassign', label: 'Reassign to another partner', why: closed || mine || legacy || held
      || (k.form_key ? null : 'No company form is chosen yet.') },
    { key: 'note', label: 'Add a note', why: closed || mine },
    { key: 'hold', label: 'Put on hold', why: closed || mine || (k.on_hold ? 'This case is already on hold.' : null) },
    { key: 'release', label: 'Release the hold', why: closed || mine || (k.on_hold ? null : 'This case is not on hold.') },
    { key: 'cancel', label: 'Cancel the case', why: closed || mine },
    { key: 'refund', label: 'Send to refund review', why: mine || (k.closed && !['cancelled', 'rejected'].includes(k.close_reason) ? closed : null)
      || (f?.state === 'rejected' ? null : 'A refund review needs a registry rejection.')
      || (data.fee_lines?.order ? null : 'No order is on this case.') },
  ];
}
export const actionOf = (data, superAdmin, key) => caseActions(data, superAdmin).find((a) => a.key === key) || null;

/** The events a partner filing can take now; each other one says why not (formationFilings.ts). */
export function eventChoices(filing) {
  const s = filing?.state;
  const waiting = s === 'submitted' || s === 'queried';
  const after = s === 'prepared' ? 'Only after Submitted.' : 'The registry has already decided.';
  return [
    { value: 'submitted', label: 'Submitted', hint: 'the date, and the reference if there is one', why: s === 'prepared' ? null : 'Already recorded.' },
    { value: 'queried', label: 'Registry question', hint: 'the date it asked', why: s === 'submitted' ? null : s === 'queried' ? 'A question is already open.' : after },
    { value: 'answered', label: 'Question answered', hint: 'the date it was answered', why: s === 'queried' ? null : 'No registry question is open.' },
    { value: 'accepted', label: 'Accepted', hint: 'number, date and certificate', why: waiting ? null : after },
    { value: 'rejected', label: 'Rejected', hint: 'with the registry’s reason', why: waiting ? null : after },
    { value: 'withdrawn', label: 'Withdrawn', hint: 'before a decision', why: s === 'prepared' || waiting ? null : 'The registry has already decided.' },
  ];
}

/** Why a firm cannot be offered the case (formationAssignments.ts `eligiblePartners`), in words. */
export const PARTNER_CHECKS = Object.freeze({
  partner_not_verified: 'Not verified', coverage_off: 'Coverage for this form is switched off', credential_missing: 'No licence for this country',
  credential_expired: 'Licence expired', dpa_missing: 'No signed data agreement', restricted_place: 'A country on this case is restricted for it',
  restricted_places_unreadable: 'Its restricted places cannot be checked',
});

const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));

/** What the record sheet still needs before it can be sent, in one sentence; null when it is ready. */
export function eventProblem(form, filing, today) {
  const choice = eventChoices(filing).find((c) => c.value === form.event);
  if (!choice) return 'Choose what happened.';
  if (choice.why) return choice.why;
  if (form.event !== 'withdrawn') {
    if (!isDay(form.date)) return 'Give the date it happened.';
    if (today && form.date > today) return 'The date cannot be in the future.';
  }
  if (form.event === 'accepted' && (filing?.kind ?? 'incorporation') === 'incorporation') {
    const p = factsProblem(form, today);
    if (p) return p;
  }
  if (form.event === 'rejected' && !String(form.rejection || '').trim()) return 'Give the registry’s reason.';
  return String(form.reason || '').trim() ? null : 'Say why Axal is recording this.';
}

/** The registry's three facts: a number, a day not in the future, a certificate already on the case. */
export function factsProblem(form, today) {
  if (!String(form.number || '').trim()) return 'Give the registration number.';
  if (!isDay(form.date)) return 'Give the registry’s date.';
  if (today && form.date > today) return 'The date cannot be in the future.';
  return form.certificate ? null : 'Choose the certificate.';
}

/** The body `POST …/filing-events` takes for the form. */
export function eventBody(form, filing, kase) {
  const doc = form.certificate ? Number(form.certificate) : undefined;
  const base = { filing_uid: filing.uid, event: form.event, recorded_for_partner_id: kase.partner_id, reason: form.reason.trim(), expected_revision: kase.revision };
  switch (form.event) {
    case 'submitted': return { ...base, submitted_on: form.date, reference: form.reference?.trim() || undefined, evidence_document_id: doc };
    case 'accepted': return { ...base, registry_date: form.date, registration_number: form.number?.trim() || undefined, certificate_document_id: doc };
    case 'rejected': return { ...base, registry_date: form.date, rejection_reason: form.rejection.trim(), evidence_document_id: doc };
    case 'withdrawn': return base;
    default: return { ...base, occurred_on: form.date, evidence_document_id: doc };
  }
}

/* ------------------------------------------------------------------ *
 * A refused or failed save
 * ------------------------------------------------------------------ */

/** Sentences for the codes the Worker answers with no sentence of its own. */
export const REFUSALS = Object.freeze({
  owner_unchanged: 'That admin already owns this case.',
  active_hq_owner_required: 'Choose an active HQ admin.',
  case_closed: 'This case is closed, so it no longer changes.',
  invalid_hold_reason: 'That reason is kept for a check. Write the reason in your own words.',
  case_not_on_hold: 'This case is not on hold.',
  hold_requires_review: 'This hold came from a check, not from a person. It is released by that review.',
  registry_rejection_required: 'A refund review needs a registry rejection.',
  refund_review_already_requested: 'A refund review was already requested for this case.',
  paid_order_required: 'No paid order is on this case.',
  consent_to_act_required: 'An appointee has not consented to act yet.',
  use_legacy_correction: 'Use Record registry facts for a legacy order.',
  registry_date_before_submission: 'The registry’s date cannot be before the filing was submitted.',
  decided_on_before_submission: 'The registry’s date cannot be before the filing was submitted.',
  filing_live: 'This case already has a live filing.',
  order_not_filed: 'This order is not recorded as filed.',
  screening_unavailable: 'This review is unavailable. It may already be decided, or you may not own the case.',
  case_not_ready_to_file: 'The case is not ready to file yet.',
});

/**
 * What a sheet says when a save did not go through. The values stay in the sheet.
 *
 *   conflict  someone moved the case; nothing was saved
 *   refused   the Worker answered and said no
 *   unknown   no answer, or a 5xx: it may have been saved. A second send would add a second note or ask the
 *             founder twice, and the case's revision does not stop it, so the sheet reads the case first.
 *
 * `OFFLINE` is said without sending anything, so that one is certain.
 */
export const OFFLINE = Object.freeze({ kind: 'offline', text: 'Offline · not saved. Your values are kept; try again when you are connected.' });

export function saveProblem(e) {
  const code = e?.code || e?.data?.code || (typeof e?.data?.error === 'string' ? e.data.error : null);
  if (code === 'case_moved' || code === 'filing_moved') return { kind: 'conflict', text: 'This case changed while you had it open. Nothing was saved.' };
  if (e?.message === 'step_up_cancelled' || e?.message === 'step_up_unavailable' || code === 'step_up_required') {
    return { kind: 'refused', text: 'You did not enter your authenticator code. Nothing was saved.' };
  }
  const status = Number(e?.status || 0);
  // The offer screens everyone before it writes, and says so when it could not.
  if (status === 503 && code === 'screening_unavailable') return { kind: 'refused', text: 'The screening lists could not be read, so nothing was sent. Try again in a moment.' };
  if (status >= 400 && status < 500) {
    const said = e?.data?.message || (typeof e?.data?.detail === 'string' ? e.data.detail : null);
    return { kind: 'refused', text: REFUSALS[code] || (said && /^[A-Z]/.test(said) ? said : 'The Worker refused this. Nothing was saved.') };
  }
  return { kind: 'unknown', text: 'No answer came back, so this may or may not have been saved. Check the case before you send it again. Your values are kept.' };
}

/** After an unknown save, what the case says now: its newest event, or that the timeline was not on the read. */
export function checkedLine(data, viewer) {
  if (!Array.isArray(data?.timeline)) return 'The case was read, but its timeline was not on that read. Check it again before you send.';
  const e = newestFirst(data.timeline)[0];
  if (!e) return 'The case was read again and has no event. This was not saved; you can send it.';
  const l = eventLine(e, data, null, viewer);
  return `The case was read again. Its newest event: ${l.who} ${l.what}${l.extra ? ` (${l.extra})` : ''}, ${stampText(e.at) || 'time not recorded'}. If that is this change, close this sheet. If it is not, you can send it again.`;
}

/** A branch or a non-HQ admin: the Worker's answer, or the account's own facts. */
export const isRefused = (read) => Number(read?.error?.status) === 403;
export const isMissing = (read) => Number(read?.error?.status) === 404;

/* ------------------------------------------------------------------ *
 * The filings board
 * ------------------------------------------------------------------ */

export const BOARD = Object.freeze([
  { key: 'prepared', label: 'Prepared', empty: 'None prepared' },
  { key: 'submitted', label: 'Submitted', empty: 'None submitted' },
  { key: 'queried', label: 'Registry question', empty: 'No registry question' },
  { key: 'accepted', label: 'Accepted', empty: 'None accepted in the last 30 days', days: 30 },
  { key: 'rejected', label: 'Rejected', empty: 'None rejected in the last 30 days', days: 30 },
]);

const DAY_MS = 86400000;
/** Whole days from a calendar day to the read's own stamp; null when either is missing. */
export function daysBefore(day, readAt) {
  if (!isDay(String(day || '').slice(0, 10)) || !readAt) return null;
  const from = Date.parse(`${String(day).slice(0, 10)}T00:00:00Z`);
  const to = Date.parse(readAt);
  return Number.isFinite(from) && Number.isFinite(to) ? Math.floor((to - from) / DAY_MS) : null;
}

/**
 * The five columns. `rows` is null when the Worker's reply has no list for
 * that state (Unavailable), and [] when it has one and it is empty (a
 * measured 0). Accepted and Rejected show the last 30 days; `older` is how
 * many decided earlier, and one with no decision date is always shown.
 */
export function boardColumns(reply, { kind = '', authority = '' } = {}) {
  return BOARD.map((c) => {
    const all = reply?.by_state?.[c.key];
    if (!Array.isArray(all)) return { ...c, rows: null, older: 0 };
    const picked = all.filter((f) => (!kind || f.kind === kind) && (!authority || f.authority_name === authority));
    const rows = picked.filter((f) => { const d = c.days ? daysBefore(f.decided_on, reply.read_at) : null; return d === null || d <= c.days; });
    return { ...c, rows, older: picked.length - rows.length };
  });
}

/** The line under a filing: days since it was submitted, or what is missing. */
export function filingAge(f) {
  if (f.state === 'prepared') return 'Not submitted';
  if (!f.submitted_on) return null;
  return `${daysText(f.days_since_submitted) || 'Age not recorded'} since submitted ${dayText(f.submitted_on)}`;
}

/* ------------------------------------------------------------------ *
 * One case
 * ------------------------------------------------------------------ */

/** The case's name: the order's company name when the read has one. */
export const caseTitle = (data) => data?.case?.company_name || data?.fee_lines?.order?.company_name || null;

/** Names the read gave, by user number: the founder, the HQ owner, and HQ's admins when they were read. */
export function nameOf(id, data, reviewers, viewer) {
  if (id == null) return null;
  if (sameUser(viewer, id)) return 'You';
  const p = (Array.isArray(data?.people) ? data.people : []).find((x) => Number(x.user_id) === Number(id));
  return p?.name || (reviewers || []).find((r) => Number(r.id) === Number(id))?.name || `User #${id}`;
}

/** The three columns: whose turn it is, and what each holds. */
export function activeParty(kase) {
  if (kase?.closed) return null;
  return ['founder', 'partner', 'registry'].includes(kase?.waiting_on) ? kase.waiting_on : null;
}

export const openRequestsOf = (data, party) => (Array.isArray(data?.requests) ? data.requests : null)
  ?.filter((r) => r.asked_of_party === party && ['open', 'returned'].includes(r.state)) ?? null;

/** A tab's count: a number, or null when that part of the read is missing. */
export function countOf(part) {
  if (Array.isArray(part)) return part.length;
  return Number.isInteger(part?.count) ? part.count : null;
}

/** "Waiting on HQ for 6 days", from that party's own clock when it has one. */
export function waitingLine(kase) {
  if (kase?.closed) return `Closed · ${(words(kase.close_reason) || 'reason not recorded').toLowerCase()}`;
  const d = daysText(kase?.clocks?.days?.[kase?.waiting_on]);
  return `${kase?.on_hold ? 'On hold · ' : ''}Waiting on ${partyLabel(kase?.waiting_on)}${d ? ` · ${d} in all` : ''}`;
}

/** "13 Nov 2026, 10:20 UTC" from a stored stamp. */
export function stampText(v) {
  const day = dayText(v);
  const m = /[T ](\d{2}:\d{2})/.exec(String(v ?? ''));
  return day ? `${day}${m ? `, ${m[1]} UTC` : ''}` : null;
}

const EVENT_WORDS = {
  stage_change: 'moved the case', case_opened: 'opened the case', note: 'added a note', request_opened: 'opened a request', request_answered: 'answered a request',
  request_accepted: 'accepted an answer', request_returned: 'sent an answer back', request_cancelled: 'withdrew a request',
  partner_offered: 'offered the case to a partner', partner_reassigned: 'moved the case to another partner',
  partner_offer_accepted: 'accepted the offer', partner_offer_declined: 'declined the offer', partner_offer_expired: 'let the offer expire',
  partner_filing_event: 'recorded a filing event for the partner', registration_confirmed: 'confirmed the registration',
  legacy_registration_corrected: 'recorded the registry facts', case_held: 'put the case on hold', case_released: 'released the hold',
  case_cancelled: 'cancelled the case', refund_review_requested: 'sent the order to refund review',
};

/** One timeline row in words: who (a name, else the party), what, and the reason or note when the read carries it. */
export function eventLine(e, data, reviewers, viewer) {
  const moved = e.kind !== 'case_opened' && e.to_stage && e.to_stage !== e.from_stage
    ? `moved the case to ${(STAGE_WORDS[e.to_stage] || words(e.to_stage))}` : null;
  const d = e.detail && typeof e.detail === 'object' ? e.detail : null;
  const extra = [d?.title, d?.text, d?.reason].filter((x) => typeof x === 'string' && x);
  return {
    who: e.actor_user_id != null ? nameOf(e.actor_user_id, data, reviewers, viewer) : e.party === 'system' ? 'The platform' : partyLabel(e.party),
    what: moved || EVENT_WORDS[e.kind] || words(e.kind).toLowerCase() || 'recorded an event',
    extra: extra.join(' · ') || null,
  };
}
export const newestFirst = (rows) => [...rows].sort((a, b) => Number(b.id) - Number(a.id));

/** The open screening matches a person has to decide. */
export const openScreenings = (data) => (Array.isArray(data?.screenings) ? data.screenings : [])
  .filter((s) => !s.decision && ['review', 'block'].includes(s.severity));

/** The stored match as rows of text, whatever shape the list provider stored. */
export function matchLines(raw) {
  let v = raw;
  if (typeof v === 'string') { try { v = JSON.parse(v); } catch { return v ? [v] : []; } }
  if (v == null) return [];
  const one = (m) => (m && typeof m === 'object'
    ? Object.entries(m).filter(([, x]) => x !== null && x !== '').map(([k, x]) => `${words(k)}: ${typeof x === 'object' ? JSON.stringify(x) : x}`).join(' · ')
    : String(m));
  return (Array.isArray(v) ? v : [v]).map(one).filter(Boolean);
}
