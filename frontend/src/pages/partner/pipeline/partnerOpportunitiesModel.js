/**
 * D10640 part 11 (#10640, COR-06 to COR-08) — what a firm's opportunity says: its next action and the word, glyph and
 * tone of its four dated states, the deliverables a signed scope suggests, and its forms. Pure, so tests read it directly.
 */
import { day, money } from '../../founder/growOpportunitiesModel.js';

const chip = (tone, glyph, word) => ({ tone, glyph, word });
/** A state the person's function in the firm does not show. Never a blank or a 0. */
const HIDDEN = chip('denied', '⊘', 'Not shown to you');
const NOT_RECORDED = chip('unrecorded', '○', 'Not recorded');
const plain = (word) => ({ chips: [chip('plain', '–', word)] });

function scopeCell(s) {
  if (s.state === 'none') return plain('No proposal');
  const chips = { sent: chip('sent', '↦', `Sent v${s.version}`), signed: chip('good', '✓', `Signed v${s.version}`), rejected: chip('plain', '✕', 'Lost'), withdrawn: chip('plain', '⊘', 'Withdrawn') };
  return { chips: [chips[s.state]], on: day(s.on) };
}
function deliveryCell(d) {
  if (d.state === 'not_started') return plain('Not started');
  if (d.state === 'not_handed_off') return plain('Not handed off');
  if (d.state === 'signed_off') return { chips: [chip('good', '✓', `${d.signed_off} of ${d.total} signed off`)], on: day(d.on) };
  return { chips: [chip(d.sent ? 'part' : 'plain', d.sent ? '◐' : '–', `${d.sent} of ${d.total} sent`), ...(d.disputed ? [chip('bad', '?', `${d.disputed} disputed`)] : [])], note: d.signed_off ? `${d.signed_off} signed off` : null, on: day(d.on) };
}
function collectionCell(c) {
  if (c.state === 'denied') return { chips: [HIDDEN], note: c.reason };
  if (c.state === 'not_invoiced') return plain('Not invoiced');
  if (c.state === 'not_recorded') return { chips: [chip('unrecorded', '○', 'Invoice not recorded')], on: day(c.on) };
  const total = money(c.total_cents, c.currency);
  const chips = { invoiced: chip('sent', '↦', `Invoiced ${total}`), late: chip('bad', '!', `Late ${total}`), on_hold: chip('bad', '?', `On hold ${total}`), paid: chip('good', '✓', `Paid ${total}`), void: chip('plain', '⊘', 'Invoice void') };
  const due = day(c.due_on);
  const note = { invoiced: due && `Due ${due}`, late: due && `Was due ${due}`, on_hold: 'Until the dispute is answered' }[c.state];
  // An unpaid invoice shows its due date, which is the date that matters; the others the day they happened.
  return { chips: [chips[c.state]], note: note || null, on: note && c.state !== 'on_hold' ? null : day(c.on) };
}
function renewalCell(r) {
  if (r.state === 'denied') return { chips: [HIDDEN], note: r.reason };
  const chips = { none: chip('plain', '–', 'No retainer'), no_date: chip('unrecorded', '○', 'No renewal date'), renews: chip('part', '◷', 'Renews'), date_passed: chip('bad', '!', 'Renewal date passed'), ended: chip('plain', '⊘', 'Retainer ended') };
  return { chips: [chips[r.state]], on: day(r.on) };
}

/** One opportunity as the table's row, the phone's card and the sheet all draw it. */
export function rowOf(o) {
  const owner = o.owner ? o.owner.name || 'Unnamed colleague' : 'No owner';
  return {
    uid: String(o.need_id), name: o.client || o.title, who: o.client ? `${o.title} · ${owner}` : owner, owner,
    next: o.next_action_reason ? { chip: HIDDEN, note: o.next_action_reason } : o.next_action ? { text: o.next_action, on: day(o.next_action_on) || 'No date recorded' } : { chip: NOT_RECORDED, on: day(o.next_action_on) },
    criterion: o.next_action_reason ? { chip: HIDDEN, note: o.next_action_reason } : o.buyer_criterion ? { text: o.buyer_criterion } : { chip: NOT_RECORDED, note: 'Not qualified until a criterion is recorded' },
    scope: scopeCell(o.scope), deliverables: deliveryCell(o.deliverables), collection: collectionCell(o.collection), renewal: renewalCell(o.renewal),
  };
}

const text = (v) => String(v ?? '');
export const peopleOptions = (people, none) => [{ value: '', label: none }, ...(people || []).map((p) => ({ value: String(p.user_id), label: p.name || 'Unnamed colleague' }))];

/** Only what this person changed is sent, so a field a colleague saved meanwhile stays theirs. */
export function workForm(o, people) {
  const initial = { owner_user_id: text(o.owner?.user_id), next_action: text(o.next_action), next_action_on: text(o.next_action_on), buyer_criterion: text(o.buyer_criterion) };
  return {
    title: 'Owner and next action', submit: 'Save', done: 'Saved.', initial, note: 'It is qualified once all four are recorded.',
    fields: [
      { key: 'owner_user_id', label: 'Owner', options: peopleOptions(people, 'Nobody yet') }, { key: 'next_action', label: 'Next action', max: 300 }, { key: 'next_action_on', label: 'Next action date', type: 'date' },
      { key: 'buyer_criterion', label: 'Buyer criterion', max: 500, hint: 'What the buyer said must be true for them to buy.' },
    ],
    body: (v) => Object.fromEntries(Object.entries(v).filter(([k, x]) => x !== initial[k]).map(([k, x]) => [k, k === 'owner_user_id' && x ? Number(x) : x || null])),
  };
}

// ── Hand off

/** The Worker takes this many deliverables in one hand-off. */
export const HANDOFF_MAX = 50;
/** A first list from the signed words: their lines, else their semicolons, else their commas. A person checks it before it is used. */
export function suggestItems(scope) {
  const whole = String(scope || '').trim();
  const by = [/\r?\n/, /;/, /,(?!\d)/].find((r) => r.test(whole));
  const seen = new Set();
  return (by ? whole.split(by) : [whole]).map((x) => x.replace(/^\s*(?:[-*•–]|\d+[.)])\s*/, '').replace(/^\s*and\s+/i, '').trim().slice(0, 200))
    .filter((x) => x && !seen.has(x.toLowerCase()) && seen.add(x.toLowerCase())).slice(0, HANDOFF_MAX);
}
export const handOffLabel = (n) => `Hand off ${n} ${n === 1 ? 'deliverable' : 'deliverables'}`;

// ── A client's dispute, on Delivery › Deliverables

export const disputeForm = () => ({
  title: 'The client disputed it', submit: 'Record dispute', done: 'Dispute recorded.', initial: { reason: '', on: '' }, note: 'An unpaid invoice for this client goes on hold until you answer. Nothing is sent to the client.',
  fields: [{ key: 'reason', label: 'What the client disputes', area: true, max: 1000, required: 'Say what the client disputes.' }, { key: 'on', label: 'Date disputed', type: 'date', required: 'Give the date of the dispute.' }],
  body: (v) => v,
});
export const answerForm = () => ({
  title: 'How you put it right', submit: 'Record answer', done: 'Answer recorded. Only the client can sign it off.', initial: { answer: '', on: '' }, note: 'This ends the dispute. It does not sign the deliverable off, and nothing is sent to the client.',
  fields: [{ key: 'answer', label: 'What you did about it', area: true, max: 1000, required: 'Say what you did about it.' }, { key: 'on', label: 'Date answered', type: 'date', required: 'Give the date you answered.' }],
  body: (v) => v,
});
/** What one deliverable's facts say, in words: who and when, the open dispute, and the ones already answered. */
export function factView(f) {
  const open = f.disputes.find((x) => x.answered_on == null) || null;
  return {
    line: [f.delivers ? `Delivered by ${f.delivers.name || 'an unnamed colleague'}` : null, f.due_on && f.state === 'not_sent' ? `Due ${day(f.due_on)}` : null].filter(Boolean).join(' · '),
    dispute: f.state === 'disputed' && open ? { uid: open.uid, reason: open.reason, on: day(open.on) } : null,
    past: f.disputes.filter((x) => x.answered_on != null).map((x) => ({ uid: x.uid, reason: x.reason, on: day(x.on), answer: x.answer, answered: day(x.answered_on), by: x.answered_by })),
    step: f.state === 'sent' ? 'dispute' : f.state === 'disputed' && open ? 'answer' : null,
  };
}
