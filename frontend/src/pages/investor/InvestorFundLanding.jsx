import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowUpRight, CircleAlert, FileText, RefreshCw } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../../lib/api';
import { fmtCents, fmtMultiple, fmtRate, useFundAnalytics } from '../../lib/fundAnalytics';
import { Unrecorded, Unreadable as SharedUnreadable, WorkerRail } from '../../ui';
import ZoneNav from '../../workspaces/ZoneNav';
import { ZoneHeaderTools } from '../../workspaces/ZoneHeader';
import { bucketForPath } from '../../workspaces/shellConfig';
import './investorFundLanding.css';
import { titleCase as caseLabel } from '../../lib/absence';
import { DISTRIBUTIONS_TODAY, NOT_RECORDED, NO_FUND_TODAY, PERFORMANCE_UNREADABLE, collectedLine, fundZoneHref, lpCommitmentText, performanceFigures } from './investorFundLandingModel';
import { fundPerformanceApi } from '../../lib/api/fundPerformance.js';
import FundOverviewPanel from './FundOverviewParts';
import { CreateFundCard } from './FundTermsForm';
import FundLocked from './FundLocked';
import { FundCrossLine, FundCrumb, useFundArrival } from '../../workspaces/FundOwnership';
import { refreshFundStanding } from '../../hooks/useFundStanding';
import { OWN_FUND_LINE } from '../../lib/fundStandingModel';

const titleCase = (value) => caseLabel(value) || 'Unrecorded';
const callDollars = (call) => call?.amount_cents != null ? Number(call.amount_cents) / 100 : Number(call?.amount);
const date = (value) => value ? String(value).slice(0, 10) : 'Unrecorded';


// A source that could not be read is `unavailable`, and that is not the same
// fact as an empty one. The old load caught every rejection into `[]`, so a
// failed request rendered three positive claims — "No LP records are available
// for this fund", "No capital call notices on record", "0 periods on record" —
// with one small line at the foot of the page as the only clue. `/funds/:id/lps`
// is GP-only (cloudflare-worker/src/routes/funds.ts:407), so a non-GP investor
// took that path reliably. `allSettled` keeps the three sources independent and
// each card now says which of the two it is.
const UNAVAILABLE = Symbol('unavailable');
const unread = (value) => value === UNAVAILABLE;
// D5129 (#5129): the shared Unavailable treatment, with this page's claim.
const Unreadable = ({ what }) => <SharedUnreadable what={what} claim="This is not a claim that none exist." />;

// #6248: NAV, RVPI, TVPI and IRR from the performance read, each its value or Not recorded with
// the Worker's reason; a failed read says it failed and claims nothing.
function Performance({ perf }) {
  const view = performanceFigures(perf);
  return (
    <div className="i6-performance" data-testid="fund-performance-figures" data-state={view.state}>
      {view.state === 'unreadable'
        ? <div data-testid="text-fund-performance-unreadable"><SharedUnreadable what="Fund performance" claim={PERFORMANCE_UNREADABLE} /></div>
        : (
          <dl className="i6-summary-stats">
            {view.figures.map((f) => (
              <div key={f.key} data-testid={`fund-performance-${f.key}`}>
                <dt>{f.label}</dt>
                <dd>{view.state === 'loading' ? <span className="i6-muted">Reading…</span> : f.value ?? <Unrecorded reason={f.reason} reasonVisible>{NOT_RECORDED}</Unrecorded>}</dd>
              </div>
            ))}
          </dl>
        )}
      {view.asOf || view.basis ? <p className="i6-footnote">{view.asOf ? `As of ${view.asOf}. ` : ''}{view.basis || ''}</p> : null}
    </div>
  );
}

function FundDetail({ fund }) {
  const [detail, setDetail] = useState({ lps: null, calls: null, periods: null, perf: null });
  const load = useCallback(() => {
    if (!fund?.id) return;
    setDetail({ lps: null, calls: null, periods: null, perf: null });
    const settle = (p) => p.then((value) => value, () => UNAVAILABLE);
    Promise.all([
      settle(api.fundsLpsList(fund.id).then((r) => r?.items || [])
        .catch(() => api.fundsLpPortal().then((r) => (r?.lps || r?.items || []).filter((lp) => String(lp.fund_id) === String(fund.id))))),
      settle(api.listCapitalCalls().then((r) => {
        // D370: the live ledger (capital.ts GET /calls), which now answers the
        // GP of record with every call on their fund and names each call's
        // `fund_id`. This read `api.capitalCalls`, whose /legalcap route threw
        // on every call, so the fund's calls always read as none.
        if (!Array.isArray(r)) throw new Error('unreadable');
        return r.filter((call) => String(call.fund_id) === String(fund.id));
      })),
      settle(api.fundsReportPeriods(fund.id).then((r) => r?.items || r?.periods || [])),
      // #6248: the same read the performance page draws (D627, D6246 admits the GP of record).
      settle(fundPerformanceApi.read(fund.id).then((r) => { if (!r || typeof r !== 'object') throw new Error('unreadable'); return r; })),
    ]).then(([lps, calls, periods, perf]) => setDetail({ lps, calls, periods, perf: unread(perf) ? 'unreadable' : perf }));
  }, [fund?.id]);
  useEffect(() => { load(); }, [load]);

  const unfunded = Math.max(0, Number(fund.committed_cents || 0) - Number(fund.called_cents || 0));
  // #6232: Called and Collected are two facts; a zone link opens that zone on this fund.
  const collected = collectedLine(fund);
  const zone = (path) => fundZoneHref(path, fund.id);
  const lpRows = Array.isArray(detail.lps) ? detail.lps : [];
  return (
    <>
      <section className="i6-summary" id="summary">
        <div>
          <div className="i6-kicker"><Link to={`/funds/${fund.id}`}>{fund.name}</Link> {fund.vintage_year ? `· ${fund.vintage_year} vintage` : ''}</div>
          <strong className="i6-money" data-testid="text-fund-committed">{fmtCents(fund.committed_cents)}</strong>
          <span className="i6-caption">committed</span>
        </div>
        <dl className="i6-summary-stats">
          <div><dt>Called</dt><dd>{fmtCents(fund.called_cents)}</dd></div>
          <div><dt>Collected</dt><dd data-testid="text-fund-collected">{collected.value ?? <Unrecorded>{NOT_RECORDED}</Unrecorded>}</dd></div>
          <div><dt>Deployed</dt><dd>{fmtCents(fund.deployed_cents)}</dd></div>
          <div><dt>DPI</dt><dd>{fmtMultiple(fund.dpi) || <Unrecorded />}</dd></div>
        </dl>
        <Performance perf={detail.perf} />
        <p>Every recorded amount originates in this fund’s operating record. Expense accruals are not recorded on Axal.</p>
        {/* #6245: NAV and the multiples are read on Fund performance, from recorded marks and cash flows. */}
        <Link to="/funds/performance" className="i6-perf-link" data-testid="link-fund-performance">Open fund performance <ArrowUpRight size={12} /></Link>
      </section>

      <div className="i6-grid">
        <section className="i6-card i6-registry" id="lps">
          <header><div><h2>LP registry</h2><span>{fund.lp_count == null ? <Unrecorded>LP count not recorded</Unrecorded> : `${fund.lp_count} LPs`} · record status below</span></div><Link to={zone('/funds/lps')} data-testid="link-fund-lps"><ArrowUpRight size={15} /></Link></header>
          {detail.lps === null ? <div className="i6-skeleton" /> : unread(detail.lps) ? <Unreadable what="The LP register" /> : lpRows.length === 0 ? <p className="i6-empty">No LP records are available for this fund.</p> : (
            <table><thead><tr><th>LP</th><th className="right">Committed</th><th>LPA</th></tr></thead><tbody>
              {lpRows.slice(0, 8).map((lp) => <tr key={lp.id}><td>{lp.name || lp.email || `LP #${lp.id}`}</td><td className="right">{lpCommitmentText(lp) ?? <Unrecorded>{NOT_RECORDED}</Unrecorded>}</td><td><span className={lp.lpa_signed ? 'i6-ok' : 'i6-alert'}>{lp.lpa_signed ? 'LPA signed' : 'LPA unsigned'}</span></td></tr>)}
            </tbody></table>
          )}
          <p className="i6-footnote">Each LP record is the source for its commitment and capital-account movements.</p>
        </section>

        <section className="i6-card i6-movements" id="movements">
          <header><div><h2>Capital calls &amp; distributions</h2><span>Recorded notices and payment status</span></div><Link to={zone('/funds/calls')} data-testid="link-fund-calls"><ArrowUpRight size={15} /></Link></header>
          <div className="i6-manual"><span>Schedule basis</span><p>Each call's lines, receipts and wire trail are in the capital-call ledger, where a call is issued and a receipt recorded. This overview does not draft or send notices.</p><Link to={zone('/funds/calls')} data-testid="link-review-call-ledger">Open capital-call ledger</Link></div>
          {detail.calls === null ? <div className="i6-skeleton" /> : unread(detail.calls) ? <Unreadable what="The capital-call ledger" /> : detail.calls.length === 0 ? <p className="i6-empty">No capital call notices on record for this fund.</p> : <ul className="i6-call-list">
            {detail.calls.slice(0, 5).map((call) => <li key={call.id}><strong>{fmtCents(Math.round(callDollars(call) * 100))}</strong><span>{date(call.due_date || call.created_at)}</span><em className={`i6-${call.status === 'paid' ? 'ok' : 'alert'}`}>{titleCase(call.status || 'pending')}</em></li>)}
          </ul>}
          <p className="i6-footnote" data-testid="text-distributions-today">{DISTRIBUTIONS_TODAY}</p>
          <Link to={zone('/funds/distributions')} data-testid="link-fund-distributions">Open distributions</Link>
        </section>

        <section className="i6-card i6-accounting" id="accounting">
          <header><div><h2>Fund accounting</h2><span>Contracted terms and capital accounts</span></div><Link to={zone('/funds/ledger')} data-testid="link-fund-ledger"><ArrowUpRight size={15} /></Link></header>
          <div className="i6-manual"><span>Ledger basis</span><p>Capital accounts and contracted terms are recorded here. Axal offers no period close, reconciliation or journal export.</p></div>
          <dl className="i6-ledger">
            <div><dt>Commitments</dt><dd>{fmtCents(fund.committed_cents)}</dd></div><div><dt>Called</dt><dd>{fmtCents(fund.called_cents)}</dd></div><div><dt>Collected</dt><dd>{collected.value ?? <Unrecorded>{NOT_RECORDED}</Unrecorded>}</dd></div><div><dt>Unfunded</dt><dd>{fmtCents(unfunded)}</dd></div><div><dt>Distributed</dt><dd>{fmtCents(fund.distributed_cents)}</dd></div><div><dt>Management fee</dt><dd>{fmtRate(fund.management_fee) || <Unrecorded />}</dd></div><div><dt>Accrued expenses</dt><dd><Unrecorded>Unavailable</Unrecorded></dd></div>
          </dl>
          {collected.reason && <p className="i6-footnote" data-testid="text-collected-reason">Collected: {NOT_RECORDED}. {collected.reason}</p>}
        </section>

        <section className="i6-card i6-reporting" id="reporting">
          <header><div><h2>LP reporting</h2><span>{detail.periods === null ? 'Checking issued periods' : unread(detail.periods) ? 'Issued periods unavailable' : `${detail.periods.length} period${detail.periods.length === 1 ? '' : 's'} on record`}</span></div><Link to={zone('/funds/reporting')} data-testid="link-fund-reporting"><ArrowUpRight size={15} /></Link></header>
          <div className="i6-manual"><span>Report control</span><p>This landing page never represents a draft as delivered.</p></div>
          {unread(detail.periods) && <Unreadable what="The reporting archive" />}
          {Array.isArray(detail.periods) && detail.periods.length > 0 && <ul className="i6-periods">{detail.periods.slice(0, 3).map((period) => <li key={period.id || period.period}><FileText size={13} />{period.period || period.label || `Period ${period.id}`}<span>{period.issued_at ? `Issued ${date(period.issued_at)}` : 'Draft'}</span></li>)}</ul>}
        </section>
      </div>
    </>
  );
}

function EmptyFundDetail({ onCreated }) {
  return (
    <>
      {/* #6235 (FV1b): the GP of record creates their own fund here. */}
      <CreateFundCard onCreated={onCreated} />
      <section className="i6-summary i6-summary-empty">
        <div>
          <div className="i6-kicker">No fund recorded yet</div>
          <strong className="i6-money">Not recorded</strong>
          <span className="i6-caption">committed</span>
        </div>
        <dl className="i6-summary-stats">
          {['Called', 'Deployed', 'DPI', 'RVPI · on NAV'].map((label) => (
            <div key={label}><dt>{label}</dt><dd><Unrecorded /></dd></div>
          ))}
        </dl>
        <p data-testid="text-no-fund-today">{NO_FUND_TODAY}</p>
        <p>Your own LP seat, if you hold one, is never here: it is in <Link to="/spinout-lab/investor-workspace">Axal VC Fund</Link>.</p>
      </section>
      <div className="i6-grid">
        {[
          ['lps', 'LP registry', 'No LP records are available until a fund is recorded.', '/funds/lps'],
          ['movements', 'Capital calls & distributions', 'No capital movements are available until a fund is recorded.', '/funds/calls'],
          ['accounting', 'Fund accounting', 'No capital accounts or contracted terms are available.', '/funds/ledger'],
          ['reporting', 'LP reporting', 'No issued reporting periods are available.', '/funds/reporting'],
        ].map(([id, title, copy, to]) => (
          <section className="i6-card" id={id} key={id}>
            <header>
              <div><h2>{title}</h2><span>Awaiting a fund record</span></div>
              <Link to={to} aria-label={`Open ${title}`}><ArrowUpRight size={15} /></Link>
            </header>
            <p className="i6-empty">{copy}</p>
          </section>
        ))}
      </div>
    </>
  );
}

export default function InvestorFundLanding({ fundUnlocked, embedded = false }) {
  const { items, loading, error, reload } = useFundAnalytics();
  // #6232: `?fund=` chooses the fund on load, and choosing one writes it back, so a
  // reload, a shared link and the zone row all keep it.
  const [params, setParams] = useSearchParams();
  const fundId = params.get('fund') || '';
  const setFundId = (id) => { const next = new URLSearchParams(params); next.set('fund', String(id)); setParams(next, { replace: true }); };
  const [detailKey, setDetailKey] = useState(0);
  const root = useFundArrival();
  const bucket = bucketForPath('investor', '/funds');
  const active = useMemo(() => items.find((fund) => String(fund.id) === String(fundId)) || items[0], [fundId, items]);
  const refresh = () => {
    reload();
    refreshFundStanding();
    setDetailKey((value) => value + 1);
  };
  // D6233 (#6233, FV2): the one locked Fund surface, the same one every Fund zone draws.
  if (!fundUnlocked) return <FundLocked zone="overview" />;

  const body = loading
    ? <div className="i6-loading"><i /><i /><i /></div>
    : error
      ? <div className="i6-error" role="status"><CircleAlert size={16} aria-hidden="true" /><span><b>Your fund records could not be read.</b> This is not a claim that you run no fund. Nothing is created until they read.</span><button onClick={refresh} type="button">Retry</button></div>
      : items.length === 0
        ? <EmptyFundDetail onCreated={(fund) => { setFundId(fund.id); refresh(); }} />
        : (
          <>
            <div className="i6-fund-switcher">
              <label htmlFor="fund-select">Fund record</label>
              <select id="fund-select" value={active?.id || ''} onChange={(event) => setFundId(event.target.value)} data-testid="select-active-fund">
                {items.map((fund) => <option key={fund.id} value={fund.id}>{fund.name}</option>)}
              </select>
              <span>{titleCase(active.status)}</span>
            </div>
            {/* #6234: IF0's tiles, quarterly chart and pack gaps (FundOverviewParts.jsx). */}
            <FundOverviewPanel key={`overview-${active.id}-${detailKey}`} fund={active} />
            <FundDetail key={`${active.id}-${detailKey}`} fund={active} />
          </>
        );

  // `embedded` is set when a WorkspaceShell is already drawing the heading, the
  // zone row and the rail — on /funds/lps and its three siblings. Rendering
  // them again there is the doubled-chrome bug, so the page contributes only
  // its body.
  if (embedded) return <div className="i6-main i6-embedded">{body}</div>;

  return (
    <main ref={root} className="i6-fund" data-testid="investor-fund-landing">
      <div className="i6-main">
        <header className="i6-header">
          <div>
            {/* D8683 (#8683, LPV-3 B): the row's own words, whose fund it is, and the way to the reader's own LP seat. */}
            <FundCrumb label="My fund" current="Overview" />
            <h1>My fund</h1>
            <p>{OWN_FUND_LINE}</p>
            <FundCrossLine from="own" />
          </div>
          {/* D1424 (#3700): the root has no primary; Ask stays gated (ProfileHeaderAsk). */}
          <ZoneHeaderTools role="investor" />
          {/* Four real links. This row was `<a href="#lps">` and three more —
              in-page anchors that scrolled and never opened /funds/lps,
              /funds/calls, /funds/ledger or /funds/reporting, which were
              therefore reachable from no control in the product. ZoneNav is
              the component that exists so this cannot be hand-rolled again. */}
          <ZoneNav bucket={bucket} role="investor" activeSlug={null} className="mt-3" carry={active?.id != null ? { fund: active.id } : null} />
        </header>
        {body}
      </div>
      <WorkerRail
        workspace="Fund"
        role="investor"
        className="i6-rail"
        stance="Manual"
        note="Tables, schedules and source records work without AI assistance. No letters, packs or models are drafted here."
        coverage={[
          items.length ? `${items.length} fund record${items.length === 1 ? '' : 's'} readable` : 'No fund record readable',
        ]}
        coverageNote="Open a detailed workspace to review the underlying LP record, notice or issued period."
        unavailable={[[
          'Drafting and modelling',
          'A figure that is not recorded says why. Nothing on this page proposes a letter, a pack or a projected figure.',
        ]]}
        action={(
          <button type="button" onClick={refresh} disabled={loading} data-testid="button-refresh-fund-landing">
            <RefreshCw size={13} className={loading ? 'i6-spin' : ''} /> Refresh records
          </button>
        )}
      />
    </main>
  );
}
