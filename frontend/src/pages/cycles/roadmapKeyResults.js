/**
 * D8776 part 6 (#8776, boards BLR09 to BLR09F) — the key-result editor's rules, with no React in them: the
 * address that opens it, the draft it edits, what Save sends, and what each refusal means.
 *
 * Each row carries `position`, its place in the stored list (`null` for a new row), and Save sends it back, so
 * the Worker (`services/roadmapKeyResults.ts`) keeps every row's own progress when another row is removed.
 * Progress (`current`) is read, never edited and never sent.
 */

/** `?edit=key-results` beside `?item=` opens the editor, so Back and a reload reopen it. */
export const KEY_RESULTS_EDIT = 'key-results';

/** The editor's address on the current one: By quarter, on this item. */
export function openKeyResultsSearch(search, itemId) {
  const params = new URLSearchParams(search);
  params.set('view', 'quarters');
  params.set('item', String(itemId));
  params.set('edit', KEY_RESULTS_EDIT);
  return `?${params}`;
}

/** The same address with the editor closed. */
export function closeKeyResultsSearch(search) {
  const params = new URLSearchParams(search);
  params.delete('edit');
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

const words = (v) => (typeof v === 'string' ? v.trim() : '');
let made = 0;
/** A new, empty row; it joins at the end (owner question 3, option A). */
export const newRow = () => ({ key: `new-${(made += 1)}`, position: null, text: '', target: '', unit: '', stored: null });

/** The stored rows as editable text. An item with none starts with one empty row (BLR09B). */
export function draftOf(rows) {
  const list = Array.isArray(rows) ? rows : [];
  if (!list.length) return [newRow()];
  return list.map((r) => ({ key: `row-${r.position}`, position: r.position, text: r.text ?? '', target: r.target == null ? '' : String(r.target), unit: r.unit ?? '', stored: r }));
}

export const isEmptyNewRow = (row) => row.position === null && !words(row.text) && !words(row.target) && !words(row.unit);
const rowChanged = (row) => row.position === null ? !isEmptyNewRow(row)
  : words(row.text) !== words(row.stored.text) || words(row.target) !== (row.stored.target == null ? '' : String(row.stored.target)) || words(row.unit) !== words(row.stored.unit);

/** Whether the draft differs from what is stored: a removal, an edit, or a new row with something in it. */
export function draftChanged(draft, rows) {
  return draft.filter((r) => r.position !== null).length !== (Array.isArray(rows) ? rows.length : 0) || draft.some(rowChanged);
}

/** BLR09's note under a row whose unit was edited while it has progress: the number does not convert itself. */
export function unitNote(row) {
  if (row.stored?.current == null || words(row.unit) === words(row.stored.unit)) return null;
  return `Progress stays ${row.stored.current}. Check it still counts ${words(row.unit) ? `in ${words(row.unit)}` : 'without a unit'}.`;
}

const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)$/;
export const TARGET_ERROR = 'Write the target as a number, like 40';
export const WORDING_ERROR = 'A key result needs its wording';

/**
 * What Save does with the draft (BLR09D Invalid): `errors` by row key, or the `rows` to send. An empty new row
 * is dropped, never sent. `keys` says which draft row each sent row is, so a refusal that names a row finds it.
 */
export function checkDraft(draft) {
  const errors = {};
  const rows = [], keys = [];
  for (const row of draft) {
    if (isEmptyNewRow(row)) continue;
    const target = words(row.target);
    if (!words(row.text)) errors[row.key] = { field: 'text', message: WORDING_ERROR };
    else if (target && !(NUMBER.test(target) && Number.isFinite(Number(target)))) errors[row.key] = { field: 'target', message: TARGET_ERROR };
    rows.push({ position: row.position, text: words(row.text), target: target ? Number(target) : null, unit: words(row.unit) || null });
    keys.push(row.key);
  }
  return { errors, rows, keys, ok: Object.keys(errors).length === 0 };
}

/** The sentence a screen reader hears when Save finds rows to fix. */
export function errorSummary(draft, errors) {
  const bad = draft.map((row, i) => (errors[row.key] ? `row ${i + 1}, ${errors[row.key].message}` : null)).filter(Boolean);
  return `Not saved. ${bad.length} key result${bad.length === 1 ? ' needs' : 's need'} a fix: ${bad.join('. ')}.`;
}

/**
 * Which state a failed Save is in (BLR09D):
 *   changed  409: the stored rows are not the ones that were read, or a sync now sets them;
 *   refused  403 or 404: this reader can no longer edit the item;
 *   invalid  400 naming a row;
 *   failed   anything else, a save with no answer included.
 */
export function saveFailure(error) {
  const status = Number(error?.status);
  if (status === 409) return 'changed';
  if (status === 403 || status === 404) return 'refused';
  if (status === 400 && Number.isInteger(error?.data?.row)) return 'invalid';
  return 'failed';
}

/** The item's progress as the row says it: the Worker's average, or why there is none. Never 0% for none. */
export function progressWords(item) {
  if (item?.progress != null) {
    const n = Number(item.progress_counted) || 0;
    return { recorded: true, text: `Progress ${Math.round(item.progress * 100)}% · average of ${n} key result${n === 1 ? '' : 's'} with a target and a current value` };
  }
  const zeroTarget = (item?.key_results || []).some((r) => r.target === 0 && r.current != null);
  return { recorded: false, text: zeroTarget ? 'a target of 0 gives no percentage' : 'no key result has both a target and a current value' };
}

/** "12 / 40 farms", as one string: the remove confirm, and the unsaved text beside the stored rows. */
export function figureText({ current, target, unit }, withCurrent = true) {
  const u = words(unit) ? ` ${words(unit)}` : '';
  if (target == null || target === '') return withCurrent ? `${current ?? 'Not recorded'}${u}` : u.trim();
  return `${withCurrent ? `${current ?? 'Not recorded'} / ` : ''}${target}${u}`;
}

/** The connection that sets an item's key results, as the row's chip says it. A reader is not told it is theirs. */
export function sourceWords(source, own = true) {
  if (source === 'google_sheet') return own ? 'From your Google Sheet' : 'From a Google Sheet';
  return source === 'notion' ? 'From Notion' : null;
}
