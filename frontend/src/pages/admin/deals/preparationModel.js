// D5459-p1 / #5460. The Worker owns validation and capability decisions.
export const PREPARATION_STATES = {
  draft: 'Draft',
  in_review: 'In review',
  changes_requested: 'Changes requested',
  approved: 'Approved',
};

export const PUBLICATION_STATES = {
  unreleased: 'Unreleased',
  published: 'Published',
  withdrawn: 'Withdrawn',
  archived: 'Archived',
};

export const BRIEF = [
  ['title', 'Title'],
  ['summary', 'Short summary', 'long'],
  ['sector', 'Sector'],
  ['website', 'Website'],
  ['description', 'Description', 'long'],
  ['brief_executive_summary', 'Executive summary', 'long'],
  ['brief_investment_thesis', 'Investment thesis', 'long'],
  ['brief_problem_product', 'Problem and product', 'long'],
  ['brief_market', 'Market', 'long'],
  ['brief_team', 'Team', 'long'],
  ['brief_traction', 'Traction', 'long'],
  ['brief_use_of_funds', 'Use of funds', 'long'],
  ['brief_risks_mitigations', 'Risks and mitigations', 'long'],
  ['brief_open_questions', 'Open questions', 'long'],
  ['internal_notes', 'Internal notes', 'long'],
];

export const TERMS = [
  ['instrument', 'Instrument', { SAFE: 'SAFE', 'Convertible Note': 'Convertible note', Equity: 'Equity', SPV: 'SPV' }],
  ['currency', 'Currency', { USD: 'USD' }],
  ['target_raise', 'Target raise (USD)', 'decimal'],
  ['minimum_check', 'Minimum check (USD)', 'decimal'],
  ['valuation_cap', 'Valuation cap (USD)', 'decimal'],
  ['closing_deadline', 'Closing date', 'date'],
  ['spv_jurisdiction', 'SPV jurisdiction'],
  ['carry_pct', 'Carry (%)', 'decimal'],
  ['management_fee_pct', 'Management fee (%)', 'decimal'],
  ['discount_pct', 'Discount (%)', 'decimal'],
  ['pro_rata', 'Pro rata', { none: 'None', pro_rata: 'Pro rata', super_pro_rata: 'Super pro rata' }],
  ['information_rights', 'Information rights', { none: 'None', standard: 'Standard', major_investor: 'Major investor' }],
  ['information_rights_note', 'Information rights note', 'long'],
  ['board_seat', 'Board seat', { none: 'None', observer: 'Observer', seat: 'Board seat' }],
  ['board_seat_count', 'Number of board seats', 'numeric'],
];

const EDIT_FIELDS = [...BRIEF, ...TERMS];
export const EVIDENCE_FIELDS = EDIT_FIELDS.filter(([key]) => key !== 'internal_notes');
const OTHER_LABELS = { evidence_refs: 'Evidence references', lead_partner_id: 'Lead', package_items: 'Package sources' };
export const labelOf = (key) => EDIT_FIELDS.find(([field]) => field === key)?.[1] || OTHER_LABELS[key] || 'Draft';

export const WARNING_TEXT = {
  title_missing: 'Record a title.',
  instrument_missing: 'Record the instrument.',
  currency_missing: 'Record the currency.',
  target_raise_missing: 'Record the target raise.',
  closing_deadline_missing: 'Record the closing date.',
  closing_deadline_passed: 'The saved closing date has passed.',
};

const ERROR_TEXT = {
  unsupported_instrument: 'Choose a supported instrument.',
  unsupported_currency: 'Choose USD.',
  unsupported_value: 'Choose a supported value.',
  minimum_exceeds_target: 'The minimum check must be no greater than the target raise.',
  must_be_positive: 'Enter a positive number.',
  not_a_whole_number: 'Enter a whole number.',
  not_a_decimal: 'Enter a number with up to two decimals.',
  too_many_decimals: 'Use up to two decimals.',
  too_large: 'The value exceeds the limit.',
  too_long: 'Shorten this field.',
  invalid_date: 'Enter a valid calendar date.',
  percent_out_of_range: 'Enter a percentage from 0 to 100.',
  board_seat_count_needs_seat: 'Choose Board seat before adding a seat count.',
  invalid_url: 'Enter a valid web address.',
  unsupported_url_scheme: 'Use an HTTP or HTTPS address.',
  invalid_reference_url: 'Use a valid HTTP or HTTPS address for each link.',
  quoted_reference_needs_source: 'Name the source for each quoted reference.',
  too_many: 'Keep at most 50 evidence references.',
  lead_not_eligible: 'Choose an active admin or partner as the lead.',
  invalid_user_id: 'Choose the lead from the list.',
  // D5457 part 2: the package manifest's own codes (`parseManifest`).
  manifest_not_list: 'The package sources could not be read as a list. Remove them and add them again.',
  manifest_over_bound: 'Keep at most 50 package sources.',
  item_not_object: 'Remove the damaged package source and add it again.',
  item_unknown_field: 'Remove the damaged package source and add it again.',
  item_duplicate: 'Each package source can be added once.',
  kind_unknown: 'Choose sources from the list.',
  kind_forbidden: 'That kind of record can never go into a deal package.',
  ref_invalid: 'Choose sources from the list.',
  version_invalid: 'Choose sources from the list.',
  purpose_unknown: 'Choose what each source is for.',
};
export const fieldError = (code) => ERROR_TEXT[code] || 'Check this value and save again.';

export const EMPTY_REFERENCE = { field: '', kind: 'typed', source: '', url: '' };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function stored(kind, value) {
  const text = String(value ?? '').trim();
  if (!text) return null;
  if (['decimal', 'numeric'].includes(kind) && /^\d+(?:\.\d{1,2})?$/.test(text)) return Number(text);
  return text;
}

function references(value) {
  return Array.isArray(value) ? value.map((entry) => ({
    field: entry.field || null, kind: entry.kind, source: entry.source?.trim() || null, url: entry.url?.trim() || null,
  })) : [];
}

/** The integrated source kinds a package can name today (D5457 `SOURCE_KINDS` with `integrated: true`). */
export const PACKAGE_KINDS = [
  ['data_room_file', 'Data-room document'], ['raise_evidence_item', 'Raise evidence'], ['pitch_deck', 'Pitch deck version'],
];
/** What a package source is for (D5457 `ITEM_PURPOSES`). */
export const PACKAGE_PURPOSES = [
  ['claim_support', 'Supports a claim'], ['counterevidence', 'Counterevidence'], ['risk_assessment', 'Risk assessment'],
  ['control_test', 'Control test'], ['valuation', 'Valuation'], ['publication_attachment', 'Attachment for investors'],
];
export const kindLabel = (kind) => PACKAGE_KINDS.find(([key]) => key === kind)?.[1] || kind;

/** The manifest items in the order and shape the server stores, or [] when none are recorded. */
export function packageItems(value) {
  return Array.isArray(value) ? value.map((item) => ({ kind: item.kind, ref: item.ref, version: item.version ?? null, purpose: item.purpose })) : [];
}

/** A picked source added to the manifest, unless that kind and ref are already in it. */
export function withSource(items, kind, row, purpose = 'claim_support') {
  const list = packageItems(items);
  if (list.some((item) => item.kind === kind && item.ref === row.ref)) return list;
  return [...list, { kind, ref: row.ref, version: row.version ?? null, purpose }];
}

export const DIMENSION_LABELS = {
  content_completeness: 'Content', release_eligibility: 'Release', investor_access: 'Investor access', closing_readiness: 'Closing',
};
/** Each state as a word: no state relies on colour. A check that could not be read is never shown as passed. */
export const CHECK_STATE_TEXT = {
  pass: 'Passed', fail: 'Blocked', unreadable: 'Could not be read', unavailable: 'Not available yet',
  review_required: 'Needs review', not_applicable: 'Not applicable',
};
export const DIMENSION_STATE_TEXT = { ready: 'Ready', blocked: 'Blocked', unreadable: 'Could not be read', review_required: 'Needs review' };

/**
 * D5457 part 3: one queue row's release checks in words. The four dimensions keep the editor's labels and state words
 * (`readinessView`), so the queue and the editor say the same thing about one revision. A row without an answer says
 * why: not read, never saved, not available here. Nothing is ever shown as passed that was not read.
 */
export function queueReadinessView(item) {
  if (!item) return { kind: 'unreadable', text: DIMENSION_STATE_TEXT.unreadable };
  if (item.state === 'no_revision') return { kind: 'unrecorded', text: 'Not recorded: save the draft once to check it' };
  if (item.state === 'not_found') return { kind: 'unavailable', text: 'Not available here' };
  if (item.state !== 'checked' || !item.dimensions) return { kind: 'unreadable', text: DIMENSION_STATE_TEXT.unreadable };
  const dimensions = Object.entries(DIMENSION_LABELS).map(([key, label]) => {
    const d = item.dimensions[key];
    const state = DIMENSION_STATE_TEXT[d?.state] ? d.state : 'unreadable';
    const blocking = Number.isSafeInteger(d?.blocking) && d.blocking > 0 ? d.blocking : 0;
    return { key, label, state, text: DIMENSION_STATE_TEXT[state] + (state === 'blocked' && blocking ? ` (${blocking})` : '') };
  });
  return { kind: 'checked', dimensions };
}

/** The readiness answer as the panel shows it: four dimensions, then the checks that are not passed or not needed. */
export function readinessView(result) {
  const dimensions = Object.entries(DIMENSION_LABELS).map(([key, label]) => {
    const d = result?.dimensions?.[key];
    return { key, label, state: d?.state ?? 'unreadable', text: DIMENSION_STATE_TEXT[d?.state] ?? DIMENSION_STATE_TEXT.unreadable };
  });
  const checks = Array.isArray(result?.checks) ? result.checks : [];
  const open = checks.filter((c) => c.state !== 'pass' && c.state !== 'not_applicable')
    .map((c) => ({ id: c.id, dimension: c.dimension, level: c.level, state: c.state, text: CHECK_STATE_TEXT[c.state] ?? CHECK_STATE_TEXT.unreadable, explanation: c.explanation }));
  return { dimensions, open, passed: checks.filter((c) => c.state === 'pass').length };
}

export function changesFrom(form, base) {
  const changes = {};
  for (const [field, , kind] of EDIT_FIELDS) {
    const value = stored(kind, form[field]);
    if (value !== (base[field] ?? null)) changes[field] = value;
  }
  const evidence = references(form.evidence_refs);
  if (!same(evidence, references(base.evidence_refs))) changes.evidence_refs = evidence;
  // D5457 part 2: the package manifest's items, `{kind, ref, version, purpose}`; none left is "not recorded".
  const items = packageItems(form.package_items);
  if (!same(items, packageItems(base.package_items))) changes.package_items = items.length ? items : null;
  // D5456 part 3: the proposed lead is an id (or null when cleared), chosen from the lead picker.
  const lead = Number.isSafeInteger(form.lead_partner_id) ? form.lead_partner_id : null;
  if (lead !== (Number.isSafeInteger(base.lead_partner_id) ? base.lead_partner_id : null)) changes.lead_partner_id = lead;
  // D10167: the release audience, saved through the same PATCH (D5458-p4). Recipients compare in ascending id order,
  // as the server stores them (owner, 2026-12-10: order does not count), so a pick that only reorders is no change.
  const audience = audienceValue(form.audience_manifest);
  if (!same(audience, audienceValue(base.audience_manifest))) changes.audience_manifest = audience;
  return changes;
}

/** D10167 — a release audience as it is saved: `{ audience, recipients }` with recipients in ascending id order, or null. */
export function audienceValue(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const recipients = Array.isArray(value.recipients) ? [...value.recipients].sort((a, b) => a - b) : [];
  return { audience: value.audience ?? null, recipients };
}

/** Keep the edits made after a save started, even if a user changed a field back while it was in flight. */
export function formAfterSave(form, sentForm, changes) {
  const next = { ...form };
  for (const [key, value] of Object.entries(changes)) {
    if (same(form[key], sentForm[key])) next[key] = value;
  }
  return next;
}

export const issuerKey = (issuer) => JSON.stringify([issuer?.company_id, issuer?.project_id]);

export function assertDraft(detail, uid) {
  if (detail?.preparation?.uid !== uid || !detail.preparation.content
    || !Number.isSafeInteger(detail.revision) || detail.revision < 1
    || !Number.isSafeInteger(detail.issuer?.company_id) || !Number.isSafeInteger(detail.issuer?.project_id)
    || !Array.isArray(detail.capabilities) || !detail.capabilities.includes('read')) {
    throw new Error('Invalid private preparation read');
  }
  return detail;
}

export function needsOutcomeRetry(error) {
  return !error?.status || error.status === 408 || error.status >= 500
    || ['create_outcome_unknown', 'save_outcome_unknown'].includes(error.code);
}

const STATE_TEXT = {
  company_mismatch: 'This project moved to another company. Refresh the project list and choose its current issuer.',
  company_archived: 'This project’s company is archived. Choose another issuer and project.',
  company_not_found: 'The issuing company is unavailable. Refresh the project list.',
  project_not_found: 'This project is unavailable. Refresh the project list.',
  project_has_no_company: 'Link the project to its issuing company before creating a deal.',
  open_preparation_exists: 'This project already has an unreleased draft. Open it or explicitly start a separate round.',
  issuer_reconciliation_required: 'The project’s issuer changed. Reconcile the issuer before saving.',
  preparation_not_editable: 'This preparation is read-only in its current state.',
  preparation_edit_not_permitted: 'Your session cannot edit this preparation.',
  preparation_create_not_permitted: 'Your session cannot create a preparation.',
  content_too_large: 'The draft exceeds 64 KiB. Shorten the brief or references and try again.',
  invalid_fields: 'Check the marked fields. Your edits are kept here.',
};

export function failureText(error) {
  if (error?.code === 'revision_conflict') return 'A newer revision was saved. Your edits are kept here.';
  if (needsOutcomeRetry(error)) return 'The outcome could not be confirmed. Retry the same request to find out.';
  if (error?.status === 423) return 'Writes are suspended for your session.';
  return STATE_TEXT[error?.code] || 'The request was refused. Check the draft and your access before trying again.';
}
