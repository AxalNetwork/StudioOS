/** D7722: venture-scoped study references. The interview projection applies consent in SQL, even for the founder. */
import type { Env } from '../../types';
import { canReadBoard } from '../../routes/_founder_validate_helpers';
import { heldDate, isHeld } from '../cycleValidate';
import { experimentObserved } from '../validateEvidence';
import { safeParseStrings } from '../painGroups';
import type { StoredStudyRef, StudyRefKind, StudyRefResolution } from './types';

export type Venture = { id: number; founder_id: number | null; deleted_at: string | null };
export async function changeMarker(content: object) {
  const bytes = new TextEncoder().encode(JSON.stringify(content));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

/** Recheck the study link too: a stored reference must not follow a study to a different venture. */
export async function referenceVentures(env: Env, refs: readonly StoredStudyRef[]) {
  const result = await env.DB.prepare(
    `SELECT r.id AS ref_id, s.venture_project_id AS linked_id, p.id, p.founder_id, p.deleted_at
       FROM research_study_refs r JOIN research_studies s ON s.project_id = r.project_id
       LEFT JOIN projects p ON p.id = r.venture_project_id
      WHERE r.id IN (SELECT value FROM json_each(?))`,
  ).bind(JSON.stringify(refs.map(r => r.id))).all<Venture & { ref_id: number; linked_id: number | null }>();
  return new Map(result.results.map(row => [row.ref_id, row]));
}

type Data = Record<string, unknown>;
type EvidenceRow = {
  id: number; project_id: number; name: string; title: string; code: string; claim: string; retired_at: string | null;
  archived_at: string | null; stage: string | null; interview_date: string | null; created_at: string | null; done_at: string | null;
  icp_fit: string | null; segment_id: number | null; segment_name: string | null; phrases: string | null;
  result: string | null; status: string; stopped_at: string | null; method: string | null;
  kind: string; amount_cents: number | null; currency: string | null; period: string | null; date: string | null; verification: string; count: number;
};
type Link = { project_id: number; ref_id: string; direction: string; strength: string | null; hypothesis_id: number };
type Spec = {
  kind: string; label: string; topics: StudyRefKind['topics']; sql: string;
  describe: (row: EvidenceRow) => Data;
  link?: { kind: string; prefix: string };
};
const segment = (r: EvidenceRow) => ({ segment_id: r.segment_id, segment_name: r.segment_name });
const signalStages: Record<string, string> = { waitlist: 'waitlist', need_to_have: 'need', would_pay: 'stated_willingness', loi: 'letter_of_intent', pre_sale: 'pre_sale' };
// Every statement below has the same pair of bound lists: source ids and authorized venture ids.
const specs: Spec[] = [
  { kind: 'validate_segment', label: 'Validate segment', topics: ['customer_definition','demand'],
    sql: `SELECT id, project_id, name, archived_at FROM customer_segments WHERE id IN (SELECT value FROM json_each(?)) AND project_id IN (SELECT value FROM json_each(?))`,
    describe: r => ({ name: r.name, archived_at: r.archived_at }) },
  { kind: 'discovery_interview', label: 'Interview', topics: ['customer_definition','demand','risks'], link: { kind: 'interview', prefix: '' },
    sql: `SELECT i.id, i.project_id, i.stage, i.done_at, i.interview_date, i.created_at, i.icp_fit, s.id AS segment_id, s.name AS segment_name,
                 CASE WHEN i.quote_consent = 1 THEN i.pains_json END AS phrases
            FROM discovery_interviews i LEFT JOIN customer_segments s ON s.id = i.segment_id AND s.project_id = i.project_id
           WHERE i.kind = 'interview' AND i.id IN (SELECT value FROM json_each(?)) AND i.project_id IN (SELECT value FROM json_each(?))`,
    describe: r => ({ status: r.stage ?? 'done', counted: isHeld(r), date: isHeld(r) ? heldDate(r) : r.interview_date,
      fit: r.icp_fit, ...segment(r), phrases: safeParseStrings(r.phrases), method: 'Qualitative interview' }) },
  { kind: 'validate_pain_group', label: 'Pain theme', topics: ['customer_definition','demand'],
    sql: `SELECT id, project_id, title FROM pain_groups WHERE id IN (SELECT value FROM json_each(?)) AND project_id IN (SELECT value FROM json_each(?))`, describe: r => ({ title: r.title }) },
  { kind: 'validate_hypothesis', label: 'Hypothesis', topics: ['customer_definition','demand','risks'],
    sql: `SELECT id, project_id, code, claim, retired_at FROM hypotheses WHERE id IN (SELECT value FROM json_each(?)) AND project_id IN (SELECT value FROM json_each(?))`,
    describe: r => ({ code: r.code, claim: r.claim, retired_at: r.retired_at }) },
  { kind: 'validate_experiment', label: 'Experiment', topics: ['demand','risks'], link: { kind: 'experiment', prefix: '' },
    sql: `SELECT id, project_id, title, method, result, status, stopped_at FROM hypothesis_experiments WHERE id IN (SELECT value FROM json_each(?)) AND project_id IN (SELECT value FROM json_each(?))`,
    describe: r => ({ title: r.title, method: r.method ?? 'Experiment', result: r.result, status: r.stopped_at ? 'stopped' : r.status,
      counted: !r.stopped_at && r.status === 'done' && experimentObserved(r.result) }) },
  { kind: 'validate_demand_signal', label: 'Demand signal', topics: ['demand','pricing'], link: { kind: 'signal', prefix: 'signal-' },
    sql: `SELECT d.id, d.project_id, d.kind, d.status, d.amount_cents, d.currency, d.period, d.signal_date AS date,
                 s.id AS segment_id, s.name AS segment_name FROM demand_signals d
            LEFT JOIN discovery_interviews i ON i.id = d.interview_id AND i.project_id = d.project_id AND i.kind = 'interview'
            LEFT JOIN customer_segments s ON s.id = i.segment_id AND s.project_id = d.project_id
           WHERE d.id IN (SELECT value FROM json_each(?)) AND d.project_id IN (SELECT value FROM json_each(?))`,
    describe: r => ({ kind: r.kind, status: r.status, amount_cents: r.amount_cents, currency: r.currency, period: r.period, date: r.date,
      stage: signalStages[r.kind] ?? null, counted: ['confirmed','counted'].includes(r.status), ...segment(r), method: 'Recorded demand signal' }) },
  { kind: 'validate_payment', label: 'Deposit or pilot', topics: ['demand','pricing'], link: { kind: 'signal', prefix: 'revenue-' },
    sql: `SELECT id, project_id, revenue_type AS kind, amount_cents, currency, received_on AS date, verification
            FROM revenue_entries WHERE revenue_type IN ('deposit','pilot') AND id IN (SELECT value FROM json_each(?)) AND project_id IN (SELECT value FROM json_each(?))`,
    describe: r => ({ kind: r.kind, status: 'received', stage: 'pre_sale', counted: true, strength: 'measured', method: 'Ledger payment',
      amount_cents: r.amount_cents, currency: r.currency, period: null, date: r.date, proof_level: r.verification }) },
  { kind: 'validate_waitlist', label: 'Venture waitlist', topics: ['demand'],
    sql: `SELECT p.id, p.id AS project_id,
             (SELECT COUNT(*) FROM waitlist_signups w WHERE w.project_id = p.id AND (w.audience IS NULL OR w.audience = 'customer')) +
             (SELECT COUNT(*) FROM demand_signals d WHERE d.project_id = p.id AND d.kind = 'waitlist' AND d.status IN ('confirmed','counted')) AS count
            FROM projects p WHERE p.id IN (SELECT value FROM json_each(?)) AND p.id IN (SELECT value FROM json_each(?))`,
    describe: r => ({ count: r.count, stage: 'waitlist', counted: true, method: 'Venture waitlist aggregate' }) },
];

async function read(env: Env, spec: Spec, keys: string[], projects: number[]) {
  const allowed = JSON.stringify([...new Set(projects)]);
  const rows = (await env.DB.prepare(spec.sql).bind(JSON.stringify(keys.map(Number)), allowed).all<EvidenceRow>()).results;
  const links = new Map<string, Data[]>();
  if (spec.link && rows.length) {
    const { kind, prefix } = spec.link;
    const result = await env.DB.prepare(
      `SELECT e.project_id, e.ref_id, e.hypothesis_id, e.direction, e.strength FROM hypothesis_evidence_links e
         JOIN hypotheses h ON h.id = e.hypothesis_id AND h.project_id = e.project_id
        WHERE e.kind = ? AND e.ref_id IN (SELECT value FROM json_each(?)) AND e.project_id IN (SELECT value FROM json_each(?)) ORDER BY e.id`,
    ).bind(kind, JSON.stringify(keys.map(k => prefix + k)), allowed).all<Link>();
    for (const l of result.results) {
      const key = l.project_id + ':' + l.ref_id.slice(prefix.length);
      if (!links.has(key)) links.set(key, []);
      links.get(key)!.push({ hypothesis_id: l.hypothesis_id, direction: l.direction, strength: l.strength });
    }
  }
  return new Map(rows.map(r => {
    const key = r.project_id + ':' + r.id;
    const data = spec.describe(r);
    if (spec.link) {
      data.links = links.get(key) ?? [];
      data.direction = links.has(key) ? [...new Set(links.get(key)!.map(l => l.direction))] : 'direction not recorded';
    }
    return [key, data];
  }));
}

// The first component is a venture id, the second a source id. Both must match a source row.
export function splitKey(key: string) {
  const match = /^([1-9]\d{0,14}):([A-Za-z0-9_-]{1,80})$/.exec(key);
  return match ? { project: Number(match[1]), record: match[2] } : null;
}
export function ventureById(env: Env, id: number) {
  return env.DB.prepare('SELECT id, founder_id, deleted_at FROM projects WHERE id = ?').bind(id).first<Venture>();
}
function validateKind(spec: Spec): StudyRefKind & { requiresLinkedVenture: true } {
  return { kind: spec.kind, topics: spec.topics, available: true, requiresLinkedVenture: true, summary_fields: [],
    async locate(env, viewer, sourceKey) {
      const key = splitKey(sourceKey);
      if (!key || !/^[1-9]\d{0,14}$/.test(key.record)) return null;
      const venture = await ventureById(env, key.project);
      if (!venture || venture.deleted_at || !canReadBoard(venture, viewer)) return null;
      const data = (await read(env, spec, [key.record], [venture.id])).get(sourceKey);
      if (!data) return null;
      return { source_key: sourceKey, venture_project_id: venture.id, label: spec.label, pinned_version: await changeMarker(data) };
    },
    async resolve(env, viewer, refs) {
      const ventures = await referenceVentures(env, refs);
      const out = new Map<number, StudyRefResolution>();
      const allowed: StoredStudyRef[] = [];
      for (const r of refs) {
        const v = ventures.get(r.id);
        if (v && v.id == null) { out.set(r.id, { state: 'gone' }); continue; }
        if (!v || v.linked_id !== v.id || !canReadBoard(v, viewer) || splitKey(r.source_key)?.project !== v.id) { out.set(r.id, { state: 'refused' }); continue; }
        if (v.deleted_at) { out.set(r.id, { state: 'gone' }); continue; }
        allowed.push(r);
      }
      if (allowed.length) {
        const data = await read(env, spec, allowed.map(r => splitKey(r.source_key)!.record), allowed.map(r => ventures.get(r.id)!.id));
        for (const r of allowed) {
          const pinned = data.get(r.source_key);
          out.set(r.id, pinned ? { state: 'ok', label: spec.label, pinned, pinned_version: r.pinned_version,
            current_version: await changeMarker(pinned) } : { state: 'refused' });
        }
      }
      return out;
    } };
}
export const kinds = specs.map(validateKind);
