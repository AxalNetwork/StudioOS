import React, { useEffect, useState } from 'react';
import { NOT_RECORDED, STATEMENT_STATES, day, money, multiple, stamp, statementChanges, versionPair } from '../../../lib/fundCloseModel.js';
import { DataState } from '../../../ui/Honesty.jsx';
import { CloseTag } from './CloseTag.jsx';
import '../../fundClose.css';

/**
 * D10653 (FPC-05): one LP's statements of a fund period close, as the LP reads
 * them and as the GP previews them. The Worker sends that LP's lines only;
 * nothing here divides a total or names another LP.
 */
export default function CloseStatements({ versions, heading = 'Capital statements' }) {
  const [picked, setPicked] = useState(null);
  const keyOf = (v) => `${v.statement.fund.id}:${v.period_id}`;
  const current = versions.find((v) => keyOf(v) === picked) ?? versions[0];
  const pair = versionPair(versions, current.period_id);
  return <>
    <div className="fc-lp">
      <section className="fc-card" aria-labelledby="fc-list">
        <h2 id="fc-list">{heading}</h2>
        <ul className="fc-versions">
          {versions.map((v) => <li key={keyOf(v)}>
            <button type="button" aria-pressed={v === current} onClick={() => setPicked(keyOf(v))} data-testid={`close-statement-${v.period_id}`}>
              <b>{v.statement.period.label}</b><CloseTag tone={v.state}>{STATEMENT_STATES[v.state]}</CloseTag>
              <span className="fc-mu">{v.statement.fund.name} · {v.statement.currency} · {v.issued_at ? `issued ${stamp(v.issued_at)}` : `not issued${v.statement.nav_complete ? '' : ' · figures held'}`}{v.state === 'superseded' ? ' · still readable' : ''}</span>
            </button></li>)}
        </ul>
        <p className="fc-mu">Provisional: not issued, and may change. Current or Issued: the version in force. Superseded: replaced by a correction, still readable.</p>
      </section>
      <Statement version={current} />
    </div>
    {pair && <Versions pair={pair} />}
  </>;
}

function Line({ label, children, note }) {
  return <div className="fc-line"><dt>{label}</dt><dd>{children}</dd>{note && <span className="fc-mu">{note}</span>}</div>;
}
const Amount = ({ line, currency }) => (line.cents === null ? <><b>{NOT_RECORDED}</b><small className="fc-mu">{line.reason.replace(/^(Not recorded|Held):\s*/, '')}</small></> : money(line.cents, currency));

export function Statement({ version }) {
  const s = version.statement; const cur = s.currency; const end = day(s.period.end); const provisional = version.state === 'provisional';
  const missing = s.positions - s.priced;
  return <section className="fc-card" aria-labelledby="fc-statement" data-testid="close-statement">
    <div className="fc-head"><h2 id="fc-statement">{s.period.label} · {provisional ? 'capital statement preview' : 'capital statement'}</h2><span className="fc-mu">{day(s.period.start)} – {end} · {cur}</span></div>
    {provisional && <div className="fc-note fc-note-held" role="note"><p><b>Provisional: this may change before {s.period.label} is issued.</b>{' '}
      {!s.nav_complete && missing > 0 && `${missing} ${missing === 1 ? 'position' : 'positions'} in the fund ${missing === 1 ? 'has' : 'have'} no price at ${end}, so your NAV share and TVPI are held. A held figure is not zero.`}</p></div>}
    {version.state === 'superseded' && <div className="fc-note" role="note"><p>This statement was replaced by a correction. It is kept as it was issued.</p></div>}
    <dl>
      <Line label="Commitment">{money(s.commitment_cents, cur)}</Line>
      <Line label={`Called to ${end}`}>{money(s.called_cents, cur)}</Line>
      <Line label="Uncalled · Commitment − Called">{money(s.uncalled_cents, cur)}</Line>
      <Line label={`Distributed to ${end}`}>{money(s.distributed_cents, cur)}</Line>
      <Line label="Management fee for the period · your share"><Amount line={s.management_fee} currency={cur} /></Line>
      <Line label={s.nav_complete ? 'NAV share' : 'NAV share · priced positions'} note={`${s.priced} of ${s.positions} positions priced${s.nav_complete ? '' : '; provisional'}`}><Amount line={s.nav_share} currency={cur} /></Line>
      {s.held_share && <Line label="Held amount · your share" note="At cost, outside your NAV share until the price is recorded."><Amount line={s.held_share} currency={cur} /> <CloseTag tone="held">Held · missing price</CloseTag></Line>}
      <Line label="TVPI">{s.tvpi_bps === null ? <CloseTag tone="held">{s.nav_complete ? 'Not available · nothing called' : 'Held · needs NAV'}</CloseTag> : multiple(s.tvpi_bps)}</Line>
      <Line label="DPI">{s.dpi_bps === null ? 'Not available · nothing called' : multiple(s.dpi_bps)}</Line>
    </dl>
    <p className="fc-mu">This is your allocation only. No PDF is made: these are synthetic rehearsal records{provisional ? `, and ${s.period.label} is not issued` : ''}.</p>
  </section>;
}

/** The as-issued statement beside the revised one: both kept, both read here. */
export function Versions({ pair }) {
  const { original, revised } = pair;
  return <section className="fc-card" aria-labelledby="fc-pair" data-testid="close-statement-versions">
    <h2 id="fc-pair">{original.statement.period.label} · as issued beside the revised statement</h2>
    <CompareTable caption="Statement versions" rows={statementChanges(pair)}
      heads={['Line', `As issued · ${stamp(original.issued_at)}`, revised.issued_at ? `Revised · ${stamp(revised.issued_at)}` : 'Revised · not issued', 'Change']} />
    <p className="fc-mu">Both statements are kept. The reconciliation and the approval history stay with the fund team and the reviewer.</p>
  </section>;
}

export function CompareTable({ caption, rows, heads }) {
  return <table className="fc-table"><caption className="sr-only">{caption}</caption><thead><tr>{heads.map((h) => <th key={h} scope="col">{h}</th>)}</tr></thead><tbody>
    {rows.map((r) => <tr key={r.label}><th scope="row">{r.label}</th><td className="fc-n" data-label="As issued">{r.original ?? NOT_RECORDED}</td><td className="fc-n" data-label="Revised">{r.revised ?? NOT_RECORDED}</td><td className="fc-n" data-label="Change">{r.change ?? NOT_RECORDED}</td></tr>)}
  </tbody></table>;
}

/** The LP workspace's Reports: the caller's own statements. An account with none sees nothing new here. */
export function MyCloseStatements({ load }) {
  const [state, setState] = useState({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    load().then((r) => { if (live) setState(Array.isArray(r?.statements) ? { status: 'ready', versions: r.statements } : { status: 'failed' }); }, (error) => { if (live) setState({ status: [401, 403].includes(error?.status) ? 'none' : 'failed' }); });
    return () => { live = false; };
  }, [load, attempt]);
  if (state.status === 'failed') {
    return <section className="fc-root" aria-label="Your period statements"><DataState state="unavailable" size="block" what="Your period statements" claim="That is not a claim that you have none." onRetry={() => { setState({ status: 'loading' }); setAttempt((n) => n + 1); }} /></section>;
  }
  if (state.status !== 'ready' || !state.versions.length) return null;
  return <section className="fc-root" aria-labelledby="fc-mine" data-testid="my-close-statements">
    <div className="fc-head"><h2 id="fc-mine">Your statements</h2><CloseTag tone="superseded">Your allocation only</CloseTag></div>
    <div className="fc-note" role="note"><p><b>Rehearsal on synthetic records.</b> Nothing here asks for a payment. Other LPs, bank receipts and exception owners are not part of this view.</p></div>
    <CloseStatements versions={state.versions} />
  </section>;
}
