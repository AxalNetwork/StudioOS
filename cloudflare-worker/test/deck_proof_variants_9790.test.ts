/**
 * D9790 (#9790) — the ◇ backend items of the Pitch Studio proof and variants
 * canvas (D4839 part 2):
 *
 *   1. an investor asks for the data room from the shared deck: one open
 *      request per investor (and link), seen in the founder's queue, no grant;
 *   2. the founder's count of the figures that carry proof;
 *   3. which figure an investor proved, on the founder's per-link analytics;
 *   4. renaming and deleting a variant, refused while a live link opens it;
 *   5. button clicks by investor and by period, adding up to the total.
 *
 * Every read and write is scoped to the deck's venture: another venture's
 * founder is refused. In-memory SQLite: the baseline and every post-cutoff
 * migration, this issue's included. Every person, venture, figure and address
 * is invented (`.invalid`); no file is read, no model is called, nothing is sent.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/deck_proof_variants_9790.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';

import decks from '../src/routes/decks.ts';
import deckProof from '../src/routes/deck_proof.ts';
import deckMedia from '../src/routes/deck_media.ts';
import deckInvestorLinks from '../src/routes/deck_investor_links.ts';
import deckShareActions from '../src/routes/deck_share_actions.ts';
import { createDeckLink } from '../src/services/raiseWriters.ts';
import { readRequests } from '../src/services/dataRoomRequests.ts';
import { ensureProjectMembershipSchema } from '../src/services/projectAccess.ts';
import { CONTRACTS } from '../src/contracts/index.ts';
import { contractErrors } from '../src/contracts/validate.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { loadSchema } from './_schema_once.mjs';

const JWT_SECRET = 'synthetic-d9790-only-not-a-real-credential'.repeat(2);
const P = 11, OTHER_P = 12;
const DECK = 21, OTHER_DECK = 22;
const PROSPECT = 31;
const FOUNDER = 41, OTHER = 42, INVESTOR = 43, STRANGER = 44, ADMIN = 45;

const bind = (record_ref: string, source_key = 'dataroom.revenue_plan') => ({ source_key, record_ref, grade: 'Sourced', as_of: '2026-11-01', snapshot_hash: 'h' });
const REF = { open: 'dataroom:f-plan:v2:p3', head: 'dataroom:f-head:v1:p1', old: 'dataroom:f-old:v1:p2' };
const SLIDES = [
  {
    uid: 'k-plan', title: 'Synthetic plan',
    fields: [
      { key: 'plan_revenue', label: 'Revenue plan', kind: 'paragraph', value: '$3.1M', binding: bind(REF.open) },
      // A second figure citing the same page: two figures, one ref.
      { key: 'plan_margin', label: 'Margin plan', kind: 'paragraph', value: '41%', binding: bind(REF.open) },
      // A bank figure is never sent, so never counted.
      { key: 'bank_balance', label: 'Bank', kind: 'paragraph', value: '$90,000', binding: bind(REF.head) },
    ],
    blocks: [{ id: 'b1', kind: 'button', url: 'https://example.invalid/book', label: 'Book a call', grid: { c1: 1, r1: 5, c2: 3, r2: 5 } }],
  },
  {
    uid: 'k-grid', title: 'Synthetic grid',
    blocks: [
      { id: 'm-head', kind: 'metric', binding: bind(REF.head, 'dataroom.headcount_plan') },
      // Cited from v1 of a file since replaced: stale, not counted.
      { id: 'm-old', kind: 'metric', binding: bind(REF.old, 'dataroom.contract_count') },
    ],
  },
  { uid: 'k-ask', title: 'Synthetic ask', fields: [{ key: 'ask_amount_usd', label: 'Ask', kind: 'paragraph', value: '$2M' }] },
];

async function fixture() {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  loadSchema(db);
  const u = db.prepare('INSERT INTO users (id, role, founder_id, name, email, is_active, email_verified, subscription_tier) VALUES (?, ?, ?, ?, ?, 1, 1, ?)');
  u.run(FOUNDER, 'founder', 901, 'Wren Founder', 'wren@founder.invalid', 'studio');
  u.run(OTHER, 'founder', 902, 'Otto Elsewhere', 'otto@elsewhere.invalid', 'studio');
  u.run(INVESTOR, 'investor', null, 'Ines Quill', 'ines@northpier.invalid', 'free');
  u.run(STRANGER, 'investor', null, 'Sol Stranger', 'sol@stranger.invalid', 'free');
  u.run(ADMIN, 'admin', null, 'Ada Admin', 'ada@admin.invalid', 'free');
  const ss = db.prepare("INSERT INTO user_sessions (user_id, jti, factor, created_at) VALUES (?, ?, 'totp', datetime('now'))");
  for (const id of [FOUNDER, OTHER, INVESTOR, STRANGER, ADMIN]) ss.run(id, `j-${id}`);
  db.exec(`INSERT INTO projects (id, uid, name, founder_id, sector, stage) VALUES (${P}, 'proj-heron', 'Heron Works', 901, 'Climate', 'seed'), (${OTHER_P}, 'proj-other', 'Other Works', 902, 'Health', 'seed')`);
  const d = db.prepare('INSERT INTO pitch_decks (id, project_id, version, slides, title, is_current, created_at) VALUES (?, ?, 1, ?, ?, 1, ?)');
  d.run(DECK, P, JSON.stringify(SLIDES), 'Synthetic seed deck', '2026-11-20 09:00:00');
  d.run(OTHER_DECK, OTHER_P, JSON.stringify([{ uid: 'o-1', title: 'Theirs', blocks: [] }]), 'Other deck', '2026-11-20 09:00:00');
  // The prospect's email differs in case from the account's: the same address.
  db.prepare("INSERT INTO raise_prospects (id, uid, project_id, name, firm, email, stage) VALUES (?, 'p-31', ?, 'Ines Quill', 'North Pier Fund', 'Ines@NorthPier.invalid', 'diligence')").run(PROSPECT, P);
  const f = db.prepare(`INSERT INTO data_room_files (uid, project_id, name, r2_key, visibility, access_tier, deck_source, deck_source_revision, deck_extract_state)
    VALUES (?, ?, ?, ?, 'open', 'invited', 1, ?, 'done')`);
  f.run('f-plan', P, 'Plan.xlsx', 'data-room/11/f-plan', 2);
  f.run('f-head', P, 'Headcount.csv', 'data-room/11/f-head', 1);
  f.run('f-old', P, 'Contracts.pdf', 'data-room/11/f-old', 2);
  const env: any = { DB: d1Over(db), JWT_SECRET, ENVIRONMENT: 'development', FILES: {} };
  await ensureProjectMembershipSchema(env);
  const app = new Hono<any>()
    .route('/api/decks', deckProof).route('/api/decks', deckMedia).route('/api/decks', deckInvestorLinks)
    .route('/api/decks', deckShareActions).route('/api/decks', decks);
  app.onError((err: any, c) => c.json({ detail: err.message }, (AUTH_ERROR_STATUSES[err.message] || 500) as any));
  return { db, env, app, close: () => db.close() };
}
type F = Awaited<ReturnType<typeof fixture>>;

const bearer = (who: number) => new SignJWT({ user_id: who, jti: `j-${who}` }).setProtectedHeader({ alg: 'HS256' })
  .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
async function call(f: F, who: number | null, method: string, path: string, json?: unknown) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (who) headers.Authorization = `Bearer ${await bearer(who)}`;
  const res = await f.app.request(path, { method, headers, body: json === undefined ? undefined : JSON.stringify(json) }, f.env);
  return { status: res.status, body: await res.json().catch(() => null) as any };
}
async function link(f: F, body: Record<string, unknown> = {}) {
  const out = await createDeckLink(f.env, {
    projectId: P, user: { id: ADMIN, role: 'admin', email: 'ada@admin.invalid' } as any,
    body: { deck_id: DECK, prospect_id: PROSPECT, expires_days: 14, nda_required: true, include: { evidence: true }, ...body },
  });
  return { id: Number(out.id), token: out.share_path.replace('/share/deck/', '') };
}
const ask = (f: F, token: string, who: number | null = INVESTOR) => call(f, who, 'POST', `/api/decks/share/${token}/access-request`, {});
const requestRows = (f: F) => f.db.prepare('SELECT investor_user_id, source, share_token_id, state FROM data_room_access_requests ORDER BY id').all().map((r: any) => ({ ...r }));
const grantCount = (f: F) => Number((f.db.prepare('SELECT COUNT(*) AS n FROM data_room_grants').get() as any).n);

// ─────────────────────────────────────────── 1. the access request

test('D9790: an investor asks for the data room from the deck: one open request per investor and link, in the founder\'s queue, and no grant', async () => {
  const f = await fixture();
  try {
    const l = await link(f);
    const first = await ask(f, l.token);
    assert.equal(first.status, 201, JSON.stringify(first.body));
    assert.deepEqual([first.body.request.state, first.body.request.source, first.body.has_access, first.body.created], ['open', 'deck_share', false, true]);
    // Asking again on the same link is the same request.
    const again = await ask(f, l.token);
    assert.equal(again.status, 200);
    assert.equal(again.body.created, false);
    assert.deepEqual(requestRows(f), [{ investor_user_id: INVESTOR, source: 'deck_share', share_token_id: l.id, state: 'open' }], 'one row, naming the link');
    // A second link to the same investor adds no second open request on the venture.
    const second = await link(f);
    assert.equal((await ask(f, second.token)).body.created, false);
    assert.equal(requestRows(f).length, 1);
    assert.equal(grantCount(f), 0, 'a request writes no grant');

    // The founder sees it in the room's existing queue, with where it came from.
    const queue = await readRequests(f.env, P);
    assert.deepEqual(queue.map((q) => [q.investor.id, q.source, q.deck_link_id, q.state, q.has_access]), [[INVESTOR, 'deck_share', l.id, 'open', false]]);
    assert.deepEqual(await readRequests(f.env, OTHER_P), [], 'and only on its own venture');

    // Someone else signed in on the investor's link asks nothing; signed out, nothing at all.
    const stranger = await ask(f, l.token, STRANGER);
    assert.deepEqual([stranger.status, stranger.body.error], [403, 'not_the_investor']);
    assert.equal((await ask(f, l.token, null)).status, 401);
    const typed = await link(f, { prospect_id: undefined, investor_label: 'Pat Partner' });
    assert.equal((await ask(f, typed.token)).body.error, 'not_the_investor', 'a typed name names no account');
    assert.equal(requestRows(f).length, 1);

    // An investor who holds a live grant has the room: no request, and the grant is not changed.
    f.db.prepare("INSERT INTO data_room_grants (uid, project_id, investor_user_id, granted_by_user_id, status, expires_at) VALUES ('g-ines', ?, ?, ?, 'active', NULL)").run(P, INVESTOR, FOUNDER);
    f.db.prepare("UPDATE data_room_access_requests SET state = 'accepted'").run();
    const holds = await ask(f, l.token);
    assert.deepEqual([holds.status, holds.body.request, holds.body.has_access], [200, null, true]);
    assert.equal(requestRows(f).length, 1);
    assert.deepEqual({ ...(f.db.prepare('SELECT status, expires_at FROM data_room_grants').get() as any) }, { status: 'active', expires_at: null });

    // A withdrawn link is closed.
    f.db.prepare("UPDATE pitch_deck_share_tokens SET revoked_at = datetime('now'), expires_at = datetime('now', '-1 minute') WHERE id = ?").run(l.id);
    assert.equal((await ask(f, l.token)).status, 410);
  } finally { f.close(); }
});

test('D9790: the request store takes the deck source and keeps 595\'s rule of one open request per investor and venture', async () => {
  const f = await fixture();
  try {
    const cols = f.db.prepare('PRAGMA table_info(data_room_access_requests)').all().map((c: any) => c.name);
    assert.ok(cols.includes('share_token_id'));
    const sql = String((f.db.prepare("SELECT sql FROM sqlite_master WHERE name = 'data_room_access_requests'").get() as any).sql);
    assert.match(sql, /CHECK \(source IN \('round_call', 'deal_page', 'deck_share'\)\)/);
    // A plain INSERT (not OR IGNORE, which would hide a CHECK refusal) takes the deck source.
    f.db.prepare("INSERT INTO data_room_access_requests (uid, project_id, investor_user_id, source, state) VALUES ('q-deck', ?, ?, 'deck_share', 'declined')").run(P, INVESTOR);
    assert.throws(() => f.db.prepare("INSERT INTO data_room_access_requests (uid, project_id, investor_user_id, source) VALUES ('q-x', ?, ?, 'carrier_pigeon')").run(P, INVESTOR), /CHECK/);
    const ins = f.db.prepare("INSERT OR IGNORE INTO data_room_access_requests (uid, project_id, investor_user_id, source, state) VALUES (?, ?, ?, ?, 'open')");
    ins.run('q-1', P, INVESTOR, 'round_call');
    ins.run('q-2', P, INVESTOR, 'deck_share');
    assert.equal(requestRows(f).filter((r: any) => r.state === 'open').length, 1, 'the partial unique index survived the rebuild');
  } finally { f.close(); }
});

// ─────────────────────────────────────────── 2. the proof count

test('D9790: the founder\'s preview counts the figures that carry proof, with proof on and per link', async () => {
  const f = await fixture();
  try {
    const on = await link(f);
    const noNda = await link(f, { nda_required: false });
    const r = await call(f, FOUNDER, 'GET', `/api/decks/${DECK}/proof-figures`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    // Two fields citing f-plan and the headcount metric; the bank field is never sent, the replaced file is stale.
    assert.deepEqual([r.body.preview.count, r.body.preview.stale], [3, 1]);
    assert.deepEqual(r.body.preview.figures.map((x: any) => [x.card_uid, x.part, x.key, x.ref]), [
      ['k-plan', 'field', 'plan_revenue', REF.open], ['k-plan', 'field', 'plan_margin', REF.open], ['k-grid', 'block', 'm-head', REF.head],
    ]);
    const off = await call(f, FOUNDER, 'GET', `/api/decks/${DECK}/proof-figures?figures=0`);
    assert.deepEqual([off.body.preview.count, off.body.preview.stale], [2, 0], 'with figures off the metric blocks are not sent');
    const byId = new Map(r.body.links.map((x: any) => [x.id, x]));
    assert.deepEqual(byId.get(on.id), { id: on.id, proof_on: true, count: 3, stale: 1 });
    assert.deepEqual(byId.get(noNda.id), { id: noNda.id, proof_on: false, count: 0, stale: 0 }, 'proof needs the NDA on the link');
    // Venture scoping.
    assert.equal((await call(f, OTHER, 'GET', `/api/decks/${DECK}/proof-figures`)).status, 403);
    assert.equal((await call(f, null, 'GET', `/api/decks/${DECK}/proof-figures`)).status, 401);
  } finally { f.close(); }
});

// ─────────────────────────────────────────── 3. which figure was proved

test('D9790: an opened proof records its ref and link, and the founder\'s per-link analytics name the figure', async () => {
  const f = await fixture();
  try {
    const l = await link(f);
    const quiet = await link(f);
    f.db.prepare("INSERT INTO deck_share_conversions (share_token_id, deck_id, project_id, user_id, type) VALUES (?, ?, ?, ?, 'nda_signed')").run(l.id, DECK, P, INVESTOR);
    f.db.prepare("INSERT INTO data_room_grants (uid, project_id, investor_user_id, granted_by_user_id, status) VALUES ('g-ines', ?, ?, ?, 'active')").run(P, INVESTOR, FOUNDER);
    for (let i = 0; i < 2; i++) {
      const ok = await call(f, INVESTOR, 'GET', `/api/decks/share/${l.token}/proof/${encodeURIComponent(REF.open)}`);
      assert.equal(ok.status, 200, JSON.stringify(ok.body));
    }
    const rows = f.db.prepare("SELECT share_token_id, user_id, ref_id FROM deck_share_conversions WHERE type = 'proof_opened'").all().map((r: any) => ({ ...r }));
    assert.deepEqual(rows, [{ share_token_id: l.id, user_id: INVESTOR, ref_id: REF.open }, { share_token_id: l.id, user_id: INVESTOR, ref_id: REF.open }]);
    // A refused proof records nothing.
    assert.equal((await call(f, INVESTOR, 'GET', `/api/decks/share/${l.token}/proof/${encodeURIComponent(REF.old)}`)).status, 404);
    assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM deck_share_conversions WHERE type = 'proof_opened'").get()!.n, 2);

    const read = await call(f, FOUNDER, 'GET', `/api/decks/${DECK}/investor-links`);
    assert.equal(read.status, 200, JSON.stringify(read.body));
    const row = read.body.links.find((x: any) => x.id === l.id);
    assert.equal(row.analytics.proved.length, 1);
    const [p] = row.analytics.proved;
    assert.deepEqual([p.ref, p.opens], [REF.open, 2]);
    assert.ok(p.last_opened_at);
    assert.deepEqual(p.figures.map((x: any) => [x.card_index, x.card_uid, x.key]), [[0, 'k-plan', 'plan_revenue'], [0, 'k-plan', 'plan_margin']]);
    assert.deepEqual(read.body.links.find((x: any) => x.id === quiet.id).analytics.proved, [], 'a link nobody proved on lists nothing');
    assert.equal((await call(f, OTHER, 'GET', `/api/decks/${DECK}/investor-links`)).status, 403, 'another venture\'s founder is refused');
  } finally { f.close(); }
});

// ─────────────────────────────────────────── 4. rename and delete a variant

test('D9790: a variant is renamed, and deleted only when no live link opens it', async () => {
  const f = await fixture();
  try {
    const made = await call(f, FOUNDER, 'POST', `/api/decks/${DECK}/variants`, { name: 'North Pier draft', prospect_id: PROSPECT, thesis: { sectors: ['Climate'], stages: ['seed'] } });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const uid = made.body.variant.uid;

    const renamed = await call(f, FOUNDER, 'PATCH', `/api/decks/${DECK}/variants/${uid}`, { name: '  North Pier follow-up  ' });
    assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
    assert.deepEqual([renamed.body.variant.uid, renamed.body.variant.name], [uid, 'North Pier follow-up']);
    assert.equal((f.db.prepare('SELECT name FROM deck_variants WHERE uid = ?').get(uid) as any).name, 'North Pier follow-up');
    assert.deepEqual([(await call(f, FOUNDER, 'PATCH', `/api/decks/${DECK}/variants/${uid}`, { name: '  ' })).body.error], ['name_missing']);
    const missing = await call(f, FOUNDER, 'PATCH', `/api/decks/${DECK}/variants/not-a-variant`, { name: 'x' });
    assert.deepEqual([missing.status, missing.body.error, missing.body.variant], [404, 'variant_not_found', undefined]);
    // Another venture's founder can neither rename nor delete it, and its own deck does not reach it.
    assert.equal((await call(f, OTHER, 'PATCH', `/api/decks/${DECK}/variants/${uid}`, { name: 'Taken' })).status, 403);
    assert.equal((await call(f, OTHER, 'DELETE', `/api/decks/${DECK}/variants/${uid}`)).status, 403);
    assert.equal((await call(f, OTHER, 'DELETE', `/api/decks/${OTHER_DECK}/variants/${uid}`)).body.error, 'variant_not_found');
    assert.equal((f.db.prepare('SELECT name FROM deck_variants WHERE uid = ?').get(uid) as any).name, 'North Pier follow-up');

    // A live link opens it: the delete is refused and both stay.
    const l = await link(f);
    const vid = Number((f.db.prepare('SELECT id FROM deck_variants WHERE uid = ?').get(uid) as any).id);
    f.db.prepare('UPDATE pitch_deck_share_tokens SET variant_id = ? WHERE id = ?').run(vid, l.id);
    const refused = await call(f, FOUNDER, 'DELETE', `/api/decks/${DECK}/variants/${uid}`);
    assert.deepEqual([refused.status, refused.body.error, refused.body.live_links], [409, 'variant_live_shared', 1]);
    assert.ok(f.db.prepare('SELECT 1 FROM deck_variants WHERE uid = ?').get(uid));

    // Withdrawn, the link no longer opens it: the delete goes through and the link keeps its row, naming no variant.
    assert.equal((await call(f, FOUNDER, 'POST', `/api/decks/${DECK}/investor-links/${l.id}/withdraw`, {})).status, 200);
    const gone = await call(f, FOUNDER, 'DELETE', `/api/decks/${DECK}/variants/${uid}`);
    assert.equal(gone.status, 200, JSON.stringify(gone.body));
    assert.deepEqual(gone.body, { ok: true, links_unset: 1 });
    assert.equal(f.db.prepare('SELECT 1 FROM deck_variants WHERE uid = ?').get(uid), undefined);
    assert.deepEqual({ ...(f.db.prepare('SELECT variant_id FROM pitch_deck_share_tokens WHERE id = ?').get(l.id) as any) }, { variant_id: null });
    assert.equal((await call(f, FOUNDER, 'DELETE', `/api/decks/${DECK}/variants/${uid}`)).status, 404);

    // A variant never shared is deleted outright; an expired link does not hold one either.
    const lone = (await call(f, FOUNDER, 'POST', `/api/decks/${DECK}/variants`, { name: 'Unsent', thesis: {} })).body.variant.uid;
    assert.deepEqual((await call(f, FOUNDER, 'DELETE', `/api/decks/${DECK}/variants/${lone}`)).body, { ok: true, links_unset: 0 });
    const old = (await call(f, FOUNDER, 'POST', `/api/decks/${DECK}/variants`, { name: 'Expired', thesis: {} })).body.variant.uid;
    const e = await link(f);
    f.db.prepare("UPDATE pitch_deck_share_tokens SET variant_id = (SELECT id FROM deck_variants WHERE uid = ?), expires_at = '2026-01-01T00:00:00Z' WHERE id = ?").run(old, e.id);
    assert.deepEqual((await call(f, FOUNDER, 'DELETE', `/api/decks/${DECK}/variants/${old}`)).body, { ok: true, links_unset: 1 });
  } finally { f.close(); }
});

// ─────────────────────────────────────────── 5. clicks by investor and period

test('D9790: button clicks by investor and by day or week add up to the total', async () => {
  const f = await fixture();
  try {
    const ines = await link(f);
    const pat = await link(f, { prospect_id: undefined, investor_label: 'Pat Partner' });
    const c = f.db.prepare("INSERT INTO deck_share_conversions (share_token_id, deck_id, project_id, type, ref_id, view_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)");
    c.run(ines.id, DECK, P, 'button_click', 'k-plan:b1', 1, '2026-12-01 10:00:00'); // Tuesday, week of 30 Nov
    c.run(ines.id, DECK, P, 'button_click', 'k-plan:b1', 2, '2026-12-02 10:00:00');
    c.run(ines.id, DECK, P, 'button_click', 'k-plan:b2', 2, '2026-12-07 09:00:00'); // Monday, week of 7 Dec
    c.run(pat.id, DECK, P, 'button_click', 'k-plan:b1', 3, '2026-12-07 18:00:00');
    c.run(null, DECK, P, 'button_click', 'k-plan:b1', null, '2026-12-13 23:00:00'); // Sunday, still week of 7 Dec
    c.run(ines.id, OTHER_DECK, OTHER_P, 'button_click', 'o-1:b1', 4, '2026-12-07 10:00:00'); // another deck
    c.run(ines.id, DECK, P, 'proof_opened', REF.open, null, '2026-12-07 10:00:00'); // not a click

    const r = await call(f, FOUNDER, 'GET', `/api/decks/${DECK}/button-clicks`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const contract = JSON.parse(readFileSync(new URL(`../src/contracts/${(CONTRACTS as any).buttonClicks.schema}`, import.meta.url), 'utf8'));
    assert.deepEqual(contractErrors(contract, r.body), []);
    const sum = (xs: any[]) => xs.reduce((a, x) => a + x.clicks, 0);
    assert.equal(r.body.total_clicks, 5);
    assert.equal(sum(r.body.buttons), 5, 'the existing per-button total');
    assert.deepEqual(r.body.by_investor.map((x: any) => [x.link_id, x.prospect_id, x.investor?.label ?? null, x.clicks]), [
      [ines.id, PROSPECT, 'Ines Quill', 3], [pat.id, null, 'Pat Partner', 1], [null, null, null, 1],
    ]);
    assert.deepEqual(r.body.by_investor[0].buttons.map((b: any) => [b.block_id, b.clicks]), [['b1', 2], ['b2', 1]]);
    assert.equal(sum(r.body.by_investor), r.body.total_clicks);
    assert.deepEqual(r.body.by_period, { unit: 'day', earlier: 0, periods: [
      { period: '2026-12-13', clicks: 1 }, { period: '2026-12-07', clicks: 2 }, { period: '2026-12-02', clicks: 1 }, { period: '2026-12-01', clicks: 1 },
    ] });

    const w = await call(f, FOUNDER, 'GET', `/api/decks/${DECK}/button-clicks?period=week`);
    assert.deepEqual(w.body.by_period, { unit: 'week', earlier: 0, periods: [{ period: '2026-12-07', clicks: 3 }, { period: '2026-11-30', clicks: 2 }] });

    // Bounded: 95 more days of clicks list the latest 90 days, and the rest are `earlier`.
    for (let i = 0; i < 95; i++) c.run(ines.id, DECK, P, 'button_click', 'k-plan:b1', 100 + i, `2026-0${1 + Math.floor(i / 28)}-${String(1 + (i % 28)).padStart(2, '0')} 08:00:00`);
    const many = await call(f, FOUNDER, 'GET', `/api/decks/${DECK}/button-clicks`);
    assert.equal(many.body.total_clicks, 100);
    assert.equal(many.body.by_period.periods.length, 90);
    assert.ok(many.body.by_period.earlier > 0);
    assert.equal(sum(many.body.by_period.periods) + many.body.by_period.earlier, many.body.total_clicks);
    assert.equal(sum(many.body.by_investor), many.body.total_clicks);

    assert.equal((await call(f, OTHER, 'GET', `/api/decks/${DECK}/button-clicks`)).status, 403, 'another venture\'s founder is refused');
  } finally { f.close(); }
});
