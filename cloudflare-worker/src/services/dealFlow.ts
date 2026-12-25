/**
 * D1238 (#3251, part 2 of #2423) — an investor firm's own deal flow
 * (migration 618): its stage per deal, its owner, how it entered, its pass,
 * its events, and the New for you inbox of deals not yet in it.
 *
 * WHOSE FLOW. A firm's (`c:<company_id>`, every seat linked to the company)
 * when the investor has one selected, else the investor's own
 * (`u:<user_id>`). Another firm's rows are never read or written.
 *
 * WHAT IT NEVER DOES:
 *   · write `deals.status`: an investor's pass is theirs alone, and the round
 *     stays open for every other investor;
 *   · grant a deal read: `can_open` follows the shared deal audience;
 *   · move to Closing without a commitment.
 *
 * D6147 (#6147): New for you's `thesis` source lists open rounds whose fit to
 * the investor's own thesis (D1239's scorer, `computeThesisFit`) is High.
 */
import type { Env, User } from '../types';
import { PASS_REASON_KEYS, PASS_TAXONOMY } from './dealPassTaxonomy';
import { dealAudience, dealAudiences } from './dealAccess';
import { notifyInvitationAnswer } from './dealInvitationAnswer';
import { dealOfferedTo, dealsUnlistedTo, invitedReleasesNotFor, termsWithheldFrom } from './dealDiscovery';
import { computeThesisFit, readFitGeographies, readThesis, thesisIsSet } from './thesisFit';

export const STAGES = ['sourcing', 'screening', 'diligence', 'commit', 'closing', 'passed'] as const;
export type Stage = typeof STAGES[number];
export const VIA = ['invited', 'requested', 'committed', 'added', 'thesis', 'introduction', 'syndicate', 'watchlist'] as const;
export type Via = typeof VIA[number];
export const PASS_REASONS = PASS_REASON_KEYS as readonly string[];
export const NOTE_MAX = 2000;
export const DISMISS_MAX = 500;
/**
 * D6148: a new round on a passed venture is not detected. A deal row records
 * no round of its own (no round name or number), and a second deal on the
 * same venture can be a CRM import or a refiled application, so nothing here
 * can tell a new round from either.
 */
export const NEXT_ROUND_REASON = 'A new round on a venture you passed is not detected: a deal records no round of its own. A pass marked Next round does not come back here by itself.';
/** Today as YYYY-MM-DD in UTC, the form `revisit_at` is stored in. */
const todayUtc = () => new Date().toISOString().slice(0, 10);
/**
 * D6147: a thesis match is a High fit, its fit score (D1239) at or above this
 * (the owner's call on #6147). D1239's High band starts at 0.70; the fit score
 * is the percentage of comparable criteria that match.
 */
export const THESIS_HIGH_FIT = 70;
/** At most this many matches are listed, newest round first. The response states it. */
export const THESIS_MATCH_CAP = 20;
/** The newest open rounds compared on one read: one bounded statement, never one per deal. */
export const THESIS_SCAN = 200;
/** A round is open while the studio raises it: `deals.status = 'active'`. */
const OPEN_ROUND = 'active';
export const THESIS_NOT_SET = 'No thesis is set. Set your thesis so matches reach you here.';
export const THESIS_UNREADABLE = 'Matches to your thesis could not be read. That is not the same as none.';

export class FlowError extends Error {
  status: 400 | 403 | 404 | 409 | 422 | 503;
  code: string;
  sentence: string;
  constructor(code: string, status: FlowError['status'], sentence: string) {
    super(code); this.code = code; this.status = status; this.sentence = sentence;
  }
}

export type Scope = { key: string; companyId: number | null; user: User };
export function scopeFor(user: User, companyId: number | null): Scope {
  return { key: companyId != null ? 'c:' + companyId : 'u:' + user.id, companyId, user };
}

const DAY = 86_400_000;
const utc = (s: unknown) => {
  if (!s) return null;
  const raw = String(s);
  const t = Date.parse(raw.includes('T') ? raw : raw.replace(' ', 'T') + 'Z');
  return Number.isFinite(t) ? t : null;
};
export function daysIn(since: unknown, nowMs: number): number | null {
  const t = utc(since);
  return t == null ? null : Math.max(0, Math.floor((nowMs - t) / DAY));
}
const validDate = (v: unknown): v is string => {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(v + 'T00:00:00Z');
  return !Number.isNaN(d.valueOf()) && d.toISOString().slice(0, 10) === v;
};
const textOrNull = (v: unknown, max: number, code: string) => {
  if (v == null || v === '') return null;
  if (typeof v !== 'string' || v.length > max) throw new FlowError(code, 400, `Keep it to ${max.toLocaleString('en-US')} characters.`);
  return v.trim() || null;
};

/** A deal an investor can add: it exists and its venture is not deleted. */
async function liveDeal(env: Env, user: User, dealId: number) {
  const row = await env.DB.prepare('SELECT d.id FROM deals d JOIN projects p ON p.id = d.project_id WHERE d.id = ? AND p.deleted_at IS NULL')
    .bind(dealId).first<{ id: number }>();
  if (!row) throw new FlowError('deal_not_found', 404, 'No deal has that number.');
  // D5454: a deal that is not listed is answered as one that does not exist. D5458 part 6: listed to this caller.
  if (!(await dealOfferedTo(env, user, dealId))) throw new FlowError('deal_not_found', 404, 'No deal has that number.');
}

/** Closing follows a commitment: this investor's, or a seat's in the same firm, not withdrawn. */
export async function hasCommitment(env: Env, scope: Scope, dealId: number): Promise<boolean> {
  const row = await env.DB.prepare(
    "SELECT 1 AS ok FROM commitments WHERE deal_id = ? AND status <> 'withdrawn' AND (investor_user_id = ? OR (? IS NOT NULL AND company_id = ?)) LIMIT 1",
  ).bind(dealId, scope.user.id, scope.companyId, scope.companyId).first();
  return !!row;
}

/** A firm's active investor seats: who can own its deals. */
const SEATS = "SELECT u.id, u.name FROM user_company_links l JOIN users u ON u.id = l.user_id WHERE l.company_id = ? AND u.role = 'investor' AND u.is_active = 1";

/**
 * An owner is this investor, or an active investor seat linked to the same firm.
 * D6145 (#6145): a change (`clearable`) takes an explicit `null` as Unassigned,
 * in a firm's flow only; an add with no owner, or `null`, is still the caller's.
 */
async function validOwner(env: Env, scope: Scope, ownerId: unknown, clearable = false): Promise<number | null> {
  if (ownerId === null && clearable) {
    if (scope.companyId == null) throw new FlowError('invalid_owner', 400, 'Only you can own a deal in your own flow.');
    return null;
  }
  if (ownerId == null) return scope.user.id;
  if (!Number.isSafeInteger(ownerId) || Number(ownerId) <= 0) throw new FlowError('invalid_owner', 400, 'Choose someone from your firm.');
  if (ownerId === scope.user.id) return scope.user.id;
  if (scope.companyId == null) throw new FlowError('invalid_owner', 400, 'Only you can own a deal in your own flow.');
  const seat = await env.DB.prepare(SEATS + ' AND l.user_id = ?').bind(scope.companyId, ownerId).first();
  if (!seat) throw new FlowError('invalid_owner', 400, 'Choose someone from your firm.');
  return Number(ownerId);
}

/**
 * D6145 (#6145): who a deal in this flow can be given to, the people
 * `validOwner` accepts. A firm's: its active investor seats, the caller first.
 * With no firm: the caller alone, and `can_unassign` false. Names only, never
 * an email.
 */
export async function flowOwners(env: Env, scope: Scope) {
  const you = { user_id: scope.user.id, name: scope.user.name ?? null, you: true };
  if (scope.companyId == null) return { scope: 'you' as const, can_unassign: false, owners: [you] };
  const rows = await env.DB.prepare(SEATS + ' ORDER BY u.name COLLATE NOCASE, u.id').bind(scope.companyId).all<{ id: number; name: string | null }>();
  const others = (rows.results || []).filter((r) => Number(r.id) !== scope.user.id).map((r) => ({ user_id: Number(r.id), name: r.name ?? null, you: false }));
  return { scope: 'firm' as const, can_unassign: true, owners: [you, ...others] };
}

const ROW_SELECT = `SELECT f.uid, f.deal_id, f.stage, f.owner_user_id, o.name AS owner_name, f.entered_via, f.entered_at,
    f.stage_changed_at, f.pass_reason, f.passed_at, f.revisit, f.revisit_at, f.note,
    d.status AS round_status, d.amount, d.target_raise, p.name AS project_name, p.sector AS sector,
    p.founder_id, p.deleted_at, mi.status AS my_invitation
  FROM deal_flow_entries f JOIN deals d ON d.id = f.deal_id JOIN projects p ON p.id = d.project_id LEFT JOIN users o ON o.id = f.owner_user_id
  LEFT JOIN deal_invitations mi ON mi.deal_id = f.deal_id AND mi.investor_user_id = ?`;

function shape(r: any, nowMs: number, canOpen: boolean, withheld: boolean) {
  // D5458 part 7: the round's size is a term; before the venture's NDA it is withheld, and said to be.
  const ask = withheld ? null : r.target_raise ?? r.amount;
  return {
    uid: r.uid, deal_id: Number(r.deal_id), venture: r.project_name ?? null, sector: r.sector ?? null,
    round_status: r.round_status, stage: r.stage,
    owner: r.owner_user_id == null ? null : { user_id: Number(r.owner_user_id), name: r.owner_name ?? null },
    entered_via: r.entered_via, entered_at: r.entered_at, stage_changed_at: r.stage_changed_at,
    days_in_stage: daysIn(r.stage_changed_at, nowMs),
    ask: ask == null || !Number.isFinite(Number(ask)) ? null : Number(ask),
    ...(withheld ? { nda_required: true } : {}),
    pass: r.stage === 'passed' ? { reason: r.pass_reason, passed_at: r.passed_at, revisit: r.revisit ?? null, revisit_at: r.revisit_at ?? null } : null,
    note: r.note ?? null,
    // D6425: the viewer's own invitation to this deal ('invited', 'interested', 'passed'), or null. A pass answers
    // one that is not yet 'passed', so the Pass dialog says the studio is told only when it is.
    my_invitation: r.my_invitation ?? null,
    // A door only where DEAL's rule holds; a flow row never opens a deal by itself.
    can_open: canOpen,
  };
}

/**
 * D5458 part 6: a firm's flow is read by every seat, so a release to an invited audience is left out for a seat that is
 * not on it. An investor's own flow keeps what they put there.
 */
async function shownToCaller<T extends { deal_id: unknown; founder_id?: unknown }>(env: Env, scope: Scope, rows: T[]): Promise<T[]> {
  if (scope.companyId == null || !rows.length) return rows;
  const hidden = await invitedReleasesNotFor(env, scope.user, rows.map((r) => ({ id: Number(r.deal_id), founder_id: r.founder_id == null ? null : Number(r.founder_id) })));
  return rows.filter((r) => !hidden.has(Number(r.deal_id)));
}

/** The flow, every stage, newest move first. */
export async function readFlow(env: Env, scope: Scope, nowMs = Date.now()) {
  const rows = await env.DB.prepare(ROW_SELECT + ' WHERE f.scope_key = ? AND p.deleted_at IS NULL ORDER BY f.stage_changed_at DESC, f.id DESC')
    .bind(scope.user.id, scope.key).all<any>();
  const candidates = await shownToCaller(env, scope, rows.results || []);
  const audiences = await dealAudiences(env, scope.user, candidates.map((r) => ({ id: Number(r.deal_id), founder_id: r.founder_id })));
  const withheld = await termsWithheldFrom(env, scope.user, candidates.map((r) => ({ id: Number(r.deal_id), founder_id: r.founder_id })));
  const items = candidates.map((r) => shape(r, nowMs, (audiences.get(Number(r.deal_id)) ?? 'none') !== 'none', withheld.has(Number(r.deal_id))));
  const by_stage = Object.fromEntries(STAGES.map((s) => [s, items.filter((i) => i.stage === s).length]));
  return { scope: scope.companyId != null ? 'firm' : 'you', items, by_stage };
}

async function readOne(env: Env, scope: Scope, dealId: number, nowMs = Date.now()) {
  const r = await env.DB.prepare(ROW_SELECT + ' WHERE f.scope_key = ? AND f.deal_id = ?')
    .bind(scope.user.id, scope.key, dealId).first<any>();
  if (!r) throw new FlowError('not_in_flow', 404, 'This deal is not in your deal flow.');
  const canOpen = r.deleted_at == null && await dealAudience(env, scope.user, dealId, r.founder_id) !== 'none';
  const withheld = await termsWithheldFrom(env, scope.user, [{ id: dealId, founder_id: r.founder_id }]);
  return shape(r, nowMs, canOpen, withheld.has(dealId));
}

type Entry = { id: number; uid: string; stage: Stage; stage_changed_at: string | null };
async function entryOf(env: Env, scope: Scope, dealId: number) {
  const entry = await env.DB.prepare(`SELECT f.id, f.uid, f.stage, f.stage_changed_at, f.deal_id, p.founder_id FROM deal_flow_entries f
      LEFT JOIN deals d ON d.id = f.deal_id LEFT JOIN projects p ON p.id = d.project_id WHERE f.scope_key = ? AND f.deal_id = ?`).bind(scope.key, dealId)
    .first<Entry & { deal_id: number; founder_id: number | null }>();
  return entry && (await shownToCaller(env, scope, [entry])).length ? entry as Entry : null;
}

/**
 * D4632: a row's version is its stage and when it entered it. Every statement
 * of a write that moves the row, its history included, carries this guard and
 * runs BEFORE the stage changes, so all of them read the same version: a move
 * that landed meanwhile leaves every one of them with nothing to change.
 */
const GUARD = ' AND stage = ? AND stage_changed_at IS ?';
/** An add writes its row only while the deal is not in this flow. */
const NOT_IN_FLOW = ' WHERE NOT EXISTS (SELECT 1 FROM deal_flow_entries WHERE scope_key = ? AND deal_id = ?)';
const guardBinds = (e: Entry) => [e.stage, e.stage_changed_at];

/** A history row for the entry `uid` names, under the version guard when one is given. */
const event = (env: Env, scope: Scope, dealId: number, uid: string, kind: string, from: string | null, to: string | null, reason: string | null = null, guard: Entry | null = null) =>
  env.DB.prepare(`INSERT INTO deal_flow_events (entry_id, scope_key, deal_id, actor_user_id, kind, from_stage, to_stage, pass_reason)
    SELECT id, ?, ?, ?, ?, ?, ?, ? FROM deal_flow_entries WHERE uid = ? AND scope_key = ? AND deal_id = ?` + (guard ? GUARD : ''))
    .bind(scope.key, dealId, scope.user.id, kind, from, to, reason, uid, scope.key, dealId, ...(guard ? guardBinds(guard) : []));

/** Adds a deal. `via_key` is a New for you item; its source says how it entered. */
export async function addToFlow(env: Env, scope: Scope, input: Record<string, unknown>) {
  const dealId = Number(input.deal_id);
  if (!Number.isSafeInteger(dealId) || dealId <= 0) throw new FlowError('invalid_deal', 400, 'Choose a deal.');
  await liveDeal(env, scope.user, dealId);
  const stage = (input.stage ?? 'sourcing') as Stage;
  if (!STAGES.includes(stage)) throw new FlowError('invalid_stage', 400, 'Choose one of the stages.');
  if (stage === 'passed') throw new FlowError('use_pass', 400, 'Pass with its reason instead.');
  if (stage === 'closing' && !(await hasCommitment(env, scope, dealId))) throw new FlowError('closing_needs_commitment', 409, 'Closing follows a commitment. Commit on the deal page first.');
  let via: Via = 'added';
  if (input.via_key != null) {
    const item = (await inboxItems(env, scope)).items.find((i) => i.key === input.via_key && i.deal_id === dealId);
    if (!item) throw new FlowError('inbox_item_not_found', 404, 'That item is no longer new for you.');
    via = item.entered_via;
  }
  const owner = await validOwner(env, scope, input.owner_user_id);
  if (await entryOf(env, scope, dealId)) throw new FlowError('already_in_flow', 409, 'This deal is already in your deal flow.');
  // D4632: a second add in flight (a double click, a retry) writes nothing:
  // the row is skipped when one exists, and the history names this row's own
  // uid, so it cannot attach to the other add's row.
  const uid = crypto.randomUUID();
  const results = await env.DB.batch([
    env.DB.prepare(`INSERT INTO deal_flow_entries (uid, scope_key, company_id, investor_user_id, deal_id, stage, owner_user_id, entered_via)
      SELECT ?, ?, ?, ?, ?, ?, ?, ?` + NOT_IN_FLOW).bind(uid, scope.key, scope.companyId, scope.user.id, dealId, stage, owner, via, scope.key, dealId),
    event(env, scope, dealId, uid, 'entered', null, stage),
  ]);
  if (Number(results[0]?.meta?.changes) !== 1) throw new FlowError('already_in_flow', 409, 'This deal is already in your deal flow.');
  return readOne(env, scope, dealId);
}

/** Moves a stage, changes the owner, or writes the note. A pass goes through `passDeal`. */
export async function updateFlow(env: Env, scope: Scope, dealId: number, input: Record<string, unknown>) {
  const entry = await entryOf(env, scope, dealId);
  if (!entry) throw new FlowError('not_in_flow', 404, 'This deal is not in your deal flow.');
  // D4632: everything is validated before anything is written. With a move,
  // every statement carries the version guard and the move runs LAST, so the
  // owner, the note and every history row land only with it.
  const moving = input.stage !== undefined && input.stage !== entry.stage;
  const stage = input.stage as Stage;
  if (moving) {
    if (!STAGES.includes(stage)) throw new FlowError('invalid_stage', 400, 'Choose one of the stages.');
    if (stage === 'passed') throw new FlowError('use_pass', 400, 'Pass with its reason instead.');
    if (stage === 'closing' && !(await hasCommitment(env, scope, dealId))) throw new FlowError('closing_needs_commitment', 409, 'Closing follows a commitment. Commit on the deal page first.');
  }
  const owner = input.owner_user_id !== undefined ? await validOwner(env, scope, input.owner_user_id, true) : undefined;
  const note = input.note !== undefined ? textOrNull(input.note, NOTE_MAX, 'invalid_note') : undefined;
  const guard = moving ? GUARD : '';
  const gb = moving ? guardBinds(entry) : [];
  // The move's history row first, so the events read in the order sent.
  const statements: D1PreparedStatement[] = moving ? [event(env, scope, dealId, entry.uid, 'moved', entry.stage, stage, null, entry)] : [];
  if (owner !== undefined) {
    statements.push(env.DB.prepare("UPDATE deal_flow_entries SET owner_user_id = ?, updated_at = datetime('now') WHERE scope_key = ? AND deal_id = ?" + guard).bind(owner, scope.key, dealId, ...gb),
      event(env, scope, dealId, entry.uid, 'owner', null, null, null, moving ? entry : null));
  }
  if (note !== undefined) {
    statements.push(env.DB.prepare("UPDATE deal_flow_entries SET note = ?, updated_at = datetime('now') WHERE scope_key = ? AND deal_id = ?" + guard).bind(note, scope.key, dealId, ...gb),
      event(env, scope, dealId, entry.uid, 'note', null, null, null, moving ? entry : null));
  }
  if (moving) {
    // Leaving Passed keeps the pass in the events and clears it from the row.
    statements.push(env.DB.prepare(`UPDATE deal_flow_entries SET stage = ?, stage_changed_at = datetime('now'), updated_at = datetime('now'),
        pass_reason = NULL, passed_at = NULL, revisit = NULL, revisit_at = NULL WHERE scope_key = ? AND deal_id = ?` + GUARD)
        .bind(stage, scope.key, dealId, ...gb));
  }
  if (!statements.length) return readOne(env, scope, dealId);
  const result = await env.DB.batch(statements);
  if (moving && Number(result[result.length - 1]?.meta?.changes) !== 1) throw new FlowError('flow_changed', 409, 'This deal moved meanwhile. Reload and try again. Nothing was saved.');
  return readOne(env, scope, dealId);
}

/**
 * Passes, with one of the five reasons and when it comes back. It never
 * touches `deals.status`: the round stays open for every other investor. A
 * deal not yet in the flow (a New for you row) is added as passed.
 */
export async function passDeal(env: Env, scope: Scope, dealId: number, input: Record<string, unknown>) {
  if (!PASS_REASONS.includes(String(input.reason))) throw new FlowError('reason_required', 400, 'Choose why you are passing.');
  const revisit = input.revisit ?? 'next_round';
  if (revisit !== 'next_round' && revisit !== 'date') throw new FlowError('invalid_revisit', 400, 'Choose when it comes back.');
  const today = new Date().toISOString().slice(0, 10);
  if (revisit === 'date' && (!validDate(input.revisit_at) || input.revisit_at <= today)) throw new FlowError('invalid_revisit', 400, 'Choose a date after today.');
  const revisitAt = revisit === 'date' ? String(input.revisit_at) : null;
  const note = input.note === undefined ? undefined : textOrNull(input.note, NOTE_MAX, 'invalid_note');
  const reason = String(input.reason);
  let entry = await entryOf(env, scope, dealId);
  // D6425 (#6425): a pass answers the viewer's own invitation to this deal, unless it is already answered 'passed'
  // (re-answering 'interested' follows `/invitations/respond`, which lets an investor change their answer).
  const invitation = await env.DB.prepare('SELECT status, invited_by_user_id FROM deal_invitations WHERE deal_id = ? AND investor_user_id = ?')
    .bind(dealId, scope.user.id).first<{ status: string; invited_by_user_id: number | null }>();
  const answers = invitation != null && invitation.status !== 'passed';
  // Guarded on the pass itself: only once this flow entry is 'passed' does the invitation change, so the two land
  // together or not at all (a D1 batch runs every statement; a guard that wrote nothing must stop this one too).
  const answer = (uid: string) => env.DB.prepare(
    `UPDATE deal_invitations SET status = 'passed', responded_at = datetime('now')
      WHERE deal_id = ? AND investor_user_id = ? AND status <> 'passed'
        AND EXISTS (SELECT 1 FROM deal_flow_entries WHERE scope_key = ? AND deal_id = ? AND uid = ? AND stage = 'passed')`,
  ).bind(dealId, scope.user.id, scope.key, dealId, uid);
  const told = async (written: unknown) => {
    const answered = answers && Number((written as any)?.meta?.changes) === 1;
    if (answered) await notifyInvitationAnswer(env, { inviterId: invitation!.invited_by_user_id, investorName: scope.user.name, dealId, response: 'passed' });
    return answered;
  };
  if (!entry) {
    await liveDeal(env, scope.user, dealId);
    let via: Via = 'added';
    if (input.via_key != null) {
      const item = (await inboxItems(env, scope)).items.find((i) => i.key === input.via_key && i.deal_id === dealId);
      if (!item) throw new FlowError('inbox_item_not_found', 404, 'That item is no longer new for you.');
      via = item.entered_via;
    }
    const uid = crypto.randomUUID();
    const added = await env.DB.batch([
      env.DB.prepare(`INSERT INTO deal_flow_entries (uid, scope_key, company_id, investor_user_id, deal_id, stage, owner_user_id, entered_via, pass_reason, passed_at, revisit, revisit_at, note)
        SELECT ?, ?, ?, ?, ?, 'passed', ?, ?, ?, datetime('now'), ?, ?, ?` + NOT_IN_FLOW)
        .bind(uid, scope.key, scope.companyId, scope.user.id, dealId, scope.user.id, via, reason, revisit, revisitAt, note ?? null, scope.key, dealId),
      event(env, scope, dealId, uid, 'entered', null, 'passed'),
      event(env, scope, dealId, uid, 'passed', null, 'passed', reason),
      ...(answers ? [answer(uid)] : []),
    ]);
    // D4632: another add or pass landed first. Nothing of this one was written.
    if (Number(added[0]?.meta?.changes) !== 1) throw new FlowError('flow_changed', 409, 'This deal moved meanwhile. Reload and try again. Nothing was saved.');
    const invitation_answered = await told(added[3]);
    return { ...(await readOne(env, scope, dealId)), invitation_answered };
  }
  if (entry.stage === 'passed') throw new FlowError('already_passed', 409, 'You have already passed on this deal.');
  // D4632: the history row first, then the pass, both under the version
  // guard: a move or pass that landed meanwhile leaves both unwritten.
  const statements = [
    event(env, scope, dealId, entry.uid, 'passed', entry.stage, 'passed', reason, entry),
    env.DB.prepare(`UPDATE deal_flow_entries SET stage = 'passed', stage_changed_at = datetime('now'), updated_at = datetime('now'), pass_reason = ?, passed_at = datetime('now'),
        revisit = ?, revisit_at = ?` + (note === undefined ? '' : ', note = ?') + ' WHERE scope_key = ? AND deal_id = ?' + GUARD)
      .bind(...[reason, revisit, revisitAt, ...(note === undefined ? [] : [note]), scope.key, dealId, ...guardBinds(entry)]),
    ...(answers ? [answer(entry.uid)] : []),
  ];
  const result = await env.DB.batch(statements);
  if (Number(result[1]?.meta?.changes) !== 1) throw new FlowError('flow_changed', 409, 'This deal moved meanwhile. Reload and try again. Nothing was saved.');
  const invitation_answered = await told(result[2]);
  return { ...(await readOne(env, scope, dealId)), invitation_answered };
}

/** One row's events, oldest first. */
export async function flowEvents(env: Env, scope: Scope, dealId: number) {
  if (!(await entryOf(env, scope, dealId))) throw new FlowError('not_in_flow', 404, 'This deal is not in your deal flow.');
  const rows = await env.DB.prepare(`SELECT e.kind, e.from_stage, e.to_stage, e.pass_reason, e.created_at, e.actor_user_id, u.name AS actor_name
      FROM deal_flow_events e LEFT JOIN users u ON u.id = e.actor_user_id WHERE e.scope_key = ? AND e.deal_id = ? ORDER BY e.id`)
    .bind(scope.key, dealId).all<any>();
  return { items: (rows.results || []).map((r) => ({ kind: r.kind, from: r.from_stage ?? null, to: r.to_stage ?? null, reason: r.pass_reason ?? null,
    at: r.created_at, by: { user_id: Number(r.actor_user_id), name: r.actor_name ?? null } })) };
}

// ---------------------------------------------------------------- Pass reasons (D6148)

/**
 * The firm's own passes: every row of this flow at Passed, counted per reason,
 * and listed with when each comes back. It reads `deal_flow_entries` under
 * this scope only, never `deals.status` (the studio's round-level pass) and
 * never another firm's rows. The rows are the ones `readFlow` counts as
 * `by_stage.passed`: a deleted venture is left out of both.
 */
export async function readPasses(env: Env, scope: Scope, today = todayUtc()) {
  const rows = await env.DB.prepare(`SELECT f.deal_id, f.pass_reason, f.passed_at, f.revisit, f.revisit_at, d.status AS round_status,
      p.name AS project_name, p.sector AS sector, p.founder_id
    FROM deal_flow_entries f JOIN deals d ON d.id = f.deal_id JOIN projects p ON p.id = d.project_id
    WHERE f.scope_key = ? AND f.stage = 'passed' AND p.deleted_at IS NULL ORDER BY f.passed_at DESC, f.id DESC`)
    .bind(scope.key).all<any>();
  const list = await shownToCaller(env, scope, rows.results || []);
  const audiences = await dealAudiences(env, scope.user, list.map((r) => ({ id: Number(r.deal_id), founder_id: r.founder_id })));
  const items = list.map((r) => ({
    deal_id: Number(r.deal_id), venture: r.project_name ?? null, sector: r.sector ?? null, round_status: r.round_status,
    reason: r.pass_reason, passed_at: r.passed_at ?? null, revisit: r.revisit ?? null, revisit_at: r.revisit_at ?? null,
    due: r.revisit === 'date' && typeof r.revisit_at === 'string' && r.revisit_at <= today,
    can_open: (audiences.get(Number(r.deal_id)) ?? 'none') !== 'none',
  }));
  const total = items.length;
  const buckets = PASS_TAXONOMY.map((t) => {
    const count = items.filter((i) => i.reason === t.key).length;
    return { reason: t.key, label: t.label, count, pct: total ? Math.round((count * 100) / total) : null };
  });
  return { scope: scope.companyId != null ? 'firm' : 'you', total, buckets, items, next_round: { detected: false, reason: NEXT_ROUND_REASON } };
}

// ---------------------------------------------------------------- New for you

type Item = { key: string; source: string; entered_via: Via; deal_id: number; venture: string | null; sector: string | null; round_status: string; at: string | null; message: string | null; can_open: boolean;
  return?: { reason: string; passed_at: string | null; revisit_at: string };
  /** A thesis match's matching criteria, in the fit's order: sector, stage, region, ticket. */
  reasons?: string[] };

/**
 * Each source of a deal not yet in this flow, as one query that answers
 * alone. `company_id` narrows the investor's own rows to the firm selected, or
 * leaves them whole with none (deals.ts' reading).
 */
const FIRM = '(? IS NULL OR x.company_id = ? OR x.company_id IS NULL)';
const SOURCES: Record<string, { via: Via; sql: string; binds: (s: Scope) => unknown[] }> = {
  invitation: { binds: (s) => [s.user.id, s.companyId, s.companyId], via: 'invited', sql: `SELECT 'invitation:' || x.id AS item_key, x.deal_id, x.created_at AS at, x.message AS message
      FROM deal_invitations x WHERE x.investor_user_id = ? AND x.status = 'invited' AND ` + FIRM },
  room: { binds: (s) => [s.user.id, s.companyId, s.companyId], via: 'requested', sql: `SELECT 'room:' || x.deal_id AS item_key, x.deal_id, x.joined_at AS at, NULL AS message
      FROM investor_dealroom_members x WHERE x.investor_user_id = ? AND ` + FIRM + `
       AND NOT EXISTS (SELECT 1 FROM deal_invitations i WHERE i.deal_id = x.deal_id AND i.investor_user_id = x.investor_user_id)` },
  commitment: { binds: (s) => [s.user.id, s.companyId, s.companyId], via: 'committed', sql: `SELECT 'commitment:' || x.id AS item_key, x.deal_id, x.created_at AS at, NULL AS message
      FROM commitments x WHERE x.investor_user_id = ? AND x.status <> 'withdrawn' AND ` + FIRM },
  introduction: { binds: (s) => [s.user.id], via: 'introduction', sql: `SELECT 'introduction:' || x.id || ':' || d.id AS item_key, d.id AS deal_id, x.responded_at AS at, NULL AS message
      FROM intro_propositions x JOIN users t ON t.id = x.target_user_id JOIN projects tp ON tp.founder_id = t.founder_id JOIN deals d ON d.project_id = tp.id
      WHERE x.user_id = ? AND x.status = 'accepted' AND t.founder_id IS NOT NULL` },
  syndicate: { binds: () => [], via: 'syndicate', sql: `SELECT 'syndicate:' || x.id AS item_key, x.deal_id, x.created_at AS at, NULL AS message
      FROM syndicates x WHERE x.status = 'open' AND x.deal_id IS NOT NULL` },
  watchlist: { binds: (s) => [s.user.id], via: 'watchlist', sql: `SELECT 'watchlist:' || x.id AS item_key, x.converted_deal_id AS deal_id, x.converted_at AS at, NULL AS message
      FROM watchlist_items x WHERE x.owner_user_id = ? AND x.status = 'converted' AND x.converted_deal_id IS NOT NULL` },
};
export const SOURCE_KEYS = Object.keys(SOURCES);
const KEY = /^(invitation|room|commitment|introduction|syndicate|watchlist|revisit|thesis):[0-9]+(?::[0-9]+)?$/;

/**
 * D6147 — the open rounds not in this flow, not dismissed and not already
 * brought by another way in, newest first, whose fit to the caller's own
 * thesis is High. Four bounded statements whatever the count: the thesis, the
 * newest THESIS_SCAN rounds, their audiences, and (for the readable ones, when
 * the thesis names regions) their markets.
 *
 * WHAT AN UNINVITED INVESTOR'S MATCH READS. A round the caller may not open
 * (audience `none`, D4631) is compared only on what the marketplace already
 * shows them of it: the venture's sector and the round's minimum check and
 * currency. The venture's stage and its markets go into the fit only where
 * the caller may open the deal, as `GET /api/deals/fit` reads them. So no
 * match, and no reason, rests on a field an uninvited investor cannot read.
 */
async function thesisMatches(env: Env, scope: Scope, otherDeals: Set<number>, unlisted: ReadonlySet<number>) {
  const thesis = await readThesis(env, scope.user.id);
  const policy = { threshold: 'high', min_score: THESIS_HIGH_FIT, cap: THESIS_MATCH_CAP, scan: THESIS_SCAN };
  if (!thesisIsSet(thesis)) return { items: [] as Item[], source: { recorded: false, available: true, thesis_set: false, reason: THESIS_NOT_SET, ...policy } };
  const scanned = (await env.DB.prepare(`SELECT 'thesis:' || d.id AS item_key, d.id AS deal_id, COALESCE(d.stage_changed_at, d.created_at) AS at,
      d.status AS round_status, d.minimum_check, d.currency, p.id AS project_id, p.name AS venture, p.sector AS sector, p.stage AS venture_stage, p.founder_id,
      d.updated_at AS deal_updated_at, p.updated_at AS project_updated_at
    FROM deals d JOIN projects p ON p.id = d.project_id
    WHERE d.status = ? AND p.deleted_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM deal_flow_entries f WHERE f.scope_key = ? AND f.deal_id = d.id)
      AND NOT EXISTS (SELECT 1 FROM deal_flow_dismissals x WHERE x.scope_key = ? AND x.item_key = 'thesis:' || d.id)
    ORDER BY at DESC, d.id DESC LIMIT ?`).bind(OPEN_ROUND, scope.key, scope.key, THESIS_SCAN).all<any>()).results || [];
  const rows = scanned.filter((r) => !otherDeals.has(Number(r.deal_id)) && !unlisted.has(Number(r.deal_id)));
  const audiences = await dealAudiences(env, scope.user, rows.map((r) => ({ id: Number(r.deal_id), founder_id: r.founder_id })));
  const opens = (r: any) => (audiences.get(Number(r.deal_id)) ?? 'none') !== 'none';
  const readable = rows.filter(opens);
  // D5458 part 7: a match says "ticket" only from a minimum check this investor may read.
  const withheld = await termsWithheldFrom(env, scope.user, rows.map((r) => ({ id: Number(r.deal_id), founder_id: r.founder_id })));
  const geography = thesis!.regions.length && readable.length ? await readFitGeographies(env, readable.map((r) => Number(r.project_id))) : null;
  const matched: Item[] = [];
  for (const r of rows) {
    const open = opens(r);
    const geo = open ? geography?.get(Number(r.project_id)) : undefined;
    // A malformed market row leaves that round's fit unreadable, so it is not called a match.
    if (geo?.unreadable) continue;
    const fit = computeThesisFit(thesis, {
      sector: r.sector ?? null, stage: open ? r.venture_stage ?? null : null,
      minimumCheck: r.minimum_check == null ? null : Number(r.minimum_check), minimumWithheld: withheld.has(Number(r.deal_id)), currency: r.currency ?? null,
      regions: geo?.regions ?? null, geographyIncomplete: geo?.geographyIncomplete ?? false,
      updatedAt: { project: r.project_updated_at ?? null, deal: r.deal_updated_at ?? null, markets: geo?.updatedAt ?? null },
    });
    if (fit.state !== 'recorded' || fit.score == null || fit.score < THESIS_HIGH_FIT) continue;
    matched.push({ key: String(r.item_key), source: 'thesis', entered_via: 'thesis', deal_id: Number(r.deal_id), venture: r.venture ?? null, sector: r.sector ?? null,
      round_status: r.round_status, at: r.at ?? null, message: null, can_open: open,
      reasons: fit.criteria.filter((c) => c.state === 'match').map((c) => c.key) });
  }
  const items = matched.slice(0, THESIS_MATCH_CAP);
  return { items, source: { recorded: true, available: true, thesis_set: true, ...policy, listed: items.length, more: matched.length > items.length || scanned.length >= THESIS_SCAN } };
}

/**
 * D6148: a pass that comes back on its date. Unlike every source above, its
 * deal IS in this flow (at Passed); it is listed from the day `revisit_at`
 * names. The key carries the date, so passing again with a later date brings
 * it back again even after Not for me hid this return.
 */
const REVISIT_SQL = `SELECT 'revisit:' || f.id || ':' || replace(f.revisit_at, '-', '') AS item_key, f.deal_id, f.revisit_at || ' 00:00:00' AS at,
    f.entered_via, f.pass_reason, f.passed_at, f.revisit_at, d.status AS round_status, p.name AS venture, p.sector AS sector, p.founder_id
  FROM deal_flow_entries f JOIN deals d ON d.id = f.deal_id JOIN projects p ON p.id = d.project_id
  WHERE f.scope_key = ? AND f.stage = 'passed' AND f.revisit = 'date' AND f.revisit_at IS NOT NULL AND f.revisit_at <= ? AND p.deleted_at IS NULL`;

export async function inboxItems(env: Env, scope: Scope, today = todayUtc()) {
  const items: Item[] = [];
  const sources: Record<string, unknown> = {};
  const inFlow = new Set(((await env.DB.prepare('SELECT deal_id FROM deal_flow_entries WHERE scope_key = ?').bind(scope.key).all<{ deal_id: number }>()).results || []).map((r) => Number(r.deal_id)));
  const dismissed = new Set(((await env.DB.prepare('SELECT item_key FROM deal_flow_dismissals WHERE scope_key = ?').bind(scope.key).all<{ item_key: string }>()).results || []).map((r) => r.item_key));
  // Every deal another way in brings (listed or dismissed): a thesis match never repeats it.
  const otherDeals = new Set<number>();
  // D5458 part 6: what the caller's deal list leaves out is not suggested here either. Unread, every source below
  // says it could not be read rather than suggest from an unfiltered list.
  const unlisted = await dealsUnlistedTo(env, scope.user).catch(() => null);
  const guard = () => { if (!unlisted) throw new Error('deal guard unreadable'); return unlisted; };
  for (const [name, spec] of Object.entries(SOURCES)) {
    try {
      const left = guard();
      const binds = spec.binds(scope);
      const q = `SELECT s.item_key, s.deal_id, s.at, s.message, d.status AS round_status, p.name AS venture, p.sector AS sector, p.founder_id
        FROM (` + spec.sql + `) s JOIN deals d ON d.id = s.deal_id JOIN projects p ON p.id = d.project_id WHERE p.deleted_at IS NULL`;
      const rows = await env.DB.prepare(q).bind(...binds).all<any>();
      for (const row of rows.results || []) otherDeals.add(Number(row.deal_id));
      const candidates = (rows.results || []).filter((row) => !left.has(Number(row.deal_id)) && !inFlow.has(Number(row.deal_id)) && !dismissed.has(String(row.item_key)));
      const audiences = await dealAudiences(env, scope.user, candidates.map((r) => ({ id: Number(r.deal_id), founder_id: r.founder_id })));
      sources[name] = { available: true };
      for (const r of candidates) {
        items.push({ key: String(r.item_key), source: name, entered_via: spec.via, deal_id: Number(r.deal_id), venture: r.venture ?? null, sector: r.sector ?? null,
          round_status: r.round_status, at: r.at ?? null, message: r.message ?? null, can_open: (audiences.get(Number(r.deal_id)) ?? 'none') !== 'none' });
      }
    } catch (e) {
      console.error('[deal-flow] inbox source unreadable', name);
      sources[name] = { available: false, unreadable: true, reason: 'This source could not be read. That is not the same as none.' };
    }
  }
  try {
    const rows = await env.DB.prepare(REVISIT_SQL).bind(scope.key, today).all<any>();
    const candidates = (await shownToCaller(env, scope, rows.results || [])).filter((row) => !dismissed.has(String(row.item_key)));
    const audiences = await dealAudiences(env, scope.user, candidates.map((r) => ({ id: Number(r.deal_id), founder_id: r.founder_id })));
    sources.revisit = { available: true };
    for (const r of candidates) {
      items.push({ key: String(r.item_key), source: 'revisit', entered_via: r.entered_via, deal_id: Number(r.deal_id), venture: r.venture ?? null, sector: r.sector ?? null,
        round_status: r.round_status, at: r.at ?? null, message: null, can_open: (audiences.get(Number(r.deal_id)) ?? 'none') !== 'none',
        return: { reason: r.pass_reason, passed_at: r.passed_at ?? null, revisit_at: r.revisit_at } });
    }
  } catch (e) {
    console.error('[deal-flow] inbox source unreadable', 'revisit');
    sources.revisit = { available: false, unreadable: true, reason: 'This source could not be read. That is not the same as none.' };
  }
  sources.next_round = { detected: false, reason: NEXT_ROUND_REASON };
  try {
    const thesis = await thesisMatches(env, scope, otherDeals, guard());
    items.push(...thesis.items);
    sources.thesis = thesis.source;
  } catch (e) {
    // D6147: a failed thesis or fit read marks only this source; the others still list.
    console.error('[deal-flow] inbox source unreadable', 'thesis');
    sources.thesis = { recorded: false, available: false, unreadable: true, reason: THESIS_UNREADABLE };
  }
  items.sort((a, b) => (utc(b.at) ?? 0) - (utc(a.at) ?? 0) || a.key.localeCompare(b.key));
  return { items, sources };
}

export async function dismissItem(env: Env, scope: Scope, key: string, input: Record<string, unknown>) {
  if (!KEY.test(key)) throw new FlowError('inbox_item_not_found', 404, 'That item is no longer new for you.');
  const reason = textOrNull(input.reason, DISMISS_MAX, 'invalid_reason');
  if (!(await inboxItems(env, scope)).items.some((i) => i.key === key)) throw new FlowError('inbox_item_not_found', 404, 'That item is no longer new for you.');
  await env.DB.prepare('INSERT OR IGNORE INTO deal_flow_dismissals (scope_key, item_key, reason, dismissed_by) VALUES (?, ?, ?, ?)')
    .bind(scope.key, key, reason, scope.user.id).run();
  return { ok: true, key };
}
