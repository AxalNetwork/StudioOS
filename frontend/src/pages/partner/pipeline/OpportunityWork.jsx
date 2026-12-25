/**
 * D10640 part 11 (#10640, COR-07) — what the shared opportunity sheet says first: five dated states, the owner and next
 * action, and the hand-off of a signed scope to Delivery. Each control keeps a record. None of them writes to the client.
 */
import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { partnerOpportunitiesApi as api } from '../../../lib/api/partnerOpportunities.js';
import { firmCan } from '../../../lib/firmLimits.js';
import { DataState, StateChip } from '../../../ui/Honesty.jsx';
import GrowOpportunityForm from '../../founder/GrowOpportunityForm.jsx';
import { BODY, CARD, Cell, ERROR, Fact, FACTS, HINT, INPUT, LABEL, MUTED, PLAIN, PRIMARY, Section } from '../../founder/GrowOpportunityParts.jsx';
import { FIVE } from '../../founder/growOpportunityDetailModel.js';
import { day } from '../../founder/growOpportunitiesModel.js';
import { FirmLimitLine } from '../FirmLimits.jsx';
import { HANDOFF_MAX, handOffLabel, peopleOptions, rowOf, suggestItems, workForm } from './partnerOpportunitiesModel.js';

/** The list a person checks before it becomes rows in Delivery. A refusal keeps it and moves to the line it is about. */
export function HandOffForm({ scope, version, people, onSend, onCancel, onReload }) {
  const next = useRef(0);
  const line = (title) => ({ key: next.current++, title, due_on: '' });
  const [items, setItems] = useState(() => { const list = suggestItems(scope); return (list.length ? list : ['']).map(line); });
  const [delivers, setDelivers] = useState('');
  const [starts, setStarts] = useState('');
  const [failed, setFailed] = useState(null);
  const [busy, setBusy] = useState(false);
  const id = useId(), box = useRef(null);
  useEffect(() => { box.current?.querySelector?.('input')?.focus?.(); }, []);
  useEffect(() => { if (failed?.field) box.current?.querySelector?.(`[name="${failed.field}"]`)?.focus?.(); }, [failed]);
  const change = (key, over) => setItems((all) => all.map((x) => (x.key === key ? { ...x, ...over } : x)));
  // What was wrong is no longer said once that field is changed.
  const field = (name, set) => ({ name, onChange: (e) => { if (failed?.field === name) setFailed(null); set(e.target.value); }, className: INPUT, 'aria-invalid': failed?.field === name || undefined, 'aria-describedby': failed?.field === name ? `${id}-error` : undefined });
  const submit = async (e) => {
    e.preventDefault();
    const blank = items.findIndex((x) => !x.title.trim());
    if (blank >= 0) { setFailed({ field: `items.${blank}.title`, message: 'Name this deliverable, or remove its line.' }); return; }
    if (!delivers) { setFailed({ field: 'delivers_user_id', message: 'Choose who must deliver.' }); return; }
    setBusy(true); setFailed(null);
    try { await onSend({ delivers_user_id: Number(delivers), starts_on: starts || null, items: items.map((x) => ({ title: x.title.trim(), due_on: x.due_on || null })) }); } catch (cause) {
      setBusy(false);
      setFailed({ field: cause?.field || null, message: cause?.message || 'This could not be handed off.', stale: cause?.status === 409 && !cause?.field });
    }
  };
  return <form ref={box} onSubmit={submit} noValidate aria-label="Hand off to Delivery" data-testid="handoff-form" className="grid gap-3 rounded-xl border border-violet-300 bg-violet-50/40 p-4 dark:border-violet-800 dark:bg-violet-950/20">
    <p className={HINT}>Check this list against the signed scope. Each line becomes one deliverable in Delivery, marked Not sent.</p>
    {scope && <details open><summary className={`min-h-[24px] cursor-pointer ${LABEL}`}>Signed scope, version {version}</summary><p className={`${BODY} mt-1 whitespace-pre-line`}>{scope}</p></details>}
    <ol className="m-0 grid list-none gap-3 p-0">{items.map((x, i) => <li key={x.key} className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_150px_auto] sm:items-end">
      <label className={LABEL}>Deliverable {i + 1}<input value={x.title} maxLength={200} {...field(`items.${i}.title`, (v) => change(x.key, { title: v }))} /></label>
      <label className={LABEL}>Due<input type="date" value={x.due_on} aria-label={`Due date of deliverable ${i + 1}`} {...field(`items.${i}.due_on`, (v) => change(x.key, { due_on: v }))} /></label>
      <button type="button" className={PLAIN} disabled={items.length === 1} aria-label={`Remove deliverable ${i + 1}`} onClick={() => { setFailed(null); setItems(items.filter((y) => y.key !== x.key)); }}>Remove</button>
    </li>)}</ol>
    {items.length < HANDOFF_MAX && <div><button type="button" className={PLAIN} onClick={() => setItems([...items, line('')])}>Add a line</button></div>}
    <label className={LABEL}>Who must deliver<select value={delivers} {...field('delivers_user_id', setDelivers)}>{peopleOptions(people, 'Choose someone').map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}</select></label>
    <label className={LABEL}>Delivery starts<input type="date" value={starts} {...field('starts_on', setStarts)} /></label>
    <p className={HINT}>No message goes to the client. Your colleagues see these in Delivery.</p>
    {failed && <div role="alert" className="grid justify-items-start gap-2"><p id={`${id}-error`} className={ERROR}>{failed.message}</p>{failed.stale && <button type="button" className={PLAIN} onClick={() => { setFailed(null); onReload(); }}>Show the current record</button>}</div>}
    <div className="flex flex-wrap gap-2 max-sm:[&>button]:flex-1"><button type="submit" className={PRIMARY} disabled={busy}>{busy ? 'Handing off' : handOffLabel(items.length)}</button><button type="button" className={PLAIN} disabled={busy} onClick={onCancel}>Cancel</button></div>
  </form>;
}

export default function OpportunityWork({ needId, onChanged = () => {}, onRead = () => {} }) {
  const [read, setRead] = useState({ data: null, busy: true, error: null });
  const [form, setForm] = useState(null);
  const [said, setSaid] = useState('');
  const turn = useRef(0), status = useRef(null), told = useRef(onRead);
  told.current = onRead;
  const load = useCallback(async () => {
    const mine = ++turn.current;
    setRead((r) => ({ ...r, busy: true }));
    try {
      const data = await api.read(needId);
      if (mine === turn.current) { setRead({ data, at: new Date(), busy: false, error: null }); told.current(data.opportunity); }
      return true;
    } catch (e) {
      if (mine === turn.current) setRead((r) => ({ ...r, busy: false, error: { status: e?.status, why: e?.status >= 400 && e.status < 500 ? e.message : null } }));
      return false;
    }
  }, [needId]);
  useEffect(() => { setRead({ data: null, busy: true, error: null }); setForm(null); setSaid(''); load(); return () => { turn.current += 1; }; }, [load]);
  useEffect(() => { if (said) status.current?.focus?.(); }, [said]);

  const d = read.data, o = d?.opportunity;
  // A lead this firm passed on after the client closed it, or another company's record, has nothing to work here.
  if (!d && read.error?.status === 404) return null;
  const cells = o && rowOf(o);
  /** Every write answers with the record it left, so the page shows that one. */
  const wrote = (data, what) => { turn.current += 1; setRead({ data, at: new Date(), busy: false, error: null }); setForm(null); setSaid(what); onChanged(); };
  const shut = () => { setForm(null); setSaid('Nothing was changed.'); };
  const reload = async () => { if (await load()) setSaid('This is the current record. What you typed is still in the form.'); };
  const signed = o?.scope.state === 'signed';
  return <div className="grid gap-3" data-testid="opportunity-work" aria-busy={read.busy || undefined}>
    <p ref={status} role="status" tabIndex={-1} className={said ? `${CARD} m-0 px-4 py-2 text-[12.5px] text-axal-ink outline-none dark:text-gray-100` : 'sr-only'} data-testid="opportunity-work-said">{said}</p>
    {!d && (read.error ? <DataState size="block" state="unavailable" what="The owner and next action" reason={read.error.why || undefined} onRetry={load} /> : <DataState size="block" state="loading" what="The owner and next action" />)}
    {d && <>
      <FirmLimitLine limited={d.limited} />
      {read.error && <div role="alert" className={`${CARD} flex flex-wrap items-center gap-2 px-4 py-2 ${BODY}`} data-testid="opportunity-work-stale"><StateChip kind="stale" label={`Read at ${read.at.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`} /><span>This could not be read again, so it may have changed since.</span><button type="button" className={PLAIN} onClick={load}>Read again</button></div>}
      <dl className="m-0 grid grid-cols-2 gap-2 sm:grid-cols-3">{FIVE.map(([key, label]) => <div key={key} className={`${CARD} min-w-0 p-3 text-[12.5px] leading-snug text-axal-ink dark:text-gray-100`} data-testid={`opportunity-state-${key}`}><dt className="mb-1.5 text-[10px] font-extrabold uppercase tracking-[.06em] text-axal-muted dark:text-gray-400">{label}</dt><dd className="m-0 break-words"><Cell cell={cells[key]} /></dd></div>)}</dl>
      <Section id="opportunity-owner" title="Owner and next action">
        <dl className={FACTS}><Fact label="Owner" cell={o.owner ? { text: cells.owner } : { chip: { tone: 'unrecorded', glyph: '○', word: 'No owner' } }} /><Fact label="Next action" cell={cells.next} /><Fact label="Buyer criterion" cell={cells.criterion} /><Fact label="Qualified" cell={o.qualified_on ? { text: day(o.qualified_on) } : { text: 'Not yet', quiet: true }} /></dl>
        {d.closed && <p className={`m-0 ${MUTED}`}>{d.closed}</p>}
        {form?.at === 'work' ? <GrowOpportunityForm form={form.shape} testId="opportunity-work-form" onCancel={shut} onReload={reload} onSave={async (v) => wrote(await api.save(needId, { ...form.shape.body(v), revision: o.revision }), form.shape.done)} />
          : !d.closed && firmCan(d.limited, 'next_action') && <div><button type="button" className={PLAIN} onClick={() => { setSaid(''); setForm({ at: 'work', shape: workForm(o, d.people) }); }}>{o.uid ? 'Change' : 'Record owner and next action'}</button></div>}
      </Section>
      {signed && <Section id="opportunity-handoff" title="Hand off to Delivery">
        {o.handed_off ? <p className={BODY}>Handed off on {day(o.handed_off.on)}{o.handed_off.by && ` by ${o.handed_off.by}`}.{o.handed_off.starts_on && ` Delivery starts ${day(o.handed_off.starts_on)}.`}</p>
          : d.handoff ? <p className={`m-0 ${MUTED}`}>{d.handoff}</p>
            : form?.at === 'handoff' ? <HandOffForm scope={d.scope_text} version={o.scope.version} people={d.people} onCancel={shut} onReload={reload}
              onSend={async (body) => { const r = await api.handOff(needId, { ...body, revision: o.revision }); wrote(r, `${r.added} ${r.added === 1 ? 'deliverable' : 'deliverables'} added to Delivery as Not sent. No message went to the client.`); }} />
              : <><p className={`m-0 ${MUTED}`}>The signed scope becomes deliverables in Delivery. This can be done once.</p><div><button type="button" className={PRIMARY} onClick={() => { setSaid(''); setForm({ at: 'handoff' }); }}>Hand off to Delivery</button></div></>}
        {d.deliverables.length > 0 && <div><Link className={PLAIN} to={`/delivery/deliverables?${new URLSearchParams({ engagement: o.engagement_uid, view: 'all' })}`}>Open in Delivery</Link></div>}
      </Section>}
    </>}
  </div>;
}
