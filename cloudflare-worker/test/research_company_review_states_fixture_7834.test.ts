/**
 * #7834 (S25): what the Markets, Geographies and Sector reads count over `_company_review_states_7834.ts`, next to the
 * Companies directory's count over the same records. Prepared by S13 for S25; S25 decides what to keep.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/research_company_review_states_fixture_7834.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import research from '../src/routes/research.ts';
import researchSectors from '../src/routes/research_sectors.ts';
import researchMarkets from '../src/routes/research_markets.ts';
import { companyReviewStatesFixture, FIXTURE_COUNTRY, FIXTURE_MARKET, RAW_COUNT, SERVED_COUNT } from './_company_review_states_7834.ts';

const app = new Hono<any>().route('/api/research', research).route('/api/research', researchSectors).route('/api/research', researchMarkets);
app.onError((e, c) => c.json({ detail: e.message }, e.message === 'Unauthorized' ? 401 : 500));

async function get(env: any, who: number, path: string) {
  const token = await new SignJWT({ user_id: who, role: 'admin' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h')
    .sign(new TextEncoder().encode(env.JWT_SECRET));
  const res = await app.fetch(new Request(`http://t${path}`, { headers: { Authorization: `Bearer ${token}` } }), env, { waitUntil() {}, passThroughOnException() {} } as any);
  return { status: res.status, body: await res.json() as any };
}

/** Every count of the fixture's companies each read gives, by name. */
async function counts(env: any, who: number) {
  const out: Record<string, unknown> = {};
  const dir = await get(env, who, '/api/research/company-directory');
  out['company-directory total'] = dir.body.total;
  const markets = await get(env, who, '/api/research/markets?limit=200');
  out['markets list'] = markets.body.items?.find((m: any) => m.slug === FIXTURE_MARKET)?.company_count;
  const market = await get(env, who, `/api/research/markets/${FIXTURE_MARKET}`);
  out['market page count'] = market.body.company_count ?? market.body.item?.company_count;
  out['market page rows'] = (market.body.companies ?? market.body.item?.companies)?.length;
  const geos = await get(env, who, '/api/research/geographies?limit=300');
  out['geographies list'] = geos.body.items?.find((g: any) => g.code === FIXTURE_COUNTRY.code)?.company_count;
  const geo = await get(env, who, `/api/research/geographies/${FIXTURE_COUNTRY.code}`);
  out['country page count'] = geo.body.company_count ?? geo.body.item?.company_count;
  out['country page rows'] = (geo.body.companies ?? geo.body.item?.companies)?.length;
  const sectors = await get(env, who, '/api/research/sectors');
  const sector = (sectors.body.items ?? sectors.body.sectors ?? []).find((s: any) => s.company_count > 0);
  out['sectors list'] = sector?.company_count;
  if (sector) {
    const page = await get(env, who, `/api/research/sectors/${sector.slug}`);
    out['sector page count'] = page.body.company_count ?? page.body.item?.company_count;
    out['sector page rows'] = (page.body.companies ?? page.body.item?.companies)?.length;
  }
  return out;
}

test('the Companies directory counts only the listed record of the fixture', async () => {
  const { env, reviewer } = companyReviewStatesFixture();
  const dir = await get(env, reviewer, '/api/research/company-directory');
  assert.equal(dir.status, 200);
  assert.equal(dir.body.total, SERVED_COUNT);
  assert.deepEqual(dir.body.items.map((i: any) => i.uid), ['co-listed']);
});

// #7834 Done when: "A held fixture record is absent from market, geography and sector company lists and counts." Before
// #7834 every read below counts the raw directory (RAW_COUNT). The todo reports the numbers and fails no run.
test('#7834 target: every Markets, Geographies and Sector count equals the directory count', { todo: 'waits on #7834 (S25)' }, async () => {
  const { env, reviewer } = companyReviewStatesFixture();
  const got = await counts(env, reviewer);
  const want = Object.fromEntries(Object.keys(got).map((k) => [k, SERVED_COUNT]));
  assert.deepEqual(got, want, `raw directory counts ${RAW_COUNT}`);
});
