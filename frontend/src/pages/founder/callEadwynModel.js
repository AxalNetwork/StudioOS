/**
 * D7512 (#7512, boards RAC16, RAC20, RAC20C): the three "with Eadwyn" controls of Calls follow-through, as data. The
 * controls are `services/callPageControls.ts`'s; the steps are `ui/eadwynRun.js`'s.
 *
 * A proposal holds row ids, never names: the page names each row from its own read, so a matching investor who has
 * not responded stays unnamed. A row the page can no longer act on is said and left out, never ticked.
 */
import { controlModelName } from '../../ui/controlModelNames.js';
import { shortDay } from './raiseCallModel';

/** The Worker's matrix page the three controls are registered on. */
export const CALLS_EADWYN_PAGE = 'Founder · Raise · Capital relationships';

export const CALL_CONTROLS = Object.freeze({
  remind: Object.freeze({
    key: 'propose:reminders', kind: 'picks', label: 'Propose who to remind', what: 'Propose who to remind with Eadwyn', running: 'Choosing who to remind…',
    title: 'Who to remind', short: 'Nobody to propose', keep: 'Tick these', source: 'From who opened, answered and was reminded on this call',
    after: 'Keeping it ticks these recipients. Nothing is sent until you press Remind.',
    gone: 'can no longer be reminded', none: 'None of these recipients can be reminded now.',
  }),
  terms: Object.freeze({
    key: 'draft:call_terms', kind: 'text', label: 'Draft shorter plain terms', what: 'Draft shorter plain terms with Eadwyn', running: 'Drafting plain terms…',
    title: 'Plain terms', short: 'Nothing to shorten', keep: 'Use this paragraph', source: 'From the closed call’s recorded terms',
    after: 'Keeping it replaces the text in Plain terms. If you changed an amount above, check it here too. Nothing is saved until you press Save draft.',
  }),
  leaveOut: Object.freeze({
    key: 'propose:leave_out', kind: 'picks', label: 'Propose who to leave out', what: 'Propose who to leave out with Eadwyn', running: 'Choosing who to leave out…',
    title: 'Who to leave out', short: 'Nobody to leave out', keep: 'Untick these', source: 'From who never opened the closed call',
    after: 'Keeping it unticks these investors. The audience is set when you press Next.',
    gone: 'already left out', none: 'These investors are already left out.',
  }),
});

const list = (v) => (Array.isArray(v) ? v : []);
const said = (title, body) => Object.assign(new Error(body), { answered: { title, body } });
const OWN_WORDS = ['quote_stale', 'space_changed', 'space_access_lost', 'project_not_available', 'record_not_found', 'support_session_refused', 'ai_paused', 'plan_locked'];

/** The Worker's refusals said in the card; every other error keeps the control's shared state. */
export function answerFor(error, control) {
  if (error?.code === 'evidence_short') return said(control.short, error.message);
  if (error?.code === 'assist_off') return said('Eadwyn is off on this page', 'Turn it on in Eadwyn settings. Nothing ran; nothing was charged.');
  if (OWN_WORDS.includes(error?.code)) return said('Nothing ran', error.message);
  return error;
}

/** The quote with the model's name where it has one, as the confirmation prints it. */
export const namedQuote = (quote) => ({ ...quote, model: controlModelName(quote?.model) });

/** A stored or landed payload as this control's proposal, or null when it is not one. */
export function readProposal(uid, payload, control, charged = null) {
  if (!uid || typeof payload?.value !== 'string' || !payload.value) return null;
  const base = { uid, title: payload.title || control.title, value: payload.value, charged };
  if (control.kind === 'text') return base;
  const picks = list(payload.picks).filter((id) => Number.isSafeInteger(id) && id > 0);
  const rows = list(payload.rows);
  if (!picks.length || rows.length !== picks.length) return null;
  return { ...base, picks, why: typeof payload.why === 'string' ? payload.why : null, rows: rows.map((r, i) => ({ ...r, id: picks[i] })) };
}

/** The run's `done` event as its one proposal, or the reason there is none. */
export function proposalFrom(events, control) {
  const done = list(events).find((e) => e?.event === 'done')?.data;
  if (!done) throw new Error('The run did not finish.');
  if (done.refusal) throw answerFor(Object.assign(new Error(done.refusal.message), { status: done.refusal.status, code: done.refusal.code }), control);
  const charged = Number.isSafeInteger(done.charged_microusd) ? done.charged_microusd : null;
  const p = list(done.proposals)[0];
  const read = readProposal(p?.uid, p, control, charged);
  if (read) return read;
  const why = list(done.dropped)[0]?.why === 'record_changed' ? 'This call changed while Eadwyn read it, so nothing was proposed. Press again for the current record.'
    : 'Eadwyn’s answer did not match this call’s record, so it was not kept.';
  throw said('Nothing was proposed', why + (charged > 0 ? ' The run was charged.' : ''));
}

/** The member's newest proposal still waiting for a decision, from their stored rows. */
export function waitingProposal(rows, control) {
  for (const r of list(rows)) {
    const read = r?.status === 'proposed' ? readProposal(r.uid, r.payload, control) : null;
    if (read) return read;
  }
  return null;
}

/** Each source row in words: what the run read about it, beside the name this page has for it. */
export function sourceRow(row) {
  const read = row?.opened_at ? `Opened ${shortDay(row.opened_at)}, not answered` : row?.group === 'not_delivered' ? 'Not delivered' : 'Not opened';
  const n = Number(row?.reminder_count) || 0;
  return `${read} · ${n ? `reminded ${n === 1 ? 'once' : `${n} times`}, last ${shortDay(row.last_reminded_at) || 'day not recorded'}` : 'never reminded'}`;
}

/** The proposal's rows the page can still act on (`live`: id to name), and how many it cannot. */
export function liveRows(proposal, live) {
  const rows = proposal.rows.filter((r) => live.has(r.id)).map((r) => ({ id: r.id, name: live.get(r.id), line: sourceRow(r) }));
  return { rows, gone: proposal.rows.length - rows.length };
}
