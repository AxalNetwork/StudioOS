// D10432 (#10432): the query-bound cursor. Helper level, no database: what a
// cursor carries, and the one query it works with.
import test from 'node:test';
import assert from 'node:assert/strict';
import { QUERY_CURSOR_MAX, QUERY_CURSOR_VERSION, decodeCursor, encodeCursor, encodeQueryCursor, readQueryCursor, type CursorQuery } from '../src/util/keyset.ts';

const Q: CursorQuery = { terms: 'solar', filters: { country: 'FR', has: ['funding', 'revenue'], founded_from: 2010 }, sort: 'name', scope: { licence: 'founder', organisations: [4, 9] } };
const pack = (v: unknown) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');
const open = (c: string) => JSON.parse(Buffer.from(c, 'base64url').toString('utf8'));
const code = async (raw: any, q = Q, arity = 2) => { const r = await readQueryCursor(raw, q, arity); return r.ok ? 'ok' : r.refusal.error; };

test('a cursor gives back the sort keys it was made from, whatever the alphabet', async () => {
  for (const keys of [['Acme', 'co_1'], ['株式会社テスト', 'co_2'], ['Éclair 🚀', 'co_3'], ['', 'co_4'], [2019, 'co_5'], [0.1, 'co_6']]) {
    const c = await encodeQueryCursor(Q, keys);
    assert.match(c, /^[A-Za-z0-9_-]+$/);
    assert.deepEqual(await readQueryCursor(c, Q, 2), { ok: true, keys });
  }
  for (const none of [undefined, null, '']) assert.deepEqual(await readQueryCursor(none, Q, 2), { ok: true, keys: null });
});

test('a value the row does not record stays null, apart from an empty string, a zero and the word null', async () => {
  const seen = new Set<string>();
  for (const v of [null, '', 0, 'null']) {
    const c = await encodeQueryCursor(Q, [v, 'co_1']);
    const r = await readQueryCursor(c, Q, 2);
    assert.ok(r.ok); assert.strictEqual(r.keys![0], v);
    seen.add(c);
  }
  assert.equal(seen.size, 4);
});

test('two rows with the same leading sort key have different cursors, each with its own tie-breaker', async () => {
  const a = await encodeQueryCursor(Q, ['Acme', 'co_1']), b = await encodeQueryCursor(Q, ['Acme', 'co_2']);
  assert.notEqual(a, b);
  const [ra, rb] = [await readQueryCursor(a, Q, 2), await readQueryCursor(b, Q, 2)];
  assert.ok(ra.ok && rb.ok); assert.deepEqual([ra.keys![1], rb.keys![1]], ['co_1', 'co_2']);
});

test('a cursor is refused when the terms, a filter, the sort or the access scope changed, each on its own', async () => {
  const c = await encodeQueryCursor(Q, ['Acme', 'co_1']);
  assert.equal(await code(c), 'ok');
  const changed: Record<string, CursorQuery> = {
    terms: { ...Q, terms: 'wind' },
    'a filter value': { ...Q, filters: { ...(Q.filters as object), country: 'DE' } },
    'a filter removed': { ...Q, filters: { country: 'FR', has: ['funding', 'revenue'] } },
    'a filter added': { ...Q, filters: { ...(Q.filters as object), sector_none: true } },
    sort: { ...Q, sort: '-name' },
    scope: { ...Q, scope: { licence: 'founder', organisations: [4] } },
    'no scope': { ...Q, scope: undefined },
    'a value moved from one part to another': { ...Q, terms: Q.sort, sort: Q.terms },
  };
  for (const [what, q] of Object.entries(changed)) assert.equal(await code(c, q), 'cursor_query_changed', what);
  // A sort with another number of keys is a changed query, not a malformed cursor.
  assert.equal(await code(c, { ...Q, sort: '-founded' }, 3), 'cursor_query_changed');
  const r = await readQueryCursor(c, { ...Q, sort: '-name' }, 2);
  assert.ok(!r.ok); assert.equal(r.refusal.restart, true); assert.match(r.refusal.detail, /first page/);
});

test('the same query built in another key order, or with an unset filter, keeps its cursor', async () => {
  const c = await encodeQueryCursor(Q, ['Acme', 'co_1']);
  assert.equal(await code(c, { scope: { organisations: [4, 9], licence: 'founder' }, sort: 'name', filters: { founded_from: 2010, has: ['funding', 'revenue'], country: 'FR', city: undefined }, terms: 'solar' }), 'ok');
});

test('another version is refused by name, whatever its shape, and asks for the first page', async () => {
  const [, digest, keys] = open(await encodeQueryCursor(Q, ['Acme', 'co_1']));
  for (const v of [[QUERY_CURSOR_VERSION + 1, digest, keys], [0, digest, keys], [QUERY_CURSOR_VERSION + 1, { other: 'shape' }]]) {
    const r = await readQueryCursor(pack(v), Q, 2);
    assert.ok(!r.ok); assert.deepEqual([r.refusal.error, r.refusal.restart], ['cursor_version', true]);
  }
});

test('malformed input is refused, never thrown, and is not a request to restart', async () => {
  const good = await encodeQueryCursor(Q, ['Acme', 'co_1']);
  const [v, digest] = open(good);
  const bad: unknown[] = [
    'not a cursor!', '%00', 'A', good.slice(0, -5), pack([v, digest, ['x'.repeat(QUERY_CURSOR_MAX), 'b']]), 7, {}, ['x'],
    encodeCursor(['Acme', 'co_1']), pack('{'), pack('null'), pack('"x"'), pack({ 0: v }), pack([]), pack([String(v), digest, ['a', 'b']]),
    pack([v, digest]), pack([v, 5, ['a', 'b']]), pack([v, digest, 'ab']), pack([v, digest, ['a', 'b'], 1]),
    pack([v, digest, ['a']]), pack([v, digest, []]), pack([v, digest, ['a', true]]), pack([v, digest, ['a', { x: 1 }]]), pack(`[${v},"${digest}",["a",1e999]]`),
    // Whole but for one byte that is not UTF-8, inside the first key.
    Buffer.concat([Buffer.from(`[${v},"${digest}",["`), Buffer.from([0xff]), Buffer.from('","b"]]')]).toString('base64url'),
  ];
  for (const raw of bad) {
    const r = await readQueryCursor(raw as any, Q, 2);
    assert.ok(!r.ok, String(raw).slice(0, 60)); assert.deepEqual([r.refusal.error, r.refusal.restart], ['cursor_malformed', false], String(raw).slice(0, 60));
  }
});

test('the cursor shows no term, filter or scope value', async () => {
  const c = await encodeQueryCursor({ terms: 'zz-term', filters: { f: 'zz-filter' }, sort: 'zz-sort', scope: { user: 'zz-user' } }, ['Acme', 'co_1']);
  assert.doesNotMatch(Buffer.from(c, 'base64url').toString('utf8'), /zz-/);
  const [, digest] = open(c);
  assert.match(digest, /^[0-9a-f]{32}$/);
});

test('a key that could not be read back is refused when the cursor is made', async () => {
  for (const keys of [[], [undefined], [NaN], [Infinity], [true]] as any[]) await assert.rejects(encodeQueryCursor(Q, keys), TypeError);
  await assert.rejects(encodeQueryCursor(Q, ['x'.repeat(QUERY_CURSOR_MAX)]), RangeError);
});

test('the plain cursor other lists use is unchanged', () => {
  assert.equal(encodeCursor(['Acme', 7]), 'WyJBY21lIiw3XQ');
  assert.deepEqual(decodeCursor('WyJBY21lIiw3XQ', 2), ['Acme', 7]);
  assert.throws(() => decodeCursor('WyJBY21lIiw3XQ', 3), (e: any) => e instanceof Response && e.status === 400);
});
