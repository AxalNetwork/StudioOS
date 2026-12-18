import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { platformIncidentsApi } from '../../lib/api/platformIncidents';
import { Card, Unrecorded } from '../../ui';
import { detectedIncidents } from './platformOverviewModel';
import {
  COUNT_DAYS, LIST_DAYS, OPEN_STATUSES, SEVERITIES, STATUSES, TEXT_MAX, draftSeverity, fmtStamp, previewRows,
  publishCheck, publishedCount, refusalOf, reopens, serviceWord, severityOf, splitIncidents, statusWord, updateCheck,
  writeFailure,
} from './incidentsModel';

/**
 * HQ › Platform › Incidents (D9785, #9785): boards PL-17 to PL-20, PL-21 A and
 * B, PL-22 D to F and PL-23 B of `design/incoming/Platform v2 Capacity and
 * Incidents Page.dc.html` (D4860 part 6).
 *
 * Two reads, kept apart and never added together: what the platform detected
 * (`health` on the Platform summary, D4860-p4) and what HQ published on
 * `/status` (`GET /api/admin/platform/incidents`, D9784, which reports its own
 * failure as a 503 instead of an empty list). Publishing and posting an
 * update are the page's two writes, both HQ Super Admin only behind TOTP and
 * the two-step check (Q1 A), which the global StepUpModal draws on the 403.
 * Nothing published can be edited or withdrawn; a correction is a new update
 * (Q3 A), so no such control exists here.
 *
 * Eadwyn's Draft controls are drawn as ◇: their run is #5130's backend, not on
 * main, so they are never a working control. "Draft a public incident" is the
 * page's own rule: it opens the sheet with the detected severity mapped, and
 * leaves the public wording to the person.
 */

const FOCUS = 'focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 focus-visible:ring-offset-2 dark:focus-visible:ring-emerald-400 dark:focus-visible:ring-offset-gray-950';
const BTN = `inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-axal-hairline bg-white px-3 text-[13px] font-semibold text-axal-ink hover:bg-axal-ground disabled:opacity-60 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 dark:hover:bg-gray-800 ${FOCUS}`;
const BTN_PRIMARY = `inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg bg-emerald-800 px-4 text-[13px] font-bold text-white hover:bg-emerald-900 disabled:opacity-60 dark:bg-emerald-700 dark:hover:bg-emerald-800 ${FOCUS}`;
const EYE = 'font-mono text-[10.5px] font-semibold uppercase tracking-[0.08em] text-axal-muted dark:text-gray-400';
const FOOT = 'text-[12px] leading-relaxed text-axal-muted dark:text-gray-400';
const H2 = 'text-[15px] font-extrabold tracking-[-.01em] text-axal-ink dark:text-gray-100';
const MONO = 'font-mono tabular-nums';
const INPUT = `w-full rounded-lg border border-axal-hairline bg-white px-3 py-2 text-[14px] text-axal-ink dark:border-gray-700 dark:bg-gray-950 dark:text-gray-100 ${FOCUS}`;

const TONE = {
  ok: 'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200',
  warn: 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200',
  high: 'border-orange-300 bg-orange-50 text-orange-900 dark:border-orange-800 dark:bg-orange-950/40 dark:text-orange-200',
  bad: 'border-red-300 bg-red-50 text-red-900 dark:border-red-800 dark:bg-red-950/40 dark:text-red-200',
  muted: 'border-gray-300 bg-gray-50 text-gray-700 dark:border-gray-700 dark:bg-gray-800/60 dark:text-gray-300',
};
const SEV_TONE = { minor: 'warn', major: 'high', critical: 'bad', Critical: 'bad', High: 'high', Medium: 'warn', Low: 'muted' };
const DETECTED_GLYPH = { Critical: '●', High: '◑', Medium: '◔', Low: '○' };
const STATUS_CHIP = {
  investigating: { glyph: '◌', tone: 'bad' }, identified: { glyph: '◐', tone: 'high' },
  monitoring: { glyph: '◔', tone: 'warn' }, resolved: { glyph: '✓', tone: 'ok' },
};

/** A word with its glyph: never colour alone. */
function Pill({ tone = 'muted', glyph, children, testid }) {
  return (
    <span className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11.5px] font-bold ${TONE[tone]}`} data-testid={testid}>
      {glyph && <span aria-hidden="true">{glyph}</span>}{children}
    </span>
  );
}
const SevPill = ({ k }) => { const s = severityOf(k); return <Pill tone={SEV_TONE[s.key]} glyph={s.glyph}>{s.word}</Pill>; };
const StatusPill = ({ k }) => { const s = STATUS_CHIP[k] || STATUS_CHIP.investigating; return <Pill tone={s.tone} glyph={s.glyph}>{statusWord(k)}</Pill>; };
const ServiceChips = ({ list }) => (
  Array.isArray(list) && list.length
    ? list.map((s) => <span key={s} className="rounded-md border border-axal-hairline px-1.5 py-0.5 text-[11.5px] text-axal-ink dark:border-gray-700 dark:text-gray-200">{s}</span>)
    : <span className="rounded-md border border-dashed border-axal-hairline px-1.5 py-0.5 text-[11.5px] text-axal-muted dark:border-gray-700 dark:text-gray-400">All services</span>
);

function useRead(fn, deps) {
  const [s, set] = useState({ status: 'loading', data: null, err: null });
  const [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    set((p) => ({ ...p, status: 'loading' }));
    fn().then(
      (data) => { if (live) set({ status: 'ready', data, err: null }); },
      (err) => { if (live) set({ status: refusalOf(err) ? 'refused' : 'unreadable', data: null, err }); },
    );
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [n, ...deps]);
  return { ...s, reload: useCallback(() => setN((x) => x + 1), []) };
}

function Section({ id, title, aside, sub, children, foot, testid }) {
  return (
    <Card as="section" padding="none" className="flex min-w-0 flex-col gap-3 px-4 py-4" aria-labelledby={`${id}-h`} data-testid={testid}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 id={`${id}-h`} className={H2}>{title}</h2>
          {sub && <div className="mt-0.5 text-[12.5px] text-axal-muted dark:text-gray-400">{sub}</div>}
        </div>
        {aside}
      </div>
      {children}
      {foot && <p className={FOOT}>{foot}</p>}
    </Card>
  );
}

/** A banner: a failure, a refusal or a note, with Try again where a retry can help. */
function Banner({ tone = 'bad', glyph = '!', title, detail, onRetry, testid, role = 'alert' }) {
  return (
    <div role={role} className={`flex flex-wrap items-start gap-2 rounded-lg border px-3 py-2 text-[13px] ${TONE[tone]}`} data-testid={testid}>
      <span aria-hidden="true" className="font-bold">{glyph}</span>
      <div className="min-w-0 flex-1"><b>{title}</b>{detail && <div className="mt-0.5 opacity-90">{detail}</div>}</div>
      {onRetry && <button type="button" className={BTN} onClick={onRetry}>Try again</button>}
    </div>
  );
}

/* ── detected ────────────────────────────────────────────────────────────── */

function Detected({ read, onDraft }) {
  if (read.status === 'loading') {
    return (
      <Section id="inc-det" title="Detected by the platform" aside={<span className={FOOT} role="status">Reading…</span>} testid="inc-detected">
        <div aria-busy="true" className="flex flex-col gap-2">{[1, 2].map((i) => <span key={i} className="h-10 w-full animate-pulse rounded bg-axal-ground dark:bg-gray-800" />)}</div>
      </Section>
    );
  }
  const det = read.status === 'ready' ? detectedIncidents(read.data) : null;
  if (!det || !det.available) {
    return (
      <Section id="inc-det" title="Detected by the platform" testid="inc-detected">
        <Banner title="What the platform detected could not be read. This is not an empty list." detail={det?.reason || 'Publish stays available.'} onRetry={read.reload} testid="inc-detected-unreadable" />
      </Section>
    );
  }
  return (
    <Section id="inc-det" title="Detected by the platform" testid="inc-detected" data-count={det.items.length}
      aside={<span className={FOOT}>read only · {det.items.length} now · not published</span>}
      foot="The platform’s own findings. They never appear on the status page unless someone publishes one, and are never added to the published count.">
      {det.items.length === 0
        ? <p className="text-[13.5px] text-axal-ink dark:text-gray-100" data-testid="inc-detected-none">Nothing is detected now.</p>
        : (
          <ol className="flex flex-col divide-y divide-axal-hairline dark:divide-gray-800">
            {det.items.map((it) => (
              <li key={it.key} className="flex flex-col gap-2 py-2.5 md:flex-row md:items-center md:gap-3" data-testid="inc-detected-row" data-severity={it.severity}>
                <Pill tone={SEV_TONE[it.severity]} glyph={DETECTED_GLYPH[it.severity]}>{it.severity}</Pill>
                <span className="min-w-0 flex-1">
                  <b className="block text-[13.5px] text-axal-ink dark:text-gray-100">{it.title}</b>
                  <small className="text-[12px] text-axal-muted dark:text-gray-400">{it.since ? `since ${it.since} UTC` : 'since Not recorded'}{it.observed ? ` · observed ${fmtStamp(it.observed) || it.observed}` : ''}</small>
                </span>
                <span className="flex flex-wrap gap-2">
                  {it.link?.to && <Link to={it.link.to} className={`${BTN} border-transparent`}>{it.link.label} ›</Link>}
                  {it.severity === 'Critical' && <NotYet testid="inc-detected-eadwyn">Draft with Eadwyn</NotYet>}
                  <button type="button" className={BTN} onClick={(e) => onDraft(it, e.currentTarget)} data-testid="inc-detected-draft">Draft a public incident</button>
                </span>
              </li>
            ))}
          </ol>
        )}
    </Section>
  );
}

/* ── published ───────────────────────────────────────────────────────────── */

function IncidentCard({ inc, onUpdate, highlight, timeline = false }) {
  const last = (inc.updates || [])[inc.updates.length - 1];
  const id = `inc-card-${inc.id}`;
  return (
    <article aria-labelledby={id} className={`flex flex-col gap-2 rounded-xl border px-3 py-3 ${highlight ? 'border-emerald-500 ring-1 ring-emerald-500 dark:border-emerald-500' : 'border-axal-hairline dark:border-gray-800'}`} data-testid="inc-card" data-id={inc.id} data-status={inc.status}>
      <div className="flex flex-wrap items-center gap-2">
        <SevPill k={inc.severity} />
        <h3 id={id} className="min-w-0 flex-1 text-[14px] font-bold text-axal-ink dark:text-gray-100">{inc.title}</h3>
        <StatusPill k={inc.status} />
      </div>
      <div className="flex flex-wrap items-center gap-1.5 text-[12px] text-axal-muted dark:text-gray-400">
        <ServiceChips list={inc.affected_services} />
        <span className={MONO}>published {fmtStamp(inc.created_at) || 'at a time not recorded'}</span>
        {inc.created_by
          ? <span data-testid="inc-card-by">by {inc.created_by.name || 'a Super Admin whose name is not recorded'}</span>
          : <Unrecorded reason="Who published this incident was not recorded.">by Not recorded</Unrecorded>}
        {inc.resolved_at && <span className={MONO}>resolved {fmtStamp(inc.resolved_at)}</span>}
      </div>
      {timeline && (inc.updates || []).length > 0 ? (
        <ol className="flex flex-col gap-2 border-l-2 border-axal-hairline pl-3 dark:border-gray-800">
          {inc.updates.map((u) => (
            <li key={u.id}><span className={`${MONO} text-[11.5px] text-axal-muted dark:text-gray-400`}>{statusWord(u.status)} · {fmtStamp(u.created_at)}</span><p className="text-[13px] text-axal-ink dark:text-gray-200">{u.body}</p></li>
          ))}
        </ol>
      ) : last ? (
        <p className="text-[13px] text-axal-ink dark:text-gray-200" data-testid="inc-card-last"><span className={`${MONO} text-[11.5px] text-axal-muted dark:text-gray-400`}>{statusWord(last.status)} · {fmtStamp(last.created_at)}</span> {last.body}</p>
      ) : (
        <p data-testid="inc-card-no-update"><Unrecorded reason="This incident was published without a first update.">No update posted yet</Unrecorded></p>
      )}
      <div><button type="button" className={BTN} onClick={(e) => onUpdate(inc, e.currentTarget)} data-testid="inc-card-update">Post an update</button></div>
    </article>
  );
}

function Published({ read, now, onPublish, onUpdate, highlight }) {
  const [showResolved, setShowResolved] = useState(false);
  const list = read.status === 'ready' ? read.data?.incidents || [] : null;
  const counted = list ? publishedCount(list, now) : null;
  const publish = <button type="button" className={BTN_PRIMARY} onClick={(e) => onPublish(e.currentTarget)} data-testid="inc-publish">Publish an incident</button>;
  const sub = read.status === 'unreadable'
    ? <span data-testid="inc-count-unreadable">The count of incidents published in the last {COUNT_DAYS} days could not be read. It is not 0.</span>
    : counted
      ? <span data-testid="inc-count"><b className={`${MONO} text-axal-ink dark:text-gray-100`}>{counted.atLeast ? `at least ${counted.count}` : counted.count}</b> published in the last {COUNT_DAYS} days, entered by hand</span>
      : <span>Reading…</span>;
  if (read.status === 'loading') {
    return (
      <Section id="inc-pub" title="Published on the status page" sub={sub} aside={publish} testid="inc-published">
        <div aria-busy="true" className="flex flex-col gap-2" data-testid="inc-loading">{[1, 2].map((i) => <span key={i} className="h-16 w-full animate-pulse rounded bg-axal-ground dark:bg-gray-800" />)}</div>
      </Section>
    );
  }
  if (read.status === 'unreadable') {
    return (
      <Section id="inc-pub" title="Published on the status page" sub={sub} aside={publish} testid="inc-published">
        <Banner title="The published incidents could not be read. This is not an empty list." detail="Detected still shows above; Publish stays available." onRetry={read.reload} testid="inc-unreadable" />
      </Section>
    );
  }
  const { open, resolved } = splitIncidents(list);
  return (
    <Section id="inc-pub" title="Published on the status page" sub={sub} aside={publish} testid="inc-published">
      {list.length === 0 ? (
        <Banner tone="muted" glyph="○" role="status" title={`No incident has been published in the last ${read.data?.window_days || LIST_DAYS} days.`}
          detail="This counts only incidents an operator published. It says nothing about whether anything went wrong; see Detected." testid="inc-empty" />
      ) : (
        <>
          <span className={EYE}>Open · {open.length}</span>
          {open.length === 0 && <p className="text-[13px] text-axal-muted dark:text-gray-400" data-testid="inc-none-open">No published incident is open.</p>}
          {open.map((inc) => <IncidentCard key={inc.id} inc={inc} onUpdate={onUpdate} highlight={highlight === inc.id} />)}
          <button type="button" aria-expanded={showResolved} onClick={() => setShowResolved((v) => !v)}
            className={`flex min-h-[44px] items-center justify-between rounded-lg border border-axal-hairline px-3 text-left text-[13px] font-bold text-axal-ink dark:border-gray-800 dark:text-gray-100 ${FOCUS}`} data-testid="inc-resolved-toggle">
            <span>Resolved, last {read.data?.window_days || LIST_DAYS} days ({resolved.length})</span><span aria-hidden="true">{showResolved ? '▴' : '▾'}</span>
          </button>
          {showResolved && resolved.map((inc) => <IncidentCard key={inc.id} inc={inc} onUpdate={onUpdate} highlight={highlight === inc.id} timeline />)}
        </>
      )}
    </Section>
  );
}

/* ── the sheets ──────────────────────────────────────────────────────────── */

/**
 * A side sheet on desktop, full screen below md: modal, Escape closes unless a write is out. It sits at z-[80], above
 * the Super Admin bar (z-[60]), with its confirm at z-[90] and the global StepUpModal (z-[100]) above both.
 */
function Sheet({ label, eyebrow, title, chips, busy, onClose, children, footer, testid, wide = false }) {
  const ids = useId();
  const titleRef = useRef(null);
  useEffect(() => { titleRef.current?.focus?.(); }, []);
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !busy) onClose(); };
    document.addEventListener?.('keydown', onKey);
    return () => document.removeEventListener?.('keydown', onKey);
  }, [busy, onClose]);
  return (
    <div className="fixed inset-0 z-[80]" data-testid={testid}>
      <div className="absolute inset-0 bg-black/40" aria-hidden="true" onClick={() => !busy && onClose()} />
      <aside role="dialog" aria-modal="true" aria-labelledby={`${ids}-h`} aria-label={label}
        className={`absolute inset-0 flex flex-col bg-white dark:bg-gray-900 md:inset-y-0 md:left-auto md:right-0 ${wide ? 'md:w-[960px]' : 'md:w-[600px]'} md:max-w-full`}>
        <div className="flex flex-col gap-1 border-b border-axal-hairline px-5 py-4 dark:border-gray-800">
          <div className="flex items-center justify-between"><span className={EYE}>{eyebrow}</span>
            <button type="button" aria-label="Close" onClick={onClose} disabled={busy} className={`inline-flex h-11 w-11 items-center justify-center rounded-lg text-[20px] text-axal-muted hover:bg-axal-ground dark:text-gray-400 dark:hover:bg-gray-800 ${FOCUS}`}>×</button>
          </div>
          <h2 id={`${ids}-h`} ref={titleRef} tabIndex={-1} className="text-[18px] font-extrabold text-axal-ink focus:outline-none dark:text-gray-100">{title}</h2>
          {chips && <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-axal-muted dark:text-gray-400">{chips}</div>}
        </div>
        <div className="flex flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">{children}</div>
        <div className="flex flex-col gap-2 border-t border-axal-hairline px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] dark:border-gray-800 md:flex-row md:items-center md:justify-between">{footer}</div>
      </aside>
    </div>
  );
}

/** A labelled field: `htmlFor` names the control, so its label is read with it. */
function Field({ label, hint, error, children, count, htmlFor }) {
  const Label = htmlFor ? 'label' : 'span';
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={htmlFor} className="text-[13px] font-semibold text-axal-ink dark:text-gray-100">{label} {hint && <span className="font-normal text-axal-muted dark:text-gray-400">{hint}</span>}</Label>
      {children}
      <div className="flex justify-between gap-2">
        {error ? <span role="alert" className="text-[12.5px] font-semibold text-red-700 dark:text-red-300">✕ {error}</span> : <span />}
        {count}
      </div>
    </div>
  );
}

function Segmented({ label, options, value, onChange, testid }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-1.5" data-testid={testid}>
      {options.map((o) => (
        <button key={o.key} type="button" role="radio" aria-checked={value === o.key} onClick={() => onChange(o.key)}
          className={`min-h-[44px] rounded-lg border px-3 text-[13px] font-semibold ${FOCUS} ${value === o.key ? 'border-emerald-700 bg-emerald-50 text-emerald-900 dark:border-emerald-500 dark:bg-emerald-950/40 dark:text-emerald-100' : 'border-axal-hairline bg-white text-axal-ink dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100'}`}
          data-testid={`${testid}-${o.key}`}>{o.word}</button>
      ))}
    </div>
  );
}

const NOT_YET = "Not available yet: Eadwyn's run for this page is #5130's backend, which is not built.";

/** ◇ a control the canvas draws whose backend is not on main. */
function NotYet({ children, testid }) {
  return (
    <button type="button" aria-disabled="true" title={NOT_YET} className={`${BTN} cursor-not-allowed border-dashed text-axal-muted dark:text-gray-400`} data-testid={testid} onClick={(e) => e.preventDefault()}>
      <span aria-hidden="true">◇</span>{children}<span className="sr-only"> (not available yet)</span>
    </button>
  );
}

const Counter = ({ n }) => <span className={`${MONO} text-[11.5px] ${n > TEXT_MAX ? 'font-bold text-red-700 dark:text-red-300' : 'text-axal-muted dark:text-gray-400'}`}>{n.toLocaleString('en-US')} / 4,000</span>;

/** The preview: the incident card as `StatusPage.jsx` draws it, and the service rows it changes. */
export function Preview({ form, services }) {
  const sev = severityOf(form.severity);
  const rows = previewRows(services, form.services, form.severity, form.status);
  const SEV_PUBLIC = { minor: 'bg-amber-100 text-amber-800', major: 'bg-orange-100 text-orange-800', critical: 'bg-red-100 text-red-800' };
  return (
    <section aria-labelledby="inc-pv-h" className="flex flex-col gap-3 rounded-xl border border-dashed border-axal-hairline p-3 dark:border-gray-700" data-testid="inc-preview">
      <span id="inc-pv-h" className={EYE}>Preview · as axal.vc/status will show it</span>
      <article className="rounded-2xl border border-gray-200 bg-white p-4 dark:border-gray-800 dark:bg-gray-900">
        <header className="mb-2 flex flex-wrap items-center justify-between gap-3">
          <h3 className="font-semibold text-gray-900 dark:text-gray-100" data-testid="inc-preview-title">{form.title.trim() || <span className="text-gray-400">Title</span>}</h3>
          <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${SEV_PUBLIC[sev.key]}`} data-testid="inc-preview-severity">{sev.word}</span>
        </header>
        <div className="mb-3 text-sm text-gray-700 dark:text-gray-300">Status: <span className="font-medium capitalize">{form.status}</span></div>
        {form.update.trim() && (
          <ol className="space-y-3 border-l-2 border-gray-200 pl-4 dark:border-gray-800">
            <li><div className="text-xs uppercase tracking-wide text-gray-500">{form.status} · now</div><div className="mt-0.5 text-sm text-gray-800 dark:text-gray-200">{form.update.trim()}</div></li>
          </ol>
        )}
      </article>
      <span className={EYE}>Service rows it changes while open</span>
      {services === undefined ? (
        <p className={FOOT} role="status">Reading the services on /status…</p>
      ) : services === null ? (
        <p className={FOOT} data-testid="inc-preview-services-unreadable">The services on /status could not be read, so the rows it changes are not shown. With none ticked it marks every service.</p>
      ) : (
        <ul className="flex flex-col gap-1 text-[13px]" data-testid="inc-preview-rows">
          {rows.map((r) => <li key={r.name} className="flex justify-between gap-2"><span className="text-axal-ink dark:text-gray-100">{r.name}</span><span className={MONO}>{r.from} → <b>{r.to}</b></span></li>)}
        </ul>
      )}
      <p className={FOOT}>Its days are painted in the service’s 90-day history. Resolving it returns the service to its probed state.</p>
    </section>
  );
}

const BLANK = { title: '', severity: 'minor', status: 'investigating', services: [], update: '' };

function PublishSheet({ seed, services, onClose, onPublished }) {
  const [form, setForm] = useState(() => ({ ...BLANK, ...(seed?.form || {}) }));
  const [errors, setErrors] = useState({});
  const [banner, setBanner] = useState(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const titleRef = useRef(null);
  const set = (k, v) => { setForm((f) => ({ ...f, [k]: v })); setErrors((e) => ({ ...e, [k]: undefined })); };
  const review = () => {
    const errs = publishCheck(form);
    setErrors(errs);
    if (errs.title) { titleRef.current?.focus?.(); return; }
    if (errs.update) return;
    setConfirming(true);
  };
  const publish = async () => {
    setBusy(true);
    setBanner(null);
    try {
      const r = await platformIncidentsApi.publish({
        title: form.title.trim(), severity: form.severity, status: form.status,
        affected_services: form.services, ...(form.update.trim() ? { update: form.update.trim() } : {}),
      });
      onPublished(r?.id ?? null, form);
    } catch (e) {
      const f = writeFailure(e, 'publish');
      setConfirming(false);
      if (f.kind === 'title') { setErrors({ title: f.text }); titleRef.current?.focus?.(); } else setBanner(f);
    } finally {
      setBusy(false);
    }
  };
  // undefined while the service rows are read, null when they could not be read.
  const list = Array.isArray(services) ? services : services === undefined ? undefined : null;
  const rows = previewRows(list, form.services, form.severity, form.status);
  return (
    <Sheet label="Publish an incident" eyebrow="Publish an incident · public" title="Publish an incident" busy={busy} onClose={onClose} testid="inc-publish-sheet" wide
      chips={seed?.from ? <span data-testid="inc-publish-from">From the detected incident “{seed.from}”</span> : null}
      footer={(
        <>
          <span className={FOOT}>Public wording only: no queue names, error codes, member or company names. Next: review, then confirm it’s you.</span>
          <div className="flex gap-2"><button type="button" className={BTN} onClick={onClose} disabled={busy}>Cancel</button>
            <button type="button" className={BTN_PRIMARY} onClick={review} disabled={busy} aria-busy={busy || undefined} data-testid="inc-publish-review">{busy ? 'Publishing…' : 'Review and publish'}</button></div>
        </>
      )}>
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="flex flex-col gap-4">
          {banner && <Banner tone={banner.kind === 'failed' ? 'bad' : 'muted'} glyph={banner.kind === 'refused' ? '⊘' : banner.kind === 'step_up' ? 'i' : '!'} title={banner.text} detail={banner.detail} onRetry={banner.kind === 'failed' ? publish : null} testid="inc-publish-banner" />}
          <Field label="Title" hint="required · public" error={errors.title} htmlFor="inc-publish-title">
            <input id="inc-publish-title" ref={titleRef} className={INPUT} value={form.title} onChange={(e) => set('title', e.target.value)} aria-invalid={!!errors.title} data-testid="inc-publish-title" />
          </Field>
          <Field label="Severity">
            <div role="radiogroup" aria-label="Severity" className="grid grid-cols-1 gap-2 md:grid-cols-3" data-testid="inc-publish-severity">
              {SEVERITIES.map((s) => (
                <button key={s.key} type="button" role="radio" aria-checked={form.severity === s.key} onClick={() => set('severity', s.key)}
                  className={`flex min-h-[44px] flex-col items-start gap-1 rounded-lg border px-3 py-2 text-left ${FOCUS} ${form.severity === s.key ? 'border-emerald-700 bg-emerald-50 dark:border-emerald-500 dark:bg-emerald-950/40' : 'border-axal-hairline bg-white dark:border-gray-700 dark:bg-gray-900'}`}
                  data-testid={`inc-publish-severity-${s.key}`}>
                  <SevPill k={s.key} /><small className="text-[12px] text-axal-muted dark:text-gray-400">{s.effect}</small>
                </button>
              ))}
            </div>
          </Field>
          <Field label="Status" hint="Investigating by default">
            <Segmented label="Status" options={OPEN_STATUSES} value={form.status} onChange={(v) => set('status', v)} testid="inc-publish-status" />
          </Field>
          <fieldset className="flex flex-col gap-1.5" data-testid="inc-publish-services">
            <legend className="text-[13px] font-semibold text-axal-ink dark:text-gray-100">Affected services <span className="font-normal text-axal-muted dark:text-gray-400">none ticked: every service</span></legend>
            {list === undefined ? (
              <p className={FOOT} role="status" data-testid="inc-publish-services-reading">Reading the services on /status…</p>
            ) : list === null ? (
              <p className={FOOT} data-testid="inc-publish-services-unreadable">The services on /status could not be read. Publishing with none ticked marks every service.</p>
            ) : (
              <div className="grid grid-cols-1 gap-1 md:grid-cols-2">
                {list.map((s) => (
                  <label key={s.name} className="flex min-h-[44px] items-center gap-2 rounded-lg px-2 text-[13px] text-axal-ink hover:bg-axal-ground dark:text-gray-100 dark:hover:bg-gray-800">
                    <input type="checkbox" checked={form.services.includes(s.name)} onChange={(e) => set('services', e.target.checked ? [...form.services, s.name] : form.services.filter((x) => x !== s.name))} className="h-5 w-5" />
                    <span className="flex-1">{s.name}</span><small className="text-[11.5px] text-axal-muted dark:text-gray-400">{serviceWord(s.status)}</small>
                  </label>
                ))}
              </div>
            )}
          </fieldset>
          <Field label="First update" hint="optional · up to 4,000 characters" error={errors.update} count={<Counter n={form.update.length} />} htmlFor="inc-publish-update">
            <textarea id="inc-publish-update" rows={4} className={INPUT} value={form.update} onChange={(e) => set('update', e.target.value)} aria-invalid={!!errors.update} data-testid="inc-publish-update" />
          </Field>
        </div>
        <Preview form={form} services={list} />
      </div>
      {confirming && (
        <div className="fixed inset-0 z-[90] flex items-center justify-center p-4" data-testid="inc-publish-confirm">
          <div className="absolute inset-0 bg-black/40" aria-hidden="true" />
          <div role="alertdialog" aria-modal="true" aria-labelledby="inc-cp-h" className="relative flex w-full max-w-[520px] flex-col gap-3 rounded-2xl bg-white p-5 shadow-xl dark:bg-gray-900">
            <h2 id="inc-cp-h" className="text-[17px] font-extrabold text-axal-ink dark:text-gray-100">Publish to the public status page?</h2>
            <p className="text-[13px] leading-relaxed text-axal-ink dark:text-gray-200">Anyone can read it at <b className={MONO}>axal.vc/status</b>. It stays there for 90 days. It cannot be edited or withdrawn; a correction is a new update.</p>
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-[13px]">
              <dt className="text-axal-muted dark:text-gray-400">Title</dt><dd className="text-axal-ink dark:text-gray-100">{form.title.trim()}</dd>
              <dt className="text-axal-muted dark:text-gray-400">Severity · status</dt><dd className="flex flex-wrap gap-1.5"><SevPill k={form.severity} /><StatusPill k={form.status} /></dd>
              <dt className="text-axal-muted dark:text-gray-400">Changes on /status</dt>
              <dd className="text-axal-ink dark:text-gray-100" data-testid="inc-confirm-changes">{!Array.isArray(list) ? 'Every service named, or every service (the service list is not read)' : rows.map((r) => `${r.name} → ${r.to}`).join(', ') || 'Nothing'}</dd>
            </dl>
            <div className="flex justify-end gap-2">
              <button type="button" className={BTN} onClick={() => setConfirming(false)} disabled={busy}>Back</button>
              <button type="button" className={BTN_PRIMARY} onClick={publish} disabled={busy} aria-busy={busy || undefined} data-testid="inc-publish-confirm-go">{busy ? 'Publishing…' : 'Publish'}</button>
            </div>
          </div>
        </div>
      )}
    </Sheet>
  );
}

function UpdateSheet({ incident, onClose, onPosted }) {
  const [status, setStatus] = useState(incident.status === 'resolved' ? 'resolved' : 'monitoring');
  const [text, setText] = useState('');
  const [errors, setErrors] = useState({});
  const [banner, setBanner] = useState(null);
  const [busy, setBusy] = useState(false);
  const textRef = useRef(null);
  const resolving = status === 'resolved';
  const verb = resolving ? 'resolve' : 'update';
  const post = async () => {
    const errs = updateCheck({ text });
    setErrors(errs);
    if (errs.text) { textRef.current?.focus?.(); return; }
    setBusy(true);
    setBanner(null);
    try {
      await platformIncidentsApi.update(incident.id, status, text.trim());
      onPosted(incident, status);
    } catch (e) {
      const f = writeFailure(e, verb);
      if (f.kind === 'text') { setErrors({ text: f.text }); textRef.current?.focus?.(); } else setBanner(f);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet label={resolving ? 'Resolve incident' : 'Post an update'} eyebrow={resolving ? 'Resolve incident · public' : 'Post an update · public'} title={incident.title} busy={busy} onClose={onClose} testid="inc-update-sheet"
      chips={<><SevPill k={incident.severity} /><StatusPill k={incident.status} /><ServiceChips list={incident.affected_services} /></>}
      footer={(
        <>
          <span />
          <div className="flex gap-2"><button type="button" className={BTN} onClick={onClose} disabled={busy}>Cancel</button>
            <button type="button" className={BTN_PRIMARY} onClick={post} disabled={busy} aria-busy={busy || undefined} data-testid="inc-update-post">{busy ? 'Posting…' : resolving ? 'Resolve incident' : 'Post update'}</button></div>
        </>
      )}>
      {reopens(incident, status) && (
        <Banner tone="warn" title="Posting Investigating, Identified or Monitoring reopens this incident in public."
          detail={`It moves back to Open, and ${incident.affected_services?.length ? incident.affected_services.join(', ') : 'every service'} shows ${incident.severity === 'critical' ? 'Outage' : 'Degraded'} on /status.`} testid="inc-update-reopen" />
      )}
      {banner && <Banner tone={banner.kind === 'failed' ? 'bad' : 'muted'} glyph={banner.kind === 'refused' ? '⊘' : banner.kind === 'step_up' ? 'i' : '!'} title={banner.text} detail={banner.detail} onRetry={banner.kind === 'failed' ? post : null} testid="inc-update-banner" />}
      <Field label="Status" hint={`was ${statusWord(incident.status)}`}>
        <Segmented label="Status" options={STATUSES} value={status} onChange={setStatus} testid="inc-update-status" />
      </Field>
      <div className="flex items-center justify-between gap-2"><span className="text-[13px] font-semibold text-axal-ink dark:text-gray-100">Text <span className="font-normal text-axal-muted dark:text-gray-400">required · up to 4,000 characters</span></span><NotYet testid="inc-update-eadwyn">Draft with Eadwyn</NotYet></div>
      <Field label={<span className="sr-only">Text</span>} error={errors.text} count={<Counter n={text.length} />}>
        <textarea ref={textRef} rows={5} className={INPUT} value={text} onChange={(e) => { setText(e.target.value); setErrors({}); }} aria-invalid={!!errors.text} aria-label="Text" data-testid="inc-update-text" />
      </Field>
      {resolving && incident.status !== 'resolved' && <Banner tone="ok" glyph="✓" role="status" title="Its services return to their probed state on the status page." testid="inc-update-resolve-note" />}
      <span className={EYE}>Timeline with the new entry</span>
      <ol className="flex flex-col gap-2 border-l-2 border-axal-hairline pl-3 dark:border-gray-800" data-testid="inc-update-timeline">
        {(incident.updates || []).map((u) => <li key={u.id}><span className={`${MONO} text-[11.5px] text-axal-muted dark:text-gray-400`}>{statusWord(u.status)} · {fmtStamp(u.created_at)}</span><p className="text-[13px] text-axal-ink dark:text-gray-200">{u.body}</p></li>)}
        <li className="rounded-md bg-emerald-50 px-2 py-1 dark:bg-emerald-950/40"><span className={`${MONO} text-[11.5px] text-axal-muted dark:text-gray-400`}>{statusWord(status)} · now</span><p className="text-[13px] text-axal-ink dark:text-gray-200">{text.trim() || '…'}</p></li>
      </ol>
    </Sheet>
  );
}

/* ── the page ───────────────────────────────────────────────────────────── */

function Refused({ kind }) {
  return (
    <Section id="inc-refused" title={kind === 'branch' ? 'Incidents · branch' : 'Incidents'} aside={<Pill tone="bad" glyph="⊘">Refused</Pill>} testid="inc-refused">
      <p className="text-[13.5px] text-axal-ink dark:text-gray-100" data-kind={kind}><b>{kind === 'branch' ? 'HQ only. Incidents are published on HQ.' : 'Publishing to the status page is for HQ Super Admins. Ask a Super Admin to add you.'}</b></p>
      <p className={FOOT}>Nothing of the published list is drawn, and there is no Publish.</p>
    </Section>
  );
}

export default function IncidentsConsole({ now: nowProp } = {}) {
  const now = nowProp ?? Date.now();
  const list = useRead(() => platformIncidentsApi.list(), []);
  const detected = useRead(() => platformIncidentsApi.detected(), []);
  const [services, setServices] = useState(undefined);
  const [publishing, setPublishing] = useState(null);
  const [updating, setUpdating] = useState(null);
  const [toast, setToast] = useState(null);
  const [highlight, setHighlight] = useState(null);
  const opener = useRef(null);

  // The service rows are read when a publish sheet opens, so the preview names today's state.
  const loadServices = useCallback(() => {
    setServices(undefined);
    platformIncidentsApi.services().then((d) => setServices(Array.isArray(d?.services) ? d.services : null), () => setServices(null));
  }, []);
  const openPublish = useCallback((el, seed = {}) => { opener.current = el; loadServices(); setPublishing(seed); }, [loadServices]);
  const onDraft = useCallback((it, el) => openPublish(el, { from: it.title, form: { severity: draftSeverity(it.severity) } }), [openPublish]);
  const onUpdate = useCallback((inc, el) => { opener.current = el; setUpdating(inc); }, []);
  const close = useCallback(() => { setPublishing(null); setUpdating(null); setTimeout(() => opener.current?.focus?.(), 0); }, []);
  const onPublished = useCallback((id, form) => {
    setPublishing(null);
    const rows = previewRows(services, form.services, form.severity, form.status);
    const changed = rows.length ? `${[...new Set(rows.map((r) => r.to))].length === 1 ? `${rows.map((r) => r.name).join(', ')} now shows ${rows[0].to}` : 'Its services changed'} on the status page.` : 'It is on the status page.';
    setToast(`Published. ${changed}`);
    setHighlight(id);
    list.reload();
  }, [services, list]);
  const onPosted = useCallback((inc, status) => {
    setUpdating(null);
    setToast(status === 'resolved' ? `Resolved. ${inc.affected_services?.length ? inc.affected_services.join(', ') : 'Every service'} is back to its probed state on the status page.` : 'Update posted. It is on the status page.');
    setHighlight(inc.id);
    list.reload();
  }, [list]);
  useEffect(() => {
    if (!toast) return undefined;
    const t = setTimeout(() => setToast(null), 8000);
    return () => clearTimeout(t);
  }, [toast]);

  const refused = list.status === 'refused' ? refusalOf(list.err) : null;
  const seed = useMemo(() => publishing, [publishing]);

  return (
    <div className="mx-auto flex w-full max-w-[1280px] flex-col gap-5 px-4 py-6 md:px-6" data-testid="hq-incidents">
      <nav aria-label="Breadcrumb" className={EYE}><Link to="/admin/platform" className={`underline ${FOCUS}`}>Platform</Link> › <span>Infrastructure</span> › <span className="text-axal-ink dark:text-gray-100">Incidents</span></nav>
      <header className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
        <div>
          <span className={EYE}>HQ · Platform</span>
          <h1 className="text-[24px] font-extrabold leading-tight tracking-[-.02em] text-axal-ink dark:text-gray-100">Incidents</h1>
          <p className="mt-1 max-w-[640px] text-[13px] text-axal-muted dark:text-gray-400">What the platform detected, and what HQ published on the public status page. The two are kept apart and never added together.</p>
        </div>
        <a href="/status" target="_blank" rel="noopener noreferrer" className={BTN} data-testid="inc-view-status">View the public status page <span aria-hidden="true">↗</span><span className="sr-only"> (opens in a new tab)</span></a>
      </header>
      {refused ? <Refused kind={refused} /> : (
        <>
          <Detected read={detected} onDraft={onDraft} />
          <Published read={list} now={now} onPublish={(el) => openPublish(el)} onUpdate={onUpdate} highlight={highlight} />
        </>
      )}
      {toast && (
        <div role="status" className="fixed bottom-4 left-1/2 z-40 flex max-w-[92vw] -translate-x-1/2 items-center gap-2 rounded-xl bg-gray-900 px-4 py-3 text-[13px] text-white shadow-lg dark:bg-gray-100 dark:text-gray-900" data-testid="inc-toast">
          <span aria-hidden="true">✓</span><span>{toast}</span>
          <a href="/status" target="_blank" rel="noopener noreferrer" className={`underline ${FOCUS}`}>View /status <span aria-hidden="true">↗</span><span className="sr-only"> (opens in a new tab)</span></a>
        </div>
      )}
      {seed && <PublishSheet seed={seed} services={services} onClose={close} onPublished={onPublished} />}
      {updating && <UpdateSheet incident={updating} onClose={close} onPosted={onPosted} />}
    </div>
  );
}
