/**
 * D6712 (#6712): what each filing on a partner firm's case still needs before it can be submitted.
 *
 *   GET /api/partner/formation/cases/:uid/filing-gates
 *
 * The case read (D6711) does not say whether the founder approved the pack, or whether every appointee consented, so the
 * workspace could not explain a disabled "Submitted". This reads both from the same rules the write enforces
 * (`appointeesWithoutConsent` and the pack's own hash, D6706) and decides nothing.
 *
 * WHO. As every D6711 case read: `canAccessFormationCase` must grant 'full' access. Another firm's case is 404, the firm's
 * own unanswered offer is 403. OFF with `FORMATION_PARTNER_ACCESS_ENABLED`, and on a branch. A count of missing consents is
 * returned, never a person: names need the founder's people consent, which the case read holds to.
 */
import { Hono } from 'hono';
import type { Env } from '../types';
import { requireAuth } from '../auth';
import { canAccessFormationCase } from '../services/formationAssignments';
import { APPOINTEE_ROLES, appointeesWithoutConsent } from '../services/formationFilings';
import { partnerFormationOn } from '../services/formationPartnerActions';
import { formationFirm } from '../services/formationPartnerWrites';
import { readCaseByUid } from '../services/formationQueue';
import { branchOf } from '../util/branch';
import { refuse } from '../util/refusal';
import type { RouteMount } from '../util/routeRegistry';

const gates = new Hono<{ Bindings: Env }>();
const UID = /^[A-Za-z0-9_-]{1,64}$/;
type Row = { uid: string; pack_sha256: string | null; founder_approved_at: string | null; founder_approved_sha256: string | null };

gates.get('/cases/:uid/filing-gates', async (c) => {
  if (!partnerFormationOn(c.env) || branchOf(c.env)) {
    return refuse(c, 404, { code: 'partner_formation_off', message: 'Partner access to formation cases is not switched on yet.' });
  }
  const user = await requireAuth(c);
  c.header('Cache-Control', 'private, no-store');
  const uid = c.req.param('uid');
  try {
    const kase = UID.test(uid) ? await readCaseByUid(c.env, uid) : null;
    const access = kase ? await canAccessFormationCase(c.env, user, Number(kase.id)) : null;
    if (!kase || !access) return refuse(c, 404, { code: 'case_not_found', message: 'This case is not available.' });
    if (access !== 'full') return refuse(c, 403, { code: 'offer_not_accepted', message: 'Accept the offer before working on this case.' });
    const id = Number(kase.id);
    const [filings, missing, appointees, firm] = await Promise.all([
      c.env.DB.prepare('SELECT uid, pack_sha256, founder_approved_at, founder_approved_sha256 FROM formation_filings WHERE case_id = ? ORDER BY id').bind(id).all<Row>(),
      appointeesWithoutConsent(c.env, id),
      c.env.DB.prepare(
        `SELECT COUNT(DISTINCT p.id) AS n FROM formation_case_people p JOIN formation_case_person_roles r ON r.person_id = p.id
          WHERE p.case_id = ? AND p.removed_at IS NULL AND r.role IN (SELECT value FROM json_each(?))`,
      ).bind(id, JSON.stringify(APPOINTEE_ROLES)).first<{ n: number }>(),
      formationFirm(c.env, user, id),
    ]);
    return c.json({
      files_this_case: !!firm,
      appointees: { total: Number(appointees?.n ?? 0), without_consent: missing.length },
      filings: filings.results.map((f) => ({
        uid: f.uid,
        pack_set: !!f.pack_sha256,
        founder_approved_at: f.pack_sha256 && f.founder_approved_sha256 === f.pack_sha256 ? f.founder_approved_at : null,
      })),
    });
  } catch (e) {
    return refuse(c, 503, { code: 'filing_gates_unreadable', message: 'What this filing still needs could not be read. Try again in a moment.', raw: e });
  }
});

export const mount: RouteMount = { path: '/api/partner/formation', router: gates };
export default gates;
