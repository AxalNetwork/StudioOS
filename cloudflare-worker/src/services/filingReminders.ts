/** D6039: calculate filing reminder dates and find the eligible recipients (venture founders, company admins) for a UTC day. */
import type { Env } from '../types';
import { remindOn } from './growDaily';
import { isIsoDay } from './licenceTerms';
import { notify } from './notify';
import { founderTeam } from './reportingDuties';

type DueFiling = {
  source: 'step' | 'obligation' | 'event'; id: number; project_id: number | null; company_id: number | null;
  company_uid: string | null; pack_item_key: string | null; title: string; due_date: string;
};
export const FILING_REMINDER_LEAD_DAYS = 14;
/** D11263: how many days after the due date a missed due-day reminder is still sent. */
export const FILING_REMINDER_LATE_DAYS = 3;
/** D1614: the company seats that may change a company compliance task are the ones reminded of it. */
const COMPANY_ADMIN_ROLES = ['Owner', 'Admin', 'Founder'];

export function filingReminderDates(dueDate: string | null, leadDays = FILING_REMINDER_LEAD_DAYS): string[] {
  return isIsoDay(dueDate) ? [remindOn(dueDate, leadDays), dueDate] : [];
}

/**
 * D11263: the reminder window a filing is in on `today`, by the day it opened: the lead day until the due date, then
 * the due date itself for `FILING_REMINDER_LATE_DAYS` more. Null outside both. The ledger is keyed by this day and
 * never by the day of the run, so a run that was missed is made up by the next one, once.
 */
export function filingReminderWindow(dueDate: string, today: string, leadDays: number): string | null {
  const [lead, due] = filingReminderDates(dueDate, leadDays);
  if (!due) return null;
  if (today < due) return today >= lead ? lead : null;
  return today <= remindOn(due, -FILING_REMINDER_LATE_DAYS) ? due : null;
}

async function activeIds(env: Env, ids: number[]): Promise<number[]> {
  const active = await env.DB.prepare(
    'SELECT id FROM users WHERE is_active = 1 AND id IN (SELECT value FROM json_each(?)) ORDER BY id',
  ).bind(JSON.stringify(ids)).all<{ id: number }>();
  return (active.results ?? []).map(({ id }) => Number(id));
}

async function companyAdmins(env: Env, companyId: number): Promise<number[]> {
  const rows = await env.DB.prepare(
    `SELECT user_id FROM user_company_links
      WHERE company_id = ? AND (is_primary_admin = 1 OR role_in_company IN (SELECT value FROM json_each(?)))`,
  ).bind(companyId, JSON.stringify(COMPANY_ADMIN_ROLES)).all<{ user_id: number }>();
  return activeIds(env, (rows.results ?? []).map(({ user_id }) => Number(user_id)));
}

/**
 * Select only open records inside a reminder window, collecting each active recipient once per filing and window.
 * Three sources: a venture's formation steps and entity obligations (its founders), and a company's own
 * compliance events with no project (its admins, D6039 part 2). A company event whose pack item key (D6713) is
 * also on a live venture's formation step is that step's reminder, so the event is left out; the pack item
 * claim (`filing_reminder_pack_claims`) holds the same rule if both ever arrive.
 */
export async function filingReminderCandidates(env: Env, today: string, leadDays: number) {
  const earliest = remindOn(today, FILING_REMINDER_LATE_DAYS);
  const latest = remindOn(today, -leadDays);
  const { results } = await env.DB.prepare(
    `SELECT 0 AS rank, 'step' AS source, f.id AS id, p.id AS project_id, NULL AS company_id, NULL AS company_uid,
            f.pack_item_key, f.title, f.due_date
       FROM formation_steps f JOIN projects p ON p.id = f.project_id
      WHERE f.state IN ('todo', 'doing') AND f.due_date BETWEEN ? AND ? AND p.deleted_at IS NULL
      UNION ALL
     SELECT 0 AS rank, 'obligation' AS source, o.id AS id, p.id AS project_id, NULL AS company_id, NULL AS company_uid,
            NULL AS pack_item_key, o.title, o.due_date
       FROM entity_obligations o JOIN projects p ON p.entity_id = o.entity_id
      WHERE o.status = 'open' AND o.due_date BETWEEN ? AND ? AND p.deleted_at IS NULL
      UNION ALL
     SELECT 1 AS rank, 'event' AS source, e.id AS id, NULL AS project_id, e.company_id, c.uid AS company_uid,
            e.pack_item_key, e.title, e.due_date
       FROM compliance_events e JOIN company_profiles c ON c.id = e.company_id
      WHERE e.project_id IS NULL AND e.completion_status = 'pending' AND e.due_date BETWEEN ? AND ?
        AND NOT (e.pack_item_key IS NOT NULL AND EXISTS (
          SELECT 1 FROM formation_steps s JOIN projects sp ON sp.id = s.project_id
           WHERE s.pack_item_key = e.pack_item_key AND sp.deleted_at IS NULL))
      ORDER BY rank, project_id, company_id, source, id`,
  ).bind(earliest, latest, earliest, latest, earliest, latest).all<DueFiling & { rank: number }>();
  const teams = new Map<string, number[]>();
  const seen = new Set<string>();
  const candidates: Array<DueFiling & { userId: number; reminderDate: string }> = [];
  for (const filing of results ?? []) {
    const reminderDate = filingReminderWindow(filing.due_date, today, leadDays);
    if (!reminderDate) continue;
    const teamKey = filing.source === 'event' ? `company:${filing.company_id}` : `project:${filing.project_id}`;
    let team = teams.get(teamKey);
    if (!team) {
      team = filing.source === 'event'
        ? await companyAdmins(env, Number(filing.company_id))
        : await activeIds(env, await founderTeam(env, Number(filing.project_id)));
      teams.set(teamKey, team);
    }
    for (const userId of team) {
      const key = `${filing.source}:${filing.id}:${userId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      candidates.push({ ...filing, userId, reminderDate });
    }
  }
  return candidates;
}

function reminderLink(filing: DueFiling): string {
  return filing.source === 'event'
    ? `/account/companies/${encodeURIComponent(String(filing.company_uid))}/settings/compliance`
    : `/build/company-creation/${filing.source}-${filing.id}?project_id=${filing.project_id}`;
}

/**
 * The source row's ledger claim, in one batch after the pack item claim when the filing has a key. The ledger
 * row is written only while the pack claim names this source row, so a claim won by the other source (or a
 * rerun's existing rows) leaves nothing new and nothing is sent.
 *
 * D11263: a ledger row with no `sent_at` is a delivery that failed. A run on a later day claims it again by
 * moving `attempted_on` to that day; a second run on the same day changes nothing.
 */
function claimStatements(env: Env, filing: DueFiling & { userId: number; reminderDate: string }, today: string): D1PreparedStatement[] {
  const when = [filing.userId, filing.due_date, filing.reminderDate] as const;
  // Obligations carry no pack item key; a step or event without one claims only its own ledger row.
  const key = filing.source === 'obligation' ? null : filing.pack_item_key;
  const owns = [key, key, ...when, filing.source, filing.id] as const;
  const ledger = filing.source === 'event'
    ? env.DB.prepare(
      `INSERT INTO filing_reminder_event_deliveries (event_id, user_id, due_date, reminder_date, company_id, pack_item_key, attempted_on)
       SELECT ?, ?, ?, ?, ?, ?, ?
        WHERE ? IS NULL OR EXISTS (SELECT 1 FROM filing_reminder_pack_claims WHERE pack_item_key = ? AND user_id = ?
          AND due_date = ? AND reminder_date = ? AND source = ? AND filing_id = ?)
       ON CONFLICT DO UPDATE SET attempted_on = excluded.attempted_on
         WHERE sent_at IS NULL AND (attempted_on IS NULL OR attempted_on < excluded.attempted_on)`,
    ).bind(filing.id, ...when, filing.company_id, key, today, ...owns)
    : env.DB.prepare(
      `INSERT INTO filing_reminder_deliveries (source, filing_id, user_id, due_date, reminder_date, project_id, attempted_on)
       SELECT ?, ?, ?, ?, ?, ?, ?
        WHERE ? IS NULL OR EXISTS (SELECT 1 FROM filing_reminder_pack_claims WHERE pack_item_key = ? AND user_id = ?
          AND due_date = ? AND reminder_date = ? AND source = ? AND filing_id = ?)
       ON CONFLICT DO UPDATE SET attempted_on = excluded.attempted_on
         WHERE sent_at IS NULL AND (attempted_on IS NULL OR attempted_on < excluded.attempted_on)`,
    ).bind(filing.source, filing.id, ...when, filing.project_id, today, ...owns);
  if (key == null) return [ledger];
  return [env.DB.prepare(
    `INSERT OR IGNORE INTO filing_reminder_pack_claims (pack_item_key, user_id, due_date, reminder_date, source, filing_id)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).bind(key, ...when, filing.source, filing.id), ledger];
}

/** What the reminder says about the due date, on the day it is sent. */
function dueWords(due: string, today: string): { title: string; body: string } {
  const days = Math.round((Date.parse(`${due}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
  if (days < 0) return { title: `was due ${due}`, body: `This filing was due ${days === -1 ? 'yesterday' : `${-days} days ago`} and is still open.` };
  return { title: `is due ${due}`, body: days === 0 ? 'This filing is due today.' : `This filing is due in ${days === 1 ? '1 day' : `${days} days`}.` };
}

/** The scheduler supplies the approved lead time. Claim each recipient before invoking notify. */
export async function sendFilingReminders(env: Env, today: string, leadDays = FILING_REMINDER_LEAD_DAYS, deliver = notify): Promise<number> {
  let sent = 0;
  for (const filing of await filingReminderCandidates(env, today, leadDays)) {
    const results = await env.DB.batch(claimStatements(env, filing, today));
    if (!results.at(-1)?.meta?.changes) continue;
    const words = dueWords(filing.due_date, today);
    const notification = await deliver(env, {
      userId: filing.userId,
      type: 'filing_reminder',
      title: `${filing.title} ${words.title}`,
      body: words.body,
      link: reminderLink(filing),
      channels: ['in_app'],
      category: 'compliance',
    });
    if (notification == null) continue;
    const when = [filing.userId, filing.due_date, filing.reminderDate] as const;
    await (filing.source === 'event'
      ? env.DB.prepare(
        `UPDATE filing_reminder_event_deliveries SET sent_at = CURRENT_TIMESTAMP
          WHERE event_id = ? AND user_id = ? AND due_date = ? AND reminder_date = ?`,
      ).bind(filing.id, ...when)
      : env.DB.prepare(
        `UPDATE filing_reminder_deliveries SET sent_at = CURRENT_TIMESTAMP
          WHERE source = ? AND filing_id = ? AND user_id = ? AND due_date = ? AND reminder_date = ?`,
      ).bind(filing.source, filing.id, ...when)).run();
    sent += 1;
  }
  return sent;
}

export async function filingReminderHistory(env: Env, projectId: number, source: DueFiling['source'], id: number) {
  const { results } = await env.DB.prepare(
    `SELECT due_date, reminder_date, MAX(sent_at) AS sent_at
       FROM filing_reminder_deliveries
      WHERE project_id = ? AND source = ? AND filing_id = ? AND sent_at IS NOT NULL
      GROUP BY due_date, reminder_date ORDER BY sent_at`,
  ).bind(projectId, source, id).all<{ due_date: string; reminder_date: string; sent_at: string }>();
  return results ?? [];
}
