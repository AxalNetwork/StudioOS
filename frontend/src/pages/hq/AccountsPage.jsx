import React, { useState } from 'react';
import { Users } from 'lucide-react';
import UsersConsole from '../admin/consoles/UsersConsole';
import SuperAdminHolders from './SuperAdminHolders';
import HqTeamTable from './HqTeamTable';
import HqTeamActions from './HqTeamActions';
import { Unrecorded, RailFrame, WorkerRail, useMovedNotice } from '../../ui';
import { TEAM_MOVED_NOTICES } from '../admin/accountsAddress';
import { useViewAsBranch } from '../../contexts/ViewAsBranchContext';
import HeaderAsk from '../../ui/HeaderAsk.jsx';
import { useAuth } from '../../hooks/useAuthSync';
import { reportError } from '../../lib/log';
import { branchCoverageLine } from './hqTeamBranchModel';
import { leaveHq } from './handoverNote';
import { useTeamInvalidation } from './team/teamInvalidation';

/**
 * HQ · Team — the cross-tenant people desk (canvas H4, H9 since D138, H20 since D221).
 *
 * FOUR THINGS IN ONE ORDER, and the order is H20's: who holds the elevation,
 * then who the administrators are and what the compliance ladder says about
 * each, then the two action cards — what only HQ may do and what every admin
 * may — and last the full directory. Nothing is duplicated: the directory is
 * the Admin Console's own Users panel, mounted locked to that section, with its
 * counts, filters, detail drawer and impersonation.
 *
 * D8678 (#8678, ⚑ Q1 A, owner 2026-12-04) — THE PEOPLE LIST LEADS NOW. The Team table (scope,
 * search, the people and their actions) comes first; the holder console, the two action cards
 * (closed, under "What each power needs") and All accounts follow under "HQ’s powers and every
 * account". Nothing is removed: H20's four parts are all here, in a new order.
 *
 * NOTHING RETIRES. H20's subtitle says it "retires the /admin Users table". It
 * does not: the brief this build answers to keeps every /admin route reachable,
 * and the Users table stays where it is, which is also what the directory
 * below mounts. What the Team page adds is the part H20 is actually about —
 * the line between HQ's powers and an admin's, drawn as two cards.
 *
 * UNDER THE OVERLAY THE HOLDER CONSOLE AND THE DIRECTORY ARE NOT RENDERED.
 * Both read HQ's own database — the elevation's holders and every account on
 * it — and D153's overlay is "one private-link read, of one branch". Drawing
 * them beneath a banner saying the page is one branch's would put HQ's rows
 * under a branch's name. The Team table reads the branch; the rest says why
 * it is not here.
 *
 * THE DIRECTORY'S TENANT COLUMN is still not drawn, and the reason is narrower
 * than it was rather than gone: `licence_admins` names the licence an
 * ADMINISTRATOR holds, which is what the Team table reads, but no ordinary
 * account names a licence at all (UNRESOLVED_ITEMS U1).
 */
export default function HqAccountsPage({ onImpersonate }) {
  // Granting or revoking the elevation changes a badge in the Team table, so
  // the two are kept in step rather than left to disagree until a reload. The
  // `onSaved` idiom D134's `AdminsEditor` already uses, one level up.
  // D5044 — every act on this page names what it changed (`team/teamInvalidation.js`) and the
  // page re-reads exactly those: the roster, the directory, or both. Never a page reload.
  const { keys, invalidate } = useTeamInvalidation();
  // D221 — what the Team table read, handed up so the rail can say it. The
  // table's own three states: undefined loading, null unreadable, an object.
  const [team, setTeam] = useState(undefined);
  const { branch: viewAs } = useViewAsBranch();
  const { user, setUser, refresh } = useAuth();
  // D941 (#2746): Team moved from /admin/accounts; an old link forwards here with ?moved=team.
  const moved = useMovedNotice(TEAM_MOVED_NOTICES);

  const scope = team && team.scope ? team.scope : null;
  const coverage = [
    team && !viewAs && typeof team.total === 'number'
      && `${team.total} administrator${team.total === 1 ? '' : 's'} on HQ's database${typeof team.active === 'number' ? `, ${team.active} active` : ''}`,
    team && !viewAs && (team.ladder_readable === false
      ? 'Compliance ladder: unreadable, so no rung is shown'
      : 'A compliance rung read for each administrator'),
    team && !viewAs && (team.licences_available === false
      ? 'Licence bindings: unreadable'
      : 'The licence each administrator holds'),
    team && scope && `${scope.branch} read alone — ${scope.status === 'ok' ? 'it answered' : scope.status === 'not_deployed' ? 'not deployed' : 'it did not answer'}`,
    // D5041: said from what HQ established (asked, ready, not deployed, registry unreadable), never from a total alone.
    team && !scope && branchCoverageLine(team),
  ].filter(Boolean);

  const rail = (
    <WorkerRail
      workspace="Team"
      role="super_admin"
      stance="Reads the roster; the holder console and the directory keep their own controls"
      note="The administrator roster, the compliance ladder and each branch's answer are read from their stores. The two action cards state what each power needs, where it is done and whether Security records it — they carry no control of their own."
      coverage={coverage}
      coverageNote={team === undefined ? 'Loading…' : team === null ? 'The administrator roster could not be read.' : undefined}
      unavailable={[
        ['A tenant per ordinary account', 'No account but an administrator names a licence (U1), so the directory has no Branch column to read.'],
        ['Deciding KYC, access or the Lab for a branch account', 'A branch hit shows its KYC, access and Lab state (D260), read-only. Deciding them is the branch admin’s, on its own admin pages. A suspended branch gives no KYC verdict, grants no limited access and admits no one to the Lab; it can still revoke limited access.'],
        ['Trust on a branch account', 'Trust is computed over HQ’s own accounts and is not a per-branch figure.'],
        ['Telling a branch account HQ supports', 'An HQ-held account is told when a support session opens on it (D248), and both parties to a transfer of the elevation are told (D241). An account on a branch is told when HQ authorises a support session on it (D441): the branch records the authorisation and sends a security notice naming who, the reason, and that the session lasts 30 minutes once it is opened.'],
      ]}
      data-testid="hq-team-rail"
    />
  );

  return (
    <RailFrame rail={rail} data-testid="hq-accounts-page">
      <div className="min-w-0 space-y-5">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
          <div className="flex items-center gap-2 text-[10px] font-extrabold uppercase tracking-[.09em] text-axal-faint">
            <Users size={13} /> HQ · Team
          </div>
          <h1 className="mt-1 text-2xl font-extrabold tracking-tight text-axal-ink">Team</h1>
          <p className="mt-1 max-w-2xl text-[12.5px] leading-relaxed text-axal-muted">
            Find an administrator or a branch account, and act on it where it is listed.
          </p>
          {moved.text ? (
            <div role="status" aria-live="polite" className="mt-3 flex items-center gap-2.5 rounded-[10px] border border-axal-lavender-edge bg-axal-lavender px-3 py-1.5 text-[13px] text-axal-ink dark:border-violet-800 dark:bg-violet-950/40 dark:text-gray-100" data-testid="hq-team-moved">
              <span className="min-w-0 flex-1 leading-[1.45]">{moved.text}</span>
              <button type="button" onClick={moved.dismiss} className="inline-flex min-h-[40px] shrink-0 items-center rounded-[9px] px-2.5 text-[13px] font-bold text-axal-violet-deep dark:text-violet-300">Dismiss</button>
            </div>
          ) : null}
          </div>
          <HeaderAsk />
        </header>

        <HqTeamTable reloadKey={keys.roster} onLoaded={setTeam} onChanged={invalidate} />

        <section aria-labelledby="hq-team-powers-h" className="space-y-4" data-testid="hq-team-powers">
          <h2 id="hq-team-powers-h" className="text-[15px] font-extrabold text-axal-ink dark:text-white">HQ&rsquo;s powers and every account</h2>
        {viewAs ? (
          <p className="text-[12px] leading-relaxed text-axal-muted" data-testid="hq-team-view-as-omitted">
            The holder console and the account directory are not drawn while reading {viewAs}: both read
            HQ&rsquo;s own database, and a branch&rsquo;s answer shown beside HQ&rsquo;s rows would put
            HQ&rsquo;s accounts under {viewAs}&rsquo;s name. Return to HQ view to see them.
          </p>
        ) : (
          <SuperAdminHolders
            onChanged={() => invalidate('holder_change')}
            viewerId={user?.id ?? null}
            onTransferred={(name) => leaveHq({ name, user, setUser, refresh, onRefreshError: (e) => reportError('hq-team:handover-refresh', e) })}
          />
        )}

        <details className="group rounded-xl border border-axal-hairline bg-white px-4 py-2 dark:bg-gray-950" data-testid="hq-team-powers-reference">
          <summary className="flex min-h-[40px] cursor-pointer items-center gap-2 text-[13px] font-bold text-axal-ink dark:text-white">
            What each power needs
            <span className="text-[12px] font-normal text-axal-muted">HQ-only actions and every admin’s, with what Security records</span>
          </summary>
          <div className="mt-2">
            <HqTeamActions viewAs={viewAs} />
          </div>
        </details>

        {!viewAs && (
          <>
            <p className="text-[11.5px] leading-relaxed text-axal-faint" data-testid="hq-team-directory-caption">
              Every account on HQ&rsquo;s own database, in the same table as All accounts, under Accounts.
              Every row is HQ-held, so a Branch column here would
              read the same word on every line. A branch&rsquo;s accounts live on its own database and are
              asked for through the Team search above.
              Tenant per ordinary account: <Unrecorded /> — an administrator names the licence they
              hold, but no other account does yet, so the directory has no tenant column to read.
            </p>
            <UsersConsole onImpersonate={onImpersonate} reloadKey={keys.directory} onChanged={() => invalidate('directory_change')} />
          </>
        )}
        </section>
      </div>
    </RailFrame>
  );
}
