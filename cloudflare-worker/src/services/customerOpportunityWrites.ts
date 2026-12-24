/**
 * D10640 (#10640): the writers of a venture's customer opportunities. Each records what a person says happened;
 * none sends a message, takes a payment or moves money. A change is one conditional write, so two people acting on
 * the same state leave one result, and a refused change leaves every row as it was.
 */
import type { Env } from '../types';
import { currencyCode } from '../../../frontend/src/lib/money.js';
import { calendarDay } from './growKpis';
import { addFeedback, logGrowWrite } from './growWriters';
import { newUid } from './raiseEvidenceShare';
import { DUTIES, team, type Duty, type Level, type Part } from './customerOpportunityAccess';
import { addMonths, today, type Held, type Opp, type Viewer } from './customerOpportunities';

export class OppRefused extends Error {
  status: number; code: string; sentence: string; field?: string;
  constructor(status: number, code: string, sentence: string, field?: string) { super(code); this.status = status; this.code = code; this.sentence = sentence; this.field = field; }
}
type Body = Record<string, unknown>;
const no = (status: number, code: string, sentence: string, field?: string): never => { throw new OppRefused(status, code, sentence, field); };
const now = () => new Date().toISOString();
const has = (b: Body, k: string) => Object.hasOwn(b, k);
function text(v: unknown, max: number, field: string, required: true): string;
function text(v: unknown, max: number, field: string, required?: false): string | null;
function text(v: unknown, max: number, field: string, required = false): string | null {
  if (v == null || v === '') return required ? no(400, 'field_required', 'Fill this in.', field) : null;
  if (typeof v !== 'string' || v.trim().length > max) return no(400, 'field_too_long', `Use up to ${max} characters.`, field);
  return v.trim() || (required ? no(400, 'field_required', 'Fill this in.', field) : null);
}
function day(v: unknown, field: string, required: true): string;
function day(v: unknown, field: string, required?: false): string | null;
function day(v: unknown, field: string, required = false): string | null {
  if (v == null || v === '') return required ? no(400, 'date_required', 'Choose a date.', field) : null;
  return calendarDay(v) ?? no(400, 'date_invalid', 'Use a real date, written year-month-day.', field);
}
/** A day something happened: tomorrow in UTC is still today somewhere, later is not recorded as done. */
const happened = (v: unknown, field: string): string => {
  const d = day(v, field, true);
  return d > new Date(Date.now() + 86_400_000).toISOString().slice(0, 10) ? no(400, 'date_ahead', 'Record it once it has happened.', field) : d;
};
const cents = (v: unknown, field: string, zero = false): number => typeof v === 'number' && Number.isSafeInteger(v) && v >= (zero ? 0 : 1) && v <= 1e13 ? v : no(400, 'amount_invalid', 'Enter an amount in whole cents.', field);
const money = (v: unknown): string => {
  const code = typeof v === 'string' ? currencyCode(v.trim().toUpperCase()) : null;
  return code ? String(code).toLowerCase() : no(400, 'currency_invalid', 'Choose a three-letter currency.', 'currency');
};
const changed = (r: D1Result) => Number(r.meta?.changes ?? 0) > 0;
const conflict = (e: unknown) => /UNIQUE constraint/i.test(String((e as Error)?.message));
const stale = () => no(409, 'opportunity_changed', 'This changed since you opened it. Reload it, then try again. Nothing was saved.');

/** The edit a writer needs, or a refusal that says whose it is. */
export function need(held: Held, part: Part, level: Level = 'edit'): void {
  if (held.access[part] === level) return;
  no(403, 'function_required', 'Your functions on this opportunity do not include this change. Its owner can grant one.');
}
const openOnly = (o: Opp) => o.closed_on ? no(409, 'opportunity_closed', 'This opportunity is closed. Record a renewal or reopen it first.') : undefined;
async function mate(env: Env, viewer: Viewer, raw: unknown, field: string): Promise<number> {
  const id = Number(raw);
  if (!(await team(env, viewer.venture.id)).some((m) => m.id === id)) no(400, 'person_not_on_team', 'Choose someone on this venture’s team.', field);
  return id;
}
const log = (env: Env, viewer: Viewer, uid: string, action: string, summary: string) =>
  logGrowWrite(env, viewer.venture.id, viewer.user.id, { module: 'revenue-and-traction', entityId: uid, action, summary });

/** One spelling per account and title, so case, spacing and punctuation do not make two of one opportunity. */
export const nameKey = (account: string, title: string) => [account, title].map((s) => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()).join('|').slice(0, 400);

type Fields = { account: string; title: string; source_ref: string | null; next_action: string | null; next_action_on: string | null; buyer_criterion: string | null; contact_uid: string | null };
async function fields(env: Env, pid: number, b: Body): Promise<Fields> {
  const contact = text(b.contact_uid, 80, 'contact_uid');
  if (contact && !await env.DB.prepare("SELECT 1 FROM contacts WHERE uid = ? AND project_id = ? AND audience = 'customer'").bind(contact, pid).first()) no(404, 'contact_not_found', 'No such customer in this venture.', 'contact_uid');
  const f = { account: text(b.account, 200, 'account', true), title: text(b.title, 200, 'title', true), source_ref: text(b.source_ref, 120, 'source_ref'),
    next_action: text(b.next_action, 280, 'next_action'), next_action_on: day(b.next_action_on, 'next_action_on'), buyer_criterion: text(b.buyer_criterion, 280, 'buyer_criterion'), contact_uid: contact };
  if (nameKey(f.account, f.title).split('|').some((x) => !x)) no(400, 'name_unreadable', 'Use letters or numbers in the account and the opportunity.', 'account');
  return f;
}
/** The rows of a new opportunity: whoever adds it owns it and holds all four functions, which they can hand out or give up. */
function insertRows(env: Env, viewer: Viewer, f: Fields, uid: string) {
  const at = now(); const me = viewer.user.id;
  return [env.DB.prepare(`INSERT INTO customer_opportunities (uid, project_id, contact_uid, account, title, source_ref, name_key, owner_user_id, next_action, next_action_on, buyer_criterion, created_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(uid, viewer.venture.id, f.contact_uid, f.account, f.title, f.source_ref, nameKey(f.account, f.title), me, f.next_action, f.next_action_on, f.buyer_criterion, me, at, at),
    ...DUTIES.map((d) => env.DB.prepare('INSERT INTO customer_opportunity_grants (opportunity_id, user_id, duty, granted_by, granted_at) SELECT id, ?, ?, ?, ? FROM customer_opportunities WHERE uid = ?').bind(me, d, me, at, uid))];
}
async function sameAs(env: Env, pid: number, f: Fields): Promise<Opp | null> {
  if (f.source_ref) {
    const byRef = await env.DB.prepare('SELECT * FROM customer_opportunities WHERE project_id = ? AND source_ref = ?').bind(pid, f.source_ref).first<Opp>();
    if (byRef) return byRef;
    // The same name under another source id is another opportunity; under none it is this one, not yet given its id.
    return env.DB.prepare('SELECT * FROM customer_opportunities WHERE project_id = ? AND name_key = ? AND source_ref IS NULL').bind(pid, nameKey(f.account, f.title)).first<Opp>();
  }
  const byName = (await env.DB.prepare('SELECT * FROM customer_opportunities WHERE project_id = ? AND name_key = ? LIMIT 2').bind(pid, nameKey(f.account, f.title)).all<Opp>()).results ?? [];
  if (byName.length > 1) no(409, 'match_unclear', 'Two opportunities have this name. Add the source id.', 'source_ref');
  return byName[0] ?? null;
}
const already = () => no(409, 'opportunity_exists', 'This opportunity is already recorded. Nothing was added.', 'title');

export async function addOpportunity(env: Env, viewer: Viewer, b: Body) {
  const f = await fields(env, viewer.venture.id, b);
  if (await sameAs(env, viewer.venture.id, f)) already();
  const uid = newUid();
  try { await env.DB.batch(insertRows(env, viewer, f, uid)); } catch (e) { if (conflict(e)) already(); throw e; }
  await log(env, viewer, uid, 'opportunity_added', 'Customer opportunity added');
  return { uid };
}

export const IMPORT_MAX = 200;
/**
 * A repeated row fills only what is still empty on the opportunity it matches, and only where the importer may
 * change it. Nothing a person recorded is overwritten, nothing closed is reopened, and no message is sent.
 */
export async function importOpportunities(env: Env, viewer: Viewer, b: Body, held: (uid: string) => Promise<Held | null>) {
  const rows = b.rows;
  if (!Array.isArray(rows) || !rows.length || rows.length > IMPORT_MAX) return no(400, 'rows_invalid', `Send 1 to ${IMPORT_MAX} rows.`, 'rows');
  const file = text(b.file_name, 160, 'file_name');
  let created = 0; let merged = 0; const refused: { row: number; code: string; message: string }[] = [];
  for (const [i, raw] of rows.entries()) {
    try {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) no(400, 'row_invalid', 'This row is not a set of fields.');
      const f = await fields(env, viewer.venture.id, raw as Body);
      let same = await sameAs(env, viewer.venture.id, f);
      if (!same) {
        const uid = newUid();
        try { await env.DB.batch(insertRows(env, viewer, f, uid)); created += 1; continue; } catch (e) {
          // Another import wrote the same row between the look and the write: it is a repeat now.
          if (!conflict(e)) throw e;
          same = await sameAs(env, viewer.venture.id, f);
          if (!same) throw e;
        }
      }
      const mine = await held(same.uid);
      if (mine?.access.next_action === 'edit' && !same.closed_on) {
        await env.DB.prepare(`UPDATE customer_opportunities SET source_ref = COALESCE(source_ref, ?1), contact_uid = COALESCE(contact_uid, ?2), next_action = COALESCE(next_action, ?3),
            next_action_on = COALESCE(next_action_on, ?4), buyer_criterion = COALESCE(buyer_criterion, ?5), revision = revision + 1, updated_at = ?6
          WHERE id = ?7 AND closed_on IS NULL AND ((source_ref IS NULL AND ?1 IS NOT NULL) OR (contact_uid IS NULL AND ?2 IS NOT NULL) OR (next_action IS NULL AND ?3 IS NOT NULL)
            OR (next_action_on IS NULL AND ?4 IS NOT NULL) OR (buyer_criterion IS NULL AND ?5 IS NOT NULL))`)
          .bind(f.source_ref, f.contact_uid, f.next_action, f.next_action_on, f.buyer_criterion, now(), same.id).run();
      }
      merged += 1;
    } catch (e) {
      if (!(e instanceof OppRefused)) throw e;
      refused.push({ row: i + 1, code: e.code, message: e.sentence });
    }
  }
  await env.DB.prepare('INSERT INTO customer_opportunity_imports (project_id, file_name, rows_read, rows_new, rows_merged, rows_refused, imported_by, imported_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(viewer.venture.id, file, rows.length, created, merged, refused.length, viewer.user.id, now()).run();
  await log(env, viewer, String(viewer.venture.id), 'opportunities_imported', `Customer opportunities imported: ${created} new, ${merged} matched`);
  return { rows_read: rows.length, rows_new: created, rows_merged: merged, refused, messages_sent: 0 };
}

/** Owner, next action, buyer criterion, its date, the renewal date, and whether it is qualified. */
export async function changeOpportunity(env: Env, viewer: Viewer, held: Held, b: Body) {
  const o = held.opp; openOnly(o);
  // The owner may hand the opportunity on; the rest is sales work.
  if (!has(b, 'owner_user_id') || Object.keys(b).some((k) => !['owner_user_id', 'revision', 'project'].includes(k))) need(held, 'next_action');
  if (has(b, 'owner_user_id') && !held.canGrant) no(403, 'owner_required', 'Only the owner of this opportunity or of the venture can change its owner.', 'owner_user_id');
  if (b.revision !== o.revision) stale();
  const next = {
    owner: has(b, 'owner_user_id') ? await mate(env, viewer, b.owner_user_id, 'owner_user_id') : o.owner_user_id,
    action: has(b, 'next_action') ? text(b.next_action, 280, 'next_action') : o.next_action,
    on: has(b, 'next_action_on') ? day(b.next_action_on, 'next_action_on') : o.next_action_on,
    criterion: has(b, 'buyer_criterion') ? text(b.buyer_criterion, 280, 'buyer_criterion') : o.buyer_criterion,
    renewal: has(b, 'renewal_due_on') ? day(b.renewal_due_on, 'renewal_due_on') : o.renewal_due_on,
    qualified: has(b, 'qualified') ? (b.qualified === true ? o.qualified_on ?? today() : null) : o.qualified_on,
  };
  if (next.qualified) {
    for (const [value, field, what] of [[next.owner, 'owner_user_id', 'an owner'], [next.action, 'next_action', 'a next action'], [next.on, 'next_action_on', 'a date for it'], [next.criterion, 'buyer_criterion', 'a buyer criterion']] as const) {
      if (!value) no(409, 'qualified_needs', `A qualified lead needs ${what}.`, field);
    }
  }
  if (!changed(await env.DB.prepare(`UPDATE customer_opportunities SET owner_user_id = ?, next_action = ?, next_action_on = ?, buyer_criterion = ?, renewal_due_on = ?, qualified_on = ?, revision = revision + 1, updated_at = ?
      WHERE id = ? AND revision = ? AND closed_on IS NULL`).bind(next.owner, next.action, next.on, next.criterion, next.renewal, next.qualified, now(), o.id, o.revision).run())) stale();
  await log(env, viewer, o.uid, 'opportunity_changed', 'Customer opportunity changed');
  return { uid: o.uid, revision: o.revision + 1 };
}

/** Lost before anything was signed. A signed customer is lost only through a renewal decision. */
export async function closeOpportunity(env: Env, viewer: Viewer, held: Held, b: Body) {
  need(held, 'renewal'); openOnly(held.opp);
  const reason = text(b.reason, 500, 'reason', true); const on = happened(b.on ?? today(), 'on');
  const [closed] = await env.DB.batch([
    env.DB.prepare(`UPDATE customer_opportunities SET closed_on = ?, closed_reason = ?, revision = revision + 1, updated_at = ? WHERE id = ? AND closed_on IS NULL AND revision = ?
      AND NOT EXISTS (SELECT 1 FROM customer_opportunity_proposals p WHERE p.opportunity_id = customer_opportunities.id AND p.state = 'signed')`).bind(on, reason, now(), held.opp.id, b.revision ?? null),
    env.DB.prepare(`UPDATE customer_opportunity_proposals SET state = 'withdrawn' WHERE opportunity_id = ?1 AND state IN ('draft', 'sent') AND EXISTS (SELECT 1 FROM customer_opportunities WHERE id = ?1 AND closed_on IS NOT NULL)`).bind(held.opp.id)]);
  if (!changed(closed)) {
    if (await env.DB.prepare("SELECT 1 FROM customer_opportunity_proposals WHERE opportunity_id = ? AND state = 'signed'").bind(held.opp.id).first()) no(409, 'signed_scope', 'This customer signed a proposal. Record a renewal decision instead.');
    stale();
  }
  await log(env, viewer, held.opp.uid, 'opportunity_lost', 'Customer opportunity recorded as lost');
  return { uid: held.opp.uid };
}
export async function reopenOpportunity(env: Env, viewer: Viewer, held: Held, b: Body) {
  need(held, 'renewal');
  // A lost customer comes back by a new decision, which keeps the earlier one.
  if (!changed(await env.DB.prepare(`UPDATE customer_opportunities SET closed_on = NULL, closed_reason = NULL, qualified_on = NULL, revision = revision + 1, updated_at = ?
      WHERE id = ? AND closed_on IS NOT NULL AND revision = ? AND NOT EXISTS (SELECT 1 FROM customer_opportunity_renewals r WHERE r.opportunity_id = customer_opportunities.id)`)
    .bind(now(), held.opp.id, b.revision ?? null).run())) no(409, 'reopen_refused', 'Only an opportunity lost before a renewal decision reopens here. Record a new decision instead.');
  await log(env, viewer, held.opp.uid, 'opportunity_reopened', 'Customer opportunity reopened');
  return { uid: held.opp.uid };
}

export async function setGrant(env: Env, viewer: Viewer, held: Held, b: Body) {
  if (!held.canGrant) no(403, 'owner_required', 'Only the owner of this opportunity or of the venture can grant functions.');
  const duty = DUTIES.find((d) => d === b.duty) as Duty | undefined;
  if (!duty) return no(400, 'function_invalid', 'Choose sales, delivery, support or finance.', 'duty');
  if (b.on !== true && b.on !== false) no(400, 'field_required', 'Say whether to grant or revoke.', 'on');
  const at = now();
  if (b.on === true) {
    const user = await mate(env, viewer, b.user_id, 'user_id');
    // A grant from before the person rejoined does not count, so it is closed and written again.
    await env.DB.batch([env.DB.prepare('UPDATE customer_opportunity_grants SET revoked_at = ?, revoked_by = ? WHERE opportunity_id = ? AND user_id = ? AND duty = ? AND revoked_at IS NULL').bind(at, viewer.user.id, held.opp.id, user, duty),
      env.DB.prepare('INSERT INTO customer_opportunity_grants (opportunity_id, user_id, duty, granted_by, granted_at) VALUES (?, ?, ?, ?, ?)').bind(held.opp.id, user, duty, viewer.user.id, at)]);
  } else await env.DB.prepare('UPDATE customer_opportunity_grants SET revoked_at = ?, revoked_by = ? WHERE opportunity_id = ? AND user_id = ? AND duty = ? AND revoked_at IS NULL').bind(at, viewer.user.id, held.opp.id, Number(b.user_id), duty).run();
  await log(env, viewer, held.opp.uid, b.on ? 'opportunity_function_granted' : 'opportunity_function_revoked', `${duty} ${b.on ? 'granted' : 'revoked'} on a customer opportunity`);
  return { uid: held.opp.uid };
}

/** A new version. `version` is the number the sender expects, so two people writing one leave one. */
export async function addProposal(env: Env, viewer: Viewer, held: Held, b: Body) {
  need(held, 'scope'); openOnly(held.opp);
  const price = cents(b.price_cents, 'price_cents', true); const currency = money(b.currency); const terms = text(b.terms, 4000, 'terms', true); const note = text(b.change_note, 500, 'change_note');
  const version = Number(b.version);
  if (version > 1 && !note) no(400, 'field_required', 'Say what changed from the last version.', 'change_note');
  let done = false;
  try {
    done = changed(await env.DB.prepare(`INSERT INTO customer_opportunity_proposals (opportunity_id, version, price_cents, currency, terms, change_note, created_by, created_at)
        SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8 WHERE ?2 = (SELECT COALESCE(MAX(version), 0) + 1 FROM customer_opportunity_proposals WHERE opportunity_id = ?1)`)
      .bind(held.opp.id, Number.isSafeInteger(version) ? version : 0, price, currency, terms, note, viewer.user.id, now()).run());
  } catch (e) { if (!conflict(e)) throw e; }
  if (!done) stale();
  await log(env, viewer, held.opp.uid, 'opportunity_proposal_drafted', `Proposal v${version} recorded`);
  return { uid: held.opp.uid, version };
}
/** Sent, signed or withdrawn, as it happened outside this app. Signing records scope and nothing else. */
export async function moveProposal(env: Env, viewer: Viewer, held: Held, rawVersion: string, b: Body) {
  need(held, 'scope'); openOnly(held.opp);
  const version = Number(rawVersion); const id = held.opp.id; const DB = env.DB;
  let done = false;
  if (b.state === 'sent') {
    const on = happened(b.on, 'on');
    const r = await DB.batch([DB.prepare(`UPDATE customer_opportunity_proposals SET state = 'sent', sent_on = ? WHERE opportunity_id = ? AND version = ? AND state = 'draft'`).bind(on, id, version),
      DB.prepare(`UPDATE customer_opportunity_proposals SET state = 'superseded' WHERE opportunity_id = ?1 AND version < ?2 AND state IN ('draft', 'sent')
        AND EXISTS (SELECT 1 FROM customer_opportunity_proposals n WHERE n.opportunity_id = ?1 AND n.version = ?2 AND n.state = 'sent')`).bind(id, version)]);
    done = changed(r[0]);
  } else if (b.state === 'signed') {
    const on = happened(b.on, 'on');
    // The version signed before it steps back in the same batch, so there is never a moment with two or none.
    const r = await DB.batch([DB.prepare(`UPDATE customer_opportunity_proposals SET state = 'superseded' WHERE opportunity_id = ?1 AND version <> ?2 AND state IN ('draft', 'sent', 'signed') AND version < ?2 AND EXISTS (SELECT 1 FROM customer_opportunity_proposals n WHERE n.opportunity_id = ?1 AND n.version = ?2 AND n.state = 'sent' AND n.sent_on <= ?3)`).bind(id, version, on),
      DB.prepare(`UPDATE customer_opportunity_proposals SET state = 'signed', signed_on = ?3 WHERE opportunity_id = ?1 AND version = ?2 AND state = 'sent' AND sent_on <= ?3`).bind(id, version, on)]);
    done = changed(r[1]);
  } else if (b.state === 'withdrawn') done = changed(await DB.prepare(`UPDATE customer_opportunity_proposals SET state = 'withdrawn' WHERE opportunity_id = ? AND version = ? AND state IN ('draft', 'sent')`).bind(id, version).run());
  else no(400, 'state_invalid', 'Choose sent, signed or withdrawn.', 'state');
  if (!done) no(409, 'proposal_changed', 'This version cannot move to that state now. A version is sent before it is signed, and a signed one is replaced only by signing another.');
  await log(env, viewer, held.opp.uid, `opportunity_proposal_${b.state}`, `Proposal v${version} recorded as ${b.state}`);
  return { uid: held.opp.uid, version };
}

export async function addDeliverable(env: Env, viewer: Viewer, held: Held, b: Body) {
  need(held, 'deliverables'); openOnly(held.opp);
  const title = text(b.title, 200, 'title', true); const who = await mate(env, viewer, b.deliverer_user_id, 'deliverer_user_id'); const due = day(b.due_on, 'due_on', true); const uid = newUid();
  if (!changed(await env.DB.prepare(`INSERT INTO customer_opportunity_deliverables (uid, opportunity_id, proposal_id, title, deliverer_user_id, due_on, created_by, created_at)
      SELECT ?, opportunity_id, id, ?, ?, ?, ?, ? FROM customer_opportunity_proposals WHERE opportunity_id = ? AND state = 'signed'`).bind(uid, title, who, due, viewer.user.id, now(), held.opp.id).run())) no(409, 'nothing_signed', 'Record a signed proposal first: deliverables come from what was signed.');
  await log(env, viewer, held.opp.uid, 'opportunity_deliverable_added', 'Deliverable recorded');
  return { uid };
}
async function deliverable(env: Env, held: Held, uid: string) {
  return await env.DB.prepare('SELECT id, title FROM customer_opportunity_deliverables WHERE uid = ? AND opportunity_id = ?').bind(uid, held.opp.id).first<{ id: number; title: string }>()
    ?? no(404, 'deliverable_not_found', 'No such deliverable on this opportunity.');
}
/** Sent, accepted or disputed. A disputed one is sent again before the buyer can accept it: a recovery plan never accepts it. */
export async function recordAcceptance(env: Env, viewer: Viewer, held: Held, uid: string, b: Body) {
  need(held, 'deliverables'); openOnly(held.opp);
  const d = await deliverable(env, held, uid);
  const kind = b.kind;
  if (kind !== 'sent' && kind !== 'accepted' && kind !== 'disputed') return no(400, 'state_invalid', 'Choose sent, accepted or disputed.', 'kind');
  const on = happened(b.on, 'on');
  const source = kind === 'sent' ? null : text(b.buyer_source, 200, 'buyer_source', true);
  const reason = kind === 'disputed' ? text(b.reason, 1000, 'reason', true) : null;
  const step = Number.isSafeInteger(b.step) ? Number(b.step) : 0;
  let done = false;
  try {
    done = changed(await env.DB.prepare(`INSERT INTO customer_opportunity_acceptance (deliverable_id, step, kind, reason, buyer_source, occurred_on, recorded_by, recorded_at)
        SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8 FROM (SELECT 1) one LEFT JOIN (SELECT step, kind, occurred_on FROM customer_opportunity_acceptance WHERE deliverable_id = ?1 ORDER BY step DESC LIMIT 1) l ON 1 = 1
        WHERE ?2 = COALESCE(l.step, 0) + 1 AND CASE ?3 WHEN 'sent' THEN COALESCE(l.kind, 'none') IN ('none', 'disputed') WHEN 'accepted' THEN l.kind = 'sent' ELSE l.kind IN ('sent', 'accepted') END
          AND (l.occurred_on IS NULL OR l.occurred_on <= ?6)`)
      .bind(d.id, step, kind, reason, source, on, viewer.user.id, now()).run());
  } catch (e) { if (!conflict(e)) throw e; }
  if (!done) no(409, 'acceptance_changed', 'This cannot follow what is recorded. Send it before the buyer answers, send a disputed one again before it is accepted, and keep the dates in order.');
  await log(env, viewer, held.opp.uid, `opportunity_deliverable_${kind}`, `Deliverable recorded as ${kind}`);
  return { uid, step };
}
/** The plan to put a disputed deliverable right. A refund here is a request: finance records the refund itself. */
export async function recordRecovery(env: Env, viewer: Viewer, held: Held, uid: string, b: Body) {
  need(held, 'recovery'); openOnly(held.opp);
  const d = await deliverable(env, held, uid);
  const remedy = b.remedy === 'credit' || b.remedy === 'refund' || b.remedy === 'none' ? b.remedy : no(400, 'remedy_invalid', 'Choose none, credit or refund.', 'remedy');
  const amount = remedy === 'none' ? null : cents(b.remedy_cents, 'remedy_cents');
  const row = await env.DB.prepare(`INSERT INTO customer_opportunity_recoveries (dispute_id, action, deliverer_user_id, resend_by, support_reason, remedy, remedy_cents, recorded_by, recorded_at)
      SELECT a.id, ?, ?, ?, ?, ?, ?, ?, ? FROM customer_opportunity_acceptance a WHERE a.deliverable_id = ? AND a.kind = 'disputed'
        AND a.step = (SELECT MAX(step) FROM customer_opportunity_acceptance WHERE deliverable_id = a.deliverable_id) RETURNING id`)
    .bind(text(b.action, 1000, 'action', true), await mate(env, viewer, b.deliverer_user_id, 'deliverer_user_id'), day(b.resend_by, 'resend_by', true), text(b.support_reason, 500, 'support_reason', true), remedy, amount, viewer.user.id, now(), d.id).first<{ id: number }>();
  if (!row) return no(409, 'not_disputed', 'This deliverable is not disputed now.');
  await log(env, viewer, held.opp.uid, 'opportunity_recovery_planned', 'Service recovery recorded');
  return { id: row.id };
}

export async function addInvoice(env: Env, viewer: Viewer, held: Held, b: Body) {
  need(held, 'collection');
  const reference = text(b.reference, 60, 'reference', true); const label = text(b.label, 200, 'label', true); const amount = cents(b.amount_cents, 'amount_cents'); const currency = money(b.currency);
  const issued = happened(b.issued_on, 'issued_on'); const due = day(b.due_on, 'due_on', true);
  if (due < issued) no(400, 'date_order', 'It is due on or after the day it was issued.', 'due_on');
  const d = b.deliverable_uid ? await deliverable(env, held, String(b.deliverable_uid)) : null;
  const signed = await env.DB.prepare("SELECT currency FROM customer_opportunity_proposals WHERE opportunity_id = ? AND state = 'signed'").bind(held.opp.id).first<{ currency: string }>();
  if (!signed) return no(409, 'nothing_signed', 'Record a signed proposal first: an invoice bills what was signed.');
  if (signed.currency !== currency) no(400, 'currency_differs', `The signed proposal is in ${signed.currency.toUpperCase()}.`, 'currency');
  const uid = newUid();
  try {
    await env.DB.prepare('INSERT INTO customer_opportunity_invoices (uid, opportunity_id, deliverable_id, reference, label, amount_cents, currency, issued_on, due_on, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(uid, held.opp.id, d?.id ?? null, reference, label, amount, currency, issued, due, viewer.user.id, now()).run();
  } catch (e) { if (conflict(e)) no(409, 'invoice_exists', 'An invoice with this number is already recorded. Nothing was added.', 'reference'); throw e; }
  await log(env, viewer, held.opp.uid, 'opportunity_invoice_recorded', 'Customer invoice recorded');
  return { uid };
}
/**
 * One payment, refund or void, as it happened elsewhere. The key names the event: a repeat answers what is on record
 * and adds nothing. Payments are capped by the invoice before refunds are taken off, so a payment event that arrives
 * late or twice cannot refill what was refunded.
 */
export async function recordMoney(env: Env, viewer: Viewer, held: Held, uid: string, b: Body) {
  need(held, 'collection');
  const invoice = await env.DB.prepare('SELECT id FROM customer_opportunity_invoices WHERE uid = ? AND opportunity_id = ?').bind(uid, held.opp.id).first<{ id: number }>() ?? no(404, 'invoice_not_found', 'No such invoice on this opportunity.');
  const kind = b.kind === 'paid' || b.kind === 'refunded' || b.kind === 'voided' ? b.kind : no(400, 'state_invalid', 'Choose paid, refunded or voided.', 'kind');
  const key = typeof b.event_key === 'string' && /^[\w.:-]{8,120}$/.test(b.event_key) ? b.event_key : no(400, 'event_key_invalid', 'Name this event with 8 to 120 letters, numbers or dashes.', 'event_key');
  const amount = kind === 'voided' ? 0 : cents(b.amount_cents, 'amount_cents'); const on = happened(b.on, 'on');
  const before = () => env.DB.prepare('SELECT id, kind, amount_cents, occurred_on FROM customer_opportunity_invoice_events WHERE invoice_id = ? AND event_key = ?').bind(invoice.id, key).first<{ id: number; kind: string; amount_cents: number; occurred_on: string }>();
  const repeat = async () => {
    const was = await before(); if (!was) return null;
    if (was.kind !== kind || was.amount_cents !== amount || was.occurred_on !== on) no(409, 'event_key_used', 'This event is already recorded with other details. Nothing was changed.', 'event_key');
    return { id: was.id, repeated: true };
  };
  const known = await repeat(); if (known) return known;
  let recovery: number | null = null;
  if (b.recovery_id != null) {
    if (kind !== 'refunded') no(400, 'recovery_invalid', 'Only a refund names a recovery.', 'recovery_id');
    const r = await env.DB.prepare(`SELECT r.id FROM customer_opportunity_recoveries r JOIN customer_opportunity_acceptance a ON a.id = r.dispute_id JOIN customer_opportunity_deliverables d ON d.id = a.deliverable_id
        WHERE r.id = ? AND d.opportunity_id = ? AND r.remedy = 'refund'`).bind(Number(b.recovery_id), held.opp.id).first<{ id: number }>();
    recovery = r?.id ?? no(404, 'recovery_not_found', 'No refund was asked for by that recovery.', 'recovery_id');
  }
  let id: number | null = null;
  try {
    id = (await env.DB.prepare(`INSERT INTO customer_opportunity_invoice_events (invoice_id, event_key, kind, amount_cents, recovery_id, occurred_on, recorded_by, recorded_at)
        SELECT i.id, ?2, ?3, ?4, ?5, ?6, ?7, ?8 FROM customer_opportunity_invoices i
        JOIN (SELECT COALESCE(SUM(CASE kind WHEN 'paid' THEN amount_cents END), 0) AS paid, COALESCE(SUM(CASE kind WHEN 'refunded' THEN amount_cents END), 0) AS refunded, COALESCE(SUM(kind = 'voided'), 0) AS voids
          FROM customer_opportunity_invoice_events WHERE invoice_id = ?1) t ON t.voids = 0
        WHERE i.id = ?1 AND CASE ?3 WHEN 'paid' THEN t.paid + ?4 <= i.amount_cents WHEN 'refunded' THEN t.refunded + ?4 <= t.paid ELSE t.paid = t.refunded END RETURNING id`)
      .bind(invoice.id, key, kind, amount, recovery, on, viewer.user.id, now()).first<{ id: number }>())?.id ?? null;
  } catch (e) { if (!conflict(e)) throw e; const raced = await repeat(); if (raced) return raced; }
  if (id == null) no(409, 'money_refused', kind === 'paid' ? 'That is more than this invoice still asks for. Nothing was recorded.' : kind === 'refunded' ? 'That is more than was collected on this invoice. Nothing was recorded.' : 'An invoice with money still collected on it is refunded before it is voided. Nothing was recorded.', 'amount_cents');
  await log(env, viewer, held.opp.uid, `opportunity_invoice_${kind}`, `Customer invoice event recorded: ${kind}`);
  return { id, repeated: false };
}

/** Another recorded decision, never inferred from delivery, payment or a signature. Earlier ones are kept. */
export async function recordRenewal(env: Env, viewer: Viewer, held: Held, b: Body) {
  need(held, 'renewal');
  const o = held.opp; const DB = env.DB;
  const decision = b.decision === 'renew' || b.decision === 'not_renewing' || b.decision === 'decide_later' ? b.decision : no(400, 'decision_invalid', 'Choose renew, not renewing or decide later.', 'decision');
  const step = Number.isSafeInteger(b.step) ? Number(b.step) : 0; const at = now(); const on = happened(b.on ?? today(), 'on');
  const renew = decision === 'renew';
  const term = renew ? (Number.isSafeInteger(b.term_months) && Number(b.term_months) >= 1 && Number(b.term_months) <= 120 ? Number(b.term_months) : no(400, 'term_invalid', 'Enter a term of 1 to 120 months.', 'term_months')) : null;
  const amount = renew ? cents(b.amount_cents, 'amount_cents') : null; const currency = renew ? money(b.currency) : null; const starts = renew ? day(b.starts_on, 'starts_on', true) : null;
  const reason = decision === 'not_renewing' ? text(b.reason, 500, 'reason', true) : text(b.reason, 500, 'reason');
  const later = decision === 'decide_later' ? day(b.next_decision_on, 'next_decision_on', true) : null;
  if (later && later <= on) no(400, 'date_order', 'Choose a day after this decision.', 'next_decision_on');
  let done = false;
  try {
    const r = await DB.batch([
      DB.prepare(`INSERT INTO customer_opportunity_renewals (opportunity_id, step, decision, reason, note, term_months, amount_cents, currency, starts_on, next_decision_on, decided_on, recorded_by, recorded_at)
        SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13 WHERE ?2 = (SELECT COALESCE(MAX(step), 0) + 1 FROM customer_opportunity_renewals WHERE opportunity_id = ?1)
          AND EXISTS (SELECT 1 FROM customer_opportunity_proposals WHERE opportunity_id = ?1 AND state = 'signed')`)
        .bind(o.id, step, decision, reason, text(b.note, 1000, 'note'), term, amount, currency, starts, later, on, viewer.user.id, at),
      // The second write asks whether this decision landed, by its own step and time.
      DB.prepare(`UPDATE customer_opportunities SET renewal_due_on = ?5, closed_on = ?6, closed_reason = ?7, revision = revision + 1, updated_at = ?3 WHERE id = ?1
          AND EXISTS (SELECT 1 FROM customer_opportunity_renewals r WHERE r.opportunity_id = ?1 AND r.step = ?2 AND r.recorded_at = ?3 AND r.recorded_by = ?4)`)
        .bind(o.id, step, at, viewer.user.id, renew ? addMonths(starts!, term!) : later, decision === 'not_renewing' ? on : null, decision === 'not_renewing' ? reason : null)]);
    done = changed(r[0]);
  } catch (e) { if (!conflict(e)) throw e; }
  if (!done) {
    if (!await DB.prepare("SELECT 1 FROM customer_opportunity_proposals WHERE opportunity_id = ? AND state = 'signed'").bind(o.id).first()) no(409, 'nothing_signed', 'There is no signed scope to renew. Record it as lost instead.');
    stale();
  }
  await log(env, viewer, o.uid, 'opportunity_renewal_decided', `Renewal decision recorded: ${decision.replace('_', ' ')}`);
  return { uid: o.uid, step };
}

/** Contact details and amounts never go into a review, so a reason that holds one is refused rather than cut. */
const carriesPrivate = (s: string) => /[^\s@]+@[^\s@]+/.test(s) || /\d{6,}/.test(s.replace(/[\s().-]/g, '')) || /[$€£¥]\s*\d|\d[\d,.]*\s*(usd|eur|gbp|dollars|euros|pounds)\b/i.test(s);
/** A Grow feedback item from a dispute or a lost customer: the reason, the deliverable's title and the buyer criterion only. */
export async function openReview(env: Env, viewer: Viewer, held: Held, b: Body) {
  need(held, 'review');
  const o = held.opp; let subject: string; let lines: (string | null)[];
  if (b.deliverable_uid) {
    const d = await deliverable(env, held, String(b.deliverable_uid));
    const dispute = await env.DB.prepare("SELECT id, reason FROM customer_opportunity_acceptance WHERE deliverable_id = ? AND kind = 'disputed' ORDER BY step DESC LIMIT 1").bind(d.id).first<{ id: number; reason: string }>();
    if (!dispute) return no(409, 'not_disputed', 'This deliverable was not disputed.');
    subject = `dispute:${dispute.id}`; lines = [`Disputed: ${d.title}`, `Reason: ${dispute.reason}`];
  } else {
    if (!o.closed_on || !o.closed_reason) return no(409, 'not_lost', 'This customer is not recorded as lost.');
    // The reason behind a lost customer belongs to the renewal state.
    if (!held.access.renewal) need(held, 'renewal');
    subject = `lost:${o.closed_on}`; lines = ['Lost customer', `Reason: ${o.closed_reason}`];
  }
  if (o.buyer_criterion && held.access.next_action) lines.push(`Buyer criterion: ${o.buyer_criterion}`);
  const body = lines.filter(Boolean).join('\n');
  if (carriesPrivate(body)) no(409, 'review_private', 'The reason, title or buyer criterion holds a contact detail or an amount. A product review cannot carry one. Nothing was opened.');
  // Taking the subject first makes a second press find the first one's review.
  const at = now();
  const mine = await env.DB.prepare('INSERT INTO customer_opportunity_reviews (opportunity_id, subject, opened_by, opened_at) VALUES (?, ?, ?, ?) ON CONFLICT (opportunity_id, subject) DO NOTHING RETURNING id').bind(o.id, subject, viewer.user.id, at).first<{ id: number }>();
  if (!mine) {
    const was = await env.DB.prepare('SELECT feedback_uid FROM customer_opportunity_reviews WHERE opportunity_id = ? AND subject = ?').bind(o.id, subject).first<{ feedback_uid: string | null }>();
    return { feedback_uid: was?.feedback_uid ?? null, repeated: true };
  }
  try {
    const { uid } = await addFeedback(env, viewer.venture.id, viewer.user, { body, source: 'customer', theme: 'Customer opportunities' });
    await env.DB.prepare('UPDATE customer_opportunity_reviews SET feedback_uid = ? WHERE id = ?').bind(uid, mine.id).run();
    return { feedback_uid: uid, repeated: false };
  } catch (e) { await env.DB.prepare('DELETE FROM customer_opportunity_reviews WHERE id = ? AND feedback_uid IS NULL').bind(mine.id).run(); throw e; }
}
