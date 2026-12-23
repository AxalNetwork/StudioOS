/**
 * D9070 (#9070): Admin › Network sources, the shared source import review console, built to the approved canvas
 * `design/incoming/Network Shared Source Import Page.dc.html` (D7679) on the #7674 routes that are on main.
 *
 * Four tabs at their own addresses: staged organisations with readiness and provenance (NSI-10/NSI-12B), identity
 * review (NSI-07), the organisation-only controlled apply with its partial and resumable result (NSI-11), and the
 * runs board of NSI-01 on the import-run read (D10090, #10090), and the boards whose reads do not exist yet, named as
 * gaps (NSI-01's sources, NSI-02 to NSI-06, NSI-08, NSI-09). Owner constraints (#7739 Q3 B,
 * #7674, #7681): no contact column, personal profile link or person record is uploaded or shown here, the people
 * apply is never called, and the Worker refuses an upload not reviewed for its own environment (no environment is held
 * today: `HELD_APPLY_ENVIRONMENTS` in `networkDirectoryApply.ts` is empty, D7674-p5). Every read and
 * write is Super Admin; writes pass the write bar (TOTP and step-up, answered by the global step-up prompt).
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import AdminPageHeader, { HeaderTab } from '../../ui/AdminPageHeader.jsx';
import Lightbox from '../../ui/Lightbox.jsx';
import { DataState, StateChip, Unreadable, Unrecorded } from '../../ui/Honesty.jsx';
import { networkDirectoryAdminApi as adminApi } from '../../lib/api/networkDirectoryAdmin.js';
import {
  PUBLICATION_WORDS, REVIEW_WORDS, applyOutcome, applyRefusal, blockerWord, idempotencyKey, preflightUpload, reviewTouchesPerson, runView,
} from './networkSourcesModel.js';

const BASE = '/admin/network-sources';
const TABS = [
  { key: 'entries', to: BASE, label: 'Staged organizations' },
  { key: 'review', to: `${BASE}/review`, label: 'Identity review' },
  { key: 'apply', to: `${BASE}/apply`, label: 'Organization apply' },
  { key: 'coverage', to: `${BASE}/coverage`, label: 'Sources and coverage' },
];
export const tabOf = (pathname = '') => (TABS.find((t) => t.key !== 'entries' && (pathname === t.to || pathname.startsWith(`${t.to}/`))) || TABS[0]).key;

const CARD = 'rounded-[12px] border border-axal-hairline bg-white p-4 dark:border-gray-700 dark:bg-gray-900';
const H2 = 'm-0 text-[15px] font-bold text-axal-ink dark:text-gray-100';
const SUB = 'm-0 text-[13px] leading-normal text-axal-muted dark:text-gray-400';
const MONO = 'font-mono text-[11.5px] text-axal-ink dark:text-gray-200';
const BTN = 'inline-flex min-h-[44px] items-center justify-center rounded-[9px] border border-axal-hairline bg-white px-3 text-[13px] font-semibold text-axal-ink disabled:opacity-50 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 sm:min-h-[36px]';
const BTN_P = 'inline-flex min-h-[44px] items-center justify-center rounded-[9px] bg-axal-violet px-3 text-[13px] font-semibold text-white disabled:opacity-50 dark:bg-violet-600 sm:min-h-[36px]';
const INPUT = 'min-h-[44px] w-full rounded-[9px] border border-axal-hairline bg-white px-3 text-[13px] text-axal-ink dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 sm:min-h-[36px]';
const TH = 'px-3 py-2 text-left font-mono text-[11px] font-semibold uppercase tracking-[.06em] text-axal-muted dark:text-gray-400';
const TD = 'border-t border-axal-hairline px-3 py-2.5 align-top text-[13px] text-axal-ink dark:border-gray-800 dark:text-gray-100';
const NOTE = 'flex gap-2.5 rounded-[10px] border border-axal-hairline bg-white px-3 py-2.5 text-[13px] text-axal-ink dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100';

const fmt = (stamp) => (typeof stamp === 'string' && stamp ? stamp.replace('T', ' ').replace(/\.\d+Z?$|Z$/, '').slice(0, 16) : null);

const LOADING = { status: 'loading', data: null, error: null };

/**
 * One read: `{ status: 'loading' | 'ready' | 'refused' | 'error', data, error }`, with `reload`. With `keep`, a reload
 * leaves the last good answer on screen (`refreshing`), and one that fails says so beside it (`stale`); a refusal
 * still clears it, since the reader may no longer see it.
 */
function useRead(load, deps, { keep = false } = {}) {
  const [state, setState] = useState(LOADING);
  const [tick, setTick] = useState(0);
  const read = useRef(-1);
  useEffect(() => {
    let live = true;
    const again = keep && read.current !== tick;
    read.current = tick;
    setState((s) => (again && s.status === 'ready' ? { ...s, refreshing: true } : LOADING));
    load().then(
      (data) => { if (live) setState({ status: 'ready', data, error: null }); },
      (error) => {
        if (!live) return;
        const refused = error?.status === 403;
        setState((s) => (again && !refused && s.status === 'ready'
          ? { status: 'ready', data: s.data, error, stale: true }
          : { status: refused ? 'refused' : 'error', data: null, error }));
      },
    );
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);
  return { ...state, reload: useCallback(() => setTick((t) => t + 1), []) };
}

function ReadState({ read, what, claim }) {
  if (read.status === 'loading') return <DataState state="loading" size="block" />;
  if (read.status === 'refused') {
    return (
      <DataState state="refused" what={what} reason="Only a Super Admin reads the shared directory's operator views. A support session reads but never changes them." claim={read.error?.message} size="block" data-testid="nsrc-refused" />
    );
  }
  return <Unreadable what={what} claim={claim} onRetry={read.reload} size="block" />;
}

function NoSend() {
  return (
    <div className={NOTE} data-testid="nsrc-nosend">
      <span aria-hidden="true" className="font-bold text-axal-violet dark:text-violet-300">i</span>
      <p className="m-0"><b>Nothing here contacts anyone.</b> Staging, reviewing, merging and publishing create no account, invitation, notification, tie, consent or outreach. Only organizations are imported here: no person record, contact column or personal profile link is uploaded or shown (#7739 Q3 B).</p>
    </div>
  );
}

function Segment({ label, value, options, onChange, testId }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-1.5" data-testid={testId}>
      {options.map(([v, word]) => (
        <button key={v} type="button" role="radio" aria-checked={value === v} onClick={() => onChange(v)}
          className={`min-h-[44px] rounded-full border px-3 text-[12.5px] font-semibold sm:min-h-[32px] ${value === v
            ? 'border-axal-violet bg-axal-lavender text-axal-violet-deep dark:border-violet-500 dark:bg-violet-950/40 dark:text-violet-200'
            : 'border-axal-hairline bg-white text-axal-ink dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100'}`}>{word}</button>
      ))}
    </div>
  );
}

/**
 * One operator act: a reason, then the call with a fresh idempotency key. The step-up prompt answers a
 * `step_up_required` refusal by itself; any other refusal is shown with its sentence and nothing is retried.
 */
function ActForm({ label, verb, fields = [], onSubmit, onDone, testId, danger = false }) {
  const [reason, setReason] = useState('');
  const [values, setValues] = useState({});
  const [state, setState] = useState({ phase: 'idle', message: '' });
  const key = useRef(null);
  const submit = async (e) => {
    e.preventDefault();
    if (state.phase === 'submitting') return;
    // One key per intent: a retry after a lost answer replays the first write instead of making a second.
    if (!key.current) key.current = idempotencyKey();
    setState({ phase: 'submitting', message: '' });
    try {
      const out = await onSubmit({ ...values, reason: reason.trim(), idempotency_key: key.current });
      key.current = null;
      setState({ phase: 'done', message: out?.replayed ? 'Already recorded; this was a replay and nothing changed.' : 'Recorded.' });
      onDone?.(out);
    } catch (err) {
      if (err?.status && err.status < 500) key.current = null;
      setState({ phase: 'refused', message: err?.message || 'Refused.' });
    }
  };
  const id = `nsrc-${testId}`;
  return (
    <form onSubmit={submit} className="flex flex-col gap-2" data-testid={id}>
      <b className="text-[13px] text-axal-ink dark:text-gray-100">{label}</b>
      {fields.map((f) => (
        <label key={f.name} className="flex flex-col gap-1 text-[12px] text-axal-muted dark:text-gray-400">{f.label}
          {f.options ? (
            <select className={INPUT} value={values[f.name] ?? ''} onChange={(e) => setValues((v) => ({ ...v, [f.name]: e.target.value }))}>
              {f.options.map(([v, w]) => <option key={v} value={v}>{w}</option>)}
            </select>
          ) : <input className={INPUT} value={values[f.name] ?? ''} onChange={(e) => setValues((v) => ({ ...v, [f.name]: e.target.value }))} required={f.required} />}
        </label>
      ))}
      <label className="flex flex-col gap-1 text-[12px] text-axal-muted dark:text-gray-400">Reason (kept in history)
        <input className={INPUT} value={reason} onChange={(e) => setReason(e.target.value)} minLength={3} maxLength={500} required />
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" className={danger ? BTN : BTN_P} disabled={state.phase === 'submitting' || reason.trim().length < 3}>{state.phase === 'submitting' ? 'Recording…' : verb}</button>
        {state.phase === 'done' ? <span role="status" className="text-[12.5px] text-axal-positive dark:text-emerald-400">{state.message}</span> : null}
        {state.phase === 'refused' ? <span role="alert" className="text-[12.5px] text-axal-ink dark:text-gray-100"><StateChip kind="refused" /> {state.message}</span> : null}
      </div>
    </form>
  );
}

function Readiness({ readiness }) {
  if (!readiness) return <DataState state="not_applicable" reason="A merged-away entry has no readiness of its own; read its canonical entry." />;
  if (readiness.ready) return <span className="text-[12.5px] font-semibold text-axal-positive dark:text-emerald-400">● Ready to publish</span>;
  return (
    <ul className="m-0 flex list-none flex-col gap-0.5 p-0 text-[12.5px] text-axal-ink dark:text-gray-200">
      {(readiness.blockers || []).map((b) => <li key={b}><span aria-hidden="true">⊘ </span>{blockerWord(b)}</li>)}
    </ul>
  );
}

/* ── Staged organizations ─────────────────────────────────────────────── */

const STATUS_OPTIONS = [['staged', 'Staged'], ['published', 'Published'], ['suppressed', 'Suppressed'], ['archived', 'Archived'], ['all', 'All']];

function EntriesTab({ onOpen, tick }) {
  const [status, setStatus] = useState('staged');
  const [pages, setPages] = useState([]);
  const read = useRead(() => adminApi.entries({ status, kind: 'organization', limit: 25 }), [status, tick]);
  useEffect(() => { setPages([]); }, [status, tick]);
  const [more, setMore] = useState({ busy: false, failed: false });
  const first = read.data;
  const entries = useMemo(() => [...(first?.entries || []), ...pages.flatMap((p) => p.entries || [])]
    .filter((e) => e.kind === 'organization'), [first, pages]);
  const cursor = pages.length ? pages[pages.length - 1].next_cursor : first?.next_cursor;
  const loadMore = async () => {
    setMore({ busy: true, failed: false });
    try { const p = await adminApi.entries({ status, kind: 'organization', limit: 25, cursor }); setPages((ps) => [...ps, p]); setMore({ busy: false, failed: false }); }
    catch { setMore({ busy: false, failed: true }); }
  };
  return (
    <section className={`${CARD} flex flex-col gap-3`} aria-labelledby="nsrc-entries-h" data-testid="nsrc-entries">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="nsrc-entries-h" className={H2}>Organizations in the shared directory</h2>
        {read.status === 'ready' ? <span className={SUB} data-testid="nsrc-entries-count">{entries.length} of {first.total} shown</span> : null}
      </div>
      <Segment label="Publication status" value={status} options={STATUS_OPTIONS} onChange={setStatus} testId="nsrc-status" />
      {read.status !== 'ready' ? <ReadState read={read} what="Staged organizations" claim="This is not a claim that nothing is staged." /> : !entries.length ? (
        <DataState state="none" size="block" data-testid="nsrc-entries-none">No organization is {status === 'all' ? 'in the directory' : PUBLICATION_WORDS[status]?.toLowerCase() || status} yet.</DataState>
      ) : (
        <>
          <table className="hidden w-full border-collapse md:table">
            <thead><tr><th scope="col" className={TH}>Organization</th><th scope="col" className={TH}>Source</th><th scope="col" className={TH}>Observed</th><th scope="col" className={TH}>Status</th><th scope="col" className={TH}>Readiness</th><th scope="col" className={TH}><span className="sr-only">Open</span></th></tr></thead>
            <tbody>
              {entries.map((e) => (
                <tr key={e.uid} data-testid="nsrc-entry-row">
                  <td className={TD}><b>{e.name}</b><small className={`block ${MONO}`}>{e.uid}</small></td>
                  <td className={TD}>{e.source?.name || <Unrecorded reason="The source has no name on record." />}</td>
                  <td className={`${TD} font-mono text-[12px]`}>{fmt(e.source?.observed_at) || <Unrecorded />}</td>
                  <td className={TD}>{PUBLICATION_WORDS[e.publication_status] || e.publication_status}</td>
                  <td className={TD}><Readiness readiness={e.readiness} /></td>
                  <td className={TD}><button type="button" className={BTN} onClick={() => onOpen(e.uid)}>Provenance</button></td>
                </tr>
              ))}
            </tbody>
          </table>
          <ul className="m-0 flex list-none flex-col gap-2 p-0 md:hidden">
            {entries.map((e) => (
              <li key={e.uid} className="flex flex-col gap-1.5 rounded-[10px] border border-axal-hairline p-3 dark:border-gray-700" data-testid="nsrc-entry-card">
                <div className="flex items-start justify-between gap-2"><b className="text-[14px] text-axal-ink dark:text-gray-100">{e.name}</b><span className="text-[12px] text-axal-muted dark:text-gray-400">{PUBLICATION_WORDS[e.publication_status] || e.publication_status}</span></div>
                <small className={SUB}>{e.source?.name || 'Source not recorded'} · {fmt(e.source?.observed_at) || 'date not recorded'}</small>
                <Readiness readiness={e.readiness} />
                <button type="button" className={BTN} onClick={() => onOpen(e.uid)}>Provenance</button>
              </li>
            ))}
          </ul>
          {cursor ? (
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className={BTN} onClick={loadMore} disabled={more.busy}>{more.busy ? 'Reading…' : 'Show 25 more'}</button>
              {more.failed ? <Unreadable what="The next page" claim="The rows above are still the true first rows." announce="after-action" /> : null}
            </div>
          ) : null}
        </>
      )}
      <p className={SUB}>People are not listed here. The people import is not authorized, so no person record is read into this console (#7739 Q3 B).</p>
    </section>
  );
}

/* ── Provenance sheet (one organization) ──────────────────────────────── */

function ProvenanceSheet({ uid, onClose, onChanged }) {
  const [tick, setTick] = useState(0);
  const read = useRead(() => adminApi.entry(uid), [uid, tick]);
  const changed = () => { setTick((t) => t + 1); onChanged(); };
  const d = read.data;
  const entry = d?.entry;
  const person = entry?.kind === 'person';
  const pendingReviews = (d?.reviews || []).filter((r) => r.status === 'pending');
  return (
    <Lightbox label="Provenance" onClose={onClose} phone="sheet" width={680} size="tall" testId="nsrc-sheet"
      eyebrow="Content › Network sources" title={entry && !person ? entry.name : 'Provenance'}>
      <div className="flex flex-col gap-4">
        {read.status !== 'ready' ? <ReadState read={read} what="This entry" claim="This is not a claim that the entry has no history." /> : person ? (
          <DataState state="refused" what="This entry" reason="It is a person. People records are not shown or imported in this console (#7739 Q3 B)." size="block" data-testid="nsrc-person-refused" />
        ) : (
          <>
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-[13px]">
              <dt className={SUB}>Reference</dt><dd className={`m-0 ${MONO}`}>{entry.uid}</dd>
              <dt className={SUB}>Source</dt><dd className={`m-0 ${MONO}`}>{entry.source_uid} · {entry.source_external_id}</dd>
              <dt className={SUB}>Status</dt><dd className="m-0 text-axal-ink dark:text-gray-100">{PUBLICATION_WORDS[entry.publication_status] || entry.publication_status}</dd>
              <dt className={SUB}>Verification</dt><dd className="m-0 text-axal-ink dark:text-gray-100">{entry.verification === 'unverified_source_claim' ? 'Unverified source claim' : entry.verification}</dd>
              <dt className={SUB}>Observed</dt><dd className="m-0 font-mono text-[12px] text-axal-ink dark:text-gray-100">{fmt(entry.observed_at) || <Unrecorded />}</dd>
              <dt className={SUB}>Linked</dt><dd className="m-0 text-axal-ink dark:text-gray-100">{entry.company_linked ? 'Linked to a company on Axal' : 'No company link'}</dd>
              <dt className={SUB}>Readiness</dt><dd className="m-0"><Readiness readiness={d.readiness} /></dd>
              {d.merged_into ? <><dt className={SUB}>Merged into</dt><dd className={`m-0 ${MONO}`}>{d.merged_into}</dd></> : null}
            </dl>

            <section aria-labelledby="nsrc-obs-h" className="flex flex-col gap-2">
              <h3 id="nsrc-obs-h" className={H2}>Source observations</h3>
              {d.observations?.length ? (
                <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
                  {d.observations.map((o) => (
                    <li key={o.uid} className="rounded-[9px] border border-axal-hairline px-3 py-2 text-[12.5px] dark:border-gray-700" data-testid="nsrc-observation">
                      <span className={MONO}>{o.source_uid} · {o.external_record_id}</span> · <b className="text-axal-ink dark:text-gray-100">{o.disposition}</b> · <span className="font-mono text-axal-muted dark:text-gray-400">{fmt(o.observed_at)}</span>
                      {o.reasons?.length ? <small className={`block ${SUB}`}>{o.reasons.join(' · ')}</small> : null}
                    </li>
                  ))}
                </ul>
              ) : <DataState state="none" size="block">No source observation is recorded.</DataState>}
            </section>

            <section aria-labelledby="nsrc-kept-h" className="flex flex-col gap-1.5">
              <h3 id="nsrc-kept-h" className={H2}>Kept with it</h3>
              <p className={SUB} data-testid="nsrc-preserved">{Object.entries(d.preserved || {}).map(([k, v]) => `${v} ${k.replace(/_/g, ' ')}`).join(' · ')}</p>
              <p className={SUB}>Counted, never read: members’ private notes and books are not opened here.</p>
            </section>

            <section aria-labelledby="nsrc-alias-h" className="flex flex-col gap-2">
              <h3 id="nsrc-alias-h" className={H2}>Aliases</h3>
              {d.aliases?.length ? (
                <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
                  {d.aliases.map((a) => (
                    <li key={a.uid} className="flex flex-col gap-1.5 rounded-[9px] border border-axal-hairline px-3 py-2 text-[13px] dark:border-gray-700">
                      <span className="text-axal-ink dark:text-gray-100"><b>{a.alias}</b> · {a.status}{a.origin ? ` · ${a.origin}` : ''}</span>
                      {a.status === 'active' ? <ActForm label="Withdraw this alias" verb="Withdraw" danger testId={`withdraw-${a.uid}`}
                        onSubmit={(b) => adminApi.withdrawAlias(a.uid, { idempotency_key: b.idempotency_key, reason: b.reason })} onDone={changed} /> : null}
                    </li>
                  ))}
                </ul>
              ) : <DataState state="none" size="block">No alias is recorded.</DataState>}
              {!d.merged_into ? <ActForm label="Add an alias" verb="Add alias" testId="alias" fields={[{ name: 'alias', label: 'Another name for this organization', required: true }]}
                onSubmit={(b) => adminApi.addAlias(entry.uid, { alias: b.alias, idempotency_key: b.idempotency_key, reason: b.reason })} onDone={changed} /> : null}
            </section>

            {!d.merged_into ? (
              <section aria-labelledby="nsrc-act-h" className="flex flex-col gap-3 border-t border-axal-hairline pt-3 dark:border-gray-700">
                <h3 id="nsrc-act-h" className={H2}>Decide</h3>
                <p className={SUB}>Each act asks for your authenticator and a fresh step-up, and is recorded with your reason.</p>
                {entry.publication_status === 'staged' && d.readiness?.ready ? (
                  <ActForm label="Publish to members" verb="Publish" testId="publish"
                    onSubmit={(b) => adminApi.publish(entry.uid, { idempotency_key: b.idempotency_key, reason: b.reason })} onDone={changed} />
                ) : entry.publication_status === 'staged' ? (
                  <p className={SUB} data-testid="nsrc-publish-blocked"><StateChip kind="refused" label="Not ready" /> Publishing waits until every blocker above is cleared.</p>
                ) : null}
                {['staged', 'published'].includes(entry.publication_status) ? (
                  <ActForm label="Suppress (hide from members; history is kept)" verb="Suppress" danger testId="suppress"
                    onSubmit={(b) => adminApi.suppress(entry.uid, { idempotency_key: b.idempotency_key, reason: b.reason })} onDone={changed} />
                ) : null}
                <ActForm label="Merge into another organization" verb="Merge" danger testId="merge"
                  fields={[{ name: 'into_uid', label: 'The organization’s reference to keep', required: true },
                    ...(pendingReviews.length ? [{ name: 'review_uid', label: 'Resolves review', options: [['', 'None'], ...pendingReviews.map((r) => [r.uid, `${r.uid} · ${r.reason}`])] }] : [])]}
                  onSubmit={(b) => adminApi.merge(entry.uid, { into_uid: b.into_uid?.trim(), review_uid: b.review_uid || undefined, idempotency_key: b.idempotency_key, reason: b.reason })} onDone={changed} />
              </section>
            ) : null}
          </>
        )}
      </div>
    </Lightbox>
  );
}

/* ── Identity review ──────────────────────────────────────────────────── */

const REVIEW_OPTIONS = [['pending', 'Pending'], ['kept_separate', 'Kept separate'], ['resolved', 'Resolved'], ['dismissed', 'Dismissed'], ['all', 'All']];

function Side({ side, label }) {
  if (!side) return <span className={SUB}>{label}: <Unrecorded reason="This review names one source row only.">No second row</Unrecorded></span>;
  return (
    <span className="text-[12.5px] text-axal-ink dark:text-gray-200">
      {label}: <span className={MONO}>{side.source}</span> · {side.entry_kind === 'organization' ? 'Organization' : side.entry_kind === 'person' ? 'Person (not shown)' : 'Kind not recorded'} · {side.disposition} · <span className="font-mono">{fmt(side.observed_at)}</span>
    </span>
  );
}

function ReviewTab({ tick, onChanged }) {
  const [status, setStatus] = useState('pending');
  const [open, setOpen] = useState(null);
  const read = useRead(() => adminApi.reviews({ status, limit: 50 }), [status, tick]);
  const reviews = read.data?.reviews || [];
  return (
    <section className={`${CARD} flex flex-col gap-3`} aria-labelledby="nsrc-review-h" data-testid="nsrc-review">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="nsrc-review-h" className={H2}>Identity review</h2>
        {read.status === 'ready' ? <span className={SUB} data-testid="nsrc-review-count">{reviews.length} of {read.data.total} shown</span> : null}
      </div>
      <p className={SUB}>A name never decides; evidence does. Suggestions read only the shared directory, so members’ private books and hidden records never appear as a hint.</p>
      <Segment label="Review status" value={status} options={REVIEW_OPTIONS} onChange={setStatus} testId="nsrc-review-status" />
      {read.status !== 'ready' ? <ReadState read={read} what="Identity review" claim="This is not a claim that nothing waits for review." /> : !reviews.length ? (
        <DataState state="none" size="block">No review is {REVIEW_WORDS[status]?.toLowerCase() || 'recorded'}.</DataState>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {reviews.map((r) => {
            const person = reviewTouchesPerson(r);
            return (
              <li key={r.uid} className="flex flex-col gap-1.5 rounded-[10px] border border-axal-hairline p-3 dark:border-gray-700" data-testid="nsrc-review-row">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <b className="text-[13.5px] text-axal-ink dark:text-gray-100">{r.reason}</b>
                  <span className="text-[12px] text-axal-muted dark:text-gray-400">{REVIEW_WORDS[r.status] || r.status} · <span className="font-mono">{fmt(r.created_at)}</span></span>
                </div>
                <Side side={r.record} label="Row" />
                <Side side={r.candidate} label="Candidate" />
                {r.status === 'pending' && person ? (
                  <p className={SUB} data-testid="nsrc-review-person"><StateChip kind="not_applicable" label="Held" /> A person is on one side. People are not imported here, so this review is not decided in this console.</p>
                ) : r.status === 'pending' ? (
                  open === r.uid ? (
                    <ActForm label="Decide this review" verb="Record decision" testId={`decide-${r.uid}`}
                      fields={[{ name: 'decision', label: 'Decision', options: [['kept_separate', 'Keep separate: two organizations'], ['dismissed', 'Dismiss: not an identity question']] }]}
                      onSubmit={(b) => adminApi.decideReview(r.uid, { decision: b.decision || 'kept_separate', idempotency_key: b.idempotency_key, reason: b.reason })}
                      onDone={() => { setOpen(null); onChanged(); }} />
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      <button type="button" className={BTN} onClick={() => setOpen(r.uid)}>Decide</button>
                      <span className={SUB}>To link them as one, open the organization’s provenance and merge; the merge resolves the review.</span>
                    </div>
                  )
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {read.status === 'ready' && read.data.next_after ? <p className={SUB}>More reviews follow; decide these first, or narrow the status.</p> : null}
    </section>
  );
}

/* ── Organization apply ───────────────────────────────────────────────── */

function Counts({ rows }) {
  if (!rows.length) return null;
  return (
    <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4" data-testid="nsrc-apply-counts">
      {rows.map(([k, v]) => (
        <div key={k} className="rounded-[9px] border border-axal-hairline px-3 py-2 dark:border-gray-700">
          <dt className="text-[11.5px] text-axal-muted dark:text-gray-400">{k}</dt>
          <dd className="m-0 text-[18px] font-bold text-axal-ink dark:text-gray-100">{v === null ? <Unrecorded /> : v}</dd>
        </div>
      ))}
    </dl>
  );
}

function ApplyTab({ onChanged }) {
  const [file, setFile] = useState(null);
  const [check, setCheck] = useState(null);
  const [run, setRun] = useState({ phase: 'idle', outcome: null, refusal: null });
  const choose = async (e) => {
    const f = e.target.files?.[0];
    setRun({ phase: 'idle', outcome: null, refusal: null });
    if (!f) { setFile(null); setCheck(null); return; }
    setFile(f.name);
    const text = await f.text();
    setCheck(preflightUpload(text, f.size));
  };
  const send = async () => {
    if (!check?.ok || run.phase === 'sending') return;
    setRun({ phase: 'sending', outcome: null, refusal: null });
    try {
      const out = await adminApi.organisationApply(check.upload);
      setRun({ phase: 'answered', outcome: applyOutcome(out), refusal: null, read_back: out?.read_back || null });
      onChanged();
    } catch (err) {
      setRun({ phase: 'refused', outcome: null, refusal: applyRefusal(err) });
    }
  };
  const f = check?.ok ? check.facts : null;
  const resumable = (run.outcome?.kind === 'partial') || run.refusal?.resumable;
  return (
    <section className={`${CARD} flex flex-col gap-3`} aria-labelledby="nsrc-apply-h" data-testid="nsrc-apply">
      <h2 id="nsrc-apply-h" className={H2}>Apply a reviewed organization upload</h2>
      <p className={SUB}>Choose the file the offline planner wrote after review. It is checked here first and again on the server, which re-plans it and refuses any plan that differs from the reviewed one. Entries stay staged; nothing here publishes.</p>
      <div className={NOTE} data-testid="nsrc-apply-rule">
        <span aria-hidden="true" className="font-bold text-axal-violet dark:text-violet-300">i</span>
        <p className="m-0">Applies only an upload reviewed for this environment, against its schema and mapping version. Holding production again is a reviewed code change, never a setting here.</p>
      </div>
      <label className="flex flex-col gap-1 text-[12.5px] text-axal-muted dark:text-gray-400">Reviewed upload (JSON, up to 4 MB)
        <input type="file" accept="application/json,.json" onChange={choose} className={INPUT} data-testid="nsrc-apply-file" />
      </label>
      {check && !check.ok ? (
        <div role="alert" className={NOTE} data-testid="nsrc-preflight-refused"><StateChip kind="refused" label="Not sent" /><p className="m-0">{check.sentence}</p></div>
      ) : null}
      {f ? (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-[13px]" data-testid="nsrc-preflight-facts">
          <dt className={SUB}>File</dt><dd className={`m-0 ${MONO} break-all`}>{file}</dd>
          <dt className={SUB}>Target</dt><dd className={`m-0 ${MONO}`}>{f.target_environment || 'not named'}</dd>
          <dt className={SUB}>Sources</dt><dd className={`m-0 ${MONO}`}>{f.sources.join(' · ') || 'not named'}</dd>
          <dt className={SUB}>Records</dt><dd className="m-0 text-axal-ink dark:text-gray-100">{f.record_count} organization records{f.declared_count !== null && f.declared_count !== f.record_count ? ` · the snapshot declares ${f.declared_count}` : ''}</dd>
          <dt className={SUB}>Snapshot</dt><dd className={`m-0 ${MONO} break-all`}>{f.records_sha256 || 'no digest'}</dd>
          <dt className={SUB}>Plan</dt><dd className={`m-0 ${MONO} break-all`}>{f.run_uid || 'no run id'} · {f.review_manifest_hash || 'no manifest hash'}</dd>
          <dt className={SUB}>Mapping</dt><dd className={`m-0 ${MONO}`}>{f.planner_version || 'not named'} · {f.schema || 'no schema'}</dd>
        </dl>
      ) : null}
      {f ? (
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={BTN_P} onClick={send} disabled={run.phase === 'sending'} data-testid="nsrc-apply-send">
            {run.phase === 'sending' ? 'Applying…' : resumable ? 'Resume with the same upload' : 'Apply reviewed plan'}
          </button>
          <span className={SUB}>Asks for your authenticator and a fresh step-up.</span>
        </div>
      ) : null}
      {run.outcome ? (
        <div role="status" className="flex flex-col gap-2" data-testid={`nsrc-apply-${run.outcome.kind}`}>
          <p className="m-0 text-[13.5px] font-semibold text-axal-ink dark:text-gray-100">
            {run.outcome.kind === 'partial' ? <StateChip kind="partial" label="Partial" /> : null} {run.outcome.headline}
          </p>
          <Counts rows={run.outcome.counts} />
          {run.read_back ? <p className={SUB} data-testid="nsrc-read-back">Read back: {Object.entries(run.read_back.actual || {}).map(([k, v]) => `${k.replace(/_/g, ' ')} ${v}`).join(' · ')}</p> : null}
        </div>
      ) : null}
      {run.refusal ? (
        <div role="alert" className="flex flex-col gap-2" data-testid="nsrc-apply-refused">
          <p className="m-0 text-[13.5px] text-axal-ink dark:text-gray-100"><StateChip kind="refused" label={run.refusal.held ? 'Held' : 'Refused'} /> {run.refusal.sentence}</p>
          {run.refusal.counts.length ? <Counts rows={run.refusal.counts} /> : null}
          {run.refusal.mismatches.length ? <p className={SUB}>Counts that did not reconcile: {run.refusal.mismatches.join(', ')}.</p> : null}
          {run.refusal.wrote ? <p className={SUB}>Some batches were committed before it stopped. They are kept; resume with the same upload.</p> : null}
        </div>
      ) : null}
    </section>
  );
}

/* ── Sources and coverage: the runs board (D10090) and the named gaps ─────── */

const NR = (v) => (v === null || v === undefined ? <Unrecorded /> : v);
const SNAPSHOT_REASON = 'A run stores its input digest, not a snapshot version; storing one needs its own decision (#10107).';

function RunCounts({ v }) {
  return (
    <span className="flex flex-col gap-0.5 text-[13px] text-axal-ink dark:text-gray-100" data-testid="nsrc-run-counts">
      <span>{NR(v.planned.input)} planned: {NR(v.planned.accepted)} accepted, {NR(v.planned.review)} for review, {NR(v.planned.skipped)} skipped</span>
      <span className={SUB}>{v.partial ? `${v.applied.rows} of ${v.planned.input} rows checkpointed so far` : <>{NR(v.applied.rows)} rows checkpointed</>}</span>
    </span>
  );
}

function RunsBoard({ tick }) {
  const read = useRead(() => adminApi.importRuns({ limit: 25 }), [tick], { keep: true });
  const runs = read.status === 'ready' ? (read.data.runs || []).map(runView) : [];
  return (
    <section className={`${CARD} flex flex-col gap-3`} aria-labelledby="nsrc-runs-h" data-testid="nsrc-runs">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="nsrc-runs-h" className={H2}>Runs</h2>
        <div className="flex flex-wrap items-center gap-2">
          {read.status === 'ready' ? <span className={SUB} data-testid="nsrc-runs-count">{runs.length} of {read.data.total} · newest first</span> : <span className="font-mono text-[11px] text-axal-muted dark:text-gray-400">NSI-01</span>}
          {/* Another tab or Super Admin can apply while this one is open; nothing polls, so the read is redone on request. */}
          {read.status === 'ready' ? <button type="button" className={BTN} onClick={read.reload} disabled={read.refreshing} data-testid="nsrc-runs-refresh">{read.refreshing ? 'Refreshing…' : 'Refresh'}</button> : null}
        </div>
      </div>
      {read.stale ? <div role="alert" className={NOTE} data-testid="nsrc-runs-stale"><StateChip kind="stale" label="Not refreshed" /><p className="m-0">The refresh failed. These are the runs read before it; a newer run may be missing.</p></div> : null}
      {read.status !== 'ready' ? <ReadState read={read} what="Import runs" claim="This is not a claim that no run is recorded." /> : !runs.length ? (
        <DataState state="none" size="block" data-testid="nsrc-runs-none">No import run is recorded yet. A run appears once a reviewed apply has planned it.</DataState>
      ) : (
        <>
          <table className="hidden w-full border-collapse md:table">
            <thead><tr><th scope="col" className={TH}>Run</th><th scope="col" className={TH}>Sources</th><th scope="col" className={TH}>Rows</th><th scope="col" className={TH}>Status</th><th scope="col" className={TH}>Actor</th><th scope="col" className={TH}>Started</th></tr></thead>
            <tbody>
              {runs.map((v) => (
                <tr key={v.uid} data-testid="nsrc-run-row">
                  <td className={TD}><span className={MONO}>{v.uid}</span><small className="block text-[12px] text-axal-muted dark:text-gray-400">Mapping {NR(v.mapping)} · Snapshot <Unrecorded reason={SNAPSHOT_REASON} /></small></td>
                  <td className={TD}>{v.sources ? v.sources.join(' · ') : <Unrecorded reason="No row of this run is checkpointed, so no source is named." />}</td>
                  <td className={TD}><RunCounts v={v} /></td>
                  <td className={TD} data-testid="nsrc-run-status">{v.statusWord}{v.completed ? <small className={`block ${MONO}`}>{fmt(v.completed)}</small> : null}{v.refusal?.at ? <small className={`block ${MONO}`}>{fmt(v.refusal.at)}</small> : null}</td>
                  <td className={TD}><Unrecorded reason="A run does not record who applied it; the admin audit log does." /></td>
                  <td className={`${TD} font-mono text-[12px]`}>{fmt(v.started) || <Unrecorded />}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <ul className="m-0 flex list-none flex-col gap-2 p-0 md:hidden">
            {runs.map((v) => (
              <li key={v.uid} className="flex min-w-0 flex-col gap-1.5 rounded-[10px] border border-axal-hairline p-3 dark:border-gray-700" data-testid="nsrc-run-card">
                <div className="flex flex-wrap items-start justify-between gap-2"><span className={`${MONO} break-all`}>{v.uid}</span><span className="text-[12px] text-axal-muted dark:text-gray-400">{v.statusWord}</span></div>
                <small className={SUB}>{v.sources ? v.sources.join(' · ') : 'Sources not recorded'} · started {fmt(v.started) || 'not recorded'}</small>
                <RunCounts v={v} />
                <small className={SUB}>Mapping {v.mapping || 'not recorded'} · snapshot not recorded · actor not recorded</small>
              </li>
            ))}
          </ul>
          {read.data.next_after ? <p className={SUB}>Older runs follow; the 25 newest are shown.</p> : null}
        </>
      )}
      <p className={SUB}>Plan counts are what the reviewed plan expected; checkpointed rows are what the apply has written. A source record is not a person.</p>
    </section>
  );
}

const GAPS = [
  ['Sources', 'NSI-01', 'No per-source list is served: a source’s snapshot, retrieved rows and status are not stored. The runs above name the sources their checkpointed rows came from.'],
  ['Stage a run and snapshot', 'NSI-02, NSI-03', 'No fetch or snapshot read exists. The apply tab shows an upload’s own record count and digest, and a run stores only its input digest.'],
  ['Classify, map and validate', 'NSI-04 to NSI-06', 'These run in the offline planner before review; no route serves their rows.'],
  ['NFX Signal coverage', 'NSI-08', 'Waits on #7681: the NFX field names and the coverage read are not on main.'],
  ['Research link', 'NSI-09', 'No reviewed link from a directory organization to Research is served.'],
  ['Correction and rollback', 'NSI-12', 'Withdrawing one source’s claims or rolling back a run has no route; suppression and alias withdrawal above are recorded.'],
];

function CoverageTab({ tick }) {
  return (
    <>
      <RunsBoard tick={tick} />
      <section className={`${CARD} flex flex-col gap-3`} aria-labelledby="nsrc-gaps-h" data-testid="nsrc-coverage">
        <h2 id="nsrc-gaps-h" className={H2}>Sources and coverage</h2>
        <p className={SUB}>These steps of the import are drawn on the approved canvas but have no store or route yet. Each says so rather than showing a figure.</p>
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {GAPS.map(([what, boards, reason]) => (
            <li key={what} className="flex flex-col gap-1 rounded-[10px] border border-axal-hairline p-3 dark:border-gray-700" data-testid="nsrc-gap">
              <div className="flex flex-wrap items-baseline justify-between gap-2"><b className="text-[13.5px] text-axal-ink dark:text-gray-100">{what}</b><span className="font-mono text-[11px] text-axal-muted dark:text-gray-400">{boards}</span></div>
              <DataState state="not_recorded" reason={reason} />
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

/* ── The page ─────────────────────────────────────────────────────────── */

export default function NetworkSourcesPage() {
  const loc = useLocation();
  const tab = tabOf(loc.pathname);
  const [openUid, setOpenUid] = useState(null);
  const [tick, setTick] = useState(0);
  const changed = useCallback(() => setTick((t) => t + 1), []);
  const current = TABS.find((t) => t.key === tab);
  const tabs = (
    <>
      <HeaderTab to="/admin/network-sources" data-testid="nsrc-tab-entries">Staged organizations</HeaderTab>
      <HeaderTab to="/admin/network-sources/review" data-testid="nsrc-tab-review">Identity review</HeaderTab>
      <HeaderTab to="/admin/network-sources/apply" data-testid="nsrc-tab-apply">Organization apply</HeaderTab>
      <HeaderTab to="/admin/network-sources/coverage" data-testid="nsrc-tab-coverage">Sources and coverage</HeaderTab>
    </>
  );
  return (
    <div className="flex flex-col gap-4 pb-24 lg:pb-10" data-testid="network-sources">
      <AdminPageHeader
        crumb={{ label: 'Content', to: '/admin/content', current: `Network sources › ${current.label}` }}
        title="Network sources"
        pills={[{ label: 'Super Admin', tone: 'hq' }]}
        line="Review staged organizations, decide identity and apply a reviewed organization upload to the shared Network directory. A Super Admin publishes, with step-up."
        tabs={tabs}
        data-testid="nsrc-header"
      />
      <NoSend />
      {tab === 'entries' && <EntriesTab onOpen={setOpenUid} tick={tick} />}
      {tab === 'review' && <ReviewTab tick={tick} onChanged={changed} />}
      {tab === 'apply' && <ApplyTab onChanged={changed} />}
      {tab === 'coverage' && <CoverageTab tick={tick} />}
      {openUid ? <ProvenanceSheet uid={openUid} onClose={() => setOpenUid(null)} onChanged={changed} /> : null}
    </div>
  );
}
