// D9114 (#9114): an admin in their own view who opens /spinout-lab/investor-workspace used to get an empty main
// area, because investorWorkspace() returns its `component` (here `null`) for anyone whose effective role is not
// investor. The admin now gets the standalone LP workspace, whose Admin preview strip links to the fund admin console.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8');
const page = readFileSync(new URL('../src/pages/SpinoutLabLpWorkspacePage.jsx', import.meta.url), 'utf8');
const investorPage = readFileSync(new URL('../src/pages/investor/InvestorWorkspacePage.jsx', import.meta.url), 'utf8');

function routeLine(path) {
  const line = app.split('\n').find((l) => l.includes(`<Route path="${path}"`));
  assert.ok(line, `no route for ${path}`);
  return line;
}

test('an admin in their own view gets the standalone LP workspace, not null', () => {
  const line = routeLine('/spinout-lab/investor-workspace');
  assert.match(line, /guard\(\['admin', 'investor'\],/, 'the guard list stays admin and investor');
  // The admin branch: gated on 'admin' exactly (a licence-admitted non-investor keeps today's branch),
  // drawing the page standalone (no `embedded`), so it carries its own header and standing chip.
  assert.match(line, /effectiveRole === 'admin' \? <SpinoutLabLpWorkspacePage \/> :/);
  assert.doesNotMatch(line, /effectiveRole !== 'investor' \? <SpinoutLabLpWorkspacePage/, 'the admin gate is admin, not "not investor"');
  assert.doesNotMatch(line, /<SpinoutLabLpWorkspacePage[^>]*embedded/, 'the admin page is standalone, not embedded');
  // Through the already-imported InvestorWorkspacePage module: App.jsx's import specifiers are frozen (D5615).
  assert.match(app, /const SpinoutLabLpWorkspacePage = lazy\(\(\) => import\('\.\/pages\/investor\/InvestorWorkspacePage'\)\.then\(\(m\) => \(\{ default: m\.SpinoutLabLpWorkspacePage \}\)\)\);/);
  assert.match(investorPage, /^export \{ SpinoutLabLpWorkspacePage \};$/m);
});

test('the investor branch still goes through investorWorkspace exactly as before', () => {
  const line = routeLine('/spinout-lab/investor-workspace');
  assert.match(line, /: investorWorkspace\('axal-vc-fund', null\)\)\}/);
});

test('the Admin preview strip is admin-only and links to the fund admin LPs tab', () => {
  const start = page.indexOf('{/* admin preview — inert, admin-only */}');
  assert.ok(start > 0, 'the strip comment is present');
  const strip = page.slice(start, page.indexOf('\n      )}\n', start));
  assert.match(strip, /\{isAdmin && \(/, 'the strip is gated by isAdmin');
  assert.match(strip, /Admin preview/);
  assert.match(strip, /<Link\s+to="\/admin\/fund-admin\/lps"[\s\S]*?min-h-\[44px\][\s\S]*?>\s*Open fund admin\s*<\/Link>/);
  assert.match(page, /import \{ Link, useLocation \} from 'react-router-dom';/);
});

test('the standalone arm still draws the header and the viewer\'s own standing chip', () => {
  const standalone = page.slice(page.indexOf('if (embedded) {'));
  assert.match(standalone, /<WorkspaceHeader[\s\S]*?title="Spin-Out Lab &middot; LP &amp; Investor Workspace"/);
  assert.match(standalone, /\{!loading && !err && \([\s\S]*?data-testid="lp-standing"[\s\S]*?\{user\.name\}/);
  assert.match(standalone, /\{loading \? <LpSkeleton \/> : body\}/);
});

// D9442 (#9442): RoleGuard admits a member whose held licences include Investor (D4473) although their role is not
// investor; investorWorkspace() returns its `null` component for them, so they got a blank main area.
test('a member admitted by an Investor licence gets the investor shell, not null', () => {
  const line = routeLine('/spinout-lab/investor-workspace');
  // Their branch sits between the admin and the investor branches, gated on the licence for a non-investor role.
  assert.match(line, /effectiveRole === 'admin' \? <SpinoutLabLpWorkspacePage \/> : effectiveRole !== 'investor' && holds\('investor'\) \? <InvestorWorkspacePage page="axal-vc-fund" \/> : investorWorkspace\('axal-vc-fund', null\)\)\}/);
  // No children: InvestorWorkspacePage's body draws the embedded workspace for 'axal-vc-fund' only when it has none.
  assert.doesNotMatch(line, /<InvestorWorkspacePage page="axal-vc-fund"[^/]*>[^<]*</);
  assert.match(investorPage, /if \(children\) return children;\n\s*if \(page === 'axal-vc-fund'\) return <SpinoutLabLpWorkspacePage embedded \/>;/);
  // Every branch the guard can reach draws something: the last branch is reached only by a real investor.
  assert.doesNotMatch(line, /: null\)/);
});
