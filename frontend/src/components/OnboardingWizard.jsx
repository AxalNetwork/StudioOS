import React, { useEffect, useState, useCallback, useRef } from 'react';
import { ArrowLeft, ArrowRight, Loader2, Check } from 'lucide-react';
import { api } from '../lib/api';
import { ONBOARDING_COMPLETE_EVENT, ONBOARDING_SAVED_EVENT, savedAtWords } from '../lib/onboarding';

// Phase 0.2 / Task #23 — Shared multi-step wizard shell.
// Persists `{flow, step, total_steps, data}` to /api/onboarding/progress
// after every step so a refresh / re-login resumes where the user left
// off. Calls onFinish() after the final step + POST /complete.
//
// `steps` is: [{ key, title, description?, render: ({values, set, error}) => JSX, validate?: (values) => string|null,
//   skip?: { label, clears: [keys] } }]. A step with `skip` offers a quiet "skip for now": it
//   drops the step's own answers (`clears`), skips its validation, and moves on, or finishes.
//
// D10629 part 3 (#10629): each role reads and saves its own draft, named by its revision. A draft that cannot be read
// is never opened blank, a save that failed never moves on, and a copy changed on another device is loaded before
// anything is saved over it. A step may give `problems(values)` → [{ field, message, step?, action? }]: the list of
// what to fix, each linked to its field. `onLeave` adds "Save and go to Studio"; `savedName` names the saved draft.

export default function OnboardingWizard({ flow, steps, onFinish, finishLabel = 'Finish', onDark = false, renderComplete, reviewFlow = null, onLeave = null, savedName = 'your saved answers' }) {
  const [stepIdx, setStepIdx] = useState(0);
  const [values, setValues] = useState({});
  const [hydrated, setHydrated] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [completed, setCompleted] = useState(false);
  const [completion, setCompletion] = useState(null);
  const [readError, setReadError] = useState(false);
  const [readAttempt, setReadAttempt] = useState(0);
  const [returnToReview, setReturnToReview] = useState(false);
  const [confirmRestart, setConfirmRestart] = useState(false);
  const [stale, setStale] = useState(false);
  const [restoredAt, setRestoredAt] = useState(null);
  const [savedAt, setSavedAt] = useState(null);
  const [showProblems, setShowProblems] = useState(false);
  // Null until a read names one: the revision each save must have been made on.
  const revision = useRef(null);
  const summary = useRef(null);
  const pressLock = useRef(false);
  const heading = useRef(null);
  useEffect(() => { heading.current?.focus?.(); }, [stepIdx, hydrated]);

  // Hydrate from server so refresh / re-login resumes.
  useEffect(() => {
    let cancelled = false;
    setReadError(false);
    setStale(false);
    setHydrated(false);
    (async () => {
      try {
        const p = await api.onboardingGetProgress(flow);
        if (cancelled) return;
        if (p?.flow === flow) {
          revision.current = Number.isSafeInteger(p.revision) ? p.revision : null;
          const begun = Object.keys(p.data || {}).some((k) => !k.startsWith('_'));
          setRestoredAt(begun && !p.completed_at ? p.saved_at || null : null);
          setSavedAt(null);
          setValues(p.data || {});
          // Clamp to valid range — schema may have changed since the user
          // last saved; never resume past the last step.
          const safeStep = reviewFlow ? reviewFlow.resumeStep(p) : Math.max(0, Math.min(steps.length - 1, Number.isInteger(p.step) ? p.step : 0));
          setStepIdx(safeStep);
          setShowProblems(begun && !!steps[safeStep]?.problems);
          if (p.completed_at) setCompleted(true);
        }
      } catch {
        // A first-time member answers with an empty draft, so a failure here is never "nothing saved". Opening the
        // form blank would let the next save replace answers nobody could see.
        if (!cancelled) setReadError(true);
      } finally {
        if (!cancelled) setHydrated(true);
      }
    })();
    return () => { cancelled = true; };
  }, [flow, steps.length, readAttempt]);

  const setField = useCallback((key, value) => {
    setValues((v) => ({ ...v, [key]: value }));
  }, []);

  const persist = useCallback(async (nextStep, nextValues) => {
    try {
      const saved = await api.onboardingSaveProgress({
        flow,
        step: nextStep,
        total_steps: steps.length,
        data: reviewFlow ? { ...nextValues, _investor_onboarding_version: 2 } : nextValues,
        ...(revision.current === null ? {} : { revision: revision.current }),
      });
      if (Number.isSafeInteger(saved?.revision)) revision.current = saved.revision;
      setSavedAt(new Date());
      return true;
    } catch (e) {
      if (e?.status === 409 && (e?.code ?? e?.data?.error) === 'draft_changed') setStale(true);
      else setError('Could not save progress. Your answers are still on this screen. Try again.');
      return false;
    }
  }, [flow, steps.length]);

  const goNext = async () => {
    if (pressLock.current) return;
    setError('');
    const step = steps[stepIdx];
    if (step.problems?.(values).length) {
      setShowProblems(true);
      setTimeout(() => summary.current?.focus?.(), 0);
      return;
    }
    if (step.validate) {
      const v = step.validate(values);
      if (v) { setError(v); return; }
    }
    const next = reviewFlow && values._skipped?.includes(step.key)
      ? { ...values, _skipped: values._skipped.filter(key => key !== step.key) } : values;
    setValues(next);
    await advance(next);
  };

  // Skip for now: the step's answers are dropped, not saved half-filled, so a
  // skipped company step leaves no company name for the Worker to make a
  // project from (`applyFounderOnboarding` skips a seed without one).
  const skipStep = async () => {
    if (pressLock.current) return;
    setError('');
    const next = { ...values };
    for (const key of steps[stepIdx].skip?.clears || []) delete next[key];
    if (reviewFlow) next._skipped = [...new Set([...(next._skipped || []), steps[stepIdx].key])];
    setValues(next);
    await advance(next);
  };

  const advance = async (nextValues) => {
    if (pressLock.current) return;
    pressLock.current = true;
    setBusy(true);
    try {
    if (steps[stepIdx].beforeAdvance) {
      try { await steps[stepIdx].beforeAdvance(nextValues); }
      catch (e) { setError(e?.message || 'Could not save this step'); return; }
    }
    if (stepIdx + 1 < steps.length) {
      const nextStep = returnToReview ? steps.length - 1 : stepIdx + 1;
      const saved = await persist(nextStep, nextValues);
      if (!saved) return;
      setStepIdx(nextStep);
      setShowProblems(false);
      setRestoredAt(null);
      setReturnToReview(false);
      setBusy(false);
    } else {
      // Final step — persist final values then mark complete.
      const saved = await persist(stepIdx, nextValues);
      if (!saved) { setBusy(false); return; }
      try {
        const result = reviewFlow?.complete
          ? await reviewFlow.complete(nextValues)
          : await api.onboardingComplete(flow);
        setCompletion(result);
        setCompleted(true);
        // TELL THE APP SHELL, or its wizard-resume gate undoes this.
        //
        // App.jsx reads onboarding progress in an effect keyed on
        // `[user?.id]`, so it fetches once per session and never again. It
        // therefore still believes this user is mid-wizard, and the moment
        // onFinish() navigates anywhere outside /onboarding the gate fires
        // and sends them back to WIZARD_FOR_LICENCE[their role] — which is
        // how an investor who just finished ended up staring at the FOUNDER
        // wizard. Re-fetching would be a second round trip for a fact we
        // already hold, so we hand it over directly.
        window.dispatchEvent(new CustomEvent(ONBOARDING_COMPLETE_EVENT, { detail: { flow } }));
      } catch (e) {
        setError(e?.message || 'Could not finalize onboarding');
        setBusy(false);
        return;
      }
      setBusy(false);
      if (onFinish) onFinish(nextValues);
    }
    } finally { pressLock.current = false; setBusy(false); }
  };

  const goBack = () => {
    if (pressLock.current) return;
    setError('');
    if (stepIdx > 0) setStepIdx(stepIdx - 1);
  };

  // Leaving keeps the answers on this screen, so it waits for the save like Continue does.
  const leave = async () => {
    if (pressLock.current) return;
    pressLock.current = true; setBusy(true); setError('');
    try {
      if (!(await persist(stepIdx, values))) return;
      window.dispatchEvent(new CustomEvent(ONBOARDING_SAVED_EVENT, { detail: { flow } }));
      onLeave();
    } finally { pressLock.current = false; setBusy(false); }
  };

  if (!hydrated) {
    return (
      <div className={`min-h-[400px] flex items-center justify-center ${onDark ? 'text-white/80' : 'text-gray-500'}`}>
        <Loader2 className="animate-spin mr-2" size={18} /> Loading…
      </div>
    );
  }

  if (readError) return <section className="mx-auto max-w-2xl rounded-xl border border-gray-200 bg-white p-6 text-gray-900 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100" role="alert">
    <h2 className="text-xl font-semibold">Your progress is unreadable</h2>
    <p className="mt-2 text-sm">We could not read your saved answers. Try again before changing them.</p>
    <button type="button" className="mt-4 min-h-11 rounded-lg bg-violet-700 px-4 text-white dark:bg-violet-600" onClick={() => setReadAttempt(n => n + 1)}>Try again</button>
  </section>;

  if (stale) return <section className="mx-auto max-w-2xl rounded-xl border border-gray-200 bg-white p-6 text-gray-900 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100" role="alert" data-testid="onboarding-stale">
    <h2 className="text-xl font-semibold">These answers were changed somewhere else</h2>
    <p className="mt-2 text-sm">Nothing was saved over them. Load the newer copy before you continue. What you typed on this step is not in it.</p>
    <button type="button" className="mt-4 min-h-11 rounded-lg bg-violet-700 px-4 text-white dark:bg-violet-600" onClick={() => setReadAttempt(n => n + 1)}>Load the newer copy</button>
  </section>;

  if (completed) {
    if (renderComplete) return renderComplete(values, { completion });
    return (
      <div className="max-w-2xl mx-auto bg-white border border-gray-200 rounded-xl p-10 text-center dark:bg-gray-900 dark:border-gray-800">
        <div className="mx-auto h-12 w-12 rounded-full bg-violet-100 text-violet-600 flex items-center justify-center mb-4">
          <Check size={22} />
        </div>
        <h2 className="text-xl font-semibold text-gray-900 dark:text-gray-100">You're all set</h2>
        {/* Destination-neutral on purpose: this shell serves the founder,
            investor and partner flows, and each `onFinish` now sends its
            own role somewhere different. Naming Studio here was already
            wrong for two of the three. */}
        <p className="text-sm text-gray-600 mt-2">Onboarding complete — taking you to your workspace.</p>
      </div>
    );
  }

  const step = steps[stepIdx];
  const problems = showProblems ? step.problems?.(values) ?? [] : [];
  const pct = Math.round(((stepIdx + 1) / steps.length) * 100);

  return (
    <div className="max-w-2xl mx-auto">
      <div className="mb-6">
        <div className={`flex items-center justify-between text-xs mb-1.5 ${onDark ? 'text-white/80' : 'text-gray-500'}`}>
          <span>{reviewFlow && stepIdx === steps.length - 1 ? 'Review your answers' : `Step ${stepIdx + 1} of ${reviewFlow ? steps.length - 1 : steps.length}`}</span>
          <span>{pct}%</span>
        </div>
        <div className={`h-1.5 rounded-full overflow-hidden ${onDark ? 'bg-white/25' : 'bg-gray-100'}`}>
          <div className="h-full bg-violet-600 transition-all" style={{ width: `${pct}%` }} />
        </div>
      </div>

      {restoredAt && (
        <p role="status" data-testid="onboarding-restored" className="mb-4 rounded-xl border border-violet-200 bg-violet-50 px-4 py-3 text-sm text-gray-900 dark:border-violet-900 dark:bg-violet-950 dark:text-gray-100">
          <b className="block"><span aria-hidden="true">↺ </span>Restored {savedName}</b>
          from {savedAtWords(restoredAt)}. You are on step {stepIdx + 1} of {reviewFlow ? steps.length - 1 : steps.length}.
        </p>
      )}
      <div className="bg-white border border-gray-200 rounded-xl p-6 sm:p-8 dark:bg-gray-900 dark:border-gray-800">
        <h2 ref={heading} tabIndex={-1} className="text-lg sm:text-xl font-semibold text-gray-900 dark:text-gray-100">{step.title}</h2>
        {step.description && (
          <p className="text-sm text-gray-600 mt-1 dark:text-gray-300">{step.description}</p>
        )}
        {problems.length > 0 && (
          <div ref={summary} tabIndex={-1} role="alert" data-testid="onboarding-problems" className="mt-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900 dark:border-red-800 dark:bg-red-950 dark:text-red-200">
            <b>{problems.length === 1 ? 'Fix 1 thing before you continue' : `Fix ${problems.length} things before you continue`}</b>
            <ul className="mt-1">
              {problems.map((p) => (
                <li key={p.field} className="flex flex-wrap items-center gap-x-3">
                  <a href={`#onb-${p.field}`} className="inline-flex min-h-11 items-center underline sm:min-h-8" onClick={(e) => { e.preventDefault(); document.getElementById(`onb-${p.field}`)?.focus(); }}>{p.message}</a>
                  {p.step && <button type="button" className="inline-flex min-h-11 items-center font-semibold underline sm:min-h-8" onClick={() => { setError(''); setStepIdx(steps.findIndex((x) => x.key === p.step)); }}>{p.action}</button>}
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="mt-5" key={reviewFlow ? step.key : undefined}>
          {step.render({ values, set: setField, error, problem: (field) => problems.find((p) => p.field === field)?.message ?? null, edit: (key) => {
            const index = steps.findIndex(s => s.key === key);
            if (busy || index < 0 || index === steps.length - 1) return;
            setError(''); setReturnToReview(true); setStepIdx(index);
          } })}
        </div>
        {error && (
          <div role="alert" className="mt-4 text-sm text-red-600 bg-red-50 border border-red-200 rounded-md px-3 py-2 dark:border-red-800 dark:bg-red-950 dark:text-red-300">{error}</div>
        )}

        <div data-testid={reviewFlow ? 'onboarding-action-bar' : undefined} className={`mt-6 flex items-center justify-between gap-3 ${reviewFlow ? 'sticky bottom-0 z-10 -mx-6 border-t border-gray-200 bg-white px-6 py-3 dark:border-gray-700 dark:bg-gray-900 sm:static sm:mx-0 sm:border-0 sm:bg-transparent sm:px-0 sm:py-0 sm:dark:bg-transparent' : ''}`}>
          <button
            type="button"
            onClick={goBack}
            disabled={stepIdx === 0 || busy}
            className="inline-flex items-center gap-1 text-sm text-gray-600 hover:text-gray-900 disabled:opacity-40"
          >
            <ArrowLeft size={14} /> Back
          </button>
          {step.skip && (
            <button
              type="button"
              onClick={skipStep}
              disabled={busy}
              data-testid="onboarding-skip-step"
              className="ml-auto text-sm font-medium text-gray-600 underline-offset-2 hover:text-gray-900 hover:underline disabled:opacity-40 dark:text-gray-300 dark:hover:text-gray-100"
            >
              {step.skip.label}
            </button>
          )}
          <button
            type="button"
            onClick={goNext}
            disabled={busy}
            className={`inline-flex min-h-11 items-center gap-2 bg-violet-600 hover:bg-violet-700 text-white text-sm font-medium px-4 py-2 rounded-lg disabled:opacity-50 ${reviewFlow ? 'min-w-0 flex-1 justify-center sm:flex-none' : ''}`}
          >
            {busy ? <Loader2 size={14} className="animate-spin" /> : null}
            {stepIdx + 1 === steps.length ? finishLabel : returnToReview ? 'Return to review' : 'Continue'}
            {stepIdx + 1 < steps.length && <ArrowRight size={14} />}
          </button>
        </div>
        {(onLeave || savedAt) && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-gray-200 pt-3 dark:border-gray-700">
            <p role="status" className="text-xs text-gray-600 dark:text-gray-300">{savedAt ? `Saved ${savedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}</p>
            {onLeave && <button type="button" onClick={leave} disabled={busy} data-testid="onboarding-leave" className="min-h-11 text-sm font-semibold text-violet-700 underline-offset-2 hover:underline disabled:opacity-40 dark:text-violet-300">Save and go to Studio</button>}
          </div>
        )}
        {reviewFlow && <div className="mt-5 border-t border-gray-200 pt-4 text-sm dark:border-gray-700">
          {confirmRestart ? <><p>Start over? Your saved answers will be cleared only after you confirm.</p><div className="mt-2 flex flex-wrap gap-4">
            <button type="button" disabled={busy} onClick={async () => {
              if (pressLock.current) return;
              pressLock.current = true; setBusy(true);
              try { if (await persist(0, {})) { setValues({}); setStepIdx(0); setReturnToReview(false); setConfirmRestart(false); setRestoredAt(null); } }
              finally { pressLock.current = false; setBusy(false); }
            }}>Confirm start over</button><button type="button" disabled={busy} onClick={() => setConfirmRestart(false)}>Keep my answers</button>
          </div></> : <button type="button" disabled={busy} onClick={() => setConfirmRestart(true)}>Start over</button>}
        </div>}
      </div>
    </div>
  );
}

// Tiny field helpers shared across the per-role wizards. They're plain
// functions (not components) so each step's `render` can just compose
// them inline without prop-drilling values/set.
/** What is wrong with a field, under it, and tied to it by id. */
const FieldProblem = ({ id, text }) => (text ? <span id={`${id}-problem`} className="mt-1 block text-xs font-medium text-red-700 dark:text-red-300"><span aria-hidden="true">! </span>{text}</span> : null);
const problemProps = (id, problem) => ({ id, ...(problem ? { 'aria-invalid': true, 'aria-describedby': `${id}-problem` } : {}) });

export function TextField({ label, value, onChange, placeholder, type = 'text', hint, id, problem }) {
  return (
    <label className="block">
      <span className="block text-xs font-medium text-gray-700 mb-1 dark:text-gray-300">{label}</span>
      <input
        {...problemProps(id, problem)}
        type={type}
        value={value || ''}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder || ''}
        className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:border-violet-400 focus:ring-2 focus:ring-violet-100 dark:border-gray-800 dark:bg-gray-900 dark:text-gray-100"
      />
      <FieldProblem id={id} text={problem} />
      {hint && <span className="block text-[11px] text-gray-500 mt-1">{hint}</span>}
    </label>
  );
}

export function TextArea({ label, value, onChange, placeholder, rows = 3, hint, className = '' }) {
  return (
    <label className="block">
      <span className="block text-xs font-medium text-gray-700 mb-1 dark:text-gray-300">{label}</span>
      <textarea
        value={value || ''}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder || ''}
        rows={rows}
        className={`w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:border-violet-400 focus:ring-2 focus:ring-violet-100 dark:border-gray-800 dark:bg-gray-900 dark:text-gray-100 ${className}`}
      />
      {hint && <span className="block text-[11px] text-gray-500 mt-1">{hint}</span>}
    </label>
  );
}

export function ChoiceField({ label, options, value, onChange, id, problem }) {
  return (
    <div {...(id ? { ...problemProps(id, problem), role: 'group', 'aria-label': label, tabIndex: -1 } : {})}>
      <span className="block text-xs font-medium text-gray-700 mb-2 dark:text-gray-300">{label}</span>
      <div className="flex flex-wrap gap-2">
        {options.map((opt) => {
          const v = typeof opt === 'string' ? opt : opt.value;
          const lab = typeof opt === 'string' ? opt : opt.label;
          const active = value === v;
          return (
            <button
              key={v}
              type="button"
              aria-pressed={active}
              onClick={() => onChange(v)}
              className={`text-sm px-3 py-1.5 rounded-full border ${
                active
                  ? 'bg-violet-600 text-white border-violet-600'
                  : 'bg-white text-gray-700 border-gray-200 hover:border-violet-300 dark:bg-gray-900 dark:text-gray-100 dark:border-gray-700'
              }`}
            >
              {lab}
            </button>
          );
        })}
      </div>
      <FieldProblem id={id} text={problem} />
    </div>
  );
}

export function MultiChoiceField({ label, options, value, onChange, searchable = false, disabledValues = [] }) {
  const [search, setSearch] = useState('');
  const [showAll, setShowAll] = useState(false);
  const arr = Array.isArray(value) ? value : [];
  const toggle = (v) => {
    if (disabledValues.includes(v) && !arr.includes(v)) return;
    onChange(arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v]);
  };
  return (
    <div role="group" aria-label={label}>
      <span className="block text-xs font-medium text-gray-700 mb-2 dark:text-gray-300">{label}</span>
      {searchable && <><label className="mb-3 block text-sm text-gray-700 dark:text-gray-300">Search {label.toLowerCase()}<input type="search" value={search} onChange={e => setSearch(e.target.value)} className="mt-1 block min-h-11 w-full rounded-lg border border-gray-300 bg-white px-3 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100" /></label><p className="mb-2 text-xs text-gray-600 dark:text-gray-400" role="status">{arr.length} picked</p></>}
      <div className="flex flex-wrap gap-2">
        {options.filter(opt => String(typeof opt === 'string' ? opt : opt.label).toLowerCase().includes(search.toLowerCase())).map((opt, index) => {
          const v = typeof opt === 'string' ? opt : opt.value;
          const lab = typeof opt === 'string' ? opt : opt.label;
          const active = arr.includes(v);
          return (
            <button
              key={v}
              type="button"
              aria-pressed={active}
              disabled={disabledValues.includes(v) && !active}
              onClick={() => toggle(v)}
              className={`text-sm px-3 py-1.5 rounded-full border ${searchable && !search && !showAll && index >= 16 ? 'hidden sm:inline-flex' : ''} ${
                active
                  ? 'bg-violet-600 text-white border-violet-600'
                  : 'bg-white text-gray-700 border-gray-200 hover:border-violet-300 dark:bg-gray-900 dark:text-gray-100 dark:border-gray-700'
              }`}
            >
              {lab}{disabledValues.includes(v) ? ' · In your thesis' : ''}
            </button>
          );
        })}
      </div>
      {searchable && !search && !showAll && options.length > 16 && <button type="button" className="mt-3 min-h-11 text-sm font-semibold text-violet-700 underline dark:text-violet-300 sm:hidden" onClick={() => setShowAll(true)}>Show all {options.length} {label.toLowerCase()}</button>}
    </div>
  );
}

export function SliderField({ label, value, onChange }) {
  const v = typeof value === 'number' ? value : 0.5;
  // The fill has to be drawn, not accented. `appearance-none` removes the
  // native widget, and `accent-color` only styles a native one — the two
  // together are why these read as five blank pills with nothing to show
  // where the value sat. `--range-pct` drives the gradient stop in the
  // `.axal-range` rule in index.css; the thumb is drawn there too, because
  // a thumb needs per-engine pseudo-elements no utility class can reach.
  return (
    <label className="block">
      <div className="flex items-center justify-between mb-1">
        <span className="text-xs font-medium text-gray-700 dark:text-gray-300">{label}</span>
        <span className="text-xs font-semibold text-violet-700 tabular-nums dark:text-violet-300">
          {Math.round(v * 100)}%
        </span>
      </div>
      <input
        type="range"
        min="0"
        max="1"
        step="0.05"
        value={v}
        onChange={(e) => onChange(Number(e.target.value))}
        style={{ '--range-pct': `${v * 100}%` }}
        className="axal-range"
        aria-label={label}
      />
    </label>
  );
}

export function SelectField({ label, options, value, onChange, placeholder = 'Select…', required = false, hint }) {
  return (
    <label className="block">
      <span className="block text-xs font-medium text-gray-700 mb-1 dark:text-gray-300">
        {label}
        {required && <span className="ml-1 text-violet-600" aria-hidden="true">*</span>}
      </span>
      <select
        value={value || ''}
        onChange={(e) => onChange(e.target.value)}
        required={required}
        className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm bg-white outline-none focus:border-violet-400 focus:ring-2 focus:ring-violet-100 dark:border-gray-800 dark:bg-gray-900 dark:text-gray-100"
      >
        {/* An empty first option is what makes "nothing chosen" a real state
            rather than a silent default. Without it the browser preselects
            the first country and a required field is satisfied by a value
            the member never looked at. */}
        <option value="">{placeholder}</option>
        {options.map((opt) => {
          const v = typeof opt === 'string' ? opt : opt.value;
          const lab = typeof opt === 'string' ? opt : opt.label;
          return <option key={v} value={v}>{lab}</option>;
        })}
      </select>
      {hint && <span className="block text-[11px] text-gray-500 mt-1">{hint}</span>}
    </label>
  );
}
