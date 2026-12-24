import React, { useEffect, useRef, useState } from 'react';
import { cyclesWrite } from '../../lib/api/cycles';
import BrandIcon from '../../ui/BrandIcon.jsx';
import { StateChip } from '../../ui/Honesty.jsx';
import { CONNECT_HREF, ENGAGEMENT_NOTE, NOT_COUNTED, POSTS_FIRST, POST_FIGURES, syncFailure, syncResult, xView } from './growFromX';

/**
 * D8817 (#8817, part 3b of #2403) — a Grow module's "From X" part
 * (`id="from-x"`), from the module read's `parts.from_x` (D8815), built to the
 * Grow v2 From X canvas (D8816, boards X1, X2, X4 and X5):
 *
 *   - Distribution: the followers snapshot, the newest six months, and the
 *     founder's posts, five first with "Show all" in place;
 *   - Revenue and traction: "From X · audience" in its own band, followers and
 *     months, marked as never counted in MRR, a KPI or the ledger.
 *
 * It sits after From Facebook on both: on Distribution's Channels tab
 * (`distribution/ChannelSources.jsx`, D6106) and in `defs/grow.jsx`. Sync and Delete
 * are drawn only when the read allows them. Each action and Try again re-reads
 * the module with the page left standing (`keepParts`), so a failure here takes
 * nothing else down. The posts and months come from X; no post text is stored.
 */
export default function GrowFromX(props) {
  return <VentureX key={props.projectId} {...props} />;
}

function VentureX({ slug, part, loading = false, projectId, reload: onReload }) {
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  const [busy, setBusy] = useState(null);
  const [synced, setSynced] = useState(null);
  const [refused, setRefused] = useState(null);
  const [all, setAll] = useState(false);
  const [confirm, setConfirm] = useState(null);
  const [deleted, setDeleted] = useState('');
  const heading = useRef(null);
  const view = xView(part, slug);
  const revenue = slug === 'revenue-and-traction';
  if (view.empty) {
    if (!loading) return null;
    return (
      <section id="from-x" aria-busy="true" className={CARD} data-testid={`cycle-part-x-${slug}`} aria-labelledby={`from-x-title-${slug}`}>
        <Heading slug={slug} />
        <p role="status" className={MUTED} data-testid="x-loading">Loading X figures…</p>
      </section>
    );
  }

  const reload = () => { if (alive.current) onReload?.({ keepParts: true }); };
  const can = Boolean(projectId);
  const sync = async () => {
    setBusy('sync'); setSynced(null); setRefused(null); setDeleted('');
    try {
      const answer = await cyclesWrite.grow.syncX(projectId);
      if (!alive.current) return;
      setSynced(syncResult(answer));
      reload();
    } catch (e) {
      if (alive.current) setRefused(syncFailure(e));
    } finally { if (alive.current) setBusy(null); }
  };
  const remove = async () => {
    const item = confirm;
    setBusy('delete'); setConfirm({ ...item, failed: false });
    try {
      await cyclesWrite.grow.deleteXFact(projectId, item.id, item.kind);
      if (!alive.current) return;
      setConfirm(null); setDeleted(`${item.done} It stays deleted through later syncs.`);
      heading.current?.focus?.();
      reload();
    } catch {
      if (alive.current) setConfirm({ ...item, failed: true });
    } finally { if (alive.current) setBusy(null); }
  };
  const mayDelete = view.canDelete && can;
  const askPost = (p) => setConfirm({ kind: 'post', id: p.id, title: `Delete the post of ${p.label}?`, done: `The figures of the post of ${p.label} are deleted.` });
  const askFollowers = () => setConfirm({ kind: 'audience', id: view.followers.id, title: `Delete the followers snapshot of ${view.followers.on || 'this sync'}?`, done: 'The followers snapshot is deleted.' });
  const dialog = (kind, id) => confirm && confirm.kind === kind && confirm.id === id
    && <ConfirmDelete item={confirm} busy={busy === 'delete'} onCancel={() => setConfirm(null)} onDelete={remove} />;
  const ok = view.state === 'ok';
  const reader = ok && !view.canSync && !view.canDelete;

  return (
    <section id="from-x" className={CARD} data-testid={`cycle-part-x-${slug}`} aria-labelledby={`from-x-title-${slug}`}>
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex min-w-0 flex-col gap-0.5">
          <Heading slug={slug} focusRef={heading} />
          {view.linked && (
            <p className={MUTED} data-testid="x-served-by">
              {view.servedBy ? `${view.servedBy}’s X serves this venture` : 'A teammate’s X serves this venture'}
              {view.connected && <> · <span className="font-semibold text-emerald-800 dark:text-emerald-300">✓ Connected</span></>}
            </p>
          )}
        </div>
        <span className="flex flex-wrap items-center gap-2">
          {ok && view.source && <span className={MUTED} data-testid="x-source">{view.source}</span>}
          {view.canSync && can && (
            <button type="button" disabled={busy != null} data-testid="x-sync" onClick={sync} className={`${GHOST} min-h-[44px] sm:min-h-0`}>
              {busy === 'sync' ? 'Syncing…' : view.partlySynced || synced?.partial ? 'Sync from X again' : 'Sync from X'}
            </button>
          )}
        </span>
      </div>

      {busy === 'sync' && <p role="status" className={BANNER} data-testid="x-syncing">Syncing… The figures below stay until it finishes.</p>}
      {synced && (
        <div role="status" className={BANNER} data-testid="x-synced">
          {synced.partial && <StateChip kind="partial" label="Partly synced" />}
          <span>{synced.sentence}</span>
          {synced.why && <span>{synced.why}</span>}
          {synced.reads && <span className={MUTED}>{synced.reads}</span>}
        </div>
      )}
      {!synced && view.partlySynced && busy !== 'sync' && (
        <p className={BANNER} data-testid="x-partly-synced"><StateChip kind="partial" label="Partly synced" /> The last sync stopped before the end.{view.canSync ? ' Sync again to finish.' : ''}</p>
      )}
      {refused && (
        <div role="alert" className={`${BANNER} ${refused.tone === 'wait' ? '' : 'text-red-800 dark:text-red-300'}`} data-testid="x-sync-refused" data-code={refused.code || undefined}>
          <span>{refused.sentence}</span>
          {refused.link && <a href={refused.link.href} className={`${LINK} inline-flex min-h-[44px] items-center sm:min-h-0`} data-testid="x-sync-link">{refused.link.label}</a>}
          {ok && <span className={MUTED}>The figures below stay as they were.</span>}
        </div>
      )}
      {view.disconnected && (
        <p className={MUTED} data-testid="x-disconnected"><StateChip kind="not_recorded" label="Not connected" /> The X account that served this venture is no longer connected. The figures below are the last ones read.</p>
      )}

      {view.state === 'team_only' && <p className={MUTED} data-testid="x-team-only"><StateChip kind="refused" label="Team only" /> {view.reason}</p>}
      {view.state === 'unreadable' && (
        <div className="flex flex-wrap items-center gap-2" data-testid="x-unreadable">
          <StateChip kind="unavailable" label="Unreadable" />
          <span className={LINE}>{view.reason}. The rest of this page still shows.</span>
          {onReload && <button type="button" onClick={reload} className={`${LINK} min-h-[44px]`} data-testid="x-retry">Try again</button>}
        </div>
      )}
      {view.state === 'not_linked' && (
        <div className="flex flex-col items-start gap-1.5" data-testid="x-not-linked">
          <p className={MUTED}><StateChip kind="not_recorded" /> {view.reason}</p>
          {view.canSync && <a href={view.connectHref} className={`${LINK} inline-flex min-h-[44px] items-center sm:min-h-0`} data-testid="x-connect">Connect X</a>}
        </div>
      )}
      {view.state === 'not_recorded' && <p className={MUTED} data-testid="x-not-recorded"><StateChip kind="not_recorded" /> {view.reason}</p>}

      {ok && (
        <>
          {revenue && (
            <p className={LINE} data-testid="x-not-revenue">{view.note} <b className="font-semibold">∅ {NOT_COUNTED}</b></p>
          )}
          <Followers f={view.followers} source={view.source} revenue={revenue} mayDelete={mayDelete} busy={busy} onDelete={askFollowers} />
          {dialog('audience', view.followers.id)}
          {view.months.length > 0 && <Months months={view.months} revenue={revenue} />}
          <p className={MUTED}>
            {ENGAGEMENT_NOTE} {revenue
              ? 'Only the followers snapshot can be deleted; months are computed. There is no total that mixes X with revenue.'
              : 'Months are computed from posts and snapshots, so a month has no Delete.'}
          </p>
          {!revenue && (view.posts.length > 0
            ? <Posts posts={all ? view.posts : view.posts.slice(0, POSTS_FIRST)} total={view.posts.length} mayDelete={mayDelete} busy={busy} onDelete={askPost} dialog={(p) => dialog('post', p.id)} />
            : <p className={MUTED} data-testid="x-no-posts"><StateChip kind="not_recorded" /> No post of yours has landed yet.</p>)}
          {!revenue && view.posts.length > POSTS_FIRST && (
            <button type="button" className={`${LINK} min-h-[44px] self-start sm:min-h-0`} aria-expanded={all} data-testid="x-show-all" onClick={() => setAll((v) => !v)}>
              {all ? `Show the newest ${POSTS_FIRST}` : `Show all ${view.posts.length}`}
            </button>
          )}
          {!revenue && view.note && <p className={MUTED} data-testid="x-note">{view.note}</p>}
        </>
      )}
      {!revenue && view.linked && view.canSync && (
        <p className={MUTED} data-testid="x-publishing">Publishing to X is turned on or off on <a href={CONNECT_HREF} className={LINK}>your X connector page</a>.</p>
      )}
      {reader && <p className={MUTED} data-testid="x-reader"><StateChip kind="refused" label="Read only" /> No Sync or Delete for you here.</p>}
      {deleted && <p role="status" className={MUTED} data-testid="x-deleted">{deleted}</p>}
    </section>
  );
}

function Heading({ slug, focusRef }) {
  return (
    <h2 ref={focusRef} tabIndex={-1} id={`from-x-title-${slug}`} className="m-0 inline-flex items-center gap-1.5 text-[15px] font-extrabold tracking-[-.015em] text-axal-ink dark:text-gray-100">
      <span className="inline-flex" data-testid="x-mark"><BrandIcon provider="x" variant="bare" tone="current" size={14} /></span>
      {slug === 'revenue-and-traction' ? 'From X · audience' : 'From X'}
    </h2>
  );
}

function NotRecorded({ reason, testId }) {
  return <span className="inline-flex flex-wrap items-center gap-1.5" data-testid={testId}><StateChip kind="not_recorded" />{reason && <span className={MUTED}>{reason.replace(/^Not recorded: /, '')}</span>}</span>;
}

function Followers({ f, source, revenue, mayDelete, busy, onDelete }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-axal-hairline px-3 py-2.5 dark:border-gray-800" data-testid="x-followers">
      <div className="flex min-w-0 flex-col gap-0.5">
        <h3 className={SUB}>{revenue ? 'Followers now' : 'Followers at the latest sync'}</h3>
        {f.recorded ? (
          <p className="m-0 flex flex-wrap items-baseline gap-2">
            <span className="text-[20px] font-extrabold tabular-nums tracking-[-.02em] text-axal-ink dark:text-gray-100">{f.text}</span>
            {f.change && <span className={MUTED} data-testid="x-followers-change">{f.change}</span>}
          </p>
        ) : <NotRecorded reason={f.reason} />}
        <p className={MUTED}>{[source, 'one snapshot per sync day'].filter(Boolean).join(' · ')}</p>
      </div>
      {mayDelete && f.id != null && (
        <button type="button" disabled={busy != null} data-testid="x-delete-followers" onClick={onDelete}
          aria-label={`Delete the followers snapshot of ${f.on || 'this sync'}`} className={`${DELETE} min-h-[44px] sm:min-h-0`}>Delete…</button>
      )}
    </div>
  );
}

const followersText = (f) => <>{f.text}{f.on && <> · <span className="whitespace-nowrap">sync {f.on}</span></>}</>;

function Months({ months, revenue }) {
  const columns = [['followers', 'Followers at the month’s last sync'], ...(revenue ? [] : [['posts', 'Posts that month']]), ['impressions', 'Impressions (sum)'], ['engagement', 'Engagement · computed']];
  const caption = 'By month · the newest six months';
  const label = (m) => <>{m.label}{m.toDate && <span className="font-normal text-axal-muted dark:text-gray-400"> · to date</span>}</>;
  const value = (m, k) => (m[k].recorded ? (k === 'followers' ? followersText(m[k]) : m[k].text) : <NotRecorded reason={m[k].reason} />);
  return (
    <div className="flex min-w-0 flex-col gap-1.5" data-testid="x-months">
      <table className="hidden w-full border-collapse text-left text-[12.5px] md:table">
        <caption className={`${SUB} pb-1.5 text-left`}>{caption}</caption>
        <thead><tr className="border-b border-axal-hairline dark:border-gray-800">
          <th scope="col" className={TH}>Month</th>{columns.map(([k, l]) => <th key={k} scope="col" className={TH}>{l}</th>)}
        </tr></thead>
        <tbody>{months.map((m) => [
          <tr key={m.period} className={`align-top ${m.notes.length ? '' : ROW}`} data-testid={`x-month-${m.period}`}>
            <th scope="row" className="whitespace-nowrap py-1.5 pr-3 text-left font-semibold text-axal-ink dark:text-gray-100">{label(m)}</th>
            {columns.map(([k]) => <td key={k} className="py-1.5 pr-3 tabular-nums text-axal-ink dark:text-gray-100">{value(m, k)}</td>)}
          </tr>,
          m.notes.length > 0 && <tr key={`${m.period}-note`} className={ROW}><td colSpan={columns.length + 1} className="pb-1.5 text-[12px] text-axal-muted dark:text-gray-400" data-testid={`x-month-note-${m.period}`}>{m.notes.join(' · ')}</td></tr>,
        ])}</tbody>
      </table>
      <h3 className={`${SUB} md:hidden`}>{caption}</h3>
      <ul className="m-0 flex list-none flex-col gap-2 p-0 md:hidden">
        {months.map((m) => (
          <li key={m.period} className={MINI} data-testid={`x-month-card-${m.period}`}>
            <span className="text-[13px] font-semibold text-axal-ink dark:text-gray-100">{label(m)}</span>
            <dl className="m-0 flex flex-col gap-1">
              {columns.map(([k, l]) => <div key={k} className="flex flex-wrap items-baseline justify-between gap-x-3"><dt className={MUTED}>{l}</dt><dd className="m-0 text-[13px] tabular-nums text-axal-ink dark:text-gray-100">{value(m, k)}</dd></div>)}
            </dl>
            {m.notes.map((n) => <span key={n} className={MUTED}>{n}</span>)}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Posts({ posts, total, mayDelete, busy, onDelete, dialog }) {
  const columns = POST_FIGURES.length + (mayDelete ? 2 : 1);
  const open = (p) => p.href && <a href={p.href} target="_blank" rel="noopener noreferrer" aria-label={`Open on X ↗ the post of ${p.label}, in a new tab`} className={`${LINK} inline-flex items-center max-md:min-h-[44px]`}>Open on X ↗</a>;
  const del = (p, where) => mayDelete && (
    <button type="button" disabled={busy != null} data-testid={`x-delete-post-${where}${p.id}`} onClick={() => onDelete(p)} aria-label={`Delete the post of ${p.label}`}
      className={`${DELETE} max-md:min-h-[44px]`}>Delete…</button>
  );
  return (
    <div className="flex min-w-0 flex-col gap-1.5" data-testid="x-posts">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className={SUB} id="x-posts-title">Your posts · newest first</h3>
        <span className={MUTED} data-testid="x-posts-shown">{posts.length} of {total} shown · no post text is stored</span>
      </div>
      <table className="hidden w-full border-collapse text-left text-[12.5px] md:table" aria-labelledby="x-posts-title">
        <thead><tr className="border-b border-axal-hairline dark:border-gray-800">
          <th scope="col" className={TH}>Posted</th>
          {POST_FIGURES.map(([k, l]) => <th key={k} scope="col" className={`${TH} text-right`}>{l}</th>)}
          {mayDelete && <th scope="col" className={TH}><span className="sr-only">Actions</span></th>}
        </tr></thead>
        <tbody>{posts.map((p) => [
            <tr key={p.id} className={`align-top ${p.note ? '' : ROW}`} data-testid={`x-post-${p.id}`}>
              <th scope="row" className="py-1.5 pr-3 text-left font-normal">
                <span className="whitespace-nowrap font-semibold text-axal-ink dark:text-gray-100">{p.label}</span>{p.href && ' · '}{open(p)}
                {p.source && <span className={`block ${MUTED}`}>{p.source}</span>}
              </th>
              {p.none
                ? <td colSpan={POST_FIGURES.length} className="py-1.5 pr-3"><NotRecorded reason={p.none} /></td>
                : POST_FIGURES.map(([k]) => <td key={k} className="py-1.5 pr-3 text-right tabular-nums text-axal-ink dark:text-gray-100">{p[k].recorded ? p[k].text : <NotRecorded />}</td>)}
              {mayDelete && <td className="py-1.5 text-right">{del(p, '')}</td>}
            </tr>,
            p.note && <tr key={`${p.id}-note`} className={ROW}><td colSpan={columns} className="pb-1.5 text-[12px] text-axal-muted dark:text-gray-400" data-testid={`x-post-note-${p.id}`}>{p.note}</td></tr>,
        ])}</tbody>
      </table>
      <ul className="m-0 flex list-none flex-col gap-2 p-0 md:hidden">
        {posts.map((p) => (
          <li key={p.id} className={MINI} data-testid={`x-post-card-${p.id}`}>
            <span className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex flex-wrap items-center gap-x-2"><b className="text-[13px] font-semibold text-axal-ink dark:text-gray-100">{p.label}</b>{open(p)}</span>
              {del(p, 'card-')}
            </span>
            {p.none ? <NotRecorded reason={p.none} /> : (
              <dl className="m-0 grid grid-cols-2 gap-1.5">
                {POST_FIGURES.map(([k, l]) => <div key={k} className="flex flex-col"><dt className={MUTED}>{l}</dt><dd className="m-0 text-[13px] font-bold tabular-nums text-axal-ink dark:text-gray-100">{p[k].recorded ? p[k].text : <NotRecorded />}</dd></div>)}
              </dl>
            )}
            {p.note && <span className={MUTED}>{p.note}</span>}
            {p.source && <span className={MUTED}>{p.source}</span>}
          </li>
        ))}
      </ul>
      {posts.map((p) => <React.Fragment key={p.id}>{dialog(p)}</React.Fragment>)}
    </div>
  );
}

/** S17: a small dialog (a bottom sheet on a phone); focus starts on Cancel and goes back to where it was. A failed delete says the row stays. */
function ConfirmDelete({ item, busy, onCancel, onDelete }) {
  const cancel = useRef(null);
  const box = useRef(null);
  useEffect(() => {
    const opener = document.activeElement;
    cancel.current?.focus?.();
    return () => { if (opener?.isConnected && (!document.activeElement || document.activeElement === document.body)) opener.focus?.(); };
  }, []);
  const keys = (e) => {
    if (e.key === 'Escape' && !busy) { onCancel(); return; }
    if (e.key !== 'Tab') return;
    const stops = Array.from(box.current?.querySelectorAll?.('button:not([disabled])') || []);
    if (!stops.length) return;
    const at = stops.indexOf(document.activeElement);
    const next = e.shiftKey ? (at <= 0 ? stops.length - 1 : at - 1) : (at === stops.length - 1 ? 0 : at + 1);
    e.preventDefault(); stops[next].focus();
  };
  return (
    <div className="max-md:fixed max-md:inset-0 max-md:z-50 max-md:flex max-md:items-end max-md:bg-black/40">
      <div ref={box} role="dialog" aria-modal="true" aria-labelledby="x-delete-title" aria-describedby="x-delete-what" data-testid="x-delete-dialog" onKeyDown={keys}
        className="flex w-full flex-col gap-2 rounded-lg border border-axal-hairline bg-white px-3 py-3 shadow-lg dark:border-gray-700 dark:bg-gray-900 max-md:rounded-b-none">
        <h4 id="x-delete-title" className="m-0 text-[14px] font-bold text-axal-ink dark:text-gray-100">{item.title}</h4>
        <p id="x-delete-what" className={LINE}>It stays deleted through later syncs.</p>
        {item.failed && <p role="alert" className="m-0 text-[12.5px] font-semibold text-red-800 dark:text-red-300" data-testid="x-delete-failed">Not deleted. The row stays.</p>}
        <div className="flex flex-wrap gap-2">
          <button ref={cancel} type="button" disabled={busy} onClick={onCancel} className={`${GHOST} min-h-[44px] md:min-h-0`} data-testid="x-delete-cancel">Cancel</button>
          <button type="button" disabled={busy} onClick={onDelete} data-testid="x-delete-confirm"
            className="min-h-[44px] rounded-md bg-red-700 px-3 py-1 text-[12px] font-bold text-white hover:bg-red-800 disabled:opacity-50 md:min-h-0">{busy ? 'Deleting…' : item.failed ? 'Try again' : 'Delete'}</button>
        </div>
      </div>
    </div>
  );
}

const CARD = 'flex min-w-0 scroll-mt-4 flex-col gap-3 rounded-xl border border-axal-hairline bg-white px-[18px] py-4 dark:border-gray-800 dark:bg-gray-900';
const MINI = 'flex flex-col gap-1.5 rounded-lg border border-axal-hairline px-3 py-2.5 dark:border-gray-800';
const ROW = 'border-b border-axal-hairline last:border-0 dark:border-gray-800';
const SUB = 'm-0 text-[11px] font-bold uppercase tracking-axal-label text-axal-muted dark:text-gray-400';
const TH = 'py-1 pr-3 text-[11px] font-bold uppercase tracking-axal-label text-axal-muted dark:text-gray-400';
const LINE = 'm-0 text-[12.5px] text-axal-ink dark:text-gray-200';
const MUTED = 'm-0 text-[12px] text-axal-muted dark:text-gray-400';
const BANNER = 'm-0 flex flex-wrap items-center gap-2 rounded-lg border border-axal-hairline bg-axal-ground px-3 py-2 text-[12.5px] text-axal-ink dark:border-gray-800 dark:bg-gray-800/60 dark:text-gray-100';
const GHOST = 'rounded-md border border-axal-hairline px-2.5 py-0.5 text-[11.5px] font-bold text-axal-ink disabled:opacity-50 dark:border-gray-700 dark:text-gray-200';
const LINK = 'text-[12px] font-bold text-axal-violet-deep underline underline-offset-2 dark:text-violet-300';
const DELETE = 'text-[12px] font-semibold text-red-700 underline-offset-2 hover:underline disabled:opacity-50 dark:text-red-300';
