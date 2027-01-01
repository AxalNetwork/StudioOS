/**
 * D10654 part 3 (#10654, QV-02, QV-03, QV-06 and their phone boards): one version of one service comparison: the buyer's
 * current way beside the service, what the ceiling is at other case counts, the firm's cost and the verdict. With an
 * input at fault there is no figure at all; each fault is named instead.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { DataState, Unreadable } from '../../../ui/Honesty';
import { usePhoneWidth } from '../../../ui/phone/usePhoneWidth';
import { SlideOver, offerButtonClass, offerGhostButtonClass, offerInputClass } from '../kit';
import BuyerPreview from './BuyerPreview';
import ComparisonDecision, { priceRoom } from './ComparisonDecision';
import ComparisonForm from './ComparisonForm';
import { zoneReadError } from './useGuardedWrite';
import { COST_LINES, day, faultText, formulaText, hours, moneyCents, roomText, sourceLine, stateText, verdictOf } from './qualifyModel';
import { EYEBROW, Figure, Lines, MUTED, Notice, QCard, TD, TH, VerdictChip } from './qualifyParts';

const Missing = () => <DataState state="not_recorded" />;
const Dash = () => <><span aria-hidden="true">—</span><span className="sr-only">Not worked out</span></>;

/** One row per input: today, with the service, and where the figure came from. */
function inputRows(scope, inputs, figures, currency) {
  const n = inputs.case_count.cases;
  const cash = (m) => (m.cents == null ? <Missing /> : <>{moneyCents(m.cents, m.currency)}{m.currency !== currency && <b> {m.currency}</b>}</>);
  const kept = scope.retained.length === 0 || scope.retained.some((r) => r.hours == null) ? <Missing /> : null;
  const over = (total, each) => <>{total}{each != null && <span className="block">÷ {n} = {each}</span>}</>;
  return [
    ['Labour per case', scope.baseline_hours.hours == null ? <Missing /> : hours(scope.baseline_hours.hours), kept || (figures ? `${hours(figures.retained_hours_per_case)} kept for review` : 'Kept for review, below'), sourceLine(scope.baseline_hours)],
    ['Setup', null, scope.setup_hours.hours == null ? <Missing /> : over(hours(scope.setup_hours.hours), figures && hours(figures.setup_hours_per_case)), sourceLine(scope.setup_hours)],
    ['External cash per case', cash(scope.external_cash_now), cash(scope.external_cash_assisted), [sourceLine(scope.external_cash_now), sourceLine(scope.external_cash_assisted)].filter((x, i, all) => x && all.indexOf(x) === i).join('; ') || null],
    ['One-time cash cost', null, scope.one_time_cash.cents == null ? <Missing /> : over(cash(scope.one_time_cash), figures && moneyCents(figures.one_time_cash_per_case_cents, currency)), sourceLine(scope.one_time_cash)],
    ['Hourly value of buyer time', cash(inputs.hourly_value), cash(inputs.hourly_value), sourceLine(inputs.hourly_value)],
  ];
}

function InputsCard({ title, scope, inputs, figures, currency, phone, onRetained }) {
  const rows = inputRows(scope, inputs, figures, currency);
  return (
    <QCard title={title}>
      <p className={MUTED}>Per comparable case. Every input is stored with its source and date.</p>
      {phone ? (
        <div>
          {rows.map(([label, now, then, src]) => (
            <div key={label} className="border-t border-axal-hairline py-2.5 text-[13px] dark:border-gray-800">
              <b>{label}</b>
              <dl className="mt-1 grid grid-cols-2 gap-2 tabular-nums">
                <div><dt className={EYEBROW}>Today</dt><dd>{now ?? <Dash />}</dd></div>
                <div><dt className={EYEBROW}>With your service</dt><dd>{then}</dd></div>
              </dl>
              <span className={MUTED}>{src || 'Source not recorded'}</span>
            </div>
          ))}
        </div>
      ) : (
        <table className="w-full border-collapse text-[13px]">
          <thead><tr>{['Input', 'Current alternative', 'Assisted case', 'Source · date'].map((t) => <th key={t} scope="col" className={TH}>{t}</th>)}</tr></thead>
          <tbody>{rows.map(([label, now, then, src]) => (
            <tr key={label}><th scope="row" className={`${TD} text-left font-semibold`}>{label}</th><td className={`${TD} tabular-nums`}>{now ?? <Dash />}</td><td className={`${TD} tabular-nums`}>{then}</td><td className={`${TD} ${MUTED}`}>{src || 'Not recorded'}</td></tr>
          ))}</tbody>
        </table>
      )}
      <h4 className="text-[13px] font-bold">Review the buyer keeps</h4>
      {scope.retained.length ? <Lines rows={scope.retained.map((r) => [r.step, hours(r.hours) ?? <Missing />, [r.who, sourceLine(r)].filter(Boolean).join(' · ')])} /> : <Missing />}
      {onRetained && <button type="button" className={offerGhostButtonClass} aria-haspopup="dialog" onClick={onRetained}>Change the retained review</button>}
    </QCard>
  );
}

/** What the ceiling would be at another case count. The Worker works it out; the last answer wins. */
function CasesCard({ api, view, phone }) {
  const saved = view.inputs.case_count.cases;
  const [typed, setTyped] = useState(String(saved));
  const [rows, setRows] = useState(view.at_case_counts);
  const [failed, setFailed] = useState(false);
  const [again, setAgain] = useState(0);
  const cases = /^[1-9]\d{0,5}$/.test(typed.trim()) ? Number(typed) : null;
  const row = rows.find((r) => r.cases === cases);
  useEffect(() => {
    setFailed(false);
    if (cases === null || row) return undefined;
    let live = true;
    const timer = setTimeout(() => {
      api.get(view.uid, { version: view.version, cases }).then((v) => { if (live) setRows(v.at_case_counts); }, () => { if (live) setFailed(true); });
    }, 250);
    return () => { live = false; clearTimeout(timer); };
  }, [api, cases, row, view.uid, view.version, again]);
  const step = (by) => setTyped(String(Math.max(1, (cases ?? saved) + by)));
  const cur = view.currency;
  const word = (r) => verdictOf(r, cur);
  const round = `${offerGhostButtonClass} min-h-[44px] min-w-[44px]`;
  return (
    <QCard title="Comparable case count" data-testid="qualify-cases">
      <p className={MUTED}>Cases like this the buyer expects{view.inputs.case_count.window ? ` in ${view.inputs.case_count.window}` : ''}. Setup and one-time cash are spread over them. Trying another count here saves nothing.</p>
      <div className="flex items-end gap-2">
        <button type="button" className={round} aria-label="Fewer cases" aria-disabled={cases === 1 || undefined} onClick={() => step(-1)}>−</button>
        <label className="text-[13px] font-semibold"><span className="block">Cases (N)</span>
          <input className={`${offerInputClass} !w-24 text-center tabular-nums`} inputMode="numeric" value={typed} aria-invalid={cases === null || undefined} aria-describedby="qualify-cases-note"
            onChange={(e) => setTyped(e.target.value)} onKeyDown={(e) => { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); step(e.key === 'ArrowUp' ? 1 : -1); } }} />
        </label>
        <button type="button" className={round} aria-label="More cases" onClick={() => step(1)}>+</button>
      </div>
      <p id="qualify-cases-note" role="status" className="text-[13px]">
        {cases === null ? 'Enter a whole number of 1 or more.'
          : row && row.ceiling_cents == null ? <>At {cases} cases: <b>no recommendation</b>. Finish the smaller scope’s inputs.</>
          : row ? <>At {cases} cases: <b>buyer ceiling {moneyCents(row.ceiling_cents, cur)}</b> per case, {hours(row.hours_released_per_case)} released. {word(row).word}{word(row).detail ? `, ${word(row).detail}` : ''}.</>
            : failed ? null : 'Working it out.'}
      </p>
      {failed && <Unreadable what={`The figure at ${cases} cases`} claim="The saved comparison is unchanged." onRetry={() => setAgain((n) => n + 1)} />}
      {phone ? <Lines rows={rows.map((r) => [`N = ${r.cases}${r.cases === saved ? ' · saved' : ''}`, moneyCents(r.ceiling_cents, cur) ?? <Dash />, r.ceiling_cents == null ? word(r).word : `${hours(r.hours_released_per_case)} released · ${word(r).word}${r.scope_label ? ` · ${r.scope_label}` : ''}`, r.cases === saved])} /> : (
        <table className="w-full border-collapse text-[13px] tabular-nums">
          <thead><tr>{['N', 'Hours released / case', 'Buyer ceiling / case', 'Verdict'].map((t) => <th key={t} scope="col" className={TH}>{t}</th>)}</tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.cases} className={r.cases === cases ? 'bg-gray-50 font-semibold dark:bg-gray-800/60' : ''}>
              <th scope="row" className={`${TD} text-left`}>{r.cases}{r.cases === saved ? ' · saved' : ''}</th><td className={TD}>{hours(r.hours_released_per_case) ?? <Dash />}</td><td className={TD}>{moneyCents(r.ceiling_cents, cur) ?? <Dash />}</td>
              <td className={TD}><span aria-hidden="true">{word(r).mark} </span>{word(r).word}{word(r).detail ? ` · ${word(r).detail}` : ''}</td>
            </tr>
          ))}</tbody>
        </table>
      )}
    </QCard>
  );
}

function CostCard({ title, costs, total, currency }) {
  return (
    <QCard title={title} data-testid="qualify-costs">
      <p className={MUTED}>Private to your firm. None of it appears in the buyer preview.</p>
      <Lines rows={[...COST_LINES.map(([k, label]) => [label, costs[k].cents == null ? <Missing /> : <>{moneyCents(costs[k].cents, costs[k].currency)}{costs[k].currency !== currency && ` ${costs[k].currency}`}</>, sourceLine(costs[k])]),
        ['Full cost', total == null ? <Dash /> : moneyCents(total, currency), null, true]]} />
    </QCard>
  );
}

function CeilingCard({ title, view, scope, figures }) {
  const cur = view.currency, n = view.inputs.case_count.cases;
  return (
    <QCard title={title} data-testid="qualify-ceiling">
      <p className="break-words text-[13px] tabular-nums">{formulaText(view.inputs, scope, figures, cur)} = <b>{moneyCents(figures.ceiling_cents, cur)} per case</b></p>
      <div className="grid gap-3 sm:grid-cols-3">
        <Figure label="Hours released · time" value={hours(figures.hours_released_per_case)} note={`per case · ${hours(figures.hours_released_total)} over ${n} cases`} />
        <Figure label="Cash savings · money" value={moneyCents(figures.cash_saved_per_case_cents, cur)} note={`per case · ${moneyCents(figures.cash_avoided_per_case_cents, cur)} avoided less ${moneyCents(figures.one_time_cash_per_case_cents, cur)} one-time`} />
        <Figure strong label="Buyer ceiling" value={moneyCents(figures.ceiling_cents, cur)} note={`per case · ${moneyCents(figures.time_value_per_case_cents, cur)} of time and ${moneyCents(figures.cash_saved_per_case_cents, cur)} of cash`} />
      </div>
      <p className={MUTED}>Rounded down to the smallest unit, so a price at the ceiling never leaves the buyer worse off.</p>
    </QCard>
  );
}

const WHY = {
  overlap: 'Any price in that range leaves the buyer no worse off and covers your full cost.',
  narrow_scope: 'The full scope costs more than the buyer could recover. The smaller scope below does not.',
  no_viable_overlap: 'Your full cost is at or above what the buyer could recover. Revise the scope, or decline.',
};

export default function ComparisonView({ api, uid, version, step, go }) {
  const [state, setState] = useState({ view: null, error: null, gone: false });
  const [form, setForm] = useState(null);
  const [saved, setSaved] = useState('');
  const phone = usePhoneWidth();
  const asked = useRef(0);
  const pageHeading = useRef(null), decisionHeading = useRef(null), read = useRef(false);
  const load = useCallback(() => {
    const mine = ++asked.current;
    setState((s) => ({ ...s, error: null, gone: false }));
    api.get(uid, { version }).then((view) => { if (mine === asked.current) setState({ view, error: null, gone: false }); },
      (e) => { if (mine === asked.current) setState({ view: null, gone: e?.status === 404, error: zoneReadError(e) }); });
  }, [api, uid, version]);
  useEffect(() => { load(); }, [load]);
  // A press can remove the control that was pressed. Focus then goes to the heading of what took its place, never to the
  // top of the document. The first read moves nothing.
  useEffect(() => {
    if (!state.view) return;
    const at = document.activeElement;
    if (read.current && (!at || at === document.body || at.isConnected === false)) (decisionHeading.current || pageHeading.current)?.focus?.();
    read.current = true;
  }, [state.view, step, form]);

  const crumb = <Link to="/offers/testing" className="inline-flex min-h-[44px] items-center text-[13px] font-semibold text-amber-800 underline dark:text-amber-300">‹ All comparisons</Link>;
  if (state.gone) return <div>{crumb}<p role="alert" className="text-[14px]">This comparison is not in your firm’s records, or that version does not exist.</p></div>;
  if (state.error) return <div>{crumb}<Unreadable what="This comparison" claim={`Nothing from it is shown as current. ${state.error}`} onRetry={load} size="block" /></div>;
  const v = state.view;
  if (!v) return <div aria-busy="true">{crumb}<p role="status" className={MUTED}>Loading the comparison.</p></div>;

  const { evaluation: e, currency: cur, inputs, costs } = v;
  const latest = v.version === v.latest_version, locked = v.state === 'requested', blocked = e.verdict === 'no_recommendation';
  const narrow = e.narrow, n = inputs.case_count.cases, room = priceRoom(v);
  const show = (view) => { setState({ view, error: null, gone: false }); setForm(null); };
  const onSaved = (view) => { show(view); setSaved(`Saved as v${view.version}. Nothing decided on v${view.version - 1} carries over.`); go({ version: null, step: null }); };
  const revise = () => setForm({ only: null, title: blocked ? 'Fix inputs' : 'Revise scope' });
  const open = (only, title) => (latest && !locked ? () => setForm({ only, title }) : null);

  return (
    <div className="space-y-4" data-testid="qualify-comparison">
      <div>
        {crumb}
        <h2 ref={pageHeading} tabIndex={-1} className="text-[20px] font-extrabold outline-none text-axal-ink dark:text-gray-100">{v.service_name} for {v.buyer_name}</h2>
        <p className={MUTED}>Comparison v{v.version} · saved {day(v.saved_at)}{v.saved_by ? ` by ${v.saved_by}` : ''} · {cur} · {stateText(v.state)}</p>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        {v.versions.length > 1 && (
          <label className="text-[13px] font-semibold text-axal-ink dark:text-gray-100">Version
            <select className={offerInputClass} value={v.version} onChange={(ev) => { setSaved(''); go({ version: Number(ev.target.value) === v.latest_version ? null : ev.target.value }); }}>
              {v.versions.map((x) => <option key={x.version} value={x.version}>v{x.version} · {day(x.saved_at)}{x.state === 'open' ? '' : ` · ${stateText(x.state)}`}</option>)}
            </select>
          </label>
        )}
        <nav aria-label="Comparison" className="flex flex-wrap gap-2">
          {[[null, 'Comparison'], ['decide', 'Decide'], ['preview', 'Buyer preview']].map(([key, label]) => (
            <button key={label} type="button" aria-current={(step || null) === key ? 'page' : undefined} onClick={() => { setSaved(''); go({ step: key }); }}
              className={`${offerGhostButtonClass} ${(step || null) === key ? '!border-2 !border-amber-700 dark:!border-amber-500' : ''}`}>{label}</button>
          ))}
        </nav>
      </div>
      <p role="status" className={saved ? 'text-[13px] font-semibold' : 'sr-only'}>{saved}</p>
      {!latest && <Notice>You are reading v{v.version}. The current version is v{v.latest_version}.</Notice>}

      {step === 'preview' && <BuyerPreview api={api} uid={uid} version={v.version} onBack={() => go({ step: null })} />}
      {step === 'decide' && <ComparisonDecision key={`${v.version}-${v.state}`} headingRef={decisionHeading} api={api} view={v} onChanged={show} onRevise={revise} onReload={() => { setState({ view: null, error: null, gone: false }); if (version) go({ version: null }); else load(); }} />}
      {step !== 'preview' && step !== 'decide' && (
        <>
          {blocked && (
            <Notice tone="strong" data-testid="qualify-blocked">
              <h3 className="text-[16px] font-extrabold"><span aria-hidden="true">⊘ </span>No price recommendation</h3>
              <p className="mt-1">{e.faults.length === 1 ? 'One input stops' : `${e.faults.length} inputs stop`} the calculation. Until {e.faults.length === 1 ? 'it is' : 'they are'} fixed there is no buyer ceiling, no verdict, no buyer preview and no approval request.</p>
              <ul className="mt-3 space-y-2">{e.faults.map((f, i) => { const t = faultText(f, cur); return <li key={i}><b>{t.name}: {t.state}.</b> {t.fix}</li>; })}</ul>
              {latest && !locked && <button type="button" className={`${offerButtonClass} mt-3`} aria-haspopup="dialog" onClick={revise}>Fix inputs</button>}
            </Notice>
          )}
          <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
            <div className="min-w-0 space-y-4">
              <InputsCard title="Current alternative and assisted case" scope={inputs.full} inputs={inputs} figures={e.figures} currency={cur} phone={phone} onRetained={open('retained', 'Retained review effort')} />
              {!blocked && <CasesCard key={`${v.uid}-${v.version}`} api={api} view={v} phone={phone} />}
              {e.figures && <CeilingCard title={`Buyer ceiling at N = ${n}`} view={v} scope={inputs.full} figures={e.figures} />}
              {inputs.narrow && <InputsCard title={`Smaller scope: ${inputs.narrow.label}`} scope={inputs.narrow} inputs={inputs} figures={narrow?.figures} currency={cur} phone={phone} />}
              {narrow && <CeilingCard title={`Buyer ceiling, smaller scope, at N = ${n}`} view={v} scope={inputs.narrow} figures={narrow.figures} />}
            </div>
            <div className="min-w-0 space-y-4">
              {!blocked && (
                <QCard title={`Verdict at N = ${n}`} data-testid="qualify-verdict-card">
                  <VerdictChip result={{ ...e, room, scope_label: narrow?.label }} currency={cur} />
                  {room && <p className="text-[14px]"><b>Room to price: {roomText(room, cur)} per case.</b></p>}
                  <p className="text-[13px]">{WHY[e.verdict]}</p>
                  <button type="button" className={offerButtonClass} onClick={() => go({ step: 'decide' })}>Decide on this version</button>
                </QCard>
              )}
              <CostCard title="Your full cost per case" costs={costs.full} total={e.full_cost_cents} currency={cur} />
              {inputs.narrow && costs.narrow && <CostCard title="Your full cost, smaller scope" costs={costs.narrow} total={narrow?.full_cost_cents} currency={cur} />}
              <QCard title="What would justify a second purchase">
                {inputs.second_purchase ? <p className="text-[13px]">{inputs.second_purchase.criterion}{inputs.second_purchase.hours_per_case != null && inputs.second_purchase.cases != null && <span className={`block ${MUTED}`}>Target: {hours(inputs.second_purchase.hours_per_case)} per case, measured across {inputs.second_purchase.cases} cases.</span>}</p> : <Missing />}
                {open('second') && <button type="button" className={offerGhostButtonClass} aria-haspopup="dialog" onClick={open('second', 'What would justify a second purchase')}>Edit</button>}
              </QCard>
            </div>
          </div>
        </>
      )}
      <SlideOver open={!!form} onClose={() => setForm(null)} title={form?.title} subtitle={`${v.service_name} for ${v.buyer_name}`} width={720}>
        {form && <ComparisonForm view={v} only={form.only} api={api} onSaved={onSaved} onCancel={() => setForm(null)} />}
      </SlideOver>
    </div>
  );
}
