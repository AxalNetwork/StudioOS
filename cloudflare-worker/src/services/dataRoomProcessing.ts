/**
 * D10619 (#10619): the rules a data-room file passes before its text is read, searched, shown or deleted.
 *
 *   `verifyFile`      what the bytes are, checked against the permitted list before any converter sees them.
 *   `passageSpans`    the passages with their place in the text, and how much of the text they cover.
 *   `usableFiles`     which files may be read right now: live, not on hold, not erased, still the version that was read.
 *   `holdFile`        a hold: the file stays, its text leaves the search store at once, and nothing purges it.
 *   `openCleanup` …   one row per store a file must still leave, so a delete that stopped half-way is visible.
 *
 * D1 decides in every case; the search index is never asked who may read. Codes and counts in logs, never a name.
 */
import type { Env } from '../types';
import { liveFiles } from './dataRoomTrash';
import { SUPPRESSION_BUCKET, suppressionKeyHash } from './recordErasure';

export const MAX_FILE_BYTES = 20 * 1024 * 1024;
export type FileType = 'pdf' | 'docx' | 'xlsx' | 'text' | 'png' | 'jpeg';
export type QuarantineReason = 'empty' | 'too_large' | 'unsupported_type' | 'type_mismatch';
export type Verified = { ok: true; type: FileType } | { ok: false; reason: QuarantineReason };

const OOXML = 'application/vnd.openxmlformats-officedocument.';
/** What a declared content type claims to be. A type not here claims nothing the bytes can contradict. */
const DECLARED: Record<string, FileType> = {
  'application/pdf': 'pdf', [`${OOXML}wordprocessingml.document`]: 'docx', [`${OOXML}spreadsheetml.sheet`]: 'xlsx',
  'text/plain': 'text', 'text/csv': 'text', 'text/markdown': 'text', 'image/png': 'png', 'image/jpeg': 'jpeg', 'image/jpg': 'jpeg',
};
const starts = (b: Uint8Array, ...sig: number[]) => b.length >= sig.length && sig.every((x, i) => b[i] === x);

function typeOf(b: Uint8Array, declared: string): FileType | null {
  const bom = starts(b, 0xef, 0xbb, 0xbf) ? 3 : 0;
  if (starts(b.subarray(bom), 0x25, 0x50, 0x44, 0x46, 0x2d)) return 'pdf';
  if (starts(b, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'png';
  if (starts(b, 0xff, 0xd8, 0xff)) return 'jpeg';
  if (starts(b, 0x50, 0x4b, 0x03, 0x04)) {
    // An Office file names its main part in the zip's directory, which sits at the end.
    const tail = new TextDecoder('latin1').decode(b.subarray(Math.max(0, b.length - 2_000_000)));
    if (!tail.includes('[Content_Types].xml')) return null;
    return tail.includes('word/document.xml') ? 'docx' : tail.includes('xl/workbook.xml') ? 'xlsx' : null;
  }
  // Text has no signature, so it must be declared as text and be readable as text. A browser on a computer with Excel
  // declares a .csv as `application/vnd.ms-excel`. Excel also saves one in the computer's own encoding, not UTF-8: such
  // bytes count as text when they hold no control character but a tab, a line end or a form feed.
  if (DECLARED[declared] !== 'text' && declared !== 'application/vnd.ms-excel') return null;
  // UTF-16 marks itself, and its text would read as noise.
  if (starts(b, 0xff, 0xfe) || starts(b, 0xfe, 0xff)) return null;
  return b.some((x) => x < 0x20 && x !== 9 && x !== 10 && x !== 12 && x !== 13) ? null : 'text';
}

/** The file's type from its own bytes, or why nothing may be read from it. */
export function verifyFile(bytes: Uint8Array, declaredType: string | null): Verified {
  if (!bytes.length) return { ok: false, reason: 'empty' };
  if (bytes.length > MAX_FILE_BYTES) return { ok: false, reason: 'too_large' };
  const declared = String(declaredType ?? '').split(';')[0].trim().toLowerCase();
  const type = typeOf(bytes, declared);
  const claimed = DECLARED[declared];
  if (type && claimed && claimed !== type) return { ok: false, reason: 'type_mismatch' };
  if (!type) return { ok: false, reason: claimed && claimed !== 'text' ? 'type_mismatch' : 'unsupported_type' };
  return { ok: true, type };
}

export const sha256Hex = async (bytes: Uint8Array): Promise<string> =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource))].map((b) => b.toString(16).padStart(2, '0')).join('');

// ── Passages and coverage ────────────────────────────────────────────────────

export type Span = { text: string; start: number; end: number };
export type Spans = { text: string; spans: Span[]; total: number; chars_kept: number; chars_total: number };

/**
 * Passages of at most `size` characters, cut at a paragraph or sentence where one is near, overlapping by `overlap`.
 * At most `max` are kept; `total` counts every passage the text would make, so a cut is never silent.
 */
export function passageSpans(raw: string, size: number, overlap: number, max: number): Spans {
  const t = String(raw || '').replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  const spans: Span[] = [];
  let total = 0; let at = 0; let covered = 0;
  while (at < t.length) {
    let end = Math.min(t.length, at + size);
    if (end < t.length) {
      const from = at + Math.floor(size * 0.6);
      const window = t.slice(from, end);
      const cut = Math.max(window.lastIndexOf('\n\n'), window.lastIndexOf('. '));
      if (cut > 0) end = from + cut + 1;
    }
    const piece = t.slice(at, end);
    const text = piece.trim();
    if (text) {
      total += 1;
      if (spans.length < max) {
        const start = at + piece.indexOf(text);
        spans.push({ text, start, end: start + text.length });
        covered = end;
      }
    }
    if (end >= t.length) break;
    at = Math.max(end - overlap, at + 1);
  }
  return { text: t, spans, total, chars_kept: covered, chars_total: t.length };
}

export type Coverage = 'complete' | 'partial' | 'not_recorded';
/** How much of the file a passage's index run read. Only a run that kept every passage is complete. */
export function coverageOf(kept: number | null | undefined, total: number | null | undefined): Coverage {
  if (total == null || kept == null) return 'not_recorded';
  return Number(kept) >= Number(total) ? 'complete' : 'partial';
}

// ── Which files may be read now ──────────────────────────────────────────────

export type UsableFile = { id: number; uid: string; name: string; r2_key: string };

/** Of these object keys, the ones the erasure ledger says were erased (D6654). A restore never brings them back. */
export async function erasedKeys(env: Pick<Env, 'DB'>, keys: readonly string[]): Promise<Set<string>> {
  const list = [...new Set(keys)];
  if (!list.length) return new Set();
  const hashes = await Promise.all(list.map(suppressionKeyHash));
  const rows = await env.DB.prepare('SELECT key_hash FROM record_suppression_ledger WHERE bucket = ? AND key_hash IN (SELECT value FROM json_each(?))')
    .bind(SUPPRESSION_BUCKET, JSON.stringify(hashes)).all<{ key_hash: string }>();
  const gone = new Set((rows.results || []).map((r) => r.key_hash));
  return new Set(list.filter((_, i) => gone.has(hashes[i])));
}

/** Of these files, the ones whose content may be used now: in this venture, not in Trash, not on hold, not erased. */
export async function usableFiles(env: Pick<Env, 'DB'>, projectId: number, fileIds: readonly number[]): Promise<Map<number, UsableFile>> {
  if (!fileIds.length) return new Map();
  const rows = (await env.DB.prepare(
    `SELECT f.id, f.uid, f.name, f.r2_key FROM data_room_files f
      WHERE f.project_id = ? AND f.id IN (SELECT value FROM json_each(?))
        AND NOT EXISTS (SELECT 1 FROM data_room_file_holds h WHERE h.file_id = f.id)${await liveFiles(env.DB, 'f')}`,
  ).bind(projectId, JSON.stringify([...new Set(fileIds)])).all<UsableFile>()).results || [];
  const gone = await erasedKeys(env, rows.map((r) => String(r.r2_key)));
  return new Map(rows.filter((r) => !gone.has(String(r.r2_key))).map((r) => [Number(r.id), r]));
}

/** Whether an outside reader may open this object now. A file on hold or erased answers as one that is not there. */
export async function mayServe(env: Pick<Env, 'DB'>, projectId: number, fileId: number, key: string): Promise<boolean> {
  return (await usableFiles(env, projectId, [fileId])).get(Number(fileId))?.r2_key === key;
}

// ── Holds ────────────────────────────────────────────────────────────────────

export const isHeld = async (env: Pick<Env, 'DB'>, fileId: number): Promise<boolean> =>
  !!(await env.DB.prepare('SELECT 1 AS held FROM data_room_file_holds WHERE file_id = ?').bind(fileId).first());

/** Put a file on hold. `forget` is `forgetFile`: its passages leave D1 with the hold, so no other reader finds them. */
export async function holdFile(env: Env, projectId: number, fileId: number, reason: 'legal' | 'review', forget: (fileId: number) => Promise<void>): Promise<boolean> {
  const r = await env.DB.prepare(`INSERT INTO data_room_file_holds (file_id, project_id, reason)
    SELECT id, project_id, ? FROM data_room_files WHERE id = ? AND project_id = ?${await liveFiles(env.DB)} ON CONFLICT (file_id) DO NOTHING`).bind(reason, fileId, projectId).run();
  if (!r.meta.changes) return false;
  await forget(fileId);
  return true;
}
/** Release a hold. The file is read again from its bytes by the next index run, never from what was kept before. */
export async function releaseHold(env: Env, projectId: number, fileId: number): Promise<boolean> {
  return (await env.DB.prepare('DELETE FROM data_room_file_holds WHERE file_id = ? AND project_id = ?').bind(fileId, projectId).run()).meta.changes === 1;
}

// ── Clean-up owed, by store ──────────────────────────────────────────────────

export type CleanupStore = 'file_objects' | 'passages' | 'vector_index';

/** Record what a file must still leave, before anything is deleted. A store already owed for the file keeps its row and gains the refs. */
export async function openCleanup(env: Pick<Env, 'DB'>, projectId: number, fileId: number, stores: Partial<Record<CleanupStore, readonly string[]>>): Promise<void> {
  const list = Object.entries(stores) as Array<[CleanupStore, readonly string[]]>;
  if (!list.length) return;
  await env.DB.batch(list.flatMap(([store, refs]) => [
    env.DB.prepare(`UPDATE data_room_cleanup SET refs = (SELECT json_group_array(value) FROM (SELECT value FROM json_each(refs) UNION SELECT value FROM json_each(?)))
      WHERE file_id = ? AND store = ? AND done_at IS NULL`).bind(JSON.stringify(refs), fileId, store),
    env.DB.prepare(`INSERT INTO data_room_cleanup (project_id, file_id, store, refs) SELECT ?, ?, ?, ?
      WHERE NOT EXISTS (SELECT 1 FROM data_room_cleanup WHERE file_id = ? AND store = ? AND done_at IS NULL)`)
      .bind(projectId, fileId, store, JSON.stringify(refs), fileId, store),
  ]));
}
export async function closeCleanup(env: Pick<Env, 'DB'>, fileId: number, store: CleanupStore): Promise<void> {
  await env.DB.prepare("UPDATE data_room_cleanup SET done_at = datetime('now'), attempts = attempts + 1 WHERE file_id = ? AND store = ? AND done_at IS NULL").bind(fileId, store).run();
}

/**
 * Delete every vector this file still owes, from earlier deletes too, and close the row; a failure leaves the row owed
 * with one more attempt. An id a later index run wrote again is live and is left alone. The row closes only while it
 * names what was deleted here: refs added meanwhile stay owed.
 */
export async function deleteVectors(env: Pick<Env, 'DB'>, index: { deleteByIds(ids: string[]): Promise<unknown> } | null, fileId: number): Promise<boolean> {
  if (!index) return false;
  const owed = await env.DB.prepare("SELECT id, refs FROM data_room_cleanup WHERE file_id = ? AND store = 'vector_index' AND done_at IS NULL").bind(fileId).first<{ id: number; refs: string }>();
  if (!owed) return true;
  const ids = ((await env.DB.prepare('SELECT value FROM json_each(?) WHERE value NOT IN (SELECT vector_id FROM data_room_passages WHERE file_id = ?)')
    .bind(owed.refs, fileId).all<{ value: string }>()).results || []).map((x) => x.value);
  try {
    for (let i = 0; i < ids.length; i += 100) await index.deleteByIds(ids.slice(i, i + 100));
  } catch {
    await env.DB.prepare("UPDATE data_room_cleanup SET attempts = attempts + 1 WHERE file_id = ? AND store = 'vector_index' AND done_at IS NULL").bind(fileId).run();
    console.warn(JSON.stringify({ event: 'data_room_cleanup_owed', store: 'vector_index', count: ids.length }));
    return false;
  }
  const r = await env.DB.prepare("UPDATE data_room_cleanup SET done_at = datetime('now'), attempts = attempts + 1 WHERE id = ? AND refs = ? AND done_at IS NULL").bind(owed.id, owed.refs).run();
  return r.meta.changes === 1;
}

/** Try again what the index still owes. */
export async function retryVectorCleanup(env: Pick<Env, 'DB'>, index: { deleteByIds(ids: string[]): Promise<unknown> } | null, limit = 50): Promise<{ done: number; owed: number }> {
  if (!index) return { done: 0, owed: 0 };
  const rows = (await env.DB.prepare("SELECT file_id FROM data_room_cleanup WHERE store = 'vector_index' AND done_at IS NULL ORDER BY attempts, id LIMIT ?")
    .bind(limit).all<{ file_id: number }>()).results || [];
  let done = 0;
  for (const r of rows) if (await deleteVectors(env, index, Number(r.file_id))) done += 1;
  return { done, owed: rows.length - done };
}

/** What is still owed, by store: counts and the oldest date. No file, venture or name. */
export async function cleanupOwed(env: Pick<Env, 'DB'>): Promise<Array<{ store: CleanupStore; owed: number; oldest: string }>> {
  return (await env.DB.prepare('SELECT store, COUNT(*) AS owed, MIN(opened_at) AS oldest FROM data_room_cleanup WHERE done_at IS NULL GROUP BY store ORDER BY store')
    .all<{ store: CleanupStore; owed: number; oldest: string }>()).results || [];
}
