/**
 * D10645 part 2 (#10645): a member's private event decision, field notes and follow-ups.
 *
 * RULES
 *   · A brief belongs to its author. Nobody else reads it, an admin included; another member's is not found.
 *   · A date is confirmed by an official source only. An announcement stays unconfirmed, and reminders wait. For a
 *     StudioOS event the event's own row is the source, read live, so a move or a cancellation reaches the brief.
 *   · A note is private until its author shares it with the team of one venture they are on, and the share can be taken
 *     back. The reader's and the author's place on that team is checked again on every read.
 *   · A badge scan stores the organisation and the time. It is not permission to contact anyone.
 *   · A follow-up needs an owner, a purpose and a permitted use, and there is one per organisation.
 *   · An answer is accepted only by the standing decision on the packet version it is linked to (#10613), read each time.
 *     A question nobody linked is not recorded, never refused. Only the member's own packets can be linked.
 *   · Nothing here writes to an event, a listing or a directory, and nothing is sent.
 */
import type { Env, User } from '../types';

export class EventDecisionRefusal extends Error {
  readonly status: 400 | 404 | 409;
  readonly code: string;
  constructor(status: 400 | 404 | 409, code: string, message: string) { super(message); this.status = status; this.code = code; }
}
const no = (status: 400 | 404 | 409, code: string, message: string) => new EventDecisionRefusal(status, code, message);
const invalid = (message: string) => no(400, 'invalid_field', message);

export const CHOICES = ['in_person', 'remote', 'host', 'decline'] as const;
export type Choice = (typeof CHOICES)[number];
const LEVELS = ['low', 'medium', 'high'];
const DAY = 86_400_000;
export const REVIEW_AFTER_DAYS = 30;

// ─────────────────────────────────────────────────────────────── fields

type Body = Record<string, unknown>;
/** Only the named fields: a person's name or address sent with a note is refused, never dropped in silence. */
function only(b: Body, keys: readonly string[]) {
  const extra = Object.keys(b).find((k) => !keys.includes(k));
  if (extra) throw no(400, 'unknown_field', `“${extra.slice(0, 40)}” is not recorded here.`);
}
function text(v: unknown, what: string, max: number, required = false): string | null {
  if (v === undefined || v === null || v === '') { if (required) throw invalid(`${what} is required.`); return null; }
  const t = typeof v === 'string' ? v.trim() : '';
  if (!t && typeof v === 'string' && !required) return null;
  if (!t || t.length > max) throw invalid(`${what} is text of up to ${max} characters.`);
  return t;
}
function oneOf<T extends string>(v: unknown, what: string, from: readonly T[]): T | null {
  if (v === undefined || v === null || v === '') return null;
  if (!from.includes(v as T)) throw invalid(`${what} is not one of the choices.`);
  return v as T;
}
/** A day that is on the calendar. `Date` turns 30 February into 2 March, so it is read back and compared. */
const realDay = (s: string) => { const ms = Date.parse(`${s}T00:00:00Z`); return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === s; };
/** An instant with its own offset, as the UTC text D1 stores. */
function instant(v: unknown, what: string, required = false): string | null {
  if (v === undefined || v === null || v === '') { if (required) throw invalid(`${what} is required.`); return null; }
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(v) || !realDay(v.slice(0, 10)) || Number.isNaN(Date.parse(v))) throw invalid(`${what} needs a date and time with its offset.`);
  return new Date(v).toISOString().slice(0, 19).replace('T', ' ');
}
function zone(v: unknown, required: boolean): string | null {
  if (v === undefined || v === null || v === '') { if (required) throw invalid('The time zone is required.'); return null; }
  try { return new Intl.DateTimeFormat('en', { timeZone: String(v) }).resolvedOptions().timeZone; } catch { throw invalid('That time zone is not known.'); }
}
function day(v: unknown, what: string): string | null {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || !realDay(v)) throw invalid(`${what} is a day like 2026-10-02.`);
  return v;
}
function link(v: unknown, what: string): string | null {
  const t = text(v, what, 2000);
  if (!t) return null;
  let u: URL; try { u = new URL(t); } catch { throw invalid(`${what} is not a web address.`); }
  if (u.protocol !== 'https:' || u.username || u.password) throw invalid(`${what} is an https address.`);
  return u.href;
}
const uidOk = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v);
const id = (v: unknown, what: string): number => { if (!Number.isSafeInteger(v) || (v as number) <= 0) throw invalid(`${what} is not valid.`); return v as number; };

const LEGAL = new Set(['ltd', 'limited', 'llc', 'inc', 'corp', 'co', 'bv', 'nv', 'gmbh', 'ag', 'sa', 'sas', 'sarl', 'srl', 'spa', 'oy', 'ab', 'as', 'aps', 'plc', 'lda', 'pte']);
/** One key for an organisation's spellings: no case, accents, punctuation or trailing legal form. Only accents are dropped: a Hindi or Thai vowel sign is a combining mark too, and part of the name. */
export function orgKey(name: string): string {
  const words = name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/(?<=\b\p{L})\.(?=\p{L}\b)/gu, '').split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);
  while (words.length > 1 && LEGAL.has(words.at(-1)!)) words.pop();
  return words.join(' ');
}
function organisation(v: unknown, required: boolean) {
  const name = text(v, 'The organisation', 160, required);
  if (!name) return { name: null, key: null };
  const k = orgKey(name);
  if (!k) throw invalid('The organisation needs a name.');
  return { name, key: k };
}

export type Option = { money_minor: number | null; days: number | null; resolves: string | null; access: string | null; note: string | null };
/** Each option's cost and time. Left out is not recorded; 0 is a cost of nothing. */
export function readOptions(v: unknown): Record<Choice, Option> {
  const o = v === undefined || v === null ? {} : v;
  if (typeof o !== 'object' || Array.isArray(o)) throw invalid('The options are not readable.');
  only(o as Body, CHOICES);
  return Object.fromEntries(CHOICES.map((c) => {
    const x = (o as Record<string, unknown>)[c] ?? {};
    if (typeof x !== 'object' || Array.isArray(x)) throw invalid('An option is not readable.');
    const i = x as Body;
    only(i, ['money_minor', 'days', 'resolves', 'access', 'note']);
    const money = i.money_minor ?? null, days = i.days ?? null;
    if (money !== null && (!Number.isSafeInteger(money) || (money as number) < 0 || (money as number) > 1e12)) throw invalid('A cost is a whole number of the currency’s smallest unit, 0 or more.');
    if (days !== null && (typeof days !== 'number' || !Number.isFinite(days) || days < 0 || days > 365 || days * 4 !== Math.round(days * 4))) throw invalid('Your time is in quarter days, up to 365.');
    return [c, { money_minor: money, days, resolves: oneOf(i.resolves, 'Whether it resolves the question', ['likely', 'partly', 'no']), access: oneOf(i.access, 'Access confidence', LEVELS), note: text(i.note, 'The note', 300) }];
  })) as Record<Choice, Option>;
}

// ─────────────────────────────────────────────────────────────── briefs

type BriefRow = {
  id: number; uid: string; user_id: number; event_id: number | null; title: string; place: string | null; starts_at: string | null; ends_at: string | null; timezone: string | null;
  announced_for: string | null; date_source_kind: 'official' | 'announcement' | null; date_source_url: string | null; date_read_on: string | null; cancelled_at: string | null;
  primary_question: string | null; secondary_1: string | null; secondary_2: string | null; access_confidence: string | null; access_reason: string | null;
  rights: string | null; rights_source: string | null; alternative: string | null; currency: string | null; options_json: string; aliases_json: string; choice: Choice | null; decided_at: string | null; revision: number; updated_at: string;
};
type EventRow = { id: number; title: string; starts_at: string; ends_at: string | null; timezone: string; status: string; admin_published: number; approved_at: string | null };
/** Which of these events the member may see: `visibleEventIds`, passed in so this file imports no route. */
export type SeeEvents = (events: any[]) => Promise<number[]>;

/** The calendar day an instant falls on where the event is. */
function dayIn(ms: number, timeZone: string | null): string {
  try { return new Intl.DateTimeFormat('en-CA', { timeZone: timeZone || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(ms); } catch { return new Date(ms).toISOString().slice(0, 10); }
}
const stamp = (s: string) => Date.parse(`${s.replace(' ', 'T').replace(/Z$/, '')}Z`);

/** When the event is, and whether that can be relied on. */
export function dateOf(b: BriefRow, event: EventRow | null | undefined) {
  if (b.event_id != null) {
    // `undefined`: the event exists but this member may no longer see it, so nothing about it is said.
    if (!event) return { state: 'unavailable' as const, source: null, starts_at: null, ends_at: null, timezone: null, announced_for: null };
    return { state: event.status === 'cancelled' ? 'cancelled' as const : 'verified' as const, source: { kind: 'studioos_event', url: null, read_on: null },
      starts_at: event.starts_at, ends_at: event.ends_at, timezone: event.timezone, announced_for: null };
  }
  const official = b.date_source_kind === 'official' && !!b.date_source_url && !!b.date_read_on && !!b.starts_at && !!b.timezone;
  return { state: b.cancelled_at ? 'cancelled' as const : official ? 'verified' as const : 'unconfirmed' as const,
    source: b.date_source_kind ? { kind: b.date_source_kind, url: b.date_source_url, read_on: b.date_read_on } : null,
    starts_at: b.starts_at, ends_at: b.ends_at, timezone: b.timezone, announced_for: b.announced_for };
}
/** Whether a reminder may be set. Nothing on main sends one yet; this is the rule it must follow. */
export function reminderOf(date: ReturnType<typeof dateOf>, now: number) {
  if (date.state !== 'verified') return { allowed: false, reason: date.state === 'cancelled' ? 'event_cancelled' : date.state === 'unavailable' ? 'event_unavailable' : 'date_not_verified' };
  return stamp(date.starts_at!) <= now ? { allowed: false, reason: 'event_started' } : { allowed: true, reason: null };
}

const questionsOf = (b: BriefRow) => [b.primary_question, b.secondary_1, b.secondary_2].flatMap((q, i) => (q ? [{ index: i, text: q }] : []));
function shapeBrief(b: BriefRow, event: EventRow | null | undefined, now: number) {
  const date = dateOf(b, event);
  return {
    uid: b.uid, event_id: b.event_id, title: event?.title ?? b.title, place: b.place, date, reminder: reminderOf(date, now), questions: questionsOf(b),
    access: { confidence: b.access_confidence, reason: b.access_reason }, rights: { text: b.rights, source: b.rights_source }, alternative: b.alternative,
    currency: b.currency, options: JSON.parse(b.options_json), decision: b.choice ? { choice: b.choice, decided_at: b.decided_at } : null, revision: b.revision, updated_at: b.updated_at,
  };
}

async function eventsFor(env: Env, rows: BriefRow[], see: SeeEvents) {
  const ids = [...new Set(rows.flatMap((r) => (r.event_id == null ? [] : [r.event_id])))];
  if (!ids.length) return new Map<number, EventRow>();
  const found = (await env.DB.prepare('SELECT * FROM events WHERE id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(ids)).all<EventRow>()).results;
  // A cancelled event is hidden from everyone but its host and guests. A member who could see it is told it was cancelled,
  // so it is asked about as it was; one that is private to them now stays unavailable. Cancelling also clears
  // `admin_published` (routes/events.ts), so `approved_at` is what says a public event was public.
  const visible = new Set(await see(found.map((e) => (e.status === 'cancelled' ? { ...e, status: 'published', admin_published: e.approved_at ? 1 : e.admin_published } : e))));
  return new Map(found.filter((e) => visible.has(e.id)).map((e) => [e.id, e]));
}
const mine = async (env: Env, user: User, uid: unknown) => {
  const row = uidOk(uid) ? await env.DB.prepare('SELECT * FROM event_briefs WHERE uid = ? AND user_id = ?').bind(uid, user.id).first<BriefRow>() : null;
  if (!row) throw no(404, 'brief_not_found', 'That brief is not one of yours.');
  return row;
};
const eventOf = async (env: Env, b: BriefRow, see: SeeEvents) => (b.event_id == null ? null : (await eventsFor(env, [b], see)).get(b.event_id));

export async function listBriefs(env: Env, user: User, see: SeeEvents, now: number) {
  const rows = (await env.DB.prepare('SELECT * FROM event_briefs WHERE user_id = ? ORDER BY id DESC LIMIT 200').bind(user.id).all<BriefRow>()).results;
  const events = await eventsFor(env, rows, see);
  return rows.map((b) => shapeBrief(b, b.event_id == null ? null : events.get(b.event_id), now));
}

const DATE_KEYS = ['starts_at', 'ends_at', 'timezone', 'announced_for', 'date_source_kind', 'date_source_url', 'date_read_on', 'cancelled'] as const;
const EDIT_KEYS = ['title', 'place', ...DATE_KEYS, 'primary_question', 'secondary_questions', 'access_confidence', 'access_reason', 'rights', 'rights_source', 'alternative', 'currency', 'options'] as const;
const has = (b: Body, k: string) => Object.prototype.hasOwnProperty.call(b, k);

/** The columns a body sets. What it leaves out is left alone. */
function columnsOf(b: Body, linked: boolean, now: number): Record<string, unknown> {
  const c: Record<string, unknown> = {};
  if (linked && DATE_KEYS.some((k) => has(b, k))) throw no(400, 'event_owns_date', 'This is a StudioOS event, so its own page sets the date.');
  const put = (k: string, read: () => unknown) => { if (has(b, k)) c[k] = read(); };
  put('title', () => text(b.title, 'The title', 200, true));
  put('place', () => text(b.place, 'The place', 200));
  put('starts_at', () => instant(b.starts_at, 'The start'));
  put('ends_at', () => instant(b.ends_at, 'The end'));
  put('timezone', () => zone(b.timezone, false));
  put('announced_for', () => text(b.announced_for, 'When it was announced for', 120));
  put('date_source_kind', () => oneOf(b.date_source_kind, 'The date source', ['official', 'announcement'] as const));
  put('date_source_url', () => link(b.date_source_url, 'The date source'));
  put('date_read_on', () => day(b.date_read_on, 'The day you read it'));
  if (typeof c.date_read_on === 'string' && Date.parse(`${c.date_read_on}T00:00:00Z`) > now + DAY) throw invalid('The day you read the date is in the future.');
  if (has(b, 'cancelled')) { if (typeof b.cancelled !== 'boolean') throw invalid('Cancelled is yes or no.'); c.cancelled_at = b.cancelled ? new Date(now).toISOString().slice(0, 19).replace('T', ' ') : null; }
  put('primary_question', () => text(b.primary_question, 'The primary question', 300));
  if (has(b, 'secondary_questions')) {
    const q = b.secondary_questions ?? [];
    if (!Array.isArray(q) || q.length > 2) throw no(400, 'too_many_questions', 'A brief has one primary question and up to two more.');
    const two = q.map((x) => text(x, 'A secondary question', 300, true));
    c.secondary_1 = two[0] ?? null; c.secondary_2 = two[1] ?? null;
  }
  put('access_confidence', () => oneOf(b.access_confidence, 'Access confidence', LEVELS));
  put('access_reason', () => text(b.access_reason, 'Why', 500));
  put('rights', () => text(b.rights, 'The rights', 1000));
  put('rights_source', () => text(b.rights_source, 'Where the rights are written', 300));
  put('alternative', () => text(b.alternative, 'The alternative', 500));
  put('currency', () => { const t = text(b.currency, 'The currency', 3); if (t && !/^[A-Z]{3}$/.test(t)) throw invalid('The currency is three capital letters.'); return t; });
  if (has(b, 'options')) c.options_json = JSON.stringify(readOptions(b.options));
  return c;
}
/** Rules across fields, on the row as it would be saved. */
function coherent(b: Partial<BriefRow>) {
  if (b.ends_at && (!b.starts_at || b.ends_at <= b.starts_at)) throw invalid('The end is after the start.');
  if (b.date_source_kind === 'official' && (!b.starts_at || !b.timezone || !b.date_source_url || !b.date_read_on)) {
    throw no(400, 'date_source_incomplete', 'An official date needs the date, its time zone, where you read it and when.');
  }
  const costs = Object.values(JSON.parse(b.options_json || '{}') as Record<string, Option>).some((o) => (o.money_minor ?? 0) > 0);
  if (costs && !b.currency) throw invalid('Say which currency the costs are in.');
}

export async function createBrief(env: Env, user: User, b: Body, see: SeeEvents, now: number) {
  only(b, ['event_id', ...EDIT_KEYS]);
  let event: EventRow | null = null;
  if (b.event_id !== undefined && b.event_id !== null) {
    const row = await env.DB.prepare('SELECT * FROM events WHERE id = ?').bind(id(b.event_id, 'The event')).first<EventRow>();
    if (!row || !(await see([row])).includes(row.id)) throw no(404, 'event_not_found', 'That event is not available to you.');
    event = row;
  }
  const c = columnsOf(event ? { title: event.title, ...b } : { ...b, title: b.title ?? null }, !!event, now);
  coherent(c as Partial<BriefRow>);
  const uid = crypto.randomUUID();
  try {
    await env.DB.prepare(`INSERT INTO event_briefs (uid, user_id, event_id, title, place, starts_at, ends_at, timezone, announced_for, date_source_kind, date_source_url, date_read_on, cancelled_at,
        primary_question, secondary_1, secondary_2, access_confidence, access_reason, rights, rights_source, alternative, currency, options_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(uid, user.id, event?.id ?? null, ...valuesOf({ ...EMPTY, ...c })).run();
  } catch (e) {
    if (event && /UNIQUE/i.test(String((e as Error)?.message ?? e))) throw no(409, 'brief_exists', 'You already have a brief for this event.');
    throw e;
  }
  return shapeBrief(await mine(env, user, uid), event, now);
}

/** Every column a member writes, in the order both statements name them. */
const EMPTY = { options_json: '{}' };
const valuesOf = (b: Record<string, unknown>) => (['title', 'place', 'starts_at', 'ends_at', 'timezone', 'announced_for', 'date_source_kind', 'date_source_url', 'date_read_on', 'cancelled_at',
  'primary_question', 'secondary_1', 'secondary_2', 'access_confidence', 'access_reason', 'rights', 'rights_source', 'alternative', 'currency', 'options_json'] as const).map((k) => b[k] ?? null);

/**
 * Where each question went when a brief is saved again, by its old place: a question is known by its words. One whose
 * words changed is the same question while it keeps its place: the primary one has its own field, and a secondary one is
 * sure of its place only when none was taken off. Null: it is not on the brief now.
 */
function questionsAfter(was: BriefRow, next: BriefRow): Map<number, number | null> {
  const old = questionsOf(was), now = questionsOf(next), left = [...now], to = new Map<number, number | null>();
  const match = (same: (o: { index: number; text: string }, n: { index: number; text: string }) => boolean) => {
    for (const o of old) { const i = to.has(o.index) ? -1 : left.findIndex((n) => same(o, n)); if (i >= 0) to.set(o.index, left.splice(i, 1)[0].index); }
  };
  match((o, n) => o.text === n.text && o.index === n.index);
  match((o, n) => o.text === n.text);
  match((o, n) => o.index === n.index && (o.index === 0 || now.length >= old.length));
  for (const o of old) if (!to.has(o.index)) to.set(o.index, null);
  return to;
}
const changed = () => no(409, 'brief_changed', 'This brief was changed since you opened it. Nothing was saved. Read it again.');
export async function updateBrief(env: Env, user: User, uid: string, b: Body, see: SeeEvents, now: number) {
  only(b, ['expected_revision', ...EDIT_KEYS]);
  const row = await mine(env, user, uid);
  if (b.expected_revision !== row.revision) throw changed();
  const { expected_revision: _, ...fields } = b;
  // What was compared is part of the decision, so it stays as it was decided. The date can still move.
  if (row.choice && Object.keys(fields).some((k) => !(DATE_KEYS as readonly string[]).includes(k))) throw no(409, 'decision_recorded', 'The decision is recorded, so what it compared stays as it was.');
  const c = columnsOf(fields, row.event_id != null, now);
  const next = { ...row, ...c };
  coherent(next as BriefRow);
  const to = questionsAfter(row, next as BriefRow);
  const off = questionsOf(row).filter((q) => to.get(q.index) === null);
  if (off.length) {
    const asked = await env.DB.prepare('SELECT question FROM event_notes WHERE brief_id = ? AND question IN (SELECT value FROM json_each(?)) ORDER BY question LIMIT 1').bind(row.id, JSON.stringify(off.map((q) => q.index))).first<{ question: number }>();
    if (asked) throw no(409, 'question_has_notes', `Your notes answer “${off.find((q) => q.index === asked.question)!.text}”, so it stays on the brief. You can reword it in its place. Nothing was saved.`);
  }
  // Every column is written, over the one revision they were read at, so nothing saved in between is lost.
  const save = env.DB.prepare(`UPDATE event_briefs SET title = ?, place = ?, starts_at = ?, ends_at = ?, timezone = ?, announced_for = ?, date_source_kind = ?, date_source_url = ?, date_read_on = ?, cancelled_at = ?,
      primary_question = ?, secondary_1 = ?, secondary_2 = ?, access_confidence = ?, access_reason = ?, rights = ?, rights_source = ?, alternative = ?, currency = ?, options_json = ?,
      revision = revision + 1, updated_at = datetime('now') WHERE id = ? AND revision = ?`).bind(...valuesOf(next), row.id, row.revision);
  // A note keeps a question's place, so it moves with its question, in the same save and over the same revision.
  const move = env.DB.prepare(`UPDATE event_notes SET question = json_extract(?, '$."' || question || '"') WHERE brief_id = ? AND question IS NOT NULL AND EXISTS (SELECT 1 FROM event_briefs WHERE id = ? AND revision = ?)`)
    .bind(JSON.stringify(Object.fromEntries(to)), row.id, row.id, row.revision);
  const r = (await env.DB.batch([...([...to].some(([a, z]) => a !== z) ? [move] : []), save])).at(-1)!;
  if (!r.meta.changes) throw changed();
  return readBrief(env, user, uid, see, now);
}
export async function decide(env: Env, user: User, uid: string, b: Body, see: SeeEvents, now: number) {
  only(b, ['choice', 'expected_revision']);
  const row = await mine(env, user, uid);
  const choice = oneOf(b.choice, 'The decision', CHOICES);
  if (!choice) throw invalid('Choose one of the four options.');
  if (row.choice) throw no(409, 'decision_recorded', 'This decision is already recorded.');
  if (b.expected_revision !== row.revision) throw changed();
  if (dateOf(row, await eventOf(env, row, see)).state === 'cancelled') throw no(409, 'event_cancelled', 'This event was cancelled.');
  if (!row.primary_question) throw no(409, 'question_required', 'Write the question this event can resolve first.');
  if (choice === 'decline' && !row.alternative) throw no(409, 'alternative_required', 'Say what you will do instead before you decline.');
  const r = await env.DB.prepare(`UPDATE event_briefs SET choice = ?, decided_at = datetime('now'), revision = revision + 1, updated_at = datetime('now') WHERE id = ? AND revision = ? AND choice IS NULL`).bind(choice, row.id, row.revision).run();
  if (!r.meta.changes) throw changed();
  return readBrief(env, user, uid, see, now);
}

// ─────────────────────────────────────────────────────────────── a venture's team

/** On the venture's own team: its founder, or an accepted member who is not an outside advisor. An admin is not, by role. */
async function onTeam(env: Env, userId: number, projectId: number): Promise<boolean> {
  return !!(await env.DB.prepare(`SELECT 1 AS yes FROM projects p JOIN users u ON u.id = ?
      WHERE p.id = ? AND p.deleted_at IS NULL AND ((u.founder_id IS NOT NULL AND u.founder_id = p.founder_id)
        OR EXISTS (SELECT 1 FROM project_members m WHERE m.project_id = p.id AND m.user_id = u.id AND m.status = 'accepted' AND m.role <> 'advisor'))`).bind(userId, projectId).first());
}
const teamOf = async (env: Env, user: User, projectId: unknown) => {
  const p = id(projectId, 'The venture');
  if (!(await onTeam(env, user.id, p))) throw no(404, 'venture_not_found', 'That venture is not one of yours.');
  return p;
};

/** The organisation a name means on this brief: a name merged into another stays merged when it is typed again. */
function keyOn(b: BriefRow, key: string): string {
  const aliases = JSON.parse(b.aliases_json || '{}') as Record<string, string>;
  let k = key;
  for (let i = 0; i < 100 && Object.prototype.hasOwnProperty.call(aliases, k); i += 1) k = aliases[k];
  return k;
}

// ─────────────────────────────────────────────────────────────── notes

type NoteRow = {
  uid: string; kind: string; body: string | null; organisation: string | null; org_key: string | null; question: number | null; happened_at: string; timezone: string;
  permitted_how: string | null; permitted_for: string | null; shared_with_project_id: number | null; shared_at: string | null; revoked_at: string | null;
};
const permission = (n: NoteRow) => (n.permitted_how ? { how: n.permitted_how, for: n.permitted_for } : null);
const shapeNote = (n: NoteRow) => ({
  uid: n.uid, kind: n.kind, body: n.body, organisation: n.organisation, org_key: n.org_key, question: n.question, happened_at: n.happened_at, timezone: n.timezone, permission: permission(n),
  sharing: n.shared_with_project_id ? { state: 'team', project_id: n.shared_with_project_id, at: n.shared_at } : n.revoked_at ? { state: 'revoked', at: n.revoked_at } : { state: 'private' },
});
const NOTE_COLUMNS = 'uid, kind, body, organisation, org_key, question, happened_at, timezone, permitted_how, permitted_for, shared_with_project_id, shared_at, revoked_at';

export async function addNote(env: Env, user: User, briefUid: string, b: Body, now: number) {
  const brief = await mine(env, user, briefUid);
  const kind = oneOf(b.kind, 'The kind of note', ['observation', 'next_step', 'outcome', 'badge_scan'] as const);
  if (!kind) throw invalid('Choose a kind of note.');
  only(b, kind === 'badge_scan' ? ['kind', 'organisation', 'happened_at', 'timezone']
    : ['kind', 'organisation', 'happened_at', 'timezone', 'body', 'question', ...(kind === 'next_step' ? ['permitted_how', 'permitted_for'] : [])]);
  const org = organisation(b.organisation, kind !== 'observation');
  const at = instant(b.happened_at, 'The time', true)!;
  if (stamp(at) > now + 5 * 60_000) throw invalid('A note records something that has happened.');
  const question = b.question ?? null;
  if (question !== null && !questionsOf(brief).some((q) => q.index === question)) throw invalid('That question is not on this brief.');
  const uid = crypto.randomUUID();
  await env.DB.prepare(`INSERT INTO event_notes (uid, brief_id, user_id, kind, body, organisation, org_key, question, happened_at, timezone, permitted_how, permitted_for) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(uid, brief.id, user.id, kind, kind === 'badge_scan' ? null : text(b.body, 'The note', 2000, true), org.name, org.key && keyOn(brief, org.key), question, at, zone(b.timezone, true),
      kind === 'next_step' ? text(b.permitted_how, 'How they agreed', 300, true) : null, kind === 'next_step' ? text(b.permitted_for, 'What they agreed to', 300, true) : null).run();
  return shapeNote((await env.DB.prepare('SELECT ' + NOTE_COLUMNS + ' FROM event_notes WHERE uid = ?').bind(uid).first<NoteRow>())!);
}
const noteGone = () => no(404, 'note_not_found', 'That note is not one of yours.');
export async function shareNote(env: Env, user: User, uid: string, b: Body) {
  only(b, ['project_id']);
  const project = await teamOf(env, user, b.project_id);
  const r = await env.DB.prepare(`UPDATE event_notes SET shared_with_project_id = ?, shared_at = datetime('now'), revoked_at = NULL WHERE uid = ? AND user_id = ?`).bind(project, uid, user.id).run();
  if (!r.meta.changes) throw noteGone();
  return { uid, sharing: { state: 'team', project_id: project } };
}
export async function revokeNote(env: Env, user: User, uid: string) {
  const r = await env.DB.prepare(`UPDATE event_notes SET revoked_at = CASE WHEN shared_with_project_id IS NULL THEN revoked_at ELSE datetime('now') END, shared_with_project_id = NULL, shared_at = NULL WHERE uid = ? AND user_id = ?`).bind(uid, user.id).run();
  if (!r.meta.changes) throw noteGone();
  return { uid, sharing: { state: 'revoked' } };
}
export async function deleteNote(env: Env, user: User, uid: string) {
  if (!(await env.DB.prepare('DELETE FROM event_notes WHERE uid = ? AND user_id = ?').bind(uid, user.id).run()).meta.changes) throw noteGone();
  return { uid, deleted: true };
}
/** What this venture's team shared with each other. A note whose author left the team is not in it. */
export async function sharedNotes(env: Env, user: User, projectId: number) {
  const project = await teamOf(env, user, projectId);
  const rows = (await env.DB.prepare(`SELECT n.uid, n.kind, n.body, n.organisation, n.happened_at, n.timezone, n.permitted_how, n.permitted_for, n.shared_at, n.user_id, u.name AS author FROM event_notes n JOIN users u ON u.id = n.user_id
      JOIN projects p ON p.id = n.shared_with_project_id WHERE n.shared_with_project_id = ? AND ((u.founder_id IS NOT NULL AND u.founder_id = p.founder_id)
        OR EXISTS (SELECT 1 FROM project_members m WHERE m.project_id = p.id AND m.user_id = u.id AND m.status = 'accepted' AND m.role <> 'advisor'))
      ORDER BY n.happened_at DESC, n.id DESC LIMIT 200`).bind(project).all<NoteRow & { user_id: number; author: string | null }>()).results;
  // The brief stays private, so the note comes without its question, its brief or the event's name.
  return rows.map((n) => ({ uid: n.uid, kind: n.kind, body: n.body, organisation: n.organisation, happened_at: n.happened_at, timezone: n.timezone, permission: permission(n), author: n.author, mine: n.user_id === user.id, shared_at: n.shared_at }));
}

// ─────────────────────────────────────────────────────────────── follow-ups

type FollowRow = { uid: string; brief_id: number; created_by: number; owner_user_id: number; owner: string | null; team_project_id: number | null; organisation: string; org_key: string; purpose: string; permitted_use: string; due_at: string; timezone: string; status: string; outcome: string | null; closed_at: string | null };
const FOLLOW = 'SELECT f.*, u.name AS owner FROM event_followups f JOIN users u ON u.id = f.owner_user_id';
const shapeFollow = (f: FollowRow, me: number) => ({
  uid: f.uid, organisation: f.organisation, org_key: f.org_key, owner: { id: f.owner_user_id, name: f.owner, me: f.owner_user_id === me }, purpose: f.purpose, permitted_use: f.permitted_use,
  due_at: f.due_at, timezone: f.timezone, status: f.status, outcome: f.outcome, closed_at: f.closed_at,
});
export async function addFollowup(env: Env, user: User, briefUid: string, b: Body) {
  only(b, ['organisation', 'owner_user_id', 'project_id', 'purpose', 'permitted_use', 'due_at', 'timezone']);
  const brief = await mine(env, user, briefUid);
  const org = organisation(b.organisation, true);
  const purpose = text(b.purpose, 'A purpose', 300, true), use = text(b.permitted_use, 'A permitted use', 300, true);
  const owner = b.owner_user_id == null ? user.id : id(b.owner_user_id, 'The owner');
  let project: number | null = null;
  if (owner !== user.id) {
    project = await teamOf(env, user, b.project_id);
    if (!(await onTeam(env, owner, project))) throw no(400, 'owner_not_on_team', 'The owner has to be on that venture’s team.');
  }
  const uid = crypto.randomUUID();
  try {
    await env.DB.prepare(`INSERT INTO event_followups (uid, brief_id, created_by, owner_user_id, team_project_id, organisation, org_key, purpose, permitted_use, due_at, timezone) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(uid, brief.id, user.id, owner, project, org.name, keyOn(brief, org.key!), purpose, use, instant(b.due_at, 'When it is due', true), zone(b.timezone, true)).run();
  } catch (e) {
    if (/UNIQUE/i.test(String((e as Error)?.message ?? e))) throw no(409, 'followup_exists', `${org.name} already has a follow-up here. One organisation gets one reminder.`);
    throw e;
  }
  return shapeFollow((await env.DB.prepare(FOLLOW + ' WHERE f.uid = ?').bind(uid).first<FollowRow>())!, user.id);
}
/** The author, or the owner while they are still on the team it was given to them in. */
async function followFor(env: Env, user: User, uid: string) {
  const f = uidOk(uid) ? await env.DB.prepare(FOLLOW + ' WHERE f.uid = ? AND (f.created_by = ? OR f.owner_user_id = ?)').bind(uid, user.id, user.id).first<FollowRow>() : null;
  if (!f || (f.created_by !== user.id && !(f.team_project_id && await onTeam(env, user.id, f.team_project_id)))) throw no(404, 'followup_not_found', 'That follow-up is not one of yours.');
  return f;
}
export async function closeFollowup(env: Env, user: User, uid: string, b: Body) {
  only(b, ['status', 'outcome']);
  const f = await followFor(env, user, uid);
  const status = oneOf(b.status, 'How it ended', ['outcome', 'no_outcome', 'missed'] as const);
  if (!status) throw invalid('Say how it ended.');
  const outcome = text(b.outcome, 'What happened', 500, status === 'outcome');
  if (status !== 'outcome' && outcome) throw invalid('Only a confirmed outcome says what happened.');
  const r = await env.DB.prepare(`UPDATE event_followups SET status = ?, outcome = ?, closed_at = datetime('now') WHERE uid = ? AND status = 'open'`).bind(status, outcome, f.uid).run();
  if (!r.meta.changes) throw no(409, 'followup_closed', 'This follow-up already ended.');
  return { uid: f.uid, status, outcome };
}
/** Follow-ups given to this member by someone else on their team, without the brief they came from. */
export async function assignedFollowups(env: Env, user: User) {
  const rows = (await env.DB.prepare(FOLLOW + " WHERE f.owner_user_id = ? AND f.created_by <> ? AND f.status <> 'merged' ORDER BY f.due_at, f.id LIMIT 200").bind(user.id, user.id).all<FollowRow>()).results;
  const teams = new Map<number, boolean>();
  for (const p of new Set(rows.flatMap((r) => (r.team_project_id ? [r.team_project_id] : [])))) teams.set(p, await onTeam(env, user.id, p));
  return rows.filter((r) => r.team_project_id && teams.get(r.team_project_id)).map((r) => shapeFollow(r, user.id));
}

/** Two names, one organisation: its notes move over, and two open follow-ups become the one it keeps. */
export async function mergeOrganisations(env: Env, user: User, briefUid: string, b: Body) {
  only(b, ['from', 'into']);
  const brief = await mine(env, user, briefUid);
  const from = organisation(b.from, true), into = organisation(b.into, true);
  from.key = keyOn(brief, from.key!); into.key = keyOn(brief, into.key!);
  if (from.key === into.key) throw no(409, 'same_organisation', 'Those are already one organisation.');
  const kept = async (k: string | null) => env.DB.prepare(`SELECT uid, status FROM event_followups WHERE brief_id = ? AND org_key = ? AND status <> 'merged'`).bind(brief.id, k).first<{ uid: string; status: string }>();
  const [a, z] = await Promise.all([kept(from.key), kept(into.key)]);
  // Merging ends one of the two follow-ups, so it waits for two open ones: an open one would be lost under a result, and a result under an open one.
  const ended = a && z ? (a.status !== 'open' ? from : z.status !== 'open' ? into : null) : null;
  if (ended) throw no(409, 'followup_has_result', `${ended.name} already has a recorded result, and each name has its own follow-up. Both are kept, so the names stay apart. Nothing was changed.`);
  const r = await env.DB.batch([
    env.DB.prepare('UPDATE event_notes SET org_key = ? WHERE brief_id = ? AND org_key = ?').bind(into.key, brief.id, from.key),
    a && z ? env.DB.prepare(`UPDATE event_followups SET status = 'merged', closed_at = datetime('now') WHERE uid = ? AND status = 'open'`).bind(a.uid)
      : env.DB.prepare(`UPDATE event_followups SET org_key = ?, organisation = ? WHERE brief_id = ? AND org_key = ? AND status <> 'merged'`).bind(into.key, into.name, brief.id, from.key),
    env.DB.prepare(`UPDATE event_briefs SET aliases_json = json_set(aliases_json, '$."' || ? || '"', ?) WHERE id = ?`).bind(from.key, into.key, brief.id),
  ]);
  return { org_key: into.key, notes_moved: r[0].meta.changes, reminders_merged: a && z ? 2 : 0 };
}

// ─────────────────────────────────────────────────────────────── answers, from the member's own decision packets

const PACKETS_SHOWN = 100;
/** The newest frozen version of each of the member's packets, and the evidence in it. An assumption or an open question answers nothing. */
export async function answerPackets(env: Env, user: User) {
  const found = (await env.DB.prepare(`SELECT v.id, k.uid, v.title, v.version, p.title AS study FROM research_packets k JOIN research_projects p ON p.id = k.project_id
      JOIN research_packet_versions v ON v.packet_id = k.id AND v.version = (SELECT MAX(x.version) FROM research_packet_versions x WHERE x.packet_id = k.id)
      WHERE p.owner_user_id = ? ORDER BY v.id DESC LIMIT ?`).bind(user.id, PACKETS_SHOWN + 1).all<{ id: number; uid: string; title: string; version: number; study: string }>()).results;
  const shown = found.slice(0, PACKETS_SHOWN);
  const items = (await env.DB.prepare(`SELECT version_id, item_key, substr(COALESCE(title, body, item_key), 1, 200) AS label FROM research_packet_items
      WHERE kind = 'evidence' AND version_id IN (SELECT value FROM json_each(?)) ORDER BY version_id, position`).bind(JSON.stringify(shown.map((v) => v.id))).all<{ version_id: number; item_key: string; label: string }>()).results;
  return { more: found.length > shown.length, packets: shown.map((v) => ({ uid: v.uid, title: v.title, version: v.version, study: v.study,
    evidence: items.filter((i) => i.version_id === v.id).map((i) => ({ key: i.item_key, label: i.label })) })) };
}
function askedOn(b: BriefRow, place: string): number {
  const q = questionsOf(b).find((x) => String(x.index) === place);
  if (!q) throw no(404, 'question_not_found', 'That question is not on this brief.');
  return q.index;
}
export async function linkAnswer(env: Env, user: User, uid: string, place: string, b: Body) {
  only(b, ['packet_uid', 'version', 'item_key']);
  const brief = await mine(env, user, uid), question = askedOn(brief, place);
  // Until then a question can still be reworded, moved or taken off, and a link keeps only its place.
  if (!brief.choice) throw no(409, 'decision_required', 'Record your decision first. An answer is linked to a question that no longer changes.');
  if (brief.choice === 'decline') throw no(409, 'event_declined', 'You declined this event, so it has no answers to review.');
  const v = uidOk(b.packet_uid) ? await env.DB.prepare(`SELECT v.id FROM research_packet_versions v JOIN research_packets k ON k.id = v.packet_id JOIN research_projects p ON p.id = k.project_id
      WHERE k.uid = ? AND v.version = ? AND p.owner_user_id = ?`).bind(b.packet_uid, id(b.version, 'The version'), user.id).first<{ id: number }>() : null;
  if (!v) throw no(404, 'packet_not_found', 'That packet version is not one of yours.');
  const item = text(b.item_key, 'The evidence', 64);
  if (item && !(await env.DB.prepare(`SELECT 1 AS yes FROM research_packet_items WHERE version_id = ? AND item_key = ? AND kind = 'evidence'`).bind(v.id, item).first())) throw no(400, 'item_not_evidence', 'Choose a piece of evidence in that version. An assumption or an open question is not an answer.');
  await env.DB.prepare(`INSERT INTO event_answer_links (brief_id, question, packet_version_id, item_key) VALUES (?, ?, ?, ?)
      ON CONFLICT (brief_id, question) DO UPDATE SET packet_version_id = excluded.packet_version_id, item_key = excluded.item_key, linked_at = datetime('now')`).bind(brief.id, question, v.id, item).run();
  return { question, linked: true };
}
export async function unlinkAnswer(env: Env, user: User, uid: string, place: string) {
  const brief = await mine(env, user, uid), question = askedOn(brief, place);
  await env.DB.prepare('DELETE FROM event_answer_links WHERE brief_id = ? AND question = ?').bind(brief.id, question).run();
  return { question, linked: false };
}
type AnswerRow = { question: number; owner_user_id: number; packet_uid: string; title: string; version: number; latest: number; item: string | null; kind: 'accept' | 'return' | 'decline' | null; recorded_at: string | null; reviewer: string | null };
const VERDICT = { accept: 'accepted', return: 'returned', decline: 'declined' } as const;
/** Each linked question's answer, by the decision that stands on that version: the newest one nobody has reopened. */
async function answersOf(env: Env, b: BriefRow) {
  const rows = (await env.DB.prepare(`SELECT l.question, p.owner_user_id, k.uid AS packet_uid, v.title, v.version, (SELECT MAX(x.version) FROM research_packet_versions x WHERE x.packet_id = k.id) AS latest,
        substr(COALESCE(i.title, i.body, i.item_key), 1, 200) AS item, d.kind, d.recorded_at, u.name AS reviewer
      FROM event_answer_links l JOIN research_packet_versions v ON v.id = l.packet_version_id JOIN research_packets k ON k.id = v.packet_id JOIN research_projects p ON p.id = k.project_id
      LEFT JOIN research_packet_items i ON i.version_id = v.id AND i.item_key = l.item_key
      LEFT JOIN research_packet_decisions d ON d.id = (SELECT MAX(y.id) FROM research_packet_decisions y WHERE y.version_id = v.id AND NOT EXISTS (SELECT 1 FROM research_packet_reopenings o WHERE o.decision_id = y.id))
      LEFT JOIN users u ON u.id = d.reviewer_user_id WHERE l.brief_id = ?`).bind(b.id).all<AnswerRow>()).results;
  // A study that is no longer this member's says nothing about its packet, and is not counted either way.
  return new Map(rows.map((r) => [r.question, r.owner_user_id !== b.user_id ? { state: 'unavailable' as const }
    : { state: r.kind ? VERDICT[r.kind] : 'not_decided' as const, packet_uid: r.packet_uid, title: r.title, version: r.version, latest_version: r.latest, evidence: r.item, decided_at: r.recorded_at, reviewer: r.reviewer }]));
}
function researchOf(b: BriefRow, notes: NoteRow[], answers: Awaited<ReturnType<typeof answersOf>>) {
  const readable = [...answers.values()].filter((a) => a.state !== 'unavailable');
  return {
    accepted: readable.length ? readable.filter((a) => a.state === 'accepted').length : null,
    // Nothing linked is not an answer refused, so there is no 0 to show.
    reason: readable.length ? null : answers.size ? 'answers_unavailable' as const : 'no_answer_linked' as const,
    questions: questionsOf(b).map((q) => ({ ...q, notes: notes.filter((n) => n.question === q.index).length, answer: answers.get(q.index) ?? null })),
  };
}

// ─────────────────────────────────────────────────────────────── one brief, and its 30-day review

const parts = async (env: Env, b: BriefRow) => {
  const [n, f] = await Promise.all([
    env.DB.prepare('SELECT ' + NOTE_COLUMNS + ' FROM event_notes WHERE brief_id = ? ORDER BY happened_at, id LIMIT 500').bind(b.id).all<NoteRow>(),
    env.DB.prepare(FOLLOW + ' WHERE f.brief_id = ? ORDER BY f.due_at, f.id LIMIT 500').bind(b.id).all<FollowRow>(),
  ]);
  return { notes: n.results, follow: f.results };
};
export async function readBrief(env: Env, user: User, uid: string, see: SeeEvents, now: number) {
  const b = await mine(env, user, uid);
  const [event, { notes, follow }] = await Promise.all([eventOf(env, b, see), parts(env, b)]);
  const orgs = new Map<string, Set<string>>();
  const live = follow.filter((f) => f.status !== 'merged');
  for (const x of [...notes, ...live]) if (x.org_key) orgs.set(x.org_key, (orgs.get(x.org_key) ?? new Set()).add(x.organisation!));
  return {
    ...shapeBrief(b, event, now), notes: notes.map(shapeNote), followups: live.map((f) => shapeFollow(f, user.id)),
    organisations: [...orgs].map(([key, names]) => ({ key, spellings: [...names],
      // A scan is not permission: only an agreed next step is.
      permission: notes.some((n) => n.org_key === key && n.kind === 'next_step') ? 'recorded' : 'not_recorded' })),
    notes_per_question: questionsOf(b).map((q) => ({ index: q.index, count: notes.filter((n) => n.question === q.index).length })),
  };
}

/** Research answers and commercial outcomes, judged apart. A missed meeting is listed and not counted. */
export async function review(env: Env, user: User, uid: string, see: SeeEvents, now: number) {
  const b = await mine(env, user, uid);
  const date = dateOf(b, await eventOf(env, b, see));
  if (!b.choice) return { state: 'no_decision' as const, opens_on: null };
  if (b.choice === 'decline') return { state: 'not_applicable' as const, opens_on: null };
  if (date.state !== 'verified') return { state: date.state === 'cancelled' ? 'not_applicable' as const : 'date_not_verified' as const, opens_on: null };
  const opens = stamp(date.ends_at ?? date.starts_at!) + REVIEW_AFTER_DAYS * DAY;
  const opens_on = dayIn(opens, date.timezone);
  if (now < opens) return { state: 'not_yet' as const, opens_on };
  const [{ notes, follow }, answers] = await Promise.all([parts(env, b), answersOf(env, b)]);
  const rows = follow.filter((f) => f.status !== 'merged');
  const eligible = rows.filter((f) => f.status === 'outcome' || f.status === 'no_outcome').length, confirmed = rows.filter((f) => f.status === 'outcome').length;
  const chosen = (JSON.parse(b.options_json) as Record<Choice, Option>)[b.choice];
  return {
    state: 'open' as const, opens_on,
    research: researchOf(b, notes, answers),
    commercial: {
      eligible, confirmed, rate: eligible ? confirmed / eligible : null,
      // An open follow-up has no result yet, which is not the same as a meeting nobody held.
      reason: eligible ? null : !rows.length ? 'no_followups' : rows.some((f) => f.status === 'open') ? 'result_not_recorded' : 'no_eligible_meetings',
      meetings: rows.map((f) => ({ uid: f.uid, organisation: f.organisation, status: f.status, outcome: f.outcome, eligible: f.status === 'outcome' || f.status === 'no_outcome' })),
      scanned_only: [...new Set(notes.filter((n) => n.kind === 'badge_scan' && !rows.some((f) => f.org_key === n.org_key)).map((n) => n.organisation!))],
    },
    decision: { choice: b.choice, decided_at: b.decided_at, planned: { money_minor: chosen?.money_minor ?? null, currency: b.currency, days: chosen?.days ?? null }, spent: null },
  };
}
