/**
 * D5044 (#5044) — HQ Team's branch search: each branch's answer, and the actions on a branch hit.
 *
 * H9's model: "There is no global accounts table. HQ asks each branch over its private link and
 * groups what comes back … and when one branch does not answer, its group says so instead of
 * showing zero." The groups are read once with the roster (`useHqTeamRoster`); this file draws them.
 *
 * A HIT CARRIES THREE ACTIONS, each its own file on the shared state model (`governedAction.js`):
 *  · Support (`SupportSessionAction`) — not under the view-as overlay (it reads one branch and the
 *    scoped note promises nothing here can be acted on, D153), and only on an active account.
 *  · Move (`MoveAccountAction`) — only when another branch code exists, only on an active account,
 *    never on an administrator. HQ-held rows have no source branch, so they carry no Move.
 *  · Unbind (`UnbindAdminAction`, D262) — on an administrator's hit instead of Move: an
 *    administrator is unbound, not moved. Support stays on an admin hit: the branch treats
 *    supporting its own administrator as the ordinary case.
 * One panel is open at a time. Once a move has answered, the hit shows the move's outcome
 * (`../AccountMoveRecovery.jsx`) and never its controls again.
 *
 * D8678 (#8678, HTM02, HTM06C, HTM20) — each row action has its own accessible name ("Move [name]
 * from fr"), and closing a detail without acting says so ("Move closed. Nothing was changed.") and
 * gives focus back to that button. Move offers only the branches that answered this search
 * (⚑ Q2 A, `moveDestinations`). Before a search the branches are one line, not one idle group
 * each; after it they sit under "On branches", with every branch that matched nothing on one line.
 */
import React, { useRef, useState } from 'react';
import { Unreadable } from '../../../ui';
import { branchStateText } from '../hqTeamBranchModel';
import { MoveOutcome } from '../AccountMoveRecovery';
import { moveView } from '../accountMoveModel';
import SupportSessionAction from './SupportSessionAction';
import MoveAccountAction from './MoveAccountAction';
import UnbindAdminAction from './UnbindAdminAction';
import { useFocusRequest, useFocusTargets } from './actionFocus';
import { closedLine, moveDestinations, rowActionLabel } from './actionCopy';

/**
 * D260 — what a branch hit says about the account's KYC, access and Lab, as
 * the branch sent it. Read-only: acting on any of the three is the branch
 * admin's, on its own Admin Console, and HQ draws no control for it.
 *
 * A branch on a build from before D260 sends none of the three fields, and
 * `null` is returned for it so the row says the branch did not send them —
 * never "not started", which would be a claim about the account. A KYC state
 * the branch holds as NULL reads "not recorded" for the same reason. Access is
 * named only when it is `limited`: the column holds that or nothing, and
 * nothing means access follows KYC, which the first state already says.
 */
const KYC_STATE = {
  not_started: 'KYC not started', pending: 'KYC pending', approved: 'KYC approved', rejected: 'KYC rejected',
};
export function branchHitStates(hit) {
  if (!hit || !('kyc_status' in hit)) return null;
  const out = [hit.kyc_status == null ? 'KYC not recorded' : (KYC_STATE[hit.kyc_status] || `KYC ${hit.kyc_status}`)];
  if (hit.access_level === 'limited') out.push('limited access');
  if (Number(hit.spinout_lab_active) === 1) out.push('in the Lab');
  else if (Number(hit.spinout_lab_admitted) === 1) out.push('admitted to the Lab');
  return out;
}

/** One account a branch answered with, and the actions HQ may take on it. */
export function MoveHit({ hit, from, destinations, withheld = [], onMoved, onUnanswered, onUnbound, onRetry, viewAs }) {
  const [panel, setPanel] = useState(null); // 'support' | 'move' | 'unbind' | null
  const [said, setSaid] = useState('');
  const [done, setDone] = useState(null);
  const [unbound, setUnbound] = useState(false);
  const active = Number(hit.is_active) === 1;
  const canSupport = !viewAs && Number(hit.is_active) === 1;
  // D262 — AN ADMINISTRATOR IS UNBOUND, NOT MOVED.
  const isAdminHit = String(hit.role || '').toLowerCase() === 'admin';
  const canMove = destinations.length > 0 && active && !isAdminHit;
  const canUnbind = !viewAs && isAdminHit && Number(hit.is_active) === 1;
  const states = branchHitStates(hit);
  const who = hit.name || hit.email;
  const VERB = { support: 'Support', move: 'Move', unbind: 'Unbind' };
  const toggle = (name) => { setSaid(''); setPanel((p) => (p === name ? null : name)); };
  // D5045: Escape returns focus to the button that opened the panel; an unbind or a move moves it to
  // the line that replaces the hit.
  const refs = { support: useRef(null), move: useRef(null), unbind: useRef(null), outcome: useRef(null) };
  const [focusReq, askFocus] = useFocusRequest();
  useFocusTargets(focusReq, refs);
  const close = (name) => () => { setPanel(null); setSaid(closedLine(VERB[name])); askFocus(name); };

  if (unbound) {
    return (
      <li className="py-1.5 text-[12px] text-axal-muted" data-testid="hq-team-unbound" ref={refs.outcome} tabIndex={-1}>
        {hit.name || hit.email} is no longer an administrator of {from}: the role is removed and the account deactivated there.
      </li>
    );
  }
  // D5043 — once the source has closed the account, the hit shows the move's outcome and never
  // the Move control again: the two legs, the records note, and Retry invitation while the second
  // leg is open. A refresh finds the same move under Moves to finish (`AccountMoveRecovery.jsx`).
  if (done) {
    return (
      <li className="py-1.5" data-testid="hq-team-moved" ref={refs.outcome} tabIndex={-1}>
        <MoveOutcome view={moveView(done)} />
      </li>
    );
  }
  return (
    <li className="py-1.5 text-[12px]">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <span className="min-w-0 max-sm:basis-full">
          <span className="block truncate text-axal-ink dark:text-white">{hit.name || hit.email}</span>
          <span className="block truncate text-[11px] text-axal-faint" data-testid="hq-team-hit-states">
            {states ? states.join(' · ') : 'KYC, access and Lab state not sent by this branch’s build'}
          </span>
        </span>
        <span className="flex shrink-0 flex-wrap items-center gap-2 text-[11.5px] text-axal-faint max-sm:w-full">
          <span>{hit.role} · {active ? 'active' : 'deactivated'}</span>
          {canSupport && (
            <button type="button" className="min-h-[32px] max-sm:min-h-[44px] max-sm:flex-1 rounded-md border border-axal-lavender-edge px-2.5 font-bold text-axal-violet hover:bg-axal-lavender dark:border-violet-800 dark:text-violet-300 dark:hover:bg-violet-950/40" ref={refs.support} aria-label={rowActionLabel('support', who, from)} data-testid="hq-team-support-toggle" aria-expanded={panel === 'support'} onClick={() => toggle('support')}>
              Support
            </button>
          )}
          {canMove && (
            <button type="button" className="min-h-[32px] max-sm:min-h-[44px] max-sm:flex-1 rounded-md border border-axal-lavender-edge px-2.5 font-bold text-axal-violet hover:bg-axal-lavender dark:border-violet-800 dark:text-violet-300 dark:hover:bg-violet-950/40" ref={refs.move} aria-label={rowActionLabel('move', who, from)} data-testid="hq-team-move-toggle" aria-expanded={panel === 'move'} onClick={() => toggle('move')}>
              Move
            </button>
          )}
          {canUnbind && (
            <button type="button" className="min-h-[32px] max-sm:min-h-[44px] max-sm:flex-1 rounded-md border border-rose-200 px-2.5 font-bold text-rose-700 hover:bg-rose-50 dark:border-rose-800 dark:text-rose-300 dark:hover:bg-rose-950/40" ref={refs.unbind} aria-label={rowActionLabel('unbind', who, from)} data-testid="hq-team-unbind-toggle" aria-expanded={panel === 'unbind'} onClick={() => toggle('unbind')}>
              Unbind
            </button>
          )}
        </span>
      </div>
      <p className="sr-only" role="status" aria-live="polite" data-testid="hq-team-action-closed">{said}</p>
      {canSupport && panel === 'support' && <SupportSessionAction hit={hit} from={from} onCancel={close('support')} />}
      {canUnbind && panel === 'unbind' && (
        <UnbindAdminAction
          hit={hit}
          from={from}
          onCancel={close('unbind')}
          onSupportInstead={canSupport ? () => { setPanel('support'); } : undefined}
          onSearchAgain={onRetry}
          onUnbound={(res) => { setUnbound(true); askFocus('outcome'); onUnbound?.(res); }} />
      )}
      {canMove && panel === 'move' && (
        <MoveAccountAction hit={hit} from={from} destinations={destinations} withheld={withheld} onCancel={close('move')} onUnanswered={onUnanswered} onMoved={(res) => { setDone(res); askFocus('outcome'); onMoved?.(res); }} />
      )}
    </li>
  );
}

/** The hits one branch answered with. */
function BranchGroup({ b, data, current, hideHits, viewAs, onRetry, onMoved, onUnanswered, onUnbound }) {
  const branches = Array.isArray(data.branches) ? data.branches : [];
  const dest = moveDestinations(branches, b.code);
  return (
    <section
      aria-labelledby={`hq-team-g-${b.code}`}
      className={`mt-3 border-t border-axal-hairline pt-3 ${current ? '' : 'opacity-60'}`}
      aria-busy={!current}
      data-testid="hq-team-group-branch"
    >
      <div className="flex items-baseline gap-2">
        <h3 id={`hq-team-g-${b.code}`} className="text-[11px] font-extrabold uppercase tracking-[.08em] text-axal-ink dark:text-white">{b.code}</h3>
        <span className="text-[11.5px] text-axal-faint" data-testid={`hq-team-branch-state-${b.code}`}>
          {hideHits ? 'Updating…' : branchStateText(b)}
        </span>
      </div>
      {b.status === 'unreadable' && (
        <Unreadable what={`Branch ${b.code}`} claim={b.reason || 'It did not answer, which is not the same as it being down. This is not a claim that nobody there matched.'} onRetry={onRetry} />
      )}
      {b.status === 'not_deployed' && (
        <p className="mt-1 text-[12px] text-axal-faint">{b.reason}</p>
      )}
      {!hideHits && b.status === 'ok' && (b.data?.results || []).length > 0 && (
        <ul className="mt-1 divide-y divide-axal-hairline">
          {(b.data.results || []).map((hit) => (
            <MoveHit
              key={hit.id}
              hit={hit}
              from={b.code}
              destinations={dest.offered}
              withheld={dest.withheld}
              onMoved={onMoved}
              onUnanswered={onUnanswered}
              onUnbound={onUnbound}
              onRetry={onRetry}
              viewAs={viewAs}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * Every branch's answer for the query asked now. Before a search, one line names the branches
 * ready to be asked; after it, the branches that matched or failed each get a group under
 * "On branches", and those that matched nothing share one line.
 */
export default function BranchAccountSearch({ data, current, hideHits, viewAs, onRetry, onMoved, onUnanswered, onUnbound }) {
  const branches = Array.isArray(data.branches) ? data.branches : [];
  if (branches.length === 0) return null;
  const idle = !viewAs && (!data.searched || branches.every((b) => b.status === 'not_asked'));
  if (idle) {
    const ready = branches.filter((b) => b.status === 'not_asked' || b.status === 'ok').map((b) => b.code);
    const notDeployed = branches.filter((b) => b.status === 'not_deployed');
    return (
      <div className="mt-3 text-[12px] text-axal-muted" data-testid="hq-team-branch-idle">
        {ready.length > 0 && <p><b className="text-axal-ink dark:text-white">Ready to search:</b> {ready.join(', ')}. Type at least two characters to ask the branches.</p>}
        {notDeployed.map((b) => <p key={b.code} className="text-axal-faint">{b.code}: Not deployed. {b.reason || ''}</p>)}
      </div>
    );
  }
  const empty = !hideHits && current ? branches.filter((b) => b.status === 'ok' && (b.data?.results || []).length === 0) : [];
  const shown = branches.filter((b) => !empty.includes(b));
  const asked = branches.filter((b) => b.status !== 'not_deployed' && b.status !== 'not_asked').length;
  const answered = branches.filter((b) => b.status === 'ok').length;
  return (
    <section aria-labelledby="hq-team-on-branches" className="mt-4" data-testid="hq-team-on-branches">
      <div className="flex flex-wrap items-baseline gap-2">
        <h2 id="hq-team-on-branches" className="text-[13px] font-extrabold text-axal-ink dark:text-white">On branches</h2>
        <span className="text-[11.5px] text-axal-faint">Of {asked} asked, {answered} answered</span>
      </div>
      {shown.map((b) => (
        <BranchGroup key={b.code} b={b} data={data} current={current} hideHits={hideHits} viewAs={viewAs} onRetry={onRetry} onMoved={onMoved} onUnanswered={onUnanswered} onUnbound={onUnbound} />
      ))}
      {empty.length > 0 && (
        <p className="mt-3 border-t border-axal-hairline pt-3 text-[12px] text-axal-faint" data-testid="hq-team-branch-none">
          Nothing matched on {empty.map((b) => b.code).join(', ')}.
        </p>
      )}
    </section>
  );
}

