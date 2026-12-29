/**
 * D9280 (#9280): a recording in the Eadwyn thread (D9274, REC2 and REC3): recording, then processing, then ready
 * with its summary and the findings it proposes.
 *
 * EADWYN PROPOSES; THE MEMBER DECIDES. Each finding is placed by its own module's writer on Accept, and only then
 * leaves a receipt; one the writer refuses stays waiting with the reason. Accept all is this card's waiting
 * findings only. Build from this opens a module's own form, prefilled, and only its Save writes.
 *
 * The card holds no recording: the app's one recorder does (`lib/activeRecording.js`), so leaving the chat or
 * reloading never ends one. While this tab holds the session its state is read from there; otherwise from the
 * Worker, again every five seconds until it settles.
 */
import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronDown, Mic, Pause, Play, Square } from 'lucide-react';
import { interviewSessionsApi } from '../../lib/api/interviewSessions.js';
import { useActiveRecording, useNow } from '../../contexts/ActiveRecordingContext.jsx';
import { elapsedMs } from '../../lib/activeRecording.js';
import { short } from '../../pages/founder/recordingClock.js';
import { StopConfirm } from '../../pages/founder/RecordingView.jsx';
import { acceptAllOutcome } from '../../pages/founder/sessionDigestModel.js';
import useAiSpend from '../../hooks/useAiSpend.js';
import {
  MOVING, STAGES, acceptAllIds, buildChoices, findingReceipt, findingsOf, purposeWord, stageOf, summaryWords, waitingOf,
} from './sessionCardModel.js';
import { hhmm, utcMs } from './threadWithCards.js';

export const POLL_MS = 5000;
const SHOWN = 5;
const SMALL = 'inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border px-3 text-[12.5px] font-semibold disabled:cursor-not-allowed disabled:opacity-50 md:min-h-[32px]';
const GHOST = `${SMALL} border-gray-300 bg-white text-gray-800 hover:bg-gray-50 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 dark:hover:bg-gray-800`;
const SOLID = `${SMALL} border-violet-700 bg-violet-700 text-white hover:bg-violet-800 dark:hover:bg-violet-800`;
const EYE = 'text-[10.5px] font-extrabold uppercase tracking-[0.09em] text-gray-600 dark:text-gray-400';
const SUB = 'm-0 text-[12.5px] text-gray-600 dark:text-gray-400';
const TONE = {
  ready: 'border-emerald-300 text-emerald-800 dark:border-emerald-800 dark:text-emerald-300',
  failed: 'border-amber-400 text-amber-900 dark:border-amber-700 dark:text-amber-200',
  recording: 'border-red-300 text-red-800 dark:border-red-800 dark:text-red-300',
};
const refusalText = (e) => e?.data?.detail && /\s/.test(e.data.detail) ? e.data.detail : e?.message || 'It could not be placed.';

export default function SessionCard({ item, projectName, who, open: openAtFirst = true, onReceipt, onBuild, onGone, api = interviewSessionsApi }) {
  const { state: live, recorder } = useActiveRecording();
  const [own, setOwn] = useState(item);
  const id = own.session.id;
  const mine = live.session && String(live.session.id) === String(id);
  const stage = stageOf(own, live);
  const session = mine ? live.session : own.session;
  const now = useNow(stage === 'recording' || stage === 'offline');
  const [open, setOpen] = useState(openAtFirst);
  const ai = useAiSpend({ enabled: !!(mine && live.confirm) });
  const stopRef = useRef(null);
  const heading = useId();

  // What this tab's recorder last said is kept, so the card stands once the recorder moves on.
  useEffect(() => {
    if (mine) setOwn({ session: live.session, processing: live.phase === 'ready' ? { stage: 'done' } : live.processing });
  }, [mine, live.session, live.processing, live.phase]);
  // "Discard this recording" deleted it: the thread drops the card.
  const held = useRef(false);
  useEffect(() => {
    if (held.current && !mine && live.phase === 'discarded') onGone?.(id);
    held.current = !!mine;
  }, [mine, live.phase, id, onGone]);
  const moving = !mine && MOVING.has(stage);
  useEffect(() => {
    if (!moving) return undefined;
    let alive = true;
    const t = setTimeout(async () => {
      let next = null;
      try { const r = await api.get(id); next = { session: r.session, processing: r.processing || null }; } catch { /* read again next time; what is shown is the last thing read */ }
      if (alive) setOwn((x) => next || { ...x });
    }, POLL_MS);
    return () => { alive = false; clearTimeout(t); };
  }, [moving, own, id, api]);

  const st = STAGES[stage];
  const began = hhmm(session.started_at || session.created_at);
  const ended = utcMs(session.stopped_at) != null ? hhmm(session.stopped_at) : null;
  const long = short(elapsedMs(session, now));
  const running = st.step === 0;
  return (
    <section aria-labelledby={heading} data-testid="session-card" data-stage={stage} data-session={id}
      className="flex flex-col gap-3 rounded-xl border border-gray-200 bg-white p-3.5 text-[13px] text-gray-900 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100">
      <div className="flex flex-wrap items-start gap-2.5">
        <span aria-hidden="true" className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg bg-violet-100 text-violet-800 dark:bg-violet-950/60 dark:text-violet-200"><Mic size={15} /></span>
        <div className="min-w-0 flex-1">
          <h3 id={heading} className="m-0 text-[13.5px] font-bold">{session.conversation_title || 'Title not recorded'} · {purposeWord(session.conversation_purpose).toLowerCase()}</h3>
          <p className="m-0 text-[12px] text-gray-600 dark:text-gray-400">
            {projectName} · {began ? (ended ? `${began}–${ended}` : `started ${began}`) : 'start not recorded'}{Number(session.active_ms) > 0 || running ? <> · <span className="font-mono tabular-nums">{long}</span>{running ? ' so far' : ''}</> : null}
            {who ? ` · recorded by ${who}` : ''}{session.consent_status === 'given' ? ' · everyone agreed' : ''}
          </p>
        </div>
        <span role="status" className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-bold ${TONE[stage] || 'border-gray-300 text-gray-800 dark:border-gray-600 dark:text-gray-200'}`} data-testid="session-stage"><span aria-hidden="true">{st.glyph}</span>{st.word}</span>
      </div>
      {stage !== 'ready' ? (
        <ol aria-label="Steps" className="m-0 flex list-none gap-1.5 p-0 text-[11px] font-semibold">
          {['Recording', 'Processing', 'Ready'].map((w, i) => (
            <li key={w} aria-current={i === st.step ? 'step' : undefined} className={`flex-1 border-t-2 pt-1 ${i <= st.step ? 'border-violet-600 text-gray-900 dark:border-violet-400 dark:text-gray-100' : 'border-gray-200 text-gray-600 dark:border-gray-700 dark:text-gray-400'}`}>{w}</li>
          ))}
        </ol>
      ) : null}

      {mine && running ? (
        <>
          <p className={SUB}>{stage === 'blocked' ? 'The microphone is blocked, so nothing is recording. Allow it in the browser, then try again.'
            : stage === 'refused' ? (live.error || 'The recording did not start.')
              : stage === 'offline' ? 'Offline: the recording goes on and is saved on this device until the connection is back.'
                : 'Recording here and in the pill. You can keep typing; nothing in the chat is added to the recording.'}</p>
          {live.error && stage !== 'refused' ? <p role="alert" className="m-0 text-[12.5px] text-red-800 dark:text-red-300">{live.error}</p> : null}
          <div className="flex flex-wrap gap-2">
            {stage === 'blocked' || stage === 'refused' ? <button type="button" className={SOLID} onClick={() => recorder.retryMic()}>Try again</button> : null}
            {stage === 'recording' || stage === 'offline' ? <button type="button" className={GHOST} onClick={() => recorder.pause().catch(() => {})}><Pause size={13} aria-hidden="true" />Pause</button> : null}
            {stage === 'paused' ? <button type="button" className={GHOST} onClick={() => Promise.resolve(recorder.resume()).catch(() => {})}><Play size={13} aria-hidden="true" />Resume</button> : null}
            {['recording', 'offline', 'paused'].includes(stage) ? <button ref={stopRef} type="button" className={SOLID} onClick={() => recorder.askStop()}><Square size={12} aria-hidden="true" />Stop and process</button> : null}
          </div>
          {live.confirm ? <div className="fixed inset-0 z-[85]"><StopConfirm onKeep={() => recorder.cancelStop()} onStop={(o) => recorder.confirmStop({ auto: o?.auto === true })} onDiscard={() => recorder.discard()} returnTo={stopRef} ai={ai} /></div> : null}
        </>
      ) : null}
      {!mine && stage === 'elsewhere' ? <p className={SUB}>This recording is open in another tab or on another device. Pause or stop it there.</p> : null}
      {stage === 'joining' || stage === 'notetaker' ? <p className={SUB}>The notetaker records in the call. The card fills in here when it is ready. <Link to={`/validate/session/${id}`} className="font-semibold text-violet-700 underline dark:text-violet-300">See its progress</Link></p> : null}
      {stage === 'processing' ? (
        <>
          <div aria-hidden="true" className="flex flex-col gap-1.5">{['w-[92%]', 'w-[76%]', 'w-[60%]'].map((w) => <span key={w} className={`h-2.5 rounded bg-gray-200 dark:bg-gray-700 ${w}`} />)}</div>
          <p className={SUB}>Transcribing and summarising. The card fills in here when it is ready.</p>
        </>
      ) : null}
      {stage === 'failed' ? <Stopped id={id} mine={mine} recorder={recorder} api={api} error={(mine ? live.processing : own.processing)?.error} onAgain={(p) => setOwn((x) => ({ ...x, processing: p }))} /> : null}
      {stage === 'stopped' ? <p className={SUB}>The recording is saved and was not processed. <Link to={`/validate/session/${id}`} className="font-semibold text-violet-700 underline dark:text-violet-300">Open the session ›</Link></p> : null}
      {stage === 'ready' ? (open
        ? <Ready session={session} who={who} api={api} onReceipt={onReceipt} onBuild={onBuild} />
        : <button type="button" className={`${GHOST} self-start`} onClick={() => setOpen(true)} data-testid="session-open">Show the summary and findings</button>) : null}
    </section>
  );
}

function Stopped({ id, mine, recorder, api, error, onAgain }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const again = async () => {
    if (mine) { recorder.retry(); return; }
    setBusy(true); setNote('');
    try { const r = await api.process(id); onAgain(r?.processing || { stage: 'transcribing' }); } catch (e) { setNote(e?.message || 'Processing could not start.'); setBusy(false); }
  };
  return (
    <div role="alert" className="flex flex-col gap-2">
      <p className="m-0 text-[12.5px]">Processing stopped before the summary was made. The recording is saved; nothing was proposed.{error ? ` ${error}` : ''}</p>
      {note ? <p className="m-0 text-[12.5px] text-red-800 dark:text-red-300">{note}</p> : null}
      <button type="button" disabled={busy} onClick={again} className={`${GHOST} self-start`}>Try again</button>
    </div>
  );
}

/** The result (REC3): the summary, each finding with Accept or Discard, Accept all, Open review and Build from this. */
function Ready({ session, who, api, onReceipt, onBuild }) {
  const id = session.id;
  const [read, setRead] = useState({ state: 'loading' });
  const [busy, setBusy] = useState(null);
  const [refused, setRefused] = useState({});
  const [note, setNote] = useState('');
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const load = useCallback(async (quiet = false) => {
    if (!quiet) setRead({ state: 'loading' });
    try {
      const [s, p] = await Promise.all([api.get(id), api.placements(id)]);
      if (alive.current) setRead({ state: 'ready', summary: summaryWords(s), findings: findingsOf(p) });
    } catch { if (alive.current && !quiet) setRead({ state: 'unreadable' }); }
  }, [api, id]);
  useEffect(() => { load(); }, [load]);

  if (read.state === 'loading') return <p role="status" className={SUB}>Reading the summary…</p>;
  if (read.state === 'unreadable') return <p role="alert" className="m-0 text-[12.5px]" data-testid="session-unreadable">Unavailable: the summary and findings could not be read. They are still saved. <button type="button" onClick={() => load()} className="min-h-[44px] font-semibold text-violet-700 underline dark:text-violet-300 md:min-h-0">Try again</button></p>;

  const { summary, findings } = read;
  const waiting = waitingOf(findings);
  const shown = findings.slice(0, SHOWN);
  // Only what the card shows: a finding the member has not read here is accepted in the review.
  const ids = acceptAllIds(shown);
  const mark = (changes) => setRead((x) => ({ ...x, findings: x.findings.map((f) => (changes[f.id] ? { ...f, status: changes[f.id] } : f)) }));
  const receipt = (finding) => onReceipt?.(findingReceipt({ finding, session, who, at: hhmm(Date.now()) }));
  const decide = async (f, accept) => {
    setBusy(f.id); setNote(''); setRefused((r) => ({ ...r, [f.id]: null }));
    try {
      await (accept ? api.accept(f.id) : api.discard(f.id));
      if (alive.current) mark({ [f.id]: accept ? 'accepted' : 'discarded' });
      if (accept) receipt(f);
    } catch (e) { if (alive.current) setRefused((r) => ({ ...r, [f.id]: refusalText(e) })); }
    finally { if (alive.current) setBusy(null); }
  };
  const acceptAll = async () => {
    setBusy('all'); setNote(''); setRefused({});
    try {
      const r = await api.acceptAll(id, ids);
      const out = acceptAllOutcome(r);
      const okIds = new Set((r?.results || []).filter((x) => x.ok).map((x) => x.id));
      if (alive.current) {
        mark(Object.fromEntries([...okIds].map((x) => [x, 'accepted'])));
        setRefused(Object.fromEntries(out.refused.map((x) => [x.id, x.text])));
        setNote(out.text);
      }
      findings.filter((f) => okIds.has(f.id)).forEach(receipt);
    } catch (e) {
      // Some may have been placed before the answer was lost: read again rather than guess.
      if (alive.current) { setNote(`${refusalText(e)} The findings were read again.`); await load(true); }
    } finally { if (alive.current) setBusy(null); }
  };
  return (
    <>
      <div>
        <span className={EYE}>Summary</span>
        <p className="m-0 mt-0.5 whitespace-pre-wrap text-[13px] leading-relaxed" data-testid="session-summary-text">{summary || <span className="text-gray-600 dark:text-gray-400">Not recorded: no summary was made for this session. The review can make one.</span>}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className={`${EYE} flex-1`} data-testid="session-waiting">Proposed findings · {findings.length ? (waiting.length ? `${waiting.length} waiting` : 'none waiting') : 'none proposed'}</span>
        {ids.length > 1 ? <button type="button" className={GHOST} disabled={busy !== null} onClick={acceptAll} data-testid="session-accept-all">{busy === 'all' ? 'Placing…' : `Accept ${findings.length > shown.length ? `the ${ids.length} shown` : `all ${ids.length}`}`}</button> : null}
      </div>
      {note ? <p role="status" className={SUB} data-testid="session-note">{note}</p> : null}
      {shown.length ? (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {shown.map((f) => (
            <li key={f.id} data-testid={`finding-${f.id}`} data-status={f.status} className="flex flex-col gap-1 rounded-lg border border-gray-200 p-2.5 dark:border-gray-700">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded bg-gray-100 px-1.5 py-0.5 text-[10.5px] font-bold text-gray-800 dark:bg-gray-800 dark:text-gray-200">{f.word}</span>
                {f.status !== 'pending' ? <span className="text-[11.5px] font-semibold text-gray-700 dark:text-gray-300">{f.status === 'accepted' ? `✓ Accepted${f.module ? ` · placed in ${f.module}` : ''}` : '— Discarded'}</span> : null}
              </div>
              <b className="text-[13px]">{f.text}</b>
              <q className="text-[12px] italic text-gray-600 dark:text-gray-400">{f.quote || 'Quote not recorded'}</q>
              {refused[f.id] ? <p role="alert" className="m-0 text-[12px] font-semibold text-red-800 dark:text-red-300">Not placed. {refused[f.id]} It stays waiting.</p> : null}
              {f.status === 'pending' ? (
                <div className="flex gap-2">
                  {f.canAccept ? <button type="button" className={SOLID} disabled={busy !== null} aria-label={`Accept: ${f.text}`} onClick={() => decide(f, true)}>{busy === f.id ? 'Placing…' : 'Accept'}</button> : null}
                  <button type="button" className={GHOST} disabled={busy !== null} aria-label={`Discard: ${f.text}`} onClick={() => decide(f, false)}>Discard</button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {findings.length > shown.length ? <p className={SUB}>+ {findings.length - shown.length} more in the review</p> : null}
      <div className="flex flex-wrap items-start gap-2">
        <Link to={`/validate/session/${id}`} className="inline-flex min-h-[44px] flex-1 items-center text-[12.5px] font-bold text-violet-700 underline dark:text-violet-300 md:min-h-0" data-testid="session-review">Open review ›</Link>
        <BuildMenu choices={buildChoices({ summary, findings })} onBuild={(c) => onBuild?.(c, session)} />
      </div>
    </>
  );
}

function BuildMenu({ choices, onBuild }) {
  const [open, setOpen] = useState(false);
  const button = useRef(null);
  const menu = useRef(null);
  useEffect(() => { if (open) menu.current?.querySelector?.('[role="menuitem"]')?.focus(); }, [open]);
  if (!choices.length) return null;
  const close = () => { setOpen(false); button.current?.focus?.(); };
  const onKey = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
    if (e.key === 'Tab') { setOpen(false); return; }
    if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return;
    e.preventDefault();
    const items = [...menu.current.querySelectorAll('[role="menuitem"]')];
    const at = items.indexOf(document.activeElement);
    items[(at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
  };
  return (
    <div className="w-full sm:w-auto">
      <button ref={button} type="button" className={SOLID} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)} data-testid="session-build">Build from this<ChevronDown size={13} aria-hidden="true" /></button>
      {open ? (
        <div className="mt-2 rounded-xl border border-gray-200 bg-white p-1.5 shadow-lg dark:border-gray-700 dark:bg-gray-900">
          <div ref={menu} role="menu" aria-label="Build from this" onKeyDown={onKey} className="flex flex-col">
            {choices.map((c) => (
              <button key={c.entry.id} type="button" role="menuitem" tabIndex={-1} data-command={c.entry.id} onClick={() => { setOpen(false); onBuild(c); }}
                className="flex min-h-[44px] flex-col items-start justify-center rounded-lg px-2.5 py-1.5 text-left hover:bg-violet-50 focus:bg-violet-50 focus:outline focus:outline-2 focus:outline-violet-600 dark:hover:bg-violet-950/40 dark:focus:bg-violet-950/40">
                <b className="text-[13px]">{c.entry.shortLabel}</b>
                <span className="text-[11.5px] text-gray-600 dark:text-gray-400">{c.entry.sectionTitle} › {c.entry.moduleTitle} · {c.why}</span>
              </button>
            ))}
          </div>
          <p className="m-0 px-2.5 py-1.5 text-[11.5px] text-gray-600 dark:text-gray-400">Each opens its form, prefilled. Nothing is written until you save it.</p>
        </div>
      ) : null}
    </div>
  );
}

/** An accepted finding's receipt in the thread (REC3B). */
export function FindingReceipt({ receipt }) {
  return (
    <div role="status" data-testid="finding-receipt" className="flex items-start gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-[12.5px] dark:border-emerald-900 dark:bg-emerald-950/30">
      <span aria-hidden="true" className="mt-0.5 w-4 text-center font-bold text-gray-700 dark:text-gray-200">✓</span>
      <div className="flex min-w-0 flex-1 flex-col">
        <b className="text-gray-900 dark:text-gray-100">{receipt.title}</b>
        <span className="text-gray-700 dark:text-gray-200">{receipt.text}</span>
        <span className="text-[11px] text-gray-600 dark:text-gray-400">{receipt.by}</span>
      </div>
      {receipt.href ? <Link to={receipt.href} className="self-center whitespace-nowrap font-bold text-violet-700 underline dark:text-violet-300">Open ›</Link> : null}
    </div>
  );
}
