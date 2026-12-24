/**
 * D7514 (#7514, boards HC3B and ERL-25): the Help Center's two "with Eadwyn" controls, as data. The controls are
 * `services/helpPageControls.ts`'s; the steps are `ui/eadwynRun.js`'s.
 */
import { controlModelName } from '../../../ui/controlModelNames.js';
import { QUESTION } from './helpV2.js';

export const HELP_CONTROLS = Object.freeze({
  answer: Object.freeze({
    key: 'answer:help_search', label: 'Ask Eadwyn about this', what: 'Answer this search with Eadwyn', running: 'Reading the guides…',
    title: 'Answer from the guides', short: 'No guide to answer from', source: 'Cited guides only. Eadwyn changes nothing in your account.',
  }),
  ticket: Object.freeze({
    key: 'draft:help_ticket', label: 'Draft a support ticket with Eadwyn', what: 'Draft a support ticket with Eadwyn', running: 'Drafting your ticket…',
    title: 'Support ticket', short: 'Nothing to draft from', source: 'Drafted from your search. Eadwyn drafts; you send.',
  }),
});

const list = (v) => (Array.isArray(v) ? v : []);
const text = (v) => (typeof v === 'string' && v.trim() ? v : null);
const said = (title, body) => Object.assign(new Error(body), { answered: { title, body } });
/** Refusals whose own sentence says what to do next; every other error keeps the control's shared state. */
const OWN_WORDS = ['query_private', 'query_too_long', 'invalid_query', 'asks_limit', 'ask_not_stored', 'quote_stale', 'space_changed', 'space_access_lost', 'project_not_available',
  'record_not_found', 'support_session_refused', 'ai_paused', 'plan_locked'];

export function answerFor(error, control) {
  if (error?.code === 'evidence_short') return said(control.short, error.message);
  if (error?.code === 'assist_off') return said('Eadwyn is off on this page', 'Turn it on in Eadwyn settings. Nothing ran; nothing was charged.');
  if (OWN_WORDS.includes(error?.code)) return said('Nothing ran', error.message);
  return error;
}

export const namedQuote = (quote) => ({ ...quote, model: controlModelName(quote?.model) });

/** Whether a search reads as a question, so the page says so beside Ask (HC3B). */
export const readsAsQuestion = (q) => /\?\s*$/.test(String(q || '')) || QUESTION.test(String(q || '').trim());

/** A page key without its profile, as a member reads it. */
export const pageWords = (key) => (key ? String(key).split(' · ').slice(1).join(' · ') || null : null);

/** A stored or landed payload as this control's proposal, or null when it is not one. */
export function readProposal(uid, payload, control, charged = null) {
  if (!uid || !text(payload?.value)) return null;
  const base = { uid, title: text(payload.title) || control.title, value: payload.value, query: text(payload.query), charged };
  if (control.key === HELP_CONTROLS.ticket.key) return text(payload.ticket_title) ? { ...base, ticketTitle: payload.ticket_title } : null;
  const guides = list(payload.guides).filter((g) => /^[a-z0-9-]+\/[a-z0-9-]+$/.test(g?.anchor) && text(g?.title));
  return guides.length ? { ...base, guides } : null;
}

/** The run's `done` event as its one proposal, or the reason there is none. */
export function proposalFrom(events, control) {
  const done = list(events).find((e) => e?.event === 'done')?.data;
  if (!done) throw new Error('The run did not finish.');
  if (done.refusal) throw answerFor(Object.assign(new Error(done.refusal.message), { status: done.refusal.status, code: done.refusal.code }), control);
  const charged = Number.isSafeInteger(done.charged_microusd) ? done.charged_microusd : null;
  const read = readProposal(list(done.proposals)[0]?.uid, list(done.proposals)[0], control, charged);
  if (read) return read;
  const why = control.key === HELP_CONTROLS.answer.key ? 'The guides found do not answer this, or the answer went past them, so nothing was kept.'
    : 'The draft added something that is not in your search, so it was not kept.';
  throw said(control.key === HELP_CONTROLS.answer.key ? 'No answer from the guides' : 'Nothing was drafted', why + (charged > 0 ? ' The run was charged.' : ''));
}

/** The member's newest proposal still waiting for a decision, from their stored rows. */
export function waitingProposal(rows, control) {
  for (const r of list(rows)) {
    const read = r?.status === 'proposed' ? readProposal(r.uid, r.payload, control) : null;
    if (read) return read;
  }
  return null;
}
