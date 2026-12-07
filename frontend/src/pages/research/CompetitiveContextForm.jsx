/**
 * D9759 (#9759, canvas D7809-p3, board RCE-01 frames RCE01B and RCE01C, with RCE-09's context states, RCE-11E's phone
 * sheet and RCE-13's keyboard row): create or edit a saved competitive context in a side sheet over the analysis
 * setup (a bottom sheet on a phone), through `researchCompetitiveContextsApi` (D7835).
 *
 * The parent (#7851's picker in `CompetitorAnalysis.jsx`) mounts it while the sheet is open and passes:
 *   context     the context to edit, as the Worker answered it (a list row or a read); omit to create one
 *   contextUid  instead of `context`: the form reads it first (Loading, then Unavailable with Try again)
 *   subject     `{ uid, name }`, the subject company on setup: the directory record "Your product" can name
 *   onSaved     called with the Worker's saved context (its `uid` and `version`) after every successful save
 *   onClose     the sheet's close; asked through the leave guard while there are unsaved changes
 *
 * A save names the version it read. A stale save (409 `context_changed`) keeps every typed word, says so in the
 * Worker's own sentence (`role="alert"`, focus not moved), shows the newer version beside the member's text, and
 * offers "Reload version N": fields the member changed keep their text, the others take version N's (D7176's
 * merge). Any other refusal, or a failed save, keeps the form as typed and shows the Worker's reason; a failed
 * save offers Try again. A PUT replaces the whole context, so the fields this sheet does not draw (the tracked
 * market) are sent back as read.
 */
import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import Sheet from '../../ui/Sheet.jsx';
import { DataState, StateChip } from '../../ui/Honesty.jsx';
import { researchCompetitiveContextsApi } from '../../lib/api/researchCompetitiveContexts.js';

/** The comparison criteria, in the Worker's order and words (`services/researchCompanyFacts.ts`). */
export const CRITERIA = Object.freeze([
  ['product', 'Product'],
  ['capability', 'Capability'],
  ['use_case', 'Use case'],
  ['buyer', 'Buyer'],
  ['customer_segment', 'Customer segment'],
  ['markets_served', 'Markets served'],
  ['business_model', 'Business model'],
  ['delivery_model', 'Delivery model'],
  ['pricing_model', 'Pricing model'],
  ['partner_programme', 'Partner programme'],
  ['integration_listing', 'Integration listing'],
  ['contact_path', 'Contact or application path'],
]);
const CRITERION_LABEL = Object.fromEntries(CRITERIA);
export const criterionLabel = (key) => CRITERION_LABEL[key] || key;

/** Each text field's longest value, as the Worker checks it (`CONTEXT_LIMITS`). */
export const LIMITS = Object.freeze({
  name: 120, product: 200, buyer: 200, customer_segment: 200, customer_problem: 1000, use_case: 1000,
  business_model: 500, delivery_model: 500, purpose: 1000,
});

const TEXT_KEYS = ['name', 'product', 'buyer', 'customer_segment', 'customer_problem', 'use_case', 'business_model', 'delivery_model', 'purpose'];
/** Every key of the draft the member can change, in the order the sheet draws them. */
export const DRAFT_KEYS = ['name', 'productMode', 'product', 'record', 'buyer', 'customer_segment', 'customer_problem', 'use_case',
  'countries', 'business_model', 'delivery_model', 'purpose', 'criteria'];
/** The words a changed key is named by, beside the member's text after a stale save. */
export const KEY_LABELS = {
  name: 'Name', productMode: 'Your product', product: 'Product', record: 'Directory company', buyer: 'Target buyer',
  customer_segment: 'Customer segment', customer_problem: 'Customer problem', use_case: 'Use case', countries: 'Customer countries',
  business_model: 'Business model', delivery_model: 'Delivery model', purpose: 'Purpose of this research', criteria: 'Criteria to compare',
};

/** The form's draft from a saved context, or a blank one naming the subject's record for a new context. */
export function draftFrom(context, subject = null) {
  const c = context || {};
  const record = context
    ? (c.directory_record ? { uid: c.directory_record.uid, name: c.directory_record.name ?? null, state: c.directory_record.state || 'served' } : null)
    : (subject?.uid ? { uid: subject.uid, name: subject.name ?? null, state: 'served' } : null);
  const out = {
    productMode: record && !(context && c.product) ? 'record' : 'typed',
    record,
    countries: Array.isArray(c.customer_countries) ? c.customer_countries.join(', ') : '',
    criteria: Array.isArray(c.criteria) ? c.criteria.filter((k) => CRITERION_LABEL[k]) : [],
    market_slug: c.market_slug ?? null,
  };
  for (const k of TEXT_KEYS) out[k] = c[k] ?? '';
  return out;
}

/** Two-letter codes from what was typed: split on commas and spaces, upper-cased, each once. */
export function countryCodes(text) {
  const out = [];
  for (const part of String(text || '').split(/[\s,;]+/)) {
    const code = part.trim().toUpperCase();
    if (code && !out.includes(code)) out.push(code);
  }
  return out;
}

/** The body the Worker reads (`readContextFields`): every field, an empty one as null; the version is added by the caller. */
export function bodyFrom(draft) {
  const text = (k) => (String(draft[k] ?? '').trim() || null);
  const record = draft.productMode === 'record' && draft.record?.uid ? draft.record.uid : null;
  return {
    name: text('name'),
    product: record ? null : text('product'),
    directory_record_uid: record,
    buyer: text('buyer'),
    customer_segment: text('customer_segment'),
    customer_problem: text('customer_problem'),
    use_case: text('use_case'),
    customer_countries: countryCodes(draft.countries),
    business_model: text('business_model'),
    delivery_model: text('delivery_model'),
    purpose: text('purpose'),
    market_slug: draft.market_slug ?? null,
    criteria: [...(draft.criteria || [])],
  };
}

const norm = (k, v) => {
  if (k === 'record') return v?.uid ?? null;
  if (k === 'criteria') return JSON.stringify(v || []);
  if (k === 'countries') return countryCodes(v).join(',');
  if (k === 'productMode') return v;
  return String(v ?? '').trim();
};
const sameKey = (k, a, b) => norm(k, a?.[k]) === norm(k, b?.[k]);

/** The keys whose value differs between two drafts. */
export function changedKeys(draft, base) {
  return DRAFT_KEYS.filter((k) => !sameKey(k, draft, base));
}

/** Keys the member changed against `was` keep their text; every other key, and the tracked market, take `next`'s. */
export function mergeDraft(draft, was, next) {
  const out = { ...next };
  for (const k of DRAFT_KEYS) if (!sameKey(k, draft, was)) out[k] = draft[k];
  return out;
}

/** The list with the item at `from` moved to `to`, both clamped. */
export function moveItem(list, from, to) {
  const out = [...list];
  const at = Math.max(0, Math.min(out.length - 1, to));
  const [item] = out.splice(from, 1);
  out.splice(at, 0, item);
  return out;
}

/** What a changed key reads as, for the side-by-side after a stale save. */
function shown(k, d) {
  if (k === 'criteria') return (d.criteria || []).map(criterionLabel).join(', ') || 'None';
  if (k === 'record') return d.record ? (d.record.name || 'A directory company') : 'None';
  if (k === 'productMode') return d.productMode === 'record' ? 'A directory company' : 'Typed';
  if (k === 'countries') return countryCodes(d.countries).join(', ') || 'None';
  return String(d[k] ?? '').trim() || 'None';
}

const input = 'block w-full rounded-lg border border-[#d6d3df] bg-white px-3 py-2 text-[13.5px] text-axal-ink placeholder:text-gray-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-violet-600 max-sm:min-h-[44px] dark:border-gray-600 dark:bg-gray-900 dark:text-gray-100 dark:placeholder:text-gray-400';
const lab = 'mb-1 block text-[12px] font-bold text-gray-800 dark:text-gray-200';
const help = 'mt-1 block text-[11.5px] leading-[1.45] text-gray-600 dark:text-gray-400';
const legend = 'mb-1.5 text-[12px] font-extrabold text-gray-900 dark:text-gray-100';
const btn = 'inline-flex min-h-[36px] items-center justify-center rounded-lg border border-[#d6d3df] bg-white px-3.5 text-[13px] font-bold text-gray-900 hover:bg-gray-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-violet-600 disabled:opacity-50 max-sm:min-h-[44px] dark:border-gray-600 dark:bg-gray-900 dark:text-gray-100 dark:hover:bg-gray-800';
const primary = 'inline-flex min-h-[36px] items-center justify-center rounded-lg bg-violet-700 px-3.5 text-[13px] font-bold text-white hover:bg-violet-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-violet-600 disabled:opacity-60 max-sm:min-h-[44px] dark:bg-violet-600 dark:hover:bg-violet-500';
const small = 'inline-flex h-8 w-8 items-center justify-center rounded-md border border-[#d6d3df] bg-white text-[13px] text-gray-800 hover:bg-gray-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-violet-600 disabled:opacity-40 max-sm:h-11 max-sm:w-11 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-100 dark:hover:bg-gray-800';

function Field({ id, label, value, onChange, limit, required, area, helpText }) {
  const Tag = area ? 'textarea' : 'input';
  return (
    <div className="min-w-0">
      <label htmlFor={id} className={lab}>{label}{required ? <span aria-hidden="true"> *</span> : null}</label>
      <Tag id={id} className={input} value={value} maxLength={limit} rows={area ? 2 : undefined} required={required || undefined}
        aria-required={required || undefined} aria-describedby={helpText ? `${id}-help` : undefined} onChange={(e) => onChange(e.target.value)} />
      {helpText ? <small id={`${id}-help`} className={help}>{helpText}</small> : null}
    </div>
  );
}

export default function CompetitiveContextForm({ context = null, contextUid = null, subject = null, onSaved, onClose, returnFocusTo }) {
  const id = useId();
  const f = (k) => `${id}-${k}`;
  const [load, setLoad] = useState(() => (context || !contextUid ? { state: 'ready' } : { state: 'loading' }));
  const [base, setBase] = useState(context);
  const [draft, setDraft] = useState(() => draftFrom(context, subject));
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const [save, setSave] = useState({ state: 'idle' });
  const [leaving, setLeaving] = useState(false);
  const [lifted, setLifted] = useState(null); // { key, from: [...order] }
  const [announce, setAnnounce] = useState('');
  const [addPick, setAddPick] = useState('');
  const rows = useRef({});
  const focusRow = useRef(null);
  const stayRef = useRef(null);
  const stateRef = useRef(null);

  const read = useCallback(async () => {
    if (!contextUid) return;
    setLoad({ state: 'loading' });
    try {
      const got = await researchCompetitiveContextsApi.read(contextUid);
      setBase(got);
      setDraft(draftFrom(got, subject));
      setLoad({ state: 'ready' });
    } catch (e) {
      setLoad(e?.status === 404 || e?.status === 403 ? { state: 'refused', message: e.message } : { state: 'unavailable' });
    }
  }, [contextUid, subject]);
  useEffect(() => { if (!context && contextUid) read(); }, [context, contextUid, read]);

  useEffect(() => {
    const key = focusRow.current;
    if (key && rows.current[key]) rows.current[key].focus?.();
    focusRow.current = null;
  });
  useEffect(() => { if (leaving) stayRef.current?.focus?.(); }, [leaving]);
  // A refusal is drawn above the fields: bring it into view without moving focus off the member's text.
  useEffect(() => {
    if (['conflict', 'refused', 'failed', 'invalid'].includes(save.state)) stateRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [save.state]);

  const was = draftFrom(base, subject);
  const changes = base || load.state === 'ready' ? changedKeys(draft, was) : [];
  const dirty = changes.length > 0;
  const set = (k) => (v) => setDraft((d) => ({ ...d, [k]: v }));

  const readCurrent = useCallback(async (uid, version) => {
    setSave((s) => ({ ...s, current: null, currentState: 'loading' }));
    try {
      const current = await researchCompetitiveContextsApi.read(uid);
      setSave((s) => (s.state === 'conflict' ? { ...s, current, currentVersion: current.version, currentState: 'ok' } : s));
    } catch {
      setSave((s) => (s.state === 'conflict' ? { ...s, currentVersion: version, currentState: 'unavailable' } : s));
    }
  }, []);

  const submit = async (e) => {
    e?.preventDefault?.();
    if (save.state === 'saving') return;
    const sent = draftRef.current;
    if (!String(sent.name || '').trim()) {
      setSave({ state: 'invalid', message: 'A context needs a name.' });
      return;
    }
    const body = bodyFrom(sent);
    setSave({ state: 'saving' });
    try {
      const saved = base
        ? await researchCompetitiveContextsApi.save(base.uid, { ...body, version: base.version })
        : await researchCompetitiveContextsApi.create(body);
      setBase(saved);
      // Text typed while the save was on its way stays; the rest is what the Worker stored.
      setDraft((now) => mergeDraft(now, sent, draftFrom(saved, subject)));
      setSave({ state: 'saved', version: saved.version });
      onSaved?.(saved);
    } catch (err) {
      const status = Number(err?.status) || 0;
      if (status === 409 && err.code === 'context_changed' && base) {
        const currentVersion = Number(err.data?.current_version) || null;
        setSave({ state: 'conflict', message: err.message, currentVersion, current: null, currentState: 'loading' });
        readCurrent(base.uid, currentVersion);
      } else if (status >= 400 && status < 500) {
        setSave({ state: 'refused', message: err.message, code: err.code || null });
      } else {
        setSave({ state: 'failed', message: status ? err.message : null });
      }
    }
  };

  const reload = () => {
    const next = save.current;
    if (!next) return;
    setDraft((d) => mergeDraft(d, was, draftFrom(next, subject)));
    setBase(next);
    setSave({ state: 'reloaded', version: next.version });
  };

  const copyMine = async () => {
    const d = draftRef.current;
    const text = changedKeys(d, save.current ? draftFrom(save.current, subject) : was).map((k) => `${KEY_LABELS[k]}: ${shown(k, d)}`).join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setSave((s) => ({ ...s, copied: 'yes' }));
    } catch {
      setSave((s) => ({ ...s, copied: 'no' }));
    }
  };

  const requestClose = () => { if (dirty && load.state === 'ready') setLeaving(true); else onClose?.(); };

  // ---- criteria: ordered, by buttons or by Space, the arrow keys and Space (RCE-13) ----
  const crit = draft.criteria;
  const say = (key, at, n) => setAnnounce(`${criterionLabel(key)}, moved to position ${at + 1} of ${n}.`);
  const move = (key, to) => {
    const from = crit.indexOf(key);
    if (from < 0 || to < 0 || to >= crit.length || to === from) return;
    setDraft((d) => ({ ...d, criteria: moveItem(d.criteria, from, to) }));
    focusRow.current = key;
    say(key, to, crit.length);
  };
  const rowKey = (key) => (e) => {
    const at = crit.indexOf(key);
    if (e.key === ' ' || e.key === 'Spacebar') {
      if (e.target !== e.currentTarget) return; // a button inside the row keeps its own Space
      e.preventDefault();
      if (lifted?.key === key) {
        setLifted(null);
        setAnnounce(`${criterionLabel(key)}, dropped at position ${at + 1} of ${crit.length}.`);
      } else {
        setLifted({ key, from: [...crit] });
        setAnnounce(`${criterionLabel(key)} lifted, position ${at + 1} of ${crit.length}. Press the arrow keys to move it, Space to drop it, Escape to cancel.`);
      }
    } else if (lifted?.key === key && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      move(key, at + (e.key === 'ArrowUp' ? -1 : 1));
    } else if (lifted?.key === key && e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      const back = lifted.from.indexOf(key);
      setDraft((d) => ({ ...d, criteria: lifted.from }));
      setLifted(null);
      focusRow.current = key;
      setAnnounce(`${criterionLabel(key)}, move cancelled. Back at position ${back + 1} of ${lifted.from.length}.`);
    }
  };
  const removeCriterion = (key) => {
    setDraft((d) => ({ ...d, criteria: d.criteria.filter((k) => k !== key) }));
    if (lifted?.key === key) setLifted(null);
    setAnnounce(`${criterionLabel(key)} removed.`);
  };
  const addCriterion = () => {
    if (!addPick || crit.includes(addPick)) return;
    setDraft((d) => ({ ...d, criteria: [...d.criteria, addPick] }));
    setAnnounce(`${criterionLabel(addPick)} added at position ${crit.length + 1} of ${crit.length + 1}.`);
    setAddPick('');
  };
  const remaining = CRITERIA.filter(([k]) => !crit.includes(k));

  // ---- what the sheet says around the form ----
  const editing = Boolean(base);
  const title = editing ? `Edit context · ${base.name}` : 'Create a context';
  const sub = editing ? `Version ${base.version} → saves as ${base.version + 1}` : 'Define a buyer and use case once, then reuse it for every run.';
  const record = draft.record || (subject?.uid ? { uid: subject.uid, name: subject.name ?? null, state: 'served' } : null);
  const recordMissing = !record;

  const footer = load.state !== 'ready' ? (
    <div className="flex justify-end"><button type="button" className={btn} onClick={() => onClose?.()}>Close</button></div>
  ) : leaving ? (
    <div role="alert" className="flex flex-wrap items-center gap-2" data-testid="ctx-leave">
      <span className="mr-auto text-[13px] text-gray-900 dark:text-gray-100">
        Leave without saving? {changes.length} {changes.length === 1 ? 'change' : 'changes'} to this context {changes.length === 1 ? 'is' : 'are'} lost.
      </span>
      <button type="button" ref={stayRef} className={primary} onClick={() => setLeaving(false)}>Stay</button>
      <button type="button" className={btn} onClick={() => { setLeaving(false); onClose?.(); }}>Leave</button>
    </div>
  ) : (
    <div className="flex flex-wrap items-center gap-2">
      <span className="mr-auto text-[12px] text-gray-600 dark:text-gray-400">
        {editing ? `Runs already saved keep version ${base.version}.` : 'Saves as version 1.'}
        {dirty ? <> <StateChip kind="partial" label={`Unsaved · ${changes.length} ${changes.length === 1 ? 'change' : 'changes'}`} /></> : null}
      </span>
      <button type="button" className={btn} onClick={requestClose}>Cancel</button>
      {/* Not `disabled` while saving: a disabled button drops focus to the page, and focus stays where the member was. */}
      <button type="submit" form={f('form')} className={primary} aria-disabled={save.state === 'saving' || undefined}>
        {save.state === 'saving' ? 'Saving…' : 'Save context'}
      </button>
    </div>
  );

  return (
    <Sheet
      title={load.state === 'ready' ? title : 'Competitive context'}
      eyebrow="Competitive context"
      sub={load.state === 'ready' ? sub : null}
      width={760}
      phone="sheet"
      testId="ctx-sheet"
      onClose={requestClose}
      onEscape={leaving ? () => setLeaving(false) : requestClose}
      returnFocusTo={returnFocusTo}
      footer={footer}
    >
      {load.state === 'loading' ? (
        <div className="px-5 py-4"><DataState state="loading" size="block" /></div>
      ) : load.state === 'unavailable' ? (
        <div className="px-5 py-4">
          <DataState state="unavailable" size="block" announce="always" reason="This context could not be read, so there is nothing to edit yet."
            claim="This is not a claim that the context is gone." onRetry={read} retryLabel="Try again" />
        </div>
      ) : load.state === 'refused' ? (
        <div className="px-5 py-4">
          <DataState state="refused" size="block" reason={load.message || 'This context cannot be opened.'} />
        </div>
      ) : (
        <form id={f('form')} onSubmit={submit} noValidate aria-label={title} className="flex flex-col gap-4 px-5 py-4" data-testid="ctx-form">
          <div ref={stateRef} className="empty:hidden"><SaveState save={save} onRetry={submit} onReload={reload} onCopy={copyMine} onReread={() => readCurrent(base?.uid, save.currentVersion)}
            draft={draft} subject={subject} /></div>

          <Field id={f('name')} label="Name" required value={draft.name} onChange={set('name')} limit={LIMITS.name}
            helpText="How the picker lists it, e.g. a buyer and a region." />

          <fieldset className="min-w-0">
            <legend className={legend}>Your product</legend>
            <div className="flex flex-wrap gap-2">
              <label className="inline-flex min-h-[36px] items-center gap-2 rounded-lg border border-[#d6d3df] px-3 text-[13px] text-gray-900 has-[:checked]:border-violet-600 has-[:checked]:bg-violet-50 max-sm:min-h-[44px] dark:border-gray-600 dark:text-gray-100 dark:has-[:checked]:border-violet-400 dark:has-[:checked]:bg-violet-500/10">
                <input type="radio" name={f('mode')} value="typed" checked={draft.productMode === 'typed'} onChange={() => set('productMode')('typed')} />
                Typed
              </label>
              <label className="inline-flex min-h-[36px] items-center gap-2 rounded-lg border border-[#d6d3df] px-3 text-[13px] text-gray-900 has-[:checked]:border-violet-600 has-[:checked]:bg-violet-50 max-sm:min-h-[44px] dark:border-gray-600 dark:text-gray-100 dark:has-[:checked]:border-violet-400 dark:has-[:checked]:bg-violet-500/10">
                <input type="radio" name={f('mode')} value="record" checked={draft.productMode === 'record'} disabled={recordMissing}
                  aria-describedby={f('record-help')} onChange={() => setDraft((d) => ({ ...d, productMode: 'record', record: d.record || record }))} />
                A directory company <span aria-hidden="true">▣</span>
              </label>
            </div>
            {draft.productMode === 'record' && record ? (
              <p className="mt-2 rounded-lg border border-[#ececf1] bg-[#f8f7fb] px-3 py-2 text-[13px] text-gray-900 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100" data-testid="ctx-record">
                <span aria-hidden="true">▣ </span>
                {record.state === 'served' && record.name ? <b>{record.name}</b>
                  : record.state === 'unreadable' ? <StateChip kind="unavailable" label="Directory company · Unavailable" />
                    : <StateChip kind="refused" label="Directory company · no longer available to you" />}
              </p>
            ) : (
              <div className="mt-2">
                <Field id={f('product')} label="Product" value={draft.product} onChange={set('product')} limit={LIMITS.product} />
              </div>
            )}
            <small id={f('record-help')} className={help}>
              {recordMissing
                ? 'No directory company is chosen on setup, so this context can name a typed product only.'
                : 'A directory company is linked by its record, never by its name.'}
            </small>
          </fieldset>

          <fieldset className="grid min-w-0 gap-3 sm:grid-cols-2">
            <legend className={legend}>Target buyer and segment</legend>
            <Field id={f('buyer')} label="Target buyer" value={draft.buyer} onChange={set('buyer')} limit={LIMITS.buyer} />
            <Field id={f('segment')} label="Customer segment" value={draft.customer_segment} onChange={set('customer_segment')} limit={LIMITS.customer_segment} />
          </fieldset>

          <fieldset className="grid min-w-0 gap-3 sm:grid-cols-2">
            <legend className={legend}>Customer problem and use case</legend>
            <Field id={f('problem')} label="Customer problem" area value={draft.customer_problem} onChange={set('customer_problem')} limit={LIMITS.customer_problem} />
            <Field id={f('usecase')} label="Use case" area value={draft.use_case} onChange={set('use_case')} limit={LIMITS.use_case} />
          </fieldset>

          <Field id={f('countries')} label="Geography · customer countries" value={draft.countries} onChange={set('countries')}
            helpText="Where the buyers are: two-letter country codes, separated by commas, such as SE, NO, FI." />

          <fieldset className="grid min-w-0 gap-3 sm:grid-cols-2">
            <legend className={legend}>Business and delivery model</legend>
            <Field id={f('business')} label="Business model" value={draft.business_model} onChange={set('business_model')} limit={LIMITS.business_model} />
            <Field id={f('delivery')} label="Delivery model" value={draft.delivery_model} onChange={set('delivery_model')} limit={LIMITS.delivery_model} />
          </fieldset>

          <Field id={f('purpose')} label="Purpose of this research" area value={draft.purpose} onChange={set('purpose')} limit={LIMITS.purpose} />

          <section aria-labelledby={f('crit-h')} className="rounded-xl border border-[#ececf1] p-3 dark:border-gray-700">
            <div className="flex items-baseline justify-between gap-2">
              <h3 id={f('crit-h')} className="m-0 text-[13.5px] font-extrabold text-gray-900 dark:text-gray-100">Criteria to compare</h3>
              <small className="text-[11.5px] text-gray-600 dark:text-gray-400">{crit.length} of {CRITERIA.length} · ordered</small>
            </div>
            <p id={f('crit-help')} className={help}>Focus a row and press Space, then the arrow keys, then Space; Escape cancels. The buttons do the same.</p>
            {crit.length ? (
              <ol className="mt-2 flex flex-col gap-1.5" aria-describedby={f('crit-help')}>
                {crit.map((key, i) => (
                  <li key={key} ref={(n) => { rows.current[key] = n; }} tabIndex={0} onKeyDown={rowKey(key)}
                    aria-label={`${criterionLabel(key)}, position ${i + 1} of ${crit.length}${lifted?.key === key ? ', lifted' : ''}`}
                    data-lifted={lifted?.key === key ? 'true' : undefined}
                    className={`flex items-center gap-2 rounded-lg border px-2 py-1.5 text-[13px] text-gray-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-violet-600 dark:text-gray-100 ${lifted?.key === key ? 'border-violet-600 bg-violet-50 dark:border-violet-400 dark:bg-violet-500/10' : 'border-[#ececf1] bg-white dark:border-gray-700 dark:bg-gray-900'}`}>
                    <span className="inline-flex h-6 w-6 flex-none items-center justify-center rounded-md bg-gray-100 text-[11px] font-extrabold dark:bg-gray-800" aria-hidden="true">{i + 1}</span>
                    <span className="min-w-0 flex-1">{criterionLabel(key)}{lifted?.key === key ? <span className="ml-1.5 text-[11px] font-bold text-violet-700 dark:text-violet-300">lifted · ↑↓ moves</span> : null}</span>
                    <button type="button" className={small} aria-label={`Move ${criterionLabel(key)} up`} disabled={i === 0} onClick={() => move(key, i - 1)}>↑</button>
                    <button type="button" className={small} aria-label={`Move ${criterionLabel(key)} down`} disabled={i === crit.length - 1} onClick={() => move(key, i + 1)}>↓</button>
                    <button type="button" className={small} aria-label={`Remove ${criterionLabel(key)}`} onClick={() => removeCriterion(key)}>✕</button>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="mt-2 text-[12.5px] text-gray-600 dark:text-gray-400" data-testid="ctx-no-criteria">None chosen. A run from this context then reads Criteria: Not recorded.</p>
            )}
            {remaining.length ? (
              <div className="mt-3 flex flex-wrap items-end gap-2">
                <div className="min-w-0 flex-1">
                  <label htmlFor={f('add')} className={lab}>Add a criterion</label>
                  <select id={f('add')} className={input} value={addPick} onChange={(e) => setAddPick(e.target.value)}>
                    <option value="">Choose a criterion</option>
                    {remaining.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
                  </select>
                </div>
                <button type="button" className={btn} onClick={addCriterion} disabled={!addPick}>Add criterion</button>
              </div>
            ) : null}
            <p className={help}>No fit score, rank or weight: each criterion reads Supported with its sources, or Unknown.</p>
            <p role="status" aria-live="polite" className="sr-only" data-testid="ctx-announce">{announce}</p>
          </section>
        </form>
      )}
    </Sheet>
  );
}

/** The save's state above the fields: saved, refused, failed with Try again, or changed elsewhere (RCE-01C, RCE-09). */
function SaveState({ save, onRetry, onReload, onCopy, onReread, draft, subject }) {
  if (save.state === 'saved') {
    return <p role="status" className="m-0 text-[12.5px] font-bold text-emerald-800 dark:text-emerald-300" data-testid="ctx-saved">Saved as version {save.version}.</p>;
  }
  if (save.state === 'reloaded') {
    return (
      <p role="status" className="m-0 text-[12.5px] text-gray-800 dark:text-gray-200" data-testid="ctx-reloaded">
        Version {save.version} loaded. Your changes are kept; the fields you did not change now read version {save.version}. Save context saves them as version {save.version + 1}.
      </p>
    );
  }
  if (save.state === 'invalid') {
    return <p role="alert" className="m-0 text-[12.5px] font-bold text-red-800 dark:text-red-300" data-testid="ctx-invalid">{save.message}</p>;
  }
  if (save.state === 'refused') {
    return (
      <div role="alert" className="flex flex-col gap-1 rounded-lg border border-gray-900 bg-gray-50 px-3 py-2.5 text-[12.5px] text-gray-900 dark:border-gray-100 dark:bg-gray-800 dark:text-gray-100" data-testid="ctx-refused">
        <span><StateChip kind="refused" label="Not saved" /></span>
        <span>The Worker returned: “{save.message}” What you typed is kept in the form.</span>
      </div>
    );
  }
  if (save.state === 'failed') {
    return (
      <div role="alert" className="flex flex-col gap-1 rounded-lg border-[1.5px] border-dashed border-gray-400 bg-white px-3 py-2.5 text-[12.5px] text-gray-900 dark:border-gray-500 dark:bg-gray-900 dark:text-gray-100" data-testid="ctx-failed">
        <span><StateChip kind="unavailable" label="Not saved" /></span>
        <span>The context was not saved. What you typed is kept in the form.{' '}
          {save.message ? <>The Worker returned: “{save.message}”</> : 'The connection failed before the Worker answered.'}</span>
        <span><button type="button" className={btn} onClick={() => onRetry()}>Try again</button></span>
      </div>
    );
  }
  if (save.state !== 'conflict') return null;
  const n = save.currentVersion;
  const theirs = save.current ? draftFrom(save.current, subject) : null;
  const differ = theirs ? changedKeys(draft, theirs) : [];
  return (
    <div className="flex flex-col gap-2" data-testid="ctx-conflict">
      <div role="alert" className="flex flex-col gap-1 rounded-lg border border-gray-900 bg-gray-50 px-3 py-2.5 text-[12.5px] text-gray-900 dark:border-gray-100 dark:bg-gray-800 dark:text-gray-100">
        <b>Not saved. This context changed since you opened it.</b>
        <span>The Worker returned: “{save.message}” Nothing you typed was lost.</span>
      </div>
      {save.currentState === 'loading' ? <DataState state="loading" size="block" /> : null}
      {save.currentState === 'unavailable' ? (
        <DataState state="unavailable" size="block" announce="after-action" reason={`Version ${n ?? 'the newer one'} could not be read, so it cannot be shown beside your text.`}
          claim="Your text is still in the form." onRetry={onReread} retryLabel="Try again" />
      ) : null}
      {theirs && differ.length ? (
        <dl className="m-0 grid gap-2 sm:grid-cols-2" data-testid="ctx-compare">
          {differ.map((k) => (
            <React.Fragment key={k}>
              <div className="min-w-0 rounded-lg border-2 border-violet-600 px-3 py-2 dark:border-violet-400">
                <dt className="text-[11.5px] font-bold text-gray-700 dark:text-gray-300">{KEY_LABELS[k]} · your text, not saved</dt>
                <dd className="m-0 break-words text-[13px] text-gray-900 dark:text-gray-100">{shown(k, draft)}</dd>
              </div>
              <div className="min-w-0 rounded-lg border border-[#ececf1] bg-[#f8f7fb] px-3 py-2 dark:border-gray-700 dark:bg-gray-900">
                <dt className="text-[11.5px] font-bold text-gray-700 dark:text-gray-300">{KEY_LABELS[k]} · version {n}</dt>
                <dd className="m-0 break-words text-[13px] text-gray-700 dark:text-gray-300">{shown(k, theirs)}</dd>
              </div>
            </React.Fragment>
          ))}
        </dl>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={btn} onClick={onCopy}>Copy my text</button>
        {theirs ? <button type="button" className={primary} onClick={onReload}>Reload version {n}</button> : null}
        {save.copied === 'yes' ? <span role="status" className="text-[12px] text-gray-700 dark:text-gray-300">Copied.</span> : null}
        {save.copied === 'no' ? <span role="status" className="text-[12px] text-gray-700 dark:text-gray-300">Not copied: this browser did not allow it. Your text is still in the form.</span> : null}
      </div>
      <p className={help}>Reload keeps every field you changed and takes version {n ?? 'N'}’s text for the rest; Save context then saves both.</p>
    </div>
  );
}
