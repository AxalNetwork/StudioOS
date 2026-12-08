import React, { useState } from 'react';
import { capTableRecordApi } from '../../../lib/api/capTableRecord';
import { userFacingRaiseError } from '../../../lib/raiseErrors.js';
import CapTableDialog, { useWrite } from './CapTableDialog';
import { ADMIN_FOOT } from './historyModel';
import {
  CLASS_KINDS, KIND_WORDS, NAME_MAX, REASON_MAX, REFUSAL_WORDS, classBody, classFormFrom, classPreview, currencyBody,
  currencyLine, emptyClassForm, issuedNote, pricedClasses, refusalField, textFromMicros,
} from './shareClassModel';

/**
 * D9794 (#9794, RA-50 to RA-54) — Add a class, Edit a class and the record's currency, each in the page
 * (a bottom sheet on a phone). The kind is chosen first and locked once the class exists; a blank count or price
 * reads Not recorded; an admin's change carries the reason the founder reads. A Worker refusal that names a field
 * (`class_name_taken`, `bad_<field>`) sits under that field; any other sits under the buttons.
 */

const INPUT = 'min-h-[44px] w-full rounded-[9px] border border-axal-hairline bg-white px-2.5 py-1.5 text-[13px] text-axal-ink sm:min-h-[36px] dark:border-gray-700 dark:bg-gray-950 dark:text-gray-200';
const LABEL = 'flex flex-col gap-1 text-[10.5px] font-extrabold uppercase tracking-[.07em] text-axal-muted dark:text-gray-400';
const MUTED = 'text-axal-muted dark:text-gray-400';
const ERR = 'text-[11.5px] font-semibold normal-case tracking-normal text-red-700 dark:text-red-400';
const CHIP = 'min-h-[44px] rounded-[10px] border px-3 py-1.5 text-left text-[12.5px] sm:min-h-[36px]';
const ON = 'border-axal-violet bg-violet-50 text-axal-ink dark:border-violet-400 dark:bg-[#211f3d] dark:text-gray-200';
const OFF = 'border-axal-hairline bg-white text-axal-ink hover:bg-axal-ground dark:border-gray-700 dark:bg-gray-900 dark:text-gray-200 dark:hover:bg-gray-800';
const LINKBTN = 'min-h-[44px] text-[12.5px] font-semibold text-axal-violet hover:text-axal-violet-deep sm:min-h-0 dark:text-violet-400 dark:hover:text-violet-300';

function Field({ label, sub, error, testId, children }) {
  return (
    <label className={LABEL} data-testid={testId}>
      {label}
      {children}
      {error ? <span role="alert" className={ERR} data-testid={`${testId}-error`}>{error}</span>
        : sub ? <span className={`text-[11.5px] font-normal normal-case tracking-normal ${MUTED}`}>{sub}</span> : null}
    </label>
  );
}

/**
 * A write whose refusal lands on its field when the Worker names one. Returns the write and the field's sentence.
 */
function useFieldWrite(onDone) {
  const write = useWrite(onDone);
  const [err, setErr] = useState(null);
  const send = async (call) => {
    setErr(null);
    let field = null;
    const out = await write.run(async () => {
      try { return await call(); } catch (e) {
        const sentence = userFacingRaiseError(e, { sentences: REFUSAL_WORDS, fallback: 'That could not be saved. Nothing was changed.' });
        field = refusalField(e);
        if (field) setErr({ field, sentence });
        throw Object.assign(new Error(sentence), { safe: true });
      }
    });
    if (!out && field) write.setRefusal('');
    return out;
  };
  const local = (field, sentence) => { setErr({ field, sentence }); write.setRefusal(''); };
  return { write, err, send, local, errOn: (f) => (err?.field === f ? err.sentence : null) };
}

function ReasonField({ value, onChange, error, testId }) {
  return (
    <Field label="Reason the founder will see · required" sub="10 to 500 characters. The founder reads it with the change." error={error} testId={testId}>
      <textarea className={`${INPUT} min-h-[64px]`} value={value} maxLength={REASON_MAX} onChange={(e) => onChange(e.target.value)} aria-label="Reason the founder will see" />
    </Field>
  );
}

/**
 * Add a class (no `cls`) or Edit one (`cls`, a `classes.rows` entry; `counts` its By class row, for the shares
 * already recorded). `initial` pre-fills an Add from Record an issuance or the import ({ kind, name }).
 * `onDone(created)` receives the Worker's class, so the opener can select it.
 */
export function ClassDialog({ projectId, record, admin = false, cls = null, counts = null, initial = null, onClose, onDone }) {
  const editing = !!cls;
  const [form, setForm] = useState(() => (editing ? classFormFrom(cls) : { ...emptyClassForm(initial?.kind || null), name: initial?.name || '' }));
  const f = useFieldWrite(onDone);
  const code = currencyLine(record).code || 'USD';
  const set = (k) => (e) => setForm((v) => ({ ...v, [k]: e?.target ? (e.target.type === 'checkbox' ? e.target.checked : e.target.value) : e }));
  const built = classBody(form, { admin, original: editing ? cls : null });
  const go = () => {
    if (!built.body) { f.local(built.field, built.sentence); return; }
    f.send(() => (editing ? capTableRecordApi.updateClass(projectId, cls.uid, built.body) : capTableRecordApi.createClass(projectId, built.body)));
  };
  const title = editing ? `Edit ${cls.name}` : 'Add a class';
  const sub = admin ? ADMIN_FOOT : 'This changes the record. Co-founders see the class at once, and History lists the change.';
  return (
    <CapTableDialog title={title} sub={sub} onClose={onClose} action={editing ? 'Save the class' : 'Add the class'} onAction={go}
      disabled={!editing && !form.kind} write={f.write} testId="captable-class-dialog">
      {editing ? (
        <p className={`m-0 text-[12.5px] ${MUTED}`} data-testid="captable-class-kind-locked">
          Kind: <strong className="text-axal-ink dark:text-gray-200">{KIND_WORDS[cls.kind] || cls.kind}</strong>. A class’s kind does not change once it exists.
        </p>
      ) : (
        <div className="flex flex-col gap-1.5" role="radiogroup" aria-label="Kind of class" data-testid="captable-class-kinds">
          <span className={LABEL}>Kind · choose first</span>
          {CLASS_KINDS.map(([k, word, line]) => (
            <button key={k} type="button" role="radio" aria-checked={form.kind === k} className={`${CHIP} ${form.kind === k ? ON : OFF}`}
              onClick={() => setForm((v) => ({ ...v, kind: k }))} data-testid={`captable-class-kind-${k}`}>
              <span className="block font-bold">{word}</span><span className={`block text-[11.5px] ${MUTED}`}>{line}</span>
            </button>
          ))}
          {f.errOn('kind') ? <span role="alert" className={ERR} data-testid="captable-class-kind-error">{f.errOn('kind')}</span> : null}
        </div>
      )}
      {form.kind ? (
        <>
          {editing ? <p className={`m-0 text-[12px] ${MUTED}`} data-testid="captable-class-issued-note">{issuedNote(counts || cls)}</p> : null}
          <Field label="Name" error={f.errOn('name')} testId="captable-class-name">
            <input className={INPUT} value={form.name} maxLength={NAME_MAX} onChange={set('name')} aria-label="Name" placeholder={form.kind === 'preferred' ? 'Series Seed Preferred' : form.kind === 'option_pool' ? '2026 Equity Incentive Plan' : 'Common'} />
          </Field>
          <Field label="Authorized shares" sub="Leave it blank if it is not recorded: it reads Not recorded, never 0." error={f.errOn('authorized')} testId="captable-class-authorized">
            <input className={INPUT} inputMode="numeric" value={form.authorized} onChange={set('authorized')} aria-label="Authorized shares" />
          </Field>
          <Field label={`Price per share (${code})`} sub="Up to six decimals. Leave it blank if it is not recorded." error={f.errOn('price')} testId="captable-class-price">
            <input className={INPUT} inputMode="decimal" value={form.price} onChange={set('price')} aria-label="Price per share" />
          </Field>
          {form.kind === 'preferred' ? (
            <>
              <Field label="Liquidation preference (multiple)" sub="1 is 1×." error={f.errOn('multiple')} testId="captable-class-multiple">
                <input className={INPUT} inputMode="decimal" value={form.multiple} onChange={set('multiple')} aria-label="Liquidation preference" />
              </Field>
              <label className={`flex min-h-[44px] items-center gap-2 text-[12.5px] sm:min-h-0 ${MUTED}`} data-testid="captable-class-participating">
                <input type="checkbox" checked={form.participating} onChange={set('participating')} /> Participating
              </label>
              <Field label="Conversion ratio (to common)" sub="1 converts one preferred share into one common share." error={f.errOn('ratio')} testId="captable-class-ratio">
                <input className={INPUT} inputMode="decimal" value={form.ratio} onChange={set('ratio')} aria-label="Conversion ratio" />
              </Field>
            </>
          ) : null}
          <p className={`m-0 rounded-[9px] border border-dashed border-axal-hairline px-2.5 py-2 text-[12px] ${MUTED} dark:border-gray-700`} data-testid="captable-class-preview">{classPreview(form, code)}</p>
          {editing && built.body ? <p className={`m-0 text-[12px] ${MUTED}`} data-testid="captable-class-changed">{`You are changing: ${built.changed.join(', ')}.`}</p> : null}
          {admin ? <ReasonField value={form.reason} onChange={set('reason')} error={f.errOn('reason')} testId="captable-class-reason" /> : null}
        </>
      ) : null}
    </CapTableDialog>
  );
}

/**
 * The record's currency (RA-53). The classes with a price are listed with Edit, since their price was entered in
 * the old currency; a recorded amount keeps the currency it was recorded in.
 */
export function CurrencyDialog({ projectId, record, admin = false, preset = '', onClose, onDone, onEditClass }) {
  const line = currencyLine(record);
  const [code, setCode] = useState(preset || line.code || '');
  const [reason, setReason] = useState('');
  const f = useFieldWrite(onDone);
  const priced = pricedClasses(record);
  const go = () => {
    const built = currencyBody(code, { admin, reason });
    if (!built.body) { f.local(built.field, built.sentence); return; }
    f.send(() => capTableRecordApi.setCurrency(projectId, built.body.code, built.body.reason));
  };
  return (
    <CapTableDialog title="The record’s currency" sub={admin ? ADMIN_FOOT : 'New amounts are entered in this currency. A recorded amount keeps the currency it was recorded in.'}
      onClose={onClose} action="Set the currency" onAction={go} write={f.write} testId="captable-currency-dialog">
      <p className={`m-0 text-[12.5px] ${MUTED}`} data-testid="captable-currency-now">{line.text}</p>
      <Field label="Currency" sub="A three-letter ISO code, such as USD, EUR, GBP or CAD." error={f.errOn('currency')} testId="captable-currency-code">
        <input className={INPUT} value={code} maxLength={3} autoCapitalize="characters" onChange={(e) => setCode(e.target.value.toUpperCase())} aria-label="Currency" list="captable-currency-codes" />
        <datalist id="captable-currency-codes">{['USD', 'EUR', 'GBP', 'CAD', 'CHF', 'AUD', 'SGD', 'JPY'].map((c) => <option key={c} value={c} />)}</datalist>
      </Field>
      {priced.length ? (
        <div className="flex flex-col gap-1" data-testid="captable-currency-priced">
          <span className={`text-[12px] font-semibold text-axal-ink dark:text-gray-200`}>Each class’s price was entered as a number. Check each one after the change:</span>
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {priced.map((c) => (
              <li key={c.uid} className="flex flex-wrap items-center justify-between gap-2 text-[12.5px]" data-testid="captable-currency-priced-row">
                <span>{c.name} · <span className="font-mono tabular-nums">{textFromMicros(c.price_per_share_micros)}</span> a share</span>
                {onEditClass ? <button type="button" className={LINKBTN} onClick={() => onEditClass(c)} disabled={f.write.busy} data-testid="captable-currency-edit-class">Edit</button> : null}
              </li>
            ))}
          </ul>
        </div>
      ) : <p className={`m-0 text-[12px] ${MUTED}`} data-testid="captable-currency-no-priced">No class has a price recorded, so nothing else changes.</p>}
      {admin ? <ReasonField value={reason} onChange={setReason} error={f.errOn('reason')} testId="captable-currency-reason" /> : null}
    </CapTableDialog>
  );
}
