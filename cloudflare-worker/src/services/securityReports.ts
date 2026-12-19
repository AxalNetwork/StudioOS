/**
 * D1075 (#2967) — a member's security report: Help's "Security" category,
 * read by HQ's Super Admins and by the member who sent it, by nobody else.
 *
 * WHY NOT A TICKET ROW. A ticket is mirrored to GitHub issues on a public
 * repository and posted to Slack, every admin reads every ticket, and
 * `tickets.category` has a CHECK naming the eight categories (migration 333).
 * A security report must never reach any of those. It has its own table
 * (migration 584), and `parseTicketCategory` refuses `security` so the ticket
 * route cannot be used to file one by mistake.
 *
 * WHAT IS ENCRYPTED. What happened, how to reproduce it, and the HQ note
 * (`columnCipher.ts`, bound to the report's uid). The page or feature named
 * is plain so HQ's list can show it. Audits keep the reference and action
 * metadata only.
 *
 * HQ ONLY. On a branch the route refuses with the other ways to report
 * (`HQ_ONLY_LINE`): a branch's own administrators would be its readers there.
 */
import type { Env } from '../types';
import { decryptColumn, encryptColumn } from './columnCipher';
import { ensureAdminAuditLogTable } from '../routes/admin';
import { adminAuditStatement, logAdminAction } from './adminAudit';

export const SECURITY_REPORT_STATUSES = ['open', 'acknowledged', 'resolved', 'closed'] as const;
export type SecurityReportStatus = (typeof SECURITY_REPORT_STATUSES)[number];
export const SECURITY_REPORT_SEVERITIES = ['critical', 'high', 'medium', 'low'] as const;
export type SecurityReportSeverity = (typeof SECURITY_REPORT_SEVERITIES)[number];

export const SECURITY_REPORT_EVENTS = {
  status: 'security_report.status_changed',
  severity: 'security_report.severity_changed',
  note: 'security_report.note_recorded',
} as const;

/** At most this many reports from one member in 24 hours. */
export const REPORTS_PER_DAY = 5;
export const HQ_NOTE_MAX = 2000;

export const HQ_ONLY_LINE = 'Report it by email to security@axal.vc, or with a private advisory on our code repository.';

export const SECURITY_REPORT_REFUSALS = {
  affected_required: 'Say what is affected: a page or a feature, up to 200 characters.',
  what_required: 'Describe what happened, up to 5,000 characters.',
  how_too_long: 'How to reproduce it is at most 5,000 characters.',
  too_many: `You have sent ${REPORTS_PER_DAY} reports in the last 24 hours. Email security@axal.vc for anything more.`,
  hq_only: `Security reports go to Axal VC HQ. ${HQ_ONLY_LINE}`,
  support_session_refused: 'Use your own sign-in to read your private security reports.',
  bad_status: `status must be one of ${SECURITY_REPORT_STATUSES.join(', ')}.`,
  bad_severity: 'Choose a severity of critical, high, medium or low.',
  bad_note: `Write an HQ note of 1 to ${HQ_NOTE_MAX.toLocaleString('en-US')} characters.`,
  not_found: 'There is no such report.',
} as const;
export type SecurityReportRefusal = keyof typeof SECURITY_REPORT_REFUSALS;

const TABLE = 'security_reports';
const COUNT_RECENT = `SELECT COUNT(*) AS n FROM security_reports WHERE user_id = ?
  AND datetime(created_at) > datetime('now', '-1 day') AND datetime(created_at) <= datetime('now')`;

export function isSecurityReportStatus(value: unknown): value is SecurityReportStatus {
  return typeof value === 'string' && (SECURITY_REPORT_STATUSES as readonly string[]).includes(value);
}

export function isSecurityReportSeverity(value: unknown): value is SecurityReportSeverity {
  return typeof value === 'string' && (SECURITY_REPORT_SEVERITIES as readonly string[]).includes(value);
}

export function parseReport(raw: unknown):
  { ok: true; value: { affected: string; what: string; how: string | null } } | { ok: false; code: SecurityReportRefusal } {
  const b = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const affected = typeof b.affected === 'string' ? b.affected.trim() : '';
  if (!affected || affected.length > 200) return { ok: false, code: 'affected_required' };
  const what = typeof b.what_happened === 'string' ? b.what_happened.trim() : '';
  if (!what || what.length > 5000) return { ok: false, code: 'what_required' };
  const how = typeof b.how_to_reproduce === 'string' ? b.how_to_reproduce.trim() : '';
  if (how.length > 5000) return { ok: false, code: 'how_too_long' };
  return { ok: true, value: { affected, what, how: how || null } };
}

/** Files one report. Refuses past the daily cap. */
export async function fileReport(env: Env, userId: number, r: { affected: string; what: string; how: string | null }):
  Promise<{ ok: true; uid: string } | { ok: false; code: 'too_many' }> {
  const recent = await env.DB.prepare(COUNT_RECENT).bind(userId).first<{ n: number }>();
  if (Number(recent?.n ?? 0) >= REPORTS_PER_DAY) return { ok: false, code: 'too_many' };
  const uid = `sec_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
  const what = await encryptColumn(env, TABLE, 'what', uid, r.what);
  const how = r.how ? await encryptColumn(env, TABLE, 'how', uid, r.how) : null;
  // Count and insert in one statement as well, so concurrent submissions share the cap.
  // This literal subquery uses the same UTC bounds as COUNT_RECENT.
  const inserted = await env.DB.prepare(
    `INSERT INTO security_reports (uid, user_id, affected, what_enc, how_enc)
     SELECT ?, ?, ?, ?, ? WHERE (
       SELECT COUNT(*) FROM security_reports WHERE user_id = ?
         AND datetime(created_at) > datetime('now', '-1 day') AND datetime(created_at) <= datetime('now')
     ) < ?`,
  ).bind(uid, userId, r.affected, what, how, userId, REPORTS_PER_DAY).run();
  if (inserted.meta.changes !== 1) return { ok: false, code: 'too_many' };
  return { ok: true, uid };
}

type Row = {
  uid: string; user_id: number; affected: string; what_enc: string; how_enc: string | null; status: SecurityReportStatus;
  severity: SecurityReportSeverity | null;
  created_at: string; updated_at: string; acknowledged_at: string | null; resolved_at: string | null;
};

async function shaped(env: Env, r: Row) {
  const what = await decryptColumn(env, TABLE, 'what', r.uid, r.what_enc);
  const how = r.how_enc ? await decryptColumn(env, TABLE, 'how', r.uid, r.how_enc) : null;
  return {
    uid: r.uid, affected: r.affected, status: r.status, severity: r.severity,
    // A row the key cannot open says so; it is never shown as empty.
    what_happened: what, how_to_reproduce: r.how_enc ? how : null,
    unreadable: what === null || (!!r.how_enc && how === null),
    created_at: r.created_at, updated_at: r.updated_at, acknowledged_at: r.acknowledged_at, resolved_at: r.resolved_at,
  };
}

/** The member's own reports, newest first, and the same count used by filing. */
export async function reportsOf(env: Env, userId: number) {
  const [{ results }, recent] = await Promise.all([
    env.DB.prepare(
      `SELECT uid, user_id, affected, what_enc, how_enc, status, severity, created_at, updated_at, acknowledged_at, resolved_at,
              hq_note_enc, hq_note_at
         FROM security_reports WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 100`,
    ).bind(userId).all<Row & { hq_note_enc: string | null; hq_note_at: string | null }>(),
    env.DB.prepare(COUNT_RECENT).bind(userId).first<{ n: number }>(),
  ]);
  if (!recent) throw new Error('D1_ERROR: security report submission count unavailable');
  const items = await Promise.all(results.map(async (r) => {
    const hqNote = r.hq_note_enc === null ? null : await decryptColumn(env, TABLE, 'hq_note', r.uid, r.hq_note_enc);
    return { ...await shaped(env, r), hq_note: hqNote, hq_note_at: r.hq_note_at, hq_note_unreadable: r.hq_note_enc !== null && hqNote === null };
  }));
  return { items, submitted_last_24h: recent.n, submission_limit: REPORTS_PER_DAY };
}

/** Every report, for HQ's Super Admins: oldest open first, at most 500. */
export async function allReports(env: Env, status: SecurityReportStatus | null) {
  const rows = (await env.DB.prepare(
    `SELECT r.uid, r.user_id, r.affected, r.what_enc, r.how_enc, r.status, r.severity, r.created_at, r.updated_at, r.acknowledged_at, r.resolved_at,
            u.name AS reporter_name, u.email AS reporter_email, answerer.name AS answered_by
       FROM security_reports r LEFT JOIN users u ON u.id = r.user_id LEFT JOIN users answerer ON answerer.id = r.answered_by
      WHERE (? IS NULL OR r.status = ?)
      ORDER BY CASE r.status WHEN 'open' THEN 0 WHEN 'acknowledged' THEN 1 ELSE 2 END, r.created_at, r.id LIMIT 501`,
  ).bind(status, status).all<Row & { reporter_name: string | null; reporter_email: string | null; answered_by: string | null }>()).results || [];
  return {
    items: await Promise.all(rows.slice(0, 500).map(async (r) => ({
      ...await shaped(env, r),
      reporter: { user_id: r.user_id, name: r.reporter_name, email: r.reporter_email },
      answered_by: r.answered_by,
    }))),
    complete: rows.length <= 500,
  };
}

type ReportAdmin = { id: number; email: string };

/** The report and its governance audit land together. Only the actor receives an activity row. */
async function recordReportChange(env: Env, update: D1PreparedStatement, admin: ReportAdmin, action: string, details: Record<string, unknown>) {
  await ensureAdminAuditLogTable(env);
  const [changed] = await env.DB.batch([
    update,
    adminAuditStatement(env, admin.id, action, details, { onlyIfChanged: true }),
  ]);
  if (changed.meta.changes !== 1) return false;
  await logAdminAction(env, admin.id, admin.email, action, details, { adminAuditAlreadyRecorded: true });
  return true;
}

/**
 * Moves a report to a status, stamping when it was first acknowledged or resolved. The move and its governance
 * audit land in one batch (#9820): an audit that cannot be written leaves the report as it was.
 */
export function setStatus(env: Env, uid: string, status: SecurityReportStatus, admin: ReportAdmin) {
  const update = env.DB.prepare(
    `UPDATE security_reports SET status = ?, updated_at = datetime('now'), answered_by = ?,
            acknowledged_at = CASE WHEN ? != 'open' AND acknowledged_at IS NULL THEN datetime('now') ELSE acknowledged_at END,
            resolved_at = CASE WHEN ? IN ('resolved', 'closed') AND resolved_at IS NULL THEN datetime('now') ELSE resolved_at END
      WHERE uid = ?`,
  ).bind(status, admin.id, status, status, uid);
  return recordReportChange(env, update, admin, SECURITY_REPORT_EVENTS.status, { report: uid, status });
}

export function setSeverity(env: Env, uid: string, severity: SecurityReportSeverity, admin: ReportAdmin) {
  const update = env.DB.prepare(
    `UPDATE security_reports SET severity = ?, updated_at = datetime('now') WHERE uid = ?`,
  ).bind(severity, uid);
  return recordReportChange(env, update, admin, SECURITY_REPORT_EVENTS.severity, { report: uid, severity });
}

export async function setNote(env: Env, uid: string, note: string, admin: ReportAdmin) {
  const encrypted = await encryptColumn(env, TABLE, 'hq_note', uid, note);
  const update = env.DB.prepare(
    `UPDATE security_reports SET hq_note_enc = ?, hq_note_at = datetime('now'), updated_at = datetime('now') WHERE uid = ?`,
  ).bind(encrypted, uid);
  return recordReportChange(env, update, admin, SECURITY_REPORT_EVENTS.note, { report: uid });
}

/** A report's own audit metadata. The journal may contain unrelated and older rows. */
export async function reportEvents(env: Env, uid: string) {
  if (!await env.DB.prepare('SELECT uid FROM security_reports WHERE uid = ?').bind(uid).first()) return null;
  const { results } = await env.DB.prepare(
    `WITH report_events AS (
       SELECT id, admin_user_id, action, exported_at,
              CASE WHEN json_valid(filters_json) THEN filters_json ELSE '{}' END AS details
         FROM admin_audit_log WHERE action IN (?, ?, ?)
     )
     SELECT e.id, e.action, e.exported_at AS at, u.name AS actor_name,
            json_extract(e.details, '$.status') AS status, json_extract(e.details, '$.severity') AS severity
       FROM report_events e LEFT JOIN users u ON u.id = e.admin_user_id
      WHERE json_extract(e.details, '$.report') = ? ORDER BY e.id DESC LIMIT 101`,
  ).bind(SECURITY_REPORT_EVENTS.status, SECURITY_REPORT_EVENTS.severity, SECURITY_REPORT_EVENTS.note, uid)
    .all<{ id: number; action: string; at: string; actor_name: string | null; status: unknown; severity: unknown }>();
  return {
    items: results.slice(0, 100).map((r) => ({
      ...r,
      status: r.action === SECURITY_REPORT_EVENTS.status && isSecurityReportStatus(r.status) ? r.status : null,
      severity: r.action === SECURITY_REPORT_EVENTS.severity && isSecurityReportSeverity(r.severity) ? r.severity : null,
    })),
    complete: results.length <= 100,
  };
}

/** Tells each HQ Super Admin, in the bell, that a report came in: no words from it. */
export async function noticeSuperAdmins(env: Env, uid: string): Promise<number> {
  try {
    const admins = (await env.DB.prepare('SELECT user_id FROM super_admins').all<{ user_id: number }>()).results || [];
    for (const a of admins) {
      await env.DB.prepare(
        `INSERT INTO notifications (user_id, kind, dedupe_key, title, body, link) VALUES (?, 'security_report', ?, ?, ?, ?)`,
      ).bind(a.user_id, `security_report:${uid}`, 'A security report came in', 'Open it in HQ › Security › Reports.', '/admin/security/reports').run();
    }
    return admins.length;
  } catch {
    console.warn('[security-reports] bell notice failed');
    return 0;
  }
}
