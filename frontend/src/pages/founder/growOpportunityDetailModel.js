/**
 * D10640 part 8 (#10640, COR-02, COR-03) — what one opportunity's detail says: its versions and what each changed in
 * price, each deliverable with its history, and which steps a person can record next. Pure, so tests read it directly.
 */
import { parseMinor } from '../../lib/money.js';
import { day, money, STAGE_WORDS } from './growOpportunitiesModel.js';

const chip = (tone, glyph, word) => ({ tone, glyph, word });

/** The five states above everything else, in the order the work happens. `cells` is `rowOf`'s. */
export const FIVE = [['next', '1 · Next action'], ['scope', '2 · Scope'], ['deliverables', '3 · Deliverables'], ['collection', '4 · Collection'], ['renewal', '5 · Renewal']];

export function proposalView(p, before) {
  const state = {
    sent: chip('sent', '↦', 'Sent, not signed'), signed: chip('good', '✓', `Signed ${day(p.signed_on)}`),
    superseded: chip('plain', '⤳', `Superseded ${day(p.closed_on) || ''}`.trim()), withdrawn: chip('plain', '⊘', `Withdrawn ${day(p.closed_on) || ''}`.trim()),
  }[p.state];
  // A hidden price has no currency either, so it is never compared.
  const step = before && before.currency === p.currency ? p.price_cents - before.price_cents : 0;
  return {
    uid: p.uid, title: `Version ${p.version}`, state, sent: `Sent ${day(p.sent_on)}`, scope: p.scope,
    price: p.price_cents == null ? null : money(p.price_cents, p.currency), price_reason: p.price_reason,
    step: step ? `${step > 0 ? '+' : '−'}${money(Math.abs(step), p.currency)} from version ${before.version}` : null, waiting: p.state === 'sent',
  };
}
export const proposalViews = (proposals) => proposals.map((p, i) => proposalView(p, proposals[i - 1]));

const DELIVERY = { not_sent: ['plain', '–', 'Not sent'], sent: ['sent', '↦', 'Sent'], accepted: ['good', '✓', 'Accepted'], disputed: ['bad', '?', 'Disputed'] };
const EVENT = { added: 'Added', changed: 'Details changed', sent: 'Sent to the buyer', accepted: 'Accepted by the buyer', disputed: 'Disputed by the buyer', recovery: 'Recovery planned' };
const INVOICE = { voided: 'voided', paid: 'paid', on_hold: 'on hold', late: 'late', part_paid: 'part paid', issued: 'issued' };

/** A step is the state's own, so nothing the Worker would refuse is offered. */
function stepsOf(d, edits) {
  const out = [];
  if (edits.includes('deliverables')) {
    if (d.state === 'not_sent') out.push(['sent', 'Record as sent']);
    if (d.state === 'sent') out.push(['accepted', 'Buyer accepted'], ['disputed', 'Buyer disputed']);
    if (d.state === 'disputed' && d.recovery_recorded) out.push(['sent', 'Record as sent again']);
  }
  if (d.state === 'disputed' && edits.includes('recovery')) out.push(['recovery', d.recovery_recorded ? 'Change recovery' : 'Plan recovery']);
  if (d.state !== 'accepted' && edits.includes('deliverables')) out.push(['changed', 'Change details']);
  return out.map(([kind, label]) => ({ kind, label }));
}
export function deliverableView(d, invoices, edits) {
  const history = (d.history || []).map((e) => ({
    key: e.revision, what: EVENT[e.kind], when: day(e.on ?? e.at), who: e.by ? `recorded by ${e.by}` : null, reason: e.reason,
    more: e.kind === 'recovery' ? `${e.details.action} · send again by ${day(e.details.resend_by)}` : null,
  }));
  const last = (kind) => (d.history || []).filter((e) => e.kind === kind).at(-1);
  const recovery = d.recovery_recorded ? last('recovery') : null;
  // A person limited to acceptance is told neither who delivers nor when, so the page says neither.
  const known = d.delivers !== undefined;
  const invoiced = (invoices || []).filter((i) => i.deliverable_uid === d.uid);
  return {
    uid: d.uid, title: d.title, state: chip(...DELIVERY[d.state]), on: day(d.state_on),
    who: !known ? null : d.delivers ? d.delivers.name || 'Unnamed member' : 'Nobody named to deliver it',
    due: known && d.state !== 'sent' && d.state !== 'accepted' ? (d.due_on ? `${d.state === 'disputed' ? 'Send again by' : 'Due'} ${day(d.due_on)}` : 'No date recorded') : null,
    dispute: d.state === 'disputed' ? last('disputed')?.reason ?? null : null, recovery: recovery && { action: recovery.details.action, reason: recovery.reason },
    needs_recovery: d.state === 'disputed' && known && !d.recovery_recorded,
    invoice: invoices == null ? null : invoiced.length ? invoiced.map((i) => `${i.number}, ${INVOICE[i.state]}`).join(' · ') : 'Not invoiced',
    steps: stepsOf(d, edits), history,
  };
}

// ── Forms ───────────────────────────────────────────────────────────────────

export const text = (v) => String(v ?? '');
const member = (members) => [{ value: '', label: 'Nobody yet' }, ...(members || []).map((m) => ({ value: String(m.user_id), label: m.name || 'Unnamed member' }))];
const person = (v) => (v === '' ? null : Number(v));
const SENT = { sent: 'Sent recorded.', accepted: 'Acceptance recorded.', disputed: 'Dispute recorded.', recovery: 'Recovery plan recorded.', changed: 'Details changed.' };

/** Amounts are read in the currency beside them, and an amount that could mean two things is refused, never guessed. */
export function priceOf(values) {
  const code = values.currency.trim().toUpperCase();
  const r = parseMinor(values.price, code);
  if (!r.ok) throw Object.assign(new Error(r.reason === 'currency' ? 'Give a three-letter currency code, such as USD.' : r.message), { field: r.reason === 'currency' ? 'currency' : 'price' });
  return { price_cents: r.minor, currency: code.toLowerCase() };
}

const STAGES = Object.entries(STAGE_WORDS).map(([value, label]) => ({ value, label }));
/** The next action and the customer's own details. Only what this person changed is sent, so a field someone else saved meanwhile stays theirs. */
export function changeForm(o, members, limited) {
  const initial = {
    stage: o.stage, owner_user_id: text(o.owner?.user_id), next_action: text(o.next_action), next_action_on: text(o.next_action_on), buyer_criterion: text(o.buyer_criterion), lost_reason: text(o.lost_reason), lost_on: text(o.lost_on),
    name: o.name, ...(o.contact ? { contact_name: text(o.contact.name), contact_email: text(o.contact.email) } : {}),
  };
  const lost = (v) => v.stage === 'lost', open = (v) => v.stage !== 'lost';
  return {
    title: 'Change the opportunity', submit: 'Save changes', done: 'Changes saved.', initial,
    fields: [
      { key: 'stage', label: 'Stage', options: STAGES, hint: 'Every stage after Lead needs an owner, a next action, a date and the buyer’s criterion.' },
      // Owning an opportunity lifts every limit, so a limited person is not offered it.
      ...(limited ? [] : [{ key: 'owner_user_id', label: 'Owner', options: member(members) }]),
      { key: 'next_action', label: 'Next action', max: 300, when: open }, { key: 'next_action_on', label: 'Next action date', type: 'date', when: open },
      { key: 'lost_reason', label: 'Why the customer was lost', max: 500, when: lost, required: 'Say why the customer was lost.' }, { key: 'lost_on', label: 'Lost on', type: 'date', when: lost, hint: 'Today, if you leave it blank.' },
      { key: 'buyer_criterion', label: 'Buyer criterion', max: 300, hint: 'What the buyer said must be true for them to buy.' }, { key: 'name', label: 'Customer', max: 160, required: 'Name the customer.' },
      ...(o.contact ? [{ key: 'contact_name', label: 'Contact name', max: 160 }, { key: 'contact_email', label: 'Contact email', type: 'email', max: 200 }] : []),
    ],
    body: (v) => Object.fromEntries(Object.entries(v).filter(([k, x]) => x !== initial[k]).map(([k, x]) => [k, k === 'owner_user_id' ? person(x) : x || null])),
  };
}
export function proposalForm(last) {
  return {
    title: last ? `Record version ${last.version + 1}` : 'Record the first proposal', submit: 'Record proposal', done: 'Proposal recorded as sent.',
    initial: { scope: '', price: '', currency: text(last?.currency || 'usd').toUpperCase(), sent_on: '' },
    note: !last ? null : last.state === 'signed' ? `Version ${last.version} stays signed until this one is signed.` : last.state === 'sent' ? `This replaces version ${last.version}, which was not signed.` : null,
    fields: [
      { key: 'scope', label: 'What it covers', area: true, max: 1000, required: 'Say what this version covers.' }, { key: 'price', label: 'Price', numeric: true, required: 'Give the price, or 0 if it is free.', hint: 'What the customer would pay. It is scope, not money received.' },
      { key: 'currency', label: 'Currency', max: 3 }, { key: 'sent_on', label: 'Date you sent it', type: 'date', required: 'Give the date you sent it.' },
    ],
    body: (v) => ({ scope: v.scope, sent_on: v.sent_on, ...priceOf(v) }),
  };
}
export const decisionForm = (p, state) => ({
  title: state === 'signed' ? `Version ${p.version} was signed` : `Withdraw version ${p.version}`, submit: state === 'signed' ? 'Record signature' : 'Withdraw version', done: state === 'signed' ? `Version ${p.version} recorded as signed.` : `Version ${p.version} withdrawn.`,
  note: state === 'signed' ? 'This records what the customer agreed to. It does not collect a signature or money.' : 'It stays in the list as withdrawn.', initial: { on: '' },
  fields: [{ key: 'on', label: state === 'signed' ? 'Date signed' : 'Date withdrawn', type: 'date', required: 'Give the date.' }], body: (v) => ({ state, on: v.on }),
});
export const deliverableForm = (members) => ({
  title: 'Add a deliverable', submit: 'Add deliverable', done: 'Deliverable added.', initial: { title: '', delivers_user_id: '', due_on: '' },
  fields: [{ key: 'title', label: 'Deliverable', max: 200, required: 'Name the deliverable.' }, { key: 'delivers_user_id', label: 'Who delivers it', options: member(members) }, { key: 'due_on', label: 'Due', type: 'date' }],
  body: (v) => ({ title: v.title, delivers_user_id: person(v.delivers_user_id), due_on: v.due_on || null }),
});
/** One step on one deliverable. Nothing here writes to the buyer: each records what already happened, or a plan. */
export function deliveryForm(d, kind, members) {
  const who = { key: 'delivers_user_id', label: 'Who delivers it', options: member(members) };
  const initial = { delivers_user_id: text(d.delivers?.user_id), due_on: text(d.due_on) };
  const form = {
    sent: { title: 'Record it as sent', submit: 'Record as sent', note: 'Axal VC sends nothing. This records that you did.', initial: { on: '' }, fields: [{ key: 'on', label: 'Date sent', type: 'date', required: 'Give the date it was sent.' }] },
    accepted: { title: 'The buyer accepted it', submit: 'Record acceptance', note: 'Record this only when the buyer said so. It cannot be changed afterwards.', initial: { on: '' }, fields: [{ key: 'on', label: 'Date accepted', type: 'date', required: 'Give the date the buyer accepted it.' }] },
    disputed: { title: 'The buyer disputed it', submit: 'Record dispute', note: 'An unpaid invoice for it goes on hold while it is disputed.', initial: { on: '', reason: '' }, fields: [{ key: 'reason', label: 'What the buyer disputes', area: true, max: 1000, required: 'Say what the buyer disputes.' }, { key: 'on', label: 'Date disputed', type: 'date', required: 'Give the date of the dispute.' }] },
    recovery: {
      title: 'Plan the recovery', submit: 'Save recovery plan', note: 'Nothing here is sent to the buyer. Only the buyer’s acceptance settles the dispute.', initial: { action: '', delivers_user_id: initial.delivers_user_id, resend_by: '', support_reason: '' },
      fields: [{ key: 'action', label: 'What you will do', area: true, max: 1000, required: 'Say what you will do.' }, { ...who, required: 'Say who delivers it.' }, { key: 'resend_by', label: 'Send again by', type: 'date', required: 'Give the date it will be sent again.' },
        { key: 'support_reason', label: 'Support problem’s reason', area: true, max: 1000, required: 'Say what went wrong.', hint: 'Kept with the opportunity.' }],
    },
    changed: { title: 'Change the details', submit: 'Save details', initial: d.state === 'not_sent' ? { title: d.title, ...initial } : initial, fields: [...(d.state === 'not_sent' ? [{ key: 'title', label: 'Deliverable', max: 200, required: 'Name the deliverable.' }] : []), who, { key: 'due_on', label: 'Due', type: 'date' }] },
  }[kind];
  return { ...form, done: SENT[kind], body: (v) => ({ kind, ...v, ...('delivers_user_id' in v ? { delivers_user_id: person(v.delivers_user_id) } : {}) }) };
}
