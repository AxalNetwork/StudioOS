/**
 * D10640 part 9 (#10640) — the rest of an opportunity's detail: invoices with their payments and refunds (COR-04), the
 * renewal decision (COR-05), the product review a dispute or a loss can open, and who does what (COR-20).
 */
import { Link } from 'react-router-dom';
import { growOpportunitiesApi as api } from '../../lib/api/growOpportunities.js';
import { StateChip } from '../../ui/Honesty.jsx';
import { BODY, Chip, Fact, FACTS, MUTED, PLAIN, Section } from './GrowOpportunityParts.jsx';
import { rowOf } from './growOpportunitiesModel.js';
import { collectionTotals, decisionView, functionsForm, functionWords, invoiceForm, invoiceView, lossReview, paymentForm, peopleOf, recurringOf, refundForm, renewalForm, reviewForm, supportCell, voidForm } from './growOpportunityMoneyModel.js';

const LIST = 'm-0 list-none divide-y divide-axal-hairline p-0 dark:divide-gray-800';
const ITEM = 'grid gap-1.5 py-3 first:pt-0 last:pb-0';
const NOT_RECORDED = { tone: 'unrecorded', glyph: '○', word: 'Not recorded' };

function Hidden({ why }) {
  return <p className="m-0 flex flex-wrap items-center gap-2"><StateChip kind="refused" label="Not shown to you" /><span className={MUTED}>{why}</span></p>;
}
function Tile({ label, value, note }) {
  return <div className="min-w-0 rounded-lg border border-axal-hairline px-3 py-2 dark:border-gray-700"><dt className={MUTED}>{label}</dt><dd className="m-0"><b className="block break-words text-[16px] tabular-nums text-axal-ink dark:text-gray-100">{value}</b>{note && <span className={`block leading-snug ${MUTED}`}>{note}</span>}</dd></div>;
}

export function CollectionSection({ d, projectId, uid, open, draw, may }) {
  const o = d.opportunity, sets = collectionTotals(o), today = new Date().toISOString().slice(0, 10);
  const recurring = recurringOf(o.renewal, o.scope.currency), edits = may('collection');
  return <Section id="opportunity-collection" title="Collection">
    {!sets ? <Hidden why={o.collection.reason} /> : <>
      {sets.map((s) => <dl key={s.currency} aria-label={`Totals in ${s.currency}`} className="m-0 grid grid-cols-2 gap-2 sm:grid-cols-4">{s.tiles.map((t) => <Tile key={t.label} {...t} />)}</dl>)}
      <p className={BODY}><b>Recurring revenue:</b> {recurring.value ? <><span className="tabular-nums">{recurring.value}</span> <span className={MUTED}>{recurring.note}</span></> : <span className={MUTED}>Not shown to you. {recurring.note}</span>}</p>
      {d.invoices == null ? <p className={`m-0 ${MUTED}`}>You see the totals. Each invoice is shown only to people who record collection.</p>
        : d.invoices.length === 0 ? <p className={`m-0 ${MUTED}`}>No invoice is recorded yet.</p>
          // Only people who record collection are sent the invoices, so each one can be acted on.
          : <ul className={LIST}>{d.invoices.map((raw) => {
            const i = invoiceView(raw, d.cash_events, today), at = `invoice-${i.uid}`, form = draw(at);
            return <li key={i.uid} className={ITEM} data-testid={at}>
              <div className="flex flex-wrap items-center gap-2"><b className={BODY}>{i.number}</b><b className={`${BODY} tabular-nums`}>{i.amount}</b><Chip {...i.state} /></div>
              <p className={BODY}>{i.what_for} <span className={MUTED}>{i.dates}</span></p>
              {i.note && <p className={`m-0 ${MUTED}`}>{i.note}</p>}
              {i.events.length > 0 && <ul className="m-0 grid list-none gap-1.5 p-0">{i.events.map((e) => <li key={e.uid} className={`flex flex-wrap items-center justify-between gap-2 ${BODY}`}><span>{e.words}</span>{!form && e.refund && <button type="button" className={PLAIN} aria-label={`Record a refund of this payment on ${i.number}`} onClick={() => open(at, refundForm(e.refund), (body) => api.addRefund(projectId, uid, e.uid, body))}>Record a refund</button>}</li>)}</ul>}
              {!form && i.can_pay && <div className="flex flex-wrap gap-2">
                <button type="button" className={PLAIN} aria-label={`Record a payment on ${i.number}`} onClick={() => open(at, paymentForm(raw, i), (body) => api.addPayment(projectId, uid, i.uid, body))}>Record a payment</button>
                {i.can_void && <button type="button" className={PLAIN} aria-label={`Void ${i.number}`} onClick={() => open(at, voidForm(raw), (body) => api.voidInvoice(projectId, uid, i.uid, body))}>Void</button>}
              </div>}
              {form}
            </li>;
          })}</ul>}
    </>}
    {draw('invoice') || (edits && <div><button type="button" className={PLAIN} data-testid="opportunity-add-invoice" onClick={() => open('invoice', invoiceForm(d), (body) => api.addInvoice(projectId, uid, body))}>Record an invoice</button></div>)}
  </Section>;
}

/** Offered once for each dispute or loss; after that it says where the review stands. */
export function ReviewLine({ source, at, projectId, uid, open, draw }) {
  if (source?.opened) return <p className={`m-0 ${MUTED}`}>Product review {source.opened} in <Link to={`/grow/product-improvement?project_id=${projectId}`} className="font-bold text-violet-800 underline underline-offset-2 dark:text-violet-300">Grow › Feedback</Link></p>;
  if (!source?.can) return null;
  return draw(at) || <div><button type="button" className={PLAIN} onClick={() => open(at, reviewForm(source), (body) => api.openReview(projectId, uid, body))}>Open a product review</button></div>;
}

export function RenewalSection(props) {
  const { d, projectId, uid, open, draw, may } = props, o = d.opportunity;
  if (!d.renewals) return <Section id="opportunity-renewal" title="Renewal decision"><Hidden why={o.renewal.reason} /></Section>;
  const cells = rowOf(o), lost = o.stage === 'lost';
  return <Section id="opportunity-renewal" title="Renewal decision">
    <p className={`m-0 ${MUTED}`}>Renewal is its own recorded decision. Delivery, payment or a signed proposal never renews a customer.</p>
    <dl className={FACTS}>
      <Fact label="Criterion met" cell={{ chip: NOT_RECORDED, note: o.buyer_criterion }} /><Fact label="Deliverables" cell={cells.deliverables} />
      <Fact label="Collection" cell={cells.collection} /><Fact label="Support problem" cell={supportCell(d)} />
    </dl>
    {d.renewals.length ? <ol className={LIST}>{d.renewals.map(decisionView).map((r) => <li key={r.uid} className={ITEM}>
      <div className="flex flex-wrap items-center gap-2"><Chip {...r.state} /><span className={`${MUTED} tabular-nums`}>{r.on}</span></div><p className={BODY}>{r.terms}</p>{r.note && <p className={`m-0 whitespace-pre-line ${MUTED}`}>{r.note}</p>}
    </li>)}</ol> : <p className={`m-0 ${MUTED}`}>No decision is recorded yet.</p>}
    <ReviewLine source={lossReview(d)} at="review-lost" {...props} />
    {draw('renewal') || (may('renewal') && (lost ? <p className={`m-0 ${MUTED}`}>This customer is lost. Change the stage to record another decision.</p>
      : <div><button type="button" className={PLAIN} data-testid="opportunity-add-renewal" onClick={() => open('renewal', renewalForm(o), (body, r) => api.recordRenewal(projectId, uid, { ...body, after_seq: r.renewals.at(-1)?.seq ?? 0 }))}>Record a decision</button></div>))}
  </Section>;
}

export function FunctionsSection({ d, projectId, uid, open, draw }) {
  const people = peopleOf(d);
  return <Section id="opportunity-functions" title="Who does what">
    <p className={`m-0 ${MUTED}`}>The founder and this opportunity’s owner do everything here. Give anyone else sales, delivery, support or finance, and they see and change only that.</p>
    {!people.length && <p className={`m-0 ${MUTED}`}>Nobody else is in this venture yet.</p>}
    <ul className={LIST}>{people.map((p) => { const at = `functions-${p.user_id}`, form = draw(at); return <li key={p.user_id} className={ITEM} data-testid={at}>
      <div className="flex flex-wrap items-center justify-between gap-2"><span className={BODY}><b>{p.name}</b> <span className={MUTED}>{p.held.length ? functionWords(p.held) : 'The venture’s own access'}{p.owner && ' · owns this opportunity'}{p.left && ' · left the venture'}</span></span>
        {!form && <button type="button" className={PLAIN} aria-label={`Change what ${p.name} does`} onClick={() => open(at, functionsForm(p), (body) => api.setFunctions(projectId, uid, body))}>Change</button>}</div>
      {form}
    </li>; })}</ul>
  </Section>;
}
