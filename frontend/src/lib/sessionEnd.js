/**
 * D8793 (#8793, SXP-13) — the sanitized capture of how a session ended and how the return went.
 *
 * The issue asks for the build, the route pattern, the tab count, the time to the interruption and the outcome, and
 * nothing private. So:
 *   - the route is a pattern: the first two segments only when each is a plain lowercase route word, and every other
 *     segment `:id` (a record id, a company slug or a token never leaves the browser);
 *   - the tabs are counted, not named: each open tab keeps a heartbeat in `gvpn:tabs` (an id made here, a time);
 *   - the times are durations in whole seconds: how long this tab had been open, and how long since the last activity.
 * No query, no hash, no user, no account, no email.
 */
import { builtRelease } from './release.js';
import { reportSessionEnd } from './log.js';

export const SESSION_OUTCOMES = Object.freeze(['ended', 'idle', 'signed_out', 'returned', 'not_available', 'unreadable']);

const ROUTE_WORD = /^[a-z]+(?:-[a-z]+)*$/;
const KEPT_WORDS = 2;
const MAX_SEGMENTS = 6;

/** `/research/companies/acme-labs?x=1` → `/research/companies/:id`. */
export function routePatternOf(pathname) {
  const path = String(pathname || '/').split(/[?#]/)[0];
  const parts = path.split('/').filter(Boolean);
  if (!parts.length) return '/';
  const out = parts.slice(0, MAX_SEGMENTS).map((seg, i) => (i < KEPT_WORDS && seg.length <= 32 && ROUTE_WORD.test(seg) ? seg : ':id'));
  return `/${out.join('/')}${parts.length > MAX_SEGMENTS ? '/…' : ''}`;
}

const TABS_KEY = 'gvpn:tabs';
const TAB_FRESH_MS = 75 * 1000;
const HEARTBEAT_MS = 30 * 1000;
const LOADED_AT = Date.now();
let tabId = null;

function readTabs() {
  try {
    const v = JSON.parse(localStorage.getItem(TABS_KEY) || '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch { return {}; }
}

function writeTabs(tabs) {
  try { localStorage.setItem(TABS_KEY, JSON.stringify(tabs)); } catch { /* storage blocked: the count reads null */ }
}

/** Open Axal VC tabs with a heartbeat in the last 75 seconds, or null when storage cannot be read. */
export function countOpenTabs(now = Date.now(), tabs = readTabs()) {
  if (!tabs || typeof tabs !== 'object') return null;
  const n = Object.values(tabs).filter((ts) => Number.isFinite(ts) && now - ts <= TAB_FRESH_MS && ts <= now + 5000).length;
  return n || null;
}

function beat(now = Date.now()) {
  const tabs = readTabs();
  for (const [id, ts] of Object.entries(tabs)) if (!Number.isFinite(ts) || now - ts > TAB_FRESH_MS) delete tabs[id];
  tabs[tabId] = now;
  writeTabs(tabs);
}

/** Start this tab's heartbeat; returns the stop. Called by the signed-in shell. */
export function startTabPresence() {
  if (typeof window === 'undefined') return () => {};
  if (!tabId) tabId = Math.random().toString(36).slice(2, 10);
  beat();
  const timer = setInterval(() => beat(), HEARTBEAT_MS);
  const leave = () => {
    const tabs = readTabs();
    delete tabs[tabId];
    writeTabs(tabs);
  };
  window.addEventListener('pagehide', leave);
  return () => { clearInterval(timer); window.removeEventListener('pagehide', leave); };
}

/** The capture's fields. Every value is a word from a fixed list, a pattern or a whole number. */
export function sessionEndFields(outcome, { pathname = '/', now = Date.now(), idleMs = null, tabs, loadedAt = LOADED_AT, build } = {}) {
  const seconds = (ms) => (Number.isFinite(ms) && ms >= 0 ? Math.round(ms / 1000) : null);
  let release = build;
  if (release === undefined) { try { release = builtRelease(); } catch { release = ''; } }
  return {
    outcome: SESSION_OUTCOMES.includes(outcome) ? outcome : 'unknown',
    build: release || 'unreleased',
    route: routePatternOf(pathname),
    tabs: tabs === undefined ? countOpenTabs(now) : tabs,
    open_s: seconds(now - loadedAt),
    idle_s: seconds(idleMs),
  };
}

/** Send the capture. Best effort: telemetry never stands between the reader and the page. */
export function reportSessionOutcome(outcome, opts = {}) {
  try {
    const pathname = opts.pathname ?? (typeof window !== 'undefined' ? window.location.pathname : '/');
    reportSessionEnd(sessionEndFields(outcome, { ...opts, pathname }));
  } catch { /* never throw from telemetry */ }
}
