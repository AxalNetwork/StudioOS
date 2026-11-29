/**
 * D8775 part 3 (#8775, BLV01 and BLV20): the first feature's trail from evidence to pitch, as the Build
 * overview draws it. Seven stops, each read from the record that certifies it and each saying where
 * the work is (in Axal, leaving Axal, or outside it):
 *
 *   1 Evidence   the feature answers a pain theme or tests a hypothesis (`mvp_features`)
 *   2 Must-have  `mvp_features.is_must_have` on that same row (D8775 part 2's promotion)
 *   3 Builder    an owner, or an agent with a named reviewer (`owner_user_id`, `builder_agent_id`)
 *   4 Brief      Prototype / MVP's Lovable brief was opened (`build_handoffs.opened_at`); the brief
 *                names the venture's must-haves, so the date is the venture's (D1082)
 *   5 Prototype  a session links its deliverable address (`mvp_test_sessions.deliverable_url`): Returned
 *   6 Test       a done, dated session kept a finding: Tested. An address alone never is.
 *   7 Pitch      the founder accepted that session's proof in Raise › Evidence (`raise_evidence_items`,
 *                pinned); until then it is only offered, and nothing reaches the deck by itself
 *
 * The current stop is the first one not done, so the trail never shows a later stop done over an open one.
 * "The first feature" is the venture's first feature in Solution design's order (`sort_order`, then
 * `id`) that is in scope and not yet accepted for Pitch, preferring one linked to evidence. Read only: it
 * writes nothing, and it never says a stop is done that its record does not show.
 */
import type { Env } from '../types';

export type TrailWhere = 'in' | 'leaves' | 'outside';
export type TrailStopKey = 'evidence' | 'must_have' | 'builder' | 'brief' | 'prototype' | 'test' | 'pitch';
export type TrailStop = { key: TrailStopKey; label: string; where: TrailWhere; state: 'done' | 'current' | 'not_yet'; value: string };
export type FeatureTrail =
  | { state: 'ready'; feature: { id: number; title: string; pain_theme: string | null; hypothesis: string | null }; current: TrailStopKey | null; stops: TrailStop[]; href: string }
  | { state: 'none' };

/** The stops in order, with where the work is (BLV00) and the next step's words when a stop is current. */
export const TRAIL_STOPS: ReadonlyArray<{ key: TrailStopKey; label: string; where: TrailWhere; next: string }> = [
  { key: 'evidence', label: 'Evidence', where: 'in', next: 'Link a pain theme or hypothesis' },
  { key: 'must_have', label: 'Must-have', where: 'in', next: 'Make it a must-have' },
  { key: 'builder', label: 'Builder', where: 'in', next: 'Choose a builder' },
  { key: 'brief', label: 'Brief', where: 'leaves', next: 'Edit the brief, then open Lovable' },
  { key: 'prototype', label: 'Prototype', where: 'outside', next: 'Link the prototype you test' },
  { key: 'test', label: 'Test', where: 'in', next: 'Record a test session' },
  { key: 'pitch', label: 'Pitch', where: 'in', next: 'Offered in Raise › Evidence; accept it there' },
];

type Any = Record<string, any>;
const day = (v: unknown): string | null => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

export async function featureTrail(env: Env, projectId: number): Promise<FeatureTrail> {
  // One statement, as the overview's D4603 budgets (rows read and statements) were measured. The feature
  // is picked inside it: the first linked one is reached through the pain-theme and hypothesis indexes, so
  // only linked rows are read, and the first open one by walking idx_mvp_features_project_order to its
  // first match; then only that row's stops are read. (The first cut read every feature with its stops.)
  // A feature whose proof the founder accepted for Pitch has finished its trail, so neither pick takes it.
  const f = (await env.DB.prepare(
    `SELECT f.id, f.title, f.is_must_have, f.owner_user_id, f.builder_agent_id, f.reviewer_user_id,
            pg.title AS pain_theme, h.code AS hypothesis_code, h.claim AS hypothesis,
            u.name AS owner, r.name AS reviewer,
            trim(COALESCE(a.first_name, '') || ' ' || COALESCE(a.last_name, '')) AS agent,
            (SELECT MAX(b.opened_at) FROM build_handoffs b WHERE b.project_id = f.project_id AND b.provider = 'lovable'
                AND b.record_table = 'projects' AND b.record_id = CAST(f.project_id AS TEXT)) AS brief_at,
            (SELECT COUNT(*) FROM mvp_test_sessions s WHERE s.feature_id = f.id AND s.project_id = f.project_id
                AND s.deliverable_url LIKE 'https://%') AS returned,
            (SELECT MAX(s.held_on) FROM mvp_test_sessions s WHERE s.feature_id = f.id AND s.project_id = f.project_id
                AND s.status = 'done' AND s.held_on IS NOT NULL
                AND EXISTS (SELECT 1 FROM mvp_test_findings t WHERE t.session_id = s.id AND t.kept = 1)) AS tested_on,
            (SELECT COUNT(*) FROM mvp_test_sessions s WHERE s.feature_id = f.id AND s.project_id = f.project_id
                AND s.status = 'done' AND s.held_on IS NOT NULL AND s.deliverable_url LIKE 'https://%'
                AND EXISTS (SELECT 1 FROM mvp_test_findings t WHERE t.session_id = s.id AND t.kept = 1)) AS offered,
            (SELECT MIN(e.accepted_at) FROM raise_evidence_items e
               JOIN mvp_test_sessions s ON CAST(s.id AS TEXT) = e.source_ref AND s.project_id = e.project_id
              WHERE e.project_id = f.project_id AND e.source_table = 'mvp_test_sessions' AND e.state = 'pinned'
                AND s.feature_id = f.id) AS accepted_at
       FROM mvp_features f
       LEFT JOIN pain_groups pg ON pg.id = f.pain_group_id AND pg.project_id = f.project_id
       LEFT JOIN hypotheses h ON h.id = f.hypothesis_id AND h.project_id = f.project_id
       LEFT JOIN users u ON u.id = f.owner_user_id
       LEFT JOIN users r ON r.id = f.reviewer_user_id
       LEFT JOIN team_agents a ON a.id = f.builder_agent_id AND a.scope_kind = 'project' AND a.project_id = f.project_id
      WHERE f.project_id = ? AND f.id = COALESCE(
        (SELECT c.id FROM mvp_features c
           LEFT JOIN pain_groups cp ON cp.id = c.pain_group_id AND cp.project_id = c.project_id
           LEFT JOIN hypotheses ch ON ch.id = c.hypothesis_id AND ch.project_id = c.project_id
          WHERE c.id IN (SELECT id FROM mvp_features WHERE project_id = ? AND pain_group_id IS NOT NULL
                         UNION SELECT id FROM mvp_features WHERE project_id = ? AND hypothesis_id IS NOT NULL)
            AND (c.scope IS NULL OR c.scope != 'out')
            AND (trim(COALESCE(cp.title, '')) != '' OR trim(COALESCE(ch.claim, '')) != '')
            AND NOT EXISTS (SELECT 1 FROM raise_evidence_items e
                 JOIN mvp_test_sessions s ON CAST(s.id AS TEXT) = e.source_ref AND s.project_id = e.project_id
                WHERE e.project_id = c.project_id AND e.source_table = 'mvp_test_sessions' AND e.state = 'pinned'
                  AND e.accepted_at IS NOT NULL AND s.feature_id = c.id)
          ORDER BY c.sort_order, c.id LIMIT 1),
        (SELECT c.id FROM mvp_features c
          WHERE c.project_id = ? AND (c.scope IS NULL OR c.scope != 'out')
            AND NOT EXISTS (SELECT 1 FROM raise_evidence_items e
                 JOIN mvp_test_sessions s ON CAST(s.id AS TEXT) = e.source_ref AND s.project_id = e.project_id
                WHERE e.project_id = c.project_id AND e.source_table = 'mvp_test_sessions' AND e.state = 'pinned'
                  AND e.accepted_at IS NOT NULL AND s.feature_id = c.id)
          ORDER BY c.sort_order, c.id LIMIT 1))`,
  ).bind(projectId, projectId, projectId, projectId).first<Any>());
  if (!f) return { state: 'none' };
  const linked = (r: Any) => Boolean(text(r.pain_theme) || text(r.hypothesis));
  const id = Number(f.id);
  const mustHave = Number(f.is_must_have) === 1;
  const testedOn = day(f.tested_on);
  // Raise offers `prototype-test-result` only for such a session that also links its deliverable (D8775 Q3 A).
  const offered = mustHave && Number(f.offered) > 0;
  const agent = text(f.agent);
  const builder = agent && f.reviewer ? `${agent} (agent) builds · ${f.reviewer} reviews` : !agent && text(f.owner) ? `${f.owner} builds` : null;
  const evidence = [text(f.pain_theme), text(f.hypothesis_code) ?? (text(f.hypothesis) ? 'a hypothesis' : null)].filter(Boolean).join(' · ');

  // What each stop's record shows, or null when it shows nothing yet.
  const shown: Record<TrailStopKey, string | null> = {
    evidence: linked(f) ? evidence : null,
    must_have: mustHave ? 'On Prototype / MVP' : null,
    builder: mustHave ? builder : null,
    brief: day(f.brief_at) ? `Opened in Lovable ${day(f.brief_at)}` : null,
    prototype: Number(f.returned) > 0 ? 'Linked · Returned is not tested' : null,
    test: testedOn ? `Tested ${testedOn}` : null,
    // Never shown: an accepted feature is skipped above. Kept so the chain reads from its records alone.
    pitch: null,
  };
  let current: TrailStopKey | null = null;
  const stops = TRAIL_STOPS.map((s): TrailStop => {
    if (current == null && shown[s.key] == null) {
      current = s.key;
      // A test that kept a finding against a linked deliverable is already offered in Raise; say so.
      const value = s.key === 'pitch' ? (offered ? 'Offered in Raise › Evidence; accept it there' : 'Test the linked deliverable to offer it') : s.next;
      return { key: s.key, label: s.label, where: s.where, state: 'current', value };
    }
    return current == null
      ? { key: s.key, label: s.label, where: s.where, state: 'done', value: shown[s.key]! }
      : { key: s.key, label: s.label, where: s.where, state: 'not_yet', value: 'Not yet' };
  });
  return {
    state: 'ready',
    feature: { id, title: String(f.title), pain_theme: text(f.pain_theme), hypothesis: text(f.hypothesis_code) ?? text(f.hypothesis) },
    current, stops,
    href: `/build/solution-design/${id}?project=${projectId}`,
  };
}
