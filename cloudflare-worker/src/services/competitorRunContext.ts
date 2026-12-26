/**
 * D7837 part 1 (#7837): the saved competitive context (#7835) a competitor run uses, and the copy the analysis keeps.
 *
 * `POST /api/competitors/analyze` takes `context_id` and, optionally, the `context_version` the member read. The run
 * uses the context's fields where nothing was typed, and `competitor_analyses.context_json` keeps the id, the version
 * and a copy of the fields. A rerun, the read and the exports use that copy, so a later edit or delete of the context
 * changes nothing about what an analysis says it ran on.
 */
import type { Env } from '../types';
import type { AnalysisInputs } from './competitorAnalysis';
import { readOwnContext, rowFields, type ContextFields } from './competitiveContexts';
import { COMPANY_FACT_LABELS } from './researchCompanyFacts';

export type RunContext = { uid: string; version: number; market_name: string | null; fields: ContextFields };
type Refusal = { status: 400 | 404 | 409 | 503; code: string; message: string; extra?: Record<string, unknown>; raw?: unknown };

/** The context a run names, as the copy it will keep; null when it names none. Nothing is written here. */
export async function contextForRun(env: Env, userId: number, body: Record<string, unknown>): Promise<{ context: RunContext | null } | { refusal: Refusal }> {
  const id = body.context_id, version = body.context_version;
  const hasVersion = version !== undefined && version !== null;
  if (id === undefined || id === null || id === '') {
    if (hasVersion) return { refusal: { status: 400, code: 'context_id_required', message: 'A context version was sent without its context. Nothing was run.' } };
    return { context: null };
  }
  if (hasVersion && !(Number.isSafeInteger(version) && (version as number) >= 1)) {
    return { refusal: { status: 400, code: 'invalid_context_version', message: 'The context version is not a version number. Nothing was run.' } };
  }
  try {
    const row = typeof id === 'string' ? await readOwnContext(env, id, userId) : null;
    // Another member's context answers as one that does not exist.
    if (!row) return { refusal: { status: 404, code: 'context_not_found', message: 'No such competitive context. Nothing was run.' } };
    if (hasVersion && version !== row.version) {
      return { refusal: { status: 409, code: 'context_changed', message: 'This context changed since you read it. Read it again, then run. Nothing was run.', extra: { current_version: row.version } } };
    }
    const fields = rowFields(row);
    const market = fields.market_slug
      ? await env.DB.prepare('SELECT name FROM research_market_directory WHERE slug = ?').bind(fields.market_slug).first<{ name: string }>()
      : null;
    return { context: { uid: row.uid, version: row.version, market_name: market?.name ?? null, fields } };
  } catch (e) {
    return { refusal: { status: 503, code: 'context_unavailable', message: 'The competitive context could not be read. Nothing was run.', raw: e } };
  }
}

type Filled = Pick<AnalysisInputs, 'market' | 'target_customer' | 'geography' | 'problem'>;
/** What a context says for each input it can fill; '' where it says nothing. */
function fromContext(context: RunContext): Filled {
  const f = context.fields;
  const joined = (...parts: Array<string | null>) => parts.filter(Boolean).join('; ');
  return {
    market: context.market_name || f.product || '',
    target_customer: joined(f.buyer, f.customer_segment),
    geography: f.customer_countries.join(', '),
    problem: joined(f.customer_problem, f.use_case),
  };
}

/**
 * The run's inputs with each blank filled from the context. What the member typed always stands. With `sent`, a rerun's
 * own fields, one sent blank was cleared on purpose and stays blank; the market is filled, as no run goes without one.
 */
export function fillFromContext(inputs: AnalysisInputs, context: RunContext | null, sent: Record<string, unknown> = {}): AnalysisInputs {
  if (!context) return inputs;
  const from = fromContext(context), cleared = (k: keyof Filled) => typeof sent[k] === 'string';
  return {
    ...inputs,
    market: inputs.market || from.market,
    target_customer: inputs.target_customer || (cleared('target_customer') ? '' : from.target_customer),
    geography: inputs.geography || (cleared('geography') ? '' : from.geography),
    problem: inputs.problem || (cleared('problem') ? '' : from.problem),
  };
}

/** The stored copy. Null when the run had none, or the copy cannot be read back. */
export function storedContext(json: unknown): RunContext | null {
  if (typeof json !== 'string' || !json) return null;
  try {
    const v = JSON.parse(json) as RunContext | null;
    return v && typeof v === 'object' && v.fields ? v : null;
  } catch { return null; }
}

/** D7824: the copy for an account the Companies rule does not admit. The record it names is left out, and said so. */
export function contextWithoutRecord(context: RunContext): RunContext & { directory_record?: 'withheld' } {
  if (!context.fields.directory_record_uid) return context;
  return { ...context, fields: { ...context.fields, directory_record_uid: null }, directory_record: 'withheld' };
}

const LINES: ReadonlyArray<[string, (c: RunContext) => string | null]> = [
  ['Product', (c) => c.fields.product],
  ['Buyer', (c) => c.fields.buyer],
  ['Customer segment', (c) => c.fields.customer_segment],
  ['Customer problem', (c) => c.fields.customer_problem],
  ['Use case', (c) => c.fields.use_case],
  ['Customer countries', (c) => c.fields.customer_countries.join(', ')],
  ['Business model', (c) => c.fields.business_model],
  ['Delivery model', (c) => c.fields.delivery_model],
  ['Purpose', (c) => c.fields.purpose],
  ['Market', (c) => c.market_name ?? c.fields.market_slug],
  ['Criteria', (c) => c.fields.criteria.map((k) => COMPANY_FACT_LABELS[k] ?? k).join(', ')],
];

const RAN_ON: ReadonlyArray<[string, keyof Filled]> = [['Market', 'market'], ['Target customer', 'target_customer'], ['Geography', 'geography'], ['Problem', 'problem']];

/** The Markdown export's context lines, then each input the run used in place of the context's; `record` is the record it names, in the words of the export's subject line. None for a run without one. */
export function contextLines(context: RunContext | null, record: string | null, inputs: Partial<AnalysisInputs> = {}): string[] {
  if (!context) return [];
  const from = fromContext(context);
  const one = (v: string) => v.replace(/\s+/g, ' ').trim();
  return [
    `Context: ${one(context.fields.name)} (${context.uid}) · version ${context.version}`,
    ...(record ? [`- Company record: ${record}`] : []),
    ...LINES.flatMap(([label, read]) => { const v = read(context); return v ? [`- ${label}: ${one(v)}`] : []; }),
    ...RAN_ON.flatMap(([label, k]) => (from[k] && one(inputs[k] ?? '') !== one(from[k])
      ? [`- ${label} the run used: ${one(inputs[k] ?? '') || 'left blank'}`] : [])),
  ];
}
