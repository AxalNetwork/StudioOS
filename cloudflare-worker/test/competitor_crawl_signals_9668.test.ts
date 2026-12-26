/**
 * D9668 (#9668, part of #7836) — a page that answers proves only that it was fetched.
 *
 * Held here, with every page served from the crawl cache (`competitor_cached_fetches`) and no network or model:
 *   - the direct candidate crawl (`collectCandidateCrawl`, the explicit and hand-added paths) of a site whose
 *     careers, jobs, blog and news pages all answer emits no `hiring` and no `content` signal;
 *   - a full run (`runCompetitorAnalysis`) over the same kind of site has an empty `activity_signals`;
 *   - every page that answered is still a captured source with its kind, and "Public site crawled" still counts
 *     them;
 *   - the pricing hint and its `Public pricing` signal are unchanged.
 *
 * Run with:
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/competitor_crawl_signals_9668.test.ts
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { withGuard } from './_guard_stub.mjs';
import { classifyReply } from './_classify_stub.mjs';
import { collectCandidateCrawl, runCompetitorAnalysis, type Candidate } from '../src/services/competitorAnalysis.ts';
import { normalizeUrl, pagesForDomain } from '../src/services/webFetch.ts';

// No page in this file is fetched over the network: a cache miss would reach `fetch`, and that fails the test.
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: unknown) => { throw new Error(`network fetch in a cache-only test: ${String(input)}`); }) as typeof fetch;
after(() => { globalThis.fetch = realFetch; });

const ME = 9668;

async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** A fresh schema whose crawl cache answers 200 for every page a deep crawl of `homepage` reads. */
async function siteThatAnswers(homepage: string) {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  const expires = '2999-01-01T00:00:00.000Z'; // never stale: the cache read compares it with today
  for (const page of pagesForDomain(homepage, 'deep')) {
    const url = normalizeUrl(page)!;
    const path = new URL(url).pathname;
    const pricing = /pric|plan/.test(path) ? JSON.stringify(['Team €49 per seat per month']) : '[]';
    db.prepare(
      `INSERT INTO competitor_cached_fetches (url_hash, url, status, title, description, text, headings_json, pricing_json, fetched_at, expires_at)
       VALUES (?, ?, 200, ?, '', ?, ?, ?, '2026-12-08T22:00:00Z', ?)`,
    ).run(await sha256Hex(url), url, `Page ${path}`, `Invented text for ${path}.`, JSON.stringify([`Heading ${path}`]), pricing, expires);
  }
  return { db, env: { DB: d1Over(db) } as any };
}

const candidate = (url: string): Candidate => ({
  id: 'cand-9668', name: 'Northwind Jobs Fixture', domain: new URL(url).hostname, url, category: 'direct',
  relevance_score: 50, scores: { industry: 50, icp: 50, geo: 50, problem: 50, signal: 50 },
  summary: '', details: {}, origin: 'manual', position: 0,
});

test('the direct crawl: careers, jobs, blog and news pages that answer are sources, never hiring or content signals', async () => {
  // The host itself names jobs, so every page's URL matches the old /career|job/ test, and /blog and /news are read.
  const home = 'https://northwindjobsfixture.com';
  const { env } = await siteThatAnswers(home);
  const { sources, signals } = await collectCandidateCrawl(env, ME, 'an-9668', candidate(home), 'deep');

  const read = pagesForDomain(home, 'deep').slice(0, 8); // a deep crawl reads at most 8 pages
  assert.equal(sources.length, read.length, 'every page that answered is captured');
  assert.ok(sources.every((s) => s.status === 200 && s.candidate_id === 'cand-9668'));
  assert.ok(sources.some((s) => /\/blog$/.test(s.url)) && sources.some((s) => /\/news$/.test(s.url)), 'the blog and news pages were read');

  assert.deepEqual(signals.filter((s) => s.signal_type === 'hiring' || s.signal_type === 'content'), [], 'reachability is not activity');
  const crawled = signals.filter((s) => s.label === 'Public site crawled');
  assert.equal(crawled.length, 1);
  assert.equal(crawled[0].detail, `${read.length} page(s) captured`);
  const pricing = signals.filter((s) => s.signal_type === 'pricing');
  assert.deepEqual(pricing.map((s) => [s.label, s.detail]), [['Public pricing', 'Team €49 per seat per month'], ['Public pricing', 'Team €49 per seat per month']]);
  assert.deepEqual(signals.map((s) => s.signal_type).sort(), ['pricing', 'pricing', 'web']);
});

test('a full run: no activity_signals from pages that merely answered, and the sources keep their kinds', async () => {
  const { db, env } = await siteThatAnswers('https://northwindjobsfixture.com');
  // D7836: a run reads only the site its directory record holds; it builds none from the name.
  db.prepare("INSERT INTO research_company_directory (uid, name, website, source_name, source_url, as_of) VALUES ('co-9668', 'Northwind Jobs Fixture', 'https://northwindjobsfixture.com', 'Fixture', 'https://source.example', '2026-12-01')").run();
  // D7837: a company is a competitor only with a class its pages support, so the class question is answered here.
  db.prepare("INSERT INTO users (id, email, name, role) VALUES (?, 'me@example.test', 'Mia Member', 'founder')").run(ME);
  db.prepare('INSERT INTO ai_topup_accounts (user_id, balance_microusd) VALUES (?, 5000000)').run(ME);
  env.AI = withGuard({ run: async (_m: string, input: any) => classifyReply(input) ?? { response: '{}' } });
  const res = await runCompetitorAnalysis(env, ME, 'an-9668-run', {
    market: 'Invented market', known_competitors: 'Northwind Jobs Fixture', depth: 'deep',
  } as any, undefined, { directory: true });

  assert.equal(res.candidates.length, 1);
  assert.deepEqual(res.output.activity_signals, []);
  assert.deepEqual(res.signals.filter((s) => s.signal_type === 'hiring' || s.signal_type === 'content'), []);
  const kinds = new Set(res.sources.filter((s) => s.status === 200).map((s) => s.kind));
  assert.ok(kinds.size > 1, `captured sources keep their kinds: ${[...kinds].join(', ')}`);
  assert.equal(res.signals.filter((s) => s.label === 'Public site crawled').length, 1);
});
