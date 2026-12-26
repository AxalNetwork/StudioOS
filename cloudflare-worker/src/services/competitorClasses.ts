/**
 * D7837 part 2 (#7837): the class of a competitor, reached only from pages the run read, and the criteria those pages support.
 *
 * One model call after the reads. A class stands only with a reason that cites a page read from that company's own site;
 * a citation of another company's page, or of none, is dropped. Page text is untrusted data (D1506). A company with no
 * reason left has no class and is a lead. Nothing here computes a score.
 *
 * A stored class keeps the value it was reached with, so a class set by hand anywhere (the analysis page, Validate) reads
 * as the member's even where that writer records nothing.
 */
import type { AnalysisInputs, SourceRecord } from './competitorAnalysis';
import type { RunContext } from './competitorRunContext';
import { COMPANY_FACT_LABELS } from './researchCompanyFacts';
import { untrustedBlock, withUntrustedRule, withoutUnrecordedLinks } from './ai/untrusted';

export type CompetitorClass = 'direct' | 'adjacent';
export interface Criterion { key: string; label: string; wanted: string | null }
export interface ClassReason { text: string; source_ids: string[] }
export interface CriterionResult { key: string; label: string; state: 'supported' | 'unknown'; source_ids: string[] }
/** What a row stores. `sources` is each cited page's fingerprint when the class was reached. */
export interface StoredClass {
  by: 'evidence' | 'member';
  category?: CompetitorClass;
  reasons?: ClassReason[];
  criteria?: CriterionResult[];
  sources?: Record<string, string | null>;
}
/** What every answer carries. `null` is a row stored before classes were reached from evidence. */
export interface ClassRead {
  by: 'evidence' | 'member';
  reasons: ClassReason[];
  criteria: CriterionResult[];
  sources_changed: string[];
}
export interface ReadCompany { id: string; name: string; pages: Array<{ source: SourceRecord; text: string }> }

const TYPED: ReadonlyArray<[keyof AnalysisInputs, string]> = [
  ['market', 'Market'], ['target_customer', 'Target customer'], ['geography', 'Geography'], ['problem', 'Problem'],
];

/** The criteria a run reports on: the saved context's own, else each input field that was filled. */
export function criteriaFor(inputs: AnalysisInputs, context: RunContext | null | undefined): Criterion[] {
  const chosen = context?.fields.criteria ?? [];
  if (context && chosen.length) {
    const f = context.fields as unknown as Record<string, unknown>;
    return chosen.map((key) => {
      const v = key === 'markets_served' ? context.fields.customer_countries.join(', ') : f[key];
      return { key, label: COMPANY_FACT_LABELS[key] ?? key, wanted: typeof v === 'string' && v ? v : null };
    });
  }
  return TYPED.flatMap(([key, label]) => {
    const v = inputs[key];
    return typeof v === 'string' && v.trim() ? [{ key, label, wanted: v.trim() }] : [];
  });
}

const PAGE_CHARS = 900;
const COMPANY_CHARS = 4000;

/** The companies as the prompt numbers them; `sources[n - 1]` is the page cited as n. */
function numbered(companies: ReadCompany[]): { lines: string[]; sources: SourceRecord[] } {
  const sources: SourceRecord[] = [];
  const lines = companies.map((c, i) => {
    let left = COMPANY_CHARS;
    const pages = c.pages.flatMap((p) => {
      const text = p.text.slice(0, Math.min(PAGE_CHARS, left));
      if (!text) return [];
      left -= text.length;
      sources.push(p.source);
      return [`[${sources.length}] ${p.source.url}\n${text}`];
    });
    return `Company ${i + 1}: ${c.name}\n${pages.join('\n')}`;
  });
  return { lines, sources };
}

export function classifyPrompt(inputs: AnalysisInputs, criteria: Criterion[], companies: ReadCompany[], subjectText = ''): { system: string; user: string } {
  const system = withUntrustedRule(
    'You classify companies as competitors from pages of their own sites. "direct": the pages show the same kind of product for the same customer and problem. '
    + '"adjacent": the pages show an overlap with the product, the customer or the problem, and not all of them. "neither": the pages show neither. '
    + 'Use only the numbered pages. Never use what you know about a company, and never guess: with no page to cite, answer "neither". '
    + 'Respond ONLY with a JSON array, one item for each company: {"company": number, "class": "direct" | "adjacent" | "neither", '
    + '"reasons": [{"text": one short sentence, "sources": number[]}], "criteria": [{"key": string, "sources": number[]}]}. '
    + 'List a criterion only when a page of that company supports it, with the numbers of those pages.');
  const user = [
    `Market: ${inputs.market}`,
    inputs.target_customer ? `Target customer: ${inputs.target_customer}` : '',
    inputs.geography ? `Geography: ${inputs.geography}` : '',
    inputs.problem ? `Problem: ${inputs.problem}` : '',
    inputs.subject ? `Compared with: ${inputs.subject.name}` : '',
    subjectText ? `Its own site, to compare with and never to cite:\n${untrustedBlock('web_page', subjectText)}` : '',
    `Criteria: ${criteria.map((c) => `${c.key} (${c.label}${c.wanted ? `: ${c.wanted}` : ''})`).join('; ') || 'none'}`,
    `Pages:\n${untrustedBlock('web_page', numbered(companies).lines.join('\n\n'))}`,
    'Return the JSON array now.',
  ].filter(Boolean).join('\n');
  return { system, user };
}

/** The classes an answer supports, by company id. A company that is not in the map has none. */
export function classesFromModel(answer: unknown, companies: ReadCompany[], criteria: Criterion[]): Map<string, StoredClass & { category: CompetitorClass }> {
  const { sources } = numbered(companies);
  const out = new Map<string, StoredClass & { category: CompetitorClass }>();
  for (const raw of Array.isArray(answer) ? answer : []) {
    const item = (raw ?? {}) as Record<string, unknown>;
    const company = companies[Number(item.company) - 1];
    if (!company || out.has(company.id) || (item.class !== 'direct' && item.class !== 'adjacent')) continue;
    // Only this company's own pages can support it.
    const own = (v: unknown): string[] => [...new Set((Array.isArray(v) ? v : [])
      .map((n) => sources[Number(n) - 1]).filter((s) => s?.candidate_id === company.id).map((s) => s.id))];
    const texts = company.pages.map((p) => p.text);
    const reasons = (Array.isArray(item.reasons) ? item.reasons : []).flatMap((r) => {
      const text = typeof r?.text === 'string' ? withoutUnrecordedLinks(r.text, texts).trim().slice(0, 300) : '';
      const ids = own(r?.sources);
      return text && ids.length ? [{ text, source_ids: ids }] : [];
    }).slice(0, 4);
    if (!reasons.length) continue;
    const said = new Map((Array.isArray(item.criteria) ? item.criteria : []).map((c) => [String(c?.key), own(c?.sources)]));
    const results = criteria.map(({ key, label }): CriterionResult => {
      const ids = said.get(key) ?? [];
      return { key, label, state: ids.length ? 'supported' : 'unknown', source_ids: ids };
    });
    const cited = new Set([...reasons, ...results].flatMap((x) => x.source_ids));
    out.set(company.id, {
      by: 'evidence', category: item.class, reasons, criteria: results,
      sources: Object.fromEntries(company.pages.filter((p) => cited.has(p.source.id)).map((p) => [p.source.id, p.source.content_hash ?? null])),
    });
  }
  return out;
}

export const supportedCount = (c: StoredClass | null | undefined): number => (c?.criteria ?? []).filter((x) => x.state === 'supported').length;

/** Whether a stored row's class is the member's: added by hand, recorded as theirs, or no longer the one the pages gave. */
export function classIsMembers(row: { origin?: unknown; category?: unknown }, stored: StoredClass | null): boolean {
  if (row.origin === 'manual' || stored?.by === 'member') return true;
  return !!stored && stored.category !== row.category;
}

/** `sources_changed` names each cited page that is gone, or whose text differs from what the class was reached on. */
export function readClass(row: { origin?: unknown; category?: unknown }, stored: StoredClass | null, current: ReadonlyMap<string, string | null>): ClassRead | null {
  const members = classIsMembers(row, stored);
  if (!stored && !members) return null;
  const changed = Object.entries(stored?.sources ?? {}).filter(([id, was]) => {
    if (!current.has(id)) return true;
    const now = current.get(id) ?? null;
    return was !== null && now !== null && was !== now;
  }).map(([id]) => id);
  return { by: members ? 'member' : 'evidence', reasons: members ? [] : stored?.reasons ?? [], criteria: stored?.criteria ?? [], sources_changed: changed };
}

/** A page's fingerprint: its title, description and text, as read. */
export async function contentHash(page: { title?: string; description?: string; text?: string }): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify([page.title ?? '', page.description ?? '', page.text ?? '']));
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');
}
