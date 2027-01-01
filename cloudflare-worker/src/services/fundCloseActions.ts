/**
 * D10653 (#10653) — a fund period close, written: mark a fund as a rehearsal,
 * file an independent record, assign a held item's owner, close, approve and
 * issue. Then the correction history and one LP's statement versions.
 *
 * Every close, approval and issue computes the checklist again and is refused
 * while anything is held, whatever the page drew. The caller sends the digest
 * it read; if the records moved since, the write answers 409
 * `checklist_changed`. Nothing here pays, sends a notice or freezes a fund
 * total where an LP can read it: `sendFundReportNotices` is never called.
 */
import type { Env } from '../types';
import { FUND_I_SLUG } from './payInstructions';
import { validDate } from './fundPerformance';
import { sha256Hex } from './fundReportDrafts';
import { effectiveDisplayName } from './profileExpansion';
import { LPs } from '../models/funds';
import { claimLpRowsByEmail } from './lpClaim';
import {
  CloseRefusal, closeEntities, closePeriodRow, closeView, computeClose, correctsOf, frozenFigures, latestClose, ownerChoices, readChecklist,
  type CloseRow, type Entity, type EntityClose, type LpStatement, type PeriodRow,
} from './fundClose';

const refuseWith = (status: number, code: string, message: string) => new CloseRefusal(status, code, message);
const id = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const words = (v: unknown, max: number): string | null => (typeof v === 'string' && v.trim() && v.trim().length <= max ? v.trim() : null);
const CURRENCY = /^[A-Z]{3}$/;

/** The audit row of a write, in the write's own transaction and only when that write changed a row. */
const audit = (env: Env, actorId: number, action: string, details: Record<string, unknown>) => env.DB.prepare(
  'INSERT INTO activity_logs (action, details, actor, user_id) SELECT ?, ?, ?, ? WHERE changes() = 1',
).bind(action, JSON.stringify(details), String(actorId), actorId);
async function writeWithAudit(env: Env, write: D1PreparedStatement, row: D1PreparedStatement) {
  const results = await env.DB.batch([write, row]);
  if (results.length !== 2 || results.some((r) => r.success !== true)) throw new Error('Fund close write failed');
  return { changed: Number(results[0].meta.changes) === 1, id: Number(results[0].meta.last_row_id) };
}

/** A rehearsal fund's entities, or the refusal every write answers on any other fund. */
export async function rehearsalEntities(env: Env, fundId: number): Promise<Entity[]> {
  const entities = await closeEntities(env, fundId);
  if (!entities) throw refuseWith(409, 'not_a_rehearsal', 'This fund is not marked as a close rehearsal. Its reports are issued as before.');
  return entities;
}

/**
 * An admin's statement that a fund's records are synthetic. Refused for the
 * live Fund I, and for a fund that has already issued a report: its LPs have
 * read a real one.
 */
export async function markRehearsal(env: Env, actorId: number, fundId: number, body: any) {
  const main = body?.main_fund_id ?? fundId; const reason = words(body?.reason, 500);
  if (!id(main) || typeof body?.currency !== 'string' || !CURRENCY.test(body.currency) || !reason || reason.length < 10) {
    throw refuseWith(400, 'invalid_rehearsal', 'Give the entity’s three-letter currency, its main fund, and a reason of 10 to 500 characters.');
  }
  const fund = await env.DB.prepare('SELECT id, slug, gp_user_id, company_id FROM vc_funds WHERE id = ?').bind(fundId).first<any>();
  if (!fund) throw refuseWith(404, 'not_found', 'Fund or reporting period not found.');
  if (fund.slug === FUND_I_SLUG) throw refuseWith(409, 'live_fund', 'This is the live Fund I. It cannot be marked as a rehearsal.');
  if (await env.DB.prepare("SELECT 1 FROM fund_report_periods WHERE fund_id = ? AND status = 'issued' LIMIT 1").bind(fundId).first()) {
    throw refuseWith(409, 'live_fund', 'This fund has issued a report to its LPs. It cannot be marked as a rehearsal.');
  }
  if (main !== fundId) {
    const owner = await env.DB.prepare(`SELECT f.gp_user_id, f.company_id FROM fund_close_rehearsals r JOIN vc_funds f ON f.id = r.fund_id
       WHERE r.fund_id = ? AND r.main_fund_id = r.fund_id AND r.undone_at IS NULL`).bind(main).first<any>();
    if (!owner) throw refuseWith(409, 'main_not_marked', 'Mark the main fund as a rehearsal first.');
    if (owner.gp_user_id !== fund.gp_user_id || owner.company_id !== fund.company_id) {
      throw refuseWith(409, 'entity_gp_differs', 'The entity and its main fund need the same general partner of record.');
    }
  }
  const { changed } = await writeWithAudit(env,
    env.DB.prepare('INSERT INTO fund_close_rehearsals (fund_id, main_fund_id, currency, reason, marked_by) VALUES (?, ?, ?, ?, ?) ON CONFLICT(fund_id) DO NOTHING')
      .bind(fundId, main, body.currency, reason, actorId),
    audit(env, actorId, 'fund_close_rehearsal_marked', { fund_id: fundId, main_fund_id: main, currency: body.currency }));
  if (!changed) {
    const old = await env.DB.prepare('SELECT undone_at FROM fund_close_rehearsals WHERE fund_id = ?').bind(fundId).first<{ undone_at: string | null }>();
    if (old?.undone_at) throw refuseWith(409, 'mark_undone', 'This fund’s rehearsal mark was undone, so its records are live. It cannot be marked again.');
    throw refuseWith(409, 'already_marked', 'This fund is already marked as a close rehearsal.');
  }
  return { fund_id: fundId, main_fund_id: main, currency: body.currency };
}

/**
 * Undo a mark made by mistake: the fund reports live again. Refused once a
 * statement was issued from its close, and while another entity's close still
 * runs through it. The store checks both again as it writes (the migration's
 * trigger). What the rehearsal recorded stays on file and is no longer read.
 */
export async function unmarkRehearsal(env: Env, actorId: number, fundId: number, body: any) {
  const reason = words(body?.reason, 500);
  if (!reason || reason.length < 10) throw refuseWith(400, 'invalid_undo', 'Give a reason of 10 to 500 characters.');
  let changed = false;
  try {
    ({ changed } = await writeWithAudit(env,
      env.DB.prepare("UPDATE fund_close_rehearsals SET undone_at = datetime('now'), undone_by = ?, undone_reason = ? WHERE fund_id = ? AND undone_at IS NULL")
        .bind(actorId, reason, fundId),
      audit(env, actorId, 'fund_close_rehearsal_undone', { fund_id: fundId, reason })));
  } catch (error: any) {
    const text = String(error?.message);
    if (text.includes('rehearsal_issued:')) throw refuseWith(409, 'rehearsal_issued', 'Statements were issued from this rehearsal, so its mark stays.');
    if (text.includes('rehearsal_entities:')) throw refuseWith(409, 'entities_marked', 'Undo the mark of each other entity in this close first.');
    throw error;
  }
  if (!changed) throw refuseWith(409, 'not_a_rehearsal', 'This fund is not marked as a close rehearsal. Its reports are issued as before.');
  return { fund_id: fundId, rehearsal: false };
}

const TOTAL_KINDS = ['calls_issued', 'calls_withdrawn', 'calls_settled', 'holdings', 'nav', 'fees', 'reserves', 'distributions', 'ledger'];
const BPS_KINDS = ['dpi_bps', 'rvpi_bps', 'tvpi_bps', 'xirr_bps'];
const RECORD_KEYS = ['uid', 'entity_id', 'period_end', 'kind', 'position_id', 'receipt_id', 'reference', 'value', 'currency', 'source', 'supersedes_id'];

/** File one independent record. The same `uid` sent twice with the same content is one record. */
export async function addRecord(env: Env, actorId: number, entities: Entity[], body: any) {
  const bad = (message: string) => refuseWith(400, 'invalid_close_record', message);
  if (!body || typeof body !== 'object' || Object.keys(body).some((k) => !RECORD_KEYS.includes(k))) throw bad('The record carries a field this store does not keep.');
  const entity = entities.find((e) => e.id === body.entity_id);
  if (!entity) throw refuseWith(404, 'not_found', 'Fund or reporting period not found.');
  const uid = words(body.uid, 128); const source = words(body.source, 500); const kind = String(body.kind);
  if (!uid || uid.length < 8 || !source || !validDate(body.period_end)) throw bad('Give an event id of 8 to 128 characters, the period’s last day (or the day a bank line cleared) and the record’s source.');
  const position = body.position_id ?? null; const receipt = body.receipt_id ?? null; const reference = body.reference == null ? null : words(body.reference, 200);
  const value = body.value ?? null; const supersedes = body.supersedes_id ?? null;
  const subject = ['custody_units', 'reserve'].includes(kind);
  const whole = Number.isSafeInteger(value) && value >= 0;
  const valid = TOTAL_KINDS.includes(kind) ? whole
    : BPS_KINDS.includes(kind) ? Number.isSafeInteger(value) && (kind === 'xirr_bps' || value >= 0)
      : kind === 'bank_receipt' ? whole && value > 0 && reference !== null
        : kind === 'custody_units' ? id(position) && typeof value === 'number' && Number.isFinite(value) && value >= 0
          : kind === 'reserve' && (value === null || whole);
  if (!valid) throw bad('That record’s value is not one this kind can hold.');
  if ((position !== null && (!subject || !id(position))) || (receipt !== null && (kind !== 'bank_receipt' || !id(receipt))) || (supersedes !== null && !id(supersedes))) {
    throw bad('That record names something its kind does not.');
  }
  const currency = kind === 'custody_units' || BPS_KINDS.includes(kind) ? null : body.currency;
  if (currency !== null && (typeof currency !== 'string' || !CURRENCY.test(currency))) throw bad('Give the record’s three-letter currency.');
  if (position !== null && !await env.DB.prepare('SELECT 1 FROM portfolio_positions WHERE id = ? AND fund_id = ?').bind(position, entity.id).first()) throw bad('That position is not held by this entity.');
  if (receipt !== null && !await env.DB.prepare('SELECT 1 FROM capital_call_receipts WHERE id = ? AND fund_id = ?').bind(receipt, entity.id).first()) throw bad('That receipt is not this entity’s.');
  const fields = [entity.id, body.period_end, kind, position, receipt, reference, value, currency, source, supersedes];
  const same = async () => {
    const old = await env.DB.prepare('SELECT * FROM fund_close_records WHERE uid = ?').bind(uid).first<any>();
    if (!old) return null;
    const kept = [old.fund_id, old.period_end, old.kind, old.position_id, old.receipt_id, old.reference, old.value, old.currency, old.source, old.supersedes_id];
    if (JSON.stringify(kept) !== JSON.stringify(fields)) throw refuseWith(409, 'close_record_uid_used', 'That event id already names a different record.');
    return { id: Number(old.id), created: false };
  };
  const existing = await same();
  if (existing) return existing;
  try {
    const written = await writeWithAudit(env,
      env.DB.prepare(`INSERT INTO fund_close_records (uid, fund_id, period_end, kind, position_id, receipt_id, reference, value, currency, source, supersedes_id, recorded_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(uid) DO NOTHING`).bind(uid, ...fields, actorId),
      audit(env, actorId, 'fund_close_record_filed', { fund_id: entity.id, period_end: body.period_end, kind, uid }));
    if (written.changed) return { id: written.id, created: true };
  } catch (error: any) {
    if (/D10653|UNIQUE/.test(String(error?.message))) throw refuseWith(409, 'close_record_exists', 'That subject already has a record. Name the record this one corrects.');
    throw error;
  }
  return (await same())!;
}

/** Compute the checklist again and refuse if it is not the one the caller read. */
async function fresh(env: Env, entities: Entity[], period: PeriodRow, digest: unknown) {
  if (period.status !== 'draft') throw refuseWith(409, 'period_issued', 'This period is already issued. Record a correcting period instead.');
  const now = await computeClose(env, entities, period);
  if (typeof digest !== 'string' || digest !== now.digest) throw refuseWith(409, 'checklist_changed', 'The records changed after this page was read. Refresh, then try again.');
  return now;
}
function refuseHeld(holds: unknown[]) {
  if (holds.length) throw refuseWith(409, 'close_held', `${holds.length} ${holds.length === 1 ? 'item is' : 'items are'} held. The period cannot be closed or issued until ${holds.length === 1 ? 'it clears' : 'they clear'}.`);
}

/** Name who owns a held item. It changes no figure and clears no hold. */
export async function assignOwner(env: Env, actorId: number, fund: any, entities: Entity[], period: PeriodRow, body: any) {
  const note = body?.note == null || body.note === '' ? null : words(body.note, 500);
  if (body?.note && !note) throw refuseWith(400, 'invalid_owner', 'Keep the note to 500 characters.');
  const choice = (await ownerChoices(env, fund)).find((o) => o.role === body?.role);
  if (!choice) throw refuseWith(400, 'invalid_owner', 'Choose the GP of record or the fund administrator recorded on this fund.');
  const { holds } = await fresh(env, entities, period, body?.digest);
  const held = holds.find((h) => h.key === body?.key);
  if (!held) throw refuseWith(409, 'not_held', 'That item is no longer held. Refresh the checklist.');
  const written = await writeWithAudit(env,
    env.DB.prepare('INSERT INTO fund_close_exception_owners (fund_id, report_period_id, exception_key, owner_role, owner_user_id, note, assigned_by) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(fund.id, period.id, held.key, choice.role, choice.user_id, note, actorId),
    audit(env, actorId, 'fund_close_owner_assigned', { fund_id: fund.id, period_id: period.id, key: held.key, role: choice.role, owner_user_id: choice.user_id }));
  if (!written.changed) throw new Error('Fund close write failed');
  return { key: held.key, role: choice.role, name: choice.name };
}

/** One correction of a period is ever in force: refuse this draft once an issued period corrects the same one. The issuing write asks again. */
async function refuseSecondCorrection(env: Env, period: PeriodRow) {
  const corrects = correctsOf(period);
  if (corrects === null) return;
  const issued = await env.DB.prepare(`SELECT id FROM fund_report_periods WHERE fund_id = ? AND status = 'issued'
     AND CASE WHEN json_valid(notes) THEN json_extract(notes, '$._receipt.corrects_period_id') END = ? LIMIT 1`).bind(period.fund_id, corrects).first();
  if (issued) throw refuseWith(409, 'already_corrected', 'Another correction of this period is already issued. Record a correction of that one instead.');
}

/** Freeze the reconciled period. Closing the same records twice is one close. */
export async function closePeriod(env: Env, actorId: number, fund: any, entities: Entity[], period: PeriodRow, body: any) {
  const now = await fresh(env, entities, period, body?.digest);
  refuseHeld(now.holds);
  const corrects = correctsOf(period);
  if (corrects !== null) {
    const source = await latestClose(env, corrects);
    if (source?.status !== 'issued') throw refuseWith(409, 'corrected_not_issued', 'The period this one corrects was not issued from a close.');
    await refuseSecondCorrection(env, period);
  }
  const last = await latestClose(env, period.id);
  if (last && last.figures_sha256 === now.digest) return { ...(await closeView(env, last))!, created: false };
  const revision = (last?.revision ?? 0) + 1;
  try {
    const written = await writeWithAudit(env,
      env.DB.prepare(`INSERT INTO fund_period_closes (uid, fund_id, report_period_id, revision, figures_json, figures_sha256, closed_by)
         SELECT ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM fund_report_periods WHERE id = ? AND status = 'draft' AND notes IS ?)`)
        .bind(crypto.randomUUID(), fund.id, period.id, revision, now.json, now.digest, actorId, period.id, period.notes),
      audit(env, actorId, 'fund_period_closed', { fund_id: fund.id, period_id: period.id, revision, digest: now.digest }));
    if (!written.changed) throw refuseWith(409, 'checklist_changed', 'The records changed after this page was read. Refresh, then try again.');
  } catch (error: any) {
    if (/UNIQUE/.test(String(error?.message))) throw refuseWith(409, 'checklist_changed', 'Another close of this period was saved first. Refresh, then try again.');
    throw error;
  }
  return { ...(await closeView(env, await latestClose(env, period.id)))!, created: true };
}

/** The accounts that prepared this close: they closed it, saved its draft, filed its records or recorded a mark the corrected close had not read. */
async function preparers(env: Env, entities: Entity[], period: PeriodRow, close: CloseRow): Promise<Set<number>> {
  const ids = new Set<number>([Number(close.closed_by)]);
  const corrects = correctsOf(period);
  const source = corrects === null ? null : await latestClose(env, corrects);
  const before = source?.status === 'issued' ? frozenFigures(source) : null;
  const add = async (sql: string, ...binds: unknown[]) => {
    const found = await env.DB.prepare(sql).bind(...binds).all<{ who: number | null }>();
    if (found.success !== true) throw new Error('Fund close read failed');
    for (const row of found.results || []) if (row.who !== null) ids.add(Number(row.who));
  };
  await add(`SELECT DISTINCT user_id AS who FROM activity_logs WHERE action = 'fund_report_draft_saved' AND CASE WHEN json_valid(details) THEN
     json_extract(details, '$.fund_id') = ? AND json_extract(details, '$.period') = ? END`, period.fund_id, period.period);
  for (const entity of entities) {
    await add('SELECT DISTINCT recorded_by AS who FROM fund_close_records WHERE fund_id = ? AND period_end <= ?', entity.id, period.period_end);
    await add(`SELECT DISTINCT v.recorded_by AS who FROM fund_position_valuations v JOIN portfolio_positions p ON p.id = v.position_id
       WHERE p.fund_id = ? AND v.valuation_date <= ? AND v.id > ?`, entity.id, period.period_end, before?.entities.find((e) => e.id === entity.id)?.high_water.price ?? 0);
  }
  return ids;
}

/** An Axal admin's review of a close. Never by anyone who prepared it. The route has already checked the role. */
export async function approveClose(env: Env, actorId: number, fund: any, entities: Entity[], period: PeriodRow, body: any) {
  const now = await fresh(env, entities, period, body?.digest);
  refuseHeld(now.holds);
  const close = await latestClose(env, period.id);
  if (!close || close.figures_sha256 !== now.digest) throw refuseWith(409, 'not_closed', 'Close the period on its current records before it is approved.');
  await refuseSecondCorrection(env, period);
  if (close.approved_by !== null) throw refuseWith(409, 'already_approved', 'This close is already approved.');
  if ((await preparers(env, entities, period, close)).has(actorId)) {
    throw refuseWith(403, 'preparer_cannot_approve', 'You prepared part of this close. Another Axal admin has to approve it.');
  }
  const written = await writeWithAudit(env,
    env.DB.prepare("UPDATE fund_period_closes SET approved_by = ?, approved_at = datetime('now') WHERE id = ? AND status = 'closed' AND approved_by IS NULL AND closed_by <> ? AND figures_sha256 = ?")
      .bind(actorId, close.id, actorId, now.digest),
    audit(env, actorId, 'fund_period_close_approved', { fund_id: fund.id, period_id: period.id, revision: close.revision, corrects_period_id: correctsOf(period), digest: now.digest }));
  if (!written.changed) throw refuseWith(409, 'checklist_changed', 'The close changed while it was being approved. Refresh, then try again.');
  return (await closeView(env, await latestClose(env, period.id)))!;
}

/** Issue the frozen close: one immutable statement per LP. No payment and no notice. */
export async function issueClose(env: Env, actorId: number, fund: any, entities: Entity[], period: PeriodRow, body: any) {
  const now = await fresh(env, entities, period, body?.digest);
  refuseHeld(now.holds);
  const close = await latestClose(env, period.id);
  if (!close || close.figures_sha256 !== now.digest) throw refuseWith(409, 'not_closed', 'Close the period on its current records before its statements are issued.');
  const corrects = correctsOf(period);
  if (corrects !== null && close.approved_by === null) throw refuseWith(409, 'approval_required', 'An Axal admin who did not prepare this correction has to approve it first.');
  const at = new Date().toISOString();
  const statements = frozenFigures(close).entities.flatMap((e) => e.statements);
  const inserts: D1PreparedStatement[] = [];
  for (const s of statements) {
    const json = JSON.stringify(s);
    inserts.push(env.DB.prepare(`INSERT INTO fund_close_statements (uid, close_id, fund_id, report_period_id, limited_partner_id, figures_json, figures_sha256, issued_at)
       SELECT ?, id, ?, report_period_id, ?, ?, ?, ? FROM fund_period_closes WHERE id = ? AND status = 'issued' AND issued_at = ?`)
      .bind(crypto.randomUUID(), s.fund.id, s.lp.id, json, await sha256Hex(json), at, close.id, at));
  }
  const results = await env.DB.batch([
    env.DB.prepare(`UPDATE fund_period_closes SET status = 'issued', issued_by = ?, issued_at = ?
       WHERE id = ? AND status = 'closed' AND figures_sha256 = ? AND (? IS NULL OR approved_by IS NOT NULL)
         AND NOT EXISTS (SELECT 1 FROM fund_period_closes n WHERE n.report_period_id = fund_period_closes.report_period_id AND n.revision > fund_period_closes.revision)
         AND EXISTS (SELECT 1 FROM fund_report_periods p WHERE p.id = fund_period_closes.report_period_id AND p.status = 'draft' AND p.notes IS ?)
         AND NOT EXISTS (SELECT 1 FROM fund_report_periods q WHERE q.fund_id = ? AND q.status = 'issued'
           AND CASE WHEN json_valid(q.notes) THEN json_extract(q.notes, '$._receipt.corrects_period_id') END = ?)`)
      .bind(actorId, at, close.id, now.digest, corrects, period.notes, period.fund_id, corrects),
    audit(env, actorId, 'fund_close_statements_issued', { fund_id: fund.id, period_id: period.id, revision: close.revision, corrects_period_id: corrects, statements: statements.length, digest: now.digest }),
    ...inserts,
    env.DB.prepare(`UPDATE fund_report_periods SET status = 'issued', issued_at = ?, issued_by = ?, updated_at = datetime('now')
       WHERE id = ? AND status = 'draft' AND EXISTS (SELECT 1 FROM fund_period_closes c WHERE c.id = ? AND c.status = 'issued' AND c.issued_at = ?)`)
      .bind(at, actorId, period.id, close.id, at),
  ]);
  if (results.some((r) => r.success !== true)) throw new Error('Fund close write failed');
  if (Number(results[0].meta.changes) !== 1) {
    await refuseSecondCorrection(env, period);
    throw refuseWith(409, 'checklist_changed', 'The close changed while it was being issued. Refresh, then try again.');
  }
  return { ...(await closeView(env, await latestClose(env, period.id)))!, statements: statements.length };
}

// ── The correction, as issued beside revised ─────────────────────────────────

/** The issued correction of a period, or else its newest draft one. */
async function correctionOf(env: Env, fundId: number, periodId: number): Promise<PeriodRow | null> {
  return await env.DB.prepare(`SELECT * FROM fund_report_periods WHERE fund_id = ? AND id <> ?
     AND CASE WHEN json_valid(notes) THEN json_extract(notes, '$._receipt.corrects_period_id') END = ?
     ORDER BY (status = 'issued') DESC, id DESC LIMIT 1`).bind(fundId, periodId, periodId).first<PeriodRow>() ?? null;
}

type Side = { period: { id: number; label: string; status: string; issued_at: string | null }; entities: EntityClose[]; state: 'superseded' | 'current' | 'issued' | 'draft'; held: number };
async function side(env: Env, entities: Entity[], period: PeriodRow, state: Side['state']): Promise<Side> {
  const close = await latestClose(env, period.id);
  const found = close?.status === 'issued' ? frozenFigures(close).entities : (await computeClose(env, entities, period)).figures.entities;
  return { period: { id: period.id, label: period.period, status: period.status, issued_at: period.issued_at }, entities: found, state, held: found.reduce((n, e) => n + e.holds.length, 0) };
}

export async function readCorrections(env: Env, entities: Entity[], period: PeriodRow) {
  const corrects = correctsOf(period);
  const revisedRow = corrects === null ? await correctionOf(env, period.fund_id, period.id) : period;
  if (!revisedRow) return { as_issued: null, revised: null, entities: [], history: [] };
  const originalRow = corrects === null ? period : await closePeriodRow(env, period.fund_id, corrects);
  if ((await latestClose(env, originalRow.id))?.status !== 'issued') return { as_issued: null, revised: null, entities: [], history: [] };
  const issued = revisedRow.status === 'issued';
  const before = await side(env, entities, originalRow, issued ? 'superseded' : 'issued');
  const after = await side(env, entities, revisedRow, issued ? 'current' : 'draft');
  const compared = after.entities.map((now) => {
    const was = before.entities.find((e) => e.id === now.id);
    const row = (key: string, label: string | null, unit: 'minor' | 'bps', a: number | null, b: number | null) => ({ key, label, unit, as_issued: a, revised: b, change: a === null || b === null ? null : b - a });
    const of = (e: EntityClose | undefined, key: string) => e?.calculations[key]?.value ?? null;
    const moved = now.positions.filter((p) => was?.positions.find((x) => x.id === p.id)?.value_minor !== p.value_minor)
      .map((p) => row(`position:${p.id}`, p.name, 'minor', was?.positions.find((x) => x.id === p.id)?.value_minor ?? null, p.value_minor));
    return { id: now.id, name: now.name, currency: now.currency, lps: now.statements.map((s) => ({ id: s.lp.id, name: s.lp.name })), rows: [
      row('nav', null, 'minor', of(was, 'nav'), of(now, 'nav')), ...moved,
      row('called', null, 'minor', of(was, 'called'), of(now, 'called')), row('distributed', null, 'minor', of(was, 'distributed'), of(now, 'distributed')),
      row('rvpi', null, 'bps', of(was, 'rvpi'), of(now, 'rvpi')), row('tvpi', null, 'bps', of(was, 'tvpi'), of(now, 'tvpi')), row('dpi', null, 'bps', of(was, 'dpi'), of(now, 'dpi')),
    ] };
  });
  const { entities: _a, ...as_issued } = before; const { entities: _b, ...revised } = after;
  return { as_issued, revised, entities: compared, history: await approvalHistory(env, entities, [originalRow, revisedRow], before.entities) };
}

/** What each account did, oldest first. The GP and the reviewer read it; no LP read returns it. */
async function approvalHistory(env: Env, entities: Entity[], periods: PeriodRow[], before: EntityClose[]) {
  type Event = { act: string; period: string; at: string; by: string | null; detail: string | null };
  const out: Event[] = [];
  const name = async (userId: number | null) => (userId === null ? null
    : effectiveDisplayName(await env.DB.prepare('SELECT name, display_name FROM users WHERE id = ?').bind(userId).first<any>()));
  const [original, revised] = periods;
  for (const p of periods) {
    const closes = await env.DB.prepare('SELECT * FROM fund_period_closes WHERE report_period_id = ? ORDER BY revision').bind(p.id).all<CloseRow>();
    if (closes.success !== true) throw new Error('Fund close read failed');
    for (const c of closes.results || []) {
      out.push({ act: 'closed', period: p.period, at: c.closed_at, by: await name(c.closed_by), detail: null });
      if (c.approved_at) out.push({ act: 'approved', period: p.period, at: c.approved_at, by: await name(c.approved_by), detail: null });
      if (c.issued_at) out.push({ act: 'issued', period: p.period, at: c.issued_at, by: await name(c.issued_by), detail: null });
    }
  }
  const drafts = await env.DB.prepare(`SELECT user_id, created_at FROM activity_logs WHERE action = 'fund_report_draft_saved' AND CASE WHEN json_valid(details) THEN
      json_extract(details, '$.fund_id') = ? AND json_extract(details, '$.period') = ? END ORDER BY id`).bind(revised.fund_id, revised.period).all<any>();
  for (const d of drafts.results || []) out.push({ act: 'draft_saved', period: revised.period, at: d.created_at, by: await name(d.user_id), detail: null });
  for (const entity of entities) {
    const marks = await env.DB.prepare(`SELECT v.recorded_by, v.created_at, COALESCE(pr.name, 'Position ' || p.id) AS position FROM fund_position_valuations v
        JOIN portfolio_positions p ON p.id = v.position_id LEFT JOIN projects pr ON pr.id = p.project_id
        WHERE p.fund_id = ? AND v.valuation_date <= ? AND v.id > ? ORDER BY v.id`)
      .bind(entity.id, original.period_end, before.find((e) => e.id === entity.id)?.high_water.price ?? 0).all<any>();
    for (const m of marks.results || []) out.push({ act: 'price_recorded', period: original.period, at: m.created_at, by: await name(m.recorded_by), detail: m.position });
  }
  const when = (at: string) => Date.parse(at.includes('T') ? at : `${at.replace(' ', 'T')}Z`);
  return out.map((e, i) => ({ e, i })).sort((a, b) => when(a.e.at) - when(b.e.at) || a.i - b.i).map(({ e }) => e);
}

// ── One LP's statements ──────────────────────────────────────────────────────

export type StatementVersion = { period_id: number; corrects_period_id: number | null; state: 'provisional' | 'issued' | 'current' | 'superseded'; issued_at: string | null; statement: LpStatement };

/** Every statement one LP row can read on one fund's periods: each issued one as it was issued, and a draft's provisional one. */
async function versionsFor(env: Env, entities: Entity[], periods: PeriodRow[], lpId: number): Promise<StatementVersion[]> {
  const superseded = new Set(periods.filter((p) => p.status === 'issued').map(correctsOf).filter((v): v is number => v !== null));
  const out: StatementVersion[] = [];
  for (const p of periods) {
    const corrects = correctsOf(p);
    if (p.status === 'issued') {
      const row = await env.DB.prepare('SELECT figures_json, issued_at FROM fund_close_statements WHERE report_period_id = ? AND limited_partner_id = ?').bind(p.id, lpId).first<any>();
      if (row) out.push({ period_id: p.id, corrects_period_id: corrects, state: superseded.has(p.id) ? 'superseded' : corrects === null ? 'issued' : 'current', issued_at: row.issued_at, statement: JSON.parse(row.figures_json) });
      continue;
    }
    const { figures } = await computeClose(env, entities, p);
    const statement = figures.entities.flatMap((e) => e.statements).find((s) => s.lp.id === lpId);
    if (statement) out.push({ period_id: p.id, corrects_period_id: corrects, state: 'provisional', issued_at: null, statement });
  }
  return out;
}

async function readablePeriods(env: Env, mainFundId: number): Promise<PeriodRow[]> {
  const found = await env.DB.prepare(`SELECT * FROM fund_report_periods WHERE fund_id = ? AND period_start IS NOT NULL AND period_end IS NOT NULL
     ORDER BY period_end DESC, id DESC LIMIT 12`).bind(mainFundId).all<PeriodRow>();
  if (found.success !== true) throw new Error('Fund close read failed');
  return found.results || [];
}

/** The GP's or reviewer's preview of exactly what one LP reads. */
export async function previewStatements(env: Env, entities: Entity[], lpId: number) {
  const lp = await env.DB.prepare('SELECT id, fund_id FROM limited_partners WHERE id = ?').bind(lpId).first<any>();
  if (!lp || !entities.some((e) => e.id === Number(lp.fund_id))) throw refuseWith(404, 'not_found', 'Fund or reporting period not found.');
  return versionsFor(env, entities, await readablePeriods(env, entities[0].id), lpId);
}

/** The caller's own LP rows in a rehearsal, through the LP register's self-view: an admin reads their own here too, never everyone's. */
async function ownRows(env: Env, user: any): Promise<Array<{ id: number; main_fund_id: number }>> {
  // A row reached by its email becomes the account's own, so the address never stays a standing grant.
  await claimLpRowsByEmail(env, Number(user.id), user.email);
  const own = await LPs.listByUser(env, user);
  if (own.success !== true) throw new Error('Fund close read failed');
  const mine = await env.DB.prepare(
    `SELECT lp.id, r.main_fund_id FROM json_each(?) own JOIN limited_partners lp ON lp.id = own.value
       JOIN fund_close_rehearsals r ON r.fund_id = lp.fund_id AND r.undone_at IS NULL ORDER BY lp.id LIMIT 20`,
  ).bind(JSON.stringify((own.results || []).map((r: any) => Number(r.id)))).all<{ id: number; main_fund_id: number }>();
  if (mine.success !== true) throw new Error('Fund close read failed');
  return mine.results || [];
}

export async function myStatements(env: Env, user: any): Promise<StatementVersion[]> {
  const out: StatementVersion[] = [];
  for (const row of await ownRows(env, user)) {
    const entities = await closeEntities(env, Number(row.main_fund_id));
    if (entities) out.push(...await versionsFor(env, entities, await readablePeriods(env, entities[0].id), Number(row.id)));
  }
  return out;
}

/** Whether the caller holds an LP row on the fund or one of its entities, so a refusal can say where their statement is. */
export async function isLpOfClose(env: Env, user: any, fundId: number): Promise<boolean> {
  return (await ownRows(env, user)).some((r) => Number(r.main_fund_id) === fundId);
}
export { closePeriodRow, closeEntities, readChecklist };
