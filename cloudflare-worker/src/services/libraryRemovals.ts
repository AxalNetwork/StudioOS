/**
 * D10614 part 5 (#10614): what is removed after a data room withdraws a file from a member's Library, and what is still
 * owed. The withdrawal stops the text being served at once (`citedPassages.ts`, and Ask's own check of the document);
 * this records the clean-up behind it, so a removal that failed is tried again instead of being forgotten.
 *
 * THREE TARGETS, EACH CONFIRMED ON ITS OWN. A withdrawal is complete only when all three are.
 *   index    the document's search entries, which hold its text. Confirmed once the index returns none of them. A delete
 *            that was accepted is not that: Vectorize applies it later.
 *   link     the Library never held a copy or a link of its own (D6869), so it is closed by the withdrawal itself.
 *   outside  copies outside StudioOS. Nothing here can see them, so they are unconfirmed until a reviewer records
 *            evidence.
 */
import type { Env } from '../types';

export const EVIDENCE_MIN = 10;
export const EVIDENCE_LIMIT = 1000;
/** How many owed removals one sweep tries. */
export const REMOVAL_SWEEP_LIMIT = 20;
/** Vectorize takes at most this many ids in one delete, and in one read. */
const DELETE_BATCH = 100, READ_BATCH = 20;
const newUid = () => crypto.randomUUID().replace(/-/g, '');

/**
 * The withdrawal's own row, for the batch that withdraws the document. Written once: the first withdrawal stands. The
 * count is the document's own at that moment when it is the larger: a file indexed since the caller read it is owed too.
 */
export function withdrawalStatement(env: Env, w: { documentId: number; chunkCount: number | null; reason: string; at: string }): D1PreparedStatement {
  return env.DB.prepare(
    `INSERT INTO research_library_removals (uid, document_id, document_uid, reason, withdrawn_at, chunk_count, index_confirmed_at)
     SELECT ?1, id, uid, ?2, ?3, MAX(?4, COALESCE(chunk_count, 0)), CASE WHEN MAX(?4, COALESCE(chunk_count, 0)) = 0 THEN ?3 END
       FROM research_documents WHERE id = ?5
     ON CONFLICT DO NOTHING`,
  ).bind(newUid(), w.reason, w.at, Math.max(0, Number(w.chunkCount) || 0), w.documentId);
}

/**
 * An index run that was already going wrote entries after the withdrawal: they are owed too, however many there were. A
 * file withdrawn before these records existed has none yet, so it gets one here.
 */
export async function owesMore(env: Env, documentId: number, chunkCount: number): Promise<void> {
  const owed = await env.DB.prepare(
    `UPDATE research_library_removals SET chunk_count = MAX(chunk_count, ?), index_confirmed_at = NULL WHERE document_id = ?`,
  ).bind(chunkCount, documentId).run();
  if (Number(owed.meta?.changes ?? 0)) return;
  await env.DB.prepare(
    `INSERT INTO research_library_removals (uid, document_id, document_uid, reason, withdrawn_at, chunk_count)
     SELECT ?, d.id, d.uid, r.lost_reason, r.lost_at, ? FROM research_documents d JOIN research_room_refs r ON r.document_id = d.id
      WHERE d.id = ? AND r.lost_at IS NOT NULL
     ON CONFLICT (document_id) DO UPDATE SET chunk_count = MAX(chunk_count, excluded.chunk_count), index_confirmed_at = NULL`,
  ).bind(newUid(), chunkCount, documentId).run();
}

type Owed = { document_id: number; chunk_count: number };

/**
 * Delete a withdrawn document's search entries and ask the index whether any is left. Safe to repeat: a confirmed one is
 * left alone, and deleting an entry that is gone does nothing. Never throws, so a withdrawal is not undone by it.
 */
export async function removeFromIndex(env: Env, documentId: number): Promise<boolean> {
  try {
    const owed = await env.DB.prepare(
      'SELECT document_id, chunk_count FROM research_library_removals WHERE document_id = ? AND index_confirmed_at IS NULL',
    ).bind(documentId).first<Owed>();
    if (!owed) return true;
    const gone = await clearIndex(env, owed).catch((e) => {
      console.error('[libraryRemovals] a withdrawn document is still in the index', (e as Error)?.name);
      return false;
    });
    // `chunk_count` again: entries added while this ran are not confirmed by it.
    await env.DB.prepare(
      `UPDATE research_library_removals SET attempts = attempts + 1, attempted_at = datetime('now'),
              index_confirmed_at = CASE WHEN ? AND chunk_count = ? THEN datetime('now') END
        WHERE document_id = ? AND index_confirmed_at IS NULL`,
    ).bind(gone ? 1 : 0, owed.chunk_count, documentId).run();
    return gone;
  } catch (e) {
    console.error('[libraryRemovals] a removal could not be recorded', (e as Error)?.name);
    return false;
  }
}

async function clearIndex(env: Env, owed: Owed): Promise<boolean> {
  if (!env.VECTORIZE) return false;
  const ids = Array.from({ length: owed.chunk_count }, (_, n) => `research_doc:${owed.document_id}:${n}`);
  for (let i = 0; i < ids.length; i += DELETE_BATCH) await env.VECTORIZE.deleteByIds(ids.slice(i, i + DELETE_BATCH));
  for (let i = 0; i < ids.length; i += READ_BATCH) {
    if ((await env.VECTORIZE.getByIds(ids.slice(i, i + READ_BATCH))).length) return false;
  }
  return true;
}

/** Try the removals still owed, the longest waiting first. */
export async function sweepRemovals(env: Env): Promise<{ tried: number; confirmed: number }> {
  const rows = (await env.DB.prepare(
    `SELECT document_id FROM research_library_removals WHERE index_confirmed_at IS NULL ORDER BY attempted_at, id LIMIT ?`,
  ).bind(REMOVAL_SWEEP_LIMIT).all<{ document_id: number }>()).results ?? [];
  let confirmed = 0;
  for (const row of rows) if (await removeFromIndex(env, Number(row.document_id))) confirmed += 1;
  return { tried: rows.length, confirmed };
}

interface Row {
  id: number; uid: string; document_id: number; document_uid: string; reason: string; withdrawn_at: string; attempts: number;
  attempted_at: string | null; index_confirmed_at: string | null; outside_evidence: string | null;
  outside_confirmed_at: string | null; outside_confirmed_by_user_id: number | null; outside_confirmed_by_name: string | null;
}

/** One withdrawal as a reviewer reads it. */
export const removalDto = (r: Row) => {
  const targets = [
    { key: 'index' as const, confirmed_at: r.index_confirmed_at, attempts: r.attempts, attempted_at: r.attempted_at },
    { key: 'link' as const, confirmed_at: r.withdrawn_at },
    {
      key: 'outside' as const, confirmed_at: r.outside_confirmed_at, evidence: r.outside_evidence,
      confirmed_by: r.outside_confirmed_by_user_id == null ? null : { id: r.outside_confirmed_by_user_id, name: r.outside_confirmed_by_name },
    },
  ];
  return {
    uid: r.uid, source: r.document_uid, reason: r.reason, withdrawn_at: r.withdrawn_at, targets,
    confirmed: targets.filter((t) => t.confirmed_at).length, complete: targets.every((t) => t.confirmed_at),
  };
};

/** The withdrawals, newest first: the incomplete ones, or the complete. One row past `limit` says there is more. */
export async function listRemovals(env: Env, { complete, before, limit }: { complete: boolean; before: number | null; limit: number }): Promise<Row[]> {
  return (await env.DB.prepare(
    `SELECT r.*, u.name AS outside_confirmed_by_name FROM research_library_removals r LEFT JOIN users u ON u.id = r.outside_confirmed_by_user_id
      WHERE (r.index_confirmed_at IS NOT NULL AND r.outside_confirmed_at IS NOT NULL) = ? AND r.id < ? ORDER BY r.id DESC LIMIT ?`,
  ).bind(complete ? 1 : 0, before ?? Number.MAX_SAFE_INTEGER, limit + 1).all<Row>()).results || [];
}

/** How many withdrawals are incomplete, and how many of those still have text in the index. */
export async function countIncomplete(env: Env): Promise<{ incomplete: number; index_owed: number }> {
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS incomplete, COUNT(*) - COUNT(index_confirmed_at) AS index_owed FROM research_library_removals
      WHERE index_confirmed_at IS NULL OR outside_confirmed_at IS NULL`,
  ).first<{ incomplete: number; index_owed: number }>();
  return { incomplete: Number(row!.incomplete), index_owed: Number(row!.index_owed) };
}

export async function oneRemoval(env: Env, uid: string): Promise<Row | null> {
  return env.DB.prepare(
    `SELECT r.*, u.name AS outside_confirmed_by_name FROM research_library_removals r LEFT JOIN users u ON u.id = r.outside_confirmed_by_user_id WHERE r.uid = ?`,
  ).bind(uid).first<Row>();
}

/** Record evidence that outside copies were removed. The first stands: false when there was some already. */
export async function recordEvidence(env: Env, uid: string, reviewerId: number, evidence: string): Promise<boolean> {
  const done = await env.DB.prepare(
    `UPDATE research_library_removals SET outside_evidence = ?, outside_confirmed_at = datetime('now'), outside_confirmed_by_user_id = ?
      WHERE uid = ? AND outside_confirmed_at IS NULL`,
  ).bind(evidence, reviewerId, uid).run();
  return Number(done.meta?.changes ?? 0) === 1;
}
