import React, { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import useKeyedRead from '../../../hooks/useKeyedRead.js';
import { PREPARATION_STATES, PUBLICATION_STATES, queueReadinessView } from './preparationModel.js';
import { dealPreparations, readPrivate, readQueue } from './preparationReads.js';
import { control, heading, link, panel, primary, quiet, ReadState } from './preparationUi.jsx';

const PAGE_SIZE = 25;

/**
 * D5457 part 3: the release checks for the rows on this page, one request for the page. Loading, a failed read (with
 * Try again) and each row's own answer are distinct; a row is never shown as checked from a read that failed.
 */
function useQueueReadiness(uids) {
  const key = uids.join(',');
  const [state, setState] = useState({ status: 'idle', byUid: null });
  const [attempt, setAttempt] = useState(0);
  const sequence = useRef(0);
  useEffect(() => {
    const mine = ++sequence.current;
    if (!key) { setState({ status: 'idle', byUid: null }); return; }
    setState({ status: 'loading', byUid: null });
    dealPreparations.queueReadiness(key.split(',')).then((answer) => {
      if (mine !== sequence.current) return;
      if (!Array.isArray(answer?.items)) throw new Error('Invalid queue readiness');
      setState({ status: 'ready', byUid: new Map(answer.items.map((item) => [item.uid, item])) });
    }).catch(() => {
      if (mine === sequence.current) setState({ status: 'failed', byUid: null });
    });
  }, [key, attempt]);
  return { ...state, retry: () => setAttempt((n) => n + 1) };
}

function ReleaseChecks({ uid, checks }) {
  if (checks.status === 'loading') return <span role="status" data-testid={`queue-checks-${uid}`}>Checking…</span>;
  if (checks.status !== 'ready') return <span data-testid={`queue-checks-${uid}`}>Could not be read</span>;
  const view = queueReadinessView(checks.byUid.get(uid));
  if (view.kind !== 'checked') return <span data-testid={`queue-checks-${uid}`}>{view.text}</span>;
  return (
    <span data-testid={`queue-checks-${uid}`}>
      {view.dimensions.map((d, i) => <React.Fragment key={d.key}>{i > 0 && ' · '}{d.label} {d.text}</React.Fragment>)}
    </span>
  );
}

export default function PreparationQueue() {
  const [params, setParams] = useSearchParams();
  const wanted = params.get('state');
  const state = Object.hasOwn(PREPARATION_STATES, wanted) ? wanted : '';
  const cursor = (params.get('cursor') || '').slice(0, 200);
  const read = useKeyedRead(JSON.stringify([state, cursor]), () => readPrivate(() => readQueue({ state, cursor, limit: PAGE_SIZE })));
  const page = read.data?.kind === 'ready' && !read.refreshError ? read.data.value : null;
  const checks = useQueueReadiness(page ? page.items.map((row) => row.uid) : []);
  const pageHref = (next) => {
    const search = new URLSearchParams(params);
    if (state) search.set('state', state);
    else search.delete('state');
    if (next) search.set('cursor', next);
    else search.delete('cursor');
    return { pathname: '/admin/deals', search: search.toString() };
  };
  function changeState(value) {
    const search = new URLSearchParams(params);
    search.delete('cursor');
    if (value) search.set('state', value);
    else search.delete('state');
    setParams(search);
  }
  return (
    <>
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Deals</h1>
          <p className={quiet}>Private deal preparation for this deployment.</p>
        </div>
        {page && <Link className={primary} to="/admin/deals/new">New private draft</Link>}
      </header>
      <div className="mt-5">
        <ReadState name="the preparation queue" read={read} />
        {page && (
          <section className={panel} aria-label="Preparation queue">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <label className="block w-full max-w-xs text-sm font-semibold">Preparation state
                <select className={control + ' mt-1'} value={state} onChange={(event) => changeState(event.target.value)}>
                  <option value="">All states</option>
                  {Object.entries(PREPARATION_STATES).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                </select>
              </label>
              <p className={quiet}>{page.total} {page.total === 1 ? 'preparation' : 'preparations'} · newest update first</p>
            </div>
            {checks.status === 'failed' && (
              <p className={quiet + ' mt-3'} data-testid="queue-checks-failed">The release checks could not be read. Nothing is assumed.{' '}
                <button type="button" className={link + ' inline-flex min-h-11 items-center'} onClick={checks.retry}>Try again</button></p>
            )}
            {page.items.length === 0 ? <p className={quiet + ' mt-5'}>{cursor && page.total > 0 ? 'This page has no rows.' : 'No preparations match this filter.'}</p> : (
              <ul className="mt-4 divide-y divide-gray-200 border-y border-gray-200 dark:divide-gray-800 dark:border-gray-800">
                {page.items.map((row) => (
                  <li key={row.uid} className="grid gap-3 py-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-center">
                    <div>
                      <h2 className={heading}>Project #{row.project_id}</h2>
                      <p className={quiet}>Issuer company #{row.company_id} · Prep {row.uid.slice(0, 8)}</p>
                    </div>
                    <dl className={quiet}>
                      <div><dt className="inline font-semibold">Preparation</dt> <dd className="inline">{PREPARATION_STATES[row.preparation_state] || 'Unavailable'}</dd></div>
                      <div><dt className="inline font-semibold">Publication</dt> <dd className="inline">{PUBLICATION_STATES[row.publication_state] || 'Unavailable'}</dd></div>
                      <div><dt className="inline font-semibold">Release checks</dt> <dd className="inline"><ReleaseChecks uid={row.uid} checks={checks} /></dd></div>
                    </dl>
                    <Link className={link + ' inline-flex min-h-11 items-center'} to={`/admin/deals/${encodeURIComponent(row.uid)}`} aria-label={`Open preparation ${row.uid} for project ${row.project_id}`}>Open</Link>
                  </li>
                ))}
              </ul>
            )}
            {(cursor || page.next_cursor) && (
              <nav aria-label="Queue pages" className="mt-4 flex flex-wrap justify-between gap-3">
                {cursor && <Link className={link} to={pageHref(null)}>First page</Link>}
                {page.next_cursor && <Link className={link} to={pageHref(page.next_cursor)}>Next page</Link>}
              </nav>
            )}
          </section>
        )}
      </div>
    </>
  );
}
