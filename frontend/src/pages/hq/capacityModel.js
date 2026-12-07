/**
 * D9791 (#9791) — the pure rules behind HQ › Platform › Capacity (PL-13 to
 * PL-16 of `design/incoming/Platform v2 Capacity and Incidents Page.dc.html`).
 *
 * Everything here works on the Worker's own payloads (D4559,
 * `routes/admin_platform.ts`): the reading, the daily history and the alert
 * episodes. Three rules carry the page:
 *   - A figure that could not be read is Unreadable, never 0, and a level
 *     that rests on one is Unknown, never OK.
 *   - A day the history has no reading for is a gap, never 0.
 *   - The trend window lives in the URL (`?days=`), one of 7, 30, 90 or 365.
 */

export const WINDOWS = Object.freeze([7, 30, 90, 365]);
export const DEFAULT_WINDOW = 90;
export const MUTE_MAX_HOURS = 168;
export const MUTE_DURATIONS = Object.freeze([[1, '1 h'], [4, '4 h'], [24, '24 h'], [72, '72 h'], [168, '7 days']]);
export const REASON_MIN = 5;
export const REASON_MAX = 500;
const GB = 1e9;
const DAY_MS = 86_400_000;

/** Levels as words with glyphs, never colour alone. */
export const LEVELS = Object.freeze({
  ok: { glyph: '✓', word: 'OK', tone: 'ok' },
  warning: { glyph: '▲', word: 'Warning', tone: 'warn' },
  critical: { glyph: '✕', word: 'Critical', tone: 'bad' },
  unknown: { glyph: '?', word: 'Unknown', tone: 'muted' },
  reading: { glyph: '…', word: 'Reading…', tone: 'muted' },
});
export const levelOf = (k) => LEVELS[k] || LEVELS.unknown;

/** The window from `?days=`: one of WINDOWS, else the default. */
export function parseWindow(search) {
  const raw = new URLSearchParams(search || '').get('days');
  const n = Number(raw);
  return raw !== null && WINDOWS.includes(n) ? n : DEFAULT_WINDOW;
}

/** The search string for a window, keeping every other parameter. */
export function windowSearch(search, days) {
  const p = new URLSearchParams(search || '');
  p.set('days', String(days));
  return `?${p.toString()}`;
}

/* ── numbers ─────────────────────────────────────────────────────────────── */

// Rounded to dp places with trailing zeros dropped (5.10 -> "5.1"): Number() does the trim, so this is not
// bpsPercent's shape (bps_single_definition), and these are bytes and hours, not rates.
const trim = (n, dp) => String(Number(n.toFixed(dp)));

/** Decimal bytes, as the canvas writes them: 5.19 GB, 38 MB, 0 B. */
export function fmtBytes(b) {
  if (typeof b !== 'number' || !Number.isFinite(b)) return null;
  const a = Math.abs(b);
  if (a >= GB) return `${trim(b / GB, 2)} GB`;
  if (a >= 1e6) return `${trim(b / 1e6, a >= 1e8 ? 0 : 1)} MB`;
  if (a >= 1e3) return `${trim(b / 1e3, 0)} kB`;
  return `${Math.round(b)} B`;
}

/** An age: 42 s, 42 min, 6 h, 33 d. */
export function fmtAge(sec) {
  if (typeof sec !== 'number' || !Number.isFinite(sec)) return null;
  if (sec < 60) return `${Math.round(sec)} s`;
  if (sec < 3600) return `${Math.round(sec / 60)} min`;
  if (sec < 2 * DAY_MS / 1000) return `${trim(sec / 3600, sec < 36000 ? 1 : 0)} h`;
  return `${Math.floor(sec / 86400)} d`;
}

export const fmtCount = (n) => (typeof n === 'number' && Number.isFinite(n) ? n.toLocaleString('en-US') : null);

/** A metric's measured value in its unit. */
export function fmtValue(unit, v) {
  if (unit === 'bytes') return fmtBytes(v);
  if (unit === 'seconds') return fmtAge(v);
  if (unit === 'ratio') return typeof v === 'number' && Number.isFinite(v) ? `${Math.round(v * 100)}%` : null;
  return fmtCount(v);
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n) => String(n).padStart(2, '0');
const asDate = (iso) => {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
};
/** "29 Nov 13:56", UTC. */
export function fmtStamp(iso) {
  const d = asDate(iso);
  return d ? `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}` : null;
}
/** "14:22 UTC". */
export function fmtClock(iso) {
  const d = asDate(iso);
  return d ? `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC` : null;
}
/** "29 Nov" for a `YYYY-MM-DD` day. */
export function fmtDay(day) {
  const d = asDate(`${day}T00:00:00Z`);
  return d ? `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}` : String(day);
}
/** "5 d 10 h ago" from two instants. */
export function fmtAgo(iso, now) {
  const d = asDate(iso);
  if (!d) return null;
  const s = Math.max(0, Math.floor(((now ?? Date.now()) - d.getTime()) / 1000));
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ${Math.floor((s % 86400) / 3600)} h ago`;
}

/* ── the reading ─────────────────────────────────────────────────────────── */

export const metricOf = (read, key) => (read?.metrics || []).find((m) => m.key === key) || null;

/**
 * What a figure says. `text` is null exactly when the figure could not be read,
 * and then the page draws Unreadable with `reason`; it is never a 0.
 */
export function figure(m) {
  if (!m) return { text: null, state: 'unavailable', reason: 'Not in this reading.' };
  switch (m.availability) {
    case 'measured': {
      const text = fmtValue(m.unit, m.value);
      return text === null ? { text: null, state: 'unavailable', reason: m.reason || 'The value was not a number.' } : { text, state: 'measured', reason: null };
    }
    case 'none_waiting': return { text: 'No message waiting', state: 'none_waiting', reason: m.reason };
    case 'not_running': return { text: 'Not running here', state: 'not_running', reason: m.reason };
    case 'not_verified': return { text: 'Not verified', state: 'not_verified', reason: m.reason };
    default: return { text: null, state: 'unavailable', reason: m.reason || 'Could not be read.' };
  }
}

/** The figures the level rests on that could not be read. */
export const unreadableFigures = (read) => (read?.metrics || []).filter((m) => m.availability === 'unavailable');

/**
 * The level band: the level, its one-line summary and the sentence under it.
 * A reading with an unreadable figure is Unknown whatever the Worker's own
 * level says about the rest, and says so (PL-16 B).
 */
export function levelBand(read, alerts) {
  if (!read) return { level: 'reading', line: [], note: null };
  const bad = unreadableFigures(read);
  const level = bad.length ? 'unknown' : (LEVELS[read.level] ? read.level : 'unknown');
  const limit = read.d1_limit_bytes;
  const d1 = metricOf(read, 'd1.size_bytes');
  const d1f = figure(d1);
  const job = figure(metricOf(read, 'queue.job.oldest_age_seconds'));
  const agent = figure(metricOf(read, 'queue.agent.oldest_age_seconds'));
  const rest = figure(metricOf(read, 'dr.restore.last_verified_age_seconds'));
  const words = (f) => (f.text === null ? 'Unreadable' : f.state === 'none_waiting' ? 'no message waiting' : f.text);
  const line = [
    ['D1', d1f.text === null ? 'Unreadable' : `${d1f.text} of ${fmtBytes(limit) ?? 'its limit'}`],
    ['Job queue oldest', words(job)],
    ['Agent queue', words(agent)],
    ['Restore verified', rest.state === 'measured' ? `${rest.text} ago` : words(rest)],
  ];
  if (alerts?.state === 'ok') {
    const open = alerts.open || [];
    const muted = open.filter((a) => a.muted).length;
    line.push(['Open alerts', `${open.length}${muted ? ` · ${muted} muted` : ''}`]);
  } else if (alerts?.state === 'unreadable') line.push(['Open alerts', 'Unreadable']);
  let note;
  if (bad.length) note = `Can't be judged while ${bad.length} figure${bad.length === 1 ? ' is' : 's are'} unreadable. Don't treat this as OK.`;
  else {
    const raised = (read.metrics || []).filter((m) => m.level === level && level !== 'ok').map((m) => m.label);
    note = level === 'ok'
      ? 'The overall level is the worst figure. Every figure was read and each is under its warning line.'
      : `The overall level is the worst figure: ${LEVELS[level].word}, from ${listWords(raised)}. Every figure was read, so the level can be judged.`;
  }
  return { level, line, note };
}

function listWords(xs) {
  const u = [...new Set(xs)];
  if (!u.length) return 'the reading';
  if (u.length === 1) return u[0];
  return `${u.slice(0, -1).join(', ')} and ${u[u.length - 1]}`;
}

/** A group's level: the worst of its figures, Unknown when one is unreadable. */
export function groupLevel(read, keys) {
  const ms = keys.map((k) => metricOf(read, k)).filter(Boolean);
  if (!ms.length || ms.some((m) => m.availability === 'unavailable')) return 'unknown';
  const order = ['ok', 'warning', 'critical'];
  return ms.reduce((w, m) => (order.indexOf(m.level) > order.indexOf(w) ? m.level : w), 'ok');
}

/** D1 against its lines: the share of the limit and the two policy ticks, in percent. */
export function d1Bar(read) {
  const m = metricOf(read, 'd1.size_bytes');
  const limit = read?.d1_limit_bytes;
  if (!m || m.availability !== 'measured' || !(limit > 0)) return null;
  const t = m.thresholds || {};
  const pct = (v) => Math.max(0, Math.min(100, (v / limit) * 100));
  return {
    size: fmtBytes(m.value), limit: fmtBytes(limit), share: Math.round((m.value / limit) * 100),
    fill: pct(m.value),
    warning: typeof t.warning === 'number' ? { at: pct(t.warning), text: fmtBytes(t.warning) } : null,
    critical: typeof t.critical === 'number' ? { at: pct(t.critical), text: fmtBytes(t.critical) } : null,
  };
}

/* ── the history ─────────────────────────────────────────────────────────── */

/** Every day from `from` to `to` inclusive. */
export function daysBetween(from, to) {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return [];
  const out = [];
  for (let t = a; t <= b; t += DAY_MS) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

/**
 * One point per day of the window. A day with no row, or a row that was not
 * measured (`unavailable`), is a gap: `value: null, gap: true`, never 0. A day
 * whose queue had nothing waiting keeps its value and says so (`none`).
 */
export function dailyPoints(history, key) {
  const s = (history?.series || []).find((x) => x.key === key);
  const byDay = new Map((s?.points || []).map((p) => [p.day, p]));
  return daysBetween(history?.from, history?.to).map((day) => {
    const p = byDay.get(day);
    const measured = p && typeof p.value === 'number' && Number.isFinite(p.value)
      && (p.availability === 'measured' || p.availability === 'none_waiting');
    return measured
      ? { day, value: p.value, gap: false, none: p.availability === 'none_waiting' }
      : { day, value: null, gap: true, none: false, why: p ? (p.availability === 'not_running' ? 'not running' : 'not readable') : 'no snapshot' };
  });
}

export const gapDays = (points) => points.filter((p) => p.gap).map((p) => p.day);
export const seriesOf = (history, key) => (history?.series || []).find((x) => x.key === key) || null;

/** The projection card's words. Only `projected` names a month. */
export function projectionWords(p, limitBytes) {
  const limit = fmtBytes(limitBytes) ?? 'the limit';
  if (!p) return { kind: 'none', title: 'Not yet', body: 'No projection was returned.', month: null };
  const per = fmtBytes(p.growth_bytes_per_day);
  switch (p.state) {
    case 'projected':
      return {
        kind: 'projected', month: p.projected_month, title: p.projected_month,
        confidence: p.confidence === 'medium' ? 'Medium' : 'Low',
        body: `At the growth of the last ${p.points_used} measured days, D1 reaches ${limit} in ${p.projected_month}. Confidence: ${p.confidence === 'medium' ? 'Medium' : 'Low'}. Growth ${per} a day${p.r2 == null ? '' : `, R² ${p.r2}`}.`,
        rows: [['Window', `${p.window_days} days`], ['Points used', String(p.points_used)], ['Growth per day', per ?? '—']],
      };
    case 'insufficient':
      return { kind: 'insufficient', month: null, title: 'Not yet', body: 'Needs 7 measured days across a week', detail: `Has ${p.points_used}. No month is drawn until there are 7 days across at least a week.` };
    case 'not_growing':
      return { kind: 'not_growing', month: null, title: 'Not growing', body: 'Not growing', detail: 'D1 has not grown over the window, so there is no month to reach.' };
    case 'at_limit':
      return { kind: 'at_limit', month: null, title: 'At or over the limit', body: 'At or over the limit', detail: `D1 is at or over ${limit}. Critical. No projection is needed.` };
    case 'beyond_horizon':
      return { kind: 'beyond_horizon', month: null, title: 'Beyond 5 years', body: 'More than five years out', detail: 'At the current growth the limit is over five years away. No month is named.' };
    default:
      return { kind: 'none', month: null, title: 'Not yet', body: 'No projection was returned.', detail: p.basis || '' };
  }
}

/* ── alerts and the mute ─────────────────────────────────────────────────── */

const CONSOLES = [
  [/^d1\./, 'Storage', '/admin/platform/storage'],
  [/^queue\./, 'Monitoring', '/monitoring'],
  [/^agents\./, 'WorkGraph', '/admin/workgraph/in-flight'],
  [/^dr\./, 'Security · restore drill', '/admin/security'],
  [/^ai\./, 'AI usage', '/admin/platform/ai-usage'],
  [/^incidents\./, 'Monitoring', '/monitoring'],
];
/** The console a figure's alert links to. */
export function consoleFor(key) {
  const hit = CONSOLES.find(([re]) => re.test(key || ''));
  return hit ? { label: hit[1], to: hit[2] } : null;
}

/** The figure's own words for an alert, from the reading when it has them. */
export function alertLabel(read, a) {
  return metricOf(read, a.metric_key)?.label || a.metric_key;
}

/** An alert's last value in the figure's unit; null when none was recorded. */
export function alertValue(read, a) {
  const unit = metricOf(read, a.metric_key)?.unit
    || (/bytes$/.test(a.metric_key) ? 'bytes' : /seconds$/.test(a.metric_key) ? 'seconds' : /ratio$/.test(a.metric_key) ? 'ratio' : 'count');
  return a.last_value == null ? null : fmtValue(unit, Number(a.last_value));
}

export const SEVERITY = Object.freeze({ warning: 'warning', critical: 'critical', unavailable: 'unreadable' });

/** Local checks before the mute is sent. Each says what the Worker would. */
export function muteCheck(hours, reason) {
  const errors = {};
  const h = Number(hours);
  if (String(hours ?? '').trim() === '' || !Number.isInteger(h) || h < 1 || h > MUTE_MAX_HOURS) {
    errors.hours = `Enter whole hours from 1 to ${MUTE_MAX_HOURS}.`;
  }
  const r = String(reason ?? '').trim();
  if (r.length < REASON_MIN || r.length > REASON_MAX) errors.reason = 'Say why this alert is muted (5 to 500 characters).';
  return errors;
}

/** When the notices would start again, if the mute saved now. */
export function muteUntil(hours, now) {
  const h = Number(hours);
  if (!Number.isInteger(h) || h < 1 || h > MUTE_MAX_HOURS) return null;
  return new Date((now ?? Date.now()) + h * 3_600_000).toISOString();
}

/** "Wed 2 Dec 14:22 UTC". */
export function fmtUntil(iso) {
  const d = asDate(iso);
  if (!d) return null;
  return `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`;
}

/**
 * A refused mute, in the sheet's words (PL-15). The sheet stays open and keeps
 * the hours and reason for every one of these.
 */
export function muteFailure(err) {
  const status = err?.status;
  if (status === 403 && err?.code === 'step_up_required') return { kind: 'step_up', text: 'Not muted. The two-step check was not completed.' };
  if (status === 404) return { kind: 'cleared', text: 'This alert has already cleared. Nothing to mute.' };
  if (status === 400) {
    const m = String(err?.message || '');
    if (/^hours/i.test(m)) return { kind: 'hours', text: `Enter whole hours from 1 to ${MUTE_MAX_HOURS}.` };
    return { kind: 'reason', text: 'Say why this alert is muted (5 to 500 characters).' };
  }
  if (status === 403) return { kind: 'refused', text: err?.message ? `Not muted. ${err.message}` : 'Not muted. This account may not mute capacity alerts.' };
  return { kind: 'failed', text: 'The alert could not be muted. Nothing changed.' };
}

/** A refused read: an Admin who is not a Super Admin, or a branch deployment. */
export function refusalOf(err) {
  if (err?.status !== 403) return null;
  if (/hq only/i.test(String(err?.message || '')) || err?.code === 'hq_only') return 'branch';
  return 'admin';
}
