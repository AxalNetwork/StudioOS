import React, { useEffect, useRef, useState } from 'react';
import Lightbox from '../../../ui/Lightbox.jsx';
import { deckProofApi } from '../../../lib/api/deckProof.js';
import { reportError } from '../../../lib/log';
import {
  PROOF_CHECKING, PROOF_EXPIRED, PROOF_EXPIRED_LINE, PROOF_LINK_LINE, PROOF_LINK_LINE_WHOLE, PROOF_LINK_SECONDS, PROOF_OPEN_AGAIN, PROOF_PILL,
  PROOF_TITLE, proofFailure, proofFrom, proofHref, proofLogLine, proofOpenLabel, proofPage, proofPageLine, proofPillLabel, secondsLeft,
} from './proofModel.js';

/**
 * D9786 (#9786, D4839-p2 PS-14): "See the proof" on a shared figure, and the sheet it opens.
 *
 * The pill is drawn only for a figure whose binding the share read sent with a `proof_ref` (`figureChips`), so a
 * link with "Proof from the data room" off, or a figure with no data-room citation, shows nothing (PPV19). The
 * sheet names the cited page before anything is asked, and says the link lasts two minutes and that the venture
 * sees the opening. "Open at page N" asks the proof route for that one file; the route checks the NDA, the
 * account's email and the data-room grant, and records the opening. A refusal replaces the body with its words and
 * next step (PPV20D); a store that cannot answer says so and leaves the deck open. Nothing here asks for any other
 * file, and the deck never asks before the investor presses the button.
 */

const BTN = 'inline-flex min-h-[44px] items-center justify-center rounded-lg px-4 text-sm font-semibold sm:min-h-[38px]';
const PRIMARY = `${BTN} bg-violet-600 text-white hover:bg-violet-700 disabled:opacity-60`;
const GHOST = `${BTN} border border-gray-200 bg-white text-gray-900 hover:bg-gray-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800`;
const MUTED = 'text-[13px] leading-[1.5] text-gray-600 dark:text-slate-400';

/** The pill beside a figure: violet, no grade, its accessible name the figure itself. */
export function ProofPill({ fig, onOpen }) {
  return (
    <button type="button" className="mt-1.5 inline-flex min-h-[44px] items-center gap-1.5 self-start rounded-full border border-violet-200 bg-violet-50 px-3 text-[12px] font-semibold text-violet-700 hover:bg-violet-100 sm:min-h-[28px] dark:border-violet-800 dark:bg-violet-950/50 dark:text-violet-200 dark:hover:bg-violet-900/60"
      aria-label={proofPillLabel(fig)} aria-haspopup="dialog" onClick={(e) => onOpen(fig, e.currentTarget)} data-testid="share-proof-pill">
      <span aria-hidden="true">▤</span>{PROOF_PILL}
    </button>
  );
}

/**
 * The sheet. `phase`: ready (nothing asked yet) → checking → opened (with the minted link's name and seconds left)
 * → expired; or refused (the route's answer, mapped).
 */
export function ProofSheet({ token, fig, venture, onClose, returnFocusTo }) {
  const ref = fig?.proofRef;
  const page = proofPage(ref);
  const [phase, setPhase] = useState('ready');
  const [opened, setOpened] = useState(null);
  const [refusal, setRefusal] = useState(null);
  const [left, setLeft] = useState(PROOF_LINK_SECONDS);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  useEffect(() => {
    if (phase !== 'opened' || !opened?.expires_at) return undefined;
    const tick = () => {
      const s = secondsLeft(opened.expires_at);
      setLeft(s);
      if (s <= 0) setPhase('expired');
    };
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [phase, opened]);

  const open = async () => {
    if (!token || !ref || phase === 'checking') return;
    // Opened from the click itself, so the browser does not block it; it is pointed at the file once the route answers.
    let win = null;
    try { win = globalThis.open?.('', '_blank') ?? null; if (win) win.opener = null; } catch { win = null; }
    setPhase('checking'); setRefusal(null);
    try {
      const r = await deckProofApi.open(token, ref);
      const href = proofHref(r, page);
      if (!href) throw Object.assign(new Error('bad proof answer'), { status: 502 });
      if (win) win.location.href = href;
      if (!alive.current) return;
      setOpened({ name: typeof r?.name === 'string' && r.name.trim() ? r.name.trim() : null, expires_at: r?.expires_at ?? null, href: win ? null : href });
      setLeft(secondsLeft(r?.expires_at));
      setPhase('opened');
    } catch (e) {
      try { win?.close?.(); } catch { /* the tab was already closed */ }
      const f = proofFailure(e, venture);
      if (f.kind === 'unavailable') reportError('ShareProof:open', e);
      if (!alive.current) return;
      setRefusal(f);
      setPhase('refused');
    }
  };

  const here = typeof window !== 'undefined' ? window.location.pathname + window.location.search : '/';
  const footer = phase === 'refused' ? (
    <div className="flex flex-wrap justify-end gap-2">
      <button type="button" className={GHOST} onClick={onClose} data-testid="share-proof-close">Close</button>
      {refusal?.action === 'sign_in' ? <a className={PRIMARY} href={`/login?next=${encodeURIComponent(here)}`} data-testid="share-proof-sign-in">Sign in</a> : null}
      {refusal?.action === 'accept_nda' ? <button type="button" className={PRIMARY} onClick={() => globalThis.location?.reload?.()} data-testid="share-proof-accept-nda">Accept NDA</button> : null}
    </div>
  ) : (
    <div className="flex flex-wrap justify-end gap-2">
      <button type="button" className={GHOST} onClick={onClose} data-testid="share-proof-close">Close</button>
      {phase === 'expired' ? (
        <button type="button" className={PRIMARY} onClick={open} data-testid="share-proof-open-again">{PROOF_OPEN_AGAIN}</button>
      ) : phase === 'opened' ? null : (
        <button type="button" className={PRIMARY} onClick={open} disabled={phase === 'checking'} data-testid="share-proof-open">{proofOpenLabel(page)}</button>
      )}
    </div>
  );

  return (
    <Lightbox label={PROOF_TITLE} title={PROOF_TITLE} sub={`Card ${fig?.card ?? ''} · ${fig?.label ?? ''}`} onClose={onClose}
      returnFocusTo={returnFocusTo} width={480} testId="share-proof-sheet" footer={footer}>
      <div className="flex flex-col gap-3 p-5 max-sm:p-4">
        {phase === 'refused' && refusal ? (
          <div role="alert" className="flex flex-col gap-1.5 rounded-[10px] bg-gray-50 px-3 py-3 dark:bg-slate-800" data-testid="share-proof-refused" data-kind={refusal.kind}>
            <p className="m-0 text-[14px] font-semibold text-gray-900 dark:text-slate-100">{refusal.line}</p>
            {refusal.next ? <p className={`m-0 ${MUTED}`}>{refusal.next}</p> : null}
          </div>
        ) : (
          <>
            <span className="font-mono text-[10.5px] uppercase tracking-[.07em] text-gray-500 dark:text-slate-400">{proofFrom(venture)}</span>
            <div className="flex items-center justify-between gap-3 rounded-[10px] border border-gray-200 px-3 py-2.5 dark:border-slate-700" data-testid="share-proof-file">
              <span className="min-w-0 truncate text-[13.5px] font-semibold text-gray-900 dark:text-slate-100" data-testid="share-proof-name">
                {opened?.name || `${fig?.label ?? 'Figure'} · ${fig?.value ?? ''}`}
              </span>
              <span className={`shrink-0 rounded-full px-2 py-0.5 font-mono text-[10.5px] ${page ? 'bg-violet-50 text-violet-700 dark:bg-violet-950/50 dark:text-violet-200' : 'bg-gray-100 text-gray-600 dark:bg-slate-800 dark:text-slate-400'}`}
                data-testid="share-proof-page">{proofPageLine(page)}</span>
            </div>
            {phase === 'expired' ? (
              <div className="flex flex-col gap-1" data-testid="share-proof-expired">
                <p className="m-0 text-[13.5px] font-semibold text-gray-900 dark:text-slate-100">{PROOF_EXPIRED}</p>
                <p className={`m-0 ${MUTED}`}>{PROOF_EXPIRED_LINE}</p>
              </div>
            ) : (
              <p className="m-0 text-[13px] text-gray-900 dark:text-slate-100" aria-live="polite" data-testid="share-proof-link-line">
                <b>The link:</b>{' '}
                {phase === 'checking' ? PROOF_CHECKING
                  : phase === 'opened' ? `Open · ${left} s left`
                    : page ? PROOF_LINK_LINE : PROOF_LINK_LINE_WHOLE}
              </p>
            )}
            {phase === 'opened' && opened?.href ? (
              <a className={`${PRIMARY} self-start`} href={opened.href} target="_blank" rel="noopener noreferrer" data-testid="share-proof-link">{proofOpenLabel(page)}</a>
            ) : null}
            <p className={`m-0 ${MUTED}`} data-testid="share-proof-log">{proofLogLine(venture)}</p>
          </>
        )}
      </div>
    </Lightbox>
  );
}
