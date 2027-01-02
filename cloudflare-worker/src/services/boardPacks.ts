/**
 * D10652 part 2 (#10652) — the founders' pack for one board meeting: one period, one currency, an ordered agenda with an
 * owner and a state for each section, and the questions for the board.
 *
 * A pack is keyed as the runway choice is, on the meeting and the date it is set for. What it reads (the chosen runway
 * revision, the resolutions, the MRR definition) stays in its own table and is read with the pack, never copied.
 */
import type { Env, User } from '../types';
import { teamMembers } from './agents/sponsor';
import { canAccessProject } from './projectAccess';
import { RunwayRefusal } from './runwayBridge/assumptions';
import { isDay } from './runwayBridge/dates';
import { packRevision } from './runwayBridge/store';

export type Project = { id: number; founder_id: number | null };
export type Scope = { user: User; project: Project };
export const SECTION_KINDS = ['ceo_summary', 'revenue_traction', 'runway_cash', 'goals', 'risks', 'hiring_plan', 'decisions', 'custom'] as const;
export const SECTION_STATES = ['draft', 'in_review', 'withheld'] as const;
export const SECTIONS_MAX = 30, QUESTIONS_MAX = 30, PACKS_LISTED = 100;

type Status = 400 | 404 | 409;
export class BoardPackRefusal extends Error {
  status: Status; code: string;
  /** What the member reads. Always a sentence written here, never an exception's text. */
  sentence: string;
  constructor(status: Status, code: string, sentence: string) { super(sentence); this.status = status; this.code = code; this.sentence = sentence; }
}
const no = (status: Status, code: string, message: string): never => { throw new BoardPackRefusal(status, code, message); };

type MeetingRow = { event_id: number; title: string; meeting_on: string; completion_status: string };
type PackRow = {
  id: number; uid: string; event_id: number; meeting_on: string; meeting_title: string; period_start: string; as_of: string; currency: string;
  revision: number; updated_at: string; updated_by_name: string | null;
};
type Section = { uid: string; kind: string; title: string; owner_user_id: number; state: string; withheld_reason: string | null };

const PACK_SQL = `SELECT p.id, p.uid, p.event_id, p.meeting_on, p.meeting_title, p.period_start, p.as_of, p.currency, p.revision, p.updated_at, u.name AS updated_by_name
    FROM board_packs p LEFT JOIN users u ON u.id = p.updated_by`;
/** A board meeting that can still be prepared for: this venture's, not held, and not in the past. */
const OPEN_MEETING = `project_id = ? AND event_type = 'board_meeting' AND completion_status <> 'completed' AND substr(due_date, 1, 10) >= ?`;

/** The venture's packs, newest meeting first, and the next board meeting. */
export async function listPacks(env: Env, project: Project, today: string) {
  const [packs, next] = await Promise.all([
    env.DB.prepare(PACK_SQL + ' WHERE p.project_id = ? ORDER BY p.meeting_on DESC, p.id DESC LIMIT ?').bind(project.id, PACKS_LISTED).all<PackRow>(),
    env.DB.prepare(`SELECT id AS event_id, title, substr(due_date, 1, 10) AS meeting_on FROM compliance_events WHERE ` + OPEN_MEETING + ' ORDER BY due_date, id LIMIT 1')
      .bind(project.id, today).first<{ event_id: number; title: string; meeting_on: string }>(),
  ]);
  return { next_meeting: next ?? null, packs: (packs.results ?? []).map(({ id: _id, ...p }) => p) };
}

type Input =
  | { state: 'not_recorded' | 'unreadable' }
  | { state: 'current' | 'stale' | 'after_period'; revision: number; revision_uid: string; as_of: string; currency: string; same_currency: boolean };

/** The runway revision chosen for this meeting, judged against the pack's own period and currency. */
async function runwayInput(env: Env, s: Scope, p: PackRow): Promise<Input> {
  try {
    const r = await packRevision(env, { user: s.user, projectId: s.project.id }, p.event_id, p.meeting_on);
    const { as_of, currency } = r.view.books;
    const state = as_of < p.as_of ? 'stale' : as_of > p.as_of ? 'after_period' : 'current';
    return { state, revision: r.revision, revision_uid: r.uid, as_of, currency, same_currency: currency === p.currency };
  } catch (e) {
    return { state: e instanceof RunwayRefusal && e.code === 'pack_not_chosen' ? 'not_recorded' : 'unreadable' };
  }
}

async function readable<T>(run: Promise<T>): Promise<T | { state: 'unreadable' }> {
  try { return await run; } catch { return { state: 'unreadable' }; }
}

/** One pack, whole, with what its sections read. */
export async function readPack(env: Env, s: Scope, eventId: number, meetingOn: string) {
  const p = await env.DB.prepare(PACK_SQL + ' WHERE p.project_id = ? AND p.event_id = ? AND p.meeting_on = ?').bind(s.project.id, eventId, meetingOn).first<PackRow>();
  if (!p) return no(404, 'pack_not_found', 'No board pack is saved for that meeting.');
  const [sections, questions, team, runway, mrr, resolutions] = await Promise.all([
    env.DB.prepare(`SELECT s.uid, s.kind, s.title, s.owner_user_id, u.name AS owner_name, s.state, s.withheld_reason
        FROM board_pack_sections s LEFT JOIN users u ON u.id = s.owner_user_id WHERE s.pack_id = ? ORDER BY s.position, s.id`).bind(p.id).all<Section & { owner_name: string | null }>(),
    env.DB.prepare('SELECT uid, text FROM board_pack_questions WHERE pack_id = ? ORDER BY position, id').bind(p.id).all<{ uid: string; text: string }>(),
    owners(env, s.project),
    runwayInput(env, s, p),
    readable(env.DB.prepare(`SELECT definition, source_kind, COALESCE(updated_at, created_at) AS dated FROM metric_definitions WHERE project_id = ? AND metric_key = 'mrr'`)
      .bind(s.project.id).first<{ definition: string; source_kind: string; dated: string }>().then((d) => (d ? { state: 'recorded' as const, ...d } : { state: 'not_recorded' as const }))),
    readable(env.DB.prepare('SELECT uid, text, passed_on FROM board_resolutions WHERE event_id = ? AND held_on = ? ORDER BY id')
      .bind(p.event_id, p.meeting_on).all<{ uid: string; text: string; passed_on: string }>().then((r) => ({ state: 'read' as const, items: r.results ?? [] }))),
  ]);
  const { id: _id, ...pack } = p;
  return {
    ...pack,
    sections: (sections.results ?? []).map((x) => ({ ...x, owner_on_team: team.has(Number(x.owner_user_id)) })),
    questions: questions.results ?? [],
    inputs: { runway, mrr_definition: mrr, resolutions },
  };
}

/** Who may own a section: the people on the venture who can open its pack. */
async function owners(env: Env, project: Project): Promise<Map<number, string | null>> {
  const out = new Map<number, string | null>();
  for (const u of await teamMembers(env, { kind: 'project', id: project.id, founder_id: project.founder_id } as any)) {
    if (u.role !== 'admin' && await canAccessProject(env, u, project, { write: true })) out.set(Number(u.id), u.name ?? null);
  }
  return out;
}
export const listOwners = async (env: Env, project: Project) => [...await owners(env, project)].map(([user_id, name]) => ({ user_id, name }));

const line = (v: unknown, max: number): string | null => {
  const t = typeof v === 'string' ? v.trim() : '';
  return t && t.length <= max ? t : null;
};
/** An id is kept only when it names a row this pack already has. Any other gets a new one. */
function keepUid(raw: any, had: Set<string>, seen: Set<string>): string {
  const uid = typeof raw?.uid === 'string' && had.has(raw.uid) ? raw.uid as string : crypto.randomUUID();
  if (seen.has(uid)) no(400, 'item_twice', 'The same item was sent twice.');
  seen.add(uid);
  return uid;
}

/** Saves the whole pack as one step. `expected_revision` is the save the author read: 0 for a new pack. */
export async function savePack(env: Env, s: Scope, eventId: number, input: Record<string, unknown>, today: string) {
  const m = await env.DB.prepare(`SELECT id AS event_id, title, substr(due_date, 1, 10) AS meeting_on, completion_status FROM compliance_events
      WHERE id = ? AND project_id = ? AND event_type = 'board_meeting'`).bind(eventId, s.project.id).first<MeetingRow>();
  if (!m) return no(404, 'meeting_not_found', 'That board meeting is not on this venture.');
  if (m.completion_status === 'completed' || m.meeting_on < today) no(409, 'meeting_held', 'That board meeting has been held. Its pack no longer changes.');

  const expected = input.expected_revision;
  if (typeof expected !== 'number' || !Number.isInteger(expected) || expected < 0) return no(400, 'expected_revision_required', 'Read the pack again, then save it.');
  const { period_start: start, as_of: asOf } = input;
  if (!isDay(start) || !isDay(asOf) || start > asOf) return no(400, 'period_invalid', 'Give the first and the last day of the period.');
  if (asOf > m.meeting_on) no(400, 'period_after_meeting', 'The period ends after the meeting. Choose one that ends on or before it.');
  const currency = input.currency;
  if (typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)) return no(400, 'currency_invalid', 'Give the currency as three letters, such as USD.');
  const { sections: rawSections, questions: rawQuestions } = input;
  if (!Array.isArray(rawSections) || !Array.isArray(rawQuestions)) return no(400, 'agenda_required', 'Send the sections and the questions as lists.');
  if (rawSections.length > SECTIONS_MAX) no(400, 'too_many_sections', `An agenda holds at most ${SECTIONS_MAX} sections.`);
  if (rawQuestions.length > QUESTIONS_MAX) no(400, 'too_many_questions', `A pack holds at most ${QUESTIONS_MAX} questions.`);

  const at = [s.project.id, m.event_id, m.meeting_on] as const;
  const HAD = '(SELECT id FROM board_packs WHERE project_id = ? AND event_id = ? AND meeting_on = ?)';
  const [hadSections, hadQuestions, team] = await Promise.all([
    env.DB.prepare('SELECT uid, owner_user_id FROM board_pack_sections WHERE pack_id = ' + HAD).bind(...at).all<{ uid: string; owner_user_id: number }>(),
    env.DB.prepare('SELECT uid FROM board_pack_questions WHERE pack_id = ' + HAD).bind(...at).all<{ uid: string }>(),
    owners(env, s.project),
  ]);
  const ownerOf = new Map((hadSections.results ?? []).map((r) => [r.uid, Number(r.owner_user_id)]));
  const sectionUids = new Set(ownerOf.keys()), questionUids = new Set((hadQuestions.results ?? []).map((r) => r.uid));
  const seen = new Set<string>(), kinds = new Set<string>();

  const sections: Section[] = rawSections.map((raw: any) => {
    const uid = keepUid(raw, sectionUids, seen);
    const kind = SECTION_KINDS.find((k) => k === raw?.kind) ?? no(400, 'section_kind_invalid', 'Choose what each section is about.');
    if (kind !== 'custom' && kinds.has(kind)) no(400, 'section_kind_twice', 'The agenda has that section already.');
    kinds.add(kind);
    const title = line(raw.title, 120) ?? no(400, 'section_title_invalid', 'Name each section, in up to 120 characters.');
    const owner = raw.owner_user_id;
    // Someone who has left keeps the section they already own until it is given to another person.
    if (!Number.isInteger(owner) || !(team.has(owner) || ownerOf.get(uid) === owner)) no(400, 'section_owner_invalid', 'Choose an owner for each section from this venture’s team.');
    if (raw.state === 'approved') no(400, 'verdict_needs_reviewer', 'A reviewer approves a section. Send it for review instead.');
    const state = SECTION_STATES.find((k) => k === raw.state) ?? no(400, 'section_state_invalid', 'A section is a draft, in review or withheld.');
    const reason = state === 'withheld' ? line(raw.withheld_reason, 500) ?? no(400, 'withheld_reason_required', 'Say why the section is withheld, in up to 500 characters.') : null;
    return { uid, kind, title, owner_user_id: owner, state, withheld_reason: reason };
  });
  const questions = rawQuestions.map((raw: any) => ({
    uid: keepUid(raw, questionUids, seen), text: line(raw?.text, 1000) ?? no(400, 'question_invalid', 'Write each question, in up to 1,000 characters.'),
  }));

  const save = crypto.randomUUID();
  // The meeting is checked again inside the write: it may have been held or moved since it was read.
  const still = 'SELECT 1 FROM compliance_events WHERE id = ? AND substr(due_date, 1, 10) = ? AND ' + OPEN_MEETING;
  const stillBinds = [m.event_id, m.meeting_on, s.project.id, today];
  const head = expected === 0
    ? env.DB.prepare(`INSERT OR IGNORE INTO board_packs (uid, project_id, event_id, meeting_on, meeting_title, period_start, as_of, currency, revision, save_uid, created_by, updated_by)
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ? WHERE EXISTS (` + still + ')')
      .bind(crypto.randomUUID(), ...at, m.title, start, asOf, currency, save, s.user.id, s.user.id, ...stillBinds)
    : env.DB.prepare(`UPDATE board_packs SET meeting_title = ?, period_start = ?, as_of = ?, currency = ?, revision = revision + 1, save_uid = ?, updated_by = ?, updated_at = datetime('now')
        WHERE project_id = ? AND event_id = ? AND meeting_on = ? AND revision = ? AND EXISTS (` + still + ')')
      .bind(m.title, start, asOf, currency, save, s.user.id, ...at, expected, ...stillBinds);
  // Every later statement finds the pack by this save's mark, so it writes nothing when the first one did not.
  const out = await env.DB.batch([
    head,
    // Cleared first, so two sections that trade places or kinds never meet on the one-per-kind index.
    env.DB.prepare('DELETE FROM board_pack_sections WHERE pack_id = (SELECT id FROM board_packs WHERE save_uid = ?)').bind(save),
    env.DB.prepare('DELETE FROM board_pack_questions WHERE pack_id = (SELECT id FROM board_packs WHERE save_uid = ?)').bind(save),
    ...sections.map((x, i) => env.DB.prepare(`INSERT INTO board_pack_sections (uid, pack_id, position, kind, title, owner_user_id, state, withheld_reason)
        SELECT ?, id, ?, ?, ?, ?, ?, ? FROM board_packs WHERE save_uid = ?`).bind(x.uid, i, x.kind, x.title, x.owner_user_id, x.state, x.withheld_reason, save)),
    ...questions.map((x, i) => env.DB.prepare('INSERT INTO board_pack_questions (uid, pack_id, position, text) SELECT ?, id, ?, ? FROM board_packs WHERE save_uid = ?')
      .bind(x.uid, i, x.text, save)),
    env.DB.prepare(`INSERT INTO activity_logs (project_id, user_id, entity_type, entity_id, action, details, actor)
        SELECT project_id, ?, 'grow.board-pack', uid, 'board_pack_saved', 'Saved a board pack.', ? FROM board_packs WHERE save_uid = ?`).bind(s.user.id, `user:${s.user.id}`, save),
  ]);
  if (!Number(out[0]?.meta?.changes ?? 0)) no(409, 'pack_changed', 'This pack or its meeting changed after you opened it. Nothing was saved. Reload it, then make your change again.');
  return readPack(env, s, m.event_id, m.meeting_on);
}
