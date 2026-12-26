/**
 * `/circles` — Communities & Circles (D679, #1553), drawn to WS-03 and WS-06
 * of `design/incoming/public-site-network-lists/` (D7011, #7011).
 *
 * The rows are the published circles from `GET /api/public/circles`, which an
 * admin authors at /admin/circles. A row names the circle and its topic and
 * links "Register interest →" to the contact form's Circle topic (#6987).
 * Nothing the row does not store is drawn, and no count is.
 *
 * The four states are different things (`components/site/ListStates.jsx`): a
 * failed read is Unavailable and never "No circles are published yet." (#9194).
 * The filters are drawn only when there are circles to filter.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import SitePage from '../components/site/SitePage';
import NetworkSubNav from '../components/site/NetworkSubNav';
import {
  ListEmpty, ListLoading, ListNoMatch, ListSearch, ListUnavailable, PillGroup,
} from '../components/site/ListStates';
import { CIRCLE_TYPES, CIRCLE_TYPE_LABEL, ACCESS_TYPES } from '../data/network';
import { circlesPublic } from '../lib/api';
import { reportError } from '../lib/log';
import { CIRCLES_COPY } from '../lib/siteNetwork2';
import { Unrecorded } from '../ui/Honesty';

const TYPE_FILTERS = [{ value: '', label: 'All' }, ...CIRCLE_TYPES.map((t) => ({ value: t.id, label: t.short }))];
const ACCESS_FILTERS = [{ id: '', label: 'All access' }, ...ACCESS_TYPES];

/**
 * Where every circle way in goes: the contact form's Circle topic (#6987),
 * whose enquiries reach the network desk. Registration read neither the
 * intent nor the circle the old link sent it, so the link carried nothing.
 */
export const CIRCLE_INTEREST_HREF = '/contact?topic=circle';

/** What a circle is about: its own theme, or its type. Null when the row has neither. */
export const circleTopic = (c) => c?.theme || CIRCLE_TYPE_LABEL[c?.type] || c?.type || null;

/** One circle: its name, its topic, and the way in. */
export function CircleRow({ c }) {
  const topic = circleTopic(c);
  const where = [c.region, c.access === 'private' ? 'Invite-only' : null].filter(Boolean).join(' · ');
  return (
    <div className="ax-nl-row">
      <div className="ax-nl-row-main">
        <h2 className="ax-nl-row-t">{c.name}</h2>
        <span className="ax-nl-mu"> · {topic || <Unrecorded reason="Topic not recorded" />}{where && ` · ${where}`}</span>
        {c.tagline && <span className="ax-nl-row-d">{c.tagline}</span>}
      </div>
      <Link to={CIRCLE_INTEREST_HREF} className="ax-nl-link" aria-label={`Register interest: ${c.name}`}>Register interest →</Link>
    </div>
  );
}

export default function CirclesPage() {
  const [circles, setCircles] = useState([]);
  const [state, setState] = useState('loading');
  const [attempt, setAttempt] = useState(0);
  const [search, setSearch] = useState('');
  const [type, setType] = useState('');
  const [access, setAccess] = useState('');
  const [region, setRegion] = useState('');
  const searchBox = useRef(null);

  useEffect(() => {
    let alive = true;
    setState('loading');
    circlesPublic.list()
      .then((res) => {
        if (!Array.isArray(res?.circles)) throw new Error('the circles read answered no list');
        if (!alive) return;
        setCircles(res.circles);
        setState('loaded');
      })
      .catch((e) => {
        if (!alive) return;
        reportError('CirclesPage:load', e);
        setCircles([]);
        setState('unavailable');
      });
    return () => { alive = false; };
  }, [attempt]);

  const regions = useMemo(() => {
    const set = new Set(circles.map((c) => c.region).filter(Boolean));
    return Array.from(set).sort();
  }, [circles]);

  // The Worker already orders the feed featured first, then by the admin's
  // sort order, so the list keeps that order rather than re-sorting it.
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return circles.filter((c) => {
      if (type && c.type !== type) return false;
      if (access && c.access !== access) return false;
      if (region && c.region !== region) return false;
      if (q) {
        const hay = `${c.name} ${c.tagline || ''} ${c.theme || ''} ${(c.tags || []).join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [circles, search, type, access, region]);

  const clear = () => {
    setSearch(''); setType(''); setAccess(''); setRegion('');
    searchBox.current?.focus();
  };

  return (
    <SitePage title={CIRCLES_COPY.title}>
      <NetworkSubNav />
      <div className="ax-wrap ax-nl">
        <header className="ax-nl-head">
          <div className="ax-lbl">{CIRCLES_COPY.eyebrow}</div>
          <h1 className="ax-nl-h1">{CIRCLES_COPY.title}</h1>
          <p className="ax-nl-lede">{CIRCLES_COPY.lede}</p>
        </header>

        {state === 'loading' && <ListLoading label="Loading circles…" />}
        {state === 'unavailable' && <ListUnavailable onRetry={() => setAttempt((n) => n + 1)} />}
        {state === 'loaded' && circles.length === 0 && (
          <ListEmpty
            title="No circles are published yet."
            action={{ label: 'Register interest in a circle →', to: CIRCLE_INTEREST_HREF }}
          />
        )}
        {state === 'loaded' && circles.length > 0 && (
          <>
            <PillGroup label="Circle type" options={TYPE_FILTERS} value={type} onChange={setType} />
            <div className="ax-nl-more-tools" data-testid="circles-tools">
              <ListSearch ref={searchBox} label="Search circles" placeholder="Search by name, theme or tag" value={search} onChange={setSearch} />
              <select value={access} onChange={(e) => setAccess(e.target.value)} className="ax-nl-select" aria-label="Filter by access">
                {ACCESS_FILTERS.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
              </select>
              {regions.length > 0 && (
                <select value={region} onChange={(e) => setRegion(e.target.value)} className="ax-nl-select" aria-label="Filter by region">
                  <option value="">All regions</option>
                  {regions.map((r) => <option key={r} value={r}>{r}</option>)}
                </select>
              )}
            </div>
            {filtered.length === 0 ? (
              <ListNoMatch title="No circles match these filters." hint="Try fewer filters, or clear them to see every circle." onClear={clear} />
            ) : (
              <ul className="ax-nl-rows" aria-label="Circles">
                {filtered.map((c) => <li key={c.id}><CircleRow c={c} /></li>)}
              </ul>
            )}
          </>
        )}
      </div>
    </SitePage>
  );
}
