/**
 * D6702 (#6702, H6 of #6680) — the rules and words of HQ's formation editors
 * (boards HQI-05 to HQI-09 of `design/incoming/HQ Formation Console Page.dc.html`):
 * the partner directory and page, the catalogue, the country and form editor,
 * and rules with review and publish. Pure: no React, no request, no clock (a
 * `today` is passed in), so every rule here is tested without mounting.
 *
 * The Worker decides; these functions only say, before a button is pressed,
 * what the Worker would refuse and why, in the same words:
 *   - `verifyBlock`: no signed data agreement (`dpa_missing`, D6692).
 *   - `suspendImpact`: the forms that go offline because this partner is
 *     their only verified partner with formation coverage on.
 *   - `costShown`: `cost_minor` is drawn only when the read carried it, for a
 *     Super Admin (`presentPrice`, D6692); never a 0 in its place.
 *   - `factSaveProblem`: a fact is Recorded only with a value, a source and a
 *     checked date (`fact_unsourced`, D6699 / D4357).
 *   - `publishBlock`: the viewer edited the version (`second_person_required`)
 *     or a required country's counsel sign-off is missing
 *     (`publication_blocked`, D6700).
 */

export const PARTNER_STATUS = Object.freeze({
  draft: { label: 'Draft', tone: 'muted', glyph: '○' },
  verified: { label: 'Verified', tone: 'green', glyph: '✓' },
  suspended: { label: 'Suspended', tone: 'amber', glyph: '❚❚' },
  ended: { label: 'Ended', tone: 'red', glyph: '✕' },
});

export const SERVICE_LABELS = Object.freeze({
  formation: 'Formation',
  registered_agent: 'Registered agent',
  registered_office: 'Registered office',
  company_secretary: 'Company secretary',
  resident_director: 'Resident director',
  contact_person: 'Contact person',
  identity_verification: 'Identity verification',
  structure_memo: 'Structure memo',
  tax_registration: 'Tax registration',
  bank_introduction: 'Bank introduction',
});
export const SERVICES = Object.freeze(Object.keys(SERVICE_LABELS));
export const DATA_ROLES = Object.freeze({ processor: 'Processor', controller: 'Controller', joint_controller: 'Joint controller' });
export const CADENCES = Object.freeze({ one_time: 'One time', monthly: 'Monthly', annual: 'Annual' });

export const FACT_STATUS = Object.freeze({
  recorded: { label: 'Recorded', tone: 'green', glyph: '✓' },
  provisional: { label: 'Provisional', tone: 'violet', glyph: '◇' },
  disputed: { label: 'Disputed', tone: 'amber', glyph: '▲' },
  not_recorded: { label: 'Not recorded', tone: 'muted', glyph: '–' },
});
export const FACT_STATUSES = Object.freeze(['recorded', 'provisional', 'disputed', 'not_recorded']);

export const OFFER_MODE = Object.freeze({
  orderable: 'Orderable', guided: 'Guided', information_only: 'Information only', off: 'Off',
});
export const AVAILABILITY = Object.freeze({
  orderable: { label: 'Orderable', tone: 'green', glyph: '✓' },
  guided: { label: 'Guided', tone: 'violet', glyph: '◐' },
  information_only: { label: 'Information only', tone: 'muted', glyph: '○' },
});

/** The seven order gates as the canvas names them, against the Worker's gate keys (services/formationGates.ts). */
export const GATES = Object.freeze([
  { key: 'published', label: 'Published' },
  { key: 'partner', label: 'Partner verified' },
  { key: 'credential', label: 'Licence valid' },
  { key: 'data_agreement', label: 'Data agreement' },
  { key: 'price', label: 'Price' },
  { key: 'templates', label: 'Templates approved' },
  { key: 'facts', label: 'Facts fresh' },
]);

export const RESTRICTED_KINDS = Object.freeze({ sanctioned: 'Sanctioned', not_served: 'Not served', counsel_only: 'Counsel only' });
export const SOURCE_KINDS = Object.freeze(['statute', 'registry', 'regulator', 'tax_authority', 'counsel', 'provider', 'other']);
export const FEE_COLLECTORS = Object.freeze({ axal: 'Axal', payee: 'Payee', provider: 'Partner' });
export const PACK_PHASES = Object.freeze({ before_filing: 'Before filing', filing: 'Filing', after_filing: 'After filing' });
export const SCENARIO_ROUTES = Object.freeze({
  axal_files: 'Axal files', provider_files: 'Partner files', founder_files: 'Founder files',
  refer_counsel: 'Specialist · refer to counsel', not_offered: 'Not offered',
});
export const RULE_KINDS = Object.freeze({ recommend: 'Recommend', block: 'Block', require: 'Require', warn: 'Warn' });

/** The Worker's ceilings (admin_formation_catalogue.ts REASON_MAX, admin_formation_reviews.ts, formationPartners TEXT_MAX). */
export const REASON_MAX = 500;
export const PARTNER_TEXT_MAX = 2000;

/** The refusals these screens can meet, in the words a person reads. Unknown codes fall back to the Worker's sentence. */
export const FORMATION_REFUSALS = Object.freeze({
  super_admin_required: 'Only a Super Admin can do this.',
  step_up_required: 'Enter your authenticator code to continue. Nothing changed.',
  dpa_missing: 'No signed data agreement. Record it, with the day it was signed, before verifying.',
  partner_not_verified: 'Only a verified partner can be suspended.',
  partner_ended: 'This partner has ended, so its record no longer changes.',
  partner_changed: 'The partner changed while you were working on it. Read it again; nothing changed.',
  revision_conflict: 'Someone saved this row after you opened it. Nothing was saved. Close this and open the row again to see their change.',
  fact_unsourced: 'A fact cannot be saved as Recorded without a source and a checked date. Add both, or save it as Provisional.',
  recheck_required: 'The value, amount or source changed, so the earlier check no longer covers it. Type the day of the new check.',
  fee_unsourced: 'A fee amount needs a source and a checked date. Leave the amount empty until then.',
  version_not_draft: 'This version is no longer a draft, so it cannot be edited. Nothing was saved.',
  draft_open: 'A draft is already open. Edit it, or finish it, before starting another.',
  second_person_required: 'Refused · you edited this version. A different Super Admin publishes it.',
  publication_blocked: 'Blocked · counsel has not signed off this rule set for every country it needs.',
  submission_changed: 'The version changed since you read it. Read it again; nothing changed.',
  reviewer_required: 'Choose admitted counsel for every country that needs a sign-off.',
  admission_required: 'Each reviewer needs admission in that country.',
  reason_required: 'Say why. Nothing was changed.',
});

export function refusalSentence(e, known = FORMATION_REFUSALS) {
  const code = e?.code || e?.data?.code || (typeof e?.data?.error === 'string' ? e.data.error : null);
  if (code && known[code]) return known[code];
  const said = e?.data?.message || e?.message;
  return said && !/^[a-z_]+$/.test(said) ? said : 'That could not be done. Nothing changed. Try again.';
}

export const isSuperAdmin = (viewer) => Number(viewer?.is_super_admin ?? 0) === 1 || viewer?.is_super_admin === true;
export const sameUser = (viewer, id) => viewer?.id != null && id != null && Number(viewer.id) === Number(id);

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "2 Sep 2026" from a YYYY-MM-DD or ISO stamp; null when there is none. */
export function dayText(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v ?? ''));
  if (!m) return null;
  return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}`;
}

let regionNames = null;
/** "United Kingdom" for GB; the code itself when the browser has no names. */
export function countryName(code) {
  const c = String(code || '').toUpperCase();
  if (!/^[A-Z]{2}$/.test(c)) return c || 'No country';
  try {
    regionNames = regionNames || new Intl.DisplayNames(['en'], { type: 'region' });
    return regionNames.of(c) || c;
  } catch { return c; }
}

/** How many minor digits a currency has (2 for GBP, 0 for JPY); 2 when the browser does not know it. */
export function minorDigits(currency) {
  try { return new Intl.NumberFormat('en', { style: 'currency', currency: String(currency || '').toUpperCase() }).resolvedOptions().maximumFractionDigits; } catch { return 2; }
}

/** Integer minor units and a currency as "1,250.00 GBP"; null when there is no amount (never 0). */
export function moneyText(minor, currency) {
  if (minor === null || minor === undefined || !Number.isFinite(Number(minor))) return null;
  const cur = String(currency || '').toUpperCase();
  const digits = minorDigits(cur);
  const n = Number(minor) / 10 ** digits;
  return `${n.toLocaleString('en', { minimumFractionDigits: digits, maximumFractionDigits: digits })} ${cur}`.trim();
}

/** Minor units as the text a field starts with ("120.00"); empty for no amount. */
export const minorToText = (minor, currency) => (minor == null ? '' : (Number(minor) / 10 ** minorDigits(currency)).toFixed(minorDigits(currency)));

/* ------------------------------------------------------------------ *
 * Partners (HQI-05, HQI-06)
 * ------------------------------------------------------------------ */

export const partnerName = (p) => p?.partner?.name || p?.partner?.company || 'Unnamed partner firm';

/** The current price of a coverage row on `today`: the newest one in force. */
export function currentPrice(coverage, today) {
  const list = (coverage?.prices || []).filter((p) => p.effective_from <= today && (!p.effective_to || p.effective_to > today));
  return list.sort((a, b) => (a.effective_from < b.effective_from ? 1 : -1))[0] || null;
}

/** The soonest expiry among a partner's current licences, or the latest expired one when none is current. */
export function nextLicenceExpiry(credentials = []) {
  const current = credentials.filter((c) => c.current).map((c) => c.valid_until).sort();
  if (current.length) return { on: current[0], expired: false };
  const past = credentials.map((c) => c.valid_until).filter(Boolean).sort();
  return past.length ? { on: past[past.length - 1], expired: true } : null;
}

const formOf = (v) => `${v.country}·${v.form_key}`;

/** The Worker's gate on a partner's licence: a current one for the form's country. */
const licensedIn = (p, country) => (p.credentials || []).some((c) => c.country === country && c.current);

/** Every country · form a verified, signed and licensed partner covers for formation with the row on, and the partners that do. */
export function formationCover(details = []) {
  const by = new Map();
  for (const p of details) {
    if (!p || p.status !== 'verified') continue;
    for (const v of p.coverage || []) {
      if (v.service !== 'formation' || !v.on || !p.data_terms?.dpa_signed_on || !licensedIn(p, v.country)) continue;
      const k = formOf(v);
      if (!by.has(k)) by.set(k, { country: v.country, form_key: v.form_key, partners: [] });
      const row = by.get(k);
      if (!row.partners.some((x) => x.uid === p.uid)) row.partners.push({ uid: p.uid, name: partnerName(p) });
    }
  }
  return [...by.values()].sort((a, b) => (formOf(a) < formOf(b) ? -1 : 1));
}

/** HQI-05's note: the forms with one eligible partner only. */
export const singlePartnerForms = (details) => formationCover(details).filter((f) => f.partners.length === 1);

/**
 * HQI-06B: what suspending (or ending) `partner` takes offline — the forms it
 * is the only verified partner for — and what stays orderable through others.
 * Computed from the partner reads; the Worker switches the coverage off.
 */
export function suspendImpact(partner, details = []) {
  const others = details.filter((d) => d && d.uid !== partner?.uid);
  const mine = formationCover([partner]).map((f) => ({ country: f.country, form_key: f.form_key }));
  const rest = formationCover(others);
  const offline = [];
  const stays = [];
  for (const f of mine) {
    const through = rest.find((r) => formOf(r) === formOf(f));
    if (through) stays.push({ ...f, through: through.partners.map((x) => x.name) });
    else offline.push(f);
  }
  const coverageOn = (partner?.coverage || []).filter((v) => v.on).length;
  return { offline, stays, coverageOn };
}

export const formLabel = (f) => `${countryName(f.country)} ${f.form_key}`;

/** "This takes 2 forms offline at once: …" — the line Suspend names before it confirms. */
export function impactSentence(impact, verb = 'Suspending') {
  if (!impact.offline.length && !impact.stays.length) return `${verb} this partner takes no form offline: it makes no form orderable today.`;
  if (!impact.offline.length) return `${verb} this partner takes no form offline: every form it covers has another verified partner.`;
  const n = impact.offline.length;
  return `This takes ${n} form${n === 1 ? '' : 's'} offline at once: ${impact.offline.map(formLabel).join(', ')}, where this partner is the only eligible partner.`;
}

/** Why Verify cannot be pressed now, or null. The checklist's first missing item names it. */
export function verifyBlock(partner, viewer) {
  if (!partner) return 'Partner not read';
  if (partner.status === 'ended') return 'Partner ended';
  if (partner.status === 'verified') return 'Already verified';
  if (!partner.data_terms?.dpa_signed_on) return 'No signed data agreement';
  if (!isSuperAdmin(viewer)) return 'Super Admin only';
  return null;
}

/** The Verify sheet's checklist, each line met or not, from the partner read. */
export function verifyChecklist(partner) {
  const d = partner?.data_terms || {};
  const creds = partner?.credentials || [];
  const current = creds.filter((c) => c.current);
  const cover = partner?.coverage || [];
  return [
    { key: 'contract', ok: partner?.deal_id != null, text: partner?.deal_id != null ? `Contract on file · partner deal #${partner.deal_id}` : 'Contract · no partner deal linked' },
    { key: 'dpa', ok: Boolean(d.dpa_signed_on), text: d.dpa_signed_on ? `Data agreement · signed ${dayText(d.dpa_signed_on)}` : 'Data agreement · not signed' },
    { key: 'licences', ok: current.length > 0, text: current.length ? `Licences · ${current.length} current` : creds.length ? 'Licences · none current' : 'Licences · none recorded' },
    { key: 'coverage', ok: cover.length > 0, text: cover.length ? `Coverage · ${[...new Set(cover.map((v) => `${countryName(v.country)} ${v.form_key}`))].join(', ')}` : 'Coverage · none recorded' },
  ];
}

/** Suspend is for a verified partner; End for any partner not ended. Both are the Super Admin's. */
export function statusActionBlock(partner, viewer, to) {
  if (!partner) return 'Partner not read';
  if (partner.status === 'ended') return 'Partner ended';
  if (to === 'suspended' && partner.status !== 'verified') return 'Only a verified partner is suspended';
  if (!isSuperAdmin(viewer)) return 'Super Admin only';
  return null;
}

/** Cost is drawn only when the read carried it and the viewer is a Super Admin. */
export const costShown = (partner, viewer) => Boolean(partner?.cost_visible) && isSuperAdmin(viewer);

/* ------------------------------------------------------------------ *
 * Catalogue (HQI-07) and the editor (HQI-08)
 * ------------------------------------------------------------------ */

/** The published current version and the open draft (or the one in review), from `versions()`. */
export function versionBar(versions = []) {
  const current = versions.find((v) => v.is_current && v.status === 'published') || null;
  const open = versions.find((v) => v.status === 'draft' || v.status === 'in_review') || null;
  return { current, open };
}

/** The forms of a version's content, joined to the founder read's availability (which is the published version's). */
export function catalogueRows(content, published = null) {
  const forms = content?.forms || [];
  const avail = new Map((published?.forms || []).map((f) => [f.key, f.availability]));
  return forms.map((f) => ({
    key: f.form_key, label: f.label, country: f.country, subdivision: f.subdivision ?? null,
    offer_mode: f.offer_mode, legacy: f.legacy_gate != null && f.legacy_gate !== '' && f.legacy_gate !== '0',
    availability: avail.get(f.form_key) ?? null, availability_read: published != null,
  })).sort((a, b) => (`${a.country}${a.label}` < `${b.country}${b.label}` ? -1 : 1));
}

/**
 * What the Order gates cell can say. The Worker computes the nine gates on
 * every read but returns them to no HQ route on main, so the cell says what is
 * known: a legacy form keeps its price-only gate; an orderable published form
 * met every gate; a form whose offer mode is orderable but which reads as not
 * orderable failed at least one, unnamed.
 */
export function gatesKnown(row) {
  if (row.legacy) return { kind: 'legacy', text: 'Legacy gate: price only' };
  if (row.availability === 'orderable') return { kind: 'all', text: 'All seven gates met' };
  if (row.offer_mode === 'orderable' && row.availability) return { kind: 'some_failed', text: 'A gate is not met · which one is not read here' };
  if (row.offer_mode && row.offer_mode !== 'orderable') return { kind: 'mode', text: `Offer mode is ${OFFER_MODE[row.offer_mode] || row.offer_mode}` };
  if (row.availability_read === false) return { kind: 'unknown', text: 'Not known until availability reads' };
  return { kind: 'unread', text: 'Not published in the current version' };
}

export const catalogueFoot = (rows) => {
  const countries = new Set(rows.map((r) => r.country)).size;
  const count = (a) => rows.filter((r) => r.availability === a).length;
  const forms = `${rows.length} form${rows.length === 1 ? '' : 's'} in ${countries} countr${countries === 1 ? 'y' : 'ies'}`;
  if (rows.some((r) => r.availability_read === false)) return `${forms} · how many are orderable is not known`;
  return `${forms} · ${count('orderable')} orderable, ${count('guided')} guided, ${count('information_only')} information only`;
};

/** A fact's save, checked as the Worker will: Recorded needs a value, a source and a checked date. */
export function factSaveProblem({ status, value, source_id, checked_on } = {}) {
  if (status !== 'recorded') return null;
  const missing = [];
  if (value == null || String(value).trim() === '') missing.push('a value');
  if (source_id == null || source_id === '') missing.push('a source');
  if (!checked_on) missing.push('a checked date');
  return missing.length ? FORMATION_REFUSALS.fact_unsourced : null;
}

export function feeSaveProblem({ amount_cents, source_id, checked_on } = {}) {
  if (amount_cents == null || amount_cents === '') return null;
  return source_id == null || source_id === '' || !checked_on ? FORMATION_REFUSALS.fee_unsourced : null;
}

export function reasonProblem(reason, min = 1) {
  const t = String(reason ?? '').trim();
  if (t.length < min) return min > 1 ? `Say why, in at least ${min} characters.` : 'Say why.';
  if (t.length > REASON_MAX) return `The reason is at most ${REASON_MAX} characters.`;
  return null;
}

/** "12.50" typed for a currency as integer minor units; null for an empty field; NaN for a typo. */
export function minorFrom(text, currency = 'USD') {
  const t = String(text ?? '').replace(/,/g, '').trim();
  if (!t) return null;
  if (!/^\d+(\.\d+)?$/.test(t)) return NaN;
  const digits = minorDigits(currency);
  const [whole, frac = ''] = t.split('.');
  if (frac.length > digits) return NaN;
  return Number(whole) * 10 ** digits + Number((frac + '0'.repeat(digits)).slice(0, digits) || 0);
}

/** The rows of one form inside a version's content. */
export function formContent(content, formKey) {
  const of = (list) => (content?.[list] || []).filter((x) => x.form_key === formKey);
  return {
    form: (content?.forms || []).find((f) => f.form_key === formKey) || null,
    facts: of('facts').sort((a, b) => (a.fact_key < b.fact_key ? -1 : 1)),
    fees: of('fees'),
    pack: of('pack').sort((a, b) => (Number(a.position) - Number(b.position)) || (a.item_key < b.item_key ? -1 : 1)),
    scenarios: of('scenarios'),
  };
}

/** The diff's changes that touch one form. */
export const formChanges = (diff, formKey) => (diff?.changes || []).filter((c) => c?.key?.form_key === formKey);

export const changeLine = (c) => {
  const what = c.key?.fact_key || c.key?.line_key || c.key?.item_key || c.key?.scenario_key || c.key?.form_key || c.entity;
  if (c.change === 'added') return { what, text: `Added (${c.entity})` };
  if (c.change === 'removed') return { what, text: `Removed (${c.entity})` };
  return { what, fields: (c.fields || []).map((f) => ({ field: f.field, from: shown(f.from), to: shown(f.to) })) };
};
const shown = (v) => (v === null || v === undefined ? 'empty' : typeof v === 'object' ? JSON.stringify(v) : String(v));

/** The staleness of a fact on `today` against the catalogue's allowed age: the attention read decides; this only words it. */
export function attentionRows(attention) {
  const list = [
    ...(attention?.disputed || []).map((x) => ({ ...x, why: 'disputed' })),
    ...(attention?.stale || []).map((x) => ({ ...x, why: x.checked_on ? 'stale' : 'unchecked' })),
  ];
  return list.map((x) => ({
    ...x,
    label: x.why === 'disputed' ? 'Disputed' : x.why === 'unchecked' ? 'No checked date' : `Older than ${Math.round(Number(attention?.max_age_days || 183) / 30.5)} months`,
  }));
}

/* ------------------------------------------------------------------ *
 * Rules and publish (HQI-09)
 * ------------------------------------------------------------------ */

/** Each country that needs counsel, with its sign-off state, from the review read. */
export function signOffs(review) {
  const req = review?.required_countries || [];
  const rows = review?.reviews || [];
  return req.map((country) => {
    const r = rows.find((x) => x.jurisdiction === country);
    const state = !r ? 'not_assigned' : r.decision === 'approved' && Number(r.admitted) === 1 ? 'approved'
      : r.decision === 'not_approved' ? 'not_approved' : 'pending';
    return { country, state, reviewer_id: r?.reviewer_id ?? null, decided_at: r?.decided_at ?? null };
  });
}

export const SIGN_OFF_WORDS = Object.freeze({
  approved: 'Signed off', pending: 'Waiting on counsel', not_approved: 'Not approved', not_assigned: 'No counsel assigned',
});

/** Why Submit for review cannot be pressed, or null. */
export function submitBlock(review, viewer) {
  if (!review) return 'Version not read';
  if (review.status !== 'draft') return review.status === 'in_review' ? 'Already in review' : 'Only a draft is submitted';
  if (!viewer) return 'Sign in again';
  return null;
}

/**
 * Why Publish cannot be pressed, or null. In the canvas's order: not in review,
 * not a Super Admin, the viewer edited this version (a different Super Admin
 * publishes), then a needed counsel sign-off missing.
 */
export function publishBlock(review, viewer) {
  if (!review) return 'Version not read';
  if (review.status === 'draft') return 'Submit for review first';
  if (review.status !== 'in_review') return 'Not in review';
  if (!isSuperAdmin(viewer)) return 'Super Admin only';
  const reasons = [];
  if (sameUser(viewer, review.last_editor_id)) reasons.push('Not you: you edited this version');
  const missing = signOffs(review).filter((s) => s.state !== 'approved');
  if (missing.length) reasons.push(`Blocked until counsel signs off ${missing.map((s) => countryName(s.country)).join(', ')}`);
  return reasons.length ? reasons.join('. ') : null;
}

/** A rule's JSON as one short line: the stored rule has no label, so its own words are shown. */
export function ruleText(rule) {
  if (rule == null) return 'Empty rule';
  if (typeof rule === 'string') return rule;
  const parts = [];
  for (const [k, v] of Object.entries(rule)) parts.push(`${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`);
  const s = parts.join(' · ');
  return s.length > 160 ? `${s.slice(0, 157)}…` : s;
}
