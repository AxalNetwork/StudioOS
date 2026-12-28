import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AlertCircle, RefreshCw } from 'lucide-react';
import { Sheet, WorkerRail } from '../../ui';
import ZoneHeader from '../../workspaces/ZoneHeader';
import { ZonePrimaryScope } from '../../workspaces/ZoneActions';
import { api } from '../../lib/api';
import './investorFundLanding.css';
import './investorFundLPs.css';
import ZoneToolbar from '../../workspaces/ZoneToolbar';
import { investorZoneActions } from '../../workspaces/investorZoneActions';
import { investorZoneFilters } from '../../workspaces/investorZoneFilters';
import { titleCase as caseLabel } from '../../lib/absence';
import { useManagedFund, FundPicker } from './managedFund';
import { LP_TYPES, LP_TYPE_LABELS, COMM_KIND_LABELS, lpTypeLabel, typeChips, matchesType } from './fundLpCommsModel';
import LpRecordDrawer from './InvestorFundLpRecord';
import { lpParam, lpCommitmentDollars, lpPaidDollars, registerMoney, lpFigures, lpSummaryBlocked, LP_SUMMARY_NOTHING } from './fundLpRecordModel';
import ZoneDraft from '../../workspaces/ZoneDraft';

const titleCase = (value) => caseLabel(value) || 'Unrecorded';
// D6242: the register's figures are `fundLpRecordModel`'s, so Eadwyn's LP summary quotes the same strings.
const lpCommitment = lpCommitmentDollars;
const lpPaid = lpPaidDollars;
const money = registerMoney;
const date = (value) => value ? String(value).slice(0, 10) : 'Unrecorded';

export default function InvestorFundLPs() {
  // D371: the fund is one the caller operates (`can_manage`), chosen by
  // `?fund=`, never `items[0]` of a list that also carries LP-only funds.
  const managed = useManagedFund();
  const [state, setState] = useState({ loading: true, fund: null, rows: null, error: null });
  const [filter, setFilter] = useState('all');
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState({ name: '', email: '', commitment: '' });
  const [saving, setSaving] = useState(false);
  const [addError, setAddError] = useState('');
  const [typeError, setTypeError] = useState('');
  const [comms, setComms] = useState({ status: 'loading', data: null });
  // D6236: `?lp=<id>` opens that LP's record over the register; closing drops it.
  const [params, setParams] = useSearchParams();
  const openLpId = lpParam(params.get('lp'));
  const openLp = (id) => { const next = new URLSearchParams(params); next.set('lp', String(id)); setParams(next); };
  const closeLp = () => { const next = new URLSearchParams(params); next.delete('lp'); setParams(next); };

  const loadComms = useCallback((fundId) => {
    setComms({ status: 'loading', data: null });
    api.fundsCommsList(fundId)
      .then((data) => setComms({ status: 'ready', data }))
      .catch(() => setComms({ status: 'unreadable', data: null }));
  }, []);

  const load = useCallback(async () => {
    if (managed.loading) { setState({ loading: true, fund: null, rows: null, error: null }); return; }
    if (managed.error) { setState({ loading: false, fund: null, rows: null, error: managed.error }); return; }
    if (!managed.fund) {
      setState({ loading: false, fund: null, rows: null, error: 'You are not the general partner of record for any fund, so there is no LP register to open.' });
      return;
    }
    setState({ loading: true, fund: managed.fund, rows: null, error: null });
    // D553: the comms log is its own read, so a failed log never blanks the register.
    loadComms(managed.fund.id);
    try {
      const result = await api.fundsLpsList(managed.fund.id);
      setState({ loading: false, fund: managed.fund, rows: result?.items || [], error: null });
    } catch (error) {
      setState({ loading: false, fund: managed.fund, rows: null, error: error?.message || 'The LP register is unavailable for this fund.' });
    }
  }, [managed.loading, managed.error, managed.fund, loadComms]);

  // D553: set or clear one LP's type. The register re-reads it, so the cell
  // shows what was stored, not what was picked.
  async function setLpType(lp, value) {
    if (!state.fund?.id) return;
    setTypeError('');
    try {
      await api.fundsSetLpType(state.fund.id, lp.id, value || null);
      await load();
    } catch (cause) {
      setTypeError(cause?.message || 'The LP type could not be saved.');
    }
  }

  useEffect(() => { load(); }, [load]);
  const refresh = () => (managed.error ? managed.reload() : load());

  /**
   * ADD LP — the screen the registry's reason said was missing.
   *
   * `POST /api/funds/:id/lps` inserts a real `limited_partners` row and the
   * register below reads it straight back, so this is the whole of what was
   * absent. `requireFundGp` gates it: institutional tier AND the GP of record
   * for this fund. With no readable fund there is no id to post to, so the
   * control is disabled with that as its reason rather than posting into a 404.
   *
   * NO `user_id`. An LP is often an institution with no platform login, and the
   * commitment is recorded against a name and an email. Requiring an account
   * would make the register unable to describe most real funds; those two
   * columns are what the table carries for exactly this case.
   */
  const addLp = useMemo(() => {
    if (!state.fund?.id) {
      return {
        onClick: () => {},
        disabled: true,
        title: state.error
          ? 'No fund register is readable, so there is no fund to add an LP to.'
          : 'Waiting for a fund record.',
      };
    }
    return { onClick: () => { setAddError(''); setAdding(true); }, busy: saving };
  }, [state.fund, state.error, saving]);

  // #6232: the zone row's Comms log op scrolls to the log card on this page.
  const commsLog = () => document.getElementById('comms-log')?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });

  async function submitLp(event) {
    event.preventDefault();
    if (!state.fund?.id) return;
    const commitment = Number(draft.commitment);
    if (!draft.name.trim() && !draft.email.trim()) {
      setAddError('An LP needs a name or an email — without one the register cannot identify the row.');
      return;
    }
    if (!Number.isFinite(commitment) || commitment < 0) {
      setAddError('The commitment must be a number.');
      return;
    }
    setSaving(true); setAddError('');
    try {
      await api.fundsAddLpV2(state.fund.id, {
        name: draft.name.trim() || null,
        email: draft.email.trim() || null,
        commitment_amount: commitment,
        status: 'committed',
      });
      setDraft({ name: '', email: '', commitment: '' });
      setAdding(false);
      await load();
    } catch (cause) {
      setAddError(cause?.message || 'The LP could not be added.');
    } finally { setSaving(false); }
  }

  const rows = state.rows || [];
  // D553: the type is `lp_type` (migration 387), a closed set. A row with none
  // is its own chip, "Type not recorded", never folded into a guessed type.
  const types = useMemo(() => typeChips(rows), [rows]);
  const visible = filter === 'all' ? rows : filter === 'behind' ? rows.filter((row) => {
    const commitment = lpCommitment(row);
    const paid = lpPaid(row);
    return commitment != null && paid != null && paid < commitment;
  }) : filter === 'kyc' ? rows.filter((row) => ['pending', 'in_review', 'unverified'].includes(String(row.kyc_status || row.kyc || '').toLowerCase())) : rows.filter((row) => matchesType(row, filter));
  // No `|| 0` on a figure: a row with no recorded commitment makes the total
  // unknowable rather than smaller, and is left out of "largest" rather than
  // counted as zero.
  const commitments = rows.map(lpCommitment);
  const totalCommitted = commitments.every((v) => v != null && Number.isFinite(v))
    ? commitments.reduce((sum, v) => sum + v, 0) : null;
  const recordedCommitments = commitments.filter((v) => v != null && Number.isFinite(v));
  const largest = recordedCommitments.length ? Math.max(...recordedCommitments) : null;
  const kycOutstanding = rows.filter((row) => ['pending', 'in_review', 'unverified'].includes(String(row.kyc_status || row.kyc || '').toLowerCase())).length;

  return <ZonePrimaryScope><div className="i6-fund ip1-fund-shell"><main className="i6-main ip1-fund-main" data-testid="investor-fund-lps">
    <ZoneHeader family="i6" bucketPath="/funds" activeSlug="lps" crumb="LPs" title="LP registry" intro={`${managed.fund?.name ? `The LPs of ${managed.fund.name}, the fund you run. ` : ''}Registry, KYC state, documents and comms log.`}
      refresh={<button className="i6-refresh" type="button" onClick={refresh} disabled={state.loading} aria-label="Refresh LP register"><RefreshCw size={14} className={state.loading ? 'i6-spin' : ''} /></button>} />
    <FundPicker funds={managed.funds} fund={managed.fund} onSelect={managed.select} />
    {/* The canvas's one row: `All LPs / Behind / KYC pending / By type` on the
        left, the ops on the right. Not one predicate moved — `visible` above
        still answers all four, and `By type` is still the same `types` memo,
        now declared as the dynamic group it always was so an account with no
        typed LP says so instead of showing three chips and nothing else. */}
    <ZoneToolbar
      role="investor"
      filters={investorZoneFilters('funds/lps', { value: filter, onChange: setFilter, dynamic: { types } })}
      actions={investorZoneActions('funds/lps', { handlers: { addLp, commsLog }, view: { scope: state.fund?.name, header: ['LP', 'Type', 'Commitment', 'Paid to date', 'State', 'KYC'], rows: visible, cells: (lp) => [lp.name || lp.email, lpTypeLabel(lp) || 'Not recorded', lpCommitment(lp), lpPaid(lp), lp.status, lp.kyc_status || lp.kyc] } })}
      className="mb-3"
    />
    {adding && <form className="ip1-fund-add" onSubmit={submitLp} data-testid="form-add-lp">
      <div><label htmlFor="add-lp-name">LP name</label><input id="add-lp-name" data-testid="input-add-lp-name" value={draft.name} onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))} placeholder="Institution or person" /></div>
      <div><label htmlFor="add-lp-email">Email</label><input id="add-lp-email" data-testid="input-add-lp-email" type="email" value={draft.email} onChange={(e) => setDraft((d) => ({ ...d, email: e.target.value }))} placeholder="Optional if a name is given" /></div>
      <div><label htmlFor="add-lp-commitment">Commitment (USD)</label><input id="add-lp-commitment" data-testid="input-add-lp-commitment" type="number" min="0" step="any" value={draft.commitment} onChange={(e) => setDraft((d) => ({ ...d, commitment: e.target.value }))} required /></div>
      <div className="ip1-fund-add-actions">
        <button type="submit" data-testid="button-add-lp-save" disabled={saving}>{saving ? 'Adding…' : 'Add LP'}</button>
        <button type="button" data-testid="button-add-lp-cancel" onClick={() => { setAdding(false); setAddError(''); }}>Cancel</button>
      </div>
      {/* Said where the commitment is typed, because it is the figure a reader
          would otherwise assume is money received. `invested_amount` defaults
          to 0 and only a recorded payment moves it. */}
      <p className="ip1-fund-add-note" role={addError ? 'alert' : undefined} data-testid={addError ? 'status-add-lp-error' : 'note-add-lp'}>
        {addError || 'A commitment is what the LP has agreed to, not what they have paid. Paid-to-date stays at zero until a payment is recorded.'}
      </p>
    </form>}
    {state.error && <div className="i6-load-error ip1-fund-unavailable" data-testid="status-fund-lps-unavailable"><AlertCircle size={14} /> <span>LP registry unavailable. No LP count, commitment, payment, KYC, or delinquency claim is being made. <small>{state.error}</small></span></div>}
    <section className="i6-summary ip1-fund-summary"><div><div className="i6-kicker">{state.fund?.name || 'Fund record unavailable'}</div><strong className="i6-money">{state.error ? 'Unavailable' : money(totalCommitted)}</strong><span className="i6-caption">committed</span></div><dl className="i6-summary-stats"><div><dt>LPs</dt><dd>{state.error ? 'Unavailable' : rows.length}</dd></div><div><dt>Largest position</dt><dd>{state.error ? 'Unavailable' : money(largest)}</dd></div><div><dt>KYC outstanding</dt><dd>{state.error ? 'Unavailable' : kycOutstanding}</dd></div></dl><p>Figures appear only when a fund record and its authorized LP register are available. Share of fund is computed from returned commitment rows.</p></section>
    <section className="i6-card i6-registry ip1-fund-registry"><header><div><h2>LP register</h2><span>{state.error ? 'Register source unavailable' : `${visible.length} of ${rows.length} records`}</span></div><span>Type is the one editable column</span></header>{state.loading ? <div className="i6-skeleton" /> : state.error ? <div className="i6-empty"><AlertCircle size={16} /> The detailed LP register cannot be displayed without an accessible fund source.</div> : rows.length === 0 ? <div className="i6-empty">No LP records are available for this fund.</div> : visible.length === 0 ? <div className="i6-empty">No LP records match this filter.</div> : <div className="ip1-fund-table-wrap"><table><thead><tr><th>LP</th><th>Type</th><th>Commitment</th><th>Share</th><th>Paid to date</th><th>State</th><th>KYC</th></tr></thead><tbody>{visible.map((lp) => { const commitment = lpCommitment(lp); const paid = lpPaid(lp); const status = lp.status || (commitment != null && paid != null && paid >= commitment ? 'Paid' : 'Unrecorded'); const kyc = lp.account_user_id == null && !lp.kyc ? 'No account' : lp.kyc_status || lp.kyc || 'Unrecorded'; return <tr key={lp.id || lp.uid || lp.email}><td><button type="button" className="ip1-lp-open" onClick={() => openLp(lp.id)} data-testid={`button-open-lp-${lp.id}`} aria-label={`Open the record of ${lp.name || lp.email || `LP #${lp.id}`}`}><strong>{lp.name || lp.email || `LP #${lp.id}`}</strong><small>{lp.joined_at ? `Joined ${date(lp.joined_at)}` : 'Open the LP record'}</small></button></td><td data-label="Type"><LpTypeCell lp={lp} onChange={setLpType} /></td><td data-label="Commitment">{money(commitment)}</td><td data-label="Share">{commitment && totalCommitted ? `${((commitment / totalCommitted) * 100).toFixed(1)}%` : 'Unavailable'}</td><td data-label="Paid to date">{money(paid)}</td><td data-label="State"><span className={`ip1-fund-pill ${String(status).toLowerCase()}`}>{titleCase(status)}</span></td><td data-label="KYC"><span className={`ip1-fund-pill ${String(kyc).toLowerCase()}`}>{titleCase(kyc)}</span></td></tr>; })}</tbody></table></div>}{typeError && <p className="i6-footnote" role="alert" data-testid="status-lp-type-error">{typeError}</p>}<p className="i6-footnote">An LP with no platform account has no KYC record; that reads "No account", never pending. An LP nobody has typed reads "Not recorded". This register does not send communications or change KYC/LPA records.</p></section>
    <CommsLog comms={comms} onRetry={load} />
    {openLpId != null && state.fund && !state.loading && !state.error && <LpRecordSlot fund={state.fund} lp={rows.find((r) => Number(r.id) === openLpId) || null} lpId={openLpId} totalCommitted={totalCommitted} onClose={closeLp} onLogged={() => loadComms(state.fund.id)} />}
    <footer className="i6-footnote ip1-fund-boundary">Fund source-preserved · Add LP and an LP's type are the writes on this page; Summarise this LP keeps a draft for you alone and sends nothing.</footer>
  </main><WorkerRail
    workspace="Fund"
    role="investor"
    className="i6-rail"
    stance={"LP register"}
    note={"The register is kept tied to its source rows. Add LP writes a commitment and the type cell writes an LP's type; nothing here sends a communication or changes a KYC/LPA record. The comms log lists what a GP logged as sent, with no message body."}
    coverage={[
        state.error ? 'LP register unavailable' : `${rows.length} LP record${rows.length === 1 ? '' : 's'} readable`,
      ]}
    coverageNote={'Only an authorized fund register can support commitment, paid-to-date, share or KYC figures.'}
    unavailable={[
        ['Missing fund and KYC fields', 'They stay unavailable. No letter, call or record is generated to fill one in.'],
      ]}
  /></div></ZonePrimaryScope>;
}
/**
 * D6236: the drawer for `?lp=<id>`, with the register row's own figures. An id
 * that is not on this fund's register says so, in the same sheet.
 */
export function LpRecordSlot({ fund, lp, lpId, totalCommitted, onClose, onLogged }) {
  if (!lp) {
    return <Sheet label="LP record" eyebrow="LP record" title={`LP #${lpId}`} testId="lp-record" onClose={onClose} width={480}>
      <p className="lpr-empty" style={{ padding: '16px 20px' }} data-testid="lp-record-missing">No LP with this id is on this fund's register.</p>
    </Sheet>;
  }
  return <LpRecordDrawer fund={fund} lp={lp} figures={lpFigures(lp, totalCommitted)} onClose={onClose} onLogged={onLogged}
    proposal={({ ledger, comms }) => <LpSummaryBand fund={fund} lp={lp} ledger={ledger} comms={comms} />} />;
}

/**
 * D6242 (#6242): "Summarise this LP", Eadwyn's `funds/lps` surface over this
 * one LP (`<fund>:<lp>`), read from the same register row, ledger lines,
 * receipts and comms log the drawer shows, and nothing else. It stores a
 * draft for the GP alone; Accept keeps it, and nothing is sent or written to
 * the fund. It does not run while the drawer's reads are out or failed, or
 * over an LP with nothing recorded.
 */
export function LpSummaryBand({ fund, lp, ledger, comms }) {
  return <div className="lpr-card" data-testid="lp-record-summary">
    <ZoneDraft
      surface="funds/lps"
      scopeKey={`${fund.id}:${lp.id}`}
      railOption="draft:lp-summary"
      scoped
      stateWords
      accent="indigo"
      label="Proposal · a summary of this LP"
      run="Summarise this LP"
      accept="Keep summary"
      empty="Where this LP stands: their commitment, each call line and receipt, and what was logged as sent to them, as this record shows it."
      nothingToDraft={LP_SUMMARY_NOTHING}
      blocked={lpSummaryBlocked(lp, ledger, comms)}
      foot="For you alone. Nothing is sent, and no fund record changes."
    />
  </div>;
}

/** D553: an LP's type, editable by the GP. None recorded reads "Not recorded". */
export function LpTypeCell({ lp, onChange }) {
  const label = lpTypeLabel(lp);
  return <label className="ip1-fund-type">
    <span className={label ? '' : 'ip1-fund-nr'} data-testid={`text-lp-type-${lp.id}`}>{label || 'Not recorded'}</span>
    <select aria-label={`Type of ${lp.name || lp.email || `LP #${lp.id}`}`} data-testid={`select-lp-type-${lp.id}`} value={lp.lp_type || ''} onChange={(e) => onChange(lp, e.target.value)}>
      <option value="">Not recorded</option>
      {LP_TYPES.map((t) => <option key={t} value={t}>{LP_TYPE_LABELS[t]}</option>)}
    </select>
  </label>;
}

/**
 * D553: the comms log — what was logged as sent to which LP, and when. It is a
 * record a GP writes ("Log as sent" on a call line), not a mailbox: it holds
 * no message body, and nothing on this page sends anything.
 */
export function CommsLog({ comms, onRetry }) {
  const items = comms.data?.items || [];
  return <section className="i6-card ip1-fund-registry" id="comms-log" data-testid="card-comms-log"><header><div><h2>Comms log</h2><span>What was logged as sent to each LP, and when. Subjects only: no message body is kept.</span></div><span>{comms.status === 'ready' ? `${items.length} entr${items.length === 1 ? 'y' : 'ies'}` : ''}</span></header>
    {comms.status === 'loading' ? <div className="i6-skeleton" /> : comms.status === 'unreadable'
      ? <div className="i6-empty" role="alert" data-testid="status-comms-unreadable"><AlertCircle size={16} /> The comms log could not be read. This is not a claim that nothing was sent. <button type="button" onClick={onRetry}>Retry</button></div>
      : items.length === 0 ? <div className="i6-empty" data-testid="status-comms-empty">Nothing has been logged as sent on this fund.</div>
        : <div className="ip1-fund-table-wrap"><table><thead><tr><th>Sent</th><th>LP</th><th>Kind</th><th>Subject</th><th>Call line</th><th>Logged by</th></tr></thead><tbody>
          {items.map((m) => <tr key={m.id} data-testid={`row-comm-${m.id}`}><td data-label="Sent">{date(m.sent_at)}</td><td data-label="LP">{m.lp_name || m.lp_email || `LP #${m.lp_id}`}</td><td data-label="Kind">{COMM_KIND_LABELS[m.kind] || m.kind}</td><td data-label="Subject">{m.subject}</td><td data-label="Call line">{m.capital_call_id ? `Line #${m.capital_call_id}` : 'None'}</td><td data-label="Logged by">{m.logged_by_name || 'Not recorded'}</td></tr>)}
        </tbody></table></div>}
    {comms.data?.truncated && <p className="i6-footnote">Only the newest entries are shown.</p>}
  </section>;
}
