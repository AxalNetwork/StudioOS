/**
 * D7857 (#7857, boards RCN-03, RCN-07, RCN-08 and RCN-09) — `/research/prospects/:uid`, one partnership
 * prospect, private to the member who tracks it.
 *
 * FOUR READS, EACH ON ITS OWN. The prospect decides the page. While the directory still serves the company,
 * its record (source, licence, date) and its criteria's evidence are read beside it, and a venture label is
 * read when there is one. A failed one says so in its own card, with Try again, and hides nothing else.
 *
 * NOTHING CROSSES PROSPECTS. The body is keyed by uid, so another prospect's late answer, open sheet or
 * typed text has nowhere to land. Nothing is written to the browser's storage.
 */
import React, { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import WorkspaceShell from '../../../workspaces/WorkspaceShell';
import { WorkerRail } from '../../../ui';
import { DataState, Unrecorded } from '../../../ui/Honesty';
import { BELOW_MD_QUERY, usePhoneWidth } from '../../../ui/phone/usePhoneWidth.js';
import { api } from '../../../lib/api.js';
import { researchCompaniesApi } from '../../../lib/api/researchCompanies.js';
import { researchCompanyFactsApi } from '../../../lib/api/researchCompanyFacts.js';
import { researchPartnershipProspectsApi } from '../../../lib/api/researchPartnershipProspects.js';
import { ventureOptions } from '../../account/vercelProjectsModel.js';
import { KindBadge } from '../CompanyEvidence.jsx';
import { CompanyPublisherProvider, SourceDetails } from '../CompanySource.jsx';
import { shortDate } from '../researchHome.js';
import ProspectLinks from './ProspectLinks.jsx';
import {
  LIST_PATH, companyName, criteria, evidenceByField, hostWords, isServed, objectiveWords, overlapWords, prospectTitle, renamedWords, safeHref, saveFailure, staleCopy,
} from './prospectsRead.js';
import { BTN, CARD, Due, EYEBROW, H2, LINK, MUTED, OnlyYou, SMALL, SaveAlert, Standing, StateBadge, StatusBadge, useRead } from './prospectUi.jsx';

const EditSheet = lazy(() => import('./ProspectSheets.jsx').then((m) => ({ default: m.EditSheet })));
const StateSheet = lazy(() => import('./ProspectSheets.jsx').then((m) => ({ default: m.StateSheet })));
const CloseSheet = lazy(() => import('./ProspectSheets.jsx').then((m) => ({ default: m.CloseSheet })));

const PROSE = 'm-0 whitespace-pre-wrap break-words text-[13.5px] leading-normal text-axal-ink dark:text-gray-100';
const QUOTE = 'm-0 flex flex-col gap-1 border-l-[3px] border-violet-600 bg-axal-ground px-3 py-2 dark:border-violet-400 dark:bg-gray-800';

/** A card; below 768px `fold` makes it an accordion with its summary beside the heading. */
function Section({ title, summary = null, fold = false, id, testId, children }) {
  const [open, setOpen] = useState(false);
  if (!fold) return <section id={id} className={`${CARD} scroll-mt-20`} aria-label={title} data-testid={testId}><h2 className={H2}>{title}</h2>{children}</section>;
  return (
    <section id={id} className={`${CARD} scroll-mt-20`} aria-label={title} data-testid={testId}>
      <h2 className="m-0">
        <button type="button" aria-expanded={open} aria-controls={`${id}-body`} onClick={() => setOpen((o) => !o)} className="flex min-h-[44px] w-full items-center justify-between gap-2 text-left text-axal-ink dark:text-white" data-testid={`${testId}-toggle`}>
          <span className="flex min-w-0 flex-wrap items-center gap-2 text-[15px] font-extrabold">{title} {summary}</span>
          <span aria-hidden="true">{open ? '▴' : '▾'}</span>
        </button>
      </h2>
      <div id={`${id}-body`} hidden={!open} className={open ? 'flex flex-col gap-3' : undefined}>{children}</div>
    </section>
  );
}

function CompanyCard({ prospect, record, onRetry }) {
  const { company } = prospect;
  const item = record.status === 'ok' ? record.value?.item : null;
  const served = isServed(company);
  const site = item?.website ? safeHref(/^https?:/i.test(item.website) ? item.website : `https://${item.website}`) : null;
  const renamed = renamedWords(company);
  return (
    <section className={CARD} aria-label="Company record" data-testid="prospect-company">
      <span className={EYEBROW}>Company · directory record</span>
      <div className="flex flex-wrap items-center gap-2">
        <KindBadge kind="directory" />
        {served ? <Link className={`${LINK} text-[15px]`} to={`/research/companies/company/${encodeURIComponent(company.uid)}`}>{companyName(prospect)}</Link> : <b className="text-[15px] text-axal-ink dark:text-white">{companyName(prospect)}</b>}
        {site ? <a className={`${LINK} text-[12.5px]`} href={site} target="_blank" rel="noreferrer">{hostWords(site)} <span aria-hidden="true">↗</span></a> : null}
      </div>
      <Standing company={company} />
      {served && record.status === 'loading' ? <p role="status" className={`m-0 ${MUTED}`}>Loading the record…</p> : null}
      {served && !['loading', 'ok'].includes(record.status) ? <DataState state="unavailable" claim="The company’s source, licence and date did not load." onRetry={onRetry} retryLabel="Try again" /> : null}
      {item ? <SourceDetails record={item} testId="prospect-company-source" /> : null}
      <p className={`m-0 ${SMALL}`} data-testid="prospect-company-saved">
        Saved as {company.saved_name} on {shortDate(prospect.created_at)}{renamed ? ' · renamed since' : ''}{item?.sector_label ? ` · ${item.sector_label}` : ''}{item?.country ? ` · ${item.country}` : ''}
      </p>
    </section>
  );
}

function StateBasis({ prospect }) {
  const basis = prospect.partnership_state_basis || {};
  if (prospect.partnership_state === 'publicly_reported') {
    const href = safeHref(basis.url);
    return (
      <blockquote className={QUOTE} data-testid="prospect-state-basis">
        <p className={PROSE}>“{basis.passage}”</p>
        <span className={SMALL}>{href ? <a className={LINK} href={href} target="_blank" rel="noreferrer nofollow">{hostWords(href)} <span aria-hidden="true">↗</span></a> : <Unrecorded size="sm" />} · Added by you, not checked</span>
      </blockquote>
    );
  }
  if (prospect.partnership_state === 'privately_confirmed') {
    return <blockquote className={QUOTE} data-testid="prospect-state-basis"><p className={PROSE}>{basis.note}</p><span className={SMALL}>Your statement</span></blockquote>;
  }
  return <p className={`m-0 ${SMALL}`} data-testid="prospect-state-basis">Every prospect starts here. Nothing is claimed.</p>;
}
const NEEDS = [
  ['publicly_reported', 'Publicly reported', 'A link and the passage that says so', '“Added by you, not checked”'],
  ['privately_confirmed', 'Privately confirmed', 'Your own dated note', '“Your statement”'],
];
function StateNeeds() {
  return (
    <table className="w-full border-collapse text-left text-[12.5px] text-axal-ink dark:text-gray-100">
      <caption className="sr-only">What each partnership state requires</caption>
      <thead className="bg-axal-ground dark:bg-gray-800"><tr>{['To set', 'It requires', 'Shown as'].map((h, i) => <th key={h} scope="col" className={`px-2 py-1.5 ${i === 2 ? 'hidden sm:table-cell ' : ''}${EYEBROW}`}>{h}</th>)}</tr></thead>
      <tbody>{NEEDS.map(([key, label, needs, shown]) => (
        <tr key={key} className="border-t border-axal-hairline align-top dark:border-gray-800"><th scope="row" className="px-2 py-2 font-normal"><StateBadge value={key} label={label} /></th><td className="px-2 py-2">{needs}<span className={`mt-1 block sm:hidden ${SMALL}`}>Shown as {shown}</span></td><td className="hidden px-2 py-2 sm:table-cell">{shown}</td></tr>
      ))}</tbody>
    </table>
  );
}

function Evidence({ fact }) {
  const href = safeHref(fact.source?.url);
  const who = fact.source?.publisher || (href ? hostWords(href) : 'Source not recorded');
  return (
    <span className={`block break-words ${SMALL}`}>
      <span className="block text-axal-ink dark:text-gray-100">{fact.value}</span>
      {href ? <a className={LINK} href={href} target="_blank" rel="noreferrer">{who} <span aria-hidden="true">↗</span></a> : who} · Published {fact.published_at ? shortDate(fact.published_at) : <Unrecorded size="sm" />} · Retrieved {fact.retrieved_at ? shortDate(fact.retrieved_at) : <Unrecorded size="sm" />}
    </span>
  );
}
const ITEM = 'flex gap-2 rounded-lg border border-axal-hairline p-2.5 text-[12.5px] text-axal-ink dark:border-gray-700 dark:text-gray-100';
function Criteria({ discovery, evidence, onRetry }) {
  const map = evidence.status === 'ok' ? evidence.value : null;
  const c = criteria(discovery, map);
  if (!c) return <DataState state={discovery?.state === 'unreadable' ? 'unavailable' : 'not_recorded'} reason={discovery?.state === 'unreadable' ? 'The criteria could not be read. That is not a claim that nothing is recorded.' : `${discovery?.status_label || 'Not available'}.`} data-testid="prospect-criteria-none" />;
  return (
    <>
      <p className={`m-0 ${MUTED}`}>What the directory’s record says of this company as a partner, each with its source and date, and what nobody has recorded. No score.</p>
      {c.supported.length && !map ? (evidence.status === 'loading' ? <p role="status" className={`m-0 ${MUTED}`}>Loading the sources…</p>
        : <DataState state="unavailable" claim="The source and date of each supported criterion did not load." onRetry={onRetry} retryLabel="Try again" />) : null}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-2">
          <h3 className="m-0 text-[13px] font-extrabold text-axal-ink dark:text-white">Supported</h3>
          {c.supported.length ? null : <p className={`m-0 ${SMALL}`}>Nothing here is recorded with a source yet.</p>}
          <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="prospect-supported">
            {c.supported.map((x) => (
              <li key={x.field} className={ITEM} data-testid={`prospect-criterion-${x.field}`}><span aria-hidden="true">✓</span><span className="flex min-w-0 flex-col gap-1.5"><b>{x.label}</b>{(x.evidence || []).map((f, i) => <Evidence key={f.key || i} fact={f} />)}</span></li>
            ))}
          </ul>
        </div>
        <div className="flex min-w-0 flex-col gap-2">
          <h3 className="m-0 text-[13px] font-extrabold text-axal-ink dark:text-white">Unknown</h3>
          {c.unknown.length ? null : <p className={`m-0 ${SMALL}`}>Every criterion has a source.</p>}
          <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="prospect-unknown">
            {c.unknown.map((x) => (
              <li key={x.field} className={ITEM} data-testid={`prospect-criterion-${x.field}`}><span aria-hidden="true">–</span><span className="flex min-w-0 flex-col gap-0.5"><b>{x.label}</b><span className={SMALL}><i>Not recorded</i> · Needs research</span></span></li>
            ))}
          </ul>
        </div>
      </div>
    </>
  );
}

function Overlap({ overlap, name }) {
  const o = overlapWords(overlap, name);
  return (
    <section className={CARD} aria-label="Possible competitive overlap" data-testid="prospect-overlap" data-overlap={o.kind}>
      <h2 className={H2}>Possible competitive overlap</h2>
      {o.kind === 'possible' ? (
        <ul className="m-0 flex list-none flex-col gap-2 p-0 text-[13px] leading-normal text-axal-ink dark:text-gray-100">
          {o.matches.map((m) => (
            <li key={m.analysis_id}><b>Possible overlap:</b> {m.role_words} <Link className={LINK} to={`/research/companies/${encodeURIComponent(m.analysis_id)}`}>{m.analysis_title || 'Untitled analysis'}</Link> · {m.matched_by_label}</li>
          ))}
        </ul>
      ) : <p className="m-0 text-[13px] leading-normal text-axal-ink dark:text-gray-100"><b>{o.kind === 'unknown' ? 'Overlap unknown.' : 'Overlap not assessed.'}</b> {o.reason}</p>}
      <p className={`m-0 ${SMALL}`}>A match is a clue, not a finding that you compete.</p>
    </section>
  );
}

function Private({ label, value, withheld }) {
  return (
    <div className="flex flex-col gap-1">
      <span className={EYEBROW}>{label}</span>
      {withheld ? <DataState state="refused" claim="Written by someone else and visible only to them." /> : value ? <p className={PROSE}>{value}</p> : <Unrecorded size="sm" />}
    </div>
  );
}

function Loaded({ data }) {
  const [prospect, setProspect] = useState(data.prospect);
  const [sheet, setSheet] = useState(null);
  const [said, setSaid] = useState('');
  const [reopening, setReopening] = useState(false);
  const [failure, setFailure] = useState(null);
  const refs = { edit: useRef(null), status: useRef(null), state: useRef(null), next: useRef(null), notes: useRef(null) };
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const phone = usePhoneWidth(BELOW_MD_QUERY);
  const { company } = prospect;
  const served = isServed(company);
  const [record, retryRecord] = useRead(() => researchCompaniesApi.get(company.uid), company.uid, served);
  const [evidence, retryEvidence] = useRead(() => researchCompanyFactsApi.completeness(company.uid).then(evidenceByField), company.uid, served);
  const [venture, retryVenture] = useRead(() => api.listProjects().then(ventureOptions), prospect.venture_id, prospect.venture_id != null);
  const ventureName = useMemo(() => (venture.status === 'ok' ? venture.value.find((v) => v.id === prospect.venture_id)?.name || null : null), [venture, prospect.venture_id]);
  const closed = prospect.status === 'closed';

  const saved = (next, words) => { setProspect(next); setSheet(null); setSaid(words); setFailure(null); };
  const reopen = async () => {
    if (reopening) return;
    setReopening(true);
    setFailure(null);
    try {
      const answer = await researchPartnershipProspectsApi.update(prospect.uid, { version: prospect.version, status: 'open' });
      if (live.current) saved(answer.prospect, 'Prospect reopened.');
    } catch (err) {
      if (!live.current) return;
      const newer = staleCopy(err);
      if (newer) setProspect(newer);
      setFailure(newer ? { kind: 'refused', message: 'This prospect changed in another tab, so it was not reopened. The newer copy is shown now.' }
        : { ...saveFailure(err), message: saveFailure(err).message.replace(' What you typed is kept.', '') });
    } finally {
      if (live.current) setReopening(false);
    }
  };
  const ventureWords = prospect.venture_id == null ? 'None' : ventureName || (venture.status === 'loading' ? 'Loading…' : 'Name not shown');
  const sheetProps = { prospect, onClose: () => setSheet(null), onSaved: saved, onNewer: setProspect };

  return (
    <div className="flex flex-col gap-4 max-md:pb-28" data-testid="partnership-prospect" data-prospect={prospect.uid}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-axal-ink dark:text-gray-100">
          <StateBadge value={prospect.partnership_state} label={prospect.partnership_state_label} />
          <StatusBadge prospect={prospect} />
          <span>For venture: <b>{ventureWords}</b></span><span aria-hidden="true">·</span><span>Owner: <b>You</b></span>
          <span className={SMALL}>tracked {shortDate(prospect.created_at)}</span>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" ref={refs.edit} className={BTN} aria-haspopup="dialog" onClick={() => setSheet('prospect')} data-testid="prospect-edit-open">Edit</button>
          {/* One button, so focus is on Reopen once Close has worked. */}
          <button type="button" ref={refs.status} className={BTN} aria-haspopup={closed ? undefined : 'dialog'} aria-busy={reopening || undefined} onClick={closed ? reopen : () => setSheet('close')} data-testid="prospect-status-action">{closed ? (reopening ? 'Reopening…' : 'Reopen') : 'Close prospect'}</button>
        </div>
      </div>
      <p role="status" className={`m-0 ${said ? `${MUTED} font-bold` : 'sr-only'}`} data-testid="prospect-said">{said}</p>
      <SaveAlert failure={failure} />
      <nav aria-label="Sections" className="flex gap-1 border-b border-axal-hairline dark:border-gray-800">
        {[['#prospect-overview', 'Overview'], ['#prospect-notes', 'Notes']].map(([href, label]) => <a key={href} href={href} className="inline-flex min-h-[44px] items-center px-3 text-[12.5px] font-bold text-axal-muted hover:text-axal-ink dark:text-gray-400 dark:hover:text-gray-100">{label}</a>)}
      </nav>
      <div id="prospect-overview" className="grid scroll-mt-20 grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-4">
          <CompanyCard prospect={prospect} record={record} onRetry={retryRecord} />
          <Section id="prospect-state" title="Partnership state" testId="prospect-state-card" fold={phone} summary={<StateBadge value={prospect.partnership_state} label={prospect.partnership_state_label} />}>
            <p className={`m-0 ${MUTED}`}>How far a partnership with {companyName(prospect)} has got. It is not your relationship with anyone there.</p>
            <span><StateBadge value={prospect.partnership_state} label={prospect.partnership_state_label} /></span>
            <StateBasis prospect={prospect} />
            <button type="button" ref={refs.state} className={`${BTN} self-start`} aria-haspopup="dialog" onClick={() => setSheet('state')} data-testid="prospect-state-open">Change partnership state</button>
            <StateNeeds />
          </Section>
          <Section id="prospect-criteria" title="What the record supports" testId="prospect-criteria" fold={phone} summary={<span className={SMALL}>supported and unknown, in words</span>}>
            <Criteria discovery={data.partner_discovery} evidence={evidence} onRetry={retryEvidence} />
          </Section>
          <Overlap overlap={data.overlap} name={companyName(prospect)} />
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          <section className={`${CARD} border-violet-300 dark:border-violet-700`} aria-label="Next action" data-testid="prospect-next-card">
            <div className="flex items-start justify-between gap-2"><h2 className={H2}>Next action</h2>
              {phone ? null : <button type="button" ref={refs.next} className={BTN} aria-label="Edit next action" aria-haspopup="dialog" onClick={() => setSheet('next')} data-testid="prospect-next-open">Edit</button>}</div>
            {prospect.next_action ? <p className={`${PROSE} font-bold`}>{prospect.next_action}</p> : <Unrecorded size="sm" />}
            <Due prospect={prospect} />
            <dl className="m-0 grid grid-cols-[100px_minmax(0,1fr)] gap-x-3 gap-y-2 text-[12.5px] text-axal-ink dark:text-gray-100">
              <dt className={MUTED}>Owner</dt><dd className="m-0">You</dd>
              <dt className={MUTED}>Objective</dt><dd className="m-0 break-words">{objectiveWords(prospect)}</dd>
              <dt className={MUTED}>For venture</dt><dd className="m-0">{ventureWords}{prospect.venture_id != null ? <span className={SMALL}> · a label, shares nothing</span> : null}
                {prospect.venture_id != null && !['ok', 'loading'].includes(venture.status) ? <DataState state="unavailable" claim="Your ventures did not load." onRetry={retryVenture} retryLabel="Try again" /> : null}</dd>
              <dt className={MUTED}>Status</dt><dd className="m-0"><StatusBadge prospect={prospect} /></dd>
            </dl>
          </section>
          <section id="prospect-notes" className={`${CARD} scroll-mt-20`} aria-label="Rationale and notes" data-testid="prospect-notes-card">
            <div className="flex flex-wrap items-center justify-between gap-2"><h2 className={H2}>Rationale and notes</h2><OnlyYou /></div>
            <Private label="Rationale" value={prospect.rationale} withheld={prospect.rationale_withheld} />
            <Private label="Notes" value={prospect.notes} withheld={prospect.notes_withheld} />
            <button type="button" ref={refs.notes} className={`${BTN} self-start`} aria-haspopup="dialog" onClick={() => setSheet('notes')} data-testid="prospect-notes-open">Edit rationale and notes</button>
          </section>
          <ProspectLinks prospect={prospect} onSaved={(next, words) => { setProspect(next); setSaid(words); }} onNewer={setProspect} />
          {/* #7858 mounts the People and hand-off section here. Nothing is drawn for it until then. */}
          <p className={`m-0 ${SMALL}`}>Nothing on this page says a partnership or an introduction exists unless you recorded it. Close and Reopen are explicit; closing keeps everything.</p>
        </div>
      </div>
      {phone ? (
        <div className="fixed inset-x-0 bottom-0 z-20 flex items-center justify-between gap-3 border-t border-axal-hairline bg-white px-4 py-3 dark:border-gray-700 dark:bg-gray-900" data-testid="prospect-next-bar">
          <span className="flex min-w-0 flex-col gap-0.5 text-[13px] text-axal-ink dark:text-gray-100"><b className="line-clamp-2 break-words">Next: {prospect.next_action || 'Not recorded'}</b><Due prospect={prospect} /></span>
          <button type="button" ref={refs.next} className={BTN} aria-label="Edit next action" aria-haspopup="dialog" onClick={() => setSheet('next')} data-testid="prospect-next-open">Edit</button>
        </div>
      ) : null}
      <Suspense fallback={null}>
        {['prospect', 'next', 'notes'].includes(sheet) ? <EditSheet part={sheet} returnFocusTo={{ prospect: refs.edit, next: refs.next, notes: refs.notes }[sheet]} {...sheetProps} /> : null}
        {sheet === 'state' ? <StateSheet returnFocusTo={refs.state} {...sheetProps} /> : null}
        {sheet === 'close' ? <CloseSheet returnFocusTo={refs.status} {...sheetProps} /> : null}
      </Suspense>
    </div>
  );
}

function Body({ uid, role }) {
  const [read, retry] = useRead(() => researchPartnershipProspectsApi.read(uid), uid);
  const data = read.status === 'ok' ? read.value : null;
  return (
    <WorkspaceShell role={role} title={data ? prospectTitle(data.prospect) : 'Partnership prospect'} activeSlug="companies" ask={null}
      rail={<WorkerRail workspace="Research" role={role} note="Eadwyn does not read this prospect and proposes nothing here: it does not track a company, change a state or contact anyone." />}>
      <div className="flex flex-col gap-4">
        <Link className={`${LINK} inline-flex min-h-[44px] items-center self-start text-[12.5px] lg:min-h-0`} to={LIST_PATH} data-testid="prospect-back">‹ Partnership prospects</Link>
        {read.status === 'loading' ? <p role="status" className={`m-0 ${MUTED}`} data-testid="prospect-loading">Loading the prospect…</p> : null}
        {read.status === 'not_found' ? (
          <section className={CARD} data-testid="prospect-not-found"><b className="text-axal-ink dark:text-white">No such prospect</b><p className={`m-0 ${MUTED}`}>This prospect does not exist, or it is not yours. A prospect is private to the member who tracks it.</p></section>
        ) : null}
        {read.status === 'refused' ? <DataState state="refused" size="block" claim={read.message || 'Partnership prospects is open to Founder and Advisor licences.'} data-testid="prospect-refused" /> : null}
        {read.status === 'failed' ? <DataState state="unavailable" size="block" claim="This prospect did not load. The list still works." onRetry={retry} retryLabel="Try again" data-testid="prospect-unavailable" /> : null}
        {data ? <CompanyPublisherProvider><Loaded data={data} /></CompanyPublisherProvider> : null}
      </div>
    </WorkspaceShell>
  );
}

export default function ProspectDetail({ role = 'founder' }) {
  const { uid } = useParams();
  return <Body key={uid} uid={uid} role={role} />;
}
