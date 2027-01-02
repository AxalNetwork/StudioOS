import React, { useCallback, useEffect, useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { Skeleton, StateChip, Unreadable } from '../../ui';
import { api } from '../../lib/api';
import { researchBriefNoteCountsApi } from '../../lib/api/researchBriefNoteCounts.js';
import { researchMarketReadingsApi } from '../../lib/api/researchMarketReadings.js';
import ResearchOverviewPanel from './ResearchOverviewPanel';
import {
  ASK_HISTORY_HREF, ASK_SAVED_HREF, LIBRARY_UPLOAD_HREF, clientPrepHref, clientsCard, companiesCard, continueCard,
  dayOf, libraryCard, money, openCounts, readingsAbsence, readingsCard, readsFor, savedCard, storedReadings, whenOf,
} from './advisorPartnerOverviewRead.js';

/**
 * D9832 (#9832) — Research › Overview for the advisor and the operating
 * partner, built to RS-23 to RS-28 (D8822, owner answers Q1-Q4 all A): their
 * own cards, each filled only from what that licence already reads, in place of
 * the D536 panel above the library board.
 *
 * EACH CARD IS ITS OWN READ AND FAILS ALONE (RS-26 C). A failed read draws the
 * shared Unavailable state with Retry on that card only; the others stay
 * loaded. A failed open-items count stays Unavailable beside grants that did
 * load, never 0 and never "no client".
 *
 * THE PARTNER (RS-24) has no client grant and no Companies: its Overview makes
 * neither the grants read nor the open-items read (`OVERVIEW_READS`).
 *
 * NOTHING ON THIS PAGE SAVES. Ask runs a question only when Ask is pressed in
 * the rail's panel; the checkpoint brief is drafted on Client prep.
 */

const CARD = 'flex min-w-0 flex-col gap-2.5 rounded-xl border border-axal-hairline bg-white p-4 dark:border-gray-700 dark:bg-gray-900';
const H2 = 'm-0 text-[14px] font-extrabold tracking-tight text-axal-ink dark:text-gray-100';
const MUTED = 'text-[12px] text-axal-muted dark:text-gray-400';
const RAW = 'text-[11.5px] text-axal-muted dark:text-gray-400';
const LINK = 'inline-flex min-h-[44px] items-center text-[12.5px] font-bold text-violet-700 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-violet-600 sm:min-h-0 dark:text-violet-300';
const BIG = 'm-0 flex flex-wrap items-baseline gap-1.5 text-[13px] text-axal-ink dark:text-gray-100';
const MONO = 'font-mono tabular-nums';

/** One read with its own state: `{ state: 'loading' | 'ready' | 'unreadable', data, retry }`. */
function useRead(load, enabled = true) {
  const [attempt, setAttempt] = useState(0);
  const [read, setRead] = useState({ state: enabled ? 'loading' : 'off', data: null });
  useEffect(() => {
    if (!enabled) { setRead({ state: 'off', data: null }); return undefined; }
    let live = true;
    setRead({ state: 'loading', data: null });
    Promise.resolve().then(load).then(
      (data) => { if (live) setRead({ state: 'ready', data }); },
      (error) => { if (live) setRead({ state: 'unreadable', data: null, error }); },
    );
    return () => { live = false; };
  }, [load, enabled, attempt]);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { ...read, retry };
}

function Card({ title, right, span = 'half', children, testid, busy = false }) {
  const id = useId();
  return (
    <section aria-labelledby={id} aria-busy={busy ? 'true' : undefined} data-testid={testid}
      className={`${CARD} ${span === 'full' ? 'lg:col-span-2' : ''}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id={id} className={H2}>{title}</h2>
        {right}
      </div>
      {children}
    </section>
  );
}

const Loading = ({ lines = 3 }) => (
  <div className="flex flex-col gap-2" aria-label="Loading">
    {Array.from({ length: lines }, (_, i) => <Skeleton key={i} className={`h-3 ${i % 2 ? 'w-3/4' : 'w-11/12'}`} />)}
  </div>
);

const Empty = ({ children, testid }) => <p className="m-0 text-[13px] text-axal-ink dark:text-gray-200" data-testid={testid}>{children}</p>;

/** An outcome word with its glyph: a word is always drawn, colour is never alone. */
function Outcome({ outcome }) {
  const tone = {
    ok: 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-500/50 dark:bg-emerald-500/10 dark:text-emerald-300',
    none: 'border-dotted border-gray-400 text-gray-700 dark:border-gray-500 dark:text-gray-300',
    failed: 'border-red-300 bg-red-50 text-red-800 dark:border-red-500/50 dark:bg-red-500/10 dark:text-red-300',
  }[outcome.tone];
  const glyph = { ok: '✓', none: '○', failed: '▲' }[outcome.tone];
  return (
    <span className={`inline-flex items-center gap-1 self-start rounded-full border px-2 py-px text-[11px] font-bold ${tone}`} data-testid="overview-continue-outcome" data-tone={outcome.tone}>
      <span aria-hidden="true">{glyph}</span>{outcome.word}
    </span>
  );
}

function ContinueCard({ read }) {
  const body = (() => {
    if (read.state === 'loading') return <Loading lines={2} />;
    if (read.state === 'unreadable') return <Unreadable what="Your Ask history could not be read." claim="This is not a sign that you have asked nothing." onRetry={read.retry} size="block" />;
    const c = continueCard(read.data);
    if (c.state === 'empty') return <Empty testid="overview-continue-empty">Nothing to continue yet. Your questions in Ask appear here.</Empty>;
    return (
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <b className="block text-[13.5px] text-axal-ink dark:text-gray-100" data-testid="overview-continue-question">“{c.question}”</b>
          <small className={MUTED}>
            {c.at ? <span className={MONO}>Asked {whenOf(c.at)}</span> : 'When it was asked is not recorded'} · {c.outcome.why}
          </small>
        </div>
        <Outcome outcome={c.outcome} />
        <Link to={ASK_HISTORY_HREF} className={LINK} data-testid="overview-continue-link">Continue in Ask →</Link>
      </div>
    );
  })();
  return (
    <Card title="Continue where you left off" span="full" testid="overview-card-continue" busy={read.state === 'loading'}
      right={read.state === 'ready' && continueCard(read.data).state === 'ready' ? <span className={RAW}>your newest question in Ask</span> : null}>
      {body}
    </Card>
  );
}

function Scope({ open, label }) {
  return open ? (
    <span className="inline-flex items-center gap-1 rounded-full border border-emerald-300 bg-emerald-50 px-2 py-px text-[11px] font-bold text-emerald-800 dark:border-emerald-500/50 dark:bg-emerald-500/10 dark:text-emerald-300"><span aria-hidden="true">✓</span>{label}</span>
  ) : (
    <span className="inline-flex items-center gap-1 rounded-full border border-dashed border-gray-300 px-2 py-px text-[11px] font-semibold text-gray-500 dark:border-gray-600 dark:text-gray-400" aria-label={`${label}: not opened to you`}>
      <span aria-hidden="true">◌</span>{label}
    </span>
  );
}

/** Open items for one client: a count, or Not counted; never 0 for a count that was not read. */
function ClientOpenItems({ counts, project }) {
  if (counts.state !== 'ready') return null;
  const n = counts.of(project);
  if (n === null) return <span className={RAW} data-testid="overview-client-open">Open items not counted</span>;
  return <span className={`${RAW} ${MONO}`} data-testid="overview-client-open">{n} open {n === 1 ? 'item' : 'items'}</span>;
}

function ClientsCard({ role, grants, counts }) {
  const title = 'Clients open to you';
  if (role === 'partner') {
    return (
      <Card title={title} testid="overview-card-clients"
        right={<span className="rounded border border-dashed border-gray-300 px-1.5 py-px text-[10.5px] font-bold text-gray-500 dark:border-gray-600 dark:text-gray-400" title="Needs backend work">◇ Opening records to a partner is not built</span>}>
        <Empty testid="overview-clients-partner">A client brief is assembled from a record the founder opens to a named reader. Nothing here requests one: an empty list means none is open, not that a request is pending.</Empty>
        <p className={RAW}>Clients open records only to advisors today.</p>
      </Card>
    );
  }
  if (grants.state === 'loading') return <Card title={title} testid="overview-card-clients" busy><Loading lines={4} /></Card>;
  if (grants.state === 'unreadable') {
    return (
      <Card title={title} testid="overview-card-clients">
        <Unreadable what="Your client list could not be read." claim="This is not a sign that no client opened their record." onRetry={grants.retry} size="block" />
      </Card>
    );
  }
  const c = clientsCard(grants.data);
  if (c.state === 'lapsed') {
    return (
      <Card title={title} testid="overview-card-clients">
        <div className="flex flex-col gap-1.5" data-testid="overview-clients-lapsed">
          <StateChip kind="refused" />
          <p className="m-0 text-[13px] font-bold text-axal-ink dark:text-gray-100">Client prep needs an active Advisor licence.</p>
          <Link to="/account/licences" className={LINK}>Account › Licences</Link>
        </div>
      </Card>
    );
  }
  if (c.state === 'empty') {
    return (
      <Card title={title} testid="overview-card-clients">
        <Empty testid="overview-clients-empty">No client has opened their record to you. A founder opens it to you by name, and chooses how much. Until then, what a client wrote when they booked is on <Link to="/practice/sessions" className="font-bold text-violet-700 hover:underline dark:text-violet-300">Practice · Sessions</Link>.</Empty>
      </Card>
    );
  }
  const k = counts.state === 'ready' ? openCounts(counts.data) : counts;
  return (
    <Card title={title} testid="overview-card-clients" right={<Link to={clientPrepHref(null)} className={LINK}>Client prep →</Link>}>
      <p className={BIG}><b className={`${MONO} text-[20px]`} data-testid="overview-clients-count">{c.rows.length}</b> {c.rows.length === 1 ? 'venture' : 'ventures'} open to you <small className={RAW}>grants, not founders</small></p>
      <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="overview-clients-rows">
        {c.rows.map((r, i) => (
          <li key={r.grant || i} className="flex flex-col gap-1.5 rounded-lg border border-axal-hairline p-2.5 dark:border-gray-700" data-testid="overview-client-row">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <b className="text-[13px] text-axal-ink dark:text-gray-100">{r.name || 'Venture name not recorded'}</b>
              <Link to={clientPrepHref(r.project)} className={LINK} data-testid="overview-client-prep">Client prep ›</Link>
            </div>
            <div className="flex flex-wrap gap-1.5">{r.scopes.map((s) => <Scope key={s.label} {...s} />)}</div>
            {r.withheld ? <small className={RAW} data-testid="overview-client-withheld"><span aria-hidden="true">◌ </span>Data room and Other sessions not opened to you</small> : null}
            <small className={`${RAW} flex flex-wrap gap-x-3`}>
              <span>{r.until ? <>Open until <span className={MONO}>{dayOf(r.until)}</span></> : 'No end date'}</span>
              <span>Opened {r.opened ? <span className={MONO}>{dayOf(r.opened)}</span> : 'date not recorded'}</span>
              <ClientOpenItems counts={k} project={r.project} />
            </small>
            {i === 0 ? <Link to={clientPrepHref(r.project)} className={LINK} data-testid="overview-client-draft">Draft a checkpoint brief ›</Link> : null}
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-axal-hairline pt-2 dark:border-gray-700" data-testid="overview-open-items">
        <span className={MUTED}>Open items across clients</span>
        {k.state === 'loading' ? <Skeleton className="h-3 w-16" /> : null}
        {k.state === 'ready' ? <b className={`${MONO} text-[13px] text-axal-ink dark:text-gray-100`} data-testid="overview-open-items-total">{k.total}</b> : null}
        {k.state === 'unreadable' ? <Unreadable what="Open items could not be counted." claim="Nothing was counted; this is not zero." onRetry={counts.retry} size="inline" /> : null}
      </div>
    </Card>
  );
}

function SavedCard({ read }) {
  const title = 'Saved answers';
  if (read.state === 'loading') return <Card title={title} testid="overview-card-saved" busy><Loading /></Card>;
  if (read.state === 'unreadable') return <Card title={title} testid="overview-card-saved"><Unreadable what="Your saved answers could not be read." claim="This is not a sign that you saved none." onRetry={read.retry} size="block" /></Card>;
  const s = savedCard(read.data);
  if (s.state === 'empty') return <Card title={title} testid="overview-card-saved"><Empty testid="overview-saved-empty">No answer is saved yet.</Empty></Card>;
  return (
    <Card title={title} testid="overview-card-saved" right={<Link to={ASK_SAVED_HREF} className={LINK} data-testid="overview-saved-link">Saved tab →</Link>}>
      <p className={BIG}>{s.total === null ? <span className={RAW}>The total could not be read</span> : <><b className={`${MONO} text-[20px]`} data-testid="overview-saved-total">{s.total}</b> saved <small className={RAW}>all time</small></>}</p>
      <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
        {s.items.map((q) => (
          <li key={q.uid} className="flex flex-col"><b className="text-[12.5px] text-axal-ink dark:text-gray-100">{q.question}</b><small className={`${RAW} ${MONO}`}>{q.asked ? `Asked ${dayOf(q.asked)}` : 'Day asked not recorded'}</small></li>
        ))}
      </ul>
      <p className={RAW}>The 3 most recently asked. No save date is recorded.</p>
    </Card>
  );
}

function InAsk({ on }) {
  return on
    ? <span className="inline-flex items-center gap-1 rounded-full border border-violet-300 bg-violet-50 px-2 py-px text-[11px] font-bold text-violet-800 dark:border-violet-500/50 dark:bg-violet-500/10 dark:text-violet-300"><span aria-hidden="true">✓</span>In Ask</span>
    : <span className="inline-flex items-center gap-1 rounded-full border border-gray-300 px-2 py-px text-[11px] font-bold text-gray-600 dark:border-gray-600 dark:text-gray-400"><span aria-hidden="true">⊘</span>Not in Ask</span>;
}

const INDEX_WORD = { indexed: 'Indexed', partial: 'Partly indexed', pending: 'Pending', unsupported: 'Unsupported', failed: 'Failed' };

function LibraryCard({ role, read }) {
  const title = 'Library';
  if (read.state === 'loading') return <Card title={title} testid="overview-card-library" busy><Loading /></Card>;
  if (read.state === 'unreadable') return <Card title={title} testid="overview-card-library"><Unreadable what="Your library could not be read." claim="This is not a sign that your library is empty." onRetry={read.retry} size="block" /></Card>;
  const l = libraryCard(read.data);
  if (l.state === 'empty') {
    return (
      <Card title={title} testid="overview-card-library">
        <Empty testid="overview-library-empty">Nothing is in your library yet, so Ask has nothing to read.</Empty>
        <p className={RAW}>After an upload: Pending, then Indexed and In Ask.</p>
        <Link to={LIBRARY_UPLOAD_HREF} className={LINK}>Add a document →</Link>
      </Card>
    );
  }
  const n = (v) => (v === null ? 'Not recorded' : v);
  return (
    <Card title={title} testid="overview-card-library" right={<Link to="/research/library" className={LINK}>Library →</Link>}>
      <p className="m-0 text-[13px] text-axal-ink dark:text-gray-100" data-testid="overview-library-counts">
        <b className={MONO}>{n(l.answerable)}</b> answerable in Ask · <b className={MONO}>{n(l.notAnswerable)}</b> not answerable{' '}
        {role === 'advisor' ? <span>({l.fromClients ? <><b className={MONO}>{l.fromClients}</b> of them from clients</> : 'none from clients'})</span> : null}
      </p>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {l.docs.map((d) => (
          <li key={d.uid} className="flex flex-col gap-1" data-testid="overview-library-doc">
            <div className="flex flex-wrap items-center justify-between gap-2"><b className="min-w-0 break-words text-[12.5px] text-axal-ink dark:text-gray-100">{d.title}</b><InAsk on={d.inAsk} /></div>
            <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
              {d.client
                ? <span className="inline-flex items-center gap-1 rounded border border-gray-300 px-1.5 py-px font-bold text-gray-700 dark:border-gray-600 dark:text-gray-300" title="A client’s file, read-only" data-testid="overview-library-from"><span aria-hidden="true">🔒</span>{d.from}</span>
                : <span className="rounded bg-gray-100 px-1.5 py-px font-bold text-gray-700 dark:bg-gray-800 dark:text-gray-300">Yours</span>}
              <span className={`${RAW} ${MONO}`}>{d.added ? `Added ${dayOf(d.added)}` : 'Date not recorded'}</span>
              <span className={RAW}>{INDEX_WORD[d.indexState] || 'Index state not recorded'}</span>
            </div>
          </li>
        ))}
      </ul>
      <p className={RAW}>The 3 newest. {role === 'advisor' ? 'A client’s file is read-only and never in Ask; its date is the day the founder uploaded it.' : 'Only what you uploaded yourself.'}</p>
    </Card>
  );
}

function ReadingsCard({ role, list, count }) {
  const title = 'Market readings';
  if (list.state === 'loading') return <Card title={title} testid="overview-card-readings" busy><Loading lines={4} /></Card>;
  if (list.state === 'unreadable') return <Card title={title} testid="overview-card-readings"><Unreadable what="Your market readings could not be read." claim="This is not a sign that you recorded none." onRetry={list.retry} size="block" /></Card>;
  const r = readingsCard(list.data);
  const stored = count.state === 'ready' ? storedReadings(count.data) : count;
  const markets = <Link to="/research/markets" className="font-bold text-violet-700 hover:underline dark:text-violet-300">Markets</Link>;
  if (r.state === 'empty') {
    // The list leaves out readings on archived service lines, so the stored count decides what an empty one means.
    const none = readingsAbsence(stored);
    if (none.state === 'loading') return <Card title={title} testid="overview-card-readings" busy><Loading lines={2} /></Card>;
    if (none.state === 'unreadable') return <Card title={title} testid="overview-card-readings"><Unreadable what="Your stored readings could not be counted." claim="This is not a sign that you recorded none." onRetry={count.retry} size="block" /></Card>;
    if (none.state === 'retired') {
      return (
        <Card title={title} testid="overview-card-readings" right={<Link to="/research/markets" className={LINK}>Markets →</Link>}>
          <Empty testid="overview-readings-retired"><b className={MONO}>{none.n}</b> {none.n === 1 ? 'reading is' : 'readings are'} stored, on service lines that are no longer active. No current service line has one.</Empty>
        </Card>
      );
    }
    return <Card title={title} testid="overview-card-readings"><Empty testid="overview-readings-empty">No reading is recorded. Record one on {markets}.</Empty></Card>;
  }
  return (
    <Card title={title} testid="overview-card-readings" right={<Link to="/research/markets" className={LINK}>Markets →</Link>}>
      <div className={BIG} data-testid="overview-readings-stored">
        {stored.state === 'loading' ? <Skeleton className="h-4 w-24" /> : null}
        {stored.state === 'ready' ? <><b className={`${MONO} text-[20px]`}>{stored.n}</b> readings stored <small className={RAW}>yours, all time</small></> : null}
        {stored.state === 'unreadable' ? <Unreadable what="The stored count could not be read." claim="The readings below did load." onRetry={count.retry} size="inline" /> : null}
      </div>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {r.rows.map((x) => (
          <li key={x.uid} className="flex flex-col gap-0.5" data-testid="overview-reading">
            <div className="flex flex-wrap items-baseline justify-between gap-2"><b className="text-[12.5px] text-axal-ink dark:text-gray-100">{x.metric}</b>
              <span className={`${MONO} text-[12px] text-axal-ink dark:text-gray-100`}>{money(x.low) && money(x.high) ? `${money(x.low)} to ${money(x.high)}` : 'Range not recorded'}</span></div>
            <small className={`${RAW} flex flex-wrap gap-x-3`}>
              <span>{x.comparables === null ? 'Comparables not recorded' : <>from <b className={MONO}>{x.comparables}</b> comparables</>}</span>
              <span className={MONO}>{x.ran ? `Run ${dayOf(x.ran)}` : 'Run date not recorded'}</span>
            </small>
          </li>
        ))}
        {r.noReading ? (
          <li className="flex flex-col gap-0.5" data-testid="overview-reading-none">
            <div className="flex flex-wrap items-center justify-between gap-2"><b className="text-[12.5px] text-axal-ink dark:text-gray-100">{r.noReading.metric}</b><StateChip kind="not_recorded" label="No reading yet" /></div>
            <small className={RAW}>{role === 'partner' ? 'A catalogued service line of the firm' : 'A catalogued service line'}</small>
          </li>
        ) : null}
      </ul>
      <p className={RAW}>The 3 newest on your current service lines, each the latest for its line.</p>
    </Card>
  );
}

function CompaniesCard({ read }) {
  const title = 'Companies';
  if (read.state === 'loading') return <Card title={title} testid="overview-card-companies" busy><Loading lines={2} /></Card>;
  if (read.state === 'unreadable') return <Card title={title} testid="overview-card-companies"><Unreadable what="Your analyses could not be read." claim="This is not a sign that you ran none." onRetry={read.retry} size="block" /></Card>;
  const c = companiesCard(read.data);
  if (c.state === 'empty') return <Card title={title} testid="overview-card-companies"><Empty testid="overview-companies-empty">You have not run an analysis yet.</Empty></Card>;
  return (
    <Card title={title} testid="overview-card-companies" right={<Link to="/research/companies" className={LINK}>Companies →</Link>}>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {c.rows.map((a) => (
          <li key={a.id} className="flex flex-col gap-0.5" data-testid="overview-company">
            <b className="text-[12.5px] text-axal-ink dark:text-gray-100">{a.title}</b>
            <small className={RAW}>
              {a.subject?.unreadable ? <span data-testid="overview-company-unreadable">Company name could not be read</span> : a.subject?.gone ? <span data-testid="overview-company-gone">{a.subject.gone}</span> : a.subject?.name ? `Subject ${a.subject.name}` : 'No subject recorded'}
              {' · '}<span className={MONO}>{a.updated ? `Updated ${dayOf(a.updated)}` : 'Update date not recorded'}</span>
            </small>
            <span className="self-start text-[11px] font-bold text-axal-muted dark:text-gray-400">{a.status}</span>
          </li>
        ))}
      </ul>
      <p className={RAW}>The 3 most recently updated. Your own analyses, not a client book.</p>
    </Card>
  );
}

/** Source coverage, collapsed (RS-23); the D536 panel reads only once it is opened. */
function SourceCoverage() {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="border-t border-axal-hairline pt-3 dark:border-gray-700">
      <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen((v) => !v)} data-testid="overview-coverage-toggle"
        className="flex min-h-[44px] w-full flex-wrap items-center gap-2 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-violet-600">
        <b className="text-[13px] text-axal-ink dark:text-gray-100">Source coverage</b>
        <span className={RAW}>Directory-wide totals, each with its source and as-of date</span>
        <span aria-hidden="true" className="ml-auto text-axal-muted dark:text-gray-400">{open ? '▴' : '▾'}</span>
      </button>
      <div id={id} hidden={!open}>{open ? <ResearchOverviewPanel /> : null}</div>
    </div>
  );
}

const reader = {
  continue: () => api.research.askSessions('all', undefined, { limit: 1 }),
  saved: () => api.research.askSessions('saved', undefined, { limit: 3 }),
  grants: () => api.advisorClientsSharedWithMe(),
  counts: () => researchBriefNoteCountsApi.openCounts(),
  library: () => api.research.documents(),
  readings: () => api.research.marketReadings(),
  readingsCount: () => researchMarketReadingsApi.all(),
  companies: () => api.competitors.list(),
};

export default function AdvisorPartnerOverview({ role = 'advisor' }) {
  const reads = readsFor(role);
  const on = (key) => reads.includes(key);
  const cont = useRead(reader.continue, on('continue'));
  const saved = useRead(reader.saved, on('saved'));
  const grants = useRead(reader.grants, on('grants'));
  // The count waits for the grants: with no live grant there is nothing to count.
  const counts = useRead(reader.counts, on('counts') && grants.state === 'ready' && clientsCard(grants.data).state === 'ready');
  const library = useRead(reader.library, on('library'));
  const readings = useRead(reader.readings, on('readings'));
  const readingsCount = useRead(reader.readingsCount, on('readingsCount'));
  const companies = useRead(reader.companies, on('companies'));
  return (
    <div className="flex flex-col gap-4" data-testid="research-overview-9832" data-role={role}>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <ContinueCard read={cont} />
        <ClientsCard role={role} grants={grants} counts={counts.state === 'off' ? { state: 'loading' } : counts} />
        <SavedCard read={saved} />
        <LibraryCard role={role} read={library} />
        <ReadingsCard role={role} list={readings} count={readingsCount} />
        {role === 'advisor' ? <CompaniesCard read={companies} /> : null}
      </div>
      <SourceCoverage />
    </div>
  );
}
