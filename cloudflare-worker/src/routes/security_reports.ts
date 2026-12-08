/**
 * D1075 (#2967) — Help's "Security" category: a member reports a security
 * issue in the app, and only HQ's Super Admins and the member read it
 * (`services/securityReports.ts` says why it is not a ticket row).
 *
 * `securityReports`, mounted at /api/help/security-reports (signed in):
 *   POST /      { affected, what_happened, how_to_reproduce? }
 *               files one; five per member per 24 hours; HQ only (a branch
 *               refuses with the other ways to report)
 *   GET  /mine  the member's own reports and where each stands
 *
 * `adminSecurityReports`, mounted at /api/admin/security/reports:
 *   GET   /?status=   every report, oldest open first (requireSuperAdmin)
 *   PATCH /:uid { status }   moves it on (requireSuperAdminWriteBar, audited
 *                     by uid and status, never its words)
 * D9823 adds audited severity and HQ note writes, a report's Events read,
 * and the authenticated reporter's private note and rolling count on /mine.
 */
import { Hono } from 'hono';
import type { Context } from 'hono';
import type { Env } from '../types';
import { requireAuth, requireSuperAdmin, requireSuperAdminWriteBar } from '../auth';
import { branchOf } from '../util/branch';
import { readJsonObject } from '../util/jsonBody';
import { refuse } from '../util/refusal';
import { mapError } from './_t13t14t15_helpers';
import { logAdminAction } from '../services/adminAudit';
import {
  HQ_NOTE_MAX, SECURITY_REPORT_EVENTS, SECURITY_REPORT_REFUSALS, type SecurityReportRefusal,
  allReports, fileReport, isSecurityReportSeverity, isSecurityReportStatus, noticeSuperAdmins, parseReport,
  reportEvents, reportsOf, setNote, setSeverity, setStatus,
} from '../services/securityReports';

const refuseReport = (c: Context<{ Bindings: Env }>, code: SecurityReportRefusal, status = 400) =>
  refuse(c, status, { code, message: SECURITY_REPORT_REFUSALS[code], extra: { code } });
const isReportReference = (uid: string) => /^sec_[a-f0-9]{20}$/.test(uid);

export const securityReports = new Hono<{ Bindings: Env }>();

securityReports.post('/', async (c) => {
  try {
    const user = await requireAuth(c);
    if (branchOf(c.env)) return refuseReport(c, 'hq_only', 409);
    const parsed = parseReport(await c.req.json().catch(() => null));
    if (!parsed.ok) return refuseReport(c, parsed.code);
    const out = await fileReport(c.env, user.id, parsed.value);
    if (!out.ok) return refuseReport(c, out.code, 429);
    await noticeSuperAdmins(c.env, out.uid);
    return c.json({
      ok: true, uid: out.uid, status: 'open',
      message: 'Sent privately. Only the security team can read it. Critical reports are acknowledged within 4 business hours.',
    }, 201);
  } catch (e) { return mapError(c, e); }
});

securityReports.get('/mine', async (c) => {
  try {
    const user = await requireAuth(c);
    if (branchOf(c.env)) return refuseReport(c, 'hq_only', 409);
    if (user.support_session) return refuseReport(c, 'support_session_refused', 403);
    return c.json(await reportsOf(c.env, user.id));
  } catch (e) { return mapError(c, e); }
});

export const adminSecurityReports = new Hono<{ Bindings: Env }>();

adminSecurityReports.get('/', async (c) => {
  try {
    await requireSuperAdmin(c);
    const status = c.req.query('status') || null;
    if (status !== null && !isSecurityReportStatus(status)) return refuseReport(c, 'bad_status');
    return c.json(await allReports(c.env, status));
  } catch (e) { return mapError(c, e); }
});

adminSecurityReports.patch('/:uid', async (c) => {
  try {
    const admin = await requireSuperAdminWriteBar(c);
    const raw = await c.req.json().catch(() => null) as Record<string, unknown> | null;
    if (!isSecurityReportStatus(raw?.status)) return refuseReport(c, 'bad_status');
    const uid = c.req.param('uid');
    if (!(await setStatus(c.env, uid, raw.status, admin.id))) return refuseReport(c, 'not_found', 404);
    await logAdminAction(c.env, admin.id, admin.email, SECURITY_REPORT_EVENTS.status, { report: uid, status: raw.status });
    return c.json({ ok: true, uid, status: raw.status });
  } catch (e) { return mapError(c, e); }
});

adminSecurityReports.patch('/:uid/severity', async (c) => {
  try {
    const admin = await requireSuperAdminWriteBar(c);
    const raw = await readJsonObject(c);
    if (raw instanceof Response) return raw;
    if (!isSecurityReportSeverity(raw.severity)) return refuseReport(c, 'bad_severity');
    const uid = c.req.param('uid');
    if (!isReportReference(uid) || !await setSeverity(c.env, uid, raw.severity, admin)) return refuseReport(c, 'not_found', 404);
    return c.json({ ok: true, uid, severity: raw.severity });
  } catch (e) { return mapError(c, e); }
});

adminSecurityReports.patch('/:uid/note', async (c) => {
  try {
    const admin = await requireSuperAdminWriteBar(c);
    const raw = await readJsonObject(c);
    if (raw instanceof Response) return raw;
    const note = typeof raw.note === 'string' ? raw.note.trim() : '';
    if (!note || note.length > HQ_NOTE_MAX) return refuseReport(c, 'bad_note');
    const uid = c.req.param('uid');
    if (!isReportReference(uid) || !await setNote(c.env, uid, note, admin)) return refuseReport(c, 'not_found', 404);
    return c.json({ ok: true, uid });
  } catch (e) { return mapError(c, e); }
});

adminSecurityReports.get('/:uid/events', async (c) => {
  try {
    await requireSuperAdmin(c);
    const uid = c.req.param('uid');
    if (!isReportReference(uid)) return refuseReport(c, 'not_found', 404);
    const events = await reportEvents(c.env, uid);
    return events ? c.json(events) : refuseReport(c, 'not_found', 404);
  } catch (e) { return mapError(c, e); }
});
