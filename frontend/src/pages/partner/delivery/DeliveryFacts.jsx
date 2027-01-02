/**
 * D10640 part 11 (#10640, COR-08) — what an opportunity adds to each row of the Deliverables log: who delivers it, when it is
 * due, the opportunity it belongs to, and what the client disputed. The firm keeps this record; the client is not told.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { partnerOpportunitiesApi as api } from '../../../lib/api/partnerOpportunities.js';
import { firmCan } from '../../../lib/firmLimits.js';
import GrowOpportunityForm from '../../founder/GrowOpportunityForm.jsx';
import { BODY, MUTED, PLAIN } from '../../founder/GrowOpportunityParts.jsx';
import { answerForm, disputeForm, factView } from '../pipeline/partnerOpportunitiesModel.js';

/** The Worker answers for this many deliverables at once. */
const FACTS_PAGE = 300;

/** The facts of the rows on screen, by deliverable id. `stamp` changes when the log was read again. A failed read keeps what was there and says so. */
export function useDeliveryFacts(rows, stamp) {
  const [state, setState] = useState({ facts: {}, failed: false });
  const turn = useRef(0);
  const ids = rows.map((r) => r.id).join(',');
  const load = useCallback(async () => {
    const mine = ++turn.current;
    const all = ids ? ids.split(',') : [];
    try {
      const pages = [];
      for (let at = 0; at < all.length; at += FACTS_PAGE) pages.push(await api.deliveryFacts(all.slice(at, at + FACTS_PAGE)));
      if (!pages.every((p) => Array.isArray(p?.items))) throw new Error('The answer holds no list'); // Unavailable, not none.
      if (mine === turn.current) setState({ facts: Object.fromEntries(pages.flatMap((p) => p.items).map((f) => [f.deliverable_id, f])), limited: pages[0]?.limited ?? null, failed: false });
    } catch { if (mine === turn.current) setState((s) => ({ ...s, failed: true })); }
  }, [ids]);
  useEffect(() => { load(); return () => { turn.current += 1; }; }, [load, stamp]);
  const put = useCallback((f) => { turn.current += 1; setState((s) => ({ ...s, facts: { ...s.facts, [f.deliverable_id]: f } })); }, []);
  return { ...state, load, put };
}

export function FactsUnavailable({ onRetry }) {
  return <div role="alert" data-testid="delivery-facts-unavailable" className={`flex flex-wrap items-center gap-3 ${BODY}`}><span>Due dates, who delivers and client disputes could not be read. This does not mean there are none.</span><button type="button" className={PLAIN} onClick={onRetry}>Try again</button></div>;
}

export function DeliveryFact({ fact, title, onSaved, limited = null }) {
  const [form, setForm] = useState(null);
  const [said, setSaid] = useState('');
  const status = useRef(null);
  useEffect(() => { if (said) status.current?.focus?.(); }, [said]);
  if (!fact) return null;
  const v = factView(fact);
  const start = () => { setSaid(''); setForm(v.step === 'answer' ? { shape: answerForm(), save: (b) => api.answerDispute(fact.deliverable_id, v.dispute.uid, b) } : { shape: disputeForm(), save: (b) => api.recordDispute(fact.deliverable_id, b) }); };
  return <div className="mt-2 grid gap-2" data-testid={`delivery-fact-${fact.deliverable_id}`}>
    <p className={`m-0 flex flex-wrap items-center gap-x-3 ${MUTED}`}>{v.line && <span>{v.line}</span>}<Link to={`/pipeline/leads?opportunity=${fact.need_id}`} aria-label={`Open opportunity: ${title}`} className="inline-flex min-h-[24px] items-center font-semibold text-violet-800 underline underline-offset-2 max-lg:min-h-[44px] dark:text-violet-300">Open opportunity</Link></p>
    {v.dispute && <p className={BODY} data-testid="delivery-dispute"><b>The client disputed this on {v.dispute.on}:</b> {v.dispute.reason}</p>}
    <p ref={status} role="status" tabIndex={-1} className={said ? `${BODY} font-bold outline-none` : 'sr-only'}>{said}</p>
    {form ? <GrowOpportunityForm form={form.shape} testId="dispute-form" onCancel={() => { setForm(null); setSaid('Nothing was changed.'); }} onReload={async () => { setForm(null); await onSaved(null); }}
      onSave={async (values) => { const f = await form.save(form.shape.body(values)); setForm(null); setSaid(form.shape.done); onSaved(f); }} />
      : v.step && firmCan(limited, 'recovery') && <div><button type="button" className={PLAIN} aria-label={`${v.step === 'answer' ? 'Record how you put it right' : 'Client disputed'}: ${title}`} onClick={start}>{v.step === 'answer' ? 'Record how you put it right' : 'Client disputed'}</button></div>}
    {v.past.length > 0 && <details><summary className={`min-h-[24px] cursor-pointer font-bold ${MUTED}`}>Answered disputes · {v.past.length}</summary><ol className="m-0 mt-1 grid list-none gap-1 p-0">{v.past.map((x) => <li key={x.uid} className={MUTED}><b>{x.on}</b> · {x.reason} <b>{x.answered}</b> · {x.answer}{x.by && `, ${x.by}`}</li>)}</ol></details>}
  </div>;
}
