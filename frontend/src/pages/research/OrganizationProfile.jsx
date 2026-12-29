/**
 * `/research/funds/organizations/:uid` — one organization as the public record
 * states it (D7855, #7855, board RCF-01): its roles, its relationships, the
 * mandate facts of each linked fund record, the records it links and its
 * investments, each with its source and date.
 *
 * TWO READS, NEVER MIXED. The organization read answers the roles, the
 * relationships and which records are linked; each fund record's kind, size and
 * statements come from that record's own read and are drawn under it, so a
 * manager's statement is never shown as a vehicle's, or the other way round.
 * The statements are drawn by `FundProvenance.jsx`'s own parts: this page has
 * no renderer of a wording, a qualifier or a currency.
 *
 * Each fund record is read on its own: one failing says Unavailable with Try
 * again and leaves the rest. A record whose list was withdrawn (410) shows none
 * of its facts. A late answer for another organization is dropped
 * (`recordGate.js`). There are no people, affiliations or fit figures here:
 * this is a sourced public record, not Network › Organizations.
 */
import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { ArrowLeft, ChevronDown } from 'lucide-react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { Card } from '../../ui';
import { researchFundsApi } from '../../lib/api/researchFunds.js';
import { researchOrganizationsApi } from '../../lib/api/researchOrganizations.js';
import WorkspaceShell from '../../workspaces/WorkspaceShell';
import { FieldList, StateChip, StatementsSheet } from './FundProvenance.jsx';
import { day, kindOf, reportedSize } from './fundProfileRead.js';
import {
  ROLE_LABELS, backTarget, companyPath, failedOrganization, fundPath, investmentText, investmentsOf, linkedRecords, managedVehicles,
  mandateRows, moreText, newestStated, organizationPath, relationWord, relationshipsOf, sourceSite, webHref,
} from './organizationRead.js';
import { createRecordGate, recordKey, sameRecord } from './recordGate.js';
import { useResearchLinks } from './researchLinks.js';

const FAINT = 'text-[11.5px] text-axal-faint dark:text-gray-400';
const RING = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-600 dark:focus-visible:outline-violet-300';
const LINK = `font-semibold text-axal-violet underline max-lg:inline-flex max-lg:min-h-[44px] max-lg:items-center dark:text-violet-300 ${RING}`;
const BUTTON = `inline-flex items-center gap-1 rounded-lg border border-axal-hairline px-3 py-2 text-[12px] font-semibold text-axal-ink hover:bg-axal-ground max-lg:min-h-[44px] dark:border-gray-700 dark:text-gray-100 dark:hover:bg-gray-800 ${RING}`;
const KIND = 'inline-flex items-center rounded-md border border-axal-hairline bg-axal-ground px-1.5 py-px text-[10.5px] font-bold text-axal-ink dark:border-gray-700 dark:bg-gray-950 dark:text-gray-100';
const H2 = 'text-sm font-extrabold tracking-tight text-axal-ink dark:text-gray-100';
const SUB = 'font-normal text-axal-faint dark:text-gray-400';
/** Fund records read at once; the rest are asked for by name, so an organization with many vehicles is not a burst of reads. */
export const RECORD_PAGE = 12;

/** The source of one role or relationship: its link, its place in the source and the date it was stated. */
function SourceLine({ name = null, url, locator = null, statedOn }) {
  const href = webHref(url);
  const label = name || sourceSite(url) || 'Source not named';
  return (
    <span className={`block ${FAINT}`} data-testid="organization-source">
      {href ? <a href={href} target="_blank" rel="noreferrer" className={LINK}>{label}<span className="sr-only"> (opens in a new tab)</span></a> : label}
      {locator ? <> · place in the source: {locator}</> : null}
      {' · '}{day(statedOn) ? <>stated {day(statedOn)}</> : 'date not recorded'}
    </span>
  );
}

function Roles({ roles }) {
  return (
    <Card padding="lg" data-testid="organization-roles">
      <h2 className={H2}>Roles <span className={SUB}>what this organization is · from the organization record</span></h2>
      {roles.length ? (
        <ul className="m-0 mt-3 list-none space-y-3 p-0">
          {roles.map((r) => (
            <li key={`${r.role}-${r.source_name}-${r.stated_on}`} className="text-[12.5px]">
              <span className="font-bold text-axal-ink dark:text-gray-100">{ROLE_LABELS[r.role] || 'Role not recognised'}</span>
              {r.note ? <span className="block text-axal-muted dark:text-gray-400">{r.note}</span> : null}
              <SourceLine name={r.source_name} url={r.source_url} statedOn={r.stated_on} />
            </li>
          ))}
        </ul>
      ) : <p className="mt-3 text-[12.5px]"><StateChip /> <span className={FAINT}>No source states a role for this organization.</span></p>}
      <p className={`mt-3 ${FAINT}`}>A role is not a record kind. A record’s kind is on the record below.</p>
    </Card>
  );
}

function Relationships({ org }) {
  const rows = relationshipsOf(org);
  return (
    <Card padding="lg" data-testid="organization-relationships">
      <h2 className={H2}>Relationships <span className={SUB}>each with its source, its place in the source and its date</span></h2>
      {org.vehicles ? <p className="mt-3 text-[12.5px]"><StateChip>{org.vehicles}</StateChip> <span className={FAINT}>No source names a vehicle this organization manages.</span></p> : null}
      {rows.length ? (
        <ul className="m-0 mt-3 list-none space-y-3 p-0">
          {rows.map((r, i) => (
            <li key={`${r.relation}-${r.direction}-${r.organization.uid}-${i}`} className="text-[12.5px]">
              <span className="text-axal-muted dark:text-gray-400">{relationWord(r)}</span>{' '}
              <Link to={organizationPath(r.organization.uid)} className={LINK}>{r.organization.name}</Link>
              {r.relation === 'invested_in' && investmentText(r) ? <span> · {investmentText(r)}</span> : null}
              <SourceLine url={r.source_url} locator={r.source_locator} statedOn={r.stated_on} />
            </li>
          ))}
        </ul>
      ) : org.vehicles ? null : <p className="mt-3 text-[12.5px]"><StateChip /> <span className={FAINT}>No source states a relationship of this organization.</span></p>}
    </Card>
  );
}

function Investments({ org }) {
  const rows = investmentsOf(org);
  return (
    <Card padding="lg" data-testid="organization-investments">
      <h2 className={H2}>Investments</h2>
      {rows.length ? (
        <ul className="m-0 mt-3 list-none space-y-3 p-0">
          {rows.map((r, i) => (
            <li key={`${r.organization.uid}-${i}`} className="text-[12.5px]">
              <Link to={organizationPath(r.organization.uid)} className={LINK}>{r.organization.name}</Link>
              {investmentText(r) ? <span> · {investmentText(r)}</span> : null}
              <SourceLine url={r.source_url} locator={r.source_locator} statedOn={r.stated_on} />
            </li>
          ))}
        </ul>
      ) : <p className="mt-3 text-[12.5px]"><StateChip /> <span className={FAINT}>No source for investments is recorded yet.</span></p>}
      <p className={`mt-3 ${FAINT}`}>Funding rounds on a company profile are not read back into this page.</p>
    </Card>
  );
}

/** What one fund record's own read says while it is not an answer: loading, withdrawn, gone or failed. */
function RecordState({ read, name, onRetry }) {
  if (!read || read.state === 'loading') return <p className={FAINT} aria-busy="true">Reading {name}…</p>;
  if (read.state === 'withdrawn') return <p className="text-[12.5px]"><StateChip kind="rf" /> <span className={FAINT}>{read.reason || 'Its source list was withdrawn.'} None of its facts are shown.</span></p>;
  if (read.state === 'missing') return <p className="text-[12.5px]"><StateChip>Not in the directory</StateChip> <span className={FAINT}>The directory no longer holds this record.</span></p>;
  return (
    <div className="flex flex-wrap items-center gap-2 text-[12.5px]" role="alert">
      <StateChip kind="un" /><span className={FAINT}>This record could not be read. Roles and relationships are unaffected.</span>
      <button type="button" className={BUTTON} onClick={onRetry} aria-label={`Try again: read ${name}`}>Try again</button>
    </div>
  );
}

/** One fund record's mandate facts, all from its own read. Closing a field's statements returns focus to its button. */
function MandateRecord({ record, read, onRetry }) {
  const [open, setOpen] = useState(false);
  const moreId = useId();
  const item = read?.state === 'ok' ? read.data.item : null;
  const rows = item ? mandateRows(item) : null;
  const [field, setField] = useState(null);
  const refs = useRef({});
  const last = useRef(null);
  useEffect(() => {
    if (field || !last.current) return;
    refs.current[last.current]?.focus?.();
    last.current = null;
  }, [field]);
  const openRow = field ? rows?.shown.find((r) => r.key === field && r.statements.length) : null;
  const withdrawn = read?.state === 'withdrawn';
  return (
    <article className="rounded-xl border border-axal-hairline p-3 dark:border-gray-800" data-testid={`organization-mandate-${record.uid}`}>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h3 className="m-0 text-[13px] font-extrabold text-axal-ink dark:text-gray-100">{withdrawn ? 'A withdrawn record' : item?.name || record.name}</h3>
        {item ? <span className={KIND}>{kindOf(item).eyebrow}</span> : null}
        {withdrawn ? null : <Link to={fundPath(record.uid)} className={`${LINK} ml-auto text-[12px]`}>Open its profile<span className="sr-only">: {record.name}</span></Link>}
      </div>
      {item ? (
        <>
          <FieldList rows={rows.shown} onOpen={(key) => { last.current = key; setField(key); }} buttonRefs={refs} testId="organization-mandate-fields" />
          {rows.more.length ? (
            <>
              <button type="button" className={`${BUTTON} mt-3 w-full justify-between text-left`} aria-expanded={open} aria-controls={moreId} onClick={() => setOpen(!open)}>
                {moreText(rows.more)}<ChevronDown size={14} aria-hidden="true" className={`shrink-0 ${open ? 'rotate-180' : ''}`} />
              </button>
              <div id={moreId} hidden={!open} className="mt-3">{open ? <FieldList rows={rows.more} testId="organization-mandate-more" /> : null}</div>
            </>
          ) : null}
        </>
      ) : <RecordState read={read} name={record.name} onRetry={onRetry} />}
      {openRow ? <StatementsSheet row={openRow} name={item.name} onClose={() => setField(null)} /> : null}
    </article>
  );
}

function LinkedRecord({ record, read, links }) {
  if (record.type === 'company') {
    return (
      <li className="flex flex-wrap items-center gap-2 py-2 text-[12.5px]">
        <span className="min-w-0 flex-1"><span className="font-bold text-axal-ink dark:text-gray-100">{record.name}</span> <span className={KIND}>Directory company</span></span>
        {links.companies
          ? <Link to={companyPath(record.uid)} className={LINK}>Open<span className="sr-only"> {record.name}</span></Link>
          : <span className={FAINT}>Companies not in your access</span>}
      </li>
    );
  }
  const item = read?.state === 'ok' ? read.data.item : null;
  const size = item ? reportedSize(item) : null;
  const withdrawn = read?.state === 'withdrawn';
  return (
    <li className="flex flex-wrap items-center gap-2 py-2 text-[12.5px]">
      <span className="min-w-0 flex-1">
        <span className="font-bold text-axal-ink dark:text-gray-100">{withdrawn ? 'A withdrawn record' : item?.name || record.name}</span>{' '}
        {item ? <span className={KIND}>{kindOf(item).eyebrow}</span> : null}
        <span className={`block ${FAINT}`}>
          {record.own ? 'Its own catalogue record' : 'A vehicle a source says it manages'}
          {item?.fund_year != null ? ` · vintage ${item.fund_year}` : ''}{size?.text ? ` · reported size ${size.text} ${size.currency}` : ''}
          {withdrawn ? ' · its source list was withdrawn' : read?.state === 'unavailable' ? ' · kind and size Unavailable' : ''}
        </span>
      </span>
      {withdrawn ? null : <Link to={fundPath(record.uid)} className={LINK}>Open<span className="sr-only"> {record.name}</span></Link>}
    </li>
  );
}

/** Open a vehicle (RCF-09): a menu button; arrow keys move, Escape closes and returns focus. */
function VehicleMenu({ vehicles }) {
  const [open, setOpen] = useState(false);
  const button = useRef(null);
  const menu = useRef(null);
  const id = useId();
  const items = () => [...(menu.current?.querySelectorAll?.('[role="menuitem"]') || [])];
  useEffect(() => {
    if (!open) return undefined;
    items()[0]?.focus();
    const away = (e) => { if (!menu.current?.contains(e.target) && !button.current?.contains(e.target)) setOpen(false); };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);
  const onKeyDown = (e) => {
    const all = items();
    const at = all.indexOf(document.activeElement);
    const to = { ArrowDown: (at + 1) % all.length, ArrowUp: (at - 1 + all.length) % all.length, Home: 0, End: all.length - 1 }[e.key];
    if (to !== undefined) { e.preventDefault(); all[to]?.focus(); }
    if (e.key === 'Escape') { e.preventDefault(); setOpen(false); button.current?.focus(); }
    if (e.key === 'Tab') setOpen(false);
  };
  return (
    <div className="relative">
      <button type="button" ref={button} className={BUTTON} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(!open)}>
        Open a vehicle <ChevronDown size={14} aria-hidden="true" />
      </button>
      {open ? (
        <div id={id} role="menu" ref={menu} aria-label="Vehicles this organization manages" onKeyDown={onKeyDown}
          className="absolute left-0 z-20 mt-1 max-h-72 w-64 max-w-[80vw] overflow-auto rounded-lg border border-axal-hairline bg-white p-1 shadow-lg sm:left-auto sm:right-0 dark:border-gray-700 dark:bg-gray-900">
          {vehicles.map((v) => (
            <Link key={v.uid} role="menuitem" tabIndex={-1} to={fundPath(v.uid)} className={`flex min-h-[44px] items-center rounded-md px-3 text-[12.5px] font-semibold text-axal-ink hover:bg-axal-ground lg:min-h-[36px] dark:text-gray-100 dark:hover:bg-gray-800 ${RING}`}>{v.name}</Link>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function Notice({ chip, title, children, testId, role }) {
  return (
    <Card variant="dashed" padding="lg" data-testid={testId} role={role}>
      {chip}
      <h1 className="mt-2 text-sm font-extrabold text-axal-ink dark:text-gray-100">{title}</h1>
      <div className="mt-2 text-[12.5px] text-axal-muted dark:text-gray-400">{children}</div>
    </Card>
  );
}

/**
 * The page body from props alone. `organization` is { state, data, reason };
 * `funds` maps a fund record's uid to its own read, { state, data, reason }.
 */
export function OrganizationView({ organization, funds = {}, back = null, links = { companies: false, funds: true }, onRetry = () => {}, onRetryFund = () => {}, limit = RECORD_PAGE, onMore = () => {} }) {
  const backLink = (
    <Link to={back?.path || '/research/funds'} state={back?.state ?? undefined} data-testid="organization-back" className={`${LINK} inline-flex items-center gap-1 text-[12px]`}>
      <ArrowLeft size={13} aria-hidden="true" /> {back ? `Back to ${back.label}` : 'Funds'}
    </Link>
  );
  const { state, data: org, reason } = organization;
  if (state !== 'ok') {
    return (
      <div className="space-y-3">{backLink}
        {state === 'loading' ? (
          <Card variant="dashed" padding="lg" aria-busy="true" data-testid="organization-loading">
            <p className="text-[12.5px] text-axal-muted dark:text-gray-400" role="status">Loading this organization…</p>
            <div className="mt-3 space-y-2" aria-hidden="true">{['w-1/3', 'w-2/3', 'w-1/2'].map((w) => <div key={w} className={`h-3 rounded bg-axal-ground dark:bg-gray-800 ${w}`} />)}</div>
          </Card>
        ) : state === 'missing' ? (
          <Notice testId="organization-missing" chip={<StateChip>Not found</StateChip>} title="Organization not found">No organization you can open has this id. A link may name a record that was merged.</Notice>
        ) : state === 'refused' ? (
          <Notice testId="organization-refused" chip={<StateChip kind="rf">Refused</StateChip>} title="This page is part of Funds.">A held Founder licence, an active Spin-Out Lab or an admin opens it. Ask your workspace admin.</Notice>
        ) : state === 'withdrawn' ? (
          <Notice testId="organization-withdrawn" role="alert" chip={<StateChip kind="rf" />} title="This organization’s source was withdrawn">{reason || 'Its source was taken down.'} None of its facts are shown.</Notice>
        ) : (
          <Notice testId="organization-unavailable" role="alert" chip={<StateChip kind="un" />} title="The organization could not be read.">
            This is not zero, and not a statement that nothing is recorded.
            <div className="mt-3"><button type="button" className={BUTTON} onClick={onRetry}>Try again</button></div>
          </Notice>
        )}
      </div>
    );
  }
  const vehicles = managedVehicles(org);
  const records = linkedRecords(org);
  const fundRecords = records.filter((r) => r.type === 'fund');
  const shownFunds = fundRecords.slice(0, limit);
  const shown = new Set(shownFunds.map((r) => r.uid));
  const newest = newestStated(org);
  const counted = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  return (
    <div data-testid="organization-profile" className="space-y-4">
      {backLink}
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-start">
        <div>
          <div className="text-[10px] font-extrabold uppercase tracking-[.1em] text-axal-faint dark:text-gray-400">Organization · public record</div>
          <h1 className="mt-1 text-2xl font-extrabold tracking-tight text-axal-ink dark:text-gray-100">{org.name}</h1>
          <p className="mt-1 text-[12.5px] text-axal-muted dark:text-gray-400">
            {counted(org.roles.length, 'role', 'roles')} and {counted(org.relationships.length, 'relationship', 'relationships')} · newest source date {newest || 'not recorded'}
          </p>
        </div>
        {vehicles.length ? <VehicleMenu vehicles={vehicles} /> : null}
      </div>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="min-w-0 space-y-4">
          <Roles roles={org.roles} />
          <Relationships org={org} />
          <Card padding="lg" data-testid="organization-mandate">
            <h2 className={H2}>Mandate facts <span className={SUB}>served statements only · each under the record it is stated for</span></h2>
            {shownFunds.length ? (
              <div className="mt-3 space-y-3">
                {shownFunds.map((r) => <MandateRecord key={r.uid} record={r} read={funds[r.uid]} onRetry={() => onRetryFund(r.uid)} />)}
              </div>
            ) : <p className="mt-3 text-[12.5px]"><StateChip /> <span className={FAINT}>No fund record is linked to this organization, so no source’s mandate statement can be shown.</span></p>}
            {fundRecords.length > shownFunds.length ? <button type="button" className={`${BUTTON} mt-3`} onClick={onMore}>Read {Math.min(RECORD_PAGE, fundRecords.length - shownFunds.length)} more of {fundRecords.length} records</button> : null}
            <p className={`mt-3 ${FAINT}`}>A statement of the manager is never shown as a statement of a vehicle, and the other way round. Nothing is ranked, converted or summed.</p>
          </Card>
        </div>
        <div className="min-w-0 space-y-4">
          <Card padding="lg" data-testid="organization-records">
            <h2 className={H2}>Linked records <span className={SUB}>{records.length} · each opens its own profile</span></h2>
            <ul className="m-0 mt-2 list-none divide-y divide-axal-hairline p-0 dark:divide-gray-800">
              {records.map((r) => <LinkedRecord key={`${r.type}-${r.uid}`} record={r} read={shown.has(r.uid) ? funds[r.uid] : null} links={links} />)}
            </ul>
            <p className={`mt-3 ${FAINT}`}>Sizes stay in their own currency and are never added up. A record kind says what a catalogue row is; a role says what the organization is.</p>
          </Card>
          <Investments org={org} />
        </div>
      </div>
    </div>
  );
}

export default function OrganizationProfile({ role = 'founder' }) {
  const { uid } = useParams();
  const location = useLocation();
  const links = useResearchLinks(role);
  const routeKey = recordKey(uid);
  const [loaded, setLoaded] = useState({ key: null, organization: { state: 'loading' }, funds: {}, limit: RECORD_PAGE });
  const gate = useRef(null);
  if (!gate.current) gate.current = createRecordGate();
  const fresh = useRef(() => false);
  useEffect(() => () => gate.current.invalidate(), []);

  // One fund record's own read, kept only while its organization is still the one on screen.
  const readFund = useCallback(async (fundUid) => {
    const mine = fresh.current;
    const put = (read) => { if (mine()) setLoaded((s) => ({ ...s, funds: { ...s.funds, [fundUid]: read } })); };
    put({ state: 'loading' });
    try {
      put({ state: 'ok', data: await researchFundsApi.get(fundUid) });
    } catch (e) {
      put(e?.status === 410 ? { state: 'withdrawn', reason: e?.data?.reason || null } : { state: e?.status === 404 ? 'missing' : 'unavailable' });
    }
  }, []);

  const load = useCallback(async () => {
    const key = recordKey(uid);
    const mine = gate.current.begin();
    fresh.current = mine;
    setLoaded({ key, organization: { state: 'loading' }, funds: {}, limit: RECORD_PAGE });
    let organization;
    try {
      organization = { state: 'ok', data: await researchOrganizationsApi.read(uid) };
    } catch (e) {
      organization = failedOrganization(e);
    }
    if (!mine()) return;
    setLoaded({ key, organization, funds: {}, limit: RECORD_PAGE });
    if (organization.state === 'ok') linkedRecords(organization.data).filter((r) => r.type === 'fund').slice(0, RECORD_PAGE).forEach((r) => readFund(r.uid));
  }, [uid, readFund]);
  useEffect(() => { load(); }, [load]);

  const more = () => {
    const next = linkedRecords(loaded.organization.data).filter((r) => r.type === 'fund').slice(loaded.limit, loaded.limit + RECORD_PAGE);
    setLoaded((s) => ({ ...s, limit: s.limit + RECORD_PAGE }));
    next.forEach((r) => readFund(r.uid));
  };

  // A route that moved on shows nothing of the organization loaded before it.
  const current = sameRecord(loaded.key, routeKey);
  const organization = current ? loaded.organization : { state: 'loading' };
  return (
    <WorkspaceShell role={role} title={organization.data?.name || 'Organization'} titleAs="p" activeSlug="funds">
      <OrganizationView key={routeKey} organization={organization} funds={current ? loaded.funds : {}} back={backTarget(location.state)} links={links}
        onRetry={load} onRetryFund={readFund} limit={loaded.limit} onMore={more} />
    </WorkspaceShell>
  );
}
