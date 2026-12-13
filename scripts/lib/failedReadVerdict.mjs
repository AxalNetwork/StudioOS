// #10243: whether a page answered a refused read honestly, judged per data region. Used by
// scripts/check-workspace-frames.mjs --fail-reads, which runs `collectFragments` in the browser and judges here.
//
// The old rule ran two regexes over the whole <main> text, so a "Retry" in one panel excused "No records" in another,
// and a zero figure ("$0", "0%") was never seen as an answer at all. A region that shows an empty or zero answer must
// state the failure itself. A page is still NOT required to mention a failed read anywhere: a page that shows no
// claim passes, and the entitlement lock and the no-venture notice are complete answers for what they replace (#9038).
//
// A REGION'S TEXT IS ITS OWN. Each visible element's direct text is a fragment owned by its nearest region (a section,
// article, status, alert, dialog or Card); a region's text is its own fragments in DOM order. A nested region keeps
// its fragments, and controls (a button's "Retry mail sync"), hidden text and a form's live preview contribute none,
// so neither can excuse a claim in the region around them (second-vendor review of #10344).

/** Wording that says a read failed. Not a bare "error": "Error budget: healthy" says nothing about a read. */
export const STATES_FAILURE = /unavailable|could not|couldn['’]t|did not load|failed|try again|retry|not recorded|\bnot read\b|went wrong|\berror (?:loading|reading|while)\b/i;
/** Wording that claims there is nothing there. */
export const CLAIMS_EMPTY = /\bno [a-z ]{0,30}(records|available|found|yet)\b|\bnone yet\b|\bno (?:data|results)\b/i;
/**
 * A rendered zero: `0`, `$0`, `$-0.00`, `0.00`, `0%`, `0x`, `0bps`, `0 records`. Not a digit of a larger number
 * (`10`, `0.5`, `2026-01-05`, `1/0`, `10:00`), not glued to a word (`Q0`), and not the start of a range (`0–100`).
 */
export const SHOWS_ZERO = /(?<![\w.,/:$€£-])(?:[$€£]\s?)?-?0(?:[.,]0+)?(?![.,:/]?\d)(?:%|x|bps?|bn|[kmb])?(?!\w)(?!\s?[–—-]\s?\d)/;
/** An entitlement notice drawn instead of the bucket; the licence tier's own words ("Institutional add-on"). */
export const LOCKED = /\b[A-Z][\w-]* add-on\b|not included in your plan|\bupgrade to\b/;
/**
 * Where a zero is not a figure: inside prose (a fragment that is a sentence of five or more words, "A cohort with
 * nothing distributed shows $0.") and in a form's character counter ("0 of 200 characters"), which counts what the
 * person typed, not anything read.
 */
const PROSE = /^(?:\S+\s+){4,}\S*[.!?]$/;
const COUNTER = /\b0 of [\d,]+ characters\b/gi;
const figureText = (fragment) => (PROSE.test(fragment) ? '' : fragment.replace(COUNTER, ''));

/** The founder's no-venture notice, drawn instead of the bucket. */
export const NO_VENTURE = /There is no venture to show yet\./;
/**
 * A stated boundary: no store or page exists behind this yet ("No store behind this yet", "the store … is not built
 * yet", "Accounts has no page yet"). It explains an EMPTY region and nothing else: a zero beside it is still a figure.
 */
export const STATES_BOUNDARY = /\bno store\b|\bnot built yet\b|\bhas no page yet\b/i;

/** What a region claims as its answer: 'empty', 'zero' or null. */
export function claimOf(text) {
  if (CLAIMS_EMPTY.test(text)) return 'empty';
  if (SHOWS_ZERO.test(text)) return 'zero';
  return null;
}

/**
 * Collect every visible text fragment under `rootSelector` with the region that owns it. Runs in the browser through
 * `page.evaluate(collectFragments, selector)`, so it is self-contained: no closure, no import.
 * @param {string} rootSelector
 * @returns {Array<{ text: string, region: number }>} in DOM order
 */
export function collectFragments(rootSelector) {
  const root = document.querySelector(rootSelector);
  if (!root) return [];
  const REGION = 'section, article, [role="region"], [role="alert"], [role="status"], [role="dialog"], .rounded-axal-lg';
  // A control's label is an action, not an answer; a live form preview shows what the person typed, not a read.
  const EXCLUDED = '[aria-hidden="true"], script, style, svg, button, a, label, option, select, summary, '
    + '[role="tab"], [role="button"], [data-preview]';
  const ids = new Map();
  const out = [];
  for (const el of root.querySelectorAll('*')) {
    if (el.closest(EXCLUDED)) continue;
    const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(' ')
      .replace(/\s+/g, ' ').trim();
    if (!own) continue;
    if (typeof el.checkVisibility === 'function' && !el.checkVisibility()) continue;
    const near = el.closest(REGION);
    const region = near && root.contains(near) ? near
      : (el.parentElement && root.contains(el.parentElement) ? el.parentElement : el);
    if (!ids.has(region)) ids.set(region, ids.size);
    out.push({ text: own, region: ids.get(region) });
  }
  return out;
}

/** Each region's own text (its fragments joined in DOM order) and the fragments themselves. */
export function assembleRegions(fragments) {
  const byRegion = new Map();
  for (const f of fragments || []) {
    if (!byRegion.has(f.region)) byRegion.set(f.region, []);
    byRegion.get(f.region).push(f.text);
  }
  return [...byRegion.values()]
    .map((parts) => ({ text: parts.join(' ').replace(/\s+/g, ' ').trim(), fragments: parts }))
    .filter((r) => r.text);
}

/**
 * Judge a page whose reads were refused.
 * @param {{ regions: Array<string | { text: string }>, skeletons?: number }} page
 * @returns {{
 *   findings: Array<{ claim: 'empty'|'zero', text: string, message: string }>, skeletonFailures: string[],
 *   failures: string[], locked: boolean, noVenture: boolean, statesFailure: (label?: string) => boolean,
 * }}
 *   `findings` are the false answers, one per region; `failures` is their messages plus `skeletonFailures`.
 *   `statesFailure(label)` is true when no region gives a false answer and some region states the failure (naming
 *   `label`, when given).
 */
export function failedReadVerdict({ regions = [], skeletons = 0 } = {}) {
  const norm = (t) => String(t ?? '').replace(/\s+/g, ' ').trim();
  const items = regions.map((r) => (typeof r === 'string'
    ? { text: norm(r), fragments: [norm(r)] }
    : { text: norm(r?.text), fragments: (r?.fragments || [r?.text]).map(norm) })).filter((r) => r.text);
  const texts = items.map((r) => r.text);
  const findings = [];
  for (const { text, fragments } of items) {
    // An empty claim is read across the region (a claim split over elements is still one); a zero only where it
    // stands as a figure, not inside a sentence of prose or a character counter.
    const claim = CLAIMS_EMPTY.test(text) ? 'empty'
      : (fragments.some((f) => SHOWS_ZERO.test(figureText(f))) ? 'zero' : null);
    if (!claim || STATES_FAILURE.test(text)) continue;
    if (claim === 'empty' && (STATES_BOUNDARY.test(text) || LOCKED.test(text) || NO_VENTURE.test(text))) continue;
    const shown = text.length > 80 ? `${text.slice(0, 77)}...` : text;
    findings.push({
      claim,
      text,
      message: claim === 'empty'
        ? `claims "no records" when the read failed ("${shown}")`
        : `shows a zero when the read failed ("${shown}")`,
    });
  }
  const skeletonFailures = skeletons > 0 ? [`${skeletons} skeleton(s) still up after the read failed`] : [];
  const whole = texts.join(' ');
  return {
    findings,
    skeletonFailures,
    failures: [...skeletonFailures, ...findings.map((f) => f.message)],
    locked: LOCKED.test(whole),
    noVenture: NO_VENTURE.test(whole),
    statesFailure: (label) => findings.length === 0 && texts.some((t) => STATES_FAILURE.test(t)
      && (!label || t.toLowerCase().includes(String(label).toLowerCase()))),
  };
}

/**
 * The ratchet for pages this rule found before they were fixed. A listed route names the claims it is known to make
 * (`signatures`, each a piece of the region text, or `=<text>` for a region whose whole text is exactly that, compared
 * without case, since CSS `text-transform` is not in the DOM text); a finding whose region contains one is reported as known and does
 * not fail the run. Any other finding on that route fails, and a listed route whose known claims are gone fails too,
 * so the entry is removed in the PR that fixes the page and the list only shrinks. Skeletons and structural findings
 * never pass through here.
 * @param {string} key `<role> <path>`
 * @param {Array<{ text: string, message: string }>} findings this route's false answers ([] when it made no read)
 * @param {Map<string, { issue: number, signatures: string[] }>} known
 * @returns {{ failures: string[], known: string | null }}
 */
export function ratchetKnown(key, findings, known) {
  const entry = known.get(key);
  if (!entry) return { failures: findings.map((f) => f.message), known: null };
  const lower = (t) => String(t).toLowerCase();
  const isKnown = (f) => entry.signatures.some((s) => (s.startsWith('=')
    ? lower(f.text) === lower(s.slice(1)) : lower(f.text).includes(lower(s))));
  const matched = findings.filter(isKnown);
  const failures = findings.filter((f) => !isKnown(f)).map((f) => f.message);
  if (!matched.length) {
    failures.push(`no longer shows its known false answer: remove "${key}" from KNOWN_FAILED_READ_DEFECTS (#${entry.issue})`);
    return { failures, known: null };
  }
  return { failures, known: `${key} — known, #${entry.issue}: ${matched.map((f) => f.message).join('; ')}` };
}

/**
 * DOM fixtures for `collectFragments` + `failedReadVerdict`, run in the browser by check-workspace-frames before it
 * visits any route, so the collector is held to the cases the review named. `pass` is the expected verdict.
 */
export const REGION_FIXTURES = [
  { name: 'a Retry button inside the region does not excuse it', pass: false,
    html: '<section><p>Funds No records</p><button>Retry mail sync</button></section>' },
  { name: 'a claim split across elements is still a claim', pass: false,
    html: '<section><p>No <strong>records</strong></p></section>' },
  { name: 'a nested region\'s failure does not excuse its parent', pass: false,
    html: '<section><p>Funds No records</p><article><p>Mail could not be read</p></article></section>' },
  { name: 'a live preview\'s text does not excuse a zero', pass: false,
    html: '<section><p>Funds $0</p><div data-preview="true">Draft error, could not be read</div></section>' },
  { name: 'a separate region\'s Retry does not excuse it', pass: false,
    html: '<section><p>Funds No records</p></section><section><p>Retry mail sync</p></section>' },
  { name: 'a boundary does not excuse a zero beside it', pass: false,
    html: '<section><p>Statements export not built yet. Funds $0</p></section>' },
  { name: 'a Card holding a zero apart from its label is judged whole', pass: false,
    html: '<div class="rounded-axal-lg"><p>Balance</p><p>$0</p></div>' },
  { name: 'a zero in explanatory prose or a character counter is not a figure', pass: true,
    html: '<section><p>A cohort with nothing distributed shows $0.</p><p>0 of 200 characters</p></section>' },
  { name: 'a stated failure in the same region passes', pass: true,
    html: '<section><p>Funds could not be read.</p><button>Retry</button></section>' },
  { name: 'a lock notice passes', pass: true,
    html: '<section><h2>Funds</h2><p>Institutional add-on. Your plan does not include fund analytics.</p></section>' },
  { name: 'a page that claims nothing passes without mentioning the failure', pass: true,
    html: '<section><p>Open the Deals zone to see your pipeline.</p></section>' },
];
