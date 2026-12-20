// #10243: whether a page answered a refused read honestly, judged per data region. Used by
// scripts/check-workspace-frames.mjs --fail-reads, which runs `collectFragments` in the browser and judges here.
//
// The old rule ran two regexes over the whole <main> text, so a "Retry" in one panel excused "No records" in another,
// and a zero figure ("$0", "0%") was never seen as an answer at all. A region that shows an empty or zero answer must
// state the failure itself. A page is still NOT required to mention a failed read anywhere: a page that shows no
// claim passes, and the entitlement lock and the no-venture notice are complete answers for what they replace (#9038).
//
// A REGION'S TEXT IS ITS OWN. The visible text nodes are walked in document order; consecutive ones in the same block
// element are one fragment ("No <strong>data</strong> right now" reads as written), owned by the nearest region (a
// section, article, alert, status, dialog or Card). A nested region keeps its fragments: an alert inside a Card is
// its own region, so the Card's zero beside it is still reported. That errs toward reporting, on purpose — folding
// alerts into their Card let advisor Earnings' "This period's note could not be read." excuse the unrelated
// "No runs of this yet" (#10345) in the same Card. A control's label (a button's "Retry mail sync"),
// hidden text, a form's live preview and a field's own help (what its aria-describedby names, such as "0 of 200
// characters") contribute none, so none can excuse a claim around it; a control that is or holds a region (a
// clickable Card) keeps its text. Help text a page marks `data-help` is read for statements and empty claims but not
// for zeros (second-vendor reviews of #10344).

/** Wording that says a read failed. Not a bare "error": "Error budget: healthy" says nothing about a read. */
export const STATES_FAILURE = /unavailable|could not|couldn['’]t|did not load|failed|try again|retry|not recorded|\bnot read yet\b|went wrong|\berror (?:loading|reading|while)\b/i;
/** Wording that claims there is nothing there. */
export const CLAIMS_EMPTY = /\bno [a-z ]{0,30}(records|available|found|yet)\b|\bnone yet\b|\bno (?:data|results)\b/i;
/**
 * A rendered zero: `0`, `$0`, `$-0.00`, `0.00`, `0%`, `0x`, `0bps`, `0 records`. Not a digit of a larger number
 * (`10`, `0.5`, `2026-01-05`, `1/0`, `10:00`), not glued to a word (`Q0`), and not the start of a range (`0–100`,
 * `0%–100%`, `$0 - $5`): the range test runs before the unit, so dropping the unit cannot get past it.
 */
export const SHOWS_ZERO = /(?<![\w.,/:$€£-])(?:[$€£]\s?)?-?0(?:[.,]0+)?(?![.,:/]?\d)(?!(?:%|x|bps?|bn|[kmb])?\s?[–—-]\s?[$€£]?\d)(?:%|x|bps?|bn|[kmb])?(?!\w)/;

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

/** Whether a region states that THIS bucket's own overview could not be read ("The Build overview could not be read"). */
export const statesOverviewFailure = (text, label) => String(text).toLowerCase()
  .includes(`the ${String(label).toLowerCase()} overview could not be read`);

/**
 * Collect every visible text fragment under `rootSelector` with the region that owns it. Runs in the browser through
 * `page.evaluate(collectFragments, selector)`, so it is self-contained: no closure, no import.
 * @param {string} rootSelector
 * @returns {Array<{ text: string, region: number, help: boolean }>} in document order
 */
export function collectFragments(rootSelector) {
  const root = document.querySelector(rootSelector);
  if (!root) return [];
  const REGION = 'section, article, [role="region"], [role="alert"], [role="status"], [role="dialog"], .rounded-axal-lg';
  const CONTROL = 'button, a, label, option, select, summary, [role="tab"], [role="button"]';
  const HIDDEN = '[aria-hidden="true"], script, style, svg, template, noscript, [data-preview]';
  // A field's own help (its counter, its hint) describes what the person types, not anything read.
  const fieldHelp = new Set();
  for (const c of root.querySelectorAll('input[aria-describedby], textarea[aria-describedby], select[aria-describedby]')) {
    for (const id of c.getAttribute('aria-describedby').split(/\s+/)) if (id) fieldHelp.add(id);
  }
  const inFieldHelp = (el) => {
    for (let e = el; e && e !== root; e = e.parentElement) if (e.id && fieldHelp.has(e.id)) return true;
    return false;
  };
  const inside = (el) => !!el && el !== root && root.contains(el);
  const blockOf = (el) => {
    let e = el;
    while (inside(e) && e.parentElement && !e.matches(REGION) && getComputedStyle(e).display.startsWith('inline')) e = e.parentElement;
    return e;
  };
  const ids = new Map();
  const out = [];
  let run = null;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const el = n.parentElement;
    const raw = n.textContent.replace(/\s+/g, ' ').trim();
    if (!el || !raw) continue;
    if (el.closest(HIDDEN)) continue;
    if (typeof el.checkVisibility === 'function' && !el.checkVisibility()) continue;
    const near = el.closest(REGION);
    const region = inside(near) ? near : null;
    const ctrl = el.closest(CONTROL);
    if (inside(ctrl) && !(region && ctrl.contains(region))) continue;
    if (inFieldHelp(el)) continue;
    const block = blockOf(el);
    const owner = region || (inside(block.parentElement) ? block.parentElement : block);
    if (!ids.has(owner)) ids.set(owner, ids.size);
    const help = !!el.closest('[data-help]');
    const key = { block, region: ids.get(owner), help };
    if (run && run.block === key.block && run.region === key.region && run.help === key.help) {
      run.parts.push(raw);
    } else {
      run = { ...key, parts: [raw] };
      out.push(run);
    }
  }
  return out.map((r) => ({ text: r.parts.join(' '), region: r.region, help: r.help }));
}

/** Each region's own text (its fragments joined in document order) and the fragments themselves. */
export function assembleRegions(fragments) {
  const byRegion = new Map();
  for (const f of fragments || []) {
    if (!byRegion.has(f.region)) byRegion.set(f.region, []);
    byRegion.get(f.region).push(f);
  }
  return [...byRegion.values()]
    .map((parts) => ({
      text: parts.map((f) => f.text).join(' ').replace(/\s+/g, ' ').trim(),
      fragments: parts.map((f) => f.text),
      figures: parts.filter((f) => !f.help).map((f) => f.text),
    }))
    .filter((r) => r.text);
}

/**
 * Judge a page whose reads were refused.
 * @param {{ regions: Array<string | { text: string, fragments?: string[], figures?: string[] }>, skeletons?: number }} page
 * @returns {{
 *   findings: Array<{ claim: 'empty'|'zero', text: string, message: string }>, skeletonFailures: string[],
 *   failures: string[], noVenture: boolean, statesOverviewFailure: (label: string) => boolean,
 * }}
 *   `findings` are the false answers, at most one empty and one zero per region; `failures` is their messages plus
 *   `skeletonFailures`. `statesOverviewFailure(label)` is true when no region gives a false answer and a region says
 *   the bucket's own overview could not be read.
 */
export function failedReadVerdict({ regions = [], skeletons = 0 } = {}) {
  const norm = (t) => String(t ?? '').replace(/\s+/g, ' ').trim();
  const items = regions.map((r) => {
    if (typeof r === 'string') return { text: norm(r), figures: [norm(r)] };
    const fragments = (r?.fragments || [r?.text]).map(norm);
    return { text: norm(r?.text), figures: (r?.figures || fragments).map(norm) };
  }).filter((r) => r.text);
  const texts = items.map((r) => r.text);
  const findings = [];
  const shown = (text) => (text.length > 80 ? `${text.slice(0, 77)}...` : text);
  for (const { text, figures } of items) {
    // Each claim is judged on its own. Only a stated failure excuses a zero; a boundary or the no-venture notice
    // explains an EMPTY region and nothing else, so it can never carry a zero beside it.
    const failureStated = STATES_FAILURE.test(text);
    // An empty claim is read across the region (a claim split over elements is still one); a zero only in a
    // fragment that is not marked help text.
    if (CLAIMS_EMPTY.test(text) && !failureStated && !STATES_BOUNDARY.test(text) && !NO_VENTURE.test(text)) {
      findings.push({ claim: 'empty', text, message: `claims "no records" when the read failed ("${shown(text)}")` });
    }
    if (figures.some((f) => SHOWS_ZERO.test(f)) && !failureStated) {
      findings.push({ claim: 'zero', text, message: `shows a zero when the read failed ("${shown(text)}")` });
    }
  }
  const skeletonFailures = skeletons > 0 ? [`${skeletons} skeleton(s) still up after the read failed`] : [];
  return {
    findings,
    skeletonFailures,
    failures: [...skeletonFailures, ...findings.map((f) => f.message)],
    noVenture: NO_VENTURE.test(texts.join(' ')),
    statesOverviewFailure: (label) => findings.length === 0 && texts.some((t) => statesOverviewFailure(t, label)),
  };
}

/**
 * The ratchet for pages this rule found before they were fixed. A listed route names each false answer it is known to
 * give, as `{ claim, text }`: the claim ('empty' or 'zero') and the region's whole text, compared without case or
 * extra spaces, since CSS `text-transform` is not in the DOM text. An EMPTY claim whose region carries changing text
 * (a month) may name a phrase it contains instead (`{ claim: 'empty', includes }`): a zero in that region is a zero
 * finding of its own and cannot match it. A zero entry is always the whole text. Each entry stands for exactly one finding: a finding
 * that no unused entry matches fails (a new zero in a known region changes the region's text, and a further region
 * with the same text is one finding too many), and an entry no finding uses fails too, so the entry is removed in the
 * PR that fixes the page and the list only shrinks. Skeletons and structural findings never pass through here.
 * @param {string} key `<role> <path>`
 * @param {Array<{ claim: string, text: string, message: string }>} findings this route's false answers ([] when it made no read)
 * @param {Map<string, { issue: number, findings: Array<{ claim: string, text?: string, includes?: string }> }>} known
 * @returns {{ failures: string[], known: string | null }}
 */
/**
 * Why a KNOWN_FAILED_READ_DEFECTS table is not well formed, one line per problem (empty when it is). An entry must name
 * a role and route, the issue that tracks the page's fix (a positive issue number: no exemption without an owner), and
 * at least one finding, each an `empty` or `zero` claim with either the region's whole `text` or, for an empty claim
 * only, a phrase it `includes`. check-workspace-frames fails the whole run on any problem, in every mode (#10243).
 */
export function knownDefectProblems(known) {
  const problems = [];
  if (!(known instanceof Map)) return ['the known-defect table is not a Map'];
  const nonEmpty = (v) => typeof v === 'string' && v.trim() !== '';
  for (const [key, entry] of known) {
    if (!/^(?:founder|investor|advisor|partner) \/\S*$/.test(String(key))) problems.push(`"${key}" is not "<role> <route>"`);
    if (!Number.isInteger(entry?.issue) || entry.issue < 1) {
      problems.push(`"${key}" names no tracking issue (issue: ${JSON.stringify(entry?.issue)}); every exemption needs one`);
    }
    const findings = Array.isArray(entry?.findings) ? entry.findings : null;
    if (!findings || findings.length === 0) { problems.push(`"${key}" lists no finding`); continue; }
    findings.forEach((f, i) => {
      const at = `"${key}" finding ${i + 1}`;
      if (f?.claim !== 'empty' && f?.claim !== 'zero') problems.push(`${at}: claim ${JSON.stringify(f?.claim)} is not "empty" or "zero"`);
      const hasText = f?.text !== undefined;
      const hasIncludes = f?.includes !== undefined;
      if (hasText === hasIncludes) problems.push(`${at}: give exactly one of text or includes`);
      else if (hasText && !nonEmpty(f.text)) problems.push(`${at}: text is empty`);
      else if (hasIncludes && !nonEmpty(f.includes)) problems.push(`${at}: includes is empty`);
      if (hasIncludes && f?.claim !== 'empty') problems.push(`${at}: includes names an empty claim only; a zero gives the region's whole text`);
    });
  }
  return problems;
}

export function ratchetKnown(key, findings, known) {
  const entry = known.get(key);
  if (!entry) return { failures: findings.map((f) => f.message), known: null };
  const norm = (t) => String(t).replace(/\s+/g, ' ').trim().toLowerCase();
  const matches = (k, f) => k.claim === f.claim && (k.text != null ? norm(k.text) === norm(f.text)
    : (k.claim === 'empty' && typeof k.includes === 'string' && norm(f.text).includes(norm(k.includes))));
  const unused = [...entry.findings];
  const matched = [];
  const failures = [];
  for (const f of findings) {
    const i = unused.findIndex((k) => matches(k, f));
    if (i < 0) { failures.push(f.message); continue; }
    unused.splice(i, 1);
    matched.push(f);
  }
  for (const k of unused) {
    failures.push(`no longer gives its known false answer (${k.claim}: "${String(k.text ?? k.includes).slice(0, 60)}"): `
      + `remove it from KNOWN_FAILED_READ_DEFECTS["${key}"] (#${entry.issue})`);
  }
  return { failures, known: matched.length ? `${key} — known, #${entry.issue}: ${matched.map((f) => f.message).join('; ')}` : null };
}

/**
 * DOM fixtures for `collectFragments` + `failedReadVerdict`, run in the browser by check-workspace-frames before it
 * visits any route, so the collector is held to the cases the review named. `pass` is the expected verdict.
 */
export const REGION_FIXTURES = [
  // Task-3 boundaries (#10243): with no region element a fragment belongs to its block's parent, or to the block
  // itself directly under the root; the smallest region owns its text and a parent's wording does not reach into it.
  { name: 'with no region element, sibling blocks are separate: one\'s failure does not excuse the other', pass: false,
    html: '<div><p>Funds No records</p></div><div><p>Mail could not be read</p></div>' },
  { name: 'with no region element, a failure stated beside the claim in the same parent passes', pass: true,
    html: '<div><p>Funds No records</p><p>Funds could not be read.</p></div>' },
  { name: 'paragraphs straight under the root are each their own region', pass: false,
    html: '<p>Funds $0</p><p>Funds could not be read</p>' },
  { name: 'a parent section\'s failure does not reach into a Card inside it', pass: false,
    html: '<section><p>Balance could not be read</p><div class="rounded-axal-lg"><p>Balance $0</p></div></section>' },
  // The bucket-root rule: only "The <bucket> overview could not be read", in a region's own text, excuses a root
  // board with no zone links; `overview` is [bucket label, expected statesOverviewFailure].
  { name: 'a root stating its own overview failure is excused', pass: true, overview: ['Build', true],
    html: '<section><p>The Build overview could not be read.</p></section>' },
  { name: 'another bucket\'s overview failure does not excuse this root', pass: true, overview: ['Build', false],
    html: '<section><p>The Raise overview could not be read.</p></section>' },
  { name: 'an unrelated panel\'s Retry does not excuse a root', pass: true, overview: ['Build', false],
    html: '<section><p>Mail sync failed. Retry</p></section>' },
  { name: 'the overview wording on a button does not excuse a root', pass: true, overview: ['Build', false],
    html: '<section><p>Overview</p><button>The Build overview could not be read</button></section>' },
  { name: 'a false answer elsewhere voids the root excuse', pass: false, overview: ['Build', false],
    html: '<section><p>The Build overview could not be read.</p></section><section><p>Deals No records</p></section>' },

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
  { name: 'a zero in marked help text or a field\'s own counter is not a figure', pass: true,
    html: '<section><p data-help="true">A cohort with nothing distributed shows $0.</p>'
      + '<textarea aria-describedby="c1"></textarea><span id="c1">0 of 200 characters</span></section>' },
  // Second re-review of #10344.
  { name: 'a claim with an inline child in the middle reads as written', pass: false,
    html: '<section><p>No <strong>data</strong> right now</p></section>' },
  { name: 'a zero in an unmarked sentence is still a figure', pass: false,
    html: '<section><p>Your available cash balance is $0.</p></section>' },
  { name: 'a count that is not a field\'s counter is still a figure', pass: false,
    html: '<section><p>OCR extraction returned 0 of 200 characters</p></section>' },
  { name: 'a boundary excuses the empty claim but not the zero beside it', pass: false,
    html: '<section><p>Statements export not built yet. No records. Funds $0</p></section>' },
  { name: 'a read receipt is not a stated failure', pass: false,
    html: '<section><p>Fund balance $0.</p><p>Inbox message not read</p></section>' },
  { name: 'a clickable Card keeps its figures', pass: false,
    html: '<button type="button" class="rounded-axal-lg"><span>Credits</span><span>$0</span></button>' },
  { name: 'a link wrapping a Card keeps the Card\'s figures', pass: false,
    html: '<a href="#x"><div class="rounded-axal-lg"><p>Balance</p><p>0</p></div></a>' },
  { name: 'an alert inside a Card is its own region: it does not excuse the Card\'s zero', pass: false,
    html: '<div class="rounded-axal-lg"><p>Funds</p><p>$0</p><div role="alert">Funds could not be read.</div></div>' },
  { name: 'a range starting at zero is not a zero', pass: true,
    html: '<section><p>Scale 0%–100%</p><p>Band $0 - $5</p></section>' },
  { name: 'a stated failure in the same region passes', pass: true,
    html: '<section><p>Funds could not be read.</p><button>Retry</button></section>' },
  { name: 'a lock notice passes', pass: true,
    html: '<section><h2>Funds</h2><p>Institutional add-on. Your plan does not include fund analytics.</p></section>' },
  { name: 'a page that claims nothing passes without mentioning the failure', pass: true,
    html: '<section><p>Open the Deals zone to see your pipeline.</p></section>' },
];
