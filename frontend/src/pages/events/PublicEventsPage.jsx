/**
 * `/events` — Programs & Events, built to the owner's canvas (D679, #1553;
 * `design/canvases/integrated/Axal VC Website.dc.html`, PROGRAMS & EVENTS).
 *
 * Two live reads and nothing typed:
 *   - the Programs row is the Spin-Out Lab's open cohort, from the cohort
 *     record (`useCohortRecord`), drawn by the one `LabProgramCard` the
 *     Resources hub also draws (D6992). With no open cohort the row says so in
 *     its own line, apart from the events' empty line. The canvas's other two
 *     cards (an advisor intake and Fund I onboarding) have no source, so they
 *     are not drawn;
 *   - the events are the public feed, with its filters, its archive, its paging
 *     and its calendar file, exactly as before this rebuild.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { CalendarPlus, Search } from 'lucide-react';
import SitePage from '../../components/site/SitePage';
import NetworkSubNav from '../../components/site/NetworkSubNav';
import { EmptyNote, FilterPills } from '../../components/site/SiteBlocks';
import { eventsPublic } from '../../lib/api';
import { reportError } from '../../lib/log';
import { FORMATS } from '../../data/network';
import { EVENT_TYPE_FILTERS } from '../../lib/eventTypes';
import { formatEventPrice } from '../../lib/money';
import { useCohortRecord } from '../../lib/spinoutLab';
import { LabProgramSlot } from '../../components/site/LabProgramCard';
import { EVENTS_COPY, eventDateParts, eventTypeTone } from '../../lib/siteNetwork2';
import '../site/network2.css';

const EVENT_TYPES = EVENT_TYPE_FILTERS;
const TYPE_LABEL = Object.fromEntries(EVENT_TYPES.filter((t) => t.id).map((t) => [t.id, t.label]));
const FORMAT_LABEL = Object.fromEntries(FORMATS.map((f) => [f.id, f.label]));
const WHEN_OPTIONS = [{ value: 'upcoming', label: 'Upcoming' }, { value: 'past', label: 'Past' }];

// One server page. The feed used to be requested with the API's default
// LIMIT 20 and no offset handling at all, so a 21st public event simply did
// not exist on this page and nothing said so.
const PAGE_SIZE = 50;

// Month sections, in the order the server already sorted the feed — ascending
// for upcoming, descending for the archive. Re-sorting here would fight the
// server and put the archive back in oldest-first order.
function groupByMonth(list) {
  const out = [];
  for (const ev of list) {
    // The event's own zone, deliberately: the tile and the time on every row
    // render in it, so bucketing by UTC (or by the viewer's zone) would file a
    // late-evening event under a month its own tile does not show.
    const when = eventDateParts(ev.starts_at, ev.timezone);
    if (!when) continue;
    let bucket = out[out.length - 1];
    if (!bucket || bucket.key !== when.monthKey) {
      bucket = { key: when.monthKey, name: when.monthName, items: [] };
      out.push(bucket);
    }
    bucket.items.push(ev);
  }
  return out;
}

// The calendar tile on each row: day and month in the event's zone.
function DateTile({ when }) {
  if (!when) return <div className="ax-n2-date" aria-hidden="true" />;
  return (
    <div className="ax-n2-date">
      <div className="ax-mono ax-n2-day">{when.day}</div>
      <div className="ax-lbl-q ax-n2-mon">{when.mon}</div>
    </div>
  );
}

// D10480 (#10480): the Format filter is the Worker's `format` (D1032), whose
// values are the event's `location_kind`; the page's "Online" is `virtual`.
export const SERVER_FORMAT = Object.freeze({ online: 'virtual', in_person: 'in_person', hybrid: 'hybrid' });

/**
 * D10480: the zone the date inputs are read in — the viewer's own, since the
 * dates they pick are days on their calendar. Each row still shows its time in
 * the event's own zone. UTC when the browser names none.
 */
export function viewerTimeZone() {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; }
}

/** D10480: more pages remain while the rows drawn are fewer than the read's exact `total`. */
export function hasMoreEvents({ offset, pageLength, total, pageSize }) {
  const n = Number(total);
  if (Number.isFinite(n)) return offset + pageLength < n;
  // A reply without a total: a full page may have more behind it.
  return pageLength === pageSize;
}

// Map an event's location_kind onto our online / in-person / hybrid taxonomy
// for the row's place line.
function eventFormat(ev) {
  const k = (ev.location_kind || '').toLowerCase();
  if (k === 'virtual' || k === 'online') return 'online';
  if (k === 'hybrid') return 'hybrid';
  return 'in_person';
}

/**
 * D6992: the events' own empty line, apart from the programmes' line. With no
 * filter set it says nothing is scheduled; with one, that nothing matches.
 */
export function eventsEmptyLine({ isPast, filtered }) {
  if (filtered) return isPast ? 'No past events match your filters.' : 'No upcoming events match your filters.';
  return isPast ? 'No past events are listed.' : 'No upcoming events are scheduled right now.';
}

/** One event row: the tile, the title and its type, the summary, the time, the way in. */
export function EventRow({ ev, isPast }) {
  const when = eventDateParts(ev.starts_at, ev.timezone);
  const fmt = eventFormat(ev);
  const place = fmt === 'online' ? 'Virtual' : ev.location_text || 'TBA';
  return (
    <div className="ax-n2-row">
      <DateTile when={when} />
      <div className="ax-n2-main">
        <div className="ax-n2-title-row">
          <h3 className="ax-n2-row-t"><Link to={`/events/${ev.slug}`}>{ev.title}</Link></h3>
          {ev.type && <span className={eventTypeTone(ev.type)}>{TYPE_LABEL[ev.type] || String(ev.type).replace(/_/g, ' ')}</span>}
        </div>
        {ev.summary ? <p className="ax-n2-row-d">{ev.summary}</p> : null}
        <p className="ax-n2-row-m">{FORMAT_LABEL[fmt] || fmt} · {place}</p>
      </div>
      <div className="ax-n2-side">
        <div className="ax-n2-when">
          {when && <div className="ax-mono">{when.time}</div>}
          {!isPast && (ev.price_cents > 0 ? (
            <div>{formatEventPrice(ev.price_cents, ev.currency)}</div>
          ) : (
            <div className="is-free">Free</div>
          ))}
        </div>
        <Link to={`/events/${ev.slug}`} className="ax-n2-row-cta">
          {/* Not "View recap": no recording_url or replay
              column exists on `events`, so a past event's
              detail page is the same detail page. */}
          {isPast ? 'View details' : 'Register'}
        </Link>
      </div>
    </div>
  );
}

// ---- Events (live feed) ---------------------------------------------------
export default function PublicEventsPage() {
  const cohort = useCohortRecord();
  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [filterType, setFilterType] = useState('');
  const [filterFormat, setFilterFormat] = useState('');
  const [filterFrom, setFilterFrom] = useState('');
  const [filterTo, setFilterTo] = useState('');
  const [searchQ, setSearchQ] = useState('');
  const [when, setWhen] = useState('upcoming'); // 'upcoming' | 'past'
  const [offset, setOffset] = useState(0);
  const [hasMore, setHasMore] = useState(false);

  // Any filter change restarts paging from the top; otherwise page 2 of the
  // old query would be appended under the new one.
  useEffect(() => {
    setOffset(0);
  }, [filterType, filterFormat, filterFrom, filterTo, searchQ, when]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    eventsPublic.list({
      limit: PAGE_SIZE,
      offset,
      type: filterType || undefined,
      format: SERVER_FORMAT[filterFormat] || undefined,
      from: filterFrom || undefined,
      to: filterTo || undefined,
      tz: filterFrom || filterTo ? viewerTimeZone() : undefined,
      q: searchQ || undefined,
      past: when === 'past' ? true : undefined,
    })
      .then((data) => {
        if (cancelled) return;
        const page = Array.isArray(data?.events) ? data.events : [];
        setEvents((prev) => (offset === 0 ? page : [...prev, ...page]));
        // D10480: the reply's exact `total` says whether more remain.
        setHasMore(hasMoreEvents({ offset, pageLength: page.length, total: data?.total, pageSize: PAGE_SIZE }));
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        reportError('public_events_list_failed', err);
        setError('Unable to load events. Please try again shortly.');
        setLoading(false);
      });
    return () => { cancelled = true; };
  }, [filterType, filterFormat, filterFrom, filterTo, searchQ, when, offset]);

  const monthSections = useMemo(() => groupByMonth(events), [events]);

  const hasEventFilters = filterType || filterFormat || filterFrom || filterTo || searchQ;
  const isPast = when === 'past';

  return (
    <SitePage title={EVENTS_COPY.title}>
      <NetworkSubNav />
      <div className="ax-wrap ax-n2-page">
        <header className="ax-n2-head">
          <div>
            <div className="ax-lbl-q">{EVENTS_COPY.eyebrow}</div>
            <h1 className="ax-n2-h1">{EVENTS_COPY.title}</h1>
            <p className="ax-n2-lede">{EVENTS_COPY.lede}</p>
          </div>
          <a href={eventsPublic.icsUrl()} download="axal-events.ics" className="ax-btn ax-btn-md ax-btn-quiet">
            <CalendarPlus size={15} aria-hidden="true" /> Add to calendar
          </a>
        </header>

        <section aria-labelledby="ax-n2-programs">
          {/* D6966 (PGS08C): the way into the public Programs index, beside the heading. */}
          <div className="ax-n2-k-row">
            <h2 id="ax-n2-programs" className="ax-n2-k">Programs</h2>
            <Link to="/programs" className="ax-link ax-n2-all" data-testid="events-all-programs">See all programs →</Link>
          </div>
          <LabProgramSlot read={cohort} lineClass="ax-empty" wrap={(card) => <div className="ax-grid-3">{card}</div>} />
        </section>

        <section aria-labelledby="ax-n2-events">
          <h2 id="ax-n2-events" className="ax-n2-k is-gap">{isPast ? 'Past events' : 'Upcoming events'}</h2>
          <FilterPills label="Upcoming or past" options={WHEN_OPTIONS} value={when} onChange={setWhen} />
          <div className="ax-n2-tools">
            <label className="ax-n2-search" style={{ position: 'relative', display: 'flex' }}>
              <span className="sr-only">Search events</span>
              <Search size={15} aria-hidden="true" style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: 'var(--ax-faint)' }} />
              <input
                type="search"
                placeholder="Search events..."
                value={searchQ}
                onChange={(e) => setSearchQ(e.target.value)}
                className="ax-n2-input"
                style={{ width: '100%', paddingLeft: 34 }}
              />
            </label>
            <select
              value={filterType}
              onChange={(e) => setFilterType(e.target.value)}
              className="ax-n2-select"
              aria-label="Event category"
            >
              {EVENT_TYPES.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
            </select>
            <select
              value={filterFormat}
              onChange={(e) => setFilterFormat(e.target.value)}
              className="ax-n2-select"
              aria-label="Event format"
            >
              <option value="">All formats</option>
              {FORMATS.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
            </select>
            <input
              type="date"
              value={filterFrom}
              onChange={(e) => setFilterFrom(e.target.value)}
              className="ax-n2-input"
              aria-label="From date"
            />
            <input
              type="date"
              value={filterTo}
              onChange={(e) => setFilterTo(e.target.value)}
              className="ax-n2-input"
              aria-label="To date"
            />
          </div>

          {loading && offset === 0 ? (
            <EmptyNote>Loading events…</EmptyNote>
          ) : error ? (
            <p role="alert" className="ax-n2-alert">{error}</p>
          ) : events.length === 0 ? (
            <div>
              <EmptyNote>{eventsEmptyLine({ isPast, filtered: Boolean(hasEventFilters) })}</EmptyNote>
              {hasEventFilters && (
                <button
                  type="button"
                  onClick={() => { setFilterType(''); setFilterFormat(''); setFilterFrom(''); setFilterTo(''); setSearchQ(''); }}
                  className="ax-n2-textlink"
                >
                  Clear filters
                </button>
              )}
            </div>
          ) : (
            <>
              <ul className="ax-n2-list">
                {monthSections.map((section) => (
                  <li key={section.key}>
                    <div className="ax-n2-month">
                      <h3 className="ax-lbl-q ax-n2-month-t">{section.name}</h3>
                      <span className="ax-mono ax-n2-muted">
                        {section.items.length} {section.items.length === 1 ? 'event' : 'events'}
                      </span>
                    </div>
                    {section.items.map((ev) => <EventRow key={ev.id} ev={ev} isPast={isPast} />)}
                  </li>
                ))}
              </ul>
              {hasMore && (
                <div className="ax-n2-more">
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => setOffset((o) => o + PAGE_SIZE)}
                    className="ax-btn ax-btn-md ax-btn-quiet"
                  >
                    {loading ? 'Loading…' : 'Load more events'}
                  </button>
                </div>
              )}
            </>
          )}
        </section>
      </div>
    </SitePage>
  );
}
