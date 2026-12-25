/**
 * D9830 (#9830, canvas Email Draft Delete EM11 to EM15, D9099-p2) — the parts
 * that delete a saved draft. The readings are in `draftDelete.js`.
 *
 *   · `DraftMenu`      a row's or the composer's ⋯ (`aria-haspopup="menu"`):
 *                      Open, a divider, then Delete draft in the destructive
 *                      colour. Arrow keys move, Escape closes it and gives focus
 *                      back to ⋯. Below 640px it is a sheet at the bottom (EM14).
 *   · `DeleteConfirm`  the one confirm (EM12, EM13C). It opens on Cancel; it
 *                      says what goes and what stays, each line only when
 *                      recorded; then Deleting…, and its answer: part deleted
 *                      with Try again (which tries only the versions left),
 *                      Nothing was deleted with Try again, or Already deleted.
 *                      From the composer with an edit not saved yet it asks
 *                      "Delete anyway?" first, with Keep editing focused.
 *   · `DraftToast`     "Draft deleted.", `role="status"`.
 *   · `SentProposal`   Eadwyn's proposal over a draft already sent: Accept opens
 *                      the confirm, Edit lists the sent drafts to untick, Discard
 *                      hides it. It deletes nothing.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import Lightbox from '../../ui/Lightbox';
import { confirmOf, deleteOutcome, removeVersions, tallyOf, wholeDraft } from './draftDelete.js';
import { BODY, BTN, DANGER, EYEBROW, MUTED, PRIMARY } from './emailParts.jsx';

const ITEM = 'flex min-h-[36px] w-full items-center gap-2 rounded-axal-sm px-3 text-left text-[13px] font-semibold outline-none focus-visible:ring-2 focus-visible:ring-axal-violet max-sm:min-h-[48px]';
const TRASH = <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5" /></svg>;

/** ⋯ and its menu. `items`: `[{ key, label, onSelect, danger?, disabled?, testId }]`; a danger item sits after a divider. */
export function DraftMenu({ label, items, testId, buttonRef }) {
  const [open, setOpen] = useState(false);
  const own = useRef(null);
  const button = buttonRef ?? own;
  const menu = useRef(null);
  const focusAt = (i) => { const all = menu.current?.querySelectorAll?.('[role="menuitem"]'); if (all?.length) all[(i + all.length) % all.length].focus(); };
  useEffect(() => { if (open) focusAt(0); }, [open]);
  const close = (back = true) => { setOpen(false); if (back) setTimeout(() => button.current?.focus?.(), 0); };
  const onKey = (e) => {
    const all = [...(menu.current?.querySelectorAll?.('[role="menuitem"]') ?? [])];
    const at = all.indexOf(document.activeElement);
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); focusAt(at + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); focusAt(at - 1); }
    else if (e.key === 'Home') { e.preventDefault(); focusAt(0); }
    else if (e.key === 'End') { e.preventDefault(); focusAt(all.length - 1); }
    else if (e.key === 'Tab') close(false);
  };
  return <span className="relative inline-flex" data-testid={testId}>
    <button ref={button} type="button" className={`${BTN} px-2`} aria-haspopup="menu" aria-expanded={open} aria-label={label}
      onClick={() => setOpen((o) => !o)} data-testid={`${testId}-button`}>⋯</button>
    {open && <>
      <span className="fixed inset-0 z-[60] max-sm:bg-zinc-900/40" aria-hidden="true" onMouseDown={() => close(false)} />
      <div ref={menu} role="menu" aria-label={label} onKeyDown={onKey} data-testid={`${testId}-menu`}
        className="absolute right-0 top-full z-[61] mt-1 flex min-w-[180px] flex-col gap-0.5 rounded-axal-md border border-axal-hairline bg-white p-1 shadow-lg dark:border-gray-700 dark:bg-gray-900 max-sm:fixed max-sm:inset-x-0 max-sm:bottom-0 max-sm:top-auto max-sm:rounded-b-none max-sm:rounded-t-2xl max-sm:p-3">
        <span className={`px-3 pb-1 pt-1 sm:hidden ${EYEBROW}`}>{label}</span>
        {items.map((it, i) => <span key={it.key} className="contents">
          {it.danger && i > 0 && <span role="separator" className="my-0.5 h-px bg-axal-hairline dark:bg-gray-700" />}
          <button type="button" role="menuitem" tabIndex={-1} data-testid={it.testId} aria-disabled={it.disabled || undefined}
            className={`${ITEM} ${it.disabled ? 'cursor-not-allowed text-axal-muted dark:text-gray-400' : it.danger ? 'text-red-700 hover:bg-red-50 dark:text-red-300 dark:hover:bg-red-950/30' : 'text-axal-ink hover:bg-axal-ground dark:text-gray-100 dark:hover:bg-gray-800'}`}
            onClick={() => { if (it.disabled) return; close(false); it.onSelect?.(); }}>{it.danger && TRASH}{it.label}</button>
        </span>)}
      </div>
    </>}
  </span>;
}

const BANNER = {
  partial: 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200',
  failed: 'border-red-200 bg-red-50 text-red-800 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300',
  unread: 'border-red-200 bg-red-50 text-red-800 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300',
  already: 'border-axal-lavender-edge bg-axal-lavender text-axal-violet-deep dark:border-violet-800 dark:bg-violet-950/40 dark:text-violet-300',
};
const GLYPH = { partial: '◐', failed: '!', unread: '!', already: 'i' };

/**
 * The confirm. `group` is the draft as the row shows it (`draftGroups`).
 * Part 2: its versions are read again from the Worker before Delete can be
 * pressed, and once more at the press; when they changed in between, it says so
 * and asks again. A read that fails deletes nothing. A version whose draft is
 * not recorded (`known: false`) is deleted alone, with no such read.
 * `sentFor(group)` is its `sentOf`, `loose` the count `confirmOf` takes. `unsaved` is true when the composer holds an edit not saved yet.
 * `siblings` is every version uid the composer holds; the ones of another draft are named as staying.
 * `onDeleted()` runs once every version is gone; `onClosed(outcome|null)`
 * when it closes otherwise (Cancel, Close after a part or an already-gone
 * answer), so the page can read the drafts again.
 */
export function DeleteConfirm({ group: row, sentFor, loose = 0, siblings = null, api, unsaved = false, returnFocusTo, onDeleted, onClosed }) {
  const [busy, setBusy] = useState(false);
  const [tally, setTally] = useState(null);
  // `reading`, `ready` (with the group to delete), `changed` (ready, but not what was shown), `gone` or `refused`.
  const [read, setRead] = useState(row.known ? { state: 'reading' } : { state: 'ready', group: row });
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const load = useCallback(() => {
    setRead({ state: 'reading' });
    wholeDraft(api, row).then((r) => { if (alive.current) setRead(r); });
  }, [api, row]);
  useEffect(() => { if (row.known) load(); }, [load, row.known]);
  const group = read.group ?? row;
  const cancel = useRef(null);
  const retry = useRef(null);
  const words = confirmOf(group, sentFor(group), { loose, apart: (siblings ?? []).filter((uid) => !group.uids.includes(uid)).length });
  const outcome = tally ? deleteOutcome({ ...tally, alone: !row.known }) : null;
  const ready = read.state === 'ready' || read.state === 'changed';
  const shown = outcome && outcome.kind !== 'deleted' ? outcome
    : read.state === 'gone' ? deleteOutcome({ total: row.count, deleted: new Set(), gone: new Set(row.uids), failed: [] })
      : read.state === 'refused' ? { kind: 'unread', line: read.line } : null;

  useEffect(() => { if (['partial', 'failed', 'unread'].includes(shown?.kind)) retry.current?.focus?.(); else if (shown) cancel.current?.focus?.(); }, [shown?.kind, shown?.line]);
  // The press that found a change disabled its own button, so focus goes to Cancel, the choice that deletes nothing.
  useEffect(() => { if (read.state === 'changed') cancel.current?.focus?.(); }, [read]);

  const run = async () => {
    if (busy) return;
    if (shown?.kind === 'unread') { load(); return; }
    if (!ready) return;
    setBusy(true);
    if (row.known && !tally) {
      const now = await wholeDraft(api, row);
      const same = now.state === 'ready' && now.group.seen === group.seen;
      if (!same) {
        if (alive.current) { setRead(now.state === 'ready' ? { ...now, state: 'changed' } : now); setBusy(false); }
        return;
      }
    }
    const outstanding = tally ? tally.failed : group.uids;
    const attempt = await removeVersions(api, outstanding);
    const next = tallyOf(tally, group.count, attempt);
    setTally(next); setBusy(false);
    if (deleteOutcome(next).kind === 'deleted') onDeleted?.(deleteOutcome({ ...next, alone: !row.known }).line);
  };
  const close = () => { if (!busy) onClosed?.(shown?.kind === 'unread' ? null : shown); };

  const title = shown?.kind === 'already' ? shown.title : unsaved && !tally ? 'Your latest edit is not saved. Delete anyway?' : words.title;
  const footer = <div className="flex flex-wrap justify-end gap-2">
    {shown?.kind === 'already'
      ? <button ref={cancel} type="button" className={BTN} onClick={close} data-testid="draft-delete-close">Close</button>
      : <>
        <button ref={cancel} type="button" className={BTN} disabled={busy} aria-disabled={busy || undefined} onClick={close} data-testid="draft-delete-cancel">
          {shown?.kind === 'partial' ? 'Close' : unsaved && !tally ? 'Keep editing' : 'Cancel'}</button>
        {shown
          ? <button ref={retry} type="button" className={DANGER} disabled={busy} onClick={run} data-testid="draft-delete-retry">{busy ? 'Deleting…' : 'Try again'}</button>
          : <button type="button" className={DANGER} disabled={busy || !ready} onClick={run} data-testid="draft-delete-submit">{busy ? 'Deleting…' : unsaved ? 'Delete anyway' : row.known ? 'Delete draft' : 'Delete this version'}</button>}
      </>}
  </div>;

  return <Lightbox title={title} label={title} onClose={close} width={460} testId="draft-delete-confirm" phone="sheet"
    initialFocus={cancel} returnFocusTo={returnFocusTo} footer={footer}>
    <div className="flex flex-col gap-3 px-5 py-4" data-phase={busy ? 'deleting' : shown?.kind ?? (unsaved ? 'guard' : 'ask')}>
      {shown && <p role="alert" data-testid="draft-delete-result" data-kind={shown.kind}
        className={`m-0 flex gap-2 rounded-axal-md border px-3 py-2 text-[12.5px] ${BANNER[shown.kind]}`}><span aria-hidden="true">{GLYPH[shown.kind]}</span>{shown.line}</p>}
      {!shown && read.state === 'reading' && <p className={`m-0 ${BODY}`} role="status" data-testid="draft-delete-reading">Reading every version of this draft…</p>}
      {!shown && read.state === 'changed' && <p role="alert" data-testid="draft-delete-changed" className={`m-0 rounded-axal-md border px-3 py-2 text-[12.5px] ${BANNER.partial}`}>This draft changed since you opened this. Nothing was deleted. Check what goes, then delete again.</p>}
      {!shown && ready && <>
        {unsaved && !tally && <p className={`m-0 ${BODY}`} data-testid="draft-delete-unsaved">The save line reads “Saving…” or “Not saved”. Deleting removes {row.known ? 'every version' : 'this version'}, with the edit.</p>}
        <section className="flex flex-col gap-1"><span className={EYEBROW}>What goes</span>
          <p className={`m-0 ${BODY}`} data-testid="draft-delete-goes">{words.goes}</p></section>
        {words.stays.length > 0 && <section className="flex flex-col gap-1"><span className={EYEBROW}>What stays</span>
          <ul className="m-0 flex list-none flex-col gap-1 p-0" data-testid="draft-delete-stays">{words.stays.map((s) => <li key={s} className={BODY}>{s}</li>)}</ul></section>}
        <p className={`m-0 text-[12.5px] font-semibold text-axal-ink dark:text-gray-100`}>{words.last}</p>
      </>}
    </div>
  </Lightbox>;
}

/** "Draft deleted." for five seconds, as a status. */
export function DraftToast({ text, onDone }) {
  useEffect(() => { if (!text) return undefined; const t = setTimeout(() => onDone?.(), 5000); return () => clearTimeout(t); }, [text, onDone]);
  if (!text) return null;
  return <div role="status" data-testid="draft-toast"
    className="fixed bottom-6 left-1/2 z-[90] -translate-x-1/2 rounded-axal-md bg-axal-ink px-4 py-2.5 text-[13px] font-semibold text-white shadow-lg dark:bg-gray-100 dark:text-gray-900">{text}</div>;
}

/**
 * Eadwyn's proposal over the drafts (EM11C): a rule over the sent log, no
 * model run. Accept opens the confirm for the first; Edit lists every sent
 * draft with a tick, and "Review in turn" confirms each ticked one in turn;
 * Discard hides it for this visit.
 */
export function SentProposal({ proposal, onReview, onDiscard }) {
  const [editing, setEditing] = useState(false);
  const [off, setOff] = useState(() => new Set());
  if (!proposal) return null;
  const ticked = proposal.items.filter((x) => !off.has(x.group.key));
  return <section className="rounded-axal-md border border-axal-lavender-edge bg-axal-lavender/60 p-3 dark:border-violet-800 dark:bg-violet-950/30" aria-label="Eadwyn proposal" data-testid="draft-proposal">
    <span className="text-[11px] font-bold uppercase tracking-wider text-axal-violet-deep dark:text-violet-300">◆ Eadwyn proposal · on your drafts</span>
    {!editing ? <>
      <p className={`m-0 mt-1 font-semibold ${BODY}`} data-testid="draft-proposal-q">{proposal.q}</p>
      <p className={`m-0 text-[12px] ${MUTED}`}>{proposal.why}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" className={PRIMARY} onClick={() => onReview([proposal.items[0].group])} data-testid="draft-proposal-accept">Accept</button>
        <button type="button" className={BTN} onClick={() => setEditing(true)} data-testid="draft-proposal-edit">Edit</button>
        <button type="button" className={BTN} onClick={onDiscard} data-testid="draft-proposal-discard">Discard</button>
      </div>
    </> : <>
      <p className={`m-0 mt-1 font-semibold ${BODY}`}>Drafts to this person that were sent</p>
      <ul className="m-0 mt-1 flex list-none flex-col gap-1 p-0" data-testid="draft-proposal-list">{proposal.items.map(({ group, sent }) => <li key={group.key}>
        <label className="flex min-h-[32px] items-center gap-2 text-[12.5px] text-axal-ink dark:text-gray-200 max-sm:min-h-[44px]">
          <input type="checkbox" className="h-4 w-4 accent-axal-violet" checked={!off.has(group.key)}
            onChange={() => setOff((s) => { const n = new Set(s); if (n.has(group.key)) n.delete(group.key); else n.add(group.key); return n; })} />
          <span><b>{group.subject || 'No subject'}</b> <span className={MUTED}>· {sent.version ? `version ${sent.version}` : 'a version'} sent {sent.at ?? 'on a date not recorded'} · {group.count} {group.count === 1 ? 'version' : 'versions'}</span></span>
        </label></li>)}</ul>
      <p className={`m-0 mt-1 text-[12px] ${MUTED}`}>Untick a draft to keep it. Each ticked draft is confirmed in turn. A draft never sent is not listed.</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" className={PRIMARY} disabled={!ticked.length} onClick={() => onReview(ticked.map((x) => x.group))} data-testid="draft-proposal-review">Review {ticked.length} in turn</button>
        <button type="button" className={BTN} onClick={() => setEditing(false)} data-testid="draft-proposal-back">Back</button>
      </div>
    </>}
    <p className={`m-0 mt-2 text-[11.5px] ${MUTED}`}>{proposal.foot}</p>
  </section>;
}
