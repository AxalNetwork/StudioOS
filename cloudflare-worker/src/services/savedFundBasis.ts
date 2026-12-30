/**
 * D10614 part 7 (#10614): which public facts a member's saved fund relied on, and which of them have moved since.
 *
 * WHEN A FUND IS SAVED, every fact the catalogue served for it at that moment is recorded: the fact, the list it came
 * from, that source's version and a digest of each part of the statement. Never a value.
 *
 * ON READ, each recorded fact is compared with what the same source states now:
 *   same      it states the same. Capturing the same content again is not a change, whatever its hash or date.
 *   changed   it states something else. `changes` says which part: amount, currency, period or wording.
 *   withheld  the source still holds it, but its terms no longer let the catalogue show it.
 *   removed   the source no longer states it.
 * Only the facts that moved are marked. `independent` says another list stated the same fact when the fund was saved
 * and still states it the same. Facts added since are not listed, because the save never relied on them.
 *
 * It reads the same gate as the catalogue (D7933): a withheld fact's wording and amount are not selected at all.
 * No digest, record reference or version hash leaves this file.
 */
import type { Env } from '../types';
import { SERVED_FACTS } from './researchFundObservations';
import { servedSource } from './researchFundTermsGate';
import { sha256Hex } from './researchSourceRecords';

type Origin = 'row' | 'statement' | 'vehicle_fact';
type Verdict = 'republish allowed' | 'cite only' | 'not allowed';
export type FactChange = 'amount' | 'currency' | 'period' | 'wording';

/** A fact as its source holds it now. `served` is 0 when the terms gate withholds it, and then every value is NULL. */
interface HeldFact {
  fund_uid: string; origin: Origin; fact: string; source_name: string; source_ref: string; source_version: string | null;
  stated_on: string | null; verdict: Verdict | null; served: number; wording: string | null;
  qualifier: string | null; min_cents: number | null; max_cents: number | null; point_cents: number | null;
  currency: string | null; currency_basis: string | null; period_start: string | null; period_end: string | null;
}
interface Digests { wording_sha256: string | null; amount_sha256: string | null; currency_sha256: string | null; period_sha256: string | null }
type RecordedFact = Digests & Pick<HeldFact, 'origin' | 'fact' | 'source_name' | 'source_ref' | 'source_version' | 'stated_on'> & { verdict: Verdict };

const VERDICT = (col: string) => `(SELECT s.verdict FROM research_fund_sources s WHERE s.source_name = ${col})`;
const UIDS = 'SELECT value FROM json_each(?1)';

// The catalogue row's own fields, read wide and turned into facts below: D1 refuses a long UNION ALL.
const ROW_TEXT = ['name', 'website', 'hq', 'sector_focus', 'fund_number', 'fund_year'] as const;
type RowField = typeof ROW_TEXT[number];
type HeldRow = Pick<HeldFact, 'fund_uid' | 'source_name' | 'source_version' | 'stated_on' | 'verdict' | 'served'>
  & Record<RowField, string | number | null> & Record<`has_${RowField | 'fund_size_cents'}`, number>
  & { fund_size_cents: number | null; fund_size_currency: string | null };
const ROW_SQL = `WITH d AS (SELECT r.*, ${servedSource('r.source_name')} AS served, ${VERDICT('r.source_name')} AS verdict
  FROM research_fund_directory r WHERE r.uid IN (${UIDS}))
  SELECT uid AS fund_uid, source_name, as_of AS stated_on, verdict, served,
    (SELECT o.row_hash FROM research_source_promotion_origins o WHERE o.catalogue_uid = d.uid AND o.mode = 'created' AND o.source_name = d.source_name) AS source_version,
    ${ROW_TEXT.map((c) => `TRIM(COALESCE(${c}, '')) <> '' AS has_${c}, CASE WHEN served THEN ${c} END AS ${c}`).join(', ')},
    fund_size_cents IS NOT NULL AS has_fund_size_cents, CASE WHEN served THEN fund_size_cents END AS fund_size_cents,
    CASE WHEN served THEN fund_size_currency END AS fund_size_currency FROM d`;
const NO_AMOUNT = { qualifier: null, min_cents: null, max_cents: null, point_cents: null, currency: null, currency_basis: null, period_start: null, period_end: null };
function rowFacts(r: HeldRow): HeldFact[] {
  const base = { ...NO_AMOUNT, fund_uid: r.fund_uid, origin: 'row' as const, source_name: r.source_name, source_ref: '', source_version: r.source_version,
    stated_on: r.stated_on, verdict: r.verdict, served: r.served, wording: null };
  const facts: HeldFact[] = ROW_TEXT.filter((c) => r[`has_${c}`]).map((c) => ({ ...base, fact: c, wording: r[c] === null ? null : String(r[c]) }));
  if (r.has_fund_size_cents) facts.push({ ...base, fact: 'fund_size', point_cents: r.fund_size_cents, currency: r.fund_size_currency });
  return facts;
}

// A statement stored under a uid that moved belongs to the new one (one hop), as readFundStatements has it.
const STATEMENT_SQL = `WITH o AS (SELECT x.*, COALESCE(m.new_uid, x.fund_uid) AS uid, ${VERDICT('x.source_name')} AS verdict,
    ${servedSource('x.source_name')} AND x.fact IN (SELECT value FROM json_each(?2))
      AND (x.fact <> 'description' OR ${VERDICT('x.source_name')} = 'republish allowed') AS served
  FROM research_fund_observations x LEFT JOIN research_fund_directory_uid_moves m ON m.old_uid = x.fund_uid
  WHERE COALESCE(m.new_uid, x.fund_uid) IN (${UIDS}))
  SELECT uid AS fund_uid, 'statement' AS origin, fact, source_name, source_record_ref AS source_ref,
    (SELECT p.row_hash FROM research_source_promotion_origins p
      WHERE p.catalogue_uid = o.fund_uid AND p.source_key || '/' || p.provider_record_id = o.source_record_ref) AS source_version,
    COALESCE(reported_on, imported_on) AS stated_on, verdict, served, CASE WHEN served THEN wording END AS wording,
    CASE WHEN served THEN qualifier END AS qualifier, CASE WHEN served THEN min_cents END AS min_cents,
    CASE WHEN served THEN max_cents END AS max_cents, CASE WHEN served THEN point_cents END AS point_cents,
    CASE WHEN served THEN currency END AS currency, CASE WHEN served THEN currency_basis END AS currency_basis,
    CASE WHEN served THEN period_start END AS period_start, CASE WHEN served THEN period_end END AS period_end FROM o`;

const VEHICLE_SQL = `WITH v AS (SELECT x.*, ${VERDICT('x.source_name')} AS verdict, ${servedSource('x.source_name')} AS served
  FROM research_fund_vehicle_facts x WHERE x.fund_uid IN (${UIDS}))
  SELECT fund_uid, 'vehicle_fact' AS origin, field AS fact, source_name, '' AS source_ref, NULL AS source_version,
    COALESCE(reported_on, imported_on) AS stated_on, verdict, served, CASE WHEN served THEN value_text END AS wording, NULL AS qualifier,
    CASE WHEN served THEN min_cents END AS min_cents, CASE WHEN served THEN max_cents END AS max_cents, NULL AS point_cents,
    CASE WHEN served THEN currency END AS currency, NULL AS currency_basis, NULL AS period_start, NULL AS period_end FROM v`;

/** Every fact the catalogue holds for `uids`, served or not. */
async function heldFacts(env: Env, uids: string[]): Promise<HeldFact[]> {
  const asked = JSON.stringify(uids);
  const [rows, statements, vehicles] = await Promise.all([
    env.DB.prepare(ROW_SQL).bind(asked).all<HeldRow>(),
    env.DB.prepare(STATEMENT_SQL).bind(asked, JSON.stringify(SERVED_FACTS)).all<HeldFact>(),
    env.DB.prepare(VEHICLE_SQL).bind(asked).all<HeldFact>(),
  ]);
  return [...(rows.results || []).flatMap(rowFacts), ...(statements.results || []), ...(vehicles.results || [])];
}

const digest = (parts: (string | number | null)[]) => parts.every((p) => p === null) ? Promise.resolve(null) : sha256Hex(JSON.stringify(parts));
async function digests(f: HeldFact): Promise<Digests> {
  const [wording_sha256, amount_sha256, currency_sha256, period_sha256] = await Promise.all([
    digest([f.wording]), digest([f.qualifier, f.min_cents, f.max_cents, f.point_cents]),
    digest([f.currency, f.currency_basis]), digest([f.period_start, f.period_end]),
  ]);
  return { wording_sha256, amount_sha256, currency_sha256, period_sha256 };
}

const keyOf = (f: Pick<HeldFact, 'origin' | 'fact' | 'source_name' | 'source_ref'>) => JSON.stringify([f.origin, f.fact, f.source_name, f.source_ref]);
/** The catalogue row's size is the same fact as a stated fund capital. */
const factOf = (fact: string) => (fact === 'fund_size' ? 'stated_fund_capital' : fact);

const INSERT_BASIS = `INSERT INTO research_fund_saved_bases (fund_id, facts, taken_at)
 SELECT id, ?, ? FROM research_funds WHERE uid = ? AND catalogue_uid = ? ON CONFLICT DO NOTHING`;
const INSERT_FACTS = `INSERT INTO research_fund_saved_facts
 (fund_id, origin, fact, source_name, source_ref, source_version, stated_on, verdict, wording_sha256, amount_sha256, currency_sha256, period_sha256)
 SELECT b.fund_id, j.value ->> 'origin', j.value ->> 'fact', j.value ->> 'source_name', j.value ->> 'source_ref', j.value ->> 'source_version',
   j.value ->> 'stated_on', j.value ->> 'verdict', j.value ->> 'wording_sha256', j.value ->> 'amount_sha256', j.value ->> 'currency_sha256', j.value ->> 'period_sha256'
 FROM json_each(?) j JOIN research_funds f ON f.uid = ? JOIN research_fund_saved_bases b ON b.fund_id = f.id AND b.taken_at = ?
 WHERE true ON CONFLICT DO NOTHING`;

/**
 * The writes that record what each saved fund relied on, for the caller's own batch, after the saved funds themselves.
 * They write nothing for a fund the batch did not save. `[]` when the facts cannot be read: the save goes ahead, and
 * the fund says no version was recorded.
 */
export async function savedBasisStatements(env: Env, saves: { fundUid: string; catalogueUid: string }[]): Promise<D1PreparedStatement[]> {
  let held: HeldFact[];
  try { held = (await heldFacts(env, saves.map((s) => s.catalogueUid))).filter((f) => f.served); }
  catch (e) { console.warn('[research_funds] saved fund basis not read', (e as Error)?.name); return []; }
  const taken = new Date().toISOString();
  const out: D1PreparedStatement[] = [];
  for (const { fundUid, catalogueUid } of saves) {
    const mine = held.filter((f) => f.fund_uid === catalogueUid);
    // One list, one fact: the row repeats what the same list's statement says in its own words.
    const stated = new Set(mine.filter((f) => f.origin !== 'row').map((f) => JSON.stringify([f.fact, f.source_name])));
    const facts: RecordedFact[] = await Promise.all(mine.filter((f) => f.origin !== 'row' || !stated.has(JSON.stringify([factOf(f.fact), f.source_name])))
      .map(async (f) => ({ origin: f.origin, fact: f.fact, source_name: f.source_name, source_ref: f.source_ref, source_version: f.source_version,
        stated_on: f.stated_on, verdict: f.verdict as Verdict, ...await digests(f) })));
    out.push(env.DB.prepare(INSERT_BASIS).bind(facts.length, taken, fundUid, catalogueUid));
    if (facts.length) out.push(env.DB.prepare(INSERT_FACTS).bind(JSON.stringify(facts), fundUid, taken));
  }
  return out;
}

/** Record it for a fund already saved. A failure is logged and never undoes the save. */
export async function recordSavedBasis(env: Env, fundUid: string, catalogueUid: string): Promise<void> {
  try {
    const writes = await savedBasisStatements(env, [{ fundUid, catalogueUid }]);
    if (writes.length) await env.DB.batch(writes);
  } catch (e) { console.warn('[research_funds] saved fund basis not recorded', (e as Error)?.name); }
}

export interface SavedFact {
  fact: string; source: string; state: 'same' | 'changed' | 'withheld' | 'removed';
  changes: FactChange[]; earlier_period: boolean; independent: boolean;
  stated_then: string | null; stated_now: string | null; terms: { then: Verdict; now: Verdict | null };
}
export type SavedBasis =
  | { state: 'not_linked' | 'not_recorded' | 'unreadable' }
  | { state: 'ok'; taken_at: string; facts: SavedFact[] };

function changesOf(was: Digests, now: Digests): FactChange[] {
  const moved: FactChange[] = [];
  if (was.amount_sha256 !== now.amount_sha256) moved.push('amount');
  if (was.currency_sha256 !== now.currency_sha256) moved.push('currency');
  if (was.period_sha256 !== now.period_sha256) moved.push('period');
  // A new amount always comes with new wording; the wording is named only when nothing else explains it.
  if (!moved.length && was.wording_sha256 !== now.wording_sha256) moved.push('wording');
  return moved;
}

/** What one saved fund relied on, compared with now. The caller has already checked that the fund is the member's. */
export async function savedBasis(env: Env, fund: { id: number; catalogue_uid?: string | null }): Promise<SavedBasis> {
  if (!fund.catalogue_uid) return { state: 'not_linked' };
  try {
    const basis = await env.DB.prepare('SELECT facts, taken_at FROM research_fund_saved_bases WHERE fund_id = ?')
      .bind(fund.id).first<{ facts: number; taken_at: string }>();
    if (!basis) return { state: 'not_recorded' };
    const [recorded, held] = await Promise.all([
      env.DB.prepare('SELECT * FROM research_fund_saved_facts WHERE fund_id = ? ORDER BY fact, source_name, origin, source_ref').bind(fund.id).all<RecordedFact>(),
      heldFacts(env, [fund.catalogue_uid]),
    ]);
    const was = recorded.results || [];
    if (was.length !== basis.facts) return { state: 'unreadable' };
    const now = new Map(held.map((f) => [keyOf(f), f]));
    const facts = await Promise.all(was.map(async (r): Promise<SavedFact> => {
      const h = now.get(keyOf(r));
      const changes = h?.served ? changesOf(r, await digests(h)) : [];
      return {
        fact: r.fact, source: r.source_name, state: !h ? 'removed' : !h.served ? 'withheld' : changes.length ? 'changed' : 'same',
        changes, earlier_period: r.period_sha256 !== null, independent: false,
        stated_then: r.stated_on, stated_now: h?.served ? h.stated_on : null, terms: { then: r.verdict, now: h?.verdict ?? null },
      };
    }));
    for (const f of facts) {
      f.independent = f.state !== 'same' && facts.some((o) => o.state === 'same' && o.source !== f.source
        && factOf(o.fact) === factOf(f.fact) && o.earlier_period === f.earlier_period);
    }
    return { state: 'ok', taken_at: basis.taken_at, facts };
  } catch (e) {
    console.warn('[research_funds] saved fund basis not compared', (e as Error)?.name);
    return { state: 'unreadable' };
  }
}
