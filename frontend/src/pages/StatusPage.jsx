/**
 * Task #4 (ID) — Public /status page.
 *
 * Reads `GET /api/public/status` for service health + admin-written
 * incidents. The endpoint also returns 90 days of per-service history cells
 * so we can paint the strip per row.
 *
 * D1076 (#2968): nothing measures uptime, so the page never prints a
 * percentage. A day is "No incident reported", an incident's day, or "Not
 * recorded" (before the service's records began), and each row counts the
 * days with no incident reported since then.
 */
import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, CheckCircle, AlertTriangle, XCircle, Clock, Info, Loader2 } from 'lucide-react';
import { request } from '../lib/api';
import { pageReadFailure } from '../lib/pageReadFailure';
import { overallStatus } from '../lib/statusOverall';
import { DAY_WORDS, recordLine } from '../lib/statusHistory';
import { OVERALL_WORDS, statusSummary, summaryLines } from '../lib/statusSummary';
import { usePageMeta } from '../lib/seo';
import useForcedLightTheme from '../hooks/useForcedLightTheme';

const STATUS_PILL = {
  operational: { label: 'Operational', icon: CheckCircle, color: 'text-emerald-600', bg: 'bg-emerald-100' },
  degraded:    { label: 'Degraded',    icon: AlertTriangle, color: 'text-amber-600',   bg: 'bg-amber-100' },
  down:        { label: 'Outage',      icon: XCircle,       color: 'text-red-600',     bg: 'bg-red-100' },
  unknown:     { label: 'Unknown',     icon: Clock,         color: 'text-gray-600',    bg: 'bg-gray-100' },
};

const SEVERITY_PILL = {
  minor:    { label: 'Minor',    color: 'bg-amber-100 text-amber-800' },
  major:    { label: 'Major',    color: 'bg-orange-100 text-orange-800' },
  critical: { label: 'Critical', color: 'bg-red-100 text-red-800' },
};

export function HistoryStrip({ cells, service }) {
  // 90 cells (one per day); each cell is { day: 'YYYY-MM-DD', status }.
  // D9860 (#9860): 2px cells a pixel apart below 640px (269px for 90 days, so
  // a 390px phone fits it), 3px cells 2px apart above. On a still narrower
  // screen the strip scrolls inside its own named, focusable box and the page
  // never grows wider than the screen.
  return (
    <div className="min-w-0 max-w-full overflow-x-auto" role="region" tabIndex={0}
      aria-label={service ? `${service}: 90-day incident history` : '90-day incident history'} data-testid="status-history-scroll">
    <div className="flex w-max gap-px sm:gap-[2px] items-end" aria-label="90-day incident history" role="img">
      {(cells || []).map((c, i) => {
        const cls =
          c.status === 'no_incident' ? 'bg-emerald-500'
          : c.status === 'degraded' ? 'bg-amber-400'
          : c.status === 'down' ? 'bg-red-500'
          : c.status === 'not_recorded' ? 'bg-transparent border border-dashed border-gray-300 dark:border-gray-700'
          : 'bg-gray-200 dark:bg-gray-700';
        return <span key={i} data-day={c.status} title={`${c.day}: ${DAY_WORDS[c.status] || DAY_WORDS.unknown}`} className={`inline-block w-[2px] sm:w-[3px] h-6 rounded-sm ${cls}`} />;
      })}
    </div>
    </div>
  );
}

export default function StatusPage() {
  // D9177 (#9177): a public page; a member's stored dark theme must not turn its light surfaces dark.
  useForcedLightTheme();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);

  usePageMeta({
    title: 'System status',
    description: 'Real-time health of Axal VC StudioOS services, and the days with no incident reported since records began.',
    path: '/status',
  });

  useEffect(() => {
    let alive = true;
    setLoading(true); setError(null);
    (async () => {
      try {
        const res = await request('/public/status');
        if (alive) setData(res);
      } catch (ex) {
        if (alive) setError(pageReadFailure(ex, { unreadable: 'The status record could not be read just now, so this page makes no claim about any service.' }));
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [attempt]);

  const services = data?.services || [];
  const incidents = data?.incidents || [];
  // Shared with the Help Center's "Still stuck?" block. It also returns
  // 'unknown' for an empty probe list — the inline `every()` this replaced
  // reported a confident "Operational" when no service had been probed at all,
  // which is why the `unknown` pill below has never been reachable.
  const overall = overallStatus(services);
  const OverallIcon = STATUS_PILL[overall].icon;
  // #7002: the same summary /trust draws from this record (lib/statusSummary.js).
  const summary = data ? statusSummary(data) : null;
  const lines = summaryLines(summary);

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="max-w-4xl mx-auto px-6 py-12">
        <Link to="/" className="inline-flex items-center gap-2 text-violet-600 hover:text-violet-700 mb-8 min-h-[44px]">
          <ArrowLeft size={16} aria-hidden="true" /> Back to Axal VC
        </Link>

        <header className="mb-8 flex items-center justify-between flex-wrap gap-3">
          <div>
            <h1 className="text-3xl font-bold text-gray-900 dark:text-gray-100">System status</h1>
            <p className="text-sm text-gray-600 mt-1">Service health and availability across Axal VC StudioOS.</p>
          </div>
          {!loading && !error && (
            <div className={`inline-flex items-center gap-2 px-4 py-2 rounded-full ${STATUS_PILL[overall].bg}`}>
              <OverallIcon className={STATUS_PILL[overall].color} size={18} aria-hidden="true" />
              <span className={`font-semibold ${STATUS_PILL[overall].color}`}>
                {OVERALL_WORDS[overall] || STATUS_PILL[overall].label}
              </span>
            </div>
          )}
        </header>

        {!loading && !error && lines.length > 0 && (
          <section aria-label="What is affected" className="mb-8 rounded-2xl border border-gray-200 bg-white p-4 text-sm text-gray-800 dark:border-gray-800 dark:bg-gray-900 dark:text-gray-200" data-testid="status-summary" data-card>
            {lines.map((l) => (
              <p key={l.key} className="m-0 py-0.5" data-testid={`status-summary-${l.key}`}>
                {l.href ? <a href={l.href} className="font-semibold text-violet-700 hover:underline dark:text-violet-300">{l.text}</a> : l.text}
              </p>
            ))}
          </section>
        )}

        {loading && (
          <div className="flex items-center gap-2 text-gray-500"><Loader2 className="animate-spin" size={18} /> Loading status…</div>
        )}
        {error && (
          <div role="alert" className="rounded-xl border border-red-200 bg-red-50 text-red-700 p-4">
            <p>{error.message}</p>
            <button type="button" onClick={() => setAttempt((n) => n + 1)} className="mt-3 inline-flex rounded-lg border border-red-300 px-3 py-1.5 text-sm font-medium text-red-700 hover:bg-red-100">Try again</button>
          </div>
        )}

        {!loading && !error && (
          <>
            <section aria-labelledby="services" className="mb-10">
              <h2 id="services" className="text-lg font-semibold text-gray-900 mb-3 dark:text-gray-100">Services</h2>
              <p className="text-sm text-gray-600 dark:text-gray-400 mb-3">The summary covers monitored services. Other entries show availability separately; “Not monitored” is not a health check. History counts reported incidents only: a day with no incident reported is not a measured check, and days before records began are Not recorded.</p>
              <div className="rounded-2xl border border-gray-200 bg-white divide-y divide-gray-100 dark:border-gray-800 dark:bg-gray-900" data-card>
                {services.map((s) => {
                  const pill = s.monitoring === 'not_monitored' && s.status === 'unknown'
                    ? { ...STATUS_PILL.unknown, icon: Info, label: s.availability || 'Not monitored' }
                    : STATUS_PILL[s.status] || STATUS_PILL.unknown;
                  const Icon = pill.icon;
                  return (
                    <div key={s.name} className="p-4 flex items-center justify-between gap-4 flex-wrap">
                      <div className="flex-1 min-w-[180px]">
                        <div className="font-medium text-gray-900 dark:text-gray-100">{s.name}</div>
                        {s.availability && s.monitoring !== 'not_monitored' && <div className="text-xs text-gray-600 dark:text-gray-400 mt-0.5">{s.availability}</div>}
                        {s.note && <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">{s.note}</p>}
                        {recordLine(s) && <div data-testid="status-record-line" className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">{recordLine(s)}</div>}
                      </div>
                      <HistoryStrip cells={s.history} service={s.name} />
                      <span className={`inline-flex items-center gap-1.5 text-xs font-semibold ${pill.color}`}>
                        <Icon size={14} aria-hidden="true" /> {pill.label}
                      </span>
                    </div>
                  );
                })}
              </div>
            </section>

            <section aria-labelledby="incidents">
              <h2 id="incidents" className="text-lg font-semibold text-gray-900 mb-3 dark:text-gray-100">Recent incidents</h2>
              {incidents.length === 0 ? (
                <div className="rounded-2xl border border-gray-200 bg-white p-6 text-sm text-gray-600 text-center dark:border-gray-800 dark:bg-gray-900" data-card>
                  No incidents in the last 90 days. We'll post updates here when something needs your attention.
                </div>
              ) : (
                <div className="space-y-3">
                  {incidents.map((inc) => (
                    <article key={inc.id} id={`incident-${inc.id}`} className="rounded-2xl border border-gray-200 bg-white p-5 dark:border-gray-800 dark:bg-gray-900" data-card>
                      <header className="flex items-center justify-between gap-3 flex-wrap mb-2">
                        <h3 className="font-semibold text-gray-900 dark:text-gray-100">{inc.title}</h3>
                        <div className="flex items-center gap-2">
                          {SEVERITY_PILL[inc.severity] && (
                            <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${SEVERITY_PILL[inc.severity].color}`}>
                              {SEVERITY_PILL[inc.severity].label}
                            </span>
                          )}
                          <span className="text-xs text-gray-500">{new Date(inc.created_at).toLocaleString()}</span>
                        </div>
                      </header>
                      <div className="text-sm text-gray-700 mb-3 dark:text-gray-300">Status: <span className="font-medium capitalize">{inc.status.replace(/_/g, ' ')}</span></div>
                      {(inc.updates || []).length > 0 && (
                        <ol className="border-l-2 border-gray-200 pl-4 space-y-3 dark:border-gray-800">
                          {inc.updates.map((u) => (
                            <li key={u.id}>
                              <div className="text-xs uppercase tracking-wide text-gray-500">
                                {u.status.replace(/_/g, ' ')} · {new Date(u.created_at).toLocaleString()}
                              </div>
                              <div className="text-sm text-gray-800 mt-0.5 dark:text-gray-200">{u.body}</div>
                            </li>
                          ))}
                        </ol>
                      )}
                    </article>
                  ))}
                </div>
              )}
            </section>
          </>
        )}
      </div>
    </div>
  );
}
