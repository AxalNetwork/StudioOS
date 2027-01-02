/**
 * D5583 part 5 (#5583) — an image master's WebP, AVIF and thumbnail through a fake Images binding, on the migrated
 * schema and the in-memory R2: what is asked, what is stored, and every refusal before the next, costlier step.
 * Synthetic bytes only; no live binding, storage or transform.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { d1Over } from './_d1_sqlite.mjs';
import { openSchema } from './_schema_once.mjs';
import { asset, world, advance, blobRev, clock, ALICE, CTX, OTHER_CTX, SCOPE } from './_work_graph_world_5581.ts';
import { RENDITION_LIMITS, renderMaster, type RenderMasterInput } from '../src/services/workGraphRenditions.ts';
import { blobSourceRef } from '../src/services/workGraphBlobs.ts';
import { storeMediaUpload } from '../src/services/workGraphMediaStorage.ts';
import { storagePlan } from '../src/services/storagePlans.ts';

const ascii = (s: string) => [...new TextEncoder().encode(s)];
const chunk = (name: string, n = 0) => [0, 0, 0, n, ...ascii(name), ...new Uint8Array(n), 0, 0, 0, 0];
const PNG = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, ...chunk('IHDR', 13), ...chunk('IEND')]);
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xda, 0, 2, 0xff, 0xd9]);
const GIF = Uint8Array.from([...ascii('GIF89a'), 1, 0, 1, 0, 0, 0, 0, 0x3b]);
const webp = (w: number, h: number, salt = 0) => Uint8Array.from([...ascii('RIFF'), 24, 0, 0, 0, ...ascii('WEBPVP8X'), 10, 0, 0, 0, 0, 0, 0, salt,
  (w - 1) & 255, (w - 1) >> 8, 0, (h - 1) & 255, (h - 1) >> 8, 0, 0, 0]);
const AVIF = Uint8Array.from([0, 0, 0, 16, ...ascii('ftypavif'), 0, 0, 0, 0]);
const provenance = () => ({ origin: 'upload' as const, rights: { basis: 'owned' as const, usageScope: ['deck'] } });

/** Lets other work run for `n` turns of the event loop; no clock is read. */
const turns = async (n: number) => { for (let i = 0; i < n; i += 1) await new Promise((r) => { setImmediate(r); }); };
type Ask = { width: number; height: number; fit: string; format: string; anim: boolean; quality: number; input: Uint8Array };
/** The Images binding: answers each request as asked, or with what `answer` gives. */
function images(answer: (ask: Ask) => Uint8Array | null | Promise<Uint8Array | null> = () => null) {
  const asks: Ask[] = []; const live = { now: 0, most: 0 };
  const binding = { input: (stream: ReadableStream<Uint8Array>) => ({ transform: (t: any) => ({ output: async (o: any) => {
    live.now += 1; live.most = Math.max(live.most, live.now);
    try {
      const ask: Ask = { ...t, ...o, input: new Uint8Array(await new Response(stream).arrayBuffer()) };
      asks.push(ask); await turns(2);
      const own = await answer(ask);
      const bytes = own ?? (ask.format === 'image/avif' ? AVIF : webp(ask.width, Math.round(ask.width / 2)));
      return { response: () => new Response(bytes) };
    } finally { live.now -= 1; }
  } }) }) };
  return { binding, asks, live };
}

function fixture(pics = images()) {
  const base = world(); base.db.close();
  const db = openSchema();
  const env: any = { ...base.env, DB: d1Over(db), ENVIRONMENT: 'development', IMAGES: pics.binding };
  db.exec(`INSERT INTO founders(id,name,email) VALUES (101,'Synthetic Owner','owner@example.test');
    INSERT INTO users(id,name,email,role,founder_id,is_active) VALUES (11,'Synthetic Owner','owner@example.test','founder',101,1);
    INSERT INTO company_profiles(id,uid,company_name) VALUES (70,'synthetic-media-company','Synthetic Media');
    INSERT INTO user_company_links(uid,company_id,user_id,is_primary_admin,created_at) VALUES ('synthetic-owner',70,11,1,'2026-01-01');
    INSERT INTO projects(id,uid,name,founder_id,company_id) VALUES (700,'synthetic-media-project','Synthetic Media Project',101,70);`);
  return { w: { ...base, db, env } as ReturnType<typeof world>, env, db, r2: base.r2, pics };
}
type F = ReturnType<typeof fixture>;
let k = 0;
/** An asset whose head is a master of these bytes. */
async function master(f: F, bytes = PNG, mime = 'image/png', o: { kind?: 'image' | 'brand' } = {}) {
  k += 1;
  const { kind = 'image' } = o, objectClass = 'master' as const;
  const id = await asset(f.w, `r${k}`, { kind });
  const put = await storeMediaUpload(f.env, CTX, { assetUid: id, expectedHead: null, by: ALICE, kind, objectClass, declaredMime: mime, bytes, provenance: provenance(), use: 'deck' });
  assert.ok(put.ok, JSON.stringify(put));
  const revisionUid = await blobRev(f.w, id, `r${k}`, put.digest, put.size, { mediaProfile: mime, source: blobSourceRef(SCOPE, put.digest, objectClass) });
  const head = await advance(f.w, id, null, revisionUid, `r${k}`); assert.ok(head.ok, JSON.stringify([mime, head]));
  return { id, revisionUid };
}
const ask = (revisionUid: string, over: Partial<RenderMasterInput> = {}): RenderMasterInput => ({ revisionUid, by: ALICE, kind: 'image', provenance: provenance(), use: 'deck', ...over });
const keysOf = (f: F, cls: string) => [...f.r2.objects.keys()].filter((x) => x.includes(`/${cls}/`));
/** Refused with `code`, before any transform when `transforms` is 0, and with nothing stored. */
async function refuses(f: F, input: RenderMasterInput, code: string, transforms = 0, ctx = CTX) {
  const puts = f.r2.ops.put;
  const r = await renderMaster(f.env, ctx, input);
  assert.deepEqual([r.ok ? 'ok' : r.code, r.transforms], [code, transforms], JSON.stringify(r));
  assert.deepEqual(r.ok ? null : r.stored, []); assert.equal(f.r2.ops.put, puts, `${code} wrote nothing`); assert.equal(f.pics.asks.length, transforms);
}

test('a PNG master gets a WebP, an AVIF and a still thumbnail, each stored in its own class from the master\'s own bytes', async () => {
  const f = fixture(); const { id, revisionUid } = await master(f);
  const r = await renderMaster(f.env, CTX, ask(revisionUid));
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(r.stored.map((s) => [s.objectClass, s.formatId, s.reused]), [['rendition', 'webp', false], ['rendition', 'avif', false], ['thumbnail', 'webp', false]]);
  assert.deepEqual([r.skipped, r.transforms, r.sourceRevisionUid], [[], 3, revisionUid]);
  assert.deepEqual(f.pics.asks.map((a) => [a.width, a.height, a.fit, a.format, a.anim]).sort(), [
    [2048, 2048, 'scale-down', 'image/avif', false], [2048, 2048, 'scale-down', 'image/webp', true], [320, 320, 'scale-down', 'image/webp', false]]);
  for (const a of f.pics.asks) assert.deepEqual(a.input, PNG);
  assert.equal(f.pics.live.most, RENDITION_LIMITS.concurrency, 'two at a time, never three');
  assert.deepEqual([keysOf(f, 'rendition').length, keysOf(f, 'thumbnail').length, keysOf(f, 'master').length], [2, 1, 1]);
  assert.equal((f.db.prepare('SELECT head_revision_uid AS h FROM work_graph_assets WHERE asset_uid = ?').get(id) as any).h, revisionUid, 'the head did not move');
  assert.ok(r.cost.d1Statements > 0 && r.cost.r2ClassA === 3 && r.cost.r2ClassB > 0, JSON.stringify(r.cost));
  // A master that was itself derived from an older revision is still rendered.
  const again = await renderMaster(f.env, CTX, ask(revisionUid, { provenance: { ...provenance(), origin: 'derived', sourceRevisionUid: 'an-older-one' } }));
  assert.ok(again.ok && again.stored.every((s) => s.reused), 'a second run stores nothing new');
  f.db.close();
});

test('JPEG, WebP and GIF masters are rendered; a brand asset gets no AVIF, which is not a brand format', async () => {
  for (const [bytes, mime] of [[JPEG, 'image/jpeg'], [webp(900, 400, 1), 'image/webp'], [GIF, 'image/gif']] as const) {
    const f = fixture(); const { revisionUid } = await master(f, bytes, mime);
    const r = await renderMaster(f.env, CTX, ask(revisionUid)); assert.ok(r.ok && r.stored.length === 3, `${mime} ${JSON.stringify(r)}`); f.db.close();
  }
  const f = fixture(); const { revisionUid } = await master(f, PNG, 'image/png', { kind: 'brand' });
  const r = await renderMaster(f.env, CTX, ask(revisionUid, { kind: 'brand' }));
  assert.ok(r.ok); assert.deepEqual(r.stored.map((s) => s.formatId), ['webp', 'webp']); assert.equal(r.transforms, 2); f.db.close();
});

test('an SVG, AVIF, PSD or oversized master is refused by name before its bytes are read', async () => {
  const f = fixture();
  const svg = await master(f, Uint8Array.from(ascii('<svg xmlns="http://www.w3.org/2000/svg"></svg>')), 'image/svg+xml');
  const avif = await master(f, AVIF, 'image/avif');
  const psd = await master(f, Uint8Array.from(ascii('8BPS synthetic')), 'image/vnd.adobe.photoshop');
  const big = await master(f, webp(8, 8, 2), 'image/webp');
  // The store refuses a head whose size is not its object's, so the size over the limit is written past its guard.
  for (const t of f.db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'work_graph_revisions'").all() as any[]) f.db.exec(`DROP TRIGGER ${t.name}`);
  const sized = (n: number) => f.db.prepare('UPDATE work_graph_revisions SET byte_length = ? WHERE revision_uid = ?').run(n, big.revisionUid);
  sized(RENDITION_LIMITS.maxInputBytes + 1);
  const gets = f.r2.ops.get;
  // A rendition or thumbnail is never a source: the store does not let one become the head.
  k += 1; const id = await asset(f.w, `r${k}`);
  for (const cls of ['rendition', 'thumbnail'] as const) {
    const put = await storeMediaUpload(f.env, CTX, { assetUid: id, expectedHead: null, by: ALICE, kind: 'image', objectClass: cls, declaredMime: 'image/webp', bytes: webp(8, 8, 3), provenance: provenance(), use: 'deck' });
    assert.ok(put.ok); const rev = await blobRev(f.w, id, `${cls}${k}`, put.digest, put.size, { mediaProfile: 'image/webp', source: blobSourceRef(SCOPE, put.digest, cls) });
    assert.equal((await advance(f.w, id, null, rev, `${cls}${k}`)).ok, false); await refuses(f, ask(rev), 'stale_head');
  }
  await refuses(f, ask(svg.revisionUid), 'master_not_rendered'); await refuses(f, ask(avif.revisionUid), 'master_not_rendered');
  await refuses(f, ask(psd.revisionUid), 'needs_external_compute'); await refuses(f, ask(big.revisionUid), 'input_over_limit');
  assert.equal(f.r2.ops.get, gets, 'no bytes were read');
  sized(RENDITION_LIMITS.maxInputBytes); await refuses(f, ask(big.revisionUid), 'digest_mismatch'); // exactly at the limit is read
  assert.deepEqual((f.db.prepare("SELECT refusal_code AS c FROM work_graph_integrity_events WHERE json_extract(detail_json, '$.phase') = 'rendition' ORDER BY id").all() as any[]).map((x) => x.c),
    ['stale_head', 'stale_head', 'master_not_rendered', 'master_not_rendered', 'needs_external_compute', 'input_over_limit']);
  f.db.close();
});

test('another tenant, a stale head, rights that lapsed, a revoked author and a missing binding are refused before any transform', async () => {
  const f = fixture(); const { id, revisionUid } = await master(f);
  await refuses(f, ask(revisionUid), 'wrong_tenant', 0, OTHER_CTX); await refuses(f, ask('absent'), 'not_found');
  await refuses(f, ask(revisionUid, { kind: 'brand' }), 'wrong_kind');
  await refuses(f, ask(revisionUid, { use: 'print' }), 'provenance');
  await refuses(f, ask(revisionUid, { provenance: { ...provenance(), rights: { basis: 'owned', usageScope: ['deck'], expiresAt: new Date(clock.t).toISOString() } } }), 'provenance');
  await refuses(f, ask(revisionUid, { provenance: { ...provenance(), origin: 'generated' } }), 'provenance'); // no model recorded
  await refuses(f, ask(revisionUid), 'revoked_author', 0, { ...CTX, revokedUserIds: new Set([11]) } as typeof CTX);
  await refuses(f, { ...ask(revisionUid), kind: 'model_3d' as never }, 'malformed'); await refuses(f, ask(''), 'malformed');
  const next = await blobRev(f.w, id, 'next', (f.db.prepare('SELECT digest FROM work_graph_revisions').get() as any).digest, PNG.length,
    { parents: [revisionUid], source: blobSourceRef(SCOPE, (f.db.prepare('SELECT digest FROM work_graph_revisions').get() as any).digest, 'master') });
  assert.ok((await advance(f.w, id, revisionUid, next, 'next')).ok);
  await refuses(f, ask(revisionUid), 'stale_head');
  delete f.env.IMAGES; await refuses(f, ask(next), 'images_unavailable');
  f.db.close();
});

test('bytes that changed in storage, or were stored as another type, never reach the binding', async () => {
  const f = fixture(); const { revisionUid } = await master(f);
  const key = keysOf(f, 'master')[0]; const held = f.r2.objects.get(key)!; const was = held.bytes;
  held.bytes = Uint8Array.from([...was.slice(0, -1), 9]); await refuses(f, ask(revisionUid), 'digest_mismatch');
  held.bytes = was; f.r2.objects.delete(key); await refuses(f, ask(revisionUid), 'missing_bytes'); f.db.close();
  const g = fixture(); k += 1; const id = await asset(g.w, `r${k}`);
  const put = await storeMediaUpload(g.env, CTX, { assetUid: id, expectedHead: null, by: ALICE, kind: 'image', objectClass: 'master', declaredMime: 'image/png', bytes: PNG, provenance: provenance(), use: 'deck' });
  assert.ok(put.ok); const lied = await blobRev(g.w, id, `r${k}`, put.digest, put.size, { mediaProfile: 'image/jpeg', source: blobSourceRef(SCOPE, put.digest, 'master') });
  assert.ok((await advance(g.w, id, null, lied, `r${k}`)).ok); await refuses(g, ask(lied), 'mime_mismatch'); g.db.close();
});

test('one failed or wrong result stores nothing at all', async () => {
  const thumb = (a: Ask) => a.width === 320;
  for (const [answer, code] of [
    [(a: Ask) => { if (thumb(a)) throw new Error('synthetic binding failure'); return null; }, 'transform_failed'],
    [(a: Ask) => (thumb(a) ? PNG : null), 'wrong_output_format'], [(a: Ask) => (a.format === 'image/avif' ? Uint8Array.from(ascii('not an image')) : null), 'wrong_output_format'],
    [(a: Ask) => (thumb(a) ? webp(321, 10) : null), 'wrong_output_size'], [(a: Ask) => (!thumb(a) && a.format === 'image/webp' ? webp(10, 2049) : null), 'wrong_output_size'],
    [(a: Ask) => (thumb(a) ? webp(10, 10).slice(0, 25) : null), 'corrupt'],
  ] as const) {
    const f = fixture(images(answer as never)); const { revisionUid } = await master(f);
    await refuses(f, ask(revisionUid), code, 3); f.db.close();
  }
  // The first fails while the second is still running: the third is never started, and paid for.
  const f = fixture(images(async (a) => { if (a.format === 'image/avif') { await turns(50); return null; } throw new Error('synthetic'); })); const { revisionUid } = await master(f);
  await refuses(f, ask(revisionUid), 'transform_failed', 2); f.db.close();
});

test('an AVIF the binding answered with WebP is left out and named, and the rest is stored', async () => {
  const f = fixture(images((a) => (a.format === 'image/avif' ? webp(2048, 10) : null))); const { revisionUid } = await master(f);
  const r = await renderMaster(f.env, CTX, ask(revisionUid));
  assert.ok(r.ok); assert.deepEqual(r.skipped, [{ formatId: 'avif', got: 'webp' }]);
  assert.deepEqual(r.stored.map((s) => [s.objectClass, s.formatId]), [['rendition', 'webp'], ['thumbnail', 'webp']]); f.db.close();
});

test('storage that fills part-way says so, names what was stored, and a retry reuses it', async () => {
  const f = fixture(); const { revisionUid } = await master(f);
  const allowance = storagePlan('founder:free')!.allowance_bytes!; const one = webp(2048, 1024).length;
  f.db.prepare('INSERT INTO research_documents(uid,owner_user_id,title,r2_key,size_bytes) VALUES (?,?,?,?,?)').run('synthetic-fill', 11, 'Synthetic filler', 'research/11/synthetic-fill', allowance - PNG.length - one);
  const r = await renderMaster(f.env, CTX, ask(revisionUid));
  assert.ok(!r.ok); assert.deepEqual([r.code, r.stored.map((s) => s.formatId)], ['storage_full', ['webp']]);
  f.db.exec("DELETE FROM research_documents WHERE uid = 'synthetic-fill'");
  const again = await renderMaster(f.env, CTX, ask(revisionUid));
  assert.ok(again.ok); assert.deepEqual(again.stored.map((s) => s.reused), [true, false, false]); f.db.close();
});
