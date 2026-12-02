import React from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import useKeyedRead from '../../../hooks/useKeyedRead.js';
import { PREPARATION_STATES, PUBLICATION_STATES } from './preparationModel.js';
import { readPrivate, readQueue } from './preparationReads.js';
import { control, heading, link, panel, primary, quiet, ReadState } from './preparationUi.jsx';

const PAGE_SIZE = 25;

export default function PreparationQueue() {
  const [params, setParams] = useSearchParams();
  const wanted = params.get('state');
  const state = Object.hasOwn(PREPARATION_STATES, wanted) ? wanted : '';
  const cursor = (params.get('cursor') || '').slice(0, 200);
  const read = useKeyedRead(JSON.stringify([state, cursor]), () => readPrivate(() => readQueue({ state, cursor, limit: PAGE_SIZE })));
  const page = read.data?.kind === 'ready' && !read.refreshError ? read.data.value : null;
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
