/**
 * D10409 (#10409) — the `compliance.calendar` reader: the dated obligations recorded for one company, for an agent's
 * run. The rows and the rule are `compliance/companyTasks.ts` `listTasks`, read as the agent's sponsor: a seat on the
 * company (or HQ), and a task about a project only when the sponsor can open that project. No second rule is written here.
 *
 * A company agent reads all of its company's obligations. A project agent reads only those about its own project (the
 * owner's answer of 2026-12-25): people who can open the project's runs may hold no seat on the company. The filter runs
 * before anything is chosen or counted, and `scope_note` says that company-wide ones are not included. It answers an
 * obligation's uid, title, type, due date, status and jurisdiction. Never its description, assignee, comments, linked
 * work or a numeric id. It reports what is recorded, and says nothing about what the law requires. A project with no
 * company, or a sponsor with no seat or who cannot open the project, is `withheld`; a failed query throws.
 */
import type { Env } from '../../types';
import { canAccessProject } from '../projectAccess';
import { ComplianceRefusal, listTasks, type TaskDto } from '../compliance/companyTasks';
import { coverageOf, sponsorOf, withheld, type ReadContext } from './reads';
import { loadScope } from './teams';

export const OBLIGATION_LIMIT = 24;
/** What a project agent's answer leaves out, so an empty list does not read as "nothing due". */
export const PROJECT_SCOPE_NOTE = 'Only obligations about this project. Company-wide obligations are not included.';
const cut = (v: string | null, n: number) => (v == null ? null : String(v).slice(0, n));

/** The recorded due day, or null when what is recorded is not a real calendar date. Never guessed. */
export function dueDay(v: unknown): string | null {
  const day = typeof v === 'string' ? /^(\d{4}-\d{2}-\d{2})(?:$|[T ])/.exec(v)?.[1] : undefined;
  if (!day) return null;
  const at = new Date(`${day}T00:00:00Z`);
  return Number.isFinite(at.getTime()) && at.toISOString().slice(0, 10) === day ? day : null;
}

/** By due date; a row with no real date sorts after every date. */
const byDue = (a: { due: string | null }, b: { due: string | null }) => {
  const x = a.due ?? '~', y = b.due ?? '~';
  return x < y ? -1 : x > y ? 1 : 0;
};

/** What a run carries when there are more than fit: everything still open first, then the latest done; then by due date. */
function chosen(tasks: readonly TaskDto[]) {
  const rows = tasks.map((t) => ({ t, due: dueDay(t.due) }));
  const open = rows.filter((r) => r.t.status !== 'done').sort(byDue);
  const done = rows.filter((r) => r.t.status === 'done').sort((a, b) => byDue(b, a));
  return [...open, ...done].slice(0, OBLIGATION_LIMIT).sort(byDue);
}

async function companyOfRun(env: Env, c: ReadContext) {
  const id = c.scope.kind === 'company' ? c.scope.id : c.scope.company_id;
  if (!id) return null;
  const row = await env.DB.prepare('SELECT uid FROM company_profiles WHERE id = ?').bind(id).first<{ uid: string }>();
  const s = row ? await loadScope(env, 'company', row.uid) : null;
  return s?.kind === 'company' ? s : null;
}

// A function declaration, not a const: `reads.ts` registers it while the two modules are still loading each other.
export async function complianceCalendar(env: Env, c: ReadContext) {
  const company = await companyOfRun(env, c);
  if (!company) return withheld('Obligations are recorded for a company, and this run is about no active company.');
  const sponsor = await sponsorOf(env, c);
  if (!sponsor) return withheld('Only the company’s people can read its compliance tasks.');
  let read;
  try { read = await listTasks(env, company, sponsor); } catch (e) {
    // The service's own refusal, in its own words. Anything else is a failed read, and stays one.
    if (e instanceof ComplianceRefusal && e.status === 403) return withheld(e.sentence);
    throw e;
  }
  const project = c.scope.kind === 'project' ? c.scope : null;
  if (project && !(await canAccessProject(env, sponsor, project))) return withheld('The sponsor cannot open this project, so its obligations are not read.');
  const tasks = project ? read.tasks.filter((t) => t.project?.id === project.id) : read.tasks;
  const records = chosen(tasks).map(({ t, due }) => ({
    ref: `obligation:${t.uid}`, title: cut(t.title, 160), type: t.type, due, status: t.status, jurisdiction: cut(t.jurisdiction, 64),
    ...(due === null ? { missing: ['due'] } : {}),
  }));
  return {
    records, coverage: coverageOf(records.length, read.truncated ? null : tasks.length),
    as_of: new Date().toISOString().slice(0, 10), source: 'compliance_events',
    ...(project ? { scope_note: PROJECT_SCOPE_NOTE } : {}),
    ...(records.some((r) => r.due === null) ? { missing_fields: ['due'] } : {}),
  };
}
