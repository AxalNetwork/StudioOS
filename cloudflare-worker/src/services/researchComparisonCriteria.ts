/**
 * D7841 (#7841): the rows a comparison may show, and the ones its owner chose.
 *
 * A company comparison may choose the twelve recorded attributes of #7828 (`COMPANY_FACT_ATTRIBUTES`), grouped as board
 * RCE-07 draws them, and the four financial and headcount rows the fixed table already has, which are off in a new
 * choice. A fund comparison may choose the entries of `ATTRIBUTES.fund` and nothing else. No key is made here: this
 * file adds grouping and order only. "Commercial model" and "Differentiation", which the board also draws, have no key
 * in the vocabulary, so they are refused like any unknown key.
 *
 * A choice is replaced whole, in one D1 batch, or not at all. An empty list clears it, and the comparison goes back to
 * its fixed rows.
 */
import type { Env } from '../types';
import { ATTRIBUTES } from '../routes/research_project_comparisons';
import { COMPANY_FACT_ATTRIBUTES, COMPANY_FACT_LABELS, type CompanyFactAttribute } from './researchCompanyFacts';

export type ComparisonKind = 'company' | 'fund';
export interface Criterion {
  key: string;
  label: string;
  group: string | null;
  /** Off in a new choice. */
  optional: boolean;
  /** Read from the company's recorded facts, not from its directory row. */
  evidence: boolean;
}
export interface ComparisonRef { id: number; uid: string; kind: ComparisonKind; title: string }

/** The most rows one choice holds (the migration's CHECK). */
export const CRITERIA_LIMIT = 16;

/** The groups and their order (RCE-07). The commercial model's rows are the published claims, shown as quotations. */
export const COMMERCIAL_MODEL = 'Commercial model';
const GROUPS: ReadonlyArray<readonly [string, readonly CompanyFactAttribute[]]> = [
  ['Customer', ['buyer', 'customer_segment', 'use_case']],
  ['Product', ['product', 'capability', 'integration_listing']],
  [COMMERCIAL_MODEL, ['business_model', 'delivery_model', 'pricing_model']],
  ['Market', ['markets_served', 'partner_programme', 'contact_path']],
];
const FINANCIAL = ['employees', 'last_round', 'funding_total', 'revenue'];

const COMPANY: readonly Criterion[] = [
  ...GROUPS.flatMap(([group, keys]) => keys.filter((k) => COMPANY_FACT_ATTRIBUTES.includes(k))
    .map((key) => ({ key, label: COMPANY_FACT_LABELS[key], group, optional: false, evidence: true }))),
  ...ATTRIBUTES.company.filter((a) => FINANCIAL.includes(a.key))
    .map((a) => ({ ...a, group: 'Financial and headcount', optional: true, evidence: false })),
];

/** The rows a comparison of `kind` may choose, in their default order. */
export const offeredCriteria = (kind: ComparisonKind): readonly Criterion[] =>
  (kind === 'company' ? COMPANY : ATTRIBUTES.fund.map((a) => ({ ...a, group: null, optional: false, evidence: false })));

export type CriteriaError =
  | { code: 'criteria_required' | 'too_many_criteria' | 'duplicate_criterion' }
  | { code: 'unknown_criterion'; unknown: string[] };

/** The keys of a request, in its order, or why the whole list is refused. */
export function readCriteria(kind: ComparisonKind, value: unknown): { keys: string[] } | { error: CriteriaError } {
  if (!Array.isArray(value) || !value.every((v) => typeof v === 'string')) return { error: { code: 'criteria_required' } };
  if (value.length > CRITERIA_LIMIT) return { error: { code: 'too_many_criteria' } };
  const keys = new Set(offeredCriteria(kind).map((o) => o.key));
  const unknown = [...new Set(value.filter((k) => !keys.has(k)))].map((k) => k.slice(0, 64));
  if (unknown.length) return { error: { code: 'unknown_criterion', unknown } };
  if (new Set(value).size !== value.length) return { error: { code: 'duplicate_criterion' } };
  return { keys: value };
}

/** The keys kept for a comparison, in the chosen order; empty when its owner chose none. A failed read throws. */
export async function chosenKeys(env: Env, comparisonId: number): Promise<string[]> {
  const { results } = await env.DB.prepare('SELECT criterion FROM research_project_comparison_criteria WHERE comparison_id = ? ORDER BY position')
    .bind(comparisonId).all<{ criterion: string }>();
  return results.map((r) => r.criterion);
}

/** The kept keys as rows, and the ones no longer offered, which are named and never dropped in silence. */
export function chosenRows(kind: ComparisonKind, keys: string[]): { rows: Criterion[]; retired: string[] } {
  const offered = new Map(offeredCriteria(kind).map((o) => [o.key, o]));
  return { rows: keys.flatMap((k) => offered.get(k) ?? []), retired: keys.filter((k) => !offered.has(k)) };
}

// The comparison while its owner may still change it: gone or in an archived project, no statement below writes.
const WRITABLE = `SELECT k.id, k.kind FROM research_project_comparisons k JOIN research_projects p ON p.id = k.project_id
 WHERE k.id = ? AND k.owner_user_id = ? AND p.owner_user_id = k.owner_user_id AND p.status <> 'archived'`;
const CLEAR = `DELETE FROM research_project_comparison_criteria WHERE comparison_id IN (SELECT id FROM (${WRITABLE}))`;
const KEEP = `INSERT INTO research_project_comparison_criteria (comparison_id, kind, criterion, position, created_by)
 SELECT w.id, w.kind, j.value, j.key + 1, ? FROM (${WRITABLE}) w, json_each(?) j`;
const TOUCH_PROJECT = `UPDATE research_projects SET updated_at = datetime('now')
 WHERE id = (SELECT project_id FROM research_project_comparisons WHERE id IN (SELECT id FROM (${WRITABLE})))`;
const TOUCH_COMPARISON = `UPDATE research_project_comparisons SET updated_at = datetime('now') WHERE id IN (SELECT id FROM (${WRITABLE}))`;

/**
 * Replaces the whole choice in one batch. `closed` means the project was archived or the comparison deleted after the
 * route read it, and nothing was written. A failed batch throws, and D1 keeps none of it.
 */
export async function replaceCriteria(env: Env, comparison: ComparisonRef, userId: number, keys: string[]): Promise<'saved' | 'closed'> {
  const who = [comparison.id, userId] as const;
  const done = await env.DB.batch([
    env.DB.prepare(CLEAR).bind(...who),
    env.DB.prepare(KEEP).bind(userId, ...who, JSON.stringify(keys)),
    env.DB.prepare(TOUCH_PROJECT).bind(...who),
    env.DB.prepare(TOUCH_COMPARISON).bind(...who),
  ]);
  return Number(done[3].meta?.changes || 0) === 1 ? 'saved' : 'closed';
}
