// D9822 (#9822) — HQ › Integration keys › Requested tools (PL-24 to PL-28): members' "Request a connector" submissions, newest first.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { connectorsApi } from '../../lib/api/connectors.js';
import { connectorPagePath } from '../../lib/connectorsRoute.js';
import { Unrecorded, Unreadable } from '../../ui/Honesty.jsx';
import AskProposal from '../../ui/AskProposal.jsx';
import {
  catalogueKey, copyText, editableSpellings, failureKind, groupRows, groupedLines, isLastPage, mergePage,
  proposal as proposalFor, sentAgo, sentAt, sumLine,
} from './requestedToolsModel.js';

/**
 * Its own read and its own states: a failed or refused read stays inside this section, so Provider keys and GitHub
 * sync above it keep working. `api` is the read (tests pass a stub); the default is `connectorsApi`.
 *
 * Older requests appends the next page and drops any row already shown (`mergePage`); a page shorter than 50 ends
 * the list. Eadwyn's grouping is `groupRows` over the rows on screen: Accept, Edit and Discard change only this view.
 * Nothing in this section writes.
 */
const MUTED = 'text-axal-muted dark:text-gray-400';
const INK = 'text-axal-ink dark:text-gray-100';
const BTN = 'inline-flex min-h-[44px] items-center justify-center rounded-lg border border-axal-hairline bg-white px-3 text-[13px] font-semibold text-axal-ink hover:bg-gray-50 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 dark:hover:bg-gray-800 md:min-h-[32px]';
const PRIMARY = 'inline-flex min-h-[44px] items-center justify-center rounded-lg bg-violet-600 px-4 text-[13px] font-semibold text-white hover:bg-violet-700 disabled:opacity-50 dark:bg-violet-500 dark:text-gray-950 dark:hover:bg-violet-400';
const LINKC = 'text-[12px] font-semibold text-emerald-700 underline-offset-2 hover:underline dark:text-emerald-300';
const NAMES_REASON = 'The read returns ids only; names arrive when the Worker joins them (#9095).';

function Requester({ row }) {
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      <span className={`font-mono text-[12px] ${INK}`}>#{row.user_id} · company #{row.company_id}</span>
      <Unrecorded reason={NAMES_REASON}>Not recorded here</Unrecorded>
    </span>
  );
}

function RequestRow({ row, catalogue, onCopied, now, rowRef }) {
  const [open, setOpen] = useState(false);
  const key = catalogueKey(row.tool, catalogue);
  const long = String(row.use || '').length > 140;
  const sent = sentAt(row.created_at);
  const copy = async () => {
    try { await navigator.clipboard?.writeText?.(copyText(row)); onCopied(row.tool); } catch { onCopied(null); }
  };
  return (
    <li ref={rowRef} tabIndex={-1} data-testid="requested-tool-row" data-id={row.id}
      className="grid gap-2 border-t border-axal-hairline px-1 py-3 outline-none first:border-t-0 dark:border-gray-800 md:grid-cols-[minmax(0,180px)_minmax(0,1fr)_150px_minmax(0,220px)_auto] md:items-start md:gap-4">
      <div className="min-w-0">
        <p className={`m-0 break-words text-[14px] font-semibold ${INK}`}>{row.tool}</p>
        {key ? <Link to={connectorPagePath(key)} className={LINKC} data-testid="requested-tool-catalogue">In the catalogue →</Link> : null}
      </div>
      <div className="min-w-0">
        <p className={`m-0 whitespace-pre-line break-words text-[13px] ${INK} ${open ? '' : 'line-clamp-2'}`} data-testid="requested-tool-use">{row.use}</p>
        {long ? (
          <button type="button" className={`${LINKC} min-h-[44px] md:min-h-0`} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
            {open ? 'Show less' : 'Read all'}
          </button>
        ) : null}
      </div>
      <div className="text-[12px]">
        {sent ? <><p className={`m-0 ${INK}`}>{sent}</p><p className={`m-0 ${MUTED}`}>{sentAgo(row.created_at, now)}</p></>
          : <Unrecorded>Not recorded</Unrecorded>}
      </div>
      <Requester row={row} />
      <div><button type="button" className={BTN} onClick={copy} aria-label={`Copy the ${row.tool} request`}>Copy</button></div>
    </li>
  );
}

function GroupedView({ rows, split, catalogue, onPlain }) {
  const lines = groupedLines(groupRows(rows, split));
  const total = lines.reduce((n, l) => n + l.count, 0);
  return (
    <div data-testid="requested-tools-grouped" role="region" aria-label="Grouped on this page only">
      <p className={`m-0 mb-2 text-[13px] ${MUTED}`} role="status">
        Grouped on this page only, newest {rows.length}. Not saved, and the requests are not changed.{' '}
        <button type="button" className={LINKC} onClick={onPlain}>Show the plain list</button>
      </p>
      <ul className="m-0 list-none p-0">
        {lines.map((l) => {
          const key = l.kind === 'group' ? catalogueKey(l.label, catalogue) : null;
          return (
            <li key={l.fold ?? 'once'} data-testid="requested-tools-group" data-count={l.count}
              className="grid gap-1 border-t border-axal-hairline py-2.5 first:border-t-0 dark:border-gray-800 md:grid-cols-[minmax(0,1fr)_160px_minmax(0,1.4fr)] md:gap-4">
              <span>
                <span className={`text-[14px] font-semibold ${INK}`}>{l.label}</span>
                {key ? <> <Link to={connectorPagePath(key)} className={LINKC}>In the catalogue →</Link></> : null}
              </span>
              <span className={`text-[13px] ${INK}`}><b>{l.count}</b> <span className={MUTED}>of the newest {rows.length}</span></span>
              <span className={`text-[12px] ${MUTED}`}>
                {l.kind === 'once' ? '' : l.spellings.length > 1 ? l.spellings.map((s) => `${s.tool} ${s.count}`).join(' · ') : '1 spelling'}
              </span>
            </li>
          );
        })}
      </ul>
      <p className={`m-0 mt-2 text-[12px] ${MUTED}`} data-testid="requested-tools-sum">Groups add up to {total}: {sumLine(lines)}.</p>
    </div>
  );
}

function EditSpellings({ rows, split, onToggle, onAccept, onBack, onDiscard }) {
  const items = editableSpellings(rows);
  return (
    <div className="ead-ask-card" data-testid="requested-tools-edit">
      <span className="ead-ask-card-head"><span className="ead-ask-eyebrow is-violet">Move spellings between groups</span><span className="ead-ask-source">Page data · no model run</span></span>
      <ul className="m-0 list-none space-y-1 p-0">
        {items.map((s) => (
          <li key={s.fold}>
            <label className={`flex min-h-[44px] items-center gap-2 text-[13px] ${INK} md:min-h-0`}>
              <input type="checkbox" checked={!split.has(s.fold)} onChange={() => onToggle(s.fold)} data-testid={`requested-tools-edit-${s.fold}`} />
              <span className="font-semibold">{s.tool}</span>
              <span className={MUTED}>{s.count} · {split.has(s.fold) ? 'own group' : `in ${s.family}`}</span>
            </label>
          </li>
        ))}
      </ul>
      <span className="ead-ask-card-acts">
        <button type="button" className="ead-ask-btn is-primary" onClick={onAccept}>Accept</button>
        <button type="button" className="ead-ask-btn" onClick={onBack}>Back</button>
        <button type="button" className="ead-ask-btn is-ghost" onClick={onDiscard}>Discard</button>
      </span>
    </div>
  );
}

export default function RequestedToolsSection({ api = connectorsApi, now }) {
  const [state, setState] = useState({ phase: 'loading', rows: [], page: 0, ended: false, failure: null, moreFailed: false, loadingMore: false });
  const [catalogue, setCatalogue] = useState(null);
  const [view, setView] = useState('plain'); // plain | proposed-edit | grouped | discarded
  const [split, setSplit] = useState(() => new Set());
  const [copied, setCopied] = useState('');
  const firstNew = useRef(null);
  const endRef = useRef(null);
  const focusAfter = useRef(null);
  const live = useRef(true);

  const first = useCallback(async () => {
    setState((s) => ({ ...s, phase: 'loading', failure: null }));
    try {
      const r = await api.requests(1);
      if (!live.current) return;
      const items = r?.items || [];
      setState({ phase: 'ready', rows: mergePage([], items).rows, page: 1, ended: isLastPage(items), failure: null, moreFailed: false, loadingMore: false });
    } catch (e) {
      if (live.current) setState((s) => ({ ...s, phase: 'failed', failure: failureKind(e) }));
    }
  }, [api]);

  useEffect(() => {
    live.current = true;
    first();
    // The catalogue only adds "In the catalogue →" links: without it every tool reads as not yet in it.
    Promise.resolve().then(() => api.available?.()).then((r) => { if (live.current) setCatalogue(r?.items || r?.providers || []); }).catch(() => {});
    return () => { live.current = false; };
  }, [api, first]);

  const older = async () => {
    setState((s) => ({ ...s, loadingMore: true, moreFailed: false }));
    try {
      const r = await api.requests(state.page + 1);
      if (!live.current) return;
      const items = r?.items || [];
      const { rows, added } = mergePage(state.rows, items);
      const ended = isLastPage(items);
      focusAfter.current = added.length ? 'row' : ended ? 'end' : null;
      setState((s) => ({ ...s, rows, page: s.page + 1, ended, loadingMore: false, firstNewId: added[0]?.id ?? null }));
    } catch {
      if (live.current) setState((s) => ({ ...s, loadingMore: false, moreFailed: true }));
    }
  };

  useEffect(() => {
    if (focusAfter.current === 'row') firstNew.current?.focus?.();
    if (focusAfter.current === 'end') endRef.current?.focus?.();
    focusAfter.current = null;
  }, [state.rows.length, state.ended]);

  const offer = useMemo(() => (state.phase === 'ready' ? proposalFor(state.rows) : null), [state.phase, state.rows]);

  const toggle = (f) => setSplit((s) => { const n = new Set(s); if (n.has(f)) n.delete(f); else n.add(f); return n; });
  const discard = () => { setSplit(new Set()); setView('discarded'); };
  const onCopied = (tool) => setCopied(tool ? `Copied the text of the ${tool} request` : 'Could not copy. Select the text instead.');

  let body;
  if (state.phase === 'loading') {
    body = (
      <div role="status" data-testid="requested-tools-loading">
        <p className={`m-0 text-[13px] ${MUTED}`}>Reading requested tools… The keys above are already shown.</p>
        <div aria-hidden="true" className="mt-3 space-y-2">{[0, 1, 2].map((i) => <div key={i} className="h-10 animate-pulse rounded-md bg-gray-100 dark:bg-gray-800" />)}</div>
      </div>
    );
  } else if (state.phase === 'failed' && state.failure === 'refused') {
    body = (
      <div role="alert" data-testid="requested-tools-refused" className="rounded-lg border border-red-200 bg-red-50 p-3 dark:border-red-900/60 dark:bg-red-950/30">
        <p className="m-0 text-[13px] font-semibold text-red-800 dark:text-red-200">Only HQ Super Admins can read tool requests.</p>
        <p className={`m-0 text-[12px] ${MUTED}`}>A Super Admin can grant the role in HQ › Team.</p>
      </div>
    );
  } else if (state.phase === 'failed') {
    body = (
      <div data-testid="requested-tools-unreadable">
        <Unreadable what="Requested tools" claim="This is not a sign that no member asked for a tool. The keys above still work." onRetry={first} size="block" />
      </div>
    );
  } else if (!state.rows.length) {
    body = (
      <div data-testid="requested-tools-empty">
        <p className={`m-0 text-[14px] font-semibold ${INK}`}>No member has requested a tool yet.</p>
        <p className={`m-0 text-[13px] ${MUTED}`}>Members send them from Connectors › Add › Request a connector.</p>
      </div>
    );
  } else {
    const grouped = view === 'grouped';
    body = (
      <>
        {offer && view === 'plain' ? (
          <div className="mb-3" data-testid="requested-tools-proposal">
            <AskProposal proposal={offer} onAccept={() => setView('grouped')} onEdit={() => setView('edit')} onDiscard={discard} />
            <p className={`m-0 mt-1 text-[12px] ${MUTED}`}>{offer.note}</p>
          </div>
        ) : null}
        {view === 'edit' ? (
          <div className="mb-3">
            <EditSpellings rows={state.rows} split={split} onToggle={toggle} onAccept={() => setView('grouped')} onBack={() => setView('plain')} onDiscard={discard} />
          </div>
        ) : null}
        {view === 'discarded' ? (
          <p role="status" className={`m-0 mb-3 text-[13px] ${MUTED}`} data-testid="requested-tools-discarded">Kept the plain list. Nothing was grouped or saved.</p>
        ) : null}
        {grouped ? (
          <GroupedView rows={state.rows} split={split} catalogue={catalogue} onPlain={() => setView('plain')} />
        ) : (
          <>
            <p className={`m-0 mb-1 text-[12px] ${MUTED}`}>Newest first · 50 a page · times in UTC · no total from the platform</p>
            <div className={`hidden border-b border-axal-hairline pb-1 text-[11px] font-semibold uppercase tracking-wide dark:border-gray-800 md:grid md:grid-cols-[minmax(0,180px)_minmax(0,1fr)_150px_minmax(0,220px)_auto] md:gap-4 ${MUTED}`} aria-hidden="true">
              <span>Tool</span><span>What for</span><span>Sent</span><span>Requester</span><span>Copy</span>
            </div>
            <ul className="m-0 list-none p-0" aria-label="Requested tools, newest first">
              {state.rows.map((r) => (
                <RequestRow key={r.id} row={r} catalogue={catalogue} onCopied={onCopied} now={now}
                  rowRef={r.id === state.firstNewId ? firstNew : undefined} />
              ))}
            </ul>
          </>
        )}
        <p className="sr-only" aria-live="polite">{copied}</p>
        {copied ? <p className={`m-0 mt-2 text-[12px] ${MUTED}`} aria-hidden="true">✓ {copied}</p> : null}
        <div className="mt-4 flex flex-wrap items-center gap-3">
          {state.ended ? (
            <p ref={endRef} tabIndex={-1} className={`m-0 text-[13px] font-semibold outline-none ${INK}`} data-testid="requested-tools-end">That is every request.</p>
          ) : (
            <button type="button" className={PRIMARY} onClick={older} disabled={state.loadingMore} data-testid="requested-tools-older">
              {state.loadingMore ? 'Reading older requests…' : 'Older requests'}
            </button>
          )}
          {state.moreFailed ? (
            <span role="alert" className="text-[12px] text-red-700 dark:text-red-300" data-testid="requested-tools-older-failed">
              Older requests could not be read. The rows above are unchanged. Try again.
            </span>
          ) : null}
        </div>
      </>
    );
  }

  return (
    <section id="requested-tools" aria-labelledby="hq-keys-requested" className="scroll-mt-4 border-t border-axal-hairline pt-6 dark:border-gray-800" data-testid="hq-requested-tools-section">
      <h2 id="hq-keys-requested" className={`m-0 text-base font-bold ${INK}`}>
        Requested tools{state.phase === 'ready' && state.rows.length ? <span className={`font-normal ${MUTED}`}> · newest {state.rows.length}</span> : null}
      </h2>
      <p className={`m-0 mb-3 mt-1 text-[13px] ${MUTED}`}>
        What members asked to connect, as they typed it, from Connectors › Add › Request a connector. HQ reads them to decide what to build next; nothing here replies to a member.
      </p>
      {body}
    </section>
  );
}

