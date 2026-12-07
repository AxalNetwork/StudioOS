// D5457 part 2 (#5457, ADP-03) — in Evidence & documents: the package's sources, chosen from the issuer project's
// own records with one paged picker per kind, and the server's readiness checks for the last saved revision. Every
// check is a word, never a colour alone; a check or list that could not be read says so and offers a retry, and is
// never drawn as passed or empty. Readiness is advice: the reviewed release (ADP-04) runs it again before anything
// is published.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { DataState, Unreadable } from '../../../ui/Honesty.jsx';
import { dealPreparations } from './preparationReads.js';
import {
  PACKAGE_KINDS, PACKAGE_PURPOSES, fieldError, kindLabel, packageItems, readinessView, withSource,
} from './preparationModel.js';
import { button, control, heading, panel, quiet } from './preparationUi.jsx';
import PagedPicker from './PagedPicker.jsx';

/** A source page as the picker reads it. A kind the server does not read yet is not an empty list. */
async function sourcePage(uid, kind, options) {
  const page = await dealPreparations.sources(uid, kind, options);
  if (page?.state !== 'recorded' || !Array.isArray(page.rows)) throw Object.assign(new Error('Sources unavailable'), { status: 503 });
  return { items: page.rows.map((row) => ({ ...row, id: row.ref })), next_cursor: page.next_cursor || null };
}

const describeSource = (row) => `${row.label || row.ref}${row.version ? ` · version ${row.version}` : ''}${row.as_of ? ` · ${row.as_of}` : ''}`;

export function PackageSection({ uid, items, setValue, error, disabled }) {
  const [kind, setKind] = useState(PACKAGE_KINDS[0][0]);
  const list = packageItems(items);
  const load = useCallback((options) => sourcePage(uid, kind, options), [uid, kind]);
  const put = (next) => setValue('package_items', next);
  return (
    <section className={panel} data-testid="package-sources">
      <h2 className={heading}>Package sources</h2>
      <p className={quiet + ' mt-1'}>Records from this project that the package will carry. Choosing one here shares nothing; each source keeps its own access rules.</p>
      {error && <p className="mt-2 text-sm font-semibold text-red-800 dark:text-red-300" role="alert">{fieldError(error)}</p>}
      <fieldset className="mt-4 min-w-0 space-y-3" disabled={disabled} aria-label="Package sources">
        {list.length === 0 && <p className={quiet}>No sources recorded in this draft.</p>}
        {list.map((item, index) => (
          <div key={`${item.kind}:${item.ref}`} className="grid min-w-0 gap-3 rounded-lg border border-gray-200 p-3 sm:grid-cols-[1fr_auto_auto] dark:border-gray-800">
            <p className="min-w-0 text-sm"><span className="font-semibold">{kindLabel(item.kind)}</span> · {item.ref}{item.version ? ` · version ${item.version}` : ''}</p>
            <label className="text-sm font-semibold">Purpose
              <select className={control + ' mt-1'} value={item.purpose} onChange={(e) => put(list.map((it, at) => at === index ? { ...it, purpose: e.target.value } : it))}>
                {PACKAGE_PURPOSES.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
              </select>
            </label>
            <button type="button" className={button + ' self-end'} onClick={() => put(list.filter((_, at) => at !== index))}>Remove source</button>
          </div>
        ))}
        <label className="block text-sm font-semibold">Kind of source
          <select className={control + ' mt-1'} value={kind} onChange={(e) => setKind(e.target.value)} data-testid="package-kind">
            {PACKAGE_KINDS.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
        <PagedPicker key={kind} label="Add a source" noun="sources" name="sources" load={load} selectedId={null}
          disabled={disabled} describe={describeSource} onSelect={(row) => put(withSource(list, kind, row))} />
      </fieldset>
    </section>
  );
}

/** The server's preflight for the saved revision: loading, refused, unavailable with Retry, or the four answers. */
export function ReadinessPanel({ uid, revision }) {
  const [state, setState] = useState({ status: 'loading', value: null, error: null });
  const [attempt, setAttempt] = useState(0);
  const sequence = useRef(0);
  useEffect(() => {
    const mine = ++sequence.current;
    setState({ status: 'loading', value: null, error: null });
    dealPreparations.readiness(uid).then((value) => {
      if (mine !== sequence.current) return;
      if (!Array.isArray(value?.result?.checks)) throw new Error('Invalid readiness');
      setState({ status: 'ready', value, error: null });
    }).catch((error) => {
      if (mine === sequence.current) setState({ status: 'failed', value: null, error });
    });
  }, [uid, revision, attempt]);

  let body;
  if (state.status === 'loading') body = <p role="status" className={quiet}>Checking readiness…</p>;
  else if (state.status === 'failed' && (state.error?.status === 401 || state.error?.status === 403)) body = <DataState state="refused" reason="Your session cannot read this preparation’s readiness." />;
  else if (state.status === 'failed' && state.error?.code === 'no_revision') body = <p className={quiet}>Save the draft once to check its readiness.</p>;
  else if (state.status === 'failed') body = <Unreadable what="the readiness checks" onRetry={() => setAttempt((n) => n + 1)} />;
  else {
    const view = readinessView(state.value.result);
    body = (
      <>
        <dl className="grid gap-2 text-sm sm:grid-cols-4" data-testid="readiness-dimensions">
          {view.dimensions.map((d) => <div key={d.key}><dt className={quiet}>{d.label}</dt><dd className="font-semibold">{d.text}</dd></div>)}
        </dl>
        <p className={quiet + ' mt-3'}>{view.passed} {view.passed === 1 ? 'check' : 'checks'} passed.</p>
        {view.open.length > 0 && <ul className="mt-3 space-y-2 text-sm" data-testid="readiness-open">
          {view.open.map((c) => (
            <li key={c.id} className="rounded-lg border border-gray-200 p-3 dark:border-gray-800">
              <span className="font-semibold">{c.text}</span> · {c.explanation}{c.level === 'advisory' ? ' (advisory)' : ''}
            </li>
          ))}
        </ul>}
        <button type="button" className={button + ' mt-3'} onClick={() => setAttempt((n) => n + 1)}>Check again</button>
      </>
    );
  }
  return (
    <section className={panel} data-testid="package-readiness">
      <h2 className={heading}>Readiness</h2>
      <p className={quiet + ' mt-1 mb-3'}>Checks the last saved revision. This is advice: the reviewed release checks again before anything is published.</p>
      {body}
    </section>
  );
}
