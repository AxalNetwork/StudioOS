/**
 * D10614 part 1 (#10614): a cited passage is served only while its source can still be read.
 *
 * An Ask answer and a project finding keep the passages they cite, frozen as they were read. D10398 (Question 2)
 * settles what happens when the source is withdrawn: the passage stops being served, with the reason, and the answer
 * stays. This module asks that question on every read. The stored row is never changed.
 *
 * A Library document is either the member's own upload or a live reference to a data-room file (D6869). A reference is
 * asked `roomFileLapse` now, not only what the last reconcile stored. A document that is gone from the Library leaves
 * nothing to ask, so a citation records at the time whether it came from a data room (`data_room`); one that did, or
 * that never recorded it, is withheld. A member's own upload keeps its recorded passage, as before.
 */
import type { Env } from '../types';
import { LOST_REASONS, roomFileLapse, type LostReason } from './roomLibrary';

/**
 * A data room that no longer reaches the file (`LOST_REASONS`), or: `removed_from_library`, a data-room file the member
 * removed; `source_unconfirmed`, a document that is gone and never recorded where it came from; `unreadable`, the check
 * itself failed.
 */
export const WITHHELD_REASONS = [...LOST_REASONS, 'removed_from_library', 'source_unconfirmed', 'unreadable'] as const;
export type WithheldReason = typeof WITHHELD_REASONS[number];

/** By document uid: null while the source can be read, else why not. A uid with no entry is not in the Library. */
export type CitedSources = Map<string, LostReason | 'unreadable' | null>;

type Row = {
  uid: string; ref_id: number | null; lost_reason: string | null; project_id: number; grant_id: number; file_id: number;
};
type Cited = { document_uid?: unknown; data_room?: unknown; passage?: unknown; n?: unknown };
const uidOf = (c: Cited) => (typeof c.document_uid === 'string' && c.document_uid ? c.document_uid : null);

/** The state now of every document `citations` name, for their owner. Null when it could not be read at all. */
export async function citedSources(env: Env, userId: number, citations: readonly Cited[]): Promise<CitedSources | null> {
  const uids = [...new Set(citations.map(uidOf).filter((uid): uid is string => uid !== null))];
  if (!uids.length) return new Map();
  let rows: Row[];
  try {
    rows = (await env.DB.prepare(
      `SELECT d.uid, r.id AS ref_id, r.lost_reason, r.project_id, r.grant_id, r.file_id
         FROM research_documents d LEFT JOIN research_room_refs r ON r.document_id = d.id
        WHERE d.owner_user_id = ? AND d.uid IN (SELECT value FROM json_each(?))`,
    ).bind(userId, JSON.stringify(uids)).all<Row>()).results || [];
  } catch (e) {
    console.error('[citedPassages] sources unreadable', (e as Error)?.message);
    return null;
  }
  return new Map(await Promise.all(rows.map(async (row): Promise<[string, LostReason | 'unreadable' | null]> => {
    if (row.ref_id == null) return [row.uid, null];
    if (row.lost_reason) return [row.uid, row.lost_reason as LostReason];
    try {
      const lapse = await roomFileLapse(env, { projectId: row.project_id, userId, grantId: row.grant_id, fileId: row.file_id });
      return [row.uid, lapse.reason];
    } catch (e) {
      console.error('[citedPassages] a data-room source could not be checked', (e as Error)?.message);
      return [row.uid, 'unreadable'];
    }
  })));
}

/** Why this citation's passage may not be served now, or null while it may. */
export function withheldReason(citation: Cited, sources: CitedSources | null): WithheldReason | null {
  const uid = uidOf(citation);
  // A citation from before Ask recorded its document: older than data-room references, so it is the member's own.
  if (!uid) return null;
  if (!sources) return 'unreadable';
  const now = sources.get(uid);
  if (now !== undefined) return now;
  return citation.data_room === false ? null : citation.data_room === true ? 'removed_from_library' : 'source_unconfirmed';
}

/** The citations as they may be served: a withheld one keeps its title and place, and carries the reason instead of the words. */
export function servable<T extends Cited>(citations: readonly T[], sources: CitedSources | null): T[] {
  return citations.map((citation) => {
    if (typeof citation.passage !== 'string' || !citation.passage) return citation;
    const reason = withheldReason(citation, sources);
    return reason ? { ...citation, passage: null, passage_truncated: false, withheld: { reason } } : citation;
  });
}
