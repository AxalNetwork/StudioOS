/**
 * D1188 (#2457) — the Capital relationships tool's addresses and words, kept
 * pure so the tests read them without a browser.
 *
 * WHERE THE TOOL LIVES. `/raise/capital-relationships` is CycleRoute's module
 * page (Overview), and every `/raise/capital-relationships/<word>` is its
 * record route (`/raise/:slug/:id`). An investor record's id is its number, so
 * the tool's tabs are words CycleRoute reads as tabs, never records
 * (`isCapRelTab`), as D1101 did for the Data room. No route is added.
 *
 * WHAT IS READ TODAY. `GET /api/cycles/raise/modules/capital-relationships`
 * draws Overview as today, Pipeline's investors (as a list; the board is
 * part 4's) and Calls' history. Commitments draws today's closes and pro-rata
 * (`/api/contacts/raise-closes`, `/raise-pro-rata`), the panels the old
 * pipeline page draws. D1193 (#3127): Match, Outreach, Commitments and
 * Activity each draw their own read, whose rules are `capRelTabsModel.js`.
 */

import { currencyCode, formatMinorOrCount, majorToMinor, parseMinor, toMajorString } from '../../../lib/money.js';
import { ventureRef, ventureSearch } from '../../cycles/ventureQuery.js';

export const SLUG = 'capital-relationships';
export const HOME_PATH = `/raise/${SLUG}`;
export const TITLE = 'Capital relationships';
export const LINE = 'Every investor you are raising from: where each stands, what is next, and what they committed.';

/** The canvas's tab strip, in its order (CRL1). */
export const TABS = [
  { id: 'overview', label: 'Overview', path: '' },
  { id: 'pipeline', label: 'Pipeline', path: '/pipeline' },
  { id: 'match', label: 'Match', path: '/match' },
  { id: 'outreach', label: 'Outreach', path: '/outreach' },
  { id: 'commitments', label: 'Commitments', path: '/commitments' },
  { id: 'calls', label: 'Calls', path: '/calls' },
  { id: 'activity', label: 'Activity', path: '/activity' },
];
/**
 * D1213 (#2424): the round's closing room, the canvas's "Raise › Capital
 * relationships › Closing" (CP1). An address under the tool, opened from
 * Commitments; not one of the canvas's seven tabs.
 */
export const CLOSING = Object.freeze({ id: 'closing', label: 'Closing', path: '/closing' });

const TAB_WORDS = new Set([...TABS.filter((t) => t.path).map((t) => t.id), CLOSING.id]);

/** True when CycleRoute's record id under this module is a tab, not an investor. */
export const isCapRelTab = (slug, id) => slug === SLUG && TAB_WORDS.has(String(id ?? ''));

/** The query a tab keeps: the venture only, in the one form (D5074, `ventureQuery.js`). */
export function tabSearch(search = '') {
  return ventureSearch(ventureRef(search)?.id);
}

/**
 * D5074 slice 4 (#5074): who the viewer is on Capital relationships, from the module read's `capabilities` alone
 * (`cloudflare-worker/src/services/capRelCapabilities.ts`, the map the Worker refuses from). `true` allows; no map,
 * an unknown key or any other value allows nothing. `support` is staff's reasoned, read-only view; `works` is every
 * tab's read and write; `supportReads` is the founder's list of who read with a reason.
 */
export function capRelStanding(capabilities) {
  const caps = capabilities && typeof capabilities === 'object' ? capabilities : null;
  const can = (key) => caps?.[key] === true;
  return { known: !!caps, can, support: can('support_read') && can('admin_reason_required'), works: can('work'), supportReads: can('support_reads') };
}

export const tabHref = (tab, search = '') => `${HOME_PATH}${tab.path}${tabSearch(search)}`;


/* ------------------------------------------------------------------ *
 * D1192 (#3126) — Overview, the Pipeline board and list, the dialogs.
 * Pure, so `frontend/test/caprel_pipeline_d1192.test.mjs` holds each rule.
 * The prospects are `GET /api/contacts/raise-prospects`' rows; every write
 * goes through `services/raiseWriters.ts` (`cyclesWrite.raise.*`).
 * ------------------------------------------------------------------ */

/** The board's five columns (CRL2), and Passed, collapsed at the right. */
export const STAGES = ['to_contact', 'contacted', 'meeting', 'diligence', 'committed'];
export const PASSED = 'passed';
export const STAGE_LABEL = {
  to_contact: 'Identified', contacted: 'Contacted', meeting: 'Meeting', diligence: 'Diligence', committed: 'Committed', passed: 'Passed',
};
export const stageLabel = (s) => STAGE_LABEL[s] || 'Stage not recorded';

/** A committed investor's status (CRL6). No status is "Status not recorded", and it never counts. */
export const STATUS_OPTIONS = [
  { value: 'soft', label: 'Soft', counts: false },
  { value: 'signed', label: 'Signed', counts: true },
  { value: 'wired', label: 'Wired', counts: true },
];
export const NO_STATUS = 'Status not recorded';
export const statusLabel = (s) => STATUS_OPTIONS.find((o) => o.value === s)?.label || NO_STATUS;
export const statusCounts = (s) => STATUS_OPTIONS.find((o) => o.value === s)?.counts === true;

const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

/** The board's columns: each stage's investors, the most recently changed first; Passed apart. */
export function boardColumns(prospects = []) {
  const list = Array.isArray(prospects) ? prospects : [];
  const byStage = (s) => list.filter((p) => p.stage === s)
    .sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')));
  return {
    columns: STAGES.map((s) => ({ stage: s, label: STAGE_LABEL[s], items: byStage(s) })),
    passed: byStage(PASSED),
    unknown: list.filter((p) => !STAGES.includes(p.stage) && p.stage !== PASSED),
  };
}

/** Where a card can move: every other stage, Passed last. */
export const moveTargets = (from) => [...STAGES, PASSED].filter((s) => s !== from);

/** Moving onto Committed asks for the status (CRL6); nothing else does. */
export const asksStatus = (from, to) => to === 'committed' && from !== 'committed';

/**
 * The body the one writer takes for a move (`PATCH /cycles/raise/prospects/:id`).
 * Onto Committed with nothing said of the commitment, it is "Status not
 * recorded", which is stored as such and never counted.
 */
export const moveBody = (to) => (to === 'committed' ? { stage: 'committed', commit_status: null } : { stage: to });

/** What a move dialog says it changes. */
export function moveSentence(names, from, to) {
  const who = names.length === 1 ? (names[0] || 'This investor') : `${names.length} investors`;
  const was = from ? ` from ${stageLabel(from)}` : '';
  return `${who} will move${was} to ${stageLabel(to)}.${to === PASSED ? ' Their history stays on the record.' : ''}`;
}

// D5373: at the currency's own decimals (a whole amount drops them); an unlisted code names the stored count.
const MONEY = (cents, currency = 'USD') => formatMinorOrCount(cents, currency, { locale: 'en-US', trimWhole: true });
/** An amount in dollars (the prospect row's `amount`), or null: "Amount not recorded", never $0 for a missing one. */
export const amountText = (amount, currency = 'USD') => (num(amount) == null ? null : MONEY(majorToMinor(num(amount), currency) ?? Number.NaN, currency));
export const centsText = (cents, currency = 'USD') => (num(cents) == null ? null : MONEY(num(cents), currency));

const day = (v) => (v ? String(v).slice(0, 10) : null);

/**
 * D6076 (#6076): what a committed investor committed, by the Worker's rule (`services/prospectCommitment.ts`). Once a
 * commitment is saved it is the figure, and null when it was saved blank. Until then the figure is the indicative
 * check, and `basis` says so.
 */
export function commitmentOf(p) {
  if (Number(p?.commitment_revision) > 0) {
    return { basis: 'commitment', text: centsText(p.commitment_minor, p.commitment_currency || 'USD') };
  }
  return { basis: 'check', text: amountText(p?.amount, p?.currency || 'USD') };
}

/** The same in the card's words. A check is never shown as a commitment. */
export function commitmentText(p) {
  const c = commitmentOf(p);
  if (!c.text) return 'Amount not recorded';
  return c.basis === 'commitment' ? c.text : `${c.text} check · commitment not recorded`;
}

/** CRL6's choices. "Received outside Axal" is stored and shown as Wired: Received is a bank credit Mercury matched. */
export const COMMITMENT_CHOICES = [
  { value: 'soft', label: 'Soft', hint: 'An amount you typed. It is not counted as committed.' },
  { value: 'signed', label: 'Signed outside Axal', hint: 'Attach the signed document. It counts as Signed.' },
  { value: 'wired', label: 'Received outside Axal', hint: 'Give the date the money arrived. It counts as Wired.' },
  { value: '', label: NO_STATUS, hint: 'Not counted until you set how sure it is.' },
];

/** The form for one card. An empty currency follows the round's. */
export const commitmentForm = (p) => ({
  amount: Number(p?.commitment_revision) > 0 && p.commitment_minor != null ? toMajorString(p.commitment_minor, p.commitment_currency) ?? '' : '',
  currency: Number(p?.commitment_revision) > 0 && p.commitment_minor != null ? p.commitment_currency : '',
  status: STATUS_OPTIONS.some((o) => o.value === p?.commit_status) ? p.commit_status : '',
  file: p?.commitment_file_id == null ? '' : String(p.commitment_file_id),
  received_on: day(p?.commitment_received_on) || '',
});

const AMOUNT_WHY = {
  negative: 'An amount cannot be negative.', range: 'That amount is too large to record.', format: 'Type the amount as a number, such as 250000.',
};

/** The body a commitment save sends, or the one thing left to fix. A blank amount is null, never 0. */
export function commitmentBody(f, token) {
  const text = String(f.amount ?? '').trim();
  const read = text === '' ? null : parseMinor(text, f.currency);
  if (read && !read.ok) return { error: read.reason === 'decimals' ? `${f.currency} does not have that many decimals.` : AMOUNT_WHY[read.reason] || AMOUNT_WHY.format };
  if (read && read.minor === 0) return { error: 'Type an amount above zero, or leave it blank.' };
  const backed = f.status === 'signed' || f.status === 'wired';
  if (f.status === 'signed' && !f.file) return { error: 'Attach the signed document from your data room.' };
  if (f.status === 'wired' && !f.received_on) return { error: 'Give the date the money arrived.' };
  return {
    error: '',
    body: {
      commit_status: f.status || null, commitment_minor: read ? read.minor : null, commitment_currency: read ? f.currency : null,
      signed_file_id: backed && f.file ? Number(f.file) : null, received_on: f.status === 'wired' ? f.received_on : null, expected_commitment: token,
    },
  };
}

/**
 * Overview (CRL1) from the prospects: the pipeline by stage, who is in
 * conversation, and the follow-ups (due, overdue, none set) in due order.
 */
export function overviewFigures(prospects = [], today = new Date().toISOString().slice(0, 10)) {
  const list = Array.isArray(prospects) ? prospects : [];
  const byStage = [...STAGES, PASSED].map((s) => ({ stage: s, label: STAGE_LABEL[s], n: list.filter((p) => p.stage === s).length }));
  const open = list.filter((p) => ['contacted', 'meeting', 'diligence'].includes(p.stage));
  const live = list.filter((p) => p.stage !== PASSED);
  const withDue = live.filter((p) => p.next_step && day(p.next_step_due));
  const overdue = withDue.filter((p) => day(p.next_step_due) < today);
  const dueToday = withDue.filter((p) => day(p.next_step_due) === today);
  const followUps = withDue.slice().sort((a, b) => day(a.next_step_due).localeCompare(day(b.next_step_due)))
    .map((p) => ({ id: p.id, name: [p.name, p.firm].filter(Boolean).join(' · ') || 'Investor', step: p.next_step, due: day(p.next_step_due), overdue: day(p.next_step_due) < today }));
  const committed = list.filter((p) => p.stage === 'committed');
  return {
    total: list.length,
    byStage,
    inConversation: open.length,
    overdue: overdue.length,
    dueToday: dueToday.length,
    noNextStep: open.filter((p) => !p.next_step).length,
    followUps,
    committedNoStatus: committed.filter((p) => !STATUS_OPTIONS.some((o) => o.value === p.commit_status)).length,
  };
}

/** Needs you (CRL1): overdue follow-ups, a conversation with no next step, a committed card with no status. */
export function needsYou(f) {
  const out = [];
  if (f.overdue) out.push({ key: 'overdue', text: `${f.overdue} ${f.overdue === 1 ? 'follow-up is' : 'follow-ups are'} overdue`, action: 'Open Pipeline', tab: 'pipeline' });
  if (f.dueToday) out.push({ key: 'today', text: `${f.dueToday} ${f.dueToday === 1 ? 'follow-up is' : 'follow-ups are'} due today`, action: 'Open Pipeline', tab: 'pipeline' });
  if (f.noNextStep) out.push({ key: 'no-step', text: `${f.noNextStep} ${f.noNextStep === 1 ? 'investor in conversation has' : 'investors in conversation have'} no next step`, action: 'Open Pipeline', tab: 'pipeline' });
  if (f.committedNoStatus) out.push({ key: 'no-status', text: `${f.committedNoStatus} committed ${f.committedNoStatus === 1 ? 'investor has' : 'investors have'} no status, so ${f.committedNoStatus === 1 ? 'it is' : 'they are'} not counted`, action: 'Open Commitments', tab: 'commitments' });
  return out;
}

/* Import (CRL5) */

/** At most this many rows a request; a bigger file is sent in chunks. */
export const IMPORT_CHUNK = 50;

const COLUMNS = {
  name: ['name', 'investor', 'investor name', 'full name'],
  email: ['email', 'e-mail', 'email address'],
  firm: ['firm', 'fund', 'company', 'organization'],
  stage: ['stage', 'status in pipeline'],
  notes: ['notes', 'note', 'context'],
};

/**
 * D10474 (#10474): the money columns. An indicative check and a commitment are
 * different figures, so each header names one destination and none is taken
 * because it comes first. A bare 'Amount' names neither: the member chooses.
 */
export const MONEY_COLUMNS = {
  check: ['check size', 'check'],
  commitment: ['commitment', 'committed'],
  currency: ['currency', 'ccy'],
};
export const AMBIGUOUS_HEADERS = ['amount'];
/** What the preview calls each destination. */
export const DESTINATION_LABEL = {
  name: 'name', email: 'email', firm: 'firm', stage: 'stage', notes: 'notes',
  check: 'indicative check', commitment: 'commitment', currency: 'currency', ignore: 'not imported',
};
const AMOUNT_CHOICES = ['check', 'commitment', 'ignore'];

/**
 * A leading symbol the import reads as a currency. `$` stays US dollars, as the
 * import has always read it; `¥` names two currencies and is never guessed.
 */
const SYMBOLS = [['US$', 'USD'], ['CA$', 'CAD'], ['C$', 'CAD'], ['AU$', 'AUD'], ['A$', 'AUD'], ['NZ$', 'NZD'],
  ['$', 'USD'], ['€', 'EUR'], ['£', 'GBP'], ['₹', 'INR'], ['¥', null]];
const SHAPE = /^(?:\d{1,3}(?:,\d{3})+|\d{1,3}(?: \d{3})+|\d+)(?:\.\d+)?$/;

/**
 * One money cell: its digits as plain major-unit text ("25000.50") and the
 * currency its symbol or code names, or why it cannot be read. Never a number
 * coerced from text that is not one.
 */
export function readMoneyCell(text) {
  let t = String(text ?? '').trim();
  if (t === '') return { empty: true };
  let currency = null;
  const sym = SYMBOLS.find(([s]) => t.startsWith(s));
  if (sym) {
    if (!sym[1]) return { error: `${sym[0]} names more than one currency; add a Currency column` };
    currency = sym[1];
    t = t.slice(sym[0].length).trim();
  } else {
    // No lookbehind: Safari before 16.4 cannot parse one (#3592).
    const lead = /^([A-Za-z]{3})\s*(?=[\d.])/.exec(t);
    const trail = lead ? null : /[\d.](\s*([A-Za-z]{3}))$/.exec(t);
    const code = lead ? lead[1] : trail ? trail[2] : null;
    if (code) {
      currency = currencyCode(code.toUpperCase());
      if (!currency) return { error: `${code} is not a currency code` };
      t = (lead ? t.slice(lead[0].length) : t.slice(0, t.length - trail[1].length)).trim();
    }
  }
  if (t.startsWith('-')) return { error: 'An amount cannot be negative' };
  if (!SHAPE.test(t)) return { error: 'Not an amount the import can read' };
  return { value: t.replace(/[, ]/g, ''), currency };
}

/**
 * D10474: the money columns of a header, each resolved to a destination, with
 * the member's `choices` ({ [column index]: 'check' | 'commitment' | 'currency' | 'ignore' })
 * applied. A bare Amount with no choice, or two columns for one destination,
 * is a question, and no row is read until every question has an answer.
 */
export function moneyColumns(header, raw, choices = {}) {
  const dest = new Map();
  const questions = [];
  header.forEach((h, i) => {
    const fixed = Object.keys(MONEY_COLUMNS).find((k) => MONEY_COLUMNS[k].includes(h));
    const ambiguous = AMBIGUOUS_HEADERS.includes(h);
    if (!fixed && !ambiguous) return;
    const options = fixed === 'currency' ? ['currency', 'ignore'] : AMOUNT_CHOICES;
    const chosen = choices[i] != null && options.includes(choices[i]) ? choices[i] : null;
    const d = chosen ?? fixed ?? null;
    if (!d) { questions.push({ column: i, heading: raw[i], reason: 'ambiguous', options }); return; }
    dest.set(i, { d, options });
  });
  for (const k of Object.keys(MONEY_COLUMNS)) {
    const cols = [...dest].filter(([, v]) => v.d === k);
    if (cols.length > 1) for (const [i, v] of cols) questions.push({ column: i, heading: raw[i], reason: 'duplicate', destination: k, options: v.options });
  }
  questions.sort((a, b) => a.column - b.column);
  const at = (k) => [...dest].find(([, v]) => v.d === k)?.[0] ?? -1;
  return { questions, check: at('check'), commitment: at('commitment'), currency: at('currency'), ignored: [...dest].filter(([, v]) => v.d === 'ignore').map(([i]) => i) };
}

/**
 * A parsed CSV (`parseCsv`'s rows) as the writer's rows, with the column map
 * it found. Every data row is kept, even an empty-looking one, so the writer
 * reports it as skipped with its own row number rather than it vanishing.
 *
 * D10474 (#10474): the indicative check, the commitment and the currency are
 * three fields. A row carries `check` and `commitment` as plain major-unit
 * text and `currency` as a code: from the Currency column, else from the
 * cell's own symbol or code. A cell that cannot be read, or whose symbol
 * disagrees with the row's currency, is left blank and listed in `problems`.
 * While a column's destination is a question, `needsMapping` lists it and
 * `rows` is empty.
 */
export function importRows(parsed, choices = {}) {
  if (!Array.isArray(parsed) || parsed.length === 0) return { error: 'The file is empty' };
  const raw = parsed[0].map((h) => String(h || '').trim());
  const header = raw.map((h) => h.toLowerCase());
  const map = Object.fromEntries(Object.entries(COLUMNS).map(([k, names]) => [k, header.findIndex((h) => names.includes(h))]));
  if (map.name === -1 && map.email === -1) return { error: 'The header row needs a name or an email column' };
  const money = moneyColumns(header, raw, choices);
  const used = { ...map, check: money.check, commitment: money.commitment, currency: money.currency };
  const mapped = Object.entries(used).filter(([, i]) => i >= 0).sort((a, b) => a[1] - b[1])
    .map(([k, i]) => ({ field: k, column: parsed[0][i], label: DESTINATION_LABEL[k] }));
  const ignored = parsed[0].filter((_, i) => !Object.values(used).includes(i) && !money.questions.some((q) => q.column === i));
  if (money.questions.length) return { rows: [], mapped, ignored, problems: [], needsMapping: money.questions };
  const cell = (r, i) => (i >= 0 ? String(r[i] ?? '').trim() : '');
  const problems = [];
  const rows = parsed.slice(1).map((r, n) => {
    const row = { name: cell(r, map.name), email: cell(r, map.email), firm: cell(r, map.firm), notes: cell(r, map.notes) };
    if (cell(r, map.stage)) row.stage = cell(r, map.stage);
    const listed = cell(r, money.currency).toUpperCase();
    if (listed) {
      row.currency = listed;
      if (!currencyCode(listed)) problems.push({ row: n + 1, column: parsed[0][money.currency], value: listed, reason: `${listed} is not a currency code, so this row will be skipped` });
    }
    const cells = ['check', 'commitment'].filter((k) => money[k] >= 0).map((k) => ({ k, text: cell(r, money[k]), read: readMoneyCell(cell(r, money[k])) }));
    for (const c of cells) {
      if (c.read.error) problems.push({ row: n + 1, column: parsed[0][money[c.k]], value: c.text, reason: `${c.read.error}; left blank` });
    }
    const readable = cells.filter((c) => c.read.value != null);
    if (!row.currency) row.currency = readable.find((c) => c.read.currency)?.read.currency;
    if (!row.currency) delete row.currency;
    for (const c of readable) {
      const column = parsed[0][money[c.k]];
      if (c.read.currency && row.currency && c.read.currency !== row.currency) {
        problems.push({ row: n + 1, column, value: c.text, reason: `${c.read.currency} disagrees with the row's currency ${row.currency}; left blank` });
        continue;
      }
      const cur = currencyCode(row.currency);
      const exact = cur ? parseMinor(c.read.value, cur) : { ok: true };
      if (!exact.ok) { problems.push({ row: n + 1, column, value: c.text, reason: `${exact.message} Left blank` }); continue; }
      // D10474 part 2: a commitment is an amount above zero (#6076), so 0 is "none", not a figure.
      if (c.k === 'commitment' && /^[0.]+$/.test(c.read.value)) { problems.push({ row: n + 1, column, value: c.text, reason: 'A commitment is an amount above zero; left blank' }); continue; }
      row[c.k] = c.read.value;
    }
    if (row.commitment && String(row.stage || '').toLowerCase() !== 'committed') {
      problems.push({ row: n + 1, column: parsed[0][money.commitment], value: row.commitment, reason: 'Only a committed investor has a commitment, so this row will be skipped. Set its Stage to Committed' });
    }
    return row;
  });
  return { rows, mapped, ignored, problems, needsMapping: [] };
}

export const chunks = (rows, size = IMPORT_CHUNK) => Array.from({ length: Math.ceil(rows.length / size) }, (_, i) => rows.slice(i * size, (i + 1) * size));

/** The writer's answers for each chunk, as one: the skipped rows renumbered to the file's own rows. */
export function mergeImport(answers, size = IMPORT_CHUNK) {
  let created = 0; let total = 0; let commitments = 0; const skipped = [];
  answers.forEach((a, i) => {
    if (a?.failed) { skipped.push(...Array.from({ length: a.count }, (_, j) => ({ row: i * size + j + 1, reason: a.reason || 'This part of the file could not be sent' }))); total += a.count; return; }
    created += Number(a?.created) || 0; commitments += Number(a?.commitments) || 0; total += Number(a?.total) || 0;
    for (const s of a?.skipped || []) skipped.push({ row: i * size + Number(s.row), reason: s.reason });
  });
  return { created, commitments, total, skipped };
}

/**
 * D1194 (#3128): where an old address lands. The query and the hash are kept;
 * `?project=` becomes `?project_id=`, the tool's word, and `moved` names the
 * notice the tool shows (`MOVED`).
 */
export function capRelMovedTo(tab, search = '', moved = null) {
  const q = new URLSearchParams(String(search || '').replace(/^\?/, ''));
  if (q.has('project')) {
    if (!q.has('project_id')) q.set('project_id', q.get('project'));
    q.delete('project');
  }
  if (moved) q.set('moved', moved);
  const out = q.toString();
  const path = TABS.find((t) => t.id === tab)?.path ?? '';
  return { pathname: `${HOME_PATH}${path}`, search: out ? `?${out}` : '' };
}

/**
 * D1194: the quote-aware CSV parser the Pipeline's Import reads with (quoted
 * fields, `""` escapes, CRLF). It lived in the retired RaisePipelinePage.
 */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQ = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQ) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else inQ = false;
      } else field += ch;
    } else if (ch === '"') {
      inQ = true;
    } else if (ch === ',') {
      row.push(field); field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((f) => f.trim() !== '')) rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.some((f) => f.trim() !== '')) rows.push(row);
  return rows;
}

/** The moved notices (CRL13), in the canvas's words, by `?moved=`. */
export const MOVED = {
  pipeline: 'The investor pipeline is now Capital relationships › Pipeline.',
  match: 'Investor match is now Capital relationships › Match.',
};

/**
 * D5079 (#5079) — what Capital relationships says when the pipeline is not
 * this viewer's to read. It is not an unreadable store and not an empty one:
 * the platform decided, and says nothing about what is recorded.
 */
export const REFUSED_LINE = 'This venture’s capital relationships are not yours to read. Switch company, or ask its founder for access.';
/** The same distinction for one block, when only that block's read is refused. */
export const ROUND_REFUSED_LINE = 'This venture’s round is not yours to read. That is not a claim that nobody has committed.';

/* ------------------------------------------------------------------ *
 * D5081 part 2 (#5081, RA-22) — Overview owns its page. Pure, so
 * `frontend/test/caprel_owns_home_d5081.test.mjs` holds each rule.
 * ------------------------------------------------------------------ */

export const FIND_ACTION = 'Find investors';
export const ADD_ACTION = 'Add investor';
export const IMPORT_ACTION = 'Import pipeline';
/** RA-22 B: first use, in the board's words. */
export const START_TITLE = 'Start your investor pipeline';
export const START_LINE = 'The round, Needs you and the pipeline by stage appear once your first investor is added.';
export const START_READER = 'No investor is recorded for this venture yet.';

/** A tab's address with the venture and, for Pipeline, the dialog it opens on arrival (`?open=add|import`). */
const tabWith = (path, search, open = null) => {
  const base = `${HOME_PATH}${path}${tabSearch(search)}`;
  return open ? `${base}${base.includes('?') ? '&' : '?'}open=${open}` : base;
};
export const findHref = (search = '') => tabWith('/match', search);
export const followUpHref = (search = '') => tabWith('/pipeline', search);
export const addHref = (search = '') => tabWith('/pipeline', search, 'add');
export const importHref = (search = '') => tabWith('/pipeline', search, 'import');

/** The commitments read answered, and with no amount at all: nothing counted, nothing listed, no source missing. */
function noAmounts(commitments) {
  if (commitments?.status !== 'ready') return false;
  const t = commitments.data?.totals || {};
  return !(Number(t.counted_cents) > 0) && !(Number(t.not_counted_cents) > 0) && !t.partial;
}

/**
 * First use (RA-22 B): the prospects read answered with no investor, and the commitments read with no amount.
 * A read still loading, failed or refused is never first use: that would claim an empty pipeline nobody read.
 */
export function isFirstUse(home) {
  const p = home?.prospects;
  return p?.status === 'ready' && Array.isArray(p.items) && p.items.length === 0 && noAmounts(home?.commitments);
}

/**
 * The module header's one primary on Overview (RA-14's table: Add investor · Find investors · Follow up).
 * None while the prospects are unread, failed or refused, for a viewer who cannot work the tool, and on
 * first use, where the start card's first action is the page's one primary (D5076). Otherwise: follow-ups
 * overdue or due today → Follow up (n); no investor yet → Find investors; else Add investor.
 */
export function homeAction(home, { works = false, search = '', today } = {}) {
  const p = home?.prospects;
  if (!works || p?.status !== 'ready' || !Array.isArray(p.items)) return null;
  if (isFirstUse(home)) return null;
  const f = overviewFigures(p.items, today);
  const due = f.overdue + f.dueToday;
  if (due > 0) return { label: `Follow up (${due})`, href: followUpHref(search) };
  if (f.total === 0) return { label: FIND_ACTION, href: findHref(search) };
  return { label: ADD_ACTION, href: addHref(search) };
}

/** First use's set-up actions (RA-22 B), at most three, the first the page's primary; none for a viewer who cannot work the tool. */
export function setupActions({ works = false, search = '' } = {}) {
  if (!works) return [];
  return [
    { key: 'find', label: FIND_ACTION, href: findHref(search) },
    { key: 'add', label: ADD_ACTION, href: addHref(search) },
    { key: 'import', label: IMPORT_ACTION, href: importHref(search) },
  ];
}


/** D6079: each Overview block must carry its own source result, never an invented zero. */
export function overviewPart(key, value) {
  if (!value || typeof value !== 'object') return { state: 'unreadable', reason: 'This Overview source could not be read.' };
  if (['unreadable', 'not_recorded', 'refused'].includes(value.state) && typeof value.reason === 'string') return value;
  if (value.state === 'ok' && (key === 'fit'
    ? value.counts && ['fits', 'outside', 'unclear', 'not_recorded'].every((k) => Number.isInteger(value.counts[k]) && value.counts[k] >= 0)
    : Array.isArray(value.items))) return value;
  return { state: 'unreadable', reason: 'This Overview source could not be read.' };
}
