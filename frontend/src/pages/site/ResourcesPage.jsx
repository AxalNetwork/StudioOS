import React from 'react';
import { Link } from 'react-router-dom';
import SitePage from '../../components/site/SitePage';
import NetworkSubNav from '../../components/site/NetworkSubNav';
import { ListLoading, ListUnavailable } from '../../components/site/ListStates';
import { CIRCLE_TYPE_LABEL } from '../../data/network';
import { HUB_LOADERS, useLiveList, dateParts, listRead, sectorLabel, words } from '../../lib/siteResources';
import { jobGeo } from '../../lib/siteNetwork2';
import { placesFromRecord, useCohortRecord } from '../../lib/spinoutLab';
import { PROGRAM_CLOSED, PROGRAM_UNAVAILABLE, hasOpenCohort } from '../../components/site/LabProgramCard';
import { Unrecorded } from '../../ui/Honesty';

/**
 * The Network section's hub, titled "Resources" (D679, #1553), drawn to WS-01,
 * WS-07 and WS-09 of `design/incoming/public-site-network-lists/` (D7011,
 * #7011). `/network` stays the signed-in workspace.
 *
 * Every row is read live, from the read its own section's page makes
 * (`lib/siteResources.js` `HUB_LOADERS`), and the Spin-Out Lab's open cohort
 * from the cohort record (D6992). There is no figures row and no count.
 *
 * Sections with rows come first: the Lab, the article cards, then a card each
 * for the Directory, Jobs, events and circles. A section still loading, or
 * whose read failed (Unavailable, with Try again), keeps a card of its own
 * after them. A section whose read answered none is one quiet line at the
 * end: its own sentence and one link.
 */

export const HUB_LEDE = 'Articles, programmes, the directory, circles and open roles.';

/** The events' own empty line, apart from the programmes' line (D6992). */
export const EVENTS_EMPTY = 'No events are scheduled right now.';

const LAB_LINK = { label: 'How the Lab works →', to: '/spinout-lab' };

/** The open cohort: its name, start, closing date and places, each from the record or "Not recorded". */
export function LabBand({ read }) {
  const { name, startLabel, deadlineLabel, placesUnreadable } = read.cohort;
  const places = placesFromRecord(read);
  const date = (v) => (v ? <span className="ax-mono">{v}</span> : <Unrecorded />);
  return (
    <section className="ax-nl-lab" aria-labelledby="ax-hub-lab" data-testid="lab-program-card">
      <div className="ax-nl-lab-main">
        <div className="ax-lbl ax-lbl-light">Spin-Out Lab · applications open</div>
        <h2 id="ax-hub-lab">The {name} cohort</h2>
        <p>
          Starts {date(startLabel)} · applications close {date(deadlineLabel)} ·{' '}
          {places.status === 'ok' ? <><span className="ax-mono">{places.places}</span> places</> : <>places {placesUnreadable ? 'unavailable' : <Unrecorded />}</>}
        </p>
      </div>
      <div className="ax-nl-lab-acts">
        <Link to={LAB_LINK.to} className="ax-nl-link">How the Lab works</Link>
        <Link to="/spinout-lab/apply" className="ax-btn ax-btn-bright ax-nl-btn">Apply to the cohort →</Link>
      </div>
    </section>
  );
}

/** The article cards: cover where there is one, sector, title, author and date. */
function ArticleCards({ items, sectors }) {
  return (
    <ul className="ax-nl-arts">
      {items.map((a) => {
        const by = [a.author, dateParts(a.published_at, 'UTC')?.long].filter(Boolean).join(' · ');
        return (
          <li key={a.id ?? a.slug}>
            <Link to={`/articles/${encodeURIComponent(a.slug)}`} className="ax-nl-art">
              {a.cover_url && <img src={a.cover_url} alt="" loading="lazy" />}
              <div className="ax-nl-art-b">
                {a.sector && <span className="ax-chip">{sectorLabel(sectors, a.sector)}</span>}
                <b>{a.title}</b>
                {by && <span className="ax-nl-art-m">{by}</span>}
              </div>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

/** One row of a card: the name, linked, then its details. Tablet and phone draw the names alone (WS-07, WS-09). */
function Mini({ to, name, details }) {
  return (
    <li>
      <Link to={to}>{name}</Link>
      <span className="ax-nl-mini-d ax-nl-mu">{details.map((d, i) => <React.Fragment key={i}> · {d}</React.Fragment>)}</span>
    </li>
  );
}

const memberRow = (m) => (
  <Mini
    key={m.slug} to={`/partners/${encodeURIComponent(m.slug)}`} name={m.name}
    details={[m.company || <Unrecorded reason="Company not recorded" />, m.headline || <Unrecorded reason="Specialization not recorded" />]}
  />
);
const jobRow = (j) => (
  <Mini key={j.id ?? j.slug} to={`/jobs/${encodeURIComponent(j.slug)}`} name={j.title} details={[j.startup_name, jobGeo(j)].filter(Boolean)} />
);
const eventRow = (ev) => {
  const when = dateParts(ev.starts_at, ev.timezone);
  return (
    <Mini
      key={ev.id ?? ev.slug} to={`/events/${encodeURIComponent(ev.slug || ev.id)}`} name={ev.title}
      details={[when ? `${when.long}, ${when.time}` : null, ev.type ? words(ev.type) : null].filter(Boolean)}
    />
  );
};
const circleRow = (c) => (
  <Mini key={c.id ?? c.slug} to="/circles" name={c.name} details={[c.theme || CIRCLE_TYPE_LABEL[c.type] || null, c.region].filter(Boolean)} />
);

/** Each section, in the canvas's order. `none` is what its empty read says, with the one link that line offers. */
const SECTIONS = [
  {
    key: 'articles', title: 'Articles', loading: 'Loading articles…', more: { label: 'All articles →', to: '/articles' },
    none: 'No articles are published yet.', next: { label: 'All articles →', to: '/articles' },
  },
  {
    key: 'members', title: 'Directory', loading: 'Loading directory…', more: { label: 'Browse the directory →', to: '/directory' }, row: memberRow,
    none: 'No one is listed in the directory yet.', next: { label: 'List your services →', to: '/register?lane=partner' },
  },
  {
    key: 'jobs', title: 'Jobs', loading: 'Loading roles…', more: { label: 'See open roles →', to: '/jobs' }, row: jobRow,
    none: 'No roles are open right now.', next: { label: 'Jobs →', to: '/jobs' },
  },
  {
    key: 'events', title: 'Programs & events', loading: 'Loading events…', more: { label: 'Programs & events →', to: '/events' }, row: eventRow,
    none: EVENTS_EMPTY, next: { label: 'Programs & events →', to: '/events' },
  },
  {
    key: 'circles', title: 'Communities & circles', loading: 'Loading circles…', more: { label: 'All circles →', to: '/circles' }, row: circleRow,
    none: 'No circles are published yet.', next: { label: 'Register interest in a circle →', to: '/contact?topic=circle' },
  },
];

function SectionCard({ id, title, more, children }) {
  return (
    <section className="ax-nl-sec" aria-labelledby={id}>
      <div className="ax-nl-sec-head">
        <h2 id={id} className="ax-nl-h2">{title}</h2>
        {more && <Link to={more.to} className="ax-nl-link">{more.label}</Link>}
      </div>
      {children}
    </section>
  );
}

function QuietLine({ id, title, none, next }) {
  return (
    <div className="ax-nl-q" data-list-state="empty">
      <div>
        <h2 id={id}>{title}</h2>
        <span className="ax-nl-mu"><span className="ax-nl-q-dot"> · </span>{none}</span>
      </div>
      <Link to={next.to} className="ax-nl-link">{next.label}</Link>
    </div>
  );
}

/**
 * The hub's body, from data it is handed. Each list is a read (`useLiveList`)
 * or plain data (null while loading, an array once read); `cohort` is
 * `useCohortRecord`'s value.
 */
export function ResourcesBody({ members, events, articles, sectors, circles, jobs, cohort }) {
  const values = { members, events, articles, circles, jobs };
  const blocks = SECTIONS.map((s) => ({ ...s, id: `ax-hub-${s.key}`, read: listRead(values[s.key]) }));
  const of = (...states) => blocks.filter((b) => states.includes(b.read.state));
  const arts = of('loaded').find((b) => b.key === 'articles');
  const loaded = of('loaded').filter((b) => b.key !== 'articles');
  const waiting = of('loading', 'unavailable');
  const labOpen = hasOpenCohort(cohort);
  const labStatus = cohort?.status || 'loading';
  const quiet = [
    ...(labStatus === 'ok' && !labOpen ? [{ id: 'ax-hub-lab', title: 'Spin-Out Lab', none: `Applications are closed. ${PROGRAM_CLOSED}`, next: LAB_LINK }] : []),
    ...of('empty'),
  ];
  return (
    <div className="ax-wrap ax-nl ax-nl-hub">
      <header className="ax-nl-head">
        <div className="ax-lbl">Network</div>
        <h1 className="ax-nl-h1">Resources</h1>
        <p className="ax-nl-lede">{HUB_LEDE}</p>
      </header>

      {labOpen && <LabBand read={cohort} />}

      {arts && (
        <section className="ax-nl-arts-sec" aria-labelledby={arts.id}>
          <div className="ax-nl-sec-head">
            <h2 id={arts.id} className="ax-nl-h2">{arts.title}</h2>
            <Link to={arts.more.to} className="ax-nl-link">{arts.more.label}</Link>
          </div>
          <ArticleCards items={arts.read.items} sectors={listRead(sectors).items || []} />
        </section>
      )}

      {(loaded.length > 0 || waiting.length > 0 || labStatus !== 'ok') && (
        <div className="ax-nl-grid">
          {loaded.map((b) => (
            <SectionCard key={b.key} id={b.id} title={b.title} more={b.more}>
              <ul className="ax-nl-mini">{b.read.items.map(b.row)}</ul>
            </SectionCard>
          ))}
          {labStatus !== 'ok' && (
            <SectionCard id="ax-hub-lab" title="Spin-Out Lab">
              {labStatus === 'loading'
                ? <ListLoading label="Loading the open cohort…" />
                : <ListUnavailable claim={PROGRAM_UNAVAILABLE} onRetry={cohort.retry} data-testid="lab-program-unavailable" />}
            </SectionCard>
          )}
          {waiting.map((b) => (
            <SectionCard key={b.key} id={b.id} title={b.title} more={b.more}>
              {b.read.state === 'loading'
                ? <ListLoading label={b.loading} />
                : <ListUnavailable onRetry={b.read.retry} data-testid="hub-list-unavailable" />}
            </SectionCard>
          ))}
        </div>
      )}

      {quiet.length > 0 && (
        <div className="ax-nl-quiet">
          {quiet.map((b) => <QuietLine key={b.id} id={b.id} title={b.title} none={b.none} next={b.next} />)}
        </div>
      )}
    </div>
  );
}

export default function ResourcesPage() {
  const members = useLiveList(HUB_LOADERS.members);
  const events = useLiveList(HUB_LOADERS.events);
  const articles = useLiveList(HUB_LOADERS.articles);
  const sectors = useLiveList(HUB_LOADERS.sectors);
  const circles = useLiveList(HUB_LOADERS.circles);
  const jobs = useLiveList(HUB_LOADERS.jobs);
  const cohort = useCohortRecord();
  return (
    <SitePage title="Resources">
      <NetworkSubNav />
      <ResourcesBody members={members} events={events} articles={articles} sectors={sectors} circles={circles} jobs={jobs} cohort={cohort} />
    </SitePage>
  );
}
