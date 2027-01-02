/**
 * `/jobs` — Jobs (D679, #1553), drawn to WS-03 and WS-06 of
 * `design/incoming/public-site-network-lists/` (D7011, #7011).
 *
 * The rows are the public job feed (`GET /api/public/jobs`): roles a founder
 * posted against their company and an admin approved. The pills are the
 * posting's own `employment_type`; search, level and remote sit beside them.
 *
 * The four states are different things (`components/site/ListStates.jsx`): a
 * failed read is Unavailable and never "No roles are open right now." The
 * filters are drawn only once the feed is known to hold a role, or while one
 * is set. With no role open, posting one is the page's one action; with roles
 * open, the band under them offers it.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import SitePage from '../../components/site/SitePage';
import NetworkSubNav from '../../components/site/NetworkSubNav';
import {
  ListEmpty, ListLoading, ListNoMatch, ListSearch, ListUnavailable, PillGroup,
} from '../../components/site/ListStates';
import { jobsPublic } from '../../lib/api';
import { reportError } from '../../lib/log';
import { useAuth } from '../../hooks/useAuthSync';
import {
  JOBS_COPY, JOB_TYPE_FILTERS, EMPLOYMENT_LABELS, SENIORITY_LABELS, jobGeo,
} from '../../lib/siteNetwork2';
import '../site/network2.css';

/**
 * #10389 (D10389): one page of the public feed. The Worker's default and the
 * size of each "Show more" step; the Worker caps a page at 100.
 */
export const JOBS_PAGE_SIZE = 20;

/** "1 open role" / "21 open roles", from the feed's `total`, never from the rows loaded. */
export function rolesCountLine(total) {
  if (!Number.isFinite(total)) return '';
  return `${total} open ${total === 1 ? 'role' : 'roles'}`;
}

/** Appends a page to the rows shown, keeping the first copy of a posting that moved between pages. */
export function appendPage(shown, page) {
  const seen = new Set(shown.map((j) => j.id));
  return [...shown, ...page.filter((j) => !seen.has(j.id))];
}

/** Where "Post a role" goes: the job editor, behind sign-in (the founder workspace's own "Post a role"). */
export const POST_ROLE_HREF = '/jobs/new';

/**
 * #6999: the posting action, on an empty list and in the band. Signed out, it says it needs sign-in and returns to the editor after it
 * (`next` is a same-origin path); signed in, it opens the editor.
 */
export function postRoleAction(user) {
  return user
    ? { label: 'Post a role →', href: POST_ROLE_HREF }
    : { label: 'Sign in to post a role →', href: `/login?next=${encodeURIComponent(POST_ROLE_HREF)}` };
}

/** One role: title, company and place, then its type and level. The whole row opens the role. */
export function JobRow({ job }) {
  const line = [job.startup_name, jobGeo(job)].filter(Boolean).join(' · ');
  const kind = [EMPLOYMENT_LABELS[job.employment_type] || job.employment_type, SENIORITY_LABELS[job.seniority]].filter(Boolean).join(' · ');
  return (
    <Link to={`/jobs/${job.slug}`} className="ax-nl-row">
      <div className="ax-nl-row-main">
        <h2 className="ax-nl-row-t">{job.title}</h2>
        {line && <span className="ax-nl-mu"> · {line}</span>}
        {kind && <span className="ax-nl-row-d">{kind}</span>}
      </div>
      <span className="ax-nl-link">View role →</span>
    </Link>
  );
}

export default function PublicJobsPage() {
  const { user } = useAuth() || {};
  const postRole = postRoleAction(user);
  const [jobs, setJobs] = useState([]);
  const [total, setTotal] = useState(null);
  const [state, setState] = useState('loading');
  const [loadingMore, setLoadingMore] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [moreError, setMoreError] = useState('');
  const [q, setQ] = useState('');
  const [employmentType, setEmploymentType] = useState('');
  const [seniority, setSeniority] = useState('');
  const [remoteOnly, setRemoteOnly] = useState(false);
  // Whether the feed is known to hold a role: an unfiltered read says so either
  // way, and a filtered one that finds a role says it does.
  const [open, setOpen] = useState(false);
  // Whether the rows on the page answer a filtered read: the empty line belongs to that read, not to filters changed since.
  const [filtered, setFiltered] = useState(false);
  const searchBox = useRef(null);
  // #10389: every request takes a number; only the newest one may change the
  // list, the count or the loading and error lines. A slow answer for an
  // earlier search or filter, or a "Show more" sent before the filter changed,
  // is dropped.
  const latest = useRef(0);

  const filters = useCallback(() => ({
    q: q.trim() || undefined,
    employment_type: employmentType || undefined,
    seniority: seniority || undefined,
    remote: remoteOnly || undefined,
  }), [q, employmentType, seniority, remoteOnly]);
  const hasFilters = Boolean(q.trim() || employmentType || seniority || remoteOnly);

  useEffect(() => {
    const seq = ++latest.current;
    const load = async () => {
      setState('loading');
      setLoadingMore(false);
      setMoreError('');
      try {
        const res = await jobsPublic.list({ ...filters(), limit: JOBS_PAGE_SIZE, offset: 0 });
        if (seq !== latest.current) return;
        if (!Array.isArray(res?.jobs)) throw new Error('the jobs read answered no list');
        setJobs(res.jobs);
        setTotal(Number.isFinite(res.total) ? res.total : null);
        if (!hasFilters || res.jobs.length > 0) setOpen(res.jobs.length > 0);
        setFiltered(hasFilters);
        setState('loaded');
      } catch (e) {
        if (seq !== latest.current) return;
        setJobs([]);
        setTotal(null);
        setState('unavailable');
        reportError('PublicJobsPage:load', e);
      }
    };
    // Debounce the free-text search; filters apply immediately. A change
    // always starts again from the first page.
    const t = setTimeout(load, q ? 300 : 0);
    return () => { clearTimeout(t); };
  }, [filters, q, hasFilters, attempt]);

  const showMore = async () => {
    const seq = ++latest.current;
    setLoadingMore(true);
    setMoreError('');
    try {
      const res = await jobsPublic.list({ ...filters(), limit: JOBS_PAGE_SIZE, offset: jobs.length });
      if (seq !== latest.current) return;
      const page = Array.isArray(res?.jobs) ? res.jobs : [];
      setJobs((shown) => appendPage(shown, page));
      if (Number.isFinite(res?.total)) setTotal(res.total);
      // An empty page before `total` was reached means the feed shrank: stop offering more.
      if (page.length === 0) setTotal((t) => (Number.isFinite(t) ? Math.min(t, jobs.length) : t));
    } catch (e) {
      if (seq !== latest.current) return;
      setMoreError('Could not load more roles. Try again.');
      reportError('PublicJobsPage:more', e);
    } finally {
      if (seq === latest.current) setLoadingMore(false);
    }
  };

  const hasMore = Number.isFinite(total) && jobs.length < total;
  const tools = open || hasFilters;
  const clear = () => {
    setQ(''); setEmploymentType(''); setSeniority(''); setRemoteOnly(false);
    searchBox.current?.focus();
  };

  return (
    <SitePage title={JOBS_COPY.title}>
      <NetworkSubNav />
      <div className="ax-wrap ax-nl">
        <header className="ax-nl-head">
          <div className="ax-lbl">{JOBS_COPY.eyebrow}</div>
          <h1 className="ax-nl-h1">{JOBS_COPY.title}</h1>
          <p className="ax-nl-lede">{JOBS_COPY.lede}</p>
        </header>

        {tools && (
          <>
            <PillGroup label="Job type" options={JOB_TYPE_FILTERS} value={employmentType} onChange={setEmploymentType} />
            <div className="ax-nl-more-tools" data-testid="jobs-tools">
              <ListSearch ref={searchBox} label="Search roles" placeholder="Search by role or company" value={q} onChange={setQ} />
              <select value={seniority} onChange={(e) => setSeniority(e.target.value)} className="ax-nl-select" aria-label="Level">
                <option value="">All levels</option>
                {Object.entries(SENIORITY_LABELS).map(([id, label]) => (
                  <option key={id} value={id}>{label}</option>
                ))}
              </select>
              <label className="ax-nl-check">
                <input type="checkbox" checked={remoteOnly} onChange={(e) => setRemoteOnly(e.target.checked)} />
                <span>Remote only</span>
              </label>
            </div>
          </>
        )}

        {state === 'loading' && <ListLoading label="Loading roles…" />}
        {state === 'unavailable' && <ListUnavailable onRetry={() => setAttempt((n) => n + 1)} />}
        {state === 'loaded' && jobs.length === 0 && (filtered ? (
          <ListNoMatch title="No roles match these filters." hint="Try fewer filters, or clear them to see every open role." onClear={clear} />
        ) : (
          <ListEmpty
            title="No roles are open right now."
            action={{ label: postRole.label, to: postRole.href }}
            note={user ? null : 'Signing in returns you to the posting form.'}
          />
        ))}
        {state === 'loaded' && jobs.length > 0 && (
          <>
            <div>
              {Number.isFinite(total) && <p className="ax-nl-note" style={{ marginBottom: 10 }} data-testid="jobs-count">{rolesCountLine(total)}</p>}
              <ul className="ax-nl-rows" aria-label="Open roles">
                {jobs.map((job) => <li key={job.id}><JobRow job={job} /></li>)}
              </ul>
              {moreError && <p role="alert" className="ax-n2-alert" style={{ marginTop: 14 }}>{moreError}</p>}
              {hasMore && (
                <div className="ax-n2-more">
                  <button
                    type="button"
                    disabled={loadingMore}
                    onClick={showMore}
                    className="ax-btn ax-btn-quiet ax-nl-btn"
                    data-testid="jobs-show-more"
                  >
                    {loadingMore ? 'Loading…' : 'Show more roles'}
                  </button>
                </div>
              )}
            </div>
            <section className="ax-n2-band" style={{ marginTop: 0 }} aria-labelledby="ax-n2-post">
              <div>
                <h2 id="ax-n2-post" className="ax-n2-band-t">{JOBS_COPY.bandTitle}</h2>
                <p className="ax-n2-band-d">{JOBS_COPY.bandCopy}</p>
              </div>
              <Link to={postRole.href} className="ax-btn ax-btn-primary ax-nl-btn" data-testid="jobs-post-role">{postRole.label}</Link>
            </section>
          </>
        )}
      </div>
    </SitePage>
  );
}
