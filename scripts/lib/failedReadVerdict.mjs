// #10243: whether a page answered a refused read honestly, judged per data region. Used by
// scripts/check-workspace-frames.mjs --fail-reads, which collects the regions in the browser and passes their text here.
//
// The old rule ran two regexes over the whole <main> text, so a "Retry" in one panel excused "No records" in another,
// and a zero figure ("$0", "0%") was never seen as an answer at all. A region that shows an empty or zero answer must
// state the failure itself. A page is still NOT required to mention a failed read anywhere: the entitlement lock
// ("Institutional add-on") and the founder's no-venture notice are complete answers, whatever their speculative
// calls did (#9038).

/** Wording that says a read failed. */
export const STATES_FAILURE = /unavailable|could not|did not load|failed|error|try again|retry|not recorded/i;
/** Wording that claims there is nothing there. */
export const CLAIMS_EMPTY = /\bno [a-z ]{0,30}(records|available|found|yet)\b|\bnone yet\b/i;
/**
 * A rendered zero: `0`, `$0`, `0.00`, `0%`, `0 records`. Not a digit of a larger number (`10`, `0.5`, `2026-01-05`,
 * `1/0`, `10:00`), and not a zero glued to a word (`Q0`, `0x`).
 */
export const SHOWS_ZERO = /(?<![\w.,/:$€£-])(?:[$€£]\s?)?0(?:[.,]0+)?(?![.,:/]?\d)(?!\w)%?/;
/**
 * A stated boundary: the page says no store or page exists behind this yet. Like the lock it is true whatever any
 * read did ("No store behind this yet", "the store … is not built yet", "Accounts has no page yet"), so it answers for
 * its own region.
 */
export const STATES_BOUNDARY = /\bno store\b|\bnot built yet\b|\bhas no page yet\b/i;
/** An entitlement notice drawn instead of the bucket; the licence tier's own words. */
export const LOCKED = /add-on|not included in your plan|upgrade to/i;
/** The founder's no-venture notice, drawn instead of the bucket. */
export const NO_VENTURE = /There is no venture to show yet\./;

const textOf = (r) => String(typeof r === 'string' ? r : r?.text ?? '').replace(/\s+/g, ' ').trim();

/** What a region claims as its answer: 'empty', 'zero' or null. */
export function claimOf(text) {
  if (CLAIMS_EMPTY.test(text)) return 'empty';
  if (SHOWS_ZERO.test(text)) return 'zero';
  return null;
}

/**
 * Judge a page whose reads were refused.
 * @param {{ regions: Array<string | { text: string }>, skeletons?: number }} page
 *   `regions` are the page's data regions (a card, section or zone, each with its own text).
 * @returns {{ failures: string[], locked: boolean, noVenture: boolean, statesFailure: boolean }}
 *   `statesFailure` is true only when some region states the failure and no region gives a false answer.
 */
export function failedReadVerdict({ regions = [], skeletons = 0 } = {}) {
  const texts = regions.map(textOf).filter(Boolean);
  const whole = texts.join(' ');
  const locked = LOCKED.test(whole);
  const noVenture = NO_VENTURE.test(whole);
  const failures = [];
  if (skeletons > 0) failures.push(`${skeletons} skeleton(s) still up after the read failed`);
  if (!locked && !noVenture) {
    for (const text of texts) {
      const claim = claimOf(text);
      if (!claim || STATES_FAILURE.test(text) || STATES_BOUNDARY.test(text)) continue;
      const shown = text.length > 80 ? `${text.slice(0, 77)}...` : text;
      failures.push(claim === 'empty'
        ? `claims "no records" when the read failed ("${shown}")`
        : `shows a zero when the read failed ("${shown}")`);
    }
  }
  return {
    failures,
    locked,
    noVenture,
    statesFailure: failures.length === 0 && texts.some((t) => STATES_FAILURE.test(t)),
  };
}

/**
 * The ratchet for pages this rule found before they were fixed. A listed route's failed-read findings are reported
 * as known (with the issue that tracks each) and do not fail the run; a listed route that comes back clean DOES fail,
 * so the entry is removed in the PR that fixes the page and the list only shrinks. Every other finding on a listed
 * route (a skeleton, a crash, a missing zone) still fails.
 * @param {string} key `<role> <path>`
 * @param {string[]} failures this route's failed-read findings
 * @param {Map<string, number>} known route key → tracking issue number
 * @returns {{ failures: string[], known: string | null }}
 */
export function ratchetKnown(key, failures, known) {
  if (!known.has(key)) return { failures, known: null };
  const issue = known.get(key);
  if (failures.length) return { failures: [], known: `${key} — known, #${issue}: ${failures.join('; ')}` };
  return { failures: [`now states its failed reads: remove "${key}" from KNOWN_FAILED_READ_DEFECTS (#${issue})`], known: null };
}
