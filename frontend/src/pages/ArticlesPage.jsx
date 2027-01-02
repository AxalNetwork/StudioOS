import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Search, ChevronLeft, ChevronRight } from 'lucide-react';
import { articles as api, publications } from '../lib/api';
import { reportError } from '../lib/log';
import SitePage from '../components/site/SitePage';
import NetworkSubNav from '../components/site/NetworkSubNav';
import { FilterPills, EmptyNote } from '../components/site/SiteBlocks';
import { titleCase } from '../lib/absence';
import { articleFilterOptions, articleMeta, dateParts, initials, sectorLabel, tintFor } from '../lib/siteResources';
import {
  CHIP_KEYS, articleListHint, articleListMessage, articleListState, filterPhrase, focusAfterChipRemoval, offersShowAll, showsFilters,
} from '../lib/articleListState';
import { sectorHasArticle, splitFeatured } from '../lib/articleReading';
import './site/network.css';
import './site/articles.css';

/**
 * Articles — the public reading surface (D679, #1553), drawn to the canvas's
 * ARTICLES view: the Network sub-nav, the "Insight / Articles" header, the
 * filter pills and two-column cards.
 *
 * The pills are the live article taxonomy (`GET /api/articles/sectors`), the
 * field each article carries as `sector`; the canvas's categories are
 * examples. A sector no published article carries has no pill, and the one
 * featured essay is not repeated under Latest (D7012, boards WS-04 and WS-08).
 * Search, the author-role filter, the featured strip and pagination
 * are the page's own behaviour, kept. Authoring (drafts, the editor, "My
 * Articles") lives in the writing workspace at /articles/draft.
 *
 * #2333 — the one publications list. The HQ briefs (`admin_publications`) that
 * the retired `/insights` index listed are the Briefs section below the
 * articles; `/insights` forwards to `/articles` (#6999), and each brief still
 * opens at its share link, `/insights/public/:slug`.
 */

const ROLE_FILTERS = [
  { id: '', label: 'All authors' },
  { id: 'founder', label: 'Founders' },
  { id: 'investor', label: 'Investors' },
  { id: 'partner', label: 'Partners' },
  { id: 'advisor', label: 'Advisors' },
  { id: 'coach', label: 'Coaches' },
  { id: 'admin', label: 'Axal VC team' },
];

const PAGE_SIZE = 12;

/**
 * D8791 (#8791, canvas WS-11 to WS-17, D8791-p2) — the list's state for one
 * read. A zero result under a filter names the filters and offers the full
 * list in one action; a failed read says Unavailable with Try again; only an
 * unfiltered, successful, empty read says nothing is published. The polite
 * status repeats the note's first sentence once; loading says nothing.
 */
export function ArticleListStatus({ state, onShowAll, onRetry }) {
  const message = articleListMessage(state);
  const hint = articleListHint(state);
  const phrase = filterPhrase(state.filters);
  return (
    <>
      <p className="sr-only" role="status" aria-live="polite" data-testid="articles-status">{message}</p>
      {state.kind === 'loading' && (
        <div className="ax-art-grid" aria-busy="true" data-testid="articles-loading">
          <span className="sr-only">Loading articles</span>
          {[0, 1, 2].map((i) => (
            <div key={i} className="ax-card ax-art-card ax-art-skel" aria-hidden="true">
              <span className="ax-art-skel-l" style={{ width: '30%' }} />
              <span className="ax-art-skel-l" style={{ width: '78%' }} />
              <span className="ax-art-skel-l" style={{ width: '46%' }} />
            </div>
          ))}
        </div>
      )}
      {state.kind === 'no-match' && (
        <div className="ax-art-note" data-testid="articles-no-match">
          <span className="ax-art-note-g" aria-hidden="true">–</span>
          <div className="ax-art-note-b">
            <p className="ax-art-note-t">No articles match <b>{phrase}</b>.</p>
            <p className="ax-art-note-s">{hint}</p>
            {onShowAll && (
              <div className="ax-art-note-a">
                <button type="button" onClick={onShowAll} className="ax-btn ax-btn-md ax-btn-primary" data-testid="articles-show-all">
                  Show all articles
                </button>
              </div>
            )}
          </div>
        </div>
      )}
      {state.kind === 'empty' && (
        <div className="ax-art-note" data-testid="articles-empty">
          <span className="ax-art-note-g" aria-hidden="true">–</span>
          <div className="ax-art-note-b">
            <p className="ax-art-note-t">{message}</p>
            <div className="ax-art-note-a">
              <Link to="/newsletter" className="ax-btn ax-btn-md ax-btn-primary">Get new essays by email →</Link>
            </div>
          </div>
        </div>
      )}
      {state.kind === 'unreadable' && (
        <div className="ax-art-note is-ua" data-testid="articles-unavailable">
          <span className="ax-art-note-g" aria-hidden="true">⊘</span>
          <div className="ax-art-note-b">
            <p className="ax-art-note-t"><b>Unavailable.</b> The articles could not be read.</p>
            <p className="ax-art-note-s">{hint}</p>
            <div className="ax-art-note-a">
              {onRetry && (
                <button type="button" onClick={onRetry} className="ax-btn ax-btn-md ax-btn-quiet" data-testid="articles-retry">Try again</button>
              )}
              {offersShowAll(state) && onShowAll && (
                <button type="button" onClick={onShowAll} className="ax-art-link" data-testid="articles-show-all">Show all articles</button>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}

/**
 * WS-11 and WS-13 — the Filtered by bar: one removable chip per applied
 * filter, in the order sector, author, search, and Show all articles in the
 * bar while the filtered read has rows (the note carries it otherwise).
 */
export function AppliedFilters({ state, onRemove, onShowAll }) {
  if (!state.filtered || state.kind === 'empty') return null;
  return (
    <div className="ax-art-applied" role="group" aria-label="Applied filters" data-testid="articles-applied">
      <span className="ax-art-applied-k">Filtered by</span>
      {state.filters.map((f, i) => (
        <button
          key={f.kind}
          type="button"
          className="ax-art-chip"
          data-chip-index={i}
          aria-label={`Remove filter ${CHIP_KEYS[f.kind]}: ${String(f.label).replace(/[“”]/g, '')}`}
          onClick={() => onRemove(f.kind, i)}
        >
          <span className="ax-art-chip-k">{CHIP_KEYS[f.kind]}</span>
          <span className="ax-art-chip-v">{f.label}</span>
          <span className="ax-art-chip-x" aria-hidden="true">×</span>
        </button>
      ))}
      {state.kind === 'list' && onShowAll && (
        <button type="button" onClick={onShowAll} className="ax-art-link ax-art-applied-all" data-testid="articles-bar-show-all">Show all articles</button>
      )}
    </div>
  );
}

/** One card: category, date and read time, title, excerpt, author, Read →. */
export function ArticleCard({ a, category, categoryIsKey = false }) {
  const meta = articleMeta(a);
  const excerpt = a.excerpt || a.subtitle;
  return (
    <article className="ax-card ax-art-card">
      <div className="ax-art-body">
        <div className="ax-art-top">
          {category && <span className={`ax-chip${categoryIsKey ? ' ax-art-key' : ''}`}>{category}</span>}
          {meta && <span className="ax-mono ax-art-date">{meta}</span>}
        </div>
        <h3 className="ax-art-t"><Link to={`/articles/${a.slug}`}>{a.title}</Link></h3>
        {excerpt && <p className="ax-art-x">{excerpt}</p>}
      </div>
      <div className="ax-art-foot">
        {a.author && (
          <span className="ax-nw-av ax-nw-av-sm" style={{ background: tintFor(a.author_user_id ?? a.author) }} aria-hidden="true">
            {initials(a.author)}
          </span>
        )}
        {a.author && (a.author_user_id
          ? <Link to={`/authors/${a.author_user_id}`} className="ax-art-author">{a.author}</Link>
          : <span className="ax-art-author">{a.author}</span>)}
        <span className="ax-art-read" aria-hidden="true">Read →</span>
      </div>
    </article>
  );
}

/** WS-04: the one featured essay, with its cover when it has one. */
export function FeaturedEssay({ a, category, categoryIsKey = false }) {
  const [noCover, setNoCover] = useState(false);
  const date = dateParts(a.published_at, 'UTC')?.long;
  return (
    <article className="ax-card ax-art-card ax-art-feat" data-testid="articles-featured">
      {a.cover_url && !noCover && <img className="ax-art-feat-img" src={a.cover_url} alt="" onError={() => setNoCover(true)} />}
      <div className="ax-art-feat-b">
        {category && <span className={`ax-chip${categoryIsKey ? ' ax-art-key' : ''}`}>{category}</span>}
        <h3 className="ax-art-feat-t ax-art-t"><Link to={`/articles/${a.slug}`}>{a.title}</Link></h3>
        <p className="ax-art-feat-m">
          {a.author && (a.author_user_id ? <Link to={`/authors/${a.author_user_id}`} className="ax-art-author">{a.author}</Link> : <span>{a.author}</span>)}
          {a.author && date && ' · '}
          {date && <span className="ax-mono">{date}</span>}
        </p>
        <span className="ax-art-read ax-art-feat-r" aria-hidden="true">Read the essay →</span>
      </div>
    </article>
  );
}

// The public feed of everyone's published articles, with search, the live
// sector pills, the author-role filter, a featured strip and pagination.
function BrowseArticles() {
  const [items, setItems] = useState([]);
  const [featuredItem, setFeaturedItem] = useState(null);
  const [total, setTotal] = useState(0);
  const [sectors, setSectors] = useState([]);
  // WS-15D: the sectors read can fail on its own; All stays and the list still works.
  const [sectorsFailed, setSectorsFailed] = useState(false);
  // WS-14A: where focus goes once a removed chip's re-render lands.
  const [pendingFocus, setPendingFocus] = useState(null);
  const [sector, setSector] = useState('');
  const [role, setRole] = useState('');
  const [page, setPage] = useState(0);
  const [search, setSearch] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const pillsRef = useRef(null);
  const appliedRef = useRef(null);

  // Debounce search so we don't fire on every keystroke.
  useEffect(() => {
    const t = setTimeout(() => { setDebouncedQ(search.trim()); setPage(0); }, 300);
    return () => clearTimeout(t);
  }, [search]);

  // Reset pagination when filters change.
  useEffect(() => { setPage(0); }, [sector, role]);

  const load = useCallback(async () => {
    setLoading(true);
    setFailed(false);
    try {
      const params = {
        limit: PAGE_SIZE,
        offset: page * PAGE_SIZE,
        sector: sector || undefined,
        role: role || undefined,
        q: debouncedQ || undefined,
      };
      const r = await api.list(params);
      setItems(r.items || []);
      setTotal(r.total || 0);
    } catch (e) {
      reportError('Articles:list', e);
      setFailed(true);
      setItems([]);
      setTotal(0);
    } finally {
      setLoading(false);
    }
  }, [sector, role, debouncedQ, page]);

  // Featured strip — only visible on page 1 with no active search/filter
  // so the editorial picks don't compete with the user's intent.
  const showFeatured = page === 0 && !debouncedQ && !sector && !role;
  useEffect(() => {
    if (!showFeatured) { setFeaturedItem(null); return undefined; }
    let alive = true;
    api.list({ featured: 1, limit: 1 })
      .then((r) => { if (alive) setFeaturedItem(r.items?.[0] ?? null); })
      .catch((e) => { reportError('Articles:featured', e); if (alive) setFeaturedItem(null); });
    return () => { alive = false; };
  }, [showFeatured]);

  const loadSectors = useCallback(() => {
    setSectorsFailed(false);
    api.sectors()
      .then((r) => setSectors(r.sectors || []))
      .catch((e) => { reportError('Articles:sectors', e); setSectorsFailed(true); });
  }, []);
  useEffect(() => { loadSectors(); }, [loadSectors]);
  useEffect(() => { load(); }, [load]);

  const totalPages = useMemo(() => Math.max(1, Math.ceil(total / PAGE_SIZE)), [total]);
  // WS-04: only sectors with a published article; the one in use keeps its pill.
  const pills = useMemo(() => articleFilterOptions(sectors).filter((o) => o.value === sector || sectorHasArticle(sectors, o.value)), [sectors, sector]);
  const category = (key) => sectorLabel(sectors, key);
  // WS-15D: a sector key the taxonomy does not list shows the key itself, once the taxonomy has been read.
  const unknownKey = (key) => Boolean(key) && sectors.length > 0 && !sectors.some((s) => s && s.key === key);
  const cardCategory = (key) => (unknownKey(key) ? key : category(key));
  const { featured, latest } = splitFeatured(showFeatured ? featuredItem : null, items);
  const featuredShown = Boolean(featured);
  const listState = articleListState({ loading, failed, items, total, sector, role, q: debouncedQ, sectors, roles: ROLE_FILTERS });

  const focusAll = () => {
    const all = pillsRef.current?.querySelector('button[aria-pressed]');
    if (all && typeof all.focus === 'function') all.focus();
  };

  // One action back to the full list: every filter cleared, the search box
  // emptied, page one, and focus kept in the filters on the "All" pill.
  const showAll = () => {
    setSector('');
    setRole('');
    setSearch('');
    setDebouncedQ('');
    setPage(0);
    const all = pillsRef.current?.querySelector('button[aria-pressed]');
    if (all && typeof all.focus === 'function') all.focus();
  };

  // WS-14A: × removes one filter; focus moves to the next chip, else the
  // previous one, else All, as Show all does.
  const removeFilter = (kind, index) => {
    if (kind === 'sector') setSector('');
    else if (kind === 'author') setRole('');
    else { setSearch(''); setDebouncedQ(''); }
    setPage(0);
    setPendingFocus(focusAfterChipRemoval(listState.filters, index));
  };
  useEffect(() => {
    if (pendingFocus === null) return;
    if (pendingFocus === 'all') focusAll();
    else {
      const chip = appliedRef.current?.querySelector(`[data-chip-index="${pendingFocus}"]`);
      if (chip && typeof chip.focus === 'function') chip.focus();
    }
    setPendingFocus(null);
  }, [pendingFocus]);

  const filtersShown = showsFilters(listState);
  // The heading goes with the rows: when the featured essay is the only one, there is no Latest.
  const latestTitled = featuredShown && (listState.kind !== 'list' || latest.length > 0);

  return (
    <>
      {filtersShown && (
        <>
          <div className="ax-art-pills" ref={pillsRef}>
            {sectorsFailed ? (
              <FilterPills options={[{ value: '', label: 'All' }]} value={sector} onChange={setSector} label="Article categories" tick>
                <span className="ax-art-secua" data-testid="articles-sectors-unavailable">
                  <span aria-hidden="true">⊘ </span>Sectors unavailable
                  <button type="button" className="ax-art-link" onClick={loadSectors}>Try again</button>
                </span>
              </FilterPills>
            ) : (
              <FilterPills options={pills} value={sector} onChange={setSector} label="Article categories" tick />
            )}
          </div>
          <div className="ax-nw-tools">
            <div className="ax-nw-search">
              <Search size={15} aria-hidden="true" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search articles…"
                aria-label="Search articles"
                className="ax-nw-input"
              />
            </div>
            <select value={role} onChange={(e) => setRole(e.target.value)} aria-label="Author" className="ax-nw-select">
              {ROLE_FILTERS.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
            </select>
          </div>
          <div ref={appliedRef}>
            <AppliedFilters state={listState} onRemove={removeFilter} onShowAll={showAll} />
          </div>
        </>
      )}

      {featuredShown && filtersShown && (
        <section aria-labelledby="ax-art-featured-h">
          <h2 id="ax-art-featured-h" className="ax-lbl-q ax-nw-panel-k ax-art-k">Featured</h2>
          <FeaturedEssay a={featured} category={cardCategory(featured.sector)} categoryIsKey={unknownKey(featured.sector)} />
        </section>
      )}

      <section aria-labelledby={latestTitled ? 'ax-art-latest-h' : undefined}>
        {latestTitled && <h2 id="ax-art-latest-h" className="ax-lbl-q ax-nw-panel-k ax-art-k">Latest</h2>}
        <ArticleListStatus state={listState} onShowAll={showAll} onRetry={load} />
        {listState.kind === 'list' && (
          <>
            <div className="ax-art-grid ax-art-latest">
              {latest.map((a) => <ArticleCard key={a.id} a={a} category={cardCategory(a.sector)} categoryIsKey={unknownKey(a.sector)} />)}
            </div>
            {totalPages > 1 && (
              <div className="ax-nw-pager">
                <button
                  type="button"
                  onClick={() => setPage((p) => Math.max(0, p - 1))}
                  disabled={page === 0}
                  className="ax-btn ax-btn-sm ax-btn-quiet"
                >
                  <ChevronLeft size={15} aria-hidden="true" /> Previous
                </button>
                <span>Page {page + 1} of {totalPages}</span>
                <button
                  type="button"
                  onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
                  disabled={page >= totalPages - 1}
                  className="ax-btn ax-btn-sm ax-btn-quiet"
                >
                  Next <ChevronRight size={15} aria-hidden="true" />
                </button>
              </div>
            )}
          </>
        )}
      </section>
    </>
  );
}

function formatBriefDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}

// The HQ briefs, each opening at its public share link. A failed read says so:
// "none" would be a claim the page cannot make.
export function Briefs() {
  const [items, setItems] = useState(null);
  const [failed, setFailed] = useState(false);
  const { hash } = useLocation();
  useEffect(() => {
    let cancelled = false;
    publications.publicList()
      .then((d) => { if (!cancelled) setItems(Array.isArray(d?.publications) ? d.publications : []); })
      .catch((e) => {
        reportError('Articles:briefs', e);
        if (!cancelled) { setFailed(true); setItems([]); }
      });
    return () => { cancelled = true; };
  }, []);
  // An old `/articles#briefs` link still scrolls to the shelf once it is drawn.
  useEffect(() => {
    if (hash === '#briefs' && items) document.getElementById('briefs')?.scrollIntoView?.();
  }, [hash, items]);

  return <BriefsView items={items} failed={failed} />;
}

/**
 * The Briefs section for one read: `items` null while loading. #6999: with no published brief (or
 * still loading) the shelf and its heading are not drawn; a failed read still says so.
 */
export function BriefsView({ items, failed = false }) {
  if (!failed && (items === null || items.length === 0)) return null;
  return (
    <section id="briefs" aria-labelledby="ax-art-briefs-h" data-testid="articles-briefs">
      <h2 id="ax-art-briefs-h" className="ax-lbl-q ax-nw-panel-k ax-art-k">Briefs</h2>
      {failed ? (
        <EmptyNote>Unreadable: the briefs could not be read, so this is not a claim that there are none.</EmptyNote>
      ) : (
        <div className="ax-art-grid">
          {items.map((p) => {
            const meta = [p.section ? titleCase(p.section) : '', formatBriefDate(p.published_at)].filter(Boolean).join(' · ');
            return (
              <article key={p.slug} className="ax-card ax-art-card">
                <div className="ax-art-body">
                  <div className="ax-art-top">
                    <span className="ax-chip">Brief</span>
                    {meta && <span className="ax-mono ax-art-date">{meta}</span>}
                  </div>
                  <h3 className="ax-art-t"><Link to={`/insights/public/${encodeURIComponent(p.slug)}`}>{p.title}</Link></h3>
                  {p.subtitle && <p className="ax-art-x">{p.subtitle}</p>}
                </div>
                <div className="ax-art-foot">
                  <span className="ax-art-author">Axal VC</span>
                  <span className="ax-art-read" aria-hidden="true">Read →</span>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}

export default function ArticlesPage() {
  return (
    <SitePage title="Articles">
      <NetworkSubNav />
      <div className="ax-wrap ax-nw">
        <div className="ax-lbl-q ax-nw-eyebrow">Insight</div>
        <h1 className="ax-nw-h1">Articles</h1>
        <p className="ax-nw-lede">
          Writing on company formation, pre-seed underwriting, and what we learn from running cohorts. Published as we learn it, not on a content calendar.
        </p>
        <BrowseArticles />
        <Briefs />
      </div>
    </SitePage>
  );
}
