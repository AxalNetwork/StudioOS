// D9442 (#9442): /spinout-lab/investor-workspace drew an empty main area for a member the guard admits by an
// Investor licence (a founder who also holds Investor): their effective role is not investor, so
// investorWorkspace() returned its `null`. These tests run the route's own element expression, read from
// App.jsx, for every session the guard admits, and pin which page each one gets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolveActiveRole, resolveHeldLicences } from '../src/lib/activeRole.js';

const app = readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8');
const line = app.split('\n').find((l) => l.includes('<Route path="/spinout-lab/investor-workspace"'));
const GUARD = "guard(['admin', 'investor'], ";

// The element expression, with each self-closing JSX tag turned into a { tag, props } value, so it runs as plain JS.
function elementFn() {
  assert.ok(line, 'no route for /spinout-lab/investor-workspace');
  const start = line.indexOf(GUARD);
  assert.ok(start > 0, 'the guard list stays admin and investor');
  const expr = line.slice(start + GUARD.length, line.lastIndexOf(')} />'))
    .replace(/<(\w+)((?:\s+\w+="[^"]*")*)\s*\/>/g, (_, tag, attrs) => {
      const props = Object.fromEntries([...attrs.matchAll(/(\w+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
      return `({ tag: ${JSON.stringify(tag)}, props: ${JSON.stringify(props)} })`;
    });
  assert.doesNotMatch(expr, /</, `the element has JSX this test cannot read: ${expr}`);
  return new Function('effectiveRole', 'holds', 'investorWorkspace', `return (${expr});`);
}

// App.jsx's investorWorkspace(), as it is today: the shell for an investor, the bare component otherwise.
function investorWorkspaceFor(effectiveRole) {
  return (page, component) => (effectiveRole === 'investor' ? { tag: 'InvestorWorkspacePage', props: { page }, child: component } : component);
}

function render(session) {
  const effectiveRole = resolveActiveRole(session);
  const held = resolveHeldLicences(session);
  return elementFn()(effectiveRole, (l) => held.includes(l), investorWorkspaceFor(effectiveRole));
}

// RoleGuard's rule (App.jsx, D4473): the role browsed as, or any licence held, is in the list.
function admitted(session, allowed = ['admin', 'investor']) {
  const role = session.isImpersonating ? session.user?.role
    : ((session.realUser || session.user)?.role === 'admin' ? session.viewMode : session.user?.role);
  return allowed.includes(role) || resolveHeldLicences(session).some((l) => allowed.includes(l));
}

const ROLES = ['founder', 'advisor', 'partner', 'investor', 'exploring'];
function* sessions() {
  for (const viewMode of ['admin', ...ROLES]) yield { name: `admin as ${viewMode}`, user: { role: 'admin' }, viewMode };
  for (const role of ROLES) {
    for (const extra of [[], ...ROLES.filter((r) => r !== role).map((r) => [r])]) {
      const user = { role, licences: [role, ...extra] };
      yield { name: `${role} holding [${user.licences}]`, user };
      yield { name: `support session as ${role} holding [${user.licences}]`, user, realUser: { role: 'admin' }, isImpersonating: true, viewMode: 'admin' };
    }
  }
}

test('no session the guard admits gets a null (blank) main area', () => {
  let n = 0;
  for (const s of sessions()) {
    if (!admitted(s)) continue;
    n += 1;
    const el = render(s);
    assert.ok(el, `${s.name}: the route rendered nothing`);
  }
  assert.ok(n >= 20, `expected many admitted sessions, got ${n}`);
});

test('a founder holding the Investor licence gets the investor shell on the Axal VC Fund page', () => {
  const el = render({ user: { role: 'founder', licences: ['founder', 'investor'] } });
  assert.deepEqual(el, { tag: 'InvestorWorkspacePage', props: { page: 'axal-vc-fund' } });
  // A support session of the same member sees what the member sees.
  assert.deepEqual(render({ user: { role: 'founder', licences: ['founder', 'investor'] }, realUser: { role: 'admin' }, isImpersonating: true }), el);
});

test('an admin, an admin viewing as Investor and a real investor each see what they saw before', () => {
  assert.deepEqual(render({ user: { role: 'admin' }, viewMode: 'admin' }), { tag: 'SpinoutLabLpWorkspacePage', props: {} });
  const investorView = { tag: 'InvestorWorkspacePage', props: { page: 'axal-vc-fund' }, child: null };
  assert.deepEqual(render({ user: { role: 'admin' }, viewMode: 'investor' }), investorView);
  assert.deepEqual(render({ user: { role: 'investor', licences: ['investor'] } }), investorView);
  assert.deepEqual(render({ user: { role: 'investor', licences: ['investor', 'founder'] } }), investorView);
  assert.deepEqual(render({ user: { role: 'investor' }, realUser: { role: 'admin' }, isImpersonating: true }), investorView);
});

test('a founder without the Investor licence is still refused by the guard', () => {
  assert.equal(admitted({ user: { role: 'founder', licences: ['founder'] } }), false);
  assert.equal(admitted({ user: { role: 'admin' }, viewMode: 'founder' }), false);
});

test('the licence branch uses the already-imported InvestorWorkspacePage (App.jsx imports are frozen, D5615)', () => {
  assert.match(line, /effectiveRole !== 'investor' && holds\('investor'\) \? <InvestorWorkspacePage page="axal-vc-fund" \/> :/);
  assert.match(app, /^const InvestorWorkspacePage = lazy\(\(\) => import\('\.\/pages\/investor\/InvestorWorkspacePage'\)\);$/m);
});
