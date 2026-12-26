/**
 * D10646 (#10646) — a perk's dated provider terms and whether a venture meets them, under /api/perks.
 *
 * FOUNDER
 *   GET  /:uid/eligibility?project_id=&exclusions_confirmed=  each requirement for one of the caller's ventures
 * REVIEWER (admin)
 *   GET  /admin/terms                  the current and draft versions, what each lacks, and what depends on it
 *   POST /admin/:uid/terms             record a new version (a draft; missing terms stay Not recorded)
 *   POST /admin/terms/:termsUid/verify verify a complete draft { expected_revision }; the version before is superseded
 *
 * The rules are `services/perkTerms.ts`; the claim, the catalogue, approve and feature in `routes/perks.ts` read the
 * same ones. A partner has no route here: a provider's terms are read and verified by a reviewer.
 */
import { Hono, type Context } from 'hono';
import type { Env } from '../types';
import { requireAdmin, requireAuth, requireBranchNotSuspended } from '../auth';
import { logAdminAction } from '../services/adminAudit';
import {
  addDays, blockingItem, checkTerms, eligibilityItems, eligibleCents, missingSentence, missingTerms, publicTerms,
  ventureFacts, verifiedTerms, type TermsRow,
} from '../services/perkTerms';
import type { FounderPlanCols } from '../services/licencePlans';
import { offerPage, offerPageResult } from '../util/offerPages';
import { readJsonObject } from '../util/jsonBody';
import { refuse } from '../util/refusal';
import type { RouteMount } from '../util/routeRegistry';
import { mapError, newUid, nowIso, todayIso } from './_t13t14t15_helpers';
import { claimVenture, PERK_CLAIMANT_ROLES } from './perks';

const r = new Hono<{ Bindings: Env }>();

/** How near an expiry the reviewer is warned about. The response carries it, so the screen prints the rule it used. */
export const TERMS_EXPIRING_WITHIN_DAYS = 30;

r.get('/admin/terms', async (c) => {
  try {
    await requireAdmin(c);
    const page = offerPage(c.req.query('page'));
    if (!page) return refuse(c, 400, { code: 'bad_page', message: 'Choose a page from 1.' });
    const today = todayIso();
    const rows = await c.env.DB.prepare(
      `SELECT t.*, p.uid AS perk_uid, p.offer, p.partner_name, p.status AS perk_status,
              (SELECT COUNT(*) FROM perk_claims x WHERE x.terms_version_id = t.id AND x.status <> 'revoked') AS claims,
              (SELECT COUNT(*) FROM perk_terms_versions s WHERE s.status <> 'superseded' AND s.source_url = t.source_url
                 AND s.perk_id <> t.perk_id) AS other_offers
         FROM perk_terms_versions t JOIN perks p ON p.id = t.perk_id
        WHERE t.status <> 'superseded'
        ORDER BY t.valid_until IS NULL DESC, datetime(t.valid_until), t.id LIMIT ? OFFSET ?`,
    ).bind(page.limit, page.offset).all<TermsRow & Record<string, any>>();
    const soon = addDays(today, TERMS_EXPIRING_WITHIN_DAYS);
    return c.json({
      ...offerPageResult((rows.results || []).map((t) => {
        const terms = publicTerms(t);
        const missing = missingTerms(terms);
        const until = terms.valid_until;
        return {
          ...terms,
          perk: { uid: t.perk_uid, offer: t.offer, partner_name: t.partner_name, status: t.perk_status },
          claims: Number(t.claims), other_offers_on_source: Number(t.other_offers),
          missing, missing_text: missing.length ? missingSentence(missing) : null,
          state: missing.length ? 'incomplete' : until! < today ? 'expired' : t.status === 'draft' ? 'to_verify'
            : until! <= soon ? 'expiring' : 'verified',
        };
      }), page),
      expiring_within_days: TERMS_EXPIRING_WITHIN_DAYS,
    });
  } catch (e) { return mapError(c, e); }
});

r.post('/admin/:uid/terms', async (c) => {
  try {
    const admin = await requireAdmin(c);
    await requireBranchNotSuspended(c);
    const perk = await c.env.DB.prepare('SELECT id, uid FROM perks WHERE uid = ?').bind(c.req.param('uid')).first<{ id: number; uid: string }>();
    if (!perk) return refuse(c, 404, { code: 'not_found', message: 'No listing has that id.' });
    const b = await readJsonObject(c);
    if (b instanceof Response) return b;
    const checked = checkTerms(b, todayIso());
    if (!checked.ok) return refuse(c, 400, { code: 'terms_invalid', message: checked.message, extra: { field: checked.field } });
    const v = checked.values;
    const uid = newUid();
    // The number is taken inside the insert, so two reviewers recording at once get two versions and lose neither.
    await c.env.DB.prepare(
      `INSERT INTO perk_terms_versions (uid, perk_id, version, regions_json, plans_json, stages_json, exclusions_json,
              usage_window_days, cap_cents, source_url, source_checked_on, valid_until, created_by_user_id, created_at)
       SELECT ?, ?, COALESCE(MAX(version), 0) + 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? FROM perk_terms_versions WHERE perk_id = ?`,
    ).bind(uid, perk.id, v.regions_json, v.plans_json, v.stages_json, v.exclusions_json, v.usage_window_days, v.cap_cents,
      v.source_url, v.source_checked_on, v.valid_until, admin.id, nowIso(), perk.id).run();
    const row = await c.env.DB.prepare('SELECT * FROM perk_terms_versions WHERE uid = ?').bind(uid).first<TermsRow>();
    const terms = publicTerms(row!);
    await logAdminAction(c.env, admin.id, admin.email, 'perk.terms_recorded', { uid: perk.uid, terms_uid: uid, version: terms.version });
    return c.json({ ok: true, terms, missing: missingTerms(terms) }, 201);
  } catch (e) { return mapError(c, e); }
});

const TERMS_CHANGED = { code: 'review_changed', message: 'These terms changed after you opened them. Read them again before you decide. Nothing was changed.' };

r.post('/admin/terms/:termsUid/verify', async (c) => {
  try {
    const admin = await requireAdmin(c);
    await requireBranchNotSuspended(c);
    const b = await readJsonObject(c);
    if (b instanceof Response) return b;
    const row = await c.env.DB.prepare('SELECT * FROM perk_terms_versions WHERE uid = ?').bind(c.req.param('termsUid')).first<TermsRow>();
    if (!row) return refuse(c, 404, { code: 'terms_not_found', message: 'No terms version has that id.' });
    if (!Number.isInteger(b?.expected_revision)) {
      return refuse(c, 400, { code: 'expected_revision_required', message: 'Send the revision of the terms you reviewed (expected_revision). Nothing was changed.' });
    }
    if (row.status !== 'draft' || row.revision !== b.expected_revision) return refuse(c, 409, TERMS_CHANGED);
    const terms = publicTerms(row);
    const missing = missingTerms(terms);
    if (missing.length) return refuse(c, 409, { code: 'terms_incomplete', message: `${missingSentence(missing)} Nothing was changed.`, extra: { missing } });
    const today = todayIso();
    if (terms.valid_until! < today) {
      return refuse(c, 409, { code: 'terms_expired', message: `These terms ended on ${terms.valid_until}. Record the current ones. Nothing was changed.` });
    }
    const before = await verifiedTerms(c.env, row.perk_id);
    const stamp = nowIso();
    // One batch is one transaction. Both statements hold the same condition, so an older version is superseded only
    // when this one is verified: a lost race changes neither.
    const [, verified] = await c.env.DB.batch([
      c.env.DB.prepare(
        `UPDATE perk_terms_versions SET status = 'superseded', superseded_at = ?, revision = revision + 1
          WHERE perk_id = ? AND version < ? AND status <> 'superseded'
            AND EXISTS (SELECT 1 FROM perk_terms_versions t WHERE t.id = ? AND t.status = 'draft' AND t.revision = ?)`,
      ).bind(stamp, row.perk_id, row.version, row.id, row.revision),
      c.env.DB.prepare(
        `UPDATE perk_terms_versions SET status = 'verified', verified_by_user_id = ?, verified_at = ?, revision = revision + 1
          WHERE id = ? AND status = 'draft' AND revision = ?`,
      ).bind(admin.id, stamp, row.id, row.revision),
    ]);
    if (Number(verified.meta?.changes) !== 1) return refuse(c, 409, TERMS_CHANGED);
    await logAdminAction(c.env, admin.id, admin.email, 'perk.terms_verified', {
      terms_uid: row.uid, version: row.version, before: before ? { terms_uid: before.uid, version: before.version } : null,
      after: { terms_uid: row.uid, version: row.version, valid_until: row.valid_until },
    });
    return c.json({ ok: true, version: row.version, superseded_version: before?.version ?? null, revision: row.revision + 1 });
  } catch (e) { return mapError(c, e); }
});

const confirmed = (raw: string | undefined): boolean | null => (raw === 'true' ? true : raw === 'false' ? false : null);

r.get('/:uid/eligibility', async (c: Context<{ Bindings: Env }>) => {
  try {
    const user = await requireAuth(c);
    if (!PERK_CLAIMANT_ROLES.has(String(user.role))) return refuse(c, 403, { code: 'founders_only', message: 'Perks are claimed by founders.' });
    const perk = await c.env.DB.prepare("SELECT id, uid, value_cents FROM perks WHERE uid = ? AND status = 'live'")
      .bind(c.req.param('uid') ?? '').first<{ id: number; uid: string; value_cents: number | null }>();
    if (!perk) return refuse(c, 404, { code: 'not_found', message: 'No live offer has that id.' });
    const project = await claimVenture(c.env, user, Number(c.req.query('project_id')));
    if (!project) return refuse(c, 404, { code: 'project_not_found', message: 'Choose one of your ventures.' });
    const row = await verifiedTerms(c.env, perk.id);
    // No verified terms is not a pass: the page says the terms are Not recorded and shows no checklist.
    if (!row) return c.json({ project_id: project.id, terms: null, terms_state: 'not_recorded', items: [], eligible: null, nominal_cents: perk.value_cents, eligible_cents: null });
    const terms = publicTerms(row);
    const items = eligibilityItems(terms, await ventureFacts(c.env, perk.id, project), user as FounderPlanCols, confirmed(c.req.query('exclusions_confirmed')));
    const expired = terms.valid_until! < todayIso();
    const blocking = blockingItem(items);
    const eligible = expired || blocking?.result === 'not_met' ? false : blocking ? null : true;
    return c.json({
      project_id: project.id, terms, terms_state: expired ? 'expired' : 'verified', items, eligible,
      nominal_cents: perk.value_cents, eligible_cents: eligibleCents(terms, perk.value_cents, eligible === true),
    });
  } catch (e) { return mapError(c, e); }
});

export const mount: RouteMount = { path: '/api/perks', router: r };
export default r;
