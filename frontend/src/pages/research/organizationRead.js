/**
 * D7855 (#7855) — what the organization page and the fund profile's manager
 * link derive from the organization read (`GET /research/organizations/:uid`,
 * D7826) and from each linked fund's own read, as plain functions the tests
 * read without a DOM.
 *
 * Roles are printed from the organization read and a record's kind from the
 * fund read; neither is ever worked out from the other. A statement's wording,
 * qualifier and currency are `fundProfileRead.js`'s job, never repeated here.
 */
import { formatMinor } from '../../lib/money.js';
import { day, fieldView } from './fundProfileRead.js';

export const organizationPath = (uid) => `/research/funds/organizations/${encodeURIComponent(uid)}`;
export const fundPath = (uid) => `/research/funds/catalog/${encodeURIComponent(uid)}`;
export const companyPath = (uid) => `/research/companies/company/${encodeURIComponent(uid)}`;

/** The Worker's own role words (`ORG_ROLE_LABEL`), so the page and the directory's filter agree; a test holds them equal. */
export const ROLE_LABELS = Object.freeze({
  operating_company: 'Operating company',
  registered_investment_adviser: 'Registered investment adviser',
  fund_manager: 'Fund manager',
  fund_vehicle: 'Fund vehicle',
  accelerator: 'Accelerator',
  venture_capital: 'Venture capital',
  corporate_venture: 'Corporate venture',
  growth_private_equity: 'Growth and private equity',
  family_office: 'Family office',
  lender: 'Lender',
  corporate_group: 'Corporate group',
  other: 'Other',
});

/** Each relation read from this organization's side: `outgoing` is what it does, `incoming` what is done to it. */
const RELATION_WORDS = Object.freeze({
  manages: { outgoing: 'Manages', incoming: 'Managed by' },
  advises: { outgoing: 'Advises', incoming: 'Advised by' },
  vehicle_of: { outgoing: 'Vehicle of', incoming: 'Has the vehicle' },
  member_of_group: { outgoing: 'Belongs to', incoming: 'Group includes' },
  invested_in: { outgoing: 'Invested in', incoming: 'Investment from' },
});
export const relationWord = (r) => RELATION_WORDS[r?.relation]?.[r?.direction] || 'Related to';

/** A web address only; anything else is not linked. */
export const webHref = (u) => (typeof u === 'string' && /^https?:\/\//i.test(u.trim()) ? u.trim() : null);

/** The site a web address is on, for a source the read gives no name for. */
export function sourceSite(url) {
  const href = webHref(url);
  if (!href) return null;
  try { return new URL(href).hostname.replace(/^www\./, '') || null; } catch { return null; }
}

/** The newest date any role or relationship was stated on, as text; null when none carries one. */
export function newestStated(org) {
  const dates = [...(org?.roles || []), ...(org?.relationships || [])]
    .map((x) => (typeof x?.stated_on === 'string' ? x.stated_on.slice(0, 10) : '')).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
  return dates.length ? day(dates[dates.length - 1]) : null;
}

const managesIt = (r) => (r?.relation === 'manages' && r.direction === 'outgoing') || (r?.relation === 'vehicle_of' && r.direction === 'incoming');
const managedByIt = (r) => (r?.relation === 'manages' && r.direction === 'incoming') || (r?.relation === 'vehicle_of' && r.direction === 'outgoing');

const fundsOf = (records) => (Array.isArray(records) ? records : []).filter((x) => x?.type === 'fund' && x.uid);

/** The fund records of the vehicles a source says this organization manages, once each. */
export function managedVehicles(org) {
  const seen = new Set();
  return (org?.relationships || []).filter(managesIt).flatMap((r) => fundsOf(r.organization?.records))
    .filter((x) => !seen.has(x.uid) && seen.add(x.uid));
}

/** Every record the page links: this organization's own, then the vehicles it manages. One record is listed once. */
export function linkedRecords(org) {
  const own = Array.isArray(org?.records) ? org.records : [];
  const held = new Set(fundsOf(own).map((x) => x.uid));
  return [
    ...own.map((x) => ({ ...x, own: true })),
    ...managedVehicles(org).filter((x) => !held.has(x.uid)).map((x) => ({ ...x, own: false })),
  ];
}

/** What the source states it invested in. The page's Investments card; every other relation is a Relationship. */
export const investmentsOf = (org) => (org?.relationships || []).filter((r) => r.relation === 'invested_in' && r.direction === 'outgoing');
export const relationshipsOf = (org) => (org?.relationships || []).filter((r) => !(r.relation === 'invested_in' && r.direction === 'outgoing'));

const INVESTOR_ROLE = { lead: 'lead investor', co_lead: 'co-lead investor', participant: 'participant' };
/** "lead investor · €1,200,000.00", only from what the relationship states. */
export function investmentText(r) {
  const money = r?.amount ? formatMinor(r.amount.amount_minor, r.amount.currency) : null;
  return [INVESTOR_ROLE[r?.investor_role] || null, money].filter(Boolean).join(' · ') || null;
}

const MANDATE_KEYS = ['investment_stage', 'investment_geography', 'initial_cheque', 'lead_preference', 'traction_requirement', 'interests'];
const ALWAYS = new Set(['manager_aum', 'investment_stage', 'investment_geography']);

/**
 * One fund record's mandate lines, from that record's own read. `shown` is
 * what a source states, a field that could not be read, and the stage and
 * geography always; `more` is the rest that read Not recorded, folded away.
 */
export function mandateRows(item) {
  const proposed = item?.proposed;
  const keys = item?.record_kind === 'manager' ? ['manager_aum', ...MANDATE_KEYS] : MANDATE_KEYS;
  const rows = keys.map((key) => fieldView(key, proposed?.[key]));
  rows.push(item?.sector_focus
    ? { key: 'sector_focus', label: 'Sector focus', state: 'recorded', text: item.sector_focus, provenance: item.provenance, statements: [], past: [], note: 'As the list writes it' }
    : { key: 'sector_focus', label: 'Sector focus', state: 'not_recorded', reason: 'The list states no focus for this record.', statements: [], past: [] });
  const folded = (r) => r.state === 'not_recorded' && !ALWAYS.has(r.key);
  return { shown: rows.filter((r) => !folded(r)), more: rows.filter(folded) };
}

/** "4 more read Not recorded · initial cheque, lead preference, traction requirement, interests" */
export const moreText = (rows) => `${rows.length} more ${rows.length === 1 ? 'reads' : 'read'} Not recorded · ${rows.map((r) => r.label.toLowerCase()).join(', ')}`;

const plain = (s) => (typeof s === 'string' ? s.trim().replace(/\s+/g, ' ').toLowerCase() : '');

/**
 * RCF-03: the organization a vehicle's "Managed by" line links to. A sourced
 * relationship must name it as the manager AND it must carry the very name the
 * line prints; anything else, or two that do, is no link. A near match is not
 * a match: two managers' names can differ by one mark (D7168).
 */
export function managerOrganization(organization, name) {
  if (!plain(name)) return null;
  const hits = new Map((organization?.relationships || []).filter(managedByIt).map((r) => r.organization)
    .filter((o) => o?.uid && plain(o.name) === plain(name)).map((o) => [o.uid, o]));
  return hits.size === 1 ? [...hits.values()][0] : null;
}

/** The state after a failed organization read. A 404 and a 410 are answers, not failures to retry. */
export function failedOrganization(e) {
  const status = e?.status ?? null;
  const state = status === 404 ? 'missing' : status === 410 ? 'withdrawn' : status === 403 || status === 401 ? 'refused' : 'unavailable';
  return { state, data: null, reason: status === 410 ? e?.data?.reason || null : null };
}

/** Where Back goes: the fund profile that linked here, by the state its link carried; never another address. */
export function backTarget(state) {
  const path = state?.back;
  if (typeof path !== 'string' || !/^\/research\/funds\/catalog\/[^/?#]+$/.test(path)) return null;
  return { path, label: typeof state.label === 'string' && state.label.trim() ? state.label : 'the fund', state: state.from ?? null };
}
