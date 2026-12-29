/**
 * D8776 part 6 (#8776, boards BLR09 to BLR09F) — a roadmap item's key results: what the page reads, and the
 * one rule that edits them without touching progress.
 *
 * `roadmap_okrs.key_results_json` is a list of `{ text, target, current, unit }`. `current` is the recorded
 * progress, written by the OKR editor (`PUT /api/progress/roadmap/okr/:id`) and by the Google Sheet and Notion
 * feeds. The key-result editor writes only the wording, the target and the unit, so:
 *
 *   - THE ROW'S IDENTITY IS ITS STORED POSITION. The rows have no id. Each row the page reads carries
 *     `position`, its index in the stored list, and each row it sends back names that position (`null` for a
 *     new row). A stored position the body leaves out is a removal, and because every kept row says which
 *     stored row it is, removing row 0 never moves row 1's progress onto it.
 *   - THE TOKEN IS THE WHOLE STORED VALUE, `current` included, as SHA-256. A position means something only
 *     against the list it was read from, so any change to that list since is `stale` and nothing is written.
 *     The write itself is conditional on the same value (`writeKeyResults`), so a feed landing between the
 *     check and the write is refused too.
 *   - A FED ITEM IS READ ONLY (owner question 1, option A): its Sheet or Notion replaces the list at each sync.
 *     The source is the connector ledger's (`connector_fed_items`), and only while that connection exists.
 *     A GitHub issue feeds the title, never the key results, so it does not lock them.
 *
 * `keyResultsProgress` is the one average, moved here from `serializeOkr` (`routes/progress.ts`), which calls it.
 */
import type { Env } from '../types';

export type KeyResultSource = 'google_sheet' | 'notion';
export type KeyResultRow = { position: number; text: string; target: number | null; current: number | null; unit: string | null };
export type KeyResultsView = {
  /** `null` when the stored list, or the connection feeding it, could not be read: never an empty list. */
  key_results: KeyResultRow[] | null;
  key_results_token: string | null;
  key_results_source: KeyResultSource | null;
  /** 0 to 1, over the rows `progress_counted` counts; `null`, never 0, when it counts none. */
  progress: number | null;
  progress_counted: number;
};

export const KEY_RESULTS_MAX = 50;
export const KEY_RESULT_TEXT_MAX = 300;
export const KEY_RESULT_UNIT_MAX = 40;

const numberOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const wordOrNull = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const asRecord = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});

/** The stored list; `[]` when none was ever stored, `null` when what is stored is not a list. */
export function storedKeyResults(json: string | null | undefined): unknown[] | null {
  if (json == null || json === '') return [];
  try {
    const list = JSON.parse(json);
    return Array.isArray(list) ? list : null;
  } catch { return null; }
}

/** One row per stored entry, so a position always names the entry it was read from. */
export function keyResultRows(stored: readonly unknown[]): KeyResultRow[] {
  return stored.map((entry, position) => {
    const kr = asRecord(entry);
    return { position, text: wordOrNull(kr.text) ?? '', target: numberOrNull(kr.target), current: numberOrNull(kr.current), unit: wordOrNull(kr.unit) };
  });
}

/**
 * The item's progress: the average of current / target, each held to [0, 1], over the key results that have
 * both and a target other than 0. Mirrors backend.app.api.routes.progress._serialize_okr.
 */
export function keyResultsProgress(krs: readonly unknown[]): { progress: number | null; counted: number } {
  const ratios: number[] = [];
  for (const entry of krs) {
    const { target, current } = asRecord(entry);
    if (typeof target === 'number' && target !== 0 && typeof current === 'number') ratios.push(Math.max(0, Math.min(1, current / target)));
  }
  if (!ratios.length) return { progress: null, counted: 0 };
  return { progress: Math.round((ratios.reduce((a, b) => a + b, 0) / ratios.length) * 1000) / 1000, counted: ratios.length };
}

/** The stored value as an opaque token. NULL and '' are different values, so they have different tokens. */
export async function keyResultsToken(json: string | null | undefined): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(json ?? null)));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** What a page reads for one item. */
export async function keyResultsView(json: string | null | undefined, source: KeyResultSource | null): Promise<KeyResultsView> {
  const stored = storedKeyResults(json);
  if (!stored) return { ...UNREADABLE_KEY_RESULTS, key_results_source: source };
  const { progress, counted } = keyResultsProgress(stored);
  return { key_results: keyResultRows(stored), key_results_token: await keyResultsToken(json), key_results_source: source, progress, progress_counted: counted };
}

export const UNREADABLE_KEY_RESULTS: KeyResultsView = Object.freeze({
  key_results: null, key_results_token: null, key_results_source: null, progress: null, progress_counted: 0,
});

/** The ledger kinds whose sync replaces an item's key results, and what each is called. */
const FED_BY: Record<string, KeyResultSource> = { roadmap_row: 'google_sheet', notion_fact: 'notion' };

/** Every item's key results for one roadmap. Throws when either store cannot be read; the caller says Unavailable. */
export async function roadmapKeyResults(env: Env, projectId: number): Promise<Map<number, KeyResultsView>> {
  const [items, fed] = await Promise.all([
    env.DB.prepare('SELECT id, key_results_json FROM roadmap_okrs WHERE project_id = ?').bind(projectId).all<{ id: number; key_results_json: string | null }>(),
    env.DB.prepare(`SELECT f.local_id, f.kind FROM connector_fed_items f JOIN integrations i ON i.id = f.integration_id
      JOIN roadmap_okrs o ON o.id = f.local_id AND o.project_id = ?
      WHERE f.local_table = 'roadmap_okrs' AND f.kind IN ('roadmap_row', 'notion_fact') ORDER BY f.id DESC`)
      .bind(projectId).all<{ local_id: number; kind: string }>(),
  ]);
  const sources = new Map((fed.results || []).map((f) => [Number(f.local_id), FED_BY[f.kind]]));
  return new Map(await Promise.all((items.results || []).map(async (o) =>
    [Number(o.id), await keyResultsView(o.key_results_json, sources.get(Number(o.id)) ?? null)] as const)));
}

/** The connection that sets one item's key results, or null when they are set by hand. */
export async function keyResultsSource(env: Env, itemId: number): Promise<KeyResultSource | null> {
  const row = await env.DB.prepare(`SELECT f.kind FROM connector_fed_items f JOIN integrations i ON i.id = f.integration_id
    WHERE f.local_table = 'roadmap_okrs' AND f.local_id = ? AND f.kind IN ('roadmap_row', 'notion_fact') ORDER BY f.id LIMIT 1`)
    .bind(itemId).first<{ kind: string }>();
  return row ? FED_BY[row.kind] ?? null : null;
}

export type KeyResultsRefusal = { code: string; message: string; row?: number; field?: 'text' | 'target' | 'unit' };
const refused = (code: string, message: string, row?: number, field?: 'text' | 'target' | 'unit') =>
  ({ refusal: { code, message, ...(row === undefined ? {} : { row }), ...(field ? { field } : {}) } });

/**
 * The stored list with the sent rows merged in. A kept row starts from its own stored entry, so its `current`,
 * and any key this editor does not know, stay as they are; a value the body did not change is not rewritten.
 * A new row is `{ text, target, unit, current: null }`.
 */
export function mergeKeyResults(stored: readonly unknown[], sent: unknown): { merged: unknown[] } | { refusal: KeyResultsRefusal } {
  if (!Array.isArray(sent)) return refused('invalid_key_results', 'Send the key results as a list of rows.');
  if (sent.length > KEY_RESULTS_MAX && sent.length > stored.length) return refused('too_many_key_results', `An item holds at most ${KEY_RESULTS_MAX} key results.`);
  const before = keyResultRows(stored);
  const merged: unknown[] = [];
  let last = -1, added = false;
  for (const [i, raw] of sent.entries()) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return refused('invalid_key_results', 'Send the key results as a list of rows.', i);
    const row = raw as Record<string, unknown>;
    if (Object.hasOwn(row, 'current')) return refused('progress_not_set_here', 'Progress is not set here. Send the wording, the target and the unit only.', i);
    const position = row.position; // a missing one is refused with the unknown ones
    if (position !== null && (!Number.isInteger(position) || (position as number) < 0 || (position as number) >= before.length)) {
      return refused('unknown_key_result', 'That key result is not on this item.', i);
    }
    // Owner question 3, option A: rows are not reordered and new ones join at the end. It also refuses one stored row sent twice.
    if (position === null) added = true;
    else if (added || (position as number) <= last) return refused('key_results_order', 'Key results keep their order, and new ones join at the end.', i);
    else last = position as number;
    const old = position === null ? null : before[position as number];

    const text = wordOrNull(row.text);
    if (!text) return refused('key_result_needs_wording', 'A key result needs its wording', i, 'text');
    if (text !== old?.text && text.length > KEY_RESULT_TEXT_MAX) return refused('key_result_too_long', `Keep the wording to ${KEY_RESULT_TEXT_MAX} characters.`, i, 'text');
    const target = row.target ?? null;
    if (target !== null && numberOrNull(target) === null) return refused('key_result_target_not_a_number', 'Write the target as a number, like 40', i, 'target');
    if (row.unit != null && typeof row.unit !== 'string') return refused('invalid_key_results', 'Write the unit in words, like farms.', i, 'unit');
    const unit = wordOrNull(row.unit);
    if (unit !== (old?.unit ?? null) && (unit?.length ?? 0) > KEY_RESULT_UNIT_MAX) return refused('key_result_too_long', `Keep the unit to ${KEY_RESULT_UNIT_MAX} characters.`, i, 'unit');

    merged.push(old
      ? { ...asRecord(stored[old.position]), ...(text === old.text ? {} : { text }), ...(target === old.target ? {} : { target }), ...(unit === old.unit ? {} : { unit }) }
      : { text, target, current: null, unit });
  }
  return { merged };
}

export const KEY_RESULTS_CHANGED = 'These key results changed since you opened them, perhaps by a sync or the OKR editor. Nothing was saved.';
export const FED_REFUSAL: Record<KeyResultSource, string> = {
  google_sheet: 'These key results are set in the connected Google Sheet; each sync replaces them. Nothing was saved.',
  notion: 'These key results are set in Notion; each sync replaces them. Nothing was saved.',
};

/**
 * Writes the merged list only where the stored value is still `before` and no feed has taken the item since.
 * One conditional UPDATE, so the check and the write cannot be split. False means nothing was written.
 */
export async function writeKeyResults(env: Env, a: { projectId: number; itemId: number; before: string | null; after: string }): Promise<boolean> {
  const res = await env.DB.prepare(`UPDATE roadmap_okrs SET key_results_json = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND project_id = ? AND key_results_json IS ?
      AND NOT EXISTS (SELECT 1 FROM connector_fed_items f JOIN integrations i ON i.id = f.integration_id
        WHERE f.local_table = 'roadmap_okrs' AND f.local_id = roadmap_okrs.id AND f.kind IN ('roadmap_row', 'notion_fact'))`)
    .bind(a.after, a.itemId, a.projectId, a.before).run();
  return Number(res.meta?.changes ?? 0) === 1;
}

/** "Farms logging a harvest weekly · 12 / 40 farms": a missing side is said, never 0, and no unit ends at the number. */
export function keyResultLine(kr: Pick<KeyResultRow, 'text' | 'target' | 'current' | 'unit'>): string {
  const unit = kr.unit ? ` ${kr.unit}` : '';
  const figure = kr.target === null
    ? (kr.current === null ? 'Progress and target not recorded' : `${kr.current}${unit}, target not recorded`)
    : `${kr.current === null ? 'Not recorded' : kr.current} / ${kr.target}${unit}`;
  return `${kr.text || 'No wording recorded'} · ${figure}`;
}
