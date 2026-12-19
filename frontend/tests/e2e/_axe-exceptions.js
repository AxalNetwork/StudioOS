/** Exact, expiring axe exceptions for the synthetic public journeys (#10247). */

const identity = ({ rule, where, target }) => JSON.stringify([rule, where, target]);
const positiveInteger = (value) => Number.isSafeInteger(value) && value > 0;
const nonemptyString = (value) => typeof value === 'string' && value.trim().length > 0;
// Axe represents frame boundaries as array entries and shadow-DOM paths as nested arrays.
const selector = (value) => Array.isArray(value) && value.length > 0 &&
  value.every((part) => nonemptyString(part) || selector(part));

// Each list belongs to one Playwright test, so parallel or filtered runs cannot lend it evidence from another test.
// #10331 fixed the D8537 findings at their source, so every journey list is empty and any serious finding fails.
export const publicJourneyExceptions = {
  1440: { checkout: [], grow: [], recovery: [] },
  390: { checkout: [], grow: [], recovery: [] },
};

function isoDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** Match full axe targets and count their occurrences within one journey at one viewport. */
export function checkAxeExceptions(exceptions, findings, today) {
  const byIdentity = new Map();
  const expired = [];
  for (const entry of exceptions) {
    if (!nonemptyString(entry.rule) || !nonemptyString(entry.where) || !selector(entry.target) ||
        !positiveInteger(entry.max) || !positiveInteger(entry.issue) || !isoDay(entry.expires)) {
      throw new Error(`Invalid axe exception: ${JSON.stringify(entry)}`);
    }
    const key = identity(entry);
    if (byIdentity.has(key)) throw new Error(`Duplicate axe exception: ${key}`);
    byIdentity.set(key, { entry, count: 0 });
    if (entry.expires < today) expired.push(entry);
  }

  const unexpected = findings.filter((finding) => {
    const match = byIdentity.get(identity(finding));
    if (!match || match.entry.expires < today) return true;
    match.count += 1;
    return match.count > match.entry.max;
  });
  const unused = [...byIdentity.values()]
    .filter(({ entry, count }) => count === 0 && entry.expires >= today)
    .map(({ entry }) => entry);

  return { unexpected, unused, expired };
}
