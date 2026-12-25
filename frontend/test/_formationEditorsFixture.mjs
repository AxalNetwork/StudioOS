/**
 * D6702 (#6702) — the sample partners, catalogue and review that the formation editors' tests and their browser spec
 * read, and `answerFor`, which gives each read's body by its address. Sample data only: no real partner, firm or person.
 */

// ── sample partners ─────────────────────────────────────────────────────────
export const cover = (uid, country, form_key, on = true, prices = []) => ({ uid, country, form_key, service: 'formation', target_hours: null, priority: 1, on, switched: null, prices });
const licence = (uid, country) => ({ uid, country, licence_type: 'AML supervision', licence_number: 'L-000', regulator: 'Sample supervisor', valid_until: '2027-06-30', current: true, evidence_document_id: 4, checked: { by: 7, on: '2026-09-04' } });
export const partner = (uid, name, over = {}) => ({
  uid, partner: { uid: `firm-${uid}`, name, company: null }, status: 'verified', deal_id: 11,
  verification: { by: 7, at: '2026-09-04 10:00:00', what_was_checked: 'contract, data agreement, licences', next_review_on: '2027-03-01' },
  next_review_on: '2027-03-01',
  data_terms: { data_role: 'processor', dpa_document_id: 3, dpa_signed_on: '2026-09-02', transfer_mechanism: null, retention_terms: null, deletion_contact: null, restricted_places: [] },
  status_change: null,
  credentials: [licence(`${uid}-c1`, 'GB')],
  coverage: [], members: [], cost_visible: false, created_at: '2026-09-01', updated_at: '2026-09-04', ...over,
});
export const PRICE = { uid: 'pr1', founder_price_minor: 45000, currency: 'GBP', cadence: 'one_time', effective_from: '2026-09-01', effective_to: null, created_at: '2026-09-01' };
export const A = partner('pa', 'Sample Partner A', { credentials: [licence('pa-c1', 'GB'), licence('pa-c2', 'IE')], coverage: [cover('a1', 'GB', 'uk_ltd', true, [{ ...PRICE, cost_minor: 30000 }]), cover('a2', 'GB', 'uk_llp'), cover('a3', 'IE', 'ie_ltd')], cost_visible: true });
export const A_PLAIN = { ...A, cost_visible: false, coverage: A.coverage.map((c) => ({ ...c, prices: c.prices.map(({ cost_minor, ...rest }) => rest) })) };
export const B = partner('pb', 'Sample Partner B', { credentials: [licence('pb-c1', 'GB'), licence('pb-c2', 'SG')], coverage: [cover('b1', 'GB', 'uk_ltd'), cover('b2', 'SG', 'sg_pte')] });
export const D = partner('pd', 'Sample Partner D', {
  status: 'draft', verification: null, deal_id: 12,
  data_terms: { data_role: null, dpa_document_id: null, dpa_signed_on: null, transfer_mechanism: null, retention_terms: null, deletion_contact: null, restricted_places: [] },
  credentials: [], coverage: [cover('d1', 'GB', 'uk_ltd', false)],
});
export const listItem = (p) => ({ uid: p.uid, status: p.status, partner: p.partner, verified_at: null, next_review_on: p.next_review_on, dpa_signed: Boolean(p.data_terms.dpa_signed_on), coverage_on: 0, coverage_total: 0, licensed_countries: 1, members: 0 });

// ── sample catalogue ────────────────────────────────────────────────────────
export const VERSIONS = { versions: [
  { version: 4, status: 'draft', is_current: false, notes: null, created_by: 8, created_at: '2026-11-10', published_by: null, published_at: null, retired_at: null },
  { version: 3, status: 'published', is_current: true, notes: null, created_by: 8, created_at: '2026-10-20', published_by: 9, published_at: '2026-10-28T10:00:00Z', retired_at: null },
] };
export const FORMS = [
  { form_key: 'uk_ltd', country: 'GB', subdivision: null, label: 'Private limited company (Ltd)', offer_mode: 'orderable', legal_form_family: null, legacy_gate: null, legacy_display: null, allow_axal_collection: 0, revision: 'r-f1' },
  { form_key: 'sg_pte', country: 'SG', subdivision: null, label: 'Private company limited by shares (Pte Ltd)', offer_mode: 'orderable', legal_form_family: null, legacy_gate: null, legacy_display: null, allow_axal_collection: 0, revision: 'r-f2' },
  { form_key: 'us_de_ccorp', country: 'US', subdivision: 'DE', label: 'Delaware C corporation', offer_mode: 'orderable', legal_form_family: null, legacy_gate: '1', legacy_display: null, allow_axal_collection: 1, revision: 'r-f3' },
];
export const FACTS = [
  { form_key: 'sg_pte', fact_key: 'min_directors', value: '1', status: 'recorded', blocking: 1, source_id: 1, checked_on: '2026-10-01', checked_by: 8, revision: 'r-x1' },
  { form_key: 'sg_pte', fact_key: 'registration_fee', value: null, status: 'provisional', blocking: 1, source_id: null, checked_on: null, checked_by: null, revision: 'r-x2' },
];
export const FEES = [{ form_key: 'sg_pte', line_key: 'gov_fee', label: 'Government fee', payee: 'Registry', collected_by: 'provider', currency: 'SGD', amount_cents: null, timing: 'at_formation', source_id: null, checked_on: null, checked_by: null, revision: 'r-e1' }];
export const CONTENT = (v, status) => ({
  version: { version: v, status }, content: { countries: [], forms: FORMS, facts: FACTS, fees: FEES, pack: [], questions: [], scenarios: [
    { form_key: 'sg_pte', scenario_key: 'corporate_shareholder', route: 'refer_counsel', waiver_allowed: 1, conditions: {}, revision: 'r-s1' },
  ], rules: [{ rule_key: 'r1', kind: 'block', rule: { when: 'restricted_place' }, position: 1, revision: 'r-r1' }] },
  content_sha256: 'sha-content', rules_sha256: 'sha-rules', form_templates: [],
});
export const PUBLISHED = { version: { version: 3, published_at: '2026-10-28' }, forms: [
  { key: 'uk_ltd', availability: 'orderable' }, { key: 'sg_pte', availability: 'information_only' }, { key: 'us_de_ccorp', availability: 'orderable' },
] };
export const REVIEW_IN = { version: 4, status: 'in_review', last_editor_id: 7, review_round: 'round-1', content_sha256: 'sha-content', review_rules_sha256: 'sha-r', required_countries: ['SG'],
  reviews: [{ id: 1, jurisdiction: 'SG', reviewer_id: 20, decision: null, decided_at: null, admitted: 1 }] };

/** One read's body by its address (from `/api` on), or null when nothing here answers it. */
export function answerFor(url) {
  if (/\/admin\/formation\/partners\?status=verified$/.test(url)) return { items: [A, B].map(listItem) };
  if (/\/admin\/formation\/partners$/.test(url)) return { items: [A, B, D].map(listItem) };
  const one = /\/admin\/formation\/partners\/([a-z]+)$/.exec(url);
  if (one) return { pa: A, pb: B, pd: D }[one[1]];
  if (url.endsWith('/admin/formation/catalogue/versions')) return VERSIONS;
  if (/\/catalogue\/versions\/4$/.test(url)) return CONTENT(4, 'draft');
  if (/\/catalogue\/versions\/4\/diff$/.test(url)) return { from: { version: 3 }, to: { version: 4 }, totals: {}, changes: [] };
  if (/\/catalogue\/versions\/4\/attention$/.test(url)) return { version: 4, max_age_days: 183, fresh_since: '2026-05-20', stale: [], disputed: [] };
  if (url.endsWith('/catalogue/sources')) return { sources: [{ id: 1, kind: 'registry', title: 'Sample registry guidance' }] };
  if (url.endsWith('/catalogue/restricted')) return { places: [] };
  if (url.endsWith('/api/formation/catalogue')) return PUBLISHED;
  if (/\/reviews\/versions\/4$/.test(url)) return REVIEW_IN;
  if (url.endsWith('/reviews/admissions')) return { admissions: [{ user_id: 20, country: 'SG' }] };
  if (url.endsWith('/admin/partners/directory')) return { partners: [{ uid: 'firm-new', name: 'Sample Firm N' }, { uid: 'firm-pa', name: 'Sample Partner A' }] };
  // The two reads behind the Cases and Filings tabs' counts.
  if (/\/admin\/formation\/cases\?/.test(url)) return { cases: [], views: { all: 14 }, total: 14 };
  if (url.endsWith('/admin/formation/filings')) return { by_state: { prepared: [{}], submitted: [{}, {}], queried: [] } };
  return null;
}
