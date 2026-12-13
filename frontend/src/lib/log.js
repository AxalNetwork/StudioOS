// T18 / Task #10 — Lightweight client error reporter with PRODUCTION capture.
//
// Previously this was a prod no-op, which is why a production-only failure
// (e.g. the passkey → /studio blank) left no trace anywhere. Now reportError /
// reportWarn ALWAYS log to the console (dev + prod) and, in the browser:
//   1. push a sanitized entry to a capped localStorage ring buffer
//      (`axal:client-errors`) so support can retrieve recent errors straight
//      from an affected user's browser — no backend round-trip required; and
//   2. (errors only, prod only) fire a sanitized, fire-and-forget beacon to
//      POST /api/client-error so the failure lands in the Worker logs.
//
// No third-party dependency (no Sentry). The logger must NEVER throw and must
// NEVER include secrets/PII (tokens, cookies, the user object, query strings).
//
// Pattern: reportError('PageName:operation', err)

const isDev = typeof import.meta !== 'undefined' && !!import.meta.env && !!import.meta.env.DEV;

const RING_KEY = 'axal:client-errors';
const RING_MAX = 50;     // keep the last N entries only
const MSG_MAX = 500;     // clip noisy messages
const STACK_MAX = 2000;  // clip stacks to a usable excerpt

function clip(value, max) {
  if (value == null) return undefined;
  const str = String(value);
  return str.length > max ? str.slice(0, max) : str;
}

// Redact secrets / PII before anything is stored or beaconed. Error messages
// and stacks are free-form and can carry whatever a caller (or a thrown server
// error) put in them — tokens, emails, OAuth / magic-link query params, etc.
// This runs on the CLIENT so both the local ring buffer and the network beacon
// are already clean; the Worker never sees the raw values. Best-effort and
// deliberately over-eager (telemetry legibility < privacy). Never throws.
// Exported so the things that depend on its exact behaviour can use the real
// function rather than a second copy that drifts: `check-frontend-logging.mjs`
// asserts no scope literal is mangled by it, and the beacon test asserts it
// strips what it claims to.
export function redact(value) {
  if (value == null) return value;
  let s = String(value);
  try {
    // Strip query/fragment from any real URL so magic-link / oauth params don't ride along.
    s = s.replace(/(https?:\/\/[^\s'"]*?)[?#][^\s'"]*/gi, '$1[redacted]');
    // Emails.
    s = s.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]');
    // JWTs (three base64url segments).
    s = s.replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[jwt]');
    // `Bearer <x>` and sensitive `key=value` / `key: value` pairs (incl. oauth/query params).
    s = s.replace(
      /\b(bearer\s+|(?:access_?token|id_?token|refresh_?token|token|auth|authorization|api[_-]?key|key|secret|password|pwd|code|state|nonce|sig|signature|otp)\s*[=:]\s*)([^\s&'";]+)/gi,
      '$1[redacted]',
    );
    // Backstop: long opaque token-like runs (mixed letters+digits, 24+ chars).
    s = s.replace(/\b[A-Za-z0-9_-]{24,}\b/g, (m) => (/[0-9]/.test(m) && /[A-Za-z]/.test(m) ? '[redacted]' : m));
  } catch { /* a bad regex pass must never break logging */ }
  return s;
}

// The authenticated shell may be absent during boot, sign-out or an error boundary.
const MEMBER_ROLES = ['founder', 'investor', 'advisor', 'partner'];
const BROWSER_SHELLS = new Set([...MEMBER_ROLES, 'admin', 'super_admin', 'branch_admin', 'exploring']);
function browserSectionContext() {
  try {
    if (typeof document === 'undefined') return undefined;
    const data = document.querySelector('[data-error-shell]')?.dataset;
    if (!data || !BROWSER_SHELLS.has(data.errorShell)) return undefined;
    const roles = String(data.errorLicences || '').split(' ');
    return { shell: data.errorShell, licences: MEMBER_ROLES.filter(role => roles.includes(role)), sidebar: data.errorSidebar === '1' };
  } catch { return undefined; }
}

// Build a sanitized, serializable entry. Only ever reads known-safe fields —
// deliberately NOT the user object, tokens, cookies, or the full URL (query
// strings can carry magic-link / oauth params). `pathname` only.
//
// `scope` IS REDACTED TOO, AND IT IS THE ONE FIELD THAT LOOKS LIKE IT NEED NOT
// BE. A scope is a developer-authored literal, so in the correct call there is
// nothing in it to redact — which is exactly why it went unredacted for so
// long. But the arguments are easy to swap, and when they are, the error's own
// text lands here: `String(new TypeError('… a@b.com …'))` becomes the scope.
// The Worker's sink states outright that "the client already redacts
// secrets/PII from the free-form fields" (cloudflare-worker/src/index.ts:478)
// and then writes `scope` verbatim into a deployment log line, so an
// unredacted scope is a leak into `wrangler tail`. `check-frontend-logging.mjs`
// stops the swap at build time; this stops the consequence if one ever slips.
//
// The cost is real and is guarded rather than hoped away: `redact` rewrites
// `key:value` for a list of sensitive key names, so a scope of `auth:refresh`
// would become `auth:[redacted]` and support would lose the one string they
// search by. All 203 literal scopes in the tree today pass through unchanged,
// and the guard asserts that for every new one.
function toEntry(scope, err, level) {
  const isErrObj = err && typeof err === 'object';
  return {
    scope: clip(redact(scope), 200) || 'unknown',
    level,
    name: isErrObj ? clip(err.name, 100) : undefined,
    message: clip(redact(isErrObj ? (err.message ?? String(err)) : err), MSG_MAX),
    stack: isErrObj ? clip(redact(err.stack), STACK_MAX) : undefined,
    path: redact((typeof window !== 'undefined' && window.location) ? window.location.pathname : undefined),
    sectionContext: browserSectionContext(),
    ts: Date.now(),
  };
}

// Capped ring buffer in localStorage so support can read recent client errors
// from an affected user's browser (Console: `window.__axalErrors()`).
function pushRing(entry) {
  try {
    if (typeof localStorage === 'undefined') return;
    let arr = [];
    try { arr = JSON.parse(localStorage.getItem(RING_KEY) || '[]'); } catch { arr = []; }
    if (!Array.isArray(arr)) arr = [];
    arr.push(entry);
    if (arr.length > RING_MAX) arr = arr.slice(arr.length - RING_MAX);
    localStorage.setItem(RING_KEY, JSON.stringify(arr));
  } catch { /* storage full / blocked / quota — never throw from the logger */ }
}

// Per-page-session self-throttle so an error loop can't beacon-DoS the user's
// own rate budget or the Worker logs: cap total beacons and dedupe identical
// (scope+message) reports within a short window.
let _beaconCount = 0;
const _BEACON_MAX = 25;
const _DEDUPE_MS = 5000;
const _recentBeacons = new Map();

// Fire-and-forget sanitized beacon. `credentials:'omit'` means no auth cookie
// is sent — that keeps the request outside CSRF enforcement AND guarantees no
// session token leaks into the telemetry path. `keepalive:true` lets it survive
// a page unload / redirect, which is exactly the "flash then blank" window we
// need to capture.
function beacon(entry) {
  try {
    if (typeof fetch !== 'function') return;
    if (_beaconCount >= _BEACON_MAX) return;
    const key = JSON.stringify([entry.scope, entry.message, entry.path, entry.sectionContext]);
    const now = Date.now();
    if (now - (_recentBeacons.get(key) || 0) < _DEDUPE_MS) return;
    _recentBeacons.set(key, now);
    _beaconCount += 1;
    fetch('/api/client-error', {
      method: 'POST',
      credentials: 'omit',
      keepalive: true,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(entry),
    }).catch(() => { /* telemetry is best-effort */ });
  } catch { /* never throw from the logger */ }
}

export function reportError(scope, err) {
  const entry = toEntry(scope, err, 'error');
  try { console.error('[%s]', entry.scope, err); } catch { /* console missing */ }
  pushRing(entry);
  if (!isDev) beacon(entry);
}

/**
 * D8793 (#8793, SXP-13): how a session ended or came back, as fields, never as a sentence with a page in it. `session`
 * is built by `sessionEndFields` (lib/sessionEnd.js): outcome, build, route pattern, open tabs and times. Beaconed
 * like an error (the Worker logs it as `[client-error]` with `session_end`), and kept in the local ring.
 */
export function reportSessionEnd(session) {
  const entry = {
    scope: 'session-end',
    level: 'warn',
    name: 'SessionEnd',
    message: clip(`${session?.outcome || 'unknown'} on ${session?.route || '/'}`, MSG_MAX),
    path: session?.route || undefined,
    session,
    ts: Date.now(),
  };
  pushRing(entry);
  if (!isDev) beacon(entry);
}

export function reportWarn(scope, msg) {
  const entry = toEntry(scope, msg, 'warn');
  try { console.warn('[%s]', entry.scope, msg); } catch { /* console missing */ }
  pushRing(entry);
  // Warnings are kept in the local ring buffer but NOT beaconed, to keep the
  // Worker log volume focused on real errors.
}

// Support/debug helpers — retrieve or clear the local ring buffer. Exposed on
// `window` (browser only) so support can ask a user to run
// `window.__axalErrors()` in the console and paste the output.
export function getClientErrors() {
  try { return JSON.parse(localStorage.getItem(RING_KEY) || '[]'); } catch { return []; }
}
export function clearClientErrors() {
  try { localStorage.removeItem(RING_KEY); } catch { /* noop */ }
}
if (typeof window !== 'undefined') {
  try {
    window.__axalErrors = getClientErrors;
    window.__axalClearErrors = clearClientErrors;
  } catch { /* readonly window — noop */ }
}
