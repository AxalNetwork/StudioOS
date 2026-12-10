/**
 * D7854 (#7854): a synthetic company comparison for the criteria matrix, its evidence cells and a saved snapshot, ready
 * for the screen tests once the Worker side lands (#7841 the table builder, #7842 snapshots and export). Nothing here
 * is a real company, source or figure. Every shape is taken from an issue body or a board, cited beside it; where a
 * contract is not settled the fixture says so (`OPEN`) instead of guessing.
 *
 *   criteria     RCE-07's groups and order (`Research Companies Competitor Evidence and Criteria Page`, `CHG`), each
 *                criterion with the #7828 attribute key it reads (`COMPANY_FACT_ATTRIBUTES` on main) or null where the
 *                vocabulary has none yet (Commercial model, Differentiation), and the four optional financial rows.
 *   members      two listed companies, one held and one withdrawn since the save (#7841 item 2: a held, withdrawn or
 *                removed member keeps its column and name and shows no values).
 *   cells        per #7841: a recorded cell (value, statement type, source, the three dates of #7828), a conflict
 *                (two statements, none chosen), each named absence, Not recorded, unreadable, an analyst
 *                interpretation, and a commercial-model quotation that is never a number.
 *   snapshot     per #7842 item 1: what a snapshot stores (cells as returned, member uid, kept name and review status,
 *                criteria and their order, title, saver and time), and the current read after the fixture changes:
 *                a source removed, a criterion dropped from the choice, a member held since the save.
 */

/** RCE-07 `CHG`: the groups and order the chooser draws. `key` is the #7828 attribute; null where none exists. */
export const CRITERIA_GROUPS = [
  { group: 'Customer', rows: [['Buyer', 'buyer'], ['Customer segment', 'customer_segment'], ['Use case', 'use_case']] },
  { group: 'Product', rows: [['Product', 'product'], ['Capability', 'capability'], ['Integration listing', 'integration_listing']] },
  { group: 'Commercial model', rows: [['Business model', 'business_model'], ['Delivery model', 'delivery_model'], ['Pricing model', 'pricing_model'], ['Commercial model', null]] },
  { group: 'Market', rows: [['Markets served', 'markets_served'], ['Partner programme', 'partner_programme'], ['Contact or application path', 'contact_path']] },
  { group: 'Differentiation', rows: [['Differentiation', null]], interpretation: true },
  { group: 'Financial and headcount', optional: true, rows: [['Employees', 'employees'], ['Last round', 'last_round'], ['Total funding', 'total_funding'], ['Revenue', 'revenue']] },
].map((g) => ({ ...g, rows: g.rows.map(([label, key]) => ({ label, key })) }));

/** Criteria the board draws that #7828's vocabulary has no key for: #7841 asks for them there before it builds. */
export const MISSING_KEYS = ['Commercial model', 'Differentiation'];

/** The four optional rows, off in a new choice (#7841 item 2, RCE-07 "off in a new choice"). */
export const OPTIONAL_ROWS = CRITERIA_GROUPS.find((g) => g.optional).rows.map((r) => r.key);

/** A new choice: every non-optional criterion that has a key, in board order. */
export const DEFAULT_CHOICE = CRITERIA_GROUPS.filter((g) => !g.optional).flatMap((g) => g.rows).filter((r) => r.key).map((r) => r.key);

const SRC = (n, published) => ({ source_name: `Sample Source ${n}`, source_url: `https://source-${n}.example.test/page`, published_at: published, retrieved_at: '2026-11-16', reviewed_at: null });

export const MEMBERS = [
  { uid: 'cmp-a', kept_name: 'Sample Co A', review_status: 'not_recorded', state: 'listed' },
  { uid: 'cmp-b', kept_name: 'Sample Co B', review_status: 'admitted', state: 'listed' },
  { uid: 'cmp-h', kept_name: 'Sample Co Held', review_status: 'held', state: 'held' },
  { uid: 'cmp-w', kept_name: 'Sample Co Withdrawn', review_status: 'withdrawn', state: 'withdrawn' },
];

/** One cell per (member, criterion) as #7841's table builder would return it. Held and withdrawn carry no values. */
export const CELLS = {
  'cmp-a': {
    buyer: { state: 'found', statements: [{ value: 'Regional utilities', statement_type: 'company_statement', ...SRC(1, '2026-09-02') }] },
    customer_segment: { state: 'found', conflict: true, statements: [
      { value: 'Municipal utilities', statement_type: 'company_statement', ...SRC(1, '2026-09-02') },
      { value: 'Industrial sites', statement_type: 'third_party_observation', ...SRC(2, null) },
    ] },
    use_case: { state: 'not_found', source_name: 'Sample Source 1', retrieved_at: '2026-11-16' },
    product: { state: 'not_offered', source_name: 'Sample Source 1', retrieved_at: '2026-11-16' },
    capability: { state: 'source_unavailable', source_name: 'Sample Source 3', retrieved_at: '2026-11-16' },
    integration_listing: { state: 'outdated', statements: [{ value: 'Listed on Sample Platform', statement_type: 'company_statement', ...SRC(4, '2024-01-10') }] },
    business_model: { state: 'not_recorded' },
    delivery_model: { state: 'unreadable' },
    pricing_model: { state: 'found', quotation: true, statements: [{ value: 'As published: from 400 a month per site', statement_type: 'company_statement', ...SRC(5, '2026-10-01') }] },
    markets_served: { state: 'not_recorded' },
    partner_programme: { state: 'not_recorded' },
    contact_path: { state: 'not_recorded' },
  },
  'cmp-b': {
    buyer: { state: 'found', statements: [{ value: 'Grid operators', statement_type: 'registry_fact', ...SRC(6, '2026-10-01') }] },
    // The one criterion with no value for this company: no source lists it.
    customer_segment: { state: 'not_recorded' },
    use_case: { state: 'found', statements: [{ value: 'Frequency response', statement_type: 'third_party_observation', ...SRC(7, null) }] },
    product: { state: 'found', statements: [{ value: 'Container battery', statement_type: 'company_statement', ...SRC(6, '2026-10-01') }] },
    capability: { state: 'not_recorded' },
    integration_listing: { state: 'not_found', source_name: 'Sample Source 6', retrieved_at: '2026-11-16' },
    business_model: { state: 'found', statements: [{ value: 'Hardware sale and service', statement_type: 'analyst_interpretation', ...SRC(6, '2026-10-01') }] },
    delivery_model: { state: 'not_recorded' },
    pricing_model: { state: 'not_offered', source_name: 'Sample Source 6', retrieved_at: '2026-11-16' },
    markets_served: { state: 'found', statements: [{ value: 'Country A, Country D', statement_type: 'company_statement', ...SRC(6, '2026-10-01') }] },
    partner_programme: { state: 'not_recorded' },
    contact_path: { state: 'not_recorded' },
  },
  'cmp-h': { withheld: 'held' },
  'cmp-w': { withheld: 'withdrawn' },
};

/** States a cell may be in (#7841 item 2): #7828's five, Not recorded, and the read failure kept apart. */
export const CELL_STATES = ['found', 'not_found', 'not_offered', 'source_unavailable', 'outdated', 'not_recorded', 'unreadable'];

/** #7842 item 1: what a snapshot stores. `source_record_ref` is never among them. */
export const SNAPSHOT_FIELDS = {
  snapshot: ['uid', 'title', 'saved_by', 'saved_at', 'criteria'],
  member: ['uid', 'kept_name', 'review_status'],
  cell: ['value', 'state', 'source_name', 'source_url', 'published_at', 'retrieved_at', 'currency', 'statement_type'],
};

/** #7842 item 3: decided again at every read, never stored as the answer. */
export const LIVE_ONLY = [
  'access decision for each member (held, withdrawn or removed since the save: named, values not served)',
  'fund list verdict per statement (not allowed or no longer republish allowed since the save: named as withheld)',
];

/** A snapshot saved before the fixture changes: the cells as returned, keyed by member uid and kept name. */
export const SNAPSHOT = {
  uid: 'snap-1', title: 'Sample board review', saved_by: 932, saved_at: '2026-11-18 10:00:00',
  criteria: ['buyer', 'customer_segment', 'pricing_model', 'markets_served'],
  members: [
    { uid: 'cmp-a', kept_name: 'Sample Co A', review_status: 'not_recorded' },
    { uid: 'cmp-b', kept_name: 'Sample Co B', review_status: 'admitted' },
  ],
};

/**
 * After the save: Sample Source 1 removed, `markets_served` dropped from the current choice, Sample Co B held. What
 * #7842 says each read shows. `OPEN` names what no issue settles yet.
 */
export const AFTER_SAVE = {
  current: { criteria: ['buyer', 'customer_segment', 'pricing_model'], members: { 'cmp-a': 'listed', 'cmp-b': 'held' } },
  snapshotRead: {
    criteria: SNAPSHOT.criteria, // stored with the snapshot, so the dropped criterion stays in it
    withheld: ['cmp-b'], // held since the save: named, values not served (#7842 item 3)
    sourceRemoved: 'shown as stored, source name and link included; no source_record_ref (#7842 item 1)',
  },
  OPEN: [
    'a criterion retired from #7828\'s vocabulary after a save: kept in the snapshot under its stored label, or named as retired (#7842 does not say)',
    'a removed source\'s link in a snapshot: shown as stored, or marked as no longer reachable (#7842 does not say)',
  ],
};

/* ------------------------------------------------------------------------------------------------------------------
 * Frozen export expectations for #7842 item 4, from the cells above. The columns are the issue's list in its order;
 * a conflict exports one row per statement, each as worded; a named absence exports one row with no value; held and
 * withdrawn members are left out and counted. What the issue does not settle stays in `EXPORT_OPEN`.
 * ---------------------------------------------------------------------------------------------------------------- */

/** #7842 item 4, in its order. `read` is the snapshot's title and date, or 'current values' with the read time. */
export const COMPARISON_EXPORT_COLUMNS = [
  'record_uid', 'name', 'criterion_key', 'criterion_label', 'value', 'state', 'statement_type', 'source_name', 'source_link',
  'licence', 'as_of', 'retrieved_at', 'currency', 'read',
];

export const EXPORT_OPEN = [
  'the words for each state (#7842 asks for "state in words"; no issue or board fixes the words for #7828\'s states yet)',
  'licence words come from #7810\'s publisher reference; the fixture sources have none, so the column reads Not recorded',
  'as_of for a statement: #7828 records published_at, retrieved_at and reviewed_at; which one is "as-of" is not stated (the fixture uses published_at)',
];

const LABEL = Object.fromEntries(CRITERIA_GROUPS.flatMap((g) => g.rows).filter((r) => r.key).map((r) => [r.key, r.label]));
const NR = 'Not recorded';

/**
 * The rows a CSV or JSON export of `read` holds, as objects keyed by `COMPARISON_EXPORT_COLUMNS`, and the members it
 * leaves out. `read` is { label, criteria, members: [{ uid, kept_name, withheld? }] } with cells from `CELLS`.
 */
export function comparisonExportRows(read, cells = CELLS) {
  const rows = []; const leftOut = {};
  for (const m of read.members) {
    const c = cells[m.uid];
    const withheld = m.withheld ?? c?.withheld;
    if (withheld) { leftOut[withheld] = (leftOut[withheld] ?? 0) + 1; continue; }
    for (const key of read.criteria) {
      const cell = c?.[key] ?? { state: 'not_recorded' };
      const base = { record_uid: m.uid, name: m.kept_name, criterion_key: key, criterion_label: LABEL[key], state: cell.state, read: read.label };
      const statements = cell.statements ?? [null];
      for (const s of statements) {
        rows.push({
          ...base, value: s?.value ?? NR, statement_type: s?.statement_type ?? NR,
          source_name: s?.source_name ?? cell.source_name ?? NR, source_link: s?.source_url ?? NR, licence: NR,
          as_of: s?.published_at ?? NR, retrieved_at: s?.retrieved_at ?? cell.retrieved_at ?? NR, currency: s?.currency ?? NR,
        });
      }
    }
  }
  return { rows, leftOut };
}
