/**
 * D6708 (#6708, INC13–INC18) — the founder's formation case, pure, so the
 * tests read it without a browser. `CaseFlow.jsx` draws it.
 *
 * Four steps before the tracker: Confirm and answer · Compare and choose ·
 * People and details · Review and pay. Everything is the case on the server
 * (`/api/formation/cases`, D6703), so a second device opens the same case.
 *
 * WHAT IT NEVER DEFINES. No option, fact, fee, country or legal line lives
 * here: options, reasons and requirements are the Worker's rule output
 * (D6704), availability and fee lines are the catalogue's (D6693, D6707),
 * country names come from `Intl.DisplayNames` over the Worker's ISO codes,
 * and the only legal line is the notice the options read returns. No tax
 * figure, no promised duration, never "best for you".
 */
import { NOT_RECORDED } from '../../lib/absence.js';
import { fmtCents } from '../../lib/incorporationPricing.js';

export const CASE_STEPS = Object.freeze([
  { id: 'answer', label: 'Confirm and answer' },
  { id: 'options', label: 'Compare and choose' },
  { id: 'people', label: 'People and details' },
  { id: 'review', label: 'Review and pay' },
]);
export const caseStepLine = (i) => `Step ${i + 1} of ${CASE_STEPS.length} · ${CASE_STEPS[i]?.label || ''}`;

export const LEGACY_DESK = 'Recorded by the Axal VC formation desk · no partner assigned yet';
export const PARTNER_FILES = 'The formation partner Axal VC assigns · accepts the case after you pay';
export const NO_PARTNER = 'No partner assigned yet';
export const SAVED_ON_CASE = 'Your answers stay saved if you leave. Nothing is ordered on this step.';
export const CHECKING = 'We are checking your details';
export const NOT_ALL_COUNTRIES = 'Alphabetical by country, not ranked. Choosing a form outside your options asks why.';
export const SPECIALIST_LINE = 'Your answers mean a licensed adviser should look at the structure before anyone files. No option, price or payment is shown on this route.';
export const NOTHING_SENT = 'Nothing is sent to a partner until you pay and the partner accepts the case.';
export const WORDING_PENDING = 'Wording pending counsel';
export const PAY_NEXT = 'Next: the payment step. Paying starts your case with the party that files it; Axal VC charges only the line it collects.';
export const NOT_SUMMED = 'Lines in different currencies are never added together.';

// ---------------------------------------------------------------- countries

let regionNames = null;
/** "GB" → the region's English name, from the runtime, never a list typed here. */
export function countryName(code) {
  if (typeof code !== 'string' || !/^[A-Z]{2}$/.test(code)) return null;
  try {
    regionNames ||= new Intl.DisplayNames(['en'], { type: 'region' });
    const name = regionNames.of(code);
    return name && name !== code ? name : code;
  } catch { return code; }
}

// ---------------------------------------------------------------- what we already know (INC13)

/** The store a pre-filled value came from, in the founder's words. */
export function sourceLabel(store, { subject = 'project', whose = null } = {}) {
  switch (store) {
    case 'projects': case 'projects.name': case 'project_members': return 'from your project';
    case 'company_profiles.company_name': case 'user_company_links': case 'company_officers': return 'from your company';
    case 'company_locations': case 'company_locations.country': return 'from your company’s locations';
    case 'users.name': return subject === 'company' ? 'from your company' : 'from your project';
    case 'users.country': case 'users.nationality': return whose ? `from ${whose}’s profile` : 'from your profile';
    case 'cap_table_scenarios.inputs_json': return 'from your cap table';
    default: return store ? 'from your workspace' : 'entered on this case';
  }
}

/**
 * The rows of "What we already know": each value with its source label.
 * `viewerId` marks the founder's own row "(you)" and "your profile".
 */
export function knownRows(prefill, { viewerId = null, subject = 'project', founders = null } = {}) {
  const values = prefill?.values || {};
  const prov = prefill?.provenance || {};
  const rows = [];
  if (subject === 'project' && values.project) rows.push({ key: 'project', label: 'Project name', value: values.project.name || NOT_RECORDED, source: sourceLabel(prov.project || 'projects') });
  if (subject === 'company') rows.push({ key: 'company', label: 'Company', value: values.company_name || NOT_RECORDED, source: values.company_name ? sourceLabel(prov.company_name) : 'not recorded on your company' });
  const people = founders || values.founders || [];
  if (people.length) {
    rows.push({ key: 'founders', label: 'Founders', value: people.map((f) => `${f.name || NOT_RECORDED}${f.user_id === viewerId ? ' (you)' : ''}`).join(' · '), source: sourceLabel(prov['founders.0.name'] || 'users.name', { subject }) });
  }
  people.forEach((f, i) => {
    const mine = f.user_id === viewerId;
    rows.push({
      key: `lives.${f.user_id}`, label: `Where ${mine ? 'you live' : `${f.name || 'this founder'} lives`}`,
      value: countryName(f.residence_country) || NOT_RECORDED,
      source: f.residence_country ? sourceLabel(prov[`founders.${i}.residence_country`] || 'users.country', { whose: mine ? null : f.name }) : 'not recorded on the profile',
    });
  });
  if (subject === 'project') rows.push({ key: 'legal', label: 'Legal facts', value: 'Not applicable', source: 'a project has no company record yet' });
  return rows;
}

// ---------------------------------------------------------------- the five questions (INC13)

/** The questions' words and choices. Each choice maps to the Worker's recorded answer keys, below. */
export const QUESTIONS = Object.freeze([
  { key: 'lives', text: 'Where does each founder live and work?' },
  { key: 'runs', text: 'Who runs it day to day?' },
  { key: 'funding', text: 'How are the first 18 months paid for?', choices: [['own', 'Your own money'], ['grants', 'Grants'], ['investors', 'Angel or seed investors'], ['revenue', 'Revenue']],
    follow: { key: 'investor_request', text: 'Has an investor asked in writing for a company formed in the US?', choices: [['no', 'No'], ['yes', 'Yes, and I will name the document']] } },
  { key: 'activity', text: 'Does the business do a regulated or special activity?', choices: [['none', 'None of these'], ['payments', 'Payments or money'], ['health', 'Health'], ['fund', 'Funds or investment advice'], ['regulated', 'Something else regulated']] },
  { key: 'exists', text: 'What already exists?', choices: [['nothing', 'Nothing yet'], ['company_elsewhere', 'A company elsewhere'], ['spinout', 'University IP or a spinout'], ['contracts', 'Contracts in someone’s name']] },
]);
export const MAX_QUESTIONS_ON_SCREEN = 5;

export const emptyChoices = () => ({ lives_confirmed: false, runs: '', runs_country: '', funding: '', investor_request: '', investor_document: '', activity: '', exists: '' });

/** The founders as answered: the pre-fill, with any residence the founder changed on this case. */
export function answeredFounders(prefill, edits = {}) {
  return (prefill?.values?.founders || []).map((f) => ({
    user_id: f.user_id, name: f.name,
    residence_country: Object.prototype.hasOwnProperty.call(edits, f.user_id) ? edits[f.user_id] : f.residence_country,
    nationality: f.nationality ?? null,
  }));
}

/** The management country: the chosen founder's residence, or the country picked for someone else. */
export function managementCountry(choices, founders) {
  if (choices.runs === 'someone_else') return /^[A-Z]{2}$/.test(choices.runs_country) ? choices.runs_country : null;
  const f = founders.find((x) => String(x.user_id) === String(choices.runs));
  return f && /^[A-Z]{2}$/.test(f.residence_country || '') ? f.residence_country : null;
}

/** Whether every question is answered. A pre-filled answer counts only once confirmed. */
export function answeredCount(choices, founders) {
  let n = 0;
  if (choices.lives_confirmed && founders.length && founders.every((f) => f.residence_country)) n += 1;
  if (managementCountry(choices, founders)) n += 1;
  if (choices.funding && (choices.investor_request === 'no' || (choices.investor_request === 'yes' && choices.investor_document.trim()))) n += 1;
  if (choices.activity) n += 1;
  if (choices.exists) n += 1;
  return n;
}

/**
 * The answers object saved on the case (D6703), in the Worker's keys
 * (`FormationAnswers`, D6704). The raw choices ride along under `questions`
 * so another device shows the same screen.
 */
export function answersPayload(choices, prefill, edits = {}, extra = {}) {
  const founders = answeredFounders(prefill, edits);
  const operating = prefill?.values?.operating_countries?.length
    ? prefill.values.operating_countries
    : [...new Set(founders.map((f) => f.residence_country).filter(Boolean))];
  const out = {
    ...extra,
    founders: founders.map((f) => ({ user_id: f.user_id, residence_country: f.residence_country ?? null, nationality: f.nationality ?? null })),
    operating_countries: operating,
    questions: { ...choices },
    grant: choices.funding === 'grants',
    written_us_investor_requirement: choices.investor_request === 'yes',
    payments: choices.activity === 'payments', health: choices.activity === 'health', fund: choices.activity === 'fund', regulated: choices.activity === 'regulated',
    flip: choices.exists === 'company_elsewhere', spinout: choices.exists === 'spinout',
  };
  const home = managementCountry(choices, founders);
  if (home) out.management_country = home;
  if (choices.investor_request === 'yes' && choices.investor_document.trim()) out.us_investor_requirement_document = choices.investor_document.trim();
  return out;
}

/** The screen's choices back from a saved answers set (any device). */
export function choicesFromAnswers(values) {
  const base = emptyChoices();
  const q = values && typeof values.questions === 'object' && values.questions ? values.questions : {};
  for (const k of Object.keys(base)) if (typeof q[k] === typeof base[k]) base[k] = q[k];
  return base;
}

/** The residence edits a saved answers set holds, against the pre-fill. */
export function editsFromAnswers(values, prefill) {
  const out = {};
  for (const f of values?.founders || []) {
    const pre = (prefill?.values?.founders || []).find((p) => p.user_id === f.user_id);
    if (pre && f.residence_country && f.residence_country !== pre.residence_country) out[f.user_id] = f.residence_country;
  }
  return out;
}

/** Where a case resumes: the furthest step its own record supports. */
export function resumeStep(view, { chosen = false } = {}) {
  const stage = view?.case?.stage;
  if (stage === 'quoted') return 3;
  if (stage === 'details') return 2;
  if (stage === 'chosen' || chosen) return 2;
  // Owner decision A (#6708, 2026-12-10): a case saved with a question skipped reopens on step 1, the same rule
  // that holds "Show my options" there, so no comparison is drawn from partial answers.
  const values = view?.answers?.values;
  if (values?.questions && answeredCount(choicesFromAnswers(values), answeredFounders(view?.prefill, editsFromAnswers(values, view?.prefill))) >= 5) return 1;
  return 0;
}

// ---------------------------------------------------------------- options to compare (INC14–INC16)

export const AVAILABILITY = Object.freeze({
  orderable: { label: 'Can be ordered now', tone: 'ok' },
  guided: { label: 'Guided by Axal VC', tone: 'info' },
  information_only: { label: 'Not available to order yet', tone: 'neutral' },
});

const day = (s) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || ''));
  return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : null;
};
export const words = (key) => String(key || '').replace(/[_:]+/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

/** "[Source] · checked 3 Nov 2026", or the honest absence. */
export function sourceLine(source, checkedOn) {
  const title = source && typeof source === 'object' ? source.title : null;
  if (!title) return 'no sourced fact yet';
  const d = day(checkedOn);
  return `${title} · ${d ? `checked ${d}` : 'no checked date'}`;
}

/** One fee line as a card or the review draws it: amount, currency, who is paid and who collects. */
export function feeLine(line) {
  const known = Number.isInteger(line?.amount_cents) && line.amount_cents > 0;
  const who = line?.collected_by === 'axal' && (line?.timing === 'at_order' || !line?.timing) ? 'charged now by Axal VC'
    : line?.collected_by === 'partner' ? `billed to you by ${line?.billed_by || line?.payee_name || 'the partner'}`
      : line?.payee === 'government' || line?.collected_by === 'government' ? `paid at filing${line?.payee_name ? ` to ${line.payee_name}` : ''}`
        : 'paid at filing';
  return {
    key: String(line?.key ?? ''), label: String(line?.label || NOT_RECORDED),
    amount: known ? fmtCents(line.amount_cents, line.currency || 'usd') : NOT_RECORDED,
    currency: String(line?.currency || '').toUpperCase() || null, known, who,
    timing: line?.timing || null, optional: !!line?.optional,
    source: line?.source ? `${line.source} · ${day(line.checked_on) ? `checked ${day(line.checked_on)}` : 'no checked date'}` : null,
  };
}

/**
 * One option card: the Worker's rule output for the form (why, what would
 * change it, its requirements with sources) beside the catalogue's
 * availability and fee lines. `legacyIds` is the Worker's list of forms still
 * on today's track (`GET /api/legal/jurisdictions`), so a legacy-gated form
 * names the formation desk.
 */
export function optionCard(option, catalogueForm, legacyIds = []) {
  const availability = AVAILABILITY[catalogueForm?.availability] || AVAILABILITY.information_only;
  const orderable = catalogueForm?.availability === 'orderable';
  const legacy = legacyIds.includes(option.form_key);
  return {
    key: option.form_key, label: option.label,
    country: countryName(catalogueForm?.jurisdiction?.country) || null,
    availability, orderable, specialist: option.path === 'specialist',
    why: Array.isArray(option.reasons) ? option.reasons : [],
    change: Array.isArray(option.what_would_change_it) ? option.what_would_change_it : [],
    requirements: (option.requirements || []).map((r) => ({ key: r.key, label: words(r.key), value: r.value ?? NOT_RECORDED, source: sourceLine(r.source, r.checked_on), recorded: r.status === 'recorded' })),
    fees: (catalogueForm?.fees || []).map(feeLine),
    files: legacy ? LEGACY_DESK : orderable ? PARTNER_FILES : NO_PARTNER,
  };
}

/** "See all countries": the catalogue as information, alphabetical by country, never ranked. */
export function allCountries(catalogue, legacyIds = []) {
  return (catalogue?.forms || []).map((f) => ({
    key: f.key, label: f.label, country: countryName(f.jurisdiction?.country) || NOT_RECORDED,
    availability: AVAILABILITY[f.availability] || AVAILABILITY.information_only,
    files: legacyIds.includes(f.key) ? LEGACY_DESK : f.availability === 'orderable' ? PARTNER_FILES : NO_PARTNER,
  })).sort((a, b) => a.country.localeCompare(b.country) || a.label.localeCompare(b.label));
}

/** The Worker's refusals on the options read, in the founder's words. */
export function optionsRefusal(error) {
  const code = error?.code || error?.body?.code;
  if (code === 'options_off') return { kind: 'off' };
  if (code === 'comparison_not_recorded') return { kind: 'empty' };
  if (code === 'formation_case_locked') return { kind: 'locked' };
  if (code === 'formation_case_moved') return { kind: 'moved' };
  return { kind: 'unread' };
}

/** What the choice records, for the choice sheet (INC16). */
export function choiceRecord(card, { notShown = false, notice = null, answeredOn = null } = {}) {
  return [
    ['The option', `${card.label}${card.country ? ` · ${card.country}` : ''}`],
    ['Your answers', 'The five answers saved on this case'],
    ['The notice shown', notice?.version ? `With the options (${notice.version})` : 'With the options'],
    ...(notShown ? [['Not among your options', 'Recorded, with your reason']] : []),
    ...(answeredOn ? [['The date', answeredOn]] : []),
  ];
}

/** The body the choice route takes (D6704). A specialist option is never chosen with `self`. */
export function choiceBody({ suggestion, card, reason, revision, waiver = null }) {
  const body = { suggestion_uid: suggestion.suggestion_uid, form_key: card.key, notice_hash: suggestion.notice_hash, own_reason: String(reason || '').trim(), revision };
  if (!card.specialist) return { ...body, confirmation: 'self' };
  if (waiver) return { ...body, confirmation: 'waiver', waiver_notice_hash: waiver.sha256 };
  return null;
}

// ---------------------------------------------------------------- people and details (INC17)

export const ROLE_WORDS = Object.freeze({ director: 'Director', shareholder: 'Shareholder', beneficial_owner: 'Beneficial owner', secretary: 'Company secretary', resident_director: 'Resident director', contact_person: 'Contact person', legal_representative: 'Legal representative', president: 'President', managing_director: 'Managing director', deputy: 'Deputy' });
export const DEFAULT_ROLES = Object.freeze(['director', 'shareholder', 'beneficial_owner']);

/** "60%" from basis points; a share is never invented. */
export const pct = (bps) => (Number.isInteger(bps) ? `${Number((bps / 100).toFixed(2))}%` : NOT_RECORDED);
/** "60" or "60.5" → 6000 / 6050 basis points, or null. */
export function bpsOf(text) {
  const s = String(text ?? '').trim();
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(s)) return null;
  const n = Math.round(Number(s) * 100);
  return n >= 0 && n <= 10000 ? n : null;
}

/** The pre-filled founders not yet on the case's people, to add with one action each. */
export function foundersToAdd(prefill, people) {
  const on = new Set((people || []).map((p) => p.user_id).filter((x) => x != null));
  return (prefill?.values?.founders || []).filter((f) => !on.has(f.user_id));
}

/** The requirement lines and whether payment is closed by them (blocked before payment, not after). */
export function requirementState(read) {
  const r = read?.requirements || {};
  const needs = Array.isArray(r.needs) ? r.needs : [];
  return {
    complete: r.ownership_complete === true && needs.length === 0,
    ownership: pct(r.ownership_bps), ownershipComplete: r.ownership_complete === true,
    needs: needs.map((n) => ({ key: n.requirement, label: words(n.requirement), partnerCovers: !!n.partner_covers })),
  };
}

// ---------------------------------------------------------------- review and pay (INC18)

/** The case quote's lines grouped by who collects and when, never summed across currencies. */
export function feeGroups(quote) {
  const lines = (Array.isArray(quote?.lines) ? quote.lines : []).map((l) => ({ ...feeLine(l), raw: l }));
  const recurring = (l) => ['yearly', 'monthly'].includes(l.raw.timing) || !!l.raw.interval;
  const groups = [
    { key: 'axal', title: 'Charged now by Axal VC', lines: lines.filter((l) => !l.optional && !recurring(l) && l.raw.collected_by === 'axal') },
    { key: 'partner', title: 'Billed to you by the partner', lines: lines.filter((l) => !l.optional && !recurring(l) && l.raw.collected_by === 'partner') },
    { key: 'filing', title: 'Paid at filing', lines: lines.filter((l) => !l.optional && !recurring(l) && !['axal', 'partner'].includes(l.raw.collected_by)) },
    { key: 'later', title: 'Year two and after', lines: lines.filter((l) => !l.optional && recurring(l)) },
    { key: 'optional', title: 'Optional, not in any total', lines: lines.filter((l) => l.optional) },
  ];
  const partnerName = lines.find((l) => l.raw.collected_by === 'partner' && (l.raw.billed_by || l.raw.payee_name));
  if (partnerName) groups[1].title = `Billed to you by ${partnerName.raw.billed_by || partnerName.raw.payee_name}`;
  return groups.filter((g) => g.lines.length);
}

/** The totals, one per currency, and what Axal VC charges now (the Axal lines only). */
export function chargeLine(quote) {
  const totals = (Array.isArray(quote?.totals) ? quote.totals : []).map((t) => ({
    currency: String(t.currency || '').toUpperCase(),
    amount: Number.isInteger(t.amount_cents) && t.amount_cents > 0 ? fmtCents(t.amount_cents, t.currency) : NOT_RECORDED,
    complete: t.complete === true,
  }));
  const c = quote?.charge;
  const known = c && Number.isInteger(c.amount_cents) && c.amount_cents > 0;
  return {
    totals, many: totals.length > 1,
    charge: known ? `${fmtCents(c.amount_cents, c.currency)} ${String(c.currency).toUpperCase()}` : null,
    chargeLine: known ? 'equals the lines collected by Axal VC' : 'Not recorded · one of the lines Axal VC collects is not known yet',
  };
}

/**
 * Whether the review draws a pay action: only when the case can be paid
 * (the adapter's `casePayment`), the chosen form is orderable, nothing
 * blocks it, and the charge is known. A form that is not orderable never has one.
 */
export function canPay({ payment, orderable, requirements, quote, held }) {
  return !!(payment?.available && orderable && requirements?.complete && !held && chargeLine(quote).charge);
}

// ---------------------------------------------------------------- the device draft, once (INC5a → the case)

/**
 * An older device draft (`incorporate:draft`) moves into the case once: its
 * company details become the case's details, then the draft is cleared. No
 * recommendation or jurisdiction from the draft is carried: those are the
 * case's own options now.
 */
export function draftDetails(draft) {
  const f = draft && typeof draft === 'object' && draft.form && typeof draft.form === 'object' ? draft.form : null;
  if (!f) return null;
  const out = {};
  if (typeof f.company_name === 'string' && f.company_name.trim()) out.company_name = f.company_name.trim().slice(0, 200);
  if (typeof f.registered_agent_address === 'string' && f.registered_agent_address.trim()) out.registered_office = f.registered_agent_address.trim().slice(0, 300);
  return Object.keys(out).length ? out : null;
}
