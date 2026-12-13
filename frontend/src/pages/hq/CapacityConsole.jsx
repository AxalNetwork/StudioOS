import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { platformCapacityApi } from '../../lib/api/platformCapacity';
import { Card, Unrecorded } from '../../ui';
import { usePhoneWidth } from '../../ui/phone/usePhoneWidth';
import {
  LEVELS, MUTE_DURATIONS, REASON_MAX, WINDOWS, alertLabel, alertValue, consoleFor, d1Bar, dailyPoints, fmtAgo, fmtAge,
  fmtBytes, fmtClock, fmtDay, fmtStamp, fmtUntil, figure, gapDays, groupLevel, levelBand, levelOf,
  metricOf, muteCheck, muteFailure, muteUntil, parseWindow, projectionWords, refusalOf, seriesOf, windowSearch,
} from './capacityModel';

/**
 * HQ › Platform › Capacity (D9791, #9791): boards PL-13 to PL-16, PL-22 and
 * PL-23 of `design/incoming/Platform v2 Capacity and Incidents Page.dc.html`.
 *
 * Three reads, each on its own (D4559, `routes/admin_platform.ts`): the live
 * reading, the daily history for the window in `?days=`, and the alert
 * episodes. One failing never hides the others. A figure that could not be
 * read is Unreadable and makes the level Unknown; a day with no reading is a
 * gap with a hollow marker, never 0. The mute is the page's one write: the
 * Worker asks for TOTP and the two-step check, which the global StepUpModal
 * draws, and every refusal keeps the sheet open with what was typed.
 *
 * Eadwyn's two controls (Correlate, Draft) are drawn as ◇: their run is
 * #5130's backend, not on main, so they are never a working control here.
 */

const FOCUS = 'focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 focus-visible:ring-offset-2 dark:focus-visible:ring-emerald-400 dark:focus-visible:ring-offset-gray-950';
const BTN = `inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-axal-hairline bg-white px-3 text-[13px] font-semibold text-axal-ink hover:bg-axal-ground dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 dark:hover:bg-gray-800 ${FOCUS}`;
const BTN_PRIMARY = `inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg bg-emerald-800 px-4 text-[13px] font-bold text-white hover:bg-emerald-900 disabled:opacity-60 dark:bg-emerald-600 dark:hover:bg-emerald-500 ${FOCUS}`;
const EYE = 'font-mono text-[10.5px] font-semibold uppercase tracking-[0.08em] text-axal-muted dark:text-gray-400';
const FOOT = 'text-[12px] leading-relaxed text-axal-muted dark:text-gray-400';
const H2 = 'text-[15px] font-extrabold tracking-[-.01em] text-axal-ink dark:text-gray-100';
const MONO = 'font-mono tabular-nums';
const NOT_YET = "Not available yet: Eadwyn's run for this page is #5130's backend, which is not built.";

const TONE = {
  ok: 'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200',
  warn: 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200',
  bad: 'border-red-300 bg-red-50 text-red-900 dark:border-red-800 dark:bg-red-950/40 dark:text-red-200',
  muted: 'border-gray-300 bg-gray-50 text-gray-700 dark:border-gray-700 dark:bg-gray-800/60 dark:text-gray-300',
};

/** A level, a severity or a state as a word with its glyph: never colour alone. */
export function Chip({ kind, label, testid }) {
  const map = {
    ...Object.fromEntries(Object.entries(LEVELS).map(([k, v]) => [k, v])),
    unreadable: { glyph: '!', word: 'Unreadable', tone: 'bad' },
    muted: { glyph: '◔', word: 'Muted', tone: 'muted' },
    not_running: { glyph: '○', word: 'Not running', tone: 'muted' },
    not_verified: { glyph: '✕', word: 'Not verified', tone: 'bad' },
    present: { glyph: '✓', word: 'Present', tone: 'ok' },
    absent: { glyph: '✕', word: 'Absent', tone: 'bad' },
    cleared: { glyph: '✓', word: 'Cleared', tone: 'ok' },
    refused: { glyph: '⊘', word: 'Refused', tone: 'bad' },
    not_recorded: { glyph: '–', word: 'Not recorded', tone: 'muted' },
  };
  const c = map[kind] || LEVELS.unknown;
  return (
    <span className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11.5px] font-bold ${TONE[c.tone]}`} data-testid={testid} data-kind={kind}>
      <span aria-hidden="true">{c.glyph}</span>{label || c.word}
    </span>
  );
}

/** ◇ a control the canvas draws whose backend is not on main. */
export function NotYet({ children, testid }) {
  return (
    <button type="button" aria-disabled="true" title={NOT_YET} className={`${BTN} cursor-not-allowed border-dashed text-axal-muted dark:text-gray-400`} data-testid={testid} onClick={(e) => e.preventDefault()}>
      <span aria-hidden="true">◇</span>{children}<span className="sr-only"> (not available yet)</span>
    </button>
  );
}

/** A read that failed: what it is not evidence of, and Try again. */
function ReadFailed({ title, claim, onRetry, testid }) {
  return (
    <div className="flex flex-col gap-2" role="alert" data-testid={testid}>
      <p className="text-[13.5px] text-axal-ink dark:text-gray-100"><b>{title}</b>{claim ? ` ${claim}` : ''}</p>
      <div><button type="button" className={BTN} onClick={onRetry}>Try again</button></div>
    </div>
  );
}

function Section({ id, title, chip, children, foot, className = '', testid, ...rest }) {
  const hid = `${id}-h`;
  return (
    <Card as="section" padding="none" className={`flex min-w-0 flex-col gap-3 px-4 py-4 ${className}`} aria-labelledby={hid} data-testid={testid} {...rest}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={hid} className={H2}>{title}</h2>
        {chip}
      </div>
      {children}
      {foot && <p className={FOOT}>{foot}</p>}
    </Card>
  );
}

function KV({ k, children, testid }) {
  return (
    <div className="flex min-h-[32px] items-center justify-between gap-3 border-t border-axal-hairline py-1.5 text-[13px] first:border-t-0 dark:border-gray-800">
      <span className="text-axal-muted dark:text-gray-400">{k}</span>
      <span className={`text-right font-semibold text-axal-ink dark:text-gray-100 ${MONO}`} data-testid={testid}>{children}</span>
    </div>
  );
}

/** One figure from the reading: its value, or why it has none. */
export function Fig({ m, testid }) {
  const f = figure(m);
  if (f.text === null) return <span data-testid={testid} data-state="unavailable"><Chip kind="unreadable" /><span className="sr-only"> {f.reason}</span></span>;
  if (f.state === 'none_waiting') return <span className="whitespace-nowrap font-sans font-medium text-axal-muted dark:text-gray-400" data-testid={testid} data-state="none_waiting">○ No message waiting</span>;
  if (f.state === 'not_running') return <span data-testid={testid} data-state="not_running"><Chip kind="not_running" label="Not running here" /></span>;
  if (f.state === 'not_verified') return <span data-testid={testid} data-state="not_verified"><Chip kind="not_verified" /></span>;
  return <span data-testid={testid} data-state="measured">{f.text}</span>;
}

/* ── reads ──────────────────────────────────────────────────────────────── */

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

/* ── level band and open alerts ─────────────────────────────────────────── */

function LevelBand({ read, alerts }) {
  const band = levelBand(read, alerts);
  const lv = levelOf(band.level);
  return (
    <section aria-labelledby="cap-level-h" className={`flex flex-col gap-2 rounded-xl border-l-4 border-axal-hairline bg-white px-4 py-3 dark:border-gray-800 dark:bg-gray-900 ${band.level === 'warning' ? 'border-l-amber-500' : band.level === 'critical' ? 'border-l-red-600' : band.level === 'ok' ? 'border-l-emerald-600' : 'border-l-gray-400'}`} data-testid="cap-level" data-level={band.level}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="cap-level-h" className="text-[15px] font-extrabold text-axal-ink dark:text-gray-100">Capacity level ·</h2>
        <span className="text-[17px] font-extrabold text-axal-ink dark:text-gray-100" data-testid="cap-level-word"><span aria-hidden="true">{lv.glyph}</span> {lv.word}</span>
        <span className={`rounded-full border border-axal-hairline px-2 py-0.5 text-[11px] font-semibold text-axal-muted dark:border-gray-700 dark:text-gray-400`}>{read?.scope === 'branch' ? 'Branch deployment' : 'HQ deployment'}</span>
      </div>
      {band.line.length > 0 && (
        <p className="flex flex-wrap gap-x-2 gap-y-1 text-[12.5px] text-axal-muted dark:text-gray-400">
          {band.line.map(([k, v], i) => <span key={k}>{i ? <span aria-hidden="true" className="mr-2">·</span> : null}{k} <b className="text-axal-ink dark:text-gray-100">{v}</b></span>)}
        </p>
      )}
      {band.note && <p className={FOOT} data-testid="cap-level-note">{band.note}</p>}
    </section>
  );
}

function MuteButton({ a, label, onMute }) {
  return <button type="button" className={BTN} aria-label={`Mute ${label}`} onClick={(e) => onMute(a, e.currentTarget)} data-testid={`cap-mute-${a.id}`}>Mute</button>;
}

/** "Who muted": the Worker's `muted_by` where it sends one (#9792), else ◇. */
function MutedCell({ a }) {
  const who = a.muted_by_name || a.muted_by_email || (a.muted_by != null ? `#${a.muted_by}` : null);
  return (
    <span className="flex flex-col items-start gap-1">
      <Chip kind="muted" label={`Muted until ${fmtUntil(a.muted_until) ?? '—'}`} />
      {a.mute_reason && <small className="text-[12px] text-axal-muted dark:text-gray-400">{a.mute_reason}</small>}
      {who
        ? <small className="text-[11.5px] text-axal-muted dark:text-gray-400" data-testid={`cap-muted-by-${a.id}`}>muted by {who}</small>
        : <small className="text-[11.5px] text-axal-muted dark:text-gray-400" title="The alerts read does not return who muted yet (#9792)." data-testid={`cap-muted-by-${a.id}`}><span aria-hidden="true">◇</span> who muted · not returned yet</small>}
    </span>
  );
}

function OpenAlerts({ read, alerts, onMute, now }) {
  if (alerts.status === 'loading') return null;
  if (alerts.status !== 'ready') return null; // the Alerts section says it; the strip only lists what was read
  const open = alerts.data.open || [];
  if (!open.length) return null;
  return (
    <Section id="cap-open" title={`Open alerts · ${open.length}`} testid="cap-open-alerts" className="border-amber-300 dark:border-amber-800"
      chip={<span className="flex flex-wrap items-center gap-2"><NotYet testid="cap-correlate">Correlate with Eadwyn</NotYet><a href="#cap-alerts" className={`${BTN} border-transparent`}>All alerts and cleared ›</a></span>}>
      <ol className="flex flex-col">
        {open.map((a) => {
          const label = alertLabel(read, a);
          const sev = a.severity === 'unavailable' ? 'unreadable' : a.severity;
          return (
            <li key={a.id} className="flex flex-wrap items-center gap-3 border-t border-axal-hairline py-2 first:border-t-0 dark:border-gray-800">
              <Chip kind={sev} />
              <span className="min-w-0 flex-1">
                <b className="block text-[13.5px] text-axal-ink dark:text-gray-100">{label}</b>
                <small className="text-[12px] text-axal-muted dark:text-gray-400">
                  {a.severity === 'unavailable' ? 'readable before, not now' : <>last value <span className={MONO}>{alertValue(read, a) ?? '—'}</span></>} at {fmtStamp(a.last_seen_at)} · opened {fmtAgo(a.opened_at, now)}
                </small>
              </span>
              {a.muted ? <MutedCell a={a} /> : <MuteButton a={a} label={label} onMute={onMute} />}
            </li>
          );
        })}
      </ol>
    </Section>
  );
}

/* ── the groups ─────────────────────────────────────────────────────────── */

function Database({ read, onRetry }) {
  const m = metricOf(read, 'd1.size_bytes');
  const bar = d1Bar(read);
  const f = figure(m);
  return (
    <Section id="cap-db" title="Database" testid="cap-db" chip={<Chip kind={f.text === null ? 'unreadable' : groupLevel(read, ['d1.size_bytes'])} />}
      foot={<>The {bar?.warning?.text ?? '5 GB'} and {bar?.critical?.text ?? '7.5 GB'} lines and the {fmtBytes(read.d1_limit_bytes) ?? '10 GB'} limit are HQ policy set by deploy variables (<span className="font-mono">d1_limit_basis</span>: {read.d1_limit_basis || 'not stated'}), not Cloudflare limits.</>}>
      {f.text === null ? (
        <ReadFailed title="D1 size could not be read." claim={`${m?.reason || ''} This is not 0 and not OK.`.trim()} onRetry={onRetry} testid="cap-db-unreadable" />
      ) : bar && (
        <>
          <div className="flex items-baseline gap-2"><b className={`text-[26px] font-extrabold text-axal-ink dark:text-gray-100 ${MONO}`} data-testid="cap-d1-size">{bar.size}</b><span className="text-[13px] text-axal-muted dark:text-gray-400">of {bar.limit} · <b className={MONO}>{bar.share}%</b></span></div>
          <div className="relative mt-5 h-3 rounded-full bg-axal-ground dark:bg-gray-800" role="img" aria-label={`D1 database size ${bar.size} of a ${bar.limit} plan limit, ${bar.share} percent.${bar.warning ? ` Review line at ${bar.warning.text}.` : ''}${bar.critical ? ` Migration assessment line at ${bar.critical.text}.` : ''}`} data-testid="cap-d1-bar">
            <i className="absolute inset-y-0 left-0 rounded-full bg-violet-600 dark:bg-violet-400" style={{ width: `${bar.fill}%` }} />
            {bar.warning && <span className="absolute -top-5 bottom-0 border-l-2 border-dashed border-amber-600" style={{ left: `${bar.warning.at}%` }}><em className="absolute -top-0.5 left-1 whitespace-nowrap text-[10.5px] font-bold not-italic text-amber-800 dark:text-amber-300">{bar.warning.text} review</em></span>}
            {bar.critical && <span className="absolute -top-5 bottom-0 border-l-2 border-dashed border-red-600" style={{ left: `${bar.critical.at}%` }}><em className="absolute -top-0.5 left-1 hidden whitespace-nowrap text-[10.5px] font-bold not-italic text-red-700 sm:inline dark:text-red-300">{bar.critical.text} migration assessment</em></span>}
          </div>
          <div className="flex justify-between text-[11px] text-axal-muted dark:text-gray-400"><span className={MONO}>0</span><span className={MONO}>{bar.limit} plan limit</span></div>
        </>
      )}
      <p className={FOOT}>Source · {m?.source || 'D1 query metadata'} · live</p>
    </Section>
  );
}

function Queue({ read, name, prefix }) {
  const keys = ['backlog_messages', 'backlog_bytes', 'oldest_age_seconds'].map((s) => `${prefix}.${s}`);
  return (
    <div className="flex flex-col gap-1 rounded-lg border border-axal-hairline px-3 py-2 dark:border-gray-800" data-testid={`cap-${prefix}`}>
      <div className="flex items-center justify-between gap-2"><h3 className="text-[13.5px] font-bold text-axal-ink dark:text-gray-100">{name}</h3><Chip kind={groupLevel(read, keys)} /></div>
      <KV k="Messages waiting now"><Fig m={metricOf(read, keys[0])} /></KV>
      <KV k="Backlog size"><Fig m={metricOf(read, keys[1])} /></KV>
      <KV k="Oldest message"><Fig m={metricOf(read, keys[2])} testid={`cap-${prefix}-oldest`} /></KV>
    </div>
  );
}

const QUEUE_KEYS = ['queue.job', 'queue.agent'].flatMap((p) => ['backlog_messages', 'backlog_bytes', 'oldest_age_seconds'].map((s) => `${p}.${s}`));

function Queues({ read }) {
  return (
    <Section id="cap-q" title="Queues" testid="cap-queues" chip={<Chip kind={groupLevel(read, QUEUE_KEYS)} />}
      foot="Oldest message: Warning at 15 min, Critical at 60 min. An empty queue says “No message waiting”, never 0 s.">
      <Queue read={read} name="Job queue" prefix="queue.job" />
      <Queue read={read} name="Agent queue" prefix="queue.agent" />
    </Section>
  );
}

const SWEEP = [['eligible', 'eligible'], ['examined', 'examined'], ['admitted', 'admitted'], ['refused', 'refused'], ['resent', 'resent']];
const AGENT_KEYS = [...SWEEP.map(([k]) => `agents.sweep.${k}`), 'agents.sweep.oldest_eligible_age_seconds', 'agents.repair.pending', 'agents.repair.unresolved', 'agents.repair.oldest_age_seconds'];

function AgentWork({ read }) {
  const ms = AGENT_KEYS.map((k) => metricOf(read, k)).filter(Boolean);
  const off = ms.length > 0 && ms.every((m) => m.availability === 'not_running');
  const at = ms.map((m) => m.last_success_at).filter(Boolean).sort().pop();
  return (
    <Section id="cap-ag" title="Agent work" testid="cap-agents" chip={off ? <Chip kind="not_running" label="Not running here" /> : <Chip kind={groupLevel(read, AGENT_KEYS)} />}>
      {off ? (
        <p className="text-[13px] text-axal-ink dark:text-gray-100" data-testid="cap-agents-off"><b>Not running here (engine off).</b> The agent engine is switched off on this deployment, so there is no sweep to measure. This is not 0 tasks.</p>
      ) : (
        <>
          <span className={EYE}>Latest 5-minute sweep{at ? ` · ${fmtClock(at)}` : ''}</span>
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
            {SWEEP.map(([k, w]) => <div key={k} className="flex flex-col"><b className={`text-[18px] text-axal-ink dark:text-gray-100 ${MONO}`}><Fig m={metricOf(read, `agents.sweep.${k}`)} /></b><span className="text-[11.5px] text-axal-muted dark:text-gray-400">{w}</span></div>)}
          </div>
          <KV k="Oldest eligible task"><Fig m={metricOf(read, 'agents.sweep.oldest_eligible_age_seconds')} /></KV>
          <KV k="Lifecycle repairs owed · unresolved"><Fig m={metricOf(read, 'agents.repair.pending')} /> · <Fig m={metricOf(read, 'agents.repair.unresolved')} /></KV>
          <KV k="Oldest repair owed"><Fig m={metricOf(read, 'agents.repair.oldest_age_seconds')} /></KV>
        </>
      )}
      <p className={FOOT}>Source · system_metrics agent sweep and repair rows · thresholds 1 h / 6 h</p>
    </Section>
  );
}

function RecoveryMoney({ read, alerts }) {
  const r = metricOf(read, 'dr.restore.last_verified_age_seconds');
  const ai = metricOf(read, 'ai.settlement.without_usage_row');
  const rf = figure(r);
  const restoreMuted = alerts.status === 'ready' && (alerts.data.open || []).some((a) => a.metric_key === 'dr.restore.last_verified_age_seconds' && a.muted);
  const t = r?.thresholds;
  return (
    <Section id="cap-rm" title="Recovery and money" testid="cap-recovery" chip={<Chip kind={rf.state === 'not_verified' ? 'critical' : groupLevel(read, ['dr.restore.last_verified_age_seconds', 'ai.settlement.without_usage_row'])} />}>
      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-[13px] font-semibold text-axal-ink dark:text-gray-100">Last verified restore</span><span className="flex gap-1">{rf.state === 'measured' && <Chip kind={r.level} />}{restoreMuted && <Chip kind="muted" />}</span></div>
        <b className={`text-[22px] text-axal-ink dark:text-gray-100 ${MONO}`} data-testid="cap-restore"><Fig m={r} /></b>
        {rf.state === 'not_verified' && <p className={FOOT}>{r.reason || 'No verified restore is on record.'} Critical.</p>}
        {rf.state === 'measured' && t && <p className={FOOT}>Warning {fmtAge(t.warning)}, Critical {fmtAge(t.critical)}</p>}
        <p className={FOOT}>Source · {r?.source || 'the restore drill marker'}</p>
      </div>
      <div className="flex flex-col gap-1 border-t border-axal-hairline pt-3 dark:border-gray-800">
        <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-[13px] font-semibold text-axal-ink dark:text-gray-100">Settled AI charges without a usage row</span>{figure(ai).state === 'measured' && <Chip kind={ai.level} />}</div>
        <b className={`text-[22px] text-axal-ink dark:text-gray-100 ${MONO}`} data-testid="cap-ai-settlement"><Fig m={ai} /></b>
        <p className={FOOT}>{ai?.window ? `${ai.window} · ` : ''}Source · {ai?.source || 'ai_budget_reservations'}{figure(ai).state === 'measured' && ai.value === 0 ? ' · a measured 0' : ''}</p>
      </div>
    </Section>
  );
}

function Bindings({ read }) {
  const b = read.bindings || [];
  const present = b.filter((x) => x.present).length;
  return (
    <Section id="cap-bi" title="Bindings" testid="cap-bindings" chip={<span className="text-[12px] text-axal-muted dark:text-gray-400">{b.length} declared · {present} present</span>}
      foot="Present means the binding is declared on this Worker. Presence is not health.">
      <ul className="grid grid-cols-1 gap-x-4 sm:grid-cols-2">
        {b.map((x) => (
          <li key={x.name} className="flex min-h-[36px] items-center justify-between gap-2 border-t border-axal-hairline py-1 dark:border-gray-800">
            <span className="min-w-0"><span className="font-mono text-[12px] text-axal-ink dark:text-gray-100">{x.name}</span> <small className="text-[11px] text-axal-muted dark:text-gray-400">{x.kind}</small></span>
            <Chip kind={x.present ? 'present' : 'absent'} />
          </li>
        ))}
      </ul>
    </Section>
  );
}

function NotReadHere({ read }) {
  const [open, setOpen] = useState(false);
  const rows = read.not_read_here || [];
  return (
    <Card className="flex min-w-0 flex-col gap-2 px-4 py-3" data-testid="cap-not-read">
      <button type="button" aria-expanded={open} aria-controls="cap-nr-list" onClick={() => setOpen((o) => !o)} className={`flex min-h-[44px] w-full flex-wrap items-center justify-between gap-2 text-left ${FOCUS}`}>
        <b className={H2}>Not read here ({rows.length})</b>
        <span aria-hidden="true">{open ? '▴' : '▾'}</span>
        <span className={`${FOOT} w-full`}>What this console does not measure, with the Worker’s reason. Never shown as 0.</span>
      </button>
      {open && (
        <dl id="cap-nr-list" className="flex flex-col">
          {rows.map((r) => (
            <div key={r.key} className="flex flex-col gap-0.5 border-t border-axal-hairline py-1.5 sm:flex-row sm:justify-between sm:gap-4 dark:border-gray-800">
              <dt className="break-all font-mono text-[11.5px] text-axal-ink dark:text-gray-100">{r.key}</dt>
              <dd className="text-[12px] text-axal-muted sm:max-w-[60%] sm:text-right dark:text-gray-400">{r.reason}</dd>
            </div>
          ))}
        </dl>
      )}
    </Card>
  );
}

/* ── the trend ──────────────────────────────────────────────────────────── */

/**
 * A daily line. Gaps are breaks in the path with a hollow marker on the
 * baseline; the line never passes through 0 for them.
 */
export function DailyChart({ points, max, lines = [], fmt, label, height = 220, width = 700, ticks: tickList, testid }) {
  const W = width; const H = height; const pl = 52; const pr = 12; const pt = 12; const pb = 24;
  const iw = W - pl - pr; const ih = H - pt - pb; const n = points.length;
  const x = (i) => pl + (n > 1 ? (i * iw) / (n - 1) : iw / 2);
  const top = max > 0 ? max : 1;
  const y = (v) => pt + ih - (Math.min(v, top) / top) * ih;
  let d = ''; let pen = false;
  points.forEach((p, i) => {
    if (p.gap) { pen = false; return; }
    d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)} ${y(p.value).toFixed(1)} `;
    pen = true;
  });
  const ticks = tickList || [0, top / 2, top];
  const xl = n ? [[0, fmtDay(points[0].day)], [n - 1, fmtDay(points[n - 1].day)]] : [];
  const last = n ? points[n - 1] : null;
  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full" data-testid={testid}>
      {ticks.map((v) => (
        <g key={v}>
          <line x1={pl} x2={W - pr} y1={y(v)} y2={y(v)} className="stroke-gray-200 dark:stroke-gray-800" />
          <text x={pl - 6} y={y(v) + 3} textAnchor="end" fontSize="11" className="fill-gray-500 font-mono dark:fill-gray-400">{fmt(v)}</text>
        </g>
      ))}
      {points.map((p, i) => (p.gap ? (
        <g key={p.day} data-gap={p.day}>
          <rect x={x(i) - 2.5} y={pt} width="5" height={ih} className="fill-gray-100 stroke-gray-300 dark:fill-gray-800 dark:stroke-gray-700" strokeDasharray="2 2" />
          <circle cx={x(i)} cy={pt + ih} r="3.4" className="fill-white stroke-gray-500 dark:fill-gray-950 dark:stroke-gray-400" strokeWidth="1.4" />
        </g>
      ) : null))}
      {lines.map(([v, text, cls]) => (
        <g key={text}>
          <line x1={pl} x2={W - pr} y1={y(v)} y2={y(v)} className={cls.line} strokeWidth="1.2" strokeDasharray="5 4" />
          <text x={W - pr - 4} y={y(v) - 4} textAnchor="end" fontSize="11" fontWeight="700" className={cls.text}>{text}</text>
        </g>
      ))}
      {d && <path d={d} fill="none" strokeWidth="2" strokeLinejoin="round" className="stroke-violet-600 dark:stroke-violet-400" data-testid={testid ? `${testid}-path` : undefined} />}
      {last && !last.gap && <circle cx={x(n - 1)} cy={y(last.value)} r="3.5" className="fill-violet-600 dark:fill-violet-400" />}
      {xl.map(([i, t]) => <text key={i} x={x(i)} y={H - 6} textAnchor={i === 0 ? 'start' : 'end'} fontSize="11" className="fill-gray-500 font-mono dark:fill-gray-400">{t}</text>)}
    </svg>
  );
}

const LINE_CLS = {
  warn: { line: 'stroke-amber-600 dark:stroke-amber-400', text: 'fill-amber-800 dark:fill-amber-300' },
  bad: { line: 'stroke-red-600 dark:stroke-red-400', text: 'fill-red-700 dark:fill-red-300' },
  ink: { line: 'stroke-gray-800 dark:stroke-gray-200', text: 'fill-gray-800 dark:fill-gray-200' },
};

/** The window radiogroup: 7, 30, 90 or 365 days, kept in `?days=`. */
export function WindowPicker({ days, onPick }) {
  const refs = useRef([]);
  const move = (e, i) => {
    const d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const j = (i + d + WINDOWS.length) % WINDOWS.length;
    onPick(WINDOWS[j]);
    refs.current[j]?.focus();
  };
  return (
    <div role="radiogroup" aria-label="Window" className="grid grid-cols-4 gap-0.5 rounded-[10px] bg-axal-ground p-0.5 dark:bg-gray-800" data-testid="cap-window">
      {WINDOWS.map((w, i) => (
        <button key={w} ref={(el) => { refs.current[i] = el; }} type="button" role="radio" aria-checked={w === days} tabIndex={w === days ? 0 : -1}
          onClick={() => onPick(w)} onKeyDown={(e) => move(e, i)} data-testid={`cap-window-${w}`}
          className={`min-h-[44px] whitespace-nowrap rounded-[8px] px-3 text-[12.5px] font-semibold ${FOCUS} ${w === days ? 'bg-white text-axal-ink shadow-sm dark:bg-gray-900 dark:text-gray-100' : 'text-axal-muted hover:text-axal-ink dark:text-gray-400 dark:hover:text-gray-100'}`}>
          {w} days
        </button>
      ))}
    </div>
  );
}

function Projection({ p, limit }) {
  const w = projectionWords(p, limit);
  return (
    <Section id="cap-pj" title="D1 projection" testid="cap-projection" data-kind={w.kind}
      chip={w.kind === 'projected' ? <span className="rounded-full border border-axal-hairline px-2 py-0.5 text-[11.5px] font-bold dark:border-gray-700">Confidence · {w.confidence}</span>
        : w.kind === 'at_limit' ? <Chip kind="critical" label="At or over the limit" /> : w.kind === 'not_growing' ? <Chip kind="ok" label="Not growing" /> : w.kind === 'beyond_horizon' ? <Chip kind="unknown" label="→ Beyond 5 years" /> : <Chip kind="not_recorded" label="Not yet" />}>
      {w.kind === 'projected' ? (
        <>
          <div className="flex items-baseline gap-2"><b className={`text-[30px] font-extrabold text-axal-ink dark:text-gray-100 ${MONO}`} data-testid="cap-projection-month">{w.month}</b><span className="text-[12.5px] text-axal-muted dark:text-gray-400">month D1 reaches {fmtBytes(limit)}</span></div>
          <p className="text-[13px] leading-relaxed text-axal-ink dark:text-gray-100">{w.body}</p>
          <p className={FOOT}>{p.basis}</p>
          {w.rows.map(([k, v]) => <KV key={k} k={k}>{v}</KV>)}
        </>
      ) : (
        <>
          <b className="text-[14px] text-axal-ink dark:text-gray-100">{w.body}</b>
          <p className={FOOT}>{w.detail}</p>
        </>
      )}
      <p className="rounded-md bg-amber-50 px-2 py-1 text-[12.5px] font-bold text-amber-900 dark:bg-amber-950/40 dark:text-amber-200" data-testid="cap-projection-warn">This is a trend, not a forecast.</p>
    </Section>
  );
}

const SMALL = [
  ['queue.job.oldest_age_seconds', 'Job queue oldest message age', 'minutes', (v) => `${Math.round(v / 60)}m`],
  ['agents.sweep.oldest_eligible_age_seconds', 'Agent sweep oldest eligible task', 'minutes', (v) => (v >= 3600 ? `${Math.round(v / 3600)}h` : `${Math.round(v / 60)}m`)],
  ['dr.restore.last_verified_age_seconds', 'Last verified restore age', 'days', (v) => `${Math.round(v / 86400)}d`],
];

function SmallChart({ history, read, k, title, unit, fmt }) {
  const pts = dailyPoints(history, k);
  const t = metricOf(read, k)?.thresholds;
  const vals = pts.filter((p) => !p.gap).map((p) => p.value);
  const max = Math.max(...vals, t?.critical ? t.critical * 1.1 : 0, 1);
  const gaps = gapDays(pts);
  const lines = t ? [[t.warning, `Warning ${fmtAge(t.warning)}`, LINE_CLS.warn], [t.critical, `Critical ${fmtAge(t.critical)}`, LINE_CLS.bad]].filter(([v]) => typeof v === 'number') : [];
  return (
    <Card className="flex min-w-0 flex-col gap-1.5 px-3 py-3" data-testid={`cap-small-${k}`}>
      <div className="flex items-center justify-between gap-2"><h3 className="text-[13px] font-extrabold text-axal-ink dark:text-gray-100">{title}</h3><span className="text-[11px] text-axal-muted dark:text-gray-400">{unit}</span></div>
      {vals.length ? <DailyChart points={pts} max={max} lines={lines} fmt={fmt} width={340} height={170} ticks={t && typeof t.warning === 'number' && typeof t.critical === 'number' ? [0, t.warning, t.critical] : undefined} label={`${title}, one point a day.${gaps.length ? ` ${gaps.length} day${gaps.length === 1 ? '' : 's'} not readable: ${gaps.map(fmtDay).join(', ')}.` : ''}`} />
        : <p className={FOOT}><Unrecorded reasonVisible reason="No measured day in this window." /></p>}
      <p className={FOOT}>{gaps.length ? `Gap on ${gaps.length > 4 ? `${gaps.length} days` : gaps.map(fmtDay).join(', ')}, when it could not be read.` : 'Every day in the window was read.'}</p>
    </Card>
  );
}

function Trend({ history, read, days, onPick }) {
  const [table, setTable] = useState(false);
  const phone = usePhoneWidth();
  const limit = read?.d1_limit_bytes;
  const head = (
    <header className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
      <div>
        <span className={EYE}>HQ · Platform · Capacity</span>
        <h2 id="cap-trend-h" className="text-[20px] font-extrabold tracking-[-.02em] text-axal-ink dark:text-gray-100">Trend and projection</h2>
        <p className="max-w-[640px] text-[13px] text-axal-muted dark:text-gray-400">One point a day from the 04:11 UTC snapshot. A day that could not be read is a gap with a hollow marker, never a zero.</p>
      </div>
      <div className="flex flex-col gap-1 md:items-end">
        <WindowPicker days={days} onPick={onPick} />
        <span className="font-mono text-[11px] text-axal-muted dark:text-gray-400">?days={days}</span>
      </div>
    </header>
  );
  let body;
  if (history.status === 'loading') {
    body = <Card className="h-[260px] animate-pulse px-4 py-4" aria-busy="true"><span className="sr-only">Reading the capacity history…</span></Card>;
  } else if (history.status === 'unreadable' || history.status === 'refused') {
    body = (
      <Section id="cap-trend-un" title="Trend and projection" chip={<Chip kind="unreadable" />} testid="cap-trend-unreadable" className="border-red-300 dark:border-red-800"
        foot={`HTTP ${history.err?.status ?? 'error'} from /capacity/history. No line is drawn, flat or otherwise.`}>
        <ReadFailed title="The capacity history could not be read." claim="The live reading and the alerts above still show." onRetry={history.reload} />
      </Section>
    );
  } else if (history.data.state === 'not_recorded') {
    body = (
      <Section id="cap-trend-nr" title="Trend" chip={<Chip kind="not_recorded" />} testid="cap-trend-not-recorded">
        <p className="text-[13.5px] text-axal-ink dark:text-gray-100"><b>No daily reading is stored yet.</b> The first one is taken at 04:11 UTC; the live reading above is current.</p>
      </Section>
    );
  } else {
    const h = history.data;
    const pts = dailyPoints(h, 'd1.size_bytes');
    const gaps = gapDays(pts);
    const t = metricOf(read, 'd1.size_bytes')?.thresholds;
    const top = Math.max(limit || 0, ...pts.filter((p) => !p.gap).map((p) => p.value), 1) * 1.05;
    const lines = [
      t?.warning && [t.warning, `${fmtBytes(t.warning)} · review`, LINE_CLS.warn],
      t?.critical && [t.critical, `${fmtBytes(t.critical)} · migration assessment`, LINE_CLS.bad],
      limit && [limit, `${fmtBytes(limit)} · plan limit`, LINE_CLS.ink],
    ].filter(Boolean);
    const s = seriesOf(h, 'd1.size_bytes');
    body = (
      <>
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <Section id="cap-d1t" title="D1 database size" className="lg:col-span-8" testid="cap-d1-trend"
            chip={<span className="text-[11.5px] text-axal-muted dark:text-gray-400">GB (decimal) · last measured {s?.last_measured_at ? `${fmtStamp(s.last_measured_at)} UTC` : <Unrecorded />}</span>}>
            <DailyChart points={pts} max={top} lines={lines} fmt={(v) => (v === 0 ? '0' : fmtBytes(v))} testid="cap-d1-chart" width={phone ? 360 : 700} height={phone ? 240 : 220}
              ticks={limit ? [0, limit / 2, limit] : undefined}
              label={`D1 database size, one point a day from ${fmtDay(h.from)} to ${fmtDay(h.to)}.${gaps.length ? ` ${gaps.length} day${gaps.length === 1 ? '' : 's'} with no reading, drawn as gaps.` : ''}`} />
            <p className="flex flex-wrap gap-x-4 gap-y-1 text-[11.5px] text-axal-muted dark:text-gray-400">
              <span className="flex items-center gap-1.5"><i aria-hidden="true" className="inline-block h-2.5 w-2.5 rounded-full bg-violet-600 dark:bg-violet-400" />Daily size</span>
              <span className="flex items-center gap-1.5" data-testid="cap-d1-gaps"><i aria-hidden="true" className="inline-block h-2.5 w-2.5 rounded-full border-2 border-gray-500 dark:border-gray-400" />Not readable that day{gaps.length ? ` (${gaps.length > 5 ? `${gaps.length} days` : gaps.map(fmtDay).join(', ')})` : ' (none)'}</span>
            </p>
            <button type="button" aria-expanded={table} aria-controls="cap-d1-table" onClick={() => setTable((v) => !v)} className={`${BTN} self-start`} data-testid="cap-d1-table-toggle">View as table {table ? '▴' : '▾'}</button>
            {table && (
              <div id="cap-d1-table" className="max-h-[320px] overflow-auto">
                <table className="w-full text-left text-[12.5px]" data-testid="cap-d1-table">
                  <thead><tr className="text-axal-muted dark:text-gray-400"><th scope="col" className="py-1 pr-3 font-semibold">Day</th><th scope="col" className="py-1 font-semibold">D1 size</th></tr></thead>
                  <tbody>{pts.map((p) => <tr key={p.day} className="border-t border-axal-hairline dark:border-gray-800"><td className={`py-1 pr-3 ${MONO}`}>{p.day}</td><td className={`py-1 ${MONO}`}>{p.gap ? <Unrecorded reasonVisible reason={p.why}>Gap</Unrecorded> : fmtBytes(p.value)}</td></tr>)}</tbody>
                </table>
              </div>
            )}
          </Section>
          <div className="lg:col-span-4"><Projection p={h.d1_projection} limit={limit} /></div>
        </div>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          {SMALL.map(([k, title, unit, fmt]) => <SmallChart key={k} history={h} read={read} k={k} title={title} unit={unit} fmt={fmt} />)}
        </div>
      </>
    );
  }
  return <section id="cap-trend" aria-labelledby="cap-trend-h" className="flex flex-col gap-4" data-testid="cap-trend" data-days={days}>{head}{body}</section>;
}

/* ── alerts table ───────────────────────────────────────────────────────── */

function AlertsTable({ read, alerts, onMute, now }) {
  const [cleared, setCleared] = useState(false);
  if (alerts.status === 'loading') return <Card className="h-[140px] animate-pulse" aria-busy="true"><span className="sr-only">Reading the capacity alerts…</span></Card>;
  if (alerts.status !== 'ready') {
    return (
      <Section id="cap-alerts" title="Alerts" chip={<Chip kind="unreadable" />} testid="cap-alerts-unreadable" className="border-red-300 dark:border-red-800"
        foot={`HTTP ${alerts.err?.status ?? 'error'} from /capacity/alerts. No rows and no count are drawn.`}>
        <ReadFailed title="The capacity alerts could not be read. This is not an empty list." onRetry={alerts.reload} />
      </Section>
    );
  }
  const open = alerts.data.open || [];
  const done = alerts.data.cleared || [];
  if (!open.length && !done.length) {
    return (
      <Section id="cap-alerts" title="Alerts" chip={<Chip kind="ok" label="None open" />} testid="cap-alerts-none">
        <p className="text-[13.5px] text-axal-ink dark:text-gray-100"><b>No capacity alert has opened.</b> Alerts open when a figure crosses its warning line.</p>
        <p className={FOOT}>Nothing to do.</p>
      </Section>
    );
  }
  const row = (a) => {
    const label = alertLabel(read, a);
    const con = consoleFor(a.metric_key);
    const sev = a.severity === 'unavailable' ? 'unreadable' : a.severity;
    const v = alertValue(read, a);
    return { a, label, con, sev, v };
  };
  return (
    <Section id="cap-alerts" title="Alerts" testid="cap-alerts" chip={<span className="text-[12px] text-axal-muted dark:text-gray-400">{open.length} open · open first · notices go to every Super Admin</span>}
      foot="An alert opens when a figure crosses its warning line and clears on its own when it drops back. One open alert per figure. A mute stops notices only.">
      {open.length > 0 && (
        <>
          <table className="hidden w-full text-left text-[13px] md:table" data-testid="cap-alerts-table">
            <thead className={EYE}><tr><th scope="col" className="py-2 pr-3">Severity</th><th scope="col" className="py-2 pr-3">Figure</th><th scope="col" className="py-2 pr-3">Opened</th><th scope="col" className="py-2 pr-3">Last seen</th><th scope="col" className="py-2 pr-3">Last value</th><th scope="col" className="py-2">Notices</th></tr></thead>
            <tbody>
              {open.map(row).map(({ a, label, con, sev, v }) => (
                <tr key={a.id} className="border-t border-axal-hairline align-top dark:border-gray-800" data-testid={`cap-alert-${a.id}`}>
                  <td className="py-2 pr-3"><Chip kind={sev} /></td>
                  <td className="py-2 pr-3"><span className="block font-semibold text-axal-ink dark:text-gray-100">{label}</span>{con && <Link to={con.to} className={`text-[12px] text-emerald-800 underline dark:text-emerald-300 ${FOCUS}`}>{con.label} ›</Link>}</td>
                  <td className={`py-2 pr-3 ${MONO}`}>{fmtStamp(a.opened_at)}<span className="block text-[11.5px] text-axal-muted dark:text-gray-400">{fmtAgo(a.opened_at, now)}</span></td>
                  <td className={`py-2 pr-3 ${MONO}`}>{fmtStamp(a.last_seen_at)}</td>
                  <td className={`py-2 pr-3 ${MONO}`}>{v ? <b>{v}</b> : <Unrecorded />}</td>
                  <td className="max-w-[300px] py-2">{a.muted ? <MutedCell a={a} /> : <MuteButton a={a} label={label} onMute={onMute} />}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <ol className="flex flex-col gap-2 md:hidden" data-testid="cap-alerts-cards">
            {open.map(row).map(({ a, label, con, sev, v }) => (
              <li key={a.id} className="flex flex-col gap-2 rounded-lg border border-axal-hairline px-3 py-3 dark:border-gray-800">
                <div className="flex items-center gap-2"><Chip kind={sev} /><b className="text-[13.5px] text-axal-ink dark:text-gray-100">{label}</b></div>
                <small className="text-[12px] text-axal-muted dark:text-gray-400">last value <span className={MONO}>{v ?? '—'}</span> at {fmtStamp(a.last_seen_at)} · opened {fmtAgo(a.opened_at, now)}</small>
                {con && <Link to={con.to} className={`inline-flex min-h-[44px] items-center text-[12.5px] text-emerald-800 underline dark:text-emerald-300 ${FOCUS}`}>{con.label} ›</Link>}
                {a.muted ? <MutedCell a={a} /> : <button type="button" className={`${BTN} w-full`} aria-label={`Mute ${label}`} onClick={(e) => onMute(a, e.currentTarget)}>Mute</button>}
              </li>
            ))}
          </ol>
        </>
      )}
      {!open.length && <p className="text-[13px] text-axal-ink dark:text-gray-100" data-testid="cap-alerts-none-open"><Chip kind="ok" label="None open" /> No capacity alert is open now.</p>}
      <button type="button" aria-expanded={cleared} aria-controls="cap-cleared" onClick={() => setCleared((c) => !c)} className={`flex min-h-[44px] w-full items-center justify-between border-t border-axal-hairline text-left dark:border-gray-800 ${FOCUS}`} data-testid="cap-cleared-toggle">
        <b className="text-[13px] text-axal-ink dark:text-gray-100">Cleared in the last 30 days ({done.length})</b><span aria-hidden="true">{cleared ? '▴' : '▾'}</span>
      </button>
      {cleared && (
        <ul id="cap-cleared" className="flex flex-col">
          {done.map(row).map(({ a, label, sev, v }) => (
            <li key={a.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-axal-hairline py-2 text-[12.5px] dark:border-gray-800">
              <Chip kind={sev} /><b className="text-axal-ink dark:text-gray-100">{label}</b>
              <span className={`text-axal-muted dark:text-gray-400 ${MONO}`}>opened {fmtStamp(a.opened_at)} · cleared {fmtStamp(a.cleared_at)}</span>
              <span className={MONO}>{v ? <b>{v}</b> : <Unrecorded />}</span>
              <Chip kind="cleared" />
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

/* ── the mute sheet ─────────────────────────────────────────────────────── */

/**
 * PL-15: duration, reason, the two-step check. Every refusal keeps the sheet
 * open with the hours and reason as typed; only a saved mute closes it.
 */
export function MuteSheet({ alert, label, value, onClose, onMuted, now }) {
  const [hours, setHours] = useState('72');
  const [custom, setCustom] = useState(false);
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState({});
  const [banner, setBanner] = useState(null);
  const [busy, setBusy] = useState(false);
  const [gone, setGone] = useState(false);
  const titleRef = useRef(null);
  const hoursRef = useRef(null);
  const reasonRef = useRef(null);
  const ids = useId();
  useEffect(() => { titleRef.current?.focus(); }, []);
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !busy) onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [busy, onClose]);
  const until = muteUntil(hours, now);
  const t = alert.severity;
  const submit = async () => {
    const errs = muteCheck(hours, reason);
    setErrors(errs);
    setBanner(null);
    if (errs.hours) { hoursRef.current?.focus(); return; }
    if (errs.reason) { reasonRef.current?.focus(); return; }
    setBusy(true);
    try {
      const r = await platformCapacityApi.mute(alert.id, Number(hours), reason.trim());
      onMuted(alert, r?.muted_until || until);
    } catch (e) {
      const f = muteFailure(e);
      if (f.kind === 'hours') setErrors({ hours: f.text });
      else if (f.kind === 'reason') setErrors({ reason: f.text });
      else setBanner(f);
      if (f.kind === 'cleared') setGone(true);
    } finally {
      setBusy(false);
    }
  };
  const chip = (h, w) => {
    const on = !custom && String(h) === String(hours);
    return <button key={h} type="button" role="radio" aria-checked={on} onClick={() => { setCustom(false); setHours(String(h)); setErrors((x) => ({ ...x, hours: undefined })); }} className={`min-h-[44px] rounded-lg border px-3 text-[13px] font-semibold ${FOCUS} ${on ? 'border-emerald-700 bg-emerald-50 text-emerald-900 dark:border-emerald-500 dark:bg-emerald-950/40 dark:text-emerald-100' : 'border-axal-hairline bg-white text-axal-ink dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100'}`} data-testid={`cap-mute-dur-${h}`}>{w}</button>;
  };
  return (
    <div className="fixed inset-0 z-50" data-testid="cap-mute-sheet">
      <div className="absolute inset-0 bg-black/40" aria-hidden="true" onClick={() => !busy && onClose()} />
      <aside role="dialog" aria-modal="true" aria-labelledby={`${ids}-h`} className="absolute inset-x-0 bottom-0 flex max-h-[92vh] flex-col rounded-t-2xl bg-white shadow-xl md:inset-y-0 md:left-auto md:right-0 md:max-h-none md:w-[560px] md:rounded-none dark:bg-gray-900">
        <div className="flex flex-col gap-1 border-b border-axal-hairline px-5 py-4 dark:border-gray-800">
          <div className="flex items-center justify-between"><span className={EYE}>Mute an alert</span><button type="button" aria-label="Close" onClick={onClose} disabled={busy} className={`inline-flex h-11 w-11 items-center justify-center rounded-lg text-[20px] text-axal-muted hover:bg-axal-ground dark:text-gray-400 dark:hover:bg-gray-800 ${FOCUS}`}>×</button></div>
          <h2 id={`${ids}-h`} ref={titleRef} tabIndex={-1} className="text-[18px] font-extrabold text-axal-ink focus:outline-none dark:text-gray-100">{label} · {t === 'unavailable' ? 'Unreadable' : levelOf(t).word}</h2>
          <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-axal-muted dark:text-gray-400"><Chip kind={t === 'unavailable' ? 'unreadable' : t} />{value && <span className={MONO}>{value} at {fmtClock(alert.last_seen_at)}</span>}<span>opened {fmtStamp(alert.opened_at)} · {fmtAgo(alert.opened_at, now)}</span></div>
        </div>
        <div className="flex flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-[13px] font-bold text-axal-ink dark:text-gray-100">Mute for <span className="font-normal text-axal-muted dark:text-gray-400">1 to 168 hours</span></legend>
            <div role="radiogroup" aria-label="Mute for" className="flex flex-wrap items-center gap-2">
              {MUTE_DURATIONS.map(([h, w]) => chip(h, w))}
              <label className="flex items-center gap-2 text-[13px] text-axal-muted dark:text-gray-400">or
                <input ref={hoursRef} type="number" inputMode="numeric" min="1" max="168" step="1" value={custom ? hours : ''} placeholder="hours"
                  onFocus={() => { if (!custom) { setCustom(true); setHours(''); } }} onChange={(e) => { setCustom(true); setHours(e.target.value); }}
                  aria-invalid={!!errors.hours} aria-describedby={errors.hours ? `${ids}-he` : undefined}
                  className={`min-h-[44px] w-24 rounded-lg border bg-white px-2 text-[13px] text-axal-ink dark:bg-gray-950 dark:text-gray-100 ${errors.hours ? 'border-red-600 dark:border-red-500' : 'border-axal-hairline dark:border-gray-700'} ${FOCUS}`} data-testid="cap-mute-hours" />
                hours</label>
            </div>
            {errors.hours && <span id={`${ids}-he`} role="alert" className="text-[12.5px] font-semibold text-red-700 dark:text-red-300" data-testid="cap-mute-hours-error">✕ {errors.hours}</span>}
          </fieldset>
          <div className="flex flex-col gap-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor={`${ids}-r`} className="text-[13px] font-bold text-axal-ink dark:text-gray-100">Reason <span className="font-normal text-axal-muted dark:text-gray-400">required · 5 to 500 characters</span></label>
              <NotYet testid="cap-mute-draft">Draft with Eadwyn</NotYet>
            </div>
            <textarea id={`${ids}-r`} ref={reasonRef} rows={4} maxLength={REASON_MAX + 50} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why is this alert known and safe to quiet?"
              aria-invalid={!!errors.reason} aria-describedby={`${ids}-rc${errors.reason ? ` ${ids}-re` : ''}`}
              className={`rounded-lg border bg-white px-3 py-2 text-[13.5px] text-axal-ink dark:bg-gray-950 dark:text-gray-100 ${errors.reason ? 'border-red-600 dark:border-red-500' : 'border-axal-hairline dark:border-gray-700'} ${FOCUS}`} data-testid="cap-mute-reason" />
            <span id={`${ids}-rc`} className={`self-end text-[11.5px] text-axal-muted dark:text-gray-400 ${MONO}`}>{reason.trim().length} / {REASON_MAX}</span>
            {errors.reason && <span id={`${ids}-re`} role="alert" className="text-[12.5px] font-semibold text-red-700 dark:text-red-300" data-testid="cap-mute-reason-error">✕ {errors.reason}</span>}
          </div>
          <div className="flex gap-2 rounded-lg bg-axal-ground px-3 py-2 text-[12.5px] text-axal-ink dark:bg-gray-800 dark:text-gray-100">
            <span aria-hidden="true" className="font-bold">i</span>
            <div>{until ? <>Notices stop until <b className={MONO} data-testid="cap-mute-until">{fmtUntil(until)}</b>.</> : 'Choose how long notices stop.'} The alert is still tracked and clears on its own when the figure drops back.</div>
          </div>
          {banner && (
            <div role="alert" className="flex gap-2 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-[13px] text-red-900 dark:border-red-800 dark:bg-red-950/40 dark:text-red-200" data-testid="cap-mute-banner" data-kind={banner.kind}>
              <span aria-hidden="true" className="font-bold">!</span><b>{banner.text}</b>
            </div>
          )}
        </div>
        <div className="flex flex-col gap-2 border-t border-axal-hairline px-5 py-3 dark:border-gray-800">
          <span className={FOOT}>Before it saves you confirm it’s you: your authenticator code and a fresh step-up.</span>
          <div className="flex justify-end gap-2">
            <button type="button" className={BTN} onClick={onClose} disabled={busy} data-testid="cap-mute-cancel">Cancel</button>
            <button type="button" className={BTN_PRIMARY} onClick={submit} disabled={busy || gone} aria-busy={busy || undefined} data-testid="cap-mute-save">{busy ? 'Muting…' : 'Mute'}</button>
          </div>
        </div>
      </aside>
    </div>
  );
}

/* ── the page ───────────────────────────────────────────────────────────── */

function Refused({ kind }) {
  return (
    <Section id="cap-refused" title={kind === 'branch' ? 'Capacity · branch' : 'Capacity'} chip={<Chip kind="refused" />} testid="cap-refused" data-kind={kind}>
      <p className="text-[13.5px] text-axal-ink dark:text-gray-100"><b>{kind === 'branch' ? 'HQ only. Capacity is read on HQ.' : 'Capacity is for HQ Super Admins. Ask a Super Admin to add you.'}</b></p>
      <p className={FOOT}>{kind === 'branch' ? 'On a branch every capacity route refuses before reading, so there is no branch reading and no Mute.' : 'Nothing of the reading is drawn.'}</p>
    </Section>
  );
}

function Skeleton() {
  return (
    <>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2" aria-busy="true">
        {[1, 2, 3, 4].map((i) => (
          <Card key={i} className="flex flex-col gap-2.5 px-4 py-4">
            <span className="h-3.5 w-[30%] animate-pulse rounded bg-axal-ground dark:bg-gray-800" />
            <span className="h-7 w-[55%] animate-pulse rounded bg-axal-ground dark:bg-gray-800" />
            <span className="h-2.5 w-full animate-pulse rounded bg-axal-ground dark:bg-gray-800" />
            <span className="h-2.5 w-[80%] animate-pulse rounded bg-axal-ground dark:bg-gray-800" />
          </Card>
        ))}
      </div>
      <p className={FOOT} role="status" data-testid="cap-loading">Reading capacity…</p>
    </>
  );
}

export default function CapacityConsole({ now: nowProp } = {}) {
  const location = useLocation();
  const navigate = useNavigate();
  const days = parseWindow(location.search);
  const read = useRead(() => platformCapacityApi.read(), []);
  const alerts = useRead(() => platformCapacityApi.alerts(), []);
  const history = useRead(() => platformCapacityApi.history(days), [days]);
  const [muting, setMuting] = useState(null);
  const [toast, setToast] = useState(null);
  const opener = useRef(null);

  const pick = useCallback((d) => navigate({ pathname: location.pathname, search: windowSearch(location.search, d), hash: location.hash }, { replace: false }), [navigate, location.pathname, location.search, location.hash]);
  const refresh = () => { read.reload(); alerts.reload(); history.reload(); };
  const onMute = useCallback((a, el) => { opener.current = el; setMuting(a); }, []);
  const close = useCallback(() => { setMuting(null); setTimeout(() => opener.current?.focus?.(), 0); }, []);
  const onMuted = useCallback((a, until) => {
    setMuting(null);
    setToast(`Notices for ${alertLabel(read.data, a)} are muted until ${fmtUntil(until) ?? 'the time chosen'}.`);
    alerts.reload();
  }, [read.data, alerts]);
  useEffect(() => {
    if (!toast) return undefined;
    const t = setTimeout(() => setToast(null), 8000);
    return () => clearTimeout(t);
  }, [toast]);

  const refused = read.status === 'refused' ? refusalOf(read.err) : null;
  const observed = read.status === 'ready' ? fmtClock(read.data.observed_at) : null;
  const label = muting ? alertLabel(read.data, muting) : '';
  const value = muting ? alertValue(read.data, muting) : null;

  return (
    <div className="mx-auto flex w-full max-w-[1280px] flex-col gap-5 px-4 py-6 md:px-6" data-testid="hq-capacity">
      <nav aria-label="Breadcrumb" className={EYE}><Link to="/admin/platform" className={`underline ${FOCUS}`}>Platform</Link> › <span>Infrastructure</span> › <span className="text-axal-ink dark:text-gray-100">Capacity</span></nav>
      <header className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
        <div>
          <span className={EYE}>HQ · Platform</span>
          <h1 className="text-[24px] font-extrabold leading-tight tracking-[-.02em] text-axal-ink dark:text-gray-100">Capacity</h1>
          <p className="mt-1 max-w-[640px] text-[13px] text-axal-muted dark:text-gray-400">How full the HQ database is, how far behind the two queues are, whether the agent sweep and the restore drill keep up, and which capacity alerts are open. Read live on each visit.</p>
        </div>
        {!refused && (
          <div className="flex items-center gap-3 text-[12.5px] text-axal-muted dark:text-gray-400">
            <span aria-live="polite" data-testid="cap-observed">{read.status === 'loading' ? 'Observed reading…' : observed ? <>Observed <b className="text-axal-ink dark:text-gray-100">{observed}</b></> : 'Not observed'}</span>
            <button type="button" onClick={refresh} className={`${BTN} border-transparent text-emerald-800 dark:text-emerald-300`} data-testid="cap-refresh">Refresh</button>
          </div>
        )}
      </header>

      {refused ? <Refused kind={refused} /> : read.status === 'loading' ? (
        <>
          <LevelBand read={null} alerts={null} />
          <Skeleton />
        </>
      ) : read.status === 'unreadable' ? (
        <>
          <section aria-labelledby="cap-level-h" className="flex flex-col gap-2 rounded-xl border-l-4 border-l-gray-400 bg-white px-4 py-3 dark:bg-gray-900" data-testid="cap-level" data-level="unknown">
            <h2 id="cap-level-h" className="text-[15px] font-extrabold text-axal-ink dark:text-gray-100">Capacity level · <span aria-hidden="true">?</span> Unknown</h2>
            <ReadFailed title="The capacity reading could not be read." claim="The level is Unknown, not OK." onRetry={read.reload} testid="cap-read-unreadable" />
          </section>
          <AlertsTable read={null} alerts={alerts} onMute={onMute} now={nowProp} />
          <Trend history={history} read={null} days={days} onPick={pick} />
        </>
      ) : (
        <>
          <LevelBand read={read.data} alerts={alerts.status === 'ready' ? { state: 'ok', ...alerts.data } : alerts.status === 'unreadable' ? { state: 'unreadable' } : null} />
          <OpenAlerts read={read.data} alerts={alerts} onMute={onMute} now={nowProp} />
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div className="flex min-w-0 flex-col gap-4">
              <Database read={read.data} onRetry={read.reload} />
              <AgentWork read={read.data} />
              <Bindings read={read.data} />
            </div>
            <div className="flex min-w-0 flex-col gap-4">
              <Queues read={read.data} />
              <RecoveryMoney read={read.data} alerts={alerts} />
              <NotReadHere read={read.data} />
              <a href="#cap-trend" className={`${BTN} self-start`}>Trend and projection ↓</a>
            </div>
          </div>
          <Trend history={history} read={read.data} days={days} onPick={pick} />
          <AlertsTable read={read.data} alerts={alerts} onMute={onMute} now={nowProp} />
        </>
      )}

      {muting && <MuteSheet alert={muting} label={label} value={value} onClose={close} onMuted={onMuted} now={nowProp} />}
      {toast && (
        <div role="status" className="fixed bottom-4 left-1/2 z-50 flex max-w-[calc(100vw-32px)] -translate-x-1/2 items-center gap-2 rounded-xl bg-gray-900 px-4 py-3 text-[13px] text-white shadow-lg dark:bg-gray-100 dark:text-gray-900" data-testid="cap-toast">
          <span aria-hidden="true">✓</span>{toast}
        </div>
      )}
    </div>
  );
}

