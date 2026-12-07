import React, { useEffect, useId, useRef, useState } from 'react';
import { Check, Circle, CircleDot, Lock, X } from 'lucide-react';
import { NEXT_STATUS, REPORT_ACTIONS, REPORT_LABELS, reportDate } from './reportInboxModel.js';
import { button, card, notice, primary } from './reportInboxStyles.js';

const appearance = {
  open: [CircleDot, 'bg-amber-50 text-amber-900 dark:bg-amber-950 dark:text-amber-200'],
  acknowledged: [Circle, 'bg-blue-50 text-blue-900 dark:bg-blue-950 dark:text-blue-200'],
  resolved: [Check, 'bg-emerald-50 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200'],
  closed: [Lock, 'bg-gray-100 text-gray-800 dark:bg-gray-800 dark:text-gray-200'],
};

export function ReportStatus({ status }) {
  const [Icon, color] = appearance[status];
  return <span className={`inline-flex w-fit items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-1 text-xs font-semibold ${color}`}>
    <Icon size={13} aria-hidden="true" /> {REPORT_LABELS[status]}
  </span>;
}

function ReportEvents({ read, uid, changedAt }) {
  const [result, setResult] = useState(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (attempt === 0) return undefined;
    let current = true;
    setResult(null);
    read(uid).then((value) => {
      if (current) setResult(Array.isArray(value?.items) && typeof value.complete === 'boolean' ? value : false);
    }, () => { if (current) setResult(false); });
    return () => { current = false; };
  }, [attempt, changedAt, read, uid]);

  return <section className="space-y-2 text-sm">
    {attempt === 0 || result === false ? (
      <>
        {result === false && <p role="alert">Status changes could not be read.</p>}
        <button type="button" className={button} onClick={() => setAttempt(attempt + 1)}>
          {result === false ? 'Retry reading status changes' : 'Status changes in Events'}
        </button>
      </>
    ) : result === null ? <p role="status">Reading events…</p> : (
      <>
        <h3 className="font-semibold">Status changes in Events</h3>
        {!result.complete && <p>Showing the latest recorded events.</p>}
        {result.items.length === 0 && <p>No events recorded.</p>}
        <ul className="space-y-1">
          {result.items.map((event) => <li key={event.id}>
            {event.status ? REPORT_LABELS[event.status] : event.severity ? 'Severity updated' : 'Audit event'}
            {' · '}{event.actor_name || 'Name not recorded'}{' · '}{reportDate(event.at) || 'Date not recorded'}
          </li>)}
        </ul>
      </>
    )}
  </section>;
}

export default function ReportDetail({ report, phone, onClose, onMove, reviewLabel, readEvents }) {
  const title = useRef(null);
  const id = useId();
  const [copyState, setCopyState] = useState(null);
  const email = report.reporter?.email;
  useEffect(() => { title.current?.focus?.(); }, [phone, report.uid]);

  async function copyEmail() {
    try {
      await navigator.clipboard.writeText(email);
      setCopyState('Email copied.');
    } catch {
      setCopyState('Could not copy the email. You can select it above.');
    }
  }

  const contents = (
    <div className="space-y-4 px-4 pb-4 text-sm dark:text-gray-100">
      <div className="flex flex-wrap items-center gap-2">
        <ReportStatus status={report.status} />
        <span className="text-axal-muted dark:text-gray-400">Filed {reportDate(report.created_at) || 'at an unrecorded time'}</span>
      </div>
      {reviewLabel && <p role="status" className="font-semibold text-violet-800 dark:text-violet-300">{reviewLabel}</p>}
      {report.unreadable ? (
        <p className={notice}>This report’s text could not be opened with the current key. The status can still be changed.</p>
      ) : <>
        <section>
          <h3 className="font-semibold">What happened</h3>
          <p className="mt-1 whitespace-pre-wrap break-words">{report.what_happened}</p>
        </section>
        <section>
          <h3 className="font-semibold">How to reproduce</h3>
          <p className="mt-1 whitespace-pre-wrap break-words">{report.how_to_reproduce ?? 'Not given by the reporter'}</p>
        </section>
      </>}
      <section className="border-t border-axal-hairline pt-3 dark:border-gray-800">
        <h3 className="font-semibold">Reporter</h3>
        <dl className="mt-1 grid grid-cols-[minmax(5rem,auto)_1fr] items-center gap-x-3 gap-y-1">
          <dt>Name</dt><dd className="break-words">{report.reporter?.name || 'Not recorded'}</dd>
          <dt>Email</dt><dd className="min-w-0 break-words">
            {email || 'Not recorded'}
            {email && <button type="button" className={button + ' ml-2'} onClick={copyEmail} aria-label="Copy the reporter’s email">Copy</button>}
          </dd>
        </dl>
        {copyState && <p role="status">{copyState}</p>}
      </section>
      <section className="border-t border-axal-hairline pt-3 dark:border-gray-800">
        <h3 className="font-semibold">Dates · UTC</h3>
        <dl className="mt-1 grid grid-cols-[minmax(6rem,auto)_1fr] gap-x-3 gap-y-1">
          <dt>Filed</dt><dd>{reportDate(report.created_at) || 'Not recorded'}</dd>
          <dt>First acknowledged</dt><dd>{reportDate(report.acknowledged_at) || 'Not yet'}</dd>
          <dt>First resolved</dt><dd>{reportDate(report.resolved_at) || 'Not yet'}</dd>
          <dt>Last changed</dt><dd>{reportDate(report.updated_at) || 'Not recorded'}</dd>
          <dt>Moved last by</dt><dd>{report.answered_by === undefined ? 'Unavailable' : report.answered_by || 'Not recorded'}</dd>
          <dt>Severity</dt><dd className="capitalize">{report.severity === undefined ? 'Unavailable' : report.severity || 'Not recorded'}</dd>
        </dl>
      </section>
      <div className="flex flex-wrap gap-2 border-t border-axal-hairline pt-3 dark:border-gray-800">
        <button type="button" className={primary} onClick={() => onMove(NEXT_STATUS[report.status])}>
          {REPORT_ACTIONS[NEXT_STATUS[report.status]]}
        </button>
        <label className={button}>
          Change status
          <select aria-label="Change status" className="rounded bg-transparent dark:bg-gray-900" value={report.status}
            onChange={(event) => onMove(event.target.value)}>
            {Object.entries(REPORT_LABELS).map(([status, word]) => (
              <option key={status} value={status}>{word}{status === report.status ? ' (current)' : ''}</option>
            ))}
          </select>
        </label>
      </div>
      {readEvents ? <ReportEvents read={readEvents} uid={report.uid} changedAt={report.updated_at} /> : (
        <p className="text-axal-muted dark:text-gray-400">Report events are unavailable.</p>
      )}
    </div>
  );

  if (phone) {
    return (
      <section aria-labelledby={id} className="space-y-3 bg-white pb-3 dark:bg-gray-950" data-testid="security-report-detail">
        <header className="space-y-1 px-4 pt-2">
          <button type="button" className={button} onClick={onClose}>Back to security reports</button>
          <p className="break-all text-xs text-axal-muted dark:text-gray-400">Security report · {report.uid}</p>
          <h1 id={id} ref={title} tabIndex={-1} className="break-words text-lg font-bold">{report.affected}</h1>
        </header>
        {contents}
      </section>
    );
  }

  return (
    <aside aria-labelledby={id} className={card + ' min-w-0 self-start'} data-testid="security-report-detail">
      <header className="flex items-start justify-between gap-2 p-4 pb-3">
        <div className="min-w-0">
          <p className="break-all text-xs text-axal-muted dark:text-gray-400">Security report · {report.uid}</p>
          <h2 id={id} ref={title} tabIndex={-1} className="break-words text-lg font-bold">{report.affected}</h2>
        </div>
        <button type="button" className={button + ' shrink-0'} aria-label="Close report" onClick={onClose}><X size={16} /></button>
      </header>
      {contents}
    </aside>
  );
}
