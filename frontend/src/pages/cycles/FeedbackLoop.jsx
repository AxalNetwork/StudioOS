import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { DataState } from '../../ui/Honesty.jsx';
import {
  NO_NAME, TOLD_VIA, askerRows, companyRevenue, countsStrip, loopRow, markToldError, peopleLine, rankThemes, revenueLines, roadmapRows,
  toldCount, toldResult,
} from './feedbackLoopModel.js';

/**
 * D6865 (#6865) — Grow › Feedback (the #6099 canvas): the counts strip
 * (GR-21), the themes ranked by item count with one theme's weight (GR-23),
 * and Close the loop for several people (GR-26).
 *
 * The counts come with the module read (`parts.counts`, everyone's). The
 * themes (`parts.themes`) and the weight name people, so they reach writers
 * only: an advisor sees the counts and nothing else here (GR-28B). The weight
 * is `GET /api/cycles/grow/feedback/weight`; a failed read is Unreadable in its
 * own card and the counts still show. Mark told is
 * `POST /api/cycles/grow/feedback/told`; Axal never messages a customer, and
 * Write email opens a draft in the founder's own mail.
 *
 * D6865 part 4: Who asked is a table (a card per person below 768px), with
 * revenue per company; each roadmap item it led to shows its column, its item
 * count and Open in Roadmap; Close the loop shows each person's email, a
 * Write email draft on every Due row with one, "N of M told" and Choose all.
 */
const CARD = 'rounded-xl border border-axal-hairline bg-white p-4 dark:border-gray-800 dark:bg-gray-900';
const EYEBROW = 'm-0 text-[11px] font-semibold uppercase tracking-wide text-axal-muted dark:text-gray-400';
const MUTED = 'text-axal-muted dark:text-gray-400';
const BTN = 'inline-flex min-h-11 items-center rounded-md border border-axal-hairline px-3 text-[12px] font-semibold text-axal-ink hover:bg-axal-ground disabled:opacity-50 sm:min-h-8 dark:border-gray-700 dark:text-gray-100 dark:hover:bg-gray-800';
const PRIMARY = 'inline-flex min-h-11 items-center rounded-md bg-axal-violet px-3 text-[12px] font-semibold text-white hover:bg-axal-violet-deep disabled:opacity-50 sm:min-h-8 dark:bg-violet-500 dark:hover:bg-violet-400';

export function CountsStrip({ counts }) {
  const c = countsStrip(counts);
  if (c.state !== 'ok') return <p role="status" className={`m-0 text-[12.5px] ${MUTED}`} data-testid="feedback-counts-unreadable">{c.line}</p>;
  return (
    <section aria-label="Feedback counts" data-testid="feedback-counts">
      <ul className="m-0 grid list-none grid-cols-3 gap-2 p-0">
        {c.tiles.map((t) => (
          <li key={t.key} className={CARD}>
            <b className="block font-mono text-[20px] text-axal-ink dark:text-gray-100">{t.value}</b>
            <span className={`text-[12px] ${MUTED}`}>{t.label}</span>
          </li>
        ))}
      </ul>
      <p className={`m-0 mt-1 text-[11.5px] ${MUTED}`}>{c.period}</p>
    </section>
  );
}

const TH = 'border-b border-axal-hairline px-2 py-1.5 text-left text-[11px] font-semibold uppercase tracking-wide text-axal-muted dark:border-gray-800 dark:text-gray-400';
const TD = 'border-b border-axal-hairline px-2 py-2 align-top dark:border-gray-800';
const LINK = 'inline-flex min-h-[44px] items-center font-semibold text-axal-violet underline sm:min-h-0 dark:text-violet-300';
const quiet = (on) => (on ? 'text-axal-ink dark:text-gray-100' : MUTED);

export function WeightCard({ w }) {
  const rev = revenueLines(w.revenue);
  const askers = askerRows(w);
  const companies = companyRevenue(w.revenue);
  const roadmap = roadmapRows(w);
  const unlinked = Number(w.open_not_on_roadmap) || 0;
  const days = w.revenue?.window_days ?? 60;
  return (
    <div className="flex min-w-0 flex-col gap-3" data-testid="feedback-weight">
      <p className={EYEBROW}>Who asked · {w.theme}</p>
      <p className="m-0 text-[13px] text-axal-ink dark:text-gray-100">
        {peopleLine(w)} · {w.by_status?.open ?? 0} open · {w.by_status?.planned ?? 0} planned · {w.by_status?.shipped ?? 0} shipped
      </p>
      {askers.length ? (
        <>
          <table className="hidden w-full border-collapse text-[12.5px] md:table" data-testid="feedback-who-asked">
            <thead>
              <tr><th className={TH}>Person</th><th className={TH}>Customer record</th><th className={`${TH} text-right`}>Items</th><th className={`${TH} text-right`}>Recurring · last {days} days</th></tr>
            </thead>
            <tbody>
              {askers.map((a, i) => (
                <tr key={i}>
                  <td className={TD}><b className="block text-axal-ink dark:text-gray-100">{a.name}</b><span className={MUTED}>{a.company}</span></td>
                  <td className={`${TD} ${quiet(a.linked)}`}>{a.record}</td>
                  <td className={`${TD} text-right font-mono text-axal-ink dark:text-gray-100`}>{a.items}</td>
                  <td className={`${TD} text-right font-mono ${quiet(a.recorded)}`}>{a.revenue}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <ul className="m-0 flex list-none flex-col gap-2 p-0 text-[12.5px] md:hidden" data-testid="feedback-who-asked-cards">
            {askers.map((a, i) => (
              <li key={i} className="rounded-lg border border-axal-hairline p-3 dark:border-gray-800">
                <b className="block break-words text-axal-ink dark:text-gray-100">{a.name}</b>
                <span className={`block break-words ${MUTED}`}>{a.company}</span>
                <dl className="m-0 mt-1 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5">
                  <dt className={MUTED}>Customer record</dt><dd className={`m-0 break-words ${quiet(a.linked)}`}>{a.record}</dd>
                  <dt className={MUTED}>Items</dt><dd className="m-0 font-mono text-axal-ink dark:text-gray-100">{a.items}</dd>
                  <dt className={MUTED}>Recurring · {days} days</dt><dd className={`m-0 break-words font-mono ${quiet(a.recorded)}`}>{a.revenue}</dd>
                </dl>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      <div>
        <p className={EYEBROW}>The revenue behind it · last {days} days</p>
        {rev.amounts.length
          ? <p className="m-0 font-mono text-[15px] text-axal-ink dark:text-gray-100">{rev.amounts.join(' + ')}</p>
          : null}
        <p className={`m-0 text-[12px] ${MUTED}`}>{rev.line}</p>
        {companies.length ? (
          <ul className="m-0 mt-1 list-none p-0 text-[12.5px]" data-testid="feedback-weight-companies">
            {companies.map((c) => (
              <li key={c.company} className="flex flex-wrap justify-between gap-x-3">
                <span className="text-axal-ink dark:text-gray-100">{c.company}</span><span className="font-mono text-axal-ink dark:text-gray-100">{c.amount}</span>
              </li>
            ))}
          </ul>
        ) : null}
        {(w.revenue?.not_recorded || []).length ? (
          <ul className={`m-0 mt-1 list-none p-0 text-[12px] ${MUTED}`} data-testid="feedback-weight-not-recorded">
            {w.revenue.not_recorded.map((n, i) => <li key={i}><span aria-hidden="true">○ </span>Not recorded · {n.name || NO_NAME}: {n.reason}</li>)}
          </ul>
        ) : null}
      </div>
      <div>
        <p className={EYEBROW}>Roadmap items it led to</p>
        <ul className="m-0 mt-1 flex list-none flex-col gap-1 p-0 text-[12.5px]" data-testid="feedback-weight-roadmap">
          {roadmap.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-x-2">
              <b className="text-axal-ink dark:text-gray-100">{r.label}</b>
              <span className="rounded-full border border-axal-hairline px-2 py-0.5 text-[11px] text-axal-ink dark:border-gray-700 dark:text-gray-200">{r.state}</span>
              <span className={MUTED}>{r.items} {r.items === 1 ? 'item' : 'items'}</span>
              {r.href ? <Link to={r.href} className={LINK}>Open in Roadmap ↗</Link> : null}
            </li>
          ))}
          {unlinked ? <li className={MUTED} data-testid="feedback-weight-unlinked">{unlinked} open {unlinked === 1 ? 'item' : 'items'} · Not linked to a roadmap item</li> : null}
          {!roadmap.length && !unlinked ? <li className={MUTED}>Not linked to a roadmap item</li> : null}
        </ul>
      </div>
    </div>
  );
}

export function CloseTheLoop({ rows, onMark, initialPicked = [] }) {
  const [picked, setPicked] = useState(new Set(initialPicked));
  const [via, setVia] = useState('email');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const list = Array.isArray(rows) ? rows : [];
  if (!list.length) return null;
  const toggle = (uid) => setPicked((s) => { const n = new Set(s); if (n.has(uid)) n.delete(uid); else n.add(uid); return n; });
  // D6865-p4: Choose all covers the rows that can be told (Due) and nothing else.
  const due = list.filter((r) => loopRow(r).selectable).map((r) => r.uid);
  const allPicked = due.length > 0 && due.every((uid) => picked.has(uid));
  const toggleAll = () => setPicked(allPicked ? new Set() : new Set(due));
  const mark = async () => {
    setBusy(true); setError(null); setResult(null);
    try { const out = await onMark([...picked], via); setResult(out); setPicked(new Set()); }
    catch (e) { setError(markToldError(e)); }
    finally { setBusy(false); }
  };
  return (
    <div className="flex flex-col gap-2" data-testid="feedback-close-loop">
      <p className={EYEBROW}>Close the loop</p>
      <p className="m-0 text-[13px] font-semibold text-axal-ink dark:text-gray-100" data-testid="feedback-told-count">Tell the people who asked · {toldCount(list)}</p>
      <p className={`m-0 text-[12px] ${MUTED}`}>Axal never messages your customer. Mark told records that you told them; Write email opens a draft in your own mail.</p>
      {onMark && due.length > 1 ? (
        <label className="flex min-h-11 items-center gap-2 text-[12.5px] text-axal-ink sm:min-h-8 dark:text-gray-100">
          <input type="checkbox" className="h-5 w-5" checked={allPicked} onChange={toggleAll} data-testid="feedback-choose-all" />
          Choose all {due.length} due
        </label>
      ) : null}
      <ul className="m-0 flex list-none flex-col gap-1 p-0">
        {list.map((r) => {
          const s = loopRow(r);
          return (
            <li key={r.uid} className="flex min-h-11 flex-wrap items-center gap-x-2 gap-y-0.5 text-[12.5px] sm:min-h-8" data-testid="feedback-loop-row">
              {s.selectable
                ? <input type="checkbox" className="h-5 w-5" checked={picked.has(r.uid)} onChange={() => toggle(r.uid)} aria-label={`Choose ${r.name || NO_NAME}`} />
                : <span className="inline-block h-5 w-5" aria-hidden="true" />}
              <b className="text-axal-ink dark:text-gray-100">{r.name || NO_NAME}{r.company ? <span className={`font-normal ${MUTED}`}> · {r.company}</span> : null}</b>
              <span className={`min-w-0 break-all ${MUTED}`}>{s.contact}</span>
              <span className={MUTED}>{s.word}{s.detail ? ` · ${s.detail}` : ''}</span>
              {s.mailto ? <a className={LINK} href={s.mailto} data-testid="feedback-loop-write-email">Write email ↗</a> : null}
            </li>
          );
        })}
      </ul>
      {onMark ? (
        <div className="sticky bottom-0 flex flex-wrap items-center gap-2 bg-white py-2 dark:bg-gray-900">
          <label className="text-[12px] text-axal-ink dark:text-gray-100">How you told them{' '}
            <select value={via} onChange={(e) => setVia(e.target.value)} className="min-h-11 rounded-md border border-axal-hairline px-2 text-[12px] sm:min-h-8 dark:border-gray-700 dark:bg-gray-900">
              {TOLD_VIA.map((v) => <option key={v.value} value={v.value}>{v.label}</option>)}
            </select>
          </label>
          <button type="button" className={PRIMARY} disabled={busy || !picked.size} onClick={mark} data-testid="feedback-mark-told">
            {busy ? 'Saving…' : `Mark ${picked.size || ''} told`.replace('  ', ' ')}
          </button>
        </div>
      ) : null}
      {error?.state === 'refused' ? (
        <div role="alert" data-testid="feedback-told-refused">
          <DataState state="refused" size="block" claim={error.claim}
            accessRoute={error.access ? <span className={`text-[12px] ${MUTED}`}>Ask the venture’s founder for write access.</span> : null} />
        </div>
      ) : null}
      {error?.state === 'unavailable' ? (
        <DataState state="unavailable" size="block" announce="always" claim={error.claim} onRetry={mark} retryLabel="Try again" data-testid="feedback-told-unavailable" />
      ) : null}
      {result ? (
        <div role="status" className="text-[12px] text-axal-ink dark:text-gray-100" data-testid="feedback-told-result">
          {toldResult(result).map((l, i) => <p key={i} className="m-0">{l}</p>)}
          <ul className="m-0 mt-1 list-none p-0">
            {(result.told || []).filter((t) => t.mailto).map((t) => (
              <li key={t.uid}><a className="inline-flex min-h-[44px] items-center font-semibold text-axal-violet underline sm:min-h-0 dark:text-violet-300" href={t.mailto}>Write email to {t.name || 'them'}</a></li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

/**
 * D6865 part 2 (#6891): one theme's weight and Close the loop, read for the theme
 * chosen. The Feedback tab (`FeedbackTab.jsx`) draws it under the selected
 * theme's items; `FeedbackLoop` below draws it beside its own theme list.
 */
export function ThemeWeightPanel({ theme, projectId, api, reload }) {
  const [weight, setWeight] = useState({ state: 'idle' });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!theme || !api?.feedbackWeight || !projectId) return undefined;
    let alive = true;
    setWeight({ state: 'loading' });
    api.feedbackWeight(projectId, theme)
      .then((w) => { if (alive) setWeight({ state: 'ok', w }); })
      .catch(() => { if (alive) setWeight({ state: 'unreadable' }); });
    return () => { alive = false; };
  }, [theme, projectId, api, tick]);
  // #6865: after Mark told, re-read the weight in place. Close the loop stays mounted, so its result
  // (Marked N told, who was skipped, the Write email links) stays on screen; a failed re-read keeps the old rows.
  const marked = (out) => {
    api.feedbackWeight(projectId, theme).then((w) => setWeight((s) => (s.state === 'ok' ? { state: 'ok', w } : s))).catch(() => {});
    reload?.();
    return out;
  };
  return (
    <div className={CARD} data-testid="feedback-weight-panel">
      {weight.state === 'loading' || weight.state === 'idle' ? <p role="status" className={`m-0 text-[12.5px] ${MUTED}`}>Reading this theme…</p> : null}
      {weight.state === 'unreadable' ? (
        <div role="alert" data-testid="feedback-weight-unreadable">
          <p className="m-0 text-[12.5px] text-axal-ink dark:text-gray-100">Unreadable: this theme’s weight could not be read. This is not a claim that nobody asked.</p>
          <button type="button" className={`${BTN} mt-2`} onClick={() => setTick((n) => n + 1)}>Try again</button>
        </div>
      ) : null}
      {weight.state === 'ok' ? (
        <div className="flex flex-col gap-4">
          <WeightCard w={weight.w} />
          <CloseTheLoop key={`${theme}-${tick}`} rows={weight.w.loop}
            onMark={api?.feedbackTold ? (uids, via) => api.feedbackTold(projectId, uids, via).then(marked) : undefined} />
        </div>
      ) : null}
    </div>
  );
}

export default function FeedbackLoop({ counts, themes, projectId, api, reload }) {
  const ranked = rankThemes(themes);
  const [theme, setTheme] = useState(null);
  const current = theme ?? ranked[0]?.theme ?? null;

  return (
    <section className="flex flex-col gap-3" aria-label="Feedback" data-testid="feedback-loop">
      <CountsStrip counts={counts} />
      {ranked.length ? (
        <div className="grid gap-3 md:grid-cols-[240px_1fr]">
          <nav aria-label="Themes" className={CARD}>
            <p className={EYEBROW}>Themes · by items</p>
            <ul className="m-0 mt-2 flex list-none gap-1 overflow-x-auto p-0 md:flex-col">
              {ranked.map((t) => (
                <li key={t.theme}>
                  <button type="button" aria-current={t.theme === current ? 'true' : undefined}
                    className={`min-h-11 w-full whitespace-nowrap rounded-md px-2 text-left text-[12.5px] sm:min-h-8 ${t.theme === current ? 'bg-violet-50 font-semibold text-axal-violet dark:bg-violet-950 dark:text-violet-200' : 'text-axal-ink hover:bg-axal-ground dark:text-gray-100 dark:hover:bg-gray-800'}`}
                    onClick={() => setTheme(t.theme)}>
                    {t.theme} <span className={`font-mono text-[11px] ${MUTED}`}>{t.feedback}</span>
                  </button>
                </li>
              ))}
            </ul>
          </nav>
          <ThemeWeightPanel theme={current} projectId={projectId} api={api} reload={reload} />
        </div>
      ) : null}
    </section>
  );
}
