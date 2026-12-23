/**
 * #3938 part 2 (D1478 task 4, owner answer G = b) — search inside a data room.
 *
 * THE INDEX. A Vectorize index of its own, `axal-dataroom` (qwen3-embedding-0.6b,
 * 1024 dimensions, cosine), bound as `env.DATAROOM_INDEX`. Each file is read to
 * text (`env.AI.toMarkdown`, as the cap table's document read does), cut into
 * passages, and each passage is one vector whose metadata is its venture and
 * file. D1 keeps the passages (migration 765), so a hit is re-checked and shown
 * from D1, never from the index.
 *
 * ONE EMBEDDER, NEVER CHOSEN. An index is only as good as the model that built
 * it: a query embedded by any other model reads nonsense without an error. So
 * the model is fixed here (`EMBED_MODEL`), no rail lists a choice for it (D1478
 * `retrieve_index`, selectable: false), and a vector of any length but
 * `DIMENSIONS` is refused (`dimension_mismatch`): nothing is written, nothing
 * is searched.
 *
 * WHO READS WHAT. The founder and co-founders search the whole room. An
 * investor searches only the files their grant admits and, for NDA files, only
 * once the NDA is signed: the route passes `allowed`, the file ids the
 * investor's own listing shows, and every hit outside it is dropped after the
 * index answers. The index filter narrows to the venture; D1 decides.
 *
 * NOT SWITCHED ON. Until the owner creates the index and binds it (#1008),
 * `env.DATAROOM_INDEX` is absent and every call answers
 * `{ available: false, reason: 'Data room search is not switched on yet.' }`.
 *
 * Every model run goes through the router as the member who pressed (D765:
 * rail page and option), charged at its price. Every statement is bound.
 */
import { liveFiles } from './dataRoomTrash';
import { MAX_FILE_BYTES, coverageOf, deleteVectors, erasedKeys, openCleanup, passageSpans, sha256Hex, usableFiles, verifyFile, type Coverage, type FileType, type QuarantineReason, type Spans } from './dataRoomProcessing';
import type { Env } from '../types';
import { run as aiRun } from './aiRouter';
import { AI_SURFACE } from './aiSurfaces';
import { rank } from './ai/decide';

export const DATAROOM_INDEX = 'axal-dataroom';
export const EMBED_MODEL = '@cf/qwen/qwen3-embedding-0.6b';
export const DIMENSIONS = 1024;
export const PASSAGE_CHARS = 1200;
export const PASSAGE_OVERLAP = 150;
export const MAX_PASSAGES_PER_FILE = 200;
export const INDEX_BATCH = 5;
const NEAREST = 50;
const RESULTS = 8;
const QUERY_MAX = 500;
const SNIPPET = 320;

export const SEARCH_OPTION = 'search:data-room';
export const REASONS = {
  not_set_up: 'Data room search is not switched on yet.',
  dimension_mismatch: 'The search index and its model disagree, so nothing was searched or written.',
  unreadable: 'The data room could not be searched right now.',
  no_query: 'Type what to look for.',
  quarantined: 'That file could not be checked as a type search reads, so nothing was read from it.',
  changed: 'That file changed or is no longer open to search, so nothing was read from it.',
} as const;

export type Block<T> = { available: true; value: T } | { available: false; reason: string; code?: string };
export type SearchIndex = {
  upsert(vectors: Array<{ id: string; values: number[]; metadata: Record<string, number> }>): Promise<unknown>;
  deleteByIds(ids: string[]): Promise<unknown>;
  query(vector: number[], opts: { topK: number; filter: Record<string, number>; returnMetadata?: string }): Promise<{ matches: Array<{ id: string; score: number }> }>;
};
export type FileRow = { id: number; uid: string; name: string; r2_key: string; content_type: string | null; size_bytes: number | null };
/** D10619: the text with the digest and the verified type of the bytes it was read from. */
export type ExtractedText = { text: string; sha256: string | null; type: FileType | null };
export type SearchDeps = {
  index: SearchIndex | null;
  /** The file's text, or null when it holds none the reader can read; or why its bytes were refused, or that reading failed. */
  extract(file: FileRow): Promise<string | null | ExtractedText | { quarantined: QuarantineReason } | { failed: 'missing_object' | 'extract_failed' }>;
  /** One vector, or null when the run failed. Its length is checked by the caller. */
  embed(text: string): Promise<number[] | null>;
  /** Indices into `contexts`, best first, or null when the run failed. */
  rerank(query: string, contexts: string[]): Promise<number[] | null>;
};

/** Passages of at most PASSAGE_CHARS, cut at a paragraph or sentence where one is near, overlapping by PASSAGE_OVERLAP. */
export const passagesOf = (text: string): string[] => spansOf(text).spans.map((s) => s.text);
const spansOf = (text: string) => passageSpans(text, PASSAGE_CHARS, PASSAGE_OVERLAP, MAX_PASSAGES_PER_FILE);

export const vectorId = (fileId: number, seq: number) => `drf:${fileId}:${seq}`;
const okVector = (v: number[] | null): v is number[] => Array.isArray(v) && v.length === DIMENSIONS && v.every((x) => Number.isFinite(x));

/**
 * Take a file out of the search store. D1 first, so nothing reads the passages again; then the index. What the index
 * could not delete is recorded as owed (`data_room_cleanup`) and tried again by the daily sweep.
 */
export async function forgetFile(env: Env, deps: Pick<SearchDeps, 'index'>, fileId: number): Promise<void> {
  const rows = (await env.DB.prepare('SELECT vector_id, project_id FROM data_room_passages WHERE file_id = ?').bind(fileId).all<{ vector_id: string; project_id: number }>()).results || [];
  const ids = rows.map((r) => r.vector_id);
  if (ids.length) await openCleanup(env, Number(rows[0].project_id), fileId, { vector_index: ids });
  await env.DB.batch([
    env.DB.prepare('DELETE FROM data_room_passages WHERE file_id = ?').bind(fileId),
    env.DB.prepare('DELETE FROM data_room_search_state WHERE file_id = ?').bind(fileId),
  ]);
  if (ids.length) await deleteVectors(env, deps.index, fileId);
}

type State = { passages?: number; error?: string | null; read?: ExtractedText; spans?: Spans; quarantined?: boolean };
async function writeState(env: Env, projectId: number, file: FileRow, status: 'indexed' | 'no_text' | 'failed', s: State = {}) {
  await env.DB.prepare(
    `INSERT INTO data_room_search_state (file_id, project_id, status, passages, error, indexed_at, source_key, source_sha256, file_type, passages_total, chars_total, chars_kept, quarantined_at)
     VALUES (?, ?, ?, ?, ?, datetime('now'), ?, ?, ?, ?, ?, ?, CASE WHEN ? THEN datetime('now') END)
     ON CONFLICT(file_id) DO UPDATE SET status = excluded.status, passages = excluded.passages, error = excluded.error, indexed_at = excluded.indexed_at,
       source_key = excluded.source_key, source_sha256 = excluded.source_sha256, file_type = excluded.file_type, passages_total = excluded.passages_total,
       chars_total = excluded.chars_total, chars_kept = excluded.chars_kept, quarantined_at = excluded.quarantined_at`,
  ).bind(file.id, projectId, status, s.passages ?? 0, s.error ?? null, file.r2_key, s.read?.sha256 ?? null, s.read?.type ?? null,
    s.spans?.total ?? null, s.spans?.chars_total ?? null, s.spans?.chars_kept ?? null, s.quarantined ? 1 : 0).run();
}

/**
 * Index one file: read it, cut it, embed every passage, then replace its
 * vectors and passages. A wrong-length vector stops the file before anything
 * is written (`dimension_mismatch`).
 *
 * D10619: the file must be usable now (live, not on hold, not erased, still this object) before its bytes are read,
 * before its text goes to the embedder and again before anything is written, since a run over a long file takes a while.
 * A file refused on its bytes is quarantined and keeps no earlier passages.
 */
export async function indexFile(env: Env, deps: SearchDeps, projectId: number, file: FileRow): Promise<Block<{ passages: number; status: 'indexed' | 'no_text' }>> {
  if (!deps.index) return { available: false, reason: REASONS.not_set_up };
  const changed = async (): Promise<Block<never> | null> => ((await usableFiles(env, projectId, [file.id])).get(file.id)?.r2_key === file.r2_key
    ? null : { available: false, reason: REASONS.changed, code: 'changed' });
  const refuse = async (code: string, reason: string, s: State = {}): Promise<Block<never>> => {
    await forgetFile(env, deps, file.id);
    await writeState(env, projectId, file, 'failed', { ...s, error: code });
    return { available: false, reason, code };
  };
  const gone = await changed();
  // A file erased earlier that a restore brought back: its restored passages go too, and no later run picks it again.
  if (gone && (await erasedKeys(env, [file.r2_key])).size) return refuse('erased', REASONS.changed);
  if (gone) return gone;
  if (Number(file.size_bytes ?? 0) > MAX_FILE_BYTES) return refuse('too_large', 'That file is larger than search reads.', { quarantined: true });
  const got = await deps.extract(file);
  if (got && typeof got === 'object' && 'quarantined' in got) return refuse(got.quarantined, REASONS.quarantined, { quarantined: true });
  if (got && typeof got === 'object' && 'failed' in got) return refuse(got.failed, REASONS.unreadable);
  const read: ExtractedText = got && typeof got === 'object' ? got : { text: got ?? '', sha256: null, type: null };
  const spans = spansOf(read.text);
  if (!spans.spans.length) {
    await forgetFile(env, deps, file.id);
    await writeState(env, projectId, file, 'no_text', { read, spans });
    return { available: true, value: { passages: 0, status: 'no_text' } };
  }
  const beforeModel = await changed();
  if (beforeModel) return beforeModel;
  const vectors: number[][] = [];
  for (const p of spans.spans) {
    const v = await deps.embed(p.text);
    if (v === null) return refuse('embed_failed', REASONS.unreadable, { read });
    if (!okVector(v)) return { available: false, reason: REASONS.dimension_mismatch, code: 'dimension_mismatch' };
    vectors.push(v);
  }
  const beforeWrite = await changed();
  if (beforeWrite) return beforeWrite;
  await forgetFile(env, deps, file.id);
  const rows = spans.spans.map((_, seq) => ({ id: vectorId(file.id, seq), values: vectors[seq], metadata: { project_id: projectId, file_id: file.id } }));
  // D1 first, all or none, so every vector the index may hold has its id on a row a later delete reads.
  await env.DB.batch(spans.spans.map((p, seq) => env.DB.prepare(`INSERT INTO data_room_passages (project_id, file_id, seq, text, vector_id, char_start, char_end)
      SELECT ?, ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM data_room_file_holds WHERE file_id = ?)`)
    .bind(projectId, file.id, seq, p.text, vectorId(file.id, seq), p.start, p.end, file.id)));
  try { for (let i = 0; i < rows.length; i += 100) await deps.index.upsert(rows.slice(i, i + 100)); }
  catch (e) { await forgetFile(env, deps, file.id); throw e; }
  // The state is written last: until it says `indexed` for this object, no search shows these passages.
  await writeState(env, projectId, file, 'indexed', { passages: spans.spans.length, read, spans });
  // A hold, a removal or a new version that landed during the writes cleared what was there then, not what came after.
  const afterWrite = await changed();
  if (afterWrite) {
    await openCleanup(env, projectId, file.id, { vector_index: rows.map((r) => r.id) });
    await forgetFile(env, deps, file.id);
    await deleteVectors(env, deps.index, file.id);
    return afterWrite;
  }
  return { available: true, value: { passages: spans.spans.length, status: 'indexed' } };
}

/** The room's files that have no index row, or were replaced after it. Bounded. */
export async function filesToIndex(env: Env, projectId: number, limit = INDEX_BATCH): Promise<{ files: FileRow[]; remaining: number }> {
  // Both queries carry the same stale-file condition, written out so each query text is static.
  // D6073 — a file in Trash is not indexed; its passages stay until it is purged.
  const live = await liveFiles(env.DB, 'f');
  const rows = await env.DB.prepare(
    `SELECT f.id, f.uid, f.name, f.r2_key, f.content_type, f.size_bytes
       FROM data_room_files f LEFT JOIN data_room_search_state s ON s.file_id = f.id
      WHERE f.project_id = ? AND (s.file_id IS NULL OR datetime(f.updated_at) > datetime(s.indexed_at))
        AND NOT EXISTS (SELECT 1 FROM data_room_file_holds h WHERE h.file_id = f.id)${live}
      ORDER BY f.id LIMIT ?`,
  ).bind(projectId, limit).all<FileRow>();
  const count = await env.DB.prepare(
    `SELECT COUNT(*) AS n
       FROM data_room_files f LEFT JOIN data_room_search_state s ON s.file_id = f.id
      WHERE f.project_id = ? AND (s.file_id IS NULL OR datetime(f.updated_at) > datetime(s.indexed_at))
        AND NOT EXISTS (SELECT 1 FROM data_room_file_holds h WHERE h.file_id = f.id)${live}`,
  ).bind(projectId).first<{ n: number }>();
  const files = rows.results || [];
  return { files, remaining: Math.max(0, Number(count?.n ?? 0) - files.length) };
}

/** `coverage`: how much of the file was read; a passage of a partly read file is never a complete citation. `locator`: where the passage sits. */
export type Hit = { file_uid: string; file_name: string; snippet: string; score: number; coverage?: Coverage; locator?: { passage: number; start: number | null; end: number | null; source_sha256: string | null } };
/** The file ids a reader may see: null for the whole room, a set, or a function that asks again each time it matters. */
export type Allowed = Set<number> | null | (() => Promise<Set<number> | null>);

/**
 * Search one venture's room. `allowed` is the file ids the reader may see
 * (null: the whole room, for its founders). Embed, ask the index for the
 * venture's nearest passages, keep those D1 still holds and the reader may
 * see, rerank, and answer the best few with a snippet each.
 *
 * D10619: the reader's rights and the files' state are read after the index answers, before any passage goes to the
 * reranker, and again before the answer leaves. A passage counts only while its file's last read finished, of the
 * object the file holds now. What is withheld and what is not there answer alike: no hits, and no count.
 */
export async function searchRoom(env: Env, deps: SearchDeps, projectId: number, query: string, allowed: Allowed): Promise<Block<{ hits: Hit[] }>> {
  if (!deps.index) return { available: false, reason: REASONS.not_set_up };
  const q = String(query || '').trim().slice(0, QUERY_MAX);
  if (!q) return { available: false, reason: REASONS.no_query, code: 'no_query' };
  const v = await deps.embed(q);
  if (v === null) return { available: false, reason: REASONS.unreadable, code: 'embed_failed' };
  if (!okVector(v)) return { available: false, reason: REASONS.dimension_mismatch, code: 'dimension_mismatch' };
  const res = await deps.index.query(v, { topK: NEAREST, filter: { project_id: projectId }, returnMetadata: 'none' });
  const ids = [...new Set((res?.matches || []).map((m) => String(m.id)).filter((id) => /^drf:\d+:\d+$/.test(id)))];
  if (!ids.length) return { available: true, value: { hits: [] } };
  const readable = async (fileIds: number[]) => {
    const files = await usableFiles(env, projectId, fileIds);
    const mine = typeof allowed === 'function' ? await allowed() : allowed;
    return new Map([...files].filter(([id]) => mine === null || mine.has(id)));
  };
  type Row = { vector_id: string; text: string; seq: number; char_start: number | null; char_end: number | null; file_id: number; source_key: string | null;
    source_sha256: string | null; passages: number | null; passages_total: number | null };
  const rows = (await env.DB.prepare(
    `SELECT p.vector_id, p.text, p.seq, p.char_start, p.char_end, p.file_id, s.source_key, s.source_sha256, s.passages, s.passages_total
       FROM data_room_passages p JOIN data_room_files f ON f.id = p.file_id AND f.project_id = p.project_id
       JOIN data_room_search_state s ON s.file_id = p.file_id AND s.status = 'indexed'
      WHERE p.project_id = ? AND p.vector_id IN (SELECT value FROM json_each(?))
        AND (s.source_key = f.r2_key OR (s.source_key IS NULL AND datetime(f.updated_at) <= datetime(s.indexed_at)))${await liveFiles(env.DB, 'f')}`,
  ).bind(projectId, JSON.stringify(ids)).all<Row>()).results || [];
  const order = new Map(ids.map((id, i) => [id, i]));
  const open = await readable(rows.map((r) => Number(r.file_id)));
  const kept = rows
    .filter((r) => open.has(Number(r.file_id)))
    .sort((a, b) => (order.get(a.vector_id) ?? 0) - (order.get(b.vector_id) ?? 0));
  if (!kept.length) return { available: true, value: { hits: [] } };
  const ranking = await deps.rerank(q, kept.map((r) => r.text));
  const ordered = ranking && ranking.length ? ranking.filter((i) => i >= 0 && i < kept.length).map((i) => kept[i]) : kept;
  // Rights can end while the reranker runs; the object can be replaced. Neither may leave with the answer.
  const still = await readable(kept.map((r) => Number(r.file_id)));
  const seen = new Set<string>();
  const hits: Hit[] = [];
  for (const r of ordered) {
    const file = still.get(Number(r.file_id));
    if (!file || (r.source_key !== null && r.source_key !== file.r2_key)) continue;
    const key = `${file.uid}:${r.text.slice(0, 40)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    hits.push({ file_uid: file.uid, file_name: file.name, snippet: r.text.slice(0, SNIPPET), score: hits.length, coverage: coverageOf(r.passages, r.passages_total),
      locator: { passage: Number(r.seq), start: r.char_start, end: r.char_end, source_sha256: r.source_sha256 } });
    if (hits.length >= RESULTS) break;
  }
  return { available: true, value: { hits: hits.map((h, i) => ({ ...h, score: i + 1 })) } };
}

type Converter = { toMarkdown?: (docs: unknown, opts?: unknown) => Promise<unknown> };

/** The router's fixed models and the AI binding's converter, as the member who pressed. */
export function defaultDeps(env: Env, userId: number, projectId: number): SearchDeps {
  // D765: a member's press carries its rail context; the page is the data room's.
  const rail = { page: AI_SURFACE.raiseDataRoom, option: SEARCH_OPTION, record: `project:${projectId}` };
    return {
    index: (env.DATAROOM_INDEX as unknown as SearchIndex | undefined) ?? null,
    async extract(file) {
      const ai = (env as unknown as { AI?: Converter }).AI;
      if (!env.FILES || !ai || typeof ai.toMarkdown !== 'function') return { failed: 'extract_failed' };
      const obj = await env.FILES.get(file.r2_key);
      if (!obj) return { failed: 'missing_object' };
      // The stored size, not the recorded one: an object past the limit is never loaded.
      if (Number(obj.size ?? 0) > MAX_FILE_BYTES) return { quarantined: 'too_large' };
      const bytes = new Uint8Array(await obj.arrayBuffer());
      const checked = verifyFile(bytes, file.content_type);
      if (!checked.ok) return { quarantined: checked.reason };
      // The converter needs a name for the type; it gets a neutral one, never the member's.
      const ext = ({ text: 'txt', jpeg: 'jpg' } as Record<string, string>)[checked.type] ?? checked.type;
      const res = await ai.toMarkdown([{ name: `document.${ext}`, blob: new Blob([bytes], { type: file.content_type || 'application/octet-stream' }) }]);
      const one = (Array.isArray(res) ? res[0] : res) as { data?: unknown; format?: unknown; error?: unknown } | undefined;
      if (!one || one.format === 'error' || one.error || typeof one.data !== 'string') return { failed: 'extract_failed' };
      return { text: one.data, sha256: await sha256Hex(bytes), type: checked.type };
    },
    async embed(text) {
      const out = await aiRun(env, { task: 'module_embed' as any, model: EMBED_MODEL, userId, text, surface: AI_SURFACE.raiseDataRoom, rail });
      return out.ok && Array.isArray(out.embedding) ? out.embedding : null;
    },
    async rerank(query, contexts) {
      const r = await rank(env, { userId, surface: AI_SURFACE.raiseDataRoom, rail }, { query, contexts });
      return r.ok ? r.ranking.map((x) => Number(x.index)).filter((n) => Number.isInteger(n)) : null;
    },
  };
}
