/**
 * D10654 part 3 (#10654, QV-01 and QV-10): "Qualify before you quote" on Offers · Product testing: the firm's
 * comparisons, each with its buyer ceiling, full cost and verdict. A table on a desktop, cards on a phone.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Unreadable } from '../../../ui/Honesty';
import { usePhoneWidth } from '../../../ui/phone/usePhoneWidth';
import { OfferHeading, SlideOver, isNoPartnerProfile, offerButtonClass, offerGhostButtonClass } from '../kit';
import ComparisonForm from './ComparisonForm';
import { zoneReadError } from './useGuardedWrite';
import { day, moneyCents, stateText } from './qualifyModel';
import { EYEBROW, MUTED, TD, TH, VerdictChip } from './qualifyParts';

const NONE = <><span aria-hidden="true">—</span><span className="sr-only">Not worked out</span></>;
export const comparisonHref = (uid, step) => `/offers/testing?comparison=${encodeURIComponent(uid)}${step ? `&step=${step}` : ''}`;

export default function QualifySection({ api, onOpen }) {
  const [state, setState] = useState({ loading: true, error: null, data: null });
  const [adding, setAdding] = useState(false);
  const phone = usePhoneWidth();
  const load = useCallback(() => {
    setState((s) => ({ ...s, loading: true, error: null }));
    api.list().then((data) => setState({ loading: false, error: null, data }), (e) => setState({ loading: false, error: zoneReadError(e), noFirm: isNoPartnerProfile(e?.message), data: null }));
  }, [api]);
  useEffect(() => { load(); }, [load]);

  // An account with no firm: the programmes below already say so.
  if (state.noFirm) return null;
  const list = state.data?.comparisons || [];
  const add = <button type="button" className={offerButtonClass} aria-haspopup="dialog" onClick={() => setAdding(true)}>+ New comparison</button>;
  const action = (c) => (c.verdict === 'no_recommendation' ? 'Fix inputs' : c.awaiting_you ? 'Answer request' : 'Open');
  const open = (c) => <Link to={comparisonHref(c.uid, c.awaiting_you ? 'decide' : null)} className={`${offerGhostButtonClass} whitespace-nowrap`} aria-label={`${action(c)}: ${c.service_name} for ${c.buyer_name}`}>{action(c)}</Link>;
  const status = (c) => (c.state === 'open' ? null : <span className={`block ${MUTED}`}>{c.awaiting_you ? 'Waiting for your approval' : stateText(c.state)}</span>);

  return (
    <section className="mb-8" aria-busy={state.loading || undefined} data-testid="qualify-section">
      <OfferHeading title="Qualify before you quote" action={state.data ? add : null}
        blurb="Set what the buyer could recover against what the service costs you in full. Each comparison is versioned and dated." />
      {state.loading && !state.data && <p role="status" className={MUTED}>Loading comparisons.</p>}
      {state.error && <Unreadable what="Your comparisons" claim={`This is not the same as having none. ${state.error}`} onRetry={load} size="block" />}
      {state.data && list.length === 0 && <p className="text-[14px]" data-testid="qualify-empty">No comparisons yet. Compare the buyer’s current way with your service before you quote.</p>}
      {list.length > 0 && !phone && (
        <div className="overflow-hidden rounded-xl border border-axal-hairline bg-white dark:border-gray-800 dark:bg-gray-900">
          <table className="w-full border-collapse text-[13px] text-axal-ink dark:text-gray-100">
            <thead><tr>
              {['Service and buyer', 'Version', 'Cases (N)', 'Buyer ceiling / case', 'Full cost / case', 'Verdict', 'Dated'].map((t, n) => <th key={t} scope="col" className={`${TH} ${n > 1 && n < 5 ? '!text-right' : ''}`}>{t}</th>)}
              <th scope="col" className={TH}><span className="sr-only">Open</span></th>
            </tr></thead>
            <tbody>
              {list.map((c) => (
                <tr key={c.uid} data-testid="qualify-row">
                  <th scope="row" className={`${TD} text-left font-normal`}><b className="block">{c.service_name}</b><span className={MUTED}>{c.buyer_name} · {c.currency}</span></th>
                  <td className={TD}>v{c.version}</td>
                  <td className={`${TD} text-right tabular-nums`}>{c.cases ?? 'Not recorded'}</td>
                  <td className={`${TD} text-right tabular-nums`}>{moneyCents(c.ceiling_cents, c.currency) ?? NONE}</td>
                  <td className={`${TD} text-right tabular-nums`}>{moneyCents(c.full_cost_cents, c.currency) ?? NONE}</td>
                  <td className={TD}><VerdictChip result={c} currency={c.currency} />{status(c)}</td>
                  <td className={TD}>{day(c.saved_at)}</td>
                  <td className={`${TD} text-right`}>{open(c)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {list.length > 0 && phone && (
        <ul className="space-y-3">
          {list.map((c) => (
            <li key={c.uid} data-testid="qualify-row" className="space-y-2 rounded-xl border border-axal-hairline bg-white p-4 text-axal-ink dark:border-gray-800 dark:bg-gray-900 dark:text-gray-100">
              <div><b className="text-[15px]">{c.service_name}</b><span className={`block ${MUTED}`}>{c.buyer_name} · {c.currency}</span></div>
              <p className={MUTED}>v{c.version} · N = {c.cases ?? 'not recorded'} · {day(c.saved_at)}</p>
              <VerdictChip result={c} currency={c.currency} />{status(c)}
              <dl className="grid grid-cols-2 gap-2 tabular-nums">
                <div><dt className={EYEBROW}>Buyer ceiling / case</dt><dd className="text-[15px] font-semibold">{moneyCents(c.ceiling_cents, c.currency) ?? NONE}</dd></div>
                <div><dt className={EYEBROW}>Full cost / case</dt><dd className="text-[15px] font-semibold">{moneyCents(c.full_cost_cents, c.currency) ?? NONE}</dd></div>
              </dl>
              {open(c)}
            </li>
          ))}
        </ul>
      )}
      {state.data?.truncated && <p className={`mt-2 ${MUTED}`}>The {list.length} most recent are shown. There are more.</p>}
      {list.length > 0 && <p className={`mt-3 ${MUTED}`}>Full cost and the verdict are your firm’s only. A buyer sees the buyer preview, which carries no cost, margin or verdict.</p>}
      <SlideOver open={adding} onClose={() => setAdding(false)} title="New comparison" subtitle="Per comparable case. Every input keeps its source and date." width={720}>
        {adding && <ComparisonForm api={api} onCancel={() => setAdding(false)} onSaved={(v) => { setAdding(false); onOpen(v.uid); }} />}
      </SlideOver>
    </section>
  );
}
