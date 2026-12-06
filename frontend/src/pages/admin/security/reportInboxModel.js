import { toUtcInstant } from '../../../lib/notices.js';

export const REPORTS_PATH = '/admin/security/reports';
export const REPORT_LABELS = Object.freeze({
  open: 'Open',
  acknowledged: 'Acknowledged',
  resolved: 'Resolved',
  closed: 'Closed',
});
export const REPORT_ACTIONS = Object.freeze({
  open: 'Reopen',
  acknowledged: 'Acknowledge',
  resolved: 'Mark resolved',
  closed: 'Close',
});
export const NEXT_STATUS = Object.freeze({
  open: 'acknowledged',
  acknowledged: 'resolved',
  resolved: 'closed',
  closed: 'open',
});

const ONE_HOUR = 60 * 60 * 1000;
const utcFormat = new Intl.DateTimeFormat('en-GB', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC',
});

function reportTime(value) {
  return typeof value === 'string' ? Date.parse(toUtcInstant(value) ?? '') : NaN;
}

export function reportDate(value) {
  const time = reportTime(value);
  return Number.isFinite(time) ? utcFormat.format(time) + ' UTC' : null;
}

export function reportAge(value, now) {
  const time = reportTime(value);
  if (!Number.isFinite(time) || time > now) return null;
  const hours = Math.floor((now - time) / ONE_HOUR);
  if (hours === 0) return 'less than an hour';
  const days = Math.floor(hours / 24);
  const remainder = hours % 24;
  const hourText = remainder + (remainder === 1 ? ' hour' : ' hours');
  return days === 0 ? hourText : days + (days === 1 ? ' day' : ' days') + (remainder ? ', ' + hourText : '');
}

export function reportCounts(items) {
  const counts = { all: 0, open: 0, acknowledged: 0, resolved: 0, closed: 0 };
  for (const item of items) {
    if (!Object.hasOwn(REPORT_LABELS, item.status)) continue;
    counts.all += 1;
    counts[item.status] += 1;
  }
  return counts;
}

/** Eadwyn's rule takes status and filed time. A page-local key is used for review. */
export function olderOpenReports(metadata, now) {
  return metadata
    .filter(({ status, filedAt }) => status === 'open' && now - reportTime(filedAt) > 4 * ONE_HOUR)
    .map(({ key }) => key);
}

export function readReportInbox(result, observedAt = Date.now()) {
  if (!Array.isArray(result?.items) || typeof result.complete !== 'boolean' ||
      result.items.some((item) => !item?.uid || !Object.hasOwn(REPORT_LABELS, item.status))) {
    throw new Error('Invalid security reports response');
  }
  // Keep the Worker order, including its recorded id tie-break within a second.
  return { state: 'ready', observedAt, items: result.items, complete: result.complete };
}
