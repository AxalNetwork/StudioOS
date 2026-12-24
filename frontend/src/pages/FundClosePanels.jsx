import React, { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import Sheet from '../ui/Sheet.jsx';
import { DataState } from '../ui/Honesty.jsx';
import { fundCloseApi } from '../lib/api/fundClose.js';
import { useCloseRead } from '../hooks/useCloseRead.js';
import CloseStatements, { CompareTable } from './investor/fund/CloseStatements.jsx';
import { CloseTag } from './investor/fund/CloseTag.jsx';
import {
  HISTORY_LABELS, HOLD_LABELS, ITEM_LABELS, METRIC_LABELS, NOT_RECORDED, closeBlocked, day, holdSentence, issueBlocked, itemSentences, metricValue, money, multiple,
  signedMoney, stamp, stopsOf,
} from '../lib/fundCloseModel.js';
import './fundClose.css';

/** D10653 (FPC-01 to FPC-04): the close checklist, the reconciliation, the corrections and the statement preview of one reporting period. */
export const CLOSE_TABS = [['checklist', 'Close checklist'], ['reconciliation', 'Reconciliation'], ['corrections', 'Corrections'], ['preview', 'LP statement preview']];
export const isCloseTab = (tab) => CLOSE_TABS.some(([key]) => key === tab);

export function FundCloseTabs({ tab }) {
  const here = useRef(null);
  // On a phone the strip scrolls: the open tab is brought into it.
  useEffect(() => { here.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }); }, [tab]);
  return <nav className="fc-tabs" aria-label="Reporting period">
    <Link to="?" aria-current={isCloseTab(tab) ? undefined : 'page'}>Letter</Link>
    {CLOSE_TABS.map(([key, label]) => <Link key={key} to={`?tab=${key}`} ref={tab === key ? here : undefined} aria-current={tab === key ? 'page' : undefined}>{label}</Link>)}
  </nav>;
}

/** What an LP reads on a GP tab: no figure, and the way to their own statements. */
export function CloseDenied() {
  return <div className="fc-root"><DataState state="refused" size="block" claim="The close checklist is for the fund’s general partner and its reviewer."
    accessRoute={<Link className="fc-link" to="/spinout-lab/investor-workspace#reports">Open your own statements in Reports</Link>} /></div>;
}

export default function FundClosePanel({ fundId, periodId, tab, api = fundCloseApi, onIssued = () => {} }) {
  const reading = useCloseRead(() => api.checklist(fundId, periodId), `${fundId}:${periodId}`);
  const [say, setSay] = useState('');
  const body = () => {
    if (reading.loading && !reading.data) return <div className="fc-card" aria-busy="true"><div className="fc-skeleton" /><div className="fc-skeleton" /><span className="sr-only">Loading the period close</span></div>;
    if (reading.error?.status === 403 || reading.error?.status === 404) return <CloseDenied />;
    if (reading.error?.status === 409) return <DataState state="not_recorded" size="block" reason={reading.error.message} />;
    if (reading.error || !reading.data) return <DataState state="unavailable" size="block" what="The period close" claim="No figure is shown, because none could be read." onRetry={reading.reload} />;
    if (!reading.data.rehearsal) return <NotARehearsal />;
    const shared = { fundId, periodId, api, checklist: reading.data, reload: reading.reload, refreshing: reading.loading, say: setSay, onIssued };
    if (tab === 'reconciliation') return <Reconciliation {...shared} />;
    if (tab === 'corrections') return <Corrections {...shared} />;
    if (tab === 'preview') return <Preview {...shared} />;
    return <Checklist {...shared} />;
  };
  return <div className="fc-root">
    <p className="sr-only" role="status" aria-live="polite">{say}</p>
    {body()}
  </div>;
}

function NotARehearsal() {
  return <section className="fc-card" data-testid="close-not-a-rehearsal"><h2>No close rehearsal for this fund</h2>
    <p>The period close runs only on a fund an Axal admin has marked as holding synthetic records. This fund is not marked, so its reports are drafted and issued from the Letter tab, as before.</p></section>;
}

const Rehearsal = () => <div className="fc-note" role="note"><p><b>Rehearsal on synthetic records.</b> Nothing here moves money, sends a notice or issues a live report. Calls, receipts and distributions are read, never paid.</p></div>;

function Head({ checklist, children, note }) {
  const held = checklist.holds.length; const { period } = checklist;
  return <div className="fc-head fc-top"><div>
    <div className="fc-title"><h2>{period.label}</h2>
      <CloseTag tone={checklist.frozen ? 'issued' : 'held'}>{checklist.frozen ? 'Issued' : held ? `Provisional · ${held} held` : 'Provisional · nothing held'}</CloseTag></div>
    <p className="fc-mu">{note ?? `${day(period.start)} – ${day(period.end)} · ${checklist.entities.map((e) => `${e.name} (${e.currency})`).join(' and ')}, each totalled in its own currency`}</p>
  </div><div className="fc-actions">{children}</div></div>;
}

// ── FPC-01 ───────────────────────────────────────────────────────────────────
function Checklist(props) {
  const { checklist, reload, refreshing, say } = props;
  const [open, setOpen] = useState(null);
  const { holds, entities, period } = checklist; const matched = checklist.items.filter((i) => i.state !== 'held').length;
  const extra = holds.filter((h) => h.item === 'golden' || h.item === 'replay');
  const main = entities[0]; const several = entities.length > 1; const lp = entities.flatMap((e) => e.lps)[0];
  const refresh = async () => { const d = await reload(); if (d) say(`Checklist refreshed. ${d.items.filter((i) => i.state !== 'held').length} of 10 matched, ${d.holds.length} held.`); };
  const Open = ({ hold }) => <button type="button" className="fc-link" onClick={() => setOpen(hold.key)} aria-label={`Open held item: ${HOLD_LABELS[hold.kind]}${hold.subject ? `, ${METRIC_LABELS[hold.subject] ?? hold.subject}` : ''}`}>Open</button>;
  return <>
    <Rehearsal />
    <Head checklist={checklist}>
      {lp && <Link className="fc-btn" to={`?tab=preview&lp=${lp.id}`}>Preview as {lp.name || `LP ${lp.id}`}</Link>}
      <button type="button" className="fc-btn" onClick={refresh} disabled={refreshing}>{refreshing ? 'Refreshing…' : 'Refresh'}</button>
      {holds.length > 0 && <button type="button" className="fc-btn fc-primary" onClick={() => setOpen(holds[0].key)}>Resolve held items ({holds.length})</button>}
    </Head>
    {checklist.empty && <p className="fc-card" data-testid="close-empty">0 calls, receipts, positions and distributions are recorded to {day(period.end)}. That is a real zero.</p>}
    <div className="fc-kpis">
      <Kpi label={`Checklist · ${period.label}`} value={`${matched} of ${checklist.items.length}`} note={`items matched or not needed; ${holds.length} held${holds.length ? ', each with an owner' : ''}`} />
      {entities.map((e) => <Kpi key={e.id} label={`NAV · ${e.currency}${e.nav.complete_minor === null ? ' · priced positions' : ''}`}
        value={money(e.nav.complete_minor ?? e.nav.priced_minor, e.currency) ?? NOT_RECORDED}
        note={`${e.main ? '' : `${e.name} · `}${e.nav.complete_minor === null ? 'provisional · ' : ''}${e.nav.priced} of ${e.nav.positions} positions priced at ${day(period.end)}${several && !e.main ? '. Not added to the other entity: no conversion rule is recorded' : ''}`} />)}
      {main.nav.positions > main.nav.priced && <Kpi label={`Held amount · ${main.currency}`} value={money(main.nav.held_at_cost_minor, main.currency) ?? NOT_RECORDED} note="at cost; outside NAV until a price is recorded, never counted as zero" />}
    </div>
    <div className="fc-main">
      <section className="fc-card" aria-labelledby="fc-ck">
        <div className="fc-head"><h2 id="fc-ck">Close checklist</h2><span className="fc-mu">{checklist.frozen ? `frozen ${stamp(checklist.close.issued_at)}` : `read ${stamp(checklist.read_at)}`}</span></div>
        <table className="fc-table fc-checklist"><thead><tr><th scope="col">#</th><th scope="col">Item</th><th scope="col">What is compared</th><th scope="col">State</th><th scope="col">Exception owner</th><th scope="col"><span className="sr-only">Action</span></th></tr></thead><tbody>
          {checklist.items.map((item, i) => {
            const mine = item.holds.map((key) => holds.find((h) => h.key === key));
            const text = itemSentences(item.key, checklist);
            return <React.Fragment key={item.key}>
              <tr data-testid={`close-item-${item.key}`} className={mine.length ? 'fc-has-holds' : undefined}><td className="fc-mu fc-num">{i + 1}</td><th scope="row">{ITEM_LABELS[item.key]}</th>
                <td>{text.map((t) => <span className="fc-block" key={t.entity}>{several && <b>{t.currency} </b>}{t.text}</span>)}</td>
                <td><CloseTag tone={item.state}>{item.state === 'held' ? `Held${mine.length > 1 ? ` · ${mine.length} items` : ''}` : item.state === 'matched' ? 'Matched' : 'Not needed'}</CloseTag></td>
                <td>{mine.length ? '' : 'No exception'}</td><td>{!mine.length && <Link className="fc-link" to="?tab=reconciliation" aria-label={`View ${ITEM_LABELS[item.key]} in the reconciliation`}>View</Link>}</td></tr>
              {mine.map((h) => <HoldRow key={h.key} hold={h} end={period.end} action={<Open hold={h} />} />)}
            </React.Fragment>;
          })}
          {extra.map((h) => <HoldRow key={h.key} hold={h} end={period.end} title={ITEM_LABELS[h.item]} action={<Open hold={h} />} />)}
        </tbody></table>
      </section>
      <div>
        <Acts {...props} />
        <section className="fc-card" aria-labelledby="fc-rp"><h2 id="fc-rp">Replay check</h2>
          <p>The recorded events were applied in order, reversed and twice.</p>
          <dl>{entities.map((e) => <React.Fragment key={e.id}>
            <div className="fc-line"><dt>Distributions counted · {e.currency}</dt><dd>{e.replay.map((r) => r.distributions).join(' · ')}</dd></div>
            <div className="fc-line"><dt>Earlier balances changed · {e.currency}</dt><dd>{Math.max(...e.replay.map((r) => r.changed.length))}</dd></div></React.Fragment>)}</dl>
          <CloseTag tone={holds.some((h) => h.item === 'replay') ? 'held' : 'matched'}>{holds.some((h) => h.item === 'replay') ? 'Replay differs' : 'Replay matched'}</CloseTag>
        </section>
        <div className="fc-note" role="note"><p><b>No payment actions here.</b> Paying a call or a distribution stays in Distributions, outside this flow.</p></div>
      </div>
    </div>
    {open && <OwnerSheet key={open} {...props} hold={holds.find((h) => h.key === open)} onPick={setOpen} onClose={() => setOpen(null)} />}
  </>;
}
const Kpi = ({ label, value, note }) => <div className="fc-card fc-kpi"><span className="fc-eye">{label}</span><span className="fc-kv">{value}</span><span className="fc-mu">{note}</span></div>;
const HoldRow = ({ hold, end, title, action }) => <tr className="fc-hold" data-testid="close-hold"><td className="fc-num" /><th scope="row">{title ?? <span className="sr-only">{ITEM_LABELS[hold.item]}</span>}</th>
  <td><b>{hold.currency} </b>{holdSentence(hold, end)}</td><td><CloseTag tone="held">{HOLD_LABELS[hold.kind]}</CloseTag></td><td data-label="Owner">{hold.owner.name ?? NOT_RECORDED}</td><td>{action}</td></tr>;

/** Close, approve and issue. A blocked one stays focusable and says why; the Worker refuses it on the same terms. */
function Acts({ checklist, fundId, periodId, api, reload, say, onIssued }) {
  const [busy, setBusy] = useState(null); const [error, setError] = useState(null); const [confirm, setConfirm] = useState(false);
  const label = checklist.period.label; const { close } = checklist;
  const run = async (act, done) => {
    setBusy(act); setError(null);
    try { await api[act](fundId, periodId, checklist.digest); await reload(); say(done); if (act === 'issue') onIssued(); } catch (e) { setError(e); }
    setBusy(null); setConfirm(false);
  };
  const noClose = closeBlocked(checklist); const noIssue = issueBlocked(checklist);
  const canApprove = checklist.can_approve && close && close.status === 'closed' && !close.approved_at && !checklist.records_changed && !checklist.holds.length;
  return <section className="fc-card" aria-labelledby="fc-bl"><h2 id="fc-bl">{checklist.holds.length ? 'Blocked until the holds clear' : 'Close and issue'}</h2>
    <Act id="close" label={`Close ${label}`} why={noClose} busy={busy} onClick={() => run('close', `${label} closed.`)} />
    {close?.approved_at && <p className="fc-mu">Approved {stamp(close.approved_at)}{close.approved_by ? ` by ${close.approved_by}` : ''}.</p>}
    {canApprove && <Act id="approve" label={`Approve ${label}`} busy={busy} onClick={() => run('approve', `${label} approved.`)} />}
    {confirm ? <div className="fc-note" role="group" aria-label="Confirm issue"><p>Issue {label}? Every LP’s statement is frozen as it is now. No notice is sent and nothing is paid.</p>
      <div className="fc-actions"><button type="button" className="fc-btn fc-primary" disabled={!!busy} onClick={() => run('issue', `${label} issued.`)}>{busy === 'issue' ? 'Issuing…' : 'Issue statements'}</button><button type="button" className="fc-btn" disabled={!!busy} onClick={() => setConfirm(false)}>Cancel</button></div></div>
      : <Act id="issue" label="Issue LP statements" why={noIssue} busy={busy} onClick={() => setConfirm(true)} />}
    {error && <Problem error={error} reload={async () => { setError(null); await reload(); }} />}
  </section>;
}
function Act({ id, label, why, busy, onClick }) {
  return <div className="fc-act"><button type="button" className={`fc-btn${why ? ' fc-off' : ' fc-primary'}`} aria-disabled={why ? 'true' : undefined} aria-describedby={why ? `fc-why-${id}` : undefined} disabled={!!busy} onClick={why ? undefined : onClick}>{busy === id ? 'Saving…' : label}</button>
    {why && <p id={`fc-why-${id}`} className="fc-mu">{why}</p>}</div>;
}
/** A write that did not happen: changed records ask for a refresh; anything else says what the Worker said. */
function Problem({ error, reload, retry }) {
  const stale = error.code === 'checklist_changed' || error.error === 'checklist_changed' || /changed after this page was read/.test(error.message ?? '');
  return <div className="fc-note fc-note-bad" role="alert"><p>{stale ? <><b>Stale.</b> The records changed after this page was read. Nothing was saved.</> : <><b>Not saved.</b> {error.message || 'The Worker did not answer.'}</>}</p>
    {stale ? <button type="button" className="fc-btn" onClick={reload}>Refresh</button> : retry && <button type="button" className="fc-btn" onClick={retry}>Retry</button>}</div>;
}

// ── FPC-03 ───────────────────────────────────────────────────────────────────
const ROLES = { gp: 'GP of record', fund_admin: 'Fund administrator' };
function OwnerSheet({ hold, checklist, fundId, periodId, api, reload, say, onClose, onPick }) {
  const [role, setRole] = useState(hold?.owner.role ?? 'gp'); const [note, setNote] = useState(hold?.owner.note ?? '');
  const [state, setState] = useState({ busy: false, error: null });
  if (!hold) return null;
  const amount = money(hold.amount_minor, hold.currency); const choices = checklist.owner_choices; const what = HOLD_LABELS[hold.kind];
  const others = checklist.holds; const at = others.findIndex((h) => h.key === hold.key);
  const save = async () => {
    setState({ busy: true, error: null });
    try {
      const saved = await api.assignOwner(fundId, periodId, { digest: checklist.digest, key: hold.key, role, note });
      say(`Owner saved. ${saved.name ?? 'The account'} owns the ${what}${hold.subject ? ` for ${METRIC_LABELS[hold.subject] ?? hold.subject}` : ''}.`);
      onClose(); await reload();
    } catch (error) { setState({ busy: false, error }); }
  };
  const valid = choices.some((c) => c.role === role);
  return <Sheet title={`Held: ${what}`} eyebrow={`Held item ${at + 1} of ${others.length}`} width={520} phone="sheet" onClose={onClose} testId="close-owner-sheet"
    footer={<div className="fc-actions"><button type="button" className="fc-btn" onClick={onClose}>Cancel</button><button type="button" className="fc-btn fc-primary" disabled={state.busy || !valid || checklist.frozen} onClick={save}>{state.busy ? 'Saving…' : 'Save owner'}</button></div>}>
    <div className="fc-sheet">
      <p>{holdSentence(hold, checklist.period.end)}.</p>
      <dl><div className="fc-line"><dt>Held amount</dt><dd>{amount ?? (hold.units !== null ? `${hold.units.toLocaleString('en-US')} shares` : NOT_RECORDED)}</dd></div></dl>
      <h3>What this holds</h3><ul>{stopsOf(hold).map((s) => <li key={s}>{s}</li>)}</ul>
      {choices.length ? <label>Exception owner<select value={valid ? role : ''} onChange={(e) => setRole(e.target.value)}>{!valid && <option value="">Choose an owner</option>}{choices.map((c) => <option key={c.role} value={c.role}>{c.name ?? 'Name not recorded'} · {ROLES[c.role]}</option>)}</select></label>
        : <p><b>{NOT_RECORDED}.</b> This fund records no GP or fund administrator account to own it.</p>}
      <label>Note<textarea maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} aria-describedby="fc-count" /></label><p id="fc-count" className="fc-mu">{note.length} of 500</p>
      <p className="fc-mu">Assigning an owner changes no figure and clears no hold. The hold clears when the missing record is filed.</p>
      {state.error && <Problem error={state.error} retry={save} reload={async () => { onClose(); await reload(); }} />}
      {others.length > 1 && <button type="button" className="fc-link" onClick={() => onPick(others[(at + 1) % others.length].key)}>Next held item</button>}
    </div>
  </Sheet>;
}

// ── FPC-02 ───────────────────────────────────────────────────────────────────
function Reconciliation({ checklist, reload, refreshing, say }) {
  const [id, setId] = useState(checklist.entities[0].id); const buttons = useRef({});
  const entity = checklist.entities.find((e) => e.id === id) ?? checklist.entities[0]; const cur = entity.currency;
  const pick = (e, focus) => { setId(e.id); say(`Showing ${e.name}, ${e.currency}.`); if (focus) buttons.current[e.id]?.focus?.(); };
  const onKey = (event) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key]; if (!step) return;
    event.preventDefault(); const n = checklist.entities.length; pick(checklist.entities[(checklist.entities.indexOf(entity) + step + n) % n], true);
  };
  const refresh = async () => { const d = await reload(); if (d) say(`Reconciliation refreshed. ${d.items.filter((i) => i.state !== 'held').length} of 10 matched, ${d.holds.length} held.`); };
  const owner = (l) => { const h = checklist.holds.find((x) => x.entity_id === entity.id && x.item === l.item && (l.item !== 'custody' || x.key.endsWith(`:${l.key.split(':')[1]}`))); return l.state === 'held' && h ? h.owner.name ?? NOT_RECORDED : 'No exception'; };
  const show = (l, v) => (v === null ? NOT_RECORDED : l.unit === 'minor' ? money(v, cur) : v.toLocaleString('en-US'));
  return <>
    <Rehearsal />
    <Head checklist={checklist} note="Each line set against an independent figure in minor units, for one entity, one period and one currency at a time."><button type="button" className="fc-btn" onClick={refresh} disabled={refreshing}>{refreshing ? 'Refreshing…' : 'Refresh'}</button></Head>
    <div className="fc-seg" role="radiogroup" aria-label="Entity and currency" onKeyDown={onKey}>
      {checklist.entities.map((e) => <button key={e.id} type="button" role="radio" ref={(n) => { buttons.current[e.id] = n; }} aria-checked={e === entity} tabIndex={e === entity ? 0 : -1} onClick={() => pick(e)}>{e.name} · {e.currency}</button>)}
    </div>
    <section className="fc-card" aria-labelledby="fc-rc"><h2 id="fc-rc">Cash and holdings · {cur}</h2>
      <table className="fc-table fc-lines"><thead><tr>{['Line', 'Platform', 'Independent', 'Minor units', 'Difference', 'State', 'Owner'].map((h) => <th key={h} scope="col">{h}</th>)}</tr></thead><tbody>
        {entity.lines.map((l) => <tr key={l.key} data-testid={`close-line-${l.key}`}><th scope="row">{l.label}{l.detail && <span className="fc-mu fc-block">{l.detail}</span>}</th>
          {l.item === 'waterfall' ? <td colSpan={4} className="fc-n" data-label="Compared">{l.count ? 'Held: the carry policy is an open owner decision (#10399)' : 'No carry split is needed'}</td> : <>
            <td className="fc-n" data-label="Platform">{show(l, l.platform)}</td><td className="fc-n" data-label="Independent">{show(l, l.independent)}</td>
            <td className="fc-n fc-mu" data-label="Minor units">{l.unit !== 'minor' ? 'Not money' : l.platform === null ? NOT_RECORDED : l.platform.toLocaleString('en-US')}</td>
            <td className="fc-n" data-label="Difference">{l.difference === null ? 'Not compared' : show(l, l.difference)}</td></>}
          <td data-label="State"><CloseTag tone={l.state}>{l.state === 'held' ? `Held · ${HOLD_LABELS[l.reason]}` : l.state === 'matched' ? 'Matched' : 'Not needed'}</CloseTag></td><td data-label="Owner">{owner(l)}</td></tr>)}
      </tbody></table></section>
    <div className="fc-two">
      <section className="fc-card" aria-labelledby="fc-gm"><h2 id="fc-gm">Golden metrics</h2>
        <table className="fc-table"><thead><tr>{['Metric', 'Golden', 'This close', 'State'].map((h) => <th key={h} scope="col">{h}</th>)}</tr></thead><tbody>
          {entity.metrics.map((m) => <tr key={m.key}><th scope="row">{METRIC_LABELS[m.key]}</th><td className="fc-n" data-label="Golden">{metricValue(m, m.golden, cur) ?? NOT_RECORDED}</td>
            <td className="fc-n" data-label="This close">{m.state === 'held' ? 'Held' : metricValue(m, m.close, cur) ?? (m.key === 'xirr_bps' ? 'Not available: no unique rate' : 'Not available')}</td>
            <td data-label="State"><CloseTag tone={m.state}>{{ matched: 'Matched', held: 'Held · needs NAV', difference: 'Differs', no_independent: 'No golden figure', unavailable: 'Not available' }[m.state]}</CloseTag></td></tr>)}
        </tbody></table>
        <p className="fc-mu">A NAV-based metric stays held while any position has no price, rather than counting that position as zero.</p></section>
      <div><section className="fc-card" aria-labelledby="fc-rpt"><h2 id="fc-rpt">Replay: out of order and twice</h2>
        <table className="fc-table"><thead><tr>{['Pass', 'Distributions', 'Balance change'].map((h) => <th key={h} scope="col">{h}</th>)}</tr></thead><tbody>
          {entity.replay.map((r) => <tr key={r.pass}><th scope="row">{{ recorded: 'In recorded order', reversed: 'Reversed order', twice: 'Every event sent twice' }[r.pass]}</th><td className="fc-n" data-label="Distributions">{r.distributions}</td><td className="fc-n" data-label="Balance change">{money(r.balance_change_minor, cur)}</td></tr>)}
        </tbody></table><p className="fc-mu">Checked against this period and every earlier issued close of the fund.</p></section>
        {checklist.entities.length > 1 && <div className="fc-note" role="note"><p><b>Each entity is reconciled on its own.</b> No conversion rule is recorded, so no total adds {checklist.entities.map((e) => e.currency).join(' and ')}.</p></div>}</div>
    </div>
  </>;
}

// ── FPC-04 ───────────────────────────────────────────────────────────────────
function Corrections({ fundId, periodId, api, checklist }) {
  const reading = useCloseRead(() => api.corrections(fundId, periodId), `${fundId}:${periodId}:${checklist.digest}`);
  const { data } = reading;
  if (reading.loading && !data) return <div className="fc-card" aria-busy="true"><div className="fc-skeleton" /><span className="sr-only">Loading the corrections</span></div>;
  if (reading.error || !data) return <DataState state="unavailable" size="block" what="The correction history" onRetry={reading.reload} />;
  if (!data.revised) {
    return <><Rehearsal /><section className="fc-card" data-testid="close-no-correction"><h2>No correction of {checklist.period.label}</h2>
      <p>{checklist.frozen ? 'A later correction is its own period. This one stays issued and readable.' : 'A correction starts from an issued period. This one is not issued yet.'}</p>
      {checklist.frozen && <Link className="fc-btn" to={`/funds/${fundId}/reporting/new?corrects=${periodId}`}>Start a correcting period</Link>}</section></>;
  }
  const { as_issued: a, revised: b } = data; const draft = b.state === 'draft'; const link = (p) => `/funds/${fundId}/reporting/${p.id}?tab=corrections`;
  return <>
    <Rehearsal />
    <div className="fc-two">
      <div className="fc-card fc-version"><CloseTag tone={a.state}>{a.state === 'superseded' ? 'Superseded · still readable' : 'Issued · in force'}</CloseTag><Link className="fc-link" to={link(a.period)}>{a.period.label} · as issued</Link><span className="fc-mu">issued {stamp(a.period.issued_at)}</span></div>
      <div className="fc-card fc-version"><CloseTag tone={b.state}>{draft ? `Draft${b.held ? ` · ${b.held} held` : ''}` : 'Current · revised'}</CloseTag><Link className="fc-link" to={link(b.period)}>{b.period.label}</Link><span className="fc-mu">{draft ? 'not issued' : `issued ${stamp(b.period.issued_at)}`} · corrects {a.period.label}</span></div>
    </div>
    <div className="fc-main"><div>{data.entities.map((e) => <section className="fc-card" key={e.id} aria-label={`Figures · ${e.currency}`}><h2>{e.name} · figures at {day(checklist.period.end)} · {e.currency}</h2>
      <CompareTable caption={`Figures in ${e.currency}`} heads={['Figure', 'As issued', 'Revised', 'Change']} rows={e.rows.map((r) => compareRow(r, e.currency))} /></section>)}</div>
      <section className="fc-card" aria-labelledby="fc-ah"><h2 id="fc-ah">Approval history</h2><p className="fc-mu">Shown to the GP of record and the reviewer. LPs do not see it.</p>
        <ol className="fc-history">{data.history.map((h, i) => <li key={i}><span className="fc-mu">{stamp(h.at)}</span><span><b>{HISTORY_LABELS[h.act] ?? h.act}</b> · {h.detail ? `${h.detail} · ` : ''}{h.period}<span className="fc-mu fc-block">{h.by ?? NOT_RECORDED}</span></span></li>)}</ol></section></div>
    <p className="fc-card">Both versions of every LP statement stay on record. Each LP reads only its own. <Link className="fc-link" to="?tab=preview">Open an LP’s statements</Link></p>
  </>;
}
const FIGURES = { nav: 'NAV', called: 'Called', distributed: 'Distributed', rvpi: 'RVPI', tvpi: 'TVPI', dpi: 'DPI' };
function compareRow(r, cur) {
  const show = (v) => (v === null ? 'Held' : r.unit === 'minor' ? money(v, cur) : multiple(v));
  const change = r.change === null ? 'Held' : r.unit === 'minor' ? signedMoney(r.change, cur) : r.change === 0 ? 'No change' : `${r.change > 0 ? '+' : '−'}${multiple(Math.abs(r.change))}`;
  return { label: r.label ?? FIGURES[r.key], original: show(r.as_issued), revised: show(r.revised), change };
}

// ── FPC-05, as the GP previews it ────────────────────────────────────────────
function Preview({ fundId, api, checklist }) {
  const [params, setParams] = useSearchParams();
  const lps = checklist.entities.flatMap((e) => e.lps.map((lp) => ({ ...lp, currency: e.currency })));
  const picked = lps.find((l) => String(l.id) === params.get('lp')) ?? lps[0];
  if (!picked) return <><Rehearsal /><section className="fc-card"><p>No LP has a commitment recorded to {day(checklist.period.end)}, so there is no statement to preview.</p></section></>;
  return <><Rehearsal />
    <label className="fc-pick">Preview as<select value={picked.id} onChange={(e) => setParams({ tab: 'preview', lp: e.target.value })}>{lps.map((l) => <option key={l.id} value={l.id}>{l.name || `LP ${l.id}`} · {l.currency}</option>)}</select></label>
    <PreviewOf key={`${picked.id}:${checklist.digest}`} fundId={fundId} lp={picked} api={api} /></>;
}
function PreviewOf({ fundId, lp, api }) {
  const reading = useCloseRead(() => api.statements(fundId, lp.id), `${fundId}:${lp.id}`);
  if (reading.loading && !reading.data) return <div className="fc-card" aria-busy="true"><div className="fc-skeleton" /><span className="sr-only">Loading the statements</span></div>;
  if (reading.error || !Array.isArray(reading.data?.statements)) return <DataState state="unavailable" size="block" what="This LP’s statements" onRetry={reading.reload} />;
  if (!reading.data.statements.length) return <section className="fc-card"><p>No statement is recorded for {lp.name || 'this LP'}.</p></section>;
  return <><p className="fc-mu fc-reading">Reading as {lp.name || `LP ${lp.id}`}: exactly what this LP reads in Reports, its own allocation only.</p><CloseStatements versions={reading.data.statements} /></>;
}
