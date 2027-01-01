/** D1208 (#3174): four personal, read-only Calendar sources. No provider calls. */
import type { Env } from '../../types';
import type { CalendarEvent } from '../calendar';
import { COHORT_TZ } from '../cohortTiming';
import { termsWithheldFromInvestor } from '../dealDiscovery';
import { projectInActiveCompany } from '../tenancyScope';
import { ownerShown } from '../obligationOwner';

export const READ_ONLY_KINDS: ReadonlySet<string> = new Set(['interview_call', 'cohort_date', 'compliance_due', 'deal_closing']);
export type SourceKind = 'interview_call' | 'cohort_date' | 'compliance_due' | 'deal_closing';
export type SourceEvent = Omit<CalendarEvent, 'kind'> & { kind: SourceKind; all_day: boolean; compliance?: ComplianceFacts };
type Row = Record<string, any>;

function results(value: { results?: Row[] }): Row[] {
  if (!Array.isArray(value.results)) throw new Error('calendar_source_unreadable');
  return value.results;
}

function base(kind: SourceKind, id: number, uid: string, title: string): SourceEvent {
  return { id: `${kind}:${uid}`, kind, source_id: id, source_uid: uid, title,
    start_at: '', end_at: '', status: 'scheduled', all_day: false,
    location_kind: null, location_uri: null, organizer_email: null, attendees: [], notes: null };
}

/** Date-only values keep deadlines on their recorded day; the end is exclusive. */
function deadline(event: SourceEvent, value: string): SourceEvent {
  const day = String(value).slice(0, 10);
  const ms = Date.parse(`${day}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== day) {
    throw new Error('calendar_source_unreadable');
  }
  return { ...event, all_day: true, start_at: day, end_at: new Date(ms + 86_400_000).toISOString().slice(0, 10) };
}

/** The call's recorded owner alone; admin access never widens a personal read. */
export async function interviewCallEvents(env: Env, userId: number, from: string, to: string): Promise<SourceEvent[]> {
  const rows = results(await env.DB.prepare(
    `SELECT r.id, r.uid, r.provider, strftime('%Y-%m-%dT%H:%M:%fZ', r.starts_at) AS start_at,
            strftime('%Y-%m-%dT%H:%M:%fZ', COALESCE(r.ends_at, r.starts_at)) AS end_at, r.join_url, r.status,
            i.interviewee_name, p.id AS project_id
       FROM interview_channel_refs r
       JOIN discovery_interviews i ON i.id = r.interview_id /* interview-kind: any (the member's own scheduled calls: a conversation's call is on their calendar too) */
       JOIN projects p ON p.id = i.project_id AND p.deleted_at IS NULL
       JOIN users u ON u.id = r.user_id AND u.is_active = 1 AND u.deletion_requested_at IS NULL
      WHERE r.user_id = ? AND r.status <> 'cancelled' AND r.starts_at IS NOT NULL
        AND julianday(r.starts_at) >= julianday(?) AND julianday(r.starts_at) < julianday(?)
      ORDER BY julianday(r.starts_at), r.id`,
  ).bind(userId, from, to).all<Row>());
  return rows.map((r) => {
    if (!r.start_at || !r.end_at) throw new Error('calendar_source_unreadable');
    return {
      ...base('interview_call', Number(r.id), String(r.uid), `Interview · ${r.interviewee_name}`),
      start_at: String(r.start_at), end_at: String(r.end_at), status: String(r.status),
      location_kind: 'video', location_uri: r.join_url || null, project_id: Number(r.project_id),
    };
  });
}

/** D1384: a deadline's state on its day; done wins over the date. */
export type ComplianceState = 'due' | 'overdue' | 'done';
export interface ComplianceFacts {
  state: ComplianceState;
  due_date: string;
  event_type: string | null;
  jurisdiction: string | null;
  recurrence: string | null;
  /** The owner's name where one was recorded (Grow's obligations); null is "Not recorded". */
  owner: string | null;
  /** `auto` when the legal seeder wrote it, else `manual` or the feed that did. */
  source: string | null;
  /** D1614 CO4 (#3976): the company the duty belongs to (its badge), or null for a standalone venture's. */
  company: { uid: string; name: string } | null;
  /** True for a company-level task (no venture): its changes go to /api/company/:uid/compliance. */
  company_task: boolean;
}
export interface ComplianceReadOptions {
  /** The page read only: a done deadline stays on its day, so Mark done can be undone there. */
  withDone?: boolean;
  /** The caller's active company; a venture of another company is not this read's (D1384 §1). */
  companyId?: number | null;
  /** Today as YYYY-MM-DD, for the state. */
  today?: string;
}

export function complianceState(completion: unknown, dueDate: string, today: string): ComplianceState {
  if (String(completion) === 'completed') return 'done';
  return String(dueDate).slice(0, 10) < today ? 'overdue' : 'due';
}

/**
 * A founder's own ventures only; neither staff privileges nor team grants widen it.
 * D1384 wires it as the `compliance_due` source: the page read asks for done
 * rows too and passes the active company, the rule `GET /compliance/events`
 * applies, so every row shown is one its writes accept.
 */
export async function complianceDueEvents(
  env: Env, userId: number, from: string, to: string, opts: ComplianceReadOptions = {},
): Promise<SourceEvent[]> {
  const rows = results(await env.DB.prepare(
    `SELECT e.id, e.uid, e.title, e.due_date, e.description, e.project_id, e.completion_status,
            e.event_type, e.jurisdiction, e.recurrence, e.source, e.owner_name, o.name AS owner_user_name, p.company_id,
            c.uid AS company_uid, c.company_name, 0 AS company_task
       FROM compliance_events e JOIN projects p ON p.id = e.project_id AND p.deleted_at IS NULL
       LEFT JOIN users o ON o.id = e.owner_user_id
       JOIN users u ON u.id = ? AND u.founder_id = p.founder_id AND u.role = 'founder'
        AND u.is_active = 1 AND u.deletion_requested_at IS NULL
       LEFT JOIN company_profiles c ON c.id = p.company_id
      WHERE (e.completion_status <> 'completed' OR ? = 1)
        AND julianday(date(e.due_date), '+1 day') > julianday(?)
        AND julianday(date(e.due_date)) < julianday(?)
     UNION ALL
     -- D1614 CO4 (#3976): a company-level task, for the people with a seat on its company.
     SELECT e.id, e.uid, e.title, e.due_date, e.description, NULL, e.completion_status,
            e.event_type, e.jurisdiction, e.recurrence, e.source, e.owner_name, o.name, e.company_id,
            c.uid, c.company_name, 1
       FROM compliance_events e JOIN company_profiles c ON c.id = e.company_id AND c.archived_at IS NULL
       LEFT JOIN users o ON o.id = e.owner_user_id
       JOIN user_company_links l ON l.company_id = e.company_id AND l.user_id = ?
      WHERE e.project_id IS NULL
        AND (e.completion_status <> 'completed' OR ? = 1)
        AND julianday(date(e.due_date), '+1 day') > julianday(?)
        AND julianday(date(e.due_date)) < julianday(?)
      ORDER BY 4, 1`,
  ).bind(userId, opts.withDone ? 1 : 0, from, to, userId, opts.withDone ? 1 : 0, from, to).all<Row>());
  const today = opts.today || new Date().toISOString().slice(0, 10);
  return rows
    .filter((r) => opts.companyId === undefined || projectInActiveCompany(opts.companyId, { company_id: r.company_id ?? null }))
    .map((r) => {
      const state = complianceState(r.completion_status, String(r.due_date), today);
      const compliance: ComplianceFacts = {
        state, due_date: String(r.due_date).slice(0, 10),
        event_type: r.event_type ?? null, jurisdiction: r.jurisdiction ?? null, recurrence: r.recurrence ?? null,
        // D6790: the same owner Grow shows — the picked team member, else the name typed before #6790.
        owner: ownerShown(r.owner_user_name, r.owner_name),
        source: r.source ?? null,
        company: r.company_uid ? { uid: String(r.company_uid), name: String(r.company_name ?? '') } : null,
        company_task: Number(r.company_task) === 1,
      };
      return {
        ...deadline({ ...base('compliance_due', Number(r.id), String(r.uid), String(r.title)),
          project_id: r.project_id == null ? null : Number(r.project_id), notes: r.description || null } as SourceEvent, String(r.due_date)),
        status: state === 'done' ? 'completed' : 'scheduled',
        compliance,
      };
    });
}

/**
 * Only the investor's actual deal-room memberships, never staff-wide deal access. D5458 part 7: the closing date of a
 * release to an invited audience is a term, so it is left out until the venture's NDA with them is in force.
 */
export async function dealClosingEvents(env: Env, userId: number, from: string, to: string): Promise<SourceEvent[]> {
  const rows = results(await env.DB.prepare(
    `SELECT d.id, d.uid, d.closing_deadline, d.project_id, p.name AS project_name, p.founder_id
       FROM deals d JOIN projects p ON p.id = d.project_id AND p.deleted_at IS NULL
       JOIN users u ON u.id = ? AND u.role = 'investor' AND u.is_active = 1 AND u.deletion_requested_at IS NULL
      WHERE d.closing_deadline IS NOT NULL AND d.status IN ('applied', 'scored', 'active')
        AND EXISTS (SELECT 1 FROM investor_dealroom_members m WHERE m.deal_id = d.id AND m.investor_user_id = u.id)
        AND julianday(date(d.closing_deadline), '+1 day') > julianday(?)
        AND julianday(date(d.closing_deadline)) < julianday(?)
      ORDER BY date(d.closing_deadline), d.id`,
  ).bind(userId, from, to).all<Row>());
  const withheld = await termsWithheldFromInvestor(env, userId, rows.map((r) => ({ id: Number(r.id), founder_id: r.founder_id == null ? null : Number(r.founder_id) })));
  return rows.filter((r) => !withheld.has(Number(r.id))).map((r) => deadline({ ...base('deal_closing', Number(r.id), String(r.uid), `Closing · ${r.project_name}`),
    project_id: Number(r.project_id), deal_id: Number(r.id), url: `/deals/${r.id}` }, String(r.closing_deadline)));
}

function cohortDay(value: string): string {
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:/.test(value) ? value.replace(' ', 'T') + 'Z' : value;
  const date = new Date(normalized);
  if (!Number.isFinite(date.getTime())) throw new Error('calendar_source_unreadable');
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: COHORT_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
  const part = (key: string) => parts.find((p) => p.type === key)?.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

/** Own Lab cohort (the gate's start-time rule), or a current advisor assignment. */
export async function cohortDateEvents(env: Env, userId: number, from: string, to: string): Promise<SourceEvent[]> {
  const rows = results(await env.DB.prepare(
    `SELECT c.id, c.year, c.month, c.end_at, w.id AS window_id, w.week_number, w.unlock_at, w.deadline_at
       FROM cohort_cycles c LEFT JOIN week_windows w ON w.cohort_cycle_id = c.id
       JOIN users u ON u.id = ? AND u.is_active = 1 AND u.deletion_requested_at IS NULL
      WHERE ((u.spinout_lab_active = 1 AND u.founder_id IS NOT NULL
              AND julianday(u.spinout_lab_started_at) >= julianday(c.start_at)
              AND julianday(u.spinout_lab_started_at) < julianday(c.end_at))
          OR (u.role = 'advisor' AND EXISTS (SELECT 1 FROM advisor_cohort_assignments a
               WHERE a.advisor_user_id = u.id AND a.cohort_cycle_id = c.id AND a.is_active = 1)))
        AND ((julianday(date(c.end_at), '+1 day') > julianday(?, '-1 day') AND julianday(date(c.end_at)) < julianday(?, '+1 day'))
          OR (julianday(date(w.unlock_at), '+1 day') > julianday(?, '-1 day') AND julianday(date(w.unlock_at)) < julianday(?, '+1 day'))
          OR (julianday(date(w.deadline_at), '+1 day') > julianday(?, '-1 day') AND julianday(date(w.deadline_at)) < julianday(?, '+1 day')))
      ORDER BY c.id, w.week_number`,
  ).bind(userId, from, to, from, to, from, to).all<Row>());
  const events = new Map<string, SourceEvent>();
  const add = (r: Row, suffix: string, title: string, value: unknown) => {
    if (!value) return;
    const uid = `cycle-${r.id}-${suffix}`;
    const event = deadline(base('cohort_date', Number(r.id), uid, title), cohortDay(String(value)));
    if (Date.parse(`${event.end_at}T00:00:00Z`) > Date.parse(from) && Date.parse(`${event.start_at}T00:00:00Z`) < Date.parse(to)) events.set(uid, event);
  };
  for (const r of rows) {
    const cohort = `${r.year}-${String(r.month).padStart(2, '0')}`;
    add(r, 'end', `Cohort ${cohort} ends`, r.end_at);
    if (r.window_id != null) {
      add(r, `week-${r.week_number}-opens`, `Cohort ${cohort} · Week ${r.week_number} opens`, r.unlock_at);
      add(r, `week-${r.week_number}-due`, `Cohort ${cohort} · Week ${r.week_number} due`, r.deadline_at);
    }
  }
  return [...events.values()].sort((a, b) => a.start_at.localeCompare(b.start_at) || a.id.localeCompare(b.id));
}
