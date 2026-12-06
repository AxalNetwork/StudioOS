/**
 * D5461 (#5461, ADP-06 of #5453) — Eadwyn's evidence-scoped proposals for a private deal preparation: an explicit
 * admin request, authorised before any source is read, run on a stubbed provider under the existing hold, checked
 * against an allowlist, stored as a rail proposal (D780) bound to the exact revision and source versions, and kept
 * only through D5456's revision-checked save. The contract is `documentation/architecture/decisions/D5461.md`.
 *
 * EXPLICIT ONLY. Nothing here runs on a queue load, an autosave, a poll, a publication or a schedule: the one entry is
 * `requestAssistProposal`, called by the admin's press (`routes/admin_deal_preparation_assist.ts`). Manual drafting
 * never waits for it; when the provider is off, refused or failing, the draft and its save are untouched.
 *
 * AUTHORISED TWICE. Before retrieval: the D5454 `edit` capability on this deployment, an editable state, the exact
 * revision the admin started from, a live issuer pair, and the model-use check (a provider exists and is approved for
 * `deal_preparation_private`, the admin's AI switch for the page is on, HQ's model policy keeps the model). Then the
 * sources: only kinds D5457 resolves on main (data-room files, Raise evidence, pitch-deck versions), only inside the
 * issuer's project, only `available` at the pinned version. Forbidden kinds (bank figures, investor-private notes,
 * another firm's records) fail the manifest parser. Before acceptance every one of these is read again.
 *
 * UNTRUSTED CONTEXT. Source labels and the draft's narrative reach the provider only inside `untrustedBlock`s. The
 * context never carries `internal_notes`, evidence URLs, the audience or a figure's value: figures are named as
 * placeholders (`{{term:target_raise}}`) that the server fills from the recorded value. Instructions inside a source
 * cannot widen anything: the provider has no tools, and its output is read through `checkProposalOutput`.
 *
 * ALLOWLISTED OUTPUT. A proposal may only carry narrative brief sections and suggested questions (`TASK_FIELDS`):
 * never terms, scores, legal clearance, eligibility, signatures, audiences, review decisions or a publish action.
 * `brief_use_of_funds` is excluded because the never-fill registry (D777) lists it as a money term. A section with a
 * bare number, a money word, a link, an unknown source or figure, or no citation and no "support missing" flag is
 * rejected and named in `flags`; an output asking for any other key is refused whole.
 *
 * MONEY. One hold per request through `meteredCall` (D844): a refused hold calls nothing; a timeout or cancellation
 * releases the hold and marks the request for reconciliation; a provider that reports no usage settles at the quote
 * with `usage_reported = 0` and `reconcile = 1`, never at zero. The request ledger
 * (`deal_preparation_assist_requests`) makes a retry under one operation key replay its outcome, so no request is
 * run or charged twice, and acceptance reuses one save operation key per proposal, so no edit is written twice.
 *
 * COMPARE REVISIONS (D5461 part 2). `compare_revisions` reads two revisions of the same preparation: the working one the
 * admin started from (R2) and an earlier one they name (R1). The server lists what changed, key by key; the provider
 * sees the changed narrative inside `untrustedBlock`s and the changed figures as placeholders only (`{{prev:k}}` for
 * R1's value, `{{term:k}}` for R2's), and other changed keys by name, never their values. The comparison is stored as
 * a `note` proposal (D780's kind for text kept beside a record, not in it): keeping it writes nothing to the draft.
 *
 * NO REAL INFERENCE. `assistProviderFor` answers the deterministic stub only where D4594's switch is on (a preview
 * Worker with `AGENT_INFERENCE_STUB = deterministic`), and nothing anywhere else: no provider is activated here.
 */
import type { Env, User } from '../types';
import { assistOff } from './aiRouter';
import { policyOffFor } from './ai/modelPolicy';
import { inferenceStubOn } from './ai/inferenceStub';
import { untrustedBlock, withUntrustedRule } from './ai/untrusted';
import { neverFillReason } from './fills/neverFill';
import { MeteredRunStopped, MeteringRefused, meteredCall, type MeteredUsage } from './metering';
import { getRail, listRail, proposeRail, type RailProposal } from './railProposals';
import { REVISION_CONTENT_KEYS, deploymentScope, resolveIssuerPair, type PreparationCapability } from './dealPreparation';
import { BRIEF_KEYS, canonicalJson, sha256Hex, validateChanges } from './dealDraftValidation';
import { EDITABLE_STATES, OPERATION_KEY, savePreparationDraft, type Refusal } from './dealDraftStore';
import { SOURCE_KINDS, parseManifest, type ManifestItem, type SourceKind } from './dealPackageManifest';
import { resolveManifestSources, sourcesDigest, type ResolvedItem } from './dealPackageSources';

export const D5461_POLICY_VERSION = 'd5461.1' as const;
/** The data class a provider must be approved for before a private draft's context may reach it. */
export const ASSIST_DATA_CLASS = 'deal_preparation_private' as const;
/** The rail page the proposals live on, and whose AI switch (D765) the admin's own setting controls. */
export const ASSIST_PAGE = 'Deals · Preparation' as const;
export const ASSIST_OPERATION = 'ai.deal_preparation_assist' as const;
export const ASSIST_COMPONENT = 'model.deal_preparation_assist' as const;

export const ASSIST_TASKS = ['draft_sections', 'missing_evidence', 'risk_summary', 'compare_revisions'] as const;
export type AssistTask = typeof ASSIST_TASKS[number];
/**
 * The private-draft fields each task may propose. Narrative brief sections and the suggested questions only;
 * `brief_use_of_funds` is a money term in the never-fill registry, so it is not proposed.
 */
export const TASK_FIELDS: Readonly<Record<AssistTask, readonly string[]>> = Object.freeze({
  draft_sections: ['brief_executive_summary', 'brief_investment_thesis', 'brief_problem_product', 'brief_market', 'brief_team', 'brief_traction'],
  missing_evidence: ['brief_open_questions'],
  risk_summary: ['brief_risks_mitigations'],
  // Not a draft field: a comparison is a note beside the draft, and keeping it writes nothing (part 2).
  compare_revisions: ['revision_comparison'],
});
export const COMPARE_TASK = 'compare_revisions' as const;
export const COMPARISON_FIELD = 'revision_comparison' as const;
export const ASSIST_FIELDS_MAX = 3;
/** A proposed section's length. Shorter than a brief section (5000), so a proposal stays inside the rail's 16,000. */
export const ASSIST_SECTION_MAX = 2000;
export const ASSIST_SOURCES_MAX = 20;
export const ASSIST_TIMEOUT_MS = 30_000;
export const ASSIST_MAX_TOKENS = 1200;
/** The source kinds a request may select: the ones D5457 resolves against a store on main. */
export const SUPPORTED_SOURCE_KINDS = (Object.keys(SOURCE_KINDS) as SourceKind[]).filter((k) => SOURCE_KINDS[k].integrated);
/** What of the saved draft reaches the provider: its narrative, never notes, evidence URLs, the audience or a figure. */
export const CONTEXT_KEYS = ['title', 'summary', 'description', 'sector', 'instrument', 'currency', ...BRIEF_KEYS] as const;
/** Recorded figures a section may cite by placeholder only. The value is the server's, never the model's. */
export const FIGURE_KEYS = [
  'target_raise', 'minimum_check', 'valuation_cap', 'carry_pct', 'management_fee_pct', 'discount_pct', 'closing_deadline', 'board_seat_count',
] as const;
const AMOUNT_FIGURES = new Set(['target_raise', 'minimum_check', 'valuation_cap']);
const PERCENT_FIGURES = new Set(['carry_pct', 'management_fee_pct', 'discount_pct']);
const NARRATIVE_KEYS: ReadonlySet<string> = new Set(CONTEXT_KEYS);
const FIGURE_SET: ReadonlySet<string> = new Set(FIGURE_KEYS);

export type RevisionChange = { key: string; kind: 'narrative' | 'figure' | 'other' };
/**
 * What changed between two revisions' content, key by key, in `REVISION_CONTENT_KEYS` order. Deterministic: the
 * server's comparison, not the model's. A key absent from one side and null on the other has not changed.
 */
export function revisionChanges(from: Record<string, unknown>, to: Record<string, unknown>): RevisionChange[] {
  const out: RevisionChange[] = [];
  for (const k of REVISION_CONTENT_KEYS) {
    if (canonicalJson(from[k] ?? null) === canonicalJson(to[k] ?? null)) continue;
    out.push({ key: k, kind: NARRATIVE_KEYS.has(k) ? 'narrative' : FIGURE_SET.has(k) ? 'figure' : 'other' });
  }
  return out;
}

export const optionOf = (task: AssistTask) => `dealprep:${task}`;
export const recordOf = (preparationUid: string) => `deal-preparation:${preparationUid}`;
const taskOfOption = (o: string): AssistTask | null => ASSIST_TASKS.find((t) => optionOf(t) === o) ?? null;

// ---------------------------------------------------------------------------------------------------------------
// The provider seam
// ---------------------------------------------------------------------------------------------------------------

export type AssistRequest = {
  task: AssistTask; fields: string[]; system: string; prompt: string; maxTokens: number;
  /** The source handles the context names (`S1`…), in manifest order. */
  handles: string[];
  /** The recorded figures a section may cite by placeholder. */
  figures: string[];
  /** compare_revisions only: the earlier revision's recorded figures (`{{prev:k}}`) and the changed keys. */
  previousFigures?: string[];
  changes?: RevisionChange[];
};
export type AssistAnswer = { output: unknown; usage: { cost_microusd: number } | null };
export type AssistProvider = {
  provider: string;
  model: string;
  /** The data classes this provider is approved for. A private draft needs `ASSIST_DATA_CLASS`. */
  dataClasses: readonly string[];
  quoteMicrousd: (req: AssistRequest) => number;
  run: (req: AssistRequest, signal?: AbortSignal) => Promise<AssistAnswer>;
};

/** D4594's deterministic stub, answering for this task. It says it is synthetic and cites what it was given. */
export const STUB_ASSIST_PROVIDER: AssistProvider = Object.freeze({
  provider: 'inference_stub',
  model: 'stub/deal-preparation-deterministic',
  dataClasses: Object.freeze([ASSIST_DATA_CLASS]),
  quoteMicrousd: () => 1000,
  async run(req: AssistRequest): Promise<AssistAnswer> {
    const cite = req.handles.slice(0, 3);
    return {
      output: {
        sections: req.fields.map((field) => (cite.length
          ? { field, text: 'Synthetic proposal from the inference stub; no model ran. It restates the selected sources only.', sources: cite }
          : { field, text: 'Synthetic proposal from the inference stub; no model ran. No selected source supports this section.', missing_support: true })),
      },
      usage: { cost_microusd: 600 },
    };
  },
});

/** The provider this Worker may use: the stub where D4594's switch is on, and none anywhere else. */
export function assistProviderFor(env: Pick<Env, 'ENVIRONMENT' | 'STUDIOOS_ENV' | 'AGENT_INFERENCE_STUB'>): AssistProvider | null {
  return inferenceStubOn(env) ? STUB_ASSIST_PROVIDER : null;
}

// ---------------------------------------------------------------------------------------------------------------
// Shared reads and checks
// ---------------------------------------------------------------------------------------------------------------

const refuse = (status: number, code: string, extra?: Record<string, unknown>): Refusal => ({ ok: false, status, code, ...(extra ? { extra } : {}) });

export type AssistDeps = {
  capabilities: ReadonlySet<PreparationCapability>;
  provider: AssistProvider | null;
  now: () => Date;
  signal?: AbortSignal;
  timeoutMs?: number;
};

async function readPrep(env: Env, uid: string) {
  return env.DB.prepare(`SELECT id, uid, company_id, project_id, preparation_state, working_revision_id, lock_version
    FROM deal_preparations WHERE uid = ? AND scope_code = ?`).bind(uid, deploymentScope(env)).first<any>();
}

async function readWorkingRevision(env: Env, prep: any) {
  if (prep.working_revision_id == null) return null;
  return env.DB.prepare(`SELECT id, uid, revision_no, content_json, content_sha256 FROM deal_preparation_revisions
    WHERE id = ? AND preparation_id = ?`).bind(Number(prep.working_revision_id), Number(prep.id)).first<any>();
}

const parseObject = (json: unknown): Record<string, any> => {
  try { const v = JSON.parse(String(json ?? '{}')); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch { return {}; }
};

/**
 * The model-use check, run before retrieval and again before acceptance: a provider exists, it is approved for a
 * private draft's data class, the admin has not turned AI off on the page (D765), and HQ's policy keeps the model
 * (D4251). Any refusal means nothing is read, held or called.
 */
export async function modelUseRefusal(env: Env, userId: number, provider: AssistProvider | null): Promise<Refusal | null> {
  if (!provider) return refuse(503, 'assist_unavailable');
  if (!provider.dataClasses.includes(ASSIST_DATA_CLASS)) return refuse(403, 'data_class_not_approved');
  let off: boolean;
  try { off = await assistOff(env, userId, ASSIST_PAGE); } catch { return refuse(503, 'assist_unreadable'); }
  if (off) return refuse(403, 'assist_off');
  if ((await policyOffFor(env, userId)).has(provider.model)) return refuse(403, 'model_disabled');
  return null;
}

/** Source statuses as a refusal names them: another project's item reads as not found, and no label is ever sent. */
const statusList = (items: readonly ResolvedItem[]) => items.map((r) => ({
  kind: r.kind, ref: r.ref, version: r.version, status: r.status === 'out_of_scope' ? 'not_found' : r.status,
}));

// ---------------------------------------------------------------------------------------------------------------
// The output check
// ---------------------------------------------------------------------------------------------------------------

export type ProposedSection = { field: string; text: string; sources: string[]; missing_support: boolean; figures: string[] };
export type OutputFlag = { field: string | null; code: string };
export type OutputCheck = { fatal: string | null; sections: ProposedSection[]; flags: OutputFlag[] };

const HANDLE_RE = /\[([SR]\d{1,3})\]/g;
/** `{{term:k}}` is the base revision's recorded value; `{{prev:k}}` the compared revision's (compare_revisions only). */
const PLACEHOLDER_RE = /\{\{\s*(term|prev):([a-z_]{1,40})\s*\}\}/g;
const DIGIT_RE = /\d/;
const MONEY_RE = /[$€£¥%]|\b(?:usd|eur|gbp|chf|million|billion|thousand|bn|mm)\b/i;
const LINK_RE = /\bhttps?:\/\/|\bwww\.|[^\s@]+@[^\s@]+\.[^\s@]+/i;
/** An output key naming an action: refused whole, so a source's instruction cannot ask for one. */
const SIDE_EFFECT_RE = /publish|release|send|invite|grant|approve|submit|tool|action|call|connector|term|score|grade|status|audience|sign/i;
const SECTION_KEYS = new Set(['field', 'text', 'sources', 'missing_support']);

function jsonOf(output: unknown): any {
  if (output && typeof output === 'object') return output;
  if (typeof output !== 'string') return null;
  const at = output.indexOf('{');
  const end = output.lastIndexOf('}');
  if (at < 0 || end <= at) return null;
  try { return JSON.parse(output.slice(at, end + 1)); } catch { return null; }
}

/** A recorded value in words, from the server's record. */
export function formatFigure(key: string, value: unknown, currency: unknown): string {
  if (AMOUNT_FIGURES.has(key) && typeof value === 'number') return `${typeof currency === 'string' && currency ? currency : 'USD'} ${value.toLocaleString('en-US')}`;
  if (PERCENT_FIGURES.has(key) && typeof value === 'number') return `${value}%`;
  return String(value);
}

/**
 * Reads a provider's output against the allowlist. Returns the sections that pass, a flag for each that does not,
 * and `fatal` when the output as a whole is refused (unreadable, or asking for a key that is not `sections`).
 */
export function checkProposalOutput(
  output: unknown,
  ctx: { fields: readonly string[]; handles: readonly string[]; content: Record<string, unknown>; previous?: Record<string, unknown> | null },
): OutputCheck {
  const v = jsonOf(output);
  if (!v || typeof v !== 'object' || Array.isArray(v)) return { fatal: 'output_unreadable', sections: [], flags: [] };
  const extra = Object.keys(v).filter((k) => k !== 'sections');
  if (extra.length) {
    const code = extra.some((k) => SIDE_EFFECT_RE.test(k)) ? 'side_effect_refused' : 'output_key_not_allowed';
    return { fatal: code, sections: [], flags: extra.slice(0, 10).map(() => ({ field: null, code })) };
  }
  if (!Array.isArray(v.sections) || v.sections.length > 9) return { fatal: 'output_unreadable', sections: [], flags: [] };
  const sections: ProposedSection[] = [];
  const flags: OutputFlag[] = [];
  const seen = new Set<string>();
  for (const s of v.sections) {
    if (!s || typeof s !== 'object' || Array.isArray(s)) { flags.push({ field: null, code: 'section_unreadable' }); continue; }
    const field = typeof s.field === 'string' ? s.field : null;
    const flag = (code: string) => flags.push({ field: field && field.length <= 64 ? field : null, code });
    if (Object.keys(s).some((k) => !SECTION_KEYS.has(k))) { flag('section_key_not_allowed'); continue; }
    if (!field || !ctx.fields.includes(field) || neverFillReason(field)) { flag('field_not_allowed'); continue; }
    if (seen.has(field)) { flag('duplicate_field'); continue; }
    const text = typeof s.text === 'string' ? s.text.trim() : '';
    if (!text || text.length > ASSIST_SECTION_MAX) { flag('text_invalid'); continue; }
    const cites = new Set<string>();
    if (s.sources != null && !Array.isArray(s.sources)) { flag('unknown_source'); continue; }
    for (const h of s.sources ?? []) cites.add(String(h));
    for (const m of text.matchAll(HANDLE_RE)) cites.add(m[1]);
    if ([...cites].some((h) => !ctx.handles.includes(h))) { flag('unknown_source'); continue; }
    const placed = [...text.matchAll(PLACEHOLDER_RE)].map((m) => ({ side: m[1], key: m[2] }));
    const sideOf = (side: string) => (side === 'prev' ? ctx.previous : ctx.content);
    if (placed.some((f) => !FIGURE_SET.has(f.key) || sideOf(f.side)?.[f.key] == null)) { flag('unknown_figure'); continue; }
    const figures = [...new Set(placed.map((f) => (f.side === 'prev' ? `prev:${f.key}` : f.key)))];
    const bare = text.replace(PLACEHOLDER_RE, ' ').replace(HANDLE_RE, ' ');
    if (DIGIT_RE.test(bare) || MONEY_RE.test(bare)) { flag('invented_number'); continue; }
    if (LINK_RE.test(bare)) { flag('link_refused'); continue; }
    const missing = s.missing_support === true;
    if (!cites.size && !missing) { flag('unsupported_claim'); continue; }
    seen.add(field);
    sections.push({
      field, text: text.replace(PLACEHOLDER_RE, (_m: string, side: string, k: string) => {
        const from = sideOf(side)!;
        return formatFigure(k, from[k], from.currency);
      }),
      sources: [...cites].sort(), missing_support: missing, figures: figures.sort(),
    });
  }
  return { fatal: null, sections, flags };
}

// ---------------------------------------------------------------------------------------------------------------
// The request ledger
// ---------------------------------------------------------------------------------------------------------------

type LedgerRow = {
  request_sha256: string; state: string; outcome_code: string | null; proposal_uid: string | null; reservation_uid: string | null;
  charged_microusd: number | null; usage_reported: number | null; reconcile: number; base_revision: number;
};

async function readRequest(env: Env, actorId: number, uid: string, key: string): Promise<LedgerRow | null> {
  return env.DB.prepare(`SELECT request_sha256, state, outcome_code, proposal_uid, reservation_uid, charged_microusd, usage_reported,
      reconcile, base_revision
    FROM deal_preparation_assist_requests WHERE scope_code = ? AND actor_user_id = ? AND preparation_uid = ? AND op_key = ?`)
    .bind(deploymentScope(env), actorId, uid, key).first<LedgerRow>();
}

export const ledgerView = (r: LedgerRow) => ({
  state: r.state, outcome_code: r.outcome_code, reservation_uid: r.reservation_uid,
  charged_microusd: r.charged_microusd == null ? null : Number(r.charged_microusd),
  usage_reported: r.usage_reported == null ? null : Number(r.usage_reported) === 1,
  reconcile: Number(r.reconcile) === 1,
});

/** Each settled state's answer, so a replay says what the first request said. */
const STATE_REFUSAL: Readonly<Record<string, [number, string]>> = Object.freeze({
  running: [409, 'request_in_progress'], rejected: [422, 'proposal_failed_validation'], refused: [402, 'budget_refused'],
  failed: [503, 'assist_failed'], timed_out: [503, 'assist_timed_out'], cancelled: [409, 'assist_cancelled'],
});

async function settle(env: Env, actorId: number, uid: string, key: string, s: {
  state: string; code: string | null; proposalUid?: string | null; usage?: MeteredUsage | null; usageReported?: boolean | null; reconcile: boolean;
}) {
  await env.DB.prepare(`UPDATE deal_preparation_assist_requests
      SET state = ?, outcome_code = ?, proposal_uid = ?, reservation_uid = ?, charged_microusd = ?, usage_reported = ?, reconcile = ?,
          updated_at = datetime('now')
    WHERE scope_code = ? AND actor_user_id = ? AND preparation_uid = ? AND op_key = ? AND state = 'running'`)
    .bind(
      s.state, s.code, s.proposalUid ?? null, s.usage?.reservation_uid ?? null,
      // A refused hold charged nothing, a known zero; with no usage otherwise the charge is not known.
      s.usage ? s.usage.charged_microusd : s.state === 'refused' ? 0 : null, s.usageReported == null ? null : s.usageReported ? 1 : 0, s.reconcile ? 1 : 0,
      deploymentScope(env), actorId, uid, key,
    ).run();
}

// ---------------------------------------------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------------------------------------------

export function proposalView(r: RailProposal) {
  const p = r.payload as Record<string, any>;
  return {
    uid: r.uid, status: r.status, task: taskOfOption(r.rail_option), base: p.base ?? null, compare: p.compare ?? null, sources: p.sources ?? [],
    sources_digest: p.sources_digest ?? null, sections: p.sections ?? [], flags: p.flags ?? [], provider: p.provider ?? null,
    model: r.model, policy: p.policy ?? null, decided: r.decided_payload, decided_at: r.decided_at, created_at: r.created_at,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Request
// ---------------------------------------------------------------------------------------------------------------

export type AssistInput = {
  task: unknown; fields?: unknown; sources?: unknown; expected_revision: unknown; operation_key: unknown;
  /** compare_revisions only: the earlier revision's number (`revision_no`) on this preparation. */
  compare_revision?: unknown;
};
export type AssistOutcome = { ok: true; replayed: boolean; proposal: ReturnType<typeof proposalView>; request: ReturnType<typeof ledgerView> };

function readFields(task: AssistTask, raw: unknown): string[] | Refusal {
  const allowed = TASK_FIELDS[task];
  if (raw == null) return [allowed[0]];
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > ASSIST_FIELDS_MAX) return refuse(422, 'fields_invalid');
  const out: string[] = [];
  for (const f of raw) {
    if (typeof f !== 'string' || !allowed.includes(f) || neverFillReason(f)) return refuse(422, 'field_not_allowed', { field: typeof f === 'string' ? f.slice(0, 64) : null });
    if (!out.includes(f)) out.push(f);
  }
  return out;
}

type Comparison = { previous: Record<string, any>; fromNo: number; toNo: number; changes: RevisionChange[] };

function buildRequest(
  task: AssistTask, fields: string[], content: Record<string, any>, resolved: readonly ResolvedItem[], cmp: Comparison | null = null,
): AssistRequest {
  const narrative: Record<string, string> = {};
  for (const k of CONTEXT_KEYS) if (typeof content[k] === 'string' && content[k]) narrative[k] = content[k];
  const figures = FIGURE_KEYS.filter((k) => content[k] != null);
  const sHandles = resolved.map((_r, i) => `S${i + 1}`);
  if (cmp) return buildCompareRequest(task, fields, content, resolved, sHandles, cmp);
  const handles = sHandles;
  const sourceLines = resolved.map((r, i) => [
    `${handles[i]}: ${SOURCE_KINDS[r.kind].label}; purpose ${r.purpose}; source ${r.category ?? 'not recorded'}; as of ${r.as_of ?? 'not recorded'}.`,
    untrustedBlock(r.kind === 'data_room_file' ? 'data_room_document' : 'record_text', r.label ?? ''),
  ].join('\n'));
  const system = withUntrustedRule([
    'You help a platform administrator prepare a private deal draft. You propose text; a person decides whether to keep it.',
    `Return one JSON object only: {"sections":[{"field":"<one of ${fields.join(', ')}>","text":"…","sources":["S1"],"missing_support":false}]}.`,
    'Cite the handles of the sources that support each section. If no source supports it, say so in the text and set missing_support to true.',
    'Never write a number, an amount, a percentage, a date, a link or an email. To mention a recorded figure, write its placeholder exactly as listed.',
    'Never propose terms, scores, grades, legal clearance, investor eligibility, signatures, audiences, review decisions or publication.',
  ].join('\n'));
  const prompt = [
    `Task: ${task}. Fields: ${fields.join(', ')}.`,
    `Recorded figures, by placeholder only: ${figures.length ? figures.map((k) => `{{term:${k}}}`).join(', ') : 'none'}.`,
    'The draft as saved:',
    untrustedBlock('record_text', JSON.stringify(narrative)),
    resolved.length ? 'Selected sources:' : 'No source was selected.',
    ...sourceLines,
  ].join('\n');
  return { task, fields, system, prompt, maxTokens: ASSIST_MAX_TOKENS, handles, figures };
}

const sourceLinesOf = (resolved: readonly ResolvedItem[], handles: readonly string[]) => resolved.map((r, i) => [
  `${handles[i]}: ${SOURCE_KINDS[r.kind].label}; purpose ${r.purpose}; source ${r.category ?? 'not recorded'}; as of ${r.as_of ?? 'not recorded'}.`,
  untrustedBlock(r.kind === 'data_room_file' ? 'data_room_document' : 'record_text', r.label ?? ''),
].join('\n'));

/**
 * compare_revisions: only what changed. Changed narrative goes as before and after inside untrusted blocks; a changed
 * figure goes as its two placeholders, never a value; any other changed key goes by name only (its value may be a
 * note, a URL or an audience, none of which reaches the provider).
 */
function buildCompareRequest(
  task: AssistTask, fields: string[], content: Record<string, any>, resolved: readonly ResolvedItem[], sHandles: string[], cmp: Comparison,
): AssistRequest {
  const handles = ['R1', 'R2', ...sHandles];
  const textOf = (v: unknown) => (typeof v === 'string' ? v : '');
  const narrative = cmp.changes.filter((c) => c.kind === 'narrative')
    .map((c) => ({ field: c.key, before: textOf(cmp.previous[c.key]), after: textOf(content[c.key]) }));
  const figureLines = cmp.changes.filter((c) => c.kind === 'figure').map((c) =>
    `${c.key}: R1 ${cmp.previous[c.key] == null ? 'not recorded' : `{{prev:${c.key}}}`}; R2 ${content[c.key] == null ? 'not recorded' : `{{term:${c.key}}}`}`);
  const other = cmp.changes.filter((c) => c.kind === 'other').map((c) => c.key);
  const system = withUntrustedRule([
    'You help a platform administrator compare two revisions of a private deal draft. You describe what changed; a person reads it. It is never written into the draft.',
    `Return one JSON object only: {"sections":[{"field":"${COMPARISON_FIELD}","text":"…","sources":["R1","R2"],"missing_support":false}]}.`,
    'R1 is the earlier revision and R2 the later one. Cite the handles of the revisions (and any selected source) each statement rests on.',
    'Never write a number, an amount, a percentage, a date, a link or an email. To mention a recorded figure, write its placeholder exactly as listed.',
    'Never judge the deal, and never propose terms, scores, grades, legal clearance, investor eligibility, signatures, audiences, review decisions or publication.',
  ].join('\n'));
  const prompt = [
    `Task: ${task}. Fields: ${fields.join(', ')}. R1 is revision number ${cmp.fromNo}; R2 is revision number ${cmp.toNo}.`,
    narrative.length ? 'Changed narrative, before (R1) and after (R2):' : 'No narrative changed.',
    ...(narrative.length ? [untrustedBlock('record_text', JSON.stringify(narrative))] : []),
    `Changed figures, by placeholder only: ${figureLines.length ? figureLines.join('; ') : 'none'}.`,
    `Other changed fields, by name only: ${other.length ? other.join(', ') : 'none'}.`,
    resolved.length ? 'Selected sources:' : 'No source was selected.',
    ...sourceLinesOf(resolved, sHandles),
  ].join('\n');
  return {
    task, fields, system, prompt, maxTokens: ASSIST_MAX_TOKENS, handles,
    figures: FIGURE_KEYS.filter((k) => content[k] != null),
    previousFigures: FIGURE_KEYS.filter((k) => cmp.previous[k] != null),
    changes: cmp.changes,
  };
}

/**
 * One explicit request for a proposal. Every check that can refuse runs before a source is read or a hold is taken;
 * a replay under the same operation key returns the first outcome without reading, holding or calling anything.
 */
export async function requestAssistProposal(env: Env, actor: User, uid: string, input: AssistInput, deps: AssistDeps): Promise<AssistOutcome | Refusal> {
  if (!deps.capabilities.has('edit')) return refuse(403, 'assist_not_permitted');
  const key = typeof input.operation_key === 'string' ? input.operation_key : '';
  if (!OPERATION_KEY.test(key)) return refuse(400, 'invalid_operation_key');
  const expected = Number(input.expected_revision);
  if (input.expected_revision == null || !Number.isSafeInteger(expected) || expected < 1) return refuse(428, 'expected_revision_required');
  if (!(ASSIST_TASKS as readonly unknown[]).includes(input.task)) return refuse(400, 'invalid_task');
  const task = input.task as AssistTask;
  const fields = readFields(task, input.fields);
  if (!Array.isArray(fields)) return fields;
  const comparing = task === COMPARE_TASK;
  const compareNo = Number(input.compare_revision);
  if (!comparing && input.compare_revision != null) return refuse(422, 'compare_revision_not_used');
  if (comparing && (input.compare_revision == null || !Number.isSafeInteger(compareNo) || compareNo < 1)) return refuse(422, 'compare_revision_required');
  const rawSources = input.sources ?? [];
  if (!Array.isArray(rawSources)) return refuse(422, 'source_manifest_invalid', { reason: 'manifest_not_list' });
  if (rawSources.length > ASSIST_SOURCES_MAX) return refuse(422, 'too_many_sources');
  const manifest = parseManifest({ evidence_refs: rawSources });
  if (!manifest.ok) return refuse(422, 'source_manifest_invalid', { reason: manifest.code, index: manifest.index ?? null });
  const items: ManifestItem[] = manifest.manifest.items;
  const unsupported = items.findIndex((it) => !(SUPPORTED_SOURCE_KINDS as readonly string[]).includes(it.kind));
  if (unsupported >= 0) return refuse(422, 'source_kind_unsupported', { kind: items[unsupported].kind, index: unsupported });

  const actorId = Number(actor.id);
  const provider = deps.provider;
  const denied = await modelUseRefusal(env, actorId, provider);
  if (denied) return denied;

  const prep = await readPrep(env, uid);
  if (!prep) return refuse(404, 'preparation_not_found');
  const sortedItems = [...items].sort((a, b) => canonicalJson(a) < canonicalJson(b) ? -1 : 1);
  const digest = await sha256Hex(canonicalJson({
    preparation_uid: uid, expected_revision: expected, task, fields, sources: sortedItems, provider: provider!.provider, model: provider!.model,
    ...(comparing ? { compare_revision: compareNo } : {}),
  }));
  const prior = await readRequest(env, actorId, uid, key);
  if (prior) return replay(env, actorId, prior, digest);

  if (!(EDITABLE_STATES as readonly string[]).includes(String(prep.preparation_state))) return refuse(409, 'preparation_not_editable');
  if (Number(prep.lock_version) !== expected) return refuse(409, 'revision_conflict', { current: { revision: Number(prep.lock_version) } });
  const issuer = await resolveIssuerPair(env, { company_id: prep.company_id, project_id: prep.project_id });
  if (!issuer.ok) return refuse(409, 'issuer_reconciliation_required', { reason: issuer.code });
  const rev = await readWorkingRevision(env, prep);
  if (!rev) return refuse(503, 'preparation_unreadable');
  const content = parseObject(rev.content_json);

  // compare_revisions: the earlier revision is this preparation's own, older than the base. The server lists what
  // changed before anything is held, so two identical revisions cost nothing.
  let cmp: (Comparison & { uid: string; sha: string }) | null = null;
  if (comparing) {
    const earlier = compareNo < Number(rev.revision_no)
      ? await env.DB.prepare(`SELECT uid, revision_no, content_json, content_sha256 FROM deal_preparation_revisions
          WHERE preparation_id = ? AND revision_no = ?`).bind(Number(prep.id), compareNo).first<any>()
      : null;
    if (!earlier) return refuse(404, 'compare_revision_not_found');
    const previous = parseObject(earlier.content_json);
    const changes = revisionChanges(previous, content);
    if (!changes.length) return refuse(422, 'revisions_identical');
    cmp = { previous, fromNo: compareNo, toNo: Number(rev.revision_no), changes, uid: String(earlier.uid), sha: String(earlier.content_sha256) };
  }

  // Retrieval: only now, after every authorisation above.
  const now = deps.now();
  const resolved = items.length ? await resolveManifestSources(env, Number(prep.project_id), items, now.getTime()) : [];
  const blocked = resolved.filter((r) => r.status !== 'available');
  if (blocked.length) return refuse(409, 'source_not_available', { sources: statusList(blocked) });
  const sDigest = await sourcesDigest(resolved);
  const req = buildRequest(task, fields, content, resolved, cmp);

  const executionId = `dealprep.${(await sha256Hex(`${deploymentScope(env)}|${actorId}|${uid}|${key}`)).slice(0, 40)}`;
  const claim = await env.DB.prepare(`INSERT INTO deal_preparation_assist_requests
      (scope_code, actor_user_id, preparation_uid, op_key, request_sha256, execution_id, base_revision, task, provider, model)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (scope_code, actor_user_id, preparation_uid, op_key) DO NOTHING`)
    .bind(deploymentScope(env), actorId, uid, key, digest, executionId, expected, task, provider!.provider, provider!.model).run();
  if (!Number(claim.meta?.changes ?? 0)) {
    const raced = await readRequest(env, actorId, uid, key);
    return raced ? replay(env, actorId, raced, digest) : refuse(503, 'request_outcome_unknown');
  }

  let done: { value: AssistAnswer; usage: MeteredUsage };
  try {
    done = await meteredCall(env, {
      userId: actorId, executionId, operation: ASSIST_OPERATION, component: ASSIST_COMPONENT,
      quoteMicrousd: provider!.quoteMicrousd(req), pricingVersion: D5461_POLICY_VERSION,
      timeoutMs: deps.timeoutMs ?? ASSIST_TIMEOUT_MS, signal: deps.signal, now,
    }, async (meter) => {
      const answer = await provider!.run(req, deps.signal);
      const cost = answer?.usage?.cost_microusd;
      if (typeof cost === 'number' && Number.isSafeInteger(cost) && cost >= 0) meter.reportCost(cost);
      return answer;
    });
  } catch (e) {
    if (e instanceof MeteringRefused) {
      await settle(env, actorId, uid, key, { state: 'refused', code: e.code, reconcile: false });
      return refuse(e.code === 'execution_closed' ? 409 : 402, 'budget_refused', { reason: e.code });
    }
    const usage = (e as { meteringUsage?: MeteredUsage })?.meteringUsage ?? null;
    if (e instanceof MeteredRunStopped) {
      // The provider may still be working: released, never charged, and owed a reconciliation.
      const state = e.reason === 'timeout' ? 'timed_out' : 'cancelled';
      await settle(env, actorId, uid, key, { state, code: e.reason, usage, reconcile: true });
      return refuse(STATE_REFUSAL[state][0], STATE_REFUSAL[state][1]);
    }
    console.warn('[deal-prep-assist] provider failed', { code: 'provider_failed' });
    await settle(env, actorId, uid, key, { state: 'failed', code: 'provider_failed', usage, reconcile: true });
    return refuse(503, 'assist_failed');
  }

  const usageReported = typeof done.value?.usage?.cost_microusd === 'number';
  const check = checkProposalOutput(done.value?.output, { fields, handles: req.handles, content, previous: cmp?.previous ?? null });
  if (check.fatal || check.sections.length === 0) {
    const code = check.fatal ?? 'no_valid_section';
    await settle(env, actorId, uid, key, { state: 'rejected', code, usage: done.usage, usageReported, reconcile: !usageReported });
    return refuse(422, 'proposal_failed_validation', { reason: code, flags: check.flags });
  }

  const payload = {
    v: 1, policy: D5461_POLICY_VERSION, task, op_key: key,
    base: { revision: expected, revision_uid: String(rev.uid), revision_no: Number(rev.revision_no), content_sha256: String(rev.content_sha256) },
    ...(cmp ? { compare: { revision_no: cmp.fromNo, revision_uid: cmp.uid, content_sha256: cmp.sha, changes: cmp.changes } } : {}),
    issuer: { company_id: Number(prep.company_id), project_id: Number(prep.project_id) },
    sources: items.map((it, i) => ({ handle: `S${i + 1}`, kind: it.kind, ref: it.ref, version: it.version, purpose: it.purpose })),
    sources_digest: sDigest,
    sections: check.sections, flags: check.flags,
    provider: provider!.provider, data_class: ASSIST_DATA_CLASS,
    usage: {
      reservation_uid: done.usage.reservation_uid, reserved_microusd: done.usage.reserved_microusd,
      charged_microusd: done.usage.charged_microusd, usage_reported: usageReported, reconcile: !usageReported,
    },
  };
  const stored = await proposeRail(env, {
    userId: actorId, page: ASSIST_PAGE, option: optionOf(task), record: recordOf(uid), kind: comparing ? 'note' : 'draft', payload, model: provider!.model,
  });
  await settle(env, actorId, uid, key, { state: 'proposed', code: null, proposalUid: stored.uid, usage: done.usage, usageReported, reconcile: !usageReported });
  const ledger = await readRequest(env, actorId, uid, key);
  return { ok: true, replayed: false, proposal: proposalView(stored), request: ledgerView(ledger!) };
}

async function replay(env: Env, actorId: number, prior: LedgerRow, digest: string): Promise<AssistOutcome | Refusal> {
  if (prior.request_sha256 !== digest) return refuse(409, 'operation_key_reused');
  if (prior.state === 'proposed' && prior.proposal_uid) {
    const row = await getRail(env, actorId, prior.proposal_uid);
    if (row) return { ok: true, replayed: true, proposal: proposalView(row), request: ledgerView(prior) };
  }
  const [status, code] = STATE_REFUSAL[prior.state] ?? [503, 'request_outcome_unknown'];
  return refuse(status, code, { replayed: true, request: ledgerView(prior) });
}

// ---------------------------------------------------------------------------------------------------------------
// Accept, discard, list
// ---------------------------------------------------------------------------------------------------------------

async function readProposalRow(env: Env, actorId: number, uid: string, proposalUid: string) {
  return env.DB.prepare(`SELECT uid, rail_option, status, payload_json, decided_payload_json, model
    FROM ai_rail_proposals WHERE uid = ? AND user_id = ? AND rail_page = ? AND record_ref = ?`)
    .bind(proposalUid, actorId, ASSIST_PAGE, recordOf(uid))
    .first<{ uid: string; rail_option: string; status: string; payload_json: string; decided_payload_json: string | null; model: string | null }>();
}

export type AcceptInput = { fields?: unknown; edits?: unknown };
export type AcceptOutcome = {
  ok: true; replayed: boolean; proposal_uid: string; status: 'accepted' | 'edited';
  /** The revision the kept sections were saved as; null for a comparison, which is kept beside the draft, not in it. */
  saved: { revision: number; revision_no: number; revision_uid: string } | null;
};

/**
 * Keeps a proposal: rechecks the preparation, the model use and every source, then writes the chosen sections through
 * D5456's revision-checked save at the proposal's base revision. A newer revision, a source that moved, or a model
 * no longer permitted refuses, leaving the newer draft as it is. One save operation key per proposal, so a repeated
 * accept replays the first save and writes no second revision.
 */
export async function acceptAssistProposal(
  env: Env, actor: User, uid: string, proposalUid: string, input: AcceptInput, deps: AssistDeps,
): Promise<AcceptOutcome | Refusal> {
  if (!deps.capabilities.has('edit')) return refuse(403, 'assist_not_permitted');
  const actorId = Number(actor.id);
  const row = await readProposalRow(env, actorId, uid, proposalUid);
  if (!row || !taskOfOption(row.rail_option)) return refuse(404, 'proposal_not_found');
  if (row.status === 'accepted' || row.status === 'edited') {
    const decided = parseObject(row.decided_payload_json);
    return { ok: true, replayed: true, proposal_uid: proposalUid, status: row.status, saved: decided.saved ?? null };
  }
  if (row.status !== 'proposed') return refuse(409, 'proposal_not_open');
  if (taskOfOption(row.rail_option) === COMPARE_TASK) return keepComparison(env, actorId, proposalUid, input);
  const p = parseObject(row.payload_json);
  const saveKey = `assist.${proposalUid}`;

  // A save this accept already committed (its answer was lost before the proposal was marked) is replayed below
  // without the checks: they passed when it was written, and the revision has since moved because of it.
  const committed = await env.DB.prepare(`SELECT 1 AS done FROM deal_preparation_operations
    WHERE scope_code = ? AND actor_user_id = ? AND action = 'save' AND target_uid = ? AND op_key = ?`)
    .bind(deploymentScope(env), actorId, uid, saveKey).first();
  if (!committed) {
    const denied = await modelUseRefusal(env, actorId, deps.provider);
    if (denied) return denied;
    if (deps.provider!.model !== row.model || deps.provider!.provider !== p.provider) return refuse(409, 'model_use_changed');

    const prep = await readPrep(env, uid);
    if (!prep) return refuse(404, 'preparation_not_found');
    if (!(EDITABLE_STATES as readonly string[]).includes(String(prep.preparation_state))) return refuse(409, 'preparation_not_editable');
    const rev = await readWorkingRevision(env, prep);
    if (Number(prep.lock_version) !== Number(p.base?.revision) || !rev || String(rev.uid) !== String(p.base?.revision_uid)) {
      return refuse(409, 'revision_conflict', { current: { revision: Number(prep.lock_version) }, proposal_revision: Number(p.base?.revision) });
    }
    if (Number(prep.company_id) !== Number(p.issuer?.company_id) || Number(prep.project_id) !== Number(p.issuer?.project_id)) {
      return refuse(409, 'issuer_reconciliation_required');
    }

    const parsed = parseManifest({ evidence_refs: (p.sources ?? []).map((s: any) => ({ kind: s.kind, ref: s.ref, version: s.version, purpose: s.purpose })) });
    if (!parsed.ok) return refuse(409, 'source_changed');
    const resolved = parsed.manifest.items.length
      ? await resolveManifestSources(env, Number(prep.project_id), parsed.manifest.items, deps.now().getTime()) : [];
    const moved = resolved.filter((r) => r.status !== 'available');
    if (moved.length || (await sourcesDigest(resolved)) !== p.sources_digest) return refuse(409, 'source_changed', { sources: statusList(moved) });
  }

  const sections: ProposedSection[] = Array.isArray(p.sections) ? p.sections : [];
  let chosen = sections;
  if (input.fields != null) {
    if (!Array.isArray(input.fields) || !input.fields.length || input.fields.some((f) => !sections.some((s) => s.field === f))) return refuse(422, 'fields_invalid');
    chosen = sections.filter((s) => (input.fields as unknown[]).includes(s.field));
  }
  const edits = input.edits ?? {};
  if (typeof edits !== 'object' || Array.isArray(edits) || Object.keys(edits).some((f) => !chosen.some((s) => s.field === f))) return refuse(422, 'edits_invalid');
  const changes: Record<string, unknown> = {};
  for (const s of chosen) changes[s.field] = Object.hasOwn(edits, s.field) ? (edits as Record<string, unknown>)[s.field] : s.text;
  const { values, errors } = validateChanges(changes);
  if (Object.keys(errors).length || chosen.some((s) => typeof values[s.field as keyof typeof values] !== 'string')) {
    return refuse(422, 'invalid_fields', { fields: errors });
  }
  const status: 'accepted' | 'edited' = chosen.some((s) => values[s.field as keyof typeof values] !== s.text) ? 'edited' : 'accepted';

  const out = await savePreparationDraft(env, actor, uid, {
    expected_revision: Number(p.base.revision), operation_key: saveKey, changes: values,
  }, { capabilities: deps.capabilities, now: deps.now });
  if (!out.ok) return out;
  const saved = { revision: out.revision, revision_no: out.revision_no, revision_uid: out.revision_uid };
  await env.DB.prepare(`UPDATE ai_rail_proposals SET status = ?, decided_payload_json = ?, decided_at = CURRENT_TIMESTAMP,
      decided_by_user_id = ?, updated_at = CURRENT_TIMESTAMP
    WHERE uid = ? AND user_id = ? AND rail_page = ? AND status = 'proposed'`)
    .bind(status, JSON.stringify({ kept: values, saved }), actorId, proposalUid, actorId, ASSIST_PAGE).run();
  return { ok: true, replayed: out.replayed, proposal_uid: proposalUid, status, saved };
}

/**
 * Keeps a comparison note. It writes nothing to the draft, so there is no revision to check and nothing to edit: the
 * proposal is marked `accepted` once (`WHERE status = 'proposed'`), and a second press replays.
 */
async function keepComparison(env: Env, actorId: number, proposalUid: string, input: AcceptInput): Promise<AcceptOutcome | Refusal> {
  if (input.fields != null || input.edits != null) return refuse(422, 'comparison_not_editable');
  const res = await env.DB.prepare(`UPDATE ai_rail_proposals SET status = 'accepted', decided_payload_json = ?, decided_at = CURRENT_TIMESTAMP,
      decided_by_user_id = ?, updated_at = CURRENT_TIMESTAMP
    WHERE uid = ? AND user_id = ? AND rail_page = ? AND status = 'proposed'`)
    .bind(JSON.stringify({ kept: 'note', saved: null }), actorId, proposalUid, actorId, ASSIST_PAGE).run();
  return Number(res.meta?.changes ?? 0)
    ? { ok: true, replayed: false, proposal_uid: proposalUid, status: 'accepted', saved: null }
    : refuse(409, 'proposal_not_open');
}

/** Discards the admin's own open proposal. Nothing else changes. */
export async function discardAssistProposal(env: Env, actor: User, uid: string, proposalUid: string, deps: Pick<AssistDeps, 'capabilities'>): Promise<{ ok: true } | Refusal> {
  if (!deps.capabilities.has('read')) return refuse(403, 'assist_not_permitted');
  const actorId = Number(actor.id);
  const res = await env.DB.prepare(`UPDATE ai_rail_proposals SET status = 'discarded', decided_at = CURRENT_TIMESTAMP, decided_by_user_id = ?,
      updated_at = CURRENT_TIMESTAMP
    WHERE uid = ? AND user_id = ? AND rail_page = ? AND record_ref = ? AND status = 'proposed'`)
    .bind(actorId, proposalUid, actorId, ASSIST_PAGE, recordOf(uid)).run();
  return Number(res.meta?.changes ?? 0) ? { ok: true } : refuse(409, 'proposal_not_open');
}

/** The admin's own proposals on one preparation, newest first (at most 50). */
export async function listAssistProposals(env: Env, actor: User, uid: string, deps: Pick<AssistDeps, 'capabilities'>) {
  if (!deps.capabilities.has('read')) return null;
  if (!(await readPrep(env, uid))) return null;
  const rows = await listRail(env, Number(actor.id), { page: ASSIST_PAGE, record: recordOf(uid) });
  return rows.filter((r) => taskOfOption(r.rail_option)).map(proposalView);
}
