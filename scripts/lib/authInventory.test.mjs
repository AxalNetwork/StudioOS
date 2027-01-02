// #4570 (S1 of #4554) — the authorization inventory's reader and its ledger guard.
//
//   node --test scripts/lib/authInventory.test.mjs
//
// The reader errs towards review: each case below is one where an earlier
// version of it read a gated route as public, or a public one as gated.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { classify, closeOf, covers, functionBody, inventory, reach, stripComments, swallowedGates } from './authInventory.mjs';
import { kindOf, ledgerProblems, readLedger, authLedgerFile } from '../build-auth-inventory.mjs';

import { readSplit, writeSplit } from './splitLedger.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const gateOf = (text) => classify({ path: '/api/x', text }).gate;

test('closeOf steps over strings, templates and comments', () => {
  const src = "f(a, ')', `x ${g(')')} y`, /* ) */ b) // )\nrest";
  assert.equal(src.slice(0, closeOf(src, 1)), "f(a, ')', `x ${g(')')} y`, /* ) */ b)");
});

test('closeOf steps over regex literals, so a bracket or quote inside one does not run on', () => {
  // Mutation checked: regex literals read as code → the `)` and `'` inside run the scan past the call and this fails.
  const src = "h(/^deck:(\\d+)\\)'$/.exec(x), y / 2) tail";
  assert.equal(src.slice(0, closeOf(src, 1)), "h(/^deck:(\\d+)\\)'$/.exec(x), y / 2)");
});

test('functionBody indexes top-level declarations only: a local `const` inside a handler is not a function', () => {
  const src = "function handler(c) {\n  const user = await requireAuth(c);\n}\nconst top = (c) => { return 1; };";
  // Mutation checked: indented declarations indexed → `user` resolves to `await requireAuth(c)` and this fails.
  assert.equal(functionBody(src, 'user'), null);
  assert.match(functionBody(src, 'top'), /return 1/);
});

test('reach follows calls and handed-on names, never a method that shares a name with a function', () => {
  // reach re-reads a callee's own file, so the fixture is a file.
  const file = join(mkdtempSync(join(tmpdir(), 'auth-inventory-')), 'fixture.ts');
  const src = 'function get(c) { return requireAdmin(c); }\nfunction gateOf(c) { return requireAuth(c); }\n';
  writeFileSync(file, src);
  // Mutation checked: methods resolved as calls → `db.get(` reaches the local get() and its requireAdmin, and this fails.
  assert.doesNotMatch(reach('const row = db.get(1);', src, file, 2), /requireAdmin/);
  assert.match(reach('const u = gateOf(c);', src, file, 2), /requireAuth/);
  assert.match(reach("r.get('/x', gateOf);", src, file, 2), /requireAuth/, 'a handler handed on by name is read');
});

test('reach: the auth module\'s own `user_id = ?` is the caller\'s row, never ownership evidence for a route', () => {
  const root = mkdtempSync(join(tmpdir(), 'auth-inventory-'));
  const body = 'async function getCurrentUser(c) { return db.prepare(\'SELECT * FROM users WHERE user_id = ?\').bind(1).first(); }\n';
  const at = (rel) => { const f = join(root, rel); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, body); return f; };
  const authFile = at('cloudflare-worker/src/auth.ts');
  const routeFile = at('cloudflare-worker/src/routes/x.ts');
  // Mutation checked: the strip removed → the gate's own query reaches the route and it reads as owner-bound.
  assert.doesNotMatch(reach('await getCurrentUser(c);', body, authFile, 2), /user_id\s*=\s*\?/);
  // The same query in any other module is still evidence: an ownership check written in a route's own helper counts.
  assert.match(reach('await getCurrentUser(c);', body, routeFile, 2), /user_id\s*=\s*\?/);
  assert.deepEqual(classify({ path: '/api/x/:id', text: reach('await requireAuth(c); await getCurrentUser(c);', body, authFile, 2) }).evidence, []);
});

test('swallowedGates: a sign-in check whose failure is swallowed is an optional sign-in, not a gate', () => {
  const optional = "let id = null;\ntry {\n  const u = await requireAuth(c);\n  id = u.id;\n} catch {  }\nreturn c.json({ id });";
  // Mutation checked: swallowedGates skipped in classify → this reads authenticated and fails.
  assert.equal(gateOf(optional), 'optional_auth');
  assert.equal(gateOf("try { await requireAuth(c); } catch (e) { return c.json({}, 401); }"), 'authenticated', 'a catch that refuses keeps the gate');
  assert.equal(swallowedGates('no try here'), 'no try here');
});

test('classify: a domain helper named for an access check is ownership evidence', () => {
  const e = classify({ path: '/api/dd/cases/:uid', text: 'await requireAuth(c); await requireCaseWriter(c, cs); await requireFundGp(c, id);' });
  // Mutation checked: only the fixed token list read → evidence is empty and this fails.
  assert.deepEqual(e.evidence, ['requireCaseWriter', 'requireFundGp']);
});

test('functionBody reads past a return type with braces, and through a curried arrow', () => {
  const src = [
    'async function scope(c: any, gate: (p: P, u: U) => boolean): Promise<{ user: User } | Response> {',
    '  const user = await requireAuth(c);',
    '  return { user };',
    '}',
    'const handle = (fn: (c: any, ctx: Ctx) => Promise<Response>) => async (c: any) => {',
    '  let user: User;',
    '  try { user = await requireAuth(c); } catch { return c.json({}, 401); }',
    '  return fn(c, { user });',
    '};',
    'const getRoot = async (c: Context<{ Bindings: Env }>) => {',
    '  const u = await requireAuth(c);',
    '};',
  ].join('\n');
  // Mutation checked: the body taken from the first `{` after `)` → the return type `{ user: User }` and this fails.
  assert.match(functionBody(src, 'scope'), /requireAuth/);
  // Mutation checked: an expression body cut at its first `;` → `let user: User` only, and this fails.
  assert.match(functionBody(src, 'handle'), /requireAuth/);
  // Mutation checked: the arrow's body taken from its first `{` → `{ Bindings: Env }` and this fails.
  assert.match(functionBody(src, 'getRoot'), /requireAuth/);
  assert.equal(functionBody(src, 'nope'), null);
});

test('stripComments keeps strings whole: a glob path is not the start of a comment', () => {
  // Mutation checked: a regex stripper → '/api/*' opens a "comment" that swallows requireAuth and this fails.
  assert.equal(stripComments("use('/api/*', x); requireAuth(c); /* note */ // requireAdmin"), "use('/api/*', x); requireAuth(c);  ");
  assert.equal(gateOf('/* requireSuperAdmin(c) */ const u = 1;'), 'public', 'a gate named only in a comment is not a gate');
});

test('classify: the strongest gate, called or handed to a wrapper; forwards and optional sign-ins are their own', () => {
  assert.equal(gateOf('await requireAuth(c); await requireSuperAdmin(c);'), 'super_admin');
  // Mutation checked: gates matched only when called (`requireX(`) → this reads public and fails.
  assert.equal(gateOf('const u = await gate(c, requireSuperAdmin);'), 'super_admin');
  assert.equal(gateOf("await requireRole(c, ['admin'])"), 'admin');
  assert.equal(gateOf('const u = await getCurrentUser(c);'), 'optional_auth');
  assert.equal(gateOf('return relay(c, `/metrics/${id}`);'), 'forwarded');
  assert.equal(gateOf('return r.fetch(new Request(url), c.env);'), 'forwarded');
  assert.equal(gateOf('return c.json({ ok: true });'), 'public');
  const e = classify({ path: '/api/p/:id', text: "await requireAuth(c); if (!(await canAccessProject(env, u, id))) return no(); db.prepare('SELECT * FROM x WHERE founder_id = ?')" });
  assert.deepEqual(e, { gate: 'authenticated', evidence: ['canAccessProject', 'owner_bound_sql'], params: ['id'] });
});

test('covers: Hono path patterns', () => {
  assert.equal(covers('*', '/a'), true);
  assert.equal(covers('/admin/*', '/admin/x/y'), true);
  assert.equal(covers('/admin/*', '/admin'), true);
  assert.equal(covers('/admin/*', '/public'), false);
  assert.equal(covers('/x/:id', '/x/7'), true);
  assert.equal(covers(null, '/anything'), true);
});

test('ledgerProblems: a new unknown, a stale entry, a changed reason, and unvouched states each fail', () => {
  const rows = [
    { method: 'GET', path: '/api/a', review: 'no_gate_found', gate: 'public', file: 'f.ts', line: 1 },
    { method: 'GET', path: '/api/b', review: null, gate: 'authenticated', file: 'f.ts', line: 2 },
    { method: 'POST', path: '/api/c', review: 'forwarded', gate: 'forwarded', file: 'f.ts', line: 3 },
    { method: 'GET', path: '/api/d', review: 'no_gate_found', gate: 'public', file: 'f.ts', line: 4 },
  ];
  const ledger = { routes: {
    'GET /api/b': { review: 'no_gate_found', kind: 'unclassified', state: 'unreviewed' },
    'POST /api/c': { review: 'no_gate_found', kind: 'alias', state: 'unreviewed' },
    'GET /api/d': { review: 'no_gate_found', kind: 'public_content', state: 'public_by_design' },
    'GET /api/gone': { review: 'no_gate_found', kind: 'unclassified', state: 'unreviewed' },
  } };
  const p = ledgerProblems(rows, ledger, { root: ROOT, mounts: [{ path: '/api/empty', file: 'e.ts' }] });
  // Mutation checked: the missing-entry check dropped → GET /api/a passes unlisted and this fails.
  assert.ok(p.some((x) => x.startsWith('GET /api/a — no_gate_found')), 'a new unknown');
  assert.ok(p.some((x) => x.startsWith('GET /api/b — the route now reads as gated')), 'an entry the route outgrew');
  assert.ok(p.some((x) => x.startsWith('POST /api/c — the ledger says no_gate_found, the reader says forwarded')));
  assert.ok(p.some((x) => x.startsWith('GET /api/d — public_by_design needs a note')));
  assert.ok(p.some((x) => x.startsWith('GET /api/gone — the ledger names a route')));
  assert.ok(p.some((x) => x.startsWith('/api/empty (e.ts) — the mount resolves to no route')));
  assert.equal(p.length, 6);
  const ok = ledgerProblems(rows.slice(0, 1), { routes: { 'GET /api/a': { review: 'no_gate_found', kind: 'public_content', state: 'verified', test: 'scripts/lib/authInventory.test.mjs' } } }, { root: ROOT });
  assert.deepEqual(ok, []);
  assert.equal(ledgerProblems(rows.slice(0, 1), { routes: { 'GET /api/a': { review: 'no_gate_found', kind: 'x', state: 'verified', test: 'no/such.test.ts' } } }, { root: ROOT }).length, 2);
});

test('kindOf: hints for the reviewer', () => {
  const k = (path, review = 'no_gate_found') => kindOf({ path, review });
  assert.deepEqual(
    [k('/api/channels/zoom/webhook'), k('/api/calendar/google/callback'), k('/api/pipeline/ws/:deal_id'), k('/api/auth/magic/start'),
      k('/api/decks/print-export/:token'), k('/api/public/x'), k('/api/metrics/:p', 'forwarded'), k('/api/odd')],
    ['webhook', 'oauth_callback', 'websocket', 'sign_in', 'link_token', 'public_content', 'alias', 'unclassified'],
  );
});

test('the real Worker: routes an earlier reader misread are read right, and every route is in a family', () => {
  const rows = inventory(ROOT);
  const at = (method, path) => rows.find((r) => r.method === method && r.path === path);
  assert.ok(rows.length > 3000, `${rows.length} routes`);
  // A gate handed to a wrapper: `gate(c, requireSuperAdmin)`.
  assert.equal(at('GET', '/api/admin/event-syndication/channels')?.gate, 'super_admin');
  // A handler passed by name, its gate in a dynamic import: `await import('./admin_cohort')`.
  assert.equal(at('POST', '/api/admin/spinout-applications/:app_id/decide')?.gate, 'admin');
  // A local scope helper whose return type holds braces.
  assert.equal(at('GET', '/api/founder/board/:projectId')?.gate, 'authenticated');
  // A curried wrapper: `handle(async (c, ctx) => …)`.
  assert.equal(at('GET', '/api/publish/destinations')?.gate, 'authenticated');
  // A relay to another router is named for what it is.
  assert.equal(at('GET', '/api/metrics/:projectId')?.gate, 'forwarded');
  // The status page: its helpers' local `const`s and regexes no longer pull a requireAuth in.
  assert.equal(at('GET', '/api/public/status')?.gate, 'public');
  // A signed share link's token check is its gate.
  assert.equal(at('POST', '/api/decks/share/:token/heartbeat')?.gate, 'service');
  // requireAuth in `try { … } catch {}`: the follow-status read is an optional sign-in.
  // (D9100: the roadmap votes read this line used to name was retired.)
  assert.equal(at('GET', '/api/follows/status')?.gate, 'optional_auth');
  assert.equal(at('GET', '/api/public/roadmap/votes'), undefined, 'the retired roadmap vote routes are not mounted');
  // App middleware on every /api/* request gates nothing: a published article still reads as public.
  // Mutation checked: '/api/*' middleware counted → this reads optional_auth and fails.
  assert.equal(at('GET', '/api/articles')?.gate, 'public');
  // D6997 (#6997): /sitemap.xml is the one Worker route outside /api: one exact path (`run_worker_first`), its own family.
  for (const r of rows) assert.match(r.family, /^\/api\/[^/]+$|^\/sitemap\.xml$/, `${r.method} ${r.path}`);
});


test('D10640: a middleware that only narrows is neither a gate nor an ownership check', () => {
  const rows = new Map(inventory(ROOT).map((r) => [`${r.method} ${r.path}`, r]));
  // Mutation checked: `firmLimits` read like any other middleware → the public link reads as optional_auth and the review below disappears.
  assert.equal(rows.get('GET /api/partner/offers/proof-consents/:token/claim').review, 'no_gate_found');
  assert.equal(rows.get('PUT /api/partner/delivery/engagements/:engagementId/health').review, 'record_without_ownership_check');
});

test('D5613: split review entries retain verification and fail on missing or obsolete evidence', () => {
  const root = mkdtempSync(join(tmpdir(), 'split-auth-'));
  try {
    const rows = [{ method: 'GET', path: '/api/a', review: 'no_gate_found', gate: 'public', file: 'f.ts', line: 1 }];
    const entry = { review: 'no_gate_found', kind: 'public_content', state: 'unreviewed' };
    const dir = join(root, 'scripts/baselines/auth-inventory');
    writeSplit(dir, { 'GET /api/a': entry }, authLedgerFile);
    assert.deepEqual(readSplit(dir), { 'GET /api/a': entry });
    assert.deepEqual(ledgerProblems(rows, readLedger(root), { root }), []);
    writeSplit(dir, {}, authLedgerFile);
    assert.ok(ledgerProblems(rows, readLedger(root), { root }).some((p) => p.includes('GET /api/a') && p.includes('no ledger entry')));
    writeSplit(dir, { 'GET /api/removed': entry }, authLedgerFile);
    assert.ok(ledgerProblems(rows, readLedger(root), { root }).some((p) => p.includes('no longer serves')));
    writeSplit(dir, { 'GET /api/a': { ...entry, state: 'verified', test: 'missing.test.ts' } }, authLedgerFile);
    assert.ok(ledgerProblems(rows, readLedger(root), { root }).some((p) => p.includes('verified needs')));
    writeFileSync(join(root, 'scripts', ['auth','inventory','ledger.json'].join('-')), '{}');
    assert.throws(() => readLedger(root), /obsolete ledger restored/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
