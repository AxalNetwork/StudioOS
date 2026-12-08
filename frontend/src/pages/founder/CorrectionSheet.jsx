import React, { useId, useRef, useState } from 'react';
import { Sheet } from '../../ui';
import {
  CHANGED_WORDS, KEPT_WORDS, NOTHING_SENT, STAY_AS_SENT, correctionBody, correctionForm, kpiRows, reasonCount, refusalOf, wasLine,
} from './correctionModel';

/**
 * D9797 (#9797, GR-52, GR-55, GR-56) — "Correct this update": the sheet that
 * saves a sent update as its next version (`PUT /portfolio-updates/:uid`).
 *
 * It takes the title, the text, the period, the KPI values and a reason of up
 * to 280 characters that readers see. Share an update's metrics, highlights,
 * lowlights, asks and audience stay as sent and are named as such (◇ until the
 * Worker can correct them). Saving sends nothing.
 *
 * A refusal keeps every edit. A version that landed first (409
 * `changed_since_open`) says so in the Worker's words, keeps the edit and offers
 * "Review version N", which re-reads the update; the next save names the
 * version just read.
 *
 * Below 640px it is a bottom sheet with 44px targets.
 */
const FIELD = 'w-full rounded-lg border border-axal-hairline bg-white px-2.5 py-2 text-[13px] max-sm:min-h-[44px] dark:border-gray-700 dark:bg-gray-950 dark:text-gray-200';
const LABEL = 'block text-[12px] font-bold text-axal-ink dark:text-gray-200';
const HINT = 'mt-1 block text-[11.5px] text-axal-muted dark:text-gray-400';
const ERROR = 'mt-1 block text-[12px] font-semibold text-red-700 dark:text-red-400';
const PRIMARY = 'rounded-lg bg-violet-700 px-3 py-2 text-[12.5px] font-bold text-white disabled:opacity-50 max-sm:min-h-[44px] dark:bg-violet-600';
const GHOST = 'rounded-lg border border-axal-hairline bg-white px-3 py-2 text-[12.5px] font-bold max-sm:min-h-[44px] dark:border-gray-700 dark:bg-gray-900 dark:text-gray-200';

function Field({ id, label, hint, error, children }) {
  return (
    <div className="mb-3">
      <label htmlFor={id} className={LABEL}>{label}</label>
      {children}
      {hint && <span id={`${id}-hint`} className={HINT} data-testid={`correct-hint-${id.split('-').pop()}`}>{hint}</span>}
      {error && <span id={`${id}-error`} role="alert" className={ERROR} data-testid={`correct-error-${id.split('-').pop()}`}>{error}</span>}
    </div>
  );
}

export default function CorrectionSheet({ detail, api, onClose, onSaved, onReload, onDenied }) {
  const base = useId();
  const [form, setForm] = useState(() => correctionForm(detail));
  const [errors, setErrors] = useState({});
  const [refusal, setRefusal] = useState(null);
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const next = (detail?.version ?? 1) + 1;
  const count = reasonCount(form.reason);
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));
  const setKpi = (key) => (e) => setForm((f) => ({ ...f, kpis: { ...f.kpis, [key]: e.target.value } }));
  const id = (name) => `${base}-${name}`;
  const fieldError = (name) => errors[name] || (refusal?.at === name ? refusal.text : null);

  const save = async () => {
    if (saving.current) return;
    const out = correctionBody(form, detail);
    setErrors(out.errors);
    setRefusal(null);
    if (!out.ok) return;
    saving.current = true;
    setBusy(true);
    try {
      const fresh = await api.correct(detail.uid, out.body);
      onSaved(fresh);
    } catch (e) {
      const r = refusalOf(e);
      // GR-55: a seat that may no longer share updates is told on the page, and Correct is no longer offered.
      if (r.denied && onDenied) onDenied(r.text);
      else setRefusal(r);
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };

  const formRefusal = refusal && refusal.at === 'form' ? refusal : null;
  const footer = (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {busy && <span role="status" className="mr-auto text-[12px] text-axal-muted dark:text-gray-400">Saving…</span>}
      <button type="button" className={GHOST} onClick={onClose} disabled={busy} data-testid="correct-cancel">Cancel</button>
      <button type="button" className={PRIMARY} onClick={save} disabled={busy} data-testid="correct-save">{busy ? 'Saving…' : `Save as version ${next}`}</button>
    </div>
  );

  return (
    <Sheet
      label="Correct this update" eyebrow={`Correct this update · version ${next - 1} → version ${next}`} title={`Correct “${detail?.title || 'this update'}”`}
      onClose={() => !busy && onClose()} footer={footer} width={560} phone="sheet" testId="correct-sheet"
    >
      {/* The Sheet's body carries no padding of its own (ui/Sheet.jsx); the fields keep the header's inset. */}
      <div className="px-5 py-4" data-testid="correct-sheet-body">
      <Field id={id('title')} label="Title" error={fieldError('title')}>
        <input id={id('title')} className={FIELD} value={form.title} onChange={set('title')} data-testid="correct-title" />
      </Field>
      <Field id={id('body')} label="Text" error={fieldError('body')}>
        <textarea id={id('body')} rows={5} className={FIELD} value={form.body} onChange={set('body')} data-testid="correct-body" />
      </Field>
      <Field id={id('period')} label="Period" error={fieldError('period')}>
        <input id={id('period')} className={FIELD} value={form.period} onChange={set('period')} data-testid="correct-period" />
      </Field>
      <fieldset className="mb-3" data-testid="correct-kpis">
        <legend className={LABEL}>KPI values</legend>
        {kpiRows(detail).length === 0
          ? <p className={HINT}>This update carries no KPI values to correct.</p>
          : kpiRows(detail).map((k) => {
            const was = wasLine(k.key, form, detail);
            const err = fieldError(`kpi:${k.key}`);
            return (
              <div key={k.key} className="mt-2 flex flex-wrap items-center gap-2">
                <label htmlFor={id(`kpi-${k.key}`)} className="w-32 text-[12.5px] text-axal-ink dark:text-gray-200">{k.label}</label>
                <input id={id(`kpi-${k.key}`)} inputMode="decimal" className={`${FIELD} w-40 flex-none`} value={form.kpis[k.key] ?? ''} onChange={setKpi(k.key)}
                  placeholder="Not recorded" aria-describedby={was ? id(`kpi-${k.key}-was`) : undefined} data-testid={`correct-kpi-${k.key}`} />
                {was && <span id={id(`kpi-${k.key}-was`)} className={HINT} data-testid={`correct-was-${k.key}`}>{was}</span>}
                {err && <span role="alert" className={`${ERROR} w-full`} data-testid={`correct-error-kpi-${k.key}`}>{err}</span>}
              </div>
            );
          })}
      </fieldset>
      <Field id={id('reason')} label="Reason for the correction" hint={count.line} error={fieldError('correction_reason')}>
        <textarea id={id('reason')} rows={3} className={FIELD} value={form.reason} onChange={set('reason')} aria-describedby={`${id('reason')}-hint`} data-testid="correct-reason" />
      </Field>
      <p className="mb-2 rounded-lg border border-dashed border-axal-hairline p-2.5 text-[12px] text-axal-muted dark:border-gray-700 dark:text-gray-400" data-testid="correct-stay">
        <span aria-hidden="true">◇ </span>{STAY_AS_SENT}
      </p>
      <p className="text-[12px] text-axal-muted dark:text-gray-400">Version {next - 1} stays on record. Readers can see both. {NOTHING_SENT}</p>
      {errors.form && <p role="alert" className={ERROR} data-testid="correct-error-form">{errors.form}</p>}
      {formRefusal && (
        <div role="alert" className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-2.5 text-[12.5px] text-amber-900 dark:border-amber-700 dark:bg-gray-800 dark:text-amber-300" data-testid="correct-refusal">
          <p className="m-0 font-semibold">{formRefusal.text}</p>
          {(formRefusal.conflict || !formRefusal.denied) && <p className="m-0 mt-1">{KEPT_WORDS}</p>}
          {formRefusal.conflict && onReload && (
            <button type="button" className={`${GHOST} mt-2`} data-testid="correct-review"
              onClick={async () => { const fresh = await onReload(); if (fresh) setRefusal({ at: 'form', text: `${CHANGED_WORDS.split('.')[0]}. Review version ${fresh.version} and save again.`, reviewed: true }); }}>
              Review the latest version
            </button>
          )}
        </div>
      )}
      </div>
    </Sheet>
  );
}
