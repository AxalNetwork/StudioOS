/**
 * D7167 (#7167) — what the fund Sheet, the full profile and a fund comparison
 * cell derive from the Worker's dated provenance contract
 * (`services/researchFundProfile.ts`), as plain functions the tests read
 * without a DOM.
 *
 * One provenance object makes one chip: the publisher and the date the list
 * reported the figure, the same in all three places. The three dates are
 * never merged: Reported (the source's observation), Imported on (when Axal VC
 * copied the row) and Source use reviewed (when the list's terms were read).
 * Amounts are printed in the currency the list reported; nothing is converted.
 */
import { currencyCode, toMajorString } from '../../lib/money.js';
import { NOT_RECORDED } from './researchStates.js';

/** The three action names (D7031, FND-P01). */
export const ACTIONS = Object.freeze({
  save: 'Save to shortlist',
  saving: 'Saving…',
  open: 'Open dossier →',
  add: 'Add to research project',
  compare: 'Compare in project',
  profile: 'Open full profile →',
});

/** The Platform States word for a read that failed (D5129). */
export const UNAVAILABLE = 'Unavailable';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2023-09-25" → "25 Sep 2023"; anything that is not a date is returned as written, or null. */
export function day(value) {
  const s = typeof value === 'string' ? value.trim() : '';
  if (!s) return null;
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return s;
  const mo = Number(m[2]);
  if (mo < 1 || mo > 12) return s;
  return `${Number(m[3])} ${MONTHS[mo - 1]} ${m[1]}`;
}

const SYMBOL = { EUR: '€', USD: 'US$', GBP: '£' };

/**
 * Cents in a named currency → "€75m", "US$185m", "CHF 40m"; null for a currency the money layer does not list.
 * D7744: a code with no mark prints as the code, so a row, its Sheet, its profile and a comparison cell agree.
 * Never converted.
 */
export function amount(cents, currency) {
  if (cents == null || !currencyCode(currency)) return null;
  // Minor to major units through the money layer (D5029, D5373), never a bare factor.
  const major = Number(toMajorString(Math.round(Number(cents)), currency));
  if (!Number.isFinite(major)) return null;
  const m = major / 1e6;
  const text = m >= 1
    ? m.toLocaleString('en-US', { maximumFractionDigits: m < 10 ? 1 : 0 })
    : (major / 1e3).toLocaleString('en-US', { maximumFractionDigits: 0 });
  return `${SYMBOL[currency] || `${currency} `}${text}${m >= 1 ? 'm' : 'k'}`;
}

/** The chip on a figure: "@Euro_VC · reported 25 Sep 2023". */
export function sourceChip(p) {
  if (!p) return null;
  const who = p.publisher || p.list_title || p.list_name || 'Source not recorded';
  const when = day(p.reported_on);
  return when ? `${who} · reported ${when}` : `${who} · reported date not recorded`;
}

const VERDICTS = { 'republish allowed': 'Republishing allowed', 'cite only': 'Cite only', 'not allowed': 'Not allowed' };

/** The three dates, each with what it answers. A date the API does not give reads Not recorded. */
export function datesOf(p) {
  const publisher = p?.publisher || 'the publisher';
  return [
    { key: 'reported', label: 'Reported', value: day(p?.reported_on), hint: `When ${publisher} recorded this figure` },
    { key: 'imported', label: 'Imported on', value: day(p?.imported_on), hint: 'When Axal VC copied the list row' },
    {
      key: 'reviewed',
      label: 'Source use reviewed',
      value: day(p?.reviewed_on),
      hint: p?.verdict ? `${VERDICTS[p.verdict] || p.verdict}: named and linked on every fact` : 'This list’s terms have not been reviewed',
    },
  ].map((d) => ({ ...d, text: d.value || NOT_RECORDED }));
}

/** The source card's list line: title (else name), publisher, terms and a web link only. */
export function listOf(p) {
  const href = typeof p?.published_url === 'string' && /^https?:\/\//i.test(p.published_url.trim()) ? p.published_url.trim() : null;
  return {
    title: p?.list_title || p?.list_name || null,
    publisher: p?.publisher || null,
    terms: p?.verdict ? (VERDICTS[p.verdict] || p.verdict) : NOT_RECORDED,
    href,
  };
}

export const PROPOSED_LABELS = Object.freeze({
  manager_name: 'Manager',
  investment_stage: 'Investment stage',
  investment_geography: 'Investment geography',
  // D7757 (#7738 Q9 A, FND-P13): "Initial cheque", since a cheque is not always a range.
  initial_cheque: 'Initial cheque',
});

/** A cheque range as text: "€1m–€5m", "up to US$2m", "from €500k". */
export function chequeText(v) {
  if (!v || typeof v !== 'object') return null;
  const lo = amount(v.min_cents, v.currency);
  const hi = amount(v.max_cents, v.currency);
  if (lo && hi) return `${lo}–${hi}`;
  if (hi) return `up to ${hi}`;
  if (lo) return `from ${lo}`;
  return null;
}

// ---------------------------------------------------------------------------
// D7757 (#7757, FND-P12 to FND-P17): every statement a source makes about a
// field, read from the shape D7748 records (`statements`, `past_statements`,
// `tied`, `old`; per statement `wording`, `terms`, `old`, `provenance`, and on
// money `qualifier`, `currency`, `currency_basis`, `currency_verified`,
// `review_flags`, `min_cents` / `max_cents` / `point_cents`; on history
// `period_start`, `period_end`). Only these keys are read, so nothing else a
// payload carries (a person's name, email, phone or profile link) can reach
// the page. Wording is never parsed into a number, a currency the source did
// not name is never given one, and age is the read's `old` flag, never the
// browser's clock.
// ---------------------------------------------------------------------------

/** D7748's eight statement fields (`STATEMENT_FIELDS`), with the canvas's labels. */
export const STATEMENT_LABELS = Object.freeze({
  stated_fund_capital: 'Stated fund capital',
  manager_aum: 'Manager AUM',
  revenue_threshold: 'Revenue threshold',
  traction_requirement: 'Traction requirement',
  lead_preference: 'Lead preference',
  interests: 'Interests',
  description: 'Description',
  date_last_raised: 'Date last raised',
});

/** Every field label, the four of D7167 and the eight of D7748. */
export const FIELD_LABELS = Object.freeze({ ...PROPOSED_LABELS, ...STATEMENT_LABELS });

/** FND-P14: what else a source states, in the canvas's order. */
export const OTHER_FIELDS = Object.freeze(['lead_preference', 'traction_requirement', 'interests', 'date_last_raised']);

/** FND-P15: five kinds of money, never merged. `reported_size` is the row's own figure, not a statement. */
export const MONEY_KINDS = Object.freeze([
  { key: 'reported_size', label: 'Reported size', whose: 'The vehicle', hint: 'This vehicle’s size as the list reports it. The one figure the directory filters and sorts by.' },
  { key: 'stated_fund_capital', label: 'Stated fund capital', whose: 'The vehicle', hint: 'What a source says the fund’s capital is, in its own words. It can describe the same money as the reported size and never replaces it.' },
  { key: 'manager_aum', label: 'Manager AUM', whose: 'The firm', hint: 'Assets the firm manages across all its vehicles.' },
  { key: 'revenue_threshold', label: 'Revenue threshold', whose: 'A company', hint: 'What a company must earn to qualify. Not the fund’s money.' },
  { key: 'initial_cheque', label: 'Initial cheque', whose: 'The vehicle, into one company', hint: 'What the vehicle puts into a company at first.' },
].map(Object.freeze));

const MONEY_FIELDS = new Set(['initial_cheque', 'stated_fund_capital', 'manager_aum', 'revenue_threshold']);

/** The qualifier tag, a word (FND-P13). An average is never a floor, a ceiling or a range. */
export function qualifierTag(qualifier, field = 'initial_cheque') {
  switch (qualifier) {
    case 'range': return 'Range';
    case 'typical': return 'Typical';
    case 'average_first': return field === 'initial_cheque' ? 'Average first cheque' : 'Average';
    case 'lower_bound': return 'Lower bound';
    case 'upper_bound': return 'Upper bound';
    case 'exact': return 'Exact amount';
    case 'as_stated': return 'As worded';
    default: return qualifier == null ? null : 'As worded';
  }
}

const BASIS_REASONS = {
  symbol_only: 'A currency symbol only',
  heading_only: 'Named only in the column heading',
  conflicting: 'The symbol and the heading disagree',
};

/**
 * How the amount's currency is known. A code is named only when the read holds
 * one (`currency_verified`); a bare symbol is never turned into a currency name.
 */
export function currencyState(s) {
  if (!s || typeof s !== 'object') return null;
  if (s.currency_verified === true && typeof s.currency === 'string' && /^[A-Z]{3}$/.test(s.currency)) {
    return { state: 'named', text: `${s.currency} · ${s.currency_basis === 'reviewed' ? 'confirmed by a reviewer' : 'named by the source'}`, reason: null };
  }
  const reason = BASIS_REASONS[s.currency_basis] || null;
  if (reason) return { state: 'not_verified', text: 'Currency not verified', reason };
  return { state: 'not_stated', text: 'Currency not stated', reason: null };
}

const FLAG_WORDS = {
  two_units: 'The amount names two units',
  symbol_heading_conflict: 'The symbol and the heading disagree',
  trailing_question_mark: 'The amount ends in a question mark',
  multiple_amounts: 'The wording gives more than one amount',
};

const isMoney = (field, s) => MONEY_FIELDS.has(field) || (s && Object.prototype.hasOwnProperty.call(s, 'qualifier'));
const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

/**
 * The cheque (or any money statement) as words, for the profile, the Sheet and
 * the comparison rows (#7759): the source's wording, its qualifier tag, how its
 * currency is known, any review flag, and a normalised range only when the
 * source stated both ends in a named currency, printed as main prints it
 * (`chequeText`). Nothing is parsed out of the wording.
 */
export function chequeWording(s, field = 'initial_cheque') {
  if (!s || typeof s !== 'object') return null;
  const currency = currencyState(s);
  const named = currency?.state === 'named';
  const normalised = named && s.qualifier === 'range' && s.min_cents != null && s.max_cents != null
    ? chequeText({ min_cents: s.min_cents, max_cents: s.max_cents, currency: s.currency })
    : null;
  return {
    wording: str(s.wording),
    qualifier: qualifierTag(s.qualifier, field),
    currency,
    normalised,
    flags: (Array.isArray(s.review_flags) ? s.review_flags : []).map((f) => FLAG_WORDS[f] || 'Flagged for review'),
  };
}

/** "2019-01-01" to "2021-12-31" → "1 Jan 2019 to 31 Dec 2021"; one end alone says so. */
export function periodText(s) {
  const a = day(s?.period_start);
  const b = day(s?.period_end);
  if (a && b) return `${a} to ${b}`;
  if (a) return `from ${a}`;
  if (b) return `to ${b}`;
  return null;
}

/** One statement as the page shows it. Only D7748's named keys are read. */
export function statementView(s, field) {
  const money = isMoney(field, s) ? chequeWording(s, field) : null;
  return {
    wording: str(s?.wording),
    qualifier: money?.qualifier ?? null,
    currency: money?.currency ?? null,
    normalised: money?.normalised ?? null,
    flags: money?.flags ?? [],
    old: s?.old === true,
    period: periodText(s),
    chip: sourceChip(s?.provenance),
    provenance: s?.provenance || null,
  };
}

const sameSaid = (a, b) => String(a?.wording ?? '').trim().toLowerCase() === String(b?.wording ?? '').trim().toLowerCase()
  && (a?.qualifier ?? null) === (b?.qualifier ?? null) && (a?.min_cents ?? null) === (b?.min_cents ?? null)
  && (a?.max_cents ?? null) === (b?.max_cents ?? null) && (a?.point_cents ?? null) === (b?.point_cents ?? null)
  && (a?.currency ?? null) === (b?.currency ?? null);

/**
 * How the current statements stand (FND-P16 C): `one`, `agree` (every source
 * says the same, so one value with an "N sources" button), `disagree` (the
 * latest reported leads) or `tied` (the read's own `tied`: neither leads).
 */
export function agreementOf(v) {
  const list = Array.isArray(v?.statements) ? v.statements : [];
  if (list.length <= 1) return 'one';
  if (v.tied === true) return 'tied';
  return list.every((s) => sameSaid(s, list[0])) ? 'agree' : 'disagree';
}

/** "2 sources state the investment stage. Open the statements" (FND-P22). */
export const sourcesButtonName = (n, label) => `${n} sources state the ${String(label || 'field').toLowerCase()}. Open the statements`;

/**
 * One field, from what the read returned: `unavailable`, `not_recorded` with
 * its reason, or `recorded`. A field with statements carries them (current
 * and past apart, FND-P17); a field with none keeps main's text, reason and
 * chip exactly.
 */
export function fieldView(key, v, label = FIELD_LABELS[key] || key) {
  if (!v || v.status === 'unavailable') return { key, label, state: 'unavailable', text: UNAVAILABLE, reason: 'This field could not be read just now.', statements: [], past: [] };
  const hasStatements = Array.isArray(v.statements);
  const statements = hasStatements ? v.statements.map((s) => statementView(s, key)) : [];
  const past = Array.isArray(v.past_statements) ? v.past_statements.map((s) => statementView(s, key)) : [];
  if (statements.length && (v.status === 'recorded' || key === 'manager_name')) {
    // D7748: a manager a source names is listed beside main's status; the line shows what the sources say.
    return { key, label, state: 'recorded', agreement: agreementOf(v), statements, past, text: statements[0].wording, chip: statements[0].chip, provenance: statements[0].provenance };
  }
  if (v.status !== 'recorded') return { key, label, state: 'not_recorded', text: NOT_RECORDED, reason: v.reason || NOT_RECORDED, statements: [], past };
  const text = key === 'initial_cheque' ? chequeText(v.value) : (typeof v.value === 'string' ? v.value : null);
  if (!text) return { key, label, state: 'not_recorded', text: NOT_RECORDED, reason: 'Not recorded: the value is held in a form this page cannot show', statements: [], past };
  return { key, label, state: 'recorded', text, chip: sourceChip(v.provenance), provenance: v.provenance, statements: [], past };
}

/**
 * The proposed fields in the canvas's order, each `recorded` with its text and
 * chip, `not_recorded` with the reason, or `unavailable` (a failed read is
 * never Not recorded). D7757: a field with statements also carries them.
 */
export function proposedRows(proposed, keys = ['investment_stage', 'investment_geography', 'initial_cheque']) {
  return keys.map((key) => fieldView(key, proposed?.[key]));
}

/** Every earlier statement (D7748 `past_statements`), field by field: never under the current mandate. */
export function pastStatements(proposed, keys = Object.keys(FIELD_LABELS)) {
  return keys.flatMap((key) => (Array.isArray(proposed?.[key]?.past_statements) ? proposed[key].past_statements : [])
    .map((s, i) => ({ key: `${key}-${i}`, field: key, label: FIELD_LABELS[key] || key, ...statementView(s, key) })));
}

/** Every statement field unavailable at once: the statement read failed (D7748), so the page says so once. */
export function statementsUnavailable(proposed) {
  if (!proposed || typeof proposed !== 'object') return false;
  return Object.keys(STATEMENT_LABELS).every((k) => proposed[k]?.status === 'unavailable');
}

/**
 * D7744 / D7757 (FND-P17): what kind of record this is, in words. Only
 * `vehicle` is titled a vehicle; a manager, an accelerator, a resource and a
 * kind not recorded (or one this page does not know) each have their own words.
 */
export const KINDS = Object.freeze({
  vehicle: Object.freeze({ eyebrow: 'Fund vehicle', invests: 'How this vehicle invests', self: 'This vehicle', sizeHeading: 'Reported size of this vehicle', vehicle: true }),
  manager: Object.freeze({ eyebrow: 'Manager', invests: 'How this manager invests', self: 'This record', sizeHeading: null, notApplicable: 'A manager record is not one vehicle.' }),
  accelerator: Object.freeze({ eyebrow: 'Accelerator', invests: 'How this accelerator invests', self: 'This record', sizeHeading: null, notApplicable: 'An accelerator record is not a fund vehicle.' }),
  resource: Object.freeze({ eyebrow: 'Resource', invests: 'What the sources state', self: 'This record', sizeHeading: null, notApplicable: 'A resource is not a fund.' }),
  unknown: Object.freeze({ eyebrow: 'Kind not recorded', invests: 'How this record invests', self: 'This record', sizeHeading: 'Reported size of this record' }),
});

/** The record's kind words; anything but a known kind reads Kind not recorded. */
export function kindOf(item) {
  const k = item?.record_kind;
  return { kind: KINDS[k] && k !== 'unknown' ? k : 'unknown', ...(KINDS[k] && k !== 'unknown' ? KINDS[k] : KINDS.unknown) };
}

/**
 * The line under the name. A vehicle keeps main's "Managed by … · vintage …"
 * (`managedLine`); a manager names its HQ; any other kind names its manager
 * without calling it a vehicle's.
 */
export function recordLine(item) {
  const k = kindOf(item).kind;
  if (k === 'vehicle') return managedLine(item);
  if (k === 'manager') return item?.hq ? `Manager record · HQ ${item.hq}` : 'Manager record · HQ not recorded';
  const m = item?.proposed?.manager_name;
  const parts = [m?.status === 'recorded' && typeof m.value === 'string' ? `Manager: ${m.value}` : 'Manager not recorded'];
  if (item?.fund_year != null) parts.push(`vintage ${item.fund_year}`);
  return parts.join(' · ');
}

/** "Managed by Dawn Capital · vintage 2023", from what the read recorded. */
export function managedLine(item) {
  const m = item?.proposed?.manager_name;
  const parts = [];
  if (m?.status === 'recorded' && typeof m.value === 'string') parts.push(`Managed by ${m.value}`);
  else parts.push('Manager not recorded');
  if (item?.fund_year != null) parts.push(`vintage ${item.fund_year}`);
  return parts.join(' · ');
}

/** The reported size, in its own currency, or the reason it is not shown. */
export function reportedSize(item) {
  const text = amount(item?.fund_size_cents, item?.size_currency);
  if (text) return { text, currency: item.size_currency, reason: null };
  return { text: null, currency: null, reason: item?.size_reason || 'The list records no size for this vehicle.' };
}

/**
 * The manager history and this vehicle's observations, from the read's
 * `history`. Each vehicle keeps the label its list gives it; sizes are never
 * added up or drawn as one line.
 */
export function historyView(history, item) {
  const h = history || {};
  const vehicles = Array.isArray(h.vehicles) ? h.vehicles : [];
  const observations = (Array.isArray(h.observations) ? h.observations : [])
    .map((o) => ({ key: `${o.period || ''}-${o.reported_on || ''}`, text: amount(o.fund_size_cents, o.size_currency), currency: o.size_currency, when: day(o.reported_on), cents: Number(o.fund_size_cents) }))
    .filter((o) => o.text);
  return {
    manager: typeof h.manager === 'string' ? h.manager : null,
    vehicles: {
      state: h.vehicles_status === 'unavailable' ? 'unavailable' : h.vehicles_status === 'not_recorded' ? 'not_recorded' : 'ok',
      reason: h.vehicles_reason || null,
      // D7032 option A: vehicles a list labels alike carry their vintage beside the label.
      rows: vehicles.map((v) => ({
        uid: v.uid,
        label: (v.label || v.name || NOT_RECORDED)
          + (v.label && v.fund_year != null && vehicles.filter((w) => w.label === v.label).length > 1 ? ` (${v.fund_year})` : ''),
        size: amount(v.fund_size_cents, v.size_currency),
        currency: v.size_currency || null,
        reported: day(v.provenance?.reported_on),
        current: !!v.current,
      })),
    },
    observations: {
      state: h.observations_status === 'unavailable' ? 'unavailable' : 'ok',
      rows: observations,
      unlabelled: Number(h.unlabelled_reports || 0),
      name: item?.name || 'this vehicle',
    },
  };
}

/** The founder's shortlist row for this directory vehicle: matched on `catalogue_uid`, never on the name. */
export function shortlistMatch(items, uid) {
  if (!uid || !Array.isArray(items)) return null;
  return items.find((x) => x && x.catalogue_uid === uid) || null;
}

/**
 * The source-policy refresh: Save, Add and Compare re-read the fund first. A
 * 410 clears the Sheet's facts and the action is not taken; any other failure
 * leaves the facts and says the action could not be checked.
 */
export async function rereadBeforeAction(get, uid) {
  try {
    const data = await get(uid);
    return { ok: true, data };
  } catch (e) {
    if (e?.status === 410) return { ok: false, withdrawn: true, removed: e?.data?.removed || null, reason: e?.data?.reason || null };
    return { ok: false, withdrawn: false, message: 'This fund could not be checked just now, so nothing was saved. Try again.' };
  }
}

/** The withdrawn panel's sentences (FND-P07 B). */
export const WITHDRAWN = Object.freeze({
  title: 'This fund’s source list was withdrawn while you were reading',
  body: 'The facts shown a moment ago were removed from this panel. Save, Add and Compare are no longer offered. Nothing was saved.',
  read: 'This fund’s source list was withdrawn',
});

/**
 * Where "Back to results" goes: the directory address the Sheet was opened
 * from (its search, filters, sort and page, D4612), else the directory tab.
 */
export function backTo(state) {
  const back = state && typeof state.back === 'string' ? state.back : '';
  return back.startsWith('/research/funds?') ? back : '/research/funds?view=directory';
}

/**
 * D7167 part 2 (FND-P10, focus return): after Back to results, where focus
 * goes once the list answers. The row of the fund just viewed when it is on
 * this page of results (it also keeps its selected style), else the results
 * heading, since the row has left the results. `null` while there is nothing
 * to restore.
 */
export function returnTarget(uid, items) {
  if (!uid || !Array.isArray(items)) return null;
  return items.some((x) => x && x.uid === uid) ? { focus: 'row', uid } : { focus: 'heading', uid: null };
}
