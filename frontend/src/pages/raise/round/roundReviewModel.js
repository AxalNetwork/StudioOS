/**
 * D10647 part 3 (#10647): the round review's words, pure. Every figure, state and reason is the Worker's
 * (`/api/round-revisions`); nothing here works out a dilution, a runway or a total. It also turns the funding-goal
 * form into the one request a new revision takes.
 */
import { exponentOf, formatMicro, parseMinor, toMajorString } from '../../../lib/money.js';
import { amount, dayText, shortDay } from '../useoffunds/runwayBridgeModel.js';

export { amount, dayText };
export const NEW_MONEY = 'This round Investors';
export const count = (n) => Number(n).toLocaleString('en-US');
export const percent = (n) => (typeof n === 'number' && Number.isFinite(n) ? `${n.toFixed(2)}%` : null);
export const plural = (n, one, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`;
export const roundName = (round) => round?.name || 'This round';

/** Glyph, word and border of each state. A glyph repeats only across domains, never inside one (RRV-07). */
export const REVISION_CHIP = { draft: ['◔', 'Draft', 'violet'], in_review: ['◑', 'In review', 'amber'], withdrawn: ['◔', 'Draft · review withdrawn', 'violet'], superseded: ['⊖', 'Superseded', 'dotted'],
  accepted: ['✓', 'Accepted', 'green'], returned: ['↩', 'Returned', 'amber'], declined: ['×', 'Declined', 'dotted'], issued: ['●', 'Issued', 'green'] };
export const GAP_CHIP = { open: ['○', 'Open', 'solid'], in_progress: ['◐', 'In progress', 'solid'], done: ['✓', 'Done', 'green'], unassigned: ['+', 'Unassigned', 'dashed'] };
export const gapState = (g) => (g.state === 'done' ? 'done' : g.assignee?.can_reach ? g.state : 'unassigned');
export const GAP_ORDER = ['done', 'in_progress', 'open', 'unassigned'];
/** How many rows show each chip, so the chips add up to the list. */
export const gapCounts = (items) => Object.fromEntries(GAP_ORDER.map((k) => [k, items.filter((g) => gapState(g) === k).length]));
export const openOf = (items) => { const open = items.filter((g) => g.state !== 'done').length; return `${count(open)} open of ${count(items.length)}`; };
export const personName = (p) => p?.name || (p ? `Member ${p.user_id}` : null);
export const ownerWords = (g) => (!g.assignee ? 'No owner' : g.assignee.can_reach ? personName(g.assignee) : `${g.assignee.name || 'A former member'}, who can no longer open this round`);

/** What stops a gap being marked done, before the Worker is asked. Null when nothing here does. */
export function doneBlock(gap, instruments, evidenceRef = gap.evidence?.state === 'attached' ? gap.evidence.ref : null) {
  if (gap.term) {
    if (instruments?.state !== 'ok') return 'The cap table could not be read, so whether the term is recorded is not known.';
    const term = instruments.items.find((i) => i.instrument_uid === gap.instrument_uid)?.terms.find((t) => t.term === gap.term);
    if (term && term.state !== 'recorded') return `Record the ${term.label.toLowerCase()} on the cap table first, then save a new revision. Done is never set by hand over a missing term.`;
  }
  return evidenceRef ? null : 'Attach the evidence first. A gap is never marked done without it.';
}

const PART = { period: 'the dates', milestones: 'the milestones', evidence: 'the required evidence' };
/** Why this revision exists: what its terms changed from the one before. Empty when that is not in hand. */
export function changedWords(r, before) {
  if (r.returned_from) return `with the terms of r${r.returned_from}`;
  if (r.revision === 1) return 'as the first revision';
  if (!r.changed || !r.terms) return '';
  if (!r.changed.length) return 'when what is recorded of an instrument changed';
  const t = r.terms, b = before?.terms, cur = (x) => x.currency;
  const from = (label, f) => (b ? `${label} from ${f(b) ?? 'Not recorded'} to ${f(t) ?? 'Not recorded'}` : label);
  const say = {
    target: () => from('the target', (x) => amount(x.target_minor, cur(x))),
    price: () => from('the price per share', (x) => (x.price_per_share_micros === null ? null : formatMicro(x.price_per_share_micros, cur(x)))),
    pool: () => from('the option pool top-up', (x) => (x.pool_top_up_shares === null ? null : count(x.pool_top_up_shares))),
  };
  return `changing ${r.changed.map((k) => (say[k] ? say[k]() : PART[k] || k)).join(', ')}`;
}

export const periodText = (t) => (t.period_start && t.period_end ? `${(t.period_start.slice(0, 4) === t.period_end.slice(0, 4) ? shortDay : dayText)(t.period_start)} – ${dayText(t.period_end)}`
  : t.period_start ? `From ${dayText(t.period_start)}` : t.period_end ? `Until ${dayText(t.period_end)}` : null);

const TYPE = { option_pool: 'Option pool', safe: 'Converts in this round', options: 'Options', preferred: 'Preferred', common: 'Common' };
/**
 * One row per holder, before and after. A holder on one side only says why: it converts in the round, or it is the new
 * money. Holders are never dropped, and a row with no figure never shows 0%.
 */
export function ownershipRows(before, after, round) {
  const key = (h) => `${h.type} ${h.holder}`;
  const a = before?.holders ?? [], b = after?.holders ?? [];
  return [...new Set([...a, ...b].map(key))].map((k) => {
    const x = a.find((h) => key(h) === k), y = b.find((h) => key(h) === k), h = x ?? y;
    const fresh = h.holder === NEW_MONEY && !x;
    const pool = h.type === 'option_pool';
    return {
      key: k, label: pool ? 'Option pool' : fresh ? `${roundName(round)} investors` : h.holder,
      note: pool ? (after?.pool_top_up_shares ? `after a ${count(after.pool_top_up_shares)} top-up` : null) : fresh ? 'new money' : TYPE[h.type] || null,
      before: x ? percent(x.pct) : fresh ? '–' : h.type === 'safe' ? 'converts' : '–', after: y ? percent(y.pct) : after ? '–' : null,
    };
  });
}

/** One line per use of the plan, its amount and its share of the plan's own total. */
export const useRows = (uses) => (uses?.lines ?? []).filter((l) => l.minor > 0).map((l) => ({ ...l, share: uses.total_minor > 0 ? `${Math.round((l.minor / uses.total_minor) * 100)}%` : null }));

// ───────────────────────────────────────────────────────────── the funding-goal form

export const ABOUT_WORDS = [['other', 'Something else'], ['instrument', 'A term of a SAFE or note'], ['target', 'The target'], ['period', 'The dates'], ['price', 'The price per share'],
  ['pool', 'The option pool'], ['milestones', 'A milestone'], ['evidence', 'Required evidence'], ['costs', 'Planned costs'], ['cash', 'Opening cash']];

let made = 0;
/** A row's own key, new against the keys already used. */
export const newKey = (prefix, used) => { let k; do { made += 1; k = `${prefix}-${made}`; } while (used.includes(k)); return k; };

/** The form a revision opens with: the latest terms, or the round's settings when there is no revision yet. */
export function goalForm(terms, round) {
  const t = terms || {}, cur = t.currency || round?.currency || 'USD';
  const micros = t.price_per_share_micros;
  return {
    name: round?.name || '', currency: cur, target: t.target_minor != null ? toMajorString(t.target_minor, cur) : round?.target_amount != null ? String(round.target_amount) : '',
    period_start: t.period_start || '', period_end: t.period_end || '', close_on: t.close_on || round?.close_date || '',
    price: micros != null ? String(micros / 1_000_000) : '', pool: t.pool_top_up_shares != null ? String(t.pool_top_up_shares) : '',
    milestones: (t.milestones || []).map((m) => ({ key: m.key, label: m.label, evidence: m.evidence || '', due_on: m.due_on || '' })),
    required_evidence: (t.required_evidence || []).map((e) => ({ ...e })),
  };
}

/** "1.20" as 1,200,000 millionths, exactly: text to digits, never through a float. */
export function parseMicros(text) {
  const t = String(text ?? '').trim();
  if (!t) return { ok: true, value: null };
  const m = /^(\d{1,7})(?:\.(\d{1,6}))?$/.exec(/^\d{1,3}(,\d{3})+(\.\d*)?$/.test(t) ? t.replace(/,/g, '') : t);
  const value = m ? Number(m[1] + (m[2] || '').padEnd(6, '0')) : 0;
  return m && value > 0 ? { ok: true, value } : { ok: false, message: 'Write the price per share as a number above 0 with up to six decimals, such as 1.20.' };
}
const wholeShares = (text) => {
  const t = String(text ?? '').trim();
  if (!t) return { ok: true, value: null };
  const n = /^(\d+|\d{1,3}(,\d{3})+)$/.test(t) ? Number(t.replace(/,/g, '')) : NaN;
  return Number.isSafeInteger(n) ? { ok: true, value: n } : { ok: false, message: 'Write the option pool top-up as a whole number of shares.' };
};

/** The request a form makes, or the first thing wrong with it and the field it is in. Every term is sent, so nothing is carried unseen. */
export function goalBody(f) {
  const no = (field, message) => ({ ok: false, field, message });
  const target = parseMinor(f.target, f.currency);
  if (!target.ok) return no('target', target.reason === 'empty' ? 'Set the target.' : target.message);
  if (target.minor < 1) return no('target', 'The target is an amount above 0.');
  if (f.period_start && f.period_end && f.period_end < f.period_start) return no('period_end', 'The raise ends before it starts.');
  const price = parseMicros(f.price), pool = wholeShares(f.pool);
  if (!price.ok) return no('price', price.message);
  if (!pool.ok) return no('pool', pool.message);
  if (f.milestones.some((m) => !m.label.trim())) return no('milestones', 'Name each milestone, or remove it.');
  if (f.required_evidence.some((e) => !e.label.trim())) return no('required_evidence', 'Name each piece of evidence, or remove it.');
  return {
    ok: true,
    body: {
      target_minor: target.minor, currency: f.currency, period_start: f.period_start || null, period_end: f.period_end || null, close_on: f.close_on || null,
      price_per_share_micros: price.value, pool_top_up_shares: pool.value,
      milestones: f.milestones.map((m) => ({ key: m.key, label: m.label.trim(), evidence: m.evidence.trim() || null, due_on: m.due_on || null })),
      required_evidence: f.required_evidence.map((e) => ({ key: e.key, label: e.label.trim() })),
    },
  };
}
/** The round's settings a first revision starts, in the currency's own units, as the round's own form sends them. */
export const roundBody = (projectId, f, terms) => ({ project_id: projectId, name: f.name.trim() || null, target_amount: Number(toMajorString(terms.target_minor, terms.currency)), currency: terms.currency, close_date: terms.close_on });
export const currencyStep = (currency) => (exponentOf(currency) === 0 ? 'numeric' : 'decimal');

/** One key for one request: the same body keeps it, so a second press never saves twice; a changed body takes a new one. */
export function keyKeeper(make = () => globalThis.crypto.randomUUID()) {
  let held = null;
  return (body) => { const text = JSON.stringify(body); if (held?.text !== text) held = { text, key: make() }; return held.key; };
}

// ───────────────────────────────────────────────────────────── part 4: compare, terms, history

/** What can be compared: this round's revisions, newest first, then the cap table's saved scenarios. */
export const compareSides = (view) => [
  ...view.revisions.map((r) => ({ ref: `revision:${r.uid}`, kind: 'revision', label: `r${r.revision}${r.latest ? ' · latest' : ''}` })),
  ...(view.scenarios.items ?? []).map((s) => ({ ref: `scenario:${s.uid}`, kind: 'scenario', label: `Scenario: ${s.name}` })),
];

const signed = (n, text) => (n === null || n === undefined ? null : n === 0 ? 'same' : `${n > 0 ? '+' : '−'}${text(Math.abs(n))}`);
const points = (n) => `${n.toFixed(2)} pts`;
const share = (h) => (h ? percent(h.pct) : '–');
const LINES = [
  ['pre_money_minor', 'Pre-money valuation', amount], ['price_per_share_micros', 'Price a share', formatMicro], ['new_money_minor', 'New money', amount],
  ['new_shares', 'New shares', count], ['pool_top_up_shares', 'Option pool top-up', count], ['fully_diluted_shares', 'Fully diluted shares', count],
];
const NONE = '≈ none yet';
const holderKey = (h) => `${h.type} ${h.holder}`;
function holderRows(sides, round) {
  const keys = [...new Set(sides.flatMap((f) => (f?.holders ?? []).map(holderKey)))];
  const at = (f, k) => f?.holders.find((h) => holderKey(h) === k);
  return keys.map((k) => { const h = sides.map((f) => at(f, k)).find(Boolean); return { key: k, h, label: h.type === 'option_pool' ? 'Option pool' : h.holder === NEW_MONEY ? `${roundName(round)} investors` : h.type === 'safe' ? `${h.holder}, converted` : h.holder, at: sides.map((f) => at(f, k)) }; });
}
/** One row per line of the Worker's comparison: today, A, B and its own difference. Nothing is subtracted here. */
export function compareRows({ currency, today, a, b, difference: d }, round) {
  const [t, x, y] = [today.figures, a.figures, b.figures];
  const cell = (f, get) => (f ? get(f) : NONE);
  const rows = LINES.map(([k, label, as]) => ({ key: k, label, cells: [k === 'fully_diluted_shares' ? (t ? count(t[k]) : null) : '–', cell(x, (f) => as(f[k], currency)), cell(y, (f) => as(f[k], currency)), d ? signed(d[k], (n) => as(n, currency)) : '–'] }));
  rows.push({ key: 'founders', label: 'Founders together', cells: [t ? percent(t.founders.pct) : null, cell(x, (f) => percent(f.founders.pct)), cell(y, (f) => percent(f.founders.pct)), d ? signed(d.founders_pct, points) : '–'] });
  for (const r of holderRows([t, x, y], round)) {
    const by = d?.holders.find((h) => holderKey(h) === r.key);
    rows.push({ key: r.key, label: r.label, cells: [t ? share(r.at[0]) : null, cell(x, () => share(r.at[1])), cell(y, () => share(r.at[2])), d ? signed(by ? by.pct : 0, points) : '–'] });
  }
  return rows;
}
/** The dialog's two columns: each term from its revision, each result from the Worker's comparison. */
export function returnRows(now, then, { a, b }, round) {
  const term = (key, label, get, ...parts) => {
    const [x, y] = [now, then].map((t) => (t ? get(t) : null)), same = now && then && parts.every((k) => JSON.stringify(now[k]) === JSON.stringify(then[k]));
    return { key, label, cells: [x, y === null ? null : `${y} · ${same ? 'same' : 'changed'}`] };
  };
  const named = (list) => list.map((x) => x.label).join(', ') || null;
  const [x, y] = [a.figures, b.figures], result = (key, label, get) => ({ key, label, cells: [x ? get(x) : NONE, y ? get(y) : NONE] });
  return [
    term('target', 'Target', (t) => amount(t.target_minor, t.currency), 'target_minor', 'currency'), term('period', 'Raise period', periodText, 'period_start', 'period_end'), term('close', 'Close by', (t) => (t.close_on ? dayText(t.close_on) : null), 'close_on'),
    term('price', 'Price a share', (t) => (t.price_per_share_micros === null ? null : formatMicro(t.price_per_share_micros, t.currency)), 'price_per_share_micros', 'currency'), term('pool', 'Option pool top-up', (t) => (t.pool_top_up_shares === null ? null : count(t.pool_top_up_shares)), 'pool_top_up_shares'),
    { ...term('milestones', 'Milestones', (t) => named(t.milestones), 'milestones'), words: true }, { ...term('evidence', 'Required evidence', (t) => named(t.required_evidence), 'required_evidence'), words: true },
    result('fully_diluted', 'Fully diluted shares', (f) => count(f.fully_diluted_shares)), result('founders', 'Founders after', (f) => percent(f.founders.pct)),
    result('investors', `${roundName(round)} investors after`, (f) => percent(f.new_investors_pct)), result('pool_pct', 'Option pool after', (f) => percent(f.pool_pct)),
  ];
}
/** The gaps that lose their evidence because the part they are about goes back. */
export const reopened = (gaps, changed) => (gaps.items ?? []).filter((g) => changed.includes(g.about) && (g.state === 'done' || g.evidence));

/** What sending one side for review does: nothing to save for the latest revision, a return, or a scenario's terms as the next one. */
export function selectPlan(side, latest, view, currency) {
  const next = latest.revision + 1, [kind, uid] = side.ref.split(':');
  const kept = ` r${latest.revision} is kept.`;
  if (kind === 'revision') {
    if (uid === latest.uid) return { why: sendBlock(latest), cta: `Send r${latest.revision} for review`, note: `r${latest.revision} is the latest revision, so nothing new is saved.`, body: null, save: async () => ({ uid: latest.uid, revision: latest.revision }) };
    if (!view.revisions.find((r) => r.uid === uid)?.terms) return { why: 'Its stored terms could not be read, so it cannot be sent.' };
    return { why: null, cta: `Send ${side.name} for review as r${next}`, note: `r${next} takes ${side.name}’s terms.${kept}`, body: { from: uid }, save: (client, project, o) => client.returnTo(project, uid, o) };
  }
  const f = side.figures;
  if (!f) return { why: `${side.name} has no definitive figures, so its price and pool cannot be taken from it.` };
  if (!latest.terms) return { why: latest.terms_reason };
  if (latest.terms.currency !== currency) return { why: `The round is in ${latest.terms.currency} and the scenario in ${currency}. An amount is never converted.` };
  const saved = side.as_revision, g = saved?.figures;
  if (!g) return { why: saved?.reason || `What r${next} would add up to could not be worked out.` };
  const body = { price_per_share_micros: f.price_per_share_micros, pool_top_up_shares: f.pool_top_up_shares, target_minor: f.new_money_minor };
  return {
    why: null, cta: `Send ${side.name} for review as r${next}`, body, save: (client, project, o) => client.save(project, { ...body, ...o }),
    note: `r${next} takes its price of ${formatMicro(f.price_per_share_micros, currency)} a share, its pool top-up of ${plural(f.pool_top_up_shares, 'share')} and its new money of ${amount(f.new_money_minor, currency)} as the target. The dates, milestones and evidence stay.${kept}`,
    differs: saved.same ? null : `r${next} will not read the same as ${side.name}. A revision adds its pool top-up after the new money, and this scenario takes it from the holders there now. As r${next}: ${amount(g.pre_money_minor, currency)} pre-money, not ${amount(f.pre_money_minor, currency)}; ${count(g.fully_diluted_shares)} fully diluted shares, not ${count(f.fully_diluted_shares)}${g.founders.pct === null ? '' : `; founders at ${percent(g.founders.pct)}, not ${percent(f.founders.pct)}`}.`,
  };
}

// ───────────────────────────────────────────────────────────── part 5: review, verdict, investor view

/** Why the latest revision cannot be sent for review, or null. Who reviews it is asked separately. */
export const sendBlock = (r) => (r.state === 'issued' ? `r${r.revision} is the investor view already.` : r.state === 'in_review' ? `r${r.revision} is already in review.` : r.state === 'accepted' && !r.review.moved ? `r${r.revision} is accepted already.` : null);
/** What a figure or its state is on the investor view, as one line per term or result. `was` is the view it would replace. */
export function viewRows(packet, was = null) {
  const rows = (p) => [
    ['target', 'Target', amount(p.terms.target_minor, p.terms.currency)], ['price', 'Price a share', p.terms.price_per_share_micros === null ? null : formatMicro(p.terms.price_per_share_micros, p.terms.currency)],
    ['pool', 'Option pool top-up', p.terms.pool_top_up_shares === null ? null : plural(p.terms.pool_top_up_shares, 'share')], ['founders', 'Founders after', p.after ? percent(p.after.founders_pct) : NONE],
    ['horizon', 'Cash horizon', p.horizon_months ? plural(p.horizon_months, 'month') : null],
  ];
  const old = was ? rows(was) : null;
  return rows(packet).map(([key, label, value], i) => ({ key, label, value, from: old ? old[i][2] : null, changed: !!old && old[i][2] !== value }));
}
/** What a version still lacks: a figure that waits for terms, and open readiness gaps. Empty when it lacks neither. */
export function packetNote({ after, missing, gaps }) {
  const names = [...new Set(missing.map((m) => m.name).filter(Boolean))], open = gaps.open.length;
  return [after ? null : `There is no definitive dilution figure${names.length ? `: terms of ${names.join(', ')} are missing` : ''}.`, open ? `${plural(open, 'readiness gap')} ${open === 1 ? 'is' : 'are'} open.` : null].filter(Boolean).join(' ');
}
export const issuedWords = (view) => (view.issued.state === 'issued' ? `The investor view is still r${view.issued.revision}.` : view.issued.state === 'none' ? 'No revision is the investor view yet.' : '');
export const sentWords = (revision, person, told, view) => [`r${revision} is sent to ${personName(person)}.`, told ? '' : 'StudioOS could not notify them, so tell them yourself.', issuedWords(view)].filter(Boolean).join(' ');
/** "Accepted by Cid". */
export const verdictWords = (q) => `${{ accepted: 'Accepted', returned: 'Returned', declined: 'Declined' }[q.verdict.verdict]} by ${personName(q.reviewer)}`;
/** Why the latest revision cannot become the investor view, or null (RRV-06). */
export function replaceWhy(view) {
  const r = view.latest, now = view.issued.state === 'issued' ? `r${view.issued.revision}, the investor view` : null;
  if (r.state !== 'accepted') return `r${r.revision} is not accepted. An unapproved revision ${now ? `cannot replace ${now}` : 'cannot become the investor view'}.`;
  return r.review.moved ? `The cap table or the plan changed since r${r.revision} was sent, so its reviewer accepted other figures. Send it for review again.` : null;
}

/** Each term state's glyph, word and border (RRV-07). */
export const TERM_CHIP = { recorded: ['✓', 'Recorded', 'green'], not_recorded: ['—', 'Not recorded', 'dashed'], not_verified: ['?', 'Not verified', 'amber'], unreadable: ['⌀', 'Unreadable source', 'dotted'], changed_since: ['◔', 'Changed on the cap table', 'violet'], not_in_revision: ['◔', 'New since this revision', 'violet'] };
const NO_TERM = { cap: 'No valuation cap', discount: 'No discount', mfn: 'No most favoured nation term', interest: 'No interest' };
export function termValue(t, currency) {
  if (t.none) return NO_TERM[t.term];
  if (t.value === null) return null;
  if (t.term === 'amount' || t.term === 'cap') return currency ? amount(Number(t.value), currency) : 'Its currency is not recorded';
  if (t.term === 'discount' || t.term === 'interest') return `${Number(t.value) / 100}%`;
  if (t.term === 'basis') return { post_money: 'Post-money', pre_money: 'Pre-money' }[t.value] || t.value;
  if (t.term === 'mfn') return t.value === 'yes' ? 'Yes' : 'No';
  if (t.term === 'issued_on' || t.term === 'maturity') return dayText(t.value);
  return t.term === 'source' ? 'On file' : t.value;
}
/** What a founder may say of a term. Not offered while the cap table holds something else: the next revision takes that first. */
export function termChoices(t) {
  if (t.state === 'changed_since' || t.state === 'not_in_revision') return [];
  const has = t.value !== null, out = [];
  if (!has && !t.none && NO_TERM[t.term]) out.push(['none', `It has none: ${NO_TERM[t.term].toLowerCase()}`]);
  if (t.none) out.push(['not_recorded', 'Not recorded after all']);
  if (has && t.state !== 'recorded') out.push(['recorded', 'Checked: it is right']);
  if (has && t.state !== 'not_verified') out.push(['not_verified', 'Not verified']);
  if (t.state !== 'unreadable') out.push(['unreadable', 'Its source can’t be read']);
  return out;
}
