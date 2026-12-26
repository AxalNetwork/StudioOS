/**
 * D5060 (#5060, part 3) — one user licence (Founder, Investor, Operating Partner or Advisor), at
 * `/admin/licences/registry/user/:uid`: the Licences and Contracts v2 addendum's boards L37 and L37B. It reads the registry
 * detail (`/api/admin/licence-registry/:uid`, `layout: 'user'`) and draws the user licence's own sections:
 *
 *   Overview · Programs · Agreement · Billing · History
 *
 * The territory licence's tabs (Terms, Access, Operations) are not reused. Billing is drawn only when the licence
 * has commercial terms; with none it is left out, not drawn empty (L37B). Programs reuses D5059's table; its grant
 * changes stay on Program access. Each agreement opens the same canonical record in Contracts (D5060 §4).
 * An operator licence's uid here goes to its own page.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, Navigate, useParams, useSearchParams } from 'react-router-dom';
import { licenceRegistryApi } from '../../../lib/api/licenceRegistry';
import { userLicencesApi } from '../../../lib/api/userLicences';
import { reportError } from '../../../lib/log';
import { AdminPageHeader, Unreadable } from '../../../ui';
import { HeaderMenuItem } from '../../../ui/AdminPageHeader';
import LicenceLifecycleSheet, { LicenceActionUnavailable } from './LicenceLifecycleSheets';
import { STATUS_ACTIONS, availableActions, selectLifecycle } from './userLicenceLifecycleModel';
import { primaryBtn } from './PricingImportSheet';
import AdminBoardFrame from '../AdminBoardFrame';
import { ProgramsTable } from '../grants/EntitlementViews';
import {
  agreementCell, agreementVersions, attentionCell, contractsHref, dateWord, heldBy, historyLine, missing, relatedName,
  renewalCell, sectionFromParam, statusWord, userSections,
} from '../licenceRegistryModel';

const CARD = 'rounded-xl border border-gray-200 bg-white px-[18px] py-4 dark:border-gray-800 dark:bg-gray-900';
const H2 = 'm-0 text-[15px] font-extrabold tracking-[-.02em] text-gray-900 dark:text-gray-100';
const SUB = 'text-[12px] leading-[1.45] text-gray-500 dark:text-gray-400';
const TH = 'px-3 py-2 text-left text-[10.5px] font-bold uppercase tracking-[.07em] text-gray-500 dark:text-gray-400';
const TD = 'px-3 py-2.5 align-top text-[13px] text-gray-900 dark:text-gray-100';
const LINK = 'font-semibold text-indigo-700 hover:underline dark:text-indigo-300';

function Fact({ k, children, testId }) {
  return (
    <>
      <dt className="text-[12px] font-bold text-gray-500 dark:text-gray-400">{k}</dt>
      <dd className="m-0 text-[13.5px] text-gray-900 dark:text-gray-100" data-testid={testId}>{children}</dd>
    </>
  );
}

/** A section the Worker could not give: Not recorded with its reason, or Unreadable. Never drawn as none. */
function Gone({ sec, testId }) {
  const g = missing(sec);
  if (!g) return null;
  return (
    <p className={g.state === 'unreadable' ? 'text-[13px] font-semibold text-red-700 dark:text-red-300' : `${SUB} italic`} data-state={g.state} data-testid={testId}>
      {g.state === 'unreadable' ? `! ${g.reason || 'Unreadable.'}` : `Not recorded. ${g.reason || ''}`.trim()}
    </p>
  );
}

function Overview({ d, lifecycle }) {
  const o = d.overview;
  const account = o.account;
  const ent = o.entitlements;
  const inForce = ent && ent.available !== false ? (ent.items || []).filter((p) => p.in_force).map((p) => p.program_name) : null;
  const renewal = renewalCell(o);
  const attention = attentionCell(o);
  return (
    <section className={CARD} data-testid="user-licence-overview">
      <h2 className={H2}>Overview</h2>
      <dl className="mt-2 grid grid-cols-[minmax(0,150px)_minmax(0,1fr)] gap-x-3 gap-y-1.5">
        <Fact k="Holder">{o.holder?.name || 'Not recorded'}</Fact>
        <Fact k="Type">{o.licence_type_label}</Fact>
        {lifecycle && <Fact k="Licence">{lifecycle.licence.is_primary ? 'Primary' : 'Additional'}{account?.role ? ` · account role ${statusWord(account.role)}` : ''}</Fact>}
        <Fact k="Status" testId="user-licence-status">{statusWord(o.status)}{o.starts_on ? ` since ${dateWord(o.starts_on)}` : ''}</Fact>
        {lifecycle && <>
          <Fact k="Access held">{lifecycle.licence.access_held ? 'Yes' : 'No'}</Fact>
          <Fact k="Started">{dateWord(lifecycle.licence.starts_on) || 'Not recorded'}</Fact>
          <Fact k="Ends">{dateWord(lifecycle.licence.ends_on) || 'Not recorded'}</Fact>
          <Fact k="Revision">{lifecycle.licence.revision}</Fact>
          {lifecycle.others.length > 0 && <Fact k="Other licences">{lifecycle.others.map((l) => `${l.licence_ref} · ${statusWord(l.status)}`).join(', ')}</Fact>}
        </>}
        <Fact k="Renewal">{renewal.state === 'value' ? renewal.label : <span className="italic text-gray-500" title={renewal.reason || undefined}>Not recorded</span>}</Fact>
        <Fact k="Account" testId="user-licence-account">
          {account?.available === false
            ? <Gone sec={account} testId="user-licence-account-missing" />
            : <>{account?.name || account?.email || `Account ${account?.user_id}`}{account?.email && account?.name ? ` · ${account.email}` : ''} · {account?.is_active ? 'active' : 'inactive'}</>}
        </Fact>
        <Fact k="Key entitlements" testId="user-licence-entitlements">
          {inForce === null ? <Gone sec={ent} testId="user-licence-entitlements-missing" /> : inForce.length ? inForce.join(' · ') : 'None in force'}
        </Fact>
        <Fact k="Attention" testId="user-licence-attention">
          {attention.items ? attention.items.map((a) => a.label).join(' · ') : 'None'}
        </Fact>
      </dl>
    </section>
  );
}

function LatestChange({ d, lifecycle }) {
  const event = lifecycle?.history[0];
  const line = event ? historyLine(event) : null;
  const primary = agreementCell(d.agreement?.primary);
  const agreementUid = d.agreement?.primary?.agreement_uid;
  return (
    <section className={`${CARD} flex flex-col gap-2`}>
      <h2 className={H2}>Latest change and linked records</h2>
      {line ? <div className="text-sm" data-testid="user-licence-latest-event">
        <p><strong>{line.action}</strong> · {line.move}</p>
        <p className={SUB}>{line.when} · revision {line.revision}{event.actor_name ? ` · ${event.actor_name}` : ''}</p>
        {line.reason && <p className={SUB}>{line.reason}</p>}
      </div> : lifecycle ? <p className={SUB}>No lifecycle change is recorded.</p> : null}
      <Link className={`${LINK} min-h-11 content-center text-sm`} to="?section=history" relative="path">History</Link>
      <Link className={`${LINK} min-h-11 content-center text-sm`} to={agreementUid ? contractsHref(agreementUid) : '?section=agreement'} relative="path">Agreement · {primary.label}{agreementUid ? ' · Open in Contracts' : ''}</Link>
      <Link className={`${LINK} min-h-11 content-center text-sm`} to={`/admin/licences/programs/licence/${encodeURIComponent(d.overview.uid)}`}>Program access</Link>
    </section>
  );
}

const dateOrMissing = (value) => dateWord(value) || 'Not recorded';

function Terms({ state, lifecycle, canRecord, onRecord, onRetry }) {
  const terms = lifecycle?.licence.terms;
  const columns = ['Term', 'Starts', 'Ends', 'Agreement version', 'Renewal terms', 'Reason', 'Recorded'];
  const cells = (term) => {
    const entries = Object.entries(term.renewal_terms || {});
    const termsText = entries.map(([key, value]) => `${key}: ${value && typeof value === 'object' ? JSON.stringify(value) : String(value ?? 'Not recorded')}`);
    return [term.term_no, dateOrMissing(term.starts_on), dateOrMissing(term.ends_on), term.agreement_version || 'Not recorded',
      termsText.join(' · ') || 'Not recorded', term.reason || 'Not recorded',
      <>{dateOrMissing(term.created_at)}<span className="block">{term.created_by_name || 'Recorder name unavailable'}</span></>];
  };
  return (
    <section className={`${CARD} flex flex-col gap-3`} data-testid="user-licence-terms" aria-busy={state === 'loading' || undefined}>
      <div className="flex flex-wrap items-center justify-between gap-2"><h2 className={H2}>Terms</h2>{canRecord && terms?.length > 0 && <LicenceActionUnavailable>Draft the next term with Eadwyn</LicenceActionUnavailable>}</div>
      {state === 'loading' && <div className="h-14 animate-pulse rounded-md bg-gray-100 dark:bg-gray-800" role="status"><span className="sr-only">Reading terms</span></div>}
      {state === 'refused' && <p role="status" className={SUB}>Access refused. Another administrator’s account requires a Super Admin.</p>}
      {state === 'unrecorded' && <p className={SUB}>Not recorded. There is no linked account from which to read this licence’s terms.</p>}
      {state === 'unavailable' && <Unreadable what="The licence terms" onRetry={onRetry} />}
      {state === 'ready' && (terms.length ? <>
        <div className="hidden overflow-x-auto sm:block">
          <table className="w-full text-left text-sm">
            <thead><tr>{columns.map((column) => <th scope="col" key={column} className={TH}>{column}</th>)}</tr></thead>
            <tbody>{terms.map((term) => <tr key={term.uid} className="border-t border-gray-200 dark:border-gray-800">{cells(term).map((value, index) => <td key={columns[index]} className={`${TD} break-words`}>{value}</td>)}</tr>)}</tbody>
          </table>
        </div>
        <ul className="m-0 list-none space-y-2 p-0 sm:hidden">
          {terms.map((term) => <li key={term.uid} className="rounded-lg border border-gray-200 p-3 dark:border-gray-800">
            <dl className="grid grid-cols-[minmax(0,100px)_minmax(0,1fr)] gap-x-3 gap-y-2 break-words text-sm">
              {cells(term).map((value, index) => <Fact key={columns[index]} k={columns[index]}>{value}</Fact>)}
            </dl>
          </li>)}
        </ul>
        <p className={SUB}>Renewal records the next term. Earlier terms stay as signed.</p>
      </> : <>
        <p className={SUB}>No term is recorded for this licence yet. Term 1 appears here once it is recorded.</p>
        {canRecord && <button type="button" className={`${LINK} min-h-11 self-start text-sm`} onClick={onRecord}>Record a term…</button>}
      </>)}
    </section>
  );
}

function Programs({ d }) {
  const p = d.programs;
  const uid = d.overview.uid;
  return (
    <section className={`${CARD} flex flex-col gap-2`} data-testid="user-licence-programs-card">
      <h2 className={H2}>Programs</h2>
      <p className={SUB}>Eligible is this licence type’s rule; granted is HQ’s; in force also needs a valid licence and any agreement the program requires.</p>
      {p?.available === false
        ? <Gone sec={p} testId="user-licence-programs-missing" />
        : <ProgramsTable rows={p?.items || []} thisUid={uid} testId="user-licence-programs" />}
      <p className={SUB}>
        Grants are changed on <Link className={LINK} to={`/admin/licences/programs/licence/${encodeURIComponent(uid)}`} data-testid="user-licence-manage-grants">Program access for this licence</Link>.
      </p>
    </section>
  );
}

function AgreementRow({ title, kind, legal, effective, uid, testId }) {
  return (
    <tr className="border-b border-gray-100 last:border-0 dark:border-gray-800" data-testid={testId}>
      <td className={`${TD} font-semibold`}>{title}</td>
      <td className={`${TD} text-[12px] text-gray-500 dark:text-gray-400`}>{kind}</td>
      <td className={TD}>{legal}</td>
      <td className={`${TD} font-mono text-[12px]`}>{effective || 'Not signed'}</td>
      <td className={TD}>{uid ? <Link className={LINK} to={contractsHref(uid)} data-testid="user-licence-open-contract">Open in Contracts ›</Link> : null}</td>
    </tr>
  );
}

function Agreement({ d }) {
  const a = d.agreement || {};
  const primary = agreementCell(a.primary);
  const versions = a.versions?.available === false ? null : agreementVersions(a.versions);
  const related = a.related?.available === false ? null : (a.related?.items || []);
  const title = `${d.overview.licence_type_label} Licence Agreement`;
  const rows = [];
  if (versions) {
    versions.forEach((v, i) => rows.push(
      <AgreementRow
        key={v.agreement_uid} title={`${title}${v.template_version ? ` · v${v.template_version}` : ''}`}
        kind={i === 0 && v.is_current !== false ? 'user licence · primary' : 'user licence · amendment / history'}
        legal={v.legal_status_label || statusWord(v.legal_status)} effective={dateWord(v.signed_at)} uid={v.agreement_uid}
        testId="user-licence-agreement-version"
      />,
    ));
  }
  if (related) {
    related.forEach((r) => rows.push(
      <AgreementRow
        key={r.agreement_uid} title={relatedName(r)} kind="program · related"
        legal={r.legal_status_label || statusWord(r.legal_status)} effective={dateWord(r.signed_at)} uid={r.envelope_uuid}
        testId="user-licence-agreement-related"
      />,
    ));
  }
  return (
    <section className={`${CARD} flex flex-col gap-2`} data-testid="user-licence-agreement">
      <h2 className={H2}>Agreement</h2>
      <p className={SUB} data-testid="user-licence-agreement-primary" data-state={primary.state}>
        Primary: {primary.state === 'unreadable' ? `! ${primary.label}` : primary.label}{primary.reason ? ` · ${primary.reason}` : ''}
      </p>
      <Gone sec={a.versions} testId="user-licence-versions-missing" />
      <Gone sec={a.related} testId="user-licence-related-missing" />
      {rows.length ? (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse">
            <thead><tr className="border-b border-gray-200 dark:border-gray-800">
              {['Agreement', 'Type', 'Status', 'Effective', ''].map((h) => <th key={h || 'open'} className={TH}>{h}</th>)}
            </tr></thead>
            <tbody>{rows}</tbody>
          </table>
        </div>
      ) : (versions && related ? <p className={SUB} data-testid="user-licence-agreement-none">No agreement has been sent for this licence. An Admin sends one from Contracts.</p> : null)}
    </section>
  );
}

function History({ d }) {
  const h = d.history;
  return (
    <section className={`${CARD} flex flex-col gap-2`} data-testid="user-licence-history">
      <h2 className={H2}>History</h2>
      {h?.available === false ? <Gone sec={h} testId="user-licence-history-missing" />
        : !(h?.items || []).length ? <p className={SUB} data-testid="user-licence-history-none">No lifecycle event is recorded for this licence.</p>
          : (
            <ol className="m-0 flex list-none flex-col gap-2 p-0">
              {h.items.map((e) => {
                const l = historyLine(e);
                return (
                  <li key={e.id} className="border-b border-gray-100 pb-2 last:border-0 dark:border-gray-800" data-testid="user-licence-event">
                    <span className="font-mono text-[12px] text-gray-500 dark:text-gray-400">{l.when} · revision {l.revision}</span>
                    <p className="m-0 text-[13px] text-gray-900 dark:text-gray-100"><b>{l.action}</b> · {l.move}</p>
                    {l.reason ? <p className={`${SUB} m-0`}>{l.reason}</p> : null}
                    {e.actor_name && <p className={`${SUB} m-0`}>{e.actor_name}</p>}
                  </li>
                );
              })}
            </ol>
          )}
    </section>
  );
}

function Billing({ d }) {
  // Drawn only when the read has commercial terms (`userSections`); none are recorded on a user licence today, so
  // each recorded term is listed by its name rather than laid out for fields no store holds yet.
  const terms = Object.entries(d.billing || {}).filter(([k, v]) => k !== 'available' && v !== null && typeof v !== 'object');
  return (
    <section className={CARD} data-testid="user-licence-billing">
      <h2 className={H2}>Billing</h2>
      <dl className="mt-2 grid grid-cols-[minmax(0,150px)_minmax(0,1fr)] gap-x-3 gap-y-1.5">
        {terms.map(([k, v]) => <Fact key={k} k={statusWord(k)}>{String(v)}</Fact>)}
      </dl>
    </section>
  );
}

const SECTION = { overview: Overview, programs: Programs, agreement: Agreement, billing: Billing, history: History };

function useDetail(uid) {
  const [read, setRead] = useState({ uid, state: 'loading', data: null });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    setRead((old) => ({ uid, state: 'loading', data: old.uid === uid ? old.data : null }));
    licenceRegistryApi.detail(uid).then(
      (data) => { if (live) setRead({ uid, state: 'ready', data }); },
      (e) => {
        if (e?.status !== 404) reportError('licence-registry:detail', e);
        if (live) setRead({ uid, state: e?.status === 404 ? 'missing' : e?.status === 403 ? 'refused' : 'error', data: null });
      },
    );
    return () => { live = false; };
  }, [uid, tick]);
  return [read.uid === uid ? read : { state: 'loading', data: null }, useCallback(() => setTick((t) => t + 1), [])];
}

function useLifecycle(accountId, uid) {
  const [read, setRead] = useState({ uid, accountId, state: 'loading', data: null });
  const serial = useRef(0);
  const matches = (value) => value.uid === uid && value.accountId === accountId;
  const refresh = useCallback(async () => {
    const attempt = ++serial.current;
    setRead((old) => ({ uid, accountId, state: 'loading', data: old.uid === uid && old.accountId === accountId ? old.data : null }));
    try {
      const data = selectLifecycle(await userLicencesApi.forAccount(accountId), uid);
      if (attempt === serial.current) setRead({ uid, accountId, state: 'ready', data });
      return data;
    } catch (error) {
      if (attempt === serial.current) setRead({ uid, accountId, state: error?.status === 403 ? 'refused' : 'unavailable', data: null });
      throw error;
    }
  }, [accountId, uid]);
  useEffect(() => {
    if (accountId != null) refresh().catch(() => {});
    return () => { serial.current += 1; };
  }, [accountId, refresh]);
  return [accountId == null ? { state: 'unrecorded', data: null } : matches(read) ? read : { state: 'loading', data: null }, refresh];
}

export function UserLicenceView({ uid }) {
  const [read, retry] = useDetail(uid);
  const [params, setParams] = useSearchParams();
  const base = read.data;
  const accountId = base?.layout === 'user' && base.overview.account?.available ? base.overview.account.user_id : null;
  const [lifecycleRead, refresh] = useLifecycle(accountId, uid);
  const [sheet, setSheet] = useState(null);
  const [saved, setSaved] = useState(null);
  const savedLine = useRef(null);
  const landing = useRef(false);
  const lifecycle = lifecycleRead.data;
  const record = lifecycle?.licence;
  const d = base && record ? {
    ...base,
    overview: {
      ...base.overview, status: record.status, starts_on: record.starts_on, ends_on: record.ends_on,
      renewal: { on: record.renews_on || record.ends_on, basis: record.renews_on ? 'renews_on' : 'ends_on' },
    },
    history: { available: true, items: lifecycle.history },
  } : base;
  const o = d?.overview;
  const actions = availableActions(lifecycle);
  const primary = actions.includes('renew') ? (record.terms.length ? 'renew' : null) : actions.find((key) => key === 'activate' || key === 'resume');
  const actionLabel = (key) => key === 'renew' ? (record.terms.length ? 'Renew…' : 'Record a term…') : `${STATUS_ACTIONS[key].label}${key === 'terminate' ? ' (final)' : ''}…`;
  const open = (action) => {
    if (lifecycleRead.state === 'ready') setSheet({ action, initial: lifecycle });
  };
  const onSaved = (response, action) => {
    setSaved(action === 'renew'
      ? `Term ${response.term.term_no} recorded. Active · revision ${response.licence.revision}.`
      : `${statusWord(response.licence.status)}. Recorded in History · revision ${response.licence.revision}.`);
    setSheet(null);
    landing.current = true;
    retry();
    refresh().catch(() => {});
  };
  // A save can remove the button that opened its sheet (Record a term… in Terms; More, after End). Once the licence is
  // read again, focus that fell to the page goes to the saved line; focus that is anywhere else stays where it is.
  useEffect(() => {
    if (!landing.current || lifecycleRead.state === 'loading') return;
    landing.current = false;
    if (typeof document !== 'undefined' && document.activeElement === document.body) savedLine.current?.focus?.();
  }, [lifecycleRead.state]);
  // `aria-disabled`, not `disabled`: a saved sheet returns the focus here while the licence is read again, and a
  // disabled button would drop it to the page (#9825, L65). `open` does nothing until that read is ready.
  const header = (
    <AdminPageHeader
      crumb={{ label: 'Licences', to: '/admin/licences?family=all', current: o?.licence_ref || uid }}
      title={o ? `${o.holder?.name || 'Holder not recorded'} · ${o.licence_type_label} licence` : 'User licence'}
      pills={[{ label: 'HQ only', tone: 'hq' }, ...(record ? [{ label: `Access held · ${record.access_held ? 'Yes' : 'No'}`, tone: 'held' }] : [])]}
      line={o ? `${o.licence_ref} · user licence · ${heldBy(o)} · ${statusWord(o.status)}` : 'One user licence: its programs, agreement and history.'}
      actions={primary && <button type="button" className={`${primaryBtn} min-h-11 aria-disabled:opacity-60`} aria-disabled={lifecycleRead.state !== 'ready' || undefined} onClick={() => open(primary)}>{actionLabel(primary)}</button>}
      more={actions.length ? actions.map((key) => <HeaderMenuItem key={key} onSelect={() => open(key)} data-testid={`user-licence-action-${key}`}>{actionLabel(key)}</HeaderMenuItem>) : null}
      data-testid="user-licence-header"
    />
  );
  if (read.state === 'missing') return <div className="flex flex-col gap-4">{header}<p className={SUB} data-testid="user-licence-missing">There is no licence with that id.</p></div>;
  if (read.state === 'refused') return <div className="flex flex-col gap-4">{header}<p role="status" className={SUB}>Access to this licence was refused.</p></div>;
  if (read.state === 'error') return <div className="flex flex-col gap-4">{header}<Unreadable what="This licence" claim="This is not a claim that the licence does not exist." onRetry={retry} /></div>;
  if (!d) return <div className="flex flex-col gap-4">{header}<p className={SUB}>Reading…</p></div>;
  if (d.available === false) return <div className="flex flex-col gap-4">{header}<Gone sec={d} testId="user-licence-not-recorded" /></div>;
  if (d.layout === 'operator') return <Navigate to={`/admin/licences/${encodeURIComponent(uid)}`} replace />;
  const sections = userSections(d);
  const current = sectionFromParam(d, params.get('section'));
  const Section = SECTION[current];
  return (
    <div className="flex flex-col gap-4 pb-24 lg:pb-10" data-testid="user-licence-detail">
      {header}
      <nav aria-label="Licence sections" className="flex flex-wrap gap-1 border-b border-gray-200 dark:border-gray-800" data-testid="user-licence-sections">
        {sections.map((s) => (
          <button
            key={s.key} type="button" aria-current={s.key === current ? 'page' : undefined}
            onClick={() => setParams((prev) => { const n = new URLSearchParams(prev); if (s.key === 'overview') n.delete('section'); else n.set('section', s.key); return n; })}
            data-testid={`user-licence-section-${s.key}`}
            className={`-mb-px min-h-[36px] border-b-2 px-3 text-[13px] font-semibold ${s.key === current
              ? 'border-indigo-600 text-indigo-800 dark:border-indigo-400 dark:text-indigo-200'
              : 'border-transparent text-gray-600 hover:text-gray-900 dark:text-gray-400 dark:hover:text-gray-100'}`}
          >
            {s.label}
          </button>
        ))}
      </nav>
      {saved && <p role="status" ref={savedLine} tabIndex={-1} className="text-sm font-semibold text-emerald-800 dark:text-emerald-300">{saved}</p>}
      {record?.status === 'terminated' && <p className={SUB}>This licence has ended. Its terms and history remain available.</p>}
      {current === 'overview' ? <>
        <div className="grid items-start gap-4 lg:grid-cols-2">
          <Overview d={d} lifecycle={lifecycle} />
          <LatestChange d={d} lifecycle={lifecycle} />
        </div>
        <Terms state={lifecycleRead.state} lifecycle={lifecycle} canRecord={actions.includes('renew')} onRecord={() => open('renew')} onRetry={() => refresh().catch(() => {})} />
      </> : <Section d={d} />}
      {sheet && <LicenceLifecycleSheet {...sheet} licenceType={o.licence_type_label} onReadLatest={refresh} onSaved={onSaved} onClose={() => setSheet(null)} />}
    </div>
  );
}

export default function UserLicenceDetail() {
  const { uid } = useParams();
  return (
    <AdminBoardFrame workspace="Licences" note="Eadwyn reads this licence. It changes nothing." data-testid="admin-board-user-licence-detail">
      <UserLicenceView key={uid} uid={uid} />
    </AdminBoardFrame>
  );
}
