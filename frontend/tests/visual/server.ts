/**
 * D1511 (#3762, deck v2 A18) — the visual and axe suites' server.
 *
 * Serves the BUILT SPA (`docs/`, from `npm run build`) and answers every
 * `/api/*` request with THE REAL WORKER (`cloudflare-worker/src/index.ts`,
 * `worker.fetch`) over the migrated D1 schema in SQLite and the fake AI
 * binding (`cloudflare-worker/test/_recorded_ai.mjs`). Nothing is stubbed by
 * path: the editor reads exactly what production's routes answer for these
 * records. Synthetic data only; it listens on 127.0.0.1 and never reaches the
 * network.
 *
 * What it seeds:
 *   · the matrix: one venture per (theme × aspect), each theme a key of
 *     `BASE_THEMES` (`services/decks/designSystem.ts`), so the axis grows when
 *     #3769 adds themes. Its current deck has one card per structure of the
 *     catalogue (`STRUCTURES`, 17), each area filled with a block;
 *   · the one-click venture (`fixtures/oneClickVenture.ts`): at start the
 *     server runs the one-click build on the fake binding — the brief from
 *     `/new/context`, `POST /api/decks/generate`, then Accept (keep-slides,
 *     save). No base version and no brand kit, so the picked theme is
 *     Neutral light (`oneClickModel.themePick`) and nothing more is written.
 *
 * `GET /__visual/manifest` answers the session token, the user and the
 * ventures, so the spec signs in and walks the matrix without a login page.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     frontend/tests/visual/server.ts            (from the repo root; PORT defaults to 4791)
 *
 * From frontend/tests/visual/README.md (moved by #6472): The built `docs/` plus the real Worker
 * (`cloudflare-worker/src/index.ts`) on the migrated schema in SQLite and the fake AI binding;
 * seeds the matrix and runs the one-click build
 */
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import worker from '../../../cloudflare-worker/src/index.ts';
import { createJWT } from '../../../cloudflare-worker/src/auth.ts';
import { BASE_THEMES } from '../../../cloudflare-worker/src/services/decks/designSystem.ts';
import { ASPECTS, STRUCTURES } from '../../../cloudflare-worker/src/services/decks/structures.ts';
import { migratedDatabase } from '../../../cloudflare-worker/test/_storage_schema.ts';
import { d1Over } from '../../../cloudflare-worker/test/_d1_sqlite.mjs';
import { memKV } from '../../../cloudflare-worker/test/_mem_kv.mjs';
import { fakeAI } from '../../../cloudflare-worker/test/_recorded_ai.mjs';
import { ONE_CLICK, seedOneClickVenture } from '../../../cloudflare-worker/test/fixtures/oneClickVenture.ts';
import { securityBackups, seedSecurity, SECURITY_ADMIN } from './_security_seed.ts';
import { seedFundAdmin } from './_fund_admin_seed.ts';
import { installOutbox } from './_outbox.ts';
import { seedAccountJourney } from './_account_journey_seed.ts';
import { seedVentureSpace } from './_venturespace_seed.ts';
import { seedServiceComparisons } from './_service_comparisons_seed.ts';
import { seedResearchIndex } from './_research_index_seed.ts';
import { seedPartnerOpportunities } from './_partner_opportunities_seed.ts';
import { reportPrivateError } from '../../../cloudflare-worker/src/util/errorPrivacy.ts';

const ROOT = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const DOCS = join(ROOT, 'docs');
const PORT = Number(process.env.PORT || 4791);
const JWT_SECRET = 'synthetic-d1511-visual-suite-not-a-real-credential';
const ORIGIN = `http://127.0.0.1:${PORT}`;
/** Every version's saved time: the editor's "Saved · …" chip reads against the page clock the spec pins. */
export const SAVED_AT = '2026-10-20 09:00:00';

/**
 * The server's clock is pinned as the page's is (`_editor.mjs` NOW), so what
 * the Worker dates ("as of 5 Oct · out of date", a session's expiry) reads the
 * same on every run, on any day. Only `new Date()` and `Date.now()` move.
 */
export const NOW = Date.parse('2026-10-20T10:00:00Z');
const RealDate = Date;
class PinnedDate extends RealDate {
  constructor(...args: any[]) { if (args.length) super(...(args as [any])); else super(NOW); }
  static now() { return NOW; }
}
globalThis.Date = PinnedDate as DateConstructor;

/** Rate limits are not under test here: a counter that never counts past one. */
const noLimits = () => ({ async get() { return null; }, async put() {}, async delete() {}, async list() { return { keys: [], list_complete: true }; } });

if (!existsSync(join(DOCS, 'index.html'))) {
  console.error('[visual] docs/index.html is missing: run `npm run build` at the repo root first.');
  process.exit(1);
}

const db = migratedDatabase();
/**
 * D4803 (#4803): SQLite's `'now'` follows the pinned clock too. The Worker
 * windows sessions, sign-in refusals and "today" in SQL (`datetime('now',
 * '-1 day')`), so with only JavaScript pinned those windows read the host's
 * real date and a seeded session fell outside them. Each date function is
 * re-registered to compute on a second connection with `'now'` replaced by
 * the pinned stamp; any other time value passes through unchanged. They are
 * registered deterministic, because the schema indexes a date expression and
 * `'now'` is one fixed stamp here. Only the
 * `CURRENT_TIMESTAMP` keyword (a column default) still reads the real clock,
 * and no baseline can depend on that, because it would differ on every run.
 */
const sqlClock = new DatabaseSync(':memory:');
const PINNED_SQL = new RealDate(NOW).toISOString().slice(0, 19).replace('T', ' ');
for (const name of ['datetime', 'date', 'time', 'julianday', 'strftime', 'unixepoch']) {
  db.function(name, { varargs: true, deterministic: true }, (...args: any[]) => {
    const at = args.map((v) => (typeof v === 'string' && v.toLowerCase() === 'now' ? PINNED_SQL : v));
    return (sqlClock.prepare(`SELECT ${name}(${at.map(() => '?').join(', ')}) AS v`).get(...at) as any).v;
  });
}
const venture = seedOneClickVenture(db);
// The founder finished onboarding, so the app's wizard gate lets them into the editor.
db.prepare("INSERT INTO onboarding_progress (user_id, flow, step, total_steps, completed_at) VALUES (?, 'founder', 3, 3, '2026-09-01 09:00:00')").run(venture.founderUserId);
const packetFiles = new Map<string, string>();
const env: any = {
  JWT_SECRET, ENVIRONMENT: 'development', DB: d1Over(db), AI: fakeAI(),
  RATE_LIMITS: noLimits(), TOKENS: memKV(), OAUTH_KV: memKV(), AI_SPEND: memKV(),
  // D4803 (#4803): the backup and drill markers the Security pass reads.
  BACKUPS: securityBackups(NOW),
  // D8527 (#8527): the data room's download mints a link and reads nothing from storage.
  // D10613 (#10613): a packet's frozen summary is kept, so its recipient can read it back.
  FILES: {
    async put(k: string, v: unknown) { if (k.includes('/packets/')) packetFiles.set(k, String(v)); return { key: k }; },
    async delete(k: string) { packetFiles.delete(k); },
    async get(k: string) { return packetFiles.has(k) ? { text: async () => packetFiles.get(k) } : null; },
  },
};
const ctx: any = { waitUntil() {}, passThroughOnException() {} };
// D8529 (#8529): the mailer runs, and its messages land in this outbox (`_outbox.ts`), never in a real inbox.
const mail = installOutbox();
Object.assign(env, mail.env, { PUBLIC_BASE_URL: ORIGIN });
const token = await createJWT(env, venture.founderUserId, `synthetic-${venture.founderUserId}@example.invalid`, 'founder');

/** One card per structure: a heading in the first area, then a line of body text, a figure, a list. */
function structureCard(s: typeof STRUCTURES[number], n: number) {
  const blocks = s.areas.map((a, i) => {
    const grid = { c1: a.c1, c2: a.c2, r1: a.r1, r2: a.r2 };
    if (i === 0) return { id: `b${i + 1}`, kind: 'text', style: 'heading', grid, text: s.label };
    if (a.role === 'metric' || (i % 3 === 1 && a.r2 - a.r1 >= 1)) return { id: `b${i + 1}`, kind: 'metric', grid, label: 'Synthetic figure', value: String(10 + i) };
    if (i % 3 === 2) return { id: `b${i + 1}`, kind: 'text', style: 'list', grid, text: 'First point\nSecond point' };
    return { id: `b${i + 1}`, kind: 'text', style: 'paragraph', grid, text: `${s.use}.` };
  });
  return { layout: 'title', title: `${n}. ${s.label}`, structure: s.id, areas: s.areas, blocks, notes: '' };
}

const THEMES = Object.keys(BASE_THEMES);
const matrix: Array<{ projectId: number; theme: string; aspect: string; deckId: number }> = [];
let nextProject = 100;
let nextDeck = 1000;
for (const theme of THEMES) {
  for (const aspect of ASPECTS) {
    const projectId = nextProject++;
    const deckId = nextDeck++;
    db.prepare('INSERT INTO projects (id, name, founder_id) VALUES (?, ?, ?)').run(projectId, `Synthetic ${theme} ${aspect}`, venture.founderId);
    db.prepare('INSERT INTO pitch_decks (id, project_id, version, title, slides, is_current, created_by, created_at, theme_json) VALUES (?, ?, 1, ?, ?, 1, ?, ?, ?)')
      .run(deckId, projectId, 'Every structure', JSON.stringify(STRUCTURES.map((s, i) => structureCard(s, i + 1))), venture.founderUserId, SAVED_AT,
        JSON.stringify({ kind: theme, background: null, ...(aspect === '4:3' ? { aspect } : {}) }));
    matrix.push({ projectId, theme, aspect, deckId });
  }
}

// A separate deck for destructive draft tests. Its saved version never changes.
const draftRecovery = { projectId: 190, deckId: 1090 };
db.prepare('INSERT INTO projects (id, name, founder_id) VALUES (?, ?, ?)').run(draftRecovery.projectId, 'Synthetic draft recovery', venture.founderId);
db.prepare('INSERT INTO pitch_decks (id, project_id, version, title, slides, is_current, created_by, created_at, theme_json) VALUES (?, ?, 1, ?, ?, 1, ?, ?, ?)')
  .run(draftRecovery.deckId, draftRecovery.projectId, 'Synthetic draft recovery', JSON.stringify(STRUCTURES.slice(0, 2).map((structure, i) => ({
    ...structureCard(structure, i + 1), uid: i === 0 ? 'draft-one' : 'draft-two', title: i === 0 ? 'Synthetic first card' : 'Synthetic second card',
  }))), venture.founderUserId, SAVED_AT, JSON.stringify({ kind: 'neutral_light', background: null }));

/** One call to the real Worker, as the browser would make it. */
async function api(method: string, path: string, body?: unknown) {
  const res = await worker.fetch(new Request(`${ORIGIN}${path}`, {
    method, headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }), env, ctx);
  const json: any = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`[visual] ${method} ${path} → ${res.status} ${JSON.stringify(json)}`);
  return json;
}

// The one-click build, then Accept, on the fake binding.
const brief = await api('GET', `/api/decks/new/context?project_id=${ONE_CLICK.projectId}`);
const pickBrief = brief.inferred ? { audience: brief.inferred.audience, length: brief.inferred.length } : brief.fast_path;
// D4597 (#4597): a metered build names the quote it was shown.
const priced = await api('POST', '/api/decks/new/quote', { project_id: ONE_CLICK.projectId, step: 'build', ...pickBrief });
const built = await api('POST', '/api/decks/generate', { project_id: ONE_CLICK.projectId, ...pickBrief, ...(priced.quote_uid ? { quote_uid: priced.quote_uid } : {}) });
const accepted = await api('POST', `/api/decks/proposals/${built.proposal.id}/keep-slides`, { all: true, save: true });
db.prepare('UPDATE pitch_decks SET created_at = ? WHERE project_id = ?').run(SAVED_AT, ONE_CLICK.projectId);
const oneClick = { projectId: ONE_CLICK.projectId, deckId: accepted.deck.id, cards: accepted.deck.slides.length, theme: 'neutral_light', aspect: '16:9' };

// D9197 (#9197): /api/auth/me also carries the account's `shell` reads (theme, explainers, onboarding progress,
// persona), and the app takes them in place of the separate reads. The specs set those through the separate
// reads (`/api/settings/appearance` for dark, `/api/onboarding/progress` for a finished profile), so this
// server answers /api/auth/me without `shell`: left in, the seeded light theme and this admin's unfinished
// onboarding overrode what each spec asked for. The shell itself is covered by the Worker and unit tests.
const withoutShell = ({ shell: _shell, ...account }: any) => account;

// D4803 (#4803): HQ Security's scenario and its Super Admin's session (`_security_seed.ts`).
const security = { ...(await seedSecurity(db, env, NOW)), user: null as unknown };
security.user = await worker.fetch(new Request(`${ORIGIN}/api/auth/me`, { headers: { Authorization: `Bearer ${security.token}` } }), env, ctx)
  .then((r) => r.json()).then(withoutShell).catch(() => ({ ...SECURITY_ADMIN, role: 'admin', is_super_admin: 1 }));

// D4812 (#4812, part 8): the fund Fund Admin's browser pass reads, as that Super Admin (`_fund_admin_seed.ts`).
const fundAdmin = seedFundAdmin(db, NOW, SECURITY_ADMIN.id);

// D8529 (#8529): two accounts per width for the account journey (`_account_journey_seed.ts`).
const journey = await seedAccountJourney(db, env);

// D8527 (#8527): one isolated owner, co-founder and stranger per stale-access scenario (`_venturespace_seed.ts`).
const venturespace = await seedVentureSpace(db, env);

// D6000 (#6000): a founder's Customer research index, one venture with every review state and one with none (`_research_index_seed.ts`).
const researchIndex = await seedResearchIndex(db, env);

// D10654 (#10654): a partner firm of two with one accepted engagement, per width and theme (`_service_comparisons_seed.ts`).
const serviceComparisons = await seedServiceComparisons(db, env);

// D10640 (#10640): one operating partner firm per width and theme, with a scope to hand off (`_partner_opportunities_seed.ts`).
const partnerOpportunities = await seedPartnerOpportunities(db, env);

const me = await api('GET', '/api/auth/me').then(withoutShell).catch(() => null);
const manifest = { token, user: me ?? { id: venture.founderUserId, role: 'founder', founder_id: venture.founderId }, themes: THEMES, aspects: ASPECTS, structures: STRUCTURES.map((s) => s.id), matrix, oneClick, draftRecovery, security, fundAdmin, journey, venturespace, researchIndex, serviceComparisons, partnerOpportunities };

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain',
};

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', ORIGIN);
    if (url.pathname === '/__visual/manifest') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(manifest));
      return;
    }
    if (url.pathname === '/__visual/outbox') {
      const to = url.searchParams.get('to');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(mail.outbox.filter((m) => !to || m.to.toLowerCase().includes(to.toLowerCase()))));
      return;
    }
    if (url.pathname.startsWith('/api/')) {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
      const out = await worker.fetch(new Request(`${ORIGIN}${url.pathname}${url.search}`, {
        method: req.method, headers, ...(chunks.length && req.method !== 'GET' && req.method !== 'HEAD' ? { body: Buffer.concat(chunks) } : {}),
      }), env, ctx);
      const head: Record<string, string> = {};
      out.headers.forEach((v, k) => { head[k] = v; });
      if (url.pathname === '/api/auth/me' && out.ok) {
        const account = withoutShell(await out.json());
        delete head['content-length'];
        res.writeHead(out.status, head);
        res.end(JSON.stringify(account));
        return;
      }
      res.writeHead(out.status, head);
      res.end(Buffer.from(await out.arrayBuffer()));
      return;
    }
    // The SPA: a file under docs/ when there is one, else the shell (Workers' single-page-application fallback).
    const rel = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, '');
    let file = join(DOCS, rel);
    if (!file.startsWith(DOCS) || !existsSync(file) || statSync(file).isDirectory()) {
      const index = join(DOCS, rel, 'index.html');
      file = file.startsWith(DOCS) && existsSync(index) && !url.pathname.startsWith('/raise') ? index : join(DOCS, 'index.html');
    }
    res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' });
    res.end(readFileSync(file));
  } catch (e) {
    // Keep a diagnostic classification, without exception messages, paths or stack contents.
    reportPrivateError('visual_request', e);
    res.writeHead(500, { 'content-type': 'text/plain' });
    res.end('The visual test server could not answer this request.');
  }
});
server.listen(PORT, '127.0.0.1', () => console.log(`[visual] serving docs/ and the Worker on ${ORIGIN}; ${matrix.length} matrix ventures, one-click deck ${oneClick.deckId} (${oneClick.cards} cards)`));
