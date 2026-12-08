/**
 * D8676 (#8676) — the role step of /register. A plain /register asks "What brings you to Axal VC?"; a role remembered
 * on this device is pre-selected and confirmed, never assumed; a `?lane=` link opens its own form. Every form says
 * "Signing up as …" with Change role. The role is part of the address, so each step is a history entry and browser
 * Back returns to the question with the role selected (RGR-00 to RGR-05, RGR-10).
 *
 *   useRegisterRole   the step, the lane, the pre-selection, the announcement and the focus target, from the address
 *   RoleQuestion      the five answers (Investor and LP apart), the remembered tag and Continue
 *   RoleChip          "Signing up as …" and Change role, above every form's heading
 */
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ArrowLeftRight, Clock } from 'lucide-react';
import { ROLE_CHOICES, ROLE_ORDER, ROLE_QUESTION, registerSearchFor, roleEntry } from '../../lib/registerCopy';

const INTENT_KEY = 'gvpn:intent';

function readIntent(storage) {
  try {
    const raw = storage?.getItem(INTENT_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}

/**
 * The role step from the address. `storage` and `now` are injectable for tests. `hasValues` says whether the visitor
 * has typed a name or email, so the switch announcement can say they are kept.
 */
export function useRegisterRole({ storage = typeof window !== 'undefined' ? window.localStorage : null, now = () => Date.now(), hasValues = false } = {}) {
  const location = useLocation();
  const navigate = useNavigate();
  const [saved] = useState(() => readIntent(storage));
  const entry = roleEntry(location.search, saved, now());
  const lane = entry.step === 'form' ? entry.lane : null;
  // The last form shown on this page: Back and Change role return to the question with it selected.
  const lastLane = useRef(null);
  // Whether the question was shown on this page: a form reached from it takes focus on its heading.
  const asked = useRef(false);
  const [announcement, setAnnouncement] = useState('');
  const [focusTarget, setFocusTarget] = useState(null); // 'heading' | 'choice' | null

  useEffect(() => {
    if (lane) {
      // The address's lane is stored with its time (#6984); it replaces any remembered role.
      try { storage?.setItem(INTENT_KEY, JSON.stringify({ lane, ts: now() })); } catch {}
      const previous = lastLane.current;
      if (previous && previous !== lane) setAnnouncement(ROLE_QUESTION.changed(lane, hasValues));
      else setAnnouncement('');
      if (previous || asked.current) setFocusTarget('heading');
      lastLane.current = lane;
    } else {
      asked.current = true;
      setAnnouncement('');
      if (lastLane.current) setFocusTarget('choice');
    }
  }, [lane, location.key]); // eslint-disable-line react-hooks/exhaustive-deps

  const preselect = lane ? null : (lastLane.current || entry.remembered?.lane || null);
  const remembered = !lane && !lastLane.current && entry.remembered ? entry.remembered : null;
  return {
    step: lane ? 'form' : 'question',
    lane,
    preselect,
    remembered,
    announcement,
    focusTarget,
    clearFocus: () => setFocusTarget(null),
    choose: (next) => navigate({ pathname: location.pathname, search: registerSearchFor(location.search, next) }),
    changeRole: () => navigate({ pathname: location.pathname, search: registerSearchFor(location.search, null) }),
  };
}

/** Moves focus once to the element `pick` returns, after commit, when `when` is set; then clears the request. */
export function useFocusRequest(pick, when, clear) {
  useLayoutEffect(() => {
    if (!when) return;
    const el = pick();
    if (!el) return;
    el.focus();
    clear?.();
  }, [when]); // eslint-disable-line react-hooks/exhaustive-deps
}

export function RoleQuestion({ preselect = null, remembered = null, focusChoice = false, onFocused, onContinue, signInHref = '/login', LinkComponent = 'a' }) {
  const [choice, setChoice] = useState(preselect);
  const [error, setError] = useState(false);
  useEffect(() => { setChoice(preselect); }, [preselect]);
  const selectedRef = useRef(null);
  const firstRef = useRef(null);
  useFocusRequest(() => selectedRef.current || firstRef.current, focusChoice, onFocused);
  const submit = (e) => {
    e.preventDefault();
    if (!choice) { setError(true); return; }
    onContinue(choice);
  };
  return (
    <form noValidate onSubmit={submit} data-testid="register-role-question">
      <h2 className="text-xl font-bold text-gray-900 dark:text-gray-100 mb-1" tabIndex={-1} data-testid="register-role-title">{ROLE_QUESTION.title}</h2>
      <p className="text-sm text-gray-600 mb-4" data-testid="register-role-sub">
        {remembered ? ROLE_QUESTION.remembered(remembered.lane) : ROLE_QUESTION.fresh}
      </p>
      <fieldset className="space-y-2 mb-4" aria-describedby={error ? 'register-role-error' : undefined}>
        <legend className="sr-only">{ROLE_QUESTION.legend}</legend>
        {ROLE_ORDER.map((key, i) => {
          const r = ROLE_CHOICES[key];
          const on = choice === key;
          return (
            <label key={key} data-testid={`register-role-${key}`}
              className={`flex items-start gap-3 rounded-lg border px-3 py-2.5 cursor-pointer ${on ? 'border-violet-600 bg-violet-50' : 'border-gray-300 bg-white hover:bg-gray-50'}`}>
              <input type="radio" name="register-role" value={key} checked={on}
                ref={on ? selectedRef : i === 0 ? firstRef : undefined}
                onChange={() => { setChoice(key); setError(false); }}
                className="mt-1 h-4 w-4 accent-violet-600" />
              <span className="min-w-0">
                <span className="block text-sm font-semibold text-gray-900 dark:text-gray-100">{r.q}</span>
                <span className="block text-xs text-gray-600"><span className="font-medium text-gray-800 dark:text-gray-200">{r.n}</span> · {r.d}</span>
                {remembered?.lane === key && (
                  <span className="mt-1 inline-flex items-center gap-1 text-xs text-violet-700" data-testid="register-role-remembered">
                    <Clock size={12} aria-hidden="true" />Chosen on this device {remembered.ago}
                  </span>
                )}
              </span>
            </label>
          );
        })}
      </fieldset>
      {error && <p id="register-role-error" role="alert" className="text-xs text-red-600 mb-3" data-testid="register-role-error">{ROLE_QUESTION.none}</p>}
      <button type="submit" data-testid="register-role-continue"
        className="w-full bg-violet-600 hover:bg-violet-700 rounded-lg py-2.5 text-sm font-medium text-white">
        {ROLE_QUESTION.continue(choice)}
      </button>
      <p className="text-xs text-gray-600 text-center mt-4">
        Already have an account? {React.createElement(LinkComponent, { to: signInHref, href: signInHref, className: 'text-violet-600 hover:underline font-medium' }, 'Sign in')}
      </p>
    </form>
  );
}

export function RoleChip({ lane, onChange }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 mb-2" data-testid="register-role-chip">
      <span className="inline-flex items-center rounded-full bg-violet-50 border border-violet-200 px-2.5 py-1 text-xs text-violet-800">
        Signing up as&nbsp;<b>{ROLE_CHOICES[lane].who}</b>
      </span>
      <button type="button" onClick={onChange} data-testid="register-role-change"
        className="inline-flex min-h-[44px] items-center gap-1 px-1 text-sm font-medium text-violet-700 hover:underline">
        <ArrowLeftRight size={14} aria-hidden="true" />Change role
      </button>
    </div>
  );
}
