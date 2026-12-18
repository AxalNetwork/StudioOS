import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ShieldCheck, Sparkles } from 'lucide-react';
import { api } from '../../../lib/api';
import { securityReportsApi } from '../../../lib/api/trustContent.js';
import { Lightbox, RailFrame } from '../../../ui';
import { usePhoneWidth } from '../../../ui/phone/usePhoneWidth.js';
import ReportDetail, { ReportStatus } from './ReportDetail.jsx';
import ReportMoveDialog from './ReportMoveDialog.jsx';
import { useReportInbox } from './useReportInbox.js';
import { olderOpenReports, REPORT_LABELS, reportAge, reportCounts, reportDate } from './reportInboxModel.js';
import { button, card, link, notice, primary, problem } from './reportInboxStyles.js';

const filters = { all: 'All', ...REPORT_LABELS };

function ReportList({ items, read, filter, selected, onSelect }) {
  function open(event, uid) {
    onSelect(uid, event.currentTarget);
  }
  const age = (item) => {
    const filed = reportAge(item.created_at, read.observedAt);
    return filed ? filed + ' ago' : 'Filed time not recorded';
  };
  return (
    <div data-testid="security-report-list" className={card}>
      <table className="hidden w-full table-fixed text-left text-sm lg:table">
        <caption className="sr-only">{filters[filter]} security reports</caption>
        <thead className="border-b border-axal-hairline text-xs text-axal-muted dark:border-gray-800 dark:text-gray-400">
          <tr>{['Status', 'Affected', 'Filed · UTC', 'Reporter', 'Last changed · UTC'].map((column) => <th key={column} scope="col" className="p-2">{column}</th>)}</tr>
        </thead>
        <tbody className="divide-y divide-axal-hairline dark:divide-gray-800">
          {items.map((item) => (
            <tr key={item.uid} className={selected === item.uid ? 'bg-violet-50 dark:bg-violet-950/40' : undefined}>
              <td className="p-2"><ReportStatus status={item.status} /></td>
              <td className="break-words p-2">
                <button type="button" data-report-uid={item.uid} className={link + ' min-h-11 text-left'} onClick={(e) => open(e, item.uid)} aria-pressed={selected === item.uid}>
                  {item.affected}
                </button>
                {item.unreadable && <p className="text-xs">Text unreadable</p>}
              </td>
              <td className="break-words p-2">{reportDate(item.created_at) || 'Not recorded'}<p className="text-xs text-axal-muted dark:text-gray-400">{age(item)}</p></td>
              <td className="break-words p-2">{item.reporter?.name || 'Not recorded'}</td>
              <td className="break-words p-2">{reportDate(item.updated_at) || 'Not recorded'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <ul className="divide-y divide-axal-hairline dark:divide-gray-800 lg:hidden" aria-label={filters[filter] + ' security reports'}>
        {items.map((item) => (
          <li key={item.uid}>
            <button type="button" data-report-uid={item.uid} className="block min-h-12 w-full space-y-2 rounded-lg p-3 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-violet-600"
              onClick={(e) => open(e, item.uid)} aria-pressed={selected === item.uid}>
              <span className="block break-words font-semibold">{item.affected}</span>
              <span className="flex flex-wrap items-center justify-between gap-2 text-xs"><ReportStatus status={item.status} /> <span>{age(item)}</span></span>
              <span className="block break-words text-xs text-axal-muted dark:text-gray-400">{item.reporter?.name || 'Reporter not recorded'}</span>
              {item.unreadable && <span className="block text-xs">Text unreadable</span>}
            </button>
          </li>
        ))}
      </ul>
      <p className="border-t border-axal-hairline p-3 text-xs text-axal-muted dark:border-gray-800 dark:text-gray-400">
        {read.complete ? 'All reports are listed. The list holds up to 500.' : 'Showing the first 500 reports, open ones first.'}
      </p>
    </div>
  );
}

function ReportProposalRail({ count, onReview }) {
  return (
    <aside aria-label="Eadwyn" className="p-4 text-sm">
      <h2 className="flex items-center gap-2 font-bold"><Sparkles size={15} aria-hidden="true" /> Eadwyn</h2>
      <p className="mt-2 text-axal-muted dark:text-gray-400">Reads status and filed time on this page.</p>
      {count > 0 && <button type="button" className={button + ' mt-3'} onClick={onReview}>Review acknowledgement proposal</button>}
    </aside>
  );
}

export default function SecurityReportsPage({ branchRefused = false, reports = securityReportsApi, verify = api.stepUp }) {
  return branchRefused ? (
    <section className="p-4" aria-label="Security reports" data-testid="branch-security-reports-refused">
      <p role="status">Security reports are kept at Axal VC HQ only.</p>
    </section>
  ) : <ReportInbox reports={reports} verify={verify} />;
}

function ReportInbox({ reports, verify }) {
  const phone = usePhoneWidth();
  const { read, refresh } = useReportInbox(true, reports.list);
  const [filter, setFilter] = useState('all');
  const [selected, setSelected] = useState(null);
  const [move, setMove] = useState(null);
  const [message, setMessage] = useState(null);
  const [proposal, setProposal] = useState('show');
  const [excluded, setExcluded] = useState([]);
  const [review, setReview] = useState(null);
  const opener = useRef(null);
  const title = useRef(null);
  const proposalTitle = useRef(null);
  const list = useRef(null);
  // #9820: focus waits for the render that shows its target. On a phone the list is `hidden` while a report is
  // open, so focusing the row in the same tick as Back went nowhere and left focus on <body>.
  const pendingFocus = useRef(null);
  const ready = read.state === 'ready';
  const counts = ready ? reportCounts(read.items) : null;
  const visible = ready ? read.items.filter((item) => filter === 'all' || item.status === filter) : [];
  const detail = ready ? read.items.find((item) => item.uid === selected) : null;
  const oldest = ready ? read.items.find(({ status }) => status === 'open') : null;
  const age = oldest ? reportAge(oldest.created_at, read.observedAt) : null;
  // Explicit boundary. The rule never receives affected, reporter, report text, or notes.
  const metadata = ready ? read.items.map(({ uid, status, created_at }) => ({
    key: uid, status, filedAt: created_at,
  })) : [];
  const eligible = olderOpenReports(metadata, read.observedAt);
  const proposed = eligible.filter((uid) => !excluded.includes(uid));
  const canPropose = proposal !== 'discarded' && eligible.length > 0 && !review;
  const proposalSummary = proposed.length + (proposed.length === 1 ? ' report has' : ' reports have') + ' been Open for more than 4 hours. Acknowledge ' + (proposed.length === 1 ? 'it?' : 'them?');

  function select(uid, trigger) {
    opener.current = trigger;
    setSelected(uid);
    setReview(null);
    setMessage(null);
  }

  function focusLater(target) {
    pendingFocus.current = target;
  }

  useEffect(() => {
    const target = pendingFocus.current;
    if (!target) return;
    const shown = (el) => el?.isConnected && !el.closest('[hidden]') && el.getClientRects?.().length !== 0;
    let el = null;
    if (target.uid) {
      el = shown(target.el) ? target.el
        : [...(list.current?.querySelectorAll('[data-report-uid]') || [])].find((b) => b.dataset.reportUid === target.uid && shown(b));
    }
    if (!el && shown(title.current)) el = title.current;
    if (!el) return;
    pendingFocus.current = null;
    el.focus();
  });

  function closeDetail() {
    focusLater({ uid: selected, el: opener.current });
    setSelected(null);
    setReview(null);
  }

  function acceptProposal() {
    if (!proposed.length) return;
    opener.current = null;
    setProposal('discarded');
    setReview({ pending: proposed, total: proposed.length });
    setSelected(proposed[0]);
    setMove('acknowledged');
    setMessage(null);
  }

  function changeFilter(value) {
    setFilter(value);
    if (detail && value !== 'all' && detail.status !== value) {
      setSelected(null);
      setReview(null);
    }
  }

  function beginMove(target) {
    if (!detail || target === detail.status) return;
    setMove(target);
    setMessage(null);
  }

  async function saved(target) {
    setMove(null);
    setMessage('Status changed to ' + REPORT_LABELS[target] + '.');
    const next = await refresh();
    if (next?.state !== 'ready') {
      setSelected(null);
      setReview(null);
      focusLater({});
      return;
    }
    if (review) {
      const pending = review.pending.slice(1).filter((uid) => next.items.some((item) => item.uid === uid && item.status === 'open'));
      setReview(pending.length ? { ...review, pending } : null);
      setSelected(pending[0] ?? null);
      if (pending.length) setMove('acknowledged');
      if (!pending.length) focusLater({});
      return;
    }
    if ((filter !== 'all' && filter !== target) || !next.items.some((item) => item.uid === selected)) closeDetail();
    else focusLater({});
  }

  function missing() {
    setMove(null);
    closeDetail();
    refresh();
  }

  return (
    <RailFrame rail={ready ? <ReportProposalRail count={canPropose ? proposed.length : 0} onReview={() => proposalTitle.current?.focus?.()} /> : null}
      data-testid="hq-security-reports">
      <section ref={list} aria-label="Security reports inbox" className="min-w-0 space-y-4 py-3 text-axal-ink dark:text-gray-100" hidden={phone && !!detail}>
        <header className="space-y-2">
          <Link to="/admin/security" className={link + ' inline-flex min-h-11 items-center gap-1.5 text-sm'}><ShieldCheck size={16} aria-hidden="true" /> HQ · Security</Link>
          <h1 ref={title} tabIndex={-1} className="text-2xl font-extrabold tracking-tight">Security reports</h1>
          {ready && <p className="text-sm" aria-live="polite">
            {read.complete ? counts.open : 'At least ' + counts.open} open
            {oldest && age && ' · oldest filed ' + age + ' ago'}
          </p>}
          <nav aria-label="Security links" className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
            <Link className={link} to="/admin/security/obligations">Trust obligations by role</Link>
            <Link className={link} to="/admin/security/trust-center">Trust center content</Link>
          </nav>
        </header>
        {message && <p role="status" className={card + ' p-3 text-sm'}>{message}</p>}
        {read.state === 'loading' && <p role="status" className={card + ' p-4 text-sm'}>Reading security reports…</p>}
        {read.state === 'unavailable' && <div className={problem} role="alert">
          <p>Security reports could not be read.</p><button type="button" className={button + ' mt-2'} onClick={refresh}>Try again</button>
        </div>}
        {read.state === 'refused' && <p className={notice} role="status">
          {read.branchRefused ? 'Security reports are kept at Axal VC HQ only.' : 'Only HQ Super Admins can read security reports.'}
        </p>}
        {ready && <>
          {!read.complete && <p role="status" className={notice}>Showing the first 500 reports, open ones first. Counts describe the reports shown here.</p>}
          {canPropose && <section className={card + ' space-y-3 p-4'} aria-labelledby="security-proposal-title">
            <p className="flex items-center gap-2 text-xs font-semibold text-violet-800 dark:text-violet-300"><Sparkles size={15} aria-hidden="true" /> Eadwyn proposal</p>
            <h2 id="security-proposal-title" ref={proposalTitle} tabIndex={-1} className="font-bold">{proposed.length ? proposalSummary : 'Choose at least one report to review.'}</h2>
            <p className="text-sm">Based on status and filed time. Review each change before you confirm it.</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={primary} disabled={!proposed.length} onClick={acceptProposal}>Accept</button>
              <button type="button" className={button} onClick={() => setProposal('edit')}>Edit</button>
              <button type="button" className={button} onClick={() => setProposal('discarded')}>Discard</button>
            </div>
          </section>}
          <div className={detail ? 'grid min-w-0 gap-4 2xl:grid-cols-[minmax(0,1.5fr)_minmax(320px,1fr)] min-[1280px]:grid-cols-[minmax(0,1.5fr)_minmax(280px,1fr)]' : 'min-w-0'}>
            <div className="min-w-0 space-y-3">
              <div role="group" aria-label="Filter by status" className="flex flex-wrap gap-2">
                {Object.entries(filters).map(([value, label]) => (
                  <button key={value} type="button" aria-pressed={filter === value} onClick={() => changeFilter(value)}
                    className={button + (filter === value ? ' bg-violet-100 text-violet-950 dark:bg-violet-900 dark:text-white' : '')}>
                    {label} <span className="tabular-nums">{counts[value]}</span>
                  </button>
                ))}
              </div>
              {visible.length > 0 ? <ReportList items={visible} read={read} filter={filter} selected={selected} onSelect={select} /> : (
                <div className={card + ' space-y-2 p-4 text-sm'}>
                  {filter === 'all' && read.complete ? <><p>No security reports have been filed.</p><Link to="/trust/disclosure" className={link}>Disclosure policy</Link></> : (
                    <><p>{read.complete ? 'No reports match this filter.' : 'No listed reports match this filter.'}</p>
                      <button type="button" className={button} onClick={() => changeFilter('all')}>Show all</button></>
                  )}
                </div>
              )}
            </div>
            {detail && !phone && <ReportDetail key={detail.uid} report={detail} onClose={closeDetail} onMove={beginMove}
              reviewLabel={review ? 'Review ' + (review.total - review.pending.length + 1) + ' of ' + review.total : null} readEvents={reports.events} />}
          </div>
        </>}
      </section>
      {detail && phone && <ReportDetail key={detail.uid} report={detail} phone onClose={closeDetail} onMove={beginMove}
        reviewLabel={review ? 'Review ' + (review.total - review.pending.length + 1) + ' of ' + review.total : null} readEvents={reports.events} />}
      {proposal === 'edit' && canPropose && (
        <Lightbox label="Edit acknowledgement proposal" title="Acknowledge which reports?" onClose={() => setProposal('show')} phone="sheet">
          <fieldset className="space-y-2">
            <legend className="mb-2 text-sm">Untick any report to leave it Open.</legend>
            {eligible.map((uid) => (
              <label key={uid} className="flex min-h-11 items-center gap-2 break-all text-sm">
                <input type="checkbox" checked={!excluded.includes(uid)} onChange={(e) => {
                  const included = e.currentTarget.checked;
                  setExcluded((values) => included ? values.filter((value) => value !== uid) : [...values, uid]);
                }} />
                {uid}
              </label>
            ))}
          </fieldset>
          <button type="button" className={primary + ' mt-3'} onClick={() => setProposal('show')}>Done</button>
        </Lightbox>
      )}
      {detail && move && <ReportMoveDialog report={detail} target={move} verify={verify} save={reports.setStatus}
        onClose={() => setMove(null)} onMissing={missing} onSaved={saved}
        reviewLabel={review ? 'Review ' + (review.total - review.pending.length + 1) + ' of ' + review.total : null} />}
    </RailFrame>
  );
}
