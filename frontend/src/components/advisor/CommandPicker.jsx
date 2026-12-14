/**
 * D9278 (#9278): Eadwyn's command picker, its Choose project step and the module form it opens, drawn from the
 * Studio Home Founder Eadwyn Workspace canvas (D9274, CMD1 to CMD5).
 *
 * `CommandPicker` is the upward list over D9276's registry (`lib/commands/pickerModel.js`). The composer opens it
 * on "/" and drives it from its own field, an ARIA combobox: Up and Down move, Enter selects and never sends,
 * Escape closes it, keeps the text and leaves focus in the field. The Actions button opens the same list with
 * its own search box, and Escape returns focus to that button. On a phone it is a sheet with 56px rows.
 *
 * A project-only entry in a company chat first asks Choose project: the company's projects from the switcher
 * read, which says when it could not be read and never draws that as no projects. Nothing is written by
 * choosing.
 *
 * `CommandForm` opens the module's own Add form in `FormLightbox` (D695) with the destination project named,
 * and saves through the module's own writer, so its validation and refusals are the page's. A refusal stays in
 * the form. A Save after the member switched space is held once and names where it saves (`destinationHold`).
 * Forms the module page draws through its own component (Data room's upload, the narrative's access rules,
 * Use of funds' assistant) open at the module's own address instead.
 *
 * This module is loaded on first use, so the chat does not carry the cycles' forms until a command is asked for.
 */
import React, { useCallback, useEffect, useId, useImperativeHandle, useMemo, useRef, useState, forwardRef } from 'react';
import { Link } from 'react-router-dom';
import { Check, ChevronLeft, FileText, HelpCircle, Keyboard, Mic, Search, Ticket, ArrowRight } from 'lucide-react';
import FormLightbox from '../../pages/cycles/FormLightbox.jsx';
import { useLightboxFocus } from '../../ui/Lightbox.jsx';
import { usePhoneWidth } from '../../ui/phone/usePhoneWidth.js';
import { formsFor } from '../../pages/cycles/forms.js';
import { cyclesWrite } from '../../lib/api/cycles';
import { verdictApi } from '../../lib/api/verdict';
import { switcher as readSwitcher } from '../../pages/account/companies/portfolioAdapter.js';
import { switcherProjects } from '../../ui/CompanySwitcher.jsx';
import {
  announce, countLine, destinationHold, failedSentence, firstOpen, moveActive, pickerList, receiptFor,
} from '../../lib/commands/pickerModel.js';

const WRITES = { ...cyclesWrite, verdict: verdictApi };

/** Entries whose form the module page draws through its own component; these open the module's address. */
export const PAGE_ONLY_FORMS = new Set([
  'raise.data-room.upload-document',
  'raise.investor-narrative.create-narrative-version',
  'raise.use-of-funds.edit-split',
]);

/** The module form an entry opens in the sheet, or null when it opens at its own address. */
export function sheetFormFor(entry, forms = formsFor) {
  if (!entry || entry.handler !== 'form' || PAGE_ONLY_FORMS.has(entry.id)) return null;
  return forms(entry.section, entry.module).find((f) => f.key === entry.form) || null;
}

const ICON = { record: Mic, task: Ticket, ticket: Ticket, explain: HelpCircle, navigate: ArrowRight };

function Row({ row, index, active, listId, phone, onChoose, onHover }) {
  const Icon = ICON[row.entry.handler] || FileText;
  return (
    <li
      role="option"
      id={`${listId}-opt-${index}`}
      aria-selected={active}
      aria-disabled={row.off ? true : undefined}
      data-testid="command-option"
      data-command={row.id}
      onMouseDown={(e) => e.preventDefault()}
      onMouseEnter={() => onHover(index)}
      onClick={() => { if (!row.off) onChoose(index); }}
      className={`flex cursor-pointer items-start gap-2.5 rounded-lg px-2.5 ${phone ? 'min-h-[56px] py-2.5' : 'py-2'} ${
        active ? 'bg-violet-50 ring-1 ring-violet-300 dark:bg-violet-950/40 dark:ring-violet-700' : 'hover:bg-gray-50 dark:hover:bg-gray-800/60'
      } ${row.off ? 'cursor-default opacity-60' : ''}`}
    >
      <span aria-hidden="true" className="mt-0.5 flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-md bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-300"><Icon size={13} /></span>
      <span className="flex min-w-0 flex-1 flex-col">
        <b className="text-[13px] font-semibold text-gray-900 dark:text-gray-100">{row.name}</b>
        <span className="text-[11px] text-gray-500 dark:text-gray-400">{row.crumb}</span>
        <span className="text-[11.5px] text-gray-600 dark:text-gray-300">{row.off || row.line}</span>
      </span>
      <span className="flex-shrink-0 font-mono text-[11px] text-gray-500 dark:text-gray-400">{row.typed}</span>
    </li>
  );
}

/**
 * The list. `text` is the composer's line ("/" mode) or ignored in browse mode, which keeps its own search.
 * The composer drives "/" mode through `ref`: `key(event)` answers true when the picker used the key.
 * `onActive(id)` tells the composer the active row's id for `aria-activedescendant`.
 */
export const CommandPicker = forwardRef(function CommandPicker({
  text = '', browse = false, viewer, space, phone = false, listId, onPick, onClose, onAskInstead, onActive,
}, ref) {
  const [query, setQuery] = useState('');
  const search = useRef(null);
  const [choosing, setChoosing] = useState(null);
  const list = useMemo(() => pickerList({ text: browse ? query : text, viewer, space }), [browse, query, text, viewer, space]);
  const [active, setActive] = useState(() => firstOpen(list.rows));
  useEffect(() => { setActive(firstOpen(list.rows)); }, [list]);
  useEffect(() => { onActive?.(active >= 0 && !choosing ? `${listId}-opt-${active}` : null); }, [active, choosing, listId, onActive]);
  useEffect(() => { if (browse) search.current?.focus(); }, [browse]);

  const choose = useCallback((i) => {
    const row = list.rows[i];
    if (!row || row.off) return;
    if (row.needsProject) { setChoosing(row); return; }
    onPick(row, null);
  }, [list, onPick]);

  const key = useCallback((e) => {
    if (choosing) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setChoosing(null); return true; }
      return false;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => moveActive(list.rows, a, e.key === 'ArrowDown' ? 1 : -1)); return true; }
    if (e.key === 'Home' && browse) { e.preventDefault(); setActive(firstOpen(list.rows)); return true; }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (active >= 0) choose(active); return true; }
    // Escape closes only the list: the full screen, a sheet or the page behind it stays as it is.
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); return true; }
    return false;
  }, [choosing, list, active, browse, choose, onClose]);
  useImperativeHandle(ref, () => ({ key }), [key]);

  const said = choosing ? '' : announce(list, active);
  const shell = phone
    ? 'mb-2 rounded-2xl border border-gray-200 bg-white p-2 shadow-xl dark:border-gray-700 dark:bg-gray-900'
    : 'absolute bottom-full left-2 right-2 z-30 mb-2 rounded-xl border border-gray-200 bg-white shadow-xl dark:border-gray-700 dark:bg-gray-900';
  return (
    <div className={shell} data-testid="command-picker" data-mode={browse ? 'browse' : 'slash'} data-phone={phone ? 'true' : undefined}>
      {phone ? <div aria-hidden="true" className="mx-auto mb-1.5 h-1 w-9 rounded-full bg-gray-300 dark:bg-gray-600" /> : null}
      {choosing ? (
        <ChooseProject row={choosing} space={space} onBack={() => setChoosing(null)} onOpen={(dest) => onPick(choosing, dest)} />
      ) : (
        <>
          <div className="flex items-center gap-2 px-3 pt-2.5 pb-1.5">
            <span className="flex-1 truncate text-[10px] font-extrabold uppercase tracking-[0.09em] text-gray-500 dark:text-gray-400" data-testid="command-picker-title">{list.title}</span>
            <span className="text-[11px] text-gray-500 dark:text-gray-400" data-testid="command-picker-count">{countLine(list, active)}</span>
          </div>
          <div className="sr-only" role="status" aria-live="polite" aria-atomic="true" data-testid="command-picker-live">{said}</div>
          {browse ? (
            <div className="px-2.5 pb-1.5">
              <label className="flex items-center gap-2 rounded-lg border border-gray-200 px-2.5 py-1.5 focus-within:ring-2 focus-within:ring-violet-500 dark:border-gray-700">
                <Search size={13} aria-hidden="true" className="text-gray-500 dark:text-gray-400" />
                <span className="sr-only">Search actions</span>
                <input
                  ref={search}
                  role="combobox"
                  aria-expanded="true"
                  aria-controls={listId}
                  aria-activedescendant={active >= 0 ? `${listId}-opt-${active}` : undefined}
                  aria-autocomplete="list"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => { key(e); }}
                  placeholder="Search actions, e.g. segment"
                  data-testid="command-search"
                  className="min-w-0 flex-1 bg-transparent text-[13px] text-gray-900 outline-none placeholder-gray-400 dark:text-gray-100"
                />
              </label>
            </div>
          ) : null}
          {list.none ? (
            <div role="status" className="mx-2.5 mb-2 rounded-lg bg-gray-50 p-3 text-[12.5px] dark:bg-gray-800/60" data-testid="command-no-match">
              <b className="block text-gray-900 dark:text-gray-100">No action matches “{list.none}”.</b>
              <span className="text-gray-600 dark:text-gray-300">Nothing was sent, and it will not be saved as your answer. Check the spelling, or browse every action.</span>
              {onAskInstead ? (
                <div className="mt-2 flex gap-2">
                  <button type="button" onClick={onAskInstead} className="rounded-md border border-gray-200 px-2.5 py-1 text-[12px] font-semibold text-gray-800 dark:border-gray-700 dark:text-gray-100" data-testid="command-ask-instead">Ask Eadwyn instead</button>
                </div>
              ) : null}
            </div>
          ) : (
            <ul id={listId} role="listbox" aria-label="Actions" className={`overflow-y-auto px-1.5 pb-1.5 ${phone ? 'max-h-[46vh]' : 'max-h-[320px]'}`} data-testid="command-list">
              {list.groups.map((g, gi) => (
                <React.Fragment key={`${g.label}-${gi}`}>
                  {g.label ? <li role="presentation" className="px-2.5 pt-2 pb-1 text-[10px] font-bold uppercase tracking-wider text-gray-500 dark:text-gray-400">{g.label}</li> : null}
                  {g.rows.map((row) => {
                    const i = list.rows.indexOf(row);
                    return <Row key={row.id} row={row} index={i} active={i === active} listId={listId} phone={phone} onChoose={choose} onHover={setActive} />;
                  })}
                </React.Fragment>
              ))}
            </ul>
          )}
          {phone ? (
            <p className="m-0 px-2 pb-1 text-[11px] text-gray-500 dark:text-gray-400">Tap to open the form. Only its own Save writes.</p>
          ) : (
            <div className="flex items-center gap-2 border-t border-gray-100 px-3 py-1.5 text-[11px] text-gray-500 dark:border-gray-800 dark:text-gray-400">
              <Keyboard size={12} aria-hidden="true" />
              <span><b>↑ ↓</b> move · <b>Enter</b> selects · <b>Esc</b> closes and keeps your text</span>
              <span className="flex-1" />
              <span>Selecting opens the form. Only its own Save writes.</span>
            </div>
          )}
        </>
      )}
    </div>
  );
});

/** The projects a company chat may send a project-only action to, read from the switcher. */
export function useCompanyProjects(space, read = readSwitcher) {
  const [state, setState] = useState({ status: 'loading', projects: [] });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setState({ status: 'loading', projects: [] });
    Promise.resolve().then(() => read()).then((answer) => {
      if (!live) return;
      // `through` answers a block: a read that failed is `available: false`, said as unreadable, never as none.
      const { byCompany } = answer?.available ? switcherProjects(answer.value) : { byCompany: null };
      const projects = byCompany ? byCompany.get(space?.uid) : null;
      setState(projects ? { status: 'ready', projects } : { status: 'unreadable', projects: [] });
    }).catch(() => { if (live) setState({ status: 'unreadable', projects: [] }); });
    return () => { live = false; };
  }, [space?.uid, attempt, read]);
  return { ...state, retry: () => setAttempt((n) => n + 1) };
}

/** CMD5: a project-only action in a company chat picks its project first. Nothing is written by choosing. */
export function ChooseProject({ row, space, onBack, onOpen, read }) {
  const { status, projects, retry } = useCompanyProjects(space, read);
  const [picked, setPicked] = useState(null);
  const heading = useId();
  const first = useRef(null);
  useEffect(() => { first.current?.focus(); }, [status]);
  useEffect(() => { if (status === 'ready' && projects.length === 1) setPicked(projects[0]); }, [status, projects]);
  const move = (e, i) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const next = projects[(i + (e.key === 'ArrowDown' ? 1 : -1) + projects.length) % projects.length];
    setPicked(next);
    e.currentTarget.parentElement?.querySelector(`[data-project="${next.id}"]`)?.focus();
  };
  return (
    <div role="group" aria-labelledby={heading} onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onBack(); } }} className="flex flex-col gap-2.5 px-4 pt-2 pb-3.5" data-testid="command-choose-project">
      <div className="flex items-center gap-2">
        <button type="button" onClick={onBack} aria-label="Back to actions" className="rounded-md p-1.5 text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800"><ChevronLeft size={15} /></button>
        <span className="flex-1 text-[10px] font-extrabold uppercase tracking-[0.09em] text-gray-500 dark:text-gray-400">{row.name}</span>
      </div>
      <h2 id={heading} className="m-0 text-[17px] font-extrabold text-gray-900 dark:text-gray-100">Choose project</h2>
      <p className="m-0 text-[12.5px] text-gray-600 dark:text-gray-300">This action works inside one project. This chat is in {space?.name || 'a company'}, so pick where it goes. Nothing is written yet.</p>
      {status === 'loading' ? <p role="status" className="m-0 text-[12.5px] text-gray-500 dark:text-gray-400" data-testid="command-projects-loading">Reading {space?.name || 'the company'}’s projects…</p> : null}
      {status === 'unreadable' ? (
        <p role="alert" className="m-0 flex flex-wrap items-center gap-2 text-[12.5px] text-gray-700 dark:text-gray-200" data-testid="command-projects-unreadable">
          Unreadable: {space?.name || 'the company'}’s projects could not be read, so nothing is listed.
          <button type="button" ref={first} onClick={retry} className="font-semibold text-violet-700 underline dark:text-violet-300">Try again</button>
        </p>
      ) : null}
      {status === 'ready' && !projects.length ? <p role="status" className="m-0 text-[12.5px] text-gray-600 dark:text-gray-300" data-testid="command-projects-none">{space?.name || 'This company'} has no projects yet, so there is nowhere to save this.</p> : null}
      {status === 'ready' && projects.length ? (
        <div role="radiogroup" aria-label="Project" className="flex flex-col gap-2">
          {projects.map((p, i) => {
            const on = picked?.id === p.id;
            return (
              <button
                key={p.id}
                type="button"
                role="radio"
                aria-checked={on}
                tabIndex={on || (!picked && i === 0) ? 0 : -1}
                ref={i === 0 ? first : undefined}
                data-project={p.id}
                data-testid="command-project"
                onClick={() => setPicked(p)}
                onKeyDown={(e) => move(e, i)}
                className={`flex min-h-11 items-center gap-2.5 rounded-xl border px-3 py-2 text-left ${on ? 'border-violet-500 bg-violet-50 dark:border-violet-500 dark:bg-violet-950/40' : 'border-gray-200 bg-white dark:border-gray-700 dark:bg-gray-900'}`}
              >
                <span className="flex min-w-0 flex-1 flex-col">
                  <b className="truncate text-[13px] text-gray-900 dark:text-gray-100">{p.name}</b>
                  <span className="text-[11px] text-gray-500 dark:text-gray-400">Project of {space?.name}{p.my_seat ? ` · your seat: ${p.my_seat}` : ''}</span>
                </span>
                {on ? <Check size={15} aria-hidden="true" className="text-violet-700 dark:text-violet-300" /> : null}
              </button>
            );
          })}
        </div>
      ) : null}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" onClick={onBack} className="rounded-lg border border-gray-200 px-3 py-1.5 text-[12.5px] font-semibold text-gray-800 dark:border-gray-700 dark:text-gray-100">Back to actions</button>
        <button
          type="button"
          disabled={!picked}
          onClick={() => picked && onOpen({ id: String(picked.id), name: picked.name })}
          data-testid="command-open-in-project"
          className="rounded-lg bg-violet-600 px-3 py-1.5 text-[12.5px] font-semibold text-white disabled:opacity-50"
        >
          {picked ? `Open the form in ${picked.name}` : 'Choose a project'}
        </button>
      </div>
    </div>
  );
}

/**
 * The module's own form for an entry, saving to `dest` through the module's writer. `getSpace()` answers the
 * space open now; `openedIn` the one the form opened in. `onDone(state, detail)` is called once when the form
 * closes: `saved` with the writer's answer, `failed` with the error and the draft that was sent, or `cancelled`.
 */
export function CommandForm({ row, dest, openedIn, getSpace, draft = null, onDone, writes = WRITES, form: given = null, Sheet = FormLightbox }) {
  const base = useMemo(() => given || sheetFormFor(row.entry), [given, row]);
  const [confirmed, setConfirmed] = useState(false);
  const saved = useRef(null);
  const failed = useRef(null);
  const sent = useRef(draft);
  const ended = useRef(false);
  const form = useMemo(() => (confirmed ? { ...base, cta: `Save to ${dest.name}`, button: `Save to ${dest.name}` } : base), [base, confirmed, dest.name]);
  const end = (state, detail) => { if (ended.current) return; ended.current = true; onDone(state, detail); };
  // A second press while a Save is out answers that same Save: one press, one write.
  const inflight = useRef(null);
  const onSubmit = (values, memory) => {
    if (inflight.current) return inflight.current;
    const out = write(values, memory);
    inflight.current = out;
    const clear = () => { inflight.current = null; };
    out.then(clear, clear);
    return out;
  };
  const write = async (values, memory) => {
    sent.current = values;
    const hold = destinationHold({ openedIn, now: getSpace(), dest, confirmed });
    if (hold) {
      setConfirmed(true);
      const e = new Error(hold);
      e.status = 409;
      throw e;
    }
    try {
      const result = await base.submit(writes, dest.id, values, memory);
      failed.current = null;
      return result;
    } catch (error) {
      failed.current = error;
      const e = new Error(failedSentence(row, dest, error));
      e.status = error?.status;
      if (error?.field) e.field = error.field;
      if (error?.partial) e.partial = error.partial;
      throw e;
    }
  };
  // D4630 for every way out: while a Save is out the form stays open and the receipt waits for its answer. Below
  // 1024px the phone layer's own Escape and Back call this directly, past FormLightbox's pending-Save hold, so the
  // check is here; otherwise Escape mid-save posted Cancelled while the record still landed (#9904 review, B1).
  const finish = () => {
    if (inflight.current) return;
    if (saved.current) end('saved', saved.current);
    else if (failed.current) end('failed', { error: failed.current, draft: sent.current });
    else end('cancelled', {});
  };
  const phone = usePhoneWidth();
  if (!base) return null;
  const sheet = (
    <Sheet
      form={form}
      current={draft}
      cycle={row.entry.section}
      slug={row.entry.module}
      moduleName={row.entry.moduleTitle}
      venture={dest.name}
      loadOptions={base.loadOptions ? () => base.loadOptions(writes, dest.id) : null}
      onSearch={base.search ? (_field, q) => base.search(writes, dest.id, q) : null}
      onSubmit={onSubmit}
      onSaved={(result) => { saved.current = { result }; }}
      onClose={finish}
    />
  );
  // Below 1024px the cycle form draws as a page where it is placed (D695). Opened from the composer it
  // would land above the thread, out of sight, so the phone holds it in a full-screen layer (CMD3P).
  return phone ? <PhoneFormLayer label={base.title} onClose={finish}>{sheet}</PhoneFormLayer> : sheet;
}

/** The phone's full-screen layer for a form opened from the composer: modal, Escape and Back cancel. */
function PhoneFormLayer({ label, onClose, children }) {
  const layer = useRef(null);
  const onTab = useLightboxFocus(layer, { onClose });
  return (
    <div ref={layer} role="dialog" aria-modal="true" aria-label={label} tabIndex={-1} onKeyDown={onTab}
      className="fixed inset-0 z-[80] overflow-y-auto bg-white pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] dark:bg-gray-950"
      data-testid="command-form-layer">
      {children}
    </div>
  );
}

/** One receipt in the thread (CMD4). Failed offers Reopen the draft. */
export function CommandReceipt({ receipt, onReopen }) {
  const view = receiptFor(receipt);
  const tone = view.state === 'saved' ? 'border-emerald-200 bg-emerald-50 dark:border-emerald-900 dark:bg-emerald-950/30'
    : view.state === 'failed' ? 'border-amber-300 bg-amber-50 dark:border-amber-800 dark:bg-amber-950/30'
      : view.state === 'prepared' ? 'border-violet-200 bg-violet-50/60 dark:border-violet-900 dark:bg-violet-950/30'
        : 'border-gray-200 bg-gray-50 dark:border-gray-700 dark:bg-gray-800/60';
  return (
    <div role={view.role} className={`flex items-start gap-2.5 rounded-xl border px-3 py-2.5 text-[12.5px] ${tone}`} data-testid="command-receipt" data-state={view.state}>
      <span aria-hidden="true" className="mt-0.5 w-4 text-center font-bold text-gray-700 dark:text-gray-200">{view.glyph}</span>
      <div className="flex min-w-0 flex-1 flex-col">
        <b className="text-gray-900 dark:text-gray-100">{view.title}</b>
        <span className="text-gray-700 dark:text-gray-200">{view.where}</span>
        <span className="text-[11px] text-gray-500 dark:text-gray-400">{view.by}</span>
      </div>
      {view.link ? <Link to={view.link.href} className="self-center whitespace-nowrap font-bold text-violet-700 underline dark:text-violet-300" data-testid="command-receipt-link">{view.link.text}</Link> : null}
      {view.state === 'failed' && onReopen ? <button type="button" onClick={onReopen} className="self-center whitespace-nowrap rounded-md border border-gray-300 bg-white px-2.5 py-1 font-semibold text-gray-800 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-100" data-testid="command-receipt-reopen">Reopen the draft</button> : null}
    </div>
  );
}

export default CommandPicker;
