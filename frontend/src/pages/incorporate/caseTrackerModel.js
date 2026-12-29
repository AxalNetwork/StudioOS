/**
 * D6709 (#6709, INC19–INC22, INC24D–E, INC25B) — the case tracker's pure
 * model: what the founder reads after payment, built only from what the
 * founder's own reads carry.
 *
 *   view       GET /api/formation/cases/:uid            stage, waiting_on, held
 *   requests   GET /api/formation/case-requests?case=   the requests asked of the founder
 *   timeline   GET /api/formation/case-requests/cases/:uid/timeline   events of visibility `all`
 *   documents  GET /api/formation/cases/:uid/documents  the case's documents and their signing
 *
 * The closing reason, the filings, the registration record, the after-registration
 * items (services/formationFounderView.ts) and a duration are optional fields of the case
 * view (`case.closed`, `case.filings`, `case.registration`, `case.after_registration`,
 * `case.expected_days`). Absent, they are "Not recorded" or not drawn; never
 * guessed and never 0 (D6709 § What the reads carry).
 */

/** The eight steps and the stages each one covers (the issue's mapping). */
export const STEPS = Object.freeze([
  { key: 'answers', label: 'Answers', stages: ['draft', 'options_shown'] },
  { key: 'choice', label: 'Choice', stages: ['chosen', 'structure_review'] },
  { key: 'details', label: 'Details', stages: ['details', 'quoted'] },
  { key: 'paid', label: 'Paid', stages: ['paid'] },
  { key: 'preparing', label: 'Being prepared', stages: ['preparing'] },
  { key: 'signed', label: 'Approved and signed', stages: ['ready_to_file'] },
  { key: 'registry', label: 'With the registry', stages: ['submitted', 'registry_query'] },
  { key: 'registered', label: 'Registered', stages: ['registered', 'activating', 'handed_off'] },
]);

/** The stages after payment: a case at one of these opens on the tracker. */
export const TRACKER_STAGES = Object.freeze(['paid', 'preparing', 'ready_to_file', 'submitted', 'registry_query', 'registered', 'activating', 'handed_off']);
export const isTrackerStage = (stage) => TRACKER_STAGES.includes(stage);
export const REGISTERED_STAGES = Object.freeze(['registered', 'activating', 'handed_off']);

/** The step a stage belongs to, or -1. */
export function stepOf(stage) {
  return STEPS.findIndex((s) => s.stages.includes(stage));
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
function parse(at) {
  if (typeof at !== 'string' || !at) return null;
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(at) ? `${at}T00:00:00Z` : at.includes('T') ? at : `${at.replace(' ', 'T')}Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}
/** "3 Nov" */
export function shortDay(at) {
  const d = parse(at);
  return d ? `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}` : null;
}
/** "12 Nov 2026" */
export function day(at) {
  const d = parse(at);
  return d ? `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}` : null;
}
/** "Fri 20 Nov 2026" */
export function longDay(at) {
  const d = parse(at);
  return d ? `${DAYS[d.getUTCDay()]} ${day(at)}` : null;
}
/** Whole days from `now` to a recorded due date: "5 days left", "Due today", "2 days late"; null without a date. */
export function daysLeft(dueOn, now = new Date()) {
  const due = parse(dueOn);
  if (!due) return null;
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const n = Math.round((due.getTime() - today) / 86_400_000);
  if (n === 0) return 'Due today';
  if (n > 0) return `${n} day${n === 1 ? '' : 's'} left`;
  return `${-n} day${n === -1 ? '' : 's'} late`;
}

/**
 * A recorded duration, only when the read carries one. Anything else is
 * "Not recorded": a missing duration is never 0 and never computed here.
 */
export function recordedDuration(days) {
  if (typeof days !== 'number' || !Number.isFinite(days) || days < 0) return { recorded: false, text: 'Not recorded' };
  const n = Math.round(days);
  return { recorded: true, text: `${n} day${n === 1 ? '' : 's'}` };
}

/** When the case entered each step, from the founder's timeline (the first event moving into one of its stages). */
export function stepDates(events = []) {
  const at = {};
  for (const e of [...events].sort((a, b) => Number(a.id) - Number(b.id))) {
    const i = stepOf(e.to_stage);
    if (i >= 0 && !at[STEPS[i].key]) at[STEPS[i].key] = e.at;
  }
  return at;
}

/**
 * The eight steps for the case: done, current, not yet, or the step where a
 * closed case stopped (`failed`, with its word).
 */
export function stepRows(stage, { dates = {}, stopped = null } = {}) {
  const at = stepOf(stage);
  return STEPS.map((s, i) => {
    if (stopped && i === at) return { ...s, state: 'failed', note: stopped };
    if (i < at || (i === at && REGISTERED_STAGES.includes(stage))) return { ...s, state: 'done', note: shortDay(dates[s.key]) || '' };
    if (i === at) return { ...s, state: 'current', note: dates[s.key] ? `since ${shortDay(dates[s.key])}` : 'Now' };
    return { ...s, state: 'future', note: 'Not yet' };
  });
}

// ---------------------------------------------------------------- requests

const OPEN = new Set(['open', 'returned']);
const WHO = { hq: 'Axal VC', partner: 'your formation partner', counsel: 'counsel' };
export const askerName = (party) => WHO[party] || 'Axal VC';
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/** What an identity request shows: its state only (#6682 Q13 A). */
export function identityState(r) {
  if (r.state === 'accepted') return { tone: 'ok', glyph: '✓', word: 'Verified' };
  if (r.state === 'cancelled') return { tone: 'ro', glyph: '⊘', word: 'Withdrawn' };
  return { tone: 'pr', glyph: '◷', word: `Pending with ${askerName(r.asked_by)}` };
}

/**
 * "What you need to do": the founder's open requests, oldest first. The
 * oldest one the founder can act on is the one primary action; an identity
 * check is listed with its state and no action.
 */
export function needs(requests = [], now = new Date()) {
  const open = requests.filter((r) => OPEN.has(r.state))
    .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)) || String(a.uid).localeCompare(String(b.uid)));
  const rows = open.map((r) => {
    const by = askerName(r.asked_by);
    if (r.kind === 'identity') {
      return { uid: r.uid, kind: r.kind, title: r.title, actionable: false, pill: identityState(r),
        line: `${cap(by)} verifies identity in its own system. Nothing is uploaded here.` };
    }
    const due = r.due_on ? longDay(r.due_on) : null;
    const left = r.due_on ? daysLeft(r.due_on, now) : null;
    const parts = [`Asked by ${by}`, day(r.created_at), due ? `due ${due}` : null, left].filter(Boolean);
    return { uid: r.uid, kind: r.kind, title: r.title, actionable: true, request: r,
      pill: r.state === 'returned' ? { tone: 'at', glyph: '▲', word: 'Sent back to you' } : { tone: 'at', glyph: '▲', word: 'Waiting for you' },
      line: parts.join(' · '), returnReason: r.state === 'returned' ? r.return_reason || null : null };
  });
  const primary = rows.find((x) => x.actionable) || null;
  const asks = rows.filter((x) => x.actionable).length;
  const checks = rows.length - asks;
  const counter = rows.length === 0 ? '0 open'
    : [asks ? `${asks} request${asks === 1 ? '' : 's'}` : null, checks ? `${checks} check${checks === 1 ? '' : 's'}` : null].filter(Boolean).join(' · ');
  return { rows, primary, counter, empty: rows.length === 0 };
}

/** The label of the one primary action. */
export function primaryLabel(row) {
  if (!row) return null;
  if (row.kind === 'approval') return 'Approve your filing pack';
  return row.request?.asked_by === 'partner' ? 'Answer your formation partner’s request' : 'Answer the request';
}

/**
 * Where Tab goes in an open sheet when the browser's own next stop would leave it, or null to let the browser move.
 * `active` is not one of the controls when focus is on the title, where the sheet opens.
 */
export function sheetTabStop(controls, active, back) {
  const at = controls.indexOf(active);
  if (back) return at <= 0 ? controls[controls.length - 1] || null : null;
  return at === -1 || at === controls.length - 1 ? controls[0] || null : null;
}

// ---------------------------------------------------------------- top line

const WAITING = {
  partner: { tone: 'pr', glyph: '◷', pill: 'With your formation partner', head: 'With your formation partner' },
  registry: { tone: 'pr', glyph: '◷', pill: 'With the registry', head: 'With the registry' },
  hq: { tone: 'pr', glyph: '◷', pill: 'With the formation desk', head: 'Recorded by the Axal VC formation desk' },
  counsel: { tone: 'pr', glyph: '◷', pill: 'With counsel', head: 'With counsel' },
};
const STAGE_DOING = {
  paid: 'starting your filing', preparing: 'preparing your filing', ready_to_file: 'your filing pack is ready',
  submitted: 'the registry decides', registry_query: 'the registry asked a question',
};

/**
 * Who has the case, since when, and what it waits for. `since` is the date
 * the case entered its current step, when the timeline carries it. With the
 * requests unread (`requestsRead: false`) it never says nothing is needed.
 */
export function topLine(view, needed, { since = null, requestsRead = true } = {}) {
  const kase = view?.case || {};
  const approval = needed.rows.find((r) => r.kind === 'approval');
  if (kase.waiting_on === 'founder' || (needed.primary && approval)) {
    if (approval) {
      return { tone: 'at', glyph: '▲', pill: 'Waiting for you', head: 'Waiting for you · approve your filing pack',
        text: 'Nothing goes to the registry before you approve.' };
    }
    const n = needed.rows.filter((r) => r.actionable).length;
    return { tone: 'at', glyph: '▲', pill: 'Waiting for you', head: 'Waiting for you',
      text: n ? `${n} request${n === 1 ? ' is' : 's are'} open. The case does not move until you answer.` : 'The case is waiting for you.' };
  }
  const w = WAITING[kase.waiting_on] || WAITING.hq;
  const s = since ? shortDay(since) : null;
  const doing = STAGE_DOING[kase.stage];
  const head = `${w.head}${s ? ` since ${s}` : ''}${doing && kase.waiting_on !== 'registry' ? ` · ${doing}` : ''}`;
  const text = kase.waiting_on === 'registry' ? 'Your filing was submitted. The registry decides.'
    : kase.waiting_on === 'hq' ? 'The desk records each step.'
      : !requestsRead ? 'Your requests are read separately below.'
        : needed.primary ? `It is waiting for you on ${needed.rows.filter((r) => r.actionable).length} request${needed.rows.filter((r) => r.actionable).length === 1 ? '' : 's'}.` : 'Nothing needed from you.';
  return { tone: w.tone, glyph: w.glyph, pill: w.pill, head, text };
}

// ---------------------------------------------------------------- closed, held and changed

/**
 * The state that replaces the top line, or null for a case going on.
 *   held                    "We are checking your details", never a reason (#6682 Q18 A)
 *   closed.reason           cancelled · rejected · not_taken, from `case.closed` when the read carries it
 *   refund_review           a rejected case whose refund Axal VC reviews
 *   answers_changed         the choice is open again
 */
export function caseState(view) {
  const kase = view?.case || {};
  const closed = kase.closed && typeof kase.closed === 'object' ? kase.closed : null;
  const on = closed?.at ? day(closed.at) : null;
  if (closed?.refund_review) {
    return { key: 'refund_review', tone: 'pr', glyph: '◷', pill: 'Refund under review', head: 'Refund under review',
      text: 'Axal VC is reviewing a refund of the Axal VC service fee. Fees billed by your formation partner are theirs to refund. Nothing needed from you.' };
  }
  if (closed?.reason === 'cancelled') {
    const none = Array.isArray(kase.filings) && kase.filings.length === 0; // a read without the list proves nothing
    return { key: 'cancelled', tone: 'ro', glyph: '⊘', pill: 'Cancelled', head: 'Cancelled', stopped: 'Cancelled',
      text: `Recorded by Axal VC${on ? ` on ${on}` : ''}.${none ? ' Nothing was filed.' : ''} Your answers stay saved.` };
  }
  if (closed?.reason === 'rejected') {
    const reason = typeof closed.recorded_reason === 'string' && closed.recorded_reason.trim() ? closed.recorded_reason.trim() : null;
    return { key: 'rejected', tone: 'ur', glyph: '✕', pill: 'Rejected by the registry', head: 'Rejected by the registry', stopped: 'Rejected',
      reason, text: `Recorded${on ? ` on ${on}` : ''}. Next: your formation partner can correct and resubmit, or Axal VC reviews a refund.` };
  }
  if (closed?.reason === 'not_taken') {
    return { key: 'not_taken', tone: 'ro', glyph: '⊘', pill: 'Not taken', head: 'We cannot take this case. Contact Axal.', text: 'No reason is shown on this screen.' };
  }
  if (kase.held) {
    return { key: 'held', tone: 'pr', glyph: '◷', pill: 'With Axal', head: 'We are checking your details', text: 'The case is with Axal VC. Nothing needed from you.' };
  }
  if (kase.answers_changed) {
    return { key: 'answers_changed', tone: 'at', glyph: '▲', pill: 'Waiting for you', head: 'Your answers changed',
      text: 'Something you recorded can change which options fit, so your choice is open again. Nothing has been filed.' };
  }
  return null;
}

// ---------------------------------------------------------------- filings, documents, timeline

/**
 * The filings the read carries: [] when it says there are none ("No filing recorded yet"), and null when the read
 * does not carry `case.filings` at all ("Not recorded"), so a missing field never reads as a verified empty list.
 * A registry question shows what was asked.
 */
export function filingRows(view) {
  if (!Array.isArray(view?.case?.filings)) return null;
  return view.case.filings.map((f) => ({
    uid: f.uid || null,
    authority: f.registry || null,
    reference: f.reference || null,
    submitted: day(f.submitted_on),
    outcome: f.state === 'registry_query' ? { tone: 'at', glyph: '▲', word: 'The registry asked a question' }
      : f.state === 'accepted' ? { tone: 'ok', glyph: '✓', word: 'Accepted' }
        : f.state === 'rejected' ? { tone: 'ur', glyph: '✕', word: 'Rejected' }
          : f.state === 'accepted_unconfirmed' ? { tone: 'pr', glyph: '◷', word: 'Accepted · Axal VC is confirming' }
          : f.state === 'withdrawn' ? { tone: 'ro', glyph: '⊘', word: 'Withdrawn' }
          : f.state === 'submitted' ? { tone: 'pr', glyph: '◷', word: 'With the registry' }
          : !f.state && view.case.held ? { tone: 'pr', glyph: '◷', word: 'With Axal' } : null, // a held case's outcome is withheld, not unrecorded
    question: f.state === 'registry_query' && typeof f.query === 'string' && f.query.trim() ? f.query.trim() : null,
    questionOn: day(f.query_on),
  }));
}

/** The case's documents as the founder reads them. */
export function documentRows(read) {
  const list = Array.isArray(read?.documents) ? read.documents : [];
  return list.map((d) => ({
    uid: d.uid, title: d.title || 'Document',
    signed: d.signing?.state === 'completed' || d.signing?.state === 'signed',
    person: d.person?.name || null,
    consent: d.purpose === 'consent_to_act' || /consent/i.test(String(d.template_key || '')),
  }));
}

const EVENT_WORDS = {
  request_opened: (d) => `Request: ${d.title || 'a request'}`,
  request_answered: (d) => `You answered: ${d.title || 'a request'}`,
  request_accepted: (d) => `Accepted: ${d.title || 'your answer'}`,
  request_returned: (d) => `Sent back to you: ${d.title || 'your answer'}`,
  request_cancelled: (d) => `Request withdrawn: ${d.title || 'a request'}`,
  note: (d) => d.text || 'Note',
  documents_generated: () => 'Documents prepared',
  document_sent: () => 'Document sent for signature',
  document_signed: () => 'Document signed',
  consent_to_act_recorded: () => 'Consent to act recorded',
};
const STAGE_WORDS = {
  paid: 'Paid', preparing: 'Being prepared', ready_to_file: 'Approved and signed', submitted: 'Submitted to the registry',
  registry_query: 'The registry asked a question', registered: 'Registered', activating: 'Company set up', handed_off: 'Handed to you',
};
const RECORDED_BY = { founder: 'You', hq: 'Axal VC', partner: 'Your formation partner', counsel: 'Counsel', registry: 'The registry', system: 'Axal VC · automatic' };

/** The timeline, newest first, each row saying who recorded it. */
export function timelineRows(read) {
  const list = Array.isArray(read?.events) ? read.events : [];
  return [...list].sort((a, b) => Number(b.id) - Number(a.id)).map((e) => {
    const d = e.detail || {};
    const word = e.to_stage && STAGE_WORDS[e.to_stage] ? STAGE_WORDS[e.to_stage] : (EVENT_WORDS[e.kind]?.(d) || cap(String(e.kind || 'Event').replaceAll('_', ' ')));
    return { id: e.id, on: day(e.at), what: word, by: RECORDED_BY[e.party] || 'Axal VC' };
  });
}

// ---------------------------------------------------------------- registered

/** The registration record, each fact "Not recorded" when the read lacks it. */
export function registrationFacts(view) {
  const r = view?.case?.registration && typeof view.case.registration === 'object' ? view.case.registration : {};
  return {
    registry: r.registry || null,
    number: r.number || null,
    date: day(r.registry_date),
    certificate: r.certificate_document_uid || null,
    companyName: r.legal_name || null,
    companyUid: r.company_uid || null,
  };
}

/**
 * After-registration items from the pack. BankStep and the 83(b) card are drawn only when the pack has them.
 * `recorded` is false when the read does not carry `case.after_registration`: "Not recorded", never the
 * "No suggested filings yet" of a pack that lists none.
 */
export function afterRegistration(view) {
  const recorded = Array.isArray(view?.case?.after_registration);
  const items = recorded ? view.case.after_registration : [];
  return {
    recorded,
    items: items.filter((i) => i && typeof i.key === 'string').map((i) => ({ key: i.key, title: i.title || i.key, line: i.line || null })),
    bank: items.some((i) => i?.key === 'bank_account'),
    election83b: items.some((i) => i?.key === '83b_election'),
  };
}
