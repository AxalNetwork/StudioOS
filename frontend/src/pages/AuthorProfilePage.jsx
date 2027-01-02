import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { articles as api } from '../lib/api';
import { reportError } from '../lib/log';
import SitePage from '../components/site/SitePage';
import NetworkSubNav from '../components/site/NetworkSubNav';
import { EmptyNote } from '../components/site/SiteBlocks';
import { dateParts } from '../lib/siteResources';
import './site/network.css';
import './site/author.css';

/**
 * An author's public page (D7012, board WS-05): the name, a link to the team,
 * then what they have published. The author's photo, headline, bio, company
 * and article count are not drawn (owner, 2026-11-27): the name only.
 *
 * Reachable at /authors/<id> and at /authors/<name slug>; the Worker names the
 * slug, and an id address is replaced by it so the bar shows the readable one.
 */

/** The header and the essays, for one author read. */
export function AuthorView({ author, items }) {
  return (
    <section className="ax-au-card" aria-labelledby="ax-au-name">
      <div className="ax-lbl">Author</div>
      <h1 id="ax-au-name" className="ax-nw-h1 ax-au-name">{author.name || 'Axal VC author'}</h1>
      <Link to="/team" className="ax-link ax-au-team">Meet the team →</Link>
      {items.length > 0 ? (
        <ul className="ax-au-list" aria-label="Published articles">
          {items.map((a) => {
            const date = dateParts(a.published_at, 'UTC')?.long;
            return (
              <li key={a.id}>
                <Link to={`/articles/${a.slug}`}><b>{a.title}</b>{date && <span className="ax-mono">{date}</span>}</Link>
              </li>
            );
          })}
        </ul>
      ) : <EmptyNote>Nothing published yet.</EmptyNote>}
    </section>
  );
}

export default function AuthorProfilePage() {
  const { userId: key = '' } = useParams();
  const navigate = useNavigate();
  const [state, setState] = useState({ status: 'loading', author: null, items: [] });

  useEffect(() => {
    // Arriving at the slug this page just redirected to: the data is already here.
    if (state.author && (key === state.author.slug || key === String(state.author.id))) return;
    let alive = true;
    setState({ status: 'loading', author: null, items: [] });
    api.authorProfile(key)
      .then((r) => {
        if (!alive) return;
        const author = r?.author || null;
        setState({ status: author ? 'ready' : 'missing', author, items: Array.isArray(r?.items) ? r.items : [] });
        if (author?.slug && key !== author.slug) navigate(`/authors/${author.slug}`, { replace: true });
      })
      .catch((e) => {
        if (!alive) return;
        if (e?.status !== 404) reportError('AuthorProfile:authorProfile', e);
        setState({ status: e?.status === 404 ? 'missing' : 'error', author: null, items: [] });
      });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const { status, author, items } = state;
  return (
    <SitePage title={author?.name || 'Author'} description={author?.name ? `Articles by ${author.name} on Axal VC.` : 'An author on Axal VC.'}>
      <NetworkSubNav />
      <div className="ax-wrap ax-nw ax-au">
        <Link to="/articles" className="ax-au-back">← All articles</Link>

        {status === 'loading' && <EmptyNote>Loading the author…</EmptyNote>}
        {status === 'missing' && (
          <EmptyNote>No author is published at this address. <Link to="/articles" className="ax-link">Browse the articles →</Link></EmptyNote>
        )}
        {status === 'error' && <EmptyNote>The author could not be loaded. Try again in a moment.</EmptyNote>}

        {status === 'ready' && author && <AuthorView author={author} items={items} />}
      </div>
    </SitePage>
  );
}
