/**
 * D1072 (#2425) — the public trust center's pure rules: its tabs and
 * addresses, the facts each tab may state, and what is not recorded yet. No
 * React here, so `node --test` loads it alone.
 *
 * Every fact below is one the code on `main` shows (D1072 §2 names the file
 * for each). None carries a "Checked" date: these are the page's own lines,
 * so each says "Checked: Not recorded". Nothing here is a certification, an
 * audit or a figure the platform does not hold.
 *
 * D1077 (#2969, part 5): the page reads the published store
 * (`GET /api/public/trust`, D1075) and draws each block from it, with each
 * line's Checked date. A block HQ has never published keeps these lines
 * (`blockOf` answers `fallback`); a part of the read that failed is
 * Unreadable with Try again, never these lines passed off as current.
 */

import { NOT_RECORDED } from '../../lib/absence.js';

export const TITLE = 'How we protect your data and your money';
export const LINE = 'Facts we can show, with the date we last checked them. Anything we cannot show yet says Not recorded.';
export { NOT_RECORDED };
export const CHECKED_WAIT = 'Checked: Not recorded';

export const TABS = [
  { id: 'overview', label: 'Overview', path: '/trust' },
  { id: 'security', label: 'Security', path: '/trust/security' },
  { id: 'data', label: 'Data and privacy', path: '/trust/data' },
  { id: 'subprocessors', label: 'Subprocessors', path: '/trust/subprocessors' },
  { id: 'documents', label: 'Documents', path: '/trust/documents' },
  { id: 'disclosure', label: 'Disclosure', path: '/trust/disclosure' },
];

/** The signed-in member's own part, kept at its own address (owner question 1, read from the canvas). */
export const YOUR_TRUST = { id: 'me', label: 'Your trust', path: '/trust/me' };

export const PUBLIC_PATHS = TABS.map((t) => t.path);

/** The tab an address names; any other address under /trust is the overview. */
export const tabOf = (pathname = '') => (TABS.find((t) => t.path === String(pathname).replace(/\/+$/, '')) || TABS[0]).id;

// #7002: the Status tile no longer has its own wording. It draws `lib/statusSummary.js`, the summary `/status` draws.

/** A fact the code shows, or one it does not (`missing`), with the line that says what is missing. */
const fact = (text) => ({ text, recorded: true });
const missing = (text, why) => ({ text, recorded: false, why });

export const SECURITY = [
  { title: 'Hosting and network', facts: [
    fact('One production deployment, on a global edge network.'),
    fact('HTTPS only, with HSTS for two years and preload.'),
    fact('Pages cannot be framed by other sites.'),
    fact('A content security policy limits what scripts can run.'),
  ] },
  { title: 'Signing in', facts: [
    fact('Password plus an authenticator app.'), fact('Passkeys.'), fact('Sign in with Google.'), fact('SMS codes.'), fact('Account recovery.'),
  ] },
  { title: 'Inside the team', facts: [
    fact('Sensitive admin actions ask for a fresh code.'),
    fact('Admin actions are written to an audit log.'),
  ] },
  { title: 'Encryption', facts: [
    fact('Phone numbers, connector credentials, due-diligence files and signed documents are encrypted with AES-GCM before storage.'),
    missing('Storage-level encryption by our host', 'Not stated by us yet.'),
  ] },
  { title: 'Backups and recovery', facts: [
    fact('Backups: a backups bucket is bound to the platform.'),
    missing('Last recovery drill', 'No drill date is published yet.'),
  ] },
  { title: 'Testing', facts: [
    missing('Independent penetration test', 'None is on record.'),
    fact('Certifications: none held.'),
  ] },
];

export const DATA = [
  fact('Axal VC Management LLC is the data controller.'),
  fact('No third-party analytics run on the platform.'),
  fact('You are told of a significant breach within 30 days of it being found.'),
  fact('You can download your data or ask to delete your account from your account settings.'),
];

export const SUBPROCESSORS_WAIT = 'Our subprocessor list is being reviewed by counsel.';
/** #7002: the labelled action that asks for the list while counsel reviews it. */
export const SUBPROCESSORS_REQUEST = { label: 'Request the subprocessor list', href: 'mailto:privacy@axal.vc?subject=Subprocessor%20list' };

/**
 * #7002: the two data requests, each with its own label and its own account section (SettingsPage's
 * Account & data card anchors). Signed out, each signs in first and returns to that section.
 */
export const DATA_REQUESTS = [
  { key: 'copy', title: 'Request a copy of your data', sub: 'Your profile, companies, agreements and activity.', path: '/account#account-data-export' },
  { key: 'delete', title: 'Request deletion', sub: 'We keep only what the law makes us keep.', path: '/account#account-deletion' },
];
export const dataRequestHref = (req, signedIn) => (signedIn ? req.path : `/login?next=${encodeURIComponent(req.path)}`);

/**
 * #7002 (D1072): how a line is marked. A tick only for a recorded line with a recorded check date; a recorded
 * line with no check date reads Not recorded with UNCHECKED_WHY; a gap is a gap.
 */
export const UNCHECKED_WHY = 'No check date is recorded for this yet.';
export function lineMark(f) {
  if (!f || f.recorded === false) return 'gap';
  return dayWord(f.checked_at) ? 'checked' : 'unchecked';
}

/** Severity, acknowledgement, updates, fix target: SECURITY.md's Response SLAs. */
export const RESPONSE_TIMES = [
  ['Critical', '4 business hours', 'every 24 hours', '7 days'],
  ['High', '1 business day', 'every 3 business days', '30 days'],
  ['Medium', '3 business days', 'weekly', '90 days'],
  ['Low', '5 business days', 'at milestones', 'best effort'],
];

export const DISCLOSURE_GAPS = [
  missing('PGP key', 'None is published. Send sensitive detail through the private advisory.'),
  missing('Researchers we thank', 'No report has been credited yet.'),
];

/**
 * The documents and their last update, from the legal pages' own dates, each read as a day word
 * ("8 Jul 2026"); a version is not recorded yet.
 * #7002: the interview notice's version and date come from the notice page's own source
 * (`currentInterviewNotice()` in InterviewNoticePage.jsx), so the two cannot differ. Its date reads as a
 * day word ("22 Oct 2026", owner's choice); a date that is not YYYY-MM-DD reads Not recorded.
 */
export function documentRows({ terms, privacy, risk, interview = null }) {
  const notice = interview && Number.isInteger(interview.version) ? interview : null;
  return [
    { name: 'Terms of Service', to: '/terms', updated: legalDay(terms), appliesTo: 'Everyone' },
    { name: 'Privacy Policy', to: '/privacy', updated: legalDay(privacy), appliesTo: 'Everyone' },
    { name: 'Risk Disclosures', to: '/risk-disclosures', updated: legalDay(risk), appliesTo: 'Investors' },
    { name: 'Interview notice', to: '/privacy/interviews', updated: dayWord(notice?.updated), appliesTo: 'Recorded sessions', version: notice ? `Version ${notice.version}` : null },
    { name: 'Data Processing Addendum', to: null, updated: null, appliesTo: 'Being reviewed by counsel' },
  ];
}

const LONG_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/**
 * #7002: a legal page's own "July 8, 2026" → "8 Jul 2026", so every row of the Documents table reads the
 * same way (owner's choice). The legal pages keep their own wording. Text that is not a date stays as written.
 */
export function legalDay(v) {
  if (!v) return null;
  const iso = dayWord(v);
  if (iso) return iso;
  const m = /^([A-Z][a-z]+) (\d{1,2}), (\d{4})$/.exec(String(v).trim());
  const month = m ? LONG_MONTHS.indexOf(m[1]) : -1;
  if (month < 0 || Number(m[2]) < 1 || Number(m[2]) > 31) return String(v);
  return dayWord(`${m[3]}-${String(month + 1).padStart(2, '0')}-${m[2].padStart(2, '0')}`);
}

/* ------------------------------------------------------------------ *
 * D1077 (#2969): the page on the published store
 * ------------------------------------------------------------------ */

export const UNREADABLE = 'Unreadable';
export const TRY_AGAIN = 'Try again';
export const PART_UNREADABLE = 'This part could not be read just now. That is not the same as none.';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "2026-10-14" or an ISO stamp → "14 Oct 2026"; anything else → null (never a made-up day). */
export function dayWord(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v ?? ''));
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) return null;
  return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}`;
}
/** A line's check: its date, or "Checked: Not recorded". */
export const checkedLine = (checkedAt) => (dayWord(checkedAt) ? `Checked ${dayWord(checkedAt)}` : CHECKED_WAIT);

/** One read's state: `{ status: 'loading' | 'ready' | 'error', data }`. */
export const isLoading = (read) => !read || read.status === 'loading';
export const isFailed = (read) => read?.status === 'error';
/** A part of `GET /api/public/trust` the Worker could not read. */
const unreadablePart = (v) => Boolean(v && typeof v === 'object' && v.unreadable === true);

/** A static fact as a stored line: no Checked date. */
const asLine = (f) => ({ text: f.text, recorded: f.recorded, why: f.recorded ? null : (f.why || null), checked_at: null });

/** What the page shows for a block the store has never published (D1072's lines). */
export const FALLBACK = {
  glance: [
    { title: 'Security', lines: [SECURITY[0].facts[1], SECURITY[1].facts[0], SECURITY[2].facts[0]].map(asLine), to: '/trust/security' },
    { title: 'Data and privacy', lines: DATA.slice(0, 3).map(asLine), to: '/trust/data' },
    { title: 'Disclosure', lines: ['Report a vulnerability privately.', 'We answer by severity, within set times.', 'We will not take legal action against good-faith research.'].map((text) => asLine(fact(text))), to: '/trust/disclosure' },
  ],
  security: SECURITY.map((g) => ({ title: g.title, lines: g.facts.map(asLine) })),
  data: [{ title: 'Who holds your data, and what you can do', lines: DATA.map(asLine) }],
  disclosure: [{ title: null, lines: DISCLOSURE_GAPS.map(asLine) }],
  documents: [],
  subprocessors: [],
};

/** A stored line, checked: a recorded line needs its text; a gap needs its reason. Anything else is dropped, never shown half-read. */
const cleanLine = (l) => {
  if (!l || typeof l.text !== 'string' || !l.text.trim()) return null;
  const recorded = l.recorded !== false;
  return { text: l.text, recorded, why: recorded ? null : (typeof l.why === 'string' && l.why.trim() ? l.why : null), checked_at: typeof l.checked_at === 'string' ? l.checked_at : null };
};

/**
 * One block of the read, in one of four states:
 *   loading · unreadable (the read failed, or its blocks part did) ·
 *   fallback (never published: the page's own lines, `FALLBACK[key]`) ·
 *   ready (the published block's groups, each line with its Checked date).
 */
export function blockOf(read, key) {
  if (isLoading(read)) return { state: 'loading' };
  const blocks = read.data?.blocks;
  if (isFailed(read) || !blocks || unreadablePart(blocks)) return { state: 'unreadable' };
  const b = blocks[key];
  if (b === null || b === undefined) return { state: 'fallback', groups: FALLBACK[key] || [], intro: null, publishedAt: null };
  if (key === 'certifications') {
    const items = Array.isArray(b.body?.items) ? b.body.items.filter((c) => c && typeof c.name === 'string') : [];
    return { state: 'ready', items, publishedAt: b.published_at || null, checkedAt: b.checked_at || null };
  }
  const groups = (Array.isArray(b.body?.groups) ? b.body.groups : [])
    .map((g) => ({ title: typeof g?.title === 'string' && g.title.trim() ? g.title : null, lines: (Array.isArray(g?.lines) ? g.lines : []).map(cleanLine).filter(Boolean) }))
    .filter((g) => g.lines.length);
  return { state: 'ready', groups, intro: typeof b.body?.intro === 'string' && b.body.intro.trim() ? b.body.intro : null, publishedAt: b.published_at || null, checkedAt: b.checked_at || null };
}

/** The header's "Last reviewed": the newest publish of any block; none published is Not recorded; a read not in is nothing yet. */
export function lastReviewed(read) {
  if (isLoading(read) || isFailed(read) || unreadablePart(read.data?.blocks) || !read.data?.blocks) return null;
  const days = Object.values(read.data.blocks).map((b) => (b && typeof b.published_at === 'string' ? b.published_at : null)).filter(Boolean).sort();
  return days.length ? `Last reviewed ${dayWord(days.at(-1)) || NOT_RECORDED}` : `Last reviewed: ${NOT_RECORDED}`;
}

/** TRU1's Certifications tile: none held is a fact; a certification is named with its auditor. */
export function certificationsTile(read) {
  const b = blockOf(read, 'certifications');
  if (b.state === 'loading' || b.state === 'unreadable') return b;
  const items = b.state === 'ready' ? b.items : [];
  if (!items.length) return { state: 'ready', value: 'None held', sub: 'We list a certification here only after an auditor issues it.' };
  return { state: 'ready', value: `${items.length} held`, sub: items.map((c) => `${c.name}, issued by ${c.auditor}`).join(' · '), items };
}

/** The subprocessors, from the read's own part. None listed is TRU4v: the list is with counsel. */
export function subprocessorsOf(read) {
  if (isLoading(read)) return { state: 'loading' };
  const p = read.data?.subprocessors;
  if (isFailed(read) || !p || unreadablePart(p) || !Array.isArray(p.items)) return { state: 'unreadable' };
  if (!p.items.length) return { state: 'review', line: SUBPROCESSORS_WAIT };
  const items = p.items.map((x) => ({
    uid: x.uid, name: x.name, purpose: x.purpose, data: x.data, location: x.location,
    since: dayWord(x.starts_at) ? (x.active ? dayWord(x.starts_at) : `From ${dayWord(x.starts_at)}`) : null,
    active: Boolean(x.active),
  }));
  return { state: 'ready', items, lastChange: dayWord(p.last_change) };
}

/** TRU1's Subprocessors tile. */
export function subprocessorsTile(read) {
  const s = subprocessorsOf(read);
  if (s.state !== 'ready') return s.state === 'review' ? { state: 'review', sub: 'The list is being reviewed by counsel.' } : s;
  return { state: 'ready', value: `${s.items.length} listed`, sub: s.lastChange ? `Last change ${s.lastChange}` : `Last change: ${NOT_RECORDED}` };
}

/** The change list, newest first: each with its date block, the blocks it touched and its note. */
export function changesOf(part, read = null) {
  if (read && isLoading(read)) return { state: 'loading' };
  if ((read && isFailed(read)) || !part || unreadablePart(part) || !Array.isArray(part.items)) return { state: 'unreadable' };
  if (!part.items.length) return { state: 'empty' };
  const items = part.items.map((c) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(c.published_at || ''));
    const blocks = (Array.isArray(c.blocks) ? c.blocks : []).map((b) => b?.label).filter(Boolean);
    return {
      uid: c.uid, date: m ? { m: MONTHS[Number(m[2]) - 1]?.toUpperCase() || '—', d: m[3], y: m[1] } : null,
      day: dayWord(c.published_at), text: blocks.length ? `${blocks.join(', ')} · ${c.note}` : String(c.note || ''),
    };
  });
  return { state: 'ready', items, complete: part.complete !== false };
}
export const NO_CHANGES = 'No changes published yet.';
export const NO_CHANGES_SUB = 'Changes to the trust center appear here with their date.';

/** "What we check, and for whom": each cell in words; a dash is a requirement not asked of that profile. */
export const MATRIX_DASH = '—';
export const MATRIX_DASH_TIP = 'Not asked of this profile';
export const MATRIX_FOOT = 'A dash means the requirement is not asked of that profile.';
export function matrixCell(cell) {
  if (!cell) return { text: MATRIX_DASH, tip: MATRIX_DASH_TIP, asked: false };
  const n = Number(cell.renews_months);
  const renews = cell.renews_months !== null && cell.renews_months !== undefined && Number.isFinite(n) && n > 0 ? `Renew every ${n} months` : null;
  const base = cell.asked === 'when_it_applies' ? 'When it applies' : 'Required';
  return { text: renews ? (cell.asked === 'when_it_applies' ? `When it applies · ${renews.toLowerCase()}` : renews) : base, tip: null, asked: true };
}
export function matrixOf(read) {
  if (isLoading(read)) return { state: 'loading' };
  const d = read.data;
  if (isFailed(read) || !d || !Array.isArray(d.profiles) || !Array.isArray(d.rows)) return { state: 'unreadable' };
  return {
    state: 'ready', profiles: d.profiles.map((p) => ({ key: p.key, label: p.label })),
    rows: d.rows.map((r) => ({ key: r.key, label: r.label, cells: d.profiles.map((p) => matrixCell(r.cells?.[p.key])) })),
  };
}

/**
 * The Status strip (TRU1s), from `/api/public/status` (D1076): one cell per
 * day across the monitored services, the worst of them. A day no monitored
 * service had begun recording is Not recorded, never a good day; nothing is
 * a percentage.
 */
const RANK = { not_recorded: 0, no_incident: 1, degraded: 2, down: 3 };
export function statusStrip(read) {
  if (isLoading(read)) return { state: 'loading' };
  const services = (isFailed(read) ? null : read.data?.services);
  if (!Array.isArray(services)) return { state: 'unreadable' };
  const monitored = services.filter((s) => s?.monitoring !== 'not_monitored' && Array.isArray(s?.history) && s.history.length);
  if (!monitored.length) return { state: 'none' };
  const days = new Map();
  for (const s of monitored) {
    for (const c of s.history) {
      if (!c || typeof c.day !== 'string' || !(c.status in RANK)) continue;
      const prev = days.get(c.day);
      if (prev === undefined || RANK[c.status] > RANK[prev]) days.set(c.day, c.status);
    }
  }
  const cells = [...days.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([day, status]) => ({ day, status }));
  const recorded = cells.filter((c) => c.status !== 'not_recorded');
  const clear = recorded.filter((c) => c.status === 'no_incident').length;
  const since = monitored.map((s) => s.records_since).filter((x) => typeof x === 'string').sort()[0] || null;
  const days_ = (n) => `${n} ${n === 1 ? 'day' : 'days'}`;
  return {
    state: 'ready', cells, since,
    first: dayWord(cells[0]?.day), last: dayWord(cells[cells.length - 1]?.day),
    incidents: incidentSpans(read, cells),
    title: cells.some((c) => c.status === 'not_recorded') && dayWord(since) ? `Status · records began on ${dayWord(since)}` : 'Status',
    line: recorded.length ? `Days with no incident reported: ${clear} of ${days_(recorded.length)} recorded` : (dayWord(since) ? `Not recorded yet: records begin on ${dayWord(since)}` : `${NOT_RECORDED} yet`),
    alt: recorded.length
      ? `Incident history: no incident reported on ${clear} of ${days_(recorded.length)} recorded${cells.length > recorded.length ? `; the ${days_(cells.length - recorded.length)} before records began are not recorded` : ''}.`
      : 'Incident history: no day is recorded yet.',
  };
}

/**
 * D8794 part 3 (#8794, TRU22 to TRU28) — the incidents behind the strip, each with the days it covers. An incident
 * runs from the day it began through the day it was resolved (`resolved_at`, returned since #8794); an open incident
 * runs through the strip's last day; a resolved incident with no recorded end covers only its first day, as the
 * Worker paints it. `null` when the read carries no incident list (never "none"); only incidents that paint at least
 * one of the strip's days are kept, newest first.
 */
export function incidentSpans(read, cells) {
  const list = read?.data?.incidents;
  if (!Array.isArray(list)) return null;
  const first = cells[0]?.day;
  const last = cells[cells.length - 1]?.day;
  const painted = new Set(cells.filter((c) => c.status === 'degraded' || c.status === 'down').map((c) => c.day));
  const spans = [];
  for (const inc of list) {
    const from = typeof inc?.created_at === 'string' ? inc.created_at.slice(0, 10) : null;
    if (!from || !dayWord(from)) continue;
    const ended = typeof inc.resolved_at === 'string' && dayWord(inc.resolved_at) ? inc.resolved_at.slice(0, 10) : null;
    const to = ended || (inc.status === 'resolved' ? from : last);
    if (!last || to < first || from > last) continue;
    const covered = cells.filter((c) => c.day >= from && c.day <= to && painted.has(c.day));
    if (!covered.length) continue;
    spans.push({
      title: typeof inc.title === 'string' && inc.title.trim() ? inc.title.trim() : 'Untitled incident',
      severity: SEVERITY_WORDS[inc.severity] || 'Minor',
      status: inc.severity === 'critical' ? 'down' : 'degraded',
      from, to, open: !ended && inc.status !== 'resolved',
    });
  }
  return spans.sort((a, b) => (a.from < b.from ? 1 : a.from > b.from ? -1 : 0));
}
const SEVERITY_WORDS = { minor: 'Minor', major: 'Major', critical: 'Critical' };

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
/** "Tue 1 Sep 2026" for a YYYY-MM-DD day, or null. */
export function weekdayWord(day) {
  const word = dayWord(day);
  if (!word) return null;
  const d = new Date(`${String(day).slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? word : `${WEEKDAYS[d.getUTCDay()]} ${word}`;
}

/** "14–15 Sep 2026", "30 Sep – 2 Oct 2026", or one day. */
export function spanWord(from, to) {
  if (from === to) return dayWord(from);
  const [a, b] = [dayWord(from), dayWord(to)];
  if (from.slice(0, 7) === to.slice(0, 7)) return `${Number(from.slice(8, 10))}–${b}`;
  return from.slice(0, 4) === to.slice(0, 4) ? `${a.replace(/ \d{4}$/, '')} – ${b}` : `${a} – ${b}`;
}

/** The words a day can carry, as in the legend. */
export const STRIP_WORDS = { no_incident: 'No incident reported', degraded: 'Incident reported', down: 'Outage reported', not_recorded: NOT_RECORDED };

/**
 * TRU25: what the line under the strip says for the chosen day (`index` into `s.cells`), or null when no day is
 * chosen. `notes` are the line's second row: before records began, or each incident that covers the day, named
 * "began this day" on its first day and "began <day>" after it. `valueText` is the slider's aria-valuetext.
 */
export function stripDay(s, index) {
  const cell = s?.cells?.[index];
  if (!cell) return null;
  const word = STRIP_WORDS[cell.status] || NOT_RECORDED;
  const notes = [];
  if (cell.status === 'not_recorded') {
    if (dayWord(s.since)) notes.push(`Before records began on ${dayWord(s.since)}.`);
  } else if (cell.status === 'degraded' || cell.status === 'down') {
    const covering = (s.incidents || []).filter((x) => cell.day >= x.from && cell.day <= x.to);
    for (const x of covering) notes.push(x.from === cell.day ? `${x.title} · ${x.severity} · began this day` : `${x.title} · began ${dayWord(x.from)}`);
    if (!covering.length && s.incidents) notes.push('The incident for this day is not named in the read.');
  }
  return { day: cell.day, label: weekdayWord(cell.day) || cell.day, status: cell.status, word, notes, valueText: `${dayWord(cell.day) || cell.day}: ${word}` };
}

/** Before a day is chosen, the line says how to choose one; `coarse` is a phone or a touch pointer. */
export const STRIP_HINT = {
  coarse: 'Tap or drag the history to read one day, or focus it and use the arrow keys.',
  fine: 'Point at, click or focus the history to read one day; the arrow keys move a day at a time.',
};

/**
 * TRU25C's keys: ← → one day (the first press chooses the last day), Page Up / Page Down seven days, Home / End the
 * first and last day. Returns the new index, or undefined for a key the strip does not take.
 */
export function stripKey(key, index, count) {
  if (!count) return undefined;
  const lastIndex = count - 1;
  const clamp = (n) => Math.max(0, Math.min(lastIndex, n));
  const at = index == null ? null : index;
  switch (key) {
    case 'ArrowLeft': case 'ArrowDown': return at == null ? lastIndex : clamp(at - 1);
    case 'ArrowRight': case 'ArrowUp': return at == null ? lastIndex : clamp(at + 1);
    case 'PageUp': return at == null ? lastIndex : clamp(at - 7);
    case 'PageDown': return at == null ? lastIndex : clamp(at + 7);
    case 'Home': return 0;
    case 'End': return lastIndex;
    default: return undefined;
  }
}

/** The day under a pointer: the nearest column to `x` across a strip `width` wide holding `count` days. */
export function stripIndexAt(x, width, count) {
  if (!count || !(width > 0)) return null;
  return Math.max(0, Math.min(count - 1, Math.floor((x / width) * count)));
}

/** TRU6: the three ways to report. The third is a private report filed from the app, signed in (D1075). */
export const REPORT_WAYS = [
  // #7002: names the code host, and the action says what it does.
  { key: 'advisory', eye: 'PREFERRED FOR CODE ISSUES', title: 'Private advisory on GitHub', note: 'Open a private security advisory on our GitHub repository.', action: 'Report a security concern privately', href: 'https://github.com/AxalNetwork/StudioOS/security/advisories/new' },
  { key: 'email', eye: 'ANY ISSUE', title: 'Email', note: 'Write to security@axal.vc.', action: 'Copy address', copy: 'security@axal.vc' },
  { key: 'app', eye: 'MEMBERS', title: 'Signed in', note: 'Report a security issue opens a private report only HQ’s security team reads.', action: 'Report a security issue' },
];
export const SAFE_HARBOUR = [
  'We will not take legal action against good-faith research.',
  'Stay within your own accounts and data, and stop if you reach anyone else’s.',
  'Give us time to fix an issue before you publish it.',
];
export const REPORT_DIALOG = {
  title: 'Report a security issue',
  line: 'Only the security team can read this. Do not include other people’s data.',
  done: 'Sent privately. Only HQ’s security team reads it.',
  limits: { affected: 200, what: 5000, how: 5000 },
};

/** TRU5's rows: the legal pages with their own dates, the cookie dialog, the DPA not yet published and security.txt. */
export function documentTable(dates) {
  return documentRows(dates).map((r) => ({ ...r, version: r.version || (r.to ? null : 'Not published yet'), kind: 'page' })).concat([
    { name: 'Cookie preferences', to: null, updated: '—', appliesTo: 'Everyone', version: '—', kind: 'cookies' },
    { name: 'security.txt', to: '/.well-known/security.txt', updated: '—', appliesTo: 'Security researchers', version: '—', kind: 'file' },
  ]);
}
