import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import Lightbox from '../../ui/Lightbox.jsx';
import { StateChip } from '../../ui/Honesty.jsx';

/**
 * D6098 (#6098), built to Grow v2 · Feedback Themes (D6099-p3, boards GR-43 to
 * GR-50) — Rename or merge a theme from the selected theme's own heading in
 * the Feedback tab (`FeedbackTab.jsx`), not a block of its own.
 *
 *   - GR-43: the heading names the theme and its counts from `parts.themes`
 *     ("6 feedback rows · 1 roadmap item"; 0 roadmap items is a measured 0)
 *     with a quiet Rename. Rename turns it into a labelled field (at most 80
 *     characters, the counter from 70), Save and Cancel, "Or merge into an
 *     existing theme" with each theme's counts, and the note that other
 *     ventures are never touched.
 *   - GR-44: a name that is already a theme is a merge, which asks in place of
 *     Save, naming both themes and both counts; a 409 from the Worker (the list
 *     was stale) asks again with the Worker's counts.
 *   - GR-45: refusals keep the typed name; a name that differs from another
 *     theme only in capitals is a note, and Save still makes a separate theme
 *     (matching is exact, case included: the owner's 2026-11-14 ruling, D6098).
 *   - GR-47: unreadable counts replace Rename with words and Try again, never
 *     a 0; a reader or advisor gets no heading control at all (FeedbackTab
 *     draws its plain heading); Saving; Save failed with the name kept.
 *   - GR-48: below 768px the same form opens as a bottom sheet with 44px
 *     targets. GR-49: dark tokens throughout.
 *
 * The write is `PATCH /api/cycles/grow/feedback/themes` (D6098). GR-50's result
 * line and the kept selection are FeedbackTab's (`RenamedNotice`).
 */
const BTN = 'inline-flex min-h-11 items-center justify-center rounded-lg border border-axal-hairline bg-white px-3 text-[12.5px] font-bold text-axal-ink hover:bg-axal-ground disabled:opacity-50 sm:min-h-9 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 dark:hover:bg-gray-800';
const QUIET = 'inline-flex min-h-11 items-center justify-center rounded-lg border border-axal-hairline bg-white px-2.5 text-[12px] font-semibold text-axal-ink hover:bg-axal-ground disabled:opacity-50 md:min-h-8 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 dark:hover:bg-gray-800';
const PRIMARY = 'inline-flex min-h-11 items-center justify-center rounded-lg bg-axal-violet px-4 text-[12.5px] font-bold text-white hover:bg-axal-violet-deep disabled:opacity-50 sm:min-h-9 dark:bg-violet-500 dark:hover:bg-violet-400';
const MUTED = 'text-axal-muted dark:text-gray-400';
const INPUT = 'min-h-11 w-full min-w-0 rounded-lg border bg-white px-3 text-[13px] text-axal-ink sm:min-h-9 dark:bg-gray-900 dark:text-gray-100';
const MAX = 80;
const COUNTER_FROM = 70;

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const sentence = (s) => { const t = String(s || '').trim(); return !t ? t : /[.!?]$/.test(t) ? t : `${t}.`; };
const clean = (v) => (typeof v === 'string' ? v.trim().slice(0, MAX) : '');

/** "6 feedback rows · 1 roadmap item": a theme's counts from `parts.themes`, 0 roadmap items included. */
export function countsLine(row) {
  return `${plural(Number(row?.feedback) || 0, 'feedback row', 'feedback rows')} · ${plural(Number(row?.roadmap_items) || 0, 'roadmap item', 'roadmap items')}`;
}

/** Another theme spelt the same but for capitals: a note before Save, never a refusal. */
export function caseTwin(themes, from, to) {
  const name = clean(to);
  if (!name) return null;
  const list = (themes || []).filter((t) => t && typeof t.theme === 'string');
  if (list.some((t) => t.theme === name)) return null;
  const lower = name.toLowerCase();
  return list.find((t) => t.theme !== from && t.theme.toLowerCase() === lower)?.theme ?? null;
}

/** What Save would do with `to`, given the themes the page holds: exact match, case included. */
export function themeChange(themes, from, to) {
  const name = clean(to);
  if (!name) return { kind: 'empty', sentence: 'A theme needs a name.' };
  if (name === from) return { kind: 'same', sentence: 'The new name is the same as the old one.' };
  const source = (themes || []).find((t) => t?.theme === from);
  const target = (themes || []).find((t) => t?.theme === name);
  const feedback = Number(source?.feedback) || 0; const roadmapItems = Number(source?.roadmap_items) || 0;
  return target ? { kind: 'merge', to: name, feedback, roadmapItems } : { kind: 'rename', to: name, feedback, roadmapItems };
}

/** The merge question, asked before anything moves. */
export function mergeQuestion(from, to, feedback, roadmapItems) {
  return {
    title: `Merge “${from}” into “${to}”?`,
    body: `This moves ${plural(feedback, 'feedback row', 'feedback rows')} and ${plural(roadmapItems, 'roadmap item', 'roadmap items')} to “${to}”, and “${from}” is gone.`,
  };
}

/** The result line, from the write's answer. */
export function doneLine(out) {
  const moved = `${plural(Number(out?.feedback) || 0, 'feedback row', 'feedback rows')} and ${plural(Number(out?.roadmap_items) || 0, 'roadmap item', 'roadmap items')}`;
  return out?.merged ? `Merged: ${moved} moved.` : `Renamed: ${moved} updated.`;
}

/**
 * What a failed write shows under the field (GR-45, GR-47): a 409 is the merge
 * question with the Worker's counts; a 404 says the theme is gone, with Reload
 * themes; a 400 or 403 is the Worker's own sentence; anything else failed to
 * save, with Try again.
 */
export function failureOf(err) {
  const d = err?.data;
  if (err?.status === 409 && d?.merge_needed) return { kind: 'merge', feedback: Number(d.feedback) || 0, roadmapItems: Number(d.roadmap_items) || 0 };
  if (err?.status === 404) return { kind: 'gone', text: 'No feedback has that theme any more.' };
  if (err?.status === 403) return { kind: 'refused', text: `${sentence(err.message || 'You can read this venture but not change it')} The venture’s founder can give you edit access in Team.` };
  if (err?.status === 400) return { kind: 'refused', text: sentence(err.message) || 'That name was refused.' };
  return { kind: 'failed', text: 'This could not be saved. Try again.' };
}

function Measured({ row }) {
  return Number(row?.roadmap_items) === 0 ? <i className={`ml-1 text-[11px] ${MUTED}`} data-testid="feedback-theme-measured">measured</i> : null;
}

/** GR-45 / GR-47: one line under the field, a glyph and words, never colour alone. */
function Message({ msg, onReload, onRetry, busy }) {
  if (!msg) return null;
  const info = msg.kind === 'note';
  const tone = info
    ? 'border-violet-200 bg-violet-50 text-violet-950 dark:border-violet-800 dark:bg-violet-950/40 dark:text-violet-100'
    : 'border-red-200 bg-red-50 text-red-900 dark:border-red-800 dark:bg-red-950/40 dark:text-red-200';
  return (
    <div role={info ? 'status' : 'alert'} className={`flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border px-3 py-2 text-[12.5px] ${tone}`} data-testid={`feedback-theme-${msg.kind}`}>
      <span aria-hidden="true">{info ? 'ⓘ' : msg.kind === 'failed' ? '✕' : '⊘'}</span>
      <span className="min-w-0 flex-1">{msg.text}</span>
      {msg.kind === 'gone' && onReload ? <button type="button" className={QUIET} onClick={onReload}>Reload themes</button> : null}
      {msg.kind === 'failed' && onRetry ? <button type="button" className={QUIET} disabled={busy} onClick={onRetry}>Try again</button> : null}
    </div>
  );
}

/** GR-44: the question replaces Save, in the same place. */
function Ask({ from, ask, busy, onMerge, onCancel, phone, bare = false }) {
  const q = mergeQuestion(from, ask.to, ask.feedback, ask.roadmapItems);
  const ref = useRef(null);
  useEffect(() => { ref.current?.focus?.(); }, []);
  return (
    <div role="alertdialog" aria-labelledby="feedback-theme-ask-h" aria-describedby="feedback-theme-ask-d" tabIndex={-1} ref={ref}
      className="flex flex-col gap-2 rounded-lg border border-violet-300 bg-violet-50 p-3 text-[12.5px] text-axal-ink outline-none dark:border-violet-700 dark:bg-violet-950/40 dark:text-gray-100" data-testid="feedback-theme-merge-confirm">
      <div className="flex items-start gap-2">
        <span aria-hidden="true" className="text-axal-violet dark:text-violet-300">⇢</span>
        <div className="flex min-w-0 flex-col gap-1">
          <b id="feedback-theme-ask-h" className={bare ? 'sr-only' : undefined}>{q.title}</b>
          <p id="feedback-theme-ask-d" className="m-0">{q.body}</p>
          {ask.stale ? <p className={`m-0 ${MUTED}`} data-testid="feedback-theme-stale"><span aria-hidden="true">ⓘ </span>The counts changed since this page loaded. These are the counts the Worker found just now.</p> : null}
        </div>
      </div>
      <div className={phone ? 'flex flex-col gap-2' : 'flex flex-wrap gap-2'}>
        <button type="button" className={`${PRIMARY} ${phone ? 'min-h-12 w-full' : ''}`} disabled={busy} onClick={onMerge} data-testid="feedback-theme-merge">{busy ? 'Merging…' : 'Merge'}</button>
        <button type="button" className={`${BTN} ${phone ? 'min-h-12 w-full' : ''}`} disabled={busy} onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

/** The open form's body: the field, its line, the merge list and the note (GR-43 B, GR-48 B). */
function Form({ from, list, name, setName, msg, ask, busy, pick, onSave, onCancel, onPick, onMerge, onCancelAsk, onReload, onRetry, phone }) {
  const twin = !ask && !msg ? caseTwin(list, from, name) : null;
  const shown = msg || (twin ? { kind: 'note', text: `“${twin}” exists with other capitals. Saving makes a separate theme; to combine them, choose “${twin}” from the list.` } : null);
  const others = list.filter((t) => t.theme !== from);
  const len = name.length;
  const input = useRef(null);
  // Focus the field when the form opens (not autoFocus: the field keeps focus across a refusal).
  useEffect(() => { input.current?.focus?.(); }, []);
  return (
    <form className="flex min-w-0 flex-col gap-2.5" aria-label={`Rename ${from}`} onSubmit={(e) => { e.preventDefault(); onSave(); }} data-testid="feedback-theme-form">
      <div className={phone ? 'flex flex-col gap-1' : 'flex min-w-0 flex-wrap items-end gap-2'}>
        <label className="flex min-w-[220px] flex-1 flex-col gap-1 text-[12px] font-semibold text-axal-ink dark:text-gray-200" htmlFor="feedback-theme-name">
          New name for {from}
          <input id="feedback-theme-name" className={`${INPUT} ${msg && msg.kind !== 'note' ? 'border-red-400 dark:border-red-500' : 'border-axal-hairline dark:border-gray-700'}`}
            ref={input} value={name} maxLength={MAX} disabled={busy} aria-invalid={msg && msg.kind !== 'note' ? 'true' : 'false'}
            aria-describedby={len >= COUNTER_FROM ? 'feedback-theme-count' : undefined}
            onChange={(e) => setName(e.target.value)} onFocus={(e) => e.target.select?.()} />
        </label>
        {!ask && !phone ? (
          <span className="flex gap-2">
            <button type="submit" className={PRIMARY} disabled={busy} data-testid="feedback-theme-save">{busy ? 'Saving…' : 'Save'}</button>
            <button type="button" className={BTN} disabled={busy} onClick={onCancel}>Cancel</button>
          </span>
        ) : null}
      </div>
      {len >= COUNTER_FROM ? <span id="feedback-theme-count" className={`font-mono text-[11px] ${MUTED}`} data-testid="feedback-theme-counter">{len} / {MAX} characters</span> : null}
      <Message msg={shown} onReload={onReload} onRetry={onRetry} busy={busy} />
      {ask ? <Ask from={from} ask={ask} busy={busy} onMerge={onMerge} onCancel={onCancelAsk} phone={phone} /> : null}
      {others.length && !(ask && phone) ? (
        <div className="flex flex-col gap-1">
          <p className="m-0 text-[11px] font-semibold uppercase tracking-wide text-axal-muted dark:text-gray-400" id="feedback-theme-merge-h">Or merge into an existing theme</p>
          <ul className="m-0 flex list-none flex-col gap-1 p-0" aria-labelledby="feedback-theme-merge-h" data-testid="feedback-theme-merge-list">
            {others.map((t) => (
              <li key={t.theme}>
                <button type="button" aria-pressed={pick === t.theme ? 'true' : 'false'} disabled={busy} onClick={() => onPick(t.theme)}
                  className={`flex min-h-11 w-full flex-wrap items-baseline justify-between gap-x-3 rounded-lg border px-3 py-1.5 text-left text-[12.5px] md:min-h-9 ${pick === t.theme ? 'border-violet-300 bg-violet-50 dark:border-violet-700 dark:bg-violet-950/50' : 'border-axal-hairline hover:bg-axal-ground dark:border-gray-700 dark:hover:bg-gray-800'}`}>
                  <b className="text-axal-ink dark:text-gray-100">{t.theme}</b>
                  <span className={`font-mono text-[11px] ${MUTED}`}>{countsLine(t)}<Measured row={t} /></span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {!ask ? <p className={`m-0 text-[12px] ${MUTED}`}>Every feedback row and roadmap item with this theme changes. Other ventures are never touched.</p> : null}
    </form>
  );
}

/**
 * The selected theme's heading for a writer. `themes` is `parts.themes`: an
 * array (the counts were read) or `null` (they could not be). `items` is how
 * many rows the list holds for the theme, shown when the counts are unreadable.
 * `onRename(body)` sends the write and resolves with its answer; `onRenamed`
 * gets that answer (FeedbackTab keeps the new name selected and reloads).
 */
export default function ThemeHeading({ theme, themes, items = 0, onRename, onRenamed, onReload, phone = false, initial = null }) {
  const list = Array.isArray(themes) ? themes.filter((t) => t && typeof t.theme === 'string') : null;
  const row = list?.find((t) => t.theme === theme) ?? null;
  const [open, setOpen] = useState(Boolean(initial));
  const [name, setName] = useState(initial?.name ?? theme);
  const [ask, setAsk] = useState(initial?.ask ?? null);
  const [msg, setMsg] = useState(initial?.msg ?? null);
  const [busy, setBusy] = useState(Boolean(initial?.busy));
  const [last, setLast] = useState(null);
  const renameBtn = useRef(null);
  // Cancel returns focus to Rename on the heading (GR-44, the canvas's accessibility note).
  const wasOpen = useRef(open);
  useEffect(() => { if (wasOpen.current && !open) renameBtn.current?.focus?.(); wasOpen.current = open; }, [open]);


  if (list === null) {
    // GR-47 B: the counts could not be read. Rename is not offered; nothing reads 0.
    return (
      <div className="flex flex-col gap-2 border-b border-axal-hairline px-4 py-3 dark:border-gray-800" data-testid="feedback-theme-heading">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <h2 id="feedback-items-h" className="m-0 text-[13.5px] font-bold text-axal-ink dark:text-gray-100">{theme} · {plural(items, 'item', 'items')}</h2>
          <span className={`text-[12px] ${MUTED}`}>counted from the list · roadmap items not shown</span>
        </div>
        <div role="status" className="flex flex-wrap items-center gap-2 text-[12.5px] text-axal-ink dark:text-gray-100" data-testid="feedback-theme-unreadable">
          <StateChip kind="unavailable" label="Unreadable" />
          <span>Rename is unavailable: theme counts could not be read.</span>
          {onReload ? <button type="button" className={QUIET} onClick={onReload}>Try again</button> : null}
        </div>
      </div>
    );
  }

  const close = () => { setOpen(false); setAsk(null); setMsg(null); setBusy(false); };
  const start = () => { setOpen(true); setName(theme); setAsk(null); setMsg(null); };
  const send = async (to, merge) => {
    setBusy(true); setMsg(null); setLast({ to, merge });
    try {
      const out = await onRename({ from: theme, to, ...(merge ? { merge: true } : {}) });
      setBusy(false); setOpen(false); setAsk(null);
      onRenamed?.({ from: theme, to, merged: Boolean(merge), ...(out || {}) });
    } catch (err) {
      setBusy(false);
      const f = failureOf(err);
      if (f.kind === 'merge') setAsk({ to, feedback: f.feedback, roadmapItems: f.roadmapItems, stale: true });
      else { setAsk(null); setMsg(f); }
    }
  };
  const save = () => {
    const c = themeChange(list, theme, name);
    if (c.kind === 'empty' || c.kind === 'same') { setMsg({ kind: 'refused', text: c.sentence }); return; }
    if (c.kind === 'merge') { setMsg(null); setAsk({ to: c.to, feedback: c.feedback, roadmapItems: c.roadmapItems, stale: false }); return; }
    send(c.to, false);
  };
  const pickMerge = (to) => { setName(to); setMsg(null); const c = themeChange(list, theme, to); setAsk({ to, feedback: c.feedback, roadmapItems: c.roadmapItems, stale: false }); };
  const typed = (v) => { setName(v); if (msg && msg.kind !== 'gone') setMsg(null); if (ask) setAsk(null); };
  const formProps = {
    from: theme, list, name, setName: typed, msg, ask, busy, pick: ask?.to ?? null,
    onSave: save, onCancel: close, onPick: pickMerge, onMerge: () => send(ask.to, true),
    onCancelAsk: close, onReload, onRetry: last ? () => send(last.to, last.merge) : null,
  };

  const plain = (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-axal-hairline px-4 py-3 dark:border-gray-800" data-testid="feedback-theme-heading">
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
        <h2 id="feedback-items-h" className="m-0 break-words text-[13.5px] font-bold text-axal-ink dark:text-gray-100">{theme}</h2>
        <span className={`text-[12px] ${MUTED}`} data-testid="feedback-theme-counts">{row ? countsLine(row) : plural(items, 'item', 'items')}{row ? <Measured row={row} /> : null}</span>
      </div>
      {row && onRename ? (
        <button type="button" ref={renameBtn} className={QUIET} aria-label={`Rename theme ${theme}`} onClick={start} data-testid="feedback-theme-rename">Rename</button>
      ) : null}
    </div>
  );

  if (!open || !row || !onRename) return plain;
  if (phone) {
    // GR-48 B, C, D: the same form as a bottom sheet; the merge question replaces its body.
    const q = ask ? mergeQuestion(theme, ask.to, ask.feedback, ask.roadmapItems) : null;
    return (
      <>
        {plain}
        <Lightbox label={q ? q.title : `Rename ${theme}`} title={q ? q.title : `Rename ${theme}`} sub={q ? undefined : countsLine(row)} phone="sheet" width={520}
          onClose={close} testId="feedback-theme-sheet"
          footer={ask ? null : (
            <div className="flex w-full flex-col gap-2">
              <button type="button" className={`${PRIMARY} min-h-12 w-full`} disabled={busy} onClick={save} data-testid="feedback-theme-save">{busy ? 'Saving…' : 'Save'}</button>
              <button type="button" className={`${BTN} min-h-12 w-full`} disabled={busy} onClick={close}>Cancel</button>
            </div>
          )}>
          <div className="px-5 py-3">{ask ? <Ask from={theme} ask={ask} busy={busy} onMerge={formProps.onMerge} onCancel={close} phone bare /> : <Form {...formProps} phone />}</div>
        </Lightbox>
      </>
    );
  }
  return (
    <div className="flex flex-col gap-2 border-b border-axal-hairline px-4 py-3 dark:border-gray-800" data-testid="feedback-theme-heading">
      <h2 id="feedback-items-h" className="sr-only">Rename {theme} · {countsLine(row)}</h2>
      <Form {...formProps} />
    </div>
  );
}

/**
 * GR-44 C / GR-50 A: the result line, from the write's answer, with the new
 * name kept selected. What is not built is said, not drawn as working: the
 * rename shows only in the renamer's own Activity, and Eadwyn's placements
 * into the old name are held back rather than moved (◇ #8835).
 */
export function RenamedNotice({ out, activityHref = '/activity' }) {
  if (!out) return null;
  return (
    <div role="status" className="mx-4 mt-3 flex flex-col gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-[12.5px] text-emerald-950 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-100" data-testid="feedback-theme-done">
      <span><span aria-hidden="true">✓ </span><b>{doneLine(out)}</b>{' '}
        {out.merged ? `“${out.from}” is gone; “${out.to}” is selected.` : `“${out.from}” is now “${out.to}”; it stays selected.`}</span>
      <span className="text-emerald-900/80 dark:text-emerald-200/80">
        Logged with the counts in <Link className="underline" to={activityHref}>your own Activity</Link>. Not built yet: a venture-wide activity list, and moving Eadwyn’s placements to the new name (they are held back).
      </span>
    </div>
  );
}
