/** D4491 (#4491) — Results presentation: missing-value reasons, money, cost per lead, the reporting period and its labels. D10825 opens it on this month. */
export const REVENUE_NOTE = 'Revenue stays on Revenue and traction. Nothing here changes MRR.';
export const REVENUE_PATH = '/grow/revenue-and-traction';
export const REVENUE_LINK = 'Open Revenue and traction ›';
export const RESULTS_READ_ERROR = 'Couldn’t be read. This is not a claim that there are none.';
export const WINDOW_INVALID = 'Choose a from date on or before the to date.';

const isCount = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
/** A figure is a recorded number or a named reason; a missing number never becomes 0 or a dash. */
export function figure(value, reason) {
  if (isCount(value)) return { value, reason: null };
  const text = typeof reason === 'string' ? reason.trim() : '';
  return { value: null, reason: !text ? 'Not recorded' : /^(Not recorded|Unreadable)/.test(text) ? text : `Not recorded: ${text}` };
}
/** Spend: whole dollars when the cents are round ($620), otherwise to the cent. */
export function money(cents) {
  if (!isCount(cents)) return null;
  const whole = cents % 100 === 0;
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 }).format(cents / 100);
}
/** Cost per lead always shows cents ($34.44), rounded half up from whole cents. */
export function costMoney(cents) {
  if (!isCount(cents)) return null;
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Math.round(cents) / 100);
}
/** Cents per lead, or null when either side is missing or there are no leads to divide by. */
export function costPerLead(spendCents, leads) {
  return !isCount(spendCents) || !isCount(leads) || leads === 0 ? null : Math.round(spendCents / leads);
}
/** Source chips: mercury/manual come from spend, attributed means UTM-tagged contacts. */
export const SOURCE_LABELS = Object.freeze({ mercury: 'Mercury', manual: 'Manual', attributed: 'Contacts · UTM' });
export const sourceList = (sources) => (Array.isArray(sources) ? sources.filter((s) => Object.hasOwn(SOURCE_LABELS, s)) : []);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const parts = (day) => { const [y, m, d] = day.split('-').map(Number); return { y, m: MONTHS[m - 1], d }; };
/** D10825: the period the tab opens on, the 1st of this month to today. Days are UTC, as contacts are stored. */
export const thisMonth = (today) => ({ from: `${today.slice(0, 7)}-01`, to: today });
export const LIFETIME = Object.freeze({ from: '', to: '' });
export const isLifetime = (period) => !period?.from || !period?.to;
/** "1 Dec to 13 Dec 2026"; the first year is written only when it differs. */
export function periodName(period) {
  if (isLifetime(period)) return 'Lifetime';
  const a = parts(period.from); const b = parts(period.to);
  return `${a.d} ${a.m}${a.y === b.y ? '' : ` ${a.y}`} to ${b.d} ${b.m} ${b.y}`;
}
export const periodNote = (period) => (isLifetime(period)
  ? 'every tagged contact counts; spend covers each campaign’s own months.'
  : 'contacts created in these days; spend in these months.');
/** Spend is recorded by whole months, so its column names the months rather than the days. */
export function spendMonths(period) {
  if (isLifetime(period)) return 'Lifetime';
  const a = parts(period.from); const b = parts(period.to);
  if (period.from.slice(0, 7) === period.to.slice(0, 7)) return `${b.m} ${b.y}`;
  return `${a.m}${a.y === b.y ? '' : ` ${a.y}`} to ${b.m} ${b.y}`;
}
/** A campaign with no UTM tag: its contacts cannot be counted, which is not the same as an unreadable count. */
export const isUntagged = (row) => !row.utm_campaign && figure(row.leads).value === null;
/** DS9's funnel row: the campaigns with most leads, then every untagged one with its reason. */
export function funnelRows(campaigns) {
  const untagged = campaigns.filter(isUntagged);
  const counted = campaigns.filter((c) => figure(c.leads).value !== null).sort((a, b) => b.leads - a.leads);
  return [...counted.slice(0, untagged.length ? 2 : 3), ...untagged];
}
/** Local check before reading; the server refuses the same cases with its own sentence. */
export function windowError(from, to) {
  if (!from && !to) return null;
  const day = /^\d{4}-\d{2}-\d{2}$/;
  if (!day.test(from || '') || !day.test(to || '') || from > to) return WINDOW_INVALID;
  return null;
}
export const FUNNEL_STEPS = Object.freeze([['leads', 'Leads'], ['demos', 'Demos'], ['customers', 'Customers']]);
