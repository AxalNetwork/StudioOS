/**
 * D10640 part 2 (#10640): the words, glyphs, amounts and forms of a customer opportunity. Pure: the pages draw what
 * the Worker sent and never work out money or access again.
 */
import { formatMinor, parseMinor, toMajorString } from '../../lib/money.js';
import { parseCsv } from '../../lib/revenueLedger.js';

export const money = (cents, currency) => formatMinor(cents, String(currency || '').toUpperCase(), { trimWhole: true }) ?? 'Not recorded';
export const amounts = (list) => (list?.length ? list.map((a) => money(a.cents, a.currency)).join(' + ') : '0');
export const day = (value) => {
  const at = Date.parse(`${String(value || '').slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(at) ? 'Not recorded' : new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(at);
};
export const time = (value) => {
  const at = Date.parse(value || '');
  return Number.isNaN(at) ? 'Not recorded' : new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(at);
};
const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;

export const STAGES = { lead: 'Lead', qualified: 'Qualified lead', customer: 'Customer', lost: 'Lost', unreadable: 'Unavailable' };
export const DUTIES = [['sales', 'Sales'], ['delivery', 'Delivery'], ['support', 'Support'], ['finance', 'Finance']];

/** One state as it reads: glyph, word, tone and the line under it. Each state has its own glyph and word, so none leans on colour. */
export function stateLine(part, s = {}) {
  const out = (glyph, word, tone, note = null) => ({ glyph, word, tone, note });
  if (s.status === 'denied') return out('⊘', 'Not in your functions', 'mute');
  if (s.status === 'unreadable') return out('!', 'Unavailable', 'warn', 'This could not be read. It is not a zero.');
  if (part === 'next_action') {
    if (s.status === 'closed') return out('–', 'No next action: lost', 'mute');
    return s.status === 'recorded' ? out('↦', s.text, 'plain', s.on ? day(s.on) : 'No date recorded') : out('○', 'Not recorded', 'mute');
  }
  if (part === 'scope') {
    if (s.status === 'none') return out('–', 'No proposal', 'mute');
    const word = { draft: '✎ Draft', sent: '↦ Sent', signed: '✓ Signed', superseded: '⤳ Superseded', withdrawn: '⊘ Withdrawn' }[s.status].split(' ');
    return out(word[0], `${word[1]} v${s.version}`, s.status === 'signed' ? 'good' : 'plain', [s.price_cents != null ? money(s.price_cents, s.currency) : null, s.on ? day(s.on) : null].filter(Boolean).join(' · ') || null);
  }
  if (part === 'deliverables') {
    if (s.status === 'none') return out('–', 'None recorded', 'mute');
    if (s.status === 'not_sent') return out('–', `0 of ${s.total} sent`, 'mute');
    if (s.status === 'accepted') return out('✓', `${s.accepted} of ${s.total} accepted`, 'good', day(s.on));
    const sent = `${s.sent} of ${s.total} sent`;
    return s.status === 'disputed' ? out('?', `${s.disputed} disputed`, 'warn', `${sent} · ${s.accepted} accepted`) : out('◐', sent, 'plain', `${s.accepted} accepted`);
  }
  if (part === 'collection') {
    if (s.status === 'none') return out('–', 'Not invoiced', 'mute');
    const got = `${amounts(s.totals?.map((t) => ({ currency: t.currency, cents: t.collected_cents })))} collected`;
    if (s.status === 'late') return out('!', `Late ${amounts(s.totals.filter((t) => t.late).map((t) => ({ currency: t.currency, cents: t.late_cents })))}`, 'bad', got);
    if (s.status === 'held') return out('‖', 'On hold: disputed', 'warn', got);
    return s.status === 'paid' ? out('✓', 'Paid', 'good', got) : out('○', 'Invoiced', 'plain', s.due_on ? `${got} · due ${day(s.due_on)}` : got);
  }
  if (s.status === 'renew') return out('✓', 'Renewed', 'good', `${day(s.on)} · to ${day(s.ends_on)}`);
  if (s.status === 'not_renewing') return out('✕', 'Not renewing', 'bad', day(s.on));
  if (s.status === 'decide_later') return out('…', 'Decide later', 'plain', `Decision due ${day(s.due_on)}`);
  return s.status === 'not_recorded' ? out('○', 'Not recorded', 'mute', `Decision due ${day(s.due_on)}`) : out('–', 'Not due', 'mute');
}
export const INVOICE_WORDS = { paid: '✓ Paid', late: '! Late', held: '‖ On hold · disputed', open: '○ Open', part_paid: '◐ Part paid', voided: '⊘ Voided' };
export const ACCEPTANCE_WORDS = { not_sent: '– Not sent', sent: '↦ Sent', accepted: '✓ Accepted', disputed: '? Disputed' };
export const PROPOSAL_WORDS = { draft: '✎ Draft', sent: '↦ Sent', signed: '✓ Signed', superseded: '⤳ Superseded', withdrawn: '⊘ Withdrawn' };
export const DECISION_WORDS = { renew: 'Renewed', not_renewing: 'Not renewing', decide_later: 'Decide later' };

/** A total over the list: what it covers is said whenever it does not cover every opportunity shown. */
export function totalLine(t, kind) {
  if (!t || t.status === 'unreadable') return { value: null, note: 'Unavailable: a part of it could not be read.' };
  if (!t.covers && t.of) return { value: null, note: 'Not in your functions.' };
  const value = kind === 'renewals_due' ? String(t.count) : amounts(t.amounts);
  const says = { signed_scope: `${plural(t.count, 'signed proposal')} · not cash`, collected: 'Recorded payments less refunds', late: plural(t.count, 'invoice') + ' past due', recurring: 'A month, from renewal decisions only', renewals_due: 'With a decision date, never inferred' }[kind];
  return { value, note: t.covers < t.of ? `${says} · covers ${t.covers} of ${t.of} you can read` : says };
}

export const IMPORT_MAX = 200;
const COLUMNS = {
  account: ['account', 'company', 'customer', 'account name', 'company name', 'organization'], title: ['opportunity', 'title', 'deal', 'deal name', 'opportunity name', 'name'],
  source_ref: ['source id', 'id', 'record id', 'deal id', 'opportunity id'], next_action: ['next action', 'next step'], next_action_on: ['next action date', 'next step date', 'due', 'due date'],
  buyer_criterion: ['buyer criterion', 'criterion', 'success criterion'],
};
/** The rows of a file, or a sentence about what it lacks. Only the six columns named here are read or sent. */
export function importRows(text) {
  const [head, ...body] = parseCsv(text);
  if (!head) return { problem: 'This file has no rows.' };
  const names = head.map((h) => String(h).trim().toLowerCase().replace(/[_\s]+/g, ' '));
  const at = Object.fromEntries(Object.entries(COLUMNS).map(([k, words]) => [k, words.map((w) => names.indexOf(w)).find((i) => i >= 0) ?? -1]));
  if (at.account < 0 || at.title < 0) return { problem: 'Name one column Account and one Opportunity.' };
  if (!body.length) return { problem: 'This file has no rows.' };
  if (body.length > IMPORT_MAX) return { problem: `This file has ${body.length} rows. Import up to ${IMPORT_MAX} at a time.` };
  return { rows: body.map((r) => Object.fromEntries(Object.entries(at).filter(([, i]) => i >= 0 && String(r[i] ?? '').trim()).map(([k, i]) => [k, String(r[i]).trim()]))) };
}
export const importLine = (i) => `${plural(i.rows_read, 'row')} read · ${i.rows_new} new · ${i.rows_merged} matched an existing opportunity and merged, not duplicated${i.rows_refused ? ` · ${i.rows_refused} not imported` : ''} · 0 messages sent`;

/** Typed money to whole minor units, or the sentence that says why not. */
export function minor(text, currency) {
  const r = parseMinor(text, String(currency || '').toUpperCase());
  if (!r.ok) throw Object.assign(new Error(r.message || r.reason || 'Enter an amount.'), { typed: true });
  return r.minor;
}
export const major = (cents, currency) => toMajorString(cents, String(currency || '').toUpperCase()) ?? '';
const today = () => new Date().toISOString().slice(0, 10);

/**
 * Every form of the record. `fields` are drawn in order; `body` turns what was typed into the Worker's words.
 * `d` is the opportunity as it was last read, so a form saved after a reload uses the new reading.
 */
export const FORMS = {
  add: { title: 'Add opportunity', save: 'Add opportunity', fields: () => [
    { key: 'account', label: 'Account', max: 200, need: true }, { key: 'title', label: 'Opportunity', max: 200, need: true, hint: 'What they would buy, such as Paid pilot.' },
    { key: 'next_action', label: 'Next action', max: 280 }, { key: 'next_action_on', label: 'Date', type: 'date' }, { key: 'buyer_criterion', label: 'Buyer criterion', max: 280, hint: 'What the buyer will judge it by.' }] },
  next: { title: 'Change next action', save: 'Save next action', fields: (d) => [
    { key: 'next_action', label: 'Next action', max: 280, start: d.states.next_action.text }, { key: 'next_action_on', label: 'Date', type: 'date', start: d.states.next_action.on },
    { key: 'buyer_criterion', label: 'Buyer criterion', max: 280, start: d.states.next_action.buyer_criterion, hint: 'What the buyer will judge it by.' },
    { key: 'renewal_due_on', label: 'Renewal decision due', type: 'date', start: d.states.renewal.due_on },
    { key: 'qualified', label: 'Qualified', type: 'check', start: !!d.states.next_action.qualified_on, hint: 'Needs an owner, a next action, a date and a buyer criterion.' }],
  body: (v, d) => ({ ...v, revision: d.revision }) },
  owner: { title: 'Change owner', save: 'Change owner', fields: (d) => [{ key: 'owner_user_id', label: 'Owner', type: 'person', start: d.owner?.id, need: true, hint: 'The owner grants functions. They hold none until one is granted.' }],
    body: (v, d) => ({ owner_user_id: Number(v.owner_user_id), revision: d.revision }) },
  proposal: { title: 'New proposal version', save: 'Save as a draft', note: 'This records the version. It is not sent from here.', fields: (d) => [
    { key: 'price', label: 'Price', type: 'money', need: true, start: major(d.states.scope.price_cents, d.states.scope.currency) }, { key: 'currency', label: 'Currency', type: 'currency', start: (d.states.scope.currency || 'usd').toUpperCase(), need: true },
    { key: 'terms', label: 'What it covers', type: 'long', max: 4000, need: true, start: d.proposals?.at(-1)?.terms }, ...(d.proposals?.length ? [{ key: 'change_note', label: 'What changed', max: 500, need: true }] : [])],
  body: (v, d) => ({ version: (d.proposals?.at(-1)?.version ?? 0) + 1, price_cents: minor(v.price, v.currency), currency: v.currency, terms: v.terms, change_note: v.change_note }) },
  sent: { title: 'Record a proposal as sent', save: 'Record as sent', note: 'Record it after you sent it yourself. It is not sent from here.', fields: () => [{ key: 'on', label: 'Sent on', type: 'date', start: today(), need: true }], body: (v) => ({ state: 'sent', on: v.on }) },
  signed: { title: 'Record a signature', save: 'Record as signed', note: 'A signed proposal records scope. It adds nothing to collected cash or recurring revenue.', fields: () => [{ key: 'on', label: 'Signed on', type: 'date', start: today(), need: true }], body: (v) => ({ state: 'signed', on: v.on }) },
  withdrawn: { title: 'Withdraw this version', save: 'Withdraw', fields: () => [], body: () => ({ state: 'withdrawn' }) },
  deliverable: { title: 'Add a deliverable', save: 'Add deliverable', note: 'Deliverables come from the signed version.', fields: () => [
    { key: 'title', label: 'Deliverable', max: 200, need: true }, { key: 'deliverer_user_id', label: 'Who delivers it', type: 'person', need: true }, { key: 'due_on', label: 'Due', type: 'date', need: true }],
  body: (v) => ({ ...v, deliverer_user_id: Number(v.deliverer_user_id) }) },
  item_sent: { title: 'Record it as sent', save: 'Record as sent', note: 'Record it after it reached the buyer. It is not sent from here.', fields: () => [{ key: 'on', label: 'Sent on', type: 'date', start: today(), need: true }], body: (v, d, item) => ({ kind: 'sent', on: v.on, step: step(d, item) }) },
  accepted: { title: 'Record the buyer’s acceptance', save: 'Record acceptance', note: 'Only what the buyer told you accepts a deliverable.', fields: () => [{ key: 'buyer_source', label: 'Where the buyer said so', max: 200, need: true, hint: 'Such as Buyer call.' }, { key: 'on', label: 'Accepted on', type: 'date', start: today(), need: true }], body: (v, d, item) => ({ kind: 'accepted', ...v, step: step(d, item) }) },
  disputed: { title: 'Record a dispute', save: 'Record dispute', note: 'Its invoice is held, not late, while it is disputed.', fields: () => [{ key: 'reason', label: 'What the buyer disputes', type: 'long', max: 1000, need: true }, { key: 'buyer_source', label: 'Where the buyer said so', max: 200, need: true }, { key: 'on', label: 'Disputed on', type: 'date', start: today(), need: true }], body: (v, d, item) => ({ kind: 'disputed', ...v, step: step(d, item) }) },
  recovery: { title: 'Service recovery', save: 'Save recovery', note: 'Nothing here is sent to the buyer. A refund here is a request: finance records the refund.', fields: (d, item) => [
    { key: 'action', label: 'Recovery action', type: 'long', max: 1000, need: true }, { key: 'deliverer_user_id', label: 'Who delivers it', type: 'person', need: true }, { key: 'resend_by', label: 'Send again by', type: 'date', need: true },
    { key: 'support_reason', label: 'Support problem', max: 500, need: true, hint: 'Kept with the opportunity.' }, { key: 'remedy', label: 'Credit or refund', type: 'choice', options: [['none', 'None'], ['credit', 'Credit on the next invoice'], ['refund', 'Refund']], start: 'none' },
    { key: 'amount', label: `Amount in ${item.currency.toUpperCase()}`, type: 'money', need: true, when: (v) => v.remedy !== 'none' }],
  body: ({ amount, ...v }, d, item) => ({ ...v, deliverer_user_id: Number(v.deliverer_user_id), remedy_cents: v.remedy === 'none' ? null : minor(amount, item.currency) }) },
  invoice: { title: 'Record an invoice', save: 'Record invoice', note: 'Record an invoice you issued yourself. Nothing is billed from here.', fields: (d) => [
    { key: 'reference', label: 'Invoice number', max: 60, need: true }, { key: 'label', label: 'For', max: 200, need: true }, { key: 'amount', label: 'Amount', type: 'money', need: true }, { key: 'currency', label: 'Currency', type: 'currency', start: (d.states.scope.currency || 'usd').toUpperCase(), need: true },
    { key: 'deliverable_uid', label: 'Deliverable', type: 'choice', start: '', options: [['', 'None'], ...(d.deliverables ?? []).map((x) => [x.uid, x.title])] }, { key: 'issued_on', label: 'Issued', type: 'date', start: today(), need: true }, { key: 'due_on', label: 'Due', type: 'date', need: true }],
  body: ({ amount, ...v }) => ({ ...v, amount_cents: minor(amount, v.currency) }) },
  paid: { title: 'Record a payment', save: 'Record payment', note: 'Record money that already arrived. No card is charged.', once: true, fields: (d, i) => [{ key: 'amount', label: `Amount in ${i.currency.toUpperCase()}`, type: 'money', need: true, start: major(i.open_cents, i.currency) }, { key: 'on', label: 'Paid on', type: 'date', start: today(), need: true }],
    body: (v, d, i, key) => ({ kind: 'paid', amount_cents: minor(v.amount, i.currency), on: v.on, event_key: key }) },
  refunded: { title: 'Record a refund', save: 'Record refund', note: 'Record a refund you already made. It lowers collected cash and leaves the payment as it was.', once: true, fields: (d, i) => {
    const asked = (d.recoveries ?? []).filter((r) => r.remedy === 'refund' && !d.invoices?.some((x) => x.events.some((e) => e.recovery_id === r.id)));
    return [{ key: 'amount', label: `Amount in ${i.currency.toUpperCase()}`, type: 'money', need: true, start: asked[0] ? major(asked[0].remedy_cents, i.currency) : '' }, { key: 'on', label: 'Refunded on', type: 'date', start: today(), need: true },
      ...(asked.length ? [{ key: 'recovery_id', label: 'For the recovery of', type: 'choice', start: String(asked[0].id), options: [['', 'None'], ...asked.map((r) => [String(r.id), r.deliverable])] }] : [])];
  }, body: (v, d, i, key) => ({ kind: 'refunded', amount_cents: minor(v.amount, i.currency), on: v.on, event_key: key, recovery_id: v.recovery_id ? Number(v.recovery_id) : null }) },
  voided: { title: 'Void this invoice', save: 'Void invoice', once: true, note: 'It stays on record and asks for nothing more.', fields: () => [{ key: 'on', label: 'Voided on', type: 'date', start: today(), need: true }], body: (v, d, i, key) => ({ kind: 'voided', on: v.on, event_key: key }) },
  renewal: { title: 'Renewal decision', save: 'Record decision', note: 'Delivery, payment or a signed proposal never renews a customer. Each decision is kept; a later one does not overwrite it.', fields: (d) => [
    { key: 'decision', label: 'Decision', type: 'choice', start: '', need: true, options: [['', 'Choose'], ['renew', 'Renew'], ['not_renewing', 'Not renewing'], ['decide_later', 'Decide later']] },
    { key: 'amount', label: 'Amount for the term', type: 'money', need: true, when: (v) => v.decision === 'renew' }, { key: 'currency', label: 'Currency', type: 'currency', start: (d.states.scope.currency || 'usd').toUpperCase(), when: (v) => v.decision === 'renew' },
    { key: 'term_months', label: 'Term in months', type: 'number', need: true, when: (v) => v.decision === 'renew' }, { key: 'starts_on', label: 'Starts', type: 'date', need: true, when: (v) => v.decision === 'renew' },
    { key: 'reason', label: 'Why the customer is lost', max: 500, need: true, when: (v) => v.decision === 'not_renewing' }, { key: 'next_decision_on', label: 'New decision date', type: 'date', need: true, when: (v) => v.decision === 'decide_later' },
    { key: 'on', label: 'Decided on', type: 'date', start: today(), need: true }, { key: 'note', label: 'Note', max: 1000 }],
  body: ({ amount, ...v }, d) => ({ ...v, step: (d.decisions?.at(-1)?.step ?? 0) + 1, ...(v.decision === 'renew' ? { amount_cents: minor(amount, v.currency), term_months: Number(v.term_months) } : {}) }) },
  lost: { title: 'Record as lost', save: 'Record as lost', fields: () => [{ key: 'reason', label: 'Why it was lost', max: 500, need: true }, { key: 'on', label: 'Lost on', type: 'date', start: today(), need: true }], body: (v, d) => ({ ...v, revision: d.revision }) },
  reopen: { title: 'Reopen this opportunity', save: 'Reopen', fields: () => [], body: (v, d) => ({ revision: d.revision }) },
};
const step = (d, item) => (d.deliverables?.find((x) => x.uid === item.uid)?.step ?? 0) + 1;
/** The fields shown for what is typed now, and the first one still missing. A hidden field is never sent. */
export const shown = (fields, v) => fields.filter((f) => !f.when || f.when(v));
export const missing = (fields, v) => shown(fields, v).find((f) => f.need && !String(v[f.key] ?? '').trim()) ?? null;
export const typed = (fields, v) => Object.fromEntries(shown(fields, v).map((f) => [f.key, v[f.key]]));
