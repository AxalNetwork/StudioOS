#!/usr/bin/env node
/**
 * A workspace route that crashes, renders nothing, or draws two headings or two
 * AI rails. Renders the built `docs/` in Chromium with `/api/*` stubbed, so it
 * sees what the source-reading suite cannot: it caught `/expertise/profile`
 * throwing into the error boundary on every visit. Needs a browser, so it is
 * not in `test:guards`: `ci.yml` job `visual` runs it, and `--fail-reads`, on
 * every PR's own build (#9038, D9038).
 *
 * Render every workspace route and MEASURE the frame, instead of reading the
 * source and believing it.
 *
 * WHY THIS EXISTS. The 1064-test frontend suite reads source as text — there
 * is no DOM in it (frontend/test/README.md) — so it cannot see a page that
 * throws on render. The layout pass proved that gap twice in one hour:
 *
 *   · `/expertise/profile` crashed into RouteErrorBoundary on EVERY visit and
 *     showed a red error card instead of the profile. `ProfileZone` reads
 *     `draft.display_name` and eleven siblings directly inside `<ZoneBody>`'s
 *     children, and React evaluates a component's children when the PARENT
 *     renders — before ZoneBody looks at `loading` to choose between a
 *     skeleton and them. So the null draft was dereferenced on the first
 *     render, always. A `loading` prop cannot guard an expression that is
 *     built before it is read, and no amount of source-reading saw it: the
 *     page's own tests passed, twice, across two PRs that touched it.
 *   · The four-profile frame contract — one crumb, one h1, one sub-line, one
 *     zone-pill row, one rail — was asserted from source for a week. Rendering
 *     it took a few minutes and answered it for all 115 routes.
 *
 * WHAT IT CHECKS, per route: the page renders at all (no crash, no blank), it
 * draws exactly one `<h1>` and at most one Worker AI rail, and where it uses
 * the shared shell, the shell's own `.main` padding is applied.
 *
 * WHAT IT DOES NOT CHECK, deliberately: whether the numbers on the page are
 * right. Every `/api/*` call is stubbed with an EMPTY answer of the correct
 * shape, because the point is the frame, not the data. Getting a shape wrong
 * manufactures a crash the real API would never cause — that happened while
 * writing this, on `/pipeline/analytics`, where a bare `[]` in place of
 * `{matrix: []}` produced a convincing false positive. Shapes here are copied
 * from each page's own 404 fallback for that reason.
 *
 * NOT IN `test:guards`: it needs a Chromium, and a check that cannot run must
 * not report success. `ci.yml` job `visual` carries the pinned one
 * (`PW_CHROMIUM_PATH`) and runs both modes after its build (#9038, D9038).
 * There, with `CI` set, a missing Playwright or a browser that does not launch
 * exits 1 (`scripts/lib/browserCheck.mjs`); only off CI does a missing
 * Playwright still print SKIPPED. By hand:
 *
 *     npm run build && node scripts/check-workspace-frames.mjs [role]
 */
import http from 'node:http';
import { register } from 'node:module';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, extname, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { browserPlan, launchFailure } from './lib/browserCheck.mjs';
import { failedReadVerdict, collectFragments, assembleRegions, ratchetKnown, REGION_FIXTURES } from './lib/failedReadVerdict.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DOCS = join(ROOT, 'docs');

let chromium = null;
try {
  ({ chromium } = await import(join(ROOT, 'frontend/node_modules/@playwright/test/index.mjs')));
} catch { /* reported by browserPlan below */ }
// #9038: PW_CHROMIUM_PATH first (ci.yml job `visual`), then the sandbox's pin; in CI nothing here may skip.
const plan = browserPlan({ env: process.env, exists: existsSync, playwright: !!chromium, name: 'check-workspace-frames' });
if (plan.action !== 'run') {
  (plan.action === 'fail' ? console.error : console.log)(plan.message);
  process.exit(plan.action === 'fail' ? 1 : 0);
}
const EXECUTABLE = plan.executablePath;

// #9038: the boards import `.jsx` (frontend/src/pages/advisor/advisory/kit.jsx), which plain node cannot load; the
// frontend suite's Oxc loader hook does, so the check runs as `node scripts/check-workspace-frames.mjs` again.
register(new URL('../frontend/test/_deck-loader-hook.mjs', import.meta.url));
const { bucketsFor, zonePath } = await import(join(ROOT, 'frontend/src/workspaces/shellConfig.js'));
const { boardFor } = await import(join(ROOT, 'frontend/src/workspaces/boards/index.js'));
const ARGS = process.argv.slice(2);

/**
 * `--fail-reads` answers a different question from the default run, and it is
 * the question this repository cares about most.
 *
 * The standing rule is that a failed read renders as a STATED failure — never
 * as emptiness, never as a skeleton that never resolves. "No records found" and
 * "we could not read your records" are different claims, and only one of them
 * is true when the server returned a 500. Until now that rule was only ever
 * asserted by reading source: a test can see that a component HAS an error
 * branch, but not that the branch is what a user actually ends up looking at.
 *
 * With every /api/* answered 500 (auth and the onboarding gate excepted, or
 * nothing under test renders at all), this reads what the page settles on and
 * fails any route that shows a skeleton or asserts emptiness as fact.
 */
const FAIL_READS = ARGS.includes('--fail-reads');
/**
 * `--dark` runs the same structural pass with the browser reporting a dark
 * colour scheme. It is opt-in because it doubles the page loads, and it earns
 * its place because a theme is a render-time fact: the source suite reads
 * `dark:` classes as text and cannot see a page that lays out differently, or
 * throws, under the other one. It asserts the SAME things — nothing about
 * contrast, which needs a different instrument and would report noise here.
 */
const DARK = ARGS.includes('--dark');
const ROLE_ARG = ARGS.find((a) => !a.startsWith('--'));
const ROLES = ROLE_ARG ? [ROLE_ARG] : ['founder', 'investor', 'advisor', 'partner'];

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.woff2': 'font/woff2', '.ico': 'image/x-icon', '.map': 'application/json' };

if (!existsSync(join(DOCS, 'index.html'))) {
  console.error('check-workspace-frames: docs/ has no index.html — run `npm run build` first.');
  process.exit(1);
}

/**
 * Every file docs/ actually contains, walked once and keyed by the URL path
 * that should serve it. The request never becomes a path — it becomes a Map
 * key — so there is no path to traverse.
 *
 * TWO GOES AT THIS, and the second is the one worth keeping. The first built
 * `join(DOCS, decodeURIComponent(req.url))` and read it, which is a genuine
 * traversal: `join` walks out of docs/ on a `..`, and decoding before joining
 * lets `%2e%2e%2f` do the same. Reproduced before fixing —
 * `/../../../../home/user/StudioOS/wrangler.toml` resolved to that file, and
 * it exists.
 *
 * The second added `resolve` plus a containment check, which is correct at
 * runtime — the traversals were provably contained — and CodeQL still flagged
 * it, because its dataflow does not recognise that shape as a sanitizer and
 * the tainted value still reached `existsSync`, `statSync` and `join`.
 *
 * Arguing with the scanner there would have been the wrong move. An allowlist
 * is simply better: the only paths that can ever be opened are ones this
 * process found on disk itself, a missing key falls back to the SPA shell
 * exactly as an unknown route did, and the property is obvious to a reader
 * rather than resting on `resolve` semantics. It costs one walk of ~1200
 * files at startup, which is nothing beside launching a browser.
 */
function indexDocs() {
  const files = new Map();
  const walk = (dir, prefix) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(join(dir, entry.name), `${prefix}${entry.name}/`);
      else files.set(`${prefix}${entry.name}`, join(dir, entry.name));
    }
  };
  walk(DOCS, '/');
  return files;
}

const ASSETS = indexDocs();
const SHELL = ASSETS.get('/index.html');

/** The file to serve for a request, by lookup — never by path construction. */
function fileFor(rawUrl) {
  let requested;
  try { requested = decodeURIComponent(rawUrl.split('?')[0]); } catch { return SHELL; }
  const direct = ASSETS.get(requested);
  if (direct) return direct;
  // A directory request serves its index.html, which is how the prerendered
  // routes (/login/, /pricing/) are laid out.
  const asDir = ASSETS.get(`${requested.replace(/\/$/, '')}/index.html`);
  // Everything else is a client route: the SPA shell answers it, exactly as
  // the Worker's assets binding does with not_found_handling.
  return asDir || SHELL;
}

// docs/ with an SPA fallback, which is what the Worker's assets binding does.
const server = http.createServer((req, res) => {
  const file = fileFor(req.url);
  res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream' });
  res.end(readFileSync(file));
});
await new Promise((r) => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch(EXECUTABLE ? { executablePath: EXECUTABLE } : {}).catch((error) => {
  const { message, code } = launchFailure('check-workspace-frames', error);
  console.error(message);
  server.close();
  process.exit(code);
});
const failures = [];
/**
 * #10243: routes the per-region rule found stating an answer they could not read, each with the issue that tracks its
 * fix. Their failed-read findings are reported, not failed, so main stays green while the pages are fixed; a listed
 * route that comes back clean fails until its entry is removed (`ratchetKnown`), so this list only shrinks. Never add
 * a route here to quiet a new finding: file it and fix the page.
 */
const KNOWN_FAILED_READ_DEFECTS = new Map([
  // Each entry lists the false answers the route is known to give, one per finding: the claim and the region's whole
  // text (case and spacing aside), or, for an empty claim only, a phrase it contains. A new zero in a known region
  // changes its text, and a finding no entry matches fails as usual; an entry no finding matches fails too, so it comes
  // off when the page is fixed (`ratchetKnown`).
  ['founder /grow/focus', { issue: 10339, findings: [{ claim: 'empty', text: 'No startup is available.' }] }],
  ['founder /grow/customers', { issue: 10339, findings: [{ claim: 'empty', text: 'No startup is available.' }] }],
  ['founder /grow/launch', { issue: 10339, findings: [{ claim: 'empty', text: 'No startup is available.' }] }],
  ['advisor /practice/sessions', { issue: 8677, findings: [
    { claim: 'zero', text: 'Booked 0 0 paid · no free intros booked' },
    { claim: 'zero', text: 'Open slots 0 after buffers and cap · 0 slots in the grid' },
    { claim: 'zero', text: 'Held unpaid 0 nothing is waiting on a payout account' },
  ] }],
  ['advisor /practice/earnings', { issue: 10345, findings: [
    // The Card's text starts with the month ("Note for December 2026"), so the empty claim is named by its phrase.
    { claim: 'empty', includes: 'No runs of this yet, so there is no average to quote.' },
  ] }],
  ['advisor /network/relationships', { issue: 10340, findings: [
    { claim: 'zero', text: 'Referrals you have made 0 submitted · 0 still in motion' },
  ] }],
  ['partner /network/relationships', { issue: 10341, findings: [
    { claim: 'zero', text: 'Contacts 0 across 0 organizations' },
    { claim: 'zero', text: 'Unassigned 0 no one at the firm owns these' },
    { claim: 'zero', text: 'Platform-sourced 0 read-only to the firm' },
  ] }],
  ['partner /network/introductions', { issue: 10342, findings: [
    { claim: 'zero', text: 'Made 0 outcome recorded' },
    { claim: 'zero', text: 'At a gate 0 cannot advance without consent' },
    { claim: 'zero', text: 'Declined 0 terminal, not re-asked' },
    { claim: 'zero', text: 'With economics 0 referral fee stated on the row' },
    { claim: 'empty', text: 'No introductions yet Complete your profile and values assessment so the matching engine can curate '
      + 'the right people for you — then check back, or search now.' },
  ] }],
]);
const knownSeen = [];

/**
 * How many data reads this page was refused, reset before each navigation.
 *
 * A route that made NO data call has no failed read to report, and asserting
 * otherwise is a false positive rather than a finding. That is not
 * hypothetical: the five investor `/funds*` routes render the "Institutional
 * add-on" entitlement notice for an account without fund access — a lock shown
 * BEFORE any call goes out — and the first version of this mode flagged all
 * five for "saying nothing about a read that failed". They were right and the
 * check was wrong.
 *
 * Counting is exact rather than a carve-out by route name, so a route that
 * starts making a call later is asserted from that moment without anyone
 * remembering to remove it from a list. Safe as a module-level counter because
 * the loop below visits one page at a time.
 */
let failedReads = 0;

/**
 * The app frame's own calls, which every route makes and no route owns.
 *
 * Counting these as "the page asked for data" is what made the first version
 * of the counter wrong. The five investor `/funds*` routes show the
 * "Institutional add-on" lock without reading anything — and were flagged
 * anyway, because the shell had meanwhile asked for the theme, the explainer
 * copy, the notification badge, the company memberships and the persona. Those
 * are the chrome's reads, not the page's, and a page cannot be asked to report
 * a failure in a call it never made.
 */
const SHELL_READ = /\/api\/(settings|notifications|personas|company\/memberships|auth|onboarding|client-error)/;

// #10243: the region collector and verdict, held to the review's DOM cases in this same browser before any route.
{
  const fixtureCtx = await browser.newContext();
  const fixturePage = await fixtureCtx.newPage();
  for (const fx of REGION_FIXTURES) {
    await fixturePage.setContent(`<main data-app-main>${fx.html}</main>`);
    const verdict = failedReadVerdict({ regions: assembleRegions(await fixturePage.evaluate(collectFragments, '[data-app-main]')) });
    if ((verdict.failures.length === 0) !== fx.pass) {
      failures.push(`region fixture "${fx.name}" — expected ${fx.pass ? 'pass' : 'fail'}, got ${verdict.failures.length ? verdict.failures.join('; ') : 'pass'}`);
    }
  }
  console.log(`  region fixtures: ${REGION_FIXTURES.length} judged`);
  await fixtureCtx.close();
}

for (const role of ROLES) {
  const user = { id: 9, email: 'frame-check@example.test', name: 'Frame Check',
    role, is_super_admin: 0, kyc_status: 'approved', plan: 'pro' };
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, colorScheme: DARK ? 'dark' : 'light' });
  // Nothing off-origin: with no egress the font requests hang and every wait
  // times out on them rather than on the app.
  await ctx.route('**/*', (route) =>
    (route.request().url().startsWith(base) ? route.fallback() : route.abort()));
  await ctx.route('**/api/**', async (route) => {
    const p = new URL(route.request().url()).pathname;
    // Auth and the onboarding gate answer normally even in failure mode: a
    // signed-out user is bounced to /login and an incomplete one to the
    // onboarding wizard, so failing those would test neither page.
    const gate = p.endsWith('/auth/me') || p.includes('/onboarding/progress');
    if (FAIL_READS && !gate) {
      if (!SHELL_READ.test(p)) failedReads += 1;
      return route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ detail: 'Internal server error' }),
      });
    }
    let body = [];
    if (p.endsWith('/auth/me')) body = user;
    // The onboarding gate redirects every route to /onboarding/<role> unless
    // this read reports a completion.
    else if (p.includes('/onboarding/progress')) body = { flow: role, completed_at: '2026-01-01T00:00:00Z' };
    else if (p.includes('/insights/heatmap')) body = { matrix: [], stages: [], totals_by_category: {}, total_needs: 0 };
    else if (p.includes('/insights/trends')) body = { months: [], series: [] };
    else if (p.includes('/insights/feed')) body = { items: [], sectors: [], geographies: [] };
    // #45 — the partner workspace's composite reads. Without these lines the
    // generic stub is a BARE `[]`, so `r.items` is undefined and the zone
    // renders whatever it does with no list — which is a state the real API
    // never produces. Stubbing the real envelope means the frame check proves
    // the EMPTY state paints, on purpose rather than by coincidence.
    else if (p.includes('/partner/pipeline/negotiations')) body = { items: [] };
    else if (p.includes('/partner/pipeline/retainers')) {
      body = { items: [], retainer_count: 0, mrr_cents: null, mrr_basis: null, mrr_note: null };
    } else if (p.includes('/partner/offers/visibility')) {
      body = {
        items: [], engagement_total: 0, unattributed_count: 0, unattributed_note: null,
        lead_ratio: null, lead_ratio_note: null,
      };
    } else if (p.includes('/partner/offers/attribution')) body = { items: [] };
    else if (p.includes('/partner/offers/proof')) {
      body = { items: [], published_count: 0, self_stated_count: 0 };
    } else if (p.includes('/partner/offers/fit-rules')) {
      body = { items: [], unstated_count: 0, enforcement: 'none', enforcement_note: null };
    }
    // The three investor Deals reads, for the reason the partner block above
    // gives — and they are here because this check FOUND them. `/deals/screening`
    // and `/deals/commit` reported "rendered nothing" against the bare `[]`, and
    // the diagnosis is the same one written above: `[]` is TRUTHY, so
    // `ScreeningZone`'s `deskReady` went true, `desk.scored` came back undefined,
    // and the zone rendered neither its loading state nor its empty state nor an
    // error — a shape the real API cannot produce. Stubbing the real envelopes
    // makes the check prove the EMPTY state paints on these two as well.
    else if (p.includes('/deals/screening')) {
      body = {
        scored: [], flags: [],
        rubric: { available: true, dimensions: [], editable: false, editable_reason: '' },
        red_flag_rules_available: false, red_flag_rules_reason: '',
      };
    } else if (p.includes('/deals/flow/passes')) {
      // D6148: Screening's Pass reasons reads the firm's own passes.
      body = { scope: 'firm', total: 0, buckets: [], items: [], next_round: { detected: false, reason: '' } };
    } else if (p.includes('/deals/pass-analytics')) {
      body = { total: 0, buckets: [], unrecorded: 0, unrecorded_note: null, reason: null, deals: [] };
    } else if (p.includes('/ic/commit-room')) {
      body = {
        decisions: { available: true, total: 0, by_status: {}, rows: [] },
        current: null,
        room: { available: false, reason: '' },
      };
    } else if (p.endsWith('/contacts/book')) {
      // #9038: the contact book's envelope (bookOf, services/linkedinCsvImport.ts). Found by this check's first CI
      // wiring: a bare `[]` has no `contacts`, so NetworkContacts threw on /network/relationships for three licences.
      body = { total: 0, page: 1, page_size: 50, contacts: [] };
    } else if (p.endsWith('/research/fund-directory')) {
      // #9038: the fund directory's empty page (listDirectory, services/researchFundDirectory.ts), for the reason the
      // book above gives: against a bare `[]` founder /research/funds threw on `.map` into the error boundary.
      const facet = [];
      body = {
        items: [], total: 0, limit: 50, offset: 0, sort: 'name', size_currency: 'USD', size_currencies: [], kind: null,
        size_basis: '', coverage: { total: 0, as_of: null, fields: {}, kinds: [] }, sources: [], removed_sources: [],
        facets: { hq_country: facet, focus: facet, vintage: facet, size_band: facet, size_not_comparable: 0, eif: facet, eifo: facet, kind: facet },
        facets_unmapped: { hq_country: 0, focus: 0 }, facets_basis: '', source: null, source_boundary: '',
      };
    } else if (p.endsWith('/research/funds')) {
      // #9038: the saved-funds page (GET /research/funds, routes/research.ts), empty: no fund saved.
      body = {
        items: [], total: 0, limit: 50, offset: 0, q: '', sort: 'updated', filter: 'all', identity: 'all', counts_scope: 'all_saved',
        saved_count: 0, researched_count: 0, right_stage_count: 0, warm_path_count: 0, passed_count: 0, passed_without_reason: 0,
        linked_count: 0, own_count: 0, legacy_count: 0, cheque_overlap_count: null, cheque_overlap_note: null, raise_target_cents: null,
        allocation_count: 0, allocation_set_count: 0, allocation_currency: 'USD', catalogue_links: [],
      };
    } else if (/\/(summary|overview|analytics|profile|me|progress|status)$/.test(p)) body = {};
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });
  await ctx.addInitScript((u) => {
    localStorage.setItem('user', JSON.stringify(u));
    localStorage.setItem('token', 'frame-check');
  }, user);

  /**
   * THE ROUTE LIST CARRIES WHAT EACH ROUTE SHOULD SAY IT IS, which is the C12
   * addition and the reason it is built from `bucketsFor` rather than
   * `allZoneRoutes`.
   *
   * FIXED SINCE THIS WAS WRITTEN, AND THE NOTE STAYS AS THE REASON FOR THE
   * PAIRING. It used to read: `zoneForPath` ends `|| bucket.zones[0]` and
   * `App.jsx` registers all eight `/research/*` paths for all five roles while
   * `RESEARCH_ZONES` gives each role only four or five, so a licence at a
   * `/research/*` path its own shell does not list silently got the FIRST zone
   * — a partner at `/research/companies` reading "Research ‹ Ask" under a
   * `/companies` URL, rendering cleanly and passing every check above it.
   *
   * Both halves of that are now closed: the guards admit only roles whose shell
   * has the zone, and `zoneForPath` answers null for an unmatched slug instead
   * of a neighbour. `frontend/test/route_role_zone_contract.test.mjs` holds both
   * and needs no browser, which matters — this check builds its list from
   * `bucketsFor`, so it never navigates a role to a foreign path and therefore
   * never could have caught the thing this paragraph described.
   *
   * Pairing each path with the label its own shell declares is what makes that
   * visible: the crumb and the h1 must name the zone that was asked for.
   */
  const routes = [
    ...bucketsFor(role).map((b) => ({ path: b.prefix, root: b })),
    ...bucketsFor(role).flatMap((b) => b.zones.map((z) => ({ path: zonePath(b, z), zone: z }))),
  ];
  let clean = 0;
  for (const { path, zone, root } of routes) {
    const page = await ctx.newPage();
    failedReads = 0;
    const thrown = [];
    page.on('pageerror', (e) => thrown.push(String(e).split('\n')[0].slice(0, 120)));
    try {
      await page.goto(base + path, { waitUntil: 'domcontentloaded', timeout: 15000 });
      // Wait for the app to have PAINTED something, not for a fixed sleep. A
      // flat 500ms reported founder `/build` as blank — it is simply a heavier
      // desk that had not finished mounting — which is a false positive of
      // exactly the kind that makes a check worth ignoring. A route that
      // genuinely renders nothing still fails, one timeout later.
      await page.waitForFunction(
        () => (document.querySelector('[data-app-main]')?.innerText || '').trim().length > 0,
        null, { timeout: 8000 },
      ).catch(() => {});
      // A failed read has a retry and an error card to get through; the
      // healthy path only needs the paint it already waited for.
      await page.waitForTimeout(FAIL_READS ? 2500 : 250);
      const m = await page.evaluate(() => {
        const main = document.querySelector('[data-app-main]');
        // #9038: the shell's own padded body is the child of RailFrame's `.fwr-frame-main` that holds the crumb
        // (WorkspaceShell's `<div className="p-5">`). `.min-w-0.flex-1` named the column before RailFrame (D556)
        // and since matched whatever page content first carried those classes, so it measured the wrong element.
        const crumbRow = main?.querySelector('[data-testid="link-workspace-crumb"]')?.parentElement || null;
        const shellBody = crumbRow?.closest('.fwr-frame-main > div') || null;
        const text = (main?.innerText || '').replace(/\s+/g, ' ').trim();
        return {
          h1: main?.querySelectorAll('h1').length ?? 0,
          rails: main?.querySelectorAll('.fwr, [data-testid$="worker-rail"]').length ?? 0,
          shellPad: shellBody ? getComputedStyle(shellBody).paddingTop : null,
          len: text.length,
          // A spinner still up after the read has failed is the "skeletons
          // forever" report; `aria-busy` is what the shared ZoneBody sets.
          skeletons: main?.querySelectorAll('[aria-busy="true"], .animate-pulse, .fn-rel-loading').length ?? 0,
          // The crumb's bold half and the heading, for the identity check. The
          // crumb is `<bucket link> ‹ <b>zone</b>`; the bold element is the only
          // one in it, so it is read from the crumb row rather than the page.
          //
          // #9038: the crumb is `<bucket> ‹ <zone>` and, where a page passes its own title, `<bucket> ‹ <zone link> ‹
          // <b>title</b>` (WorkspaceShell's crumbTitle, D6160). The zone is therefore the SECOND named item, a `<b>` or
          // a link, never "the bold one": reading the bold one compared a page's own title with the zone label.
          crumbZone: ([...(crumbRow?.children || [])].filter((el) => el.getAttribute('aria-hidden') !== 'true')[1]?.innerText || '').trim(),
          h1Text: (main?.querySelector('h1')?.innerText || '').trim(),
          // A bucket root must offer a way into its own bucket, whether it drew
          // a board or the overview grid. `BucketBoard` returns null for an
          // empty board and nothing downstream catches that.
          zoneLinks: [...(main?.querySelectorAll('a[href]') || [])]
            .map((a) => new URL(a.href).pathname),
          // #10243: the entitlement lock drawn instead of the bucket (FundLocked), found by its own element, not by
          // wording: "Explore the Calendar add-on catalog." on some card is not a lock.
          locked: !!document.querySelector('[data-testid="investor-fund-locked"]'),
          // The body must never scroll sideways. Measured on the document,
          // because a wide table is supposed to scroll inside its own box.
          overflowsX: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
        };
      });
      // #10243: each region's own text (scripts/lib/failedReadVerdict.mjs `collectFragments`), judged per region, so a
      // "Retry" in one panel, a button or a preview can no longer excuse "No records" or "$0" in another.
      const reads = failedReadVerdict({
        regions: assembleRegions(await page.evaluate(collectFragments, '[data-app-main]')), skeletons: m.skeletons,
      });
      // #9038's founder no-venture notice ("There is no venture to show yet."), like the lock above, is a complete,
      // stated answer drawn instead of the bucket.
      m.noVenture = reads.noVenture;
      const bad = [];
      if (thrown.length) bad.push(`threw: ${thrown[0]}`);
      else if (!m.len) bad.push('rendered nothing');
      // >1 is the doubling bug. 0 is legitimate on an entitlement notice.
      if (m.h1 > 1) bad.push(`${m.h1} h1s`);
      if (m.rails > 1) bad.push(`${m.rails} rails`);
      // Only where the shared shell is actually the frame — several routes
      // draw their own canvas instead, correctly, and have no shell column.
      if (m.shellPad && m.shellPad === '0px') bad.push('shell renders with no padding');
      if (m.overflowsX) bad.push('the page scrolls sideways');
      // C12 — the zone that rendered must be the zone that was asked for.
      // Compared case-insensitively: several zone labels are uppercased in CSS,
      // and `text-transform` reaches `innerText`, so a case-sensitive check
      // reports a false mismatch on exactly the labels it is watching.
      //
      // THE CRUMB, AND DELIBERATELY NOT THE h1. The first version fell back to
      // the heading where no crumb was drawn, and reported fourteen routes that
      // were all correct: `WorkspaceShell` renders `{title || zone?.label}`, so
      // a page that passes its own title gets it, and "This week · Sep 7–Sep 13"
      // and "Raise war-room" are better headings than the pill they sit under.
      // The zone label is the pill's word, not the page's — only the crumb
      // promises to be it, so only the crumb can be held to it.
      if (zone && m.crumbZone && m.crumbZone.toLowerCase() !== zone.label.toLowerCase()) {
        bad.push(`crumb says "${m.crumbZone}", route asked for "${zone.label}"`);
      }
      // C1/C3 — a bucket root leads somewhere. A registered board draws its
      // sections and an unregistered one falls through to the overview grid;
      // either way every root must link into its own zones, and a root that
      // links to none of them has rendered a shell with no board and no grid.
      //
      // A STATED BOUNDARY IS A COMPLETE ANSWER, and leaving that out reported
      // investor `/funds` — which is right, and which this file already
      // documents for the `--fail-reads` counter a few lines down: an account
      // without `hasInvestorTier(user, 'institutional')` gets the "Institutional
      // add-on" lock instead of the bucket, and a locked bucket has no zones to
      // offer. Detected from what the page says rather than from a list of route
      // names, so a bucket that gains a lock later is exempt without anyone
      // remembering to add it.
      // #9038: a bucket that declares no zones (founder `/validate`, `zones: []`) has nothing of its own to link to.
      // Under --fail-reads, a root whose own read was refused and that SAYS so ("The Build overview could not be
      // read. This is not a claim that nothing is recorded." with Retry) has given the answer that mode demands:
      // it cannot draw a board it could not read. The default run still holds every root to its links.
      // #10243: only when no region gives a false answer and a region says THIS bucket's own overview could not be
      // read ("The Build overview could not be read") — not a "Retry" anywhere, nor "Build market feed could not be
      // read", which is some other read failing and no reason for a board without links.
      const statedFailedRead = FAIL_READS && failedReads > 0 && !m.skeletons && !!root && reads.statesOverviewFailure(root.label);
      if (root && root.zones.length && !m.locked && !m.noVenture && !statedFailedRead) {
        const own = new Set(root.zones.map((z) => zonePath(root, z)));
        if (!m.zoneLinks.some((href) => own.has(href))) {
          const shape = boardFor(role, root.prefix, {}) ? 'board' : 'overview grid';
          bad.push(`bucket root links to none of its own zones (expected a ${shape})`);
        }
      }
      // #10243: a listed known defect is held to its ratchet on every --fail-reads run, even one where the route made
      // no read: a page that dropped its read and with it the false answer must come off the list.
      const listed = KNOWN_FAILED_READ_DEFECTS.has(`${role} ${path}`);
      if (FAIL_READS && (failedReads > 0 || listed)) {
        // This page asked for data and was refused. The rule is that it must
        // not dress that up as an answer — so a spinner still spinning, or a
        // claim that there are no records, or a zero, is the failure (#10243:
        // judged per region by scripts/lib/failedReadVerdict.mjs).
        //
        // IT IS NOT REQUIRED TO MENTION THE FAILURE, and an earlier version of
        // this that demanded it was wrong twice over. Investor `/funds` fires
        // `/api/funds/analytics` and then renders the "Institutional add-on"
        // notice — which comes from the `fundUnlocked` entitlement flag, not
        // from that call — so the lock is a complete and true answer whether
        // or not the analytics read succeeded. A page that answers with a
        // stated boundary owes no report about a call it made speculatively.
        // Asserting more than the rule says produces findings that are only
        // ever noise, and a check people learn to ignore checks nothing.
        // A skeleton still spinning is never a known defect; only the named false answers pass through the ratchet.
        if (failedReads > 0) bad.push(...reads.skeletonFailures);
        const r = ratchetKnown(`${role} ${path}`, failedReads > 0 ? reads.findings : [], KNOWN_FAILED_READ_DEFECTS);
        if (r.known) knownSeen.push(r.known);
        bad.push(...r.failures);
      }
      if (bad.length) failures.push(`${role} ${path} — ${bad.join('; ')}`);
      else clean += 1;
    } catch (e) {
      failures.push(`${role} ${path} — ${String(e).split('\n')[0].slice(0, 110)}`);
    }
    await page.close();
  }
  console.log(`  ${role}: ${clean}/${routes.length} routes clean`);
  await ctx.close();
}

// #10243: one recovery case. A refused read must not only be stated, it must be RECOVERABLE: investor Network reads
// the intro-credit balance with the propositions; the first read answers 500 and the "Refresh credits" retry answers
// 200 with a seeded balance, and the stated failure must give way to that balance. Run with --fail-reads only.
if (FAIL_READS && (!ROLE_ARG || ROLE_ARG === 'investor')) {
  const RECOVERY_PATH = '/network';
  const SEEDED = 7;
  const user = { id: 9, email: 'frame-check@example.test', name: 'Frame Check',
    role: 'investor', is_super_admin: 0, kyc_status: 'approved', plan: 'pro' };
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await ctx.route('**/*', (route) =>
    (route.request().url().startsWith(base) ? route.fallback() : route.abort()));
  let balanceReads = 0;
  let retryReads = 0;
  // Only a read the Retry click itself started may succeed. A read made after the click by anything else (a poll, an
  // automatic re-read) still gets the 500, so a no-op Retry cannot be rescued by it: the page tags every fetch made
  // while the click on Retry is being handled (below), and only a tagged read after the click is answered 200.
  let retryPressed = false;
  await ctx.route('**/api/**', (route) => {
    const p = new URL(route.request().url()).pathname;
    const json = (status, body) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (p.endsWith('/auth/me')) return json(200, user);
    if (p.includes('/onboarding/progress')) return json(200, { flow: 'investor', completed_at: '2026-01-01T00:00:00Z' });
    if (p.endsWith('/introductions/propositions')) {
      balanceReads += 1;
      const fromRetry = retryPressed && route.request().headers()['x-frame-check-retry'] === '1';
      if (fromRetry) retryReads += 1;
      return !fromRetry
        ? json(500, { detail: 'Internal server error' })
        : json(200, { propositions: [], credits: { balance: SEEDED } });
    }
    return json(500, { detail: 'Internal server error' });
  });
  await ctx.addInitScript((u) => {
    localStorage.setItem('user', JSON.stringify(u));
    localStorage.setItem('token', 'frame-check');
  }, user);
  // A capture listener runs before React's own handler; the flag lasts until the click's handlers and the promise
  // jobs they queue have run, so a fetch the Retry handler starts carries the tag and a timer's fetch never does.
  await ctx.addInitScript(() => {
    let inRetryClick = false;
    document.addEventListener('click', (event) => {
      if (event.target instanceof Element && event.target.closest('[data-testid="intro-credit-retry"]')) {
        inRetryClick = true;
        setTimeout(() => { inRetryClick = false; }, 0);
      }
    }, true);
    const original = window.fetch;
    window.fetch = function tagged(input, init) {
      if (!inRetryClick) return original.call(this, input, init);
      const headers = new Headers((init && init.headers) || (input instanceof Request ? input.headers : undefined));
      headers.set('x-frame-check-retry', '1');
      return original.call(this, input, { ...(init || {}), headers });
    };
  });
  const page = await ctx.newPage();
  const summary = page.locator('[data-testid="intro-credit-summary"]');
  const bad = [];
  try {
    await page.goto(base + RECOVERY_PATH, { waitUntil: 'domcontentloaded' });
    await summary.waitFor({ timeout: 15000 });
    await page.waitForFunction(() => /Could not be read/.test(
      document.querySelector('[data-testid="intro-credit-summary"]')?.innerText || ''), null, { timeout: 10000 })
      .catch(() => bad.push('the first, refused read is not stated as "Could not be read"'));
    const before = (await summary.innerText()).replace(/\s+/g, ' ').trim();
    const readsBefore = balanceReads;
    if (!/Could not be read/.test(before)) bad.push(`just before Retry the balance is not stated as unreadable ("${before}")`);
    if (/\b0 credits?\b/.test(before)) bad.push(`the refused read shows a zero balance ("${before}")`);
    retryPressed = true;
    await page.locator('[data-testid="intro-credit-retry"]').click();
    const label = summary.locator('strong').first();
    await page.waitForFunction((n) => (document.querySelector('[data-testid="intro-credit-summary"] strong')?.innerText || '')
      .trim() === `${n} credits available`, SEEDED, { timeout: 10000 }).catch(() => {});
    const shown = (await label.innerText()).trim();
    const after = (await summary.innerText()).replace(/\s+/g, ' ').trim();
    if (shown !== `${SEEDED} credits available`) bad.push(`the retry did not show exactly the seeded balance ("${shown}")`);
    if (/Could not be read/.test(after)) bad.push(`the unavailable state is still up after the retry succeeded ("${after}")`);
    if (balanceReads <= readsBefore) bad.push(`Retry made no new read (${readsBefore} before, ${balanceReads} after)`);
    if (retryReads < 1) bad.push('no read was started by the Retry click itself');
    console.log(`  recovery: investor ${RECOVERY_PATH} — "${before}" → "${after}" after ${balanceReads} read(s)`);
  } catch (e) {
    bad.push(String(e).split('\n')[0].slice(0, 160));
  }
  if (bad.length) failures.push(`recovery investor ${RECOVERY_PATH} — ${bad.join('; ')}`);
  await ctx.close();
}

await browser.close();
server.close();

if (knownSeen.length) {
  console.log(`\n${knownSeen.length} known failed-read defect(s), tracked and not failing this run:`);
  for (const k of knownSeen) console.log(`  · ${k}`);
}
if (failures.length) {
  console.error(`\ncheck-workspace-frames${FAIL_READS ? ' --fail-reads' : ''}: ${failures.length} route(s) failed.\n`);
  for (const f of failures) console.error(`  ✗ ${f}`);
  process.exit(1);
}
console.log(FAIL_READS
  ? '✓ check-workspace-frames --fail-reads: no workspace route shows a skeleton, an empty claim or a zero for a read that failed '
    + '(known defects listed above), and a refused balance recovers on Retry.'
  : `✓ check-workspace-frames${DARK ? ' --dark' : ''}: every workspace route renders, holds the frame, names its own zone and fits.`);
