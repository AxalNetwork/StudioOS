/**
 * D10646 part 3 (#10646) — reporting, correcting and verifying what a perk was worth, under /api/perks.
 *
 * FOUNDER (their own claims only)
 *   GET  /mine/value                      each claim's four figures, and each column's total
 *   POST /mine/:claimUid/usage            what was used to date; an older claim names its venture here { project_id }
 *   POST /mine/:claimUid/corrections      ask to change a verified figure { field, value, reason }
 * REVIEWER (admin)
 *   GET  /admin/use-reports               what waits for review, with what is recorded now and why a report is held
 *   POST /admin/use-reports/:uid/decide   { decision: 'verify' | 'reject', note } — never one's own report
 *
 * The rules are `services/perkUse.ts`. Marking a code redeemed (`routes/perks.ts`) stays the partner's and verifies nothing.
 */
import { Hono, type Context } from 'hono';
import type { Env } from '../types';
import { requireAdmin, requireAuth, requireBranchNotSuspended } from '../auth';
import { logAdminAction } from '../services/adminAudit';
import { notify } from '../services/notify';
import {
  checkCorrection, checkEvidence, checkUsage, claimEligibleCents, claimFigures, columnTotals, MAX_REASON, publicReport,
  type Bad, type ClaimFacts, type Figures, type UseReport,
} from '../services/perkUse';
import { offerPage, offerPageResult } from '../util/offerPages';
import { readJsonObject } from '../util/jsonBody';
import { refuse } from '../util/refusal';
import type { RouteMount } from '../util/routeRegistry';
import { mapError, newUid, nowIso, todayIso } from './_t13t14t15_helpers';
import { claimVenture } from './perks';

const r = new Hono<{ Bindings: Env }>();
type C = Context<{ Bindings: Env }>;

const CLAIMS_SHOWN = 200;

const invalid = (c: C, b: Bad) => refuse(c, 400, { code: 'report_invalid', message: b.message, extra: { field: b.field } });
const WAITING = { code: 'report_waiting', message: 'A report on this claim is already waiting for review. Nothing was sent.' };
const FIGURE_CHANGED = { code: 'figure_changed', message: 'The verified figure changed after you opened it. Read it again before you ask for a correction. Nothing was sent.' };

r.get('/mine/value', async (c) => {
  try {
    const user = await requireAuth(c);
    const claims = (await c.env.DB.prepare(
      `SELECT x.id, x.uid, x.perk_id, x.user_id, x.project_id, x.status, x.created_at, x.usage_ends_on, x.terms_version_id,
              t.cap_cents, t.version AS terms_version, x.claimed_value_kept,
              CASE WHEN x.claimed_value_kept = 1 THEN x.claimed_value_cents ELSE p.value_cents END AS value_cents, p.uid AS perk_uid, p.offer, p.partner_name
         FROM perk_claims x JOIN perks p ON p.id = x.perk_id LEFT JOIN perk_terms_versions t ON t.id = x.terms_version_id
        WHERE x.user_id = ? AND x.status <> 'revoked' ORDER BY x.id DESC LIMIT ?`,
    ).bind(user.id, CLAIMS_SHOWN + 1).all<ClaimFacts & Record<string, any>>()).results || [];
    const shown = claims.slice(0, CLAIMS_SHOWN);
    const reports = (await c.env.DB.prepare(
      `SELECT u.* FROM perk_use_reports u JOIN perk_claims x ON x.id = u.claim_id
        WHERE x.user_id = ? AND x.status <> 'revoked' AND u.status IN ('waiting', 'verified')`,
    ).bind(user.id).all<UseReport>()).results || [];
    const find = (claimId: number, status: string) => reports.find((u) => u.claim_id === claimId && u.status === status) ?? null;
    const figures = shown.map((x) => claimFigures(x, find(x.id, 'verified'), find(x.id, 'waiting')));
    return c.json({
      items: shown.map((x, i) => {
        const verified = find(x.id, 'verified'); const waiting = find(x.id, 'waiting');
        return {
          claim_uid: x.uid, project_id: x.project_id, claimed_at: x.created_at, usage_ends_on: x.usage_ends_on,
          terms_version: x.terms_version ?? null, perk: { uid: x.perk_uid, offer: x.offer, partner_name: x.partner_name },
          // A claim keeps the value it was made with. One made before that was kept can only show the listing's current one.
          value_basis: x.claimed_value_kept === 1 ? 'claim' : 'listing_now', ...figures[i], disputed: waiting?.kind === 'correction',
          verified: verified && publicReport(verified), waiting: waiting && publicReport(waiting),
        };
      }),
      totals: columnTotals(figures), truncated: claims.length > CLAIMS_SHOWN,
    });
  } catch (e) { return mapError(c, e); }
});

/** The caller's own claim with its terms, or null. Someone else's reads as absent. */
const ownClaim = (env: Env, userId: number, uid: string) => env.DB.prepare(
  `SELECT x.id, x.uid, x.perk_id, x.user_id, x.project_id, x.status, x.created_at, x.usage_ends_on, x.terms_version_id, t.cap_cents,
          CASE WHEN x.claimed_value_kept = 1 THEN x.claimed_value_cents ELSE p.value_cents END AS value_cents
     FROM perk_claims x JOIN perks p ON p.id = x.perk_id LEFT JOIN perk_terms_versions t ON t.id = x.terms_version_id
    WHERE x.uid = ? AND x.user_id = ?`,
).bind(uid, userId).first<ClaimFacts>();

const claimMissing = (c: C) => refuse(c, 404, { code: 'claim_not_found', message: 'You have no claim with that id.' });
const revoked = (c: C) => refuse(c, 409, { code: 'claim_revoked', message: 'This claim was revoked, so its use cannot be reported.' });

/** Insert one waiting report if the claim still stands and nothing else is waiting. False when it lost that race. */
async function send(env: Env, o: { claim: ClaimFacts; projectId: number; userId: number; figures: Figures; evidence: string | null; correction?: { id: number; field: string; reason: string } }): Promise<string | null> {
  const uid = newUid(); const f = o.figures; const k = o.correction;
  const res = await env.DB.prepare(
    `INSERT INTO perk_use_reports (uid, claim_id, project_id, kind, corrects_report_id, asked_field, reason, used_cents, used_from, used_to,
            avoided_cents, avoided_unknown, credits_expire_on, expiry_unknown, evidence_url, created_by_user_id, created_at)
     SELECT ?, x.id, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? FROM perk_claims x
      WHERE x.id = ? AND x.status <> 'revoked' AND NOT EXISTS (SELECT 1 FROM perk_use_reports w WHERE w.claim_id = x.id AND w.status = 'waiting')
        AND (? IS NULL OR EXISTS (SELECT 1 FROM perk_use_reports v WHERE v.id = ? AND v.status = 'verified'))`,
  ).bind(uid, o.projectId, k ? 'correction' : 'usage', k?.id ?? null, k?.field ?? null, k?.reason ?? null, f.used_cents, f.used_from, f.used_to,
    f.avoided_cents, f.avoided_unknown, f.credits_expire_on, f.expiry_unknown, o.evidence, o.userId, nowIso(), o.claim.id, k?.id ?? null, k?.id ?? null).run();
  return Number(res.meta?.changes) === 1 ? uid : null;
}

const sent = async (c: C, uid: string) => c.json({
  ok: true, report: publicReport((await c.env.DB.prepare('SELECT * FROM perk_use_reports WHERE uid = ?').bind(uid).first<UseReport>())!),
}, 201);

r.post('/mine/:claimUid/usage', async (c) => {
  try {
    const user = await requireAuth(c);
    await requireBranchNotSuspended(c);
    const claim = await ownClaim(c.env, user.id, c.req.param('claimUid'));
    if (!claim) return claimMissing(c);
    if (claim.status === 'revoked') return revoked(c);
    const b = await readJsonObject(c);
    if (b instanceof Response) return b;
    const named = b.project_id ?? null;
    if (claim.project_id !== null && named !== null && named !== claim.project_id) {
      return refuse(c, 409, { code: 'other_venture', message: 'This claim was made for another of your ventures. Nothing was sent.' });
    }
    const venture = await claimVenture(c.env, user, claim.project_id ?? named);
    if (venture === null) return refuse(c, 400, { code: 'project_required', message: 'Say which venture used this offer (project_id). Nothing was sent.' });
    if (!venture) return refuse(c, 404, { code: 'project_not_found', message: 'Choose one of your ventures.' });
    const checked = checkUsage(b, claim, todayIso());
    if (!checked.ok) return invalid(c, checked);
    const evidence = checkEvidence(b.evidence_url);
    if (!evidence.ok) return invalid(c, evidence);
    const uid = await send(c.env, { claim, projectId: venture.id, userId: user.id, figures: checked.figures, evidence: evidence.url });
    return uid ? await sent(c, uid) : refuse(c, 409, WAITING);
  } catch (e) { return mapError(c, e); }
});

r.post('/mine/:claimUid/corrections', async (c) => {
  try {
    const user = await requireAuth(c);
    await requireBranchNotSuspended(c);
    const claim = await ownClaim(c.env, user.id, c.req.param('claimUid'));
    if (!claim) return claimMissing(c);
    if (claim.status === 'revoked') return revoked(c);
    const b = await readJsonObject(c);
    if (b instanceof Response) return b;
    const verified = await c.env.DB.prepare("SELECT * FROM perk_use_reports WHERE claim_id = ? AND status = 'verified'").bind(claim.id).first<UseReport>();
    if (!verified) return refuse(c, 409, { code: 'nothing_verified', message: 'No figure on this claim is verified yet, so there is nothing to correct.' });
    const venture = await claimVenture(c.env, user, claim.project_id);
    if (!venture) return refuse(c, 404, { code: 'project_not_found', message: 'Choose one of your ventures.' });
    const checked = checkCorrection(b, verified, claim, todayIso());
    if (!checked.ok) return invalid(c, checked);
    const evidence = checkEvidence(b.evidence_url);
    if (!evidence.ok) return invalid(c, evidence);
    const uid = await send(c.env, {
      claim, projectId: venture.id, userId: user.id, figures: checked.figures, evidence: evidence.url,
      correction: { id: verified.id, field: checked.field, reason: checked.reason },
    });
    if (uid) return await sent(c, uid);
    const now = await c.env.DB.prepare('SELECT status FROM perk_use_reports WHERE id = ?').bind(verified.id).first<{ status: string }>();
    return refuse(c, 409, now?.status === 'verified' ? WAITING : FIGURE_CHANGED);
  } catch (e) { return mapError(c, e); }
});

r.get('/admin/use-reports', async (c) => {
  try {
    const admin = await requireAdmin(c);
    const page = offerPage(c.req.query('page'));
    if (!page) return refuse(c, 400, { code: 'bad_page', message: 'Choose a page from 1.' });
    const rows = await c.env.DB.prepare(
      `SELECT u.*, x.uid AS claim_uid, x.status AS claim_status, x.redeemed_at, x.usage_ends_on, t.version AS terms_version, t.cap_cents,
              p.uid AS perk_uid, p.offer, p.partner_name, j.name AS venture_name,
              CASE WHEN x.claimed_value_kept = 1 THEN x.claimed_value_cents ELSE p.value_cents END AS value_cents,
              v.used_cents AS recorded_used, v.avoided_cents AS recorded_avoided, v.avoided_unknown AS recorded_unknown,
              EXISTS (SELECT 1 FROM perk_claims d WHERE d.perk_id = x.perk_id AND d.project_id = u.project_id AND d.id <> x.id AND d.status <> 'revoked') AS duplicate
         FROM perk_use_reports u JOIN perk_claims x ON x.id = u.claim_id JOIN perks p ON p.id = x.perk_id
         LEFT JOIN perk_terms_versions t ON t.id = x.terms_version_id LEFT JOIN projects j ON j.id = u.project_id
         LEFT JOIN perk_use_reports v ON v.claim_id = x.id AND v.status = 'verified'
        WHERE u.status = 'waiting' ORDER BY u.id LIMIT ? OFFSET ?`,
    ).bind(page.limit, page.offset).all<UseReport & Record<string, any>>();
    return c.json(offerPageResult((rows.results || []).map((u) => ({
      ...publicReport(u), venture: { id: u.project_id, name: u.venture_name ?? null },
      perk: { uid: u.perk_uid, offer: u.offer, partner_name: u.partner_name },
      claim: { uid: u.claim_uid, status: u.claim_status, redeemed_at: u.redeemed_at, usage_ends_on: u.usage_ends_on, terms_version: u.terms_version ?? null },
      eligible_cents: claimEligibleCents({ cap_cents: u.cap_cents, value_cents: u.value_cents }),
      recorded: u.recorded_used === null ? null : { used_cents: u.recorded_used, avoided_cents: u.recorded_avoided, avoided_unknown: u.recorded_unknown === 1 },
      state: Number(u.duplicate) ? 'duplicate' : u.kind === 'correction' ? 'disputed' : u.avoided_unknown ? 'unknown_cost' : 'waiting',
      can_decide: u.created_by_user_id !== admin.id,
    })), page));
  } catch (e) { return mapError(c, e); }
});

const DECIDED = { code: 'not_open', message: 'Someone already decided this report. Nothing was changed.' };
const DUPLICATE = { code: 'duplicate_redemption', message: 'This venture has another claim of the same offer, and it is given once per venture. Reject this report. Nothing was changed.' };

r.post('/admin/use-reports/:uid/decide', async (c) => {
  try {
    const admin = await requireAdmin(c);
    await requireBranchNotSuspended(c);
    const b = await readJsonObject(c);
    if (b instanceof Response) return b;
    const verify = b.decision === 'verify';
    if (!verify && b.decision !== 'reject') return refuse(c, 400, { code: 'bad_decision', message: 'Choose verify or reject.' });
    const note = typeof b.note === 'string' ? b.note.trim() : '';
    if (note.length > MAX_REASON || (!verify && !note)) return refuse(c, 400, { code: 'note_required', message: `Say why it is rejected, in at most ${MAX_REASON} characters. The founder reads it.` });
    const read = () => c.env.DB.prepare(
      `SELECT u.*, x.user_id, x.perk_id, x.status AS claim_status, p.offer,
              EXISTS (SELECT 1 FROM perk_claims d WHERE d.perk_id = x.perk_id AND d.project_id = u.project_id AND d.id <> x.id AND d.status <> 'revoked') AS duplicate
         FROM perk_use_reports u JOIN perk_claims x ON x.id = u.claim_id JOIN perks p ON p.id = x.perk_id WHERE u.uid = ?`,
    ).bind(c.req.param('uid')).first<UseReport & { user_id: number; perk_id: number; claim_status: string; offer: string; duplicate: number }>();
    const u = await read();
    if (!u) return refuse(c, 404, { code: 'report_not_found', message: 'No report has that id.' });
    if (u.created_by_user_id === admin.id) return refuse(c, 403, { code: 'own_report', message: 'Another reviewer has to decide a report you sent.' });
    const stamp = nowIso();
    let done: boolean;
    if (verify) {
      // One batch is one transaction. Each statement asks for the same open report, so the claim's older figure is
      // superseded, and its venture named, only when this one is verified.
      const open = `EXISTS (SELECT 1 FROM perk_use_reports o JOIN perk_claims x ON x.id = o.claim_id
                     WHERE o.id = ? AND o.status = 'waiting' AND x.status <> 'revoked' AND o.project_id IS NOT NULL
                       AND NOT EXISTS (SELECT 1 FROM perk_claims d WHERE d.perk_id = x.perk_id AND d.project_id = o.project_id AND d.id <> x.id AND d.status <> 'revoked'))`;
      const res = await c.env.DB.batch([
        c.env.DB.prepare(`UPDATE perk_use_reports SET status = 'superseded' WHERE claim_id = ? AND status = 'verified' AND ${open}`).bind(u.claim_id, u.id),
        c.env.DB.prepare(`UPDATE perk_claims SET project_id = ? WHERE id = ? AND project_id IS NULL AND ${open}`).bind(u.project_id, u.claim_id, u.id),
        c.env.DB.prepare(`UPDATE perk_use_reports SET status = 'verified', decided_by_user_id = ?, decided_at = ?, decision_note = ? WHERE id = ? AND ${open}`)
          .bind(admin.id, stamp, note || null, u.id, u.id),
      ]);
      done = Number(res[2].meta?.changes) === 1;
    } else {
      const res = await c.env.DB.prepare(
        "UPDATE perk_use_reports SET status = 'rejected', decided_by_user_id = ?, decided_at = ?, decision_note = ? WHERE id = ? AND status = 'waiting'",
      ).bind(admin.id, stamp, note, u.id).run();
      done = Number(res.meta?.changes) === 1;
    }
    if (!done) {
      const now = await read();
      if (!now || now.status !== 'waiting') return refuse(c, 409, DECIDED);
      if (now.claim_status === 'revoked') return refuse(c, 409, { code: 'claim_revoked', message: 'This claim was revoked, so its use cannot be verified. Nothing was changed.' });
      if (now.project_id === null) return refuse(c, 409, { code: 'project_missing', message: 'The venture this report names no longer exists. Reject the report. Nothing was changed.' });
      return refuse(c, 409, DUPLICATE);
    }
    await logAdminAction(c.env, admin.id, admin.email, verify ? 'perk.use_verified' : 'perk.use_rejected', { report_uid: u.uid, kind: u.kind });
    try {
      await notify(c.env, {
        userId: u.user_id, type: 'perk_use_decided', link: '/perks',
        title: verify ? `Your ${u.kind === 'correction' ? 'correction' : 'reported use'} was verified` : `Your ${u.kind === 'correction' ? 'correction' : 'reported use'} was not accepted`,
        body: verify ? u.offer : `${u.offer}: ${note}`,
      });
    } catch (e) { console.warn('[perks] use decision notice failed', (e as Error)?.message); }
    return c.json({ ok: true, status: verify ? 'verified' : 'rejected', decided_at: stamp });
  } catch (e) { return mapError(c, e); }
});

export const mount: RouteMount = { path: '/api/perks', router: r };
export default r;
