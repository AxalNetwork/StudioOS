import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import SitePage from '../components/site/SitePage';
import { ButtonLink } from '../components/site/SiteBlocks';
import { DataState, Unrecorded } from '../ui/Honesty';
import { IP_OWNER, OPERATOR } from '../lib/legalNotice';
import {
  TEAM_CONTACT_PATH, TEAM_ESSAY, TEAM_ESSAY_TITLE, TEAM_HERO, TEAM_UNAVAILABLE, teamMember,
} from '../lib/siteFirm';
import { reportError } from '../lib/log';
import './site/firm.css';

const API_BASE = (import.meta.env.VITE_API_URL || '/api').replace(/\/$/, '');

/**
 * The Team page, `/team`: boards WEB-02 (1440), WEB-04 (failed read, no
 * member), WEB-06 (390) and WEB-08 (768) of the Public Site Firm, Team and
 * Contact canvas (D6982), built by #7013 (D7013), on `SitePage` with the
 * site's tokens and its Brief block.
 *
 * People come first: every published member from `GET /api/public/team`, each
 * with the record's own title, short biography, photo and LinkedIn. A blank
 * field says Not recorded. A failed read says Unavailable with Try again, and
 * the rest of the page still shows; with no published member the section is
 * absent. Then the firm card (the two companies, from `lib/legalNotice.js`),
 * then the essay with its first paragraph shown and the rest behind Read more.
 * `firm_team_7013.test.mjs` pins it.
 */
export default function TeamPage() {
  const [read, setRead] = useState({ state: 'loading', members: [] });
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  useEffect(() => {
    let cancelled = false;
    setRead({ state: 'loading', members: [] });
    fetch(`${API_BASE}/public/team`)
      .then((r) => {
        if (!r.ok) throw new Error(`team_fetch_${r.status}`);
        return r.json();
      })
      .then((data) => {
        if (cancelled) return;
        if (!data || !Array.isArray(data.members)) throw new Error('team_fetch_shape');
        setRead({ state: 'value', members: data.members.map(teamMember).filter((m) => m.name) });
      })
      .catch((err) => {
        if (cancelled) return;
        reportError('team_page_fetch_failed', err);
        setRead({ state: 'unavailable', members: [] });
      });
    return () => { cancelled = true; };
  }, [attempt]);

  return (
    <SitePage title="Team">
      <section className="fx-phero" aria-labelledby="fx-team-h">
        <div className="ax-wrap fx-phero-in">
          <h1 id="fx-team-h" className="ax-h1 ax-h1-page fx-team-h1">{TEAM_HERO.title}</h1>
          <p className="ax-phero-copy fx-lede">{TEAM_HERO.copy}</p>
        </div>
      </section>

      <Members read={read} onRetry={retry} />

      <section className="ax-band" aria-labelledby="fx-ent-h">
        <div className="ax-wrap fx-entsec">
          <div className="ax-card fx-ent">
            <h2 id="fx-ent-h" className="fx-ent-h">The firm</h2>
            <p className="fx-ent-p">{OPERATOR} operates the platform. {IP_OWNER} owns the brand and platform IP.</p>
            <Link to="/privacy" className="ax-link fx-ent-l">How the entities handle your information →</Link>
          </div>
        </div>
      </section>

      <Essay />

      <section aria-label="Contact the team">
        <div className="ax-wrap fx-next fx-next-end">
          <ButtonLink to={TEAM_CONTACT_PATH}>Contact the team →</ButtonLink>
        </div>
      </section>
    </SitePage>
  );
}

/** The member section: cards, a skeleton while reading, Unavailable on a failed read, nothing when none is published. */
function Members({ read, onRetry }) {
  if (read.state === 'value' && read.members.length === 0) return null;
  let inner;
  if (read.state === 'unavailable') {
    inner = (
      <div className="fx-ua" data-testid="team-unavailable">
        <DataState state="unavailable" claim={TEAM_UNAVAILABLE} onRetry={onRetry} retryLabel="Try again" size="block" />
      </div>
    );
  } else if (read.state === 'loading') {
    inner = (
      <ul className="fx-mems" aria-busy="true" aria-label="Loading the team">
        {[0, 1, 2].map((i) => (
          <li key={i} className="ax-card fx-mem" aria-hidden="true">
            <div className="fx-mem-top">
              <div className="fx-photo is-sk" />
              <div className="fx-mem-id"><span className="fx-sk" style={{ width: 120 }} /><span className="fx-sk" style={{ width: 80, marginTop: 10 }} /></div>
            </div>
            <span className="fx-sk" style={{ width: '90%', marginTop: 4 }} />
            <span className="fx-sk" style={{ width: '70%' }} />
          </li>
        ))}
      </ul>
    );
  } else {
    inner = <ul className="fx-mems">{read.members.map((m) => <MemberCard key={m.key} m={m} />)}</ul>;
  }
  return <section aria-label="Team members"><div className="ax-wrap fx-memsec">{inner}</div></section>;
}

function MemberCard({ m }) {
  const [photoFailed, setPhotoFailed] = useState(false);
  const showPhoto = m.photo && !photoFailed;
  return (
    <li className="ax-card fx-mem" data-testid="team-member">
      <div className="fx-mem-top">
        {showPhoto
          ? <img className="fx-photo" src={m.photo} alt={m.name} loading="lazy" onError={() => setPhotoFailed(true)} />
          : <div className="fx-photo" aria-hidden="true" />}
        <div className="fx-mem-id">
          <h3 className="fx-mem-n">{m.name}</h3>
          {m.title ? <p className="fx-mem-t">{m.title}</p> : <p className="fx-mem-t is-nr">Title: <Unrecorded /></p>}
        </div>
      </div>
      {m.bio
        ? <p className="fx-mem-bio">{m.bio}</p>
        : <p className="fx-mem-bio is-nr">Biography: <Unrecorded /></p>}
      {m.linkedin
        ? (
          <a className="fx-li" href={m.linkedin} target="_blank" rel="noopener noreferrer" aria-label={`${m.name} on LinkedIn (opens in a new tab)`}>
            <img src="/site/linkedin-in-blue.png" alt="" width="16" height="16" />LinkedIn
          </a>
        )
        : <p className="fx-li is-nr">LinkedIn: <Unrecorded /></p>}
    </li>
  );
}

function Essay() {
  const [open, setOpen] = useState(false);
  const [first, ...rest] = TEAM_ESSAY;
  return (
    <section aria-labelledby="fx-es-h">
      <div className="ax-wrap fx-essay"><div className="fx-essay-in">
        <h2 id="fx-es-h" className="ax-h2">{TEAM_ESSAY_TITLE}</h2>
        <p className="fx-es-1">{first}</p>
        <div id="fx-es-rest" hidden={!open}>
          {rest.map((p) => <p key={p.slice(0, 32)} className="fx-es-p">{p}</p>)}
        </div>
        <button type="button" className="fx-more" aria-expanded={open} aria-controls="fx-es-rest" onClick={() => setOpen((o) => !o)}>
          {open ? 'Show less' : 'Read more'} <span aria-hidden="true">{open ? '▴' : '▾'}</span>
        </button>
      </div></div>
    </section>
  );
}
