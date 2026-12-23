/**
 * D9834 (#9834 part 1): the working rail's pieces, drawn by `WorkerRail.jsx` to the "Eadwyn Rail Shell"
 * canvas (ERL-03, ERL-04, ERL-12, ERL-13). The words are `railShell.js`'s.
 *
 *   useRailProposals(page)  `GET /api/ai/rail/proposals?page=&status=proposed`, the member's own rows
 *   RailStateBlock          Unavailable (with Retry), off for this page, or Checking, as one status block
 *   RailProposals           "Proposals waiting · n", each row with Review; "None waiting on this page."
 *   RailTrust               the ◎ line at the foot: what Eadwyn does and never does on this page
 *   RailSettingsSheet       the sheet over the rail (owner, 16 Nov): non-modal beside the page on a
 *                           desktop, modal in the phone sheet; ‹ Back and Escape close it
 *
 * Nothing here runs a model, decides a proposal or writes a record: Review opens the place the proposal
 * is decided, and the page's own Save writes (D720 §9).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Settings } from 'lucide-react';
import { railProposalsApi } from '../lib/api/railProposals.js';
import { useEscapeClose } from '../components/useEscapeClose';
import { RAIL_NONE_WAITING, RAIL_STATE_COPY, oncePerRun, proposalRow, waitingList, watchRailProposals } from './railShell.js';

/** D6885: `once` lists one row per run, for a page whose runs file one proposal per line. */
export function useRailProposals(page, { once = false } = {}) {
  const [reading, setReading] = useState({ loading: !!page, list: [], error: false });
  const load = useCallback(() => {
    if (!page) {
      setReading({ loading: false, list: [], error: false });
      return undefined;
    }
    let live = true;
    setReading((r) => ({ ...r, loading: true, error: false }));
    Promise.resolve()
      .then(() => railProposalsApi.list({ page, status: 'proposed' }))
      .then((data) => {
        if (!live) return;
        if (Array.isArray(data?.proposals)) setReading({ loading: false, list: data.proposals, error: false });
        else setReading({ loading: false, list: [], error: true });
      }, () => { if (live) setReading({ loading: false, list: [], error: true }); });
    return () => { live = false; };
  }, [page]);
  useEffect(() => load(), [load]);
  useEffect(() => watchRailProposals(load), [load]);
  return { ...reading, list: once ? oncePerRun(reading.list) : reading.list, reload: load };
}

export function RailStateBlock({ state, onRetry }) {
  const copy = RAIL_STATE_COPY[state];
  if (!copy) return null;
  return (
    <div className="fwr-state" data-state={state} role="status" data-testid={`worker-rail-state-${state}`}>
      <h3 className="fwr-state-title"><i aria-hidden="true">{copy.glyph}</i>{copy.title}</h3>
      <p className="fwr-state-body">{copy.body}</p>
      {state === 'unavailable' && onRetry && (
        <button type="button" className="fwr-btn" onClick={onRetry} data-testid="button-worker-rail-retry">Retry</button>
      )}
    </div>
  );
}

export function RailProposals({ proposals, options, onReview, reviewOff }) {
  const rows = waitingList(proposals).map((p) => proposalRow(p, options));
  return (
    <section className="fwr-sec" aria-labelledby="fwr-proposals-h" data-testid="worker-rail-proposals">
      <h2 id="fwr-proposals-h" className="fwr-eyebrow">
        Proposals waiting{rows.length > 0 && <i className="fwr-count" data-testid="text-worker-rail-waiting"> · {rows.length}</i>}
      </h2>
      {rows.length === 0 ? (
        <p className="fwr-none">{RAIL_NONE_WAITING}</p>
      ) : (
        <ul className="fwr-list">
          {rows.map((r) => (
            <li key={r.uid} className="fwr-row" data-testid={`row-worker-rail-proposal-${r.uid}`}>
              <span className="fwr-row-text"><b>{r.title}</b>{r.line && <small>{r.line}</small>}</span>
              <button
                type="button"
                className="fwr-btn fwr-btn-sm"
                aria-label={reviewOff ? `Review: ${r.title}. ${reviewOff}` : `Review: ${r.title}`}
                {...(reviewOff ? { 'aria-disabled': 'true', title: reviewOff } : { onClick: () => onReview?.(r.uid) })}
                data-testid={`button-worker-rail-review-${r.uid}`}
              >
                Review
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function RailTrust({ children }) {
  return (
    <div className="fwr-foot">
      <p className="fwr-trust" data-testid="text-worker-rail-trust"><i aria-hidden="true">◎</i><span>{children}</span></p>
    </div>
  );
}

/** The gear in the header: it names the sheet it opens and says whether it is open. */
export function RailSettingsButton({ open, controls, onToggle, buttonRef, testId = 'button-worker-rail-settings' }) {
  return (
    <button
      type="button"
      ref={buttonRef}
      className="fwr-toggle fwr-gear"
      aria-label="Eadwyn settings"
      aria-haspopup="dialog"
      aria-expanded={open}
      {...(open ? { 'aria-controls': controls } : {})}
      data-on={open ? 'true' : 'false'}
      onClick={onToggle}
      data-testid={testId}
    >
      <Settings size={15} aria-hidden="true" />
    </button>
  );
}

export function RailSettingsSheet({ id, modal = false, onClose, children }) {
  const backRef = useRef(null);
  useEscapeClose(onClose, { active: true });
  useEffect(() => { backRef.current?.focus?.(); }, []);
  return (
    <div
      id={id}
      className="fwr-settings-sheet"
      role="dialog"
      aria-modal={modal ? 'true' : 'false'}
      aria-label="Eadwyn settings"
      data-testid="worker-rail-settings"
    >
      <div className="fwr-settings-head">
        <b>Eadwyn settings</b>
        <button type="button" ref={backRef} className="fwr-link" onClick={onClose} data-testid="button-worker-rail-settings-back">‹ Back</button>
      </div>
      <div className="fwr-settings-body">{children}</div>
    </div>
  );
}
