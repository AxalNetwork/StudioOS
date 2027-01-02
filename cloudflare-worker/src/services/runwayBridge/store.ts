/**
 * D10639 part 2 (#10639): the runway bridge's reads and writes.
 *
 * Reads the statements through D5833's own `readLatest` (which checks project
 * access again) and writes only this feature's three append-only tables, plus
 * one audit line. Nothing here writes a statement, a line, a pin or any other
 * cash record.
 *
 * NUMBERS UNDER CONTENTION. A revision's number and a pack choice's `seq` are
 * read inside the INSERT that takes them, and the UNIQUE key refuses a second
 * taker; the loser tries again on the new latest. So two writers get two
 * numbers, and neither replaces the other. The same content as the latest
 * revision writes nothing and answers `unchanged`.
 */
import type { Env, User } from '../../types';
import { readLatest } from '../financialStatements/store';
import { NO_ASSUMPTIONS, NO_SCENARIOS, RunwayRefusal, canonical, fingerprintOf, minorIn, readAssumptions, readScenarios, type Body } from './assumptions';
import { booksOf, entityId, staleBalance, type Books, type Restriction, type Statement } from './bridge';
import { isDay } from './dates';
import { viewOf } from './forecast';

export type Scope = { user: User; projectId: number };
const REVISIONS_LISTED = 100;

type MarkRow = Restriction & { provider: string; entity_key: string; currency: string };
async function marksOf(env: Env, projectId: number): Promise<MarkRow[]> {
  return (await env.DB.prepare(`SELECT m.uid, m.provider, m.entity_key, m.currency, m.amount_minor, m.effective_on, m.reason, m.recorded_by, m.recorded_at,
      r.effective_on AS released_on, r.reason AS release_reason
    FROM runway_restrictions m LEFT JOIN runway_restrictions r ON r.releases_id = m.id
    WHERE m.project_id = ? AND m.kind = 'mark' ORDER BY m.effective_on, m.uid`).bind(projectId).all<MarkRow>()).results ?? [];
}

export async function readBooks(env: Env, s: Scope, today: string): Promise<Books[]> {
  const [statements, marks] = await Promise.all([readLatest(env, s), marksOf(env, s.projectId)]);
  return booksOf(statements as unknown as Statement[], marks, today);
}
async function booksFor(env: Env, s: Scope, entity: unknown, today: string): Promise<Books> {
  const b = (await readBooks(env, s, today)).find((x) => entityId(x) === entity);
  if (!b) throw new RunwayRefusal(404, 'entity_not_found', 'No accounting statement is imported for that entity and currency.');
  return b;
}

// ─────────────────────────────────────────────────────────────── revisions

type RevisionRow = {
  id: number; uid: string; provider: string; entity_key: string; currency: string; revision: number; fingerprint: string; body_json: string;
  saved_by: number; saved_at: string;
};

/** The body, only when it still is what its fingerprint says. */
async function intact(r: RevisionRow): Promise<Body | null> {
  return (await fingerprintOf(r.body_json)) === r.fingerprint ? JSON.parse(r.body_json) as Body : null;
}
const meta = (r: RevisionRow) => ({ uid: r.uid, entity: entityId(r), revision: r.revision, fingerprint: r.fingerprint, saved_at: r.saved_at });

async function revisionRow(env: Env, s: Scope, uid: string) {
  const r = await env.DB.prepare('SELECT id, uid, provider, entity_key, currency, revision, fingerprint, body_json, saved_by, saved_at FROM runway_revisions WHERE uid = ? AND project_id = ?').bind(uid, s.projectId).first<RevisionRow>();
  if (!r) throw new RunwayRefusal(404, 'revision_not_found', 'That revision is not on this venture.');
  return r;
}
async function latestRevision(env: Env, s: Scope, b: Books) {
  return env.DB.prepare(`SELECT id, uid, provider, entity_key, currency, revision, fingerprint, body_json, saved_by, saved_at FROM runway_revisions WHERE project_id = ? AND provider = ? AND entity_key = ? AND currency = ? ORDER BY revision DESC LIMIT 1`)
    .bind(s.projectId, b.provider, b.entity_key, b.currency).first<RevisionRow>();
}

const audit = (env: Env, s: Scope, action: string, details: string, entity: string) => env.DB.prepare(
  `INSERT INTO activity_logs (project_id, user_id, entity_type, entity_id, action, details, actor) VALUES (?, ?, 'raise.runway-bridge', ?, ?, ?, ?)`,
).bind(s.projectId, s.user.id, entity, action, details, `user:${s.user.id}`);

const isRevisionNumber = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const READ_AGAIN = 'Read the forecast again, then save.';
/** A save that sends assumptions or scenarios replaces them, so it must say which revision it read. */
export function editNamesRevision(input: Record<string, unknown>): Record<string, unknown> {
  if ((input.assumptions !== undefined || input.scenarios !== undefined) && !isRevisionNumber(input.expected_revision)) {
    throw new RunwayRefusal(400, 'expected_revision_required', READ_AGAIN);
  }
  return input;
}

/**
 * Saves the assumptions over the books as they are now. What is left out is carried from the latest revision.
 *
 * `expected_revision` (D10639-p3) is the revision the caller read, 0 for none. When a newer one was saved meanwhile
 * nothing is written, because this save would put the older assumptions back on top. The same content as the latest
 * still answers `unchanged`, so sending a save again after its answer was lost is safe.
 */
export async function saveRevision(env: Env, s: Scope, input: { entity?: unknown; assumptions?: unknown; scenarios?: unknown; expected_revision?: unknown }, today: string) {
  const expected = input.expected_revision;
  if (expected !== undefined && !isRevisionNumber(expected)) throw new RunwayRefusal(400, 'expected_revision_required', READ_AGAIN);
  const books = await booksFor(env, s, input.entity, today);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const latest = await latestRevision(env, s, books);
    const before = latest ? await intact(latest) : null;
    if (latest && !before && (input.assumptions === undefined || input.scenarios === undefined)) {
      throw new RunwayRefusal(409, 'revision_unreadable', `r${latest.revision} no longer matches its fingerprint, so its assumptions were not carried forward.`);
    }
    const assumptions = input.assumptions === undefined ? before?.assumptions ?? NO_ASSUMPTIONS : readAssumptions(input.assumptions);
    const scenarios = readScenarios(input.scenarios === undefined ? before?.scenarios ?? NO_SCENARIOS : input.scenarios, assumptions);
    const text = canonical({ assumptions, scenarios, books } satisfies Body);
    const print = await fingerprintOf(text);
    if (latest?.fingerprint === print) return { state: 'unchanged' as const, ...meta(latest) };
    if (expected !== undefined && expected !== (latest?.revision ?? 0)) {
      throw new RunwayRefusal(409, 'revision_changed', latest
        ? `r${latest.revision} was saved since you opened this. Nothing was saved. Read it again, then save.`
        : 'That revision is not saved for this entity. Nothing was saved. Read it again, then save.');
    }
    const uid = crypto.randomUUID();
    const scope = [s.projectId, books.provider, books.entity_key, books.currency];
    try {
      const [ins] = await env.DB.batch([
        // The number, and "the latest is still the one these assumptions were carried from", are read inside the write.
        env.DB.prepare(`INSERT INTO runway_revisions (uid, project_id, provider, entity_key, currency, revision, fingerprint, body_json, saved_by)
            SELECT ?, ?, ?, ?, ?, m.n + 1, ?, ?, ? FROM (SELECT COALESCE(MAX(revision), 0) AS n FROM runway_revisions
              WHERE project_id = ? AND provider = ? AND entity_key = ? AND currency = ?) m WHERE m.n = ?`)
          .bind(uid, ...scope, print, text, s.user.id, ...scope, latest?.revision ?? 0),
        env.DB.prepare(`INSERT INTO activity_logs (project_id, user_id, entity_type, entity_id, action, details, actor)
            SELECT project_id, ?, 'raise.runway-bridge', uid, 'runway_revision_saved', 'Saved runway forecast r' || revision || '.', ? FROM runway_revisions WHERE uid = ?`)
          .bind(s.user.id, `user:${s.user.id}`, uid),
      ]);
      if (ins.meta.changes) return { state: 'created' as const, ...meta(await revisionRow(env, s, uid)) };
    } catch (e) {
      if (!/UNIQUE/i.test(String((e as Error)?.message ?? e))) throw e;
    }
  }
  throw new RunwayRefusal(409, 'revision_busy', 'Others are saving this forecast at the same time. Nothing was saved. Try again.');
}

const monthName = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
/** What a revision changed against the one before it, read from the two bodies. */
export function whatChanged(before: Body | null, now: Body): string[] {
  if (!before) return ['First revision'];
  const differs = (a: unknown, b: unknown) => canonical(a) !== canonical(b);
  const out: string[] = [];
  if (before.books.as_of !== now.books.as_of) out.push(`${monthName(now.books.as_of)} close imported`);
  else if (differs(before.books.periods.map((p) => [p.opening, p.collections, p.outflows, p.closing]), now.books.periods.map((p) => [p.opening, p.collections, p.outflows, p.closing]))) out.push('Imported statements corrected');
  if (differs(before.books.restrictions, now.books.restrictions)) out.push('Restricted funds changed');
  if (differs(before.assumptions, now.assumptions)) out.push('Assumptions changed');
  if (differs(before.scenarios, now.scenarios)) out.push('Scenarios changed');
  return out.length ? out : ['Period or source details changed'];
}

export async function readRevision(env: Env, s: Scope, uid: string, today: string) {
  const r = await revisionRow(env, s, uid);
  const body = await intact(r);
  if (!body) throw new RunwayRefusal(409, 'revision_unreadable', `r${r.revision} no longer matches its fingerprint, so its figures are not shown.`);
  return { ...meta(r), view: viewOf(body), stale: staleBalance(body.books, today) };
}

// ─────────────────────────────────────────────────────────────── restrictions

const reasonText = (v: unknown) => {
  const t = typeof v === 'string' ? v.trim() : '';
  if (!t || t.length > 300) throw new RunwayRefusal(400, 'reason_required', 'Say why, in up to 300 characters.');
  return t;
};
export async function markRestricted(env: Env, s: Scope, input: Record<string, unknown>, today: string) {
  const books = await booksFor(env, s, input.entity, today);
  const amount = minorIn(input.amount_minor, 'The restricted amount');
  const reason = reasonText(input.reason);
  if (!isDay(input.effective_on) || input.effective_on > today) throw new RunwayRefusal(400, 'date_invalid', 'Give the date the amount became restricted, today or earlier.');
  const uid = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO runway_restrictions (uid, project_id, provider, entity_key, currency, kind, amount_minor, effective_on, reason, recorded_by) VALUES (?, ?, ?, ?, ?, 'mark', ?, ?, ?, ?)`)
      .bind(uid, s.projectId, books.provider, books.entity_key, books.currency, amount, input.effective_on, reason, s.user.id),
    audit(env, s, 'runway_restriction_marked', 'Marked an amount restricted.', uid),
  ]);
  return { uid };
}
export async function releaseRestricted(env: Env, s: Scope, markUid: string, input: Record<string, unknown>, today: string) {
  const m = await env.DB.prepare(`SELECT id, provider, entity_key, currency, amount_minor, effective_on FROM runway_restrictions WHERE uid = ? AND project_id = ? AND kind = 'mark'`)
    .bind(markUid, s.projectId).first<{ id: number; provider: string; entity_key: string; currency: string; amount_minor: number; effective_on: string }>();
  if (!m) throw new RunwayRefusal(404, 'restriction_not_found', 'That restricted amount is not on this venture.');
  const reason = reasonText(input.reason);
  if (!isDay(input.effective_on) || input.effective_on > today || input.effective_on < m.effective_on) {
    throw new RunwayRefusal(400, 'date_invalid', 'Give the date it was released: on or after the day it was restricted, and not later than today.');
  }
  const uid = crypto.randomUUID();
  try {
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO runway_restrictions (uid, project_id, provider, entity_key, currency, kind, releases_id, amount_minor, effective_on, reason, recorded_by) VALUES (?, ?, ?, ?, ?, 'release', ?, ?, ?, ?, ?)`)
        .bind(uid, s.projectId, m.provider, m.entity_key, m.currency, m.id, m.amount_minor, input.effective_on, reason, s.user.id),
      audit(env, s, 'runway_restriction_released', 'Released a restricted amount.', uid),
    ]);
  } catch (e) {
    if (/UNIQUE/i.test(String((e as Error)?.message ?? e))) throw new RunwayRefusal(409, 'already_released', 'That amount was already released.');
    throw e;
  }
  return { uid };
}

// ─────────────────────────────────────────────────────────────── board packs

export type Meeting = { event_id: number; title: string; meeting_on: string };
/** The venture's next board meeting that is not held yet: the pack a choice is for. */
async function nextMeeting(env: Env, projectId: number, today: string): Promise<Meeting | null> {
  return env.DB.prepare(`SELECT id AS event_id, title, substr(due_date, 1, 10) AS meeting_on FROM compliance_events
      WHERE project_id = ? AND event_type = 'board_meeting' AND completion_status <> 'completed' AND substr(due_date, 1, 10) >= ? ORDER BY due_date, id LIMIT 1`)
    .bind(projectId, today).first<Meeting>();
}
type ChoiceRow = { event_id: number; meeting_on: string; meeting_title: string; seq: number; chosen_at: string; revision_uid: string; revision: number };
async function choicesOf(env: Env, projectId: number): Promise<ChoiceRow[]> {
  return (await env.DB.prepare(`SELECT c.event_id, c.meeting_on, c.meeting_title, c.seq, c.chosen_at, r.uid AS revision_uid, r.revision
      FROM runway_pack_choices c JOIN runway_revisions r ON r.id = c.revision_id
      WHERE c.project_id = ? AND c.seq = (SELECT MAX(n.seq) FROM runway_pack_choices n WHERE n.project_id = c.project_id AND n.event_id = c.event_id AND n.meeting_on = c.meeting_on)
      ORDER BY c.meeting_on DESC, c.event_id DESC`).bind(projectId).all<ChoiceRow>()).results ?? [];
}

/** Why these figures may not go in a board pack, or null. */
export function packBlock(view: { runway: { state: string; reason: string | null } }, stale: { stale: boolean }): { code: string; message: string } | null {
  if (view.runway.state === 'unresolved') return { code: 'books_unresolved', message: 'The latest closed month does not reconcile yet, so there is no runway to put in a board pack.' };
  if (stale.stale) return { code: 'balance_stale', message: 'Refresh the balance first: a board pack can’t use a stale balance.' };
  return null;
}

export async function choosePack(env: Env, s: Scope, eventId: number, input: Record<string, unknown>, today: string) {
  const m = await env.DB.prepare(`SELECT id AS event_id, title, substr(due_date, 1, 10) AS meeting_on, completion_status FROM compliance_events WHERE id = ? AND project_id = ? AND event_type = 'board_meeting'`)
    .bind(eventId, s.projectId).first<Meeting & { completion_status: string }>();
  if (!m) throw new RunwayRefusal(404, 'meeting_not_found', 'That board meeting is not on this venture.');
  if (m.completion_status === 'completed' || m.meeting_on < today) throw new RunwayRefusal(409, 'meeting_held', 'That board meeting has been held. Its pack keeps the revision it used.');
  if (typeof input.revision_uid !== 'string') throw new RunwayRefusal(400, 'revision_required', 'Choose a revision.');
  const expected = input.expected_seq;
  if (typeof expected !== 'number' || !Number.isInteger(expected) || expected < 0) throw new RunwayRefusal(400, 'expected_seq_required', 'Read the pack again, then choose.');
  const row = await revisionRow(env, s, input.revision_uid);
  const { view, stale } = await readRevision(env, s, row.uid, today);
  const block = packBlock(view, stale);
  if (block) throw new RunwayRefusal(409, block.code, block.message);
  const changed = () => new RunwayRefusal(409, 'choice_changed', 'Someone chose a revision for this pack since you opened it. Nothing was changed. Read it again, then choose.');
  const uid = crypto.randomUUID();
  try {
    const [ins] = await env.DB.batch([
      env.DB.prepare(`INSERT INTO runway_pack_choices (uid, project_id, event_id, meeting_on, meeting_title, seq, revision_id, chosen_by)
          SELECT ?, ?, ?, ?, ?, m.n + 1, ?, ? FROM (SELECT COALESCE(MAX(seq), 0) AS n FROM runway_pack_choices WHERE project_id = ? AND event_id = ? AND meeting_on = ?) m WHERE m.n = ?`)
        .bind(uid, s.projectId, m.event_id, m.meeting_on, m.title, row.id, s.user.id, s.projectId, m.event_id, m.meeting_on, expected),
      env.DB.prepare(`INSERT INTO activity_logs (project_id, user_id, entity_type, entity_id, action, details, actor)
          SELECT project_id, ?, 'raise.runway-bridge', uid, 'runway_pack_chosen', ?, ? FROM runway_pack_choices WHERE uid = ?`)
        .bind(s.user.id, `Chose runway forecast r${row.revision} for a board pack.`, `user:${s.user.id}`, uid),
    ]);
    if (!ins.meta.changes) throw changed();
  } catch (e) {
    if (/UNIQUE/i.test(String((e as Error)?.message ?? e))) throw changed();
    throw e;
  }
  return { event_id: m.event_id, meeting_on: m.meeting_on, title: m.title, seq: expected + 1, revision_uid: row.uid, revision: row.revision };
}

/** The revision a meeting's pack uses, read back whole. A body that is not its fingerprint is withheld, never printed. */
export async function packRevision(env: Env, s: Scope, eventId: number, meetingOn: string) {
  const c = (await choicesOf(env, s.projectId)).find((x) => x.event_id === eventId && x.meeting_on === meetingOn);
  if (!c) throw new RunwayRefusal(404, 'pack_not_chosen', 'No revision is chosen for that board pack.');
  const r = await revisionRow(env, s, c.revision_uid);
  const body = await intact(r);
  if (!body) throw new RunwayRefusal(409, 'export_withheld', `The export is withheld: r${r.revision} no longer matches its fingerprint.`);
  return { meeting: { event_id: c.event_id, title: c.meeting_title, meeting_on: c.meeting_on }, chosen_at: c.chosen_at, ...meta(r), view: viewOf(body) };
}

// ─────────────────────────────────────────────────────────────── the page's read

export async function overview(env: Env, s: Scope, today: string) {
  const [books, rows, count, choices, meeting] = await Promise.all([
    readBooks(env, s, today),
    env.DB.prepare(`SELECT id, uid, provider, entity_key, currency, revision, fingerprint, body_json, saved_by, saved_at FROM runway_revisions WHERE project_id = ? ORDER BY saved_at DESC, id DESC LIMIT ?`).bind(s.projectId, REVISIONS_LISTED).all<RevisionRow>(),
    env.DB.prepare('SELECT COUNT(*) AS n FROM runway_revisions WHERE project_id = ?').bind(s.projectId).first<{ n: number }>(),
    choicesOf(env, s.projectId), nextMeeting(env, s.projectId, today),
  ]);
  const list = rows.results ?? [];
  const bodies = new Map<string, Body | null>();
  for (const r of list) bodies.set(`${entityId(r)}#${r.revision}`, await intact(r));
  const revisions = list.map((r) => {
    const body = bodies.get(`${entityId(r)}#${r.revision}`) ?? null;
    const prior = bodies.get(`${entityId(r)}#${r.revision - 1}`);
    const stale = body ? staleBalance(body.books, today) : null;
    return {
      ...meta(r), readable: !!body, as_of: body?.books.as_of ?? null,
      changed: !body ? [] : r.revision > 1 && !prior ? [] : whatChanged(prior ?? null, body),
      blocked: !body ? { code: 'revision_unreadable', message: `r${r.revision} no longer matches its fingerprint.` } : packBlock(viewOf(body), stale!),
      packs: choices.filter((c) => c.revision_uid === r.uid).map((c) => ({ event_id: c.event_id, meeting_on: c.meeting_on, title: c.meeting_title })),
    };
  });
  const currencies = [...new Set(books.map((b) => b.currency))].sort();
  const people = [...new Set(books.flatMap((b) => b.restrictions.map((r) => r.recorded_by)))];
  const names = people.length ? (await env.DB.prepare('SELECT id, name FROM users WHERE id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(people)).all<{ id: number; name: string | null }>()).results ?? [] : [];
  return {
    today,
    entities: books.map((b) => ({ id: entityId(b), provider: b.provider, entity_key: b.entity_key, currency: b.currency, view: viewOf({ assumptions: NO_ASSUMPTIONS, scenarios: NO_SCENARIOS, books: b }), stale: staleBalance(b, today) })),
    // Q4 A: no conversion. Two currencies are never one total, so the total is a state and not a number.
    combined: currencies.length > 1 ? { state: 'unresolved' as const, currencies, reason: `${currencies.slice(0, -1).join(', ')} and ${currencies.at(-1)} are not added up. A combined runway needs a conversion rule nobody has set, so each currency keeps its own bridge and runway.` } : null,
    revisions, revisions_not_listed: Math.max(0, (count?.n ?? list.length) - list.length),
    pack: { next: meeting ? { ...meeting, choice: choices.find((c) => c.event_id === meeting.event_id && c.meeting_on === meeting.meeting_on) ?? null } : null },
    people: Object.fromEntries(names.map((n) => [String(n.id), n.name])),
  };
}
