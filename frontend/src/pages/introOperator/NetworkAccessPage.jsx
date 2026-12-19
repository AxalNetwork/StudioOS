/** D10717 (#10717): NIE23–NIE33, the HQ-only operator and reviewer grant console. */
import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useViewAsBranch } from '../../contexts/ViewAsBranchContext';
import { networkAccessApi } from '../../lib/api/networkAccess.js';
import { BTN, BTN_GHOST, BTN_PRIMARY, Chip, EYE, Frame, Note, PageHeader } from '../introRequests/introKit.jsx';
import NetworkAccessForm from './NetworkAccessForm.jsx';
import {
  accessRefusal, actorName, AUDIT_LOG, grantFor, GRANT_KINDS, holderName, kindLabel,
  NETWORK_ACCESS, readGrantList, utcGrantDate, validGrant, writeRefusal,
} from './networkAccessModel.js';

const CRUMB = [{ label: 'HQ', to: '/hq' }, { label: 'Team', to: '/admin/hq-team' }, { label: 'Network access' }];
const SIGN_IN = '/login?next=%2Fhq%2Fnetwork%2Faccess';
const UNAVAILABLE = 'The grants could not be read just now. Nothing was changed.';
const UNCERTAIN = 'Not saved — or we could not tell.';
const refusalCopy = {
  'Signed out': 'Sign in to see network access.',
  'Admin required': 'This page is for HQ admins.',
  'Super admin required': 'Only a Super Admin manages network access. Ask a Super Admin.',
  'HQ only': 'HQ only: network access is managed on HQ.',
};
const AUDIT_CLASS = 'font-semibold text-violet-700 underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-500 dark:text-violet-300';

function AuditLink() {
  return <Link to={AUDIT_LOG} className={AUDIT_CLASS}>Open the audit log</Link>;
}

function Refusal({ reason }) {
  const message = refusalCopy[reason] ?? reason;
  return (
    <Frame>
      <PageHeader crumb={CRUMB} title="Network access" />
      <Note tone="warn" glyph="⊘"><strong>{reason === 'Admin required' ? reason : 'Refused'}</strong>
        <p>{message}</p>
        {reason === 'Signed out' && <Link to={SIGN_IN} className={BTN}>Sign in</Link>}
      </Note>
      <p className="sr-only" aria-live="polite">{message}</p>
    </Frame>
  );
}

function GrantRow({ row, added, alsoOperator, onRevoke }) {
  const [expanded, setExpanded] = useState(false);
  const name = holderName(row.user);
  return (
    <li className={`flex min-w-0 flex-wrap items-start gap-3 border-t border-axal-hairline py-3 sm:flex-nowrap ${added ? 'bg-violet-50 dark:bg-violet-950/30' : ''}`}>
      <span aria-hidden="true" className="hidden h-8 w-8 shrink-0 place-items-center rounded-full border border-axal-hairline bg-axal-ground font-mono text-xs sm:grid">{row.user.name?.trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join('') || '○'}</span>
      <div className="min-w-0 flex-1 break-words">
        <div className="flex flex-wrap items-center gap-2">
          <strong>{name}</strong>
          <Chip s={{ word: kindLabel(row.kind), tone: 'violet' }} />
          {!row.user.name?.trim() && <Chip s={{ word: 'Name not recorded', glyph: '○' }} />}
          {!row.user.hq_admin && <Chip s={{ word: 'Not an HQ admin', glyph: '⊘', tone: 'warn' }} />}
          {added && <Chip s={{ word: 'New', glyph: '✓', tone: 'good' }} />}
        </div>
        <p className="mt-1 text-xs text-axal-muted">
          Granted {utcGrantDate(row.granted_at)} by {actorName(row.granted_by_name, row.granted_by)}
          {!row.granted_by_name?.trim() && ' · Not recorded'}
        </p>
        {!row.user.hq_admin && <p className="mt-1 text-xs text-axal-muted">The desks refuse {name} until they are an active HQ admin again.</p>}
        {alsoOperator && <p className="mt-1 text-xs text-axal-muted">Also an operator. Each kind has its own row.</p>}
        <p id={`reason-${row.uid}`} className={`mt-2 whitespace-pre-wrap break-words text-[13px] ${expanded ? '' : 'line-clamp-2'}`}>{row.reason}</p>
        <button type="button" className={BTN_GHOST} aria-expanded={expanded} aria-controls={`reason-${row.uid}`}
          aria-label={`${expanded ? 'Show less' : 'Show all'} of ${name}’s ${row.kind} grant reason`}
          onClick={() => setExpanded(!expanded)}>{expanded ? 'Show less' : 'Show all'}</button>
      </div>
      <button type="button" className={`${BTN} max-sm:w-full max-sm:justify-start`}
        aria-label={`Revoke ${name}’s ${row.kind} access`} onClick={() => onRevoke(row)}>
        <span className="sm:hidden">Revoke</span><span className="hidden sm:inline">Revoke {name}’s {row.kind} access</span>
      </button>
    </li>
  );
}

function GrantGroup({ definition, rows, addedUid, headingRef, onRevoke }) {
  const group = rows.filter((row) => row.kind === definition.id);
  return (
    <section aria-labelledby={`network-${definition.id}`} className="min-w-0 rounded-xl border border-axal-hairline bg-white p-4 dark:bg-gray-900">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 id={`network-${definition.id}`} ref={headingRef} tabIndex={-1} className="text-base font-bold focus:outline-2 focus:outline-violet-500">
          {definition.group} <span className="font-mono text-sm">{group.length}</span>
        </h2>
        <span className="text-xs text-axal-muted">{group.length} {group.length === 1 ? 'grant' : 'grants'} in force now{group.length ? ' · oldest first' : ''}</span>
      </div>
      <p className="my-2 text-[13px] text-axal-muted">{definition.id === 'operator' ? 'Operators work introduction requests on the operator desk.' : 'Reviewers decide requester readiness on the reviewer desk.'}</p>
      {group.length ? <ul>
        {group.map((row) => <GrantRow key={row.uid} row={row} added={row.uid === addedUid}
          alsoOperator={row.kind === 'reviewer' && !!grantFor(rows, row.user.id, 'operator')} onRevoke={onRevoke} />)}
      </ul> : <Note glyph="∅"><strong>None</strong><p>{definition.id === 'operator' ? 'No operator works introduction requests.' : 'No reviewer decides requester readiness.'}</p></Note>}
    </section>
  );
}

function AccessExplanation() {
  return (
    <aside aria-label="Eadwyn" className="min-w-0 self-start rounded-xl border border-axal-hairline bg-white p-4 dark:bg-gray-900">
      <details open>
        <summary className={`${EYE} flex min-h-11 cursor-pointer items-center focus-visible:outline-2 focus-visible:outline-violet-500`}>
          Eadwyn
        </summary>
        <div className="space-y-3 text-[13px]">
          <Note glyph="⊘"><strong>Eadwyn proposes nothing here.</strong></Note>
          <dl className="space-y-2">
            <div><dt className="font-semibold">Operator</dt><dd>Works introduction requests on the operator desk.</dd></div>
            <div><dt className="font-semibold">Reviewer</dt><dd>Decides requester readiness on the reviewer desk.</dd></div>
          </dl>
          <p className="text-axal-muted">A Super Admin decides who holds each grant and records the reason.</p>
        </div>
      </details>
    </aside>
  );
}

function NetworkAccessConsole() {
  const [read, setRead] = useState({ state: 'loading' });
  const [action, setAction] = useState(null);
  const [result, setResult] = useState(null);
  const [focusKind, setFocusKind] = useState(null);
  const operatorHeading = useRef(null);
  const reviewerHeading = useRef(null);
  const grantButton = useRef(null);
  const alive = useRef(false);

  const readSequence = useRef(0);

  async function load() {
    const sequence = ++readSequence.current;
    setRead({ state: 'loading' });
    try {
      const rows = readGrantList(await networkAccessApi.grants());
      if (alive.current && sequence === readSequence.current) setRead({ state: 'ok', rows });
      return rows;
    } catch (error) {
      const reason = error?.status === 401 || error?.message === 'Session expired' ? 'Signed out'
        : [403, 423].includes(error?.status) ? error.message || 'Super admin required' : null;
      if (alive.current && sequence === readSequence.current) setRead(reason ? { state: 'refused', reason } : { state: 'unavailable' });
      return null;
    }
  }

  useEffect(() => {
    alive.current = true;
    load();
    return () => { alive.current = false; readSequence.current += 1; };
  }, []);

  useEffect(() => {
    if (focusKind && read.state === 'ok') {
      (focusKind === 'operator' ? operatorHeading : reviewerHeading).current?.focus();
      setFocusKind(null);
    }
  }, [focusKind, read.state]);

  async function reconcile({ type, kind, user, original }) {
    const rows = await load();
    if (!alive.current) return null;
    const seen = rows && grantFor(rows, user.id, kind);
    const changed = rows && (type === 'grant' ? seen : seen?.uid !== original.uid);
    if (!changed) return { message: UNCERTAIN, uncertain: true };
    setResult({ message: type === 'grant'
      ? `${holderName(user)} now holds the ${kind} grant. Check the audit log for the recorded change.`
      : 'The grant you selected has ended. Check the audit log for the recorded change.',
    observed: true, addedUid: type === 'grant' ? seen.uid : null });
    setAction(null);
    if (type === 'revoke') setFocusKind(kind);
    return null;
  }

  async function save({ type, kind, user, reason, original }) {
    if (type === 'revoke' && read.state === 'ok' && grantFor(read.rows, user.id, kind)?.uid !== original.uid) {
      setResult({ message: 'The grant you selected has ended. Check the audit log for the recorded change.', observed: true });
      setAction(null);
      setFocusKind(kind);
      return null;
    }
    try {
      const response = await (type === 'grant' ? networkAccessApi.grant : networkAccessApi.revoke)(user.id, kind, reason);
      const row = response?.grant;
      if (typeof response?.already !== 'boolean' || (!response.already && (!validGrant(row)
        || row.user.id !== user.id || row.kind !== kind || (type === 'revoke' ? !row.revoked_at : row.revoked_at)))) {
        throw new Error('Invalid write response');
      }
      if (!alive.current) return null;
      const name = holderName(user);
      const already = response.already;
      if (type === 'grant' && !already) {
        setRead((previous) => previous.state === 'ok'
          ? { state: 'ok', rows: readGrantList({ grants: [...previous.rows.filter((grant) => grant.user.id !== user.id || grant.kind !== kind), row] }) }
          : previous);
      }
      if (type === 'revoke' && !already) {
        setRead((previous) => previous.state === 'ok' ? { state: 'ok', rows: previous.rows.filter((grant) => grant.uid !== row.uid) } : previous);
      }
      setResult({
        message: already ? (type === 'grant' ? `Already granted. ${name} already holds this grant.` : 'Already revoked. This grant was already gone.')
          : type === 'grant' ? `${name} is now ${kind === 'operator' ? 'an operator' : 'a reviewer'}.`
            : `Revoked ${utcGrantDate(row.revoked_at)} by ${actorName(row.revoked_by_name, row.revoked_by)}.`,
        announcement: type === 'revoke' && !already ? `${name}’s ${kind} access was revoked.` : null,
        recorded: !already, addedUid: type === 'grant' && !already ? row.uid : null,
      });
      setAction(null);
      if (type === 'revoke') setFocusKind(kind);
      if (already) await load();
      return null;
    } catch (error) {
      if (error?.code === 'step_up_required' && !error.stepUpRetried) return null;
      const refusal = writeRefusal(error);
      if (refusal) return { message: refusal, code: error.code };
      return reconcile({ type, kind, user, original });
    }
  }

  const rows = read.state === 'ok' ? read.rows : null;
  const openGrant = () => { setResult(null); setAction({ type: 'grant' }); };
  const openRevoke = (row) => { setResult(null); setAction({ type: 'revoke', original: row }); };
  if (read.state === 'refused' && !action) return <Refusal reason={read.reason} />;

  return (
    <Frame>
      <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-1 text-xs text-axal-muted">
        <Link to="/hq">HQ</Link><span aria-hidden="true">›</span><Link to="/admin/hq-team">Team</Link><span aria-hidden="true">›</span><span aria-current="page">Network access</span>
      </nav>
      <nav aria-label="Team pages" className="flex gap-2 border-b border-axal-hairline">
        <Link to="/admin/accounts/all" className={BTN_GHOST}>All accounts</Link>
        <Link to={NETWORK_ACCESS} aria-current="page" className={`${BTN_GHOST} border-b-2 border-violet-600`}>Network access</Link>
      </nav>
      <PageHeader eye="HQ · Super Admin only" title="Network access"
        sub="Who may work introduction requests and who decides requester readiness. Each change needs a reason and your authenticator." />
      <div className="flex flex-wrap gap-2">
        <Link to="/hq/network/introductions" className={BTN}>Open the operator desk</Link>
        <Link to="/hq/network/requester-reviews" className={BTN}>Open the reviewer desk</Link>
        <Link to={AUDIT_LOG} className={BTN}>Audit log</Link>
        <button type="button" ref={grantButton} className={BTN_PRIMARY} disabled={!rows} onClick={openGrant}>+ Grant access</button>
      </div>
      <p className="sr-only" aria-live="polite">{result?.announcement || result?.message || (read.state === 'unavailable' ? UNAVAILABLE : '')}</p>
      <div className="grid min-w-0 gap-4 xl:grid-cols-[minmax(0,1fr)_240px]">
        <div className="min-w-0 space-y-4">
          {result && <Note tone="good" glyph="✓">
            <strong>{result.message}</strong>{' '}
            {result.recorded ? <>Recorded in the audit log. <AuditLink />. Nobody is notified.</>
              : result.observed ? <AuditLink /> : 'Nothing was recorded.'}
          </Note>}
          {read.state === 'loading' && <div aria-busy="true" aria-label="Loading grants" role="region" className="space-y-3">
            {GRANT_KINDS.map(({ group }) => <div key={group} className="min-h-24 rounded-xl border border-axal-hairline p-4"><strong>{group}</strong><div aria-hidden="true" className="mt-3 h-4 max-w-48 animate-pulse rounded bg-axal-hairline" /></div>)}
          </div>}
          {read.state === 'unavailable' && <Note tone="bad" glyph="!">
            <strong>Unavailable</strong><p>{UNAVAILABLE}</p><p>Operators: Unavailable · Reviewers: Unavailable</p>
            <button type="button" className={BTN} onClick={load}>Try again</button>
          </Note>}
          {rows?.length === 0 && <Note glyph="∅"><strong>No one holds a grant.</strong><p>The operator and reviewer desks refuse everyone, Super Admins included, until a Super Admin grants one.</p></Note>}
          {rows && GRANT_KINDS.map((definition) => <GrantGroup key={definition.id} definition={definition} rows={rows}
            addedUid={result?.addedUid} headingRef={definition.id === 'operator' ? operatorHeading : reviewerHeading} onRevoke={openRevoke} />)}
          {rows && <Note>Revoked grants are not listed here. Each grant and revoke writes one row to the admin audit log. <AuditLink />.</Note>}
        </div>
        <AccessExplanation />
      </div>
      {action && <NetworkAccessForm action={action} rows={rows} onSave={save} onReconcile={reconcile}
        grantButton={grantButton} onClose={() => setAction(null)} />}
    </Frame>
  );
}

export default function NetworkAccessPage({ user }) {
  const { branch } = useViewAsBranch();
  const reason = accessRefusal(user, branch);
  if (reason) return <Refusal reason={reason} />;
  return <NetworkAccessConsole key={user.id} />;
}
