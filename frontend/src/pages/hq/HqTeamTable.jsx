import React, { useEffect, useMemo, useState } from 'react';
import { Search, Loader2 } from 'lucide-react';
import { Card, Unreadable } from '../../ui';
import { useViewAsBranch } from '../../contexts/ViewAsBranchContext';
import { TEAM_SEARCH_MAX, searchStatus } from './teamSearchPolicy';
import { branchCoverageLine, registryUnreadable, wholeTeamEstablished } from './hqTeamBranchModel';
import OpenAccountMoves from './AccountMoveRecovery';
import { useHqTeamRoster } from './team/useHqTeamRoster';
import HqAdminRoster, { rosterRows } from './team/HqAdminRoster';
import BranchAccountSearch from './team/BranchAccountSearch';
import { BRANCH_ACTIONS, BRANCH_ACTIONS_FOOT, BRANCH_SEARCH_LINE, NO_BRANCH_LINE } from './team/actionCopy';

// The parts other screens and tests import from here, where they have always been.
export { MoveHit, branchHitStates } from './team/BranchAccountSearch';
export { supportNoticeOutcome, SupportNoticeOutcome } from './team/SupportSessionAction';

/**
 * HQ · Team — the first screen whose SUBJECT is the administrators (H9, D138).
 *
 * Every administrator and where each stands, on one screen (D138's history is in DECISIONS.md).
 *
 * THE GROUPS ARE H9'S OWN MODEL, and its copy states why: "There is no global
 * accounts table. HQ asks each branch over its private link and groups what
 * comes back … and when one branch does not answer, its group says so instead
 * of showing zero." So the HQ-held group is complete and always present, and
 * the search box is what HQ ASKS THE BRANCHES. With no branch provisioned there
 * is one group, every administrator is HQ-held, and that is a fact about where
 * the row lives rather than a placeholder.
 *
 * THE FILTER NARROWS A COMPLETE LIST, WHICH IS THE WHOLE POINT. The roster
 * comes from a query with a predicate and no LIMIT, so narrowing it in the
 * browser hides nothing. Filtering a complete list narrows it; filtering a page hides rows.
 *
 * D5044 — ONE FILE PER CONCERN. This file composes; the parts live in `team/`:
 *   `useHqTeamRoster.js`      the page's one supervision read (`GET /api/admin/hq/admins`), race-safe
 *   `HqAdminRoster.jsx`       the HQ-held table, and Sign out (`SignOutAccountAction.jsx`)
 *   `BranchAccountSearch.jsx` each branch's answer and a hit's Support, Move and Unbind
 *                             (`SupportSessionAction.jsx`, `MoveAccountAction.jsx`, `UnbindAdminAction.jsx`)
 *   `governedAction.js`       the one state model every destructive action shares
 *   `teamInvalidation.js`     which of the page's reads each act invalidates
 * Each act reports itself through `onChanged(act)`, and the page re-reads what that act changed.
 * Focus around each action form is `team/actionFocus.js` (D5045).
 *
 * D8678 (#8678, canvas HTM01, HTM02, HTM07, HTM20) — THE PEOPLE LIST LEADS. The paragraph that
 * followed the roster and explained Move, Retry invitation, Support and Unbind on every render is
 * gone: each action now explains itself where it is pressed (`team/ActionDetail.jsx`,
 * `team/actionCopy.js`). In its place a small scope summary comes first (HQ-held count, branches,
 * when it was read). With no branch provisioned it says in one sentence that no branch action
 * applies, and "How branch actions work" stays closed until asked for. Then Moves to finish (open
 * work), the search, the branches' answers under "On branches", and the HQ-held table.
 */

/** When this read arrived, as the scope summary states it. The browser's clock: the read carries no time of its own. */
export function readAtText(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return 'Not recorded';
  return `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

/** The scope summary's three facts (HTM01): HQ-held, Branches, Read. */
export function scopeFacts(data, readAt) {
  const total = Number(data?.total);
  const held = Number.isFinite(total)
    ? `${total} ${total === 1 ? 'administrator' : 'administrators'}${typeof data.active === 'number' ? `, ${data.active} active` : ''}`
    : 'Not recorded';
  const line = branchCoverageLine(data);
  const branches = wholeTeamEstablished(data) ? 'None provisioned'
    : (line ? line.charAt(0).toUpperCase() + line.slice(1) : 'Not recorded');
  return [['HQ-held', held], ['Branches', branches], ['Read', readAtText(readAt)]];
}

function ScopeSummary({ data, readAt }) {
  const none = wholeTeamEstablished(data);
  const hasBranches = Array.isArray(data.branches) && data.branches.length > 0;
  return (
    <section aria-label="Scope" className="rounded-xl border border-axal-hairline bg-axal-ground px-3.5 py-2.5 dark:bg-gray-900" data-testid="hq-team-scope">
      <dl className="flex flex-wrap gap-x-6 gap-y-1">
        {scopeFacts(data, readAt).map(([k, v]) => (
          <div key={k} className="flex items-baseline gap-1.5 text-[12.5px]">
            <dt className="text-[10.5px] font-extrabold uppercase tracking-[.08em] text-axal-faint">{k}</dt>
            <dd className="text-axal-ink dark:text-gray-100">{v}</dd>
          </div>
        ))}
      </dl>
      {none && (
        <>
          <p className="mt-1.5 text-[12.5px] leading-relaxed text-gray-700 dark:text-gray-200" data-testid="hq-team-scope-line">
            No branch is provisioned, so every account on the platform is HQ-held and this is the whole team.{' '}
            <b className="text-axal-ink dark:text-white">{NO_BRANCH_LINE}</b>
          </p>
          <details className="mt-1.5 text-[12.5px]" data-testid="hq-team-branch-actions">
            <summary className="inline-flex min-h-[32px] cursor-pointer items-center font-bold text-axal-violet dark:text-violet-300 max-sm:min-h-[44px]">How branch actions work</summary>
            <div className="mt-1 grid gap-2 sm:grid-cols-3">
              {BRANCH_ACTIONS.map(([k, v]) => (
                <div key={k} className="rounded-lg border border-axal-hairline bg-white px-2.5 py-2 dark:bg-gray-950">
                  <b className="text-axal-ink dark:text-white">{k}</b>
                  <p className="mt-0.5 text-gray-700 dark:text-gray-300">{v}</p>
                </div>
              ))}
            </div>
            <p className="mt-1.5 text-axal-muted">{BRANCH_ACTIONS_FOOT}</p>
          </details>
        </>
      )}
      {!none && hasBranches && !data.searched && (
        <p className="mt-1.5 text-[12.5px] leading-relaxed text-gray-700 dark:text-gray-200" data-testid="hq-team-scope-line">{BRANCH_SEARCH_LINE}</p>
      )}
    </section>
  );
}

export default function HqTeamTable({ reloadKey = 0, onLoaded, onChanged }) {
  // D153 / H12 frame 2 — the same scope the shell bar names. Under it the
  // route reads ONE branch and does not read HQ's roster at all, so the
  // HQ-held half below is absent rather than filtered away: a narrowed HQ
  // table is exactly what H12 says the overlay is not.
  const { branch: viewAs } = useViewAsBranch();
  const { data, error, typed, setTyped, asked, answeredFor, pending, load } = useHqTeamRoster({ reloadKey, viewAs });
  // D11265: a move whose source did not answer is on the open list now, so the list is read again.
  const [unanswered, setUnanswered] = useState(0);
  // D8678: the Read fact. A new answer is a new read.
  const readAt = useMemo(() => (data ? new Date() : null), [data]);

  // D221 — the page's rail reports what THIS table read rather than asking the
  // server a second time: two reads of one roster can disagree, and a rail that
  // says "4 administrators" beside a table showing 3 is the tile-vs-table
  // defect D128 ended. Loading is not reported; unreadable is, as `null`.
  useEffect(() => {
    if (data !== undefined && typeof onLoaded === 'function') onLoaded(data);
  }, [data, onLoaded]);

  if (data === undefined) {
    return (
      <Card className="p-5" data-testid="hq-team">
        <p className="text-[12px] text-axal-faint"><Loader2 size={13} className="inline animate-spin" /> Loading the team…</p>
      </Card>
    );
  }

  if (data === null) {
    return (
      <Card className="p-5" data-testid="hq-team">
        <Unreadable
          what="The administrator roster"
          claim={`This is not a claim that there are none — it is a read that failed. ${error || ''}`.trim()}
          onRetry={load}
        />
      </Card>
    );
  }

  const ladderReadable = data.ladder_readable !== false;
  const licencesReadable = data.licences_available !== false;
  const needle = typed.trim().toLowerCase();
  const rows = rosterRows(data.items, needle);

  const branches = Array.isArray(data.branches) ? data.branches : [];
  // D5042 — the branch groups below answer `answeredFor`. They are CURRENT only while that is the query
  // asked now; otherwise the last committed answer stays on screen, marked, until the newer one lands.
  // When the search was cleared, the old hits are not shown at all: they answer a question nobody is asking.
  const current = answeredFor === asked;
  const hideHits = !current && asked === '';
  const status = searchStatus({
    typed,
    sent: asked,
    pending,
    answeredFor,
    hits: current ? branches.reduce((n, b) => n + (b.status === 'ok' ? (b.data?.results || []).length : 0), 0) : 0,
    failed: current ? branches.filter((b) => b.status === 'unreadable').length : 0,
  });

  return (
    <Card className="p-5" data-testid="hq-team">
      {!viewAs && <ScopeSummary data={data} readAt={readAt} />}

      {viewAs && (
        <p className="text-[12px] leading-relaxed text-axal-muted" data-testid="hq-team-scoped-note">
          Reading {viewAs} alone. HQ&rsquo;s own administrator roster is not narrowed here — it is not
          read: this is one branch&rsquo;s answer to one question, not an HQ table with a filter over it.
          Nothing here can be acted on, which is why no move, reassign or suspend control is drawn —
          an action that cannot run from this view is not drawn in it.
          {/* The column H9 draws that has no source, stated rather than drawn empty: trust is HQ's own
              service over HQ's own accounts and is not computed per branch, so a branch hit carries no
              trust field. D129's precedent: a hit carries `role`, not a licence type. */}
          {' '}A branch hit carries a role, an active state and its KYC, access and Lab state, read-only; it
          carries no trust score, because trust is computed over HQ&rsquo;s own accounts and is not a
          per-branch figure.
        </p>
      )}

      {!viewAs && <OpenAccountMoves reloadKey={unanswered} />}

      <div className="mt-4 grid gap-1">
        <label htmlFor="hq-team-search" className="text-[11.5px] font-bold text-axal-ink dark:text-white">Find a person</label>
        <div className="flex max-w-md items-center gap-1.5 rounded-md border border-axal-hairline px-2 py-1.5 max-sm:min-h-[44px]">
          <Search size={13} className="text-axal-faint" aria-hidden="true" />
          <input
            id="hq-team-search"
            type="search"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            placeholder="Name or email · filters HQ, asks branches"
            aria-describedby="hq-team-search-status"
            maxLength={TEAM_SEARCH_MAX}
            data-testid="hq-team-search"
            className="w-full bg-transparent text-[12.5px] text-axal-ink outline-none dark:text-gray-100"
          />
        </div>
      </div>

      {/* One polite status region for the branch search (D5042): the hint under the minimum, the search in
          flight, and what the branches answered. Visible for the hint, announced for the rest. */}
      <p
        id="hq-team-search-status"
        role="status"
        aria-live="polite"
        className={status.kind === 'hint' ? 'mt-1 text-[11.5px] text-axal-faint' : 'sr-only'}
        data-testid="hq-team-search-status"
      >
        {status.text}
      </p>

      {!current && asked !== '' && (
        <p className="mt-4 text-[12px] text-axal-faint" data-testid="hq-team-search-stale">
          Showing the last answer ({answeredFor ? `for “${answeredFor}”` : 'no search'}) while the branches answer for “{asked}”.
        </p>
      )}

      <BranchAccountSearch onUnanswered={() => setUnanswered((n) => n + 1)}
        data={data}
        current={current}
        hideHits={hideHits}
        viewAs={viewAs}
        onRetry={load}
        onMoved={() => onChanged?.('branch_move')}
        onUnbound={() => onChanged?.('branch_unbind')}
      />

      {!ladderReadable && !viewAs && (
        <p className="mt-3" data-testid="hq-team-ladder-unreadable">
          <Unreadable what="The compliance ladder" claim={data.ladder_reason || 'No rung is shown for any administrator.'} onRetry={load} />
        </p>
      )}

      {!viewAs && (
      <div className="mt-5 flex items-baseline gap-2" data-testid="hq-team-group-hq">
        <h2 className="text-[13px] font-extrabold text-axal-ink dark:text-white">Axal VC HQ</h2>
        <span className="text-[11.5px] text-axal-faint">
          HQ-held · {data.total} {Number(data.total) === 1 ? 'administrator' : 'administrators'}
          {typeof data.active === 'number' ? `, ${data.active} active` : ''}
          {needle ? ` · showing ${rows.length}` : ''}
        </span>
      </div>
      )}

      {viewAs ? null : rows.length === 0 ? (
        <p className="mt-2 text-[12px] text-axal-faint">
          {needle
            ? `No HQ-held administrator matches “${typed.trim()}”. Clear the search to see all ${data.total}.`
            : 'No account on this database holds the admin role.'}
        </p>
      ) : (
        <HqAdminRoster
          rows={rows}
          ladderReadable={ladderReadable}
          licencesReadable={licencesReadable}
          onSignedOut={() => onChanged?.('hq_sign_out')}
        />
      )}

      {registryUnreadable(data) && (
        <div className="mt-4 border-t border-axal-hairline pt-3" data-testid="hq-team-registry-unreadable">
          <Unreadable
            what="HQ's deployment registry"
            claim="So the set of provisioned branches is not established. This is not a claim that no branch exists, and the administrators above are HQ's own, not necessarily the whole team."
            onRetry={load}
          />
        </div>
      )}

    </Card>
  );
}
