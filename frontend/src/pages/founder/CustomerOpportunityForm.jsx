import { useId, useRef, useState } from 'react';
import Sheet from '../../ui/Sheet.jsx';
import { CURRENCY_CODES } from '../../lib/money.js';
import { FORMS, missing, shown, typed } from './customerOpportunityModel.js';

/**
 * D10640 part 2 (#10640): the one sheet every change to a customer opportunity is made in. It writes once, when Save
 * is pressed. A refusal keeps the sheet and every word typed. A form that records money names its event when it opens,
 * so pressing Save again after a lost answer records it once.
 */
const FIELD = 'min-h-11 w-full rounded-lg border border-axal-hairline bg-white px-3 py-2 text-[13px] text-axal-ink sm:min-h-10 dark:border-gray-700 dark:bg-gray-950 dark:text-gray-100';
const MUTED = 'text-axal-muted dark:text-gray-400';
export const BTN = 'inline-flex min-h-11 items-center justify-center gap-1 rounded-lg border border-axal-hairline bg-white px-3 text-[13px] font-semibold text-axal-ink hover:bg-axal-ground disabled:opacity-50 sm:min-h-9 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 dark:hover:bg-gray-800';
export const PRIMARY = 'inline-flex min-h-11 items-center justify-center rounded-lg bg-axal-violet px-4 text-[13px] font-bold text-white hover:bg-axal-violet-deep disabled:opacity-50 sm:min-h-10';

export default function CustomerOpportunityForm({ form, d = null, item = null, team = [], onSave, onReload = null, onClose }) {
  const spec = FORMS[form]; const id = useId();
  const [fields] = useState(() => spec.fields(d, item));
  const [v, setV] = useState(() => Object.fromEntries(fields.map((f) => [f.key, f.start ?? (f.type === 'check' ? false : '')])));
  const [state, setState] = useState({ kind: 'idle' });
  const key = useRef(spec.once ? crypto.randomUUID() : null);
  const busy = useRef(false);
  const save = async (e) => {
    e?.preventDefault?.();
    if (busy.current) return;
    const gap = missing(fields, v);
    if (gap) { setState({ kind: 'failed', line: `Fill in ${gap.label}.`, field: gap.key }); return; }
    busy.current = true; setState({ kind: 'saving' });
    try {
      const values = typed(fields, v);
      await onSave(spec.body ? spec.body(values, d, item, key.current) : values);
      onClose();
    } catch (cause) {
      const status = cause?.status;
      setState({ kind: 'failed', field: cause?.data?.field ?? null, reload: status === 409, line: cause?.typed || (status && status < 500) ? cause.message : 'This could not be saved. Your words are kept. Try again.' });
    } finally { busy.current = false; }
  };
  const input = (f) => {
    const p = { id: `${id}-${f.key}`, className: FIELD, value: v[f.key], onChange: (e) => setV((o) => ({ ...o, [f.key]: e.target.value })), 'data-testid': `opp-field-${f.key}`, 'aria-invalid': state.field === f.key || undefined, 'aria-describedby': f.hint ? `${id}-${f.key}-hint` : undefined };
    if (f.type === 'long') return <textarea {...p} className={`${FIELD} min-h-[88px]`} maxLength={f.max} />;
    if (f.type === 'choice') return <select {...p}>{f.options.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>;
    if (f.type === 'person') return <select {...p}><option value="">Choose</option>{team.map((m) => <option key={m.id} value={m.id}>{m.name || 'Name not recorded'}</option>)}</select>;
    if (f.type === 'currency') return <select {...p}>{CURRENCY_CODES.map((c) => <option key={c} value={c}>{c}</option>)}</select>;
    if (f.type === 'check') return <input id={p.id} type="checkbox" className="h-5 w-5" checked={!!v[f.key]} onChange={(e) => setV((o) => ({ ...o, [f.key]: e.target.checked }))} data-testid={p['data-testid']} aria-describedby={p['aria-describedby']} />;
    return <input {...p} type={f.type === 'date' ? 'date' : 'text'} inputMode={f.type === 'money' ? 'decimal' : f.type === 'number' ? 'numeric' : undefined} maxLength={f.max} />;
  };
  return (
    <Sheet title={spec.title} sub={item?.title || item?.reference ? <span className={`text-[12px] ${MUTED}`}>{item.title || item.reference}</span> : null} onClose={onClose} width={480} phone="sheet" testId="opp-form"
      footer={<div className="flex w-full flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <button type="button" className={BTN} onClick={onClose}>Cancel</button>
        <button type="submit" form={`${id}-form`} className={PRIMARY} disabled={state.kind === 'saving'} data-testid="opp-form-save">{state.kind === 'saving' ? 'Saving…' : spec.save}</button>
      </div>}>
      <form id={`${id}-form`} className="flex flex-col gap-3 p-5" onSubmit={save} noValidate>
        {spec.note ? <p className={`m-0 text-[12.5px] ${MUTED}`}>{spec.note}</p> : null}
        {state.kind === 'failed' ? (
          <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-[12.5px] text-red-900 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200" data-testid="opp-form-failed">
            <span>{state.line}</span>
            {state.reload && onReload ? <button type="button" className={BTN} onClick={async () => { await onReload(); setState({ kind: 'idle' }); }} data-testid="opp-form-reload">Reload the opportunity</button> : null}
          </div>) : null}
        {shown(fields, v).map((f) => (
          <div key={f.key} className={f.type === 'check' ? 'flex min-h-11 flex-wrap items-center gap-x-2' : 'flex flex-col gap-1'}>
            <label htmlFor={`${id}-${f.key}`} className={`text-[12px] font-semibold text-axal-ink dark:text-gray-200 ${f.type === 'check' ? 'order-2' : ''}`}>{f.label}{f.need ? '' : f.type === 'check' ? '' : <span className={`font-normal ${MUTED}`}> · optional</span>}</label>
            {input(f)}
            {f.hint ? <small id={`${id}-${f.key}-hint`} className={`text-[12px] ${MUTED} ${f.type === 'check' ? 'order-3 basis-full' : ''}`}>{f.hint}</small> : null}
          </div>))}
      </form>
    </Sheet>
  );
}
