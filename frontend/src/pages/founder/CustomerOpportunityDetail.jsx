import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { growOpportunitiesApi as oppApi } from '../../lib/api/growOpportunities.js';
import { DataState } from '../../ui/Honesty.jsx';
import CustomerOpportunityForm, { BTN } from './CustomerOpportunityForm.jsx';
import { ACCEPTANCE_WORDS, DECISION_WORDS, DUTIES, INVOICE_WORDS, PROPOSAL_WORDS, STAGES, day, money, stateLine, time } from './customerOpportunityModel.js';

/**
 * D10640 part 2 (#10640, boards COR-02 to COR-05 and COR-20): one opportunity, open over the list with no address of
 * its own. Five dated states, then the record behind each. What a reader's functions do not reach is said to be
 * outside them, a store that failed says so with a retry, and a refresh that fails keeps the last reading marked as old.
 */
const MUTED = 'text-axal-muted dark:text-gray-400';
const CARD = 'rounded-xl border border-axal-hairline bg-white p-4 dark:border-gray-800 dark:bg-gray-900';
const TONES = { good: 'text-emerald-800 dark:text-emerald-300', warn: 'text-amber-900 dark:text-amber-200', bad: 'text-red-800 dark:text-red-300', mute: MUTED, plain: 'text-axal-ink dark:text-gray-100' };
export function State({ part, state }) {
  const s = stateLine(part, state);
  return <span className="flex min-w-0 flex-col"><span className={`text-[13px] font-semibold ${TONES[s.tone]}`}><span aria-hidden="true">{s.glyph} </span>{s.word}</span>{s.note ? <span className={`text-[12px] ${MUTED}`}>{s.note}</span> : null}</span>;
}
const STATES = [['next_action', 'Next action'], ['scope', 'Scope'], ['deliverables', 'Deliverables'], ['collection', 'Collection'], ['renewal', 'Renewal']];
export { STATES };

function Section({ title, why, onRetry, actions, children, id }) {
  return (
    <section className={CARD} aria-labelledby={`opp-${id}`} data-testid={`opp-${id}-section`}>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2"><h3 id={`opp-${id}`} className="m-0 text-[14px] font-bold text-axal-ink dark:text-gray-100">{title}</h3>{why === 'read' ? <div className="flex flex-wrap gap-2">{actions}</div> : null}</div>
      {why === 'denied' ? <DataState state="refused" size="block" what={title} reason="Not in your functions on this opportunity. Its owner can grant one." claim="" />
        : why === 'unreadable' ? <DataState state="unavailable" size="block" what={title} onRetry={onRetry} /> : children}
    </section>
  );
}
const Rows = ({ children }) => <ul className="m-0 flex list-none flex-col gap-0 divide-y divide-axal-hairline p-0 dark:divide-gray-800">{children}</ul>;
const Row = ({ children }) => <li className="flex flex-col gap-1 py-2.5 sm:flex-row sm:flex-wrap sm:items-start sm:justify-between sm:gap-3">{children}</li>;
const Main = ({ title, lines = [] }) => <div className="min-w-0 flex-1 text-[13px] text-axal-ink [overflow-wrap:anywhere] dark:text-gray-100"><b>{title}</b>{lines.filter(Boolean).map((l, i) => <span key={i} className={`block text-[12px] ${MUTED}`}>{l}</span>)}</div>;
const None = ({ children }) => <p className={`m-0 text-[13px] ${MUTED}`}>{children}</p>;
const who = (p) => (!p ? 'Not recorded' : `${p.name || 'Name not recorded'}${p.on_team ? '' : ' (no longer on the team)'}`);

export default function CustomerOpportunityDetail({ project, uid, team = [], onClose, onChanged }) {
  const [read, setRead] = useState({ loading: true, data: null, error: null });
  const [form, setForm] = useState(null);
  const [said, setSaid] = useState(null);
  const head = useRef(null); const live = useRef(0);
  const load = useCallback(async () => {
    const turn = ++live.current;
    setRead((r) => ({ ...r, loading: true }));
    try { const data = await oppApi.detail(project, uid); if (turn === live.current) setRead({ loading: false, data, error: null }); return data; } catch (error) {
      // Access that was taken away hides what was on the screen; any other failure keeps it, marked as old.
      if (turn === live.current) setRead((r) => ({ loading: false, data: error?.status === 404 || error?.status === 403 ? null : r.data, error })); return null;
    }
  }, [project, uid]);
  useEffect(() => { load(); return () => { live.current += 1; }; }, [load]);
  const { data: d, error } = read;
  // Opening, and the record arriving, each draw a new heading: the focus follows it, and a later refresh leaves it alone.
  const drawn = !!d;
  useEffect(() => { head.current?.focus?.(); }, [drawn]);
  const open = (name, item = null) => () => { setSaid(null); setForm({ name, item }); };
  const act = (name, call, words) => ({ call, words, name });
  const SAVES = {
    next: act('next', (b) => oppApi.change(project, uid, b), 'Next action saved.'), owner: act('owner', (b) => oppApi.change(project, uid, b), 'Owner changed.'),
    proposal: act('proposal', (b) => oppApi.addProposal(project, uid, b), 'Draft version recorded. Nothing was sent.'),
    ...Object.fromEntries(['sent', 'signed', 'withdrawn'].map((k) => [k, act(k, (b, item) => oppApi.moveProposal(project, uid, item.version, b), { sent: 'Recorded as sent.', signed: 'Signature recorded. Collected cash did not change.', withdrawn: 'Version withdrawn.' }[k])])),
    deliverable: act('deliverable', (b) => oppApi.addDeliverable(project, uid, b), 'Deliverable added.'),
    ...Object.fromEntries(['item_sent', 'accepted', 'disputed'].map((k) => [k, act(k, (b, item) => oppApi.recordAcceptance(project, uid, item.uid, b), { item_sent: 'Recorded as sent. The buyer is asked again by you.', accepted: 'Acceptance recorded.', disputed: 'Dispute recorded. Its invoice is on hold.' }[k])])),
    recovery: act('recovery', (b, item) => oppApi.recordRecovery(project, uid, item.uid, b), 'Recovery saved. Nothing was sent to the buyer.'), invoice: act('invoice', (b) => oppApi.addInvoice(project, uid, b), 'Invoice recorded.'),
    ...Object.fromEntries(['paid', 'refunded', 'voided'].map((k) => [k, act(k, (b, item) => oppApi.recordMoney(project, uid, item.uid, b), { paid: 'Payment recorded.', refunded: 'Refund recorded. The payment stays as it was.', voided: 'Invoice voided.' }[k])])),
    renewal: act('renewal', (b) => oppApi.recordRenewal(project, uid, b), 'Decision recorded.'), lost: act('lost', (b) => oppApi.lost(project, uid, b), 'Recorded as lost.'), reopen: act('reopen', (b) => oppApi.reopen(project, uid, b), 'Reopened.'),
  };
  const press = async (run, words) => { try { const r = await run(); setSaid({ ok: true, line: typeof words === 'function' ? words(r) : words, review: r?.feedback_uid }); onChanged?.(); await load(); } catch (e) { setSaid({ ok: false, line: e?.status && e.status < 500 ? e.message : 'This could not be saved. Nothing changed.' }); } };
  const back = <button type="button" className={BTN} onClick={onClose} data-testid="opp-back">Back to the list</button>;

  if (!d) {
    return <div className="flex flex-col gap-3" data-testid="opp-detail"><div className="flex items-center justify-between gap-2"><h2 ref={head} tabIndex={-1} className="m-0 text-[18px] font-bold text-axal-ink outline-none dark:text-gray-100">Opportunity</h2>{back}</div>
      {read.loading ? <DataState state="loading" size="block" /> : error?.status === 404 ? <DataState state="refused" size="block" what="This opportunity" reason="There is no such opportunity, or it is no longer shared with you." claim="" /> : <DataState state="unavailable" size="block" what="This opportunity" onRetry={load} />}</div>;
  }
  const can = (part) => d.access[part] === 'edit' && !d.closed_on;
  const button = (name, label, item) => <button key={name} type="button" className={BTN} onClick={open(name, item)} data-testid={`opp-do-${name}`}>{label}</button>;
  const hasSigned = d.states.scope.status === 'signed' || d.stage === 'customer';
  const recurring = d.states.renewal.recurring;
  const reviewed = new Set((d.reviews ?? []).map((r) => r.subject.split(':')[0]));
  return (
    <div className="flex flex-col gap-3" data-testid="opp-detail">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0"><h2 ref={head} tabIndex={-1} className="m-0 text-[20px] font-bold text-axal-ink outline-none [overflow-wrap:anywhere] dark:text-gray-100">{d.account}</h2>
          <p className={`m-0 text-[12.5px] ${MUTED}`}>{d.title} · {STAGES[d.stage]} · Owner {who(d.owner)} · read {time(d.read_at)}</p>
          {d.closed_on ? <p className="m-0 text-[12.5px] text-axal-ink dark:text-gray-200">Lost {day(d.closed_on)}{d.closed_reason ? `: ${d.closed_reason}` : ''}</p> : null}</div>
        <div className="flex flex-wrap gap-2">{d.can_grant && !d.closed_on ? button('owner', 'Change owner') : null}{can('renewal') && !hasSigned ? button('lost', 'Record as lost') : null}{d.access.renewal === 'edit' && d.closed_on && d.decisions?.length === 0 ? button('reopen', 'Reopen') : null}{back}</div>
      </div>
      {error ? <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border border-dashed border-amber-400 p-3 text-[12.5px] text-axal-ink dark:text-gray-100" data-testid="opp-stale">This could not be refreshed. What is below was read {time(d.read_at)} and may be out of date. <button type="button" className={BTN} onClick={load}>Try again</button></div> : null}
      <div role="status" aria-live="polite">{said ? <p className={`m-0 rounded-lg border p-3 text-[12.5px] ${said.ok ? 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200' : 'border-red-200 bg-red-50 text-red-900 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200'}`} data-testid="opp-said">{said.line}{said.review ? <> <Link className="font-semibold underline" to={`/grow/product-improvement?project_id=${project}`}>Open Feedback</Link></> : null}</p> : null}</div>
      <dl className="m-0 grid gap-2 sm:grid-cols-2 xl:grid-cols-5" data-testid="opp-states">{STATES.map(([part, label], i) => <div key={part} className={CARD}><dt className={`mb-1 text-[11.5px] font-semibold ${MUTED}`}>{i + 1} · {label}</dt><dd className="m-0"><State part={part} state={d.states[part]} /></dd></div>)}</dl>
      <p className={`m-0 text-[12.5px] ${MUTED}`}>A signed proposal records scope, not money. Collected cash is recorded payments less refunds. Recurring revenue starts only with a renewal decision. Nothing is sent from this page.</p>

      <Section id="next" title="Next action" why={d.access.next_action ? 'read' : 'denied'} actions={can('next_action') ? button('next', 'Change next action') : null}>
        <Main title={d.states.next_action.text || 'Not recorded'} lines={[`Date: ${d.states.next_action.on ? day(d.states.next_action.on) : 'Not recorded'}`, `Buyer criterion: ${d.states.next_action.buyer_criterion || 'Not recorded'}`, d.states.next_action.qualified_on ? `Qualified ${day(d.states.next_action.qualified_on)}` : 'Not qualified']} />
      </Section>

      <Section id="scope" title="Scope · proposal versions" why={d.parts.proposals} onRetry={load} actions={can('scope') ? button('proposal', 'New version') : null}>
        {d.proposals?.length ? <Rows>{d.proposals.map((p) => <Row key={p.version}><Main title={`v${p.version} · ${PROPOSAL_WORDS[p.state]}`} lines={[p.price_cents != null ? money(p.price_cents, p.currency) : null, p.terms, p.change_note ? `Changed: ${p.change_note}` : null, [p.sent_on ? `Sent ${day(p.sent_on)}` : null, p.signed_on ? `Signed ${day(p.signed_on)}` : null].filter(Boolean).join(' · ')]} />
          {can('scope') ? <div className="flex flex-wrap gap-2">{p.state === 'draft' ? button('sent', 'Record as sent', p) : null}{p.state === 'sent' ? button('signed', 'Record as signed', p) : null}{p.state === 'draft' || p.state === 'sent' ? button('withdrawn', 'Withdraw', p) : null}</div> : null}</Row>)}</Rows>
          : <None>{d.access.scope === 'signed_price' ? 'No signed proposal.' : 'No proposal recorded.'}</None>}
      </Section>

      <Section id="deliverables" title="Deliverables" why={d.parts.deliverables} onRetry={load} actions={can('deliverables') ? (hasSigned ? button('deliverable', 'Add deliverable') : <span className={`text-[12px] ${MUTED}`}>Added once a proposal is signed.</span>) : null}>
        {d.deliverables?.length ? <Rows>{d.deliverables.map((x) => {
          const last = x.history?.at(-1);
          return <Row key={x.uid}><Main title={`${x.title} · ${ACCEPTANCE_WORDS[x.acceptance]}`} lines={x.history ? [`From v${x.version} · ${who(x.deliverer)} delivers · due ${day(x.due_on)}`, ...x.history.map((h) => `${day(h.on)} ${ACCEPTANCE_WORDS[h.kind]}${h.reason ? `: ${h.reason}` : ''}${h.buyer_source ? ` (${h.buyer_source})` : ''}`), x.acceptance === 'disputed' ? 'Send it again before the buyer can accept it. A recovery plan does not accept it.' : null] : [x.on ? day(x.on) : null]} />
            <div className="flex flex-wrap gap-2">
              {can('deliverables') && (!last || last.kind === 'disputed') ? button('item_sent', last ? 'Record as sent again' : 'Record as sent', x) : null}
              {can('deliverables') && last?.kind === 'sent' ? button('accepted', 'Record acceptance', x) : null}
              {can('deliverables') && last && last.kind !== 'disputed' ? button('disputed', 'Record a dispute', x) : null}
              {can('recovery') && x.acceptance === 'disputed' ? button('recovery', 'Plan the recovery', x) : null}
              {d.access.review && x.history?.some((h) => h.kind === 'disputed') ? <button type="button" className={BTN} onClick={() => press(() => oppApi.openReview(project, uid, { deliverable_uid: x.uid }), (r) => (r.repeated ? 'This review is already open.' : 'Product review opened with the reason, the title and the buyer criterion only.'))} data-testid="opp-review">Open a product review</button> : null}
            </div></Row>;
        })}</Rows> : <None>No deliverable recorded.</None>}
      </Section>

      {d.parts.recoveries !== 'read' || d.recoveries?.length ? <Section id="recovery" title="Service recovery" why={d.parts.recoveries} onRetry={load}>
        <Rows>{(d.recoveries ?? []).map((r) => <Row key={r.id}><Main title={r.deliverable || 'Deliverable'} lines={[r.action, r.support_reason ? `Support problem: ${r.support_reason}` : null, r.resend_by ? `${who(r.deliverer)} sends it again by ${day(r.resend_by)}` : null,
          r.remedy === 'none' ? null : `${r.remedy === 'refund' ? 'Refund asked for' : 'Credit on the next invoice'}: ${money(r.remedy_cents, r.remedy_currency)}`]} /></Row>)}</Rows>
      </Section> : null}

      <Section id="collection" title="Collection" why={d.access.collection === 'totals' ? (d.states.collection.status === 'unreadable' ? 'unreadable' : 'read') : d.parts.invoices} onRetry={load}
        actions={d.access.collection === 'edit' ? (hasSigned ? button('invoice', 'Record an invoice') : <span className={`text-[12px] ${MUTED}`}>Recorded once a proposal is signed.</span>) : null}>
        {(d.states.collection.totals ?? []).map((t) => <p key={t.currency} className="m-0 mb-2 text-[13px] text-axal-ink dark:text-gray-100" data-testid="opp-money">Invoiced {money(t.invoiced_cents, t.currency)} · collected {money(t.collected_cents, t.currency)}{t.refunded_cents ? ` after ${money(t.refunded_cents, t.currency)} refunded` : ''} · late {money(t.late_cents, t.currency)}</p>)}
        {d.access.collection === 'totals' ? <None>Your functions read the totals. Finance reads each invoice.</None> : d.invoices?.length ? <Rows>{d.invoices.map((i) => <Row key={i.uid}><Main title={`${i.reference} · ${INVOICE_WORDS[i.status]}${i.days_late ? ` · ${i.days_late} day${i.days_late === 1 ? '' : 's'}` : ''}`}
          lines={[`${i.label} · ${money(i.amount_cents, i.currency)}`, `Issued ${day(i.issued_on)} · due ${day(i.due_on)}`, ...i.events.map((e) => (e.kind === 'voided' ? `Voided ${day(e.on)}` : `${e.kind === 'paid' ? 'Paid' : '↩ Refunded'} ${e.kind === 'paid' ? '' : '−'}${money(e.amount_cents, i.currency)} ${day(e.on)}`))]} />
          {d.access.collection === 'edit' && i.status !== 'voided' ? <div className="flex flex-wrap gap-2">{i.open_cents > 0 ? button('paid', 'Record a payment', i) : null}{i.net_cents > 0 ? button('refunded', 'Record a refund', i) : button('voided', 'Void', i)}</div> : null}</Row>)}</Rows> : <None>No invoice recorded.</None>}
      </Section>

      <Section id="renewal" title="Renewal" why={d.parts.decisions} onRetry={load} actions={d.access.renewal === 'edit' ? (hasSigned ? button('renewal', 'Record a decision') : <span className={`text-[12px] ${MUTED}`}>Recorded once a proposal is signed.</span>) : null}>
        <p className="m-0 mb-2 text-[13px] text-axal-ink dark:text-gray-100" data-testid="opp-recurring">Recurring revenue: {recurring ? `${money(recurring.monthly_cents, recurring.currency)} a month` : '0. It starts only with a recorded renewal.'}</p>
        {d.decisions?.length ? <Rows>{d.decisions.map((r) => <Row key={r.step}><Main title={`${day(r.decided_on)} · ${DECISION_WORDS[r.decision]}`} lines={[r.decision === 'renew' ? `${money(r.amount_cents, r.currency)} for ${r.term_months} months from ${day(r.starts_on)}` : null, r.next_decision_on ? `Decide again by ${day(r.next_decision_on)}` : null, r.reason ? `Reason: ${r.reason}` : null, r.note]} /></Row>)}</Rows> : <None>No decision recorded.</None>}
        {d.closed_on && d.access.review ? <button type="button" className={`${BTN} mt-2`} onClick={() => press(() => oppApi.openReview(project, uid, {}), (r) => (r.repeated ? 'This review is already open.' : 'Product review opened with the reason and the buyer criterion only.'))} data-testid="opp-review-lost">{reviewed.has('lost') ? 'Product review opened' : 'Open a product review'}</button> : null}
      </Section>

      {d.grants ? <Section id="functions" title="Who can do what" why="read">
        <None>Each function sees and changes its own part. The Worker checks it every time.</None>
        <Rows>{d.grants.map((g) => <Row key={g.id}><Main title={g.name || 'Name not recorded'} /><div className="flex flex-wrap gap-x-4" role="group" aria-label={`Functions of ${g.name || 'this person'}`}>{DUTIES.map(([k, l]) => <label key={k} className="inline-flex min-h-11 items-center gap-2 text-[13px] text-axal-ink dark:text-gray-100"><input type="checkbox" className="h-5 w-5" checked={g.duties.includes(k)} data-testid={`opp-duty-${g.id}-${k}`}
          onChange={(e) => { const on = e.target.checked; press(() => oppApi.setFunction(project, uid, { user_id: g.id, duty: k, on }), `${l} ${on ? 'granted to' : 'revoked from'} ${g.name || 'this person'}.`); }} />{l}</label>)}</div></Row>)}</Rows>
      </Section> : null}
      {form ? <CustomerOpportunityForm key={form.name} form={form.name} d={d} item={form.item} team={d.team?.length ? d.team : team} onReload={load} onClose={() => setForm(null)}
        onSave={async (body) => { await SAVES[form.name].call(body, form.item); setSaid({ ok: true, line: SAVES[form.name].words }); onChanged?.(); await load(); }} /> : null}
    </div>
  );
}
