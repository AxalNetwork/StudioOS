/** D10640 part 8 (#10640) — one form for every record on an opportunity's detail. A refusal keeps what was typed and moves to the field it is about. */
import { useEffect, useId, useRef, useState } from 'react';
import { ERROR, HINT, INPUT, LABEL, PLAIN, PRIMARY } from './GrowOpportunityParts.jsx';

export default function GrowOpportunityForm({ form, onSave, onReload, onCancel, testId }) {
  const [values, setValues] = useState(form.initial);
  const [failed, setFailed] = useState(null);
  const [busy, setBusy] = useState(false);
  const id = useId(), box = useRef(null);
  const shown = form.fields.filter((f) => !f.when || f.when(values));
  useEffect(() => { box.current?.querySelector?.('input,select,textarea,button')?.focus?.(); }, []);
  useEffect(() => { if (failed?.field) box.current?.querySelector?.(`[name="${failed.field}"]`)?.focus?.(); }, [failed]);
  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    const blank = shown.find((f) => f.required && !values[f.key].trim());
    if (blank) { setFailed({ field: blank.key, message: blank.required }); return; }
    setBusy(true); setFailed(null);
    try { await onSave(values); } catch (cause) {
      setBusy(false);
      // Amounts are sent in cents under another name; the page's own box is `price`.
      const field = ['price_cents', 'amount_cents'].includes(cause?.field) ? 'price' : cause?.field;
      setFailed({ field: shown.some((f) => f.key === field) ? field : null, message: cause?.message || 'This could not be saved.', stale: cause?.status === 409 });
    }
  };
  const reload = async () => { setFailed(null); await onReload(); };
  return <form ref={box} onSubmit={submit} noValidate aria-label={form.title} data-testid={testId} className="grid gap-3 rounded-xl border border-violet-300 bg-violet-50/40 p-4 dark:border-violet-800 dark:bg-violet-950/20">
    <h4 className="m-0 text-[13.5px] font-extrabold text-axal-ink dark:text-gray-100">{form.title}</h4>
    {form.note && <p className={HINT}>{form.note}</p>}
    {form.lines && <dl className="m-0 grid gap-1 text-[13px] text-axal-ink dark:text-gray-100">{form.lines.map(([k, v]) => <div key={k}><dt className="inline font-bold">{k}: </dt><dd className="m-0 inline break-words">{v}</dd></div>)}</dl>}
    {shown.map((f) => {
      const wrong = failed?.field === f.key;
      const props = { name: f.key, value: values[f.key], onChange: (e) => setValues({ ...values, [f.key]: e.target.value }), className: INPUT, 'aria-invalid': wrong || undefined, 'aria-describedby': [wrong && `${id}-error`, f.hint && `${id}-${f.key}-hint`].filter(Boolean).join(' ') || undefined };
      if (f.check) return <div key={f.key}><label className={`${LABEL} flex min-h-[44px] cursor-pointer items-center gap-2.5`}><input type="checkbox" name={f.key} checked={values[f.key]} onChange={(e) => setValues({ ...values, [f.key]: e.target.checked })} aria-describedby={`${id}-${f.key}-hint`} className="h-5 w-5 shrink-0 accent-violet-700" />{f.label}</label><p id={`${id}-${f.key}-hint`} className={`${HINT} ml-[30px]`}>{f.hint}</p></div>;
      return <div key={f.key}>
        <label className={LABEL}>{f.label}{f.options ? <select {...props}>{f.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
          : f.area ? <textarea rows={3} maxLength={f.max} {...props} className={`${INPUT} py-2`} /> : <input type={f.type || 'text'} inputMode={f.numeric ? 'decimal' : undefined} maxLength={f.max} {...props} />}</label>
        {f.hint && <p id={`${id}-${f.key}-hint`} className={`${HINT} mt-1`}>{f.hint}</p>}
      </div>;
    })}
    {failed && <div role="alert" className="grid justify-items-start gap-2"><p id={`${id}-error`} className={ERROR}>{failed.message}</p>{failed.stale && <button type="button" className={PLAIN} onClick={reload}>Show the current record</button>}</div>}
    <div className="flex flex-wrap gap-2 max-sm:[&>button]:flex-1"><button type="submit" className={PRIMARY} disabled={busy}>{busy ? 'Saving' : form.submit}</button><button type="button" className={PLAIN} disabled={busy} onClick={onCancel}>Cancel</button></div>
  </form>;
}
