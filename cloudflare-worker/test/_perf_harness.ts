/**
 * #4573 (Performance P1) — the API benchmark harness: the whole Worker
 * (`src/index.ts`, every middleware) over the real migrated schema in
 * node:sqlite, with a D1 binding that COUNTS every statement it executes.
 *
 * Each statement is put in one category, by its SQL:
 *   - `auth`: resolving the caller (`getCurrentUser`: the user row, held
 *     licences, the subscription, the recovery state) and nothing else;
 *   - `telemetry`: the observability middleware's writes (`system_metrics`,
 *     `activity_logs`, `error_logs`), which run in `ctx.waitUntil`: they cost
 *     D1 capacity, not this request's latency;
 *   - `route`: everything else, the route's own work.
 * In-process SQLite answers at once, so `waitUntil` work starts before the
 * response returns here; the category, not the timing, says what it is.
 *
 * Statement counts are deterministic for a given schema, fixture and code, so
 * they make CI budgets (`perf_budgets_4573.test.ts`). Wall times measured here
 * are in-process SQLite and say nothing about D1's network round trips; the
 * report (scripts/perf/api-bench.mjs) prints them as relative numbers only.
 *
 * D10441 (#10441): `JOURNEYS` are the ordered requests the SPA makes for one
 * thing a member does, and `playJourney()` sums them; the rules it follows are
 * written beside them, below.
 *
 * Every account, venture and figure is synthetic. No network: `fetch` throws.
 */
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, copyFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SignJWT } from 'jose';
import { Secret, TOTP } from 'otpauth';
import { d1Over } from './_d1_sqlite.mjs';
import { memKV } from './_mem_kv.mjs';
import { loadSchema } from './_schema_once.mjs';

export const JWT_SECRET = 'synthetic-4573-only-not-a-real-credential'.repeat(2);

/** The flows measured: a name, the account, the method and path. Read-only GETs, synthetic data. */
export const FLOWS = Object.freeze([
  { name: 'health', who: null, path: '/api/health' },
  { name: 'auth.me', who: 2, path: '/api/auth/me' },
  { name: 'projects.list', who: 2, path: '/api/projects' },
  { name: 'projects.read', who: 2, path: '/api/projects/1' },
  { name: 'dashboard', who: 2, path: '/api/dashboard' },
  { name: 'notifications', who: 2, path: '/api/notifications' },
  { name: 'search', who: 2, path: '/api/search?q=synthetic' },
  { name: 'decks.by_project', who: 2, path: '/api/decks/by-project/1' },
  { name: 'data_room.shared', who: 4, path: '/api/data-room/shared' },
  { name: 'research.overview', who: 2, path: '/api/research/overview' },
  { name: 'funds.list', who: 4, path: '/api/funds' },
  { name: 'projects.read.other_tenant', who: 5, path: '/api/projects/1' },
]);

export type Category = 'auth' | 'telemetry' | 'route';
/** The statements `getCurrentUser` runs to resolve the caller (auth.ts), by their leading SQL. */
export const AUTH_SQL = Object.freeze([
  'SELECT * FROM users WHERE id = ?',
  'SELECT licence FROM account_licences WHERE user_id = ?',
  'SELECT status, subscription_id, plan, period_end, stripe_customer_id FROM mi_pro_subscriptions WHERE user_id = ?',
  'SELECT cooling_off_until, step_up_due_at FROM user_recovery_state WHERE user_id = ?',
  // A session-bound token's own check (auth.ts). `FLOWS` send a token with no session, so only journeys run these.
  'SELECT revoked_at, step_up_due_at FROM user_sessions WHERE jti = ?',
  "UPDATE user_sessions SET last_seen_at = datetime('now')",
]);
export const TELEMETRY_SQL = Object.freeze(['INSERT INTO system_metrics', 'INSERT INTO activity_logs', 'INSERT INTO error_logs']);
export const categoryOf = (sql: string): Category =>
  AUTH_SQL.some((a) => sql.startsWith(a)) ? 'auth' : TELEMETRY_SQL.some((t) => sql.startsWith(t)) ? 'telemetry' : 'route';

/** A D1 binding over `db` that records each statement executed, normalised to one line. */
function countingD1(db: DatabaseSync, log: () => string[]) {
  const real: any = d1Over(db);
  const note = (sql: string) => { log().push(sql.replace(/\s+/g, ' ').trim().slice(0, 120)); };
  const wrap = (stmt: any, sql: string): any => ({
    bind: (...args: any[]) => wrap(stmt.bind(...args), sql),
    first: (...a: any[]) => { note(sql); return stmt.first(...a); },
    all: (...a: any[]) => { note(sql); return stmt.all(...a); },
    run: (...a: any[]) => { note(sql); return stmt.run(...a); },
    raw: (...a: any[]) => { note(sql); return stmt.raw(...a); },
    __inner: stmt,
    __sql: sql,
  });
  return {
    ...real,
    prepare: (sql: string) => wrap(real.prepare(sql), sql),
    batch: (stmts: any[]) => { for (const s of stmts) note(s.__sql ?? 'batch'); return real.batch(stmts.map((s) => s.__inner ?? s)); },
    exec: (sql: string) => { note(sql); return real.exec(sql); },
  };
}

/** D10441: the empty migrated database, written once per process and copied per harness, since each journey opens its own. */
let schemaFile: string | undefined;
function schemaSeed(): string {
  if (!schemaFile) {
    const dir = mkdtempSync(join(tmpdir(), 'perf-schema-'));
    process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, 'schema.sqlite');
    const seed = new DatabaseSync(path, { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true } as any);
    loadSchema(seed); seed.close();
    schemaFile = path;
  }
  return schemaFile;
}

export async function harness() {
  const seedPath = schemaSeed();
  const scratch = mkdtempSync(join(tmpdir(), 'perf-4573-'));
  const file = join(scratch, 'case.sqlite');
  copyFileSync(seedPath, file);
  const db = new DatabaseSync(file, { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true } as any);
  const user = db.prepare('INSERT INTO users(id, role, founder_id, name, email, is_active, subscription_tier) VALUES (?, ?, ?, ?, ?, 1, ?)');
  for (const [id, role, fid, tier] of [[1, 'admin', null, 'studio'], [2, 'founder', 100, 'studio'], [4, 'investor', null, 'studio'], [5, 'founder', 500, 'studio']] as const) {
    user.run(id, role, fid, `Synthetic member ${id}`, `synthetic-${id}@example.invalid`, tier);
  }
  db.exec("INSERT INTO projects(id, name, founder_id) VALUES (1, 'Synthetic venture', 100), (5, 'Other synthetic venture', 500)");

  let log: string[] = [];
  const env: any = {
    DB: countingD1(db, () => log),
    JWT_SECRET, ENVIRONMENT: 'development', RATE_LIMITS: memKV(), TOKENS: memKV(),
  };
  const worker = (await import('../src/index.ts')).default as any;
  // D9202: the request metric is sampled and a read is logged once a minute.
  // Pin the draw to "not sampled" and forget the minute before each request,
  // so every request is measured the same way: the first read of its minute.
  const telemetry = await import('../src/middleware/observability.ts');
  telemetry.setRequestMetricDrawForTests(() => 0.99);
  const tokens = new Map<number, string>();
  const tokenOf = async (id: number) => {
    if (!tokens.has(id)) tokens.set(id, await new SignJWT({ user_id: id }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET)));
    return tokens.get(id)!;
  };

  /** A token bound to a `user_sessions` row, as every production sign-in mints (D10441). */
  const sessionTokens = new Map<number, string>();
  const sessionTokenOf = async (id: number) => {
    if (!sessionTokens.has(id)) {
      const jti = `synthetic-session-${id}`;
      // D11319: a sign-in needs a confirmed email, so a member who holds this session has one.
      db.prepare('UPDATE users SET email_verified = 1 WHERE id = ?').run(id);
      db.prepare("INSERT INTO user_sessions (user_id, jti, factor) VALUES (?, ?, 'totp')").run(id, jti);
      sessionTokens.set(id, await new SignJWT({ user_id: id, jti }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET)));
    }
    return sessionTokens.get(id)!;
  };

  /** One request: its status, headers and body size, every statement it ran (its `waitUntil` work included), by category, and its wall time in ms.
   * D10441: `method`, `body` (sent as JSON) and `parse` (return the answer as `json`) are optional; without them this is the GET it always was. */
  async function request(flow: { who: number | null; path: string; headers?: Record<string, string>; method?: string; body?: unknown; parse?: boolean }, opts: { freshLimits?: boolean } = {}) {
    log = [];
    // A timing loop sends hundreds of requests a minute for one account; the rate limiter rightly answers 429.
    // `freshLimits` gives each request an empty limiter store, so a sample measures the flow, not the refusal.
    if (opts.freshLimits) env.RATE_LIMITS = memKV();
    telemetry.resetActivityLogDedupe();
    const pending: Promise<unknown>[] = [];
    const ctx: any = { waitUntil: (p: Promise<unknown>) => { pending.push(p); }, passThroughOnException() {} };
    const headers: Record<string, string> = { ...(flow.headers ?? {}), ...(flow.who ? { Authorization: `Bearer ${await tokenOf(flow.who)}` } : {}) };
    const quiet = [console.log, console.info, console.warn, console.error];
    console.log = console.info = console.warn = console.error = () => {};
    try {
      const t0 = performance.now();
      const res = await worker.fetch(new Request(`https://axal.vc${flow.path}`, {
        headers: flow.body === undefined ? headers : { 'Content-Type': 'application/json', ...headers },
        ...(flow.method ? { method: flow.method } : {}),
        ...(flow.body === undefined ? {} : { body: JSON.stringify(flow.body) }),
      }), env, ctx);
      const raw = await res.arrayBuffer();
      const bytes = raw.byteLength;
      const ms = performance.now() - t0;
      await Promise.allSettled(pending);
      const statements = [...log];
      const count = { auth: 0, telemetry: 0, route: 0 } as Record<Category, number>;
      for (const s of statements) count[categoryOf(s)] += 1;
      let json: any;
      if (flow.parse) { try { json = JSON.parse(new TextDecoder().decode(raw)); } catch { json = undefined; } }
      return { status: res.status, headers: res.headers, bytes, ms, total: statements.length, ...count, statements, ...(flow.parse ? { json } : {}) };
    } finally {
      [console.log, console.info, console.warn, console.error] = quiet;
    }
  }

  const real = globalThis.fetch;
  globalThis.fetch = (async () => { throw new Error('no network in the perf harness'); }) as any;
  const close = () => { globalThis.fetch = real; telemetry.setRequestMetricDrawForTests(); db.close(); rmSync(scratch, { recursive: true, force: true }); };
  return { request, close, db, env, sessionTokenOf };
}

/** Statements that ran more than once in one request: the N+1 shape, by normalised SQL. */
export function repeats(statements: string[]): Array<{ sql: string; times: number }> {
  const n = new Map<string, number>();
  for (const s of statements) n.set(s, (n.get(s) ?? 0) + 1);
  return [...n].filter(([, t]) => t > 1).map(([sql, times]) => ({ sql, times })).sort((a, z) => z.times - a.times);
}

/* ------------------------------------------------------------- journeys (D10441) */

/**
 * D10441 (#10441) — whole journeys. Each is the ordered list of `/api/*` requests the SPA sends for one thing a
 * member does, recorded in Chromium against the built app and the real Worker, with the frontend files they come from
 * in `source`. Reads the SPA sends at once are played one after another, in the order they left the browser.
 *
 * WHAT A TOTAL IS, AND IS NOT.
 *   - `warmUp` names the GETs played once, uncounted, before the measured play. They make lazily-created tables and
 *     fill the isolate's caches, so those steps say `initialization: 'excluded'`. A write is NEVER warmed up: sent
 *     twice it would leave a second row, or find its work done. It, and any step whose path needs an earlier answer,
 *     says `initialization: 'included'`.
 *   - Each step is counted as the first read of its minute, so its `activity_logs` row is in `telemetry`. The sampled
 *     `system_metrics` write (one request in ten, D9202) is switched off and is NOT in any total.
 *   - So a total is what this code does for these synthetic rows, exactly. It is not an upper bound on production: more
 *     rows, a cold isolate, the sampled write, a retry or a poll all add statements.
 *
 * Every journey has its own database, because a write changes what later reads answer.
 */
export type Outcome = 'ok' | 'partial' | 'refused' | 'failed';
type Seen = Record<string, any>;
export type Step = {
  name: string;
  method?: 'GET' | 'POST' | 'PUT';
  path: string | ((seen: Seen) => string);
  body?: unknown | ((seen: Seen) => unknown);
  headers?: Record<string, string>;
  /** `null`: signed out. `'login'`: the token this journey's sign-in answered. Otherwise the journey's member. */
  as?: null | 'login';
  /** What the step must answer: the status, the outcome, and body fields by dotted path. */
  expect: { status: number; outcome: Outcome; fields?: Record<string, unknown> };
};
export type Journey = {
  name: string;
  does: string;
  source: string[];
  who: number;
  seed?: (h: Awaited<ReturnType<typeof harness>>) => void | Promise<void>;
  /** Runs after the warm-up and before the first counted step: how a journey makes one optional read fail. */
  afterWarmUp?: (h: Awaited<ReturnType<typeof harness>>) => void;
  steps: Step[];
};

const ok = (fields?: Record<string, unknown>) => ({ status: 200, outcome: 'ok' as const, ...(fields ? { fields } : {}) });
const get = (path: string, fields?: Record<string, unknown>): Step => ({ name: path.split('?')[0].replace('/api/', ''), path, expect: ok(fields) });

/** A 2xx that says `partial: true` is partial: an optional read failed and the answer admits it. */
export const outcomeOf = (status: number, json: any): Outcome =>
  status >= 500 ? 'failed' : status >= 400 ? 'refused' : json?.partial === true ? 'partial' : 'ok';
export const fieldOf = (json: any, path: string): unknown => path.split('.').reduce((v: any, k) => (v == null ? undefined : v[k]), json);

const TOTP_SECRET = 'JBSWY3DPEHPK3PXP'; // synthetic, the RFC test value
const totpNow = () => new TOTP({ secret: Secret.fromBase32(TOTP_SECRET) }).generate();

/** A venture the investor (4) holds through a deal room, with 63 dated records: one full page of 50 and a second. */
function seedHolding(h: { db: DatabaseSync }) {
  h.db.exec(`
    UPDATE users SET investor_tier = 'professional', investor_subscription_status = 'active' WHERE id = 4;
    INSERT INTO projects (id, uid, name, founder_id) VALUES (7, 'synthetic-p7', 'Synthetic holding', 700);
    INSERT INTO deals (id, project_id) VALUES (70, 7);
    INSERT INTO investor_dealroom_members (investor_user_id, deal_id) VALUES (4, 70);
    INSERT INTO commitments (id, deal_id, investor_user_id, amount, status) VALUES (1, 70, 4, 1000, 'confirmed');
    INSERT INTO portfolio_positions (uid, fund_id, project_id, round_name, invested_amount, ownership_pct, position_date, created_by) VALUES
      ('pos-a', NULL, 7, 'Seed', 500, 5, '2020-01-10', 1), ('pos-b', NULL, 7, 'Series A', 2000, 9, '2026-05-01', 1);
    INSERT INTO portfolio_distributions (uid, fund_id, project_id, distribution_date, amount, kind) VALUES ('dist-a', NULL, 7, '2026-07-01', 100, 'secondary');
    WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 60)
      INSERT INTO portfolio_marks (uid, fund_id, project_id, as_of_date, fmv, basis) SELECT 'mark-' || i, NULL, 7, date('2021-01-01', '+' || i || ' months'), 700 + i, 'gp_estimate' FROM n;
  `);
}

/** Two companies the founder (2) belongs to, each owning one venture, so a switch has something to narrow. */
function seedCompanies(h: { db: DatabaseSync }) {
  h.db.exec(`
    INSERT INTO company_profiles (id, uid, company_name) VALUES (21, 'synthetic-c21', 'Synthetic One'), (22, 'synthetic-c22', 'Synthetic Two');
    INSERT INTO user_company_links (uid, user_id, company_id, authority) VALUES ('synthetic-l21', 2, 21, 'admin'), ('synthetic-l22', 2, 22, 'admin');
    -- The list orders by created_at DESC. Make its expected order independent of the test clock and SQLite's tie order.
    UPDATE projects SET created_at = '2026-01-02T00:00:00Z' WHERE id = 1;
    INSERT INTO projects (id, uid, name, founder_id, company_id, created_at) VALUES (31, 'synthetic-p31', 'Venture of One', 100, 21, '2026-01-01T00:00:00Z'), (32, 'synthetic-p32', 'Venture of Two', 100, 22, '2026-01-01T00:00:00Z');
  `);
}

const ACTIVITY = '/api/positions/synthetic-p7/activity';
const ACTIVITY_SOURCES = ['frontend/src/pages/portfolio/CompanyPanels.jsx', 'frontend/src/lib/api/positionActivity.js'];
const BUILD_PAGE = 'page=Founder%20%C2%B7%20Build';
const IN_TWO = { 'X-Company-Id': '22' };

export const JOURNEYS: readonly Journey[] = Object.freeze([
  {
    name: 'signin.founder_studio',
    does: 'A founder signs in with an authenticator code and lands on /studio, ready to work',
    source: ['frontend/src/pages/LoginPage.jsx', 'frontend/src/App.jsx', 'frontend/src/contexts/SettingsContext.jsx', 'frontend/src/components/NotificationBell.jsx', 'frontend/src/lib/api.js'],
    who: 2,
    async seed(h) {
      const { persistNewTotpEnrolment } = await import('../src/services/authTotp.ts');
      await persistNewTotpEnrolment(h.env, 2, TOTP_SECRET, []);
      h.db.exec("UPDATE users SET email_verified = 1 WHERE id = 2");
      h.db.exec("INSERT INTO onboarding_progress (user_id, flow, step, total_steps, completed_at) VALUES (2, 'founder', 3, 3, '2026-09-01 09:00:00')");
    },
    steps: [
      { ...get('/api/auth/google/config'), as: null },
      { ...get('/api/auth/apple/config'), as: null },
      { name: 'auth/login', method: 'POST', path: '/api/auth/login', as: null, body: () => ({ email: 'synthetic-2@example.invalid', totp_code: totpNow() }), expect: ok({ 'user.id': 2 }) },
      ...([
        ['/api/auth/me', { role: 'founder', 'shell.progress.flow': 'founder' }],
        ['/api/billing/alerts'], ['/api/notifications/unread-count', { count: 0 }], ['/api/company/memberships'],
        ['/api/founder/validate/sessions/active'], ['/api/teams/me/tasks?state=open'], ['/api/onboarding/checklist'],
      ] as Array<[string, Record<string, unknown>?]>).map(([p, f]): Step => ({ ...get(p, f), as: 'login' })),
      { name: 'advisor/start', method: 'POST', path: '/api/advisor/start', body: {}, as: 'login', expect: ok() },
      ...([
        '/api/advisor/progress', '/api/spinout-lab/state', '/api/radar/me', '/api/values/me', '/api/assessment/results/me', '/api/best-fit/me',
        '/api/advisor/queue', '/api/projects', '/api/testing/tester', '/api/testing/applications/mine', '/api/studio/modules', '/api/studio/layout',
      ]).map((p): Step => ({ ...get(p), as: 'login' })),
      { name: 'advisor/conversations/:uid', path: (seen) => `/api/advisor/conversations/${conversationOf(seen['advisor/start'])}`, as: 'login', expect: ok() },
    ],
  },
  {
    name: 'company.switch',
    does: 'A founder on /build switches from one of their companies to another: the page content remounts, the shell does not',
    source: ['frontend/src/ui/CompanySwitcher.jsx', 'frontend/src/App.jsx', 'frontend/src/lib/api.js', 'frontend/src/lib/api/railProposals.js'],
    who: 2,
    seed: seedCompanies,
    steps: [
      { name: 'company/visits', method: 'PUT', path: '/api/company/visits', body: { company_id: 22, cycle: 'build' }, headers: IN_TWO, expect: ok() },
      ...([
        ['/api/ai-budget/me'], ['/api/ai-budget/top-up'],
        ['/api/projects', { length: 2, '0.id': 1, '1.id': 32 }], // the switched-to company's venture and the one no company claims; never 31, the other company's
        // main sends this read three times on one mount; #11057 makes it one. Counted once, so this total is the one that stays.
        [`/api/ai/rail/proposals?${BUILD_PAGE}&status=proposed`],
        [`/api/ai/rail?${BUILD_PAGE}`], ['/api/ai/rates'],
      ] as Array<[string, Record<string, unknown>?]>).map(([p, f]): Step => ({ ...get(p, f), headers: IN_TWO })),
    ],
  },
  {
    name: 'portfolio.activity.next_page',
    does: 'An investor opens a holding’s Activity tab and asks for the older page',
    source: ACTIVITY_SOURCES,
    who: 4,
    seed: seedHolding,
    steps: [
      { name: 'activity', path: ACTIVITY, expect: ok({ 'items.length': 50, 'page.total': 63, 'items.0.id': 'distribution:dist-a' }) },
      { name: 'activity (older)', path: (seen) => `${ACTIVITY}?before=${encodeURIComponent(seen.activity.page.next_cursor)}`, expect: ok({ 'items.length': 13, 'page.next_cursor': null }) },
    ],
  },
  {
    name: 'portfolio.activity.marks_unreadable',
    does: 'The same tab when one optional source, the valuation marks, cannot be read: the rest answers, and it says so',
    source: ACTIVITY_SOURCES,
    who: 4,
    seed: seedHolding,
    // No Worker code creates `portfolio_marks` at run time, so the table stays gone.
    afterWarmUp: (h) => { h.db.exec('DROP TABLE portfolio_marks'); },
    steps: [
      { name: 'activity', path: ACTIVITY, expect: { status: 200, outcome: 'partial', fields: { 'sources.1.source': 'marks', 'sources.1.state': 'failed', 'sources.0.state': 'ok', 'items.length': 3 } } },
    ],
  },
  {
    name: 'notifications.mark_read',
    does: 'A founder on /inbox opens an unread notification, then the bell: the write, then what was written read back',
    source: ['frontend/src/pages/InboxPage.jsx', 'frontend/src/components/NotificationBell.jsx', 'frontend/src/lib/api.js'],
    who: 2,
    seed: (h) => { h.db.exec("INSERT INTO notifications_inbox (id, user_id, type, title) VALUES (901, 2, 'synthetic', 'Synthetic notice one'), (902, 2, 'synthetic', 'Synthetic notice two')"); },
    steps: [
      { ...get('/api/notifications', { 'notifications.length': 2, 'notifications.1.read_at': null }), name: 'inbox list' },
      { ...get('/api/notifications/unread-count', { count: 2 }), name: 'unread count' },
      { name: 'mark-read', method: 'POST', path: '/api/notifications/mark-read', body: { ids: [901] }, expect: ok({ updated: 1 }) },
      { ...get('/api/notifications', { 'notifications.length': 2 }), name: 'bell list' },
      { ...get('/api/notifications/unread-count', { count: 1 }), name: 'bell count (its 30 s poll)' },
    ],
  },
]);

const conversationOf = (started: any): string => {
  const uid = started?.conversation?.uid ?? started?.conversation_uid ?? started?.uid;
  if (!uid) throw new Error('advisor/start answered no conversation');
  return String(uid);
};

export type StepResult = {
  name: string; method: string; status: number; outcome: Outcome; fields: Record<string, unknown>;
  initialization: 'excluded' | 'included'; auth: number; telemetry: number; route: number; total: number; ms: number; statements: string[];
};

/** Plays one journey in order on its own database, and sums it. The harness is opened and closed here, one at a time. */
export async function playJourney(journey: Journey) {
  const h = await harness();
  try {
    await journey.seed?.(h);
    const member = await h.sessionTokenOf(journey.who);
    let login: string | undefined;
    const send = (s: Step, path: string, seen: Seen, signedIn: string | undefined) => h.request({
      who: null, path, method: s.method, parse: true,
      body: typeof s.body === 'function' ? (s.body as (x: Seen) => unknown)(seen) : s.body,
      headers: { ...(s.headers ?? {}), ...(signedIn ? { Authorization: `Bearer ${signedIn}` } : {}) },
    });
    const warmable = (s: Step): s is Step & { path: string } => (s.method ?? 'GET') === 'GET' && typeof s.path === 'string';
    for (const s of journey.steps) if (warmable(s)) await send(s, s.path, {}, s.as === null ? undefined : member);
    journey.afterWarmUp?.(h);

    const seen: Seen = {};
    const steps: StepResult[] = [];
    for (const s of journey.steps) {
      if (s.as === 'login' && !login) throw new Error(`${journey.name}: ${s.name} runs before a sign-in answered a token`);
      const r = await send(s, typeof s.path === 'function' ? s.path(seen) : s.path, seen, s.as === null ? undefined : s.as === 'login' ? login : member);
      seen[s.name] = r.json;
      if (s.name === 'auth/login') login = r.json?.token;
      steps.push({
        name: s.name, method: s.method ?? 'GET', status: r.status, outcome: outcomeOf(r.status, r.json),
        fields: Object.fromEntries(Object.keys(s.expect.fields ?? {}).map((k) => [k, fieldOf(r.json, k)])),
        initialization: warmable(s) ? 'excluded' : 'included',
        auth: r.auth, telemetry: r.telemetry, route: r.route, total: r.total, ms: r.ms, statements: r.statements,
      });
    }
    const sum = (k: 'auth' | 'telemetry' | 'route' | 'total' | 'ms') => steps.reduce((n, s) => n + s[k], 0);
    return { name: journey.name, steps, auth: sum('auth'), telemetry: sum('telemetry'), route: sum('route'), total: sum('total'), ms: sum('ms') };
  } finally { h.close(); }
}
