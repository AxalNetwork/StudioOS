/**
 * D1356 (#3571, part 7 of #3564) — who on my teams knows a person.
 *
 * PRIVATE BY DEFAULT. A teammate's contact reaches a reply only through one
 * statement that joins, in SQL, all of:
 *   - my team memberships (`team_memberships`, a view over the memberships Axal
 *     already records, migration 653);
 *   - the teammate's membership of that same team;
 *   - the teammate's share with that team that is effective now: their own row
 *     for the team, or their opt-in for every team (`'*'`) without a
 *     withdrawal for this one (`relationship_shares`);
 *   - the shared projection (`shared_relationships`), which has no email,
 *     phone, notes or URL column and holds only rows an eligible source vouches for.
 * Nothing is filtered after the read. Withdrawing sets `withdrawn_at`, so it
 * takes effect on the next read.
 *
 * IDENTITY is the exact profile URL (`url:`) or the exact email (`email:`);
 * a person matches on either, and a name alone never matches. A member's own
 * rows are never rewritten.
 *
 * Every share, withdrawal, who-knows read and introduction request writes an
 * `integration_audit_log` row (provider `relationships`), by ids and counts,
 * never an email.
 */
import type { Env, User } from '../types';
import { requestDestination } from './introDestination';
import { LIST_PAGE_DEFAULT, LIST_PAGE_MAX, type CursorKey, decodeCursor, encodeCursor, trimPage } from '../util/keyset';
import { normaliseEmail, normaliseProfileUrl } from './linkedinCsvImport';
import { notify } from './notify';
import { opByUid, PENDING_STALE_SECONDS, type OpState } from './mail/sendOps';

export class RelationshipRefusal extends Error {
  readonly status: number;
  readonly code: string;
  readonly sentence: string;
  constructor(status: number, code: string, sentence: string) { super(sentence); this.status = status; this.code = code; this.sentence = sentence; }
}

export const NOT_FOUND = 'Not found.';
export const INTRO_REQUESTS_PER_DAY = 20;
const SOURCE_LABEL: Record<string, string> = { linkedin_csv: 'LinkedIn connections file', csv: 'Spreadsheet', typed: 'Added by hand' };
const TEAM_KEY = /^(\*|hq|project:[1-9][0-9]{0,9}|firm:[1-9][0-9]{0,9})$/;
const now = () => new Date().toISOString();
const uid = () => crypto.randomUUID().replace(/-/g, '');

async function audit(env: Env, actor: number, owner: number, event: 'share' | 'access', subject: string) {
  await env.DB.prepare("INSERT INTO integration_audit_log (actor_user_id, owner_user_id, provider, event, subject) VALUES (?, ?, 'relationships', ?, ?)")
    .bind(actor, owner, event, subject).run();
}

// ---------------------------------------------------------------- sharing

export async function myTeams(env: Env, user: User) {
  const rows = (await env.DB.prepare(
    `SELECT tm.team_key, MIN(tm.team_kind) AS team_kind, MIN(tm.team_label) AS team_label,
            (SELECT rs.granted_at IS NOT NULL AND rs.withdrawn_at IS NULL FROM relationship_shares rs WHERE rs.user_id = tm.user_id AND rs.team_key = tm.team_key) AS own,
            (SELECT rs.granted_at IS NOT NULL AND rs.withdrawn_at IS NULL FROM relationship_shares rs WHERE rs.user_id = tm.user_id AND rs.team_key = '*') AS everyone,
            EXISTS (SELECT 1 FROM relationship_shares rs WHERE rs.user_id = tm.user_id AND rs.team_key IN (tm.team_key, '*') AND rs.agents_from IS NOT NULL AND rs.withdrawn_at IS NULL) AS agents
       FROM team_memberships tm WHERE tm.user_id = ? GROUP BY tm.team_key ORDER BY tm.team_key`,
  ).bind(user.id).all<{ team_key: string; team_kind: string; team_label: string; own: number | null; everyone: number | null; agents: number }>()).results || [];
  const optedIn = !!rows[0]?.everyone || !!(await env.DB.prepare("SELECT 1 FROM relationship_shares WHERE user_id = ? AND team_key = '*' AND granted_at IS NOT NULL AND withdrawn_at IS NULL").bind(user.id).first());
  return {
    opted_in: optedIn,
    // D10408: `agents` is whether the team's agents are covered too: only by a share made after the member was told.
    teams: rows.map((r) => {
      const shared = r.own === 1 || (r.own === null && optedIn);
      return { key: r.team_key, kind: r.team_kind, label: r.team_label, shared, agents: shared && !!r.agents };
    }),
  };
}

/**
 * Turns sharing on or off, for every team (`'*'`) or one team the member belongs to. `agentsTold` (D10408): the page they
 * used says a venture team includes its AI agents. Without it the share covers people only.
 */
export async function setShare(env: Env, user: User, teamKey: string, share: boolean, agentsTold = false) {
  if (!TEAM_KEY.test(teamKey)) throw new RelationshipRefusal(404, 'not_found', NOT_FOUND);
  if (teamKey !== '*' && !await env.DB.prepare('SELECT 1 FROM team_memberships WHERE user_id = ? AND team_key = ?').bind(user.id, teamKey).first()) {
    throw new RelationshipRefusal(404, 'not_found', NOT_FOUND);
  }
  const at = now();
  await env.DB.prepare(
    `INSERT INTO relationship_shares (user_id, team_key, granted_at, withdrawn_at, updated_at, agents_from) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (user_id, team_key) DO UPDATE SET granted_at = CASE WHEN excluded.withdrawn_at IS NULL THEN excluded.granted_at ELSE granted_at END,
       withdrawn_at = excluded.withdrawn_at, updated_at = excluded.updated_at, agents_from = excluded.agents_from`,
  ).bind(user.id, teamKey, share ? at : null, share ? null : at, at, share && agentsTold ? at : null).run();
  await audit(env, user.id, user.id, 'share', `${share ? 'grant' : 'withdraw'}:${teamKey}`);
  return myTeams(env, user);
}

// ---------------------------------------------------------------- who knows

export type WhoKnowsQuery = { kind: 'person' | 'company' | 'fund'; value: string };

/** The query a who-knows read asks: a person by profile URL or email (never a name), or a company or fund by name. */
export function whoKnowsQuery(q: { person?: string; company?: string; fund?: string }): WhoKnowsQuery {
  const given = (['person', 'company', 'fund'] as const).filter((k) => typeof q[k] === 'string' && q[k]!.trim());
  if (given.length !== 1) throw new RelationshipRefusal(400, 'query_required', 'Ask about one person, company or fund.');
  const kind = given[0];
  const raw = q[kind]!.trim();
  if (kind === 'person') {
    const url = normaliseProfileUrl(raw);
    if (url) return { kind, value: `url:${url}` };
    const email = normaliseEmail(raw);
    if (email) return { kind, value: `email:${email}` };
    throw new RelationshipRefusal(400, 'person_unmatchable', 'Give a LinkedIn profile URL or an email address. A name alone never matches a person.');
  }
  if (raw.length > 200) throw new RelationshipRefusal(400, 'query_too_long', 'Give a shorter name.');
  return { kind, value: raw };
}

type Known = {
  contact_id: number; owner_user_id: number; teammate_name: string | null; team_key: string; team_label: string;
  name: string; company: string | null; title: string | null; connected_on: string | null; source: string;
};

// The access rule, written into each statement in full: my team, the teammate's
// membership of it, and their share with it effective now.
const BY_PERSON = `SELECT sr.contact_id, sr.owner_user_id, u.name AS teammate_name, MIN(mine.team_key) AS team_key, MIN(mine.team_label) AS team_label,
       sr.name, sr.company, sr.title, sr.connected_on, sr.source
  FROM team_memberships mine
  JOIN team_memberships theirs ON theirs.team_key = mine.team_key AND theirs.user_id <> mine.user_id
  JOIN shared_relationships sr ON sr.owner_user_id = theirs.user_id
  JOIN users u ON u.id = theirs.user_id
 WHERE mine.user_id = ?
   AND (EXISTS (SELECT 1 FROM relationship_shares rs WHERE rs.user_id = theirs.user_id AND rs.team_key = mine.team_key AND rs.granted_at IS NOT NULL AND rs.withdrawn_at IS NULL)
        OR (EXISTS (SELECT 1 FROM relationship_shares rs WHERE rs.user_id = theirs.user_id AND rs.team_key = '*' AND rs.granted_at IS NOT NULL AND rs.withdrawn_at IS NULL)
            AND NOT EXISTS (SELECT 1 FROM relationship_shares rs WHERE rs.user_id = theirs.user_id AND rs.team_key = mine.team_key AND rs.withdrawn_at IS NOT NULL)))
   AND ? IN (sr.url_key, sr.email_key)
 GROUP BY sr.contact_id ORDER BY u.name, sr.contact_id LIMIT 50`;

const BY_COMPANY = `SELECT sr.contact_id, sr.owner_user_id, u.name AS teammate_name, MIN(mine.team_key) AS team_key, MIN(mine.team_label) AS team_label,
       sr.name, sr.company, sr.title, sr.connected_on, sr.source
  FROM team_memberships mine
  JOIN team_memberships theirs ON theirs.team_key = mine.team_key AND theirs.user_id <> mine.user_id
  JOIN shared_relationships sr ON sr.owner_user_id = theirs.user_id
  JOIN users u ON u.id = theirs.user_id
 WHERE mine.user_id = ?
   AND (EXISTS (SELECT 1 FROM relationship_shares rs WHERE rs.user_id = theirs.user_id AND rs.team_key = mine.team_key AND rs.granted_at IS NOT NULL AND rs.withdrawn_at IS NULL)
        OR (EXISTS (SELECT 1 FROM relationship_shares rs WHERE rs.user_id = theirs.user_id AND rs.team_key = '*' AND rs.granted_at IS NOT NULL AND rs.withdrawn_at IS NULL)
            AND NOT EXISTS (SELECT 1 FROM relationship_shares rs WHERE rs.user_id = theirs.user_id AND rs.team_key = mine.team_key AND rs.withdrawn_at IS NOT NULL)))
   AND sr.company IS NOT NULL AND lower(TRIM(sr.company)) = lower(TRIM(?))
 GROUP BY sr.contact_id ORDER BY u.name, sr.name, sr.contact_id LIMIT 50`;

const ONE_VISIBLE = `SELECT sr.contact_id, sr.owner_user_id, u.name AS teammate_name, MIN(mine.team_key) AS team_key, MIN(mine.team_label) AS team_label,
       sr.name, sr.company, sr.title, sr.connected_on, sr.source, sr.person_key
  FROM team_memberships mine
  JOIN team_memberships theirs ON theirs.team_key = mine.team_key AND theirs.user_id <> mine.user_id
  JOIN shared_relationships sr ON sr.owner_user_id = theirs.user_id
  JOIN users u ON u.id = theirs.user_id
 WHERE mine.user_id = ?
   AND (EXISTS (SELECT 1 FROM relationship_shares rs WHERE rs.user_id = theirs.user_id AND rs.team_key = mine.team_key AND rs.granted_at IS NOT NULL AND rs.withdrawn_at IS NULL)
        OR (EXISTS (SELECT 1 FROM relationship_shares rs WHERE rs.user_id = theirs.user_id AND rs.team_key = '*' AND rs.granted_at IS NOT NULL AND rs.withdrawn_at IS NULL)
            AND NOT EXISTS (SELECT 1 FROM relationship_shares rs WHERE rs.user_id = theirs.user_id AND rs.team_key = mine.team_key AND rs.withdrawn_at IS NOT NULL)))
   AND sr.contact_id = ? AND theirs.user_id = ?
 GROUP BY sr.contact_id`;

/**
 * D4330 (#4330): one teammate's relationship, only when the caller may see it now: the same statement an
 * introduction request checks, so a row the caller cannot see is null whatever the reason.
 */
export async function visibleRelationship(env: Env, user: User, teammate: unknown, ref: unknown) {
  const t = Number(teammate), r = Number(ref);
  if (!Number.isSafeInteger(t) || t < 1 || !Number.isSafeInteger(r) || r < 1) return null;
  const row = await env.DB.prepare(ONE_VISIBLE).bind(user.id, r, t).first<Known>();
  return row ? knownView(row) : null;
}

const knownView = (r: Known) => ({
  ref: r.contact_id,
  teammate: { id: r.owner_user_id, name: r.teammate_name },
  team: { key: r.team_key, label: r.team_label },
  person: { name: r.name, company: r.company, title: r.title },
  how: { source: r.source, source_label: SOURCE_LABEL[r.source] ?? r.source, connected_since: r.connected_on },
});

export async function whoKnows(env: Env, user: User, q: WhoKnowsQuery) {
  const rows = (await env.DB.prepare(q.kind === 'person' ? BY_PERSON : BY_COMPANY).bind(user.id, q.value).all<Known>()).results || [];
  await audit(env, user.id, user.id, 'access', `who_knows:${q.kind}:${rows.length}`);
  // Each teammate whose relationship was shown can see that it was read, and by whom.
  for (const owner of [...new Set(rows.map((r) => r.owner_user_id))]) await audit(env, user.id, owner, 'access', `who_knows_shown:${q.kind}`);
  return { query: { kind: q.kind }, people: rows.map(knownView) };
}

type TeamKnown = Pick<Known, 'contact_id' | 'teammate_name' | 'name' | 'company' | 'title' | 'connected_on' | 'source'> & { total: number };

// D10408: the same access rule for one team, bound by its key, and narrower: only a share the member made after being
// told that agents are included (`agents_from`). A member's own rows are in it on the same terms as a
// teammate's (their share with that team is effective now), so an agent never reads what its sponsor has not shared.
const BY_TEAM = `SELECT sr.contact_id, u.name AS teammate_name, sr.name, sr.company, sr.title, sr.connected_on, sr.source, COUNT(*) OVER () AS total
  FROM team_memberships mine
  JOIN team_memberships theirs ON theirs.team_key = mine.team_key
  JOIN shared_relationships sr ON sr.owner_user_id = theirs.user_id
  JOIN users u ON u.id = theirs.user_id
 WHERE mine.user_id = ? AND mine.team_key = ?
   AND (EXISTS (SELECT 1 FROM relationship_shares rs WHERE rs.user_id = theirs.user_id AND rs.team_key = mine.team_key AND rs.agents_from IS NOT NULL AND rs.withdrawn_at IS NULL)
        OR (EXISTS (SELECT 1 FROM relationship_shares rs WHERE rs.user_id = theirs.user_id AND rs.team_key = '*' AND rs.agents_from IS NOT NULL AND rs.withdrawn_at IS NULL)
            AND NOT EXISTS (SELECT 1 FROM relationship_shares rs WHERE rs.user_id = theirs.user_id AND rs.team_key = mine.team_key AND rs.withdrawn_at IS NOT NULL)))
 ORDER BY sr.name, sr.contact_id LIMIT ?`;

/**
 * D10408 (#10408): what one team's members share with it now, as `userId` may see it, for an agent's run. Null when
 * `userId` is not on that team. A failed query throws. One audit row, by ids and counts, whatever the read answered.
 */
export async function sharedWithTeam(env: Env, userId: number, teamKey: string, reader: string, limit: number) {
  const member = await env.DB.prepare('SELECT 1 FROM team_memberships WHERE user_id = ? AND team_key = ?').bind(userId, teamKey).first();
  if (!member) return null;
  const rows = (await env.DB.prepare(BY_TEAM).bind(userId, teamKey, limit).all<TeamKnown>()).results || [];
  await audit(env, userId, userId, 'access', `agent_read:${reader}:${teamKey}:${rows.length}`);
  return { rows, total: rows.length ? Number(rows[0].total) : 0 };
}

/** D4464 (#4464): the caller's Network counters; failed reads never become zero.
 * `recording` is keyed by the numeric field's dotted path. A partial failure
 * preserves readable fields but the route answers 503, with no database details.
 */
export async function relationshipSummary(env: Env, user: User) {
  const recording: Record<string, { recorded: boolean; reason?: string }> = {};
  async function read<T>(keys: string[], fn: () => Promise<T>): Promise<T | null> {
    try {
      const value = await fn();
      for (const key of keys) recording[key] = { recorded: true };
      return value;
    } catch {
      for (const key of keys) recording[key] = { recorded: false, reason: 'Relationships could not be read. Try again.' };
      return null;
    }
  }
  const sharing = await read(['sharing.opted_in', 'sharing.teams_shared', 'sharing.teams_total'], async () => {
    const mine = await myTeams(env, user);
    return { opted_in: mine.opted_in, teams_shared: mine.teams.filter((t) => t.shared).length, teams_total: mine.teams.length };
  });
  const teammates = await read(['teammates_sharing'], async () => {
    const row = await env.DB.prepare(`SELECT COUNT(DISTINCT theirs.user_id) AS n
      FROM team_memberships mine
      JOIN team_memberships theirs ON theirs.team_key = mine.team_key AND theirs.user_id <> mine.user_id
      JOIN shared_relationships sr ON sr.owner_user_id = theirs.user_id
      JOIN users u ON u.id = theirs.user_id
      WHERE mine.user_id = ?
   AND (EXISTS (SELECT 1 FROM relationship_shares rs WHERE rs.user_id = theirs.user_id AND rs.team_key = mine.team_key AND rs.granted_at IS NOT NULL AND rs.withdrawn_at IS NULL)
        OR (EXISTS (SELECT 1 FROM relationship_shares rs WHERE rs.user_id = theirs.user_id AND rs.team_key = '*' AND rs.granted_at IS NOT NULL AND rs.withdrawn_at IS NULL)
            AND NOT EXISTS (SELECT 1 FROM relationship_shares rs WHERE rs.user_id = theirs.user_id AND rs.team_key = mine.team_key AND rs.withdrawn_at IS NOT NULL)))`).bind(user.id).first<{ n: number }>();
    if (!row || !Number.isSafeInteger(row.n)) throw new Error('Unreadable count');
    return row.n;
  });
  const requests = await read(['requests.sent_pending', 'requests.received_pending', 'requests.made_90d'], async () => {
    const row = await env.DB.prepare(`SELECT
      COUNT(CASE WHEN requester_user_id = ? AND status = 'pending' THEN 1 END) AS sent_pending,
      COUNT(CASE WHEN teammate_user_id = ? AND status = 'pending' THEN 1 END) AS received_pending,
      COUNT(CASE WHEN status = 'made' AND datetime(made_at) >= datetime('now', '-90 days') THEN 1 END) AS made_90d
      FROM relationship_interactions
      WHERE kind = 'intro_requested' AND (requester_user_id = ? OR teammate_user_id = ?)`)
      .bind(user.id, user.id, user.id, user.id).first<{ sent_pending: number; received_pending: number; made_90d: number }>();
    if (!row || Object.values(row).some((n) => !Number.isSafeInteger(n))) throw new Error('Unreadable count');
    return row;
  });
  return {
    sharing: sharing ?? { opted_in: null, teams_shared: null, teams_total: null },
    teammates_sharing: teammates,
    requests: requests ?? { sent_pending: null, received_pending: null, made_90d: null },
    recording,
  };
}

// ---------------------------------------------------------------- introductions
//
// D4329 (#4329, D1357 part 8a): the request lifecycle.
//
//   pending ──accept──▶ accepted ──the intro sent from the Email composer──▶ made
//      │                    (decision_note)                (mail_sent_uid)
//      ├──Not now──▶ declined (decision_note, which the asker reads)
//      └──the asker withdraws──▶ withdrawn
//
// Only the two people on a request ever read it: the asker and the teammate
// they asked. Every read and write names the caller in its WHERE clause, so a
// request between two other members is 404 in the same words as one that does
// not exist, and is in no list and no count. A request exists only because the
// teammate shared with that team when it was asked (D1356 §6), so a teammate
// who never shared is in no request, no log row and no count. No route here
// contacts the person: the intro goes from the introducer's own mailbox.

export type Interaction = {
  uid: string; kind: string; requester_user_id: number; teammate_user_id: number; team_key: string; person_name: string;
  person_company: string | null; note: string | null; context_note: string | null; decision_note: string | null; status: string;
  parent_uid: string | null; decided_at: string | null; accepted_at: string | null; made_at: string | null; withdrawn_at: string | null;
  mail_sent_uid: string | null; created_at: string; contact_id: number | null; person_key: string | null;
  delivery_op_uid?: string | null;
};
/** D4604: the send operation that holds an intro's delivery, as the teammate's own mail_send_ops row reads. */
type DeliveryOp = { uid: string; state: OpState; updated_at: string };
export type Outcome = { parent_uid: string; outcome: string; outcome_note: string | null; recorded_by_user_id: number | null; created_at: string };
type FollowUp = { request_uid: string; due_on: string; done_at: string | null; snoozed_until: string | null };

export const OUTCOMES = ['meeting_held', 'replied', 'no_reply', 'not_a_fit'] as const;
export const OUTCOME_LABEL: Record<string, string> = { meeting_held: 'Meeting held', replied: 'Replied', no_reply: 'No reply', not_a_fit: 'Not a fit' };
/** What the log reads until someone records an outcome: never "no reply". */
export const NOT_RECORDED = 'Not recorded';
export const LOG_STATUSES = ['pending', 'accepted', 'declined', 'made', 'withdrawn'] as const;
const UID = /^[a-f0-9]{32}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const today = () => new Date().toISOString().slice(0, 10);

const textOf = (v: unknown, max: number, code: string, what: string): string | null => {
  if (v == null || v === '') return null;
  if (typeof v !== 'string') throw new RelationshipRefusal(400, code, `${what} must be text.`);
  const t = v.trim();
  if (t.length > max) throw new RelationshipRefusal(400, code, `Keep ${what.toLowerCase()} under ${max.toLocaleString('en-US')} characters.`);
  return t || null;
};
const dayOf = (v: unknown, code: string, what: string): string => {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!DAY.test(s) || Number.isNaN(Date.parse(`${s}T00:00:00Z`)) || new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) !== s) {
    throw new RelationshipRefusal(400, code, `Give ${what} as a date, YYYY-MM-DD.`);
  }
  return s;
};

/** A follow-up is due once its date (or the date it was snoozed to) has come, until it is done. */
export const followUpState = (f: FollowUp | null, on = today()) => {
  if (!f) return null;
  const until = f.snoozed_until && f.snoozed_until > f.due_on ? f.snoozed_until : null;
  const state = f.done_at ? 'done' : until && until > on ? 'snoozed' : (until ?? f.due_on) <= on ? 'due' : 'scheduled';
  return { due_on: f.due_on, snoozed_until: until, done_at: f.done_at, state };
};

/** D1357 (#3572): the two people on a request, by name, for the page's "Omar Reyes → Lena Hart". Never an email. */
type Names = ReadonlyMap<number, string | null>;
async function namesOf(env: Env, ids: number[]): Promise<Map<number, string | null>> {
  const unique = [...new Set(ids.filter((n) => Number.isSafeInteger(n) && n > 0))];
  if (!unique.length) return new Map();
  const rows = (await env.DB.prepare('SELECT id, name FROM users WHERE id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(unique)).all<{ id: number; name: string | null }>()).results || [];
  return new Map(rows.map((r) => [Number(r.id), r.name ?? null]));
}

/**
 * D4604: what became of the intro's delivery attempt, to the teammate who sends it only. Null when nothing
 * was attempted (or the request is made: its status says so).
 *   sending        the operation is admitted and the provider has not answered yet
 *   unconfirmed    the provider may or may not have it; the teammate says whether it arrived
 *   record_pending the provider accepted it, and the request's record is not yet made; reconciled without sending
 *   not_sent       the provider refused it (or it never left); the intro can be sent again
 */
export type DeliveryState = 'sending' | 'unconfirmed' | 'record_pending' | 'not_sent';
export function deliveryState(status: string, op: DeliveryOp | null | undefined, hadAttempt: boolean, nowMs = Date.now()): DeliveryState | null {
  if (status !== 'accepted' || !hadAttempt) return null;
  if (!op) return 'not_sent';
  if (op.state === 'accepted') return 'record_pending';
  if (op.state === 'uncertain') return 'unconfirmed';
  if (op.state === 'pending') {
    const at = Date.parse(`${String(op.updated_at).replace(' ', 'T')}Z`);
    return Number.isFinite(at) && at <= nowMs - PENDING_STALE_SECONDS * 1000 ? 'unconfirmed' : 'sending';
  }
  return 'not_sent';
}

function interactionView(r: Interaction, caller: number, outcome: Outcome | null, followUp: FollowUp | null, names: Names = new Map(), op: DeliveryOp | null = null) {
  const asker = r.requester_user_id === caller;
  const delivery = asker ? null : deliveryState(r.status, op, !!r.delivery_op_uid);
  return {
    uid: r.uid, kind: r.kind, requester_user_id: r.requester_user_id, teammate_user_id: r.teammate_user_id, team_key: r.team_key,
    // D1357 (#3572): the asker and the teammate by name (only the two of them read a request).
    requester: { id: r.requester_user_id, name: names.get(r.requester_user_id) ?? null },
    teammate: { id: r.teammate_user_id, name: names.get(r.teammate_user_id) ?? null },
    person: { name: r.person_name, company: r.person_company }, note: r.note,
    // The context for the person is the asker's note to the teammate, to forward if they choose: only the two of them read it.
    context_note: r.context_note, decision_note: r.decision_note,
    status: r.status, parent_uid: r.parent_uid, decided_at: r.decided_at, accepted_at: r.accepted_at, made_at: r.made_at, withdrawn_at: r.withdrawn_at,
    outcome: outcome
      ? { value: outcome.outcome, label: OUTCOME_LABEL[outcome.outcome] ?? outcome.outcome, note: outcome.outcome_note, recorded_by_user_id: outcome.recorded_by_user_id, recorded_at: outcome.created_at }
      : { value: null, label: NOT_RECORDED, note: null, recorded_by_user_id: null, recorded_at: null },
    follow_up: followUpState(followUp),
    // The send that made it, to the introducer who sent it only: the asker never reads the introducer's mailbox.
    mail_sent_uid: asker ? null : r.mail_sent_uid,
    // D4604: the teammate's own delivery attempt; the asker never reads the introducer's mailbox.
    delivery: delivery ? { state: delivery, operation_uid: r.delivery_op_uid ?? null } : null,
    created_at: r.created_at,
  };
}

/** One request, only when the caller is on it (`side`: the asker, the teammate, or either). Else 404 "Not found.". */
export async function requestOf(env: Env, user: User, requestUid: string, side: 'asker' | 'teammate' | 'either'): Promise<Interaction> {
  if (!UID.test(String(requestUid))) throw new RelationshipRefusal(404, 'not_found', NOT_FOUND);
  const sql = side === 'asker'
    ? "SELECT * FROM relationship_interactions WHERE uid = ? AND kind = 'intro_requested' AND requester_user_id = ?"
    : side === 'teammate'
      ? "SELECT * FROM relationship_interactions WHERE uid = ? AND kind = 'intro_requested' AND teammate_user_id = ?"
      : "SELECT * FROM relationship_interactions WHERE uid = ? AND kind = 'intro_requested' AND ? IN (requester_user_id, teammate_user_id)";
  const row = await env.DB.prepare(sql).bind(requestUid, user.id).first<Interaction>();
  if (!row) throw new RelationshipRefusal(404, 'not_found', NOT_FOUND);
  return row;
}

/**
 * #5310 (NW3.2): one request as its record, for the two people on it only. Anyone else, or a uid that is not
 * an intro request, is 404 "Not found." before anything is read: the asker never reads the introducer's
 * delivery, exactly as on the log (`interactionView`).
 */
export async function introRequest(env: Env, user: User, requestUid: string) {
  await requestOf(env, user, requestUid, 'either');
  return viewOf(env, user, requestUid);
}

async function viewOf(env: Env, user: User, requestUid: string) {
  const row = (await env.DB.prepare('SELECT * FROM relationship_interactions WHERE uid = ?').bind(requestUid).first<Interaction>())!;
  const outcome = await env.DB.prepare(
    "SELECT parent_uid, outcome, outcome_note, recorded_by_user_id, created_at FROM relationship_interactions WHERE parent_uid = ? AND kind = 'outcome' ORDER BY id DESC LIMIT 1",
  ).bind(requestUid).first<Outcome>();
  const fu = await env.DB.prepare('SELECT request_uid, due_on, done_at, snoozed_until FROM relationship_follow_ups WHERE request_uid = ? AND user_id = ?')
    .bind(requestUid, user.id).first<FollowUp>();
  const ops = await deliveryOps(env, user, [row]);
  return interactionView(row, user.id, outcome ?? null, fu ?? null, await namesOf(env, [row.requester_user_id, row.teammate_user_id]), ops.get(row.delivery_op_uid ?? '') ?? null);
}

/** D4604: the caller's own send operations that hold the delivery of requests they were asked, by uid. */
async function deliveryOps(env: Env, user: User, rows: Interaction[]): Promise<Map<string, DeliveryOp>> {
  const uids = rows.filter((r) => r.teammate_user_id === user.id && r.delivery_op_uid).map((r) => String(r.delivery_op_uid));
  if (!uids.length) return new Map();
  const found = (await env.DB.prepare('SELECT uid, state, updated_at FROM mail_send_ops WHERE user_id = ? AND uid IN (SELECT value FROM json_each(?))')
    .bind(user.id, JSON.stringify(uids)).all<DeliveryOp>()).results || [];
  return new Map(found.map((o) => [o.uid, o]));
}

/** The event row a step writes under its request (653's intro_made/intro_declined shape). */
async function event(env: Env, ask: Interaction, kind: string, status: string, at: string, extra: { outcome?: string; outcome_note?: string | null; recorded_by?: number; mail_sent_uid?: string | null } = {}) {
  await env.DB.prepare(
    `INSERT INTO relationship_interactions (uid, kind, requester_user_id, teammate_user_id, team_key, contact_id, person_key, person_name, person_company,
       status, parent_uid, decided_at, outcome, outcome_note, recorded_by_user_id, mail_sent_uid)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(uid(), kind, ask.requester_user_id, ask.teammate_user_id, ask.team_key, ask.contact_id, ask.person_key, ask.person_name, ask.person_company,
    status, ask.uid, at, extra.outcome ?? null, extra.outcome_note ?? null, extra.recorded_by ?? null, extra.mail_sent_uid ?? null).run();
}

const personLine = (r: { person_name: string; person_company: string | null }) => `${r.person_name}${r.person_company ? `, ${r.person_company}` : ''}`;
// #4609: the shared builder, so a teammate request's destination and a
// proposition's are built in one place and each says which system it is from.
// The path is the one this file already used; what is new is `kind=request`,
// which is how the desk knows the uid is addressed to IT and not to the
// proposition body rendered beside it on the same zone.
const introLink = (u: string) => requestDestination(u);

/** Asks a teammate for an introduction. It sends nothing to the contact: the teammate decides. */
export async function requestIntro(env: Env, user: User, b: { teammate?: unknown; ref?: unknown; note?: unknown; context_note?: unknown }) {
  const teammate = Number(b.teammate), ref = Number(b.ref);
  if (!Number.isSafeInteger(teammate) || teammate < 1 || !Number.isSafeInteger(ref) || ref < 1) throw new RelationshipRefusal(404, 'not_found', NOT_FOUND);
  const note = typeof b.note === 'string' && b.note.trim() ? b.note.trim() : null;
  if (note && note.length > 1000) throw new RelationshipRefusal(400, 'note_too_long', 'Keep the note under 1,000 characters.');
  const contextNote = textOf(b.context_note, 1000, 'context_note_too_long', 'The context for the person');
  const row = await env.DB.prepare(ONE_VISIBLE).bind(user.id, ref, teammate).first<Known & { person_key: string | null }>();
  if (!row) throw new RelationshipRefusal(404, 'not_found', NOT_FOUND);
  const since = new Date(Date.now() - 86400_000).toISOString().replace('T', ' ').slice(0, 19);
  const asked = await env.DB.prepare("SELECT COUNT(*) AS n FROM relationship_interactions WHERE requester_user_id = ? AND kind = 'intro_requested' AND created_at > ?")
    .bind(user.id, since).first<{ n: number }>();
  if (Number(asked?.n ?? 0) >= INTRO_REQUESTS_PER_DAY) throw new RelationshipRefusal(429, 'intro_rate_limited', `You have asked for ${INTRO_REQUESTS_PER_DAY} introductions today. Try again tomorrow.`);
  const id = uid();
  await env.DB.prepare(
    `INSERT INTO relationship_interactions (uid, kind, requester_user_id, teammate_user_id, team_key, contact_id, person_key, person_name, person_company, note, context_note)
     VALUES (?, 'intro_requested', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(id, user.id, teammate, row.team_key, ref, row.person_key, row.name, row.company, note, contextNote).run();
  await audit(env, user.id, teammate, 'access', `intro_request:${id}`);
  await notify(env, {
    userId: teammate, type: 'relationship_intro_requested', category: 'mentions',
    title: `${user.name || 'A teammate'} asks for an introduction`,
    body: `To ${personLine({ person_name: row.name, person_company: row.company })}. Nothing is sent until you decide.`,
    link: introLink(id), payload: { uid: id },
  }).catch(() => null);
  return viewOf(env, user, id);
}

export type LogFilter = { team?: string | null; status?: string | null; limit?: number; cursor?: string | null };

/**
 * #4611 finding 8 — THE LOG IS A PAGE NOW, AND ITS COUNTS ARE NOT THE PAGE'S.
 *
 * `LIMIT 100` with nothing after it covered SENT AND RECEIVED TOGETHER and then
 * split the one page into two lists. Three things followed from that, and all
 * three were invisible to the reader:
 *
 *   - A busy introducer's own asks were crowded out of their `sent` list by
 *     rows they had been asked, and the reverse. Neither list said so.
 *   - A pending request older than the newest hundred rows was in no list and
 *     so could not be answered — the whole point of the log.
 *   - A notification could name a request the log would not show, which is the
 *     target-retrieval criterion #4609's destination contract depends on.
 *
 * So: keyset pagination on `(created_at, id)` through `util/keyset.ts` (the
 * same cursor format #4701 established and `contacts.ts` now uses), and
 * `totals` from THEIR OWN aggregate over the whole filtered set — never from
 * the page. `sent_pending` and `received_pending` are in that aggregate too,
 * which is what lets the desk say "3 waiting on you" truthfully while showing
 * one page; `relationshipSummary` computed the same two numbers and nothing
 * read them.
 *
 * PENDING IS RETRIEVABLE ON ITS OWN, which it already was through
 * `?status=pending` — what was missing is that the filter ran inside the same
 * unbounded-then-truncated read, so `status=pending` returned the newest
 * hundred rows OF ALL STATUSES filtered down, not the newest hundred pending
 * ones. The filter is in the SQL, so now it is the latter.
 */
export type LogTotals = {
  sent: number; received: number; sent_pending: number; received_pending: number;
};

async function logTotals(env: Env, user: User, team: string | null, status: string | null): Promise<LogTotals> {
  const row = await env.DB.prepare(
    `SELECT
        COUNT(CASE WHEN requester_user_id = ? THEN 1 END) AS sent,
        COUNT(CASE WHEN teammate_user_id = ? THEN 1 END) AS received,
        COUNT(CASE WHEN requester_user_id = ? AND status = 'pending' THEN 1 END) AS sent_pending,
        COUNT(CASE WHEN teammate_user_id = ? AND status = 'pending' THEN 1 END) AS received_pending
       FROM relationship_interactions
      WHERE ? IN (requester_user_id, teammate_user_id) AND kind = 'intro_requested'
        AND (? IS NULL OR team_key = ?) AND (? IS NULL OR status = ?)`,
  ).bind(user.id, user.id, user.id, user.id, user.id, team, team, status, status)
    .first<{ sent: number; received: number; sent_pending: number; received_pending: number }>();
  // AN UNREADABLE AGGREGATE IS NOT ZERO. D1 throws on a failed read, so a null
  // row here means the statement answered without the columns — a bug, not an
  // empty log — and the caller's `failure()` says "could not be read" rather
  // than drawing four zeroes under a populated list.
  if (!row || !Number.isSafeInteger(Number(row.sent))) throw new Error('Unreadable count');
  return {
    sent: Number(row.sent), received: Number(row.received),
    sent_pending: Number(row.sent_pending), received_pending: Number(row.received_pending),
  };
}

/** The member's own requests, sent and received, filtered by team and status, with their follow-ups due. */
export async function introRequests(env: Env, user: User, filter: LogFilter = {}) {
  const team = filter.team ? String(filter.team) : null;
  const status = filter.status ? String(filter.status) : null;
  if (status && !(LOG_STATUSES as readonly string[]).includes(status)) {
    throw new RelationshipRefusal(400, 'status_invalid', 'Filter by pending, accepted, declined, made or withdrawn.');
  }
  // A team filter names one of the caller's own teams; any other key is 404, so the log never confirms another team exists.
  if (team && (team === '*' || !TEAM_KEY.test(team) || !await env.DB.prepare('SELECT 1 FROM team_memberships WHERE user_id = ? AND team_key = ?').bind(user.id, team).first())) {
    throw new RelationshipRefusal(404, 'not_found', NOT_FOUND);
  }
  const totals = await logTotals(env, user, team, status);
  const limit = Math.min(Math.max(Number(filter.limit) || LIST_PAGE_DEFAULT, 1), LIST_PAGE_MAX);
  // A malformed cursor is a refusal, never a silent restart at the newest page.
  let from: CursorKey[] | null = null;
  if (filter.cursor) {
    try { from = decodeCursor(String(filter.cursor), 2); } catch {
      throw new RelationshipRefusal(400, 'cursor_invalid', 'That page marker is not one this log gave. Open the log again from the start.');
    }
  }
  const page: unknown[] = [user.id, team, team, status, status];
  let keyset = '';
  if (from) {
    // Strictly after the cursor row in `(created_at DESC, id DESC)`.
    keyset = ' AND (created_at < ? OR (created_at = ? AND id < ?))';
    page.push(String(from[0]), String(from[0]), Number(from[1]));
  }
  const read = (await env.DB.prepare(
    `SELECT * FROM relationship_interactions
      WHERE ? IN (requester_user_id, teammate_user_id) AND kind = 'intro_requested'
        AND (? IS NULL OR team_key = ?) AND (? IS NULL OR status = ?)${keyset}
      ORDER BY created_at DESC, id DESC LIMIT ?`,
  ).bind(...page, limit + 1).all<Interaction>()).results || [];
  const { rows, hasMore } = trimPage(read, limit);
  const uids = rows.map((r) => r.uid);
  const outcomes = new Map<string, Outcome>();
  const followUps = new Map<string, FollowUp>();
  if (uids.length) {
    // The page's uids, bound as one JSON array: nothing is written into the statement.
    const list = JSON.stringify(uids);
    for (const o of (await env.DB.prepare(
      `SELECT parent_uid, outcome, outcome_note, recorded_by_user_id, created_at FROM relationship_interactions
        WHERE kind = 'outcome' AND parent_uid IN (SELECT value FROM json_each(?)) ORDER BY id`,
    ).bind(list).all<Outcome>()).results || []) outcomes.set(o.parent_uid, o);
    for (const f of (await env.DB.prepare(
      'SELECT request_uid, due_on, done_at, snoozed_until FROM relationship_follow_ups WHERE user_id = ? AND request_uid IN (SELECT value FROM json_each(?))',
    ).bind(user.id, list).all<FollowUp>()).results || []) followUps.set(f.request_uid, f);
  }
  const names = await namesOf(env, rows.flatMap((r) => [r.requester_user_id, r.teammate_user_id]));
  const ops = await deliveryOps(env, user, rows);
  const view = (r: Interaction) => interactionView(r, user.id, outcomes.get(r.uid) ?? null, followUps.get(r.uid) ?? null, names, ops.get(r.delivery_op_uid ?? '') ?? null);
  const last = rows[rows.length - 1];
  return {
    sent: rows.filter((r) => r.requester_user_id === user.id).map(view),
    received: rows.filter((r) => r.teammate_user_id === user.id).map(view),
    follow_ups_due: await followUpsDue(env, user),
    // EXPLICIT SCOPES: `totals` is the whole filtered log, `page_size` is what
    // `sent` and `received` hold between them. A reader printing one under the
    // other's label is the defect this names away.
    totals,
    page_size: rows.length,
    has_more: hasMore,
    next_cursor: hasMore && last ? encodeCursor([String(last.created_at), Number((last as Interaction & { id: number }).id)]) : null,
    limit,
  };
}

/**
 * #4611 finding 8 — the records behind a positive `follow_ups_due`.
 *
 * The count was unbounded and the log beside it was capped, so the desk could
 * say "7 follow-ups due" over a page holding none of them, and there was no
 * list to open. These are those rows, newest due first, by the same predicate
 * the count uses — so the two cannot disagree — and only ever the caller's own.
 */
export async function followUpsDueList(env: Env, user: User, on = today(), limit = LIST_PAGE_DEFAULT) {
  const take = Math.min(Math.max(Number(limit) || LIST_PAGE_DEFAULT, 1), LIST_PAGE_MAX);
  const rows = (await env.DB.prepare(
    `SELECT r.* FROM relationship_follow_ups f
       JOIN relationship_interactions r ON r.uid = f.request_uid AND r.kind = 'intro_requested'
      WHERE f.user_id = ? AND ? IN (r.requester_user_id, r.teammate_user_id) AND r.status IN ('accepted', 'made')
        AND f.done_at IS NULL AND COALESCE(CASE WHEN f.snoozed_until > f.due_on THEN f.snoozed_until END, f.due_on) <= ?
      ORDER BY COALESCE(CASE WHEN f.snoozed_until > f.due_on THEN f.snoozed_until END, f.due_on) ASC, r.id DESC LIMIT ?`,
  ).bind(user.id, user.id, on, take + 1).all<Interaction>()).results || [];
  const { rows: page, hasMore } = trimPage(rows, take);
  const followUps = new Map<string, FollowUp>();
  if (page.length) {
    for (const f of (await env.DB.prepare(
      'SELECT request_uid, due_on, done_at, snoozed_until FROM relationship_follow_ups WHERE user_id = ? AND request_uid IN (SELECT value FROM json_each(?))',
    ).bind(user.id, JSON.stringify(page.map((r) => r.uid))).all<FollowUp>()).results || []) followUps.set(f.request_uid, f);
  }
  const names = await namesOf(env, page.flatMap((r) => [r.requester_user_id, r.teammate_user_id]));
  const ops = await deliveryOps(env, user, page);
  return {
    items: page.map((r) => interactionView(r, user.id, null, followUps.get(r.uid) ?? null, names, ops.get(r.delivery_op_uid ?? '') ?? null)),
    due: await followUpsDue(env, user, on),
    has_more: hasMore,
    on,
  };
}

/** The caller's own follow-ups that are due today, on requests they are still on. Never anyone else's. */
export async function followUpsDue(env: Env, user: User, on = today()): Promise<number> {
  const r = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM relationship_follow_ups f
       JOIN relationship_interactions r ON r.uid = f.request_uid AND r.kind = 'intro_requested'
      WHERE f.user_id = ? AND ? IN (r.requester_user_id, r.teammate_user_id) AND r.status IN ('accepted', 'made')
        AND f.done_at IS NULL AND COALESCE(CASE WHEN f.snoozed_until > f.due_on THEN f.snoozed_until END, f.due_on) <= ?`,
  ).bind(user.id, user.id, on).first<{ n: number }>();
  return Number(r?.n ?? 0);
}

/**
 * The teammate's answer: accepted or declined ("Not now"), once, with an optional note the
 * asker reads. Made is not an answer: it is recorded when the intro is sent (`markMadeOnSend`).
 */
export async function decideIntro(env: Env, user: User, requestUid: string, decision: unknown, noteIn?: unknown) {
  if (decision !== 'accepted' && decision !== 'declined') {
    throw new RelationshipRefusal(400, 'decision_invalid', 'Choose accepted or declined. An introduction is made when you send it from the Email composer.');
  }
  const note = textOf(noteIn, 1000, 'decision_note_too_long', 'The note');
  const ask = await requestOf(env, user, requestUid, 'teammate');
  if (ask.status !== 'pending') throw new RelationshipRefusal(409, 'decided', 'This request has already been answered.');
  const at = now();
  const r = await env.DB.prepare(
    `UPDATE relationship_interactions SET status = ?, decided_at = ?, decision_note = ?, accepted_at = CASE WHEN ? = 'accepted' THEN ? END
      WHERE uid = ? AND teammate_user_id = ? AND kind = 'intro_requested' AND status = 'pending'`,
  ).bind(decision, at, note, decision, at, requestUid, user.id).run();
  if (!(r.meta?.changes ?? 0)) throw new RelationshipRefusal(409, 'decided', 'This request has already been answered.');
  await event(env, ask, decision === 'accepted' ? 'intro_accepted' : 'intro_declined', decision, at);
  await audit(env, user.id, ask.requester_user_id, 'access', `intro_${decision}:${requestUid}`);
  await notify(env, {
    userId: ask.requester_user_id, type: 'relationship_intro_answered', category: 'mentions',
    title: decision === 'accepted' ? 'Your introduction request was accepted' : 'Your introduction request was declined',
    body: `${personLine(ask)}.${note ? ' There is a note for you.' : ''}`, link: introLink(requestUid), payload: { uid: requestUid },
  }).catch(() => null);
  return viewOf(env, user, requestUid);
}

/** The asker withdraws a request the teammate has not answered yet. */
export async function withdrawIntro(env: Env, user: User, requestUid: string) {
  const ask = await requestOf(env, user, requestUid, 'asker');
  if (ask.status !== 'pending') throw new RelationshipRefusal(409, 'not_pending', 'Only a request that has not been answered can be withdrawn.');
  const at = now();
  const r = await env.DB.prepare(
    "UPDATE relationship_interactions SET status = 'withdrawn', withdrawn_at = ? WHERE uid = ? AND requester_user_id = ? AND kind = 'intro_requested' AND status = 'pending'",
  ).bind(at, requestUid, user.id).run();
  if (!(r.meta?.changes ?? 0)) throw new RelationshipRefusal(409, 'not_pending', 'Only a request that has not been answered can be withdrawn.');
  await event(env, ask, 'intro_withdrawn', 'withdrawn', at);
  await audit(env, user.id, ask.teammate_user_id, 'access', `intro_withdrawn:${requestUid}`);
  await notify(env, {
    userId: ask.teammate_user_id, type: 'relationship_intro_withdrawn', category: 'mentions',
    title: `${user.name || 'A teammate'} withdrew an introduction request`, body: `${personLine(ask)}. Nothing more is needed from you.`,
    link: introLink(requestUid), payload: { uid: requestUid },
  }).catch(() => null);
  return viewOf(env, user, requestUid);
}

/**
 * Before the Email composer sends an intro: the caller must be the teammate on an accepted request.
 * Checked before anything goes out, so a send for someone else's request never leaves.
 */
export async function introForSend(env: Env, user: User, requestUid: unknown) {
  const ask = await requestOf(env, user, String(requestUid ?? ''), 'teammate');
  if (ask.status === 'made') throw new RelationshipRefusal(409, 'intro_already_made', 'This introduction has already been made.');
  if (ask.status !== 'accepted') throw new RelationshipRefusal(409, 'intro_not_accepted', 'Accept the request before writing the intro.');
  return ask;
}

/**
 * The intro left the introducer's own mailbox: the request is made. The proof is the sent-log row
 * (`mail_sent.uid`), or the send operation the provider accepted (D4665: its uid is the sent-log row's uid,
 * so a sent-log write that failed alone does not leave a delivered intro unrecorded). D4604: only the
 * operation that holds the delivery (or, for a request sent before migration 202611090834, any) makes it.
 * The event and the notice follow only a write that changed the row.
 */
export async function markMadeOnSend(env: Env, user: User, requestUid: string, sentUid: string) {
  const sent = await env.DB.prepare(
    `SELECT 1 FROM mail_sent WHERE uid = ?1 AND user_id = ?2 AND sent_at IS NOT NULL AND error IS NULL
     UNION ALL SELECT 1 FROM mail_send_ops WHERE uid = ?1 AND user_id = ?2 AND state = 'accepted' LIMIT 1`,
  ).bind(sentUid, user.id).first();
  if (!sent) throw new RelationshipRefusal(409, 'intro_not_sent', 'The intro was not sent, so it is not recorded as made.');
  const ask = await requestOf(env, user, requestUid, 'teammate');
  const at = now();
  const r = await env.DB.prepare(
    `UPDATE relationship_interactions SET status = 'made', made_at = ?, mail_sent_uid = ?, delivery_op_uid = COALESCE(delivery_op_uid, ?)
      WHERE uid = ? AND teammate_user_id = ? AND kind = 'intro_requested' AND status = 'accepted'
        AND (delivery_op_uid IS NULL OR delivery_op_uid = ?)`,
  ).bind(at, sentUid, sentUid, requestUid, user.id, sentUid).run();
  if (!(r.meta?.changes ?? 0)) return null;
  await event(env, ask, 'intro_made', 'made', at, { mail_sent_uid: sentUid });
  await audit(env, user.id, ask.requester_user_id, 'access', `intro_made:${requestUid}`);
  await notify(env, {
    userId: ask.requester_user_id, type: 'relationship_intro_answered', category: 'mentions',
    title: 'Your introduction was made', body: `${personLine(ask)}.`, link: introLink(requestUid), payload: { uid: requestUid },
  }).catch(() => null);
  return viewOf(env, user, requestUid);
}

const UNCONFIRMED = 'An earlier send of this introduction is not confirmed yet. On Network › Introductions, say whether it arrived before sending it again.';

/**
 * D4604: the send operation `opUid` claims the delivery of an accepted intro, before the nonce is spent and before any
 * provider I/O. One conditional UPDATE: the request is still accepted, and no other operation that is pending, accepted or
 * uncertain holds it (a refused one, or one discarded before it was admitted, releases it). When another holds it, nothing
 * is sent: an accepted holder is reconciled to made instead, an unconfirmed one is the teammate's to answer first.
 */
export async function claimIntroDelivery(env: Env, user: User, requestUid: string, opUid: string): Promise<void> {
  const r = await env.DB.prepare(
    `UPDATE relationship_interactions SET delivery_op_uid = ?1
      WHERE uid = ?2 AND teammate_user_id = ?3 AND kind = 'intro_requested' AND status = 'accepted'
        AND (delivery_op_uid IS NULL OR delivery_op_uid = ?1 OR NOT EXISTS (
          SELECT 1 FROM mail_send_ops o WHERE o.uid = relationship_interactions.delivery_op_uid AND o.user_id = ?3
             AND o.state IN ('pending', 'accepted', 'uncertain')))`,
  ).bind(opUid, requestUid, user.id).run();
  if ((r.meta?.changes ?? 0) === 1) return;
  const ask = await requestOf(env, user, requestUid, 'teammate');
  if (ask.status === 'made') throw new RelationshipRefusal(409, 'intro_already_made', 'This introduction has already been made.');
  if (ask.status !== 'accepted' || !ask.delivery_op_uid) throw new RelationshipRefusal(409, 'intro_not_accepted', 'Accept the request before writing the intro.');
  const holder = await opByUid(env, user, ask.delivery_op_uid);
  if (holder?.state === 'accepted') {
    await markMadeOnSend(env, user, requestUid, holder.uid).catch(() => null);
    throw new RelationshipRefusal(409, 'intro_already_sent', 'This introduction was already sent, so it was not sent again. Its record is brought up to date.');
  }
  throw new RelationshipRefusal(409, 'intro_delivery_unconfirmed', UNCONFIRMED);
}

/**
 * D4604: the teammate's recovery of an intro whose delivery attempt is recorded but whose request is not made. A delivery the
 * provider accepted is recorded as made from that operation; nothing is sent. An unconfirmed one waits for the teammate's
 * word on the send (`POST /api/mail/send/operations/:uid/resolve`), and one that did not go out is sent again from the composer.
 */
export async function reconcileIntroDelivery(env: Env, user: User, requestUid: string) {
  const ask = await requestOf(env, user, requestUid, 'teammate');
  if (ask.status === 'made') return viewOf(env, user, requestUid);
  if (ask.status !== 'accepted') throw new RelationshipRefusal(409, 'intro_not_accepted', 'Accept the request before writing the intro.');
  const op = ask.delivery_op_uid ? await opByUid(env, user, ask.delivery_op_uid) : null;
  if (op?.state === 'accepted') {
    await markMadeOnSend(env, user, requestUid, op.uid);
    return viewOf(env, user, requestUid);
  }
  if (op && (op.state === 'pending' || op.state === 'uncertain')) throw new RelationshipRefusal(409, 'intro_delivery_unconfirmed', UNCONFIRMED);
  throw new RelationshipRefusal(409, 'intro_not_sent', 'This introduction has not been sent. Write it again from the Email composer.');
}

/** D4604: the intro whose delivery the caller's operation holds, if any — for the member's word on an unconfirmed send. */
export async function introHeldBy(env: Env, user: User, opUid: string): Promise<string | null> {
  const row = await env.DB.prepare(
    "SELECT uid FROM relationship_interactions WHERE delivery_op_uid = ? AND teammate_user_id = ? AND kind = 'intro_requested' LIMIT 1",
  ).bind(opUid, user.id).first<{ uid: string }>();
  return row?.uid ?? null;
}

/** Either side records what came of a made introduction. The latest recorded outcome is the one the log reads. */
export async function recordOutcome(env: Env, user: User, requestUid: string, b: { outcome?: unknown; note?: unknown }) {
  if (!(OUTCOMES as readonly unknown[]).includes(b.outcome)) {
    throw new RelationshipRefusal(400, 'outcome_invalid', 'Choose meeting held, replied, no reply or not a fit.');
  }
  const note = textOf(b.note, 500, 'outcome_note_too_long', 'The note');
  const ask = await requestOf(env, user, requestUid, 'either');
  if (ask.status !== 'made') throw new RelationshipRefusal(409, 'intro_not_made', 'An outcome is recorded once the introduction has been made.');
  await event(env, ask, 'outcome', 'made', now(), { outcome: String(b.outcome), outcome_note: note, recorded_by: user.id });
  const other = user.id === ask.requester_user_id ? ask.teammate_user_id : ask.requester_user_id;
  await audit(env, user.id, other, 'access', `intro_outcome:${requestUid}`);
  return viewOf(env, user, requestUid);
}

async function followUpOf(env: Env, user: User, requestUid: string) {
  const ask = await requestOf(env, user, requestUid, 'either');
  if (ask.status !== 'accepted' && ask.status !== 'made') throw new RelationshipRefusal(409, 'follow_up_unavailable', 'A follow-up is set on an accepted or made introduction.');
  return ask;
}

/** Sets (or moves) the caller's own follow-up on a request. It reopens a done one. */
export async function setFollowUp(env: Env, user: User, requestUid: string, b: { due_on?: unknown }) {
  const due = dayOf(b.due_on, 'due_on_invalid', 'the follow-up date');
  await followUpOf(env, user, requestUid);
  const at = now();
  await env.DB.prepare(
    `INSERT INTO relationship_follow_ups (uid, request_uid, user_id, due_on, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (request_uid, user_id) DO UPDATE SET due_on = excluded.due_on, done_at = NULL, snoozed_until = NULL, updated_at = excluded.updated_at`,
  ).bind(uid(), requestUid, user.id, due, at).run();
  return viewOf(env, user, requestUid);
}

async function changeFollowUp(env: Env, user: User, requestUid: string, sql: string, binds: unknown[]) {
  await followUpOf(env, user, requestUid);
  const r = await env.DB.prepare(sql).bind(...binds, now(), requestUid, user.id).run();
  if (!(r.meta?.changes ?? 0)) throw new RelationshipRefusal(404, 'follow_up_not_found', 'There is no follow-up on this introduction. Set one first.');
  return viewOf(env, user, requestUid);
}

export const followUpDone = (env: Env, user: User, requestUid: string) =>
  changeFollowUp(env, user, requestUid, 'UPDATE relationship_follow_ups SET done_at = ?2, updated_at = ?2 WHERE request_uid = ?3 AND user_id = ?4', [now()]);

export function snoozeFollowUp(env: Env, user: User, requestUid: string, b: { until?: unknown }) {
  const until = dayOf(b.until, 'until_invalid', 'the date to snooze to');
  if (until <= today()) throw new RelationshipRefusal(400, 'until_not_future', 'Snooze to a date after today.');
  return changeFollowUp(env, user, requestUid,
    'UPDATE relationship_follow_ups SET snoozed_until = ?1, done_at = NULL, updated_at = ?2 WHERE request_uid = ?3 AND user_id = ?4', [until]);
}
