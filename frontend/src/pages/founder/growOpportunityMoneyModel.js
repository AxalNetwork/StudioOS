/**
 * D10640 part 9 (#10640, COR-04, COR-05, COR-20) — an opportunity's invoices, payments and refunds, its renewal decisions,
 * the product reviews opened from it and who does what: the words, the sums and the forms. Pure, so tests read it directly.
 */
import { day, money } from './growOpportunitiesModel.js';
import { priceOf, text } from './growOpportunityDetailModel.js';

const chip = (tone, glyph, word) => ({ tone, glyph, word });
const recorded = (by) => (by ? `, recorded by ${by}` : '');
const plural = (n, one) => `${n} ${n === 1 ? one : `${one}s`}`;
const daysSince = (from, today) => Math.round((Date.parse(today) - Date.parse(from)) / 86_400_000);

// ── Collection ──────────────────────────────────────────────────────────────

/** COR-04's totals, one set per currency. Null when this person may not see them. A total nobody recorded yet is a real zero in the signed currency. */
export function collectionTotals(o) {
  const c = o.collection, s = o.scope;
  if (!c.totals) return null;
  const signed = s.state === 'signed' && s.price_cents != null ? s : null;
  const totals = c.totals.length ? c.totals : signed ? [{ currency: signed.currency, invoiced_cents: 0, paid_cents: 0, refunded_cents: 0, collected_cents: 0, late_cents: 0, on_hold_cents: 0 }] : [];
  return totals.map((t) => {
    const cash = (cents) => money(cents, t.currency), mine = signed?.currency === t.currency ? signed : null, left = mine ? mine.price_cents - t.invoiced_cents : null;
    return {
      currency: t.currency.toUpperCase(),
      tiles: [
        ...(mine ? [{ label: `Signed scope v${mine.version}`, value: cash(mine.price_cents), note: 'Scope, not cash' }] : []),
        { label: 'Invoiced', value: cash(t.invoiced_cents), note: left == null ? null : left > 0 ? `${cash(left)} not invoiced yet` : left < 0 ? `${cash(-left)} more than was signed` : 'All that was signed' },
        { label: 'Collected, net', value: cash(t.collected_cents), note: `${cash(t.paid_cents)} paid − ${cash(t.refunded_cents)} refunded` },
        { label: 'Late', value: cash(t.late_cents), note: t.on_hold_cents ? `${cash(t.on_hold_cents)} more is on hold` : null },
      ],
    };
  });
}

/** Each invoice with its payments and refunds under it, and what can still be recorded on it. */
export function invoiceView(i, events, today) {
  const cash = (cents) => money(cents, i.currency), late = daysSince(i.due_on, today), open = i.amount_cents - i.paid_cents;
  const state = {
    paid: chip('good', '✓', 'Paid'), late: chip('bad', '!', `Late by ${plural(late, 'day')}`), on_hold: chip('bad', '‖', 'On hold, disputed'), part_paid: chip('part', '◐', 'Part paid'),
    issued: chip('sent', '↦', 'Not paid yet'), voided: chip('plain', '⊘', 'Voided'),
  }[i.state];
  const mine = events.filter((e) => e.invoice_uid === i.uid);
  return {
    uid: i.uid, number: i.number, what_for: i.what_for, amount: cash(i.amount_cents), state, dates: `Issued ${day(i.issued_on)} · due ${day(i.due_on)}`,
    note: i.state === 'voided' ? `Voided ${day(i.voided_on)}: ${i.void_reason}` : i.state === 'on_hold' ? `Held since ${day(i.held_since)}, while the buyer disputes the work. It is not counted as late.` : i.paid_cents > 0 && open > 0 ? `${cash(open)} still to pay` : null,
    events: mine.map((e) => {
      const back = mine.filter((r) => r.payment_uid === e.uid).reduce((n, r) => n + r.amount_cents, 0), left = e.kind === 'payment' ? e.amount_cents - back : 0;
      return { uid: e.uid, words: `${e.kind === 'payment' ? 'Paid' : 'Refunded'} ${cash(e.amount_cents)} on ${day(e.on)}${recorded(e.by)}${e.reason ? `: ${e.reason}` : ''}`, left, refund: left > 0 ? { uid: e.uid, currency: i.currency, left, on: e.on } : null };
    }),
    can_pay: open > 0 && i.state !== 'voided', can_void: i.paid_cents === 0 && i.state !== 'voided', open,
  };
}

/** A key made when the form opens, so a save sent twice is one payment. A person's own reference takes its place. */
const newKey = () => `web-${crypto.randomUUID()}`;
const typedAmount = (v, currency) => ({ amount_cents: priceOf({ price: v.price, currency }).price_cents });
const REFERENCE = { key: 'event_key', label: 'Bank or payment reference', max: 120, hint: 'Optional, at least 4 characters. The same reference is never counted twice.' };

export function invoiceForm(d) {
  const s = d.opportunity.scope;
  return {
    title: 'Record an invoice', submit: 'Record invoice', done: 'Invoice recorded.', note: 'Axal VC sends no invoice. This records one you sent.',
    initial: { number: '', what_for: '', deliverable_uid: '', price: '', currency: text(s.currency || 'usd').toUpperCase(), issued_on: '', due_on: '' },
    fields: [
      { key: 'number', label: 'Invoice number', max: 40, required: 'Give the invoice number.' }, { key: 'what_for', label: 'What it is for', max: 200, required: 'Say what the invoice is for.' },
      ...(d.deliverables.length ? [{ key: 'deliverable_uid', label: 'Deliverable', options: [{ value: '', label: 'None of them' }, ...d.deliverables.map((x) => ({ value: x.uid, label: x.title }))], hint: 'If the buyer disputes this deliverable, the invoice goes on hold.' }] : []),
      { key: 'price', label: 'Amount', numeric: true, required: 'Give the amount.' }, { key: 'currency', label: 'Currency', max: 3 }, { key: 'issued_on', label: 'Date issued', type: 'date', required: 'Give the date it was issued.' }, { key: 'due_on', label: 'Due', type: 'date', required: 'Give the date it is due.' },
    ],
    body: (v) => { const { price_cents: amount_cents, currency } = priceOf(v); return { number: v.number, what_for: v.what_for, deliverable_uid: v.deliverable_uid || null, amount_cents, currency, issued_on: v.issued_on, due_on: v.due_on }; },
  };
}
export function paymentForm(i, view, key = newKey()) {
  return {
    title: `Record a payment on ${i.number}`, submit: 'Record payment', done: 'Payment recorded.', again: 'This payment was already recorded. It is not counted twice.', note: `${money(view.open, i.currency)} is still to pay. Axal VC takes no payment: this records one you received.`,
    initial: { price: '', on: '', event_key: '' }, fields: [{ key: 'price', label: `Amount in ${i.currency.toUpperCase()}`, numeric: true, required: 'Give the amount.' }, { key: 'on', label: 'Date paid', type: 'date', required: 'Give the date it was paid.' }, REFERENCE],
    body: (v) => ({ ...typedAmount(v, i.currency), on: v.on, event_key: v.event_key.trim() || key }),
  };
}
export function refundForm(r, key = newKey()) {
  return {
    title: 'Record a refund', submit: 'Record refund', done: 'Refund recorded.', again: 'This refund was already recorded. It is not counted twice.', note: `At most ${money(r.left, r.currency)} is left of this payment. Axal VC sends no money: this records a refund you made. The payment stays recorded, and collected falls on the day of the refund.`,
    initial: { price: '', on: '', reason: '', event_key: '' }, fields: [{ key: 'price', label: `Amount in ${r.currency.toUpperCase()}`, numeric: true, required: 'Give the amount.' }, { key: 'on', label: 'Date refunded', type: 'date', required: 'Give the date it was refunded.' }, { key: 'reason', label: 'Why it was refunded', max: 500, required: 'Say why it was refunded.' }, REFERENCE],
    body: (v) => ({ ...typedAmount(v, r.currency), on: v.on, reason: v.reason, event_key: v.event_key.trim() || key }),
  };
}
export const voidForm = (i) => ({
  title: `Void ${i.number}`, submit: 'Void invoice', done: `${i.number} voided.`, note: 'For an invoice recorded by mistake. It stays in the list as voided and is left out of every total.', initial: { reason: '' },
  fields: [{ key: 'reason', label: 'Why it is voided', max: 500, required: 'Say why it is voided.' }], body: (v) => ({ reason: v.reason }),
});

// ── Renewal ─────────────────────────────────────────────────────────────────

/** Recurring revenue comes from a renewal that covers today. None is a real zero; a figure this person may not see is not one. */
export function recurringOf(r, currency) {
  if (r.recurring) return { value: `${money(r.recurring.monthly_cents, r.recurring.currency)} a month`, note: `Until ${day(r.recurring.ends_on)}` };
  return r.recurring_reason === 'No renewal covers today' ? { value: currency ? money(0, currency) : '0', note: 'Zero until a renewal covers today' } : { value: null, note: r.recurring_reason };
}
export function decisionView(r) {
  const state = { renew: chip('good', '✓', 'Renewed'), not_renewing: chip('bad', '✕', 'Not renewing'), later: chip('part', '◷', 'Decide later') }[r.decision];
  const terms = r.decision === 'renew' ? `${plural(r.term_months, 'month')}, ${day(r.starts_on)} to ${day(r.ends_on)}${r.amount_cents == null ? '' : ` · ${money(r.amount_cents, r.currency)} for the term`}` : r.decision === 'later' ? `Decide by ${day(r.next_decision_on)}` : r.reason;
  return { uid: r.uid, state, terms, note: r.note, on: `${day(r.decided_on)}${recorded(r.by)}` };
}
export function renewalForm(o) {
  const is = (k) => (v) => v.decision === k, s = o.scope;
  return {
    title: 'Record the renewal decision', submit: 'Record decision', done: 'Renewal decision recorded.', note: 'A decision is kept with its date. A later one never replaces it.',
    initial: { decision: '', term_months: '', price: '', currency: text(s.currency || 'usd').toUpperCase(), starts_on: '', reason: '', next_decision_on: '', decided_on: '', note: '' },
    fields: [
      { key: 'decision', label: 'Decision', required: 'Choose the decision.', options: [{ value: '', label: 'Choose' }, ...(s.state === 'signed' ? [{ value: 'renew', label: 'Renew' }] : []), { value: 'not_renewing', label: 'Not renewing' }, { value: 'later', label: 'Decide later' }], hint: s.state === 'signed' ? 'Not renewing marks the customer as lost.' : 'Nothing is signed, so there is nothing to renew yet. Not renewing marks the customer as lost.' },
      { key: 'term_months', label: 'Term in months', numeric: true, max: 3, when: is('renew'), required: 'Give the term in months.' }, { key: 'price', label: 'Amount for the whole term', numeric: true, when: is('renew'), required: 'Give the amount for the whole term.' },
      { key: 'currency', label: 'Currency', max: 3, when: is('renew') }, { key: 'starts_on', label: 'Term starts', type: 'date', when: is('renew'), required: 'Give the date the term starts.' },
      { key: 'reason', label: 'Why the customer is lost', max: 500, when: is('not_renewing'), required: 'Say why the customer is lost.' }, { key: 'next_decision_on', label: 'Decide by', type: 'date', when: is('later'), required: 'Say when you will decide.' },
      { key: 'decided_on', label: 'Decision date', type: 'date', required: 'Give the date of the decision.' }, { key: 'note', label: 'Note', area: true, max: 1000, hint: 'Optional, kept with the decision.' },
    ],
    body: (v) => {
      const own = { renew: () => { const { price_cents: amount_cents, currency } = priceOf(v); return { term_months: Number(v.term_months), amount_cents, currency, starts_on: v.starts_on }; }, not_renewing: () => ({ reason: v.reason }), later: () => ({ next_decision_on: v.next_decision_on }) }[v.decision]();
      return { decision: v.decision, decided_on: v.decided_on, note: v.note || null, ...own };
    },
  };
}
const supportReason = (d) => d.deliverables.flatMap((x) => (x.history || []).filter((e) => e.kind === 'recovery')).sort((a, b) => (a.at < b.at ? -1 : 1)).at(-1)?.reason ?? null;
/** Someone who sees only whether work was accepted gets no history, which is not the same as no problem. */
export function supportCell(d) {
  if (d.deliverables.some((x) => !x.history)) return { chip: chip('denied', '⊘', 'Not shown to you') };
  const problem = supportReason(d); return problem ? { text: problem } : { text: 'None recorded', quiet: true };
}

// ── Product reviews ─────────────────────────────────────────────────────────

const FEEDBACK = { open: 'open', planned: 'planned', shipped: 'shipped' };
/** What a review would share, word for word as the Worker writes it, and the one already opened for this same dispute or loss. */
function review(d, kind, since, lines, body, deliverable) {
  const open = (d.reviews || []).filter((r) => r.kind === kind && r.deliverable_uid === deliverable && r.opened_at >= since).at(-1);
  return { opened: open ? FEEDBACK[open.feedback_status] : null, can: d.opportunity.access.edits.includes('review'), body, lines: [...lines, ['Buyer’s criterion', d.opportunity.buyer_criterion]].filter(([, v]) => v) };
}
export function disputeReview(d, x) {
  const dispute = (x.history || []).filter((e) => e.kind === 'disputed').at(-1);
  return x.state === 'disputed' && dispute ? review(d, 'dispute', dispute.at, [['Disputed deliverable', x.title], ['Reason', dispute.reason]], { kind: 'dispute', deliverable_uid: x.uid }, x.uid) : null;
}
export function lossReview(d) {
  const o = d.opportunity;
  if (o.stage !== 'lost' || !o.lost_reason) return null;
  const since = d.history.find((e) => e.changes.lost_reason)?.at ?? '';
  return review(d, 'lost', since, [['Why the customer was lost', o.lost_reason], ['Support problem', supportReason(d)]], { kind: 'lost' }, null);
}
export const reviewForm = (source) => ({
  title: 'Open a product review', submit: 'Open in Feedback', done: 'Product review opened in Grow › Feedback.', again: 'This was already opened in Grow › Feedback.',
  note: 'Everyone who can read this venture’s Feedback will see these words. Nothing else is shared: no amount, invoice, contact, customer name or note.', lines: source.lines, initial: {}, fields: [], body: () => source.body,
});

// ── Who does what ───────────────────────────────────────────────────────────

export const FUNCTIONS = [
  ['sales', 'Sales', 'Changes the next action, proposals and renewal. Sees totals, not invoices.'], ['delivery', 'Delivery', 'Records deliverables and recovery. Sees no prices, contact, collection or renewal.'],
  ['support', 'Support', 'Plans recovery. Sees no contact or collection.'], ['finance', 'Finance', 'Records invoices, payments and refunds. Sees no next action or contact.'],
];
export const functionWords = (held) => FUNCTIONS.filter(([k]) => held.includes(k)).map(([, label]) => label).join(', ');
/** Everyone who could be set: the venture's members but its founder, then anyone who left it still holding a function. */
export function peopleOf(d) {
  const held = new Map(d.grants.map((g) => [g.user_id, g])), members = (d.members || []).filter((m) => !m.founder);
  const gone = d.grants.filter((g) => !(d.members || []).some((m) => m.user_id === g.user_id));
  return [...members, ...gone].map((m) => ({ user_id: m.user_id, name: m.name || 'Unnamed member', held: held.get(m.user_id)?.functions || [], left: gone.includes(m), owner: m.user_id === d.opportunity.owner?.user_id }));
}
export function functionsForm(p) {
  return {
    title: `What ${p.name} does here`, submit: 'Save', done: 'Who does what was changed.',
    note: p.left ? 'This person left the venture. Clear every box to end what they held.' : p.owner ? 'This person owns the opportunity. While they can change the venture, an owner does everything here, whatever is ticked.' : 'With any box ticked, this person gets exactly what it gives, on this opportunity only. With none, their access is the venture’s own.',
    initial: Object.fromEntries(FUNCTIONS.map(([k]) => [k, p.held.includes(k)])), fields: FUNCTIONS.map(([key, label, hint]) => ({ key, label, hint, check: true })), body: (v) => ({ user_id: p.user_id, functions: FUNCTIONS.map(([k]) => k).filter((k) => v[k]) }),
  };
}
