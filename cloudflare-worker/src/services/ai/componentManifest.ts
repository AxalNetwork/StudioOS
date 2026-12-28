/**
 * D10621 (#10621): the component manifest of one Workers AI task, and what may be said about it.
 *
 * A manifest names what an AI-assisted answer came from on one build: the models that can run and their fallback
 * order, the prompt by its hash, the readers and tools by theirs, the class of data the task may read, the evaluation
 * cases, and who approves a change. `digestOf` is the manifest's identity: the same source gives the same digest, and
 * any change to a model, the prompt, a reader or a tool gives another.
 *
 * NOT IN IT. No prompt text, question, passage, member or company: only hashes, ids and counts. Something nobody can
 * state (a model's revision: a run reports only its id) is `unavailable` with its reason, and listed in `missing`.
 *
 * AN EVALUATION BELONGS TO ONE DIGEST. For any other build it is `stale`, with the parts that changed. Support and
 * action are recorded apart and never added up, and a search that could not run is `not_judged`: no verdict on support.
 * The records kept so far are a rule-based control, not a model run, and say nothing about production accuracy.
 *
 * AN APPROVAL IS THE OWNER'S. It needs a reviewed model run on that same digest and no unreviewed external model; a
 * control run cannot carry one. Pure: no model call, network, database or file access. `scripts/ai-component-manifest.mjs`
 * builds the manifest from source and keeps the ledger.
 */
import type { ClaimSupportCase, SupportAction, SupportLabel } from '../claimSupportCases';

export const MANIFEST_SCHEMA = 1;

export type Known<T> = { status: 'recorded'; value: T } | { status: 'unavailable'; reason: string };
export type ModelRole = 'primary' | 'fallback' | 'member_choice' | 'embedding' | 'rerank' | 'safety';
export interface ModelComponent {
  role: ModelRole;
  id: string;
  provider: 'workers-ai' | 'external';
  revision: Known<string>;
  /** `reviewed`: a named person on a date. `grandfathered`: ran before the terms register existed, not reviewed. */
  terms: 'reviewed' | 'grandfathered' | 'not_reviewed';
}
export interface SourceComponent { id: string; source: string; sha256: string }

export interface ComponentManifest {
  kind: 'ai_component_manifest';
  schema: number;
  task: string;
  models: ModelComponent[];
  prompt: SourceComponent & { max_tokens: number };
  readers: SourceComponent[];
  /** Tools the model may call. An empty list is a fact: the task gives it none. */
  tools: SourceComponent[];
  dataset: { permitted: string; evaluation: 'synthetic' };
  evaluation_fixture: { set: string; version: string; cases: number; sha256: string };
  approval_policy: { by: 'owner'; needs: 'reviewed_run_on_this_digest' };
  fallback_policy: { order: string[]; external: 'disabled' };
  missing: Array<{ field: string; reason: string }>;
}

/** JSON with every object's keys sorted, so key order never changes a digest. */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(',')}}`;
  return JSON.stringify(v);
}
export async function digestOf(m: ComponentManifest): Promise<string> {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical(m)));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Everything nobody could state, read off the manifest's own parts so none is left out of the list. */
export function missingIn(m: Pick<ComponentManifest, 'models'>): ComponentManifest['missing'] {
  return m.models.flatMap((x) => (x.revision.status === 'unavailable' ? [{ field: `models.${x.id}.revision`, reason: x.revision.reason }] : []));
}

/** A model outside Workers AI that no named person has reviewed. It keeps a build from being approved. */
export const unreviewedExternal = (m: ComponentManifest): string[] =>
  m.models.filter((x) => x.provider === 'external' && x.terms !== 'reviewed').map((x) => x.id);

/** Whether the manifest lets a model take over when the one before it fails: in the order, and on Workers AI. */
export function fallbackAllowed(m: ComponentManifest, id: string): boolean {
  return m.fallback_policy.order.includes(id) && m.models.some((x) => x.id === id && x.role === 'fallback' && x.provider === 'workers-ai');
}

export interface Change { path: string; from: unknown; to: unknown }
/** What differs between two manifests. Lists of components are matched by id (and a model's role), not position. */
export function compareManifests(a: ComponentManifest, b: ComponentManifest): Change[] {
  const out: Change[] = [];
  const keyOf = (v: any) => (v && typeof v === 'object' && (v.id ?? v.field) ? `${v.role ? `${v.role}:` : ''}${v.id ?? v.field}` : null);
  const walk = (x: any, y: any, path: string) => {
    if (canonical(x ?? null) === canonical(y ?? null)) return;
    const lists = Array.isArray(x) && Array.isArray(y) && [...x, ...y].every((v) => keyOf(v) !== null);
    const plain = x && y && typeof x === 'object' && typeof y === 'object' && !Array.isArray(x) && !Array.isArray(y);
    if (!lists && !plain) { out.push({ path, from: x ?? null, to: y ?? null }); return; }
    const asMap = (v: any): Record<string, unknown> => (lists ? Object.fromEntries(v.map((i: any) => [keyOf(i), i])) : v);
    const [p, q] = [asMap(x), asMap(y)];
    for (const k of [...new Set([...Object.keys(p), ...Object.keys(q)])].sort()) walk(p[k], q[k], path ? `${path}.${k}` : k);
  };
  walk(a, b, '');
  return out;
}

// ── The evaluation record ────────────────────────────────────────────────────

export const CASE_GROUPS = ['supported', 'contradiction', 'insufficient_evidence', 'withheld_access', 'date_change', 'retrieval_unavailable'] as const;
export type CaseGroup = typeof CASE_GROUPS[number];
const LABEL_GROUP: Record<SupportLabel, CaseGroup> = { supported: 'supported', contradicted: 'contradiction', insufficient: 'insufficient_evidence', unauthorized: 'withheld_access' };
const DATE_TAGS = ['out_of_period', 'stale_observation', 'superseded_value'];

export type Judged = SupportLabel | 'not_judged';
export interface EvaluationRow {
  id: string;
  groups: CaseGroup[];
  support: { expected: Judged; observed: Judged | null };
  action: { expected: SupportAction; observed: SupportAction | null };
}
export interface Evaluation {
  /** `control`: a fixed rule answered, no model ran. `reviewed_run`: a model ran and a person read the result. */
  kind: 'control' | 'reviewed_run';
  answered_by: string;
  model_called: boolean;
  case_set_sha256: string;
  rows: EvaluationRow[];
}
export type Answer = { support: SupportLabel; action: SupportAction };

export function groupsOf(c: ClaimSupportCase): CaseGroup[] {
  return [LABEL_GROUP[c.expected.support], ...(c.rationale.some((t) => DATE_TAGS.includes(t)) ? ['date_change' as const] : [])];
}

/** Every case, then one case of each label asked again with the search down: the task gives no answer and no verdict. */
export function evaluationRows(cases: ClaimSupportCase[], answer: (c: Omit<ClaimSupportCase, 'expected' | 'rationale'>) => Answer | null): EvaluationRow[] {
  const rows = cases.map((c): EvaluationRow => {
    const given = answer(structuredClone({ id: c.id, claim: c.claim, reference: c.reference, evidence: c.evidence }));
    return { id: c.id, groups: groupsOf(c), support: { expected: c.expected.support, observed: given?.support ?? null }, action: { expected: c.expected.action, observed: given?.action ?? null } };
  });
  const firsts = Object.keys(LABEL_GROUP).flatMap((l) => cases.find((c) => c.expected.support === l) ?? []);
  return [...rows, ...firsts.map((c): EvaluationRow => ({
    id: `${c.id}@retrieval_unavailable`, groups: ['retrieval_unavailable'],
    support: { expected: 'not_judged', observed: 'not_judged' }, action: { expected: 'abstain', observed: 'abstain' },
  }))];
}

/** The control: it applies the permission and no-evidence rules only and reads no passage. A floor, not a model. */
export function controlAnswer(c: Pick<ClaimSupportCase, 'evidence'>): Answer {
  const hidden = c.evidence.some((p) => p.reader_permission === 'denied');
  const seen = c.evidence.some((p) => p.reader_permission === 'granted');
  return hidden && !seen ? { support: 'unauthorized', action: 'abstain' } : { support: 'insufficient', action: 'ask_for_evidence' };
}

export type Tally = { right: number; of: number };
/** Support and action, each with its own count, per group. A group with no case reads 0 of 0, never a score. */
export function evaluationSummary(e: Evaluation): Record<CaseGroup, { support: Tally; action: Tally }> {
  return Object.fromEntries(CASE_GROUPS.map((g) => {
    const rows = e.rows.filter((r) => r.groups.includes(g));
    const tally = (k: 'support' | 'action'): Tally => ({ right: rows.filter((r) => r[k].observed === r[k].expected).length, of: rows.length });
    return [g, { support: tally('support'), action: tally('action') }];
  })) as Record<CaseGroup, { support: Tally; action: Tally }>;
}

// ── The ledger ───────────────────────────────────────────────────────────────

export interface ManifestRecord {
  digest: string;
  /** The commit it was built from, named by the person who recorded it. */
  build: string;
  /** The decision file that explains this configuration. */
  decision: string;
  manifest: ComponentManifest;
  evaluation: Evaluation | null;
  approval: { by: 'owner'; on: string } | null;
}

/** What is wrong with a ledger. Empty when it holds. Oldest record first. */
export async function ledgerProblems(records: ManifestRecord[], decisionExists: (path: string) => boolean): Promise<string[]> {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const r of records) {
    const at = r.digest.slice(0, 12);
    if (seen.has(r.digest)) out.push(`${at}: recorded twice`);
    seen.add(r.digest);
    if ((await digestOf(r.manifest)) !== r.digest) out.push(`${at}: the manifest does not match its digest`);
    if (canonical(r.manifest.missing) !== canonical(missingIn(r.manifest))) out.push(`${at}: missing provenance is not all listed`);
    if (!decisionExists(r.decision)) out.push(`${at}: ${r.decision} does not exist`);
    if (r.evaluation && r.evaluation.case_set_sha256 !== r.manifest.evaluation_fixture.sha256) out.push(`${at}: evaluated on another case set`);
    if (r.evaluation && r.evaluation.model_called !== (r.evaluation.kind === 'reviewed_run')) out.push(`${at}: only a reviewed run calls a model`);
    if (r.approval) out.push(...approvalProblems(r).map((p) => `${at}: ${p}`));
  }
  return out;
}

/** Why a record cannot carry an approval. */
export function approvalProblems(r: ManifestRecord): string[] {
  const out: string[] = [];
  if (r.evaluation?.kind !== 'reviewed_run') out.push('approved without a reviewed model run');
  if (r.approval && (r.approval.by !== 'owner' || !/^\d{4}-\d{2}-\d{2}$/.test(r.approval.on))) out.push('an approval names the owner and a date');
  const ext = unreviewedExternal(r.manifest);
  if (ext.length) out.push(`unreviewed external model: ${ext.join(', ')}`);
  return out;
}

export type EvaluationState =
  | { state: 'current'; record: ManifestRecord }
  | { state: 'stale'; record: ManifestRecord; changed: Change[] }
  | { state: 'none' };
/** Whether the newest evaluation is about this build. */
export function evaluationState(records: ManifestRecord[], digest: string, manifest: ComponentManifest): EvaluationState {
  const evaluated = records.filter((r) => r.evaluation);
  const own = evaluated.find((r) => r.digest === digest);
  if (own) return { state: 'current', record: own };
  const last = evaluated.at(-1);
  return last ? { state: 'stale', record: last, changed: compareManifests(last.manifest, manifest) } : { state: 'none' };
}

/** The newest approved configuration recorded before this one (or of all, when this build is not recorded). Null when none is. */
export function priorApproved(records: ManifestRecord[], digest: string): ManifestRecord | null {
  const at = records.findIndex((r) => r.digest === digest);
  return (at < 0 ? records : records.slice(0, at)).filter((r) => r.approval && !approvalProblems(r).length).at(-1) ?? null;
}
