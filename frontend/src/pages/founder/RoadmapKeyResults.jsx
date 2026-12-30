import { useEffect, useRef, useState } from 'react';
import Lightbox from '../../ui/Lightbox.jsx';
import Sheet from '../../ui/Sheet.jsx';
import { DataState, StateChip } from '../../ui/Honesty.jsx';
import { useLeaveGuard } from '../../lib/leaveGuard.js';
import { horizonOf } from '../cycles/roadmapShortcut.js';
import {
  checkDraft, draftChanged, draftOf, errorSummary, figureText, isEmptyNewRow, newRow, progressWords, saveFailure, sourceWords, unitNote,
} from '../cycles/roadmapKeyResults.js';
import './roadmapKeyResults.css';

/**
 * D8776 part 6 (#8776, boards BLR09 to BLR09F) — an item's key results on Build › Quarters, dependencies and
 * scenarios: the lines on its By quarter row, and the sheet that edits them.
 *
 * The sheet edits the wording, the target and the unit. PROGRESS IS NEVER AN INPUT in any state: it is shown as
 * recorded elsewhere, by the OKR editor, a Google Sheet or Notion. A reader, and an item one of those feeds,
 * gets the same lines with no field. A read that failed says Unavailable, a value nobody recorded says Not
 * recorded, and neither is ever 0.
 */

/** "12 / 40 farms"; a missing side says Not recorded, and no unit ends the line at the number. */
function Figure({ kr }) {
  const now = kr.current == null ? <em>Not recorded</em> : <b>{kr.current}</b>;
  const unit = kr.unit ? ` ${kr.unit}` : '';
  if (kr.target != null) return <span className="kr-figure">{now} / {kr.target}{unit}</span>;
  return <span className="kr-figure">{now}{kr.current == null ? '' : unit} <StateChip kind="not_recorded" label="Target not recorded" /></span>;
}

function Lines({ item, elsewhere = false }) {
  const progress = progressWords(item);
  return (
    <>
      <ul className="kr-lines" data-testid={`key-results-${item.id}`}>
        {item.key_results.map((kr) => (
          <li key={kr.position}><span>{kr.text || <em>No wording recorded</em>}</span><i aria-hidden="true">·</i><Figure kr={kr} />{elsewhere && kr.current != null && <small>recorded elsewhere</small>}</li>
        ))}
      </ul>
      <p className="kr-progress" data-testid={`key-results-progress-${item.id}`}>
        {!progress.recorded && <StateChip kind="not_recorded" label="Progress not recorded" />} {progress.text}
      </p>
    </>
  );
}

const unavailable = (onRetry, size) => (
  <DataState state="unavailable" what="The key results" claim="Nothing is shown as 0." onRetry={onRetry} retryLabel="Try again" size={size} as={size === 'block' ? undefined : 'p'} />
);

/** The one control on a By quarter row, or the words that say why there is none. */
export function KeyResultsAction({ item, canWrite, onEdit, buttonRef }) {
  if (sourceWords(item.key_results_source)) return <span className="kr-source" data-testid={`text-key-results-source-${item.id}`}>{sourceWords(item.key_results_source, canWrite)}</span>;
  if (!canWrite || !item.key_results) return null;
  return (
    <button type="button" ref={buttonRef} className="kr-button" data-testid={`button-key-results-${item.id}`} onClick={onEdit} aria-label={`${item.key_results.length ? 'Edit key results' : 'Add the first key result'}: ${item.objective}`}>
      {item.key_results.length ? 'Edit key results' : 'Add the first key result'}
    </button>
  );
}

/** The key results under a By quarter row (BLR09, BLR09B, BLR09C, BLR09E). */
export function KeyResultsOnRow({ item, onRetry }) {
  if (!item.key_results) return <div className="kr-row" data-testid={`key-results-unavailable-${item.id}`}>{unavailable(onRetry)}</div>;
  return (
    <div className="kr-row">
      {item.key_results.length ? <Lines item={item} /> : <p className="kr-progress" data-testid={`key-results-none-${item.id}`}>No key results recorded <StateChip kind="not_recorded" /></p>}
      {sourceWords(item.key_results_source) && <p className="kr-fed">Key results and progress are set there; each sync replaces them.</p>}
    </div>
  );
}

function Banner({ tone, glyph, title, children, role }) {
  return <div className={`kr-banner is-${tone}`} role={role} data-testid={`key-results-${tone}`}><span aria-hidden="true">{glyph}</span><div><strong>{title}</strong>{children}</div></div>;
}

function Skeleton() {
  return <div aria-hidden="true" data-testid="key-results-loading">{[0, 1].map((n) => <div key={n} className="kr-card kr-skeleton"><i className="is-short" /><i /><div><i /><i /></div><i className="is-short" /></div>)}</div>;
}

/** One row's fields. Its progress is text: no field, stepper or slider sets it here. */
function RowCard({ row, n, error, note, checked, locked, readOnly, confirming, fieldRef, onChange, onRemove, onConfirm, onKeep }) {
  const id = `kr-${row.key}`;
  const current = row.stored?.current ?? null;
  const field = (key, label, hint, extra = {}) => {
    const bad = error?.field === key;
    return (
      <label className="kr-field" htmlFor={`${id}-${key}`}>
        <span><b>{label}</b> {hint}</span>
        <input id={`${id}-${key}`} value={row[key]} readOnly={readOnly} aria-invalid={bad || undefined} aria-describedby={bad ? `${id}-error` : undefined}
          ref={(el) => fieldRef(row.key, key, el)} onChange={(e) => onChange(key, e.target.value)} data-testid={`input-key-result-${key}-${n}`} {...extra} />
      </label>
    );
  };
  const dropped = checked && isEmptyNewRow(row);
  return (
    <fieldset className={`kr-card${dropped ? ' is-dropped' : ''}`} data-testid={`key-result-${n}`}>
      <legend>Key result {n}</legend>
      {field('text', 'Key result', 'required', { required: true, maxLength: Math.max(300, row.stored?.text?.length ?? 0) })}
      <div className="kr-pair">
        {field('target', 'Target', 'optional', { inputMode: 'decimal' })}
        {field('unit', 'Unit', row.stored && note ? 'edited' : 'optional', { placeholder: 'e.g. farms, %, minutes', maxLength: Math.max(40, row.stored?.unit?.length ?? 0) })}
      </div>
      {error && <p className="kr-error" id={`${id}-error`}><span aria-hidden="true">!</span>{error.message}</p>}
      {dropped && <p className="kr-dropped"><b>Empty new row</b> Dropped on Save, not stored.</p>}
      {note && <p className="kr-note" data-testid={`key-result-unit-note-${n}`}><span aria-hidden="true">!</span>{note}</p>}
      <div className="kr-foot">
        <span data-testid={`key-result-progress-${n}`}>Progress {current == null ? <StateChip kind="not_recorded" /> : <><b>{current}</b> <small>· recorded elsewhere</small></>}</span>
        {!readOnly && !confirming && <button type="button" className="kr-remove" disabled={locked} onClick={onRemove} aria-label={`Remove key result ${n}`} data-testid={`button-key-result-remove-${n}`}>Remove</button>}
      </div>
      {confirming && (
        <div className="kr-confirm" role="group" aria-label={`Remove key result ${n}?`} data-testid={`key-result-confirm-${n}`}>
          <p>Remove {row.stored.text || `key result ${n}`}? Its recorded progress ({figureText(row.stored)}) goes with it.</p>
          <div><button type="button" className="is-danger" onClick={onConfirm} data-testid="button-key-result-remove-yes">Remove</button><button type="button" onClick={onKeep} ref={(el) => fieldRef(row.key, 'keep', el)} data-testid="button-key-result-keep">Keep</button></div>
        </div>
      )}
    </fieldset>
  );
}

async function copied(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
}

/** BLR09D, 409: what was typed and not saved, to copy beside the stored rows. */
function Unsaved({ rows }) {
  const [result, setResult] = useState(null); // { key, ok }
  const kept = rows.filter((row) => !isEmptyNewRow(row));
  if (!kept.length) return null;
  return (
    <section className="kr-unsaved" aria-label="Your unsaved text, to copy" data-testid="key-results-unsaved">
      <h3>Your unsaved text · to copy</h3>
      <ul>{kept.map((row) => {
        const figure = figureText(row, false);
        return (
          <li key={row.key}><span>{row.text || <em>No wording</em>}</span><code>{figure}</code>
            <button type="button" aria-label={`Copy ${row.text || 'this row'}`} onClick={async () => setResult({ key: row.key, ok: await copied([row.text, figure].filter(Boolean).join(' · ')) })}>{result?.key !== row.key ? 'Copy' : result.ok ? 'Copied' : 'Not copied'}</button></li>
        );
      })}</ul>
      <p role="status" className="sr-only">{!result ? '' : result.ok ? 'Copied' : 'Not copied. Select the text instead.'}</p>
    </section>
  );
}

/**
 * The sheet "Key results · <item>".
 *
 * `item` is null while the roadmap loads. `onSave(rows, token)` resolves with what the Worker stored;
 * `onReload()` reads the roadmap again. `onClose(saved)` closes the address; `saved` says whether to say so.
 */
export function KeyResultsSheet({ item, canWrite, onSave, onReload, onClose }) {
  const loading = !item;
  const source = item?.key_results_source ?? null;
  const editable = Boolean(item && canWrite && item.key_results && !source);
  const [draft, setDraft] = useState(() => draftOf(item?.key_results));
  // The rows this draft was made from: positions mean something only against them.
  const [base, setBase] = useState(item?.key_results ? { rows: item.key_results, token: item.key_results_token } : null);
  const [state, setState] = useState('edit'); // edit · saving · failed · refused · changed · reloading
  const [message, setMessage] = useState('');
  const [errors, setErrors] = useState(null);
  const [confirming, setConfirming] = useState(null);
  const [unsaved, setUnsaved] = useState(null);
  const [reloadFailed, setReloadFailed] = useState(false);
  const [asking, setAsking] = useState(false);
  const leaving = useRef(false);
  const fields = useRef(new Map());
  const focusNext = useRef(null);
  const addButton = useRef(null);
  const firstField = useRef(null);
  // Fixed when the sheet opens: `Sheet` takes focus again when this changes.
  const [initialFocus] = useState(() => (editable && !item.key_results.length ? firstField : undefined));
  const keepEditing = useRef(null);

  // The rows arrive after the sheet opened from its address.
  useEffect(() => {
    if (base || !item?.key_results) return;
    setBase({ rows: item.key_results, token: item.key_results_token });
    const rows = draftOf(item.key_results);
    if (editable && !item.key_results.length) focusNext.current = `${rows[0].key}:text`; // the one empty row (BLR09B)
    setDraft(rows);
  }, [base, item, editable]);
  useEffect(() => {
    const want = focusNext.current;
    const el = want && (want === 'add' ? addButton.current : fields.current.get(want));
    if (!el) return; // not drawn yet: the next render has it
    focusNext.current = null;
    el.focus?.();
  });

  const dirty = (editable && base != null && draftChanged(draft, base.rows)) || unsaved != null;
  const saving = state === 'saving';
  // Back, a link and a reload ask first while there is unsaved text. A save in flight is never walked away from.
  useLeaveGuard(dirty, undefined, () => { if (!saving) setAsking(true); return false; }, () => leaving.current);
  const leave = (saved = false) => { leaving.current = true; setAsking(false); onClose(saved); };
  const close = () => { if (saving) return; if (dirty) setAsking(true); else leave(); };

  const change = (key, name, value) => {
    setDraft((rows) => rows.map((r) => (r.key === key ? { ...r, [name]: value } : r)));
    setErrors((e) => { if (!e?.[key]) return e; const next = { ...e }; delete next[key]; return next; });
  };
  const remove = (key) => {
    const at = draft.findIndex((r) => r.key === key);
    const next = draft[at + 1] ?? draft[at - 1];
    focusNext.current = next ? `${next.key}:text` : 'add';
    setConfirming(null);
    setDraft((rows) => rows.filter((r) => r.key !== key));
  };
  const showErrors = (found) => {
    setErrors(found);
    setMessage(errorSummary(draft, found));
    const first = draft.find((r) => found[r.key]);
    if (first) focusNext.current = `${first.key}:${found[first.key].field}`;
  };
  const save = async () => {
    if (saving || !base) return;
    setConfirming(null);
    const { ok, errors: found, rows, keys } = checkDraft(draft);
    if (!ok) { setState('edit'); showErrors(found); return; }
    setErrors(null);
    if (!draftChanged(draft, base.rows)) { leave(); return; }
    setState('saving');
    setMessage(`Saving key results for ${item.objective}`);
    try {
      await onSave(rows, base.token);
      leave(true);
    } catch (cause) {
      const kind = saveFailure(cause);
      setMessage('');
      if (kind === 'invalid') {
        setState('edit');
        showErrors({ [keys[cause.data.row]]: { field: cause.data.field || 'text', message: cause.message } });
      } else {
        if (kind === 'changed') setUnsaved(draft);
        setState(kind);
      }
    }
  };
  const reload = async () => {
    setState('reloading'); setReloadFailed(false);
    try {
      const fresh = await onReload();
      setBase(fresh?.key_results ? { rows: fresh.key_results, token: fresh.key_results_token } : null);
      setDraft(draftOf(fresh?.key_results));
      setMessage('The stored key results are shown. Your unsaved text is below them, to copy.');
      setState('edit');
    } catch { setReloadFailed(true); setState('changed'); }
  };

  const changed = state === 'changed' || state === 'reloading';
  const form = editable && base && !changed;
  const locked = saving || state === 'refused';
  const retryRead = () => { onReload().catch(() => { /* the sheet still says Unavailable */ }); };
  const name = item?.objective;
  const sub = [item ? item.quarter || 'No quarter recorded' : null, item ? horizonOf(item.kanban_status) || 'No column' : null, 'How you’ll know this objective is met.'].filter(Boolean).join(' · ');
  const canSave = loading || (form && state !== 'refused');

  return (
    <>
      <Sheet title={name ? `Key results · ${name}` : 'Key results'} sub={sub} onClose={close} testId="key-results-sheet"
        initialFocus={initialFocus}
        footer={(
          <div className="kr-actions">
            {!canSave && !changed && <span>{state === 'refused' ? 'Your text stays here to copy · Save is not offered' : 'Save is not offered'}</span>}
            {canSave
              ? <><button type="button" className="kr-button" onClick={close} disabled={saving} data-testid="button-key-results-cancel">Cancel</button>
                <button type="button" className="kr-button is-primary" onClick={save} disabled={loading || saving} data-testid="button-key-results-save">{saving ? 'Saving…' : 'Save key results'}</button></>
              : <button type="button" className="kr-button" onClick={close} data-testid="button-key-results-close">Close</button>}
          </div>
        )}>
        <div className="kr-body">
          <p role="status" aria-live="polite" className="sr-only" data-testid="key-results-live">{loading ? 'Loading key results' : message}</p>
          {loading && <Skeleton />}
          {state === 'failed' && <Banner tone="failed" glyph="!" title="Not saved" role="alert"><p>The key results could not be written. Your edits are kept.</p><button type="button" className="kr-button" onClick={save} data-testid="button-key-results-retry">Try again</button></Banner>}
          {state === 'refused' && <Banner tone="refused" glyph="⊘" title="Not saved" role="alert"><p>You can no longer edit this venture. Ask its founder for access.</p></Banner>}
          {changed && (
            <Banner tone="changed" glyph="!" title="These key results changed since you opened them, perhaps by a sync or the OKR editor. Nothing was saved." role="alert">
              <p>Reload shows the stored rows. Your unsaved text stays beside them to copy.</p>
              {reloadFailed && <p>The stored rows could not be read. Try Reload again.</p>}
              <button type="button" className="kr-button is-primary" onClick={reload} disabled={state === 'reloading'} data-testid="button-key-results-reload">{state === 'reloading' ? 'Reloading…' : 'Reload'}</button>
            </Banner>
          )}
          {item && !item.key_results && !changed && <>{unavailable(retryRead, 'block')}<p className="kr-hint">The By quarter rows, Back and the other views still work.</p></>}
          {item?.key_results && !editable && !changed && (
            <>
              {source
                ? <Banner tone="readonly" glyph="⊘" title={sourceWords(source, canWrite)}><p>Key results and progress are set there; each sync replaces them.</p></Banner>
                : <Banner tone="readonly" glyph="⊘" title="Read only"><p>The venture’s founder edits key results.</p></Banner>}
              {item.key_results.length ? <Lines item={item} elsewhere /> : <p className="kr-progress">No key results recorded <StateChip kind="not_recorded" /></p>}
            </>
          )}
          {form && (
            <>
              {draft.map((row, i) => (
                <RowCard key={row.key} row={row} n={i + 1} error={errors?.[row.key]} note={unitNote(row)} checked={errors != null} locked={locked} readOnly={locked}
                  confirming={confirming === row.key && !locked}
                  fieldRef={(key, name2, el) => { fields.current.set(`${key}:${name2}`, el); if (i === 0 && name2 === 'text') firstField.current = el; }}
                  onChange={(name2, value) => change(row.key, name2, value)}
                  // Owner question 2, option A: a row with recorded progress is removed only after a confirm that names it.
                  onRemove={() => { if (row.stored?.current == null) remove(row.key); else { focusNext.current = `${row.key}:keep`; setConfirming(row.key); } }}
                  onConfirm={() => remove(row.key)} onKeep={() => { focusNext.current = `${row.key}:text`; setConfirming(null); }} />
              ))}
              {state !== 'refused' && (
                <div className="kr-add">
                  <button type="button" className="kr-button" ref={addButton} disabled={saving} data-testid="button-key-result-add"
                    onClick={() => { const row = newRow(); focusNext.current = `${row.key}:text`; setDraft((rows) => [...rows, row]); }}>+ Add a key result</button>
                  <span>New rows join at the end; rows are not reordered.</span>
                </div>
              )}
              <p className="kr-hint">Progress is not set here. It keeps whatever the OKR editor, your Sheet or Notion last recorded.</p>
            </>
          )}
          {unsaved && <Unsaved rows={unsaved} />}
        </div>
      </Sheet>
      {asking && (
        <Lightbox label="Discard your changes?" title="Discard your changes?" onClose={() => setAsking(false)} width={420} phone="sheet" testId="key-results-discard" initialFocus={keepEditing}>
          <div className="kr-discard">
            <p>Your edits to {name} are not saved yet.</p>
            <button type="button" ref={keepEditing} className="kr-button is-primary" onClick={() => setAsking(false)} data-testid="button-key-results-keep-editing">Keep editing</button>
            <button type="button" className="kr-button is-danger" onClick={() => leave()} data-testid="button-key-results-discard">Discard</button>
            <p className="kr-hint">Discard closes the sheet; the row keeps its stored key results.</p>
          </div>
        </Lightbox>
      )}
    </>
  );
}
