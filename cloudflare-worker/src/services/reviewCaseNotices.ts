/**
 * D10633 part 2 (#10633): the notices of a review case, in the app only.
 *
 * One notice is one row in `review_case_events` under its own key, written in the same batch as its inbox row, so the
 * inbox holds it once however many times the job runs, and "delivered" is recorded only when the row is there.
 *
 *   notice:assigned:<assignment>   you were named                     sent with the request
 *   notice:revision:<n>            a later revision was sent to you   sent with the request, when no reminder will say so
 *   notice:decided:<decision>      to the sender                      sent with the request
 *   reminder:<due>:<window>        one per day-long window            queued by the five-minute sweep
 *
 * The windows are counted from the due instant (`reminderWindow`), so a change of timezone moves none of them. Quiet
 * hours are only ever a test: a reminder found in them writes nothing, and a later sweep queues it again.
 *
 * A notice names no venture, case or evidence, because its text stays in the inbox after the access has gone. Nothing
 * here can move a case: a notice that fails is recorded as failed, and the case waits where it was.
 */
import type { Env } from '../types';
import { effectiveChannels } from './notificationPolicy';
import { ensureInbox, pushInboxRow } from './notify';
import { enqueueJob } from './queue';
import { getUserSettings, isInQuietHours } from './userSettings';
import {
  applyEffect, caseByUid, eventStatement, newCaseUid, reminderKey, reminderWindow, reviewerMaySee, senderMaySee, sourceClosed, stampOf, isoOf, type CaseRow,
} from './reviewCases';

const TYPE = 'review_case';
const CATEGORY = 'review';
/** A notice is tried this many times, then left as failed. */
const MAX_FAILURES = 5;
const PAGE = 200;
const QUEUE_MAX = 500;
/** What the inline deliveries write where a queued one writes its tick. */
const INLINE = 'inline';

export type NoticeJob = { case_uid: string; assignment_uid: string | null; notice_key: string; tick: string };
export type NoticeOutcome = 'delivered' | 'repeated' | 'off' | 'quiet' | 'skipped';

/** Whether this member turned review notices off, and whether it is quiet for them now. */
async function memberRules(env: Env, userId: number, now: Date, must: boolean) {
  let settings: Awaited<ReturnType<typeof getUserSettings>> | null = null;
  try { settings = await getUserSettings(env, userId); } catch (e) {
    // A reminder is never sent on a guess about quiet hours. Another notice goes out, as notify() does.
    if (must) throw e;
    console.warn('[review_cases] settings unreadable', (e as Error)?.message);
  }
  const u = await env.DB.prepare('SELECT notification_prefs FROM users WHERE id = ?').bind(userId).first<{ notification_prefs: string | null }>();
  const parse = (s: unknown) => { try { const v = JSON.parse(String(s || '{}')); return v && typeof v === 'object' ? v : {}; } catch { return {}; } };
  const on = effectiveChannels({ type: TYPE, category: CATEGORY, requested: ['in_app'], eventPrefs: parse(u?.notification_prefs),
    categories: settings ? { email: parse(settings.notif_categories_email), inapp: parse(settings.notif_categories_inapp) } : null }).channels.length > 0;
  return { off: !on, quiet: settings ? isInQuietHours(settings, now) : false };
}

type Notice = { recipient: number; assignmentUid: string | null; revision: number; seen: number; title: string; body: string; reminder: { due: number; window: number } | null };

/** What this key says now, or null when it no longer applies: reassigned, decided, closed, moved on, or access ended. */
async function noticeNow(env: Env, row: CaseRow, key: string, assignmentUid: string | null, now: Date): Promise<Notice | null> {
  const what = row.kind === 'shortlist' ? 'shortlist' : 'diligence request';
  const decided = /^notice:decided:([a-f0-9]{32})$/.exec(key);
  if (decided) {
    // The accept itself closes a diligence request, so only the sender's own access is asked here.
    const d = await env.DB.prepare('SELECT revision, kind FROM review_case_decisions WHERE uid = ? AND case_id = ?').bind(decided[1], row.id).first<{ revision: number; kind: string }>();
    if (!d || !(await senderMaySee(env, row))) return null;
    return { recipient: row.sender_user_id, assignmentUid: null, revision: Number(d.revision), seen: Number(d.revision), reminder: null,
      title: `Your ${row.kind === 'shortlist' ? 'shortlist' : 'diligence answer'} was ${d.kind === 'accept' ? 'accepted' : 'returned'}`,
      body: d.kind === 'accept' ? 'Open the case to see the decision and whether it has taken effect.' : 'Open the case to read the reason. It waits on you now.' };
  }
  if (row.reviewer_user_id == null || row.decision_uid || sourceClosed(row) || (assignmentUid && assignmentUid !== row.assignment_uid) || !(await reviewerMaySee(env, row))) return null;
  const read = await env.DB.prepare("SELECT MAX(revision) AS n FROM review_case_events WHERE case_id = ? AND assignment_id = ? AND kind = 'read'").bind(row.id, row.assignment_id).first<{ n: number | null }>();
  const seen = Math.max(Number(row.sent_revision), Number(read?.n ?? 0));
  const about = { recipient: row.reviewer_user_id, assignmentUid: row.assignment_uid, revision: row.revision, seen, reminder: null };
  if (key === `notice:assigned:${row.assignment_uid}`) return { ...about, title: `A ${what} is waiting for your review`, body: 'Open the case to accept it, return it or reassign it.' };
  if (key === `notice:revision:${row.revision}`) return row.revision > Number(row.sent_revision) ? { ...about, title: 'A review changed since you last opened it', body: 'Open the case to see what changed.' } : null;
  const reminder = /^reminder:(\d+):(\d+)$/.exec(key);
  if (!reminder || row.reminder_policy !== 'daily' || !row.due_at) return null;
  const due = Date.parse(isoOf(row.due_at)!), window = reminderWindow(due, now.getTime());
  if (key !== reminderKey(due, window)) return null;
  return { ...about, reminder: { due: due / 1000, window }, title: now.getTime() > due ? 'A review waiting on you is overdue' : 'A review waiting on you is due soon',
    body: row.revision > seen ? 'It changed since you last opened it. Open the case to see what changed.' : 'Open the case to accept it, return it or reassign it.' };
}

/** The delivery record of a notice to the live reviewer. Every condition is tested again in the statement that claims the key. */
const claimForReviewer = (env: Env, uid: string, row: CaseRow, key: string, n: Notice, kind: string, detail: string, now: string) => env.DB.prepare(`INSERT INTO review_case_events
      (uid, case_id, assignment_id, revision, kind, event_key, recipient_user_id, correlation_id, detail, occurred_at)
    SELECT ?, c.id, a.id, r.revision, ?, ?, a.reviewer_user_id, c.correlation_id, ?, ?
      FROM review_cases c
      JOIN projects g ON g.id = c.project_id AND g.deleted_at IS NULL
      JOIN review_case_assignments a ON a.case_id = c.id AND a.uid = ? AND a.ended_at IS NULL
      JOIN review_case_revisions r ON r.case_id = c.id AND r.revision = (SELECT MAX(x.revision) FROM review_case_revisions x WHERE x.case_id = c.id)
     WHERE c.id = ? AND NOT EXISTS (SELECT 1 FROM review_case_decisions d WHERE d.case_id = c.id AND d.revision = r.revision)
       AND (c.kind = 'diligence' OR EXISTS (SELECT 1 FROM research_projects p JOIN research_studies s ON s.project_id = p.id
             WHERE p.id = c.research_project_id AND p.status <> 'archived' AND s.venture_project_id = c.project_id))
       AND (c.kind = 'shortlist' OR EXISTS (SELECT 1 FROM dd_requests q WHERE q.id = c.dd_request_id AND q.state = 'requested' AND q.withdrawn_at IS NULL))
       AND (? = 0 OR (r.reminder_policy = 'daily' AND unixepoch(r.due_at) = ? AND unixepoch(?) >= unixepoch(r.due_at) - 86400
             AND NOT EXISTS (SELECT 1 FROM review_case_events e WHERE e.case_id = c.id AND e.kind = 'delivered' AND e.recipient_user_id = a.reviewer_user_id
                   AND unixepoch(e.occurred_at) > unixepoch(?) - 72000)))
    ON CONFLICT (case_id, event_key) DO NOTHING`)
  .bind(uid, kind, key, detail, now, n.assignmentUid, row.id, n.reminder ? 1 : 0, n.reminder?.due ?? 0, now, now);

/** Delivers one notice, once. Throws only when the store failed; that failure is recorded first. */
export async function deliverNotice(env: Env, a: { caseUid: string; noticeKey: string; assignmentUid?: string | null; tick?: string | null }, now: Date): Promise<NoticeOutcome> {
  const row = await caseByUid(env, a.caseUid);
  const n = row ? await noticeNow(env, row, a.noticeKey, a.assignmentUid ?? null, now) : null;
  if (!row || !n) return 'skipped';
  const at = stampOf(now), uid = newCaseUid(), tick = a.tick ?? INLINE;
  const event = { caseUid: row.uid, assignmentUid: n.assignmentUid, revision: n.revision, actor: null, recipient: n.recipient, at };
  const had = await env.DB.prepare('SELECT kind, detail FROM review_case_events WHERE case_id = ? AND event_key = ?').bind(row.id, a.noticeKey).first<{ kind: string; detail: string | null }>();
  if (had) return repeated(env, a.noticeKey, had, event, tick);
  const rules = await memberRules(env, n.recipient, now, !!n.reminder);
  if (n.reminder && rules.quiet) return 'quiet';
  const claim = (kind: string, detail: string) => (n.assignmentUid ? claimForReviewer(env, uid, row, a.noticeKey, n, kind, detail, at)
    : eventStatement(env, { ...event, uid, kind, key: a.noticeKey, detail }));
  if (rules.off) return (await claim('delivery_failed', 'notifications_off').run()).meta.changes ? 'off' : 'skipped';
  const link = `/inbox?case=${row.uid}&rev=${n.seen}`;
  let results: D1Result[];
  try {
    if (!(await ensureInbox(env))) throw new Error('inbox_not_ready');
    results = await env.DB.batch([
      claim('delivered', tick),
      env.DB.prepare(`INSERT INTO notifications_inbox (user_id, type, title, body, link, payload, channel, category, severity, cta_url, created_at)
          SELECT e.recipient_user_id, ?, ?, ?, ?, ?, 'in_app', ?, 'info', ?, ? FROM review_case_events e WHERE e.uid = ?`)
        .bind(TYPE, n.title, n.body, link, JSON.stringify({ case_uid: row.uid, revision: n.revision, correlation_id: row.correlation_id, notice: a.noticeKey }), CATEGORY, link, at, uid),
    ]);
  } catch (e) {
    await eventStatement(env, { ...event, kind: 'delivery_failed', key: `failed:${a.noticeKey}:${uid}`, detail: 'store_error' }).run().catch(() => null);
    throw e;
  }
  if (!results[0].meta.changes) {
    const now2 = await env.DB.prepare('SELECT kind, detail FROM review_case_events WHERE case_id = ? AND event_key = ?').bind(row.id, a.noticeKey).first<{ kind: string; detail: string | null }>();
    return now2 ? repeated(env, a.noticeKey, now2, event, tick) : 'skipped';
  }
  if (!rules.quiet) await pushInboxRow(env, { id: Number(results[1].meta.last_row_id) || null, userId: n.recipient, type: TYPE, title: n.title, body: n.body, link });
  return 'delivered';
}

/** The same queued message arriving twice is counted. A different one that came late is not a second delivery. */
async function repeated(env: Env, key: string, had: { kind: string; detail: string | null }, event: Omit<Parameters<typeof eventStatement>[1], 'kind' | 'key'>, tick: string): Promise<NoticeOutcome> {
  if (had.kind !== 'delivered' || tick === INLINE || had.detail !== tick) return 'skipped';
  await eventStatement(env, { ...event, kind: 'delivery_repeated', key: `repeat:${key}:${newCaseUid()}` }).run();
  return 'repeated';
}

/** The queue's handler. A throw makes the queue try again. */
export async function runReviewNoticeJob(env: Env, job: Partial<NoticeJob> | null | undefined, now: Date = new Date()): Promise<NoticeOutcome> {
  if (typeof job?.case_uid !== 'string' || typeof job.notice_key !== 'string' || typeof job.tick !== 'string') throw new Error('review_notice_job_invalid');
  return deliverNotice(env, { caseUid: job.case_uid, noticeKey: job.notice_key, assignmentUid: job.assignment_uid ?? null, tick: job.tick }, now);
}

type DueRow = { id: number; uid: string; assignment_uid: string; reviewer_user_id: number; due: number; window: number };
/**
 * The reminders that could go out now: daily policy, live and allowed reviewer, undecided, open source, this window
 * not used, and no notice to them in the past 20 hours. Oldest due first, one page after `after`.
 */
const dueReminders = (env: Env, now: string, after: { due: number; id: number }) => env.DB.prepare(`SELECT c.id, c.uid, a.uid AS assignment_uid, a.reviewer_user_id, unixepoch(r.due_at) AS due,
      (unixepoch(?) - unixepoch(r.due_at) + 86400) / 86400 AS window
    FROM review_case_revisions r
    JOIN review_cases c ON c.id = r.case_id
    JOIN projects g ON g.id = c.project_id AND g.deleted_at IS NULL
    JOIN review_case_assignments a ON a.case_id = c.id AND a.ended_at IS NULL
    JOIN users u ON u.id = a.reviewer_user_id AND u.is_active = 1 AND u.role <> 'admin'
   WHERE r.due_at IS NOT NULL AND r.reminder_policy = 'daily' AND unixepoch(?) >= unixepoch(r.due_at) - 86400
     AND r.revision = (SELECT MAX(x.revision) FROM review_case_revisions x WHERE x.case_id = c.id)
     AND NOT EXISTS (SELECT 1 FROM review_case_decisions d WHERE d.case_id = c.id AND d.revision = r.revision)
     AND (EXISTS (SELECT 1 FROM project_members m WHERE m.project_id = g.id AND m.user_id = u.id AND m.status = 'accepted' AND m.role IN ('owner', 'cofounder')
            AND (c.kind = 'shortlist' OR m.role = 'cofounder'))
          OR (c.kind = 'shortlist' AND u.founder_id IS NOT NULL AND u.founder_id = g.founder_id))
     AND (c.kind = 'diligence' OR EXISTS (SELECT 1 FROM research_projects p JOIN research_studies s ON s.project_id = p.id
            WHERE p.id = c.research_project_id AND p.status <> 'archived' AND s.venture_project_id = c.project_id))
     AND (c.kind = 'shortlist' OR EXISTS (SELECT 1 FROM dd_requests q WHERE q.id = c.dd_request_id AND q.state = 'requested' AND q.withdrawn_at IS NULL))
     AND NOT EXISTS (SELECT 1 FROM review_case_events e WHERE e.case_id = c.id
            AND e.event_key = 'reminder:' || unixepoch(r.due_at) || ':' || ((unixepoch(?) - unixepoch(r.due_at) + 86400) / 86400))
     AND NOT EXISTS (SELECT 1 FROM review_case_events e WHERE e.case_id = c.id AND e.kind = 'delivered' AND e.recipient_user_id = a.reviewer_user_id
            AND unixepoch(e.occurred_at) > unixepoch(?) - 72000)
     AND (SELECT COUNT(*) FROM review_case_events e WHERE e.case_id = c.id AND e.kind = 'delivery_failed'
            AND instr(e.event_key, 'failed:reminder:' || unixepoch(r.due_at) || ':' || ((unixepoch(?) - unixepoch(r.due_at) + 86400) / 86400) || ':') = 1) < ?
     AND (unixepoch(r.due_at) > ? OR (unixepoch(r.due_at) = ? AND c.id > ?))
   ORDER BY unixepoch(r.due_at), c.id LIMIT ?`)
  .bind(now, now, now, now, now, MAX_FAILURES, after.due, after.due, after.id, PAGE).all<DueRow>();

/**
 * The notices a request should have sent and did not, two minutes to seven days old: named, sent a later revision that
 * no reminder will mention, or decided. A notice the member turned off holds its own key, so it is not here.
 */
const missingNotices = (env: Env, now: string) => env.DB.prepare(`SELECT n.uid, n.assignment_uid, n.notice_key FROM (
      SELECT c.id, c.uid, a.uid AS assignment_uid, 'notice:assigned:' || a.uid AS notice_key, a.assigned_at AS since
        FROM review_case_assignments a JOIN review_cases c ON c.id = a.case_id
       WHERE a.ended_at IS NULL AND NOT EXISTS (SELECT 1 FROM review_case_decisions d WHERE d.case_id = c.id AND d.revision = (SELECT MAX(x.revision) FROM review_case_revisions x WHERE x.case_id = c.id))
      UNION ALL
      SELECT c.id, c.uid, a.uid, 'notice:revision:' || r.revision, r.sent_at
        FROM review_case_revisions r JOIN review_cases c ON c.id = r.case_id JOIN review_case_assignments a ON a.case_id = c.id AND a.ended_at IS NULL AND a.revision < r.revision
       WHERE r.revision = (SELECT MAX(x.revision) FROM review_case_revisions x WHERE x.case_id = c.id)
         AND NOT EXISTS (SELECT 1 FROM review_case_decisions d WHERE d.case_id = c.id AND d.revision = r.revision)
         AND (r.due_at IS NULL OR EXISTS (SELECT 1 FROM review_case_decisions d WHERE d.case_id = c.id AND d.revision = r.revision - 1))
      UNION ALL
      SELECT c.id, c.uid, NULL, 'notice:decided:' || d.uid, d.decided_at FROM review_case_decisions d JOIN review_cases c ON c.id = d.case_id
    ) n
   WHERE unixepoch(n.since) <= unixepoch(?) - 120 AND unixepoch(n.since) > unixepoch(?) - 604800
     AND NOT EXISTS (SELECT 1 FROM review_case_events e WHERE e.case_id = n.id AND e.event_key = n.notice_key)
     AND (SELECT COUNT(*) FROM review_case_events e WHERE e.case_id = n.id AND e.kind = 'delivery_failed' AND instr(e.event_key, 'failed:' || n.notice_key || ':') = 1) < ?
   ORDER BY n.since DESC LIMIT ?`).bind(now, now, MAX_FAILURES, PAGE).all<{ uid: string; assignment_uid: string | null; notice_key: string }>();

/** Every five minutes: queue the reminders that are due and the notices that are missing, and finish a decision whose effect never ran. */
export async function sweepReviewCases(env: Env, now: Date): Promise<{ queued: number; effects: number; failed: number }> {
  const at = stampOf(now), tick = at.slice(0, 16);
  let queued = 0, effects = 0, failed = 0;
  const unapplied = await env.DB.prepare(`SELECT d.uid FROM review_case_decisions d WHERE unixepoch(d.decided_at) <= unixepoch(?) - 120
      AND d.revision = (SELECT MAX(x.revision) FROM review_case_revisions x WHERE x.case_id = d.case_id)
      AND NOT EXISTS (SELECT 1 FROM review_case_events e WHERE e.case_id = d.case_id AND e.kind IN ('effect_confirmed', 'effect_failed') AND instr(e.event_key, d.uid) > 0)
    ORDER BY d.id LIMIT 50`).bind(at).all<{ uid: string }>();
  for (const d of unapplied.results ?? []) {
    try { await applyEffect(env, d.uid, now); effects += 1; } catch (e) { failed += 1; console.error('[review_cases] effect sweep failed', (e as Error)?.message); }
  }
  const queue = async (jobs: Array<Omit<NoticeJob, 'tick'>>) => {
    for (let i = 0; i < jobs.length; i += 25) {
      const sent = await Promise.allSettled(jobs.slice(i, i + 25).map((j) => enqueueJob(env, 'review_notice', { ...j, tick }, { idempotency_key: `review-notice:${j.case_uid}:${j.notice_key}:${tick}` })));
      for (const s of sent) if (s.status === 'fulfilled') queued += 1; else failed += 1;
    }
  };
  await queue(((await missingNotices(env, at)).results ?? []).map((n) => ({ case_uid: n.uid, assignment_uid: n.assignment_uid, notice_key: n.notice_key })));
  // Someone in quiet hours holds no place in the queue: the pages go on past them.
  const quiet = new Map<number, boolean>();
  let after = { due: 0, id: 0 }, reminders = 0;
  while (reminders < QUEUE_MAX) {
    const page = (await dueReminders(env, at, after)).results ?? [];
    const jobs: Array<Omit<NoticeJob, 'tick'>> = [];
    for (const r of page) {
      const who = Number(r.reviewer_user_id);
      if (!quiet.has(who)) {
        try { quiet.set(who, isInQuietHours(await getUserSettings(env, who), now)); } catch (e) { quiet.set(who, true); failed += 1; console.warn('[review_cases] settings unreadable', (e as Error)?.message); }
      }
      if (!quiet.get(who)) jobs.push({ case_uid: r.uid, assignment_uid: r.assignment_uid, notice_key: `reminder:${Number(r.due)}:${Number(r.window)}` });
    }
    await queue(jobs.slice(0, QUEUE_MAX - reminders));
    reminders += jobs.length;
    if (page.length < PAGE) break;
    after = { due: Number(page[page.length - 1].due), id: Number(page[page.length - 1].id) };
  }
  if (failed) console.error(`[review_cases] sweep left ${failed} for the next run`);
  return { queued, effects, failed };
}

/** Sends a notice after a commit. Its failure is recorded for the sweep and never reaches the answer. */
export async function sendNoticeNow(env: Env, a: { caseUid: string; noticeKey: string }, now: Date): Promise<void> {
  try { await deliverNotice(env, a, now); } catch (e) { console.error('[review_cases] notice failed', (e as Error)?.message); }
}
