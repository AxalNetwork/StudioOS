/**
 * D10635 part 2 (#10635): the versions of a hypothesis. A save that changes what it claims, for whom, or how it is
 * judged adds a version, marked when a result had already arrived. Nothing is locked (Q4, option A).
 */
import type { Env } from '../types';

/**
 * Records a version when the hypothesis differs from its last one, for the batch of the write that changed it.
 * `saved: false` goes before the change: it keeps text that was saved without a version, its time, person and order
 * against results Not recorded. A null `hypothesisId` is the venture's newest, for a batch that has just inserted it.
 */
export function hypothesisVersionStatement(
  env: Env, input: { projectId: number; hypothesisId: number | null; userId: number | null; saved: boolean },
) {
  const known = input.saved ? 1 : 0;
  return env.DB.prepare(
    `INSERT INTO hypothesis_versions (project_id, hypothesis_id, version, claim, target_segment_id, target_segment_name,
            success_bar, disproof, owner_user_id, window_start, deadline, saved_at, saved_by, after_results)
     SELECT h.project_id, h.id, COALESCE((SELECT MAX(x.version) FROM hypothesis_versions x WHERE x.hypothesis_id = h.id), 0) + 1,
            h.claim, h.target_segment_id, (SELECT s.name FROM customer_segments s WHERE s.id = h.target_segment_id),
            h.success_bar, h.disproof, h.owner_user_id, h.window_start, h.deadline,
            CASE WHEN ? = 1 THEN datetime('now') END, ?,
            CASE WHEN ? = 1 THEN h.has_had_result = 1 OR EXISTS (SELECT 1 FROM hypothesis_experiments e
              WHERE e.hypothesis_id = h.id AND trim(COALESCE(e.result, '')) <> '') END
       FROM hypotheses h
      WHERE h.id = COALESCE(?, (SELECT MAX(id) FROM hypotheses WHERE project_id = ?)) AND h.project_id = ?
        AND NOT EXISTS (SELECT 1 FROM hypothesis_versions v
              WHERE v.hypothesis_id = h.id AND v.version = (SELECT MAX(x.version) FROM hypothesis_versions x WHERE x.hypothesis_id = h.id)
                AND v.claim IS h.claim AND v.target_segment_id IS h.target_segment_id AND v.success_bar IS h.success_bar
                AND v.disproof IS h.disproof AND v.owner_user_id IS h.owner_user_id AND v.window_start IS h.window_start
                AND v.deadline IS h.deadline)`,
  ).bind(known, input.saved ? input.userId : null, known, input.hypothesisId, input.projectId, input.projectId);
}

/** One change to an existing hypothesis, between its two version statements. Every writer of its fields goes through here. */
export function versionedHypothesisWrite(
  env: Env, who: { projectId: number; hypothesisId: number; userId: number | null }, change: D1PreparedStatement,
): D1PreparedStatement[] {
  return [
    hypothesisVersionStatement(env, { ...who, saved: false }), change, hypothesisVersionStatement(env, { ...who, saved: true }),
  ];
}

/**
 * Keeps the mark of a recorded result: before a write that may replace or clear it, and after one that records it. An
 * observed result counts whatever the experiment's status: the form takes one for a running or stopped experiment too.
 */
export function resultSeenStatement(env: Env, input: { projectId: number; hypothesisId: number }) {
  return env.DB.prepare(
    `UPDATE hypotheses SET has_had_result = 1 WHERE id = ? AND project_id = ? AND has_had_result = 0
        AND EXISTS (SELECT 1 FROM hypothesis_experiments e
              WHERE e.hypothesis_id = hypotheses.id AND trim(COALESCE(e.result, '')) <> '')`,
  ).bind(input.hypothesisId, input.projectId);
}

export interface HypothesisVersion {
  version: number; claim: string; target_segment: { id: number | null; name: string } | null; success_bar: string | null;
  disproof: string | null; owner: { id: number; name: string | null } | null; window_start: string | null; deadline: string | null;
  saved_at: string | null; saved_by: { id: number; name: string | null } | null;
  /** Null when it is not recorded whether a result had arrived. */
  after_results: boolean | null;
}

/** Every version, newest first, and the last one known to be saved before any result. */
export async function hypothesisVersions(
  env: Env, input: { projectId: number; hypothesisId: number },
): Promise<{ versions: HypothesisVersion[]; before_results: number | null }> {
  const rows = (await env.DB.prepare(
    `SELECT v.*, o.name AS owner_name, s.name AS saver_name FROM hypothesis_versions v
       LEFT JOIN users o ON o.id = v.owner_user_id LEFT JOIN users s ON s.id = v.saved_by
      WHERE v.hypothesis_id = ? AND v.project_id = ? ORDER BY v.version DESC`,
  ).bind(input.hypothesisId, input.projectId).all<Record<string, any>>()).results || [];
  const versions = rows.map((r): HypothesisVersion => ({
    version: Number(r.version), claim: String(r.claim),
    target_segment: r.target_segment_name == null ? null : { id: r.target_segment_id ?? null, name: String(r.target_segment_name) },
    success_bar: r.success_bar ?? null, disproof: r.disproof ?? null,
    owner: r.owner_user_id == null ? null : { id: Number(r.owner_user_id), name: r.owner_name ?? null },
    window_start: r.window_start ?? null, deadline: r.deadline ?? null, saved_at: r.saved_at ?? null,
    saved_by: r.saved_by == null ? null : { id: Number(r.saved_by), name: r.saver_name ?? null },
    after_results: r.after_results == null ? null : Number(r.after_results) === 1,
  }));
  return { versions, before_results: versions.find((v) => v.after_results === false)?.version ?? null };
}
