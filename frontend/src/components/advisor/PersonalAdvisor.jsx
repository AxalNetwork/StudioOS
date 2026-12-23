/**
 * Task #12 (AC-3) — the chatbot UI. Titled **Eadwyn AI**.
 *
 * THE FILENAME IS THE OLD NAME AND THE HEADER IS NOT. `ui/README.md` states the
 * rule this now follows — "The assistant is called Eadwyn. Its copy must avoid
 * regulated wording — 'advisor', 'advice', 'recommendation', 'fiduciary' are
 * lint-enforced out of AI naming and surfaces" — and this header was the
 * product naming the model in exactly the word the rule bans.
 * `check-regulated-wording.mjs` has scanned this file all along; it stayed
 * green only because the string was on record in its baseline, with the reason
 * "renaming it is a product and marketing decision, not a lint fix. Tracked
 * separately." That decision has now been made, and the baseline entry is gone
 * with the string. The module path is unchanged: renaming the file moves every
 * importer and is not part of the naming decision.
 *
 * Persistent dashboard chatbot that profiles every user via Q&A,
 * streams LLM-powered "explain this" answers via SSE, and shows
 * per-page completion rings linking to the page each answer lands
 * on. Replaces the legacy "Tell us about yourself" PersonaTile slot
 * on the Dashboard.
 *
 * Behaviour:
 *  - Mobile (`< md`): inline card in the dashboard slot, with the chat
 *    column capped at `max-h-[60vh]` so the transcript scrolls inside
 *    the widget instead of taking over the viewport.
 *  - Desktop (`md+`): pinned card in the dashboard slot. Right rail
 *    (section focus + per-page rings) is desktop-only.
 *  - A fullscreen view mode (`viewMode: 'normal' | 'fullscreen'`) lets
 *    the chat take over the viewport via a fixed-inset overlay; the
 *    header's maximize button opens it and a filled "Back to dashboard"
 *    pill, an outlined "Normal view" pill, or Escape return to the card.
 *    (Replaces the legacy minimise-to-bubble pattern.)
 *  - Conversation state persists across reloads via the
 *    `advisor:state` localStorage key (view mode + last seen
 *    conversation_id) — the actual transcript lives server-side and
 *    is re-hydrated by GET `/advisor/conversations/:id`.
 *
 * Wire contract (mirrors AC-1):
 *   POST /advisor/start        → { conversation_id, persona, progress, next_question, complete }
 *   POST /advisor/answer       → answer envelope (also accepts SSE; we use JSON here)
 *   POST /advisor/skip
 *   POST /advisor/explain      → SSE  events: delta {text} | done | error
 *   GET  /advisor/progress     → { total, answered, skipped, percent, complete, conversation_id }
 *   GET  /advisor/conversations/:id → { messages, answers, progress }
 */
import React, { useCallback, useEffect, useId, useMemo, useReducer, useRef, useState } from 'react';
import { safeExternalUrl } from '../../lib/url';
import { Link, useNavigate } from 'react-router-dom';
import {
  AudioLines,
  Send, X, Maximize2, Minimize2, LayoutDashboard, HelpCircle,
  Loader2, CheckCircle2, ArrowRight, MessageSquare, SkipForward, BookOpen,
  Mic, MicOff, Ticket, Zap,
} from 'lucide-react';
import { api, getActiveCompanyId, spinoutLab as spinoutLabApi } from '../../lib/api';
import { railPressHeaders } from '../../lib/railPage.js';
import { orientationMessage, shouldOrient } from '../../lib/eadwynOrientation';
import { historyUnreadableNotice, isHistoryUnreadable, openingState, readToolMessage, toolEnvelopeText } from '../../lib/advisor/transcript.js';
import { ToolPreview, UnreadableNotice } from './transcriptPieces';
import { COMMAND_NOT_READY, intentOf, routeComposerSend } from '../../lib/advisor/composerIntent.js';
import { answerOutcome, dropUnsent, keepUnsent, keyFor, newClientKey, retryPlan, sendAnswerLine, sendLabel, unsentReason } from '../../lib/advisor/composerSend.js';
import { SendState } from './sendState.jsx';
import { getActiveProject, useActiveProject } from '../../lib/activeProject.js';
import { useActiveCompany } from '../../contexts/ActiveCompanyContext.js';
import { rowOf, spaceOf } from '../../lib/commands/pickerModel.js';
import { ENTRIES, visibleTo } from '../../lib/commands/registry.js';
import { useActiveRecording, useNow } from '../../contexts/ActiveRecordingContext';
import { elapsedMs, pillVariant } from '../../lib/activeRecording';
import { short } from '../../pages/founder/recordingClock';
import { useChatRecordings } from './useChatRecordings.js';
import { hhmm, threadWithCards } from './threadWithCards.js';
import { safeReadJSON, safeWriteJSON } from '../../lib/storage';
import { reportError } from '../../lib/log';
import { useAuth } from '../../hooks/useAuthSync';
import { useEscapeClose } from '../useEscapeClose';
import { useRailOption, useRailPage } from '../../ui/railCrumbs';
import { railOptionFor } from '../../lib/railOptions/index.js';
import { predictTarget } from '../../lib/advisor/router';
import { useWebSocket } from '../../hooks/useWebSocket';
import AdvisorProgressWidget from './AdvisorProgressWidget';
import MyBugReports from '../tickets/MyBugReports';
import { PHONE_PANEL_TABS, PanelTabs, TasksPanel, TeamsPanel, TicketsPanel, deskTab, tabPanelProps } from './EadwynPanels';
import TeamRoom from './TeamRoom';
import { openRoomOf, teamSpaces } from './teamsModel.js';
import { useAssistantAnnouncement, useAutoGrow, useFocusOnReturn, useTranscriptFollow } from '../../lib/eadwynChatA11y';
import { useLightboxFocus } from '../../ui/Lightbox';
import { PhoneFocus, PhoneTicketCard, threadLabel, useFootFill, useIsDesktop } from './eadwynPhone';
import { startPrompt } from '../../lib/eadwynTickets';
import { TICKET_TYPES } from '../../lib/ticketScreens';
import { EadwynMarkdown, explainRequestBody } from '../../lib/eadwynMarkdown';
import { advisorOpenSpace } from '../../lib/api/advisor.js';
import { AVAIL, AVAIL_COPY, availabilityReducer, bannerFor, conversationText, initialAvailability, isUnreachable, serviceActionName, serviceReady } from '../../lib/advisor/eadwynAvailability.js';

// D778 part 12: the file the inventories name the Studio presses at, as `railOptionFor` reads it.
const STUDIO_FILE = 'components/advisor/PersonalAdvisor.jsx';
// D9287: the composer's label, the unsent line's Retry and the question's pause, read by
// <Composer>, <Bubble> and <CurrentQuestion> in every frame (card, fullscreen, phone).
const ComposerCtx = React.createContext(null);

// D9278 (#9278): the command picker, the module form it opens and its receipts load on first use, so the chat
// does not carry the cycles' forms until a command is asked for.
const loadCommandPicker = () => import('./CommandPicker.jsx');
const LazyCommandPicker = React.lazy(() => loadCommandPicker().then((m) => ({ default: m.CommandPicker })));
const LazyCommandForm = React.lazy(() => loadCommandPicker().then((m) => ({ default: m.CommandForm })));
const LazyCommandReceipt = React.lazy(() => loadCommandPicker().then((m) => ({ default: m.CommandReceipt })));
// D9280 (#9280): the Record step and a recording's card load when one is asked for or found in this project.
const LazyRecordSession = React.lazy(() => import('./RecordSession.jsx'));
const loadSessionCard = () => import('./SessionCard.jsx');
const LazySessionCard = React.lazy(loadSessionCard);
const LazyFindingReceipt = React.lazy(() => loadSessionCard().then((m) => ({ default: m.FindingReceipt })));
const RecordingsCtx = React.createContext(null);
const RECORD_ENTRY = ENTRIES.find((e) => e.id === 'shortcut.record');
const STORAGE_KEY = 'advisor:state';

/** Resolve auth + CSRF headers for raw fetch calls (SSE bypasses api.js). */
function authHeaders() {
  const token = (typeof localStorage !== 'undefined' && localStorage.getItem('token')) || null;
  let csrf = null;
  if (typeof document !== 'undefined') {
    for (const part of (document.cookie || '').split(';')) {
      const t = part.trim();
      const eq = t.indexOf('=');
      if (eq > 0 && t.slice(0, eq) === 'studioos_csrf') { csrf = t.slice(eq + 1); break; }
    }
  }
  return {
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
  };
}

// Tracks the on-screen (visual) viewport so the fullscreen advisor dialog can
// shrink when the soft keyboard opens. `100dvh` already handles Android Chrome
// (further aided by `interactive-widget=resizes-content` in index.html), but
// iOS Safari overlays the keyboard WITHOUT shrinking dvh — leaving the composer
// hidden behind it. Binding the dialog height to `visualViewport.height` (and
// shifting it by `offsetTop`) keeps the input bar + mic visible and tappable.
// Returns null when the API is unavailable so we fall back to the CSS `100dvh`.
function useVisualViewportStyle() {
  const [style, setStyle] = useState(null);
  useEffect(() => {
    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    if (!vv) return undefined;
    const apply = () => {
      setStyle({
        height: `${Math.round(vv.height)}px`,
        maxHeight: `${Math.round(vv.height)}px`,
        transform: vv.offsetTop ? `translateY(${Math.round(vv.offsetTop)}px)` : undefined,
      });
    };
    apply();
    vv.addEventListener('resize', apply);
    vv.addEventListener('scroll', apply);
    return () => {
      vv.removeEventListener('resize', apply);
      vv.removeEventListener('scroll', apply);
    };
  }, []);
  return style;
}

// Props (both optional — the Dashboard mount passes neither):
//   disablePersistedFullscreen — non-Dashboard mounts (e.g. the Advisory
//     page) set this so a `viewMode:'fullscreen'` persisted from the
//     Dashboard doesn't auto-open the takeover overlay on load. The user
//     can still maximize; the persisted viewMode is simply not read or
//     written by such mounts (conversation_id stays shared — server-side).
//   onAvailabilityChange(available: bool) — fired when we learn whether
//     /api/advisor exists in this environment, so a host page can swap in
//     a fallback surface instead of the card silently rendering null.
//   tab, onTab, ticket, onTicketOpen, onTicketClose — D701 (#1663), passed by
//     the founder's Studio only. `tab` is the panel tab and every change goes
//     through `onTab`, which writes `?tab=`. `ticket` ({ type }) is
//     `/studio/tickets/new`: the form is open on `?type=`'s preset, and its ×,
//     Cancel and a filed ticket call `onTicketClose`. Suggest a task calls
//     `onTicketOpen('task')`. With none of them the chat keeps its own state.
//   phone, belowThread, venture — D701, the founder's Studio below 1024px. The
//     `phone` frame has no header and no panel tabs (the page's bar and drawer
//     hold them): the thread under its label ("Today · <venture>"), then
//     `belowThread` (the Conversations list) in one scroll, and the composer
//     pinned above the tab bar; or Tasks, or My tickets, drawn the canvas's way.
export default function PersonalAdvisor({ disablePersistedFullscreen = false, onAvailabilityChange, initialTicketOpen = false, tab, onTab, ticket, onTicketOpen, onTicketClose, phone = false, belowThread = null, venture = null } = {}) {
  const { user } = useAuth();
  const persisted = useMemo(() => safeReadJSON(STORAGE_KEY, {}) || {}, []);
  // viewMode: 'normal' (embedded card) | 'fullscreen' (viewport takeover).
  // Migration: legacy persisted state used a `minimised` boolean (now
  // removed) — we ignore it and default to 'normal'.
  const [viewMode, setViewMode] = useState(
    !disablePersistedFullscreen && persisted.viewMode === 'fullscreen' ? 'fullscreen' : 'normal',
  );
  const [conversationId, setConversationId] = useState(persisted.conversation_id || null);
  // #9397 review C: the open conversation for a kept action line, read without making submitToolAuto depend on it.
  const conversationIdRef = useRef(conversationId);
  useEffect(() => { conversationIdRef.current = conversationId; }, [conversationId]);
  const [persona, setPersona] = useState(null);
  const [question, setQuestion] = useState(null);     // public_question shape from server
  const [progress, setProgress] = useState({ total: 0, answered: 0, skipped: 0, percent: 0, complete: false });
  const [messages, setMessages] = useState([]);       // [{role, content, question_id?}]
  // Value is write-only — `setAnsweredIds` feeds an internal cache used by
  // the server for ring computation; the local array is never read back.
  const [, setAnsweredIds] = useState([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  // D9287 (#9287, #9397 review B): every send that got no answer from the server, by its own key, with what it was
  // sent as (composerSend.js's ledger), so each unsent line's Retry resends that line. A ref: the lines in `messages`
  // carry what is drawn. And the interview question held aside while a topic or an action takes the composer.
  const [pausedQuestion, setPausedQuestion] = useState(null);
  const unsentRef = useRef({});
  const keepLedger = useCallback((next) => { unsentRef.current = next; }, []);
  // D771 (#2097): an answer or a free-form message is at the model (Skip is not).
  const [asking, setAsking] = useState(false);
  const [loadError, setLoadError] = useState(null);
  // Some environments (the dev FastAPI backend, older worker deploys)
  // don't expose /api/advisor at all. We hide the whole card on 404 so
  // the dashboard doesn't surface a scary "Not found" panel — the
  // The assistant is genuinely unavailable in those environments.
  const [unavailable, setUnavailable] = useState(false);
  // D9834 part 3 (ERL-28 to ERL-30): whether Eadwyn answers. Explain and Send need it; the history, Skip and
  // Copy conversation do not. Each service call's outcome moves it (`eadwynAvailability.js`).
  const [avail, dispatchAvail] = useReducer(availabilityReducer, initialAvailability);
  const availRef = useRef(avail);
  availRef.current = avail;
  const [copyNote, setCopyNote] = useState(null);

  // Task #9 — inline "Open a ticket" affordance. When open, a small
  // ticket form renders under the advisor header; filing posts via the
  // existing api.createTicket and the advisor confirms inline.
  // D324 — a Studio home's collapsed interview row reopens the chat with
  // the ticket form already open when its "Open a ticket" is pressed.
  const [ticketOpen, setTicketOpen] = useState(initialTicketOpen);
  // D606 (#1108) — the Eadwyn Tickets canvas's panel: Conversation, Tasks and
  // My tickets. "Suggest a task" opens the ticket form with Type set to Task;
  // every other way in opens it with no type chosen (D544).
  const [ownPanelTab, setOwnPanelTab] = useState('conversation');
  const [ownTicketPreset, setTicketPreset] = useState(null);
  // D701 — on a founder's Studio the tab is the URL's and the form is a route.
  // The header's own Open a ticket keeps its local toggle.
  const panelTab = tab ?? ownPanelTab;
  const setPanelTab = onTab ?? setOwnPanelTab;
  const routedTicket = Boolean(ticket);
  const ticketShown = routedTicket || ticketOpen;

  // D9282 (#9282): the Teams tab's rooms are those of the open project and its company. A room opened is kept
  // under the space the chat is in, and each room keeps its own unsent text, so switching project and back finds
  // both as they were; the Eadwyn chat's own `input` is never touched by a room.
  const activeProjectNow = useActiveProject();
  const { company: activeCompanyNow } = useActiveCompany();
  const roomSpaces = useMemo(() => teamSpaces(activeProjectNow, activeCompanyNow), [activeProjectNow, activeCompanyNow]);
  const chatSpaceKey = roomSpaces[0]?.key ?? null;
  const [openRooms, setOpenRooms] = useState({});
  const [roomDrafts, setRoomDrafts] = useState({});
  const openRoomKey = openRoomOf(openRooms, chatSpaceKey, roomSpaces);
  const openRoomSpace = roomSpaces.find((sp) => sp.key === openRoomKey) || null;
  const openRoom = useCallback((key) => setOpenRooms((m) => ({ ...m, [chatSpaceKey]: key })), [chatSpaceKey]);
  const closeRoom = useCallback(() => setOpenRooms((m) => ({ ...m, [chatSpaceKey]: null })), [chatSpaceKey]);
  const ticketPreset = routedTicket ? ticket.type : ownTicketPreset;

  // Task #2 (AR) — server-driven per-page / per-section progress
  // and Spin-Out week banner state. Refreshed after every answer
  // so the right-rail bars stay in sync with the writeRouter.
  const [progressDetail, setProgressDetail] = useState({ by_page: [], by_section: [], overall: null, spinout_lab: null });
  const [labState, setLabState] = useState(null); // { active, week, ... } from /api/spinout-lab/state
  const [focusSection, setFocusSection] = useState(null);
  // Task #3 (AS) — when the server returns `needs_evidence`/`invalid`,
  // we pin the original value here so the user's next reply is sent
  // as `evidence` for the same question instead of a new answer.
  const [pendingEvidence, setPendingEvidence] = useState(null);

  // Task #2 (CC) — bump token incremented every time the OnboardingChat
  // WebSocket emits an `advisor-progress` or `page-fill` frame. The
  // right-rail progress widget watches this token and re-fetches its
  // queue + sources without polling.
  const [progressBumpToken, setProgressBumpToken] = useState(0);
  const bumpProgress = useCallback(() => setProgressBumpToken((n) => n + 1), []);

  // Tutor mode state.
  const [tutor, setTutor] = useState(null); // { topic, text, doc_anchor, page_target, streaming }
  // D771 (#2097): while a message is at the model, or the tutor is open, the rail is that option's.
  // D778 part 12 (#2103): the advisor's and the partner's Studio key both presses their own way,
  // so each is read from the mounted page's inventory; the founder's keys are the fallback.
  const railPage = useRailPage()?.page ?? null;
  const sendOption = railOptionFor(railPage, { file: STUDIO_FILE, control: 'advisor.ask' });
  const explainOption = railOptionFor(railPage, { file: STUDIO_FILE, control: 'explain' });
  const sendKey = sendOption?.key ?? 'ask:studio';
  const explainKey = explainOption?.key ?? 'explain:question';
  useRailOption(asking ? sendKey : null, sendOption?.label ?? 'Send');
  useRailOption(tutor ? explainKey : null, explainOption?.label ?? 'Explain');
  const tutorAbortRef = useRef(null);
  const scrollerRef = useRef(null);
  const isDesktop = useIsDesktop();
  // D9289: the tab strip's and panels' ids, apart per chat on the page; and
  // focus back on the card's fullscreen button when the fullscreen view closes.
  const panelIds = `eadwyn${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const maximizeRef = useRef(null);
  useFocusOnReturn(viewMode === 'normal', maximizeRef);
  // The phone frame reaches the scroll's foot, so the composer stands there.
  const [phoneFrame, phoneFill] = useFootFill();

  // ---------- Persistence -------------------------------------------------
  useEffect(() => {
    if (disablePersistedFullscreen) {
      // Non-Dashboard mount: keep whatever viewMode the Dashboard persisted
      // (don't stomp it with this mount's transient state) but still share
      // the conversation pointer.
      const prev = safeReadJSON(STORAGE_KEY, {}) || {};
      safeWriteJSON(STORAGE_KEY, { viewMode: prev.viewMode || 'normal', conversation_id: conversationId });
      return;
    }
    safeWriteJSON(STORAGE_KEY, { viewMode, conversation_id: conversationId });
  }, [viewMode, conversationId, disablePersistedFullscreen]);

  // ---------- Server-driven progress (by_page / by_section / overall) ----
  const refreshProgress = useCallback(async () => {
    try {
      const p = await api.advisor.progress();
      setProgressDetail({
        by_page: Array.isArray(p?.by_page) ? p.by_page : [],
        by_section: Array.isArray(p?.by_section) ? p.by_section : [],
        overall: p?.overall || null,
        spinout_lab: p?.spinout_lab || null,
      });
    } catch { /* non-fatal — rings will hide */ }
  }, []);

  // Pull spin-out lab state for the week banner. Hidden silently
  // when the endpoint isn't mounted (older worker / FastAPI dev).
  const refreshLabState = useCallback(async () => {
    try {
      const s = await spinoutLabApi.state();
      setLabState(s || null);
    } catch { setLabState(null); }
  }, []);

  // Keep the latest availability callback in a ref so `bootstrap` (deps [])
  // never goes stale if the host re-renders with a new function identity.
  const availabilityRef = useRef(onAvailabilityChange);
  useEffect(() => { availabilityRef.current = onAvailabilityChange; }, [onAvailabilityChange]);

  // ---------- Initial load ------------------------------------------------
  // D9288 — Retry on the unreadable-history notice runs the load again.
  const [bootRun, setBootRun] = useState(0);
  const bootstrap = useCallback(async () => {
    setLoadError(null);
    try {
      const r = await api.advisor.start();
      dispatchAvail({ type: 'answered' });
      availabilityRef.current?.(true);
      setConversationId(r.conversation_id || r.conversation_uid || null);
      setPersona(r.persona || null);
      setQuestion(r.next_question || r.next || null);
      setProgress(r.progress || { total: 0, answered: 0, skipped: 0, percent: 0, complete: !!r.complete });
      // Hydrate transcript so reloads show prior turns.
      const cid = r.conversation_id || r.conversation_uid;
      let hydrated = 0;
      // D9288 — a failed read is not an empty history: it opens on the
      // unreadable notice with Retry, never on the orientation.
      let historyReadable = true;
      if (cid) {
        try {
          const hist = await api.advisor.conversation(cid);
          if (!Array.isArray(hist?.messages)) throw new Error('history answered without messages');
          // D701 — `created_at` dates the phone thread's label; the rest of
          // the chat ignores it. A message added in this tab has none.
          const msgs = hist.messages.map((m) => ({
            role: m.role,
            content: m.content,
            question_id: m.question_id || null,
            created_at: m.created_at || null,
          }));
          setMessages(msgs);
          setAnsweredIds((hist?.answers || []).filter((a) => a.saved_status === 'saved').map((a) => a.question_id));
          hydrated = msgs.length;
        } catch (e) {
          reportError('PersonalAdvisor:history', e);
          historyReadable = false;
        }
      }
      const opening = openingState({ historyReadable, hydrated });
      if (opening === 'unreadable') setMessages([historyUnreadableNotice(() => setBootRun((n) => n + 1))]);
      // ORIENTATION — Eadwyn says what it is before it asks anything.
      //
      // A newcomer arriving from onboarding met this panel empty, with the
      // assessment's first question in it. Out of context that reads as one
      // more form, on the single surface whose whole purpose is to save them
      // from forms.
      //
      // ONLY WHEN THE TRANSCRIPT IS EMPTY, which is what makes it once-only
      // without a flag: a reader with history is not a newcomer, and a reader
      // who answers anything never sees it again. `hydrated` is counted from
      // the history read rather than from `messages`, because this runs inside
      // the same tick that set it and the state has not landed yet.
      //
      // IT SPENDS NOTHING. The text is assembled from the persona, the progress
      // and whether a company is linked — all already in hand. A first touch is
      // the worst place to spend a budget nobody has agreed to, which is the
      // same call `ui/eadwynConfig.js` makes about the onboarding chat.
      const orientProgress = r.progress || null;
      if (opening === 'orient' && shouldOrient({ ready: true, messageCount: hydrated })) {
        setMessages([{
          role: 'assistant',
          orientation: true,
          content: orientationMessage({
            role: r.persona || user?.role || null,
            progress: orientProgress,
            hasCompany: !!getActiveCompanyId(),
            name: user?.name || null,
          }),
        }]);
      }
      // Explorer completion incentive — the worker attaches `promo_notice`
      // for exploring users: an early "finish this and earn a 30-day
      // license" pitch, or (state 'issued') a reminder carrying the
      // still-unredeemed code with a Products CTA. Appended AFTER the
      // history hydration so the functional update lands on top of it.
      if (r.promo_notice?.message) {
        const notice = {
          role: 'assistant',
          content: r.promo_notice.message,
          promo_notice: true,
          ...(r.promo_notice.route
            ? { cta: { primary: { label: 'Redeem in Products', route: r.promo_notice.route } } }
            : {}),
        };
        setMessages((m) => [...m, notice]);
      }
    } catch (e) {
      // 404 → endpoint not mounted in this environment (dev FastAPI
      // backend doesn't host the advisor; worker-only feature). Hide
      // the card silently rather than rendering a confusing error.
      if (e?.status === 404) {
        setUnavailable(true);
        availabilityRef.current?.(false);
        return;
      }
      dispatchAvail({ type: isUnreachable(e) ? 'unreachable' : 'answered' });
      availabilityRef.current?.(true);
      setLoadError(e?.message || 'Could not load the assistant');
    }
  }, [user?.role, user?.name]);

  useEffect(() => { if (user) bootstrap(); }, [user, bootstrap, bootRun]);
  // Server-driven progress + lab state.
  useEffect(() => {
    if (!user) return;
    refreshProgress();
    refreshLabState();
  }, [user, refreshProgress, refreshLabState]);

  // Task #2 (CC) — subscribe to the per-user OnboardingChat DO so
  // milestone unlocks and tier changes re-order the right-rail widget
  // without a manual refresh. `notifyAdvisorProgress` and
  // `notifyAdvisorPageFill` post system frames whose JSON-encoded
  // content carries `kind: 'advisor-progress' | 'page-fill'`.
  const wsPath = user?.id ? `/api/onboarding/ws/${user.id}` : null;
  useWebSocket(wsPath, {
    enabled: !!user?.id,
    onMessage: (msg) => {
      if (!msg) return;
      // The DO wraps payloads as chat_message frames with role='system'
      // and a JSON body in `content`. We also accept top-level kind in
      // case the DO is upgraded to forward decoded payloads later.
      let body = null;
      if (msg.type === 'chat_message' && msg.message?.role === 'system') {
        try { body = JSON.parse(msg.message.content || '{}'); } catch { /* ignore */ }
      } else if (msg.kind) {
        body = msg;
      }
      if (!body) return;
      if (body.kind === 'advisor-progress' || body.kind === 'page-fill') {
        bumpProgress();
        // Also reconcile the dashboard ring percentage immediately.
        if (body.kind === 'advisor-progress' && typeof body.percent === 'number') {
          setProgress((p) => ({
            ...p,
            total: body.total ?? p.total,
            answered: body.answered ?? p.answered,
            skipped: body.skipped ?? p.skipped,
            percent: body.percent,
          }));
        }
      }
    },
  });

  // The transcript follows new lines itself (D9289, `useTranscriptFollow`):
  // only while the reader is at its foot, so reading older lines is never
  // interrupted. A fresh Transcript (the card ⇄ fullscreen swap) starts there.

  // ---------- Send answer -------------------------------------------------
  const submit = useCallback(async (rawValue, evidenceArg, retryOf) => {
    const userText = String(rawValue ?? input ?? '').trim();
    // #9397 review C: a Retry carries its own question; a new send answers the active one.
    if (!userText || !conversationId || (!question && !retryOf) || busy) return;
    // Task #3 (AS) — if the previous turn returned needs_evidence
    // for this same question, treat this reply as the evidence and
    // re-submit the original value.
    let value = userText;
    let evidence = evidenceArg;
    if (pendingEvidence && pendingEvidence.qid === question.id && evidenceArg == null) {
      value = pendingEvidence.value;
      evidence = userText;
    }
    // D9287, #9397 review B and C: a Retry resends its own line exactly as it was first sent: its conversation,
    // question, value, evidence, space and key, wherever the member has moved since. Send of the kept text for the
    // same question, conversation and space reuses that line's key (keyFor); anything else is a new answer.
    // D9285: a new answer carries the company or project open on screen; the Worker writes only into it.
    const space = retryOf ? (retryOf.space ?? null) : advisorOpenSpace({ companyId: getActiveCompanyId() });
    const qid = retryOf ? retryOf.questionId : question.id;
    const clientKey = retryOf ? retryOf.key : keyFor(unsentRef.current, { text: userText, questionId: qid, conversationId, space });
    const prior = retryOf || unsentRef.current[clientKey] || null;
    if (prior) { value = prior.value; evidence = prior.evidence; }
    const qPage = prior ? (prior.page ?? null) : (question.page_target || null);
    const rec = prior || { kind: 'answer', key: clientKey, text: userText, conversationId, questionId: qid, page: qPage, value, evidence, space };
    setBusy(true);
    setAsking(true);
    // Optimistic transcript update + ring update. The line is marked sending, and the box keeps
    // its text until the server answers (D9287).
    setMessages((m) => [
      ...(prior ? m.filter((x) => x.client_key !== clientKey) : m),
      ...(prior || !question || m.find((x) => x.question_id === qid && x.role === 'assistant') ? [] : [{ role: 'assistant', content: question.prompt, question_id: qid }]),
      { role: 'user', content: value, question_id: qid, client_key: clientKey, sending: true },
    ]);
    setAnsweredIds((ids) => (ids.includes(qid) ? ids : [...ids, qid]));
    const { sent, rec: kept, ledger } = await sendAnswerLine(unsentRef.current, rec, (...args) => api.advisor.answer(...args));
    keepLedger(ledger);
    if (sent.kind === 'unsent') {
      if (isUnreachable(sent.error)) dispatchAvail({ type: 'unreachable' });
      // D9287: a refusal or no answer at all. The text stays in the box, the line is marked unsent with its own
      // key, and its Retry resends that line (none when the outcome is unknown: Send then makes a new message).
      setAnsweredIds((ids) => ids.filter((x) => x !== qid));
      setMessages((m) => m.map((x) => (x.client_key === clientKey
        ? { ...x, sending: false, unsent: true, unsent_reason: kept.reason, unsent_uncertain: Boolean(kept.uncertain) } : x)));
      setInput(userText);
      setBusy(false);
      setAsking(false);
      return;
    }
    dispatchAvail({ type: 'sent' });
    // The server answered: the line is sent, and the box is cleared when it holds this line's text (a Retry of an
    // older line keeps whatever the member has typed since).
    setMessages((m) => m.map((x) => (x.client_key === clientKey ? { ...x, sending: false, unsent: false, unsent_reason: null, unsent_uncertain: false } : x)));
    setInput((cur) => (!retryOf || String(cur || '').trim() === userText ? '' : cur));
    let r = sent.r;
    try {
      // Handled 422 / 409 answers (evidence, Choose project) are read by the catch below, as before.
      if (sent.kind === 'handled') throw sent.error;
      // D9287: a Retry whose write already ran answers `duplicate`; it reads as the first write's answer.
      const outcome = answerOutcome(r);
      r = { ...r, status: outcome.status };
      if (outcome.nextUnknown) {
        const n = await api.advisor.pendingQuestion().catch(() => null);
        r.next_question = n?.next_question || n?.next || null;
      }
      // Server is the source of truth — reconcile. Roll back the
      // optimistic ring add for any non-saved status.
      if (r.status !== 'saved') {
        setAnsweredIds((ids) => ids.filter((x) => x !== qid));
      }
      // Task #1 (CD) — broadcast a same-tab DOM event so any page
      // currently rendering the AdvisorFilledBanner / sparkle icons
      // re-fetches /api/advisor/sources without waiting for navigation.
      // Mirrors the worker-side `page-fill:{user_id}:{page}` DO event
      // for the in-tab case (the cross-tab path uses the OnboardingChat
      // WebSocket); broadcasting both is harmless because subscribers
      // dedupe by question_id + filled_at.
      if (r.status === 'saved') {
        try {
          window.dispatchEvent(new CustomEvent('advisor:page-fill', {
            detail: {
              question_id: qid,
              page: qPage,
              saved_to: r.saved_to || null,
              ts: Date.now(),
            },
          }));
        } catch { /* SSR / non-DOM env — ignore */ }
      }
      // Task #3 (AS) — evidence gate / schema-invalid: re-prompt
      // inline. Stash the pending value so the next submit() call
      // re-uses it, attaching the user's evidence reply.
      if (r.status === 'needs_evidence' || r.status === 'invalid') {
        setMessages((m) => [...m, {
          role: 'assistant',
          content: r.hint || 'I need a quick clarification before saving that.',
          question_id: qid,
          needs_evidence: r.status === 'needs_evidence',
          pending_value: value,
          open_url: r.open_url || qPage || null,
        }]);
        // Keep the same question pinned — the next user reply is
        // treated as evidence for the same value.
        setPendingEvidence({ qid, value, open_url: r.open_url || qPage || null });
        return;
      }
      if (r.status === 'paywalled') {
        setMessages((m) => [...m, {
          role: 'assistant',
          content: `${r.hint || 'This question is part of a paid tier.'}${r.upgrade_link ? `\n\nUpgrade: ${r.upgrade_link}` : ''}`,
        }]);
      } else if (r.status === 'failed' && r.error) {
        setMessages((m) => [...m, { role: 'assistant', content: `I couldn't save that — ${r.error}` }]);
      }
      setPendingEvidence(null);
      // D9285: the receipt names the project a project-level answer was written to.
      if (r.status === 'saved' && r.project?.id) {
        setMessages((m) => [...m, { role: 'assistant', content: `Saved to **${r.project.name || 'your project'}**.`, question_id: qid }]);
      }
      // Explorer completion incentive — the turn that finished the needs
      // bank carries the one-time promo code + recommendations summary.
      // Rendered before any next question so the reward lands first; on
      // reload the server-recorded announcement replays from history.
      if (r.completion_payload?.promo_code) {
        const cp = r.completion_payload;
        const content = [
          `🎉 That's your profile complete — thank you! As promised, here's your one-time promo code for a free ${String(cp.license_label || '30-day license').toLowerCase()}:`,
          '',
          cp.promo_code,
          ...(cp.summary ? ['', cp.summary] : []),
          '',
          'Redeem it on the Products page — the confirmation will show a $0.00 total.',
        ].join('\n');
        setMessages((m) => [...m, {
          role: 'assistant',
          content,
          completion: true,
          cta: cp.cta || null,
        }]);
      }
      const next = r.next_question || r.next || null;
      setQuestion(next);
      setProgress(r.progress || progress);
      if (next) setMessages((m) => [...m, { role: 'assistant', content: next.prompt, question_id: next.id }]);
      refreshProgress();
      refreshLabState();
      bumpProgress();
    } catch (e) {
      // Task #3 (AS) — request() throws on non-2xx. The /answer
      // endpoint returns 422 with a structured payload for the
      // evidence gate / schema-invalid path; surface it as an
      // inline retry instead of a generic error toast.
      const data = e?.data || null;
      const is422 = e?.status === 422 && data && (data.status === 'needs_evidence' || data.status === 'invalid');
      setAnsweredIds((ids) => ids.filter((x) => x !== qid));
      if (is422) {
        setMessages((m) => [...m, {
          role: 'assistant',
          content: data.hint || 'I need a quick clarification before saving that.',
          question_id: qid,
          needs_evidence: data.status === 'needs_evidence',
          pending_value: value,
          open_url: data.open_url || null,
        }]);
        setPendingEvidence({ qid, value, open_url: data.open_url || null });
      } else if (e?.status === 409 && data?.status === 'needs_project') {
        // D9285: nothing was written. In a company space the member chooses one of its projects in the switcher,
        // then sends the same answer again; it is put back in the box.
        const names = (data.projects || []).map((p) => `- ${p.name || `Project ${p.id}`}`);
        setMessages((m) => [...m, {
          role: 'assistant',
          content: [data.message || 'Open a project first: nothing was saved.', ...(names.length ? ['', ...names] : [])].join('\n'),
          question_id: qid,
        }]);
        setInput(value);
      } else {
        setMessages((m) => [...m, { role: 'assistant', content: `Error: ${e?.message || 'send failed'}` }]);
      }
    } finally {
      setBusy(false);
      setAsking(false);
    }
  }, [busy, conversationId, input, question, progress, refreshProgress, refreshLabState, pendingEvidence, keepLedger]);

  const skip = useCallback(async () => {
    if (!question || !conversationId || busy) return;
    if (question.skip_allowed === false) return;
    setBusy(true);
    try {
      const r = await api.advisor.skip(conversationId, question.id);
      const next = r.next || r.next_question || null;
      setQuestion(next);
      // Reconcile progress so the header / bubble percentage doesn't
      // drift after a skip. The skip endpoint returns the same
      // `progress` envelope shape as /answer; fall back to a fresh
      // /progress fetch if the server hasn't included it.
      if (r.progress) {
        setProgress(r.progress);
      } else {
        try { const p = await api.advisor.progress(); setProgress(p); } catch { /* non-fatal */ }
      }
      if (next) setMessages((m) => [...m, { role: 'assistant', content: next.prompt, question_id: next.id }]);
      refreshProgress();
      bumpProgress();
    } catch (e) {
      setMessages((m) => [...m, { role: 'assistant', content: `Error: ${e?.message || 'skip failed'}` }]);
    } finally {
      setBusy(false);
    }
  }, [question, conversationId, busy, refreshProgress, bumpProgress]);

  // ---------- Section focus — fetch the next pinned question -------------
  const pickFocus = useCallback(async (section) => {
    const next = section === focusSection ? null : section;
    setFocusSection(next);
    if (busy) return;
    try {
      const r = await api.advisor.nextQuestion(next || undefined);
      const q = r?.next_question || r?.next || null;
      if (q) {
        setQuestion(q);
        setMessages((m) => [...m, { role: 'assistant', content: q.prompt, question_id: q.id }]);
      }
    } catch { /* non-fatal */ }
  }, [focusSection, busy]);

  // ---------- Tutor (SSE explain) -----------------------------------------
  const openTutor = useCallback(async (topic) => {
    if (!topic) return;
    // Cancel any in-flight stream.
    if (tutorAbortRef.current) tutorAbortRef.current.abort();
    const controller = new AbortController();
    tutorAbortRef.current = controller;
    const target = (question?.id && predictTarget(question.id)) || null;
    setTutor({ topic, text: '', doc_anchor: target?.doc_anchor || null, page_target: target?.page_target || null, streaming: true });
    try {
      const res = await fetch(api.advisor.explainUrl(), {
        method: 'POST',
        credentials: 'include',
        signal: controller.signal,
        // D778 part 12: the press names its option on the run, keeping the mounted rail's page.
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', ...authHeaders(), ...railPressHeaders(explainKey) },
        // D9286: a press on the active question names its id, type and options.
        body: JSON.stringify(explainRequestBody(topic, question, conversationId)),
      });
      if (!res.ok || !res.body) {
        const errBody = await res.text().catch(() => '');
        const err = new Error(`explain ${res.status}${errBody ? ': ' + errBody.slice(0, 160) : ''}`);
        err.status = res.status;
        throw err;
      }
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buf = '';
      let assembled = '';
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += value;
        let nl;
        while ((nl = buf.indexOf('\n\n')) !== -1) {
          const chunk = buf.slice(0, nl);
          buf = buf.slice(nl + 2);
          let event = 'message'; let dataStr = '';
          for (const ln of chunk.split('\n')) {
            if (ln.startsWith('event:')) event = ln.slice(6).trim();
            else if (ln.startsWith('data:')) dataStr += ln.slice(5).trim();
          }
          if (!dataStr) continue;
          let data; try { data = JSON.parse(dataStr); } catch { continue; }
          if (event === 'delta') {
            assembled += data.text || '';
            setTutor((t) => (t ? { ...t, text: assembled } : t));
          } else if (event === 'provider') {
            // Task #16 — show a "(fallback)" badge when the Workers AI
            // primary missed and a smaller sibling or Anthropic answered.
            // `cached` and `provider` ('workers-ai' | 'anthropic') are
            // also surfaced so power users can see which model
            // produced the response.
            setTutor((t) => (t ? {
              ...t,
              provider: data.provider || null,
              model: data.model || null,
              fallback_used: !!data.fallback_used,
              cached: !!data.cached,
            } : t));
          } else if (event === 'error') {
            throw new Error(data.message || 'explain stream error');
          }
        }
      }
      setTutor((t) => (t ? { ...t, streaming: false } : t));
      dispatchAvail({ type: 'answered' });
    } catch (e) {
      // D9834 part 3: no response (a fetch TypeError) or a not-taking-work status is Eadwyn down; an error the
      // stream itself sent is an answer.
      if (e.name !== 'AbortError') dispatchAvail({ type: (e.status != null ? isUnreachable(e) : e instanceof TypeError) ? 'unreachable' : 'answered' });
      if (e.name !== 'AbortError') {
        setTutor((t) => (t ? { ...t, text: t.text || `Couldn't explain: ${e?.message || 'stream error'}`, streaming: false } : t));
      }
    } finally {
      tutorAbortRef.current = null;
    }
  }, [conversationId, question, explainKey]);

  // Task #5 (AV) — route a free-form message through the LLM tool-binding
  // endpoint and append the returned {result, cta} envelope as a
  // role='tool' message so <Bubble> renders inline CTA buttons.
  // D9287: the box keeps its text until the server answers. A refusal or no answer marks the line
  // unsent and offers Retry; Retry (or Send of the same text) replaces that line rather than adding one.
  const submitToolAuto = useCallback(async (raw, retryOf = null) => {
    // #9397 review B: a Retry resends its own line; Send of a kept action's text replaces that line.
    const conversationId = conversationIdRef.current;
    const prior = retryOf || Object.values(unsentRef.current).find((r) => r.kind === 'tool' && r.text === raw && r.conversationId === conversationId) || null;
    const lineKey = prior ? prior.key : newClientKey();
    setBusy(true);
    setAsking(true);
    setMessages((m) => [...(prior ? m.filter((x) => x.client_key !== lineKey) : m), { role: 'user', content: raw, client_key: lineKey, sending: true }]);
    try {
      const r = await api.advisor.toolAuto(raw, railPressHeaders(sendKey));
      setMessages((m) => [...m, {
        role: 'tool',
        content: toolEnvelopeText(r),
      }]);
      keepLedger(dropUnsent(unsentRef.current, lineKey));
      setInput((cur) => (!retryOf || String(cur || '').trim() === raw ? '' : cur));
      setMessages((m) => m.map((x) => (x.client_key === lineKey ? { ...x, sending: false, unsent: false, unsent_reason: null } : x)));
      dispatchAvail({ type: 'sent' });
    } catch (e) {
      if (isUnreachable(e)) dispatchAvail({ type: 'unreachable' });
      const reason = unsentReason(e);
      keepLedger(keepUnsent(unsentRef.current, { kind: 'tool', key: lineKey, text: raw, conversationId, reason }));
      setInput(raw);
      setMessages((m) => m.map((x) => (x.client_key === lineKey ? { ...x, sending: false, unsent: true, unsent_reason: reason } : x)));
    } finally {
      setBusy(false);
      setAsking(false);
    }
  }, [sendKey]);

  // D9275 (#9275) — `routeComposerSend` decides what the line is: "explain X"
  // opens the tutor; a tool prefix or verb, or any line with no question
  // active, goes to the tool-binding endpoint; any other leading `/` is a
  // command, which sends nothing, keeps its text in the box and leaves the
  // question, the ring and `pendingEvidence` as they were; the rest answers.
  const handleSend = useCallback(() => {
    // D9834 part 3: while Eadwyn is checking or down, Send does nothing and the draft stays in the box.
    if (!serviceReady(availRef.current)) return;
    routeComposerSend(input, { question, pendingEvidence }, {
      explain: (topic) => {
        openTutor(topic);
        setInput('');
      },
      tool: submitToolAuto,
      command: () => setMessages((m) => (m[m.length - 1]?.content === COMMAND_NOT_READY
        ? m
        : [...m, { role: 'assistant', content: COMMAND_NOT_READY, composer_notice: true }])),
      answer: submit,
    });
  }, [input, openTutor, submit, submitToolAuto, question, pendingEvidence]);

  // D9834 part 3 (ERL-28, ERL-30): the banner's Retry reads again. With no conversation yet it runs the start again;
  // otherwise it reads progress, which answers without running the model.
  const retryAvailability = useCallback(async () => {
    dispatchAvail({ type: 'retry' });
    if (!conversationId) { setBootRun((n) => n + 1); return; }
    try {
      await api.advisor.progress();
      dispatchAvail({ type: 'answered' });
    } catch (e) {
      dispatchAvail({ type: isUnreachable(e) ? 'unreachable' : 'answered' });
    }
  }, [conversationId]);
  // Copy conversation works whatever Eadwyn's state: it reads only what is on screen.
  const copyConversation = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(conversationText(messages));
      setCopyNote(AVAIL_COPY.copied);
    } catch {
      setCopyNote(AVAIL_COPY.copyFailed);
    }
  }, [messages]);

  // D9287, #9397 review B and C — Retry on one unsent line (`key`): that line's own text, and for an answer its own
  // conversation, question, value, evidence, space and key. A line from another conversation, or one whose outcome is
  // unknown, is not sent: its reason says why.
  const retryUnsent = useCallback((key) => {
    if (busy) return;
    const plan = retryPlan(unsentRef.current, key, { conversationId });
    if (!plan.ok) {
      setMessages((m) => m.map((x) => (x.client_key === key ? { ...x, unsent_reason: plan.reason } : x)));
      return;
    }
    if (plan.rec.kind === 'answer') submit(plan.rec.text, plan.rec.evidence, plan.rec);
    else submitToolAuto(plan.rec.text, plan.rec);
  }, [busy, conversationId, submit, submitToolAuto]);

  // D9287 — the one line above the composer: what Send will do, and where it lands.
  const spaceName = (typeof venture === 'string' && venture.trim()) || getActiveProject()?.name || null;
  const composerLabel = useMemo(() => sendLabel(input, { question, spaceName }), [input, question, spaceName]);
  // D9287 — Pause holds the question aside: while it is paused there is no active question, so every
  // line is a message or an action (#9275's `intentOf`), never its answer; Resume puts it back. A new
  // question arriving (a picked task, a focus) drops the paused one.
  const pauseQuestion = useCallback(() => {
    if (!question || busy) return;
    setPausedQuestion(question);
    setQuestion(null);
  }, [question, busy]);
  const resumeQuestion = useCallback(() => {
    if (!pausedQuestion) return;
    setQuestion(pausedQuestion);
    setPausedQuestion(null);
  }, [pausedQuestion]);
  useEffect(() => { if (question) setPausedQuestion(null); }, [question]);
  // D9278 (#9278): the picker's space and viewer, and the one form a command has open. Each command leaves one
  // receipt in the thread: Prepared while its form is open, then Saved (only after the module's writer answered),
  // Failed (the draft kept, Reopen the draft) or Cancelled. Receipts are not kept after a reload: no route
  // stores one (D9274 ◇).
  const navigate = useNavigate();
  const openProject = useActiveProject();
  const { company: openCompany } = useActiveCompany() || {};
  const commandSpace = useMemo(() => spaceOf({ project: openProject, company: openCompany }), [openProject, openCompany]);
  const commandSpaceRef = useRef(commandSpace);
  commandSpaceRef.current = commandSpace;
  const commandViewer = useMemo(() => ({ role: user?.role || null, spinoutLabActive: !!labState?.active }), [user?.role, labState]);
  const [command, setCommand] = useState(null);
  const commandRef = useRef(null);
  commandRef.current = command;
  const composerField = useRef(null);
  const setReceipt = useCallback((id, patch) => {
    setMessages((m) => m.map((x) => (x.receiptId === id ? { ...x, receipt: { ...x.receipt, ...patch } } : x)));
  }, []);
  const openCommandForm = useCallback((row, dest, draft = null, again = null) => {
    const receiptId = again || `command-${row.id}-${Date.now()}`;
    const receipt = { state: 'prepared', row, dest, who: user?.name || null, at: new Date(), error: null, onReopen: null };
    if (again) setReceipt(receiptId, receipt);
    else setMessages((m) => [...m, { role: 'system', receiptId, receipt }]);
    setCommand({ row, dest, openedIn: commandSpaceRef.current, draft, receiptId });
  }, [user?.name, setReceipt]);
  // D9280 (#9280): this project's recordings, each a card in the thread, and the Record step.
  const projectId = commandSpace?.scope === 'project' ? commandSpace.id : null;
  const recordings = useChatRecordings(RECORD_ENTRY && visibleTo(RECORD_ENTRY, commandViewer) ? projectId : null);
  const [recordStep, setRecordStep] = useState(null);
  const messageCount = useRef(0);
  messageCount.current = messages.length;
  const thread = useMemo(() => {
    const rows = threadWithCards(messages, recordings.cards);
    // A failed read is said, with Try again, and never drawn as a project with no recordings.
    return recordings.state === 'unreadable' ? [...rows, { role: 'system', recordingsUnread: recordings.reload }] : rows;
  }, [messages, recordings.cards, recordings.state, recordings.reload]);
  const startedRecording = useCallback((session) => {
    setRecordStep(null);
    // Started for another project than the one open (Choose project): its card waits in that project's chat.
    const here = String(session.project_id) === String(projectId);
    setMessages((m) => [...m, { role: 'system', systemLine: `You started a recording${here ? '' : ' in another project; its card is in that project’s chat'} · ${hhmm(Date.now())}` }]);
    if (here) recordings.add(session, messageCount.current + 1);
    setTimeout(() => composerField.current?.focus?.(), 0);
  }, [projectId, recordings.add]);
  const recordingCtx = useMemo(() => ({
    projectName: commandSpace?.name || 'this project',
    who: user?.name || null,
    newest: recordings.cards.reduce((n, c) => Math.max(n, Number(c.item.session.id)), 0),
    onReceipt: (findingReceipt) => setMessages((m) => [...m, { role: 'system', findingReceipt }]),
    onBuild: (choice, session) => openCommandForm(rowOf(choice.entry, commandSpaceRef.current), { id: String(session.project_id), name: commandSpace?.name || 'this project' }, choice.draft),
    onGone: () => recordings.reload(),
  }), [commandSpace, user?.name, recordings.cards, recordings.reload, openCommandForm]);
  const recordSheet = recordStep ? (
    <React.Suspense fallback={null}>
      <LazyRecordSession dest={recordStep.dest} space={commandSpace} allowance={String(recordStep.dest?.id) === String(projectId) ? recordings.allowance : null}
        onStarted={startedRecording} onClose={() => { setRecordStep(null); setTimeout(() => composerField.current?.focus?.(), 0); }} />
    </React.Suspense>
  ) : null;
  const pickCommand = useCallback(async (row, chosen) => {
    const entry = row.entry;
    const space = commandSpaceRef.current;
    const dest = chosen || (space?.scope === 'project' ? { id: space.id, name: space.name } : null);
    if (entry.handler === 'explain') {
      openTutor((typeof document !== 'undefined' && document.title) || 'this page');
      return;
    }
    // D9280: `/record` opens the Record step here; nothing records until its own Start.
    if (entry.handler === 'record') { setRecordStep({ dest }); return; }
    let sheet = false;
    if (entry.handler === 'form' && dest) {
      try { sheet = !!(await loadCommandPicker()).sheetFormFor(entry); } catch { sheet = false; }
    }
    if (sheet) { openCommandForm(row, dest); return; }
    const href = entry.href({ projectId: dest?.id ?? null });
    if (href) navigate(href);
  }, [openTutor, openCommandForm, navigate]);
  const finishCommand = useCallback((state, detail = {}) => {
    const c = commandRef.current;
    if (!c) return;
    setCommand(null);
    const at = new Date();
    if (state === 'saved') setReceipt(c.receiptId, { state, result: detail.result ?? null, at });
    else if (state === 'failed') {
      setReceipt(c.receiptId, { state, error: detail.error || null, at, onReopen: () => openCommandForm(c.row, c.dest, detail.draft || null, c.receiptId) });
    } else setReceipt(c.receiptId, { state: 'cancelled', at });
    // Back to the thread: focus returns to the composer, its unsent text and the question as they were.
    setTimeout(() => composerField.current?.focus?.(), 0);
  }, [setReceipt, openCommandForm]);
  const commandSheet = command ? (
    <React.Suspense fallback={null}>
      <LazyCommandForm
        key={`${command.receiptId}-${command.draft ? 'draft' : 'new'}`}
        row={command.row}
        dest={command.dest}
        openedIn={command.openedIn}
        getSpace={() => commandSpaceRef.current}
        draft={command.draft}
        onDone={finishCommand}
      />
    </React.Suspense>
  ) : null;
  const canRecord = !!RECORD_ENTRY && !!commandSpace && visibleTo(RECORD_ENTRY, commandViewer);
  const commands = useMemo(() => ({
    viewer: commandViewer, space: commandSpace, onPick: pickCommand, fieldRef: composerField,
    onRecord: canRecord ? () => setRecordStep({ dest: commandSpace.scope === 'project' ? { id: commandSpace.id, name: commandSpace.name } : null }) : null,
  }), [commandViewer, commandSpace, pickCommand, canRecord]);
  const composerCtx = useMemo(() => ({
    label: composerLabel,
    onRetry: retryUnsent,
    busy,
    pausedQuestion,
    onPause: pauseQuestion,
    onResume: resumeQuestion,
    commands,
    avail,
    onRetryAvailability: retryAvailability,
    onCopy: messages.length > 0 ? copyConversation : null,
    copyNote,
  }), [composerLabel, retryUnsent, busy, pausedQuestion, pauseQuestion, resumeQuestion, commands, avail, retryAvailability, messages.length, copyConversation, copyNote]);

  const closeTutor = useCallback(() => {
    if (tutorAbortRef.current) tutorAbortRef.current.abort();
    setTutor(null);
  }, []);

  // Cleanup any in-flight stream on unmount.
  useEffect(() => () => { if (tutorAbortRef.current) tutorAbortRef.current.abort(); }, []);

  // ---------- Right rail (Task #2 CC) ------------------------------------
  // Section-focus chips still consume /progress.by_section directly. The
  // per-page progress bars were superseded by the AdvisorProgressWidget
  // (Proposed / Pending / Completed buckets driven off /api/advisor/queue).
  const sectionStats = useMemo(() => progressDetail.by_section || [], [progressDetail.by_section]);

  // Spin-Out Week banner: prefer dedicated lab state when available,
  // else fall back to /progress.spinout_lab snapshot.
  const weekBanner = useMemo(() => {
    const src = (labState && labState.active) ? labState : (progressDetail.spinout_lab && progressDetail.spinout_lab.active ? progressDetail.spinout_lab : null);
    if (!src || !src.active) return null;
    return { week: Number(src.week || 1), unlocked: src.unlockedFeatures || src.unlocked_features || null };
  }, [labState, progressDetail.spinout_lab]);

  // Shared callbacks used by BOTH the embedded card and the fullscreen
  // overlay so the two views stay behaviourally identical.
  // onCtaClick — after a tool CTA navigates, re-pull /progress so the
  // right-rail rings pick up any tool-driven completion (e.g. opening a
  // page counts toward that page's profile section).
  const handleCtaClick = useCallback(async () => {
    try {
      const p = await api.advisor.progress();
      if (p) setProgress(p);
      refreshProgress();
    } catch { /* non-fatal */ }
  }, [refreshProgress]);

  // onPickQuestion — set the chat to an exact queue item by id. The item
  // carries enough shape ({id, prompt, page_target, section}) to drive
  // the existing free-text input flow; submit() reads question.id to
  // attribute the answer. `section` is a SECTION key (e.g. "BUILD"),
  // never a route path — assigning a path here would poison the /queue +
  // /next-question focus filter downstream.
  //
  // Below 1024px the chat and the task list are tabs, so a picked question
  // also opens the chat (the owner, 2026-10-21: a tapped task stayed on Tasks
  // and the question was nowhere in sight), as Start a task does, and the
  // phone frame scrolls its new line into view once the thread is drawn.
  const revealPickRef = useRef(false);
  const handlePickQuestion = useCallback((q) => {
    if (!q || !q.id) return;
    if (!isDesktop) {
      revealPickRef.current = true;
      setPanelTab('conversation');
    }
    setQuestion({
      id: q.id,
      prompt: q.prompt,
      page_target: q.page_target || null,
      section: q.section || null,
      skip_allowed: q.skip_allowed !== false,
    });
    setMessages((m) => [...m, { role: 'assistant', content: q.prompt, question_id: q.id }]);
    if (q.section && q.section !== focusSection) {
      setFocusSection(q.section);
    }
  }, [focusSection, isDesktop, setPanelTab]);
  useEffect(() => {
    if (!revealPickRef.current || panelTab !== 'conversation') return;
    revealPickRef.current = false;
    // The phone thread is part of the page's scroll: bring its newest line,
    // the picked question, to the middle of the screen, clear of the composer.
    scrollerRef.current?.lastElementChild?.scrollIntoView?.({ block: 'center' });
  }, [panelTab, messages]);

  // Task #9 — after a ticket is filed, confirm inline in the transcript
  // with a link back to the Help Center (and the GitHub issue if the
  // POST /tickets response carried one) and close the form.
  /**
   * WHAT THE TICKET ROUTE SAYS ABOUT THE GITHUB MIRROR, WHICH NOTHING READ.
   *
   * `POST /api/tickets` has always returned `github_sync_status` —
   * `synced | failed | not_configured` — and, on a failure, a
   * `github_sync_error` naming the cause. No file in `frontend/src` read either
   * one. So a ticket whose mirror failed confirmed as "has been filed" with no
   * GitHub link and no hint that anything went wrong, and the only visible
   * difference from a successful file was the ABSENCE of a link — which reads
   * as "this environment has no GitHub", not as "this one did not make it".
   *
   * Whoever triages by GitHub Issues never sees that ticket, and the person who
   * filed it believes they have been heard. That is the failure worth naming.
   *
   * THREE STATUSES, TWO AUDIENCES.
   *
   *   synced          the link, as before.
   *   failed          said to EVERYONE, with the reason. The ticket is saved —
   *                   that part is true and is stated first — but a reader who
   *                   expects it to appear on the board has to know it will not.
   *   not_configured  said only to an admin. It is not a failure of this file
   *                   and not something a founder can act on; it is a
   *                   deployment secret that is missing, and an admin is the
   *                   person who can set it. Telling a founder would be
   *                   internal noise on their own support request.
   */
  const handleTicketFiled = useCallback((t) => {
    setTicketOpen(false);
    setTicketPreset(null);
    const title = t?.title ? `"${t.title}"` : 'Your ticket';
    const status = t?.github_sync_status || null;
    const reason = String(t?.github_sync_error || '').trim();
    let mirror = '';
    if (status === 'failed') {
      mirror = ` It did not reach the GitHub issue tracker, so it will not appear on the board there${reason ? `: ${reason}` : '.'}`;
      if (reason && !/[.!?]$/.test(reason)) mirror += '.';
      if (user?.role === 'admin') {
        mirror += ' A Super Admin can look into it in HQ → Integration keys → GitHub Sync — Test issue creation there will say exactly what the token is missing.';
      }
    } else if (status === 'not_configured' && user?.role === 'admin') {
      mirror = ' The GitHub mirror is not configured in this environment, so no issue was opened —'
        + ' set GITHUB_ACCESS_TOKEN as a Worker secret to turn it on.';
    }
    setMessages((m) => [...m, {
      role: 'assistant',
      content: `${title} has been filed. You can track it and follow updates in the Help Center.${mirror}`,
      cta: {
        primary: { label: 'View in the Help Center', route: '/help' },
        ...(t?.github_issue_url
          ? { secondary: { label: 'View on GitHub', route: t.github_issue_url, external: true } }
          : {}),
      },
    }]);
  }, [user?.role]);

  // D606 — the panel's two actions. "Start" puts the task to Eadwyn as a
  // "help me with" line in the composer, which opens an explanation when
  // sent; nothing is sent until the member sends it.
  const toggleTicket = useCallback(() => { setTicketPreset(null); setTicketOpen((v) => !v); }, []);
  const closeTicket = useCallback(() => {
    setTicketOpen(false);
    setTicketPreset(null);
    if (routedTicket) onTicketClose?.();
  }, [routedTicket, onTicketClose]);
  const ticketFiled = useCallback((t) => {
    handleTicketFiled(t);
    if (routedTicket) onTicketClose?.();
  }, [handleTicketFiled, routedTicket, onTicketClose]);
  const suggestTask = useCallback(() => { setTicketPreset('task'); setTicketOpen(true); }, []);
  // D701 — on a founder's Studio, Suggest a task is `/studio/tickets/new?type=task`.
  const suggest = useCallback(() => (onTicketOpen ? onTicketOpen('task') : suggestTask()), [onTicketOpen, suggestTask]);
  const headerTicket = routedTicket ? closeTicket : toggleTicket;
  const startTask = useCallback((task) => {
    setInput(startPrompt(task));
    if (!isDesktop) setPanelTab('conversation');
  }, [isDesktop, setPanelTab]);

  // D9282: the room in the chat's place, and the Teams list. `backTo` is where the room's back button goes.
  const roomNode = (backTo, inPhone = false) => openRoomSpace && (
    <TeamRoom
      key={openRoomSpace.key}
      space={openRoomSpace}
      draft={roomDrafts[openRoomSpace.key] || ''}
      onDraft={(next) => setRoomDrafts((d) => ({ ...d, [openRoomSpace.key]: typeof next === 'function' ? next(d[openRoomSpace.key] || '') : next }))}
      onBack={closeRoom}
      backLabel={backTo}
      phone={inPhone}
    />
  );
  const interviewLine = progress?.total ? `Only you · ${progress.answered} of ${progress.total} answered` : null;
  const teamsNode = ({ variant, chatShown = true, onOpenChat = closeRoom, interview = null } = {}) => (
    <TeamsPanel
      spaces={roomSpaces}
      openRoom={openRoomKey}
      onOpenRoom={openRoom}
      chatShown={chatShown}
      onOpenChat={onOpenChat}
      interview={interview}
      interviewLine={interviewLine}
      variant={variant}
    />
  );
  // Below the desktop width the chat is a tab of its own: Chat returns to it with its unsent text as it was.
  const backToChat = () => { closeRoom(); setPanelTab('conversation'); };

  // ---------- Render ------------------------------------------------------
  if (!user) return null; // anonymous: nothing to advise on yet
  // Endpoint missing in this environment — render nothing so the
  // dashboard slot collapses cleanly instead of showing a "Not found"
  // tile to the user.
  if (unavailable) return null;

  const ticketPanel = ticketShown && (
    <AdvisorTicketPanel key={ticketPreset || 'any'} initialType={ticketPreset} onFiled={ticketFiled} onClose={closeTicket} />
  );

  // Fullscreen takeover. Rendered INSTEAD of the embedded card (the
  // overlay is fixed inset-0). All chat / progress hooks live on this
  // component, so the same conversation state drives whichever view is
  // mounted, and `scrollerRef` follows the active Transcript. A persisted
  // `viewMode: 'fullscreen'` therefore opens the overlay straight on load.
  if (viewMode === 'fullscreen') {
    return (
      <RecordingsCtx.Provider value={recordingCtx}>
      <ComposerCtx.Provider value={composerCtx}>
      {commandSheet}
      {recordSheet}
      <FullscreenView
        persona={persona}
        progress={progress}
        onExit={() => setViewMode('normal')}
        scrollerRef={scrollerRef}
        messages={thread}
        tutor={tutor}
        onCloseTutor={closeTutor}
        loadError={loadError}
        complete={progress.complete && !question}
        onCtaClick={handleCtaClick}
        question={question}
        onExplain={() => openTutor(question?.prompt || question?.id)}
        input={input}
        setInput={setInput}
        onSend={handleSend}
        onSkip={skip}
        busy={busy}
        onPickOption={(opt) => submit(opt)}
        sectionStats={sectionStats}
        focusSection={focusSection}
        pickFocus={pickFocus}
        pendingEvidence={pendingEvidence}
        labState={labState}
        progressBumpToken={progressBumpToken}
        onPickQuestion={handlePickQuestion}
        ticketOpen={ticketShown}
        ticketPreset={ticketPreset}
        onToggleTicket={headerTicket}
        onTicketFiled={ticketFiled}
        onCloseTicket={closeTicket}
        panelTab={panelTab}
        onPanelTab={setPanelTab}
        panelIds={panelIds}
        onSuggestTask={suggest}
        onStartTask={startTask}
        room={roomNode('Back to your chat')}
        teams={teamsNode({ interview: (
          <AdvisorProgressWidget
            focusSection={focusSection}
            pendingEvidence={pendingEvidence}
            currentQuestion={question}
            labState={labState}
            progressBumpToken={progressBumpToken}
            onPickQuestion={handlePickQuestion}
          />
        ) })}
      />
      </ComposerCtx.Provider>
      </RecordingsCtx.Provider>
    );
  }

  // D701 — the founder's Studio on a phone (S1m–S4m). The page's bar and
  // drawer stand in for the header and the panel tabs, so neither is drawn.
  if (phone) {
    const last = messages[messages.length - 1];
    return (
      <RecordingsCtx.Provider value={recordingCtx}>
      <ComposerCtx.Provider value={composerCtx}>
      {commandSheet}
      {recordSheet}
      <div ref={phoneFrame} data-card data-testid="eadwyn-phone" className="flex flex-col" style={phoneFill ? { minHeight: phoneFill } : undefined}>
        {weekBanner && <WeekBanner week={weekBanner.week} />}
        {ticketPanel}
        {panelTab === 'conversation' ? (
          <>
            <div id="studio-thread" className="scroll-mt-4 px-[22px] pt-[18px] text-[10px] font-extrabold uppercase tracking-[.12em] text-[#7d7889] dark:text-gray-400" data-testid="eadwyn-thread-label">
              {threadLabel({ at: last?.created_at, venture })}
            </div>
            <Transcript
              ref={scrollerRef}
              messages={thread}
              tutor={tutor}
              onCloseTutor={closeTutor}
              loadError={loadError}
              complete={progress.complete && !question}
              onCtaClick={handleCtaClick}
              phone
            />
            {belowThread}
            {/* Last row with mt-auto: at the frame's foot (useFootFill). Not
                pinned (D1419, #3698 owner answer A): the founder's strip,
                profile card and modules follow the chat on a phone, and they
                would scroll under a pinned composer. */}
            <div className="mt-auto bg-white dark:bg-gray-950" data-testid="eadwyn-phone-composer">
              {question && (
                <CurrentQuestion
                  q={question}
                  onExplain={() => openTutor(question.prompt || question.id)}
                />
              )}
              <Composer
                input={input}
                setInput={setInput}
                onSend={handleSend}
                onSkip={skip}
                busy={busy}
                disabled={false}
                skipAllowed={question?.skip_allowed !== false}
                inputKind={question?.input_kind}
                options={question?.options}
                onPickOption={(opt) => submit(opt)}
              />
            </div>
          </>
        ) : panelTab === 'teams' ? (
          openRoomSpace ? roomNode('Back to Teams', true) : (
            <div className="px-[22px]" data-testid="eadwyn-panel">
              {teamsNode({ variant: 'phone', chatShown: false, onOpenChat: backToChat, interview: (
                <>
                  <PhoneFocus sectionStats={sectionStats} focusSection={focusSection} pickFocus={pickFocus} />
                  <AdvisorProgressWidget
                    variant="phone"
                    focusSection={focusSection}
                    pendingEvidence={pendingEvidence}
                    currentQuestion={question}
                    labState={labState}
                    progressBumpToken={progressBumpToken}
                    onPickQuestion={handlePickQuestion}
                  />
                </>
              ) })}
            </div>
          )
        ) : panelTab === 'tasks' ? (
          <div className="px-[22px]" data-testid="eadwyn-panel">
            <PhoneFocus sectionStats={sectionStats} focusSection={focusSection} pickFocus={pickFocus} />
            <AdvisorProgressWidget
              variant="phone"
              focusSection={focusSection}
              pendingEvidence={pendingEvidence}
              currentQuestion={question}
              labState={labState}
              progressBumpToken={progressBumpToken}
              onPickQuestion={handlePickQuestion}
            />
            <TasksPanel onSuggest={suggest} onStart={startTask} variant="phone" />
          </div>
        ) : (
          <div className="px-[22px]" data-testid="eadwyn-panel">
            <TicketsPanel variant="phone" />
          </div>
        )}
      </div>
      </ComposerCtx.Provider>
      </RecordingsCtx.Provider>
    );
  }

  // Mobile no longer takes over the viewport. The advisor renders as an
  // inline, height-capped card so the rest of the dashboard (Quick Stats,
  // Performance Analytics, etc.) stays scrollable around it. The header's
  // maximize button switches to the fullscreen view (added in a later task).
  // D9282: beside the chat the panel's first tab is Teams; the URL's `conversation` (the chat) reads as Teams there.
  const railTab = deskTab(panelTab);
  const containerClass =
    'bg-white dark:bg-gray-900 border border-violet-200 dark:border-violet-900/50 rounded-xl shadow-sm overflow-hidden flex flex-col';

  return (
    <RecordingsCtx.Provider value={recordingCtx}>
      <ComposerCtx.Provider value={composerCtx}>
      {commandSheet}
      {recordSheet}
    <div data-card className={containerClass}>
      <Header
        persona={persona}
        progress={progress}
        onMaximize={() => setViewMode('fullscreen')}
        maximizeRef={maximizeRef}
        onOpenTicket={headerTicket}
        ticketOpen={ticketShown}
      />
      {weekBanner && <WeekBanner week={weekBanner.week} />}
      {ticketPanel}
      {/* D606 — on a phone the panel's tabs sit above the card's body, and
          Conversation is the chat itself (the canvas hides the chat column
          below 760px and shows the panel). */}
      {!isDesktop && <PanelTabs tab={panelTab} onTab={setPanelTab} idBase={panelIds} tabs={PHONE_PANEL_TABS} />}

      <div className={isDesktop ? 'grid grid-cols-1 lg:grid-cols-3' : 'flex flex-col'}>
        {/* Chat column. On mobile we cap the height to ~60vh so the chat
            transcript scrolls inside the card instead of pushing the rest
            of the dashboard off screen. On desktop we cap it to max-h-[640px]
            — matching the right-rail task panel's cap — so the two grid
            columns stay the same height: the transcript (flex-1, its own
            min-h-[260px] lets it shrink) scrolls internally while the
            current-question line and composer stay pinned at the bottom,
            and no blank gap opens beneath the task panel as the chat grows. */}
        <div className={isDesktop ? 'lg:col-span-2 flex flex-col border-r border-gray-100 dark:border-gray-800 min-h-[420px] max-h-[640px]' : `flex flex-col min-h-0 max-h-[60vh] ${panelTab === 'conversation' ? '' : 'hidden'}`}
          {...(!isDesktop && panelTab === 'conversation' ? tabPanelProps(panelIds, 'conversation') : {})}>
          {isDesktop && openRoomSpace ? roomNode('Back to your chat') : (<>
          <Transcript
            ref={scrollerRef}
            messages={thread}
            tutor={tutor}
            onCloseTutor={closeTutor}
            loadError={loadError}
            complete={progress.complete && !question}
            onCtaClick={handleCtaClick}
          />

          {question && (
            <CurrentQuestion
              q={question}
              onExplain={() => openTutor(question.prompt || question.id)}
            />
          )}

          <Composer
            input={input}
            setInput={setInput}
            onSend={handleSend}
            onSkip={skip}
            busy={busy}
            disabled={false}
            skipAllowed={question?.skip_allowed !== false}
            inputKind={question?.input_kind}
            options={question?.options}
            onPickOption={(opt) => submit(opt)}
          />
          </>)}
        </div>

        {/* Right rail — Task #2 (CC) progress widget. Sticky-on-scroll
            on desktop so the three buckets (Proposed / Pending /
            Completed) stay visible as the chat transcript grows.
            D606 — it is the panel's Conversation tab now, beside Tasks and
            My tickets. */}
        {isDesktop ? (
          <aside className="bg-gray-50 dark:bg-gray-950/40 max-h-[640px] overflow-y-auto sticky top-4" data-testid="eadwyn-panel">
            <PanelTabs tab={railTab} onTab={setPanelTab} idBase={panelIds} />
            <div {...tabPanelProps(panelIds, railTab)}>
              {railTab === 'teams' ? teamsNode({ interview: (
                <>
                  <FocusChips sectionStats={sectionStats} focusSection={focusSection} pickFocus={pickFocus} />
                  <AdvisorProgressWidget
                    focusSection={focusSection}
                    pendingEvidence={pendingEvidence}
                    currentQuestion={question}
                    labState={labState}
                    progressBumpToken={progressBumpToken}
                    onPickQuestion={handlePickQuestion}
                  />
                </>
              ) }) : railTab === 'tasks'
                ? <TasksPanel onSuggest={suggest} onStart={startTask} />
                : <TicketsPanel />}
            </div>
          </aside>
        ) : panelTab !== 'conversation' && (
          <div className="max-h-[60vh] overflow-y-auto" data-testid="eadwyn-panel" {...tabPanelProps(panelIds, panelTab)}>
            {panelTab === 'teams'
              ? (openRoomSpace ? roomNode('Back to Teams', true) : teamsNode({ variant: 'phone', chatShown: false, onOpenChat: backToChat }))
              : panelTab === 'tasks' ? <TasksPanel onSuggest={suggest} onStart={startTask} /> : <TicketsPanel />}
          </div>
        )}
      </div>
    </div>
    </ComposerCtx.Provider>
      </RecordingsCtx.Provider>
  );
}

// ---------- Subcomponents -----------------------------------------------

function Header({ persona, progress, onMaximize, maximizeRef, onOpenTicket, ticketOpen }) {
  return (
    <div className="flex items-center justify-between px-4 py-3 border-b border-gray-100 dark:border-gray-800 bg-gradient-to-r from-violet-50 to-indigo-50 dark:from-violet-950/30 dark:to-indigo-950/30">
      <div className="flex items-center gap-3 min-w-0">
        <img src="/eadwyn-ai.png" alt="" aria-hidden="true" className="w-8 h-8 object-contain flex-shrink-0" />
        <div className="min-w-0">
          <div className="text-sm font-semibold text-gray-900 dark:text-gray-100">Eadwyn AI</div>
          <div className="text-[11px] text-gray-600 dark:text-gray-400 truncate">
            {persona ? `${persona} • ` : ''}{progress.answered}/{progress.total} answered{progress.percent > 0 ? ` (${progress.percent}%)` : ''}
          </div>
        </div>
      </div>
      <div className="flex items-center gap-1">
        {onOpenTicket && (
          <button
            onClick={onOpenTicket}
            aria-pressed={!!ticketOpen}
            className={`inline-flex items-center gap-1 px-2 py-1 rounded text-xs font-medium ${
              ticketOpen
                ? 'bg-violet-600 text-white'
                : 'text-violet-700 dark:text-violet-300 hover:bg-white/60 dark:hover:bg-gray-800/60'
            }`}
            title="Open a support ticket"
          >
            <Ticket size={14} /> Open a ticket
          </button>
        )}
        <button
          ref={maximizeRef}
          type="button"
          onClick={onMaximize}
          className="p-1.5 rounded text-gray-600 dark:text-gray-300 hover:bg-white/60 dark:hover:bg-gray-800/60"
          title="Open fullscreen"
          data-testid="eadwyn-fullscreen-open"
        >
          <Maximize2 size={16} />
        </button>
      </div>
    </div>
  );
}

// ---------- Fullscreen overlay (Task #7) --------------------------------
// Viewport-takeover view. Reuses the embedded card's Transcript,
// CurrentQuestion, Composer, FocusChips and AdvisorProgressWidget pieces
// unchanged — only the surrounding layout/height differs. Two visually
// distinct exit affordances (a filled "Back to dashboard" pill and an
// outlined "Normal view" pill) plus Escape all return to the card.
function FullscreenView({
  persona, progress, onExit, scrollerRef,
  messages, tutor, onCloseTutor, loadError, complete, onCtaClick,
  question, onExplain,
  input, setInput, onSend, onSkip, busy, onPickOption,
  sectionStats, focusSection, pickFocus,
  pendingEvidence, labState, progressBumpToken, onPickQuestion,
  ticketOpen, ticketPreset, onToggleTicket, onTicketFiled, onCloseTicket,
  panelTab: urlTab = 'conversation', onPanelTab, onSuggestTask, onStartTask, panelIds = 'eadwyn-fullscreen',
  room = null, teams = null,
}) {
  // D9282: the chat stays in view here at every width, so the panel's first tab is Teams.
  const panelTab = deskTab(urlTab);
  // D9289: the shell `ui/Lightbox.jsx` uses — focus moves in, Tab stays
  // inside, the page behind is inert and still, Escape closes the top dialog
  // only. Focus goes back to the card's fullscreen button (`useFocusOnReturn`).
  const box = useRef(null);
  const onTab = useLightboxFocus(box, { onClose: onExit });
  const vvStyle = useVisualViewportStyle();
  return (
    <div
      ref={box}
      role="dialog"
      aria-modal="true"
      aria-label="Eadwyn AI"
      tabIndex={-1}
      onKeyDown={onTab}
      data-testid="eadwyn-fullscreen"
      style={vvStyle || undefined}
      className="fixed inset-0 z-50 flex flex-col bg-white dark:bg-gray-900 h-[100dvh] max-h-[100dvh] overflow-hidden"
    >
      <FullscreenHeader persona={persona} progress={progress} onExit={onExit} onOpenTicket={onToggleTicket} ticketOpen={ticketOpen} />
      {ticketOpen && (
        <AdvisorTicketPanel key={ticketPreset || 'any'} initialType={ticketPreset} onFiled={onTicketFiled} onClose={onCloseTicket} />
      )}
      {/* Responsive: single column on small screens (chat over a capped,
          scrollable progress section), two panes on large screens. */}
      <div className="flex-1 min-h-0 flex flex-col lg:flex-row">
        {/* Chat column — fills the height; the transcript scrolls inside
            while the current-question + composer stay pinned at the bottom. */}
        <div className="flex-1 min-h-0 flex flex-col border-gray-100 dark:border-gray-800 lg:border-r">
          {room || (<>
          <Transcript
            ref={scrollerRef}
            messages={messages}
            tutor={tutor}
            onCloseTutor={onCloseTutor}
            loadError={loadError}
            complete={complete}
            onCtaClick={onCtaClick}
            minHClass="min-h-0 lg:min-h-[260px]"
          />
          {question && <CurrentQuestion q={question} onExplain={onExplain} />}
          <Composer
            input={input}
            setInput={setInput}
            onSend={onSend}
            onSkip={onSkip}
            busy={busy}
            disabled={false}
            skipAllowed={question?.skip_allowed !== false}
            inputKind={question?.input_kind}
            options={question?.options}
            onPickOption={onPickOption}
          />
          </>)}
        </div>

        {/* Right rail — same buckets as the card. Always mounted in
            fullscreen so the progress widget is present at every width:
            a capped, independently-scrollable section stacked BELOW the
            chat on small screens, and a full-height side rail on large. */}
        <aside className="flex-shrink-0 min-h-0 overflow-y-auto bg-gray-50 dark:bg-gray-950/40 max-h-[38dvh] border-t border-gray-100 dark:border-gray-800 lg:max-h-none lg:border-t-0 lg:w-80 xl:w-96" data-testid="eadwyn-panel">
          {/* D606 — the same three tabs as the card's rail. The chat stays in
              view here at every width, so Conversation is its rail. */}
          {onPanelTab && <PanelTabs tab={panelTab} onTab={onPanelTab} idBase={panelIds} />}
          <div {...(onPanelTab ? tabPanelProps(panelIds, panelTab) : {})}>
            {panelTab === 'teams' && teams ? teams : !onPanelTab || panelTab === 'teams' ? (
              <div className="p-4">
                <FocusChips sectionStats={sectionStats} focusSection={focusSection} pickFocus={pickFocus} />
                <AdvisorProgressWidget
                  focusSection={focusSection}
                  pendingEvidence={pendingEvidence}
                  currentQuestion={question}
                  labState={labState}
                  progressBumpToken={progressBumpToken}
                  onPickQuestion={onPickQuestion}
                />
              </div>
            ) : panelTab === 'tasks'
              ? <TasksPanel onSuggest={onSuggestTask} onStart={onStartTask} />
              : <TicketsPanel />}
          </div>
        </aside>
      </div>
    </div>
  );
}

function FullscreenHeader({ persona, progress, onExit, onOpenTicket, ticketOpen }) {
  return (
    <div className="flex items-center justify-between gap-3 px-4 sm:px-6 py-3 border-b border-gray-100 dark:border-gray-800 bg-gradient-to-r from-violet-50 to-indigo-50 dark:from-violet-950/30 dark:to-indigo-950/30">
      <div className="flex items-center gap-3 min-w-0">
        <img src="/eadwyn-ai.png" alt="" aria-hidden="true" className="w-9 h-9 object-contain flex-shrink-0" />
        <div className="min-w-0">
          <div className="text-sm font-semibold text-gray-900 dark:text-gray-100">Eadwyn AI</div>
          <div className="text-[11px] text-gray-600 dark:text-gray-400 truncate">
            {persona ? `${persona} • ` : ''}{progress.answered}/{progress.total} answered{progress.percent > 0 ? ` (${progress.percent}%)` : ''}
          </div>
        </div>
      </div>
      <div className="flex items-center gap-2 flex-shrink-0">
        {onOpenTicket && (
          <button
            type="button"
            onClick={onOpenTicket}
            aria-pressed={!!ticketOpen}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium ${
              ticketOpen
                ? 'bg-violet-600 text-white'
                : 'border border-violet-300 dark:border-violet-700 text-violet-700 dark:text-violet-300 hover:bg-violet-50 dark:hover:bg-violet-950/40'
            }`}
            title="Open a support ticket"
          >
            <Ticket size={14} /> Open a ticket
          </button>
        )}
        <button
          type="button"
          onClick={onExit}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-violet-600 hover:bg-violet-700 text-white text-xs font-medium"
        >
          <LayoutDashboard size={14} /> Back to dashboard
        </button>
        <button
          type="button"
          onClick={onExit}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-violet-300 dark:border-violet-700 text-violet-700 dark:text-violet-300 hover:bg-violet-50 dark:hover:bg-violet-950/40 text-xs font-medium"
        >
          <Minimize2 size={14} /> Normal view
        </button>
      </div>
    </div>
  );
}

// Section-focus chips (shared by the embedded aside and the fullscreen
// rail). Renders nothing when there's 0–1 section to choose between.
function FocusChips({ sectionStats, focusSection, pickFocus }) {
  if (!Array.isArray(sectionStats) || sectionStats.length <= 1) return null;
  return (
    <div className="mb-3">
      <div className="text-[11px] uppercase tracking-wider font-semibold text-gray-500 dark:text-gray-400 mb-2">Focus a section</div>
      <div className="flex flex-wrap gap-1.5">
        {sectionStats.map((s) => {
          const active = focusSection === s.section;
          return (
            <button
              key={s.section}
              onClick={() => pickFocus(s.section)}
              className={`text-[11px] px-2 py-1 rounded-full border transition-colors ${
                active
                  ? 'bg-violet-600 text-white border-violet-600'
                  : 'bg-white dark:bg-gray-900 text-gray-700 dark:text-gray-200 border-gray-200 dark:border-gray-700 hover:border-violet-400'
              }`}
              title={`${s.answered} / ${s.total} answered`}
            >
              {s.section} {s.percent > 0 ? `· ${s.percent}%` : ''}
            </button>
          );
        })}
      </div>
    </div>
  );
}

const Transcript = React.forwardRef(function Transcript({ messages, tutor, onCloseTutor, loadError, complete, onCtaClick, minHClass = 'min-h-[260px]', phone = false }, ref) {
  // D9289 — the thread is a `log`; what Eadwyn adds is read out by the polite
  // region beside it (not the log itself, which would read the member's own
  // line back and every streamed token of an explanation). It follows a new
  // line only while the reader is at its foot.
  const own = useRef(null);
  const setRef = useCallback((n) => {
    own.current = n;
    if (typeof ref === 'function') ref(n); else if (ref) ref.current = n;
  }, [ref]);
  const onScroll = useTranscriptFollow(own, messages, tutor);
  const said = useAssistantAnnouncement(messages);
  // D701 — on the phone frame the thread is part of the page's one scroll.
  return (
    <>
    <div className="sr-only" aria-live="polite" aria-atomic="true" data-testid="eadwyn-announce">{said}</div>
    <div ref={setRef} onScroll={onScroll} role="log" aria-live="off" aria-label="Conversation with Eadwyn" data-testid="eadwyn-transcript" className={phone ? 'px-[22px] py-2 space-y-2.5' : `flex-1 overflow-y-auto px-4 py-3 space-y-3 ${minHClass}`}>
      {loadError && (
        <div className="text-xs text-red-700 bg-red-50 dark:bg-red-950/30 dark:text-red-300 border border-red-200 dark:border-red-900 rounded p-2">
          {loadError}
        </div>
      )}
      {messages.length === 0 && !loadError && (
        <div className="text-xs text-gray-500 dark:text-gray-400 text-center py-6">
          <MessageSquare size={20} className="mx-auto mb-2 text-gray-400" />
          Eadwyn will guide you through a quick setup. Type your answer below — or ask "explain X" any time.
        </div>
      )}
      {messages.map((m, i) => <Bubble key={m.recording ? `recording-${m.recording.session.id}` : i} m={m} onCtaClick={onCtaClick} />)}
      {complete && (
        <div className="flex items-center gap-2 text-xs text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 rounded p-2">
          <CheckCircle2 size={14} /> Profile complete — your dashboard is now tailored to you.
        </div>
      )}
      {tutor && <TutorPanel tutor={tutor} onClose={onCloseTutor} />}
    </div>
    </>
  );
});

/** D9280: a recording's card. The newest opens on its result; an older one shows it on a press, so a long thread reads little. */
function RecordingRow({ item }) {
  const ctx = React.useContext(RecordingsCtx);
  if (!ctx) return null;
  const { newest, ...card } = ctx;
  return (
    <React.Suspense fallback={<div role="status" className="text-xs text-gray-600 dark:text-gray-400">{item.session.conversation_title}</div>}>
      <LazySessionCard item={item} open={Number(item.session.id) === newest} {...card} />
    </React.Suspense>
  );
}

/** D9280: Record, or, while this tab holds a recording, the live one: there is only ever one, app-wide. */
function RecordButton({ onRecord }) {
  const { state } = useActiveRecording();
  const variant = pillVariant(state);
  const running = ['recording', 'offline', 'paused'].includes(variant);
  const now = useNow(running && variant !== 'paused');
  const box = 'flex min-h-9 items-center justify-center gap-1 rounded-lg border px-2 text-xs font-semibold max-lg:min-h-11 max-lg:min-w-11';
  if (running) {
    const word = variant === 'paused' ? 'Paused' : 'Recording';
    return (
      <Link to={`/validate/record/live?session=${encodeURIComponent(state.session.id)}`} aria-label={`${word}. Open the recording`} data-testid="eadwyn-record-live"
        className={`${box} border-red-300 text-red-800 dark:border-red-800 dark:text-red-300`}>
        <span aria-hidden="true">{variant === 'paused' ? '‖' : '●'}</span><span className="font-mono tabular-nums">{short(elapsedMs(state.session, now))}</span>
      </Link>
    );
  }
  return (
    <button type="button" onClick={onRecord} aria-haspopup="dialog" aria-label="Record a session" data-testid="eadwyn-record"
      className={`${box} border-gray-200 text-gray-700 hover:bg-gray-50 dark:border-gray-700 dark:text-gray-200 dark:hover:bg-gray-800`}>
      <AudioLines size={14} aria-hidden="true" /><span className="max-sm:hidden">Record</span>
    </button>
  );
}

function Bubble({ m, onCtaClick }) {
  // D9278: a command's receipt, drawn by the picker's module (loaded by then: the command opened from it).
  if (m.receipt) {
    return (
      <React.Suspense fallback={<div role="status" className="text-xs text-gray-600 dark:text-gray-400">{m.receipt.row?.name}</div>}>
        <LazyCommandReceipt receipt={m.receipt} onReopen={m.receipt.onReopen} />
      </React.Suspense>
    );
  }
  if (m.recording) return <RecordingRow item={m.recording} />;
  if (m.recordingsUnread) return <UnreadableNotice message="Unavailable: your recordings in this project could not be read. They are still saved." onRetry={m.recordingsUnread} testId="eadwyn-recordings-unreadable" />;
  if (m.findingReceipt) return <React.Suspense fallback={null}><LazyFindingReceipt receipt={m.findingReceipt} /></React.Suspense>;
  if (m.systemLine) return <p role="status" className="m-0 text-center text-[11.5px] text-gray-600 dark:text-gray-400" data-testid="eadwyn-system-line">{m.systemLine}</p>;
  if (isHistoryUnreadable(m)) return <UnreadableNotice message={m.content} onRetry={m.onRetry} testId="advisor-history-unreadable" />;
  const isUser = m.role === 'user';
  // D9288 — a tool turn is read from its stored envelope, live or reloaded
  // (`readToolMessage`), so its receipt draws the same both ways.
  const tool = readToolMessage(m);
  const cta = tool ? tool.cta : (m.cta || null);
  return (
    <div className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}>
      <div className={`max-w-[85%] px-3 py-2 rounded-lg text-sm whitespace-pre-wrap ${
        isUser
          ? 'bg-violet-600 text-white rounded-br-sm'
          : 'bg-gray-100 dark:bg-gray-800 text-gray-900 dark:text-gray-100 rounded-bl-sm'
      }`}>
        {/* Tool messages: prefer rendering the human-readable CTA over the raw envelope. */}
        {tool ? (
          <ToolPreview view={tool} />
        ) : m.role === 'assistant' ? (
          // D9286: Eadwyn's own text is escaped Markdown, never raw HTML.
          <EadwynMarkdown text={m.content} />
        ) : (
          m.content
        )}
        {/* Task #3 (AS) — single-link CTA for evidence-gate / paywall bubbles. */}
        {!isUser && m.open_url && !cta && (
          <div className="mt-2">
            <a
              href={safeExternalUrl(m.open_url)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-violet-600 text-white text-xs font-medium hover:bg-violet-700 transition"
            >
              Open the page →
            </a>
          </div>
        )}
        {/* Task #5 (AV) — inline tool CTA: primary + optional secondary. */}
        {!isUser && cta && <CtaButtons cta={cta} onCtaClick={onCtaClick} />}
        {isUser && <BubbleSendState m={m} />}
      </div>
    </div>
  );
}

// D9287 — under the member's own line: Sending…, or Not sent with its reason and a Retry for this line's own key
// (sendState.jsx, #9397 review B).
function BubbleSendState({ m }) {
  const ctx = React.useContext(ComposerCtx);
  return <SendState m={m} onRetry={ctx?.onRetry || null} busy={Boolean(ctx?.busy)} />;
}

function CtaButtons({ cta, onCtaClick }) {
  // The CTA's `route` is always a relative app-router path. We use
  // <Link> for SPA navigation (no full reload) and fire the
  // onCtaClick side-effect so the host can refresh progress /
  // telemetry the moment the user routes.
  if (!cta || !cta.primary) return null;
  const fire = (which) => () => {
    // Some CTAs (surfacePaywall) request the global PaywallModal in
    // addition to navigating; the modal listens for `studioos:tier_required`.
    if (cta.action === 'open_paywall') {
      try {
        window.dispatchEvent(new CustomEvent('studioos:tier_required', {
          detail: { required: cta.required_tier || 'tier_required' },
        }));
      } catch { /* non-fatal */ }
    }
    try { onCtaClick && onCtaClick({ which, cta }); } catch { /* non-fatal */ }
  };
  return (
    <div className="mt-2 flex flex-wrap gap-2">
      <Link
        to={cta.primary.route}
        onClick={fire('primary')}
        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-violet-600 text-white text-xs font-medium hover:bg-violet-700 transition"
      >
        {cta.primary.label} <ArrowRight size={12} />
      </Link>
      {cta.secondary && (
        cta.secondary.external ? (
          <a
            href={safeExternalUrl(cta.secondary.route)}
            target="_blank"
            rel="noreferrer noopener"
            onClick={fire('secondary')}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-violet-300 dark:border-violet-700 text-violet-700 dark:text-violet-300 text-xs font-medium hover:bg-violet-50 dark:hover:bg-violet-950/40 transition"
          >
            {cta.secondary.label}
          </a>
        ) : (
          <Link
            to={cta.secondary.route}
            onClick={fire('secondary')}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-violet-300 dark:border-violet-700 text-violet-700 dark:text-violet-300 text-xs font-medium hover:bg-violet-50 dark:hover:bg-violet-950/40 transition"
          >
            {cta.secondary.label}
          </Link>
        )
      )}
    </div>
  );
}

// Task #9 — inline support-ticket form. Reuses the existing
// POST /api/tickets endpoint via api.createTicket (no backend changes).
// On success it calls onFiled(ticket) so the advisor can confirm in the
// transcript with a link back to the Help Center.
function AdvisorTicketPanel({ onFiled, onClose, initialType = null }) {
  const [title, setTitle] = useState('');
  const [priority, setPriority] = useState('medium');
  // D606 — the type is a required choice with no default (D544, the H4 form's
  // rule), except from "Suggest a task", which opens the form on Task.
  const [type, setType] = useState(initialType || '');
  const [description, setDescription] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);
  const desktop = useIsDesktop();

  const submit = async () => {
    const trimmed = title.trim();
    if (!trimmed) {
      setError('Please enter a short summary for your ticket.');
      return;
    }
    if (!TICKET_TYPES.some((t) => t.id === type)) {
      setError('Choose a type: Task, Bug or Feature.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const ticket = await api.createTicket({
        title: trimmed,
        priority,
        type,
        description: description.trim() || undefined,
      });
      onFiled(ticket);
    } catch (e) {
      reportError('AdvisorTicketPanel:submit', e);
      setError(e?.message || 'Could not file your ticket. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  // D701 — on a phone the form is S4m's card; the desktop form below is as it was.
  if (!desktop) return <PhoneTicketCard initialType={initialType} onFiled={onFiled} onClose={onClose} />;

  const inputClass =
    'w-full rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-sm px-3 py-2 text-gray-900 dark:text-gray-100 placeholder-gray-400 dark:placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-violet-500';

  return (
    <div className="px-4 py-3 border-b border-gray-100 dark:border-gray-800 bg-violet-50/40 dark:bg-violet-950/20">
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-violet-800 dark:text-violet-200">
          <Ticket size={14} /> {initialType === 'task' ? 'Suggest a task' : 'Open a support ticket'}
        </div>
        <button
          type="button"
          onClick={onClose}
          disabled={submitting}
          className="p-1 rounded text-gray-500 hover:text-gray-900 dark:hover:text-gray-100 disabled:opacity-50"
          title="Close"
        >
          <X size={14} />
        </button>
      </div>
      <div className="space-y-2">
        <input
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Brief summary of the issue"
          disabled={submitting}
          maxLength={200}
          className={inputClass}
        />
        <div className="flex items-center gap-2">
          <label className="text-[11px] text-gray-600 dark:text-gray-400">Priority</label>
          <select
            value={priority}
            onChange={(e) => setPriority(e.target.value)}
            disabled={submitting}
            className="flex-1 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-sm px-2 py-1.5 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-violet-500"
          >
            <option value="low">Low</option>
            <option value="medium">Medium</option>
            <option value="high">High</option>
            <option value="urgent">Urgent</option>
          </select>
          <label className="text-[11px] text-gray-600 dark:text-gray-400">Type</label>
          <select
            value={type}
            onChange={(e) => setType(e.target.value)}
            disabled={submitting}
            className="flex-1 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-sm px-2 py-1.5 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-violet-500"
          >
            <option value="" disabled>Choose a type</option>
            <option value="task">Task</option>
            <option value="bug">Bug</option>
            <option value="feature">Feature</option>
          </select>
        </div>
        <textarea
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="Optional — add any details that would help us help you"
          rows={3}
          disabled={submitting}
          className={`${inputClass} resize-none`}
        />
        {error && (
          <div className="text-xs text-red-700 bg-red-50 dark:bg-red-950/30 dark:text-red-300 border border-red-200 dark:border-red-900 rounded p-2">
            {error}
          </div>
        )}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={submit}
            disabled={submitting || !title.trim()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-700 text-white text-xs font-medium disabled:opacity-50"
          >
            {submitting ? <Loader2 size={14} className="animate-spin" /> : <Ticket size={14} />}
            {submitting ? 'Filing…' : 'File ticket'}
          </button>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="px-3 py-1.5 rounded-lg text-xs text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800 disabled:opacity-50"
          >
            Cancel
          </button>
        </div>
      </div>
      <MyBugReports />
    </div>
  );
}


function CurrentQuestion({ q, onExplain }) {
  // D9287: the question can be held aside while a topic or an action takes the composer (Resume is in <Composer>).
  const ctx = React.useContext(ComposerCtx);
  const state = ctx?.avail ?? AVAIL.UP;
  const explainReady = serviceReady(state);
  const explainName = serviceActionName('Explain', state);
  return (
    <div className="px-4 py-2 border-t border-gray-100 dark:border-gray-800 bg-violet-50/30 dark:bg-violet-950/10 flex items-start gap-2">
      {/* D9289: two lines, then an ellipsis (never one cut line); the full prompt is the transcript's last line. */}
      <div className="text-xs text-violet-700 dark:text-violet-300 font-medium flex-1 min-w-0 line-clamp-2 break-words" title={q.prompt} data-testid="eadwyn-current-question">
        Currently: <span className="text-gray-700 dark:text-gray-200 font-normal">{q.prompt}</span>
      </div>
      {ctx?.onPause && (
        <button
          type="button"
          onClick={ctx.onPause}
          disabled={ctx.busy}
          className="text-[11px] text-violet-700 dark:text-violet-300 hover:text-violet-900 dark:hover:text-violet-100 disabled:opacity-50"
          title="Pause this question while you ask about something else"
          data-testid="eadwyn-question-pause"
        >
          Pause
        </button>
      )}
      {/* D9834 part 3 (ERL-29, ERL-32): while Eadwyn is checking or down, Explain stays focusable, aria-disabled,
          with the reason in its name, so the reason is heard. */}
      <button
        type="button"
        onClick={explainReady ? onExplain : undefined}
        aria-disabled={explainReady ? undefined : 'true'}
        className={`flex items-center gap-1 text-[11px] ${explainReady ? 'text-violet-700 dark:text-violet-300 hover:text-violet-900 dark:hover:text-violet-100' : 'text-gray-500 dark:text-gray-400 cursor-not-allowed'}`}
        title="Explain this question"
        data-testid="eadwyn-explain"
      >
        <HelpCircle size={12} aria-hidden="true" /> {explainName}
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Task #9 — Composer voice-to-text mic. Records a short clip in the browser,
// base64-encodes it, and posts to the Workers AI Whisper endpoint
// (api.advisor.transcribe); the returned text is appended to the current
// composer input. Lives in <Composer>, so it shows in both the embedded card
// and the fullscreen view (they render the same composer).
// ---------------------------------------------------------------------------
const MIC = { IDLE: 'idle', RECORDING: 'recording', TRANSCRIBING: 'transcribing', UNSUPPORTED: 'unsupported' };

function micSupported() {
  return typeof navigator !== 'undefined'
    && !!navigator.mediaDevices?.getUserMedia
    && typeof window !== 'undefined'
    && typeof window.MediaRecorder !== 'undefined';
}

// FileReader hands back a `data:<mime>;base64,...` URL; strip the prefix so we
// send only the bare base64 payload (the endpoint tolerates either, but this
// keeps the request small).
function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      resolve(comma === -1 ? result : result.slice(comma + 1));
    };
    reader.onerror = () => reject(reader.error || new Error('audio_read_failed'));
    reader.readAsDataURL(blob);
  });
}

// Encapsulates the MediaRecorder lifecycle. Returns the visual state and a
// single toggle() that starts/stops; onText receives the trimmed transcript.
function useMicRecorder(onText) {
  const [state, setState] = useState(() => (micSupported() ? MIC.IDLE : MIC.UNSUPPORTED));
  const recorderRef = useRef(null);
  const chunksRef = useRef([]);
  const streamRef = useRef(null);
  // Guards against a second click while getUserMedia is still resolving, which
  // would open (and leak) a second mic stream.
  const startingRef = useRef(false);
  // Hold the latest onText so the recorder callbacks never go stale without
  // having to re-create the recorder.
  const onTextRef = useRef(onText);
  onTextRef.current = onText;

  // Stop the mic tracks and drop refs. Safe to call repeatedly.
  const releaseMic = useCallback(() => {
    try { streamRef.current?.getTracks?.().forEach((t) => t.stop()); } catch { /* ignore */ }
    streamRef.current = null;
    recorderRef.current = null;
    chunksRef.current = [];
    startingRef.current = false;
  }, []);

  // Release the mic if we unmount mid-recording (e.g. card → fullscreen swap).
  useEffect(() => () => releaseMic(), [releaseMic]);

  const start = useCallback(async () => {
    if (!micSupported()) { setState(MIC.UNSUPPORTED); return; }
    // Ignore a second start() while the first getUserMedia is still pending.
    if (startingRef.current || recorderRef.current) return;
    startingRef.current = true;
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (e) {
      // Permission denied / no device — stay disabled until a refresh.
      startingRef.current = false;
      reportError('advisor.mic.permission', e);
      setState(MIC.UNSUPPORTED);
      return;
    }
    let rec;
    try {
      rec = new MediaRecorder(stream);
    } catch (e) {
      startingRef.current = false;
      reportError('advisor.mic.recorder', e);
      try { stream.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
      setState(MIC.UNSUPPORTED);
      return;
    }
    streamRef.current = stream;
    recorderRef.current = rec;
    chunksRef.current = [];
    rec.ondataavailable = (ev) => { if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data); };
    rec.onstop = async () => {
      const chunks = chunksRef.current;
      // Use the recorder's negotiated mime — it varies by browser (webm on
      // Chrome, mp4/aac on mobile Safari); the endpoint accepts both.
      const mime = rec.mimeType || chunks[0]?.type || 'audio/webm';
      const blob = new Blob(chunks, { type: mime });
      releaseMic();
      if (!blob.size) { setState(MIC.IDLE); return; }
      setState(MIC.TRANSCRIBING);
      try {
        const b64 = await blobToBase64(blob);
        // D778 part 6: the run names its option itself, keeping the mounted rail's page.
        const res = await api.advisor.transcribe(b64, mime, railPressHeaders('transcribe:voice-answer'));
        const text = String(res?.text || '').trim();
        if (text) onTextRef.current?.(text);
      } catch (e) {
        reportError('advisor.transcribe', e);
      } finally {
        setState(MIC.IDLE);
      }
    };
    try {
      rec.start();
    } catch (e) {
      startingRef.current = false;
      reportError('advisor.mic.start', e);
      releaseMic();
      setState(MIC.UNSUPPORTED);
      return;
    }
    startingRef.current = false;
    setState(MIC.RECORDING);
  }, [releaseMic]);

  const stop = useCallback(() => {
    const rec = recorderRef.current;
    if (rec && rec.state !== 'inactive') {
      try { rec.stop(); } catch (e) { reportError('advisor.mic.stop', e); releaseMic(); setState(MIC.IDLE); }
    } else {
      setState(MIC.IDLE);
    }
  }, [releaseMic]);

  const toggle = useCallback(() => {
    if (state === MIC.IDLE) start();
    else if (state === MIC.RECORDING) stop();
    // transcribing / unsupported: ignore.
  }, [state, start, stop]);

  return { state, toggle };
}

function MicButton({ state, onToggle, busy, disabled }) {
  const recording = state === MIC.RECORDING;
  const transcribing = state === MIC.TRANSCRIBING;
  const unsupported = state === MIC.UNSUPPORTED;
  const isDisabled = disabled || busy || transcribing || unsupported;
  const title = unsupported
    ? 'Microphone unavailable — allow access and refresh to use voice input'
    : transcribing
      ? 'Transcribing…'
      : recording
        ? 'Stop recording'
        : 'Record a voice answer';
  return (
    <button
      type="button"
      onClick={onToggle}
      disabled={isDisabled}
      aria-pressed={recording}
      aria-label={title}
      title={title}
      className={`p-2 rounded-lg transition-colors disabled:opacity-50 ${
        recording
          ? 'bg-red-600 text-white animate-pulse hover:bg-red-700'
          : 'text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-100'
      }`}
    >
      {transcribing
        ? <Loader2 size={16} className="animate-spin" />
        : unsupported
          ? <MicOff size={16} />
          : <Mic size={16} />}
    </button>
  );
}

function Composer({ input, setInput, onSend, onSkip, busy, disabled, skipAllowed, inputKind, options, onPickOption }) {
  // D9278 (#9278): a line starting with "/" (`intentOf` answers `command`) opens the picker under this field, an
  // ARIA combobox; Enter selects and never sends, Escape closes it and keeps the text. Actions opens the same
  // list with its own search. Picking a form keeps whatever else is typed here; picking from "/" clears the
  // command it consumed.
  const cmdCtx = React.useContext(ComposerCtx);
  const cmd = cmdCtx?.commands || null;
  const isDesktop = useIsDesktop();
  const listId = useId();
  const picker = useRef(null);
  const actionsButton = useRef(null);
  const [dismissed, setDismissed] = useState(null);
  const [browse, setBrowse] = useState(false);
  const [activeId, setActiveId] = useState(null);
  const slash = !!cmd && !disabled && intentOf(input) === 'command' && !/\n/.test(input);
  const slashOpen = slash && !browse && dismissed !== input;
  const pickerOpen = !!cmd && (slashOpen || browse);
  const closePicker = useCallback(() => {
    if (browse) { setBrowse(false); actionsButton.current?.focus(); return; }
    setDismissed(input);
  }, [browse, input]);
  const pickRow = useCallback((row, dest) => {
    if (!browse) setInput('');
    setBrowse(false);
    setDismissed(null);
    cmd?.onPick(row, dest);
  }, [browse, setInput, cmd]);
  const askInstead = useCallback(() => {
    setInput((cur) => String(cur || '').replace(/^\s*\//, ''));
    setDismissed(null);
  }, [setInput]);
  const onKey = (e) => {
    if (slashOpen && picker.current?.key(e)) return;
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      // A command line never sends: Enter on one the picker was closed on opens it again.
      if (slash) { setDismissed(null); return; }
      onSend();
    }
  };
  // Append (never replace) the transcript to whatever is already typed.
  const appendTranscript = useCallback((text) => {
    setInput((prev) => (prev && prev.trim() ? `${prev.replace(/\s+$/, '')} ${text}` : text));
  }, [setInput]);
  const mic = useMicRecorder(appendTranscript);
  // D9289: the field is named (a placeholder is not a name) and grows with its text.
  const fieldId = useId();
  const field = useRef(null);
  useAutoGrow(field, input);
  useEffect(() => { if (cmd?.fieldRef) cmd.fieldRef.current = field.current; });
  // D771 (#2097): recording or transcribing a voice answer is the rail's option.
  useRailOption(mic.state === MIC.RECORDING || mic.state === MIC.TRANSCRIBING ? 'transcribe:voice-answer' : null, 'Record a voice answer');
  // D9287: what Send will do, one line; a paused question offers no chips and no Skip.
  const ctx = React.useContext(ComposerCtx);
  const label = ctx?.label || null;
  const paused = ctx?.pausedQuestion || null;
  // D9834 part 3: Send and the option chips need Eadwyn; Skip, the field and Copy conversation do not.
  const state = ctx?.avail ?? AVAIL.UP;
  const ready = serviceReady(state);
  const sendName = serviceActionName('Send', state);
  const draftKept = state === AVAIL.DOWN && Boolean(input && input.trim());
  // Render the option chips for select/multiselect kinds.
  const showOptions = !paused && Array.isArray(options) && options.length > 0 && (inputKind === 'select' || inputKind === 'choice');
  const pickerEl = pickerOpen ? (
    <React.Suspense fallback={null}>
      <LazyCommandPicker
        ref={picker}
        text={input}
        browse={browse}
        viewer={cmd.viewer}
        space={cmd.space}
        phone={!isDesktop}
        listId={listId}
        onPick={pickRow}
        onClose={closePicker}
        onActive={setActiveId}
        onAskInstead={browse ? null : askInstead}
      />
    </React.Suspense>
  ) : null;
  return (
    <div className="relative border-t border-gray-100 dark:border-gray-800 px-3 py-2 bg-white dark:bg-gray-900">
      {pickerEl}
      <AvailabilityBanner state={state} hasDraft={Boolean(input && input.trim())} onRetry={ctx?.onRetryAvailability || null} />
      {paused && (
        <div className="mb-1.5 flex items-center gap-2 text-[11px] text-gray-600 dark:text-gray-400" data-testid="eadwyn-question-paused">
          <span className="min-w-0 flex-1 truncate" title={paused.prompt}>
            <span className="font-semibold text-violet-700 dark:text-violet-300">Paused:</span> {paused.prompt}
          </span>
          <button
            type="button"
            onClick={ctx.onResume}
            className="flex-shrink-0 font-medium text-violet-700 dark:text-violet-300 hover:text-violet-900 dark:hover:text-violet-100"
            data-testid="eadwyn-question-resume"
          >
            Resume
          </button>
        </div>
      )}
      {label && !disabled && (
        <div className="mb-1.5 truncate text-[11px] text-gray-600 dark:text-gray-400" data-testid="eadwyn-send-label" data-mode={label.mode} title={`${label.label}: ${label.text}`}>
          <span className="font-semibold text-violet-700 dark:text-violet-300">{label.label}:</span> {label.text}
        </div>
      )}
      {showOptions && (
        <div className="flex flex-wrap gap-1.5 mb-2">
          {options.map((opt) => (
            <button
              key={opt}
              onClick={() => onPickOption(opt)}
              disabled={busy || disabled || !ready}
              className="text-xs px-2.5 py-1 rounded-full border border-violet-200 dark:border-violet-800 text-violet-700 dark:text-violet-300 hover:bg-violet-50 dark:hover:bg-violet-950/40 disabled:opacity-50"
            >
              {opt}
            </button>
          ))}
        </div>
      )}
      <div className="flex items-end gap-2">
        <label htmlFor={fieldId} className="sr-only">Message Eadwyn</label>
        <textarea
          ref={field}
          id={fieldId}
          data-testid="eadwyn-composer-input"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={onKey}
          role={slashOpen ? 'combobox' : undefined}
          aria-expanded={slash ? slashOpen : undefined}
          aria-controls={slashOpen ? listId : undefined}
          aria-activedescendant={slashOpen && activeId ? activeId : undefined}
          aria-autocomplete={slash ? 'list' : undefined}
          rows={inputKind === 'long' ? 3 : 1}
          placeholder={disabled ? 'All caught up — nothing more to ask.' : 'Type your answer, or "explain …"'}
          disabled={busy || disabled}
          data-density-target
          className="min-w-0 flex-1 resize-none overflow-y-auto rounded-lg border border-gray-200 dark:border-gray-700 bg-[var(--app-input-bg,#fff)] dark:bg-gray-800 text-sm leading-5 px-3 py-2 max-h-40 max-sm:min-h-[58px] text-gray-900 dark:text-gray-100 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-violet-500"
        />
        {cmd && !disabled ? (
          <button
            ref={actionsButton}
            type="button"
            onClick={() => { setBrowse((b) => !b); setDismissed(null); }}
            aria-haspopup="listbox"
            aria-expanded={browse}
            data-testid="eadwyn-actions"
            aria-label="Actions"
            className="flex min-h-9 items-center justify-center gap-1 rounded-lg border border-gray-200 px-2 text-xs font-semibold text-gray-700 hover:bg-gray-50 dark:border-gray-700 dark:text-gray-200 dark:hover:bg-gray-800 max-lg:min-h-11 max-sm:min-w-11 max-sm:px-0"
          >
            <Zap size={14} aria-hidden="true" />
            {/* The phone keeps the field wide: the word goes, the name stays (CMD2 on 390). */}
            <span className="max-sm:hidden">Actions</span>
          </button>
        ) : null}
        {cmd?.onRecord && !disabled ? <RecordButton onRecord={cmd.onRecord} /> : null}
        <MicButton state={mic.state} onToggle={mic.toggle} busy={busy} disabled={disabled} />
        {skipAllowed && !disabled && !paused && (
          <button
            onClick={onSkip}
            disabled={busy}
            className="p-2 text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-100 disabled:opacity-50"
            title="Skip this question"
          >
            <SkipForward size={16} />
          </button>
        )}
        <button
          type="button"
          onClick={ready ? onSend : undefined}
          disabled={busy || disabled || !input.trim() || slash}
          aria-disabled={ready ? undefined : 'true'}
          aria-label={sendName}
          className={`p-2 rounded-lg text-white disabled:opacity-50 ${ready ? 'bg-violet-600 hover:bg-violet-700 dark:hover:bg-violet-700' : 'bg-gray-400 dark:bg-gray-600 cursor-not-allowed'}`}
          title={sendName}
          data-testid="eadwyn-send"
        >
          {busy ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : <Send size={16} aria-hidden="true" />}
        </button>
      </div>
      {(draftKept || ctx?.onCopy) && (
        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">
          {/* ERL-28, ERL-33: the typed answer stays in the box while Eadwyn is down. */}
          {draftKept && (
            <span role="status" className="text-amber-800 dark:text-amber-300" data-testid="eadwyn-draft-kept">
              <span aria-hidden="true">! </span>{AVAIL_COPY.notSent}
            </span>
          )}
          {ctx?.onCopy && (
            <button type="button" onClick={ctx.onCopy} className="ml-auto text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-100" data-testid="eadwyn-copy">
              Copy conversation
            </button>
          )}
          <span role="status" className="text-gray-600 dark:text-gray-400" data-testid="eadwyn-copy-note">{ctx?.copyNote || ''}</span>
        </div>
      )}
    </div>
  );
}

/**
 * D9834 part 3 (ERL-28 to ERL-30): the line that says whether Eadwyn answers, as a polite live region announced
 * once per change, with a word and a glyph for each state (colour never carries it alone). Nothing is drawn while
 * Eadwyn answers.
 */
function AvailabilityBanner({ state, hasDraft, onRetry }) {
  const b = bannerFor(state, { hasDraft });
  const tone = {
    down: 'border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200',
    checking: 'border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800/60 text-gray-800 dark:text-gray-200',
    back: 'border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-900 dark:text-emerald-200',
  };
  return (
    <div role="status" aria-live="polite" data-testid="eadwyn-availability" data-state={state}>
      {b && (
        <div className={`mb-2 flex items-start gap-2 rounded-lg border px-3 py-2 text-xs ${tone[b.tone]}`}>
          <span aria-hidden="true" className="font-bold">{b.glyph}</span>
          <div className="min-w-0 flex-1">
            <b>{b.title}</b>{b.body ? ` ${b.body}` : ''}
          </div>
          {b.retry && onRetry && (
            <button type="button" onClick={onRetry} className="flex-shrink-0 font-semibold underline" data-testid="eadwyn-availability-retry">
              Retry
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function TutorPanel({ tutor, onClose }) {
  useEscapeClose(onClose);
  return (
    <div className="border border-violet-200 dark:border-violet-900/50 bg-violet-50/40 dark:bg-violet-950/20 rounded-lg p-3 text-sm">
      <div className="flex items-start gap-2 mb-1">
        <BookOpen size={14} className="text-violet-700 dark:text-violet-300 mt-0.5 flex-shrink-0" />
        <div className="flex-1 min-w-0">
          <div className="text-[11px] uppercase tracking-wider text-violet-700 dark:text-violet-300 font-semibold flex items-center gap-1.5">
            <span>Tutor</span>
            {tutor.fallback_used && !tutor.streaming && (
              <span
                title={`Primary model unavailable — answered by ${tutor.model || 'fallback'}`}
                className="px-1 py-px rounded bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300 text-[9px] font-medium normal-case tracking-normal"
              >
                fallback
              </span>
            )}
            {tutor.cached && !tutor.streaming && (
              <span
                title="Served from cache"
                className="px-1 py-px rounded bg-gray-200 text-gray-700 dark:bg-gray-800 dark:text-gray-300 text-[9px] font-medium normal-case tracking-normal"
              >
                cached
              </span>
            )}
          </div>
          <div className="text-xs text-gray-600 dark:text-gray-400 truncate">{tutor.topic}</div>
        </div>
        <button onClick={onClose} className="p-1 text-gray-500 hover:text-gray-900 dark:hover:text-gray-100" title="Close">
          <X size={14} />
        </button>
      </div>
      <div className="text-sm text-gray-800 dark:text-gray-200 whitespace-pre-wrap min-h-[40px]">
        {tutor.text ? <EadwynMarkdown text={tutor.text} /> : (tutor.streaming ? <span className="text-gray-400 italic">Thinking…</span> : <span className="text-gray-400 italic">No reply.</span>)}
        {tutor.streaming && tutor.text && <span className="inline-block w-1.5 h-3 bg-violet-500 ml-0.5 animate-pulse align-middle" />}
      </div>
      {(tutor.doc_anchor || tutor.page_target) && (
        <div className="mt-2 flex items-center gap-3 text-[11px]">
          {tutor.doc_anchor && (
            <Link to={`/help#${tutor.doc_anchor}`} className="text-violet-700 dark:text-violet-300 hover:underline flex items-center gap-1">
              Read more in docs <ArrowRight size={10} />
            </Link>
          )}
          {tutor.page_target && (
            <Link to={tutor.page_target} className="text-gray-600 dark:text-gray-400 hover:text-violet-700 dark:hover:text-violet-300 flex items-center gap-1">
              Open page <ArrowRight size={10} />
            </Link>
          )}
        </div>
      )}
    </div>
  );
}

function WeekBanner({ week }) {
  const w = Math.max(1, Math.min(4, Number(week) || 1));
  const labels = { 1: 'Customer Discovery', 2: 'Build', 3: 'Network', 4: 'Incorporate' };
  // Task #2 (AR) — explicit unlock copy so founders see what they
  // need to do to advance. Mirrors the MILESTONES catalog in
  // routes/spinout_lab.ts so the language stays in sync.
  const unlockCopy = {
    1: 'Brand basics & landing page unlock once you create your startup and log 3 customer interviews.',
    2: 'Network features unlock once you fill in your brand basics.',
    3: 'Incorporation tools unlock once you complete your network milestones.',
    4: 'Finish incorporation to graduate from the Spin-Out Lab.',
  };
  return (
    <div className="px-4 py-2 border-b border-violet-100 dark:border-violet-900/40 bg-gradient-to-r from-violet-100/60 to-indigo-100/60 dark:from-violet-900/20 dark:to-indigo-900/20">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-xs min-w-0">
          <span className="font-semibold text-violet-800 dark:text-violet-200 flex-shrink-0">Spin-Out Lab · Week {w}</span>
          <span className="text-violet-700/80 dark:text-violet-300/80 truncate">{labels[w] || ''}</span>
        </div>
        <div className="flex items-center gap-1 flex-shrink-0">
          {[1, 2, 3, 4].map((n) => (
            <span
              key={n}
              className={`w-6 h-1 rounded-full ${n <= w ? 'bg-violet-600' : 'bg-violet-200 dark:bg-violet-900/50'}`}
              title={`Week ${n}`}
            />
          ))}
        </div>
      </div>
      <div className="mt-1 text-[11px] text-violet-700/80 dark:text-violet-300/80">
        {unlockCopy[w]}
      </div>
    </div>
  );
}

