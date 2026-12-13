/** Exact, expiring axe exceptions for the synthetic public journeys (#10247). */

const identity = ({ rule, where, target }) => JSON.stringify([rule, where, target]);
const positiveInteger = (value) => Number.isSafeInteger(value) && value > 0;
const nonemptyString = (value) => typeof value === 'string' && value.trim().length > 0;
// Axe represents frame boundaries as array entries and shadow-DOM paths as nested arrays.
const selector = (value) => Array.isArray(value) && value.length > 0 &&
  value.every((part) => nonemptyString(part) || selector(part));

const contrast = 'color-contrast';
const opening = 'Grow, Share an update';
const refused = 'Grow, Share an update, one read refused';
const step2 = 'Grow, Share an update, step 2';
const recovery = 'Grow, after recovery';

const exception = (rule, where, target) => ({ rule, where, target: [target], max: 1, issue: 10331, expires: '2027-01-13' });
const registrationError = exception(contrast, 'Register, a refused field', '#register-error');
const phoneGrow = (where) => [
  exception(contrast, where, '.max-w-7xl > span'), // Copyright
  exception(contrast, where, 'a[href$="terms"]'),
  exception(contrast, where, 'a[href$="privacy"]'),
  exception('label-content-name-mismatch', where, 'button[aria-label="Account"]'),
  exception('scrollable-region-focusable', where, 'ol'), // Share an update steps
];

// Each list belongs to one Playwright test, so parallel or filtered runs cannot lend it evidence from another test.
export const publicJourneyExceptions = {
  1440: {
    checkout: [registrationError, exception(contrast, "Pricing, the chosen plan's checkout", '.pt-3 > span')],
    grow: [exception(contrast, opening, '.text-axal-faint'), exception(contrast, refused, '.text-axal-faint')],
    recovery: [exception(contrast, recovery, '.text-axal-faint')],
  },
  390: {
    checkout: [registrationError],
    grow: [
      exception(contrast, opening, '.mt-2'), // Period
      ...phoneGrow(opening),
      exception(contrast, refused, '.mt-2'),
      ...phoneGrow(refused),
      ...phoneGrow(step2),
      exception(contrast, step2, 'a[data-testid="link-mobile-tab-validate"] > .max-w-full.truncate'),
      exception(contrast, step2, 'a[data-testid="link-mobile-tab-build"] > .max-w-full.truncate'),
      exception(contrast, step2, 'a[data-testid="link-mobile-tab-raise"] > .max-w-full.truncate'),
      exception(contrast, step2, 'button[aria-label="More: open the menu"] > span'),
    ],
    recovery: [exception(contrast, recovery, '.mt-2'), ...phoneGrow(recovery)],
  },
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
