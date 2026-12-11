import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { RefreshCw } from 'lucide-react';
import { Unreadable } from '../../ui';
import ZoneHeader from '../../workspaces/ZoneHeader';
import { ZonePrimaryScope } from '../../workspaces/ZoneActions';
import { fundDistributionsApi } from '../../lib/api/fundDistributions';
import { FundActControl, fundActRefusal, useFundActs } from '../../lib/fundActs';
import { useManagedFund, FundPicker } from './managedFund';
import './investorFundLanding.css';
import './investorFundCalls.css';
import './investorFundDistributions.css';
import {
  formatCents, distributionGroups, proceedsInput, previewView, carryPercent,
  newConfirmation, executeOutcome, markPaidOutcome, stateLabel,
} from './fundDistributionsModel';

/**
 * D6239 (#6239) — Fund · Distributions, for the GP of record (FV8, IFD08 on
 * the Investor Fund v2 canvas, D6229).
 *
 * The fund's distribution lines, paid, pending and failed counted apart, and
 * the New distribution flow the canvas draws: proceeds → the Worker's preview
 * (basis returned, profit, carry withheld, one line per LP, unallocated cents)
 * → Confirm → Execute → receipt. Execute queues the `returns_distribution`
 * job; its rows appear as Pending, and Distributed moves only when a row is
 * marked paid. No money leaves the platform from this page.
 *
 * One confirmation sends one idempotency key on every try (D9757), so a
 * double click, a timeout and a step-up all resend the same request and the
 * Worker records it once. Execute is a Super Admin act and asks for a fresh
 * authenticator code (the shell's step-up prompt); a viewer the act table
 * refuses reads its sentence where Execute would be.
 *
 * The canvas draws this as a view of Calls (`/funds/calls?view=distributions`);
 * it is its own route, `/funds/distributions?fund=`, in the Calls zone.
 */
const money = (cents) => formatCents(cents) ?? 'Not recorded';
/** A ref callback: an outcome takes focus when it appears, so a screen reader and the keyboard land on it. */
const focusOnMount = (node) => { if (node && typeof node.focus === 'function') node.focus(); };
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const INTRO = 'What the fund has returned to its LPs: each line paid, pending or failed, and new distributions previewed before anything is written.';

export default function InvestorFundDistributions() {
  const managed = useManagedFund();
  const access = useFundActs();
  const [params] = useSearchParams();
  const fund = managed.fund;
  const [reloadKey, setReloadKey] = useState(0);
  const refresh = () => (managed.error ? managed.reload() : setReloadKey((k) => k + 1));
  return <ZonePrimaryScope><div className="i6-fund if2-shell"><main className="i6-main if2-main" data-testid="investor-fund-distributions">
    <ZoneHeader family="i6" bucketPath="/funds" activeSlug="calls" crumb="Calls" title="Distributions" intro={INTRO}
      refresh={<button className="i6-refresh" type="button" onClick={refresh} disabled={managed.loading} aria-label="Refresh the distributions"><RefreshCw size={14} className={managed.loading ? 'i6-spin' : ''} /></button>} />
    <FundPicker funds={managed.funds} fund={fund} onSelect={managed.select} />
    {managed.error
      ? <div className="if2-unavailable" data-testid="status-fund-list-unreadable"><Unreadable what="The list of funds you operate" claim="This is not a claim that you run no fund." onRetry={managed.reload} /></div>
      : managed.loading ? <div className="i6-skeleton" />
        : !fund ? <section className="i6-card if2-none" data-testid="status-no-managed-fund"><h2>No fund to operate</h2>
          <p>Distributions belong to a fund you are GP of record for. You hold none.</p></section>
          : <DistributionsDesk key={`${fund.id}:${reloadKey}`} fund={fund} access={access} selectedId={params.get('distribution')} />}
  </main></div></ZonePrimaryScope>;
}

/** The fund's lines and the New distribution flow. `client` is the API, swapped in tests. */
export function DistributionsDesk({ fund, access = null, client = fundDistributionsApi, selectedId = null }) {
  const [read, setRead] = useState({ status: 'loading', groups: null, error: null });
  const [composer, setComposer] = useState(null);
  const [receipt, setReceipt] = useState(null);

  const load = useCallback(async () => {
    setRead((r) => ({ ...r, status: 'loading', error: null }));
    try {
      const res = await client.list(fund.id);
      const groups = distributionGroups(res);
      if (!groups) throw new Error('The distributions came back in a shape this page cannot read.');
      setRead({ status: 'ready', groups, error: null });
    } catch (e) {
      setRead({ status: 'error', groups: null, error: e?.message || 'The distributions could not be read.' });
    }
  }, [client, fund.id]);
  useEffect(() => { load(); }, [load]);

  const g = read.groups;
  const executeRefused = fundActRefusal(access, 'distribution.execute');
  return <>
    <div className="if2-stats" data-testid="distribution-figures">
      <Stat testId="stat-distributed" label="Distributed" value={g ? money(g.paid.total_cents) : null}
        note={g ? `${plural(g.paid.count, 'line')} marked paid` : null} />
      <Stat testId="stat-pending" label="Pending" value={g ? money(g.pending.total_cents) : null}
        note={g ? `${plural(g.pending.count, 'line')} not yet paid` : null} />
      <Stat testId="stat-failed" label="Failed" value={g ? money(g.failed.total_cents) : null}
        note={g ? `${plural(g.failed.count, 'line')} failed` : null} />
      <Stat testId="stat-lines" label="Lines" value={g ? String(g.count) : null}
        note={g ? 'Every line recorded for this fund' : null} />
    </div>
    {receipt && <ReceiptCard receipt={receipt} onClose={() => setReceipt(null)} />}
    {composer
      ? <NewDistribution fund={fund} client={client} executeRefused={executeRefused}
        onCancel={() => setComposer(null)}
        onExecuted={(r) => { setComposer(null); setReceipt(r); load(); }} />
      : <div className="if2-new-distribution"><FundActControl access={access} act="distribution.preview" testId="text-preview-refused">
        <button type="button" className="if2-issue" data-testid="button-new-distribution" onClick={() => { setReceipt(null); setComposer(true); }}>New distribution</button>
      </FundActControl></div>}
    {read.status === 'error'
      ? <div className="if2-unavailable" data-testid="status-distributions-unreadable"><Unreadable what="This fund's distributions" claim="This is not a claim that the fund has distributed nothing." onRetry={load} /></div>
      : read.status === 'loading' && !g ? <div className="i6-skeleton" />
        : g && <DistributionTable groups={g} fund={fund} client={client} access={access} onChanged={load} selectedId={selectedId} />}
  </>;
}

function Stat({ label, value, note, testId }) {
  return <article className="if2-stat" data-testid={testId}><span>{label}</span><b>{value ?? 'Unavailable'}</b><small>{note ?? 'The distributions were not read'}</small></article>;
}

function DistributionTable({ groups, fund, client, access, onChanged, selectedId }) {
  if (groups.count === 0) {
    return <section className="i6-card if2-ledger" data-testid="card-distributions"><header><h2>Distribution lines</h2></header>
      <div className="i6-empty if2-empty" data-testid="status-no-distributions"><strong>No distributions recorded</strong>
        <p>Lines appear here as Pending once a distribution is executed and its job has written them.</p></div></section>;
  }
  const rows = [...groups.pending.rows, ...groups.failed.rows, ...groups.unknown.rows, ...groups.paid.rows];
  return <section className="i6-card if2-ledger" data-testid="card-distributions">
    <header><h2>Distribution lines</h2><span>{plural(groups.count, 'line')} · pending first</span></header>
    <div className="if2-table-wrap"><table><thead><tr><th>LP</th><th className="right">Amount</th><th>Type</th><th>Status</th><th>Paid on</th><th /></tr></thead><tbody>
      {rows.map((r) => <DistributionRow key={r.id} row={r} fund={fund} client={client} access={access} onChanged={onChanged} selected={selectedId != null && String(selectedId) === String(r.id)} />)}
    </tbody></table></div>
  </section>;
}

function DistributionRow({ row, fund, client, access, onChanged, selected = false }) {
  const [confirming, setConfirming] = useState(false);
  const [state, setState] = useState({ busy: false, note: null });
  const inFlight = useRef(false);
  const lpHref = row.lp_id != null ? `/funds/lps?fund=${encodeURIComponent(fund.id)}&lp=${encodeURIComponent(row.lp_id)}` : null;

  async function markPaid() {
    if (inFlight.current) return;
    inFlight.current = true;
    setState({ busy: true, note: null });
    let result = null; let error = null;
    try { result = await client.markPaid(row.id); } catch (e) { error = e; }
    const out = markPaidOutcome(result, error);
    inFlight.current = false;
    setState({ busy: false, note: out.sentence || null });
    setConfirming(false);
    if (out.kind === 'paid' || out.kind === 'settled') onChanged();
  }

  return <>
    <tr data-testid={`row-distribution-${row.id}`} className={selected ? 'if2-selected' : undefined} aria-current={selected ? 'true' : undefined}>
      <td data-label="LP">{lpHref ? <Link to={lpHref}>{row.lp_name}</Link> : row.lp_name}</td>
      <td data-label="Amount" className="right">{money(row.amount_cents)}</td>
      <td data-label="Type">{row.type}</td>
      <td data-label="Status"><span className={`if2-pill ${row.status}`} data-testid={`status-distribution-${row.id}`}>{stateLabel(row.status)}</span></td>
      <td data-label="Paid on">{row.paid_on ?? (row.status === 'paid' ? 'Not recorded' : '—')}</td>
      <td className="if2-actions">{row.status === 'pending' && !confirming
        && <FundActControl access={access} act="distribution.mark_paid" testId={`text-mark-paid-refused-${row.id}`}>
          <button type="button" className="if2-row-action" data-testid={`button-mark-paid-${row.id}`} onClick={() => { setState({ busy: false, note: null }); setConfirming(true); }}>Mark paid</button>
        </FundActControl>}</td>
    </tr>
    {(confirming || state.note) && <tr className="if2-receipt-row"><td colSpan={6}>
      {confirming && <div className="if2-receipt" data-testid={`confirm-mark-paid-${row.id}`}>
        <p>Mark this row paid? It credits {row.lp_name}’s returns and adds {money(row.amount_cents)} to Distributed. Only do this once the wire has left.</p>
        <button type="button" data-testid={`button-confirm-mark-paid-${row.id}`} disabled={state.busy} onClick={markPaid}>{state.busy ? 'Marking…' : 'Mark paid'}</button>
        <button type="button" disabled={state.busy} onClick={() => setConfirming(false)}>Cancel</button>
      </div>}
      {state.note && <p className="if2-note" role="status" tabIndex={-1} ref={focusOnMount} data-testid={`note-mark-paid-${row.id}`}>{state.note}</p>}
    </td></tr>}
  </>;
}

/** Proceeds → preview → confirm → execute. The confirmation holds one key until it is answered. */
function NewDistribution({ fund, client, executeRefused, onCancel, onExecuted }) {
  const [raw, setRaw] = useState('');
  const [preview, setPreview] = useState({ status: 'idle', view: null, error: null });
  const [confirmation, setConfirmation] = useState(null);
  const [exec, setExec] = useState({ busy: false, sentence: null, kind: null });
  const inFlight = useRef(false);
  const parsed = proceedsInput(raw);

  function changeProceeds(value) {
    setRaw(value);
    // Changing the amount drops the preview and any confirmation drawn from it.
    setPreview({ status: 'idle', view: null, error: null });
    setConfirmation(null);
    setExec({ busy: false, sentence: null, kind: null });
  }

  async function runPreview(e) {
    e.preventDefault();
    if (parsed.cents == null || preview.status === 'loading') return;
    setPreview({ status: 'loading', view: null, error: null });
    try {
      const res = await client.preview(fund.id, parsed.cents);
      const view = previewView(res);
      if (!view) throw new Error('The preview came back in a shape this page cannot read.');
      setPreview({ status: 'ready', view, error: null });
    } catch (err) {
      setPreview({ status: 'error', view: null, error: err?.message || 'The preview could not be read.' });
    }
  }

  async function execute() {
    if (!confirmation || inFlight.current) return;
    inFlight.current = true;
    setExec({ busy: true, sentence: null, kind: null });
    let result = null; let error = null;
    try {
      result = await client.execute({ fundId: confirmation.fundId, proceedsCents: confirmation.proceedsCents, idempotencyKey: confirmation.key });
    } catch (err) { error = err; }
    inFlight.current = false;
    const out = executeOutcome(result, error);
    if (out.kind === 'receipt') { onExecuted({ ...out.receipt, replayed: out.replayed, lines: confirmation.lines }); return; }
    // A key the Worker says was used for another request means this preview may
    // be stale: drop it, so a new confirmation starts from a fresh preview.
    if (out.kind === 'new_confirmation') { setConfirmation(null); setPreview({ status: 'idle', view: null, error: null }); }
    else setConfirmation((c) => (c ? { ...c, attempts: c.attempts + 1 } : c));
    setExec({ busy: false, sentence: out.sentence, kind: out.kind });
  }

  const v = preview.view;
  return <section className="i6-card if2-composer" data-testid="form-new-distribution">
    <header><h2>New distribution</h2><button type="button" className="if2-row-action" onClick={onCancel} disabled={exec.busy}>Cancel</button></header>
    <form className="if2-composer-fields" onSubmit={runPreview}>
      <label>Proceeds (USD)<input data-testid="input-proceeds" inputMode="decimal" value={raw} onChange={(e) => changeProceeds(e.target.value)} disabled={exec.busy} /></label>
      <button type="submit" data-testid="button-preview" disabled={parsed.cents == null || preview.status === 'loading' || exec.busy}>{preview.status === 'loading' ? 'Previewing…' : 'Preview'}</button>
    </form>
    {parsed.error && <p className="if2-error" role="alert">{parsed.error}</p>}
    <p className="if2-note">Changing the proceeds drops the preview.</p>
    {preview.status === 'error' && <p className="if2-error" role="alert" tabIndex={-1} ref={focusOnMount} data-testid="error-preview">{preview.error}</p>}
    {v && <div data-testid="preview-distribution">
      <div className="if2-stats">
        <Stat label="Basis returned" value={money(v.basis_returned_cents)} note="Capital returned before profit" />
        <Stat label="Profit" value={money(v.profit_cents)} note="Above the capital returned" />
        <Stat testId="stat-carry" label="Carry withheld" value={money(v.carry_withheld_cents)}
          note={`at ${carryPercent(v.carry_rate) ?? 'an unknown rate'}${v.carry_rate_defaulted ? ' · default rate, no carry rate is recorded for this fund' : ''}`} />
        <Stat label="To LPs" value={money(v.to_lps_cents)} note={`${plural(v.lines.length, 'line')} · ${v.type}`} />
      </div>
      {v.carry_rate_defaulted && <p className="if2-warn" data-testid="warn-carry-default">No carry rate is recorded for this fund, so the preview withholds the default rate. Record the fund’s rate before executing if it differs.</p>}
      {v.lines.length > 0 && <div className="if2-table-wrap"><table><thead><tr><th>LP</th><th className="right">Amount</th></tr></thead><tbody>
        {v.lines.map((l) => <tr key={l.lp_id}><td data-label="LP">{l.lp_name}</td><td data-label="Amount" className="right">{money(l.amount_cents)}</td></tr>)}
      </tbody></table></div>}
      {v.unallocated_cents > 0 && <p className="if2-note" data-testid="note-unallocated">{money(v.unallocated_cents)} could not be split evenly and no line receives it (unallocated cents).</p>}
      {v.dropped > 0 && <p className="if2-note">{plural(v.dropped, 'LP')} with no commitment recorded receive no line.</p>}
      {!v.distributable && <p className="if2-error" data-testid="status-not-distributable">Nothing here can be distributed: no LP line would be written.</p>}
      {v.distributable && !confirmation && (executeRefused
        ? <p className="if2-note" data-testid="text-execute-refused">{executeRefused}</p>
        : <button type="button" className="if2-issue" data-testid="button-confirm-distribution"
          onClick={() => { setExec({ busy: false, sentence: null, kind: null }); setConfirmation({ ...newConfirmation(fund.id, v), lines: v.lines.length }); }}>Confirm distribution</button>)}
      {confirmation && <div className="if2-receipt" data-testid="confirm-execute">
        <p>Execute {money(confirmation.proceedsCents)} of proceeds: {money(v.carry_withheld_cents)} carry withheld, {money(v.to_lps_cents)} to LPs on {plural(v.lines.length, 'line')}.</p>
        <p className="if2-note">Execute queues the distribution (returns_distribution job). Rows appear as Pending. No money leaves the platform. You will be asked for a code from your authenticator.</p>
        <button type="button" data-testid="button-execute" disabled={exec.busy} onClick={execute}>{exec.busy ? 'Executing…' : confirmation.attempts > 0 ? 'Execute again' : 'Execute'}</button>
        <button type="button" disabled={exec.busy} onClick={() => { setConfirmation(null); setExec({ busy: false, sentence: null, kind: null }); }}>Back</button>
      </div>}
    </div>}
    {exec.sentence && <p className={exec.kind === 'refused' ? 'if2-error' : 'if2-note'} role="alert" tabIndex={-1} ref={focusOnMount} key={`${exec.kind}:${confirmation?.attempts ?? 'none'}`} data-testid="note-execute">{exec.sentence}</p>}
  </section>;
}

function ReceiptCard({ receipt, onClose }) {
  return <section className="i6-card if2-ledger if2-distribution-receipt" data-testid="card-distribution-receipt">
    <header><h2 tabIndex={-1} ref={focusOnMount}>{receipt.replayed ? 'Already queued' : 'Queued'}</h2><button type="button" className="if2-row-action" onClick={onClose}>Close</button></header>
    <dl className="if2-receipt-facts">
      <div><dt>Receipt</dt><dd data-testid="text-receipt-uid">{receipt.uid}</dd></div>
      <div><dt>Proceeds</dt><dd>{money(receipt.proceeds_cents)}</dd></div>
      <div><dt>Liquidity event</dt><dd>{receipt.liquidity_event_id ?? 'Not recorded'}</dd></div>
      <div><dt>Job</dt><dd>{receipt.job_id ?? 'Not recorded'}{receipt.job_status ? ` · ${receipt.job_status}` : ''}</dd></div>
      <div><dt>Executed</dt><dd>{receipt.executed_at ?? 'Not recorded'}</dd></div>
      <div><dt>LP lines</dt><dd data-testid="text-receipt-lines">Not recorded yet{receipt.lines ? ` · ${plural(receipt.lines, 'line')} previewed` : ''}</dd></div>
    </dl>
    <p className="if2-note">{receipt.replayed ? 'This confirmation was already recorded; nothing was written twice. ' : ''}The job writes the LP lines as Pending. Distributed does not move until a row is marked paid.</p>
  </section>;
}
