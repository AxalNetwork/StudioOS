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
 *
 * Part 2: a passage that is served also says whether its source still holds the content the answer read
 * (`source_version`). Versions are told apart by the file's digest, so indexing the same file again changes nothing.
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

/**
 * Part 2, against the version the citation names: `same`, `changed`; `not_recorded`, the citation is older than versions
 * and the file has been read again since; `not_read`, the file as it stands now has not been read, so there is nothing
 * to compare yet; `unreadable`, the versions could not be read.
 */
export const SOURCE_VERSION_STATES = ['same', 'changed', 'not_recorded', 'not_read', 'unreadable'] as const;
export type SourceVersion = {
  state: typeof SOURCE_VERSION_STATES[number];
  /** The version the answer read and the one held now, each with when it was first read. Null when not known. */
  cited: { version: number; read_at: string } | null;
  current: { version: number; read_at: string } | null;
};

type Version = { version_no: number; content_sha256: string; read_at: string };
export type CitedSource = {
  /** Null while the source can be read, else why not. */
  withheld: LostReason | 'unreadable' | null;
  /** Part 5: when the data room withdrew it, for the receipt. Null when it is not known. */
  withdrawn_at: string | null;
  /** A data-room file can be replaced under its reference; a member's own upload is written once. */
  room: boolean;
  /** Whether the index holds the file as it stands now. */
  read: boolean;
  indexed_at: string | null;
  /** Oldest first. Null when they could not be read. */
  versions: Version[] | null;
};
/** By document uid. A uid with no entry is not in the Library. */
export type CitedSources = Map<string, CitedSource>;

type Row = {
  uid: string; ref_id: number | null; lost_reason: string | null; lost_at: string | null; project_id: number; grant_id: number; file_id: number;
  r2_key: string; index_state: string; indexed_at: string | null;
};
type Cited = { document_uid?: unknown; data_room?: unknown; passage?: unknown; n?: unknown; version?: unknown; revision?: unknown };
const uidOf = (c: Cited) => (typeof c.document_uid === 'string' && c.document_uid ? c.document_uid : null);

/** The state now of every document `citations` name, for their owner. Null when it could not be read at all. */
export async function citedSources(env: Env, userId: number, citations: readonly Cited[]): Promise<CitedSources | null> {
  const uids = [...new Set(citations.map(uidOf).filter((uid): uid is string => uid !== null))];
  if (!uids.length) return new Map();
  let rows: Row[];
  try {
    rows = (await env.DB.prepare(
      `SELECT d.uid, r.id AS ref_id, r.lost_reason, r.lost_at, r.project_id, r.grant_id, r.file_id,
              d.r2_key, d.index_state, d.indexed_at
         FROM research_documents d LEFT JOIN research_room_refs r ON r.document_id = d.id
        WHERE d.owner_user_id = ? AND d.uid IN (SELECT value FROM json_each(?))`,
    ).bind(userId, JSON.stringify(uids)).all<Row>()).results || [];
  } catch (e) {
    console.error('[citedPassages] sources unreadable', (e as Error)?.message);
    return null;
  }
  const versions = await versionsOf(env, userId, rows.filter((row) => row.ref_id != null).map((row) => row.uid));
  return new Map(await Promise.all(rows.map(async (row): Promise<[string, CitedSource]> => {
    const source: CitedSource = {
      withheld: null, withdrawn_at: null, room: row.ref_id != null, indexed_at: row.indexed_at,
      read: row.index_state === 'indexed' || row.index_state === 'partial',
      versions: versions && (versions.get(row.uid) ?? []),
    };
    if (row.ref_id == null) return [row.uid, source];
    if (row.lost_reason) return [row.uid, { ...source, withheld: row.lost_reason as LostReason, withdrawn_at: row.lost_at }];
    try {
      const lapse = await roomFileLapse(env, { projectId: row.project_id, userId, grantId: row.grant_id, fileId: row.file_id });
      if (lapse.reason) return [row.uid, { ...source, withheld: lapse.reason }];
      // The founder replaced the file and the Library has not followed it yet: what is indexed is not what the room holds.
      return [row.uid, { ...source, read: source.read && lapse.file.r2_key === row.r2_key }];
    } catch (e) {
      console.error('[citedPassages] a data-room source could not be checked', (e as Error)?.message);
      return [row.uid, { ...source, withheld: 'unreadable' }];
    }
  })));
}

/** Every recorded version of these documents, by uid. Null when they could not be read, which withholds nothing. */
async function versionsOf(env: Env, userId: number, uids: string[]): Promise<Map<string, Version[]> | null> {
  const out = new Map<string, Version[]>();
  if (!uids.length) return out;
  try {
    const rows = (await env.DB.prepare(
      `SELECT d.uid, v.version_no, v.content_sha256, v.read_at
         FROM research_document_versions v JOIN research_documents d ON d.id = v.document_id
        WHERE d.owner_user_id = ? AND d.uid IN (SELECT value FROM json_each(?))
        ORDER BY v.document_id, v.version_no`,
    ).bind(userId, JSON.stringify(uids)).all<Version & { uid: string }>()).results || [];
    for (const { uid, ...version } of rows) out.set(uid, [...(out.get(uid) ?? []), version]);
    return out;
  } catch (e) {
    console.error('[citedPassages] versions unreadable', (e as Error)?.message);
    return null;
  }
}

const dated = (v: Version | undefined) => (v ? { version: v.version_no, read_at: v.read_at } : null);

/** Whether the source still holds what this citation read. Null when the source is not in the Library to compare. */
export function sourceVersion(citation: Cited, sources: CitedSources | null): SourceVersion | null {
  const uid = uidOf(citation);
  const source = uid ? sources?.get(uid) : undefined;
  if (!source) return null;
  // An own upload's file is written once (D6651), so indexing it again never makes it another version.
  if (!source.room) return { state: 'same', cited: null, current: null };
  if (!source.versions) return { state: 'unreadable', cited: null, current: null };
  const latest = source.versions[source.versions.length - 1];
  const cited = source.versions.find((v) => v.version_no === citation.version);
  const known = { cited: dated(cited), current: source.read ? dated(latest) : null };
  if (!source.read) return { state: 'not_read', ...known };
  if (cited) return { state: cited.content_sha256 === latest.content_sha256 ? 'same' : 'changed', ...known };
  // No version on the citation: the same index run is the same content, and nothing else can be said.
  const sameRun = typeof citation.revision === 'string' && citation.revision === source.indexed_at;
  return { state: sameRun ? 'same' : 'not_recorded', ...known };
}

/** Why this citation's passage may not be served now, or null while it may. */
export function withheldReason(citation: Cited, sources: CitedSources | null): WithheldReason | null {
  const uid = uidOf(citation);
  // A citation from before Ask recorded its document: older than data-room references, so it is the member's own.
  if (!uid) return null;
  if (!sources) return 'unreadable';
  const now = sources.get(uid);
  if (now) return now.withheld;
  return citation.data_room === false ? null : citation.data_room === true ? 'removed_from_library' : 'source_unconfirmed';
}

/**
 * The citations as they may be served: a withheld one keeps its title and place, and carries the reason instead of the
 * words. One that is served says whether its source still holds what the answer read.
 */
export function servable<T extends Cited>(citations: readonly T[], sources: CitedSources | null): T[] {
  return citations.map((citation) => {
    const reason = withheldReason(citation, sources);
    // Nothing was stored to withhold, and a source that cannot be read is not compared either.
    if (reason && (typeof citation.passage !== 'string' || !citation.passage)) return citation;
    if (reason) {
      const withdrawn_at = sources?.get(uidOf(citation) ?? '')?.withdrawn_at;
      return { ...citation, passage: null, passage_truncated: false, withheld: { reason, ...(withdrawn_at ? { withdrawn_at } : {}) } };
    }
    const source_version = sourceVersion(citation, sources);
    return source_version ? { ...citation, source_version } : citation;
  });
}
