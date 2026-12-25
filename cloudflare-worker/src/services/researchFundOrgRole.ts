/**
 * D9758 (#9758, part of #7844 item 1): the fund directory's organisation-role
 * filter (`org_type`) and its facet, for a supplied viewer over the existing
 * filtered fund-row selection. Adjacent to researchFundMandate.ts: the same
 * contract (a parser that takes the caller's 400, a WHERE condition, a facet
 * over the caller's `SELECT uid …` with every other filter applied, and a
 * refusal when the store cannot be read), over D7826's organisation store.
 *
 * VOCABULARY. The roles are D7826's `ORGANIZATION_ROLES`; this file defines
 * none. `org_type` is one of them or `none` (no organisation the viewer may
 * see is linked to the row). An unknown value is a 400 naming them all.
 *
 * ACCESS (D7826's one decision, read for an explicit viewer). The caller
 * passes `{ admitted }`, `viewerOf(user)` of researchOrganizations.ts, the
 * Companies rule (D7178). Anything else, including no viewer, reads as not
 * admitted. A row's organisation is read through its confirmed fund link,
 * following a moved fund uid one hop. An organisation with a confirmed
 * company link is hidden from a viewer who is not admitted, and from every
 * viewer while D7819's served rows (`REACHABLE_COMPANIES`) do not serve that
 * company. A hidden organisation answers as a missing one: its row matches no
 * role and counts under `none`, so nothing is said about it.
 *
 * A STORE THAT CANNOT BE READ is not an empty one. The facet read doubles as
 * the probe: when it fails the facet is `unavailable` with null counts, never
 * zeros, and a request that asks for `org_type` is refused
 * (`OrgStoreUnavailableError`, a 503 at the route), never answered unfiltered.
 * A row with no linked organisation is a readable answer: it counts under
 * `none`.
 *
 * IMPORTS. researchOrganizations.ts imports researchFundDirectory.ts, which
 * imports researchFundMandate.ts. So researchFundMandate.ts does not import
 * this file (a Mandate-first load would meet the Directory before its
 * constants exist), and this file reads `ORGANIZATION_ROLES` only inside its
 * functions, never at module load, so a Directory that imports it later is
 * safe in either load order.
 *
 * D7844 wires it into `listDirectory` and adds three reads over the same
 * visible organisations: the recorded, sourced 'manages' pairs by fund row
 * (`managedPairs`, a manager's statement answering for its vehicles), the
 * organisation-name clause of `q` (`orgNameCondition`) and the manager's
 * vehicle list (`managedVehicleUids`). Every SQL fragment is a literal of
 * this file, researchCompanyRead.ts or researchFundDirectory.ts; request
 * values are bound.
 */
import type { Env } from '../types';
import { REACHABLE_COMPANIES } from './researchCompanyRead';
import { ORGANIZATION_ROLES, type Role } from './researchOrganizations';
import { SERVED_FUNDS } from './researchFundDirectory';

export type OrgType = Role | 'none';

/** D7826's viewer: whether the Companies rule admits the caller. Only `admitted === true` admits. */
export interface OrgViewer { admitted: boolean }

export const ORG_UNAVAILABLE = 'Unavailable: the organisation store could not be read';
export const ORG_NONE_LABEL = 'No organisation linked';
export const ORG_NO_ROLE_LABEL = 'Organisation linked, no role recorded';

/** `org_type` was asked while the organisation store cannot be read. */
export class OrgStoreUnavailableError extends Error {
  constructor() { super(ORG_UNAVAILABLE); this.name = 'OrgStoreUnavailableError'; }
}

export const ORG_ROLE_LABEL: Readonly<Record<Role, string>> = {
  operating_company: 'Operating company', registered_investment_adviser: 'Registered investment adviser',
  fund_manager: 'Fund manager', fund_vehicle: 'Fund vehicle', accelerator: 'Accelerator',
  venture_capital: 'Venture capital', corporate_venture: 'Corporate venture', growth_private_equity: 'Growth and private equity',
  family_office: 'Family office', lender: 'Lender', corporate_group: 'Corporate group', other: 'Other',
};

/** Read and validate `org_type`; `fail` builds the caller's 400 error (as `parseMandateQuery`). */
export function parseOrgTypeQuery(get: (k: string) => string | undefined, fail: (field: string, reason: string) => Error): OrgType | null {
  const raw = (get('org_type') ?? '').trim().toLowerCase();
  if (!raw) return null;
  if (raw !== 'none' && !(ORGANIZATION_ROLES as readonly string[]).includes(raw)) {
    throw fail('org_type', `org_type must be one of ${ORGANIZATION_ROLES.join(', ')}, none`);
  }
  return raw as OrgType;
}

const admits = (viewer: OrgViewer | null | undefined) => viewer?.admitted === true;

// ---------------------------------------------------------------------------
// SQL literals: the organisations the viewer may see, by served fund row.
// ---------------------------------------------------------------------------

/** The organisations hidden from the viewer because of a company link (D7826). */
const HIDDEN_BY_COMPANY = {
  // Not admitted: any confirmed company link hides the organisation; the company store is not read.
  withheld: `SELECT cl.organization_id FROM research_organization_record_links cl
     WHERE cl.record_type = 'company' AND cl.state = 'confirmed'`,
  // Admitted: only a company link D7819's served rows do not serve hides it.
  admitted: `SELECT cl.organization_id FROM research_organization_record_links cl
     WHERE cl.record_type = 'company' AND cl.state = 'confirmed'
       AND cl.record_uid NOT IN (SELECT uid FROM ${REACHABLE_COMPANIES})`,
} as const;

/** `(fund_uid, org_id)` for every fund row with a confirmed link to an organisation the viewer may see. */
const rowOrgs = (admitted: boolean) => `(SELECT DISTINCT COALESCE(mv.new_uid, l.record_uid) AS fund_uid, l.organization_id AS org_id
    FROM research_organization_record_links l
    JOIN research_organizations o ON o.id = l.organization_id
    LEFT JOIN research_fund_directory_uid_moves mv ON mv.old_uid = l.record_uid
   WHERE l.record_type = 'fund' AND l.state = 'confirmed'
     AND l.organization_id NOT IN (${admitted ? HIDDEN_BY_COMPANY.admitted : HIDDEN_BY_COMPANY.withheld}))`;

/** `(fund_uid, role)`: each role of each visible organisation, by its row. */
const rowRoles = (admitted: boolean) => `(SELECT ro.fund_uid AS fund_uid, r.role AS role
    FROM ${rowOrgs(admitted)} ro JOIN research_organization_roles r ON r.organization_id = ro.org_id)`;

/**
 * The WHERE condition `org_type` adds to the caller's fund-row selection
 * (column `uid`), for this viewer. Only called when the store can be read.
 */
export function orgTypeCondition(viewer: OrgViewer | null | undefined, orgType: OrgType) {
  const admitted = admits(viewer);
  if (orgType === 'none') return { sql: `uid NOT IN (SELECT fund_uid FROM ${rowOrgs(admitted)})`, binds: [] as unknown[] };
  return { sql: `uid IN (SELECT fund_uid FROM ${rowRoles(admitted)} WHERE role = ?)`, binds: [orgType] as unknown[] };
}

export type OrgTypeFacet =
  | { status: 'ok'; values: Array<{ value: OrgType; label: string; count: number }>; no_role: number }
  | { status: 'unavailable'; reason: string; values: null; no_role: null };

/**
 * Counts over `selection` (the caller's `SELECT uid …` from the served rows
 * with every filter but `org_type` applied): rows per role some visible
 * linked organisation holds, then `none`. `no_role` counts rows linked to a
 * visible organisation with no role recorded, which no value lists (as
 * `facets_unmapped`). A row counts once per role, so an organisation with two
 * roles counts its row under both. Each count is the total that picking the
 * value returns over the same selection.
 */
export async function orgTypeFacet(env: Env, viewer: OrgViewer | null | undefined, selection: { sql: string; binds: unknown[] }): Promise<OrgTypeFacet> {
  const admitted = admits(viewer);
  try {
    const rows = await env.DB.prepare(
      `WITH m AS MATERIALIZED (${selection.sql})
       SELECT 'role' AS k, rr.role AS v, COUNT(DISTINCT rr.fund_uid) AS n
         FROM ${rowRoles(admitted)} rr WHERE rr.fund_uid IN (SELECT uid FROM m) GROUP BY rr.role
       UNION ALL
       SELECT 'none', NULL, COUNT(*) FROM m WHERE uid NOT IN (SELECT fund_uid FROM ${rowOrgs(admitted)})
       UNION ALL
       SELECT 'no_role', NULL, COUNT(*) FROM m
        WHERE uid IN (SELECT fund_uid FROM ${rowOrgs(admitted)}) AND uid NOT IN (SELECT fund_uid FROM ${rowRoles(admitted)})`,
    ).bind(...selection.binds).all<{ k: string; v: string | null; n: number }>();
    const list = rows.results || [];
    const pick = (k: string) => Number(list.find((x) => x.k === k)?.n ?? 0);
    const values = ORGANIZATION_ROLES.flatMap((role) => {
      const hit = list.find((x) => x.k === 'role' && x.v === role && Number(x.n) > 0);
      return hit ? [{ value: role as OrgType, label: ORG_ROLE_LABEL[role], count: Number(hit.n) }] : [];
    });
    return { status: 'ok', values: [...values, { value: 'none', label: ORG_NONE_LABEL, count: pick('none') }], no_role: pick('no_role') };
  } catch (e) {
    console.warn('[researchFundOrgRole] organisations unreadable:', (e as Error)?.name || 'error');
    return { status: 'unavailable', reason: ORG_UNAVAILABLE, values: null, no_role: null };
  }
}

/**
 * The whole read for one request: the facet over `selection` (every other
 * filter applied, `org_type` left out) and, when `orgType` is asked, the
 * condition that applies it to the list, the total and the other facets.
 * Asking `org_type` of a store that cannot be read throws
 * `OrgStoreUnavailableError`, never an unfiltered answer.
 */
export async function orgTypeRead(env: Env, viewer: OrgViewer | null | undefined, orgType: OrgType | null, selection: { sql: string; binds: unknown[] }) {
  const facet = await orgTypeFacet(env, viewer, selection);
  if (facet.status !== 'ok' && orgType != null) throw new OrgStoreUnavailableError();
  return { org_type: orgType, facet, condition: orgType != null ? orgTypeCondition(viewer, orgType) : null };
}

// ---------------------------------------------------------------------------
// D7844 (#7844): relationships, names and the store probe.
// ---------------------------------------------------------------------------

/**
 * Whether the organisation store can be read for this viewer: the role,
 * link, organisation and relationship tables, and for an admitted viewer the
 * company rows its visibility reads. A missing store is not an empty one, so
 * the caller answers as it did before the store existed, and refuses
 * `org_type` (D9758).
 */
export async function orgStoreReadable(env: Env, viewer: OrgViewer | null | undefined): Promise<boolean> {
  const admitted = admits(viewer);
  try {
    await env.DB.prepare(
      `SELECT (SELECT COUNT(*) FROM ${rowRoles(admitted)} WHERE 0) AS roles,
              (SELECT COUNT(*) FROM research_organization_relationships WHERE 0) AS relationships`,
    ).first();
    return true;
  } catch (e) {
    console.warn('[researchFundOrgRole] organisations unreadable:', (e as Error)?.name || 'error');
    return false;
  }
}

/**
 * `(vehicle_uid, manager_uid)`: a served manager row and a served vehicle row
 * whose organisations, both visible to the viewer through confirmed fund
 * links, are joined by a 'manages' relationship that is recorded (not
 * withdrawn) and sourced (a link and where in it). The subject manages the
 * object. One hop only: a vehicle's own manager, never a manager's manager.
 * The literal a caller hands to researchFundMandate.ts's manager clause.
 */
export function managedPairs(viewer: OrgViewer | null | undefined): string {
  const admitted = admits(viewer);
  return `(SELECT DISTINCT vr.fund_uid AS vehicle_uid, mr.fund_uid AS manager_uid
    FROM research_organization_relationships rel
    JOIN ${rowOrgs(admitted)} mr ON mr.org_id = rel.subject_organization_id
    JOIN ${rowOrgs(admitted)} vr ON vr.org_id = rel.object_organization_id
   WHERE rel.relation = 'manages' AND rel.state = 'recorded'
     AND rel.source_url LIKE 'https://%' AND TRIM(rel.source_locator) <> ''
     AND mr.fund_uid <> vr.fund_uid
     AND mr.fund_uid IN (SELECT uid FROM ${SERVED_FUNDS})
     AND vr.fund_uid IN (SELECT uid FROM ${SERVED_FUNDS}))`;
}

/** `q` over the names of the organisations the viewer may see, by row (`needle`: the caller's escaped LIKE pattern). */
export function orgNameCondition(viewer: OrgViewer | null | undefined, needle: string) {
  const admitted = admits(viewer);
  return {
    sql: `uid IN (SELECT ro.fund_uid FROM ${rowOrgs(admitted)} ro JOIN research_organizations o ON o.id = ro.org_id
                   WHERE o.name LIKE ? ESCAPE '\\')`,
    binds: [needle] as unknown[],
  };
}

/** D10428: the organisation names `orgNameCondition` compares, `(uid, v)`, for the same viewer. */
export const orgNameValues = (viewer: OrgViewer | null | undefined) => `SELECT ro.fund_uid AS uid, o.name AS v
    FROM ${rowOrgs(admits(viewer))} ro JOIN research_organizations o ON o.id = ro.org_id`;

/**
 * The served rows of the vehicles the row's managers manage: its own
 * vehicles when the row is a manager's, and its manager's vehicles (itself
 * among them) when the row is a vehicle's. Read through `managedPairs`, so a
 * manager that shares another's name shares nothing with it. Binds the row's
 * uid twice.
 */
export function managedVehicleUids(viewer: OrgViewer | null | undefined): string {
  const pairs = managedPairs(viewer);
  return `SELECT p.vehicle_uid FROM ${pairs} p
    WHERE p.manager_uid = ? OR p.manager_uid IN (SELECT q.manager_uid FROM ${pairs} q WHERE q.vehicle_uid = ?)`;
}
