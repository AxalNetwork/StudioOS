/**
 * D10614 part 4 (canvas RSC-03, owner answer 1A): Research › Library › Corrections, the review requests members sent
 * about a changed or withdrawn source. A Super Admin only. It shows the source reference and the member's note, never a
 * withheld passage, a document's title, the question or the answer. Part 5 adds the withdrawals (`SourceRemovals.jsx`).
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Lock } from 'lucide-react';
import { Card, DataState, Pill } from '../../ui';
import { researchReviewRequestsApi } from '../../lib/api/researchReviewRequests.js';
import SuperAdminOnlyNotice from '../hq/SuperAdminOnlyNotice';
import SourceRemovals from './SourceRemovals.jsx';
import { SUBJECT_LABELS, dayOf, personLine, sourceLine } from './reviewRequestWords.js';

const VIEWS = [['open', 'Waiting'], ['reviewed', 'Reviewed'], ['removals', 'Withdrawals']];
const control = 'min-h-[44px] rounded-[10px] border border-axal-hairline px-3 text-[13px] font-bold text-axal-ink disabled:opacity-60 dark:border-gray-700 dark:text-gray-100';
const quiet = 'text-[12px] text-gray-600 dark:text-gray-400';

export default function CorrectionsPage() {
  const [view, setView] = useState('open');
  const [read, setRead] = useState({ state: 'loading', items: [], open: null, next: null });
  const [more, setMore] = useState('');
  const [busy, setBusy] = useState('');
  const [failed, setFailed] = useState(null);
  const [said, setSaid] = useState('');
  const latest = useRef(0);
  const status = useRef(null);

  const load = useCallback(async () => {
    const mine = ++latest.current;
    if (view === 'removals') { setRead((r) => ({ state: 'elsewhere', items: [], open: r.open, next: null })); return; }
    setRead((r) => ({ ...r, state: 'loading', items: [], next: null })); setMore(''); setFailed(null);
    try {
      const page = await researchReviewRequestsApi.list(view);
      if (mine === latest.current) setRead({ state: 'ready', items: page.items, open: page.open, next: page.next_cursor });
    } catch (e) {
      if (mine === latest.current) setRead({ state: e?.status === 403 ? 'refused' : 'unavailable', items: [], open: null, next: null });
    }
  }, [view]);
  useEffect(() => { load(); return () => { latest.current += 1; }; }, [load]);

  const older = async () => {
    const mine = latest.current;
    setMore('busy');
    try {
      const page = await researchReviewRequestsApi.list(view, read.next);
      if (mine !== latest.current) return;
      setRead((r) => ({ ...r, items: [...r.items, ...page.items], next: page.next_cursor }));
      setMore('');
    } catch { if (mine === latest.current) setMore('failed'); }
  };
  const review = async (item) => {
    setBusy(item.uid); setFailed(null); setSaid('');
    try {
      await researchReviewRequestsApi.reviewed(item.uid);
      setSaid(`Marked reviewed: citation ${item.n}, asked by ${personLine(item.requested_by)}.`);
      setRead((r) => ({ ...r, items: r.items.filter((i) => i.uid !== item.uid), open: r.open == null ? null : Math.max(0, r.open - 1) }));
      status.current?.focus();
    } catch { setFailed(item.uid); }
    finally { setBusy(''); }
  };

  const refuse = useCallback(() => setRead({ state: 'refused', items: [], open: null, next: null }), []);

  if (read.state === 'refused') return <SuperAdminOnlyNotice />;
  return (
    <div className="mx-auto grid w-full max-w-[1000px] gap-4 px-4 py-6 sm:px-6" data-testid="research-corrections">
      <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-1.5 text-[12px] text-gray-600 dark:text-gray-400">
        <Link to="/research" className="font-semibold text-axal-violet dark:text-violet-300">Research</Link><span aria-hidden="true">›</span>
        <Link to="/research/library" className="font-semibold text-axal-violet dark:text-violet-300">Library</Link><span aria-hidden="true">›</span>
        <span aria-current="page">Corrections</span>
      </nav>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-[22px] font-extrabold tracking-[-.01em] text-axal-ink dark:text-gray-100">Corrections</h1>
          <p className="mt-1 text-[13px] text-gray-600 dark:text-gray-400">Sources members asked a reviewer to look at, and sources a data room withdrew. You see a source reference, never the withheld text.</p>
        </div>
        <Pill tone="info"><Lock size={11} aria-hidden="true" /> Super admin only</Pill>
      </header>
      <div role="group" aria-label="Show" className="flex flex-wrap gap-2">
        {VIEWS.map(([key, label]) => (
          <button key={key} type="button" aria-pressed={view === key} onClick={() => { setSaid(''); setView(key); }}
            className={`${control} ${view === key ? 'border-axal-violet bg-violet-50 dark:border-violet-400 dark:bg-violet-950/40' : ''}`}>
            {label}{key === 'open' && read.open != null ? ` · ${read.open}` : ''}
          </button>
        ))}
      </div>
      <p ref={status} tabIndex={-1} role="status" aria-live="polite" className={said ? quiet : 'sr-only'}>{said}</p>
      {view === 'removals' ? <SourceRemovals onRefused={refuse} /> : null}
      {read.state === 'loading' ? (
        <div className="grid gap-2" aria-busy="true">
          {[0, 1].map((i) => <span key={i} className="block h-24 w-full animate-pulse rounded-xl bg-axal-ground dark:bg-gray-800" />)}
          <span className="sr-only">Loading requests</span>
        </div>
      ) : null}
      {read.state === 'unavailable' ? <Card className="p-4"><DataState state="unavailable" what="Review requests" claim="This is not a claim that there are none." onRetry={load} retryLabel="Try again" announce="always" /></Card> : null}
      {read.state === 'ready' && !read.items.length && !read.next ? (
        <Card className="p-4" data-testid="research-corrections-empty">
          <p className="text-[14px] font-bold text-axal-ink dark:text-gray-100">{view === 'open' ? 'No requests are waiting.' : 'No request has been reviewed yet.'}</p>
          <p className={`mt-1 ${quiet}`}>A request appears here when a member asks for a review of a source that changed, was withdrawn or has no version recorded.</p>
        </Card>
      ) : null}
      {read.items.length ? (
        <ol className="grid gap-3">
          {read.items.map((item) => {
            const subject = SUBJECT_LABELS[item.subject];
            return (
              <li key={item.uid}>
                <Card className="p-4" data-testid={`research-correction-${item.uid}`}>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-[14px] font-extrabold text-axal-ink dark:text-gray-100">Citation {item.n}, asked by {personLine(item.requested_by)}</h2>
                    <Pill tone={subject.tone}><span aria-hidden="true">{subject.glyph}</span> {subject.label}</Pill>
                  </div>
                  <p className={`mt-1 ${quiet}`}>Asked {dayOf(item.requested_at)} · Source <span className="break-all font-mono text-[11.5px]">{item.source || 'not recorded'}</span></p>
                  <p className="mt-1 text-[12.5px] text-gray-700 dark:text-gray-300">{sourceLine(item)}.</p>
                  {item.note
                    ? <blockquote className="mt-2 whitespace-pre-wrap break-words border-l-2 border-violet-500 pl-3 text-[13px] text-gray-800 dark:text-gray-200">{item.note}</blockquote>
                    : <p className={`mt-2 ${quiet}`}>No note was sent.</p>}
                  {item.reviewed_at ? <p className={`mt-2 ${quiet}`}>Reviewed {dayOf(item.reviewed_at)} by {personLine(item.reviewed_by)}.</p> : (
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      <button type="button" className={control} disabled={busy !== ''} onClick={() => review(item)} aria-label={`Mark reviewed: citation ${item.n}, asked by ${personLine(item.requested_by)}`}>
                        {busy === item.uid ? 'Marking…' : 'Mark reviewed'}
                      </button>
                      <span className={quiet}>The member sees that it was reviewed. No message is sent.</span>
                    </div>
                  )}
                  {failed === item.uid ? <p role="alert" className="mt-2 text-[12px] text-red-700 dark:text-red-300">That was not confirmed. Try again: marking it twice changes nothing.</p> : null}
                </Card>
              </li>
            );
          })}
        </ol>
      ) : null}
      {read.next ? (
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={control} disabled={more === 'busy'} onClick={older}>{more === 'busy' ? 'Loading…' : 'Show older'}</button>
          {more === 'failed' ? <span role="alert" className="text-[12px] text-red-700 dark:text-red-300">Older requests did not load.</span> : null}
        </div>
      ) : null}
    </div>
  );
}
