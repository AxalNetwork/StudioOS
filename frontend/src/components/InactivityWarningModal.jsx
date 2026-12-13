import React from 'react';
import { ShieldAlert, LogOut, Clock } from 'lucide-react';

/**
 * D8793 (#8793, SXP-08, SXP-10 F, SXP-12 B): the warning before the 20-minute inactivity sign-out.
 * The countdown moves every second ("Signing out in 0:42"); the polite region beside it speaks only at 60, 30 and 10
 * seconds. "Stay signed in" has focus, and Esc means Stay. Both buttons are 44 px tall on a phone.
 */
export const INACTIVITY_WORDS = Object.freeze({
  title: "You're about to be signed out",
  line: "For your security, we'll sign you out after 20 minutes without activity in any Axal VC tab.",
  stay: 'Stay signed in',
  leave: 'Log out now',
});

export default function InactivityWarningModal({ open, secondsLeft, onStay, onLogout }) {
  if (!open) return null;

  const onKeyDown = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); onStay?.(); }
  };

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/40 backdrop-blur-sm"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="inactivity-title"
      aria-describedby="inactivity-line"
      onKeyDown={onKeyDown}
      data-testid="inactivity-warning"
    >
      <div className="bg-white border border-gray-200 rounded-xl shadow-2xl max-w-md w-[90%] p-6 dark:bg-gray-900 dark:border-gray-800">
        <div className="flex items-start gap-3 mb-4">
          <div className="bg-amber-100 text-amber-600 rounded-lg p-2 flex-shrink-0 dark:bg-amber-950 dark:text-amber-300">
            <ShieldAlert size={20} aria-hidden="true" />
          </div>
          <div>
            <h2 id="inactivity-title" className="text-base font-semibold text-gray-900 dark:text-gray-100">
              {INACTIVITY_WORDS.title}
            </h2>
            <p id="inactivity-line" className="text-sm text-gray-600 mt-1 dark:text-gray-400">
              {INACTIVITY_WORDS.line}
            </p>
          </div>
        </div>

        <div className="bg-gray-50 border border-gray-200 rounded-lg p-4 mb-5 flex items-center gap-3 dark:bg-gray-800 dark:border-gray-700">
          <Clock size={18} className="text-gray-500 dark:text-gray-400" aria-hidden="true" />
          <div className="text-sm text-gray-700 dark:text-gray-300" aria-hidden="true" data-testid="inactivity-countdown">
            Signing out in{' '}
            <span className="font-mono font-semibold tabular-nums text-gray-900 dark:text-gray-100">{countdownWord(secondsLeft)}</span>
          </div>
          <p className="sr-only" aria-live="polite" data-testid="inactivity-announcement">{countdownAnnouncement(secondsLeft)}</p>
        </div>

        <div className="flex flex-wrap gap-2 justify-end">
          <button
            type="button"
            onClick={onLogout}
            className="min-h-[44px] sm:min-h-0 text-sm text-gray-600 hover:text-red-600 px-3 py-2 rounded-lg flex items-center gap-1.5 transition-colors dark:text-gray-300 dark:hover:text-red-400"
          >
            <LogOut size={14} aria-hidden="true" /> {INACTIVITY_WORDS.leave}
          </button>
          <button
            type="button"
            onClick={onStay}
            autoFocus
            className="min-h-[44px] sm:min-h-0 bg-violet-600 hover:bg-violet-700 text-white text-sm font-medium px-4 py-2 rounded-lg transition-colors"
          >
            {INACTIVITY_WORDS.stay}
          </button>
        </div>
      </div>
    </div>
  );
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
