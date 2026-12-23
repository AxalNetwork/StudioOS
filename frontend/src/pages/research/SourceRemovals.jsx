/**
 * D10614 part 5 (canvas RSC-03): the withdrawals on Research › Library › Corrections. Each has three removals, confirmed
 * apart, and is complete only when all three are. It names a source reference, never a title, a passage or a member.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Card, DataState, Pill } from '../../ui';
import { researchLibraryRemovalsApi } from '../../lib/api/researchLibraryRemovals.js';
import { EVIDENCE_LIMIT, EVIDENCE_MIN, TARGET_LABELS, progressLine, targetState, withdrawnLine } from './removalWords.js';

const control = 'min-h-[44px] rounded-[10px] border border-axal-hairline px-3 text-[13px] font-bold text-axal-ink disabled:opacity-60 dark:border-gray-700 dark:text-gray-100';
const quiet = 'text-[12px] text-gray-600 dark:text-gray-400';

export default function SourceRemovals({ onRefused }) {
  const [complete, setComplete] = useState(false);
  const [read, setRead] = useState({ state: 'loading', items: [], next: null, owed: 0 });
  const [more, setMore] = useState('');
  const latest = useRef(0);
  const view = complete ? 'complete' : 'incomplete';

  const load = useCallback(async () => {
    const mine = ++latest.current;
    setRead({ state: 'loading', items: [], next: null, owed: 0 }); setMore('');
    try {
      const page = await researchLibraryRemovalsApi.list(view);
      if (mine === latest.current) setRead({ state: 'ready', items: page.items, next: page.next_cursor, owed: page.index_owed });
    } catch (e) {
      if (mine !== latest.current) return;
      if (e?.status === 403) onRefused();
      else setRead({ state: 'unavailable', items: [], next: null, owed: 0 });
    }
  }, [view, onRefused]);
  useEffect(() => { load(); return () => { latest.current += 1; }; }, [load]);

  const older = async () => {
    const mine = latest.current;
    setMore('busy');
    try {
      const page = await researchLibraryRemovalsApi.list(view, read.next);
      if (mine !== latest.current) return;
      setRead((r) => ({ ...r, items: [...r.items, ...page.items], next: page.next_cursor }));
      setMore('');
    } catch { if (mine === latest.current) setMore('failed'); }
  };
  // A withdrawal that is now complete stays on screen with its new state until the list is read again.
  const changed = (item) => setRead((r) => ({ ...r, items: r.items.map((i) => (i.uid === item.uid ? item : i)) }));

  return (
    <section aria-label="Withdrawals" className="grid gap-3" data-testid="research-removals">
      <label className="flex min-h-[44px] items-center gap-2 text-[13px] text-axal-ink dark:text-gray-100">
        <input type="checkbox" checked={complete} onChange={(e) => setComplete(e.target.checked)} /> Show completed withdrawals
      </label>
      {read.owed > 0 ? (
        <p className="rounded-[8px] border border-amber-200 bg-amber-50/60 px-3 py-2 text-[12.5px] text-gray-800 dark:border-amber-900 dark:bg-amber-950/25 dark:text-gray-200" data-testid="research-removals-owed">
          <span aria-hidden="true">! </span>{read.owed === 1 ? '1 withdrawn source still has' : `${read.owed} withdrawn sources still have`} text in the search index. Ask does not use it. StudioOS tries again every hour, and trying again here is safe.
        </p>
      ) : null}
      {read.state === 'loading' ? (
        <div className="grid gap-2" aria-busy="true">
          {[0, 1].map((i) => <span key={i} className="block h-28 w-full animate-pulse rounded-xl bg-axal-ground dark:bg-gray-800" />)}
          <span className="sr-only">Loading withdrawals</span>
        </div>
      ) : null}
      {read.state === 'unavailable' ? <Card className="p-4"><DataState state="unavailable" what="Withdrawals" claim="This is not a claim that there are none." onRetry={load} retryLabel="Try again" announce="always" /></Card> : null}
      {read.state === 'ready' && !read.items.length ? (
        <Card className="p-4" data-testid="research-removals-empty">
          <p className="text-[14px] font-bold text-axal-ink dark:text-gray-100">{complete ? 'No withdrawal is complete yet.' : 'No withdrawal is waiting.'}</p>
          <p className={`mt-1 ${quiet}`}>A source appears here when a data room stops giving a file that a member added to their Library. Files withdrawn before this list existed are not on it.</p>
        </Card>
      ) : null}
      {read.items.length ? <ol className="grid gap-3">{read.items.map((item) => <li key={item.uid}><Withdrawal item={item} onChanged={changed} /></li>)}</ol> : null}
      {read.next ? (
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={control} disabled={more === 'busy'} onClick={older}>{more === 'busy' ? 'Loading…' : 'Show older'}</button>
          {more === 'failed' ? <span role="alert" className="text-[12px] text-red-700 dark:text-red-300">Older withdrawals did not load.</span> : null}
        </div>
      ) : null}
    </section>
  );
}

function Withdrawal({ item, onChanged }) {
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [said, setSaid] = useState('');
  const [writing, setWriting] = useState(false);
  const [evidence, setEvidence] = useState('');
  const status = useRef(null);
  const target = (key) => item.targets.find((t) => t.key === key);
  const run = async (name, act, done) => {
    if (busy) return;
    setBusy(name); setError(''); setSaid('');
    try {
      const { item: next } = await act();
      onChanged(next);
      setSaid(done(next));
      status.current?.focus();
    } catch (e) { setError(e?.status ? (e.message || 'That was refused.') : 'That was not confirmed. Try again: repeating it is safe.'); }
    finally { setBusy(''); }
  };
  const retry = () => run('retry', () => researchLibraryRemovalsApi.retry(item.uid),
    (next) => (next.targets.find((t) => t.key === 'index').confirmed_at ? 'The text is gone from the index.' : 'The text is still in the index. It will be tried again.'));
  const save = (event) => {
    event.preventDefault();
    run('evidence', async () => { const r = await researchLibraryRemovalsApi.evidence(item.uid, evidence); setWriting(false); return r; }, () => 'Evidence recorded.');
  };
  return (
    <Card className="p-4" data-testid={`research-removal-${item.uid}`}>
      <h2 className="text-[14px] font-extrabold text-axal-ink dark:text-gray-100">Source <span className="break-all font-mono text-[12px]">{item.source}</span></h2>
      <p className={`mt-1 ${quiet}`}>{withdrawnLine(item)}</p>
      <p className="mt-1 text-[12.5px] font-bold text-gray-800 dark:text-gray-200">{progressLine(item)}</p>
      <ul className="mt-2 grid gap-1.5">
        {item.targets.map((t) => {
          const s = targetState(t);
          return (
            <li key={t.key} className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-[8px] border border-axal-hairline p-2 dark:border-gray-700">
              <span className="min-w-0 flex-1 basis-[180px] text-[12.5px] font-semibold text-axal-ink dark:text-gray-100">{TARGET_LABELS[t.key]}</span>
              <span className={quiet}>{s.note}</span>
              <Pill tone={s.tone}><span aria-hidden="true">{s.glyph}</span> {s.label}</Pill>
            </li>
          );
        })}
      </ul>
      {target('outside').evidence ? <blockquote className="mt-2 whitespace-pre-wrap break-words border-l-2 border-violet-500 pl-3 text-[12.5px] text-gray-800 dark:text-gray-200">{target('outside').evidence}</blockquote> : null}
      <p ref={status} tabIndex={-1} role="status" aria-live="polite" className={said ? `mt-2 ${quiet}` : 'sr-only'}>{said}</p>
      {error ? <p role="alert" className="mt-2 text-[12px] text-red-700 dark:text-red-300">{error}</p> : null}
      <div className="mt-3 flex flex-wrap gap-2">
        {target('index').confirmed_at ? null : <button type="button" className={control} disabled={busy !== ''} onClick={retry} aria-label={`Retry cleanup of source ${item.source}`}>{busy === 'retry' ? 'Trying…' : 'Retry cleanup'}</button>}
        {target('outside').confirmed_at || writing ? null : <button type="button" className={control} disabled={busy !== ''} onClick={() => setWriting(true)} aria-label={`Add removal evidence for source ${item.source}`}>Add removal evidence</button>}
      </div>
      {writing ? (
        <form onSubmit={save} className="mt-3 grid gap-2">
          <label className="block text-[12px] font-bold text-axal-ink dark:text-gray-100">What shows the outside copies were removed?
            <textarea rows={3} required minLength={EVIDENCE_MIN} maxLength={EVIDENCE_LIMIT} value={evidence} disabled={busy !== ''} onChange={(e) => setEvidence(e.target.value)}
              className="mt-1 w-full rounded-[10px] border border-axal-hairline bg-white p-2 text-[13px] font-normal text-axal-ink dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100" />
          </label>
          <p className={quiet}>Recorded once, with your name and the date. It cannot be changed afterwards. Do not paste text from the source.</p>
          <div className="flex flex-wrap gap-2">
            <button type="submit" className={control} disabled={busy !== '' || evidence.trim().length < EVIDENCE_MIN}>{busy === 'evidence' ? 'Saving…' : 'Record evidence'}</button>
            <button type="button" className={control} disabled={busy !== ''} onClick={() => setWriting(false)}>Cancel</button>
          </div>
        </form>
      ) : null}
    </Card>
  );
}
