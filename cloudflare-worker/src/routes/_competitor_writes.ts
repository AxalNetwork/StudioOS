/**
 * The one write that adds a competitor by hand, extracted so a fill can call it.
 *
 * WHY THIS FILE EXISTS, and it is the same reason `_founder_validate_writes.ts`
 * exists one surface over: `services/fills/registry.ts` states that an entry's
 * `apply` must call the function the manual form already calls, so accepting a
 * proposal and typing the same thing produce the same row. `POST
 * /competitors/:id/candidates` had its insert INLINE in the route body — four
 * statements, a `position` allocation and an `edited` stamp — so there was no
 * function for a fill to call, and the only alternatives were reimplementing it
 * or leaving the surface unfillable.
 *
 * WHAT WOULD HAVE GONE WRONG WITH A SECOND COPY. `position` is allocated from
 * `MAX(position) + 1` over the analysis, and the canvas orders the board by it;
 * a second writer defaulting to 0 or 999 would put every accepted competitor
 * either on top of the founder's first one or all in a heap at the end. And
 * `competitor_analyses.edited = 1` is what stops a re-run wiping manual rows —
 * a writer that forgot it would let the next discovery run delete a competitor
 * the founder accepted, which is the quietest possible data loss.
 *
 * The route below is unchanged in behaviour: it now calls this instead of
 * carrying the statements itself.
 *
 * D7836 (#7836): the row stores the directory record its name (or the site the member typed) settles on, a name alone
 * stores no site, and every statement goes in one batch, so a competitor is stored whole or not at all. A lead becomes
 * a competitor here too: same id, and the batch that writes the candidate deletes the lead.
 */
import type { Env } from '../types';
import { getSQL } from '../db';
import type { RailContext } from '../services/aiRouter';
import {
  COMPANIES_OPTIONS,
  COMPANIES_PAGE,
  analysisRecord,
  buildManualCandidate,
  type AnalysisInputs,
  type Candidate,
} from '../services/competitorAnalysis';
import { resolveNames, type DirectoryRecord } from '../services/competitorDirectoryLink';

export interface ManualCandidateInput {
  name: string;
  url?: string;
  category?: string;
  summary?: string;
  crawl?: boolean;
  /** D5352: internal fill-accept retry key; the manual route never sets it. */
  sourceProposalId?: number | null;
  /** D7836: the lead this competitor was; it keeps that id. Only the hand-add route sets it, and `record`. */
  leadId?: string | null;
  /** D7836: the directory record the member picked for the lead. */
  record?: DirectoryRecord;
  /** D7836: refuse a name that settles on the subject's own record. Only the hand-add route sets it. */
  refuseSubject?: boolean;
}

/** D7836: the row could not be added, and nothing was stored: it is the subject, or its lead is gone. */
export class CandidateRefused extends Error {
  readonly code: 'subject_not_candidate' | 'lead_gone';
  constructor(code: 'subject_not_candidate' | 'lead_gone') { super(code); this.code = code; }
}

function storedCandidate(row: any): Candidate {
  let scores = {};
  let details = {};
  try { scores = JSON.parse(String(row.scores_json || '{}')); } catch { /* corrupt legacy JSON stays empty */ }
  try { details = JSON.parse(String(row.details_json || '{}')); } catch { /* corrupt legacy JSON stays empty */ }
  return {
    id: String(row.id),
    name: String(row.name),
    domain: row.domain == null ? null : String(row.domain),
    url: row.url == null ? null : String(row.url),
    category: row.category === 'adjacent' ? 'adjacent' : 'direct',
    relevance_score: Number(row.relevance_score) || 0,
    scores: scores as Candidate['scores'],
    summary: String(row.summary || ''),
    details: details as Candidate['details'],
    origin: row.origin === 'known' || row.origin === 'discovered' ? row.origin : 'manual',
    position: Number(row.position) || 0,
  };
}

/**
 * Add one competitor to an analysis the caller owns, and return the row written.
 *
 * The ownership check is the CALLER'S, deliberately: the route checks
 * `user_id = ?` before it gets here and a fill checks the project's own analysis,
 * and folding a third check in would make this function's contract depend on
 * which caller it was. What it does guarantee is that the row lands in the right
 * order and that the analysis is marked edited.
 */
export async function insertManualCandidate(
  env: Env,
  userId: number,
  analysisId: string,
  inputs: AnalysisInputs,
  data: ManualCandidateInput,
  /** D778 part 9: the press's rail context. Only a crawl runs a model. */
  rail: RailContext = { page: COMPANIES_PAGE, option: COMPANIES_OPTIONS.candidate, record: analysisRecord(analysisId) },
): Promise<Candidate> {
  const sql = getSQL(env);
  try {
    const sourceProposalId = Number.isSafeInteger(data.sourceProposalId) && Number(data.sourceProposalId) > 0
      ? Number(data.sourceProposalId) : null;
    const stableId = sourceProposalId == null ? null : `fill-proposal-${sourceProposalId}`;
    if (stableId) {
      const existing = await sql`SELECT id, name, domain, url, category, relevance_score, scores_json, summary,
        details_json, origin, position FROM competitor_candidates WHERE id = ${stableId} AND analysis_id = ${analysisId}`;
      if (existing[0]) return storedCandidate(existing[0]);
    }
    const posRows = await sql`SELECT COALESCE(MAX(position), -1) AS maxpos FROM competitor_candidates WHERE analysis_id = ${analysisId}`;
    const nextPos = Number(posRows[0]?.maxpos ?? -1) + 1;

    // D7836: settled before anything is fetched. A directory that could not be read leaves the row unchecked (null), so
    // it is matched on read as an older row is.
    const [identity] = data.record ? [] : await resolveNames(env.DB, [{ name: data.name, site: data.url }]);
    const resolvedUid = data.record?.uid ?? (identity?.state === 'resolved' ? identity.record.uid : null);
    if (data.refuseSubject && resolvedUid && resolvedUid === inputs.subject?.uid) throw new CandidateRefused('subject_not_candidate');

    const { candidate, sources, signals } = await buildManualCandidate(env, userId, inputs, data, rail);
    const leadId = data.leadId ?? null;
    const ownId = leadId ?? stableId;
    if (ownId) {
      candidate.id = ownId;
      for (const source of sources) source.candidate_id = ownId;
      for (const signal of signals) signal.candidate_id = ownId;
    }
    candidate.position = nextPos;

    if (identity) {
      candidate.directory_uid = resolvedUid;
      candidate.directory_resolution = identity.state === 'resolved' ? identity.how : identity.state === 'unreadable' ? null : 'unresolved';
    }

    // The candidate is written only while its lead (when it has one) is still a lead; the rest only once it is written.
    const db = env.DB;
    const written = await db.batch([
      db.prepare(`INSERT INTO competitor_candidates (id, analysis_id, name, domain, url, category, relevance_score, scores_json, summary, details_json, origin, position, directory_uid, directory_resolution, site_origin)
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ? IS NULL OR EXISTS (SELECT 1 FROM competitor_leads WHERE id = ? AND analysis_id = ?)`)
        .bind(candidate.id, analysisId, candidate.name, candidate.domain, candidate.url, candidate.category, candidate.relevance_score, JSON.stringify(candidate.scores), candidate.summary, JSON.stringify(candidate.details), candidate.origin, candidate.position,
          candidate.directory_uid ?? null, candidate.directory_resolution ?? null, candidate.site_origin ?? null, leadId, leadId, analysisId),
      ...sources.map((s) => db.prepare(`INSERT INTO competitor_sources (id, analysis_id, candidate_id, url, kind, title, status, fetched_at) SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM competitor_candidates WHERE id = ? AND analysis_id = ?)`)
        .bind(s.id, analysisId, s.candidate_id, s.url, s.kind, s.title, s.status, s.fetched_at, candidate.id, analysisId)),
      ...signals.map((g) => db.prepare(`INSERT INTO competitor_signals (id, analysis_id, candidate_id, signal_type, label, detail) SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM competitor_candidates WHERE id = ? AND analysis_id = ?)`)
        .bind(g.id, analysisId, g.candidate_id, g.signal_type, g.label, g.detail, candidate.id, analysisId)),
      db.prepare(`DELETE FROM competitor_leads WHERE id = ? AND analysis_id = ? AND EXISTS (SELECT 1 FROM competitor_candidates WHERE id = ? AND analysis_id = ?)`).bind(leadId, analysisId, candidate.id, analysisId),
      // `edited = 1` is what keeps a re-run from deleting this row. See the header.
      db.prepare(`UPDATE competitor_analyses SET edited = 1, updated_at = ? WHERE id = ? AND EXISTS (SELECT 1 FROM competitor_candidates WHERE id = ? AND analysis_id = ?)`).bind(new Date().toISOString(), analysisId, candidate.id, analysisId),
    ]);
    if (!Number(written[0]?.meta?.changes ?? 0)) throw new CandidateRefused('lead_gone');
    return candidate;
  } finally {
    await sql.end();
  }
}

/**
 * The analysis a project's competitors belong to, or null.
 *
 * NULL IS AN ANSWER AND NOT A FAILURE, and it is why the competitor fill refuses
 * rather than creating one. Starting an analysis runs discovery and a crawl —
 * the market page's own comment says it "may take a while" — so a fill that
 * bootstrapped one would spend a founder's budget on a job they did not ask for,
 * in a run they asked to be cheap. Eadwyn adds to a list; it does not start one.
 * That is the same shape as the pain tagger, which sorts into themes the founder
 * named and cannot name one.
 */
export async function analysisForProject(
  env: Env, userId: number, projectId: number,
): Promise<{ id: string; inputs: AnalysisInputs; names: string[] } | null> {
  const sql = getSQL(env);
  try {
    const rows = await sql`SELECT id, inputs_json FROM competitor_analyses
      WHERE project_id = ${projectId} AND user_id = ${userId}
      ORDER BY updated_at DESC LIMIT 1`;
    const row = rows[0];
    if (!row) return null;
    let inputs: AnalysisInputs;
    try { inputs = JSON.parse(String(row.inputs_json || '{}')) as AnalysisInputs; }
    catch { inputs = {} as AnalysisInputs; }
    const existing = await sql`SELECT name FROM competitor_candidates WHERE analysis_id = ${row.id}`;
    return {
      id: String(row.id),
      inputs,
      names: existing.map((r: any) => String(r.name || '')).filter(Boolean),
    };
  } finally {
    await sql.end();
  }
}
