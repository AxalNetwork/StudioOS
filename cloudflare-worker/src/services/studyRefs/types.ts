/**
 * D7721 (#7721): the shapes every study-reference resolver shares — the stored reference it is handed, the five
 * answers it may give, and what one kind declares (its topics, whether it is built, how a new reference finds its
 * record). No SQL here.
 */
import type { Env, User } from '../../types';
import { QUESTION_TOPICS } from '../../routes/research_study_questions';

/** The seven study topics, the same list a study question takes (#7720). */
export const STUDY_REF_TOPICS = QUESTION_TOPICS;
export type StudyRefTopic = (typeof STUDY_REF_TOPICS)[number];

/** A reference row as the route hands it to a resolver. The venture is the one read from the record at add time. */
export interface StoredStudyRef {
  id: number;
  /** The research project's owner, who added the reference. */
  owner_user_id: number;
  kind: string;
  source_key: string;
  venture_project_id: number | null;
  pinned_version: string;
  pinned_summary: string | null;
}

/**
 * One reference, resolved for one viewer.
 * - `ok`: the viewer may read the record; `pinned` is what the pinned version says, read from the source now.
 * - `refused`: the source module's own rule refuses this viewer. The route then returns uid, kind and state only.
 * - `gone`: the record is deleted. Said only to a viewer who could have read it.
 * - `unreadable`: the read failed, or the pinned version's content is no longer kept. Never reported as gone or refused.
 * - `not_available`: no resolver is built for the kind.
 */
export type StudyRefResolution =
  | { state: 'ok'; label: string; pinned: Record<string, unknown>; pinned_version: string; current_version: string | null }
  | { state: 'refused' }
  | { state: 'gone' }
  | { state: 'unreadable'; reason?: string; current_version?: string | null }
  | { state: 'not_available' };
export type StudyRefState = StudyRefResolution['state'];

/** What `locate` finds for a new reference. Every field comes from the source, never from the request. */
export interface StudyRefTarget {
  source_key: string;
  venture_project_id: number | null;
  pinned_version: string;
  label: string;
  /** Only for a kind whose source keeps no history, and only the fields the kind lists in `summary_fields`. */
  pinned_summary?: Record<string, unknown> | null;
}

export interface StudyRefKind {
  kind: string;
  /** The study topics this kind may serve. */
  topics: readonly StudyRefTopic[];
  /** False until the kind's resolver is built: adding is refused as not available, and a stored one reads so. */
  available: boolean;
  /** The fields a resolver may keep in `pinned_summary`; empty for every kind whose source keeps its own history. */
  summary_fields: readonly string[];
  /**
   * The record a new reference names, read through the source's own access rule. Null when there is no such record
   * AND when the viewer may not read it: the route gives both the same answer. A failed read throws.
   */
  locate(env: Env, viewer: User, sourceKey: string): Promise<StudyRefTarget | null>;
  /**
   * Every reference of this kind on one page, in a bounded number of statements (not one per reference), each
   * checked against the source's rule for this viewer on this read. Keyed by the reference's id. A reference missing
   * from the map reads `unreadable`. A failed read throws; the registry then marks the whole batch unreadable.
   */
  resolve(env: Env, viewer: User, refs: readonly StoredStudyRef[]): Promise<Map<number, StudyRefResolution>>;
}

/** The longest source key any kind accepts (the column's CHECK). */
export const SOURCE_KEY_MAX = 128;
