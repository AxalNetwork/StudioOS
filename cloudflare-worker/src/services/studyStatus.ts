/**
 * D7726 (#7726): a study's completeness by topic and what in it needs another look, computed on read. Completeness is
 * presence and counts only, under the fixed state table in D7726. Needs-review reads every live reference through the
 * D7721 registry (one resolve per kind), the pinned sizing versions' superseded inputs through #7725's
 * `supersededSizingEvidence`, and the findings whose question text changed after they were linked. The routes are
 * `../routes/research_study_status.ts`.
 */
import type { Env, User } from '../types';
import { resolveStudyRefs, studyRefCatalogue, studyRefKind } from './studyRefs/registry';
import { STUDY_REF_TOPICS, type StoredStudyRef, type StudyRefResolution, type StudyRefTarget, type StudyRefTopic } from './studyRefs/types';
import { supersededSizingEvidence } from './marketSizing';

export const COMPLETENESS_STATES = ['nothing_recorded', 'in_progress', 'addressed', 'contradicting_evidence'] as const;
export type CompletenessState = (typeof COMPLETENESS_STATES)[number];

/**
 * The study's own fields each topic counts (the D7726 table). A `study.*` field is recorded when it holds a value; a
 * `segments.*` fact is the number of live segments that hold it. A topic not listed here has no field of its own.
 */
export const TOPIC_OWN_FIELDS: Readonly<Record<StudyRefTopic, readonly string[]>> = Object.freeze({
  customer_definition: ['study.product', 'study.product_boundary', 'segments.live', 'segments.with_buyer_or_end_user', 'segments.beachhead'],
  demand: [],
  size: ['study.horizon_months', 'segments.with_size_basis', 'segments.with_customer_countries'],
  competition: [],
  pricing: ['study.business_model'],
  channels: [],
  risks: [],
});

type Counts = Record<string, number>;
export interface TopicFacts {
  own_fields: Record<string, number | boolean>;
  references: Counts;
  questions: { open: number; answered: number; set_aside: number };
  links: { supporting: number; contradicting: number; context: number };
}

/** The D7726 rule, in order: contradicting evidence wins, then addressed, then anything recorded. */
export function topicState(f: TopicFacts): CompletenessState {
  if (f.links.contradicting > 0) return 'contradicting_evidence';
  if (f.questions.answered > 0 && f.questions.open === 0) return 'addressed';
  const recorded = Object.values(f.own_fields).some((v) => v === true || (typeof v === 'number' && v > 0))
    || Object.values(f.references).some((n) => n > 0)
    || f.questions.open + f.questions.answered + f.questions.set_aside > 0
    || f.links.supporting + f.links.contradicting + f.links.context > 0;
  return recorded ? 'in_progress' : 'nothing_recorded';
}

/** The kinds the registry declares for a topic whose resolver is not built yet. Never changes the state. */
export function kindsNotAvailable(topic: StudyRefTopic): string[] {
  return studyRefCatalogue().filter((k) => !k.available && (k.topics as string[]).includes(topic)).map((k) => k.kind);
}

const has = (v: unknown) => v != null && String(v).trim() !== '';

export async function studyCompleteness(env: Env, projectId: number) {
  const study = await env.DB.prepare(
    'SELECT product, product_boundary, business_model, horizon_months FROM research_studies WHERE project_id = ?',
  ).bind(projectId).first<Record<string, unknown>>();
  if (!study) return { recorded: false as const, topics: null };
  const seg = await env.DB.prepare(`SELECT count(*) AS live,
      coalesce(sum(buyer IS NOT NULL OR end_user IS NOT NULL), 0) AS with_buyer_or_end_user,
      coalesce(sum(beachhead = 1), 0) AS beachhead,
      coalesce(sum(statistical_unit IS NOT NULL OR size_band IS NOT NULL), 0) AS with_size_basis,
      coalesce(sum(customer_countries_json IS NOT NULL AND json_array_length(customer_countries_json) > 0), 0) AS with_customer_countries
    FROM research_study_segments WHERE project_id = ? AND archived_at IS NULL`).bind(projectId).first<Record<string, number>>();
  const refs = (await env.DB.prepare(`SELECT topic, kind, count(*) AS n FROM research_study_refs
    WHERE project_id = ? AND removed_at IS NULL GROUP BY topic, kind ORDER BY topic, kind`).bind(projectId).all<{ topic: string; kind: string; n: number }>()).results ?? [];
  const qs = (await env.DB.prepare(`SELECT topic, status, count(*) AS n FROM research_study_questions
    WHERE project_id = ? GROUP BY topic, status`).bind(projectId).all<{ topic: string; status: string; n: number }>()).results ?? [];
  const links = (await env.DB.prepare(`SELECT q.topic, l.direction, count(*) AS n FROM research_study_links l
    JOIN research_study_questions q ON q.id = l.question_id WHERE l.project_id = ? GROUP BY q.topic, l.direction`)
    .bind(projectId).all<{ topic: string; direction: string; n: number }>()).results ?? [];
  const topics = STUDY_REF_TOPICS.map((topic) => {
    const own: Record<string, number | boolean> = {};
    for (const field of TOPIC_OWN_FIELDS[topic]) {
      const [where, name] = field.split('.');
      own[field] = where === 'study' ? has(study[name]) : Number(seg?.[name] ?? 0);
    }
    const references: Counts = {};
    for (const r of refs) if (r.topic === topic) references[r.kind] = Number(r.n);
    const questions = { open: 0, answered: 0, set_aside: 0 };
    for (const q of qs) if (q.topic === topic && q.status in questions) questions[q.status as keyof typeof questions] = Number(q.n);
    const l = { supporting: 0, contradicting: 0, context: 0 };
    for (const x of links) {
      if (x.topic !== topic) continue;
      if (x.direction === 'supports') l.supporting = Number(x.n);
      else if (x.direction === 'contradicts') l.contradicting = Number(x.n);
      else if (x.direction === 'context') l.context = Number(x.n);
    }
    const facts: TopicFacts = { own_fields: own, references, questions, links: l };
    return { topic, state: topicState(facts), facts, kinds_not_available: kindsNotAvailable(topic) };
  });
  return { recorded: true as const, topics };
}

// ── Needs review ────────────────────────────────────────────────────────────

export interface RefRow extends StoredStudyRef {
  uid: string; project_id: number; topic: string; label: string;
}
export type ReviewReason = 'newer_version' | 'replaced' | 'gone' | 'refused' | 'unreadable' | 'inputs_superseded';
export interface SupersededInput {
  scenario: string; input_key: string; estimate_no: number; used: boolean; observation_id: number;
  newest_observation_id: number | null; newest_vintage: string | null; newest_period: string | null;
}

/** Why a resolved reference needs review, from its resolution alone. Empty when it does not. */
export function resolutionReasons(res: StudyRefResolution, pinned: string): ReviewReason[] {
  if (res.state === 'gone') return ['gone'];
  if (res.state === 'refused') return ['refused'];
  if (res.state === 'unreadable') return ['unreadable'];
  if (res.state === 'ok') {
    if (res.current_version == null) return ['replaced'];
    if (res.current_version !== pinned) return ['newer_version'];
  }
  return [];
}

/** The version a reference can be re-pinned to now, or null: only an `ok` or `unreadable` answer naming one. */
export function repinTarget(res: StudyRefResolution): string | null {
  if (res.state === 'ok' || res.state === 'unreadable') return res.current_version ?? null;
  return null;
}

const inputKey = (s: { observation_id: number; newest_observation_id: number | null }) => `${s.observation_id}>${s.newest_observation_id ?? ''}`;

/** The superseded inputs acknowledged on the current pin. An actual re-pin starts a new set. */
async function inputsSeen(env: Env, refIds: number[]): Promise<Map<number, Set<string>>> {
  const out = new Map<number, Set<string>>();
  if (!refIds.length) return out;
  const rows = (await env.DB.prepare(`SELECT r.ref_id, r.new_version, r.inputs_seen_json FROM research_study_ref_reviews r
    WHERE r.ref_id IN (SELECT value FROM json_each(?)) AND r.inputs_seen_json IS NOT NULL
      AND r.id > COALESCE((SELECT MAX(x.id) FROM research_study_ref_reviews x WHERE x.ref_id = r.ref_id
        AND (x.earlier_source_key <> x.new_source_key OR x.earlier_version <> x.new_version)), 0)`)
    .bind(JSON.stringify(refIds)).all<{ ref_id: number; new_version: string; inputs_seen_json: string | null }>()).results ?? [];
  for (const r of rows) {
    let seen: string[] = [];
    try { seen = r.inputs_seen_json ? JSON.parse(r.inputs_seen_json) : []; } catch { seen = []; }
    const keys = out.get(Number(r.ref_id)) ?? new Set<string>();
    for (const key of seen) keys.add(`${r.new_version}|${key}`);
    out.set(Number(r.ref_id), keys);
  }
  return out;
}

/**
 * Superseded inputs per pinned sizing version, read through #7725's export once per venture. Only for references the
 * viewer may read now (`ok`), so a refused venture's inputs are never read.
 */
async function supersededInputs(env: Env, refs: RefRow[], answers: Map<number, StudyRefResolution>): Promise<Map<number, SupersededInput[]>> {
  const out = new Map<number, SupersededInput[]>();
  const sizing = refs.filter((r) => r.kind === 'sizing_version' && answers.get(r.id)?.state === 'ok' && r.venture_project_id != null);
  const ventures = [...new Set(sizing.map((r) => Number(r.venture_project_id)))];
  const byVersion = new Map<string, SupersededInput[]>();
  for (const v of ventures) {
    for (const s of await supersededSizingEvidence(env, v)) {
      const list = byVersion.get(s.version_uid) ?? [];
      list.push({ scenario: s.scenario, input_key: s.input_key, estimate_no: s.estimate_no, used: s.used, observation_id: s.observation_id,
        newest_observation_id: s.newest_observation_id, newest_vintage: s.newest_vintage, newest_period: s.newest_period });
      byVersion.set(s.version_uid, list);
    }
  }
  if (!byVersion.size) return out;
  const seen = await inputsSeen(env, sizing.map((r) => r.id));
  for (const r of sizing) {
    const list = (byVersion.get(r.source_key) ?? []).filter((s) => !seen.get(r.id)?.has(`${r.pinned_version}|${inputKey(s)}`));
    if (list.length) out.set(r.id, list);
  }
  return out;
}

export const supersededInputKeys = (list: readonly SupersededInput[]) => [...new Set(list.map(inputKey))];

/** The live references of several projects in one statement. */
export async function liveRefs(env: Env, projectIds: number[]): Promise<RefRow[]> {
  if (!projectIds.length) return [];
  return (await env.DB.prepare(`SELECT r.id, r.uid, r.project_id, r.owner_user_id, r.kind, r.source_key, r.venture_project_id, r.pinned_version,
    r.pinned_summary, r.topic, r.label
    FROM research_study_refs r WHERE r.project_id IN (SELECT value FROM json_each(?)) AND r.removed_at IS NULL ORDER BY r.project_id, r.id`)
    .bind(JSON.stringify(projectIds)).all<RefRow>()).results ?? [];
}

type ReviewableRef = RefRow & { latest_review_id: number | null };

export async function liveRef(env: Env, projectId: number, refUid: string): Promise<ReviewableRef | null> {
  return env.DB.prepare(`SELECT r.id, r.uid, r.project_id, r.owner_user_id, r.kind, r.source_key, r.venture_project_id, r.pinned_version,
    r.pinned_summary, r.topic, r.label,
    (SELECT MAX(v.id) FROM research_study_ref_reviews v WHERE v.ref_id = r.id) AS latest_review_id
    FROM research_study_refs r WHERE r.project_id = ? AND r.uid = ? AND r.removed_at IS NULL`)
    .bind(projectId, refUid).first<ReviewableRef>();
}

/** Each flagged reference with its reasons; shared by the one-project read and the list counts. */
export async function flaggedRefs(env: Env, viewer: User, refs: RefRow[]) {
  const answers = await resolveStudyRefs(env, viewer, refs);
  const inputs = await supersededInputs(env, refs, answers);
  const out: { row: RefRow; res: StudyRefResolution; reasons: ReviewReason[]; inputs: SupersededInput[] }[] = [];
  for (const row of refs) {
    const res = answers.get(row.id) ?? { state: 'unreadable' as const };
    const reasons = resolutionReasons(res, row.pinned_version);
    const ins = inputs.get(row.id) ?? [];
    if (ins.length) reasons.push('inputs_superseded');
    if (reasons.length) out.push({ row, res, reasons, inputs: ins });
  }
  return out;
}

/** Findings linked to a question whose text changed after the link was written (links from before D7726 are unknown). */
async function findingsWithChangedQuestion(env: Env, projectIds: number[]) {
  if (!projectIds.length) return [];
  return (await env.DB.prepare(`SELECT l.project_id, l.uid AS link_uid, l.finding_uid, l.finding_kind, l.direction,
      (l.finding_id IS NULL) AS finding_removed, q.uid AS question_uid, q.topic AS question_topic, q.text AS question_text
    FROM research_study_links l JOIN research_study_questions q ON q.id = l.question_id
    WHERE l.project_id IN (SELECT value FROM json_each(?)) AND l.target_kind = 'finding'
      AND l.question_text_revision IS NOT NULL AND q.text_revision > l.question_text_revision
    ORDER BY l.project_id, l.id`).bind(JSON.stringify(projectIds)).all<Record<string, unknown>>()).results ?? [];
}

export async function studyNeedsReview(env: Env, viewer: User, projectId: number) {
  const study = await env.DB.prepare('SELECT 1 AS ok FROM research_studies WHERE project_id = ?').bind(projectId).first();
  if (!study) return { recorded: false as const, references: [], findings_question_changed: [] };
  const flagged = await flaggedRefs(env, viewer, await liveRefs(env, [projectId]));
  const ids = flagged.map((f) => f.row.id);
  const links = ids.length ? (await env.DB.prepare(`SELECT l.ref_id, l.direction, q.uid AS question_uid, q.topic AS question_topic,
      q.status AS question_status, q.text AS question_text, d.uid AS decision_uid, d.outcome AS decision_outcome
    FROM research_study_links l LEFT JOIN research_study_questions q ON q.id = l.question_id
      LEFT JOIN research_study_decisions d ON d.id = l.decision_id
    WHERE l.project_id = ? AND l.ref_id IN (SELECT value FROM json_each(?)) ORDER BY l.id`)
    .bind(projectId, JSON.stringify(ids)).all<Record<string, unknown>>()).results ?? [] : [];
  const references = flagged.map(({ row, res, reasons, inputs }) => {
    const mine = links.filter((l) => Number(l.ref_id) === row.id);
    const questions = mine.filter((l) => l.question_uid != null).map((l) => ({
      uid: l.question_uid, topic: l.question_topic, status: l.question_status, text: l.question_text, direction: l.direction }));
    const decisions = mine.filter((l) => l.decision_uid != null).map((l) => ({ uid: l.decision_uid, outcome: l.decision_outcome, direction: l.direction }));
    const target = repinTarget(res);
    const canAck = res.state !== 'gone' && res.state !== 'refused'
      && ((target != null && target !== row.pinned_version) || (res.state === 'ok' && inputs.length > 0));
    // A refused reference is its uid, kind and reasons: nothing the source holds, as GET study/refs shows it.
    const source = res.state === 'refused' ? {} : {
      topic: row.topic, label: row.label, pinned_version: row.pinned_version, current_version: target,
    };
    return { ref_uid: row.uid, kind: row.kind, state: res.state, reasons, ...source, superseded_inputs: inputs,
      questions, decisions, can_acknowledge: canAck, can_remove: true };
  });
  const findings = (await findingsWithChangedQuestion(env, [projectId])).map(({ project_id: _p, finding_removed, ...f }) => ({ ...f, finding_removed: !!finding_removed }));
  return { recorded: true as const, references, findings_question_changed: findings };
}

/** Needs-review counts for several of the caller's projects: one registry pass over all their references. */
export async function needsReviewCounts(env: Env, viewer: User, projects: { id: number; uid: string }[]) {
  const ids = projects.map((p) => p.id);
  const withStudy = new Set(ids.length ? ((await env.DB.prepare('SELECT project_id FROM research_studies WHERE project_id IN (SELECT value FROM json_each(?))')
    .bind(JSON.stringify(ids)).all<{ project_id: number }>()).results ?? []).map((r) => Number(r.project_id)) : []);
  const studied = ids.filter((id) => withStudy.has(id));
  const flagged = await flaggedRefs(env, viewer, await liveRefs(env, studied));
  const findings = await findingsWithChangedQuestion(env, studied);
  const counts: Record<string, number> = {};
  for (const p of projects) {
    if (!withStudy.has(p.id)) continue;
    counts[p.uid] = flagged.filter((f) => Number(f.row.project_id) === p.id).length
      + findings.filter((f) => Number(f.project_id) === p.id).length;
  }
  return counts;
}

// ── Acknowledge ─────────────────────────────────────────────────────────────

/**
 * Find the record a reference re-pins to: its source's current version, located again through the kind's own
 * `locate` (so the source's gate runs on this write). The candidates are the version itself and the reference's key;
 * a sizing version names its current version by number, so its uid is read from the venture first. Accepted only
 * when the located pin is exactly the version the read showed and the venture is the stored one.
 */
export async function locateRepin(env: Env, viewer: User, row: RefRow, current: string): Promise<StudyRefTarget | null> {
  const kind = studyRefKind(row.kind);
  if (!kind || !kind.available) return null;
  const candidates: string[] = [];
  if (row.kind === 'sizing_version') {
    if (row.venture_project_id == null || !/^[1-9]\d{0,8}$/.test(current)) return null;
    const v = await env.DB.prepare('SELECT uid FROM market_sizing_versions WHERE project_id = ? AND version_number = ?')
      .bind(row.venture_project_id, Number(current)).first<{ uid: string }>();
    if (v) candidates.push(v.uid);
  } else {
    candidates.push(current, row.source_key);
  }
  for (const key of [...new Set(candidates)]) {
    const t = await kind.locate(env, viewer, key);
    if (t && t.pinned_version === current && (t.venture_project_id ?? null) === (row.venture_project_id == null ? null : Number(row.venture_project_id))) return t;
  }
  return null;
}
