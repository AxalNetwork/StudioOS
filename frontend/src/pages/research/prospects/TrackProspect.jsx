/**
 * D7857 (#7857, board RCN-01) — "Track as partnership prospect", the action any page can mount: it takes a
 * directory company's uid and name and nothing else. The sheet loads only when the button is pressed, and
 * focus returns to the button when it closes. Nothing here checks who may see it: the page that mounts it
 * keeps its own rule (a company profile offers it where it offers Add to research).
 *
 * After a save the line beside the button names what the Worker answered, with the way to the prospect. It
 * is not a reading of what the caller already tracks: a page that was just opened says nothing.
 */
import React, { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { prospectPath } from './prospectsRead.js';

const TrackSheet = lazy(() => import('./TrackSheet.jsx'));
const BUTTON = 'inline-flex min-h-[44px] items-center justify-center rounded-lg border border-axal-hairline bg-white px-3 text-[12px] font-semibold text-axal-ink hover:bg-axal-ground sm:min-h-[34px] dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 dark:hover:bg-gray-800';

export default function TrackProspect({ uid, name }) {
  const [open, setOpen] = useState(false);
  const [tracked, setTracked] = useState(null);
  const button = useRef(null);
  useEffect(() => { setOpen(false); setTracked(null); }, [uid]);
  if (!uid) return null;
  return (
    <>
      <button type="button" ref={button} className={BUTTON} aria-haspopup="dialog" onClick={() => setOpen(true)} data-testid="button-track-prospect">Track as partnership prospect</button>
      <span role="status" className="sr-only" data-testid="prospect-tracked-said">{tracked ? `Tracked ${name} for ${tracked.objective_label}.` : ''}</span>
      {tracked ? (
        <span className="inline-flex min-h-[34px] flex-wrap items-center gap-x-1.5 text-[12px] text-axal-muted dark:text-gray-400" data-testid="prospect-tracked">
          <span><i aria-hidden="true" className="not-italic">◌</i> {tracked.partnership_state_label} · Tracked · {tracked.objective_label} ·</span>
          <Link to={prospectPath(tracked.uid)} className="inline-flex min-h-[44px] items-center font-bold text-violet-700 underline sm:min-h-0 dark:text-violet-300">open prospect <span aria-hidden="true">→</span></Link>
        </span>
      ) : null}
      {open ? (
        <Suspense fallback={null}>
          <TrackSheet uid={uid} name={name} returnFocusTo={button} onClose={() => setOpen(false)} onTracked={(p) => { setTracked(p); setOpen(false); }} />
        </Suspense>
      ) : null}
    </>
  );
}
