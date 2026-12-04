import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Sheet, Unreadable } from '../../../ui';
import { releaseAdminApi as api } from '../../../lib/api/releaseAdmin.js';
import {
  CARD, HEAD, CELL, SMALL, FOCUS, BTN, PRIMARY, INPUT, TONE, useRead, Header, Tabs, Foot, Off, Refused, Skeleton, Empty, Refusal,
} from './releaseParts';
import {
  AUTHORITIES_PATH, scopeSearch, scopeName, countWords, personName, stamp, readState, refusalOf, newKey, authorityLabel,
  authoritiesView, holdersByAuthority, grantCounts, reasonProblem, expectedSeqFor, holdsAuthority, staleAuthority,
} from './releasesModel';

/**
 * HQ › Platform › Releases › Authorities (D5585 part 26, #5585, #8608): board WG-25 of the "WorkGraph Release
 * Administration and Review" canvas (D5580-p7), with Grant (WG-30) and Revoke, at `/admin/platform/releases/authorities`.
 * Super Admin, HQ only.
 *
 * Who may approve, attest and take down releases in one company: every authority of the release vocabulary with the
 * people who hold it now (an authority nobody holds says so), and the grant and revoke history newest first. A grant
 * names a person linked to the company, an authority, a reason and the `seq` of that key the Super Admin saw; a revoke
 * the same. Only these grants count: being a Super Admin grants none, and a person holds an authority only while
 * linked to the company. A stale view is refused with the key's current state and offers Reload.
 */

export default function AuthoritiesView({ scope, scopes, switches, statusError }) {
  const { search } = useLocation();
  const view = authoritiesView(search);
  const read = useRead(() => (scope ? api.authorities(scope, { history: true }) : Promise.resolve(null)), [scope?.tenantId, scope?.companyId]);
  const st = readState(read.read, read.error);
  const [sheet, setSheet] = useState(null);
  const grantRef = useRef(null);
  const close = () => setSheet(null);
  const done = () => { setSheet(null); read.reload(); };
  const title = <h1 className="text-[22px] font-extrabold text-axal-ink dark:text-white">Release authorities</h1>;
  const sub = `Who may approve, attest and take down releases in ${scopeName(scope) || 'this company'}. Only these grants count; an approval stops counting when its reviewer no longer holds the authority.`;
  return (
    <>
      <Header scope={scope} scopes={scopes} switches={switches} statusError={statusError} title={title} sub={sub} trail={[{ label: 'Authorities' }]}>
        {st.kind === 'read' && <button ref={grantRef} type="button" className={PRIMARY} onClick={() => setSheet({ kind: 'grant', authority: null })} data-testid="authorities-grant">Grant</button>}
      </Header>
      <Tabs scope={scope} />
      <AuthoritiesContent scope={scope} state={st} onRetry={read.reload} view={view}
        onGrant={(authority) => setSheet({ kind: 'grant', authority })} onRevoke={(holder) => setSheet({ kind: 'revoke', holder })} />
      {sheet?.kind === 'grant' && st.kind === 'read' && (
        <GrantSheet scope={scope} authorities={st.read.authorities || []} preset={sheet.authority} opener={grantRef} onClose={close} onDone={done} onReload={done} />
      )}
      {sheet?.kind === 'revoke' && st.kind === 'read' && (
        <RevokeSheet scope={scope} holder={sheet.holder} people={st.read.people} opener={grantRef} onClose={close} onDone={done} onReload={done} />
      )}
    </>
  );
}

/** WG-25's body for one read state (exported for the page's test): the holders or the history. */
export function AuthoritiesContent({ scope, state: st, onRetry, view = 'holders', onGrant = () => {}, onRevoke = () => {} }) {
  const company = scopeName(scope);
  if (!scope) return <Empty title="No company is chosen." body="Choose a company with release lines." />;
  if (st.kind === 'off') return <Off />;
  if (st.kind === 'refused') return <Refused message={st.message} />;
  if (st.kind === 'loading') return <Skeleton rows={4} />;
  if (st.kind === 'unreadable') return <Unreadable what={`${company}'s release authorities`} claim="This is not a claim that nobody holds one." onRetry={onRetry} size="block" />;
  const read = st.read;
  const holders = read.holders || [];
  const events = read.events || [];
  const base = `${AUTHORITIES_PATH}${scopeSearch(scope)}`;
  const tab = (key, label, to, n) => (
    <Link key={key} to={to} aria-current={view === key ? 'page' : undefined}
      className={`inline-flex min-h-[44px] items-center gap-1 rounded-full border px-3 text-[12px] font-semibold md:min-h-[30px] ${FOCUS} ${view === key ? TONE.ok : TONE.muted}`}>
      {label}{n != null && <span className="font-mono">{n}</span>}
    </Link>
  );
  return (
    <>
      <nav aria-label="Holders or history" className="flex gap-1.5" data-testid="authorities-views">
        {tab('holders', 'Holders', base)}
        {tab('history', 'History', `${base}${scope ? '&' : '?'}view=history`, events.length)}
      </nav>
      {view === 'history'
        ? <History events={events} people={read.people} company={company} />
        : <Holders authorities={read.authorities || []} holders={holders} people={read.people} company={company} onGrant={onGrant} onRevoke={onRevoke} />}
      <Foot cost={read.cost} />
    </>
  );
}

function Who({ people, id }) {
  return <span>{personName(people, id) || `Person ${id}`}</span>;
}

function Holders({ authorities, holders, people, company, onGrant, onRevoke }) {
  const groups = holdersByAuthority(authorities, holders);
  const { grants, people: n } = grantCounts(holders);
  return (
    <section className={CARD} aria-labelledby="ah-h" data-testid="authorities-holders">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="ah-h" className="text-[15px] font-bold text-axal-ink dark:text-white">Who holds what now</h2>
        <span className={SMALL}>{countWords(grants, 'grant', 'grants')} to {countWords(n, 'person', 'people')} in {company} · all {groups.length} authorities shown</span>
      </div>
      <ul className="mt-3 grid gap-3 md:grid-cols-2">
        {groups.map(([authority, list]) => (
          <li key={authority} className="rounded-lg border border-axal-hairline p-3 dark:border-gray-800" data-authority={authority}>
            <div className="flex items-center justify-between gap-2">
              <b className="text-[13px] text-axal-ink dark:text-white">{authorityLabel(authority)}</b>
              <span className={SMALL}>{countWords(list.length, 'holder', 'holders')}</span>
            </div>
            {list.length === 0
              ? (
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                  <span className={SMALL}><span aria-hidden="true">○ </span>No holder · nobody can decide what this authority approves</span>
                  <button type="button" className={`${BTN} text-[12px]`} onClick={() => onGrant(authority)} aria-label={`Grant ${authorityLabel(authority)}`}>Grant…</button>
                </div>
              )
              : (
                <ul className="mt-2 flex flex-col gap-2">
                  {list.map((h) => (
                    <li key={`${h.userId}:${h.authority}`} className="flex flex-wrap items-start justify-between gap-2">
                      <span className="flex flex-col text-[12px]">
                        <b><Who people={people} id={h.userId} /></b>
                        <span className={SMALL}>granted {stamp(h.grantedAt)} by <Who people={people} id={h.grantedByUserId} /></span>
                        <span className="italic text-axal-ink dark:text-gray-200">“{h.reason}”</span>
                      </span>
                      <button type="button" className={`${BTN} text-[12px]`} onClick={() => onRevoke(h)} aria-label={`Revoke ${authorityLabel(h.authority)} from ${personName(people, h.userId) || `person ${h.userId}`}`}>Revoke…</button>
                    </li>
                  ))}
                </ul>
              )}
          </li>
        ))}
      </ul>
      <p className={`mt-3 ${SMALL}`}>Being a Super Admin grants nothing. A person holds an authority only while linked to the company.</p>
    </section>
  );
}

function History({ events, people, company }) {
  if (!events.length) return <Empty title={`No authority has been granted or revoked in ${company} yet.`} body="Grant one to let a person approve, attest or take down this company's releases." />;
  const op = (e) => (e.op === 'grant'
    ? <span className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${TONE.ok}`}><span aria-hidden="true">+ </span>Grant</span>
    : <span className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${TONE.bad}`}><span aria-hidden="true">− </span>Revoke</span>);
  return (
    <section className={`${CARD} p-0`} aria-labelledby="hi-h" data-testid="authorities-history">
      <h2 id="hi-h" className="px-4 py-3 text-[15px] font-bold text-axal-ink dark:text-white">History <span className={SMALL}>· {countWords(events.length, 'event', 'events')} in {company} · newest first</span></h2>
      <div className="hidden md:block">
        <table className="w-full border-collapse">
          <thead><tr>{['Event', 'Person', 'Authority', 'By', 'Why', 'When'].map((h) => <th key={h} scope="col" className={HEAD}>{h}</th>)}</tr></thead>
          <tbody>
            {events.map((e) => (
              <tr key={e.id}>
                <td className={CELL}>{op(e)}</td>
                <td className={CELL}><Who people={people} id={e.userId} /></td>
                <td className={CELL}>{authorityLabel(e.authority)}</td>
                <td className={CELL}><Who people={people} id={e.actorUserId} /></td>
                <td className={`${CELL} ${SMALL}`}>{e.reason}</td>
                <td className={`${CELL} font-mono`}>{stamp(e.createdAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="flex flex-col md:hidden">
        {events.map((e) => (
          <li key={e.id} className="flex flex-col gap-1 border-t border-axal-hairline px-4 py-3 text-[12px] dark:border-gray-800">
            <span className="flex items-center gap-2">{op(e)} <b>{authorityLabel(e.authority)}</b></span>
            <span><Who people={people} id={e.userId} /> · by <Who people={people} id={e.actorUserId} /> · {stamp(e.createdAt)}</span>
            <span className={SMALL}>{e.reason}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Grant and Revoke

function StaleNote({ refusal }) {
  const cur = staleAuthority(refusal);
  if (!cur) return null;
  return <p className={SMALL} data-testid="authority-current">Now: {cur.held ? 'held' : 'not held'} · seq {cur.seq}</p>;
}

/** The grant sheet's body over the candidates read (exported for the page's test). */
export function GrantForm({ authorities, candidates, truncated = false, authority, setAuthority, userId, setUserId, reason, setReason }) {
  const list = Array.isArray(candidates) ? candidates : [];
  const chosen = list.find((c) => c.userId === userId) || null;
  const problem = reason ? reasonProblem(reason) : null;
  return (
    <>
      <label className="flex flex-col gap-1 text-[12px] font-semibold text-axal-ink dark:text-gray-100">
        Authority
        <select value={authority} onChange={(e) => setAuthority(e.target.value)} className={INPUT} data-testid="grant-authority">
          {authorities.map((a) => <option key={a} value={a}>{authorityLabel(a)}</option>)}
        </select>
      </label>
      <fieldset className="flex flex-col gap-1 text-[12px]">
        <legend className="font-semibold text-axal-ink dark:text-gray-100">Person · linked to this company</legend>
        {list.length === 0 && <p className={SMALL}>Nobody is linked to this company, so no grant is possible here.</p>}
        {list.map((c) => {
          const holds = holdsAuthority(c, authority);
          return (
            <label key={c.userId} className={`flex min-h-[44px] items-center gap-2 rounded-lg border border-axal-hairline px-2 md:min-h-[36px] dark:border-gray-800 ${holds ? 'opacity-60' : ''}`}>
              <input type="radio" name="grant-person" value={c.userId} checked={userId === c.userId} disabled={holds} onChange={() => setUserId(c.userId)} />
              <span className="flex flex-col">
                <b>{c.name || `Person ${c.userId}`}{c.active ? '' : ' · inactive'}</b>
                <span className={SMALL}>{holds ? `holds ${authorityLabel(authority)} already` : (c.held || []).length ? (c.held || []).map(authorityLabel).join(' · ') : 'holds none'}</span>
              </span>
            </label>
          );
        })}
        <span className={SMALL}>{countWords(list.length, 'linked person', 'linked people')}{truncated ? ', the first ones only' : ''}. Only people linked to the company may hold its release authorities.</span>
      </fieldset>
      <label className="flex flex-col gap-1 text-[12px] font-semibold text-axal-ink dark:text-gray-100">
        Reason
        <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} maxLength={500} className={`${INPUT} py-2`} data-testid="grant-reason" />
        <span className={`font-normal ${problem ? 'text-red-700 dark:text-red-300' : SMALL}`}>{problem || 'Kept with the grant and shown in its history.'}</span>
      </label>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 text-[12px]" data-testid="grant-based-on">
        <dt className={SMALL}>Based on what you saw</dt>
        <dd>{chosen ? <>{chosen.name || `Person ${chosen.userId}`} · {authorityLabel(authority)} · {holdsAuthority(chosen, authority) ? 'held' : 'not held'} · seq {expectedSeqFor(chosen, authority)}</> : 'Choose a person'}</dd>
      </dl>
    </>
  );
}

function GrantSheet({ scope, authorities, preset, opener, onClose, onDone, onReload }) {
  const cands = useRead(() => api.candidates(scope), [scope.tenantId, scope.companyId]);
  const cst = readState(cands.read, cands.error);
  const [authority, setAuthority] = useState(preset || authorities[0] || '');
  const [userId, setUserId] = useState(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState(null);
  const key = useRef(newKey('authority-grant'));
  useEffect(() => { key.current = newKey('authority-grant'); }, [authority, userId, reason]);
  const list = cst.kind === 'read' ? cst.read.candidates || [] : [];
  const chosen = list.find((c) => c.userId === userId) || null;
  const ready = !!chosen && !!authority && !reasonProblem(reason) && !holdsAuthority(chosen, authority);
  const submit = async (e) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true); setRefusal(null);
    try {
      await api.grantAuthority(scope, { userId, authority, reason, expectedSeq: expectedSeqFor(chosen, authority), idempotencyKey: key.current });
      onDone();
    } catch (err) { setRefusal(refusalOf(err)); } finally { setBusy(false); }
  };
  return (
    <Sheet title="Grant an authority" label="Grant a release authority" width={560} testId="authority-grant-sheet" onClose={onClose} returnFocusTo={opener}>
      <form onSubmit={submit} className="flex flex-col gap-4 p-4">
        {cst.kind === 'loading' && <Skeleton rows={3} />}
        {(cst.kind === 'unreadable' || cst.kind === 'refused' || cst.kind === 'off') && <Unreadable what="the people linked to this company" claim="This is not a claim that nobody is linked." onRetry={cands.reload} size="block" />}
        {cst.kind === 'read' && (
          <GrantForm authorities={authorities} candidates={list} truncated={!!cands.read?.truncated} authority={authority} setAuthority={(a) => { setAuthority(a); setUserId(null); }}
            userId={userId} setUserId={setUserId} reason={reason} setReason={setReason} />
        )}
        <Refusal refusal={refusal} onReload={onReload} />
        <StaleNote refusal={refusal} />
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={BTN} onClick={onClose}>Cancel</button>
          <button type="submit" className={PRIMARY} disabled={busy || !ready} data-testid="authority-grant-submit">{busy ? 'Granting…' : `Grant ${authorityLabel(authority)}`}</button>
        </div>
      </form>
    </Sheet>
  );
}

function RevokeSheet({ scope, holder, people, opener, onClose, onDone, onReload }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState(null);
  const key = useRef(newKey('authority-revoke'));
  useEffect(() => { key.current = newKey('authority-revoke'); }, [reason]);
  const who = personName(people, holder.userId) || `Person ${holder.userId}`;
  const problem = reason ? reasonProblem(reason) : null;
  const submit = async (e) => {
    e.preventDefault();
    if (reasonProblem(reason)) return;
    setBusy(true); setRefusal(null);
    try {
      await api.revokeAuthority(scope, { userId: holder.userId, authority: holder.authority, reason, expectedSeq: holder.seq, idempotencyKey: key.current });
      onDone();
    } catch (err) { setRefusal(refusalOf(err)); } finally { setBusy(false); }
  };
  return (
    <Sheet title={`Revoke ${authorityLabel(holder.authority)} from ${who}`} label={`Revoke ${authorityLabel(holder.authority)}`} width={520} testId="authority-revoke-sheet" onClose={onClose} returnFocusTo={opener}>
      <form onSubmit={submit} className="flex flex-col gap-4 p-4">
        <p className="text-[13px]">{who}’s {authorityLabel(holder.authority)} approvals and attestations stop counting on every release from now on. Their other grants stay.</p>
        <label className="flex flex-col gap-1 text-[12px] font-semibold text-axal-ink dark:text-gray-100">
          Reason
          <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} maxLength={500} className={`${INPUT} py-2`} />
          <span className={`font-normal ${problem ? 'text-red-700 dark:text-red-300' : SMALL}`}>{problem || 'Kept with the revocation and shown in the history.'}</span>
        </label>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 text-[12px]">
          <dt className={SMALL}>Based on what you saw</dt><dd>held · seq {holder.seq} · granted {stamp(holder.grantedAt)}</dd>
        </dl>
        <Refusal refusal={refusal} onReload={onReload} />
        <StaleNote refusal={refusal} />
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={BTN} onClick={onClose}>Cancel</button>
          <button type="submit" className={`${PRIMARY} bg-red-700 hover:bg-red-800 dark:bg-red-600 dark:hover:bg-red-500`} disabled={busy || !!reasonProblem(reason)} data-testid="authority-revoke-submit">{busy ? 'Revoking…' : `Revoke ${authorityLabel(holder.authority)}`}</button>
        </div>
      </form>
    </Sheet>
  );
}
