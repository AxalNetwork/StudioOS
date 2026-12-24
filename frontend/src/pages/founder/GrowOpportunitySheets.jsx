/** D10640 part 7 (#10640) — add one opportunity, or import a CSV file of them (COR-01, COR-19). Neither sends a message. */
import { useEffect, useId, useRef, useState } from 'react';
import Sheet from '../../ui/Sheet.jsx';
import { IMPORT_FIELDS, importRowsOf, readFile, runImport, STAGE_WORDS } from './growOpportunitiesModel.js';

const BTN = 'inline-flex min-h-[44px] items-center justify-center rounded-lg border px-3.5 text-[13px] font-bold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-500 disabled:opacity-60';
export const PLAIN = `${BTN} border-axal-hairline bg-white text-axal-ink dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100`;
export const PRIMARY = `${BTN} border-violet-700 bg-violet-700 text-white dark:border-violet-600 dark:bg-violet-600`;
const INPUT = 'mt-1 block min-h-[44px] w-full rounded-lg border border-gray-400 bg-white px-3 text-[14px] text-axal-ink aria-[invalid=true]:border-red-700 dark:border-gray-500 dark:bg-gray-900 dark:text-gray-100 dark:aria-[invalid=true]:border-red-400';
const LABEL = 'block text-[12.5px] font-bold text-axal-ink dark:text-gray-100';
const HINT = 'm-0 text-[12px] text-axal-muted dark:text-gray-400';
const ERROR = 'm-0 text-[12.5px] font-bold text-red-800 dark:text-red-300';

const TEXTS = [['name', 'Customer', 160], ['contact_name', 'Contact name', 160], ['contact_email', 'Contact email', 200], ['next_action', 'Next action', 300]];
const BLANK = { name: '', contact_name: '', contact_email: '', stage: 'lead', owner_user_id: '', next_action: '', next_action_on: '', buyer_criterion: '' };

export function AddOpportunitySheet({ members, onAdd, onClose }) {
  const [form, setForm] = useState(BLANK);
  const [failed, setFailed] = useState(null);
  const [busy, setBusy] = useState(false);
  const id = useId(), box = useRef(null);
  const set = (key) => (e) => setForm({ ...form, [key]: e.target.value });
  const field = (key) => ({ id: `${id}-${key}`, name: key, value: form[key], onChange: set(key), className: INPUT, 'aria-invalid': failed?.field === key || undefined, 'aria-describedby': failed?.field === key ? `${id}-error` : undefined });
  useEffect(() => { if (failed?.field) box.current?.querySelector?.(`[name="${failed.field}"]`)?.focus?.(); }, [failed]);
  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    if (!form.name.trim()) { setFailed({ field: 'name', message: 'Name the customer.' }); return; }
    setBusy(true); setFailed(null);
    // Only what was filled in is sent; an empty box is not a recorded value.
    try { await onAdd(Object.fromEntries(Object.entries(form).filter(([, v]) => v.trim()).map(([k, v]) => [k, k === 'owner_user_id' ? Number(v) : v]))); } catch (cause) {
      setFailed({ field: cause?.field || null, message: cause?.message || 'This could not be saved.' }); setBusy(false);
    }
  };
  return <Sheet title="Add opportunity" sub="Nothing is sent to the customer." width={520} onClose={onClose} testId="opportunity-add-sheet"
    footer={<div className="flex justify-end gap-2"><button type="button" className={PLAIN} onClick={onClose}>Cancel</button><button type="submit" form={`${id}-form`} className={PRIMARY} disabled={busy}>{busy ? 'Adding' : 'Add opportunity'}</button></div>}>
    <form id={`${id}-form`} ref={box} onSubmit={submit} noValidate className="grid gap-3.5 p-5">
      {TEXTS.slice(0, 3).map(([key, label, max]) => <label key={key} className={LABEL}>{label}{key === 'name' ? ' (required)' : ''}<input type={key === 'contact_email' ? 'email' : 'text'} maxLength={max} required={key === 'name'} {...field(key)} /></label>)}
      <label className={LABEL}>Stage<select {...field('stage')}>{['lead', 'qualified', 'paid_pilot', 'customer'].map((s) => <option key={s} value={s}>{STAGE_WORDS[s]}</option>)}</select></label>
      <p className={HINT}>Every stage after Lead needs an owner, a next action, a date and the buyer’s criterion.</p>
      <label className={LABEL}>Owner<select {...field('owner_user_id')}><option value="">No owner yet</option>{members.map((m) => <option key={m.user_id} value={m.user_id}>{m.name || 'Unnamed member'}</option>)}</select></label>
      <label className={LABEL}>{TEXTS[3][1]}<input type="text" maxLength={TEXTS[3][2]} {...field('next_action')} /></label>
      <label className={LABEL}>Next action date<input type="date" {...field('next_action_on')} /></label>
      <label className={LABEL}>Buyer criterion<input type="text" maxLength={300} {...field('buyer_criterion')} /></label>
      <p className={HINT}>What the buyer said must be true for them to buy.</p>
      {failed && <p id={`${id}-error`} role="alert" className={ERROR}>{failed.message}</p>}
    </form>
  </Sheet>;
}

export function ImportOpportunitiesSheet({ send, onDone, onClose }) {
  const [file, setFile] = useState(null);
  const [columns, setColumns] = useState({});
  const [error, setError] = useState('');
  const [sent, setSent] = useState(null);
  const busy = sent != null;
  const choose = async (e) => {
    const picked = e.target.files?.[0];
    setFile(null); setError('');
    if (!picked) return;
    try {
      const r = readFile(await picked.text());
      if (r.error) { setError(r.error); return; }
      setFile({ name: picked.name, headers: r.headers, rows: r.rows }); setColumns(r.columns);
    } catch { setError('This file could not be read.'); }
  };
  const run = async () => {
    if (columns.name == null) { setError('Choose the column that holds the customer’s name.'); return; }
    setError(''); setSent(0);
    onDone({ file: file.name, ...await runImport(importRowsOf(file.rows, columns), send, setSent) });
  };
  // Closing mid-import would hide what it did, so the sheet stays until it ends.
  const close = () => { if (!busy) onClose(); };
  return <Sheet title="Import opportunities" sub="A repeated customer is merged, not added twice. No messages are sent." width={560} onClose={close} testId="opportunity-import-sheet"
    footer={<div className="flex justify-end gap-2"><button type="button" className={PLAIN} disabled={busy} onClick={close}>Cancel</button><button type="button" className={PRIMARY} disabled={!file || busy} onClick={run}>{busy ? 'Importing' : file ? `Import ${file.rows.length} ${file.rows.length === 1 ? 'row' : 'rows'}` : 'Import'}</button></div>}>
    <div className="grid gap-3.5 p-5">
      <label className={LABEL}>CSV file<input type="file" accept=".csv,text/csv" disabled={busy} onChange={choose} className={`${INPUT} py-2.5`} data-testid="opportunity-import-file" /></label>
      <p className={HINT}>The first line names the columns. Write dates as 2026-12-22, or month first as 12/22/2026.</p>
      {file && <fieldset className="m-0 grid gap-3 border-0 p-0" disabled={busy}>
        <legend className={`${LABEL} mb-2`}>Which column holds what</legend>
        {IMPORT_FIELDS.map((f) => <label key={f.key} className={LABEL}>{f.label}{f.required ? ' (required)' : ''}<select className={INPUT} name={`column-${f.key}`} value={columns[f.key] ?? ''} onChange={(e) => setColumns({ ...columns, [f.key]: e.target.value === '' ? null : Number(e.target.value) })}>
          <option value="">Not in this file</option>{file.headers.map((h, i) => <option key={i} value={i}>{String(h).trim() || `Column ${i + 1}`}</option>)}</select></label>)}
        <p className={HINT}>Each new customer starts as a lead. A row that matches one you have only fills in what is blank there.</p>
      </fieldset>}
      {busy && <p role="status" className={HINT}>{sent} of {file.rows.length} rows read</p>}
      {error && <p role="alert" className={ERROR}>{error}</p>}
    </div>
  </Sheet>;
}
