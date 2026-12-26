/**
 * D10654 part 3 (#10654, QV-04 and QV-13): what the buyer would see of one version. It draws the Worker's preview read
 * alone, which carries no cost, margin or verdict, and is never handed the firm's own view. Nothing here is sent.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Unreadable } from '../../../ui/Honesty';
import { Pill, offerGhostButtonClass } from '../kit';
import { zoneReadError } from './useGuardedWrite';
import { day, hours, moneyCents, refusalText, sourceLine } from './qualifyModel';
import { Lines, MUTED, Notice, QCard } from './qualifyParts';

export default function BuyerPreview({ api, uid, version, onBack }) {
  const [state, setState] = useState({ data: null, error: null, none: null });
  const load = useCallback(() => {
    setState({ data: null, error: null, none: null });
    api.preview(uid, version).then((data) => setState({ data, error: null, none: null }), (e) => setState({ data: null,
      none: e?.data?.error === 'nothing_to_offer' ? refusalText(e) : null, error: zoneReadError(e) }));
  }, [api, uid, version]);
  useEffect(() => { load(); }, [load]);
  const p = state.data;
  const back = <button type="button" className={offerGhostButtonClass} onClick={onBack}>Back to comparison</button>;
  if (state.none) return <div className="space-y-4"><Notice tone="strong" role="status">⊘ {state.none}</Notice>{back}</div>;
  if (state.error) return <div className="space-y-4"><Unreadable what="The buyer preview" claim={state.error} onRetry={load} size="block" />{back}</div>;
  if (!p) return <p role="status" className={MUTED}>Loading the buyer preview.</p>;
  const { time: t, cash, assumptions: a, currency: cur } = p;
  const m = (c) => moneyCents(c, cur);
  return (
    <div className="space-y-4" data-testid="qualify-preview">
      <Notice><b>Left out of this preview:</b> your cost lines, your margin and the verdict. The buyer sees time, cash and the proposed price only. Nothing here is sent.</Notice>
      <QCard title={`${p.service_name} for ${p.buyer_name}`} aside={<span className={MUTED}>Version {p.version} · {day(p.saved_at)} · {cur}</span>}>
        {p.scope_label && <p className="text-[13px]"><b>Scope on offer:</b> {p.scope_label}</p>}
        <div className="grid gap-5 md:grid-cols-2">
          <div><h4 className="text-[13px] font-bold">Your team’s time · hours</h4><Lines rows={[
            ['Today, per case', hours(t.baseline_hours)], ['Review you keep, per case', hours(t.retained_hours)], ['Setup, once', hours(t.setup_hours)],
            ['Released per case', hours(t.released_per_case), `${hours(t.released_total)} over ${t.cases} cases`, true]]} /></div>
          <div><h4 className="text-[13px] font-bold">Your cash · {cur}</h4><Lines rows={[
            ['Outside spend avoided, per case', m(cash.avoided_per_case_cents)], ['One-time cost', m(cash.one_time_cents)], [`Spread over ${t.cases} cases`, m(cash.one_time_per_case_cents)],
            ['Saved per case', m(cash.saved_per_case_cents), 'Separate from time', true]]} /></div>
        </div>
        <Notice tone={p.price?.approved ? 'ok' : 'neutral'}>
          <b className="mr-2">Proposed price</b>
          {p.price ? <><span className="text-[17px] font-extrabold tabular-nums">{m(p.price.per_case_cents)}</span> per case · {t.cases} cases · {m(p.price.total_cents)} in all <Pill tone={p.price.approved ? 'ok' : 'warn'}>{p.price.approved ? 'Approved' : 'Awaiting approval'}</Pill></> : 'Not set yet'}
        </Notice>
      </QCard>
      <QCard title="Assumptions behind these figures">
        <Lines rows={[['Your time is valued at', `${m(a.hourly_value.cents)} an hour`, sourceLine(a.hourly_value)], ['A case takes today', hours(a.baseline_hours.hours), sourceLine(a.baseline_hours)],
          ['Comparable cases you expect', [a.case_count.cases, a.case_count.window].filter(Boolean).join(' in '), sourceLine(a.case_count)],
          ['Outside spend per case today', m(a.external_cash_now.cents), sourceLine(a.external_cash_now)], ['Outside spend per case with the service', m(a.external_cash_assisted.cents), sourceLine(a.external_cash_assisted)],
          ['One-time cost', m(a.one_time_cash.cents), sourceLine(a.one_time_cash)], ...a.retained.map((r) => [`You keep: ${r.step}`, hours(r.hours), [r.who, sourceLine(r)].filter(Boolean).join(' · ')])]} />
        {p.second_purchase && <p className="text-[13px]"><b className="block">What would justify a second purchase</b>{p.second_purchase.criterion}</p>}
      </QCard>
      <div className="flex flex-wrap items-center gap-3">{back}<span className={MUTED}>Sending this for acceptance is not available in StudioOS yet.</span></div>
    </div>
  );
}
