/**
 * D8793 (#8793, SXP-08) — the inactivity sign-out's clock, shared by every Axal VC tab of the browser.
 *
 * The owner's answers (2026-12-04, `D8793-p3.md`):
 *   - Q1 A: activity in any Axal VC tab counts. Each tab writes its latest activity to `gvpn:last-activity`, and every
 *     tab reads the newest of its own and that one, so a tab left open behind the one in use no longer signs the
 *     browser out.
 *   - Q2 A: the sign-out lands at 20 minutes, after a live 60-second countdown. The phase is worked out from the
 *     last activity and the clock each time a timer fires, never from how many timers have run, so a re-render cannot
 *     restart it (the 39-minute bug in `D8793-p2.md` §1 finding 4) and a tab that slept past the deadline signs out
 *     as soon as it wakes.
 */
export const LAST_ACTIVITY_KEY = 'gvpn:last-activity';
export const INACTIVITY_TIMEOUT_MS = 20 * 60 * 1000;
export const INACTIVITY_WARNING_MS = 60 * 1000;

/** Another tab's clock may run a little ahead; a value further ahead than this is not trusted. */
const FUTURE_SLACK_MS = 5000;

/** The newest activity any tab recorded, or null (none, unreadable, or implausibly in the future). */
export function readSharedActivity(now = Date.now()) {
  try {
    const v = Number(localStorage.getItem(LAST_ACTIVITY_KEY));
    return Number.isFinite(v) && v > 0 && v <= now + FUTURE_SLACK_MS ? v : null;
  } catch { return null; }
}

export function writeSharedActivity(ts) {
  try { localStorage.setItem(LAST_ACTIVITY_KEY, String(ts)); } catch { /* storage blocked: this tab keeps its own clock */ }
}

/** The newest of this tab's activity and the shared one, never later than now. */
export function latestActivity(local, shared, now = Date.now()) {
  const known = [local, shared].filter((v) => Number.isFinite(v));
  if (!known.length) return now;
  return Math.min(now, Math.max(...known));
}

/**
 * Where the clock stands: `active` (with the wait until the warning), `warning` (with the seconds left) or `expired`.
 * Pure, so the hook and the tests read the same rule.
 */
export function inactivityPhase({ last, now, timeoutMs = INACTIVITY_TIMEOUT_MS, warningMs = INACTIVITY_WARNING_MS }) {
  const msLeft = last + timeoutMs - now;
  if (msLeft <= 0) return { phase: 'expired', msLeft: 0, secondsLeft: 0 };
  const secondsLeft = Math.ceil(msLeft / 1000);
  if (msLeft <= warningMs) return { phase: 'warning', msLeft, secondsLeft };
  return { phase: 'active', msLeft, secondsLeft, msToWarning: msLeft - warningMs };
}

/** "0:42", "1:00": the countdown as the warning shows it. */
export function countdownWord(seconds) {
  const s = Math.max(0, Math.ceil(Number(seconds) || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * What the warning's polite live region says. It changes only at 60, 30 and 10 seconds, so a screen reader hears
 * three announcements, not one a second (SXP-08, SXP-12 B).
 */
export function countdownAnnouncement(seconds) {
  const s = Math.max(0, Math.ceil(Number(seconds) || 0));
  if (s > 30) return 'You will be signed out in 1 minute.';
  if (s > 10) return 'You will be signed out in 30 seconds.';
  return 'You will be signed out in 10 seconds.';
}
