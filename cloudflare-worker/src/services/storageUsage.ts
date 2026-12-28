/**
 * D642, grown by D1169 (#3082) — the member's file metadata, across every
 * company, without reading file contents.
 *
 * WHOSE FILES. D1169 takes #2449 owner question 3, A: your own files count to
 * you, and company files count to the company owner's plan. A company file is
 * a row tied to a venture (`project_id`): it counts to the company's first
 * primary admin (`user_company_links.is_primary_admin`), or, for a venture
 * with no company or a company with no primary admin, to the venture's founder
 * (`projects.founder_id` → `users.founder_id`, the id-space bridge migration
 * 189 documents). Personal stores (research, messages, diligence uploads, deck
 * reviews, profile photos and logos, imports) count to their own owner column; an
 * advisor's work product files (#11246) count to that advisor's account (`advisors.user_id`).
 * This replaces D642's uploader rule for the data room.
 *
 * WHAT NEVER COUNTS: identity documents, signed legal copies (including a data
 * room file filed as `source_kind = 'signed'`), 83(b) receipts, fund documents
 * and anything HQ publishes. None of their stores is read here.
 *
 * A failed area is unknown, never an invented empty store; the other areas
 * still resolve, and no total is shown. A missing size is unknown, never 0.
 *
 * D1411 (#3894) — ARTICLES. An article's objects (body uploads, generated
 * images, covers) live under `articles/<id>/` in R2 and count to the article's
 * author (`articles.author_user_id`), whoever pressed or uploaded. No row
 * records their sizes, so this one area is read from R2: one `list` of each of
 * the member's articles' prefixes, cached for a minute per article in the
 * isolate and forgotten by the routes that write there (`forgetArticleStorage`).
 * D5583 part 2: creative media uses the same current company-owner/project-founder rule.
 * Each live physical media-class/project/digest row counts once; admission-owner snapshots are audit metadata only.
 */
import type { Env, User } from '../types';
import { storagePlan, storagePlanKey } from './storagePlans';

export type StorageAreaKey =
  | 'data_room' | 'diligence_files' | 'research_library' | 'interview_recordings'
  | 'data_room_versions' | 'session_audio' | 'grow_voice_notes' | 'deck_reviews' | 'deck_rehearsals' | 'deck_recordings' | 'validate_evidence' | 'build_proofs'
  | 'grow_minutes' | 'brand_files' | 'csv_imports' | 'articles' | 'agent_compute' | 'work_graph_media' | 'advisor_deliverables';
export type StorageKindKey = 'data_room' | 'documents' | 'recordings' | 'decks_exports' | 'brand' | 'other';
export type StorageState = 'ok' | 'near_80' | 'near_95' | 'full' | 'over' | 'no_allowance';
export type StorageArea = {
  key: StorageAreaKey;
  kind: StorageKindKey;
  files: number | null;
  bytes: number | null;
  measured_bytes: number | null;
  unknown_size_files: number | null;
  recorded: boolean;
};

/** The canvas's six kinds, in palette order. */
export const STORAGE_KINDS: ReadonlyArray<StorageKindKey> = ['data_room', 'documents', 'recordings', 'decks_exports', 'brand', 'other'];

type Scope = 'company' | 'personal' | 'deck' | 'work_graph';
type Def = { key: StorageAreaKey; kind: StorageKindKey; scope: Scope; groups: string; largest: string; owners: string };

/**
 * D1170 — every venture and the one member its files count to, by the rule
 * `OWNED` applies to one member: the company's first primary admin, else the
 * venture's founder. HQ's storage read (`owners` below) groups by it.
 */
const VENTURE_OWNERS = `(SELECT p.id AS project_id, COALESCE(
    (SELECT l2.user_id FROM user_company_links l2 WHERE l2.company_id = p.company_id AND l2.is_primary_admin = 1
      ORDER BY l2.created_at, l2.id LIMIT 1),
    (SELECT MIN(u.id) FROM users u WHERE u.founder_id = p.founder_id)) AS user_id
  FROM projects p) vo`;

// The same primary-company-owner / project-founder fallback as VENTURE_OWNERS.
// Company-wide media has no project founder, so its company owner must be recorded.
const WORK_GRAPH_OWNERS = `(SELECT b.*, COALESCE(
    (SELECT l.user_id FROM user_company_links l WHERE l.company_id = b.company_id AND l.is_primary_admin = 1 ORDER BY l.created_at, l.id LIMIT 1),
    (SELECT MIN(u.id) FROM users u JOIN projects p ON p.founder_id = u.founder_id WHERE p.id = b.project_id AND p.company_id = b.company_id)) AS quota_owner_user_id
  FROM work_graph_blobs b) wg`;

// Every statement is static and bound. A company area binds the caller's own
// ventures as one JSON array (`json_each(?)`); a personal area binds their id.
// Group rows are per venture (`project_id`, NULL for personal files).
const AREAS: ReadonlyArray<Def> = [
  { key: 'data_room', kind: 'data_room', scope: 'company',
    groups: `SELECT f.project_id AS project_id, COUNT(*) AS files, SUM(f.size_bytes) AS bytes,
      SUM(CASE WHEN f.size_bytes IS NULL THEN 1 ELSE 0 END) AS unknown_size_files
      FROM json_each(?) own JOIN data_room_files f ON f.project_id = own.value
      WHERE f.source_kind <> 'signed' GROUP BY f.project_id`,
    largest: `SELECT f.name AS name, NULL AS version, f.size_bytes AS bytes, f.created_at AS added_at, f.project_id AS project_id, f.uid AS ref
      FROM json_each(?) own JOIN data_room_files f ON f.project_id = own.value
      WHERE f.source_kind <> 'signed' AND f.size_bytes IS NOT NULL ORDER BY f.size_bytes DESC, f.id DESC LIMIT 10`,
    owners: `SELECT vo.user_id AS user_id, COUNT(*) AS files, SUM(f.size_bytes) AS bytes,
      SUM(CASE WHEN f.size_bytes IS NULL THEN 1 ELSE 0 END) AS unknown_size_files
      FROM ` + VENTURE_OWNERS + ` JOIN data_room_files f ON f.project_id = vo.project_id
      WHERE f.source_kind <> 'signed' GROUP BY vo.user_id` },
  { key: 'diligence_files', kind: 'documents', scope: 'personal',
    groups: `SELECT NULL AS project_id, COUNT(*) AS files, SUM(size_bytes) AS bytes,
      SUM(CASE WHEN size_bytes IS NULL THEN 1 ELSE 0 END) AS unknown_size_files
      FROM dd_attachments WHERE uploaded_by_user_id = ?`,
    largest: `SELECT filename AS name, NULL AS version, size_bytes AS bytes, created_at AS added_at, NULL AS project_id, NULL AS ref
      FROM dd_attachments WHERE uploaded_by_user_id = ? AND size_bytes IS NOT NULL ORDER BY size_bytes DESC, id DESC LIMIT 10`,
    owners: `SELECT uploaded_by_user_id AS user_id, COUNT(*) AS files, SUM(size_bytes) AS bytes,
      SUM(CASE WHEN size_bytes IS NULL THEN 1 ELSE 0 END) AS unknown_size_files
      FROM dd_attachments GROUP BY uploaded_by_user_id` },
  { key: 'research_library', kind: 'documents', scope: 'personal',
    groups: `SELECT NULL AS project_id, COUNT(*) AS files, SUM(size_bytes) AS bytes,
      SUM(CASE WHEN size_bytes IS NULL THEN 1 ELSE 0 END) AS unknown_size_files
      FROM research_documents WHERE owner_user_id = ?`,
    largest: `SELECT title AS name, NULL AS version, size_bytes AS bytes, created_at AS added_at, NULL AS project_id, uid AS ref
      FROM research_documents WHERE owner_user_id = ? AND size_bytes IS NOT NULL ORDER BY size_bytes DESC, id DESC LIMIT 10`,
    owners: `SELECT owner_user_id AS user_id, COUNT(*) AS files, SUM(size_bytes) AS bytes,
      SUM(CASE WHEN size_bytes IS NULL THEN 1 ELSE 0 END) AS unknown_size_files
      FROM research_documents GROUP BY owner_user_id` },
  { key: 'interview_recordings', kind: 'recordings', scope: 'company',
    groups: `SELECT i.project_id AS project_id, COUNT(*) AS files, SUM(i.recording_size_bytes) AS bytes,
      SUM(CASE WHEN i.recording_size_bytes IS NULL THEN 1 ELSE 0 END) AS unknown_size_files
      FROM json_each(?) own JOIN discovery_interviews i ON i.project_id = own.value /* interview-kind: any (storage counts every recording the venture keeps) */
      WHERE i.recording_r2_key IS NOT NULL AND TRIM(i.recording_r2_key) <> '' GROUP BY i.project_id`,
    largest: `SELECT i.interviewee_name AS name, NULL AS version, i.recording_size_bytes AS bytes,
      COALESCE(i.recording_uploaded_at, i.created_at) AS added_at, i.project_id AS project_id, CAST(i.id AS TEXT) AS ref
      FROM json_each(?) own JOIN discovery_interviews i ON i.project_id = own.value /* interview-kind: any (storage counts every recording the venture keeps) */
      WHERE i.recording_r2_key IS NOT NULL AND TRIM(i.recording_r2_key) <> '' AND i.recording_size_bytes IS NOT NULL
      ORDER BY i.recording_size_bytes DESC, i.id DESC LIMIT 10`,
    owners: `SELECT vo.user_id AS user_id, COUNT(*) AS files, SUM(i.recording_size_bytes) AS bytes,
      SUM(CASE WHEN i.recording_size_bytes IS NULL THEN 1 ELSE 0 END) AS unknown_size_files
      FROM ` + VENTURE_OWNERS + ` JOIN discovery_interviews i ON i.project_id = vo.project_id /* interview-kind: any (storage counts every recording the venture keeps) */
      WHERE i.recording_r2_key IS NOT NULL AND TRIM(i.recording_r2_key) <> '' GROUP BY vo.user_id` },
  // An earlier version is the object Replace kept (data_room.ts); the current
  // one is the file's own row, so nothing is counted twice.
  { key: 'data_room_versions', kind: 'data_room', scope: 'company',
    groups: `SELECT f.project_id AS project_id, COUNT(*) AS files, SUM(v.size_bytes) AS bytes,
      SUM(CASE WHEN v.size_bytes IS NULL THEN 1 ELSE 0 END) AS unknown_size_files
      FROM json_each(?) own JOIN data_room_files f ON f.project_id = own.value JOIN data_room_file_versions v ON v.file_id = f.id
      WHERE f.source_kind <> 'signed' GROUP BY f.project_id`,
    largest: `SELECT f.name AS name, v.version AS version, v.size_bytes AS bytes, v.created_at AS added_at, f.project_id AS project_id, f.uid AS ref
      FROM json_each(?) own JOIN data_room_files f ON f.project_id = own.value JOIN data_room_file_versions v ON v.file_id = f.id
      WHERE f.source_kind <> 'signed' AND v.size_bytes IS NOT NULL ORDER BY v.size_bytes DESC, v.id DESC LIMIT 10`,
    owners: `SELECT vo.user_id AS user_id, COUNT(*) AS files, SUM(v.size_bytes) AS bytes,
      SUM(CASE WHEN v.size_bytes IS NULL THEN 1 ELSE 0 END) AS unknown_size_files
      FROM ` + VENTURE_OWNERS + ` JOIN data_room_files f ON f.project_id = vo.project_id JOIN data_room_file_versions v ON v.file_id = f.id
      WHERE f.source_kind <> 'signed' GROUP BY vo.user_id` },
  // One Record a Session recording is one file: the sum of its stored chunks.
  { key: 'session_audio', kind: 'recordings', scope: 'company',
    groups: `SELECT s.project_id AS project_id, COUNT(DISTINCT s.id) AS files, SUM(c.size_bytes) AS bytes,
      COUNT(DISTINCT CASE WHEN c.size_bytes IS NULL THEN s.id END) AS unknown_size_files
      FROM json_each(?) own JOIN interview_sessions s ON s.project_id = own.value
      JOIN interview_session_chunks c ON c.session_id = s.id GROUP BY s.project_id`,
    largest: `SELECT i.interviewee_name AS name, NULL AS version, SUM(c.size_bytes) AS bytes, MIN(c.created_at) AS added_at,
      s.project_id AS project_id, s.uid AS ref
      FROM json_each(?) own JOIN interview_sessions s ON s.project_id = own.value
      JOIN interview_session_chunks c ON c.session_id = s.id LEFT JOIN discovery_interviews i ON i.id = s.interview_id /* interview-kind: any (storage counts every recording the venture keeps) */
      GROUP BY s.id HAVING COUNT(c.size_bytes) = COUNT(*) ORDER BY bytes DESC, s.id DESC LIMIT 10`,
    owners: `SELECT vo.user_id AS user_id, COUNT(DISTINCT s.id) AS files, SUM(c.size_bytes) AS bytes,
      COUNT(DISTINCT CASE WHEN c.size_bytes IS NULL THEN s.id END) AS unknown_size_files
      FROM ` + VENTURE_OWNERS + ` JOIN interview_sessions s ON s.project_id = vo.project_id
      JOIN interview_session_chunks c ON c.session_id = s.id GROUP BY vo.user_id` },
  // D5332 (#5332): Distribution sequence voice notes. The upload guard already
  // counts these bytes; the usage read must use the same stored row. A key with
  // no recorded size is one unknown-size file, never zero bytes.
  { key: 'grow_voice_notes', kind: 'recordings', scope: 'company',
    groups: `SELECT s.project_id AS project_id, COUNT(*) AS files, SUM(st.recording_bytes) AS bytes,
      SUM(CASE WHEN st.recording_bytes IS NULL THEN 1 ELSE 0 END) AS unknown_size_files
      FROM json_each(?) own JOIN outreach_sequences s ON s.project_id = own.value
      JOIN outreach_steps st ON st.sequence_id = s.id
      WHERE st.recording_asset IS NOT NULL AND TRIM(st.recording_asset) <> '' GROUP BY s.project_id`,
    largest: `SELECT s.name || ' · voice note ' || st.position AS name, NULL AS version, st.recording_bytes AS bytes,
      st.updated_at AS added_at, s.project_id AS project_id, CAST(st.id AS TEXT) AS ref
      FROM json_each(?) own JOIN outreach_sequences s ON s.project_id = own.value
      JOIN outreach_steps st ON st.sequence_id = s.id
      WHERE st.recording_asset IS NOT NULL AND TRIM(st.recording_asset) <> '' AND st.recording_bytes IS NOT NULL
      ORDER BY st.recording_bytes DESC, st.id DESC LIMIT 10`,
    owners: `SELECT vo.user_id AS user_id, COUNT(*) AS files, SUM(st.recording_bytes) AS bytes,
      SUM(CASE WHEN st.recording_bytes IS NULL THEN 1 ELSE 0 END) AS unknown_size_files
      FROM ` + VENTURE_OWNERS + ` JOIN outreach_sequences s ON s.project_id = vo.project_id
      JOIN outreach_steps st ON st.sequence_id = s.id
      WHERE st.recording_asset IS NOT NULL AND TRIM(st.recording_asset) <> '' GROUP BY vo.user_id` },
  // A deck review counts while its upload is kept (`raw_retained`). Its
  // `project_id` comes from the uploader's form, unchecked, so it never moves
  // the file to another member's plan: it only names the caller's own venture.
  { key: 'deck_reviews', kind: 'decks_exports', scope: 'deck',
    groups: `SELECT CASE WHEN d.project_id IN (SELECT value FROM json_each(?)) THEN d.project_id END AS project_id,
      COUNT(*) AS files, SUM(d.size) AS bytes, SUM(CASE WHEN d.size IS NULL THEN 1 ELSE 0 END) AS unknown_size_files
      FROM deck_reviews d WHERE d.user_id = ? AND d.raw_retained = 1 AND d.r2_key IS NOT NULL AND TRIM(d.r2_key) <> ''
      GROUP BY 1`,
    largest: `SELECT COALESCE(d.filename, d.title) AS name, NULL AS version, d.size AS bytes, d.created_at AS added_at,
      CASE WHEN d.project_id IN (SELECT value FROM json_each(?)) THEN d.project_id END AS project_id, d.id AS ref
      FROM deck_reviews d WHERE d.user_id = ? AND d.raw_retained = 1 AND d.r2_key IS NOT NULL AND TRIM(d.r2_key) <> ''
      AND d.size IS NOT NULL ORDER BY d.size DESC, d.created_at DESC LIMIT 10`,
    owners: `SELECT d.user_id AS user_id, COUNT(*) AS files, SUM(d.size) AS bytes, SUM(CASE WHEN d.size IS NULL THEN 1 ELSE 0 END) AS unknown_size_files
      FROM deck_reviews d WHERE d.raw_retained = 1 AND d.r2_key IS NOT NULL AND TRIM(d.r2_key) <> ''
      GROUP BY d.user_id` },
  // D1580 part 2 (#3827): a rehearsal's audio counts while the founder keeps
  // it (keep_audio = 1) and it is still stored. Held audio (its hour after the
  // report or the coaching) is not counted: the sweep deletes it.
  { key: 'deck_rehearsals', kind: 'recordings', scope: 'company',
    groups: `SELECT x.project_id AS project_id, COUNT(*) AS files, SUM(x.audio_bytes) AS bytes,
      SUM(CASE WHEN x.audio_bytes IS NULL THEN 1 ELSE 0 END) AS unknown_size_files
      FROM json_each(?) own JOIN deck_rehearsal_extras x ON x.project_id = own.value
      JOIN deck_rehearsals r ON r.id = x.rehearsal_id
      WHERE r.keep_audio = 1 AND r.audio_r2_key IS NOT NULL GROUP BY x.project_id`,
    largest: `SELECT 'Rehearsal of ' || substr(r.created_at, 1, 16) AS name, NULL AS version, x.audio_bytes AS bytes, r.created_at AS added_at,
      x.project_id AS project_id, r.uid AS ref
      FROM json_each(?) own JOIN deck_rehearsal_extras x ON x.project_id = own.value
      JOIN deck_rehearsals r ON r.id = x.rehearsal_id
      WHERE r.keep_audio = 1 AND r.audio_r2_key IS NOT NULL AND x.audio_bytes IS NOT NULL ORDER BY x.audio_bytes DESC, r.id DESC LIMIT 10`,
    owners: `SELECT vo.user_id AS user_id, COUNT(*) AS files, SUM(x.audio_bytes) AS bytes,
      SUM(CASE WHEN x.audio_bytes IS NULL THEN 1 ELSE 0 END) AS unknown_size_files
      FROM ` + VENTURE_OWNERS + ` JOIN deck_rehearsal_extras x ON x.project_id = vo.project_id
      JOIN deck_rehearsals r ON r.id = x.rehearsal_id
      WHERE r.keep_audio = 1 AND r.audio_r2_key IS NOT NULL GROUP BY vo.user_id` },
  // D1590 (#3837): a walkthrough take is kept until its maker deletes it, so every stored take counts.
  { key: 'deck_recordings', kind: 'recordings', scope: 'company',
    groups: `SELECT d.project_id AS project_id, COUNT(*) AS files, SUM(d.media_bytes) AS bytes, 0 AS unknown_size_files
      FROM json_each(?) own JOIN deck_recordings d ON d.project_id = own.value GROUP BY d.project_id`,
    largest: `SELECT 'Walkthrough card ' || d.card || ', take ' || d.take AS name, NULL AS version, d.media_bytes AS bytes, d.created_at AS added_at,
      d.project_id AS project_id, d.uid AS ref
      FROM json_each(?) own JOIN deck_recordings d ON d.project_id = own.value ORDER BY d.media_bytes DESC, d.id DESC LIMIT 10`,
    owners: `SELECT vo.user_id AS user_id, COUNT(*) AS files, SUM(d.media_bytes) AS bytes, 0 AS unknown_size_files
      FROM ` + VENTURE_OWNERS + ` JOIN deck_recordings d ON d.project_id = vo.project_id
      GROUP BY vo.user_id` },
  // D1168's stores: a row marked missing holds no object and is not a file.
  { key: 'validate_evidence', kind: 'documents', scope: 'company',
    groups: `SELECT d.project_id AS project_id, COUNT(*) AS files, SUM(d.size_bytes) AS bytes,
      SUM(CASE WHEN d.size_bytes IS NULL THEN 1 ELSE 0 END) AS unknown_size_files
      FROM json_each(?) own JOIN demand_signals d ON d.project_id = own.value
      WHERE d.evidence_file_key IS NOT NULL AND TRIM(d.evidence_file_key) <> '' AND d.size_missing_at IS NULL
      GROUP BY d.project_id`,
    largest: `SELECT d.evidence_file_name AS name, NULL AS version, d.size_bytes AS bytes, d.created_at AS added_at,
      d.project_id AS project_id, CAST(d.id AS TEXT) AS ref
      FROM json_each(?) own JOIN demand_signals d ON d.project_id = own.value
      WHERE d.evidence_file_key IS NOT NULL AND TRIM(d.evidence_file_key) <> '' AND d.size_missing_at IS NULL
      AND d.size_bytes IS NOT NULL ORDER BY d.size_bytes DESC, d.id DESC LIMIT 10`,
    owners: `SELECT vo.user_id AS user_id, COUNT(*) AS files, SUM(d.size_bytes) AS bytes,
      SUM(CASE WHEN d.size_bytes IS NULL THEN 1 ELSE 0 END) AS unknown_size_files
      FROM ` + VENTURE_OWNERS + ` JOIN demand_signals d ON d.project_id = vo.project_id
      WHERE d.evidence_file_key IS NOT NULL AND TRIM(d.evidence_file_key) <> '' AND d.size_missing_at IS NULL
      GROUP BY vo.user_id` },
  // A formation step names its venture; an entity's proof names it in its key,
  // checked against that entity's venture as D1168's backfill checks it.
  { key: 'build_proofs', kind: 'documents', scope: 'company',
    groups: `SELECT project_id, COUNT(*) AS files, SUM(size_bytes) AS bytes,
      SUM(CASE WHEN size_bytes IS NULL THEN 1 ELSE 0 END) AS unknown_size_files FROM (
        SELECT s.project_id AS project_id, s.size_bytes AS size_bytes
          FROM json_each(?) own JOIN formation_steps s ON s.project_id = own.value
         WHERE s.proof_file_key IS NOT NULL AND TRIM(s.proof_file_key) <> '' AND s.size_missing_at IS NULL
        UNION ALL
        SELECT p.id AS project_id, o.size_bytes AS size_bytes
          FROM json_each(?) own JOIN projects p ON p.id = own.value JOIN entity_obligations o ON o.entity_id = p.entity_id
         WHERE o.proof_file_key GLOB ('build-proof/' || p.id || '/*') AND o.size_missing_at IS NULL)
      GROUP BY project_id`,
    largest: `SELECT name, NULL AS version, bytes, added_at, project_id, ref FROM (
        SELECT s.title AS name, s.size_bytes AS bytes, s.created_at AS added_at, s.project_id AS project_id, CAST(s.id AS TEXT) AS ref
          FROM json_each(?) own JOIN formation_steps s ON s.project_id = own.value
         WHERE s.proof_file_key IS NOT NULL AND TRIM(s.proof_file_key) <> '' AND s.size_missing_at IS NULL AND s.size_bytes IS NOT NULL
        UNION ALL
        SELECT o.title AS name, o.size_bytes AS bytes, o.created_at AS added_at, p.id AS project_id, o.uid AS ref
          FROM json_each(?) own JOIN projects p ON p.id = own.value JOIN entity_obligations o ON o.entity_id = p.entity_id
         WHERE o.proof_file_key GLOB ('build-proof/' || p.id || '/*') AND o.size_missing_at IS NULL AND o.size_bytes IS NOT NULL)
      ORDER BY bytes DESC, added_at DESC LIMIT 10`,
    owners: `SELECT vo.user_id AS user_id, COUNT(*) AS files, SUM(x.size_bytes) AS bytes,
      SUM(CASE WHEN x.size_bytes IS NULL THEN 1 ELSE 0 END) AS unknown_size_files FROM (
        SELECT s.project_id AS project_id, s.size_bytes AS size_bytes FROM formation_steps s
         WHERE s.proof_file_key IS NOT NULL AND TRIM(s.proof_file_key) <> '' AND s.size_missing_at IS NULL
        UNION ALL
        SELECT p.id AS project_id, o.size_bytes AS size_bytes FROM projects p JOIN entity_obligations o ON o.entity_id = p.entity_id
         WHERE o.proof_file_key GLOB ('build-proof/' || p.id || '/*') AND o.size_missing_at IS NULL) x
      JOIN ` + VENTURE_OWNERS + ` ON vo.project_id = x.project_id GROUP BY vo.user_id` },
  { key: 'grow_minutes', kind: 'documents', scope: 'company',
    groups: `SELECT e.project_id AS project_id, COUNT(*) AS files, SUM(o.size_bytes) AS bytes,
      SUM(CASE WHEN o.size_bytes IS NULL THEN 1 ELSE 0 END) AS unknown_size_files
      FROM json_each(?) own JOIN compliance_events e ON e.project_id = own.value JOIN obligation_occurrences o ON o.event_id = e.id
      WHERE o.minutes_file_key IS NOT NULL AND TRIM(o.minutes_file_key) <> '' AND o.size_missing_at IS NULL
      GROUP BY e.project_id`,
    largest: `SELECT e.title AS name, NULL AS version, o.size_bytes AS bytes, o.created_at AS added_at, e.project_id AS project_id, o.uid AS ref
      FROM json_each(?) own JOIN compliance_events e ON e.project_id = own.value JOIN obligation_occurrences o ON o.event_id = e.id
      WHERE o.minutes_file_key IS NOT NULL AND TRIM(o.minutes_file_key) <> '' AND o.size_missing_at IS NULL
      AND o.size_bytes IS NOT NULL ORDER BY o.size_bytes DESC, o.id DESC LIMIT 10`,
    owners: `SELECT vo.user_id AS user_id, COUNT(*) AS files, SUM(o.size_bytes) AS bytes,
      SUM(CASE WHEN o.size_bytes IS NULL THEN 1 ELSE 0 END) AS unknown_size_files
      FROM ` + VENTURE_OWNERS + ` JOIN compliance_events e ON e.project_id = vo.project_id JOIN obligation_occurrences o ON o.event_id = e.id
      WHERE o.minutes_file_key IS NOT NULL AND TRIM(o.minutes_file_key) <> '' AND o.size_missing_at IS NULL
      GROUP BY vo.user_id` },
  // Superseded photos and logos D1168 keeps are still stored, so they count.
  { key: 'brand_files', kind: 'brand', scope: 'personal',
    groups: `SELECT NULL AS project_id, COUNT(*) AS files, SUM(size_bytes) AS bytes,
      SUM(CASE WHEN size_bytes IS NULL THEN 1 ELSE 0 END) AS unknown_size_files
      FROM member_files WHERE owner_user_id = ? AND size_missing_at IS NULL`,
    largest: `SELECT kind AS name, NULL AS version, size_bytes AS bytes, created_at AS added_at, NULL AS project_id, uid AS ref
      FROM member_files WHERE owner_user_id = ? AND size_missing_at IS NULL AND size_bytes IS NOT NULL
      ORDER BY size_bytes DESC, id DESC LIMIT 10`,
    owners: `SELECT owner_user_id AS user_id, COUNT(*) AS files, SUM(size_bytes) AS bytes,
      SUM(CASE WHEN size_bytes IS NULL THEN 1 ELSE 0 END) AS unknown_size_files
      FROM member_files WHERE size_missing_at IS NULL GROUP BY owner_user_id` },
  { key: 'csv_imports', kind: 'other', scope: 'personal',
    groups: `SELECT NULL AS project_id, COUNT(*) AS files, SUM(size_bytes) AS bytes,
      SUM(CASE WHEN size_bytes IS NULL THEN 1 ELSE 0 END) AS unknown_size_files
      FROM data_imports WHERE user_id = ? AND raw_file_r2_key IS NOT NULL AND TRIM(raw_file_r2_key) <> '' AND size_missing_at IS NULL`,
    largest: `SELECT source AS name, NULL AS version, size_bytes AS bytes, started_at AS added_at, NULL AS project_id, CAST(id AS TEXT) AS ref
      FROM data_imports WHERE user_id = ? AND raw_file_r2_key IS NOT NULL AND TRIM(raw_file_r2_key) <> '' AND size_missing_at IS NULL
      AND size_bytes IS NOT NULL ORDER BY size_bytes DESC, id DESC LIMIT 10`,
    owners: `SELECT user_id AS user_id, COUNT(*) AS files, SUM(size_bytes) AS bytes,
      SUM(CASE WHEN size_bytes IS NULL THEN 1 ELSE 0 END) AS unknown_size_files
      FROM data_imports WHERE raw_file_r2_key IS NOT NULL AND TRIM(raw_file_r2_key) <> '' AND size_missing_at IS NULL
      GROUP BY user_id` },
  { key: 'agent_compute', kind: 'documents', scope: 'personal',
    groups: `SELECT NULL AS project_id, COUNT(*) AS files, SUM(size_bytes) AS bytes, 0 AS unknown_size_files
      FROM agent_compute_objects WHERE owner_user_id = ?`,
    largest: `SELECT name, NULL AS version, size_bytes AS bytes, created_at AS added_at, NULL AS project_id, uid AS ref
      FROM agent_compute_objects WHERE owner_user_id = ? ORDER BY size_bytes DESC, uid LIMIT 10`,
    owners: `SELECT owner_user_id AS user_id, COUNT(*) AS files, SUM(size_bytes) AS bytes, 0 AS unknown_size_files
      FROM agent_compute_objects GROUP BY owner_user_id` },
  // D5583 part 2: current owner; use company-index lookups over owned projects/company-wide scopes.
  { key: 'work_graph_media', kind: 'other', scope: 'work_graph',
    groups: `SELECT NULLIF(b.project_id, 0) AS project_id, COUNT(*) AS files, SUM(b.byte_length) AS bytes, 0 AS unknown_size_files
      FROM work_graph_blobs b WHERE b.object_class <> 'generic' AND b.deleted_at IS NULL AND (
        (b.company_id IN (SELECT p.company_id FROM projects p WHERE p.id IN (SELECT value FROM json_each(?)))
         AND b.project_id IN (SELECT value FROM json_each(?)))
        OR (b.project_id = 0 AND b.company_id IN (
          SELECT l.company_id FROM user_company_links l WHERE l.user_id = ? AND l.is_primary_admin = 1
            AND l.id = (SELECT l2.id FROM user_company_links l2 WHERE l2.company_id = l.company_id AND l2.is_primary_admin = 1 ORDER BY l2.created_at, l2.id LIMIT 1))))
      GROUP BY b.project_id`,
    largest: `SELECT b.object_class AS name, NULL AS version, b.byte_length AS bytes, b.created_at AS added_at, NULLIF(b.project_id, 0) AS project_id, b.digest AS ref
      FROM work_graph_blobs b WHERE b.object_class <> 'generic' AND b.deleted_at IS NULL AND (
        (b.company_id IN (SELECT p.company_id FROM projects p WHERE p.id IN (SELECT value FROM json_each(?)))
         AND b.project_id IN (SELECT value FROM json_each(?)))
        OR (b.project_id = 0 AND b.company_id IN (
          SELECT l.company_id FROM user_company_links l WHERE l.user_id = ? AND l.is_primary_admin = 1
            AND l.id = (SELECT l2.id FROM user_company_links l2 WHERE l2.company_id = l.company_id AND l2.is_primary_admin = 1 ORDER BY l2.created_at, l2.id LIMIT 1))))
      ORDER BY b.byte_length DESC, b.digest LIMIT 10`,
    owners: `SELECT quota_owner_user_id AS user_id, COUNT(*) AS files, SUM(byte_length) AS bytes, 0 AS unknown_size_files
      FROM ` + WORK_GRAPH_OWNERS + ` WHERE object_class <> 'generic' AND deleted_at IS NULL GROUP BY quota_owner_user_id` },
  // #11246: an advisor's own upload, one file per version. `advisor_id` is a profile's id, so the account comes from `advisors.user_id`.
  { key: 'advisor_deliverables', kind: 'documents', scope: 'personal',
    groups: `SELECT NULL AS project_id, COUNT(*) AS files, SUM(v.file_size) AS bytes,
      SUM(CASE WHEN v.file_size IS NULL THEN 1 ELSE 0 END) AS unknown_size_files
      FROM advisors a JOIN advisor_deliverables d ON d.advisor_id = a.id JOIN advisor_deliverable_versions v ON v.deliverable_id = d.id
      WHERE a.user_id = ? AND v.file_key IS NOT NULL`,
    largest: `SELECT COALESCE(v.file_name, d.title) AS name, v.version AS version, v.file_size AS bytes, v.created_at AS added_at, NULL AS project_id, v.uid AS ref
      FROM advisors a JOIN advisor_deliverables d ON d.advisor_id = a.id JOIN advisor_deliverable_versions v ON v.deliverable_id = d.id
      WHERE a.user_id = ? AND v.file_key IS NOT NULL AND v.file_size IS NOT NULL ORDER BY v.file_size DESC, v.id DESC LIMIT 10`,
    owners: `SELECT a.user_id AS user_id, COUNT(*) AS files, SUM(v.file_size) AS bytes,
      SUM(CASE WHEN v.file_size IS NULL THEN 1 ELSE 0 END) AS unknown_size_files
      FROM advisors a JOIN advisor_deliverables d ON d.advisor_id = a.id JOIN advisor_deliverable_versions v ON v.deliverable_id = d.id
      WHERE v.file_key IS NOT NULL GROUP BY a.user_id` },

];

/**
 * The caller's own ventures: each counts to its company's first primary
 * admin, or to its founder when no primary admin exists. Exactly one member
 * owns a venture, so no file counts to two plans.
 */
const OWNED = `SELECT p.id AS id, p.uid AS uid, p.name AS name, p.company_id AS company_id,
    cp.uid AS company_uid, cp.company_name AS company_name
  FROM users me JOIN projects p
    ON (p.company_id IN (SELECT l.company_id FROM user_company_links l WHERE l.user_id = me.id AND l.is_primary_admin = 1)
        OR p.founder_id = me.founder_id)
  LEFT JOIN company_profiles cp ON cp.id = p.company_id
  WHERE me.id = ? AND me.id = COALESCE(
    (SELECT l2.user_id FROM user_company_links l2 WHERE l2.company_id = p.company_id AND l2.is_primary_admin = 1
      ORDER BY l2.created_at, l2.id LIMIT 1),
    (SELECT MIN(u.id) FROM users u WHERE u.founder_id = p.founder_id))
  ORDER BY p.id`;

type Venture = { id: number; uid: string | null; name: string | null; company_id: number | null; company_uid: string | null; company_name: string | null };
type Group = { project_id: number | null; files: number; bytes: number; unknown: number };
type Largest = { area: StorageAreaKey; kind: StorageKindKey; name: string | null; version: number | null; bytes: number; added_at: string | null; project_id: number | null; ref: string | null };
type AreaRead = { area: StorageArea; groups: Group[]; largest: Largest[] | null };
type Figures = { files: number | null; bytes: number | null; measured_bytes: number | null; unknown_size_files: number | null };

const count = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
const id = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
const text = (s: unknown): s is string | null => s === null || typeof s === 'string';
const UNREADABLE = 'Unreadable storage aggregate';

function group(row: any, owned: Set<number>): Group {
  const unknown = row?.files === 0 && row?.unknown_size_files === null ? 0 : row?.unknown_size_files;
  if (!count(row?.files) || !count(unknown) || unknown > row.files) throw new Error(UNREADABLE);
  if (row.bytes !== null && !count(row.bytes)) throw new Error(UNREADABLE);
  if (row.files > unknown && row.bytes === null) throw new Error(UNREADABLE);
  const project = row.project_id ?? null;
  if (project !== null && !owned.has(project)) throw new Error(UNREADABLE);
  return { project_id: project, files: row.files, bytes: row.bytes ?? 0, unknown };
}

function largestRow(def: Def, row: any): Largest {
  if (!count(row?.bytes) || !text(row.name) || !text(row.added_at) || !text(row.ref)) throw new Error(UNREADABLE);
  if (row.project_id !== null && !id(row.project_id)) throw new Error(UNREADABLE);
  if (row.version !== null && !id(row.version)) throw new Error(UNREADABLE);
  return { area: def.key, kind: def.kind, name: row.name, version: row.version, bytes: row.bytes,
    added_at: row.added_at, project_id: row.project_id, ref: row.ref };
}

function binds(def: Def, userId: number, owned: string): unknown[] {
  if (def.scope === 'personal') return [userId];
  if (def.scope === 'work_graph') return [owned, owned, userId];
  if (def.scope === 'deck') return [owned, userId];
  return def.key === 'build_proofs' ? [owned, owned] : [owned];
}

async function readArea(db: D1Database, def: Def, userId: number, ventures: Venture[] | null, withLargest = true): Promise<AreaRead> {
  const blank: StorageArea = { key: def.key, kind: def.kind, files: null, bytes: null, measured_bytes: null, unknown_size_files: null, recorded: false };
  // A company area cannot be read without knowing whose ventures they are.
  if (ventures === null && (def.scope === 'company' || def.scope === 'work_graph')) return { area: blank, groups: [], largest: null };
  const owned = new Set((ventures ?? []).map((v) => v.id));
  const list = JSON.stringify([...owned]);
  try {
    const rows = await db.prepare(def.groups).bind(...binds(def, userId, list)).all();
    if (rows.success !== true || !Array.isArray(rows.results)) throw new Error(UNREADABLE);
    const groups = rows.results.map((row) => group(row, owned));
    let files = 0, measured = 0, unknown = 0;
    for (const g of groups) {
      files += g.files; measured += g.bytes; unknown += g.unknown;
      if (!count(files) || !count(measured) || !count(unknown)) throw new Error(UNREADABLE);
    }
    const area: StorageArea = { key: def.key, kind: def.kind, files, bytes: unknown > 0 ? null : measured,
      measured_bytes: measured, unknown_size_files: unknown, recorded: true };
    let largest: Largest[] | null = null;
    if (!withLargest) return { area, groups, largest };
    try {
      const top = await db.prepare(def.largest).bind(...binds(def, userId, list)).all();
      if (top.success !== true || !Array.isArray(top.results)) throw new Error(UNREADABLE);
      largest = top.results.map((row) => largestRow(def, row));
    } catch {
      largest = null; // The list says it is incomplete; the area's figures stand.
    }
    return { area, groups, largest };
  } catch {
    // A failed area is unknown, never an invented empty store. Other areas still resolve.
    return { area: blank, groups: [], largest: null };
  }
}

/**
 * D1411 — the `articles` area, from R2. Bounded: only the member's own
 * articles (at most `ARTICLE_AREA_MAX`), each prefix at most
 * `ARTICLE_LIST_PAGES` pages. Past either bound, or without the bucket, or on
 * any failed list, the area is unknown, never an invented empty store.
 */
export const ARTICLE_AREA_MAX = 200;
const ARTICLE_LIST_PAGES = 10;
const ARTICLE_CACHE_MS = 60_000;
type ArticleObject = { size: number; uploaded: string | null };
const articleObjects = new Map<number, { at: number; objects: ArticleObject[] }>();

/** Called by every route that writes or deletes under `articles/<id>/`, so this isolate reads it afresh. */
export function forgetArticleStorage(articleId: number): void {
  articleObjects.delete(Number(articleId));
}

/** One article's stored objects, under its own prefix only. */
async function listArticle(bucket: R2Bucket, articleId: number): Promise<ArticleObject[]> {
  const hit = articleObjects.get(articleId);
  if (hit && Date.now() - hit.at < ARTICLE_CACHE_MS) return hit.objects;
  const objects: ArticleObject[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < ARTICLE_LIST_PAGES; page++) {
    const res = await bucket.list({ prefix: `articles/${articleId}/`, cursor, limit: 1000 });
    for (const o of res.objects) {
      if (!count(o.size)) throw new Error(UNREADABLE);
      objects.push({ size: o.size, uploaded: o.uploaded ? new Date(o.uploaded).toISOString() : null });
    }
    if (!res.truncated) {
      articleObjects.set(articleId, { at: Date.now(), objects });
      return objects;
    }
    cursor = (res as { cursor?: string }).cursor;
  }
  throw new Error(UNREADABLE);
}

async function readArticleArea(env: Env, userId: number, withLargest = true): Promise<AreaRead> {
  const blank: StorageArea = { key: 'articles', kind: 'other', files: null, bytes: null, measured_bytes: null, unknown_size_files: null, recorded: false };
  try {
    const rows = await env.DB.prepare('SELECT id, title FROM articles WHERE author_user_id = ? ORDER BY id LIMIT ?')
      .bind(userId, ARTICLE_AREA_MAX + 1).all<{ id: number; title: string | null }>();
    if (rows.success !== true || !Array.isArray(rows.results) || rows.results.length > ARTICLE_AREA_MAX) throw new Error(UNREADABLE);
    if (rows.results.length && !env.FILES) throw new Error(UNREADABLE);
    for (const a of rows.results) if (!id(a.id) || !text(a.title)) throw new Error(UNREADABLE);
    const lists = await Promise.all(rows.results.map((a) => listArticle(env.FILES!, a.id)));
    let files = 0, bytes = 0;
    const top: Largest[] = [];
    rows.results.forEach((a, i) => {
      for (const o of lists[i]) {
        files += 1; bytes += o.size;
        if (withLargest) top.push({ area: 'articles', kind: 'other', name: a.title, version: null, bytes: o.size, added_at: o.uploaded, project_id: null, ref: String(a.id) });
      }
    });
    if (!count(bytes)) throw new Error(UNREADABLE);
    const area: StorageArea = { key: 'articles', kind: 'other', files, bytes, measured_bytes: bytes, unknown_size_files: 0, recorded: true };
    const largest = withLargest ? top.sort((x, y) => y.bytes - x.bytes).slice(0, 10) : null;
    return { area, groups: files ? [{ project_id: null, files, bytes, unknown: 0 }] : [], largest };
  } catch {
    return { area: blank, groups: [], largest: null };
  }
}

/**
 * D1411 — every author's article bytes at once, for HQ's totals: one list of
 * the whole `articles/` prefix (at most `ARTICLE_OWNER_PAGES` pages), each
 * object counted to its article's author. Null when it cannot be read.
 */
const ARTICLE_OWNER_PAGES = 100;
async function readArticleOwners(env: Env): Promise<Array<{ user_id: number | null; files: number; bytes: number }> | null> {
  try {
    const rows = await env.DB.prepare('SELECT id, author_user_id FROM articles')
      .all<{ id: number; author_user_id: number | null }>();
    if (rows.success !== true || !Array.isArray(rows.results)) return null;
    if (!rows.results.length) return [];
    if (!env.FILES) return null;
    const author = new Map(rows.results.map((r) => [Number(r.id), r.author_user_id === null ? null : Number(r.author_user_id)]));
    const totals = new Map<number | null, { user_id: number | null; files: number; bytes: number }>();
    let cursor: string | undefined;
    for (let page = 0; page < ARTICLE_OWNER_PAGES; page++) {
      const res = await env.FILES.list({ prefix: 'articles/', cursor, limit: 1000 });
      for (const o of res.objects) {
        if (!count(o.size)) return null;
        const articleId = Number(o.key.match(/^articles\/(\d+)\//)?.[1]);
        if (!author.has(articleId)) continue; // an object of no article on record counts to no one
        const who = author.get(articleId) ?? null;
        if (who !== null && !id(who)) return null;
        const t = totals.get(who) ?? { user_id: who, files: 0, bytes: 0 };
        t.files += 1; t.bytes += o.size;
        totals.set(who, t);
      }
      if (!res.truncated) return [...totals.values()];
      cursor = (res as { cursor?: string }).cursor;
    }
    return null;
  } catch {
    return null;
  }
}

async function readVentures(db: D1Database, userId: number): Promise<Venture[] | null> {
  try {
    const rows = await db.prepare(OWNED).bind(userId).all<Venture>();
    if (rows.success !== true || !Array.isArray(rows.results)) return null;
    for (const v of rows.results) {
      if (!id(v.id) || !text(v.uid) || !text(v.name) || !text(v.company_uid) || !text(v.company_name)) return null;
      if (v.company_id !== null && !id(v.company_id)) return null;
    }
    return rows.results;
  } catch {
    return null;
  }
}

/** Sums that stay exact or become unknown; an unreadable part makes them all unknown. */
function sum(parts: ReadonlyArray<StorageArea | Figures & { recorded?: boolean }>): Figures {
  let files = 0, measured: number | null = 0, unknown = 0;
  for (const p of parts) {
    if (('recorded' in p && p.recorded === false) || p.files === null || p.measured_bytes === null || p.unknown_size_files === null) {
      return { files: null, bytes: null, measured_bytes: null, unknown_size_files: null };
    }
    files += p.files; unknown += p.unknown_size_files;
    if (!count(files) || !count(unknown)) return { files: null, bytes: null, measured_bytes: null, unknown_size_files: null };
    // An unsafe byte sum is unknown rather than rounded; the counts stay exact.
    measured = measured === null || !count(measured + p.measured_bytes) ? null : measured + p.measured_bytes;
  }
  return { files, bytes: unknown > 0 ? null : measured, measured_bytes: measured, unknown_size_files: unknown };
}

/**
 * The plan's state from the bytes measured so far. Files whose size is not
 * recorded can only add to it, so with any of them it is a floor, and the read
 * says how many (`unknown_size_files`). `over` is above the allowance, after a
 * plan change or two uploads at once; nothing is deleted or hidden either way.
 */
export function storageState(used: number | null, allowance: number | null, planKey: string | null): StorageState | null {
  if (planKey === 'admin') return 'no_allowance';
  if (used === null || !count(allowance) || allowance === 0 || !count(used)) return null;
  if (used > allowance) return 'over';
  if (used === allowance) return 'full';
  if (used * 100 >= allowance * 95) return 'near_95';
  if (used * 100 >= allowance * 80) return 'near_80';
  return 'ok';
}

async function readPlan(env: Env, user: User) {
  try {
    const key = await storagePlanKey(env, user);
    const plan = storagePlan(key)!;
    return { plan_key: key as string | null, allowance_bytes: plan.allowance_bytes, allowance_reason: plan.allowance_reason, plan_recorded: true };
  } catch {
    return { plan_key: null, allowance_bytes: null, allowance_reason: 'Storage plan unreadable', plan_recorded: false };
  }
}

function companiesOf(ventures: Venture[] | null, reads: AreaRead[]) {
  if (ventures === null) return null;
  const complete = reads.every((r) => r.area.recorded);
  const byProject = new Map<number | null, { files: number; measured: number; unknown: number }>();
  for (const r of reads) for (const g of r.groups) {
    const t = byProject.get(g.project_id) ?? { files: 0, measured: 0, unknown: 0 };
    t.files += g.files; t.measured += g.bytes; t.unknown += g.unknown;
    byProject.set(g.project_id, t);
  }
  const figures = (parts: Array<number | null>): Figures => {
    if (!complete) return { files: null, bytes: null, measured_bytes: null, unknown_size_files: null };
    return sum(parts.map((p) => {
      const t = byProject.get(p) ?? { files: 0, measured: 0, unknown: 0 };
      return { files: t.files, bytes: null, measured_bytes: t.measured, unknown_size_files: t.unknown };
    }));
  };
  const order = (a: Figures & { name: string | null }, b: Figures & { name: string | null }) =>
    (b.measured_bytes ?? 0) - (a.measured_bytes ?? 0) || (b.files ?? 0) - (a.files ?? 0) || String(a.name ?? '').localeCompare(String(b.name ?? ''));
  const companies = new Map<number, Venture[]>();
  const unassigned: Venture[] = [];
  for (const v of ventures) {
    if (v.company_id === null) unassigned.push(v);
    else companies.set(v.company_id, [...(companies.get(v.company_id) ?? []), v]);
  }
  const venture = (v: Venture) => ({ uid: v.uid, name: v.name, ...figures([v.id]) });
  const rows = [...companies.values()].map((list) => ({
    uid: list[0].company_uid, name: list[0].company_name, personal: false, ...figures(list.map((v) => v.id)),
    ventures: list.map(venture).sort(order),
  })).sort(order);
  // Files tied to no company: personal files, and ventures not yet in a company.
  rows.push({ uid: null, name: null, personal: true, ...figures([null, ...unassigned.map((v) => v.id)]),
    ventures: unassigned.map(venture).sort(order) });
  return rows;
}

export async function readStorageUsage(env: Env, user: User) {
  const db = env.DB;
  const ventures = await readVentures(db, user.id);
  const [reads, plan] = await Promise.all([
    Promise.all([...AREAS.map((def) => readArea(db, def, user.id, ventures)), readArticleArea(env, user.id)]),
    readPlan(env, user),
  ]);
  const areas = reads.map((r) => r.area);
  const total = sum(areas);
  const kinds = STORAGE_KINDS.map((kind) => {
    const parts = areas.filter((a) => a.kind === kind);
    return { key: kind, ...sum(parts), recorded: parts.every((a) => a.recorded) };
  });
  const names = new Map((ventures ?? []).map((v) => [v.id, v]));
  const largest = reads.flatMap((r) => r.largest ?? [])
    .sort((a, b) => b.bytes - a.bytes || String(b.added_at ?? '').localeCompare(String(a.added_at ?? '')))
    .slice(0, 10)
    .map(({ project_id, ...row }) => {
      const v = project_id === null ? undefined : names.get(project_id);
      return { ...row, name: row.area === 'brand_files' ? null : row.name, brand: row.area === 'brand_files' ? row.name : null,
        venture_uid: v?.uid ?? null, venture_name: v?.name ?? null, company_uid: v?.company_uid ?? null, company_name: v?.company_name ?? null };
    });
  return {
    total_bytes: total.bytes,
    files: total.files,
    unknown_size_files: total.unknown_size_files,
    measured_bytes: total.measured_bytes,
    areas,
    ...plan,
    state: storageState(total.measured_bytes, plan.allowance_bytes, plan.plan_key),
    kinds,
    companies: companiesOf(ventures, reads),
    largest,
    largest_complete: reads.every((r) => r.area.recorded && r.largest !== null),
  };
}


/**
 * D1170 — the bytes one member's plan holds, for the upload guard: the same
 * same areas and attribution as `readStorageUsage`, without the
 * largest files. `null` when any area or the ventures cannot be read, so the
 * guard never weighs an upload against a partial sum.
 */
export async function storageUsedBytes(env: Env, userId: number): Promise<{ measured_bytes: number; unknown_size_files: number } | null> {
  const ventures = await readVentures(env.DB, userId);
  if (ventures === null) return null;
  const reads = await Promise.all([...AREAS.map((def) => readArea(env.DB, def, userId, ventures, false)), readArticleArea(env, userId, false)]);
  const total = sum(reads.map((r) => r.area));
  if (total.measured_bytes === null || total.unknown_size_files === null) return null;
  return { measured_bytes: total.measured_bytes, unknown_size_files: total.unknown_size_files };
}

export type OwnerTotals = { files: number; measured_bytes: number; unknown_size_files: number; kinds: Record<StorageKindKey, number> };

/**
 * D1170 — every member's stored bytes at once, for HQ's totals: one grouped
 * statement per area (`owners`), attributed by the rule each area's own query
 * applies. An area that cannot be read is named in `unreadable` and adds
 * nothing; no member's total is then complete, which the caller says.
 */
export async function readStorageByOwner(env: Env): Promise<{ owners: Map<number, OwnerTotals>; unowned: OwnerTotals; unreadable: StorageAreaKey[] }> {
  const owners = new Map<number, OwnerTotals>();
  const unreadable: StorageAreaKey[] = [];
  const blank = (): OwnerTotals => ({ files: 0, measured_bytes: 0, unknown_size_files: 0,
    kinds: Object.fromEntries(STORAGE_KINDS.map((k) => [k, 0])) as Record<StorageKindKey, number> });
  const unowned = blank();
  const reads = await Promise.all(AREAS.map(async (def) => {
    try {
      const rows = await env.DB.prepare(def.owners).all<any>();
      if (rows.success !== true || !Array.isArray(rows.results)) throw new Error(UNREADABLE);
      for (const r of rows.results) {
        if ((r?.user_id !== null && !id(r?.user_id)) || !count(r.files) || (r.bytes !== null && !count(r.bytes)) || !count(r.unknown_size_files ?? 0)) throw new Error(UNREADABLE);
      }
      return { def, rows: rows.results as Array<{ user_id: number | null; files: number; bytes: number | null; unknown_size_files: number | null }> };
    } catch {
      return { def, rows: null };
    }
  }));
  // D1411 — the articles area, from R2, attributed to each article's author.
  const articleRows = await readArticleOwners(env);
  reads.push({ def: { key: 'articles', kind: 'other' } as Def, rows: articleRows && articleRows.map((r) => ({ ...r, unknown_size_files: 0 })) });
  for (const { def, rows } of reads) {
    if (rows === null) { unreadable.push(def.key); continue; }
    for (const r of rows) {
      const t = r.user_id === null ? unowned : owners.get(r.user_id) ?? blank();
      t.files += r.files;
      t.measured_bytes += r.bytes ?? 0;
      t.unknown_size_files += r.unknown_size_files ?? 0;
      t.kinds[def.kind] += r.bytes ?? 0;
      if (r.user_id !== null) owners.set(r.user_id, t);
    }
  }
  return { owners, unowned, unreadable };
}
