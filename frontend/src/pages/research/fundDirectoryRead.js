/**
 * D535 (#1081), steps 4–5 — what the Funds pages derive from the directory
 * API, as plain functions so the tests can read them without a DOM.
 *
 * Nothing here computes a figure the API did not return. A size is printed
 * only when the row carries `size_currency: 'EUR'` (the EUR_SOURCE rule on the
 * Worker); every other row reads "Not recorded" with the API's own reason.
 * EIF and EIFO are true, false, or null — null is unknown, never "no".
 *
 * D7166 (#7166): a size reads in its list's own currency (`size_currency`
 * EUR or USD), and the size filter works in one currency at a time. A row is
 * one fund vehicle: `vehicleLabel` names it from the manager and `fund_number`.
 *
 * D7744 (#7744): the currency is the row's own (`size_currency` as the Worker
 * marks it), any three-letter code. EUR, USD and GBP print with their mark;
 * another code prints as the code ("CHF 75M"). The size currency control
 * offers the currencies the answer lists (`size_currencies`), and no sentence
 * falls back to "euros": a currency is named by its own word or code.
 *
 * D7756 (#7756, boards RFD-08, RFD-09): the three mandate filters D7749
 * serves — `stage`, `invests_in`, and `cheque` with `cheque_currency` — their
 * chips, the lines that say what each leaves out (each count is the answer's
 * own facet, never a sum), a row's stage, geography and cheque from its
 * `mandate` block, and `coverage.mandate`. Nothing here filters, counts or
 * adds: every number printed is one the answer carries.
 *
 * D7758 (#7758, boards RFD-10 to RFD-12): a record is named by the kind the
 * Worker serves (D7744 `record_kind`), never as a fund vehicle by default. The
 * count line reads "N records match" with the answer's own kind counts
 * (`facets.kind`) beside it, and an answer that carries no kind reads
 * "records". The Kind filter sends `kind` (a served value or `none`); the
 * reported-date sort is D7750's `reported` / `-reported`; a row prints its
 * served `reported` date, undated or unavailable state, with no age and no
 * reading of the browser's clock (D7750's departure: no old-record flag).
 * Coverage by Manager HQ region, by kind and by reported year prints the
 * answer's `coverage.hq_regions`, `coverage.kinds` and `coverage.reported_years`
 * as served, each value its own row. Words for a kind are the profile's
 * (`KINDS`, D7757); which kinds exist, and how many, is the answer's.
 */
import { currencyCode, toMajorString } from '../../lib/money.js';
import { KINDS, day, kindOf } from './fundProfileRead.js';

export const PAGE_SIZES = [25, 50, 100];

export const SORT_OPTIONS = [
  ['name', 'Name, A to Z'],
  ['-name', 'Name, Z to A'],
  ['-size', 'Size, largest first'],
  ['size', 'Size, smallest first'],
  ['-vintage', 'Vintage, newest first'],
  ['vintage', 'Vintage, oldest first'],
  // D7758 (RFD-12): D7750's reported-date sort; undated rows come last either way.
  ['-reported', 'Reported date, newest first'],
  ['reported', 'Reported date, oldest first'],
];

/** D7166 part 2 (RFD-03A): the sort as the phone's thumb bar names it, "Sort · Size ↓". */
const SORT_SHORT = { name: 'Name A–Z', '-name': 'Name Z–A', '-size': 'Size ↓', size: 'Size ↑', '-vintage': 'Vintage ↓', vintage: 'Vintage ↑', '-reported': 'Reported ↓', reported: 'Reported ↑' };
export function sortShort(sort) {
  return SORT_SHORT[sort] || SORT_SHORT.name;
}

/** The sort's full name, "Size, largest first", for an accessible name or a sentence. */
export function sortLabel(sort) {
  return (SORT_OPTIONS.find(([v]) => v === sort) || SORT_OPTIONS[0])[1];
}

/** The Worker's SIZE_BANDS, for the labels while the facets have not answered. */
export const SIZE_BANDS = [
  ['lt25', 'Under €25M'],
  ['25-50', '€25–50M'],
  ['50-100', '€50–100M'],
  ['100-250', '€100–250M'],
  ['250-500', '€250–500M'],
  ['500+', '€500M and over'],
];

export const STAGE_REASON = 'The fund directory records no stage for any fund yet.';

/** D7166: no list records where a fund invests, so it reads Not recorded and is not a filter. */
export const GEOGRAPHY_REASON = 'No list records where a fund invests. Manager HQ is where the manager is based, not where it invests.';

/** D7166: the currencies the size filter works in, one at a time, before the API has answered (D7744: it lists its own). */
export const SIZE_CURRENCIES = [['EUR', 'Euros (EUR)'], ['USD', 'US dollars (USD)']];
const MARK = { EUR: '€', USD: 'US$', GBP: '£' };
const CURRENCY_WORD = { EUR: 'euros', USD: 'US dollars', GBP: 'pounds sterling' };

/** D7744: a currency's word in a sentence ("euros"); a code with no word is named by itself, never as euros. */
export function currencyWord(code) {
  return CURRENCY_WORD[code] || String(code || '');
}

/** D7744: the mark printed before a figure: "€", "US$", "£", or the code and a space ("CHF "). */
export function currencyMark(code) {
  return MARK[code] || (code ? `${code} ` : '');
}

/**
 * D7744: the size currency control's options — the currencies the answer lists
 * (`size_currencies`), as [code, label]. The asked currency is kept when the
 * answer does not list it, so the control still shows what is asked; before an
 * answer, the asked currency alone.
 */
export function sizeCurrencyOptions(data, asked = 'EUR') {
  const listed = Array.isArray(data?.size_currencies) ? data.size_currencies.filter((c) => /^[A-Z]{3}$/.test(c)) : [];
  const codes = listed.includes(asked) ? listed : [...listed, asked];
  return codes.map((c) => [c, CURRENCY_WORD[c] ? `${CURRENCY_WORD[c][0].toUpperCase()}${CURRENCY_WORD[c].slice(1)} (${c})` : c]);
}

export const EMPTY_QUERY = Object.freeze({
  q: '', hq_country: '', focus: '', size_band: '', size_min: '', size_max: '', size_currency: 'EUR',
  vintage: '', eif: false, eifo: false, sort: 'name', limit: 25, offset: 0,
  // D7756: D7749's keys. `cheque` is a whole amount (sent only with `cheque_currency`), `worded` or `none`;
  // `cheque_currency` alone is the control's chosen currency and is never sent without an amount.
  stage: '', invests_in: '', cheque: '', cheque_currency: '',
  // D7758: D7744's `kind`, one served kind or `none` (kind not recorded).
  kind: '',
  // D7856 part 2 (RCF-04): D7844's `org_type`, one role of an organisation linked to the record, or `none`.
  org_type: '',
});

/** D7756: the address and query keys D7749 reads, as the Worker names them (short enough for a kept sign-in link). */
export const MANDATE_KEYS = ['stage', 'invests_in', 'cheque', 'cheque_currency'];
const CHEQUE_AMOUNT_RE = /^\d{1,13}$/;
const CHEQUE_SIDES = ['worded', 'none'];
const CURRENCY_RE = /^[A-Z]{3}$/;

/** D7756: a typed cheque as the whole units the Worker reads: digits only ("500,000" → "500000"). */
export function chequeAmount(text) {
  return String(text ?? '').replace(/[^\d]/g, '').replace(/^0+(?=\d)/, '').slice(0, 13);
}

/**
 * D7756: the three mandate filters as D7749 reads them. An amount is sent only
 * with its currency (there is no default currency), and a currency is never
 * sent without an amount (the Worker refuses both).
 */
export function mandateParams(query) {
  const cheque = String(query?.cheque || '');
  const ccy = CURRENCY_RE.test(query?.cheque_currency || '') ? query.cheque_currency : '';
  const amount = CHEQUE_AMOUNT_RE.test(cheque);
  return {
    stage: query?.stage || undefined,
    invests_in: query?.invests_in || undefined,
    cheque: amount ? (ccy ? cheque : undefined) : (CHEQUE_SIDES.includes(cheque) ? cheque : undefined),
    cheque_currency: amount && ccy ? ccy : undefined,
  };
}

/** True when the cheque filter asks an amount in a named currency. */
export const chequeAsked = (query) => CHEQUE_AMOUNT_RE.test(String(query?.cheque || '')) && CURRENCY_RE.test(query?.cheque_currency || '');

/** D7166: a size field, in millions as typed, as the whole units the Worker reads; '' or a bad value is none. */
export function millionsToUnits(v) {
  const text = String(v ?? '').trim();
  if (!/^\d+(\.\d+)?$/.test(text)) return undefined;
  return Math.round(Number(text) * 1_000_000);
}

/** The query string the Worker reads; empty filters are dropped by the client module. */
export function toParams(query) {
  return {
    q: query.q.trim() || undefined,
    hq_country: query.hq_country || undefined,
    focus: query.focus || undefined,
    size_band: query.size_band || undefined,
    size_min: query.size_band ? undefined : millionsToUnits(query.size_min),
    size_max: query.size_band ? undefined : millionsToUnits(query.size_max),
    size_currency: query.size_currency && query.size_currency !== 'EUR' ? query.size_currency : undefined,
    vintage: query.vintage || undefined,
    eif: query.eif ? 1 : undefined,
    eifo: query.eifo ? 1 : undefined,
    // D7756: only the mandate keys asked are sent (an undefined key is left out, not sent empty).
    ...Object.fromEntries(Object.entries(mandateParams(query)).filter(([, v]) => v !== undefined)),
    // D7758: `kind` only when one is asked (left out, not sent empty).
    ...(query.kind ? { kind: query.kind } : {}),
    // D7856 part 2: `org_type` only when one is asked.
    ...(query.org_type ? { org_type: query.org_type } : {}),
    sort: query.sort,
    limit: query.limit,
    offset: query.offset,
  };
}

const num = (n) => Number(n).toLocaleString('en-US');
const records = (n) => `${num(n)} ${n === 1 ? 'record' : 'records'}`;

/** "1–25 of 2,616", from the page the API answered. */
export function rangeLabel(offset, count, total) {
  if (!total || !count) return `0 of ${num(total || 0)}`;
  return `${num(offset + 1)}–${num(offset + count)} of ${num(total)}`;
}

export function pageInfo(offset, limit, total) {
  const pages = Math.max(1, Math.ceil((total || 0) / limit));
  return { page: Math.floor(offset / limit) + 1, pages };
}

/** Page numbers to offer: the first, the last, and the current one with its neighbours. */
export function pageList(page, pages) {
  const keep = new Set([1, pages, page - 1, page, page + 1].filter((p) => p >= 1 && p <= pages));
  const sorted = [...keep].sort((a, b) => a - b);
  const out = [];
  sorted.forEach((p, i) => {
    if (i && p - sorted[i - 1] > 1) out.push('…');
    out.push(p);
  });
  return out;
}

/** Cents → "€1,375M" / "US$2.5M" / "CHF 40M", in the currency the API marked. */
export function moneyM(cents, currency = 'EUR') {
  const m = Number(cents) / 100 / 1_000_000;
  return `${currencyMark(currency)}${m.toLocaleString('en-US', { maximumFractionDigits: m < 10 ? 1 : 0 })}M`;
}

/** Euro cents → "€1,375M" / "€2.5M". Only ever called on a row the API marked EUR. */
export function eurM(cents) {
  return moneyM(cents, 'EUR');
}

/**
 * The size to print with its currency code, or null with the reason it is not
 * recorded. Only a currency the API marked is ever printed (D7744: any listed
 * ISO code, the same set the profile's `amount` prints, so the two agree).
 */
export function sizeOf(item) {
  const currency = item?.size_currency;
  if (item && currencyCode(currency) && item.fund_size_cents != null) {
    return { text: moneyM(item.fund_size_cents, currency), currency, reason: null };
  }
  return { text: null, currency: null, reason: item?.size_reason || 'Not recorded' };
}

/**
 * D7166: a row is one fund vehicle. Its label is the manager and the fund
 * number ("Dawn Capital V", "Dawn Capital Opp"); a name that already carries
 * the number ("Afore IV") is not given it twice, and a row with no number is
 * its manager's name. `manager` is the line under it.
 */
export function vehicleLabel(item) {
  const name = String(item?.name || '').trim();
  const number = String(item?.fund_number || '').trim();
  if (!number) return { vehicle: name, manager: name };
  return { vehicle: carriesWord(name, number) ? name : `${name} ${number}`, manager: name };
}

const isWordChar = (ch) => /[A-Za-z0-9]/.test(ch || '');

/** Whether `name` holds `word` with no letter or digit either side (case-insensitive). */
function carriesWord(name, word) {
  const hay = name.toLowerCase();
  const needle = word.toLowerCase();
  for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, at + 1)) {
    if (!isWordChar(hay[at - 1]) && !isWordChar(hay[at + needle.length])) return true;
  }
  return false;
}

/**
 * EIF / EIFO as the notable LPs name them: the backers named, "neither" when
 * the LPs are recorded and name neither, or "unknown" when no LPs are
 * recorded — a 0 flag with no LP text is not a "no".
 */
export function backingOf(item) {
  const named = [item?.eif === true && 'EIF', item?.eifo === true && 'EIFO'].filter(Boolean);
  if (named.length) return { kind: 'named', named };
  if (item?.eif === false && item?.eifo === false) return { kind: 'neither', named };
  return { kind: 'unknown', named };
}

const has = (v) => typeof v === 'string' ? v.trim() !== '' : v != null;
export const recorded = has;

/** The filters in force, each with its label and the patch that removes it. */
export function activeFilters(query, facets) {
  const label = (list, value) => (list || []).find((x) => x.value === value)?.label || value;
  const out = [...mandateFilters(query, facets)];
  if (query.kind) out.push({ key: 'kind', label: `Kind: ${query.kind === 'none' ? 'not recorded' : kindWord(query.kind, facets)}` });
  if (query.org_type) out.push({ key: 'org_type', label: `Organisation type: ${orgTypeWord(query.org_type, facets)}` });
  if (query.hq_country) out.push({ key: 'hq_country', label: `HQ: ${label(facets?.hq_country, query.hq_country)}` });
  if (query.focus) out.push({ key: 'focus', label: `Focus: ${label(facets?.focus, query.focus)}` });
  const ccy = query.size_currency || 'EUR';
  const mark = currencyMark(ccy);
  if (query.size_band === UNSIZED) {
    out.push({ key: 'size_band', label: `Size: not recorded in ${ccy}` });
  } else if (query.size_band) {
    const band = (facets?.size_band || []).find((x) => x.value === query.size_band)?.label
      || ((SIZE_BANDS.find(([v]) => v === query.size_band) || [])[1] || query.size_band).replace(/€/g, mark);
    out.push({ key: 'size_band', label: `Size: ${band} (${ccy})` });
  }
  const lo = millionsToUnits(query.size_min);
  const hi = millionsToUnits(query.size_max);
  if (!query.size_band && (lo != null || hi != null)) {
    const range = lo != null && hi != null ? `${mark}${query.size_min}M to ${mark}${query.size_max}M`
      : lo != null ? `from ${mark}${query.size_min}M` : `up to ${mark}${query.size_max}M`;
    out.push({ key: 'size', label: `Size: ${range} (${ccy})` });
  }
  if (query.vintage) out.push({ key: 'vintage', label: `Vintage: ${query.vintage === 'none' ? 'not recorded' : query.vintage}` });
  if (query.eif) out.push({ key: 'eif', label: 'EIF' });
  if (query.eifo) out.push({ key: 'eifo', label: 'EIFO' });
  return out;
}

/** The coverage bars, in the canvas's order, from the API's `coverage.fields`. */
export function coverageRows(coverage) {
  const f = coverage?.fields || {};
  return [
    // D7744: every currency the rows record (`size_by_currency`), else the two counts an older answer carries.
    ['Size in a known currency', f.size_by_currency
      ? Object.values(f.size_by_currency).reduce((t, n) => t + Number(n || 0), 0)
      : Number(f.size_eur || 0) + Number(f.size_usd || 0)],
    ['Manager HQ', f.hq],
    ['Website', f.website],
    ['Stated focus', f.sector_focus],
    ['Vintage', f.fund_year],
    ['Notable LPs', f.notable_lps],
  ].map(([label, n]) => ({ label, n: Number(n || 0) }));
}

/** "2,616 funds from 2 public fund lists", from the API's own figures. */
export function directoryLine(coverage, sources) {
  const lists = (sources || []).length;
  return `${num(coverage?.total || 0)} funds from ${lists} public fund ${lists === 1 ? 'list' : 'lists'}`;
}

/**
 * D593 — the N in the Funds page's "Directory (N)" tab: the API's
 * `coverage.total`, which counts the whole directory, never the filtered
 * `total` of the page on screen. Null until a read has answered and after a
 * failed one, so the tab reads "Directory" rather than a count it was not
 * given. It follows the directory's own header line: a refetch keeps the
 * answer already on screen until the new one arrives.
 */
export function directoryTotalOf(result) {
  const n = result?.error ? null : result?.data?.coverage?.total;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

/** "Directory (2,616)" once the directory has answered; "Directory" while it has not, or could not. */
export function directoryTabLabel(total) {
  return typeof total === 'number' && Number.isFinite(total) ? `Directory (${num(total)})` : 'Directory';
}

export { num as formatCount };

/**
 * D7166 (RFD-02): the count line beside "of 1,966 in the directory,
 * unfiltered", from the API's `total` and `coverage.total`. D7758 (RFD-10,
 * #7738 Q7 A): "212 records match: 140 fund vehicles, 58 managers", the kinds
 * from the answer's `facets.kind` (which leaves the kind filter out, so with
 * no kind asked its counts are the matches); with a kind asked, that kind
 * alone. Each kind is listed with its own count, none added together. An
 * answer with no kind counts reads "N records match".
 */
export function matchLine(data) {
  const n = Number(data?.total || 0);
  const parts = kindBreakdown(data);
  return {
    match: `${num(n)} ${n === 1 ? 'record matches' : 'records match'}${parts.length ? `: ${parts.join(', ')}` : ''}`,
    of: `of ${num(data?.coverage?.total || 0)} in the directory, unfiltered`,
  };
}

/**
 * D7166 part 2 (RFD-02's "Show them"): the Worker's `size_band=none`, every match with no size in the asked
 * currency — the funds the size filter's line says it leaves out.
 */
export const UNSIZED = 'none';

/** The patch "Show them" applies: the size filter's other side, in the same currency, keeping every other filter. */
export function showUnsized() {
  return { size_band: UNSIZED, size_min: '', size_max: '' };
}

/** The link's accessible name, which starts with its visible text (WCAG 2.5.3). */
export function showUnsizedLabel(query, facets) {
  const n = Number(facets?.size_not_comparable || 0);
  const word = currencyWord(query.size_currency || 'EUR');
  return `Show them: the ${num(n)} ${n === 1 ? 'fund' : 'funds'} with no size in ${word}`;
}

/** True when a size filter (a band, or a from/to figure) is in force. */
export const sizeFiltered = (query) => !!query.size_band || millionsToUnits(query.size_min) != null || millionsToUnits(query.size_max) != null;

/**
 * D7166: what the size filter leaves out — every match with no size in the
 * asked currency (`facets.size_not_comparable`). Null when no size filter is on.
 */
export function sizeExclusion(query, facets) {
  if (!sizeFiltered(query) || query.size_band === UNSIZED || !facets) return null;
  const n = Number(facets.size_not_comparable || 0);
  if (!n) return null;
  const word = currencyWord(query.size_currency || 'EUR');
  return `${num(n)} ${n === 1 ? 'fund has' : 'funds have'} no size in ${word}, so the size filter leaves ${n === 1 ? 'it' : 'them'} out.`;
}

/** D7744: the sentence under the filters — what the size filter compares in, from the asked currency. */
export function sizeCompareLine(query, facets) {
  const ccy = query?.size_currency || 'EUR';
  const n = Number(facets?.size_not_comparable || 0);
  return `Sizes compare in ${ccy} only: ${num(n)} matching ${n === 1 ? 'fund has' : 'funds have'} no size in ${currencyWord(ccy)} and sit outside the size filter.`;
}

/** D7744: the coverage card's sentence on sizes with no recorded currency; null when there are none. */
export function unknownCurrencyLine(coverage) {
  const n = Number(coverage?.fields?.size_unknown_currency || 0);
  if (!n) return null;
  return `${num(n)} more ${n === 1 ? 'fund holds a size' : 'funds hold sizes'} whose currency is not recorded. Those sizes are not shown, banded or sorted until the currency is known.`;
}

/** D7744: a list's size text in the sources line, from the currencies its sized rows record. */
export function listSizeText(source) {
  const list = Array.isArray(source?.size_currencies) ? source.size_currencies
    : (source?.size_currency ? [source.size_currency] : []);
  return list.length ? `sizes in ${list.join(', ')}` : 'size currency not recorded, so no size is shown';
}

/**
 * D7166 (RFD-05): the zero-result hint, from the facet counts. Each facet's
 * counts apply every other filter but not its own, so the sum of a facet
 * whose values never overlap (size, vintage, EIF, EIFO) is how many funds
 * dropping that one filter would show. HQ and focus can count a fund twice,
 * so they give no hint. Null when no filter would show any.
 */
export function zeroHint(query, facets) {
  if (!facets) return null;
  const sum = (list) => (list || []).reduce((t, x) => t + Number(x.count || 0), 0);
  const backed = (f) => (f ? Number(f.backed || 0) + Number(f.not_backed || 0) + Number(f.unknown || 0) : 0);
  const options = [];
  if (sizeFiltered(query)) options.push(['size', sum(facets.size_band) + Number(facets.size_not_comparable || 0)]);
  if (query.vintage) options.push(['vintage', sum(facets.vintage)]);
  if (query.eif) options.push(['eif', backed(facets.eif)]);
  if (query.eifo) options.push(['eifo', backed(facets.eifo)]);
  // D7758: kinds never overlap (one `record_kind` per row), so the kind facet's sum is the list without it.
  if (query.kind) options.push(['kind', sum(facets.kind)]);
  const best = options.filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1])[0];
  if (!best) return null;
  const names = { size: 'the size filter', vintage: 'the vintage filter', eif: 'EIF', eifo: 'EIFO', kind: 'the kind filter' };
  return { key: best[0], count: best[1], text: `Removing ${names[best[0]]} would show ${records(best[1])}.` };
}

/**
 * D7166 part 2 (RFD-04B): the line under "Signed in. This is the search you opened.", from the answer on screen:
 * "Directory · 3 filters · Size, largest first · page 1 of 1". Null until the read answers.
 */
export function restoredLine(query, facets, data) {
  if (!data) return null;
  const n = activeFilters(query, facets).length;
  const q = String(query.q || '').trim();
  const { page, pages } = pageInfo(data.offset || 0, data.limit || query.limit, data.total);
  return [
    'Directory',
    q ? `search “${q}”` : null,
    n ? `${num(n)} ${n === 1 ? 'filter' : 'filters'}` : 'no filters',
    sortLabel(query.sort),
    `page ${num(page)} of ${num(pages)}`,
  ].filter(Boolean).join(' · ');
}

/** The patch that removes one active filter. */
export function removeFilter(key) {
  if (key === 'eif' || key === 'eifo') return { [key]: false };
  if (key === 'size' || key === 'size_band') return { size_band: '', size_min: '', size_max: '' };
  // D7756: the cheque chip clears the amount (or its other side) and the currency chosen with it.
  if (key === 'cheque') return { cheque: '', cheque_currency: '' };
  return { [key]: '' };
}

/** The three terms verdicts migration 406 allows (D597), as the page prints them. */
export const VERDICT_LABELS = Object.freeze({
  'republish allowed': 'Republishing allowed',
  'cite only': 'Cite only',
  'not allowed': 'Not allowed',
});

const httpHref = (u) => (typeof u === 'string' && /^https?:\/\//i.test(u.trim()) ? u.trim() : null);

/**
 * D597 (#1232) — how a fund cites its list, from the API's `source`: the
 * list's title (else its name), its publisher, the link to where it is
 * published (else to where the row was read from), and its terms verdict.
 * A publisher or verdict the API does not give reads "Not recorded"; the
 * API's `reason` says why (terms not found, or never reviewed).
 */
export function citationOf(item) {
  const s = item?.source || null;
  const verdict = s?.verdict && VERDICT_LABELS[s.verdict] ? s.verdict : null;
  return {
    name: (has(s?.title) && s.title) || (has(s?.name) && s.name) || (has(item?.source_name) && item.source_name) || null,
    publisher: has(s?.publisher) ? s.publisher : null,
    href: httpHref(s?.url) || httpHref(item?.source_url),
    verdict,
    terms: verdict ? VERDICT_LABELS[verdict] : 'Not recorded',
    reason: has(s?.reason) ? s.reason : null,
  };
}

/**
 * D4612 — the directory's search, filters, sort and page live in the address,
 * so a direct link, a reload, opening a profile and Back all land on the same
 * list. Only values that differ from `EMPTY_QUERY` are written; other
 * parameters (`view`) are kept as they are.
 */
const TEXT_KEYS = ['q', 'hq_country', 'focus', 'size_band', 'size_min', 'size_max', 'size_currency', 'vintage', 'sort', ...MANDATE_KEYS, 'kind', 'org_type'];
export function queryFromSearch(params) {
  const get = (k) => (typeof params?.get === 'function' ? params.get(k) : null);
  const out = { ...EMPTY_QUERY };
  for (const k of TEXT_KEYS) {
    const v = get(k);
    if (v != null && v !== '') out[k] = String(v).slice(0, 200);
  }
  // D7756: an amount from the address with no currency is dropped; the Worker refuses it and no currency is assumed.
  if (!CURRENCY_RE.test(out.cheque_currency)) out.cheque_currency = '';
  if (CHEQUE_AMOUNT_RE.test(out.cheque) && !out.cheque_currency) out.cheque = '';
  if (out.cheque && !CHEQUE_AMOUNT_RE.test(out.cheque) && !CHEQUE_SIDES.includes(out.cheque)) out.cheque = '';
  // D7758: a kind is a lower-case word (the Worker names the set and refuses one it does not hold).
  if (!KIND_RE.test(out.kind)) out.kind = '';
  // D7856 part 2: a role is a lower-case word too; the Worker names the set and refuses one it does not hold (400).
  if (!KIND_RE.test(out.org_type)) out.org_type = '';
  out.eif = get('eif') === '1';
  out.eifo = get('eifo') === '1';
  const limit = Number(get('limit'));
  if (Number.isInteger(limit) && limit > 0 && limit <= 100) out.limit = limit;
  const offset = Number(get('offset'));
  if (Number.isInteger(offset) && offset > 0) out.offset = offset;
  return out;
}

export function searchFromQuery(query, base) {
  const next = new URLSearchParams(base ? String(base) : '');
  for (const k of [...TEXT_KEYS, 'eif', 'eifo', 'limit', 'offset']) next.delete(k);
  for (const k of TEXT_KEYS) {
    const v = String(query[k] ?? '').trim();
    if (v && v !== EMPTY_QUERY[k]) next.set(k, v);
  }
  if (query.eif) next.set('eif', '1');
  if (query.eifo) next.set('eifo', '1');
  if (query.limit !== EMPTY_QUERY.limit) next.set('limit', String(query.limit));
  if (query.offset) next.set('offset', String(query.offset));
  return next;
}

/** The directory, filtered as a company profile's short list was. */
export function directoryHref(filter = {}) {
  const params = searchFromQuery({ ...EMPTY_QUERY, ...filter }, 'view=directory');
  return `/research/funds?${params.toString()}`;
}

// ---------------------------------------------------------------------------
// D7756 (#7756, RFD-08, RFD-09): the mandate filters, a row's mandate and its coverage.
// ---------------------------------------------------------------------------

/** A term the answer's facets do not label yet ("series_a" → "Series a"); the facets' own label wins. */
function termWord(term) {
  const t = String(term || '').replace(/_/g, ' ');
  return t ? `${t[0].toUpperCase()}${t.slice(1)}` : t;
}

const facetEntry = (list, value) => (Array.isArray(list) ? list.find((x) => x.value === value) : null) || null;

/** The stage a facet value names, by the answer's own label. */
export function stageWord(value, facets) {
  return facetEntry(facets?.stage, value)?.label || termWord(value);
}

/** Where a facet value invests, by the answer's own label; a region says it is one. */
export function placeWord(value, facets) {
  const e = facetEntry(facets?.invests_in, value);
  const label = e?.label || (value === 'global' ? 'Global' : value);
  return e?.vocabulary === 'region' ? `${label} (region)` : label;
}

/** "US$500,000": a whole amount the founder typed, in the asked currency. Never converted. */
export function chequeAskedText(query) {
  return `${currencyMark(query.cheque_currency)}${num(Number(query.cheque))}`;
}

/** The chips of the three mandate filters, before HQ's. */
function mandateFilters(query, facets) {
  const out = [];
  if (query.stage) {
    out.push({ key: 'stage', label: `Investment stage: ${query.stage === 'none' ? 'states no stage' : stageWord(query.stage, facets)}` });
  }
  if (query.invests_in) {
    out.push({ key: 'invests_in', label: `Invests in: ${query.invests_in === 'none' ? 'states no investment geography' : placeWord(query.invests_in, facets)}` });
  }
  if (chequeAsked(query)) out.push({ key: 'cheque', label: `Cheque: ${chequeAskedText(query)} (${query.cheque_currency})` });
  else if (query.cheque === 'worded') out.push({ key: 'cheque', label: 'Cheque: worded, not a range or a bound' });
  else if (query.cheque === 'none') out.push({ key: 'cheque', label: 'Cheque: states no cheque' });
  return out;
}


/**
 * D7756 (RFD-08): under the count, what each mandate filter leaves out, with
 * Show them. Every count is a facet the answer carries: the stage and
 * geography `none` entries (each facet leaves its own filter out, so that is
 * what picking `none` returns), `facets_unmapped`, `facets.cheque_not_comparable`
 * and `facets.cheque.worded` / `.none`. Nothing is added: one record can hold
 * two stages, so no line sums options. Empty when the statements could not be read.
 */
export function mandateExclusions(query, data) {
  const f = data?.facets;
  if (!f || data?.mandate_status !== 'ok') return [];
  const out = [];
  const noneOf = (list) => Number(facetEntry(list, 'none')?.count ?? 0);
  const side = (key, n, what, patch, extra) => {
    if (!n && !extra) return;
    out.push({
      key,
      text: n ? `${records(n)} that match your other filters ${n === 1 ? 'states' : 'state'} no ${what}.` : null,
      show: n ? { patch, label: `Show them: the ${records(n)} that state no ${what}` } : null,
      note: extra || null,
    });
  };
  if (query.stage && query.stage !== 'none') {
    const u = Number(data.facets_unmapped?.stage ?? 0);
    side('stage', noneOf(f.stage), 'stage', { stage: 'none' },
      u ? `${records(u)} ${u === 1 ? 'states' : 'state'} a stage worded in a way the filter cannot place, counted in neither.` : null);
  }
  if (query.invests_in && query.invests_in !== 'none') {
    const u = Number(data.facets_unmapped?.invests_in ?? 0);
    side('invests_in', noneOf(f.invests_in), 'investment geography', { invests_in: 'none' },
      u ? `${records(u)} ${u === 1 ? 'states' : 'state'} a place worded in a way the filter cannot place, counted in neither.` : null);
  }
  if (chequeAsked(query) && f.cheque) {
    const n = Number(f.cheque_not_comparable ?? 0);
    const w = Number(f.cheque.worded ?? 0);
    if (n) {
      out.push({
        key: 'cheque_not_comparable',
        text: `${num(n)} ${n === 1 ? 'cheque' : 'cheques'} cannot be compared in ${query.cheque_currency}: an average, a typical amount, no stated currency, or another currency.`,
        note: w ? `${num(w)} of them ${w === 1 ? 'is' : 'are'} worded, not a range or a bound.` : null,
        show: w ? { patch: { cheque: 'worded' }, label: `Show them: the ${records(w)} whose cheque is worded` } : null,
      });
    }
    const none = Number(f.cheque.none ?? 0);
    if (none) out.push({ key: 'cheque_none', text: `${records(none)} ${none === 1 ? 'states' : 'state'} no cheque.`, show: { patch: { cheque: 'none' }, label: `Show them: the ${records(none)} that state no cheque` }, note: null });
  }
  return out;
}

/** D7756 (RFD-08C): after Show them, the swap said once, with the answer's own total. Null until it answers. */
export function swapLine(key, data) {
  if (!data || typeof data.total !== 'number') return null;
  const what = { stage: 'state no stage', invests_in: 'state no investment geography', cheque_not_comparable: 'state a worded cheque', cheque_none: 'state no cheque' }[key];
  if (!what) return null;
  return { title: `Showing the ${records(data.total)} that ${what}.`, body: 'Your other filters are kept. Remove its chip to go back.' };
}

/** True when the Show them that set `key` is still the filter in force. */
export function swapInForce(key, query) {
  return (key === 'stage' && query.stage === 'none') || (key === 'invests_in' && query.invests_in === 'none')
    || (key === 'cheque_not_comparable' && query.cheque === 'worded') || (key === 'cheque_none' && query.cheque === 'none');
}

/** The cheque currencies the answer offers (`facets.cheque.currencies`), with the asked one kept. */
export function chequeCurrencyOptions(facets, asked) {
  const listed = Array.isArray(facets?.cheque?.currencies) ? facets.cheque.currencies.filter((c) => CURRENCY_RE.test(c?.currency || '')) : [];
  const out = listed.map((c) => ({ value: c.currency, count: Number(c.count ?? 0) }));
  if (CURRENCY_RE.test(asked || '') && !out.some((c) => c.value === asked)) out.push({ value: asked, count: null });
  return out;
}

/**
 * D7756: whether a mandate filter can be offered: 'ok'; 'unavailable' when the
 * answer says the statements could not be read; 'unrecorded' when the
 * directory's coverage counts no record that states it; 'waiting' before an answer.
 */
export function mandateFilterState(data, key) {
  if (!data) return 'waiting';
  const m = data.coverage?.mandate;
  if (data.mandate_status !== 'ok' || m?.status !== 'ok') return 'unavailable';
  const n = { stage: m.stage, invests_in: m.geography, cheque: m.cheque }[key];
  return Number(n || 0) > 0 ? 'ok' : 'unrecorded';
}

/** A stated bound in minor units → "US$275k", "€1.2m", through the money layer as the profile reads it. Never converted. */
export function chequeFigure(cents, currency) {
  if (cents == null || !Number.isFinite(Number(cents)) || !currencyCode(currency)) return null;
  const major = Number(toMajorString(Math.round(Number(cents)), currency));
  if (!Number.isFinite(major)) return null;
  const mark = currencyMark(currency);
  if (major >= 1e6) return `${mark}${(major / 1e6).toLocaleString('en-US', { maximumFractionDigits: 2 })}m`;
  if (major >= 1e3) return `${mark}${(major / 1e3).toLocaleString('en-US', { maximumFractionDigits: 1 })}k`;
  return `${mark}${major.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
}

const QUALIFIER_WORDS = Object.freeze({
  range: 'a range', lower_bound: 'a lower bound', upper_bound: 'an upper bound', typical: 'a typical amount',
  average_first: 'an average first cheque', exact: 'an exact amount', as_stated: 'as stated',
});

/** The statement's provenance in the shape the shared source chip reads, joined to the answer's own `sources`. */
export function mandateProvenance(p, sources) {
  if (!p) return null;
  const s = (sources || []).find((x) => x?.name === p.source_name) || null;
  return {
    list_name: s?.title || s?.name || p.source_name || null,
    publisher: s?.publisher || null,
    reported_on: p.reported_on || null,
    imported_on: p.imported_on || null,
    published_url: s?.published_url || s?.url || p.source_url || null,
    verdict: s?.verdict || null,
  };
}

function factOf(key, label, block, text, extra = {}) {
  const st = block?.statements?.[0] || null;
  return { key, label, state: 'stated', text, sources: Number(block?.source_count || 0), provenance: st?.provenance || null, ...(block?.also?.length ? { also: block.also } : {}), ...extra };
}

/**
 * D7756 (RFD-09): a row's stage, investment geography and cheque from its
 * `mandate` block, each with the provenance of its first statement for one
 * source chip and the answer's `source_count`. A term the store could not
 * place reads as the source worded it. A cheque that is a range or a bound in
 * a named currency reads as its bounds; any other reads as worded, with its
 * qualifier, never as bounds. A block that is missing or `unavailable` is
 * Unavailable, never Not recorded; a row that states none is Not recorded once.
 */
export function mandateOf(item, data) {
  const m = item?.mandate;
  if (!m || m.status !== 'ok') return { state: 'unavailable', reason: m?.reason || 'Stage, geography and cheque could not be read.' };
  const facts = [];
  // D7856 part 2 (RCF-04, D7844): a statement the answer marks `stated_for: 'manager'` is the manager's, lent to this
  // vehicle through a sourced manages relationship. It never stands in for the vehicle's own fact: the vehicle's own
  // statements make its fact (Not recorded when it has none), and the manager's follow it, marked.
  const push = (key, label, block, build) => {
    const [own, lent] = splitLent(block);
    if (!lent) { facts.push(build(key, label, block)); return; }
    facts.push(own ? build(key, label, own) : { key, label, state: 'not_recorded' });
    facts.push({ ...build(`${key}_manager`, label, lent), stated_for: 'manager', manager_uid: lent.statements[0]?.manager_uid ?? null });
  };
  push('stage', 'Stage', m.stage, (key, label, st) => {
    if (!st || st.status === 'not_recorded') return { key, label, state: 'not_recorded' };
    if (st.status === 'stated') return factOf(key, label, st, (st.terms || []).map((t) => stageWord(t, data?.facets)).join(', '));
    return factOf(key, label, st, st.statements?.[0]?.wording || 'Worded by the source', { worded: true, note: 'as the source words it; not placed in the list of stages' });
  });
  push('geography', 'Invests in', m.geography, (key, label, g) => {
    if (!g || g.status === 'not_recorded') return { key, label, state: 'not_recorded' };
    if (g.status === 'stated') {
      const regions = (g.terms?.regions || []).map((r) => placeWord(r, data?.facets));
      const countries = (g.terms?.countries || []).map((c) => facetEntry(data?.facets?.invests_in, c)?.label || c);
      return factOf(key, label, g, [...regions, ...countries].join(', '));
    }
    return factOf(key, label, g, g.statements?.[0]?.wording || 'Worded by the source', { worded: true, note: 'as the source words it; not placed in a region or country' });
  });
  push('cheque', 'Cheque', m.cheque, (key, label, c) => {
    const s = c?.statements?.[0] || null;
    if (!c || c.status === 'not_recorded' || !s) return { key, label, state: 'not_recorded' };
    if (s.comparable) {
      const lo = chequeFigure(s.min_cents, s.currency);
      const hi = chequeFigure(s.max_cents, s.currency);
      const text = lo && hi ? `${lo} to ${hi}` : lo ? `from ${lo}` : `up to ${hi}`;
      return factOf(key, label, c, text, { comparable: true, note: `${QUALIFIER_WORDS[s.qualifier] || 'a range'} in ${s.currency}` });
    }
    const unverified = !['stated', 'reviewed'].includes(s.currency_basis) || !s.currency;
    const note = [QUALIFIER_WORDS[s.qualifier] || 'as stated', unverified ? 'currency not verified' : null].filter(Boolean).join(' · ');
    return factOf(key, label, c, s.wording || 'Worded by the source', { worded: true, comparable: false, note });
  });
  if (facts.every((f) => f.state === 'not_recorded')) return { state: 'none', text: 'No source states a stage, a place or a cheque for this record.' };
  return { state: 'ok', facts };
}

/**
 * D7856 part 2: one mandate block split into the row's own statements and those lent by its manager
 * (`stated_for: 'manager'`), each as a block of the same shape. `[block, null]` when nothing is lent, so a row
 * with no relationship reads exactly as before. Terms are kept in the answer's order, each side holding only the
 * terms its own statements name; a side whose statements name none reads as worded. The answer's `source_count`
 * covers both sides together, so neither side carries it: a split side names its other sources instead
 * (`also`), and nothing is counted here.
 */
export function splitLent(block) {
  const all = Array.isArray(block?.statements) ? block.statements : [];
  const lentList = all.filter((x) => x?.stated_for === 'manager');
  if (!lentList.length) return [block, null];
  const side = (list) => {
    if (!list.length) return null;
    const named = new Set(list.flatMap((x) => (Array.isArray(x?.terms) ? x.terms : [])));
    const first = list[0]?.provenance?.source_name;
    const also = [...new Map(list.map((x) => [x?.provenance?.source_name, x?.provenance])).entries()]
      .filter(([name]) => name && name !== first).map(([, p]) => p);
    const out = { ...block, source_count: null, also, statements: list };
    // A cheque reads from its first statement, which says itself whether it is comparable.
    if (list.some((x) => 'comparable' in (x || {}))) return out;
    if (Array.isArray(block.terms)) {
      const terms = block.terms.filter((t) => named.has(t));
      return { ...out, status: terms.length ? 'stated' : 'unmapped', terms };
    }
    const regions = (block.terms?.regions || []).filter((t) => named.has(t));
    const countries = (block.terms?.countries || []).filter((t) => named.has(t));
    return { ...out, status: regions.length || countries.length ? 'stated' : 'unmapped', terms: { regions, countries } };
  };
  return [side(all.filter((x) => x?.stated_for !== 'manager')), side(lentList)];
}

/** D7756: the Sheet's fallback when its own read carries no `proposed` fields (D7167): it says nothing of other funds. */
export const SHEET_STAGE_UNANSWERED = 'This fund’s read did not answer its stage.';
export const SHEET_GEOGRAPHY_UNANSWERED = 'This fund’s read did not answer where it invests. Manager HQ is where the manager is based, not where it invests.';

/** D7756 (RFD-09B): the coverage disclosure's zero sentences for a cheque and a stated manager. */
export const CHEQUE_REASON = 'No list records a cheque for any record yet.';
export const MANAGER_REASON = 'No list states a manager for any record yet.';

/**
 * D7756 (RFD-09B): mandate coverage from `coverage.mandate`: the records of the
 * whole directory with each fact stated, and how many cheques can be compared.
 * A count of zero keeps the fixed sentence; a block marked unavailable (or an
 * answer without one) is Unavailable.
 */
export function mandateCoverageRows(coverage) {
  const m = coverage?.mandate;
  if (!m || m.status !== 'ok') return { state: 'unavailable' };
  const total = Number(m.total ?? coverage?.total ?? 0);
  const n = (k) => Number(m[k] ?? 0);
  return {
    state: 'ok',
    total,
    rows: [
      { key: 'stage', label: 'Stage', n: n('stage'), zero: STAGE_REASON },
      { key: 'geography', label: 'Investment geography', n: n('geography'), zero: GEOGRAPHY_REASON },
      { key: 'cheque', label: 'Cheque', n: n('cheque'), zero: CHEQUE_REASON,
        sub: n('cheque') ? `${num(n('cheque_comparable'))} of them can be compared: a range or a bound in a named currency. No other cheque matches a cheque filter.` : null },
      { key: 'manager', label: 'Stated manager', n: n('manager'), zero: MANAGER_REASON },
    ],
  };
}

// ---------------------------------------------------------------------------
// D7758 (#7758, RFD-10 to RFD-12): record kinds, the reported date and coverage by region, kind and year.
// ---------------------------------------------------------------------------

const KIND_RE = /^[a-z_]{0,40}$/;

/** D7758 (RFD-10B): the search label, naming what D7749's `q` matches: the name, the vehicle label and a stated manager. */
export const SEARCH_LABEL = 'Search names, vehicle labels and stated managers';

/** D7758 (RFD-12B): the sentence under coverage by region, kind and year. */
export const INVENTORY_SENTENCE = 'These lists are not a current worldwide inventory of active funds. Each record is what a list said, on the date it gives.';

/** D7758: the Manager HQ region's note, so it is never read as where funds invest. */
export const HQ_REGION_NOTE = 'Where the manager is based, not where it invests.';

const lowerFirst = (w) => (w ? `${w[0].toLowerCase()}${w.slice(1)}` : w);

/**
 * D7758: a kind's word, singular ("Fund vehicle", "Manager"). A kind the
 * profile knows takes its words (`KINDS`, D7757), so a row, its Sheet and its
 * profile agree; any other served kind reads by the answer's own label; `none`
 * (or no kind) reads as the answer labels it, else "Kind not recorded".
 */
export function kindWord(value, facets) {
  const entry = facetEntry(facets?.kind, value || 'none');
  if (!value || value === 'none') return entry?.label || KINDS.unknown.eyebrow;
  if (KINDS[value] && value !== 'unknown') return KINDS[value].eyebrow;
  return entry?.label || termWord(value);
}

/** D7758: whether an answer row says anything of its kind (the Worker always sends `record_kind`, null when not recorded). */
export const hasKind = (item) => !!item && typeof item === 'object' && Object.prototype.hasOwnProperty.call(item, 'record_kind');

/** "140 fund vehicles", "1 manager", "2 with kind not recorded". */
export function kindCount(value, n, facets) {
  if (!value || value === 'none') return `${num(n)} with ${lowerFirst(kindWord('none', facets))}`;
  const w = lowerFirst(kindWord(value, facets));
  return `${num(n)} ${n === 1 ? w : `${w}s`}`;
}

/**
 * D7758 (RFD-10): the kinds beside the count line. With no kind asked, each
 * kind of `facets.kind` with a count, as served (that facet leaves only the
 * kind filter out, so its counts are the matches); with a kind asked, that
 * kind and the answer's `total`. Empty when the answer carries no kind counts.
 */
export function kindBreakdown(data) {
  const n = Number(data?.total || 0);
  if (!n) return [];
  if (data?.kind) return [kindCount(data.kind, n, data.facets)];
  const list = Array.isArray(data?.facets?.kind) ? data.facets.kind : null;
  if (!list) return [];
  return list.filter((x) => Number(x?.count) > 0).map((x) => kindCount(x.value, Number(x.count), data.facets));
}

/** D7758 (RFD-10): the Kind filter's options, from `facets.kind`: each kind with a count, and the asked one kept. */
export function kindOptions(facets, asked) {
  const list = Array.isArray(facets?.kind) ? facets.kind : [];
  const out = list.filter((x) => Number(x?.count) > 0 || x?.value === asked)
    .map((x) => ({ value: x.value, label: kindWord(x.value, facets), count: Number(x.count ?? 0) }));
  if (asked && !out.some((x) => x.value === asked)) out.push({ value: asked, label: kindWord(asked, facets), count: null });
  return out;
}

const joinAnd = (words) => (words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}` : words[0]);

/**
 * D7758: the intro's subject, the kinds the whole directory holds by
 * `coverage.kinds` ("fund vehicles and managers"), else "records".
 */
export function introSubject(coverage) {
  const list = Array.isArray(coverage?.kinds) ? coverage.kinds : [];
  const words = list.filter((x) => x?.value && x.value !== 'none' && Number(x.count) > 0)
    .map((x) => `${lowerFirst(kindWord(x.value, { kind: list }))}s`);
  return words.length ? joinAnd(words) : 'records';
}

/**
 * D7758 (RFD-10B, RFD-11): a row's size cell. A size in a marked currency
 * prints; a manager, accelerator or resource with no size reads Not applicable
 * with the profile's reason (never Not recorded, never 0); a size the Worker
 * withholds because its currency is not recorded reads "Currency not recorded"
 * with the Worker's reason (the amount is not served, so it is not shown);
 * any other row reads Not recorded.
 */
export function sizeCellOf(item) {
  const s = sizeOf(item);
  if (s.text) return { state: 'sized', ...s };
  const k = kindOf(item);
  if (k.notApplicable) return { state: 'na', text: null, currency: null, reason: k.notApplicable };
  if (s.reason && s.reason !== 'Not recorded') return { state: 'no_currency', text: null, currency: null, reason: s.reason };
  return { state: 'none', text: null, currency: null, reason: s.reason };
}

/** D7758 (RFD-10B): vintage, or Not applicable on a kind that is not one vehicle, or Not recorded. */
export function vintageCellOf(item) {
  if (item?.fund_year != null) return { state: 'recorded', text: String(item.fund_year) };
  const k = kindOf(item);
  return k.notApplicable ? { state: 'na', reason: k.notApplicable } : { state: 'none', reason: null };
}

/**
 * D7758 (RFD-12): a row's reported date from D7750's `reported` block:
 * "Reported 4 Nov 2024" as served (a future date too, read as written), the
 * undated state with the Worker's reason, or Unavailable when the statements
 * could not be read. No age, no threshold and no reading of the browser's
 * clock. Null when the answer carries no block.
 */
export function reportedOf(item) {
  const r = item?.reported;
  if (!r || typeof r !== 'object') return null;
  if (r.status === 'dated' && typeof r.date === 'string' && r.date) return { state: 'dated', text: `Reported ${day(r.date)}`, date: r.date };
  if (r.status === 'undated') return { state: 'undated', text: 'Reported date not recorded', reason: r.reason || null };
  return { state: 'unavailable', text: 'Reported date unavailable', reason: r.reason || null };
}

/** True when the list is ordered by reported date. */
export const reportedSorted = (sort) => sort === 'reported' || sort === '-reported';

/**
 * D7758 (RFD-12): under a reported-date sort, the order and the undated rows
 * that come last, "947 of 3,180", from `reported_undated` and `total`. Null
 * for any other sort, or when the answer does not count them.
 */
export function reportedSortLine(query, data) {
  if (!reportedSorted(query?.sort) || !data || data.reported_undated == null) return null;
  const u = Number(data.reported_undated);
  return {
    title: `Sorted by ${lowerFirst(sortLabel(query.sort))}.`,
    body: u ? `Rows with no reported date come last: ${num(u)} of ${num(data.total || 0)}.` : 'Every matching row has a reported date.',
  };
}

/**
 * D7758 (RFD-12B): coverage by Manager HQ region, by kind and by reported year,
 * from `coverage.hq_regions`, `coverage.kinds` and `coverage.reported_years`.
 * Each value is its own row with its served count; values counting nothing are
 * left out, and nothing is added. A block the answer marks unavailable reads
 * Unavailable; a block it does not carry is not drawn.
 */
export function ageCoverage(coverage) {
  const total = Number(coverage?.total || 0);
  const rows = (values, label = (v) => v.label || v.value) => (Array.isArray(values) ? values : [])
    .filter((v) => Number(v?.count) > 0).map((v) => ({ key: v.value, label: label(v), n: Number(v.count) }));
  const boxes = [];
  const hq = coverage?.hq_regions;
  if (hq) {
    boxes.push(hq.status === 'unavailable' || !Array.isArray(hq.values)
      ? { key: 'hq', title: 'By Manager HQ region', note: HQ_REGION_NOTE, state: 'unavailable' }
      : { key: 'hq', title: 'By Manager HQ region', note: HQ_REGION_NOTE, state: 'ok', rows: rows(hq.values), basis: hq.basis || null });
  }
  if (Array.isArray(coverage?.kinds)) {
    boxes.push({ key: 'kind', title: 'By kind', state: 'ok', rows: rows(coverage.kinds, (v) => kindWord(v.value, { kind: coverage.kinds })) });
  }
  const yr = coverage?.reported_years;
  if (yr) {
    boxes.push(yr.status === 'ok' && Array.isArray(yr.values)
      ? { key: 'year', title: 'By reported year', state: 'ok', rows: rows(yr.values) }
      : { key: 'year', title: 'By reported year', state: 'unavailable', reason: yr.reason || null });
  }
  return { total, boxes };
}

/*
 * D7856 part 2 (#7856, board RCF-04, D7844, D10112): the Organisation type filter. Organisation type is a role
 * (D7826's closed set) of an organisation the viewer may see that is linked to the record, or `none`; it is never the
 * record's own kind (D7744), and the two are labelled apart. Every option, label and count is the answer's:
 * `facets.org_type` (rows per role over every other filter; a role with no row is left out) and
 * `facets_unmapped.org_type` (rows linked to an organisation that records no role). A record counts under each role
 * its organisation holds, so the counts are never added up here.
 */
export const ORG_TYPE_LABEL = 'Organisation type';
export const ORG_TYPE_ANY = 'Any organisation type';
export const ORG_TYPE_NOTE = 'The role of the organisation linked to each record, not the record’s kind. A record counts under each role its organisation holds, so the counts are not added up.';
export const ORG_TYPE_ALL_NONE = 'No matching record is linked to an organisation you can see, so each counts under “No organisation linked”.';
export const ORG_TYPE_UNAVAILABLE = 'The organisation records could not be read.';

const orgEntry = (facets, value) => (Array.isArray(facets?.org_type) ? facets.org_type.find((x) => x?.value === value) : null);
/** A count as the answer gives it; one it does not give is null, never 0. */
const countOf = (n) => (n == null || !Number.isFinite(Number(n)) ? null : Number(n));

/** The answer's label for a role or `none`; a value the answer does not list reads as its own words. */
export function orgTypeWord(value, facets) {
  const entry = orgEntry(facets, value);
  if (entry?.label) return entry.label;
  if (value === 'none') return 'No organisation linked';
  return termWord(value);
}

/**
 * The control's state, from the answer only:
 *   `ok`          — the answer serves `facets.org_type`: its options, less a role it counts at 0 (the one asked stays);
 *   `unavailable` — `org_status: 'unavailable'`: the control is drawn off, with the answer's reason, never as an
 *                   empty list and never as "none";
 *   `absent`      — the answer says nothing of organisations and none is asked: no control.
 * `allNone` is a successful answer that lists rows under `none`, no role, and 0 rows with no role recorded: a true
 * reading for this viewer (an organisation the viewer may not see reads as none, D7826), said as such.
 */
export function orgTypeState(data, asked) {
  const facets = data?.facets;
  if (data?.org_status === 'unavailable') {
    // The chip beside it already says Unavailable, so the answer's own prefix is not printed twice.
    const why = String(data.org_reason || '').replace(/^Unavailable:\s*/i, '').replace(/\.$/, '');
    return { state: 'unavailable', reason: why ? `${why[0].toUpperCase()}${why.slice(1)}.` : ORG_TYPE_UNAVAILABLE };
  }
  if (!Array.isArray(facets?.org_type)) return asked ? { state: 'ok', options: [{ value: asked, label: orgTypeWord(asked, facets), count: null }], unmapped: null, allNone: false } : { state: 'absent' };
  const options = facets.org_type.map((x) => ({ value: x.value, label: orgTypeWord(x.value, facets), count: countOf(x.count) }))
    .filter((x) => x.count !== 0 || x.value === asked);
  if (asked && !options.some((x) => x.value === asked)) options.push({ value: asked, label: orgTypeWord(asked, facets), count: null });
  const unmapped = countOf(data?.facets_unmapped?.org_type);
  const counted = facets.org_type.filter((x) => countOf(x?.count) !== 0);
  const allNone = counted.length === 1 && counted[0].value === 'none' && countOf(counted[0].count) != null && unmapped === 0;
  return { state: 'ok', options, unmapped, allNone };
}

/** "3 records are linked to an organisation that records no role." — the answer's `facets_unmapped.org_type`. */
export function orgTypeUnmappedLine(unmapped) {
  if (unmapped == null || !(unmapped > 0)) return null;
  return `${num(unmapped)} ${unmapped === 1 ? 'record is' : 'records are'} linked to an organisation that records no role, so ${unmapped === 1 ? 'it counts' : 'they count'} under no option.`;
}
