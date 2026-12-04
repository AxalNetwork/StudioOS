import { useEffect, useRef, useState, useCallback } from 'react';
import {
  INACTIVITY_TIMEOUT_MS, INACTIVITY_WARNING_MS, LAST_ACTIVITY_KEY,
  inactivityPhase, latestActivity, readSharedActivity, writeSharedActivity,
} from '../lib/inactivity.js';
import { reportSessionOutcome, startTabPresence } from '../lib/sessionEnd.js';

const ACTIVITY_EVENTS = ['mousemove', 'keydown', 'click', 'scroll', 'touchstart'];
const ACTIVITY_THROTTLE_MS = 1000;
const TICK_MS = 1000;

/**
 * The 20-minute inactivity sign-out with its 60-second warning (D8793, #8793, SXP-08).
 *
 * - Activity in any Axal VC tab counts (Q1 A): this tab writes its activity to a shared key and listens for the
 *   others' through `storage`.
 * - The sign-out lands at 20 minutes (Q2 A). Every timer re-reads the clock (`inactivityPhase`), and the warning's
 *   open state lives in a ref, so opening the warning no longer re-runs the effect and restarts the cycle — that
 *   re-run is what made the sign-out land at 39 minutes with a countdown that never moved.
 * - While the warning is open, only "Stay signed in" (or Esc), or activity in another tab, keeps the session: a
 *   stray movement in this tab does not dismiss a warning the reader may not have read.
 */
export default function useInactivityTimeout({
  timeoutMs = INACTIVITY_TIMEOUT_MS,
  warningMs = INACTIVITY_WARNING_MS,
  onTimeout,
  enabled = true,
} = {}) {
  const [warningOpen, setWarningOpen] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(Math.ceil(warningMs / 1000));

  const lastActivityRef = useRef(Date.now());
  const warningOpenRef = useRef(false);
  const timerRef = useRef(null);
  const onTimeoutRef = useRef(onTimeout);

  useEffect(() => { onTimeoutRef.current = onTimeout; }, [onTimeout]);

  const clearTimers = useCallback(() => {
    if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
  }, []);

  const showWarning = useCallback((open) => {
    if (warningOpenRef.current === open) return;
    warningOpenRef.current = open;
    setWarningOpen(open);
  }, []);

  // Read the clock and act on it: sign out, count down, or wait until the warning is due.
  const check = useCallback(() => {
    clearTimers();
    const now = Date.now();
    const last = latestActivity(lastActivityRef.current, readSharedActivity(now), now);
    lastActivityRef.current = last;
    const at = inactivityPhase({ last, now, timeoutMs, warningMs });
    if (at.phase === 'expired') {
      showWarning(false);
      // D8793 (#8793): the timer's own sign-out says so, so the sign-in page can tell it from a chosen one, and the
      // capture (SXP-13) records how long nothing happened.
      reportSessionOutcome('idle', { idleMs: now - last });
      try { onTimeoutRef.current?.({ reason: 'inactivity', idleMs: now - last }); } catch (e) { /* ignore */ }
      return;
    }
    if (at.phase === 'warning') {
      setSecondsLeft(at.secondsLeft);
      showWarning(true);
      timerRef.current = setTimeout(check, Math.min(TICK_MS, at.msLeft));
      return;
    }
    // Active again — another tab was used while this one warned.
    showWarning(false);
    timerRef.current = setTimeout(check, at.msToWarning);
  }, [timeoutMs, warningMs, clearTimers, showWarning]);

  const touch = useCallback((now) => {
    lastActivityRef.current = now;
    writeSharedActivity(now);
  }, []);

  const resetTimer = useCallback(() => {
    touch(Date.now());
    if (!warningOpenRef.current) check();
  }, [touch, check]);

  const stayLoggedIn = useCallback(() => {
    touch(Date.now());
    check();
  }, [touch, check]);

  const logoutNow = useCallback(() => {
    clearTimers();
    showWarning(false);
    try { onTimeoutRef.current?.(); } catch (e) { /* ignore */ }
  }, [clearTimers, showWarning]);

  useEffect(() => {
    if (!enabled) { clearTimers(); showWarning(false); return undefined; }

    let lastActivityHandled = 0;
    const onActivity = () => {
      if (warningOpenRef.current) return;
      const now = Date.now();
      if (now - lastActivityHandled < ACTIVITY_THROTTLE_MS) return;
      lastActivityHandled = now;
      touch(now);
      check();
    };
    // Another tab's activity: re-read the clock (it may close this tab's warning).
    const onStorage = (e) => { if (e.key === LAST_ACTIVITY_KEY) check(); };

    ACTIVITY_EVENTS.forEach((ev) => window.addEventListener(ev, onActivity, { passive: true }));
    window.addEventListener('storage', onStorage);
    // D8793 (SXP-13): a signed-in tab keeps a heartbeat, so the capture can count the open tabs.
    const stopPresence = startTabPresence();
    // Opening or signing in to a tab counts as activity.
    touch(Date.now());
    check();

    return () => {
      ACTIVITY_EVENTS.forEach((ev) => window.removeEventListener(ev, onActivity));
      window.removeEventListener('storage', onStorage);
      stopPresence();
      clearTimers();
    };
  }, [enabled, touch, check, clearTimers, showWarning]);

  return { warningOpen, secondsLeft, stayLoggedIn, logoutNow, resetTimer };
}
