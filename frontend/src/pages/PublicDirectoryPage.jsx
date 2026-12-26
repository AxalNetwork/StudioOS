import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { reportError } from '../lib/log';
import SitePage from '../components/site/SitePage';
import NetworkSubNav from '../components/site/NetworkSubNav';
import {
  ListEmpty, ListLoading, ListNoMatch, ListSearch, ListUnavailable, PillGroup,
} from '../components/site/ListStates';
import { specializationOf, specializationOptions } from '../lib/siteResources';
import { Unrecorded } from '../ui/Honesty';

/**
 * The public Directory (D679, #1553), drawn to WS-02 and WS-07 of
 * `design/incoming/public-site-network-lists/` (D7011, #7011).
 *
 * Every card is a listing `GET /api/public/partners` returns: active operating
 * partners an admin has listed. Nobody is typed into this page. A card shows
 * the name, the company and the specialization and nothing else; a blank one
 * reads "Not recorded". The card opens the partner's page, which is Members
 * only (D8958).
 *
 * The four states are different things (`components/site/ListStates.jsx`): a
 * failed read (503 `partners_unreadable`, D9793) is Unavailable and never "No
 * one is listed". Pills and search are drawn only once the directory is known
 * to list someone, so on an empty one the next step comes first.
 *
 * The pills are the first words of the specializations the loaded rows carry;
 * they narrow the rows already loaded. Search is the only filter the Worker
 * takes (D10479), and only the latest read is drawn: an earlier answer that
 * lands after a later search, a Clear or a Try again is dropped.
 */

export const DIRECTORY_LEDE = 'Operating partners are approved by Axal VC before they are listed. Members see full profiles.';
/** The operating partner's own way in (the "List your services" of `/for-service-partners`). */
export const LIST_SERVICES_HREF = '/register?lane=partner';

/** How long typing rests before it searches. */
const SEARCH_DELAY_MS = 300;

/** Said only when the read returned its first rows and there are more (D10479); otherwise no count is drawn. */
export function directoryCapLine(data) {
  const total = Number(data?.total);
  const cap = Number(data?.cap);
  if (!data?.capped || !Number.isFinite(total) || !Number.isFinite(cap)) return '';
  return `Showing the first ${cap.toLocaleString('en-US')} of ${total.toLocaleString('en-US')} listed. Search to find the rest.`;
}

/** One listing: name, company, specialization. */
export function PartnerCard({ p }) {
  const company = String(p.company || '').trim();
  const specialization = String(p.headline || '').trim();
  return (
    <li>
      <Link to={`/partners/${encodeURIComponent(p.slug)}`} className="ax-nl-card">
        <b>{p.name}</b>
        {company ? <span className="ax-nl-mu">{company}</span> : <Unrecorded reason="Company not recorded" />}
        {specialization ? <span className="ax-nl-card-s">{specialization}</span> : <Unrecorded reason="Specialization not recorded" />}
      </Link>
    </li>
  );
}

export default function PublicDirectoryPage() {
  const [data, setData] = useState(null);
  const [state, setState] = useState('loading');
  const [q, setQ] = useState('');
  const [applied, setApplied] = useState('');
  const [special, setSpecial] = useState('');
  // Whether the directory is known to list anyone: an unfiltered read says so
  // either way, and a search that finds someone says it does.
  const [listed, setListed] = useState(false);

  const latest = useRef(0);
  const timer = useRef(null);
  const searchBox = useRef(null);

  const load = (query) => {
    clearTimeout(timer.current);
    const seq = ++latest.current;
    setApplied(query);
    setState('loading');
    api.publicListPartners(query ? { q: query } : {})
      .then((d) => {
        if (seq !== latest.current) return;
        if (!Array.isArray(d?.partners)) throw new Error('the directory read answered no list');
        setData(d);
        if (!query || d.partners.length > 0) setListed(d.partners.length > 0);
        setState('loaded');
      })
      .catch((e) => {
        if (seq !== latest.current) return;
        reportError('PublicDirectoryPage:load', e);
        setState('unavailable');
      });
  };

  useEffect(() => { load(''); return () => { latest.current += 1; clearTimeout(timer.current); }; }, []);

  const search = (value) => {
    setQ(value);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => load(value.trim()), SEARCH_DELAY_MS);
  };
  const clear = () => {
    setQ('');
    setSpecial('');
    load('');
    searchBox.current?.focus();
  };

  const partners = useMemo(() => data?.partners || [], [data]);
  const options = useMemo(() => specializationOptions(partners), [partners]);
  // A pill the latest rows no longer carry falls back to All.
  const pill = options.some((o) => o.value === special) ? special : '';
  const shown = pill ? partners.filter((p) => specializationOf(p) === pill) : partners;
  const tools = listed || Boolean(q) || Boolean(applied);
  const capLine = state === 'loaded' ? directoryCapLine(data) : '';

  return (
    <SitePage title="Directory">
      <NetworkSubNav />
      <div className="ax-wrap ax-nl">
        <header className="ax-nl-head">
          <div className="ax-lbl">Directory</div>
          <h1 className="ax-nl-h1">Directory</h1>
          <p className="ax-nl-lede">{DIRECTORY_LEDE}</p>
        </header>

        {tools && (
          <div className="ax-nl-tools" data-testid="directory-tools">
            {options.length > 1 && <PillGroup label="Specialization" options={options} value={pill} onChange={setSpecial} />}
            <ListSearch
              ref={searchBox}
              label="Search the directory"
              placeholder="Search by name, company or specialization"
              value={q}
              onChange={search}
              onEnter={() => load(q.trim())}
            />
          </div>
        )}

        {state === 'loading' && <ListLoading label="Loading directory…" />}
        {state === 'unavailable' && <ListUnavailable onRetry={() => load(applied)} />}
        {state === 'loaded' && partners.length === 0 && (applied ? (
          <ListNoMatch
            title={`No listing matches “${applied}”.`}
            hint="Try fewer or different words, or clear the filters to see everyone listed."
            onClear={clear}
          />
        ) : (
          <ListEmpty
            title="No one is listed in the directory yet."
            action={{ label: 'List your services →', to: LIST_SERVICES_HREF }}
            also={{ label: 'Ask about the directory', to: '/contact?topic=directory' }}
          />
        ))}
        {state === 'loaded' && partners.length > 0 && (
          <>
            {capLine && <p className="ax-nl-note" data-testid="directory-cap">{capLine}</p>}
            <ul className="ax-nl-cards" aria-label="Listed partners">
              {shown.map((p) => <PartnerCard key={p.slug} p={p} />)}
            </ul>
          </>
        )}
      </div>
    </SitePage>
  );
}
