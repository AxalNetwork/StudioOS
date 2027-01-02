// D10645 part 3 (#10645), boards EVD-02, EVD-07, EVD-11 and EVD-17: the decision brief, a sheet over Upcoming (owner
// question 4, option A) and a page on a phone. Save draft keeps it; Record decision saves it first and then records one of
// four choices, after which what was compared cannot be changed.
import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Sheet, Unreadable, actionGhost, actionPrimary } from '../../ui';
import { CURRENCY_CODES } from '../../lib/money';
import { viewerZone } from './MyEventsCard';
import { EYEBROW, FIELD, HELD, INK, LINK, Labelled, MUTED, NotRecorded, OnlyYou, StateChip, useOwn } from './EventBriefParts';
import {
  CHOICES, LEVELS, RESOLVES, againWords, bodyOf, choiceLabel, dateBodyOf, dateChip, daysWords, decisionChip, decisionHold, formOf, moneyWords, rebaseForm, viewHref, whenWords,
} from './eventBriefModel';

const BOX = 'flex min-w-0 flex-col gap-2 rounded-[10px] border border-axal-hairline p-3.5 dark:border-gray-800';
const level = (k) => LEVELS.find((x) => x.key === k);
const LevelChip = ({ value }) => (level(value) ? <StateChip glyph={level(value).glyph} label={level(value).label} tone={level(value).tone} /> : <NotRecorded />);
const words = (list, k) => list.find((x) => x.key === k)?.label;
const NA = () => <StateChip glyph="–" label="Not applicable" tone="none" />;

/** One option's cost, time and answers: fields while the brief is open, words once it is decided. */
function OptionFields({ k, f, set, currency }) {
  const o = f.options[k], put = (name) => (e) => set((x) => ({ ...x, options: { ...x.options, [k]: { ...x.options[k], [name]: e.target.value } } }));
  const name = choiceLabel(k);
  return (
    <div className="flex flex-col gap-2">
      {k === 'decline' ? <span className={`text-[12.5px] ${MUTED}`}>No: the alternative carries the question. Its cost and time go here.</span> : (<>
        <select aria-label={`${name}: resolves the primary question`} value={o.resolves} onChange={put('resolves')} className={FIELD}><option value="">Resolves it?</option>{RESOLVES.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}</select>
        <select aria-label={`${name}: access confidence`} value={o.access} onChange={put('access')} className={FIELD}><option value="">Access?</option>{LEVELS.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}</select>
      </>)}
      <input aria-label={`${name}: money${currency ? ` in ${currency}` : ''}`} inputMode="decimal" placeholder={`Money${currency ? ` · ${currency}` : ''}`} value={o.money} onChange={put('money')} className={FIELD} />
      <input aria-label={`${name}: your time in days`} type="number" min="0" max="365" step="0.25" placeholder="Days" value={o.days} onChange={put('days')} className={FIELD} />
      <input aria-label={`${name}: note`} maxLength={300} placeholder="What it includes" value={o.note} onChange={put('note')} className={FIELD} />
    </div>
  );
}

function OptionWords({ k, brief }) {
  const o = brief.options?.[k] ?? {};
  return (
    <dl className={`m-0 flex flex-col gap-1.5 text-[12.5px] ${INK}`}>
      <div><dt className={EYEBROW}>Resolves it</dt><dd className="m-0">{k === 'decline' ? 'No · the alternative carries it' : words(RESOLVES, o.resolves) ?? <NotRecorded />}</dd></div>
      <div><dt className={EYEBROW}>Access</dt><dd className="m-0">{k === 'decline' ? <NA /> : <LevelChip value={o.access} />}</dd></div>
      <div><dt className={EYEBROW}>Money</dt><dd className="m-0 font-mono">{moneyWords(o, brief.currency) ?? <NotRecorded />}</dd></div>
      <div><dt className={EYEBROW}>Your time</dt><dd className="m-0 font-mono">{daysWords(o.days) ?? <NotRecorded />}</dd></div>
      {o.note ? <div><dt className={EYEBROW}>Includes</dt><dd className="m-0">{o.note}</dd></div> : null}
    </dl>
  );
}

/** Where the date comes from. A StudioOS event is its own source, so nothing is typed for it. */
function DateBox({ brief, linked, f, set, onSave = null, busy = false }) {
  const put = (name) => (e) => set((x) => ({ ...x, [name]: e.target.value }));
  const url = brief?.date?.source?.url;
  return (
    <section className={BOX} aria-label="Official date source">
      <span className={EYEBROW}>Official date source</span>
      {brief ? <StateChip {...dateChip(brief)} testId="event-sheet-date" /> : null}
      {url ? <a className={`${LINK} break-all text-[12px]`} href={url} target="_blank" rel="noreferrer noopener">{url}</a> : null}
      {linked ? <p className={`m-0 text-[12.5px] ${MUTED}`}>This is a StudioOS event, so its own page sets the date. A new time or a cancellation shows here.</p> : (
        <details open={!brief}>
          <summary className={`cursor-pointer text-[12.5px] font-bold ${INK}`}>{brief ? 'Update the date' : 'When is it?'}</summary>
          <div className="mt-2 flex flex-col gap-2.5">
            <Labelled label="Where is the date from?">{(id) => <select id={id} value={f.source} onChange={put('source')} className={FIELD}><option value="">No source yet</option><option value="official">The organiser’s official page</option><option value="announcement">A newsletter, post or announcement</option></select>}</Labelled>
            {f.source === 'announcement' ? <p className={`m-0 text-[12.5px] ${MUTED}`}>An announcement keeps the date unverified, and reminders wait.</p> : null}
            <Labelled label="Its address">{(id) => <input id={id} type="url" placeholder="https://" value={f.url} onChange={put('url')} className={FIELD} />}</Labelled>
            <Labelled label="The day you read it">{(id) => <input id={id} type="date" value={f.read_on} onChange={put('read_on')} className={FIELD} />}</Labelled>
            <Labelled label="Starts">{(id) => <input id={id} type="datetime-local" value={f.starts} onChange={put('starts')} className={FIELD} />}</Labelled>
            <Labelled label="Ends">{(id) => <input id={id} type="datetime-local" value={f.ends} onChange={put('ends')} className={FIELD} />}</Labelled>
            <Labelled label="The event’s time zone" hint="Such as Europe/Lisbon">{(id) => <input id={id} value={f.timezone} onChange={put('timezone')} className={FIELD} />}</Labelled>
            <Labelled label="Or announced for" hint="Such as spring 2027">{(id) => <input id={id} maxLength={120} value={f.announced_for} onChange={put('announced_for')} className={FIELD} />}</Labelled>
            <label className={`flex items-center gap-2 text-[12.5px] ${INK}`}><input type="checkbox" checked={f.cancelled} onChange={(e) => set((x) => ({ ...x, cancelled: e.target.checked }))} />The organiser cancelled it</label>
            {onSave ? <div><button type="button" className={actionGhost} onClick={onSave} disabled={busy} data-testid="event-sheet-save-date">{busy ? 'Saving…' : 'Save the date'}</button></div> : null}
          </div>
        </details>
      )}
    </section>
  );
}

function Form({ f, set, brief, linked, choice, setChoice, phone }) {
  const put = (name) => (e) => set((x) => ({ ...x, [name]: e.target.value }));
  const second = (i, v) => set((x) => ({ ...x, secondary: x.secondary.map((s, n) => (n === i ? v : s)) }));
  const radio = (k) => (
    <label key={k} className={`flex items-center gap-2 text-[13px] font-bold ${INK}`}><input type="radio" name="event-choice" value={k} checked={choice === k} onChange={() => setChoice(k)} data-testid={`event-choice-${k}`} />{choiceLabel(k)}</label>
  );
  return (
    <>
      {linked ? null : (
        <section className={BOX}>
          <Labelled label="Event">{(id) => <input id={id} maxLength={200} value={f.title} onChange={put('title')} className={FIELD} data-testid="event-sheet-title" />}</Labelled>
          <Labelled label="Place">{(id) => <input id={id} maxLength={200} value={f.place} onChange={put('place')} className={FIELD} />}</Labelled>
        </section>
      )}
      <fieldset className={`${BOX} m-0`}>
        <legend className={`px-1 ${EYEBROW}`}>The question this event can resolve</legend>
        <Labelled label="Primary objective" hint="One question">{(id) => <input id={id} maxLength={300} value={f.primary} onChange={put('primary')} className={FIELD} data-testid="event-sheet-primary" />}</Labelled>
        <div className="grid gap-2.5 sm:grid-cols-2">{f.secondary.map((s, i) => (
          <Labelled key={i} label={`Secondary question ${i + 1}`}>{(id) => <span className="flex gap-1.5"><input id={id} maxLength={300} value={s} onChange={(e) => second(i, e.target.value)} className={FIELD} /><button type="button" className={actionGhost} aria-label={`Remove secondary question ${i + 1}`} onClick={() => set((x) => ({ ...x, secondary: x.secondary.filter((_, n) => n !== i) }))}>×</button></span>}</Labelled>
        ))}</div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={f.secondary.length >= 2 ? HELD : actionGhost} aria-disabled={f.secondary.length >= 2 ? 'true' : undefined} onClick={() => { if (f.secondary.length < 2) set((x) => ({ ...x, secondary: [...x.secondary, ''] })); }} data-testid="event-add-question">+ Add a question</button>
          <span className={`text-[12.5px] ${MUTED}`}>{f.secondary.length} of 2 secondary questions used.{f.secondary.length >= 2 ? ' Remove one to add another.' : ''}</span>
        </div>
      </fieldset>
      <div className="grid gap-3 lg:grid-cols-3">
        <section className={BOX} aria-label="Access confidence">
          <Labelled label="Access confidence">{(id) => <select id={id} value={f.access} onChange={put('access')} className={FIELD}><option value="">Not recorded</option>{LEVELS.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}</select>}</Labelled>
          <Labelled label="Why">{(id) => <textarea id={id} rows={2} maxLength={500} value={f.access_reason} onChange={put('access_reason')} className={FIELD} />}</Labelled>
        </section>
        <DateBox brief={brief} linked={linked} f={f} set={set} />
        <section className={BOX} aria-label="Rights">
          <Labelled label="Rights" hint="What may be quoted, recorded or shared">{(id) => <textarea id={id} rows={2} maxLength={1000} value={f.rights} onChange={put('rights')} className={FIELD} />}</Labelled>
          <Labelled label="Where that is written">{(id) => <input id={id} maxLength={300} value={f.rights_source} onChange={put('rights_source')} className={FIELD} />}</Labelled>
        </section>
      </div>
      <section className={BOX} aria-label="Full cost, including time">
        <div className="flex flex-wrap items-center justify-between gap-2"><span className={EYEBROW}>Full cost, including time</span>
          <label className={`flex items-center gap-2 text-[12.5px] font-bold ${INK}`}>Currency<select value={f.currency} onChange={put('currency')} className={`${FIELD} !w-auto`} data-testid="event-sheet-currency"><option value="">Choose</option>{CURRENCY_CODES.map((x) => <option key={x} value={x}>{x}</option>)}</select></label></div>
        <div role="radiogroup" aria-label="Your choice" className={`grid gap-3 ${phone ? '' : 'sm:grid-cols-2 lg:grid-cols-4'}`}>
          {CHOICES.map((c) => (
            <div key={c.key} className={`flex flex-col gap-2.5 rounded-[10px] border p-3 ${choice === c.key ? 'border-axal-violet bg-violet-50/60 dark:border-violet-400 dark:bg-violet-950/30' : 'border-axal-hairline dark:border-gray-800'}`} data-testid={`event-option-${c.key}`}>
              {radio(c.key)}
              <OptionFields k={c.key} f={f} set={set} currency={f.currency} />
              <span className={`text-[12px] ${MUTED}`}>Rights: {c.rights ?? 'not applicable'}</span>
            </div>
          ))}
        </div>
      </section>
      <Labelled label="Alternative, if you decline" hint="What you will do instead to answer the question">{(id) => <input id={id} maxLength={500} value={f.alternative} onChange={put('alternative')} className={FIELD} data-testid="event-sheet-alternative" />}</Labelled>
    </>
  );
}

function Decided({ brief }) {
  const q = brief.questions ?? [];
  return (
    <>
      <StateChip {...decisionChip(brief)} testId="event-sheet-decided" />
      <p className={`m-0 text-[12.5px] ${MUTED}`}>What you compared stays as it was when you decided.</p>
      <section className={BOX}><span className={EYEBROW}>Questions</span><ol className={`m-0 flex flex-col gap-1 pl-5 text-[13px] ${INK}`}>{q.map((x) => <li key={x.index}>{x.text}</li>)}</ol></section>
      <div className="grid gap-3 lg:grid-cols-2">
        <section className={BOX}><span className={EYEBROW}>Access confidence</span><LevelChip value={brief.access?.confidence} />{brief.access?.reason ? <span className={`text-[12.5px] ${INK}`}>{brief.access.reason}</span> : null}</section>
        <section className={BOX}><span className={EYEBROW}>Rights</span>{brief.rights?.text ? <span className={`text-[12.5px] ${INK}`}>{brief.rights.text}</span> : <NotRecorded />}{brief.rights?.source ? <span className={`text-[12px] ${MUTED}`}>{brief.rights.source}</span> : null}</section>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{CHOICES.map((c) => <section key={c.key} className={BOX}><b className={`text-[13px] ${INK}`}>{c.label}{brief.decision.choice === c.key ? ' · chosen' : ''}</b><OptionWords k={c.key} brief={brief} /></section>)}</div>
      <section className={BOX}><span className={EYEBROW}>Alternative, if you decline</span>{brief.alternative ? <span className={`text-[13px] ${INK}`}>{brief.alternative}</span> : <NotRecorded />}</section>
    </>
  );
}

/**
 * `target` is `{ uid, eventId }`: a saved brief, a new one for a StudioOS event the member may see, or a new one for an event
 * elsewhere. `event` is that StudioOS event when the page has it. `onSaved(brief, line, stay)` re-reads the page behind.
 */
export default function EventBriefSheet({ target, event = null, api, phone = false, onClose, onSaved }) {
  const read = useOwn(() => (target.uid ? api.brief(target.uid) : { brief: null }), target.uid ?? `new-${target.eventId ?? ''}`);
  const brief = read.data?.brief ?? null, linked = brief ? brief.event_id != null : !!target.eventId;
  const [f, set] = useState(() => formOf(null, viewerZone()));
  const [choice, setChoice] = useState('');
  const [busy, setBusy] = useState('');
  const [refusal, setRefusal] = useState('');
  // Saved elsewhere since it was opened: it can be read again, and what was typed since `was` is kept.
  const [stale, setStale] = useState(false);
  const [again, setAgain] = useState('');
  const keep = useRef(false), was = useRef(null), said = useRef(null);
  const loaded = useRef('');
  const tag = read.status === 'ready' ? `${brief?.uid ?? 'new'}:${brief?.revision ?? 0}` : '';
  useEffect(() => {
    if (!tag || loaded.current === tag) return;
    loaded.current = tag;
    const saved = { ...formOf(brief, viewerZone()), ...(brief ? {} : { title: event?.title ?? '' }) };
    if (keep.current) {
      const { form, both } = rebaseForm(f, was.current.form, saved, !!brief?.decision);
      set(form); setStale(false); setRefusal(''); setAgain(againWords(!!brief?.decision && !was.current.decided, both));
    } else set(saved);
    keep.current = false; was.current = { form: saved, decided: !!brief?.decision };
  }, [tag]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (again) said.current?.focus?.(); }, [again]); // the button that was pressed is gone
  const readAgain = () => { keep.current = true; read.reload(); };
  const begin = (what) => { setBusy(what); setRefusal(''); setStale(false); setAgain(''); };
  const refuse = (e, words) => { setStale(e?.code === 'brief_changed'); setRefusal(e?.message || words); };
  const title = brief?.title || event?.title || f.title || 'an event elsewhere';
  const decided = !!brief?.decision, hold = decisionHold(f, choice);
  const write = async (then) => {
    const made = bodyOf(linked ? { ...f, title: f.title || title } : f, linked);
    if (made.error) { setRefusal(made.error); return; }
    begin(then);
    try {
      let saved = brief
        ? (await api.update(brief.uid, { ...made.body, expected_revision: brief.revision })).brief
        : (await api.create({ ...made.body, ...(target.eventId ? { event_id: target.eventId } : {}) })).brief;
      if (then === 'decide') {
        try { saved = (await api.decide(saved.uid, { choice, expected_revision: saved.revision })).brief; }
        catch (e) { onSaved(saved, null, true); read.reload(); setRefusal(`Your draft was saved. The decision was not: ${e?.code === 'brief_changed' ? 'the brief was then changed elsewhere. The newest version is on screen, so check it and record the decision again.' : e?.message || 'it could not be recorded.'}`); setBusy(''); return; }
        onSaved(saved, `Decision recorded: ${choiceLabel(choice).toLowerCase()}. Only you can see it.`, false);
      } else { onSaved(saved, 'Draft saved. Only you can see it.', true); read.reload(); }
      setBusy('');
    } catch (e) { refuse(e, 'The brief could not be saved. Nothing changed.'); setBusy(''); }
  };
  const saveDate = async () => {
    const made = dateBodyOf(f);
    if (made.error) { setRefusal(made.error); return; }
    begin('date');
    try { onSaved((await api.update(brief.uid, { ...made.body, expected_revision: brief.revision })).brief, 'Date saved.', true); read.reload(); }
    catch (e) { refuse(e, 'The date could not be saved. Nothing changed.'); } finally { setBusy(''); }
  };
  const outcome = (<>
    {refusal ? <p role="alert" className="m-0 text-[12.5px] text-red-700 dark:text-red-300" data-testid="event-sheet-refusal">{refusal}</p> : null}
    {stale ? <div><button type="button" className={actionGhost} onClick={readAgain} disabled={!!busy} data-testid="event-sheet-reread">Read it again and keep what I typed</button></div> : null}
    {again ? <p role="status" tabIndex={-1} ref={said} className={`m-0 text-[12.5px] ${INK}`} data-testid="event-sheet-again">{again}</p> : null}
  </>);
  const footer = read.status !== 'ready' ? null : decided ? (
    <div className="flex flex-wrap justify-end gap-2"><button type="button" className={actionGhost} onClick={onClose}>Close</button>{brief.decision.choice === 'decline' ? null : <Link className={actionPrimary} to={viewHref(brief.uid)}>Field notes</Link>}</div>
  ) : (
    <div className="flex flex-col gap-2">
      {outcome}
      {hold ? <p id="event-decide-hold" className={`m-0 text-[12.5px] ${MUTED}`} data-testid="event-sheet-hold">{hold}</p> : null}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <span className={`text-[12.5px] ${MUTED}`}>Your choice: <b className={INK}>{choice ? choiceLabel(choice) : 'none yet'}</b></span>
        <button type="button" className={actionGhost} onClick={() => write('save')} disabled={!!busy} data-testid="event-sheet-save">{busy === 'save' ? 'Saving…' : 'Save draft'}</button>
        <button type="button" className={hold ? HELD : actionPrimary} onClick={() => { if (!hold) write('decide'); }} disabled={!!busy} aria-disabled={hold ? 'true' : undefined} aria-describedby={hold ? 'event-decide-hold' : undefined} data-testid="event-sheet-decide">{busy === 'decide' ? 'Recording…' : 'Record decision'}</button>
      </div>
    </div>
  );
  return (
    <Sheet label={`Decision brief: ${title}`} eyebrow={brief ? `Decision brief · ${whenWords(brief)}` : 'Decision brief'} title={decided ? title : `Decide: ${title}`} onClose={() => { if (!busy) onClose(); }} footer={footer} wide testId="event-brief-sheet">
      <div className="flex flex-col gap-3.5 px-5 py-4">
        <p className={`m-0 flex flex-wrap items-center gap-2 text-[12.5px] ${MUTED}`}><OnlyYou /> Private. Kept apart from the public listing and every shared directory.</p>
        {read.status === 'loading' ? <p role="status" className={`m-0 text-[13px] ${MUTED}`}>Reading the brief…</p>
          : read.status === 'error' ? (read.error?.status === 404 ? <p className={`m-0 text-[13px] ${INK}`} data-testid="event-sheet-missing">That brief is not one of yours, or it was removed.</p> : <Unreadable what="This brief" claim="Nothing is known to be lost." onRetry={read.reload} />)
            : decided ? <><DateBox brief={brief} linked={linked} f={f} set={set} onSave={saveDate} busy={busy === 'date'} />{outcome}<Decided brief={brief} /></>
              : <Form f={f} set={set} brief={brief} linked={linked} choice={choice} setChoice={setChoice} phone={phone} />}
      </div>
    </Sheet>
  );
}
