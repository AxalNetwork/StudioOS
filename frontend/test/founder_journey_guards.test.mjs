/**
 * Founder-journey guards — pins the wiring the friction audit fixed or
 * verified, so none of it silently regresses:
 *
 *   1. Assistant deep-links resolve. The worker's FEATURE_CATALOG is what the
 *      AI assistant speaks to users as navigation; seven of its URLs had gone
 *      stale after route renames (/legal/cofounder-agreement, /discovery, …)
 *      and the assistant was linking founders into 404s. Every catalog URL's
 *      pathname must be a registered SPA route.
 *   2. The founder-wizard handoff survives. The one onboarding_progress row
 *      per user is consumed by the signup chatbot; the ONLY thing that makes
 *      the founder wizard reachable afterwards is admin_exploring's reset of
 *      that row (flow → assigned role, completed_at → NULL) at role
 *      assignment. Losing that reset silently orphans the whole wizard —
 *      and with it the onboarding→project projection and portal prefill.
 *   3. No unenforceable signup promises. The founder lane used to pledge
 *      "we'll score your venture within 72 hours" — nothing enforced any
 *      SLA, and scoring is self-serve. Marketing copy must not promise
 *      timed outcomes the system doesn't implement.
 *   4. Review is not dead time for founders. The exploring holding screen
 *      must keep offering the founder lane its real next step (the Spin-Out
 *      Lab application).
 *   5. /studio leads its modules with the venture. The founder home's first
 *      card is the venture next step. (This guard used to check that the
 *      retired "Welcome back" page drew VentureNextStep above ProfileFitSection;
 *      the live home follows canvas 69dc42f3, profile band then modules — D323.)
 *
 * Run with:
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/founder_journey_guards.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repo = (rel) => readFileSync(resolve(__dirname, '../..', rel), 'utf8');
const fe = (rel) => readFileSync(resolve(__dirname, '..', rel), 'utf8');

test('every assistant FEATURE_CATALOG deep-link resolves to a registered SPA route', () => {
  const catalog = repo('cloudflare-worker/src/routes/assistant.ts');
  const app = fe('src/App.jsx');
  const urls = [...catalog.matchAll(/url:\s*'([^']+)'/g)].map((m) => m[1]);
  assert.ok(urls.length >= 15, `catalog looks truncated (${urls.length} urls)`);
  const routes = new Set([...app.matchAll(/path="([^"]+)"/g)].map((m) => m[1]));
  // A cycle module page (`/validate/customer-research`, #2335) is served by a
  // `:slug` route, so a pattern route counts when its fixed segments match.
  const patterns = [...routes].filter((r) => r.includes('/:')).map((r) => r.split('/'));
  const fits = (segs, path) => { const p = path.split('/'); return p.length === segs.length && segs.every((s, i) => s.startsWith(':') ? p[i] !== '' : s === p[i]); };
  for (const u of urls) {
    const pathname = u.split('?')[0];
    assert.ok(
      routes.has(pathname) || patterns.some((segs) => fits(segs, pathname)),
      `assistant deep-link "${u}" has no registered route — the assistant would send users to a 404`,
    );
  }
});

test('assigning founder/investor resets the onboarding row so the wizard can fire', () => {
  const src = repo('cloudflare-worker/src/routes/admin_exploring.ts');
  // The mechanics that make /onboarding/founder reachable at all: the chat
  // flow already completed the single per-user row, so App.jsx's wizard gate
  // (`!onboardingComplete && flow === role`) only fires if assignment rewrites
  // the row. Assert the reset's two load-bearing halves.
  // D10629: both admin paths write it through `openRoleSetup`.
  assert.match(src, /await c\.env\.DB\.batch\(openRoleSetup\(c\.env, target\.id, role\)\)/, 'assign-role no longer reopens the role\'s setup');
  const opened = repo('cloudflare-worker/src/services/onboardingDrafts.ts').split('export function openRoleSetup(')[1].split('\n}\n')[0];
  assert.match(opened, /flow = excluded\.flow/, 'assign-role no longer rewrites onboarding_progress.flow');
  assert.match(opened, /completed_at = NULL/, 'assign-role no longer clears completed_at — the wizard gate can never fire');
});

test('the founder signup lane promises nothing the system does not enforce', () => {
  // #4651: the lane copy lives in registerCopy.js now; both files are held.
  for (const f of ['src/pages/RegisterPage.jsx', 'src/lib/registerCopy.js']) {
    assert.ok(
      !/72[\s-]?hours?/i.test(fe(f)),
      `${f} re-promises a 72-hour SLA — nothing in the codebase enforces one`,
    );
  }
  // #6983 (X1): the founder heading is "Create your founder account" now; the guard still reads that file.
  assert.match(fe('src/lib/registerCopy.js'), /Create your founder account/, 'the guard reads the file the founder copy is in');
});

test('the exploring holding screen offers the founder lane its real next step', () => {
  const src = fe('src/pages/ExploringDashboard.jsx');
  assert.ok(src.includes("'/spinout-lab'") || src.includes('"/spinout-lab"'),
    'founder-lane CTA to the Spin-Out Lab application is gone — review becomes pure dead time again');
  assert.ok(src.includes('exploring-lane-cta'), 'lane CTA testid missing');
});

test('/studio keeps the retired checklist shortcuts off the page', () => {
  const src = fe('src/pages/founder/FounderStudioBody.jsx');
  assert.doesNotMatch(src, /link-founder-continue|Continue where you left off/);
  assert.ok(!fe('src/pages/Dashboard.jsx').includes('VentureNextStep'), 'the retired strip is mounted again');
});
