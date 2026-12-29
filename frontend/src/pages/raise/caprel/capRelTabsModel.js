/**
 * D1193 (#3127) — Capital relationships part 5: Match (CRL7), Outreach
 * (CRL8), Commitments (CRL9, CRL10), Eadwyn's proposals (CRL11) and Activity
 * (CRL12), kept pure so `frontend/test/caprel_tabs_d1193.test.mjs` holds each
 * rule without a browser.
 *
 * READS. Match and Commitments draw D1190's reads; Outreach the prospects
 * (`api.raiseProspects`), the materials read and the caller's own drafts;
 * Activity its read. Every value nobody recorded reads "Not recorded", never
 * 0, and a commitment with no status is never counted.
 *
 * D7513 (#7513, RAC22C): a typed line recorded from a call's response keeps
 * that call (`line.call`, from `raise_prospects.round_call_uid`); the row names
 * it with its uid, and `?recorded=<prospect>` (the call page's link) marks the
 * moved line and says what was recorded, from the read alone.
 */
import { NO_STATUS, PASSED, STAGE_LABEL, centsText } from './capRelModel';

const day = (v) => (v ? String(v).slice(0, 10) : null);
const addDays = (iso, n) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/* Match (CRL7) ------------------------------------------------------------ */

export const FIT_WORDS = { fits: 'Fits', outside: 'Outside its focus', unclear: 'Unclear' };
export const FIT_FILTERS = [{ value: '', label: 'Any fit' }, { value: 'fits', label: 'Fits' }, { value: 'unclear', label: 'Unclear' }, { value: 'outside', label: 'Outside its focus' }];
export const MATCH_PAGE = 25;
export const MATCH_SORTS = [{ value: 'name', label: 'Name' }, { value: '-size', label: 'Largest fund first' }, { value: '-vintage', label: 'Newest fund first' }];

/** The match read's query from the filters on screen: an empty filter is no filter. */
export function matchQuery(f = {}) {
  const q = {};
  if (String(f.q || '').trim()) q.q = String(f.q).trim();
  for (const k of ['hq_country', 'focus', 'size_band', 'fit', 'stage', 'invests_in', 'sort']) if (f[k]) q[k] = f[k];
  if (f.warm) q.warm = 1;
  // D10475: a cheque amount goes only with its currency (amounts are never compared across currencies);
  // worded / none go alone, and a currency is never sent without an amount.
  const cheque = String(f.cheque || '');
  if (cheque === 'worded' || cheque === 'none') q.cheque = cheque;
  else if (/^\d+$/.test(cheque) && f.cheque_currency) { q.cheque = cheque; q.cheque_currency = f.cheque_currency; }
  q.limit = MATCH_PAGE;
  q.offset = Math.max(0, Number(f.offset) || 0);
  return q;
}

/** A fund's size: the directory's figure in its currency, or "Not recorded" with why. */
export const fundSize = (fund) => (fund?.fund_size_cents != null && fund?.size_currency
  ? centsText(fund.fund_size_cents, fund.size_currency) : 'Not recorded');

/* D10475 (#10475): a fund's mandate as the directory states it -------------- */

/** researchFundMandate.ts STAGE_LABEL, the words the stage facet is served with. */
export const MANDATE_STAGE_WORDS = Object.freeze({
  pre_seed: 'Pre-seed', seed: 'Seed', series_a: 'Series A', series_b: 'Series B', series_c_plus: 'Series C and later',
  growth: 'Growth', early_stage: 'Early stage', late_stage: 'Late stage', multi_stage: 'Multi-stage',
});

const mandatePart = (part, mapped) => {
  if (!part || part.status === 'not_recorded') return 'Not recorded';
  if (part.status === 'unmapped') return (part.statements || []).map((s) => s.wording).filter(Boolean).join('; ') || 'Not recorded';
  return mapped || 'Not recorded';
};

/** One cheque statement in words: a stated range or bound in its currency, else the source's own wording. */
function chequeText(s) {
  if (!s) return null;
  const lo = s.min_cents != null && s.currency ? centsText(s.min_cents, s.currency) : null;
  const hi = s.max_cents != null && s.currency ? centsText(s.max_cents, s.currency) : null;
  if (s.comparable && lo && hi) return `${lo}–${hi}`;
  if (s.comparable && lo) return `from ${lo}`;
  if (s.comparable && hi) return `up to ${hi}`;
  return s.wording || null;
}

/**
 * The three lines a Match row shows: what the fund states about the stage it
 * invests at, where it invests (never its headquarters) and its first
 * cheque. Each reads "Not recorded" when no served source states it, and all
 * three read "Unavailable" when the statements could not be read.
 */
export function mandateLines(m) {
  if (!m || m.status !== 'ok') return { stage: 'Unavailable', where: 'Unavailable', cheque: 'Unavailable', unavailable: true };
  const stage = mandatePart(m.stage, (m.stage?.terms || []).map((t) => MANDATE_STAGE_WORDS[t] || t).join(', '));
  const g = m.geography?.terms || {};
  const where = mandatePart(m.geography, [...(g.regions || []).map((r) => (r === 'global' ? 'Global' : r)), ...(g.countries || [])].join(', '));
  const ch = m.cheque;
  let cheque = 'Not recorded';
  if (ch && ch.status !== 'not_recorded') {
    const list = ch.statements || [];
    cheque = chequeText(list.find((s) => s.comparable)) || chequeText(list[0]) || 'Not recorded';
  }
  return { stage, where, cheque, unavailable: false };
}

/**
 * With a cheque amount asked, the funds left out because their cheque cannot
 * be compared, as counts of their own (never folded into the matches, never
 * read as none): stated in words, not stated, and stated only in another currency.
 */
export function chequeApart(d, f) {
  if (!d?.facets?.cheque || !/^\d+$/.test(String(f?.cheque || '')) || !f?.cheque_currency) return null;
  const { worded = 0, none = 0 } = d.facets.cheque;
  // `cheque_not_comparable` is every fund with a cheque statement but no amount in the asked currency,
  // the worded ones included; the rest of it states an amount in another currency only.
  const notComparable = d.facets.cheque_not_comparable;
  const other = notComparable == null ? null : Math.max(0, Number(notComparable) - Number(worded));
  return { worded: Number(worded), none: Number(none), otherCurrency: other, currency: f.cheque_currency };
}

/** The verified investors on Axal: a count, never names (#2457 owner question 10). */
export function verifiedLine(v, venture = 'your venture') {
  if (!v || v.count == null) return v?.reason || 'Not recorded.';
  const n = Number(v.count);
  return `${n} verified ${n === 1 ? 'investor' : 'investors'} on Axal ${n === 1 ? 'has' : 'have'} a published focus that fits ${venture}. Their names stay private until they answer a Call for Capital.`;
}

/** "1–25 of 312". */
export const pageLine = (offset, count, total) => (total ? `${offset + 1}–${offset + count} of ${total}` : 'None found');

/* Outreach (CRL8) --------------------------------------------------------- */

/**
 * The follow-ups, in the canvas's four groups: overdue, today, this week
 * (the next seven days), and in conversation with no next step. A passed
 * investor is never in them.
 */
export function followUpGroups(prospects = [], today = new Date().toISOString().slice(0, 10)) {
  const live = (Array.isArray(prospects) ? prospects : []).filter((p) => p && p.stage !== PASSED);
  const week = addDays(today, 7);
  const due = (p) => (p.next_step ? day(p.next_step_due) : null);
  const byDue = (a, b) => due(a).localeCompare(due(b));
  return [
    { key: 'overdue', label: 'Overdue', items: live.filter((p) => due(p) && due(p) < today).sort(byDue) },
    { key: 'today', label: 'Today', items: live.filter((p) => due(p) === today) },
    { key: 'week', label: 'This week', items: live.filter((p) => due(p) && due(p) > today && due(p) <= week).sort(byDue) },
    { key: 'none', label: 'No next step', items: live.filter((p) => !p.next_step && ['contacted', 'meeting', 'diligence'].includes(p.stage)) },
  ];
}

/** "3 overdue · 5 due in 7 days". */
export function followUpMeta(groups) {
  const n = (k) => groups.find((g) => g.key === k)?.items.length || 0;
  return `${n('overdue')} overdue · ${n('today') + n('week')} due in 7 days`;
}

/** Snooze moves a next step a week from today, or from its own date when that is later. */
export const snoozedDue = (due, today = new Date().toISOString().slice(0, 10)) => addDays(day(due) && day(due) > today ? day(due) : today, 7);

/** A draft as an email the founder sends from their own client. No address is ever sent anywhere by Axal. */
export function mailtoHref(email, subject, body) {
  const q = new URLSearchParams();
  if (subject) q.set('subject', subject);
  if (body) q.set('body', body);
  const s = q.toString().replace(/\+/g, '%20');
  return `mailto:${email ? encodeURIComponent(email).replace(/%40/g, '@') : ''}${s ? `?${s}` : ''}`;
}

export const DRAFT_PURPOSES = [
  { value: 'follow_up', label: 'Follow-up' },
  { value: 'thank_you', label: 'Thank-you after a pass' },
  { value: 'intro', label: 'Intro request' },
];

/* Commitments (CRL9, CRL10) ----------------------------------------------- */

export const COUNTED_ORDER = ['received', 'signed', 'wired', 'confirmed', 'pending'];
export const LISTED_ORDER = ['indicated', 'soft'];

/**
 * "Committed against the target": a segment per status with money, counted
 * first, then what is listed and not counted. A status with no money is not
 * drawn, and a share of the target only exists with a target.
 */
export function commitmentBar(read) {
  const by = read?.totals?.by_status || {};
  const words = read?.words?.status || {};
  const currency = read?.currency || 'USD';
  const target = read?.round?.target_cents ?? null;
  const seg = (s, counted) => {
    const cents = Number(by[s]?.cents) || 0;
    return cents > 0 ? { status: s, label: words[s] || s, cents, text: centsText(cents, currency), counted, share: target ? Math.min(100, (cents / target) * 100) : null } : null;
  };
  const counted = COUNTED_ORDER.map((s) => seg(s, true)).filter(Boolean);
  const listed = LISTED_ORDER.map((s) => seg(s, false)).filter(Boolean);
  const total = read?.totals?.counted_cents;
  return {
    counted, listed,
    total: total == null ? 'Not recorded' : centsText(total, currency),
    target: target == null ? null : centsText(target, currency),
    percent: read?.totals?.percent_of_target ?? null,
    // D6076: how much of the total rests on indicative checks, not on commitments anyone recorded.
    fromCheck: Number(read?.totals?.counted_from_check) || 0,
    fromCheckText: centsText(read?.totals?.counted_from_check_cents, currency),
    noStatus: Number(by.not_recorded?.investors) || 0,
    noStatusCents: Number(by.not_recorded?.cents) || 0,
  };
}

const DOCUMENT_WORDS = {
  attached: 'Signed document in the data room', gone: 'The signed document is no longer in the data room',
  unreadable: 'Whether the signed document is still in the data room could not be read',
};

/** Every commitment as a row: each line under its investor, with whether it counts and why not. */
export function commitmentRows(read, f = {}) {
  const words = read?.words || { status: {}, source: {} };
  const q = String(f.q || '').trim().toLowerCase();
  const rows = [];
  for (const inv of read?.investors || []) {
    for (const l of inv.lines || []) {
      rows.push({
        key: `${inv.key}:${l.key}`,
        prospect_id: inv.prospect_id,
        investor: inv.name,
        amount: l.cents == null ? 'Not recorded' : centsText(l.cents, l.currency),
        // D6076: a typed line with no saved commitment stands on the indicative check, and says so.
        amount_note: l.source === 'typed' && l.amount_basis === 'check' && l.cents != null ? 'Their indicative check. No commitment amount is recorded.' : null,
        document: DOCUMENT_WORDS[l.document] || null,
        status: l.status,
        status_label: l.status_label || words.status?.[l.status] || NO_STATUS,
        source_label: l.source_label || words.source?.[l.source] || 'Not recorded',
        on: day(l.on),
        counted: !!l.counted && l.key === inv.chosen?.key,
        call: l.call && l.call.uid ? { uid: String(l.call.uid), name: String(l.call.name || '') } : null,
        why: l.why_not_counted || (l.counted && l.key !== inv.chosen?.key ? 'Counted once, by this investor’s strongest line.' : null),
      });
    }
  }
  return rows.filter((r) => (!f.status || r.status === f.status) && (!q || r.investor.toLowerCase().includes(q)));
}

/** The prospect `?recorded=` names, or null for anything that is not a positive id. */
export function recordedParam(search = '') {
  const v = new URLSearchParams(search).get('recorded');
  return v && /^[1-9]\d{0,9}$/.test(v) ? Number(v) : null;
}

/** True for the moved line: the named prospect's typed line that keeps a call. */
export const isMovedRow = (row, prospectId) => prospectId != null && row.prospect_id === prospectId && !!row.call;

/**
 * RAC22C's notice: what the call page recorded, read back from the commitments
 * read (never from the address): the named prospect's typed line that keeps a
 * call. Null when the read holds no such line.
 */
export function recordedNotice(read, prospectId) {
  if (prospectId == null) return null;
  const inv = (read?.investors || []).find((i) => i.prospect_id === prospectId);
  const l = (inv?.lines || []).find((x) => x.source === 'typed' && x.call?.uid);
  if (!l) return null;
  const words = read?.words?.status || {};
  return {
    text: `Recorded as ${l.status_label || words[l.status] || NO_STATUS} · ${l.cents == null ? 'Not recorded' : centsText(l.cents, l.currency)} · ${inv.name}`,
    call: { uid: String(l.call.uid), name: String(l.call.name || '') },
  };
}

/** A source of the read that did not answer, with why, so a gap is never read as none. */
export const sourceGaps = (read) => Object.entries(read?.sources || {})
  .filter(([, s]) => s && s.state && s.state !== 'ok')
  .map(([key, s]) => ({ key, state: s.state, reason: s.reason || 'Not recorded.' }));

/** The round settings body (CRL10): only what the founder typed, the target in dollars as the writer takes it. */
export function roundBody(projectId, f) {
  const target = String(f.target ?? '').replace(/[$,\s]/g, '');
  if (target !== '' && !(Number.isFinite(Number(target)) && Number(target) >= 0)) return { error: 'Type the target as an amount, such as 1500000.' };
  if (f.currency && !/^[A-Z]{3}$/.test(f.currency)) return { error: 'The currency is three capital letters, such as USD.' };
  if (f.exemption && !ROUND_EXEMPTIONS.some((e) => e.value === f.exemption)) return { error: 'Choose the exemption from the list, or Not recorded.' };
  return {
    body: {
      project_id: projectId, name: String(f.name ?? '').trim() || null,
      target_amount: target === '' ? null : Number(target), currency: f.currency || 'USD',
      close_date: f.close_date || null, notes: String(f.notes ?? '').trim() || null,
      // D4086: sent only when the form holds it; an empty choice is "Not recorded" (null), never a default.
      ...(f.exemption !== undefined ? { exemption: f.exemption || null } : {}),
    },
  };
}

/*
 * D4086 (#4086, #4087): the securities exemption the round is offered under,
 * the founder's own statement. The list is migration 202611022116's CHECK, a
 * proposal for counsel. Only a 506(c) round's deck can be published as a page.
 */
export const ROUND_EXEMPTIONS = Object.freeze([
  { value: '506b', label: 'Rule 506(b)' },
  { value: '506c', label: 'Rule 506(c)' },
  { value: 'reg_cf', label: 'Regulation Crowdfunding' },
  { value: 'reg_s', label: 'Regulation S' },
  { value: 'other', label: 'Another exemption' },
]);
export const EXEMPTION_NOT_RECORDED = 'Not recorded';
/** The exemption's words, or "Not recorded"; never a guess. */
export const exemptionLabel = (v) => ROUND_EXEMPTIONS.find((e) => e.value === v)?.label ?? EXEMPTION_NOT_RECORDED;
export const EXEMPTION_HELP = 'Your own statement of the exemption this round is offered under. Only a Rule 506(c) round\'s deck can be published as a web page.';
export const EXEMPTION_TAKES_DOWN = 'Saving takes down every deck link published as a page for this round. The links still open privately for the people who have them.';
/** What saving the exemption does to published links: the warning, or null when it changes nothing. */
export function exemptionNote(prev, next) {
  const p = prev || null;
  const n = next || null;
  return n && n !== '506c' && n !== p ? EXEMPTION_TAKES_DOWN : null;
}

export const CLOSE_STATES = [{ value: 'planned', label: 'Planned' }, { value: 'open', label: 'Open' }, { value: 'closed', label: 'Closed' }];

/* Eadwyn's proposals (CRL11) ---------------------------------------------- */

/** The proposals grouped under the note they came from, newest note first. */
export function proposalGroups(proposals = []) {
  const groups = new Map();
  for (const p of Array.isArray(proposals) ? proposals : []) {
    const key = `${p.payload?.prospect_id}:${p.payload?.event_id}`;
    if (!groups.has(key)) {
      groups.set(key, { key, investor: p.investor || 'An investor', prospect_id: p.payload?.prospect_id, on: p.payload?.note_on || null, kind: p.payload?.note_kind || 'note', note: p.payload?.note || null, items: [] });
    }
    groups.get(key).items.push(p);
  }
  return [...groups.values()].sort((a, b) => String(b.on || '').localeCompare(String(a.on || '')));
}

/** What a proposal says it will do, in the person's words. */
export function proposalLine(p) {
  const x = p?.payload || {};
  if (x.type === 'next_step') return `Next step: ${x.text}${x.due ? ` by ${x.due}` : ''}`;
  if (x.type === 'stage_move') return `Move to ${STAGE_LABEL[x.to] || x.to}${x.why ? `: ${x.why}` : ''}`;
  return 'A proposal';
}

/** The moves Eadwyn may propose, and a person may edit one to: never Committed or Passed. */
export const PROPOSABLE = ['contacted', 'meeting', 'diligence'].map((s) => ({ value: s, label: STAGE_LABEL[s] }));

/** Accept all takes at most this many at a time (CRL11's foot). */
export const ACCEPT_ALL_MAX = 50;

/* Activity (CRL12) -------------------------------------------------------- */

export const ACTIVITY_PAGE = 25;

/** The activity read's query from the filters on screen. */
export function activityQuery(f = {}) {
  const q = {};
  if (String(f.q || '').trim()) q.q = String(f.q).trim();
  if (f.kind) q.kind = f.kind;
  if (f.investor) q.investor = f.investor;
  if (Number(f.page) > 1) q.page = Number(f.page);
  return q;
}

/** "21 Oct 2026 09:12", from the log's UTC time. */
export function whenText(iso) {
  if (!iso) return 'Not recorded';
  const d = new Date(String(iso).replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(iso) ? '' : 'Z'));
  if (Number.isNaN(d.getTime())) return String(iso);
  const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()];
  return `${d.getUTCDate()} ${month} ${d.getUTCFullYear()} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

/** The loaded rows as a CSV the person saves: when, who, what, investor, source. */
export function activityCsv(items = []) {
  const cell = (v) => {
    const s = String(v ?? '');
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const head = ['When (UTC)', 'Who', 'What', 'Investor', 'Source'];
  return [head, ...items.map((i) => [i.at, i.who, i.what, i.investor?.name ?? '', i.source_label])].map((r) => r.map(cell).join(',')).join('\n');
}

/**
 * CRL11 (#6080): the feedback-pattern run's answer, for the panel. `too_few` says how much is recorded; `ok` lists up
 * to three themes, each with its sources (the investor and the words) and the Investor narrative objection its words
 * already are, as a link (read only). A theme with fewer than two sources is not drawn: the Worker keeps none, and the
 * page never shows one as a pattern.
 */
export function patternView(answer, objectionHref) {
  if (!answer || typeof answer !== 'object') return { state: 'unreadable', themes: [] };
  if (answer.state === 'too_few') {
    return { state: 'too_few', themes: [], line: answer.detail || 'A pattern needs feedback from at least two investors. Nothing was run.' };
  }
  const themes = (Array.isArray(answer.themes) ? answer.themes : [])
    .filter((t) => t && typeof t.title === 'string' && Array.isArray(t.sources) && t.sources.length >= 2)
    .slice(0, 3)
    .map((t, i) => ({
      key: `${i}:${t.title}`,
      title: t.title,
      summary: typeof t.summary === 'string' ? t.summary : '',
      sources: t.sources.map((s) => ({ key: String(s.feedback_id), investor: s.investor || 'An investor', words: String(s.words || '') })),
      objection: Array.isArray(t.objection_keys) && t.objection_keys.length ? { href: objectionHref(t.objection_keys[0]), count: t.objection_keys.length } : null,
    }));
  return { state: themes.length ? 'ok' : 'none', themes,
    line: themes.length ? (answer.basis || 'Read from the feedback recorded on each investor. Nothing here is saved.')
      : 'Eadwyn found nothing several investors said in common. Each investor’s feedback is on their record.' };
}
