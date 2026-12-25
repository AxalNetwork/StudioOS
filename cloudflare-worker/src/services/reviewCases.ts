/**
 * D10633 part 2 (#10633): review cases. This file and services/reviewCaseNotices.ts are the only ones that read or
 * write the `review_case*` tables.
 *
 * A case is one shortlist (a Research Project's, for the venture its study links to) or one diligence request, sent to
 * one named reviewer. What was sent is a frozen REVISION. The reviewer records one DECISION on a revision; the table's
 * UNIQUE (case_id, revision) allows one, whoever is quicker. The decision's EFFECT is separate: it is written after
 * the decision, read back by another query, and only then recorded as confirmed.
 *
 * Who may open a case is asked on every request (`requireCaseViewAccess`):
 *   - reviewer: named now, and still a teammate of the venture (for diligence, an accepted co-founder);
 *   - sender: sent it, and still owns the source (the research project and a venture they can read, or the room);
 *   - former: was named, was replaced, and is still a teammate: told who has it now, never what is in it;
 *   - ended: was named or sent it, and may not open it any more. Everyone else is told nothing exists.
 * An admin is never a reviewer and never opens another person's case.
 *
 * Every write that depends on what is true now tests it inside its own statement, and the rest of its batch runs only
 * if that statement changed a row (services/decisionBatch.ts).
 */
import type { Env, User } from '../types';
import { shortlistedEntries } from '../routes/research_project_subject_notes';
import { candidates, teammate } from '../routes/research_study_reviews';
import { dataRoomOwner } from '../routes/data_room';
import { heldLicences } from './accountLicences';
import { logCycleWriteStatement } from './cycleActivity';
import { requestAnsweredStatements } from './ddRequests';
import { clearGuard, decisionGuard, runDecision } from './decisionBatch';
import { canAccessProject } from './projectAccess';
import { compareItems, sha256Hex } from './researchPackets';

export type CaseKind = 'shortlist' | 'diligence';
export type ReviewDecisionKind = 'accept' | 'return';
export type ViewerPart = 'reviewer' | 'sender' | 'former';
export type ReviewItem = { key: string; name: string; reason: string | null; stamp: string | null };
export const SHORTLIST_MAX = 100;
export const REASON_MAX = 2000;
const LIST_MAX = 500;
const DAY_MS = 86_400_000;
const TICK_MS = 300_000;
/** The least time between two notices to one reviewer about one case. */
export const REMINDER_REST_MS = 20 * 3_600_000;

export const newCaseUid = () => crypto.randomUUID().replace(/-/g, '');
/** 'YYYY-MM-DD HH:MM:SS' in UTC, as the tables hold it. */
export const stampOf = (d: Date) => d.toISOString().slice(0, 19).replace('T', ' ');
/** The same instant as the API says it. */
export const isoOf = (s: string | null | undefined): string | null => (s ? `${String(s).slice(0, 19).replace(' ', 'T')}Z` : null);
const msOf = (s: string) => Date.parse(isoOf(s)!);
const nameOf = (id: number | null, name: string | null) => (id == null ? null : name || `User ${id}`);
const num = (v: unknown): number | null => (v == null ? null : Number(v));

/* ------------------------------------------------------------------ rows */

export type CaseRow = {
  id: number; uid: string; kind: CaseKind; project_id: number; research_project_id: number | null; dd_request_id: number | null; correlation_id: string;
  venture_uid: string; venture_name: string; founder_id: number | null; venture_deleted_at: string | null;
  revision: number; title: string; due_at: string | null; reminder_policy: 'daily' | 'none'; sender_user_id: number; sender_name: string | null;
  file_id: number | null; file_r2_key: string | null; follow_up_on: string | null;
  assignment_id: number | null; assignment_uid: string | null; reviewer_user_id: number | null; reviewer_name: string | null; sent_revision: number | null; assigned_at: string | null;
  decision_uid: string | null; decision_kind: ReviewDecisionKind | null; decision_reason: string | null; decided_at: string | null; decider_user_id: number | null; decider_name: string | null;
  research_status: string | null; research_owner_id: number | null; linked_project_id: number | null;
  request_state: string | null; request_withdrawn_at: string | null; live_r2_key: string | null;
};

/** Each case as it stands: its latest revision, live reviewer, that revision's decision, and what the source says now. */
export async function caseRows(env: Env, ids: number[]): Promise<CaseRow[]> {
  if (!ids.length) return [];
  const r = await env.DB.prepare(`SELECT c.id, c.uid, c.kind, c.project_id, c.research_project_id, c.dd_request_id, c.correlation_id,
      g.uid AS venture_uid, g.name AS venture_name, g.founder_id, g.deleted_at AS venture_deleted_at,
      r.revision, r.title, r.due_at, r.reminder_policy, r.sender_user_id, su.name AS sender_name, r.file_id, r.file_r2_key, date(t.starts_at) AS follow_up_on,
      a.id AS assignment_id, a.uid AS assignment_uid, a.reviewer_user_id, ru.name AS reviewer_name, a.revision AS sent_revision, a.assigned_at,
      d.uid AS decision_uid, d.kind AS decision_kind, d.reason AS decision_reason, d.decided_at, d.reviewer_user_id AS decider_user_id, du.name AS decider_name,
      p.status AS research_status, p.owner_user_id AS research_owner_id, s.venture_project_id AS linked_project_id,
      q.state AS request_state, q.withdrawn_at AS request_withdrawn_at, f.r2_key AS live_r2_key
    FROM review_cases c
    JOIN projects g ON g.id = c.project_id
    JOIN review_case_revisions r ON r.case_id = c.id AND r.revision = (SELECT MAX(x.revision) FROM review_case_revisions x WHERE x.case_id = c.id)
    LEFT JOIN users su ON su.id = r.sender_user_id
    LEFT JOIN review_case_assignments a ON a.case_id = c.id AND a.ended_at IS NULL
    LEFT JOIN users ru ON ru.id = a.reviewer_user_id
    LEFT JOIN review_case_decisions d ON d.case_id = c.id AND d.revision = r.revision
    LEFT JOIN users du ON du.id = d.reviewer_user_id
    LEFT JOIN research_projects p ON p.id = c.research_project_id
    LEFT JOIN research_studies s ON s.project_id = c.research_project_id
    LEFT JOIN dd_requests q ON q.id = c.dd_request_id
    LEFT JOIN data_room_files f ON f.id = r.file_id AND f.project_id = c.project_id AND f.removed_at IS NULL
    LEFT JOIN partner_booking_action_items i ON i.id = r.origin_action_item_id
    LEFT JOIN partner_bookings b ON b.id = i.booking_id
    LEFT JOIN partner_office_hour_slots t ON t.id = b.slot_id
   WHERE c.id IN (SELECT value FROM json_each(?)) ORDER BY c.id`).bind(JSON.stringify(ids)).all<CaseRow>();
  return (r.results ?? []).map((x) => ({ ...x, id: Number(x.id), project_id: Number(x.project_id), research_project_id: num(x.research_project_id), dd_request_id: num(x.dd_request_id),
    founder_id: num(x.founder_id), revision: Number(x.revision), sender_user_id: Number(x.sender_user_id), file_id: num(x.file_id), assignment_id: num(x.assignment_id),
    reviewer_user_id: num(x.reviewer_user_id), sent_revision: num(x.sent_revision), decider_user_id: num(x.decider_user_id), research_owner_id: num(x.research_owner_id),
    linked_project_id: num(x.linked_project_id) }));
}

export async function caseByUid(env: Env, uid: string): Promise<CaseRow | null> {
  const at = /^[a-f0-9]{32}$/.test(uid) ? await env.DB.prepare('SELECT id FROM review_cases WHERE uid = ?').bind(uid).first<{ id: number }>() : null;
  return at ? (await caseRows(env, [Number(at.id)]))[0] ?? null : null;
}

export type CaseEvent = { id: number; case_id: number; assignment_id: number | null; revision: number; kind: string; event_key: string; recipient_user_id: number | null; detail: string | null; occurred_at: string };
export async function caseEvents(env: Env, ids: number[]): Promise<Map<number, CaseEvent[]>> {
  const out = new Map<number, CaseEvent[]>(ids.map((id) => [id, []]));
  if (!ids.length) return out;
  const r = await env.DB.prepare(`SELECT id, case_id, assignment_id, revision, kind, event_key, recipient_user_id, detail, occurred_at FROM review_case_events
    WHERE case_id IN (SELECT value FROM json_each(?)) ORDER BY id`).bind(JSON.stringify(ids)).all<CaseEvent>();
  for (const e of r.results ?? []) {
    out.get(Number(e.case_id))?.push({ ...e, id: Number(e.id), case_id: Number(e.case_id), assignment_id: num(e.assignment_id), revision: Number(e.revision), recipient_user_id: num(e.recipient_user_id) });
  }
  return out;
}

export type SourceClosed = 'venture_deleted' | 'project_archived' | 'venture_unlinked' | 'request_withdrawn' | 'request_answered';
/** Why the source takes no more review, or null while it is open. */
export function sourceClosed(row: CaseRow): SourceClosed | null {
  if (row.venture_deleted_at) return 'venture_deleted';
  if (row.kind === 'shortlist') return row.research_status === 'archived' ? 'project_archived' : row.linked_project_id !== row.project_id ? 'venture_unlinked' : null;
  return row.request_withdrawn_at ? 'request_withdrawn' : row.request_state !== 'requested' ? 'request_answered' : null;
}

/* ------------------------------------------------------------------ who may see it */

const isCofounder = async (env: Env, ventureId: number, userId: number) =>
  !!(await env.DB.prepare("SELECT 1 AS ok FROM project_members WHERE project_id = ? AND user_id = ? AND status = 'accepted' AND role = 'cofounder' LIMIT 1").bind(ventureId, userId).first());

type Place = Pick<CaseRow, 'kind' | 'project_id' | 'founder_id'>;
/** Someone who can be the reviewer: a teammate, and for diligence a co-founder of the room (its owner is who asks). */
export async function canReview(env: Env, at: Place, userId: number): Promise<boolean> {
  if (!(await teammate(env, { id: at.project_id, founder_id: at.founder_id }, userId))) return false;
  return at.kind === 'shortlist' || isCofounder(env, at.project_id, userId);
}
export async function reviewersFor(env: Env, at: Place, exclude: Array<number | null>): Promise<Array<{ user_id: number; name: string }>> {
  const out: Array<{ user_id: number; name: string }> = [];
  for (const p of await candidates(env, { id: at.project_id, founder_id: at.founder_id }, exclude[0] ?? 0)) {
    if (!exclude.includes(p.user_id) && (at.kind === 'shortlist' || await isCofounder(env, at.project_id, p.user_id))) out.push(p);
  }
  return out;
}

type Member = Pick<User, 'id' | 'role' | 'founder_id'>;
/** The person as the gates read them, for a check made outside their own request. */
async function memberById(env: Env, id: number): Promise<User | null> {
  const u = await env.DB.prepare('SELECT id, role, founder_id, is_active FROM users WHERE id = ? AND is_active = 1').bind(id).first<User>();
  return u ? { ...u, id: Number(u.id), licences: await heldLicences(env.DB, { id: Number(u.id), role: String(u.role ?? '') }) } as User : null;
}
async function canSendStill(env: Env, user: Member, row: CaseRow): Promise<boolean> {
  if (row.kind === 'shortlist') return row.research_owner_id === user.id && canAccessProject(env, user, { id: row.project_id, founder_id: row.founder_id });
  return user.role !== 'admin' && dataRoomOwner({ founder_id: row.founder_id }, user);
}
/** Whether the person who sent the latest revision may still open the case. */
export async function senderMaySee(env: Env, row: CaseRow): Promise<boolean> {
  const user = await memberById(env, row.sender_user_id);
  return !!user && canSendStill(env, user, row);
}
/** Whether the live reviewer may still open the case. */
export const reviewerMaySee = async (env: Env, row: CaseRow) => row.reviewer_user_id != null && !row.venture_deleted_at
  && (row.kind === 'diligence' || row.linked_project_id === row.project_id) && canReview(env, row, row.reviewer_user_id);

type Naming = { id: number; case_id: number; revision: number; ended_at: string | null };
type Tie = { sent: boolean; namings: Naming[] };
export type CaseView = { row: CaseRow; as: ViewerPart; tie: Tie };

/** `asked` holds the answers already read for this person in one request, so a long list asks once per venture. */
async function partOf(env: Env, user: Member, row: CaseRow, tie: Tie, asked = new Map<string, Promise<boolean>>()): Promise<ViewerPart | 'ended' | null> {
  const once = (key: string, ask: () => Promise<boolean>) => { if (!asked.has(key)) asked.set(key, ask()); return asked.get(key)!; };
  const mayReview = async () => !row.venture_deleted_at && (row.kind === 'diligence' || row.linked_project_id === row.project_id)
    && once(`review:${row.kind}:${row.project_id}`, () => canReview(env, row, user.id));
  if (row.reviewer_user_id === user.id) return await mayReview() ? 'reviewer' : 'ended';
  if (tie.sent && await once(`send:${row.kind}:${row.project_id}:${row.research_project_id}`, () => canSendStill(env, user, row))) return 'sender';
  if (tie.namings.length) return await mayReview() ? 'former' : 'ended';
  return tie.sent ? 'ended' : null;
}
async function tiesOf(env: Env, userId: number, ids: number[]): Promise<Map<number, Tie>> {
  const list = JSON.stringify(ids);
  const [named, sent] = await Promise.all([
    env.DB.prepare('SELECT id, case_id, revision, ended_at FROM review_case_assignments WHERE reviewer_user_id = ? AND case_id IN (SELECT value FROM json_each(?)) ORDER BY id')
      .bind(userId, list).all<Naming>(),
    env.DB.prepare('SELECT DISTINCT case_id FROM review_case_revisions WHERE sender_user_id = ? AND case_id IN (SELECT value FROM json_each(?))').bind(userId, list).all<{ case_id: number }>(),
  ]);
  const out = new Map<number, Tie>(ids.map((id) => [id, { sent: false, namings: [] }]));
  for (const n of named.results ?? []) out.get(Number(n.case_id))?.namings.push({ id: Number(n.id), case_id: Number(n.case_id), revision: Number(n.revision), ended_at: n.ended_at });
  for (const s of sent.results ?? []) out.get(Number(s.case_id))!.sent = true;
  return out;
}

/** This person's part in the case today; 'ended' when they had one; null when they never did or there is no such case. */
export async function requireCaseViewAccess(env: Env, user: Member, uid: string): Promise<CaseView | 'ended' | null> {
  const row = await caseByUid(env, uid);
  if (!row) return null;
  const tie = (await tiesOf(env, user.id, [row.id])).get(row.id)!;
  const as = await partOf(env, user, row, tie);
  return as === null || as === 'ended' ? as : { row, as, tie };
}

/* ------------------------------------------------------------------ the source, as it would be sent */

/** The project's shortlisted entries: the name and the owner's reason, never the private note or the next action. */
export async function shortlistSnapshot(env: Env, researchProjectId: number): Promise<{ items: ReviewItem[]; total: number }> {
  const rows = await shortlistedEntries(env, researchProjectId);
  return { total: Number(rows[0]?.total ?? 0), items: rows.map((s) => ({ key: `${s.kind}:${s.directory_uid}`, name: s.name, reason: s.rationale?.trim() || null, stamp: null })) };
}

export type RequestRow = { id: number; title: string; state: string | null; due_date: string | null; withdrawn_at: string | null };
/** The venture's own diligence request. Its details are left out here, as the data room's list leaves them out. */
export const ventureRequest = (env: Env, ventureId: number, requestId: number) => env.DB.prepare(`SELECT q.id, q.title, q.state, q.due_date, q.withdrawn_at
    FROM dd_requests q JOIN dd_cases k ON k.id = q.case_id WHERE q.id = ? AND k.subject_type = 'project' AND k.subject_id = ?`).bind(requestId, ventureId).first<RequestRow>();
export type ProposedFile = { id: number; name: string; r2_key: string; content_type: string | null; size_bytes: number | null; dd_request_id: number | null };
export const roomFileByUid = (env: Env, ventureId: number, uid: string) => env.DB.prepare(`SELECT id, name, r2_key, content_type, size_bytes, dd_request_id FROM data_room_files
    WHERE uid = ? AND project_id = ? AND removed_at IS NULL`).bind(uid, ventureId).first<ProposedFile>();
const roomFileById = (env: Env, ventureId: number, id: number) => env.DB.prepare(`SELECT id, name, r2_key, content_type, size_bytes, dd_request_id FROM data_room_files
    WHERE id = ? AND project_id = ? AND removed_at IS NULL`).bind(id, ventureId).first<ProposedFile>();

function sizeWords(n: number | null) {
  if (n == null) return 'size not recorded';
  return n >= 1_048_576 ? `${(n / 1_048_576).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} bytes`;
}
/** The request, and the file proposed as its answer. The file's stamp is a fingerprint of its stored copy, so a replaced file reads as changed. */
export async function diligenceSnapshot(request: RequestRow, file: ProposedFile | null): Promise<ReviewItem[]> {
  const items: ReviewItem[] = [{ key: 'request', name: request.title, reason: null, stamp: request.due_date ?? null }];
  if (!file) return items;
  const ext = /\.([A-Za-z0-9]{1,8})$/.exec(file.name)?.[1]?.toUpperCase();
  items.push({ key: 'file', name: file.name, reason: `${ext ?? file.content_type ?? 'Type not recorded'}, ${sizeWords(num(file.size_bytes))}`, stamp: (await sha256Hex(file.r2_key)).slice(0, 12) });
  return items;
}
export const itemsSha = (items: ReviewItem[]) => sha256Hex(JSON.stringify(items));

/** Whether the live source differs from the latest revision; null when that cannot be said. */
export async function changedSinceSent(env: Env, row: CaseRow, shortlist: ReviewItem[] | null): Promise<boolean | null> {
  const sent = await env.DB.prepare('SELECT items_sha256 FROM review_case_revisions WHERE case_id = ? AND revision = ?').bind(row.id, row.revision).first<{ items_sha256: string }>();
  if (!sent) return null;
  if (shortlist) return await itemsSha(shortlist) !== sent.items_sha256;
  const request = await ventureRequest(env, row.project_id, row.dd_request_id!);
  if (!request) return null;
  const file = row.file_id == null ? null : await roomFileById(env, row.project_id, row.file_id);
  return await itemsSha(await diligenceSnapshot(request, file)) !== sent.items_sha256;
}

export async function caseOfSource(env: Env, a: { projectId: number; researchProjectId?: number; requestId?: number }): Promise<CaseRow | null> {
  const at = a.requestId == null
    ? await env.DB.prepare('SELECT id FROM review_cases WHERE research_project_id = ? AND project_id = ?').bind(a.researchProjectId ?? null, a.projectId).first<{ id: number }>()
    : await env.DB.prepare('SELECT id FROM review_cases WHERE dd_request_id = ?').bind(a.requestId).first<{ id: number }>();
  return at ? (await caseRows(env, [Number(at.id)]))[0] ?? null : null;
}
/** What the sender's page shows for the case: the decision whose effect landed last. */
export async function resultOf(env: Env, caseId: number) {
  const r = await env.DB.prepare(`SELECT x.revision, x.outcome, x.recorded_at, d.reviewer_user_id, u.name FROM review_case_results x JOIN review_case_decisions d ON d.id = x.decision_id
    LEFT JOIN users u ON u.id = d.reviewer_user_id WHERE x.case_id = ?`).bind(caseId).first<{ revision: number; outcome: 'accepted' | 'returned'; recorded_at: string; reviewer_user_id: number; name: string | null }>();
  return r ? { revision: Number(r.revision), outcome: r.outcome, by_name: nameOf(Number(r.reviewer_user_id), r.name), recorded_at: isoOf(r.recorded_at) } : null;
}

/** The person's own open Office Hours action items, from sessions they booked as the founder. */
export async function openFollowUps(env: Env, userId: number) {
  const r = await env.DB.prepare(`SELECT i.id, i.title, i.due_date FROM partner_booking_action_items i JOIN partner_bookings b ON b.id = i.booking_id
    WHERE b.founder_user_id = ? AND b.status <> 'cancelled' AND i.done_at IS NULL ORDER BY i.due_date IS NULL, i.due_date, i.id LIMIT 100`).bind(userId).all<{ id: number; title: string; due_date: string | null }>();
  return (r.results ?? []).map((i) => ({ id: Number(i.id), text: i.title, due: i.due_date ?? null }));
}
export const ownFollowUp = async (env: Env, userId: number, itemId: number) => !!(await env.DB.prepare(`SELECT i.id FROM partner_booking_action_items i
    JOIN partner_bookings b ON b.id = i.booking_id WHERE i.id = ? AND b.founder_user_id = ? AND b.status <> 'cancelled'`).bind(itemId, userId).first());
/** The case each of a session's action items led to, for the founder who sent it. */
export async function caseUidsOfBooking(env: Env, bookingId: number, userId: number): Promise<Map<number, string>> {
  const r = await env.DB.prepare(`SELECT r.origin_action_item_id AS item_id, c.uid FROM review_case_revisions r JOIN review_cases c ON c.id = r.case_id
      JOIN partner_booking_action_items i ON i.id = r.origin_action_item_id WHERE i.booking_id = ? AND r.sender_user_id = ? ORDER BY r.id`).bind(bookingId, userId).all<{ item_id: number; uid: string }>();
  return new Map((r.results ?? []).map((x) => [Number(x.item_id), x.uid]));
}

/* ------------------------------------------------------------------ the five records */

export type EffectState = { state: 'none' | 'pending' | 'confirmed' | 'failed'; at: string | null; code: string | null };
export function effectOf(events: CaseEvent[], decisionUid: string | null): EffectState {
  if (!decisionUid) return { state: 'none', at: null, code: null };
  const done = events.find((e) => e.kind === 'effect_confirmed' && e.event_key === `effect:${decisionUid}`);
  if (done) return { state: 'confirmed', at: isoOf(done.occurred_at), code: null };
  const failed = events.filter((e) => e.kind === 'effect_failed' && e.event_key.startsWith(`effect_failed:${decisionUid}:`)).pop();
  return failed ? { state: 'failed', at: isoOf(failed.occurred_at), code: failed.detail } : { state: 'pending', at: null, code: null };
}

/** Delivered, read, assigned, decided and effect, each from its own rows. None is worked out from another. */
export function recordsOf(row: CaseRow, events: CaseEvent[], viewerId: number, former: Naming | null) {
  const assignment = former?.id ?? row.assignment_id;
  const own = events.filter((e) => assignment != null && e.assignment_id === assignment);
  const last = own.filter((e) => e.kind === 'delivered' || e.kind === 'delivery_failed').pop();
  const read = own.filter((e) => e.kind === 'read').sort((a, b) => a.revision - b.revision).pop();
  const delivered = !last ? { state: 'none' as const, at: null, times: 0 }
    : last.kind === 'delivered' ? { state: 'done' as const, at: isoOf(last.occurred_at), times: 1 + own.filter((e) => e.kind === 'delivery_repeated' && e.event_key.startsWith(`repeat:${last.event_key}:`)).length }
      : { state: last.detail === 'notifications_off' ? 'off' as const : 'failed' as const, at: isoOf(last.occurred_at), times: 0 };
  return {
    delivered,
    read: read ? { state: 'done' as const, at: isoOf(read.occurred_at), revision: read.revision } : { state: 'none' as const, at: null, revision: null },
    assigned: former ? { state: 'ended' as const, at: isoOf(former.ended_at), name: nameOf(row.reviewer_user_id, row.reviewer_name), you: false }
      : { state: 'done' as const, at: isoOf(row.assigned_at), name: nameOf(row.reviewer_user_id, row.reviewer_name), you: row.reviewer_user_id === viewerId },
    decided: row.decision_uid ? { state: 'done' as const, at: isoOf(row.decided_at), kind: row.decision_kind, by_you: row.decider_user_id === viewerId } : { state: 'none' as const, at: null, kind: null, by_you: false },
    effect: effectOf(events, row.decision_uid),
  };
}

/* ------------------------------------------------------------------ reminder arithmetic: instants, no zone */

/** The day-long window `now` falls in, counted from 24 hours before the due time; below 0 before the first one. */
export const reminderWindow = (dueMs: number, nowMs: number) => Math.floor((nowMs - dueMs + DAY_MS) / DAY_MS);
export const reminderKey = (dueMs: number, window: number) => `reminder:${Math.floor(dueMs / 1000)}:${window}`;

/** The five-minute tick the next reminder goes out on, or null when none is found in the 48 hours after it could start. */
export function nextReminderAt(row: CaseRow, events: CaseEvent[], now: Date, quiet: (at: Date) => boolean): string | null {
  if (row.reminder_policy !== 'daily' || !row.due_at || row.reviewer_user_id == null || row.decision_uid || sourceClosed(row)) return null;
  const due = msOf(row.due_at), k = reminderWindow(due, now.getTime());
  const told = events.filter((e) => e.kind === 'delivered' && e.recipient_user_id === row.reviewer_user_id).map((e) => msOf(e.occurred_at));
  const open = k < 0 ? due - DAY_MS : events.some((e) => e.event_key === reminderKey(due, k)) ? due + k * DAY_MS : now.getTime();
  const from = Math.max(open, now.getTime(), ...told.map((t) => t + REMINDER_REST_MS));
  for (let t = Math.ceil(from / TICK_MS) * TICK_MS, end = t + 2 * DAY_MS; t <= end; t += TICK_MS) {
    if (!quiet(new Date(t))) return isoOf(stampOf(new Date(t)));
  }
  return null;
}

/* ------------------------------------------------------------------ what the screens read */

export type Reader = { user: Member; now: Date; timeZone: string; quiet: (at: Date) => boolean };

const ITEM_FIELDS = ['name', 'reason', 'stamp'] as const;
export function diffItems(before: ReviewItem[], after: ReviewItem[]) {
  const d = compareItems(before, after, ITEM_FIELDS);
  const plain = ({ key, name, reason, stamp }: ReviewItem): ReviewItem => ({ key, name, reason, stamp });
  const was = new Map(before.map((i) => [i.key, i]));
  return {
    added: d.after.filter((i) => i.change === 'added').map(plain), removed: d.before.filter((i) => i.change === 'removed').map(plain),
    changed: d.after.filter((i) => i.change === 'changed').map((i) => ({ before: plain(was.get(i.key)!), after: plain(i) })),
    same: d.after.filter((i) => i.change === 'unchanged').length,
  };
}
async function itemsOf(env: Env, caseId: number, revision: number): Promise<ReviewItem[]> {
  const r = await env.DB.prepare('SELECT items_json FROM review_case_revisions WHERE case_id = ? AND revision = ?').bind(caseId, revision).first<{ items_json: string }>();
  if (!r) throw new Error('review_case_revision_missing');
  return JSON.parse(r.items_json) as ReviewItem[];
}

/** The answer's `closed`: an accepted answer closes its own request, which is the result and not a reason to stop. */
function closedFor(row: CaseRow, effect: EffectState): SourceClosed | null {
  const closed = sourceClosed(row);
  return closed === 'request_answered' && row.decision_kind === 'accept' && effect.state === 'confirmed' ? null : closed;
}
const formerNaming = (v: CaseView) => (v.as === 'former' ? v.tie.namings[v.tie.namings.length - 1] : null);

function rowDto(v: CaseView, events: CaseEvent[], userId: number) {
  const { row, as } = v;
  const former = formerNaming(v);
  const records = recordsOf(row, events, userId, former);
  const reviewer = { id: row.reviewer_user_id, name: nameOf(row.reviewer_user_id, row.reviewer_name) }, sender = { id: row.sender_user_id, name: nameOf(row.sender_user_id, row.sender_name) };
  const done = row.decision_kind === 'accept' && records.effect.state === 'confirmed';
  const [on, next] = sourceClosed(row) || done ? [null, null] : row.decision_kind === 'return' ? [sender, reviewer] : [reviewer, sender];
  const sent_revision = former?.revision ?? row.sent_revision ?? row.revision;
  return {
    uid: row.uid, as, kind: row.kind, title: row.title, venture: { id: row.venture_uid, name: row.venture_name }, sender_name: sender.name, reviewer_name: reviewer.name,
    revision: row.revision, sent_revision, changed: row.revision > sent_revision, due_at: former ? null : isoOf(row.due_at),
    waiting_on: on && on.id != null ? { you: on.id === userId, name: on.name } : null, waiting_next: next?.name ?? null, from_follow_up_on: former ? null : row.follow_up_on ?? null, records,
    decision: row.decision_uid ? { kind: row.decision_kind, revision: row.revision, at: isoOf(row.decided_at) } : null,
  };
}
/** A replaced reviewer keeps the title they were sent, not a later one. */
async function formerTitle(env: Env, v: CaseView): Promise<CaseView> {
  const own = formerNaming(v);
  if (!own || own.revision === v.row.revision) return v;
  const r = await env.DB.prepare('SELECT title FROM review_case_revisions WHERE case_id = ? AND revision = ?').bind(v.row.id, own.revision).first<{ title: string }>();
  return { ...v, row: { ...v.row, title: r?.title ?? 'Title not recorded' } };
}

/** Every case this person has a part in, split by whether it waits on them. */
export async function listCases(env: Env, reader: Reader) {
  const id = reader.user.id;
  const found = await env.DB.prepare(`SELECT case_id FROM review_case_assignments WHERE reviewer_user_id = ? UNION SELECT case_id FROM review_case_revisions WHERE sender_user_id = ?
    ORDER BY case_id DESC LIMIT ?`).bind(id, id, LIST_MAX).all<{ case_id: number }>();
  const ids = (found.results ?? []).map((r) => Number(r.case_id));
  const [rows, events, ties] = await Promise.all([caseRows(env, ids), caseEvents(env, ids), tiesOf(env, id, ids)]);
  const mine: ReturnType<typeof rowDto>[] = [], others: ReturnType<typeof rowDto>[] = [];
  const asked = new Map<string, Promise<boolean>>();
  let access_ended = 0, next: { case_uid: string; title: string; at: string } | null = null;
  for (const row of rows) {
    const tie = ties.get(row.id)!;
    const as = await partOf(env, reader.user, row, tie, asked);
    if (as === 'ended' && row.reviewer_user_id === id) access_ended += 1;
    if (as === null || as === 'ended') continue;
    const view = await formerTitle(env, { row, as, tie });
    const dto = rowDto(view, events.get(row.id)!, id);
    const unsettled = !!row.decision_uid && dto.records.effect.state !== 'confirmed';
    const waits = sourceClosed(row) === null && (as === 'reviewer' ? !row.decision_uid || unsettled : as === 'sender' && (row.decision_kind === 'return' || unsettled));
    (waits ? mine : others).push(dto);
    const at = as === 'reviewer' && waits ? nextReminderAt(row, events.get(row.id)!, reader.now, reader.quiet) : null;
    if (at && (!next || at < next.at)) next = { case_uid: row.uid, title: row.title, at };
  }
  return { mine, others, access_ended, next_reminder: next };
}

export const decisionDto = (row: CaseRow, viewerId: number, withReason = true) => (row.decision_uid ? { uid: row.decision_uid, kind: row.decision_kind, revision: row.revision,
  ...(withReason ? { reason: row.decision_reason } : {}), at: isoOf(row.decided_at), by_name: nameOf(row.decider_user_id, row.decider_name), by_you: row.decider_user_id === viewerId } : null);

/** The proposed file is no longer the one that was sent: replaced, in Trash or gone. */
export const evidenceMoved = (row: CaseRow) => row.kind === 'diligence' && (row.live_r2_key == null || row.live_r2_key !== row.file_r2_key);

/** Why this person cannot do each thing now, or null. The page and the writes read the same rule. */
export function actionCodes(row: CaseRow, as: ViewerPart, effect: EffectState) {
  if (as === 'former') return { accept: 'case_reassigned', return: 'case_reassigned', reassign: 'case_reassigned', retry_effect: 'case_reassigned' };
  const stop = row.decision_uid ? 'already_decided' : sourceClosed(row) ? 'case_closed' : null;
  const act = as === 'sender' ? 'not_the_reviewer' : stop;
  return {
    accept: act ?? (evidenceMoved(row) ? 'case_evidence_changed' : null), return: act, reassign: stop ?? (row.assignment_uid ? null : 'reviewer_not_recorded'),
    retry_effect: !row.decision_uid ? 'not_decided' : effect.state === 'confirmed' ? 'effect_confirmed' : null,
  };
}

/** The whole case for one person. `rev` is the revision their link named; it only chooses what the changes are measured from. */
export async function caseDto(env: Env, view: CaseView, reader: Reader, rev: number | null = null) {
  const v = await formerTitle(env, view);
  const { row, as, tie } = v;
  const events = (await caseEvents(env, [row.id])).get(row.id)!;
  const base = rowDto(v, events, reader.user.id);
  const effect = base.records.effect;
  const actions = actionCodes(row, as, effect);
  const shared = { ...base, time_zone: reader.timeZone, closed: closedFor(row, effect), decision: decisionDto(row, reader.user.id, as !== 'former') };
  if (as === 'former') {
    return { ...shared, reminder: { policy: row.reminder_policy, next_at: null, stopped: 'reassigned' as const }, items: [], change: null,
      reassigned: { name: base.reviewer_name, at: isoOf(formerNaming(v)!.ended_at) }, assignment_uid: null, actions, reassign_to: [] };
  }
  const people = actions.reassign ? [] : await reviewersFor(env, row, [row.sender_user_id, row.reviewer_user_id]);
  const items = await itemsOf(env, row.id, row.revision);
  const asked = rev != null && Number.isSafeInteger(rev) && rev >= 1 && rev <= row.revision ? rev : row.sent_revision ?? row.revision;
  // A reviewer never reads back past the first revision they were sent.
  const from = as === 'reviewer' ? Math.max(asked, Math.min(...tie.namings.map((n) => n.revision))) : asked;
  return {
    ...shared, correlation_id: row.correlation_id,
    reminder: { policy: row.reminder_policy, next_at: as === 'reviewer' ? nextReminderAt(row, events, reader.now, reader.quiet) : null,
      stopped: row.decision_uid ? 'decided' as const : sourceClosed(row) ? 'closed' as const : null },
    items, change: from < row.revision ? { from, to: row.revision, ...diffItems(await itemsOf(env, row.id, from), items) } : null,
    reassigned: null, assignment_uid: row.assignment_uid, actions: { ...actions, reassign: actions.reassign ?? (people.length ? null : 'reviewer_not_allowed') }, reassign_to: people,
  };
}

/* ------------------------------------------------------------------ writes */

const EVENT_SQL = `INSERT INTO review_case_events (uid, case_id, assignment_id, revision, kind, event_key, actor_user_id, recipient_user_id, correlation_id, detail, occurred_at)
  SELECT ?, c.id, a.id, ?, ?, ?, ?, ?, c.correlation_id, ?, ? FROM review_cases c LEFT JOIN review_case_assignments a ON a.uid = ? AND a.case_id = c.id
   WHERE c.uid = ? ON CONFLICT (case_id, event_key) DO NOTHING`;
type NewEvent = { uid?: string; caseUid: string; assignmentUid: string | null; revision: number; kind: string; key: string; actor: number | null; recipient?: number | null; detail?: string | null; at: string };
export const eventStatement = (env: Env, e: NewEvent) => env.DB.prepare(EVENT_SQL)
  .bind(e.uid ?? newCaseUid(), e.revision, e.kind, e.key, e.actor, e.recipient ?? null, e.detail ?? null, e.at, e.assignmentUid, e.caseUid);

/** False when a guarded batch lost, or when another request took the row first. */
async function won(env: Env, statements: D1PreparedStatement[]): Promise<boolean> {
  try {
    return !(await runDecision(env, statements)).lost;
  } catch (e) {
    if (/UNIQUE/i.test(String((e as Error)?.message))) return false;
    throw e;
  }
}

export type SendArgs = {
  kind: CaseKind; ventureId: number; researchProjectId: number | null; requestId: number | null; existing: CaseRow | null; senderId: number; reviewerId: number;
  title: string; items: ReviewItem[]; file: ProposedFile | null; dueAt: string | null; actionItemId: number | null;
  expectedRevision: number; expectedAssignment: string | null; expectedDecision: string | null; clientRequestId: string; sha: string; now: string;
};
/**
 * Freezes the next revision. Its INSERT requires what the sender was looking at: that revision, that live reviewer, that
 * decision or none, and a source that is still theirs and open. Null means one of those moved. The route has refused a
 * known decision whose effect is still pending, and an effect once recorded never goes back to pending.
 */
export async function sendRevision(env: Env, a: SendArgs): Promise<{ caseUid: string; assignmentUid: string; revision: number; newReviewer: boolean } | null> {
  const caseUid = a.existing?.uid ?? newCaseUid();
  const keep = a.existing?.reviewer_user_id === a.reviewerId && a.existing.assignment_uid === a.expectedAssignment;
  const assignmentUid = keep ? a.existing!.assignment_uid! : newCaseUid();
  const revision = a.expectedRevision + 1;
  const statements: D1PreparedStatement[] = a.existing ? [] : [
    env.DB.prepare('INSERT INTO review_cases (uid, kind, project_id, research_project_id, dd_request_id, sender_user_id, correlation_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(caseUid, a.kind, a.ventureId, a.researchProjectId, a.requestId, a.senderId, `rc-${newCaseUid().slice(0, 12)}`, a.now),
    decisionGuard(env),
  ];
  statements.push(env.DB.prepare(`INSERT INTO review_case_revisions (case_id, revision, title, items_json, items_sha256, file_id, file_r2_key, due_at, reminder_policy, origin_action_item_id,
        request_id, request_sha256, sender_user_id, sent_at)
      SELECT c.id, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
        FROM review_cases c JOIN projects g ON g.id = c.project_id AND g.deleted_at IS NULL
       WHERE c.uid = ? AND (SELECT COALESCE(MAX(x.revision), 0) FROM review_case_revisions x WHERE x.case_id = c.id) = ?
         AND (SELECT l.uid FROM review_case_assignments l WHERE l.case_id = c.id AND l.ended_at IS NULL) IS ?
         AND (SELECT d.uid FROM review_case_decisions d WHERE d.case_id = c.id AND d.revision = ?) IS ?
         AND (c.kind = 'diligence' OR EXISTS (SELECT 1 FROM research_projects p JOIN research_studies s ON s.project_id = p.id
               WHERE p.id = c.research_project_id AND p.status <> 'archived' AND p.owner_user_id = ? AND s.venture_project_id = c.project_id))
         AND (c.kind = 'shortlist' OR (EXISTS (SELECT 1 FROM dd_requests q WHERE q.id = c.dd_request_id AND q.state = 'requested' AND q.withdrawn_at IS NULL)
               AND EXISTS (SELECT 1 FROM data_room_files f WHERE f.id = ? AND f.project_id = c.project_id AND f.r2_key = ? AND f.dd_request_id IS NULL AND f.removed_at IS NULL)))`)
    .bind(revision, a.title, JSON.stringify(a.items), await itemsSha(a.items), a.file?.id ?? null, a.file?.r2_key ?? null, a.dueAt, a.dueAt ? 'daily' : 'none', a.actionItemId,
      a.clientRequestId, a.sha, a.senderId, a.now, caseUid, a.expectedRevision, a.expectedAssignment, a.expectedRevision, a.expectedDecision, a.senderId, a.file?.id ?? null, a.file?.r2_key ?? null),
  decisionGuard(env));
  if (!keep) {
    statements.push(
      env.DB.prepare('UPDATE review_case_assignments SET ended_at = ? WHERE uid = ? AND ended_at IS NULL').bind(a.now, a.expectedAssignment),
      env.DB.prepare('INSERT INTO review_case_assignments (uid, case_id, reviewer_user_id, assigned_by_user_id, revision, assigned_at) SELECT ?, id, ?, ?, ?, ? FROM review_cases WHERE uid = ?')
        .bind(assignmentUid, a.reviewerId, a.senderId, revision, a.now, caseUid),
      eventStatement(env, { caseUid, assignmentUid, revision, kind: 'assigned', key: `assigned:${assignmentUid}`, actor: a.senderId, recipient: a.reviewerId, at: a.now }),
    );
  }
  return await won(env, [...statements, clearGuard(env)]) ? { caseUid, assignmentUid, revision, newReviewer: !keep } : null;
}
export const sentByRequest = (env: Env, senderId: number, requestId: string) => env.DB.prepare(`SELECT c.uid, r.revision, r.request_sha256 FROM review_case_revisions r
    JOIN review_cases c ON c.id = r.case_id WHERE r.sender_user_id = ? AND r.request_id = ?`).bind(senderId, requestId).first<{ uid: string; revision: number; request_sha256: string }>();

/** One event per reviewer and revision; a second reading keeps the first time. Null when the assignment is no longer live. */
export async function recordRead(env: Env, a: { row: CaseRow; userId: number; revision: number; now: string }): Promise<{ at: string | null; revision: number } | null> {
  const key = `read:${a.row.assignment_uid}:${a.revision}`;
  await env.DB.prepare(`INSERT INTO review_case_events (uid, case_id, assignment_id, revision, kind, event_key, actor_user_id, correlation_id, occurred_at)
      SELECT ?, c.id, a.id, ?, 'read', ?, a.reviewer_user_id, c.correlation_id, ? FROM review_cases c JOIN review_case_assignments a ON a.case_id = c.id AND a.ended_at IS NULL
       WHERE c.id = ? AND a.uid = ? AND a.reviewer_user_id = ? ON CONFLICT (case_id, event_key) DO NOTHING`)
    .bind(newCaseUid(), a.revision, key, a.now, a.row.id, a.row.assignment_uid, a.userId).run();
  const e = await env.DB.prepare('SELECT occurred_at FROM review_case_events WHERE case_id = ? AND event_key = ?').bind(a.row.id, key).first<{ occurred_at: string }>();
  return e ? { at: isoOf(e.occurred_at), revision: a.revision } : null;
}

export const reviewDecisionSha = (caseUid: string, kind: ReviewDecisionKind, revision: number, reason: string | null) => sha256Hex(JSON.stringify([caseUid, kind, revision, reason]));
export const decisionByRequest = (env: Env, reviewerId: number, requestId: string) => env.DB.prepare(`SELECT c.uid AS case_uid, d.uid, d.request_sha256 FROM review_case_decisions d
    JOIN review_cases c ON c.id = d.case_id WHERE d.reviewer_user_id = ? AND d.request_id = ?`).bind(reviewerId, requestId).first<{ case_uid: string; uid: string; request_sha256: string }>();

/**
 * One accepted transition. The INSERT holds every rule at the moment it runs: the revision is the latest and undecided,
 * the person is its live reviewer and still allowed, the source is open, and an accepted file is the one that was sent.
 */
export async function recordDecision(env: Env, a: { uid: string; caseUid: string; reviewerId: number; kind: ReviewDecisionKind; revision: number; reason: string | null; requestId: string; sha: string; assignmentUid: string | null; now: string }): Promise<boolean> {
  return won(env, [
    env.DB.prepare(`INSERT INTO review_case_decisions (uid, case_id, revision, assignment_id, reviewer_user_id, kind, reason, request_id, request_sha256, decided_at)
      SELECT ?, c.id, r.revision, a.id, a.reviewer_user_id, ?, ?, ?, ?, ?
        FROM review_cases c
        JOIN projects g ON g.id = c.project_id AND g.deleted_at IS NULL
        JOIN review_case_assignments a ON a.case_id = c.id AND a.ended_at IS NULL AND a.reviewer_user_id = ?
        JOIN users u ON u.id = a.reviewer_user_id AND u.is_active = 1 AND u.role <> 'admin'
        JOIN review_case_revisions r ON r.case_id = c.id AND r.revision = ?
       WHERE c.uid = ? AND r.revision = (SELECT MAX(x.revision) FROM review_case_revisions x WHERE x.case_id = c.id)
         AND (EXISTS (SELECT 1 FROM project_members m WHERE m.project_id = g.id AND m.user_id = u.id AND m.status = 'accepted' AND m.role IN ('owner', 'cofounder')
                AND (c.kind = 'shortlist' OR m.role = 'cofounder'))
              OR (c.kind = 'shortlist' AND u.founder_id IS NOT NULL AND u.founder_id = g.founder_id))
         AND (c.kind = 'diligence' OR EXISTS (SELECT 1 FROM research_projects p JOIN research_studies s ON s.project_id = p.id
                WHERE p.id = c.research_project_id AND p.status <> 'archived' AND s.venture_project_id = c.project_id))
         AND (c.kind = 'shortlist' OR EXISTS (SELECT 1 FROM dd_requests q WHERE q.id = c.dd_request_id AND q.state = 'requested' AND q.withdrawn_at IS NULL))
         AND (c.kind = 'shortlist' OR ? = 'return' OR EXISTS (SELECT 1 FROM data_room_files f WHERE f.id = r.file_id AND f.project_id = c.project_id
                AND f.r2_key = r.file_r2_key AND f.removed_at IS NULL))
         AND NOT EXISTS (SELECT 1 FROM review_case_decisions x WHERE x.case_id = c.id AND x.revision = r.revision)`)
      .bind(a.uid, a.kind, a.reason, a.requestId, a.sha, a.now, a.reviewerId, a.revision, a.caseUid, a.kind),
    decisionGuard(env),
    eventStatement(env, { caseUid: a.caseUid, assignmentUid: a.assignmentUid, revision: a.revision, kind: 'decided', key: `decided:${a.revision}`, actor: a.reviewerId, detail: a.kind, at: a.now }),
    clearGuard(env),
  ]);
}

/** Ends the assignment the caller saw and names someone else at the same revision. Null when it had ended or a decision stands. */
export async function reassignCase(env: Env, a: { row: CaseRow; expected: string; reviewerId: number; byUserId: number; now: string }): Promise<string | null> {
  const uid = newCaseUid();
  return await won(env, [
    env.DB.prepare(`UPDATE review_case_assignments SET ended_at = ? WHERE uid = ? AND case_id = ? AND ended_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM review_case_decisions d WHERE d.case_id = review_case_assignments.case_id AND d.revision =
          (SELECT MAX(x.revision) FROM review_case_revisions x WHERE x.case_id = review_case_assignments.case_id))
        AND ? = (SELECT MAX(x.revision) FROM review_case_revisions x WHERE x.case_id = review_case_assignments.case_id)`)
      .bind(a.now, a.expected, a.row.id, a.row.revision),
    decisionGuard(env),
    env.DB.prepare('INSERT INTO review_case_assignments (uid, case_id, reviewer_user_id, assigned_by_user_id, revision, assigned_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(uid, a.row.id, a.reviewerId, a.byUserId, a.row.revision, a.now),
    eventStatement(env, { caseUid: a.row.uid, assignmentUid: uid, revision: a.row.revision, kind: 'assigned', key: `assigned:${uid}`, actor: a.byUserId, recipient: a.reviewerId, at: a.now }),
    clearGuard(env),
  ]) ? uid : null;
}

/* ------------------------------------------------------------------ the effect */

type EffectFacts = {
  decision_id: number; case_uid: string; assignment_uid: string | null; decider_id: number; kind: CaseKind; outcome: ReviewDecisionKind; revision: number; latest: number; project_id: number;
  venture_deleted_at: string | null; sender_owns: number; research_status: string | null; linked: number; dd_request_id: number | null; request_state: string | null; withdrawn_at: string | null;
  file_id: number | null; file_r2_key: string | null; live_r2_key: string | null; matched_to: number | null;
  shown_decision: number | null; shown_revision: number | null; shown_outcome: string | null;
};
const effectFacts = (env: Env, decisionUid: string) => env.DB.prepare(`SELECT d.id AS decision_id, c.uid AS case_uid, a.uid AS assignment_uid, d.reviewer_user_id AS decider_id, c.kind, d.kind AS outcome, d.revision,
      (SELECT MAX(x.revision) FROM review_case_revisions x WHERE x.case_id = c.id) AS latest, c.project_id, g.deleted_at AS venture_deleted_at,
      CASE c.kind WHEN 'shortlist' THEN p.owner_user_id IS r.sender_user_id ELSE EXISTS (SELECT 1 FROM users u WHERE u.id = r.sender_user_id AND u.founder_id = g.founder_id) END AS sender_owns,
      p.status AS research_status, s.venture_project_id IS c.project_id AS linked, c.dd_request_id, q.state AS request_state, q.withdrawn_at,
      r.file_id, r.file_r2_key, f.r2_key AS live_r2_key, f.dd_request_id AS matched_to,
      x.decision_id AS shown_decision, x.revision AS shown_revision, x.outcome AS shown_outcome
    FROM review_case_decisions d
    JOIN review_cases c ON c.id = d.case_id
    JOIN projects g ON g.id = c.project_id
    JOIN review_case_revisions r ON r.case_id = d.case_id AND r.revision = d.revision
    LEFT JOIN review_case_assignments a ON a.id = d.assignment_id
    LEFT JOIN research_projects p ON p.id = c.research_project_id
    LEFT JOIN research_studies s ON s.project_id = c.research_project_id
    LEFT JOIN dd_requests q ON q.id = c.dd_request_id
    LEFT JOIN data_room_files f ON f.id = r.file_id AND f.project_id = c.project_id AND f.removed_at IS NULL
    LEFT JOIN review_case_results x ON x.case_id = c.id
   WHERE d.uid = ?`).bind(decisionUid).first<EffectFacts>();

/** Whether the effect is there: the sender's page shows this decision, and an accepted file really answers the request. */
function effectHolds(f: EffectFacts): boolean {
  const shown = Number(f.shown_decision) === Number(f.decision_id) && Number(f.shown_revision) === Number(f.revision) && f.shown_outcome === (f.outcome === 'accept' ? 'accepted' : 'returned');
  if (!shown || f.kind === 'shortlist' || f.outcome === 'return') return shown;
  return (f.request_state === 'received' || f.request_state === 'reviewed') && !f.withdrawn_at && f.live_r2_key != null && f.live_r2_key === f.file_r2_key && Number(f.matched_to) === Number(f.dd_request_id);
}
/** Why the effect did not land, from what the source says now. */
function effectFailure(f: EffectFacts): string {
  if (f.venture_deleted_at) return 'venture_deleted';
  if (Number(f.latest) !== Number(f.revision)) return 'case_revision_stale';
  if (f.kind === 'shortlist') return f.research_status === 'archived' ? 'project_archived' : !Number(f.sender_owns) ? 'not_the_owner' : !Number(f.linked) ? 'venture_unlinked' : 'store_error';
  if (f.withdrawn_at) return 'request_withdrawn';
  if (!Number(f.sender_owns)) return 'not_the_owner';
  if (f.outcome === 'return') return 'store_error';
  if (f.request_state !== 'requested') return 'request_already_answered';
  if (f.live_r2_key == null) return 'file_removed';
  if (f.live_r2_key !== f.file_r2_key) return 'file_changed';
  return f.matched_to != null && Number(f.matched_to) !== Number(f.dd_request_id) ? 'file_matched_elsewhere' : 'store_error';
}

/** Puts the decision on the sender's page, while the source is open and still the sender's. An accepted answer only once the file answers the request. */
const showResult = (env: Env, decisionUid: string, at: string) => env.DB.prepare(`INSERT INTO review_case_results (case_id, revision, outcome, decision_id, recorded_at)
    SELECT c.id, d.revision, CASE d.kind WHEN 'accept' THEN 'accepted' ELSE 'returned' END, d.id, ?
      FROM review_case_decisions d
      JOIN review_cases c ON c.id = d.case_id
      JOIN projects g ON g.id = c.project_id AND g.deleted_at IS NULL
      JOIN review_case_revisions r ON r.case_id = d.case_id AND r.revision = d.revision
     WHERE d.uid = ? AND d.revision = (SELECT MAX(x.revision) FROM review_case_revisions x WHERE x.case_id = c.id)
       AND (c.kind = 'diligence' OR EXISTS (SELECT 1 FROM research_projects p JOIN research_studies s ON s.project_id = p.id
             WHERE p.id = c.research_project_id AND p.status <> 'archived' AND p.owner_user_id = r.sender_user_id AND s.venture_project_id = c.project_id))
       AND (c.kind = 'shortlist' OR (EXISTS (SELECT 1 FROM users u WHERE u.id = r.sender_user_id AND u.founder_id = g.founder_id)
             AND EXISTS (SELECT 1 FROM dd_requests q WHERE q.id = c.dd_request_id AND q.withdrawn_at IS NULL AND (d.kind = 'return' OR q.state IN ('received', 'reviewed')))
             AND (d.kind = 'return' OR EXISTS (SELECT 1 FROM data_room_files f WHERE f.id = r.file_id AND f.project_id = c.project_id AND f.dd_request_id = c.dd_request_id
                   AND f.r2_key = r.file_r2_key AND f.removed_at IS NULL))))
    ON CONFLICT (case_id) DO UPDATE SET revision = excluded.revision, outcome = excluded.outcome, decision_id = excluded.decision_id, recorded_at = excluded.recorded_at
     WHERE excluded.revision >= review_case_results.revision`).bind(at, decisionUid);

/** Matches the accepted file, answers the request, logs both and shows the result: all of it or none. */
async function answerRequest(env: Env, decisionUid: string, f: EffectFacts, now: Date): Promise<void> {
  const answered = requestAnsweredStatements(env, Number(f.dd_request_id), Number(f.decider_id), now.toISOString());
  const run = await runDecision(env, [
    env.DB.prepare(`UPDATE data_room_files SET dd_request_id = ?, updated_at = ? WHERE id = ? AND project_id = ? AND r2_key = ? AND removed_at IS NULL AND (dd_request_id IS NULL OR dd_request_id = ?)
        AND EXISTS (SELECT 1 FROM dd_requests q WHERE q.id = ? AND q.state = 'requested' AND q.withdrawn_at IS NULL)`)
      .bind(f.dd_request_id, now.toISOString(), f.file_id, f.project_id, f.file_r2_key, f.dd_request_id, f.dd_request_id),
    decisionGuard(env),
    answered.move,
    decisionGuard(env),
    answered.audit,
    logCycleWriteStatement(env, { projectId: Number(f.project_id), userId: Number(f.decider_id), cycle: 'raise', module: 'data-room', entityId: Number(f.file_id), action: 'file_updated', summary: 'File edited: dd request' }),
    showResult(env, decisionUid, stampOf(now)),
    decisionGuard(env),
    clearGuard(env),
  ]);
  // Someone may have matched this same file by hand: then the request is answered as accepted, and only the result is missing.
  if (run.lost) await showResult(env, decisionUid, stampOf(now)).run();
}

/**
 * Applies a recorded decision and records whether it took. It reads first, so an effect that landed before a crash is
 * confirmed and never repeated; it writes; then it reads again. Only that reading confirms.
 */
export async function applyEffect(env: Env, decisionUid: string, now: Date): Promise<'confirmed' | { failed: string }> {
  const before = await effectFacts(env, decisionUid);
  if (!before) return { failed: 'decision_not_found' };
  const event = { caseUid: before.case_uid, assignmentUid: before.assignment_uid, revision: Number(before.revision), actor: null, at: stampOf(now) };
  let facts: EffectFacts | null = before, threw = false;
  if (!effectHolds(before)) {
    try {
      if (before.kind === 'diligence' && before.outcome === 'accept') await answerRequest(env, decisionUid, before, now);
      else await showResult(env, decisionUid, stampOf(now)).run();
    } catch (e) {
      console.error('[review_cases] effect write failed', (e as Error)?.message);
      threw = true;
    }
    facts = await effectFacts(env, decisionUid);
  }
  if (facts && effectHolds(facts)) {
    await eventStatement(env, { ...event, kind: 'effect_confirmed', key: `effect:${decisionUid}` }).run();
    return 'confirmed';
  }
  const code = threw || !facts ? 'store_error' : effectFailure(facts);
  await eventStatement(env, { ...event, kind: 'effect_failed', key: `effect_failed:${decisionUid}:${newCaseUid()}`, detail: code }).run();
  return { failed: code };
}
