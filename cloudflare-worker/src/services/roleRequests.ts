/**
 * D10637-p2 (#10637, HG02) — a role requested from an uncovered responsibility
 * (`role_requests`). routes/grow_role_requests.ts checks who may read and write.
 *
 * A draft may be incomplete: `missing` names what submitting still needs, so a
 * blank budget is said to be not recorded and never shown as zero. Submitting
 * fixes the request; it can then only be withdrawn. Every change names the
 * revision it was made from, and one made from an older revision is refused.
 *
 * Nothing here lists, sends or grants anything. Approving is a later part.
 *
 * AI ASSISTANCE can be chosen on a draft and cannot be submitted: it needs an
 * approved agent and a named supervisor, which #8767 will record.
 */
import type { Env, User } from '../types';
import { companyWriteDenial } from './companyAccess';
import { isCurrency } from './formationPartners';
import { canAccessProject } from './projectAccess';
import { calendarDay } from './talentGaps';

export const KINDS = ['staff', 'contractor', 'advisor', 'ai'] as const;
export const OUTCOME_MAX = 1000, SKILL_MAX = 80, JUDGED_MAX = 300, SKILLS_MAX = 12;
export type Kind = (typeof KINDS)[number];
export interface Criterion { skill: string; weight: 'must' | 'nice'; judged_by: string | null }
export interface Draft {
  kind: Kind | null; outcome: string | null; rubric: Criterion[]; budget_from_minor: number | null; budget_to_minor: number | null;
  currency: string | null; start_on: string | null; end_on: string | null; approver_a: number | null; approver_b: number | null;
}
export type Refusal = { ok: false; status: 400 | 404 | 409; error: string; missing?: string[]; uid?: string };
const no = (status: Refusal['status'], error: string, more: Partial<Refusal> = {}): Refusal => ({ ok: false, status, error, ...more });

const text = (v: unknown, max: number): string | null | undefined => {
  if (v == null) return null;
  if (typeof v !== 'string') return undefined;
  const t = v.trim();
  return t.length > max ? undefined : t || null;
};
const minor = (v: unknown): number | null | undefined => (v == null ? null : Number.isSafeInteger(v) && (v as number) >= 0 ? v as number : undefined);
const person = (v: unknown): number | null | undefined => (v == null ? null : Number.isSafeInteger(v) && (v as number) > 0 ? v as number : undefined);
const day = (v: unknown): string | null | undefined => (v == null || v === '' ? null : calendarDay(v) ?? undefined);

/** The rubric, one criterion per skill; undefined when it is not one. Also reads the stored JSON back. */
export function rubricOf(v: unknown): Criterion[] | undefined {
  if (v == null) return [];
  if (!Array.isArray(v) || v.length > SKILLS_MAX) return undefined;
  const out: Criterion[] = [];
  for (const c of v) {
    const skill = text(c?.skill, SKILL_MAX), judged_by = text(c?.judged_by, JUDGED_MAX);
    if (!skill || judged_by === undefined || (c.weight !== 'must' && c.weight !== 'nice')) return undefined;
    if (out.some((x) => x.skill.toLowerCase() === skill.toLowerCase())) return undefined;
    out.push({ skill, weight: c.weight, judged_by });
  }
  return out;
}

/** The fields a save carries, or the code of the first that is not one. Blank is allowed on a draft. */
export function draftOf(b: Record<string, unknown>): Draft | string {
  if (b.kind != null && !KINDS.includes(b.kind as Kind)) return 'kind_invalid';
  const outcome = text(b.outcome, OUTCOME_MAX);
  if (outcome === undefined) return 'outcome_invalid';
  const rubric = rubricOf(b.rubric);
  if (!rubric) return 'rubric_invalid';
  const from = minor(b.budget_from_minor), to = minor(b.budget_to_minor);
  if (from === undefined || to === undefined || (from == null) !== (to == null) || (from != null && to! < from)) return 'budget_invalid';
  if (from != null && !isCurrency(b.currency)) return 'currency_invalid';
  const start = day(b.start_on), end = day(b.end_on);
  if (start === undefined || end === undefined || (start && end && end <= start)) return 'dates_invalid';
  const a = person(b.approver_a), z = person(b.approver_b);
  if (a === undefined || z === undefined || (a != null && a === z)) return 'approvers_invalid';
  return { kind: (b.kind as Kind) ?? null, outcome, rubric, budget_from_minor: from, budget_to_minor: to, currency: from == null ? null : b.currency as string,
    start_on: start, end_on: end, approver_a: a, approver_b: z };
}

/** What submitting still needs, in the form's order. A staff role may have no end date (⚑ 1, drawn as A). */
export function missingOf(d: Draft): string[] {
  const m: string[] = [];
  if (!d.outcome) m.push('outcome');
  if (!d.rubric.some((c) => c.weight === 'must')) m.push('skills');
  if (d.rubric.some((c) => !c.judged_by)) m.push('judged_by');
  if (d.budget_from_minor == null) m.push('budget');
  if (!d.start_on) m.push('start_on');
  if (!d.end_on && d.kind !== 'staff') m.push('end_on');
  if (d.approver_a == null || d.approver_b == null) m.push('approvers');
  if (!d.kind) m.push('kind');
  if (d.kind === 'ai') m.push('supervisor');
  return m;
}

function shape(row: any) {
  let rubric: Criterion[] | undefined;
  try { rubric = rubricOf(JSON.parse(row.rubric)); } catch { rubric = undefined; }
  const head = { uid: row.uid, function_name: row.function_name, status: row.status, revision: row.revision };
  // Saved in a shape this code does not know: said to be unreadable, never drawn as empty (HG07, state 4).
  if (!rubric) return { ...head, unreadable: true as const };
  const { approver_a_name, approver_b_name, ...rest } = row;
  const full = { ...rest, rubric, approver_a_name: approver_a_name ?? null, approver_b_name: approver_b_name ?? null };
  return { ...full, unreadable: false as const, missing: row.status === 'draft' ? missingOf(full) : [] };
}

/** The venture's requests, newest first; `uid` narrows it to one. */
const requests = async (env: Env, projectId: number, uid: string | null) => ((await env.DB.prepare(
  `SELECT r.uid, r.function_name, r.status, r.kind, r.outcome, r.rubric, r.budget_from_minor, r.budget_to_minor, r.currency, r.start_on, r.end_on,
          r.approver_a, r.approver_b, a.name AS approver_a_name, b.name AS approver_b_name, r.revision, c.name AS created_by, r.created_at, r.updated_at,
          s.name AS submitted_by, r.submitted_at
     FROM role_requests r LEFT JOIN users a ON a.id = r.approver_a LEFT JOIN users b ON b.id = r.approver_b
     LEFT JOIN users c ON c.id = r.created_by LEFT JOIN users s ON s.id = r.submitted_by
    WHERE r.project_id = ? AND r.uid = COALESCE(?, r.uid) ORDER BY r.id DESC LIMIT 200`,
).bind(projectId, uid).all<any>()).results || []).map(shape);
export const listRoleRequests = (env: Env, projectId: number) => requests(env, projectId, null);
export const readRoleRequest = async (env: Env, projectId: number, uid: string) => (await requests(env, projectId, uid))[0] ?? null;

/** Both named approvers can act for this company today, and can open the venture the request is on. */
async function approversOk(env: Env, companyId: number, projectId: number, d: Draft): Promise<boolean> {
  if (d.approver_a == null && d.approver_b == null) return true;
  const venture = await env.DB.prepare('SELECT id, founder_id FROM projects WHERE id = ?').bind(projectId).first<{ id: number; founder_id: number | null }>();
  if (!venture) return false;
  for (const id of [d.approver_a, d.approver_b]) {
    if (id == null) continue;
    const u = await env.DB.prepare('SELECT * FROM users WHERE id = ? AND is_active = 1').bind(id).first<User>();
    if (!u || await companyWriteDenial(env, { id: companyId }, u, false) || !(await canAccessProject(env, u, venture))) return false;
  }
  return true;
}
const values = (d: Draft) => [d.kind, d.outcome, JSON.stringify(d.rubric), d.budget_from_minor, d.budget_to_minor, d.currency, d.start_on, d.end_on, d.approver_a, d.approver_b];
type Done = { ok: true; uid: string };

/** Open a draft for a function that is a gap or thin now. An open request for it is answered with its uid, never doubled. */
export async function createRoleRequest(env: Env, companyId: number, projectId: number, userId: number, body: Record<string, unknown>): Promise<Done | Refusal> {
  const name = text(body.function_name, 80);
  if (!name) return no(400, 'function_required');
  const d = draftOf(body);
  if (typeof d === 'string') return no(400, d);
  if (!(await approversOk(env, companyId, projectId, d))) return no(400, 'approvers_unavailable');
  const uid = crypto.randomUUID();
  const wrote = await env.DB.prepare(
    `INSERT INTO role_requests (uid, project_id, function_name, kind, outcome, rubric, budget_from_minor, budget_to_minor, currency, start_on, end_on,
       approver_a, approver_b, created_by, updated_by)
     SELECT ?, ?, c.function_name, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? FROM company_function_coverage c
      WHERE c.company_id = ? AND c.function_name = ? COLLATE NOCASE AND c.state IN ('gap', 'thin')
     ON CONFLICT DO NOTHING`,
  ).bind(uid, projectId, ...values(d), userId, userId, companyId, name).run();
  if (Number(wrote.meta?.changes ?? 0) > 0) return { ok: true, uid };
  const open = await env.DB.prepare(`SELECT uid FROM role_requests WHERE project_id = ? AND function_name = ? AND status IN ('draft', 'submitted')`).bind(projectId, name).first<{ uid: string }>();
  return open ? no(409, 'request_exists', { uid: open.uid }) : no(404, 'gap_not_found');
}

/** Why a change to `uid` did not land: gone, moved on, or no longer a draft. */
async function why(env: Env, projectId: number, uid: string, revision: unknown): Promise<Refusal> {
  const now = await readRoleRequest(env, projectId, uid);
  if (!now) return no(404, 'request_not_found');
  return no(409, now.revision !== revision ? 'request_changed' : 'request_fixed');
}
const revisionOf = (b: Record<string, unknown>) => (Number.isSafeInteger(b.revision) ? b.revision as number : null);

export async function saveRoleRequest(env: Env, companyId: number, projectId: number, userId: number, uid: string, body: Record<string, unknown>): Promise<Done | Refusal> {
  const revision = revisionOf(body);
  if (revision == null) return no(400, 'revision_required');
  const d = draftOf(body);
  if (typeof d === 'string') return no(400, d);
  if (!(await approversOk(env, companyId, projectId, d))) return no(400, 'approvers_unavailable');
  const wrote = await env.DB.prepare(
    `UPDATE role_requests SET kind = ?, outcome = ?, rubric = ?, budget_from_minor = ?, budget_to_minor = ?, currency = ?, start_on = ?, end_on = ?,
        approver_a = ?, approver_b = ?, revision = revision + 1, updated_by = ?, updated_at = datetime('now')
      WHERE uid = ? AND project_id = ? AND status = 'draft' AND revision = ?`,
  ).bind(...values(d), userId, uid, projectId, revision).run();
  return Number(wrote.meta?.changes ?? 0) > 0 ? { ok: true, uid } : why(env, projectId, uid, revision);
}

/** Send a complete draft for approval. The gap must still be one, and both approvers must still be able to act. */
export async function submitRoleRequest(env: Env, companyId: number, projectId: number, userId: number, uid: string, body: Record<string, unknown>): Promise<Done | Refusal> {
  const revision = revisionOf(body);
  if (revision == null) return no(400, 'revision_required');
  const now = await readRoleRequest(env, projectId, uid);
  if (!now) return no(404, 'request_not_found');
  if (now.unreadable) return no(409, 'request_unreadable');
  // The same person's submission, sent again after a lost answer.
  if (now.status === 'submitted' && now.revision === revision + 1) {
    const mine = await env.DB.prepare('SELECT 1 AS n FROM role_requests WHERE uid = ? AND submitted_by = ?').bind(uid, userId).first();
    if (mine) return { ok: true, uid };
  }
  if (now.revision !== revision || now.status !== 'draft') return why(env, projectId, uid, revision);
  if (now.missing.length) return no(409, 'request_incomplete', { missing: now.missing });
  if (!(await approversOk(env, companyId, projectId, now as unknown as Draft))) return no(409, 'approvers_unavailable');
  const wrote = await env.DB.prepare(
    `UPDATE role_requests SET status = 'submitted', revision = revision + 1, submitted_by = ?, submitted_at = datetime('now'), updated_by = ?, updated_at = datetime('now')
      WHERE uid = ? AND project_id = ? AND status = 'draft' AND revision = ?
        AND EXISTS (SELECT 1 FROM company_function_coverage c WHERE c.company_id = ? AND c.function_name = role_requests.function_name AND c.state IN ('gap', 'thin'))`,
  ).bind(userId, userId, uid, projectId, revision, companyId).run();
  if (Number(wrote.meta?.changes ?? 0) > 0) return { ok: true, uid };
  const r = await why(env, projectId, uid, revision);
  return r.error === 'request_fixed' && (await readRoleRequest(env, projectId, uid))?.status === 'draft' ? no(409, 'gap_closed') : r;
}

/** Take back a draft or a submitted request. The row stays, and the responsibility stays a gap. */
export async function withdrawRoleRequest(env: Env, projectId: number, userId: number, uid: string, body: Record<string, unknown>): Promise<Done | Refusal> {
  const revision = revisionOf(body);
  if (revision == null) return no(400, 'revision_required');
  const wrote = await env.DB.prepare(
    `UPDATE role_requests SET status = 'withdrawn', revision = revision + 1, updated_by = ?, updated_at = datetime('now')
      WHERE uid = ? AND project_id = ? AND status IN ('draft', 'submitted') AND revision = ?`,
  ).bind(userId, uid, projectId, revision).run();
  return Number(wrote.meta?.changes ?? 0) > 0 ? { ok: true, uid } : why(env, projectId, uid, revision);
}
