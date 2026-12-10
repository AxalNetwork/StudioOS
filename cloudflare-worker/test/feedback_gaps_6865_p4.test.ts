/**
 * D6865 part 4 (#6865) — the Worker half of Grow › Feedback v2's remaining canvas gaps, on real SQLite:
 *   - GR-23: each roadmap item the theme led to carries its Build column, how many of the theme's items it
 *     carries and its address; the theme's open items no roadmap item carries are counted; revenue is listed
 *     per company, currencies apart.
 *   - GR-26: Close the loop's rows carry the email, the company, whether they asked to be told, and a Due row's
 *     Write email draft (the same draft Mark told returns). The read stays a writer's: an advisor is refused it
 *     and still reads the counts, with no email anywhere.
 * Every venture, person, company and amount below is invented; emails use the reserved `.invalid` domain.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/feedback_gaps_6865_p4.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { SignJWT } from 'jose';

import cycleGrow from '../src/routes/cycle_grow.ts';
import { toldMailto } from '../src/services/feedbackLoop.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { freshSchema } from './_schema_once.mjs';

const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const FOUNDER = 1; const ADVISOR = 3;
const PA = 7; const PB = 8;
const NOW = Date.now(); // clock-ok: relative
const DAY = (ago: number) => new Date(NOW - ago * 86_400_000).toISOString().slice(0, 10);

function fixture() {
  const db = freshSchema();
  db.exec(`INSERT INTO founders (id, name, email) VALUES (10, 'Founder A', 'fa@example.invalid'), (20, 'Founder B', 'fb@example.invalid');`);
  const u = db.prepare('INSERT INTO users (id, email, name, role, founder_id) VALUES (?, ?, ?, ?, ?)');
  u.run(FOUNDER, 'founder@example.invalid', 'Fay Founder', 'founder', 10);
  u.run(ADVISOR, 'advisor@example.invalid', 'Ada Advisor', 'founder', null);
  db.exec(`INSERT INTO projects (id, name, founder_id) VALUES (${PA}, 'Plover Labs', 10), (${PB}, 'Wren Works', 20);
    INSERT INTO project_members (project_id, user_id, role, status) VALUES (${PA}, ${ADVISOR}, 'advisor', 'accepted');
    INSERT INTO roadmap_okrs (id, project_id, objective, kanban_status, feedback_theme) VALUES
      (1, ${PA}, 'Sample export v2', 'next', 'Sample theme'),
      (2, ${PA}, 'Sample export v1', 'done', NULL),
      (3, ${PA}, 'Unrelated item', 'now', NULL),
      (4, ${PB}, 'Other venture item', 'now', 'Sample theme');
    INSERT INTO product_feedback (uid, project_id, body, source, theme, status, from_name, from_email, from_company, notify_on_ship, shipped_on, told_at, told_via, roadmap_item_ref, roadmap_item_label) VALUES
      ('g1', ${PA}, 'Please add a sample export', 'customer', 'Sample theme', 'shipped', 'Avery Quill', 'avery@quill.invalid', 'Quill Yard', 1, '${DAY(5)}', NULL, NULL, '2', 'Sample export v1'),
      ('g2', ${PA}, 'Export per site', 'customer', 'Sample theme', 'shipped', 'Bo Lark', NULL, 'Lark Mill', 1, '${DAY(5)}', NULL, NULL, '2', 'Sample export v1'),
      ('g3', ${PA}, 'Spreadsheet please', 'customer', 'Sample theme', 'shipped', 'Cy Tern', 'cy@tern.invalid', NULL, 1, '${DAY(5)}', '${DAY(1)}', 'call', NULL, NULL),
      ('g4', ${PA}, 'Weekly file', 'customer', 'Sample theme', 'planned', 'Di Rook', 'di@rook.invalid', 'Rook Co', 1, NULL, NULL, NULL, '1', 'Sample export v2'),
      ('g5', ${PA}, 'Export would help', 'customer', 'Sample theme', 'open', 'Ed Wren', 'ed@wren.invalid', 'Quill Yard', 0, NULL, NULL, NULL, NULL, NULL),
      ('g6', ${PA}, 'CSV', 'team', 'Sample theme', 'open', NULL, NULL, NULL, 0, NULL, NULL, NULL, NULL, NULL),
      ('g7', ${PA}, 'Shipped and quiet', 'customer', 'Sample theme', 'shipped', 'Fi Moss', 'fi@moss.invalid', NULL, 0, '${DAY(5)}', NULL, NULL, NULL, NULL);
    INSERT INTO revenue_entries (uid, project_id, customer, amount_cents, currency, revenue_type, received_on, source, verification) VALUES
      ('r1', ${PA}, 'Quill Yard', 50000, 'usd', 'recurring', '${DAY(10)}', 'manual', 'manual'),
      ('r2', ${PA}, 'Quill Yard', 20000, 'eur', 'recurring', '${DAY(12)}', 'manual', 'manual'),
      ('r3', ${PA}, 'Lark Mill', 30000, 'usd', 'recurring', '${DAY(20)}', 'manual', 'manual');`);
  return { db, env: { JWT_SECRET, ENVIRONMENT: 'development', DB: d1Over(db) } as any };
}

const app = new Hono<any>();
app.route('/api/cycles/grow', cycleGrow);
async function call(f: { env: any }, who: number, path: string) {
  const token = await new SignJWT({ user_id: who, role: 'founder' }).setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const res = await app.fetch(new Request(`http://t${path}`, { headers: { Authorization: `Bearer ${token}` } }),
    f.env, { waitUntil() {}, passThroughOnException() {} } as any);
  const text = await res.text();
  return { status: res.status, body: JSON.parse(text) as any, text };
}
const weight = (f: any, who = FOUNDER) => call(f, who, `/api/cycles/grow/feedback/weight?project=${PA}&theme=${encodeURIComponent('Sample theme')}`);

test('GR-23: each roadmap item it led to, with its column, the theme items it carries and its address; open items on none are counted', async () => {
  const f = fixture();
  const w = await weight(f);
  assert.equal(w.status, 200, w.text);
  assert.deepEqual(w.body.roadmap_items, [
    { id: 1, label: 'Sample export v2', state: 'Next', items: 1, href: `/build/product-roadmap/1?project=${PA}` },
    { id: 2, label: 'Sample export v1', state: 'Done', items: 2, href: `/build/product-roadmap/2?project=${PA}` },
  ], 'item 1 is named for the theme, item 2 is carried by its items; item 3 and another venture\'s item 4 are not');
  assert.equal(w.body.open_not_on_roadmap, 2, 'g5 and g6 are open with no roadmap item; g3 and g7 are not open');
});

test('GR-23: revenue per company, each currency apart, named exactly as on the ledger', async () => {
  const f = fixture();
  const w = (await weight(f)).body;
  assert.deepEqual(w.revenue.by_company, [
    { company: 'Lark Mill', amounts: [{ currency: 'USD', cents: 30000 }] },
    { company: 'Quill Yard', amounts: [{ currency: 'EUR', cents: 20000 }, { currency: 'USD', cents: 50000 }] },
  ]);
  const rook = w.people.find((p: any) => p.company === 'Rook Co');
  assert.equal(rook.revenue, null, 'a company with no ledger revenue is null, never 0');
  assert.equal(rook.items, 1);
});

test('GR-26: loop rows carry email, company and whether they asked; only a Due row with an email carries the draft', async () => {
  const f = fixture();
  const w = (await weight(f)).body;
  const by = Object.fromEntries(w.loop.map((r: any) => [r.uid, r]));
  assert.deepEqual([by.g1.email, by.g1.company, by.g1.asked, by.g1.state], ['avery@quill.invalid', 'Quill Yard', true, 'due']);
  assert.equal(by.g1.mailto, toldMailto({ from_email: 'avery@quill.invalid', from_name: 'Avery Quill', body: 'Please add a sample export', roadmap_item_label: 'Sample export v1' }));
  assert.match(by.g1.mailto, /^mailto:avery%40quill\.invalid\?subject=It%20shipped&body=Hi%20Avery%20Quill/);
  assert.deepEqual([by.g2.email, by.g2.state, by.g2.mailto], [null, 'due', null], 'Due with no email: no draft');
  assert.deepEqual([by.g3.state, by.g3.mailto, by.g3.asked], ['told', null, true], 'Told: no draft');
  assert.deepEqual([by.g4.state, by.g4.mailto, by.g4.asked], ['cannot', null, true], 'Not shipped yet: asked, no draft');
  assert.deepEqual([by.g7.state, by.g7.asked, by.g7.mailto], ['cannot', false, null], 'Did not ask: no draft');
  // N of M told: one told of the four who asked.
  assert.equal(w.loop.filter((r: any) => r.asked).length, 4);
});

test('Mark told returns the same draft the Due row carried', async () => {
  const f = fixture();
  const before = (await weight(f)).body.loop.find((r: any) => r.uid === 'g1').mailto;
  const token = await new SignJWT({ user_id: FOUNDER, role: 'founder' }).setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const res = await app.fetch(new Request('http://t/api/cycles/grow/feedback/told', { method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ project: PA, uids: ['g1'], via: 'email' }) }),
  f.env, { waitUntil() {}, passThroughOnException() {} } as any);
  const out = await res.json() as any;
  assert.equal(res.status, 200);
  assert.equal(out.told[0].mailto, before);
});

test('an advisor is refused the weight read and still gets the counts, with no email anywhere', async () => {
  const f = fixture();
  const w = await weight(f, ADVISOR);
  assert.equal(w.status, 403);
  assert.doesNotMatch(w.text, /invalid|Quill|Avery/);
  const list = await call(f, ADVISOR, `/api/cycles/grow/modules/product-improvement?project=${PA}&page_size=50`);
  assert.equal(list.status, 200);
  assert.equal(list.body.parts.counts.items, 7);
  assert.doesNotMatch(list.text, /@[a-z]+\.invalid/, 'no email reaches an advisor');
  for (const x of list.body.records.rows) assert.equal('from_email' in x, false);
});

// 11 Dec follow-up (#10153 tasks 13, 14, 19, 27): one person asking twice, company figures counted once, the
// theme's items reconciled across roadmap rows, and the status counts. All data invented.
const ASK_AGAIN = `INSERT INTO product_feedback (uid, project_id, body, source, theme, status, from_name, from_email, from_company, notify_on_ship)
  VALUES ('g8', ${PA}, 'Export again', 'customer', 'Sample theme', 'open', 'Avery Quill', 'avery@quill.invalid', 'Quill Yard', 0);`;

test('GR-23: one person asking twice is one row with two items, and the people count does not grow', async () => {
  const f = fixture();
  const before = (await weight(f)).body;
  f.db.exec(ASK_AGAIN);
  const w = (await weight(f)).body;
  const avery = w.people.filter((p: any) => p.name === 'Avery Quill');
  assert.equal(avery.length, 1, 'one row per person');
  assert.equal(avery[0].items, 2, 'g1 and g8');
  assert.equal(w.distinct_people, before.distinct_people, 'a second request is not a second person');
  assert.equal(w.items, before.items + 1);
});

test('GR-23: two people at one company share its figure, and the totals count that company once', async () => {
  const f = fixture();
  const w = (await weight(f)).body;
  const quill = w.people.filter((p: any) => p.company === 'Quill Yard');
  assert.deepEqual(quill.map((p: any) => p.name).sort(), ['Avery Quill', 'Ed Wren']);
  for (const p of quill) assert.deepEqual(p.revenue, [{ currency: 'EUR', cents: 20000 }, { currency: 'USD', cents: 50000 }]);
  // by_currency is the sum over by_company, so Quill Yard is not counted twice; currencies are never added together.
  const sum = new Map<string, number>();
  for (const c of w.revenue.by_company) for (const a of c.amounts) sum.set(a.currency, (sum.get(a.currency) ?? 0) + a.cents);
  assert.deepEqual(w.revenue.by_currency, [...sum].sort().map(([currency, cents]) => ({ currency, cents })));
  assert.deepEqual(w.revenue.by_currency, [{ currency: 'EUR', cents: 20000 }, { currency: 'USD', cents: 80000 }]);
  assert.equal(w.revenue.by_company.filter((c: any) => c.company === 'Quill Yard').length, 1);
});

test('GR-23: the theme items reconcile: carried by a roadmap item, open on none, or closed on none', async () => {
  const f = fixture();
  f.db.exec(ASK_AGAIN);
  const w = (await weight(f)).body;
  const carried = w.roadmap_items.reduce((n: number, r: any) => n + r.items, 0);
  const closedOnNone = (f.db.prepare(`SELECT COUNT(*) AS n FROM product_feedback WHERE project_id = ? AND theme = 'Sample theme'
    AND status <> 'open' AND (roadmap_item_ref IS NULL OR roadmap_item_ref = '')`).get(PA) as any).n;
  assert.equal(carried, 3, 'g1 and g2 on item 2, g4 on item 1');
  assert.equal(w.open_not_on_roadmap, 3, 'g5, g6 and the new g8');
  assert.equal(carried + w.open_not_on_roadmap + closedOnNone, w.items, 'every item is in exactly one place');
  assert.deepEqual(w.by_status, { open: 3, planned: 1, shipped: 4 });
  assert.equal(Object.values(w.by_status).reduce((a: any, b: any) => a + b, 0), w.items);
});
