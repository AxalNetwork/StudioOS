/**
 * D5044 (#5044) — Unbind a branch's administrator (D262), on the shared action state model.
 *
 * An administrator is unbound, not moved: the branch refuses to move one (`moveAccountOut`, D133)
 * and says to unbind at HQ, so the hit draws Unbind instead of Move. The route takes the admin role
 * off the account on that branch and deactivates it there, with TOTP, a fresh step-up and a reason.
 *
 * D8678 (#8678, HTM05 to HTM05C, HTM06B) — Scope → Review → Result, rose throughout, so it cannot be
 * mistaken for Support: the detail says it removes access and what that means (`unbindAdmin` sets
 * the role to Exploring and deactivates the account, writes the activity log and sends no notice),
 * offers "Open Support instead", and only the alert dialog's "Unbind from …" sends.
 */
import React, { useState } from 'react';
import { api } from '../../../lib/api';
import { useGovernedAction } from './governedAction';
import ActionNotice from './ActionNotice';
import ActionDetail, { ReviewDialog } from './ActionDetail';
import { escapeCloses } from './actionFocus';
import { totpSentence, unbindConsequences, unbindPrereqs } from './actionCopy';

export const UNBIND_REASON_MIN = 10;

export default function UnbindAdminAction({ hit, from, onUnbound, onCancel, onSupportInstead, onSearchAgain }) {
  const [unbindReason, setUnbindReason] = useState('');
  const [review, setReview] = useState(false);
  const who = hit.name || hit.email;
  const unbind = useGovernedAction(
    (reason) => api.hqUnbindAdmin(from, hit.id, reason),
    { fallback: 'The unbind was refused.', translate: totpSentence, tag: 'hq-team-unbind', initial: 'open' },
  );
  const reasonOk = unbindReason.trim().length >= UNBIND_REASON_MIN;
  const send = async () => {
    setReview(false);
    const out = await unbind.submit(unbindReason.trim());
    if (out?.ok) onUnbound?.(out.res);
  };
  const unknown = unbind.state === 'unknown';

  return (
    <ActionDetail
      title={`Unbind ${who} from ${from}`}
      chip={{ text: 'Removes access', tone: 'neg' }}
      tone="neg"
      sub={`Administrator of ${from} · active`}
      back={who}
      prereqs={unbindPrereqs({ from, reasonOk, min: UNBIND_REASON_MIN })}
      consTitle="This removes access"
      cons={unbindConsequences({ from })}
      busy={unbind.busy}
      onClose={onCancel}
      testId="hq-team-unbind-detail"
    >
      <form
        className="grid gap-3"
        data-testid="hq-team-unbind"
        data-state={unbind.state}
        onKeyDown={escapeCloses(unbind.busy, onCancel)}
        onSubmit={(e) => {
          e.preventDefault();
          if (reasonOk && !unbind.busy && !unknown) setReview(true);
        }}
      >
        {onSupportInstead ? (
          <p className="rounded-lg bg-axal-ground px-3 py-1.5 text-[12.5px] text-gray-700 dark:bg-gray-900 dark:text-gray-200">
            Need to look at the account instead? <b>Support</b> opens a session and changes nothing.{' '}
            <button type="button" onClick={onSupportInstead} data-testid="hq-team-unbind-support-instead" className="font-bold text-axal-violet underline dark:text-violet-300">Open Support instead</button>
          </p>
        ) : null}
        <label className="text-[11.5px] font-semibold text-axal-muted">
          Reason (at least {UNBIND_REASON_MIN} characters)
          <textarea className="mt-1 block w-full rounded-md border border-axal-hairline bg-white px-2 py-1.5 text-[12.5px] text-axal-ink dark:bg-gray-900 dark:text-gray-100" rows={2} value={unbindReason} disabled={unbind.busy} onChange={(e) => setUnbindReason(e.target.value)} />
          <span className="mt-0.5 block font-normal text-axal-faint">Recorded here and on {from}.</span>
        </label>
        <ActionNotice action={unbind} prefix="hq-team-unbind" />
        {unknown ? <p className="text-[12px] text-amber-800 dark:text-amber-300">Search {from} for {who} before trying again.</p> : null}
        <div className="flex flex-wrap items-center gap-2">
          <button type="submit" disabled={unbind.busy || unknown || !reasonOk} data-testid="hq-team-unbind-review" className="min-h-[36px] rounded-md bg-rose-700 px-3.5 text-[12.5px] font-bold text-white hover:bg-rose-800 disabled:opacity-50">
            {unbind.busy ? 'Unbinding…' : 'Review unbind'}
          </button>
          {unknown && onSearchAgain ? (
            <button type="button" onClick={onSearchAgain} className="min-h-[36px] rounded-md border border-axal-hairline bg-white px-3 text-[12.5px] font-bold text-axal-ink dark:bg-gray-900 dark:text-gray-100">Search {from} again</button>
          ) : null}
          <button type="button" onClick={onCancel} disabled={unbind.busy} className="min-h-[36px] rounded-md px-3 text-[12.5px] font-semibold text-axal-muted hover:text-axal-ink dark:hover:text-gray-100">
            {unknown ? 'Close' : 'Cancel'}
          </button>
        </div>
      </form>
      {review && (
        <ReviewDialog
          alert
          title={`Unbind ${who} from ${from}?`}
          rows={[['Administrator', `${who}${hit.email && hit.name ? ` · ${hit.email}` : ''}`], ['Branch', from], ['Reason', unbindReason.trim()]]}
          notes={['The admin role is removed and their role becomes Exploring.', `Their account on ${from} is deactivated; any session stops at its next request.`, 'No security notice is sent. Nothing on this page undoes it.']}
          confirmLabel={`Unbind from ${from}`}
          onBack={() => setReview(false)}
          onConfirm={send}
          testId="hq-team-unbind-dialog"
        />
      )}
    </ActionDetail>
  );
}
