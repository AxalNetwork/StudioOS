/**
 * D5043 (#5043) — HQ Team's moves to finish: a cross-branch move whose destination invitation did not land.
 *
 * The list is read from HQ's own record of each move (`GET /api/admin/account-moves`), so a refresh
 * or a later visit finds a partial move instead of losing it with the reply it arrived in. Each card
 * names the source and the destination, says the records stay at the source, and offers ONE action,
 * Retry invitation, which sends only the operation's id: the Worker invites the address the source
 * recorded. The normal Move control is never drawn for a move that already closed the account.
 *
 * After a retry the card says three things apart (`accountMoveModel.js`): whether the invitation was
 * created, whether the destination's mailer sent it, and the manual next step when it did not. It
 * never says the person was contacted.
 *
 * D11265 (#11265) — Retry invitation is also offered when the invitation landed but its email did
 * not leave, or when it ended unused. A move whose source never answered gets Check and finish
 * instead: the same press, which asks the source what it did before anyone is invited.
 *
 * D8678 (#8678, HTM07 to HTM07D, HTM10H) — Retry invitation explains itself before it sends: the
 * button opens the shared detail surface (what it needs, what the retry does), and only that
 * detail's Retry invitation asks the destination. It keeps one press after its explanation (no
 * Review step: it cannot create a second invitation). Cancel gives focus back to the button; an
 * answer moves it to this card, which now says what happened.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, RotateCw } from 'lucide-react';
import { hqAccountMovesApi } from '../../lib/api/hqAccountMoves.js';
import { reportError } from '../../lib/log';
import { Unreadable } from '../../ui';
import { applyRetry, applyRetryError, failureLine, invitationLines, moveView } from './accountMoveModel';
import ActionDetail from './team/ActionDetail';
import { closedLine, retryConsequences, retryPrereqs, rowActionLabel } from './team/actionCopy';
import { useFocusRequest, useFocusTargets } from './team/actionFocus';

const LINE_TONE = {
  created: 'text-axal-ink dark:text-gray-100',
  not_created: 'text-rose-700 dark:text-rose-300',
  sent: 'text-axal-muted',
  not_sent: 'text-amber-800 dark:text-amber-300',
  not_reported: 'text-axal-muted',
  manual: 'text-axal-ink dark:text-gray-100',
  expired: 'text-amber-800 dark:text-amber-300',
};

/** One move's outcome: the two legs, the records note, and Retry invitation while the second leg is open. */
export function MoveOutcome({ view, onRetried, onRefresh }) {
  // Seeded once: the caller keys this by the move and its last update, so a newer read remounts it,
  // and a retry's answer is not overwritten by the parent re-rendering.
  const [current, setCurrent] = useState(view);
  const [busy, setBusy] = useState(false);
  const [detail, setDetail] = useState(false);
  const [said, setSaid] = useState('');
  const refs = { opener: useRef(null), card: useRef(null) };
  const [focusReq, askFocus] = useFocusRequest();
  useFocusTargets(focusReq, refs);
  if (!current) return null;

  const failure = failureLine(current);
  const open = !current.invitation;
  const canRetry = Boolean(current.canRetry && current.uid);
  const verb = current.unconfirmed ? 'Check and finish' : 'Retry invitation';

  const retry = async () => {
    setBusy(true);
    try {
      const res = await hqAccountMovesApi.retryInvitation(current.uid);
      setCurrent((v) => applyRetry(v, res));
      setSaid('');
      onRetried?.(res);
    } catch (ex) {
      reportError('hq-team-move-retry', ex);
      setCurrent((v) => applyRetryError(v, ex));
    } finally {
      setBusy(false);
      setDetail(false);
      askFocus('card');
    }
  };
  const cancel = () => { if (busy) return; setDetail(false); setSaid(closedLine(verb)); askFocus('opener'); };

  return (
    <div ref={refs.card} tabIndex={-1} className="grid gap-1.5 rounded-lg border border-axal-hairline bg-axal-ground p-2.5 text-[12px] outline-none dark:bg-gray-900" data-testid="hq-team-move-outcome" data-move={current.uid || ''}>
      <p className="font-semibold text-axal-ink dark:text-white">
        {current.who}: {current.from} → {current.to}
      </p>
      <p className="text-axal-muted" data-testid="hq-team-move-source">
        {current.unconfirmed
          ? `Not confirmed as closed on ${current.from}.`
          : `Closed on ${current.from}. Moving them out again would be refused, correctly.`}
      </p>
      {failure && (
        <p className="text-rose-700 dark:text-rose-300" role="status" data-testid="hq-team-move-failure" data-code={current.failure?.code || ''}>
          {failure}
        </p>
      )}
      {!open && (
        <ul className="grid gap-1" data-testid="hq-team-move-invitation">
          {invitationLines(current).map((line) => (
            <li key={line.key} className={LINE_TONE[line.state] || 'text-axal-muted'} data-state={line.state}>
              {line.text}
              {line.link && (
                <span className="mt-0.5 block break-all font-mono text-[11px]" data-testid="hq-team-move-link">{line.link}</span>
              )}
            </li>
          ))}
        </ul>
      )}
      {(current.inProgress || current.unknown || (current.unconfirmed && !canRetry)) && onRefresh && (
        <button type="button" onClick={onRefresh} className="justify-self-start text-[11.5px] font-bold text-axal-violet dark:text-violet-300" data-testid="hq-team-move-refresh">
          Read the moves again
        </button>
      )}
      {current.recordsNote && <p className="text-[11.5px] text-axal-faint">{current.recordsNote}</p>}
      {open && !current.recoverable && !current.unconfirmed && (
        <p className="text-[11.5px] text-axal-muted" data-testid="hq-team-move-unrecoverable">
          HQ could not record that {current.from} closed this account, so Retry invitation is not offered for it.
          Search for the account on {current.from} before doing anything else.
        </p>
      )}
      {canRetry && !detail && (
        <button
          type="button"
          ref={refs.opener}
          onClick={() => { setSaid(''); setDetail(true); }}
          aria-label={current.unconfirmed ? rowActionLabel('check', current.who, current.from) : rowActionLabel('retry', current.who, current.to)}
          aria-expanded={false}
          data-testid="hq-team-move-retry"
          className="inline-flex min-h-[36px] items-center gap-1 justify-self-start rounded-md bg-axal-violet px-3 text-[12px] font-bold text-white max-sm:min-h-[44px]"
        >
          <RotateCw size={12} aria-hidden="true" /> {verb}
        </button>
      )}
      {canRetry && detail && (
        <ActionDetail
          title={current.unconfirmed ? `Check the move for ${current.who} on ${current.from}` : `Retry the invitation for ${current.who} on ${current.to}`}
          sub={`Move from ${current.from} to ${current.to}${current.attempts ? ` · attempt ${current.attempts + 1}` : ''}`}
          back={current.who}
          prereqs={retryPrereqs(current)}
          consTitle={current.unconfirmed ? 'What the check does' : 'What the retry does'}
          cons={retryConsequences(current)}
          busy={busy}
          onClose={cancel}
          testId="hq-team-move-retry-detail"
        >
          <div className="flex flex-wrap items-center gap-2" onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); cancel(); } }}>
            <button
              type="button"
              disabled={busy}
              onClick={retry}
              data-testid="hq-team-move-retry-send"
              className="inline-flex min-h-[36px] items-center gap-1 rounded-md bg-axal-violet px-3.5 text-[12.5px] font-bold text-white disabled:opacity-50 max-sm:min-h-[44px] max-sm:flex-1"
            >
              {busy ? <Loader2 size={12} className="animate-spin" /> : <RotateCw size={12} />}
              {busy ? 'Asking…' : verb}
            </button>
            <button type="button" onClick={cancel} disabled={busy} className="min-h-[36px] rounded-md px-3 text-[12.5px] font-semibold text-axal-muted hover:text-axal-ink dark:hover:text-gray-100">Cancel</button>
          </div>
        </ActionDetail>
      )}
      <p className="sr-only" role="status" aria-live="polite">{said}</p>
    </div>
  );
}

/**
 * The moves HQ still has to finish or follow up, from HQ's record. Drawn above the roster; nothing
 * is drawn when there are none. A failed read says so rather than implying there are none.
 */
export default function OpenAccountMoves({ reloadKey = 0 }) {
  const [items, setItems] = useState(undefined); // undefined loading, null unreadable
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      const res = await hqAccountMovesApi.open();
      setItems(Array.isArray(res?.items) ? res.items : []);
      setError('');
    } catch (e) {
      reportError('hq-team-moves', e);
      setItems(null);
      setError(String(e?.message || e || 'Request failed'));
    }
  }, []);
  useEffect(() => { load(); }, [load, reloadKey]);

  if (items === undefined || (Array.isArray(items) && items.length === 0)) return null;
  if (items === null) {
    return (
      <div className="mt-3" data-testid="hq-team-moves-unreadable">
        <Unreadable
          what="Moves to finish"
          claim={`A move whose invitation did not land may be waiting here. This is a read that failed, not a claim that there are none. ${error}`.trim()}
          onRetry={load}
        />
      </div>
    );
  }
  return (
    <section className="mt-4 grid gap-2" data-testid="hq-team-moves">
      <div className="flex flex-wrap items-baseline gap-2">
        <h2 className="text-[13px] font-extrabold text-axal-ink dark:text-white">Moves to finish</h2>
        <span className="text-[11.5px] text-axal-faint">{items.length} open</span>
      </div>
      <p className="text-[11.5px] text-axal-faint">
        Each account below still has a step left: its invitation did not land, landed without its email
        or ended unused, or its branch did not confirm that it closed the account. The records stay where they were.
      </p>
      {items.map((item) => (
        <MoveOutcome key={`${item.uid}:${item.updated_at || ''}`} view={moveView(item)} onRefresh={load} />
      ))}
    </section>
  );
}
