/**
 * D7841 (#7841): the one builder of a comparison's table: its rows, its members, and one cell for each row and member.
 * Every later reader of a comparison calls it.
 *
 * WITH NO CHOSEN ROWS it returns the fixed rows (`ATTRIBUTES`) and the cells the comparisons read returns.
 *
 * A COMPANY'S EVIDENCE CELL is read from its recorded facts (#7828). A recorded cell lists every current statement with
 * its source and its three dates, and picks none of them. `conflict` is set only where the store links two of them as
 * disagreeing: two different products are not a disagreement. With no statement the cell is one named state: not found,
 * not offered, source unavailable, outdated or not recorded. A facts read that failed is `unreadable`, apart from all
 * five. The commercial model's rows are quotations: the words as published, never a price, an amount or a number.
 *
 * A FUND'S CELL, and a company's financial and headcount cell, is the comparisons read's own cell, passed through.
 *
 * Part 1 reads no analysis, and no cell says it did. Nothing is totalled, ranked or scored.
 */
import type { Env, User } from '../types';
import {
  ATTRIBUTES, UNREADABLE_CELL, directoryRows, fundStatementsOf, memberCells, withdrawnCompanies,
  withdrawnFunds, type Cell,
} from '../routes/research_project_comparisons';
import {
  COMMERCIAL_MODEL, chosenKeys, chosenRows, type ComparisonKind, type ComparisonRef, type Criterion,
} from './researchComparisonCriteria';
import { readCompanyFactRows, type CompanyFact } from './researchCompanyFacts';
import { admitsCompanies, admitsFunds } from './researchCompanyReadAccess';
import { ABSENCE_STATES, EVIDENCE_STATE_LABELS, NOT_RECORDED } from './researchEvidenceVocabulary';
import { loadFundSources, type FundSourceRow } from './researchFundDirectory';
import { readFundStatements, type FundStatements } from './researchFundObservations';

const statementOf = (f: CompanyFact) => ({
  key: f.key, value: f.value, market_country: f.market_country,
  statement_type: f.statement_type, statement_type_label: f.statement_type_label, source: f.source,
  published_at: f.published_at, retrieved_at: f.retrieved_at, reviewed_at: f.reviewed_at, checked_label: f.checked_label,
});
const checkOf = (f: CompanyFact) => ({
  key: f.key, state: f.state, state_label: f.state_label, source: f.source, retrieved_at: f.retrieved_at, reviewed_at: f.reviewed_at,
});

/** One company's cell for one recorded attribute; `facts` is null when the company's facts could not be read. */
export function evidenceCell(row: Criterion, facts: CompanyFact[] | null) {
  if (!facts) return { status: 'unreadable', reason: "Unreadable: the company's recorded facts could not be read" };
  const own = facts.filter((f) => f.attribute === row.key);
  const found = own.filter((f) => f.state === 'found');
  const checked = own.filter((f) => (ABSENCE_STATES as readonly string[]).includes(f.state));
  const kind = row.group === COMMERCIAL_MODEL ? { quotation: true } : {};
  const current = new Set([...found, ...checked].map((f) => f.key));
  const conflict = [...found, ...checked].some((f) => f.conflicts_with.some((k) => current.has(k)));
  if (found.length) return { status: 'recorded', ...kind, conflict, statements: found.map(statementOf), checked: checked.map(checkOf) };
  if (checked.length) {
    // The check made last answers for the cell, and every check is listed.
    const latest = checked.reduce((a, b) => (b.retrieved_at > a.retrieved_at ? b : a));
    return { status: latest.state, reason: EVIDENCE_STATE_LABELS[latest.state], conflict, checked: checked.map(checkOf) };
  }
  const past = own.filter((f) => f.state === 'outdated');
  if (past.length) return { status: 'outdated', reason: 'Only outdated facts are recorded', ...kind, statements: past.map(statementOf) };
  return { status: NOT_RECORDED.state, reason: `${NOT_RECORDED.label}: ${NOT_RECORDED.reason}` };
}

interface Member { directory_uid: string; name: string }
const MEMBERS = `SELECT s.directory_uid, s.name FROM research_project_comparison_members m
  JOIN research_project_subjects s ON s.id = m.subject_id AND s.kind = m.kind
 WHERE m.comparison_id = ? ORDER BY m.position, m.subject_id`;

/** The directory's answer for the members, as the comparisons read asks it: `state` says when there is none. */
async function readDirectory(env: Env, kind: ComparisonKind, uids: string[]) {
  const empty = { rows: new Map<string, Record<string, any>>(), withdrawn: new Set<string>(), reviews: new Map<string, FundSourceRow>(), statements: new Map() as Map<string, FundStatements> | null };
  try {
    const rows = await directoryRows(env, kind, uids);
    const gone = uids.filter((u) => !rows.has(u));
    if (kind === 'company') return { ...empty, state: 'ok' as const, rows, withdrawn: await withdrawnCompanies(env, gone) };
    const withdrawn = await withdrawnFunds(env, gone);
    const [reviews, statements] = await Promise.all([loadFundSources(env).catch(() => empty.reviews), readFundStatements(env, [...rows.keys()]).catch(() => null)]);
    return { state: 'ok' as const, rows, withdrawn, reviews, statements };
  } catch {
    return { ...empty, state: 'unreadable' as const };
  }
}

/** One comparison's table for `user`, who owns it. A failed read of the comparison itself throws. */
export async function comparisonTable(env: Env, user: User, comparison: ComparisonRef) {
  const { kind } = comparison;
  const [keys, { results: members }] = await Promise.all([
    chosenKeys(env, comparison.id), env.DB.prepare(MEMBERS).bind(comparison.id).all<Member>(),
  ]);
  const chosen = keys.length > 0;
  const { rows, retired } = chosenRows(kind, keys);
  const admitted = kind === 'company' ? admitsCompanies(user) : admitsFunds(user);
  const uids = members.map((m) => m.directory_uid);
  // D7824: a kind this account is not admitted to is not read at all; its members keep their saved names.
  const read = admitted && uids.length ? await readDirectory(env, kind, uids) : null;
  const listed = uids.filter((u) => read?.rows.has(u) && !(kind === 'company' && read.rows.get(u)!.review_status === 'held'));
  const facts = new Map<string, CompanyFact[] | null>(kind === 'company' && rows.some((r) => r.evidence)
    ? await Promise.all(listed.map(async (u) => [u, await readCompanyFactRows(env, u).catch(() => null)] as const)) : []);

  return {
    comparison: { uid: comparison.uid, kind, title: comparison.title },
    chosen,
    rows: chosen
      ? rows.map(({ key, label, group, optional }) => ({ key, label, group, optional }))
      : ATTRIBUTES[kind].map((a) => ({ ...a, group: null, optional: false })),
    ...(retired.length ? { retired } : {}),
    directory: admitted ? read?.state ?? 'ok' : 'withheld',
    members: members.map(({ directory_uid: uid, name }) => {
      if (!admitted) return { kind, uid, name, state: 'withheld', withheld: ['values', 'review_status'] };
      const row = read!.rows.get(uid);
      const isListed = listed.includes(uid);
      const state = read!.state !== 'ok' ? 'unreadable' : isListed ? 'listed' : row ? 'held' : read!.withdrawn.has(uid) ? 'withdrawn' : 'removed';
      const member = { kind, uid, name: isListed && row!.name ? String(row!.name) : name, state, review_status: kind === 'company' ? row?.review_status ?? null : null };
      if (!isListed) return { ...member, values: null };
      const fixed = memberCells(kind, row!, read!.reviews.get(String(row!.source_name)), ...fundStatementsOf(read!.statements, uid));
      if (!chosen) return { ...member, values: fixed };
      // The fixed read leaves a cell out when its part could not be read. A chosen row is never blank, so it says so.
      const cellFor = (r: Criterion) => (r.evidence ? evidenceCell(r, facts.get(uid) ?? null) : fixed[r.key] ?? ({ status: 'unreadable', reason: UNREADABLE_CELL } as Cell));
      return { ...member, values: Object.fromEntries(rows.map((r) => [r.key, cellFor(r)])) };
    }),
  };
}
