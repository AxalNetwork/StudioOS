/**
 * D10958 (#10958, board INC19E): "Tell me where my case is" on the case tracker, as data. The control is
 * `services/formationPageControls.ts`'s; the steps are `ui/eadwynRun.js`'s.
 */
import { controlModelName } from '../../ui/controlModelNames.js';
import { day } from './caseTrackerModel.js';

/** The Worker's matrix page the control is registered on. */
export const CASE_EADWYN_PAGE = 'Founder · Build · Company creation';

export const CASE_READOUT = Object.freeze({
  key: 'read:formation_case', label: 'Tell me where my case is', what: 'Tell me where my case is, with Eadwyn', running: 'Reading your case…',
  title: 'Where your case is', short: 'Nothing to read out yet', source: 'From the case step, who has it and your open requests',
});
/** What the control reads and leaves out, said beside it (INC19E). */
export const READS = 'Eadwyn reads the recorded step, who has the case and your open requests only. It gives no legal or tax view, and no date the case does not record.';

const list = (v) => (Array.isArray(v) ? v : []);
const said = (title, body) => Object.assign(new Error(body), { answered: { title, body } });
const OWN_WORDS = ['quote_stale', 'space_changed', 'space_access_lost', 'space_not_member', 'project_not_available', 'record_not_found', 'support_session_refused', 'ai_paused', 'plan_locked'];

/** The Worker's refusals said in the card; every other error keeps the control's shared state. */
export function answerFor(error) {
  if (error?.code === 'evidence_short') return said(CASE_READOUT.short, error.message);
  if (error?.code === 'assist_off') return said('Eadwyn is off on this page', 'Turn it on in Eadwyn settings. Nothing ran; nothing was charged.');
  if (OWN_WORDS.includes(error?.code)) return said('Nothing ran', error.message);
  return error;
}

export const namedQuote = (quote) => ({ ...quote, model: controlModelName(quote?.model) });

/** The space the case belongs to, or null when the read names none: then there is nothing to price. */
export function caseSpace(kase) {
  const id = (v) => (Number.isSafeInteger(v) && v > 0 ? v : null);
  if (id(kase?.project_id)) return { scope: 'project', id: kase.project_id };
  return id(kase?.company_id) ? { scope: 'company', id: kase.company_id } : null;
}

const readOut = (uid, payload, more) => (uid && typeof payload?.value === 'string' && payload.value.trim()
  ? { uid, title: payload.title || CASE_READOUT.title, value: payload.value, charged: null, prior: null, on: null, ...more } : null);

/** The run's `done` event as its one read-out, or the reason there is none. */
export function proposalFrom(events) {
  const done = list(events).find((e) => e?.event === 'done')?.data;
  if (!done) throw new Error('The run did not finish.');
  if (done.refusal) throw answerFor(Object.assign(new Error(done.refusal.message), { status: done.refusal.status, code: done.refusal.code }));
  const charged = Number.isSafeInteger(done.charged_microusd) ? done.charged_microusd : null;
  const p = list(done.proposals)[0];
  const read = readOut(p?.uid, p, { charged });
  if (read) return read;
  const why = list(done.dropped)[0]?.why === 'record_changed' ? 'Your case changed while Eadwyn read it, so nothing was kept. Press again for the current record.'
    : 'Eadwyn’s answer said something the case does not record, so it was not kept. The case above is current.';
  throw said('Nothing was read out', why + (charged > 0 ? ' The run was charged.' : ''));
}

/** From the member's stored rows, newest first: the one still waiting for a decision, and the last one they kept. */
export function storedReadouts(rows) {
  const read = (r) => readOut(r?.uid, r?.status === 'edited' ? r.decided_payload : r?.payload, { prior: r?.payload?.prior ?? null, on: day(r?.created_at) });
  const newest = (states) => { for (const r of list(rows)) { const v = states.includes(r?.status) ? read(r) : null; if (v) return v; } return null; };
  return { waiting: newest(['proposed']), kept: newest(['accepted', 'edited']) };
}

/**
 * Whether the case has moved since a read-out was written: its stage, who has it, a hold, or the open requests it named.
 * `open` is the uids open now, or null when the page has not read them; those are then not compared.
 */
export function movedSince(prior, kase, open = null) {
  if (!prior || typeof prior.stage !== 'string' || !kase?.stage) return false;
  if (prior.stage !== kase.stage || prior.waiting_on !== kase.waiting_on || !!prior.held !== !!kase.held) return true;
  if (!open || typeof prior.open_total !== 'number' || !Array.isArray(prior.requests)) return false;
  return prior.open_total !== open.length || prior.requests.some((r) => !open.includes(r?.uid));
}
