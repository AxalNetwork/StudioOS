import React, { useCallback, useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import MeetingBotPanel from './MeetingBotPanel.jsx';
import { interviewSessionsApi } from '../../lib/api/interviewSessions.js';
import { railPressHeaders } from '../../lib/railPage.js';
import { useActiveRecording } from '../../contexts/ActiveRecordingContext';
import { STAGES, STAGE_KEYS, liveRefusal } from '../../lib/activeRecording.js';
import { AssistantBadge } from './AssistantEntry';
import { ChannelOriginBadge } from './ChannelOriginBadge.jsx';
import { channelOf, openingStep } from './assistantSession.js';
import { ModelList, AUDIO } from './RecordSessionSheet';
import InterviewReview from './InterviewReview';
import SessionSummary, { DigestView, EngineLine } from './SessionSummary';
import { engineState, isThread } from './sessionDigestModel.js';
import { ChannelSessionPanel } from './InterviewChannels';
import { clock } from './interviewReviewModel.js';
import { failureView, lifecycle, money } from './sessionLifecycle.js';
import { SessionFailure, SessionStepper } from './SessionLifecycle.jsx';
import ParticipantsTimeline from './ParticipantsTimeline.jsx';
import { botView } from './meetingBotSession.js';
import { chatConsentOf, consentLine } from './chatConsent.js';
import { useRailOption } from '../../ui/railCrumbs';
import { useSessionPlayer } from './sessionPlayer.js';

/**
 * Validate › an interview session (D660, #1473), at `/validate/session/:id`, to
 * `design/incoming/Interview Session.dc.html` (`start`, `record`, `liveoff`,
 * `text`, `review`). On a phone the Recording View covers the screen.
 *
 * EVERY NUMBER IS THE WORKER'S. The clock on screen is the browser's, for the
 * person recording; the duration billed and stored is D657's `active_ms`. The
 * receipt and the meter read `GET /sessions/:id/receipt`; a budget that cannot
 * be read says "Unreadable", never $0.
 *
 * STOP → FINISH → POLL (D685 §5.9). The recorder above the routes stops,
 * flushes, calls `finish` and follows the Worker's processing to the review
 * (`lib/activeRecording.js`). A session whose processing is under way or has
 * failed, opened here after a reload, is handed to it and shown in the live
 * view, from the Worker's processing state. `Transcribe` stays for a stopped
 * session that never reached `finish`.
 *
 * A CHAT'S CONSENT (D754, #1980). A session made from a chat that waits for
 * consent carries `channel_consent`; the page says how consent stands, and a
 * withdrawn one offers "Discard this chat's recording" (`DELETE /sessions/:id`).
 * A chat's voice notes are its session's chunks (D754 W3): while consent stands,
 * Open recording plays them through Customer research's player (`useSessionPlayer`).
 */

const POLL_MS = 3000;
export const SPEAKER_CHOICES = (name) => ['Me', (name || '').trim() || 'Interviewee', 'Speaker ?'];

/** The start step: consent first, and the Worker's own words when it refuses. */
export function StartPanel({ session, error, liveHref = null, busy, onStart, onConsent }) {
  const audio = AUDIO.has(session.channel);
  const given = session.consent_status === 'given';
  return (
    <section className="rounded-2xl border border-axal-hairline p-5 dark:border-gray-800" data-testid="session-start">
      <h2 className="text-[16px] font-bold">Ready to record</h2>
      {audio && !given && (
        <div className="mt-3 space-y-2">
          <p className="text-[13px] text-axal-faint" data-testid="start-consent-note">{session.consent_status === 'declined' ? 'The interviewee declined to be recorded.' : 'Recording consent · Not recorded'}</p>
          <div className="flex flex-wrap gap-1.5">
            {[['verbal', 'Said yes, out loud'], ['written', 'In writing'], ['in_app', 'In the app'], ['pre_agreed', 'Agreed beforehand']].map(([m, l]) => (
              <button key={m} type="button" data-testid={`start-consent-${m}`} onClick={() => onConsent?.(m)} className="rounded-full border border-gray-200 px-3 py-1 text-[12px] font-semibold dark:border-gray-700">{l}</button>
            ))}
          </div>
        </div>
      )}
      {error && (
        <p role="alert" data-testid="start-error" className="mt-3 text-[13px] font-semibold text-red-700 dark:text-red-400">
          {error}
          {liveHref && <>{' '}<Link to={liveHref} className="underline" data-testid="start-error-live">Return to that recording</Link></>}
        </p>
      )}
      <button type="button" data-testid="button-session-start" disabled={busy || (audio && !given)} onClick={onStart}
        className="mt-4 rounded-md bg-violet-700 px-4 py-2 text-[13px] font-bold text-white disabled:cursor-not-allowed disabled:opacity-50">Start recording</button>
      {audio && !given && <p className="mt-2 text-[12px] text-axal-faint">Start unlocks once consent is recorded.</p>}
    </section>
  );
}

/**
 * The review step: the transcript, one tap per speaker. With `time` (the
 * interview record, D697), each passage starts with its time as `[hh:mm:ss]`;
 * this page's own review does not pass it, so it draws no time.
 */
export function TranscriptReview({ segments, intervieweeName, onAssign, time = false, onPlay = null, marks = [], empty = null }) {
  const finals = segments.filter((s) => s.source === 'final');
  const rows = finals.length ? finals : segments;
  // D1455 (#3710, REC4): with nothing to show, one line says why (`empty`); a bare "Not recorded" only where no reason is known.
  if (!rows.length) return <p className="text-[13px] text-axal-faint" data-testid="transcript-empty">{empty || 'Not recorded'}</p>;
  // D1454 (#3710, IV-M3): a mark (GET /sessions/:id) is drawn on the passage whose time holds it.
  const markOf = (s) => (Array.isArray(marks) ? marks : []).filter((m) => Number.isFinite(Number(m?.offset_ms)) && Number.isFinite(Number(s.start_ms))
    && Number(m.offset_ms) >= Number(s.start_ms) && (s.end_ms == null || Number(m.offset_ms) < Number(s.end_ms)));
  return (
    <ol className="space-y-3" data-testid="transcript">
      {rows.map((s) => (
        <li key={s.id} id={`seg-${s.id}`} className="scroll-mt-4 text-[13px]">
          <div className="mb-1 flex flex-wrap items-center gap-1">
            {[...new Set([s.speaker_label, ...SPEAKER_CHOICES(intervieweeName)].filter(Boolean))].map((label) => (
              <button key={label} type="button" data-testid={`speaker-${s.id}-${label}`} aria-pressed={s.speaker_label === label}
                onClick={() => s.speaker_label !== label && onAssign?.(s.id, label)}
                className={`rounded-full border px-2 py-0.5 text-[11px] font-bold ${s.speaker_label === label ? 'border-violet-700 bg-violet-700 text-white' : 'border-gray-200 text-gray-600 dark:border-gray-700 dark:text-gray-300'}`}>{label}</button>
            ))}
          </div>
          <p className="text-gray-800 dark:text-gray-200">
            {time && clock(s.start_ms) && (
              <span className="mr-1.5 font-mono text-[11.5px] tabular-nums text-axal-faint dark:text-gray-400" data-testid={`seg-time-${s.id}`}>{clock(s.start_ms)}</span>
            )}
            {markOf(s).map((m) => <span key={m.id} className="mr-1.5 text-[11.5px] font-bold text-violet-700 dark:text-violet-300" data-testid={`seg-mark-${m.id}`}>⚑ Marked{m.label ? ` · ${m.label}` : ''}</span>)}
            {s.text}
          </p>
          {onPlay && clock(s.start_ms) && (
            <button type="button" onClick={() => onPlay(s)} aria-label={`Play from ${clock(s.start_ms)}`} data-testid={`seg-play-${s.id}`}
              className="mt-1 inline-flex min-h-[32px] items-center gap-1 rounded-md px-2 text-[11.5px] font-bold text-violet-700 hover:bg-violet-50 max-lg:min-h-[44px] dark:text-violet-300 dark:hover:bg-violet-950/30">▶ Play from here</button>
          )}
        </li>
      ))}
    </ol>
  );
}

/** D1455 (#3710, REC5): money in two decimals, the full value on hover; a value not read stays "Not recorded", never $0.00. */
function Money({ micro }) {
  const m = money(micro);
  return m ? <span className="tabular-nums" title={m.full} data-full={m.full}>{m.text}</span> : <span className="text-axal-faint">Not recorded</span>;
}

/** The rail: models, the cost receipt and the meter. */
export function SessionRail({ session, models, receipt }) {
  const live = models?.live?.find((m) => m.model === session.live_model);
  const fin = models?.final?.find((m) => m.model === session.final_model);
  return (
    <aside className="space-y-4 text-[12px]" data-testid="session-rail">
      {/* D684: a Zoom or Meet session's words are the provider's transcript; no model of ours made them. */}
      {AUDIO.has(session.channel) && !channelOf(session) && session.submitted_via !== 'meeting_bot' && (
        <section>
          <h3 className="mb-1 text-[11px] font-bold uppercase text-axal-faint">Speech to text</h3>
          <p>Live: <strong>{session.live_model ? (live?.label || session.live_model) : 'Off'}</strong></p>
          <p>Final: <strong>{fin?.label || session.final_model || 'Not recorded'}</strong></p>
          {models === null && <p className="text-axal-faint">Unreadable: the model list could not be read.</p>}
          {models && (
            <details className="mt-1"><summary className="cursor-pointer text-axal-muted">All models</summary>
              <ModelList kind="rail-live" models={models.live} value={session.live_model} onChange={() => {}} />
              <ModelList kind="rail-final" models={models.final} value={session.final_model} onChange={() => {}} />
            </details>
          )}
        </section>
      )}
      <section data-testid="session-receipt">
        <h3 className="mb-1 text-[11px] font-bold uppercase text-axal-faint">Cost receipt</h3>
        {receipt === undefined ? <p className="text-axal-faint">Reading…</p>
          : receipt === null ? <p className="text-axal-faint">Unreadable: the receipt could not be read.</p>
            : receipt.items.length === 0 ? <p className="text-axal-faint" data-testid="session-receipt-empty">Nothing was charged for this session.</p>
              : (
                <ul className="space-y-0.5">
                  {receipt.items.map((r, i) => (
                    <li key={i} className="flex justify-between gap-2">
                      <span>{r.kind} · {r.model}{r.fallback_used ? ' (fallback)' : ''}{r.outcome !== 'ok' && r.outcome ? ` · ${r.outcome}` : ''}</span>
                      <Money micro={r.cost_microusd} />
                    </li>
                  ))}
                </ul>
              )}
      </section>
      <section data-testid="session-meter">
        <h3 className="mb-1 text-[11px] font-bold uppercase text-axal-faint">Meter</h3>
        {receipt ? (
          <>
            <p className="flex justify-between"><span>This session</span><Money micro={receipt.total_cost_microusd} /></p>
            {receipt.budget ? (
              <>
                {receipt.budget.day_left_microusd != null && <p className="flex justify-between"><span>Left today</span><Money micro={receipt.budget.day_left_microusd} /></p>}
                <p className="flex justify-between"><span>Left this month</span><Money micro={receipt.budget.month_left_microusd} /></p>
              </>
            ) : <p className="text-axal-faint" data-testid="meter-unreadable">{receipt.budget_error || 'Unreadable'}</p>}
          </>
        ) : <p className="text-axal-faint">{receipt === null ? 'Unreadable' : 'Reading…'}</p>}
      </section>
    </aside>
  );
}

/**
 * The review step's calls (D658, #1494), as functions over a state setter so
 * a test can drive them with a fake API. Each failure is kept as the thrown
 * error, so `InterviewReview` can tell a budget refusal from a writer's
 * refusal from a citation refusal by the Worker's own fields.
 */
export function makeReviewActions({ api, sessionId, set, onSpent, isLive = () => true }) {
  // D778 part 8 (#2103): a run answers only the session it was pressed on.
  // Once `isLive` says another session is open, its result, refusal and
  // re-reads are dropped, so the old session's placements never land in the new view.
  const put = (fn) => { if (isLive()) set(fn); };
  const spent = () => { if (isLive()) onSpent?.(); };
  const reload = async () => {
    if (!isLive()) return;
    try { const read = await api.placements(sessionId); put((st) => ({ ...st, read })); } catch { put((st) => ({ ...st, read: null })); }
  };
  return {
    reload,
    async structure(model) {
      set((st) => ({ ...st, running: true, runError: null }));
      // Only a model id is sent; anything else (a click event, say) is no model, so the Worker picks its default (#1589).
      // D778 part 8: the press names its own option, keeping the mounted rail's page.
      try { if (model?.output && typeof api.retryOutput === 'function') { await api.retryOutput(sessionId, model.output); } else await api.structure(sessionId, typeof model === 'string' && model ? model : undefined, railPressHeaders('structure:transcript')); await reload(); } catch (e) {
        put((st) => ({ ...st, runError: e }));
        // A timeout is not a refusal: the server may have saved placements.
        // Read them without repeating the paid write; retain the uncertain outcome.
        if (e?.code === 'timeout') await reload();
      }
      put((st) => ({ ...st, running: false }));
      spent();
    },
    async accept(id, payload) {
      set((st) => ({ ...st, busyId: id, errors: { ...st.errors, [id]: null } }));
      try { await api.accept(id, payload); await reload(); } catch (e) { set((st) => ({ ...st, errors: { ...st.errors, [id]: e } })); }
      set((st) => ({ ...st, busyId: null }));
    },
    /** D757 (#1927): Accept all for one module, each placement through its own Accept; every outcome is kept. */
    async acceptAll(slug) {
      set((st) => ({ ...st, acceptAll: { ...st.acceptAll, [slug]: { busy: true, result: null, error: null } } }));
      try {
        const result = await api.acceptAll(sessionId, slug);
        set((st) => ({ ...st, acceptAll: { ...st.acceptAll, [slug]: { busy: false, result, error: null } } }));
      } catch (e) {
        set((st) => ({ ...st, acceptAll: { ...st.acceptAll, [slug]: { busy: false, result: null, error: e } } }));
      }
      await reload();
    },
    async discard(id) {
      set((st) => ({ ...st, busyId: id, errors: { ...st.errors, [id]: null } }));
      try { await api.discard(id); await reload(); } catch (e) { set((st) => ({ ...st, errors: { ...st.errors, [id]: e } })); }
      set((st) => ({ ...st, busyId: null }));
    },
    async ask(question) {
      set((st) => ({ ...st, ask: { busy: true, result: null, error: null } }));
      try {
        const result = await api.ask(sessionId, question, railPressHeaders('ask:transcript'));
        put((st) => ({ ...st, ask: { busy: false, result, error: null } }));
      } catch (e) {
        put((st) => ({ ...st, ask: { busy: false, result: null, error: e } }));
      }
      spent();
    },
  };
}

export const REVIEW_INITIAL = { read: undefined, running: false, runError: null, errors: {}, busyId: null, ask: {}, acceptAll: {} };

export const OUTPUT_POLL_LIMIT_MS = 15 * 60 * 1000;
/** The review step, mounted: reads the placements and wires each action. */
export function ReviewStep({ api, sessionId, theme, receiptItems, onSpent, grouped = null }) {
  const [st, setSt] = useState(REVIEW_INITIAL);
  const pollStarted = React.useRef(Date.now());
  const [pollExpired, setPollExpired] = useState(false);
  // D778 part 8: each session's actions carry their own liveness, ended when another session opens.
  const actions = React.useMemo(() => {
    const live = { current: true };
    return { ...makeReviewActions({ api, sessionId, set: setSt, onSpent, isLive: () => live.current }), live };
  }, [api, sessionId, onSpent]);
  const opened = React.useRef(sessionId);
  useEffect(() => {
    actions.live.current = true;
    // Another session: its state starts clean rather than inheriting a running press.
    if (opened.current !== sessionId) { opened.current = sessionId; setSt(REVIEW_INITIAL); }
    pollStarted.current = Date.now(); setPollExpired(false);
    actions.reload();
    return () => { actions.live.current = false; };
  }, [actions, sessionId]);
  useEffect(() => {
    if (pollExpired || !st.read?.outputs?.some((o) => ['queued', 'running'].includes(o.status) && !o.retryable)) return undefined;
    const remaining = OUTPUT_POLL_LIMIT_MS - (Date.now() - pollStarted.current);
    const timer = setTimeout(() => {
      if (remaining <= 3000) setPollExpired(true);
      else actions.reload();
    }, Math.max(0, Math.min(3000, remaining)));
    return () => clearTimeout(timer);
  }, [st.read, actions, pollExpired]);
  // D771 (#2097): a structuring run or a question at the transcript is the rail's option while it runs.
  useRailOption(st.running ? 'structure:transcript' : null, 'Structure the transcript');
  useRailOption(st.ask?.busy ? 'ask:transcript' : null, 'Ask');
  if (st.read === undefined) return <p className="text-[13px] text-axal-faint">Reading the placements…</p>;
  if (st.read === null) return <p role="alert" className="text-[13px] text-red-700 dark:text-red-400">Unreadable: the placements could not be read.</p>;
  return (
    <InterviewReview
      theme={theme} read={pollExpired ? { ...st.read, outputs: st.read.outputs?.map((o) => ({ ...o, retryable: o.retryable || ['queued','running'].includes(o.status) })) } : st.read} running={st.running} runError={st.runError} errors={st.errors} busyId={st.busyId}
      onAccept={actions.accept} onDiscard={actions.discard} onStructure={(model) => { pollStarted.current = Date.now(); setPollExpired(false); return actions.structure(model); }}
      ask={st.ask} onAsk={actions.ask} receiptItems={receiptItems}
      grouped={grouped || !!st.read?.outputs} onAcceptAll={actions.acceptAll} acceptAll={st.acceptAll}
    />
  );
}

function useDarkTheme() {
  const [dark, setDark] = useState(() => typeof document !== 'undefined' && document.documentElement.classList.contains('dark'));
  useEffect(() => {
    if (typeof MutationObserver === 'undefined') return undefined;
    const o = new MutationObserver(() => setDark(document.documentElement.classList.contains('dark')));
    o.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    return () => o.disconnect();
  }, []);
  return dark ? 'dark' : 'light';
}

/**
 * D754 §4, §11: "Waiting for <Name> to agree", "Agreed in WhatsApp at <time>",
 * "Declined in WhatsApp" or "<Name> withdrew consent", with the discard.
 */
export function ChatConsentLine({ consent, name, provider, onDiscard, when }) {
  const [confirm, setConfirm] = useState(false);
  const [state, setState] = useState({ busy: false, error: null });
  const line = consentLine(chatConsentOf({ consent }), name, { provider, ...(when ? { when } : {}) });
  if (!line) return null;
  const discard = async () => {
    if (state.busy) return;
    setState({ busy: true, error: null });
    try { await onDiscard(); } catch (e) { setState({ busy: false, error: e?.message || 'The recording could not be discarded.' }); }
  };
  const tone = line.kind === 'given' ? 'text-emerald-800 dark:text-emerald-300' : line.kind === 'waiting' ? 'text-amber-800 dark:text-amber-300' : 'text-red-700 dark:text-red-300';
  return (
    <section role="status" className="rounded-2xl border border-axal-hairline p-4 text-[13px] dark:border-gray-800" data-testid="chat-consent" data-kind={line.kind}>
      <p className={`m-0 font-semibold ${tone}`} data-testid="chat-consent-line">{line.text}</p>
      {line.kind === 'withdrawn' && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {!confirm
            ? <button type="button" onClick={() => setConfirm(true)} className="text-[12.5px] font-semibold text-red-700 underline dark:text-red-300" data-testid="button-discard-chat">Discard this chat's recording</button>
            : (
              <>
                <span className="text-[12.5px] text-gray-700 dark:text-gray-300">This deletes the session and its transcript.</span>
                <button type="button" onClick={discard} disabled={state.busy} className="rounded-md bg-red-600 px-3 py-1.5 text-[12.5px] font-bold text-white hover:bg-red-700 disabled:opacity-50 dark:bg-red-500 dark:hover:bg-red-600" data-testid="button-confirm-discard-chat">{state.busy ? 'Discarding…' : 'Discard'}</button>
                <button type="button" onClick={() => setConfirm(false)} disabled={state.busy} className="text-[12.5px] font-semibold text-axal-muted underline dark:text-gray-400">Keep</button>
              </>
            )}
        </div>
      )}
      {state.error && <p role="alert" className="m-0 mt-1 text-[12.5px] font-semibold text-red-700 dark:text-red-400">{state.error}</p>}
    </section>
  );
}

/**
 * A chat's voice notes (D754 §5, #1980): Open recording, as on Customer research.
 * Drawn only for a chat's session (WhatsApp, Telegram) with stored audio whose consent stands; the
 * audio route refuses every other one.
 */
const CHAT_CHANNELS = new Set(['whatsapp', 'telegram']);
export function ChannelVoiceNotes({ api, session, chunks, consent }) {
  const { player, held, audioError, open } = useSessionPlayer(api, session?.id ?? null);
  const count = Array.isArray(chunks) ? chunks.length : 0;
  if (!CHAT_CHANNELS.has(channelOf(session)) || count === 0) return null;
  if (consent?.required && chatConsentOf({ consent }).status !== 'given') return null;
  return (
    <section className="space-y-2 rounded-2xl border border-axal-hairline p-4 text-[13px] dark:border-gray-800" data-testid="channel-voice-notes">
      <div className="flex flex-wrap items-center gap-2">
        <p className="m-0 font-semibold">{count === 1 ? '1 voice note' : `${count} voice notes`}</p>
        <button type="button" onClick={open} className="rounded-md bg-violet-700 px-3 py-1.5 text-[12px] font-bold text-white hover:bg-violet-800" data-testid="button-open-voice-notes">Open recording</button>
      </div>
      <audio ref={player} controls className={held.current.urls.length ? 'w-full' : 'hidden'} data-testid="voice-notes-player" />
      {audioError && <p role="alert" className="m-0 text-[12.5px] font-semibold text-red-700 dark:text-red-400" data-testid="voice-notes-error">{audioError}</p>}
    </section>
  );
}

export default function InterviewSessionPage({ api = interviewSessionsApi }) {
  const { id } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const theme = useDarkTheme();
  const { state: rec, recorder } = useActiveRecording();
  const [data, setData] = useState(undefined);
  const [models, setModels] = useState(undefined);
  const [receipt, setReceipt] = useState(undefined);
  const [error, setError] = useState(null);
  const [startError, setStartError] = useState(null);
  // #1588: a Start refused because this tab is still recording another session offers that one.
  const [startLive, setStartLive] = useState(null);
  const [adoptNote, setAdoptNote] = useState(null);
  const [busy, setBusy] = useState(false);
  const [digestBusy, setDigestBusy] = useState(false);
  const [digestError, setDigestError] = useState(null);
  // D1455 (#3710): the bot read the panel holds, for the one stepper and the one failure panel.
  const [botRead, setBotRead] = useState(undefined);
  // #4018 (REC3): the bot's latest roster, read by the panel's poll, for the participants timeline.
  const [botParticipants, setBotParticipants] = useState(undefined);
  const [retry, setRetry] = useState({ busy: false, error: null });
  // D771 (#2097): Summarise and Transcribe run a model (Keep and Edit do not), so each names itself to the rail while it runs.
  const [summarising, setSummarising] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  useRailOption(summarising ? 'summarise:session' : null, 'Summarise');
  useRailOption(transcribing ? 'transcribe:recording' : null, 'Transcribe');
  // D778 part 8: the session open now; a Summarise answers only the one it was pressed on.
  const openId = React.useRef(id);
  openId.current = id;
  useEffect(() => { setDigestBusy(false); setSummarising(false); setDigestError(null); }, [id]);

  const load = useCallback(() => api.get(id).then((r) => { setData(r); return r; }).catch((e) => { setError(e?.message || 'Unreadable'); setData(null); }), [api, id]);
  const loadReceipt = useCallback(() => api.receipt(id).then(setReceipt).catch(() => setReceipt(null)), [api, id]);

  useEffect(() => { load(); loadReceipt(); api.models().then(setModels).catch(() => setModels(null)); }, [api, load, loadReceipt]);
  // §5.9.5: processing under way, or failed, and not followed in this tab: the live view shows it from the Worker's state.
  const followed = rec.session?.id != null && data?.session && String(rec.session.id) === String(data.session.id);
  const inFlight = !!data?.session && !followed && !!data?.processing?.stage && data.processing.stage !== 'done';
  // #1588: never handed over while this tab records another session, which
  // would leave that one's microphone running; the page shows it itself.
  const recordingOther = inFlight && !!liveRefusal(rec, recorder.isCapturing());
  // #1933: a session imported from a chat, an assistant or a call (`submitted_via`)
  // has nothing to capture, so it never opens the Recording View; the page shows its processing.
  const imported = inFlight && !!String(data?.session?.submitted_via || '').trim();
  const handOver = inFlight && !recordingOther && !imported;
  useEffect(() => {
    if (!handOver) return;
    recorder.follow({ session: data.session, interview: location.state?.interview || data.interview || null, processing: data.processing, callLabel: data.call_label ?? null });
    navigate(`/validate/record/live?session=${encodeURIComponent(data.session.id)}`, { replace: true });
  }, [handOver, data, recorder, navigate, location.state]);
  // Poll while the Worker transcribes, or processes an imported session here.
  useEffect(() => {
    // D757 (#1927): and while the engine summarises, so the draft appears when it is written.
    const digesting = ['queued', 'running'].includes(data?.session?.digest_status);
    if (data?.session?.status !== 'transcribing' && !imported && !digesting) return undefined;
    const t = setTimeout(() => { load(); }, POLL_MS);
    return () => clearTimeout(t);
  }, [data, imported, load]);

  if (data === undefined) return <div className="p-6 text-[13px] text-axal-faint">Reading the session…</div>;
  if (data === null) return <div role="alert" className="p-6 text-[13px] text-red-700">{error}</div>;
  const { session, segments = [], marks = [], chunks = [] } = data;
  // The lightbox passes the interview it opened from; after a reload the session read carries it.
  const interview = location.state?.interview || data.interview || null;
  const intervieweeName = (interview?.interviewee_name || '').trim() || null;
  // D685 §5.6: the recording lives above the routes. This page hands it over and links to it.
  const mine = rec.session?.id != null && String(rec.session.id) === String(session.id);
  const live = `/validate/record/live?session=${encodeURIComponent(session.id)}`;

  /** Start, in this click: the recorder opens the microphone, then posts start (§5.6.5). */
  const refuseOverLive = () => {
    const held = liveRefusal(recorder.getSnapshot(), recorder.isCapturing());
    if (!held) return false;
    setStartError(held.text);
    setStartLive(`/validate/record/live?session=${encodeURIComponent(held.sessionId)}`);
    return true;
  };
  const start = async () => {
    setStartError(null); setStartLive(null);
    // Refused before the microphone opens or anything is posted (#1588).
    if (refuseOverLive()) return;
    // In this click, before anything is awaited (§5.6.5): the microphone and
    // the AudioContext, so iOS Safari does not start the context suspended.
    // A video call asks in its own click, "Share the call's tab".
    if (AUDIO.has(session.channel) && session.channel !== 'video') recorder.prepare?.();
    setBusy(true);
    try {
      const r = await recorder.begin({ session, interview, callLabel: data.call_label ?? null, points: data.points || [], video: session.channel === 'video' });
      if (r === 'busy') { refuseOverLive(); return; }
      if (r === 'refused') { setStartError(recorder.getSnapshot().error); return; }
      navigate(live);
    } catch (e) {
      recorder.release?.();
      // The Worker's 409 `consent_not_recorded` — in its own words.
      setStartError(e?.message || 'The session could not start.');
    } finally { setBusy(false); }
  };

  /**
   * A session left recording or paused with no capture in this tab (a reload,
   * another tab): it is paused, and resumed by hand with its seqs continued
   * (§5.6.6, §5.6.7). #1584's active read makes this automatic on app load.
   */
  const adopt = async () => {
    setBusy(true); setAdoptNote(null);
    try {
      const r = await recorder.adopt({ session, interview, callLabel: data.call_label ?? null, points: data.points || [], storedSeqs: chunks.map((c) => c.seq) });
      // #1588: the tab that holds it keeps it; nothing here pauses it.
      if (r === 'other_tab') { setAdoptNote('This recording is live in another tab. Go back to that tab to pause, resume or stop it.'); return; }
      if (r === 'busy') { setAdoptNote(liveRefusal(recorder.getSnapshot(), true)?.text || 'You are already recording another session.'); return; }
      navigate(live);
    } finally { setBusy(false); }
  };

  const consent = async (method) => {
    try { const r = await api.setConsent(session.id, 'given', method); setData((d) => ({ ...d, session: r.session })); setStartError(null); } catch (e) { setStartError(e?.message); }
  };

  const assign = async (segId, label) => {
    await api.setSpeaker(session.id, segId, label);
    setData((d) => ({ ...d, segments: d.segments.map((s) => (s.id === segId ? { ...s, speaker_label: label } : s)) }));
  };

  const botSession = session.submitted_via === 'meeting_bot';
  const recording = !botSession && ['recording', 'paused'].includes(session.status);
  // D1455 (REC1, REC2): one status for the bot and the processing, and one failure panel.
  // A bot session waits for its bot read; an unreadable read is drawn Unreadable, never a guessed step.
  const bot = botSession && botRead && !botRead.unreadable ? (botRead.bot ?? null) : null;
  const showLife = botSession ? botRead !== undefined : (imported || recordingOther || !!data.processing?.stage);
  const life = showLife ? lifecycle({ bot: botSession && botRead?.bot !== null ? (bot || { status: 'unreadable' }) : null, session, processing: data.processing }) : null;
  // #1588: while this tab records another session, the page only shows the stage (`processing-here`); it starts nothing here.
  const botShown = bot ? botView({ bot }) : null;
  // D5813: a recognised Teams refusal brings its cause, the organizer's action and the fallbacks.
  const failure = life && !recordingOther ? failureView(life, { botFailure: botShown?.failure ?? null, processingError: data.processing?.error || null, blocked: botShown?.blocked ? botShown : null }) : null;
  const interviewId = interview?.id ?? session.interview_id ?? null;
  const retryHref = interviewId != null ? `/validate/record?interview=${encodeURIComponent(interviewId)}&project_id=${encodeURIComponent(session.project_id)}` : null;
  // D5813: the member's own interview record, so a refused run never strands them on this session.
  const interviewHref = interviewId != null ? `/validate/customer-research/${encodeURIComponent(interviewId)}?project_id=${encodeURIComponent(session.project_id)}` : null;
  const setupIncomplete = session.setup_complete_at === null;
  const setupHref = retryHref && session.client_key
    ? `${retryHref}&setup_key=${encodeURIComponent(session.client_key)}`
    : retryHref;
  const runAgain = async () => {
    setRetry({ busy: true, error: null });
    try { await api.process(session.id); setRetry({ busy: false, error: null }); await load(); loadReceipt(); }
    catch (e) { setRetry({ busy: false, error: e?.data?.detail || e?.message || 'Processing could not start again.' }); }
  };
  const failureDetails = failure ? [
    ...(bot?.failure_code ? [['Bot', bot.failure_code]] : []),
    ...(data.processing?.stage ? [['Processing', data.processing.stage]] : []),
    ...(data.processing?.failed_stage ? [['Failed at', data.processing.failed_stage]] : []),
    ...(Number.isSafeInteger(bot?.started_at) ? [['Started', new Date(bot.started_at).toISOString()]] : []),
    ...(Number.isSafeInteger(bot?.ended_at) ? [['Ended', new Date(bot.ended_at).toISOString()]] : []),
    ['Session', String(session.id)],
  ] : [];

  const reviewFirst = openingStep(session) === 'review';
  // D684: a channel session still waiting for its messages or its call's transcript.
  const waiting = openingStep(session) === 'channel';
  // D757 (#1927): the engine's state, the digest (Keep, Edit), and the forced runs when it did not run.
  const engine = engineState(session);
  const keep = async () => {
    setDigestBusy(true); setDigestError(null);
    try { const r = await api.keepDigest(session.id); setData((d) => ({ ...d, digest: r.digest })); } catch (e) { setDigestError(e?.data?.detail || e?.message || 'The summary could not be kept.'); }
    setDigestBusy(false);
  };
  const editDigest = async (edit) => {
    setDigestBusy(true); setDigestError(null);
    try { const r = await api.editDigest(session.id, edit); setData((d) => ({ ...d, digest: r.digest })); setDigestBusy(false); return true; } catch (e) { setDigestError(e?.data?.detail || e?.message || 'The edit could not be saved.'); setDigestBusy(false); return false; }
  };
  const summarise = async () => {
    const pressedFor = id;
    const current = () => openId.current === pressedFor;
    setDigestBusy(true); setSummarising(true); setDigestError(null);
    try {
      await api.summarise(session.id, undefined, railPressHeaders('summarise:session'));
      if (current()) await load();
    } catch (e) {
      if (current()) setDigestError(e?.data?.detail || e?.message || 'The summary could not be written.');
    }
    if (!current()) return;
    setDigestBusy(false); setSummarising(false); loadReceipt();
  };
  const review = ['transcribed', 'structured', 'reviewed'].includes(session.status) && (
    <section data-testid="session-review" data-first={reviewFirst ? 'true' : 'false'} className="space-y-2">
      <h2 className="text-[16px] font-bold">Review</h2>
      <EngineLine session={session} />
      {data.digest
        ? <DigestView digest={data.digest} writer segments={segments} session={session} busy={digestBusy} error={digestError} onKeep={keep} onEdit={editDigest} partial={data.summary?.partial ?? null} />
        : <SessionSummary summary={data.summary || null} segments={segments} canSummarise={!engine?.busy} busy={digestBusy} error={digestError} onSummarise={summarise} withdrawn={data.withdrawal?.text ?? null} />}
      <ReviewStep api={api} sessionId={session.id} theme={theme} receiptItems={receipt === null ? null : receipt?.items} onSpent={loadReceipt}
        grouped={{ segments, interviewee: intervieweeName, thread: isThread(session) }} />
    </section>
  );

  return (
    <div className="mx-auto grid max-w-6xl gap-6 p-4 md:grid-cols-[1fr_280px] md:p-6" data-testid="interview-session-page">
      <main className="min-w-0 space-y-4">
        <nav className="flex items-center gap-2 text-[12px]"><Link to={`/validate/customer-research?project_id=${session.project_id}`} className="text-axal-muted underline dark:text-gray-400">Customer research</Link><AssistantBadge session={session} /><ChannelOriginBadge session={session} /></nav>
        {error && <p role="alert" className="text-[13px] font-semibold text-red-700 dark:text-red-400">{error}</p>}
        {setupIncomplete && (
          <section className="rounded-2xl border border-amber-300 bg-amber-50 p-5 dark:border-amber-800 dark:bg-amber-950/30" data-testid="session-setup-incomplete">
            <h2 className="m-0 text-[16px] font-bold">Session setup did not finish</h2>
            <p className="mt-1 text-[13px] text-axal-muted dark:text-gray-300">Nothing can be recorded, uploaded or sent to a meeting until setup finishes.</p>
            <div className="mt-3 flex flex-wrap gap-2">
              {setupHref && <Link to={setupHref} className="rounded-md bg-violet-700 px-3 py-1.5 text-[12.5px] font-bold text-white hover:bg-violet-800" data-testid="finish-session-setup">Finish setup</Link>}
              <button type="button" onClick={async () => { await api.remove(session.id); navigate(`/validate/customer-research?project_id=${session.project_id}`, { replace: true }); }}
                className="rounded-md border border-red-300 px-3 py-1.5 text-[12.5px] font-bold text-red-700 hover:bg-red-50 dark:border-red-800 dark:text-red-300" data-testid="delete-incomplete-session">Delete</button>
            </div>
          </section>
        )}
        {data.channel_consent?.required && (
          <ChatConsentLine consent={data.channel_consent} name={intervieweeName} provider={session.submitted_via}
            onDiscard={async () => { await api.remove(session.id); navigate(`/validate/customer-research?project_id=${session.project_id}`, { replace: true }); }} />
        )}
        <ChannelVoiceNotes api={api} session={session} chunks={chunks} consent={data.channel_consent} />
        {life && <SessionStepper view={life} />}
        {botSession && botRead?.bot !== null && <ParticipantsTimeline participants={botParticipants} bot={botRead?.bot || null} segments={segments} />}
        {failure && <SessionFailure failure={failure} details={failureDetails} onRetry={runAgain} retrying={retry.busy} error={retry.error} retryHref={retryHref} interviewHref={failure.retry === 'new-session' ? interviewHref : null} />}
        {!setupIncomplete && botSession && <MeetingBotPanel sessionId={session.id} api={api} onStatus={load} onRead={setBotRead} onParticipants={setBotParticipants} hideFailure hideParticipants />}
        {!setupIncomplete && session.status === 'draft' && !botSession && (waiting
          ? <ChannelSessionPanel session={session} onChanged={() => { load(); loadReceipt(); }} />
          : <StartPanel session={session} error={startError} liveHref={startLive} busy={busy} onStart={start} onConsent={consent} />)}
        {recording && (
          <section className="rounded-2xl border border-axal-hairline p-5 dark:border-gray-800" data-testid="session-recording">
            {mine ? (
              <>
                <h2 className="m-0 text-[16px] font-bold">{session.status === 'paused' ? 'Paused' : 'Recording'}</h2>
                <p className="mt-1 text-[13px] text-axal-muted">The recording continues while you move around StudioOS.</p>
                <Link to={live} className="mt-3 inline-block rounded-md bg-violet-700 px-3 py-1.5 text-[12.5px] font-bold text-white hover:bg-violet-800" data-testid="link-open-recording">Open the recording</Link>
              </>
            ) : (
              <>
                <h2 className="m-0 text-[16px] font-bold">This recording was interrupted</h2>
                <p className="mt-1 text-[13px] text-axal-muted">It was {session.status === 'paused' ? 'paused' : 'recording'} in another tab or before the page reloaded. Resume it here: it carries on after the audio already saved.</p>
                <button type="button" onClick={adopt} disabled={busy} className="mt-3 rounded-md bg-violet-700 px-3 py-1.5 text-[12.5px] font-bold text-white hover:bg-violet-800 disabled:opacity-50" data-testid="button-adopt-recording">Resume here</button>
                {adoptNote && <p role="status" className="mt-2 text-[13px] font-semibold text-amber-800 dark:text-amber-300" data-testid="adopt-note">{adoptNote}</p>}
              </>
            )}
          </section>
        )}
        {(recordingOther || imported) && !failure && (
          <section role="status" className="rounded-2xl border border-axal-hairline p-4 text-[13px] dark:border-gray-800" data-testid="processing-here">
            <p className="m-0 font-semibold">
              {data.processing.stage === 'failed' ? 'Processing stopped' : `Processing · ${STAGES[STAGE_KEYS.indexOf(data.processing.stage)] || 'under way'}`}
            </p>
            {data.processing.error && <p className="m-0 mt-1 text-amber-800 dark:text-amber-300">{data.processing.error}</p>}
            {recordingOther && <p className="m-0 mt-1 text-axal-muted dark:text-gray-400">You are recording another session. Its processing view opens here once you stop that one.</p>}
          </section>
        )}
        {session.status === 'transcribing' && <p className="text-[13px] text-axal-faint" data-testid="session-transcribing">Transcribing…</p>}
        {data.processing?.stage === 'done' && data.processing.error && <p role="status" className="text-[13px] font-semibold text-amber-800 dark:text-amber-300" data-testid="processing-note">{data.processing.error}</p>}
        {['stopped', 'transcribed', 'structured', 'reviewed'].includes(session.status) && (
          <section className="space-y-3">
            <h2 className="text-[16px] font-bold">Transcript</h2>
            {session.status === 'stopped' && AUDIO.has(session.channel) && !botSession && (
              <button type="button" onClick={async () => { setTranscribing(true); try { await api.transcribe(session.id, session.final_model, railPressHeaders('transcribe:recording')); } catch (e) { setError(e?.message); } setTranscribing(false); load(); loadReceipt(); }} className="rounded-md bg-violet-700 px-3 py-1.5 text-[12px] font-bold text-white">Transcribe</button>
            )}
            {/* D668: a session an assistant submitted opens on the review step, above its transcript. */}
            {reviewFirst && review}
            <TranscriptReview segments={segments} intervieweeName={intervieweeName} onAssign={assign} empty={data.withdrawal?.text || (failure ? 'No transcript: this session stopped before one was written. Try again above.' : 'No transcript was written for this session.')} />
            {!reviewFirst && review}
            {marks.length > 0 && (
              <ul className="text-[12px] text-axal-muted">{marks.map((m) => <li key={m.id}>Marked at {Math.floor(m.offset_ms / 60000)}:{String(Math.floor((m.offset_ms % 60000) / 1000)).padStart(2, '0')}{m.label ? ` · ${m.label}` : ''}</li>)}</ul>
            )}
          </section>
        )}
      </main>
      <SessionRail session={session} models={models} receipt={receipt} />
    </div>
  );
}
