/**
 * D5584 part 1 (#5584) — shots, takes, merged timelines and pinned cuts, on #5581's revision store over the baseline
 * plus every migration (`_schema_once.mjs`). Pure merge rules first, then the store. Every studio, person, run and clip
 * is made up; no bytes, render or Stream call exists here.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/work_graph_video_timeline_5584.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

import { d1Over } from './_d1_sqlite.mjs';
import { loadSchema } from './_schema_once.mjs';
import { WORK_GRAPH_DEPS, advanceHead, createRevision, tombstoneRevision } from '../src/services/workGraphRevisions.ts';
import { sha256Hex, type Actor, type Scope, type ValidationContext } from '../src/services/workGraphContracts.ts';
import type { MediaProvenance } from '../src/services/workGraphMedia.ts';
import { recordMaster, registerMediaAsset } from '../src/services/workGraphVariants.ts';
import { attestComponent, cutManifest, decideRelease, publishRelease, registerReleaseLine, type ReleaseContext } from '../src/services/workGraphReleases.ts';
import {
  approveCut, checkTimeline, composeCut, masterInputs, mergeTimelines, orderTimeline, recordTake, registerShotAsset, renderKey, resolveTimeline, selectTake,
  type Shot, type Timeline,
} from '../src/services/workGraphVideoTimeline.ts';

let clock = new Date('2026-12-01T12:00:00Z');
WORK_GRAPH_DEPS.now = () => clock;
let n = 0;
WORK_GRAPH_DEPS.newId = () => `id${++n}`;

const hex = (i: number) => i.toString(16).padStart(64, '0');
const RATE = { num: 24000, den: 1001 };
const RENDER = { container: 'mp4', videoCodec: 'h264', width: 1920, height: 1080, colorSpace: 'bt709', audioSampleRate: 48000, rendererVersion: 'synthetic-1' } as const;
const shot = (id: string, start: number, end: number, extra: Partial<Shot> = {}): Shot =>
  ({ id, trackId: 'v1', start, end, sourceIn: 0, take: { assetUid: `a-${id}`, revisionUid: `r-${id}`, digest: hex(1) }, ...extra });
const cut = (shots: Shot[], extra: Partial<Timeline> = {}): Timeline =>
  ({ version: 1, timebase: RATE, durationFrames: 1000, tracks: [{ id: 'v1', kind: 'video' }, { id: 'a1', kind: 'music' }], shots, render: { ...RENDER }, ...extra });
const PERSON: Actor = { kind: 'person', userId: 31 };
const agentA: Actor = { kind: 'agent', agentRunId: 'run_cut_a', onBehalfOfUserId: 31, chargeId: null };
const agentB: Actor = { kind: 'agent', agentRunId: 'run_cut_b', onBehalfOfUserId: 31, chargeId: null };
const merged = (b: Timeline, o: Timeline, t: Timeline) => { const r = mergeTimelines(b, o, t); assert.ok(r.ok, JSON.stringify(r)); return r.merge; };
const ids = (t: { shots: Shot[] }) => t.shots.map((s) => s.id);

test('a timeline is whole frames on known tracks: touching shots pass, one shared frame does not', () => {
  const ok = (t: any) => checkTimeline(t).ok, code = (t: any) => (checkTimeline(t) as any).code ?? 'ok';
  assert.equal(code(cut([shot('s1', 0, 100), shot('s2', 100, 200)])), 'ok');
  assert.deepEqual(checkTimeline(cut([shot('s2', 99, 200), shot('s1', 0, 100)])), { ok: false, code: 'overlap', ids: ['s1', 's2'] });
  assert.ok(ok(cut([shot('s1', 0, 100), shot('m', 0, 1000, { trackId: 'a1' })])), 'another track may play at the same time');
  assert.equal(code(cut([shot('long', 0, 900), shot('in', 10, 20)])), 'overlap', 'a shot inside a longer one');
  assert.equal(code(cut([shot('s1', 0, 1001)])), 'past_the_end'); assert.equal(code(cut([shot('s1', 0, 1000)])), 'ok');
  assert.equal(code(cut([shot('s1', 5, 5)])), 'bad_interval'); assert.equal(code(cut([shot('s1', 0.5, 5)])), 'bad_interval'); assert.equal(code(cut([shot('s1', 0, 5, { sourceIn: -1 })])), 'bad_interval');
  assert.equal(code(cut([shot('s1', 0, 5, { trackId: 'nope' })])), 'unknown_track'); assert.equal(code(cut([shot('s1', 0, 5), shot('s1', 5, 9)])), 'duplicate_shot');
  assert.equal(code(cut([], { tracks: [{ id: 'v1', kind: 'video' }, { id: 'v1', kind: 'music' }] })), 'duplicate_track');
  // Nothing unpinned slips in: an unknown field, setting, rate or track kind is refused.
  for (const bad of [cut([{ ...shot('s1', 0, 5), note: 'x' } as any]), cut([], { extra: 1 } as any), cut([], { render: { ...RENDER, lut: 'x' } as any }), cut([], { render: { ...RENDER, videoCodec: 'divx' } as any }),
    cut([], { timebase: { num: 24, den: 0 } }), cut([], { timebase: { num: 23.976, den: 1 } }), cut([], { tracks: [{ id: 'v1', kind: 'toString' as any }] }), cut([shot('s1', 0, 5, { take: { assetUid: 'a', revisionUid: 'r', digest: 'ABC' } })]), null])
    assert.equal(code(bad), 'malformed', JSON.stringify(bad));
  const many = (k: number) => cut(Array.from({ length: k }, (_, i) => shot(`s${i}`, i, i + 1)));
  assert.equal(code(many(63)), 'ok'); assert.equal(code(many(64)), 'too_many_takes', '#5581 pins at most 64: a master names 63 takes and their cut');
  assert.deepEqual(orderTimeline(cut([shot('b', 50, 60), shot('a', 0, 10)])), orderTimeline(cut([shot('a', 0, 10), shot('b', 50, 60)])));
});

test('two agents on separate shots: both edits land, and nobody has to choose', () => {
  const base = cut([shot('s1', 0, 100), shot('s2', 100, 200)]);
  const m = merged(base, cut([shot('s1', 0, 90), shot('s2', 100, 200)]), cut([shot('s1', 0, 100), shot('s2', 100, 200), shot('s3', 200, 300)]));
  assert.deepEqual(m.conflicts, []); assert.equal(m.combined, true);
  const out = resolveTimeline(m, {}, agentA); assert.ok(out.ok); assert.deepEqual(out.timeline.shots.map((s) => [s.id, s.start, s.end]), [['s1', 0, 90], ['s2', 100, 200], ['s3', 200, 300]]);
  // The same edit on both sides is one edit. One side alone is simply taken.
  const twice = merged(base, cut([shot('s1', 0, 90), shot('s2', 100, 200)]), cut([shot('s1', 0, 90), shot('s2', 100, 200)])); assert.deepEqual(twice.conflicts, []); assert.equal(twice.settled[0].end, 90);
  const one = merged(base, base, cut([shot('s2', 100, 200)])); assert.equal(one.combined, false); assert.deepEqual(one.settled.map((s) => s.id), ['s2'], 'a removal by one side stands');
});

test('the same frames of one track, or one shot edited twice, is a conflict that names both; neither side is placed', () => {
  const base = cut([shot('s1', 0, 100)]);
  const added = merged(base, cut([shot('s1', 0, 100), shot('x', 200, 300)]), cut([shot('s1', 0, 100), shot('y', 299, 400)]));
  assert.deepEqual(added.conflicts.map((c) => [c.reason, c.ids]), [['same_frames', ['x', 'y']]]); assert.deepEqual(added.settled.map((s) => s.id), ['s1']);
  assert.deepEqual(merged(base, cut([shot('s1', 0, 100), shot('x', 200, 300)]), cut([shot('s1', 0, 100), shot('y', 300, 400)])).conflicts, [], 'touching is not overlapping');
  assert.deepEqual(merged(base, cut([shot('s1', 0, 100), shot('x', 300, 400)]), cut([shot('s1', 0, 100), shot('y', 200, 300)])).conflicts, [], 'nor the other way round');
  assert.deepEqual(merged(base, cut([shot('s1', 0, 100), shot('x', 200, 300)]), cut([shot('s1', 0, 100), shot('y', 200, 300, { trackId: 'a1' })])).conflicts, [], 'another track');
  const twice = merged(base, cut([shot('s1', 0, 80)]), cut([shot('s1', 0, 100, { sourceIn: 5 })])); assert.equal(twice.conflicts[0].reason, 'same_shot'); assert.deepEqual(twice.settled, []);
  const gone = merged(base, cut([]), cut([shot('s1', 0, 80)])); assert.equal(gone.conflicts[0].reason, 'same_shot'); assert.deepEqual([gone.conflicts[0].ours.length, gone.conflicts[0].theirs.length], [0, 1], 'removed here, edited there');

  const id = added.conflicts[0].id, code = (r: any) => r.ok ? 'ok' : r.code;
  assert.equal(code(resolveTimeline(added, { [id]: 'ours' }, agentA)), 'not_a_person'); assert.equal(code(resolveTimeline(added, {}, PERSON)), 'unresolved');
  assert.equal(code(resolveTimeline(added, { [id]: 'ours', other: 'ours' }, PERSON)), 'unknown_conflict'); assert.equal(code(resolveTimeline(added, { [id]: 'both' as any }, PERSON)), 'unresolved');
  for (const [side, want] of [['ours', ['s1', 'x']], ['theirs', ['s1', 'y']], ['base', ['s1']]] as const) { const r = resolveTimeline(added, { [id]: side }, PERSON); assert.ok(r.ok); assert.deepEqual(ids(r.timeline), want); }
  // Both drafts stay whole, so either may also be kept as its own version.
  assert.deepEqual(ids(added.sides.ours), ['s1', 'x']); assert.deepEqual(ids(added.sides.theirs), ['s1', 'y']);
});

test('a shot moved away frees its frames, a chain of overlaps is one choice, and a pick that would overlap is refused', () => {
  const base = cut([shot('s1', 0, 100), shot('s2', 500, 600)]);
  const freed = merged(base, cut([shot('s1', 300, 400), shot('s2', 500, 600)]), cut([shot('s1', 0, 100), shot('s2', 500, 600), shot('n', 100, 200)])); assert.deepEqual(freed.conflicts, []);
  // Theirs put a shot where s1 stood; ours moved s1 off it. No overlap is left.
  const swap = merged(base, cut([shot('s1', 300, 400), shot('s2', 500, 600)]), cut([shot('s2', 500, 600), shot('n', 0, 100)])); assert.equal(swap.conflicts[0].reason, 'same_shot', 'ours moved s1, theirs removed it'); assert.deepEqual(swap.settled.map((s) => s.id), ['n', 's2']);
  // One side alone clears a shot and uses its frames, while the other side is busy elsewhere.
  const busy = cut([shot('s1', 0, 100), shot('s2', 500, 590)]), reused = cut([shot('s2', 500, 600), shot('n', 0, 100)]);
  for (const [o, t] of [[busy, reused], [reused, busy]]) { const m = merged(base, o, t); assert.deepEqual(m.conflicts, []); assert.deepEqual(m.settled.map((s) => [s.id, s.end]), [['n', 100], ['s2', 590]]); }
  // Both sides moved s1, and theirs also filled the place ours moved it to: one choice, whichever side is taken.
  const tangled = merged(base, cut([shot('s1', 200, 300), shot('s2', 500, 600)]), cut([shot('s1', 700, 800), shot('s2', 500, 600), shot('y', 250, 280)])); assert.deepEqual(tangled.conflicts.map((c) => [c.reason, c.ids]), [['same_shot', ['s1', 'y']]]);
  for (const side of ['ours', 'theirs'] as const) assert.ok(resolveTimeline(tangled, { [tangled.conflicts[0].id]: side }, PERSON).ok);
  const chain = merged(base, cut([shot('s1', 0, 100), shot('s2', 500, 600), shot('a', 200, 300), shot('b', 310, 400)]), cut([shot('s1', 0, 100), shot('s2', 500, 600), shot('t', 250, 350)]));
  assert.deepEqual(chain.conflicts.map((c) => c.ids), [['a', 'b', 't']], 'one pick settles all three');
  // Ours moved s2 onto free frames and theirs edited s2 in place; theirs also added a shot where ours put it.
  const m = merged(base, cut([shot('s1', 0, 100), shot('s2', 700, 800)]), cut([shot('s1', 0, 100), shot('s2', 500, 650)])); const c = m.conflicts[0]; assert.equal(m.conflicts.length, 1);
  const filled = merged(base, cut([shot('s1', 0, 100), shot('s2', 700, 800), shot('f', 520, 560)]), cut([shot('s1', 0, 100), shot('s2', 900, 950)]));
  const f = filled.conflicts[0]; assert.deepEqual(f.ids, ['s2']); assert.ok(resolveTimeline(filled, { [f.id]: 'ours' }, PERSON).ok);
  assert.deepEqual(resolveTimeline(filled, { [f.id]: 'base' }, PERSON), { ok: false, code: 'still_invalid', ids: ['s2', 'f'], problem: 'overlap' }, 'the old place is taken now'); assert.ok(resolveTimeline(m, { [c.id]: 'theirs' }, PERSON).ok);
});

test('settings: one side wins alone, two different changes are a choice, and no shot is lost to a shorter cut or a removed track', () => {
  const base = cut([shot('s1', 0, 100)]), wide = { ...RENDER, width: 3840, height: 2160 };
  assert.equal(merged(base, cut(base.shots, { render: wide }), base).settings.render.width, 3840);
  assert.deepEqual(merged(base, cut(base.shots, { render: wide }), cut([shot('s1', 0, 90)], { render: wide })).conflicts, [], 'the same change on both sides is one change');
  for (const flip of [false, true]) { const voiced = cut(base.shots, { tracks: [{ id: 'v1', kind: 'video' }, { id: 'a1', kind: 'voiceover' }] }), edit = cut([shot('s1', 0, 90)]); const m = flip ? merged(base, edit, voiced) : merged(base, voiced, edit); assert.equal(m.settings.tracks.find((x) => x.id === 'a1')!.kind, 'voiceover'); }
  const both = merged(base, cut(base.shots, { render: wide }), cut(base.shots, { render: { ...RENDER, width: 1280 } })); assert.deepEqual(both.conflicts.map((c) => c.id), ['settings:render']);
  const picked = resolveTimeline(both, { 'settings:render': 'theirs' }, PERSON); assert.ok(picked.ok); assert.equal(picked.timeline.render.width, 1280);
  // Ours ends the cut at 500; theirs has a shot past it.
  const short = merged(base, cut(base.shots, { durationFrames: 500 }), cut([...base.shots, shot('late', 600, 700)])); assert.deepEqual(short.conflicts.map((c) => c.id), ['settings:durationFrames']);
  assert.equal((resolveTimeline(short, { 'settings:durationFrames': 'ours' }, PERSON) as any).problem, 'past_the_end'); assert.ok(resolveTimeline(short, { 'settings:durationFrames': 'theirs' }, PERSON).ok);
  // Two sides each add a track. Ours also removes the music track, which theirs has just used.
  const V = { id: 'v1', kind: 'video' } as const, A = { id: 'a1', kind: 'music' } as const;
  const used = merged(base, cut(base.shots, { tracks: [V, { id: 'g1', kind: 'graphics' }] }), cut([...base.shots, shot('song', 0, 50, { trackId: 'a1' })], { tracks: [V, A, { id: 'vo', kind: 'voiceover' }] }));
  const kept = resolveTimeline(used, {}, agentA); assert.ok(kept.ok); assert.deepEqual(kept.timeline.tracks.map((x) => x.id), ['a1', 'g1', 'v1', 'vo']);
  const unused = resolveTimeline(merged(base, cut(base.shots, { tracks: [V] }), cut([shot('s1', 0, 90)])), {}, agentA); assert.ok(unused.ok); assert.deepEqual(unused.timeline.tracks.map((x) => x.id), ['v1'], 'a removed track nobody uses goes');
  const kinds = merged(base, cut(base.shots, { tracks: [V, { id: 'a1', kind: 'voiceover' }] }), cut(base.shots, { tracks: [V, { id: 'a1', kind: 'captions' }] })); assert.deepEqual(kinds.conflicts.map((c) => c.id), ['settings:tracks']);
  const k = resolveTimeline(kinds, { 'settings:tracks': 'theirs' }, PERSON); assert.ok(k.ok); assert.equal(k.timeline.tracks[0].kind, 'captions');
  assert.deepEqual(mergeTimelines(base, cut([shot('s1', 0, 100), shot('z', 50, 60)]), base), { ok: false, code: 'invalid_timeline', ids: ['ours', 's1', 'z'], problem: 'overlap' });
});

test('a changed frame rate never mixes with the other side’s edits: one whole draft is picked', () => {
  const base = cut([shot('s1', 0, 100)]), at25 = cut([shot('s1', 0, 104)], { timebase: { num: 25, den: 1 } }), edit = cut([shot('s1', 0, 100), shot('s2', 100, 200)]);
  for (const [o, t] of [[at25, edit], [edit, at25]]) { const m = merged(base, o, t); assert.deepEqual([m.conflicts.length, m.conflicts[0].reason, m.settled.length], [1, 'frame_rate', 0]);
    assert.equal((resolveTimeline(m, { cut: 'ours' }, agentA) as any).code, 'not_a_person'); const r = resolveTimeline(m, { cut: 'theirs' }, PERSON); assert.ok(r.ok); assert.deepEqual(r.timeline, orderTimeline(t)); }
  const alone = merged(base, at25, base); assert.deepEqual(alone.conflicts, []); const r = resolveTimeline(alone, {}, agentA); assert.ok(r.ok); assert.deepEqual(r.timeline, orderTimeline(at25));
  assert.deepEqual(merged(base, at25, at25).conflicts, []);
});

// ── The store ───────────────────────────────────────────────────────────────

const SCOPE: Scope = { tenantId: 6, companyId: 60, projectId: 600 };
const CTX: ValidationContext = { scope: SCOPE };
const owned = (extra: Partial<MediaProvenance> = {}, rights: object = {}): MediaProvenance => ({ origin: 'upload', rights: { basis: 'owned', usageScope: ['site'], ...rights }, ...extra } as MediaProvenance);
async function world() {
  clock = new Date('2026-12-01T12:00:00Z');
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true }); loadSchema(db);
  const env = { DB: d1Over(db) } as any; let key = 0;
  const ok = <T extends { ok: boolean }>(r: T) => { assert.equal(r.ok, true, JSON.stringify(r)); return r as Extract<T, { ok: true }>; };
  const asset = async (kind: any, scope = SCOPE) => (ok(await registerShotAsset(env, { scope }, { scope, kind, accessClass: 'confidential', actor: PERSON, idempotencyKey: `reg-${++key}` })) as any).assetUid as string;
  const take = (assetUid: string, digest: string, o: any = {}) => recordTake(env, o.ctx ?? CTX, { assetUid, parentRevisionUid: o.parent ?? null, digest, byteLength: 10, mediaProfile: o.profile ?? 'video/mp4',
    source: o.source ?? { store: 'r2_object', locator: 'FILES', id: `synthetic/${digest}`, revision: digest }, length: o.length === undefined ? { timebase: RATE, frames: 240 } : o.length, provenance: o.p ?? owned(), use: 'site', author: o.by ?? PERSON, idempotencyKey: o.key ?? `take-${++key}` });
  const select = (assetUid: string, revisionUid: string, expected: string | null = null, by: Actor = PERSON) => selectTake(env, CTX, { assetUid, expectedRevisionUid: expected, revisionUid, use: 'site', by, approvalRef: 'inbox:1', idempotencyKey: `sel-${++key}` });
  const ready = async (kind: any, digest: string, o: any = {}) => { const a = await asset(kind), t = ok(await take(a, digest, o)) as any; ok(await select(a, t.revisionUid)); return { assetUid: a, revisionUid: t.revisionUid as string, digest }; };
  const compose = (cutAssetUid: string, timeline: Timeline, o: any = {}) => composeCut(env, o.ctx ?? CTX, { cutAssetUid, parentRevisionUid: o.parent ?? null, timeline, use: o.use ?? 'site', author: o.by ?? agentA, idempotencyKey: o.key ?? `cut-${++key}` });
  const approve = (cutAssetUid: string, made: any, o: any = {}) => approveCut(env, CTX, { cutAssetUid, expectedRevisionUid: o.expected ?? null, revisionUid: made.revisionUid, statement: o.statement ?? made.statement, by: o.by ?? PERSON, approvalRef: 'inbox:2', idempotencyKey: o.key ?? `ok-${++key}` });
  const head = (uid: string) => (db.prepare('SELECT head_revision_uid h FROM work_graph_assets WHERE asset_uid = ?').get(uid) as any).h;
  const count = (sql: string) => Number((db.prepare(sql).get() as any).n);
  return { db, env, ok, asset, take, select, ready, compose, approve, head, count };
}
const code = (r: any) => r.ok ? 'ok' : r.provenance ? r.provenance.join(',') : r.problem ?? r.code;
const place = (take: any, id: string, start: number, end: number, extra: Partial<Shot> = {}) => shot(id, start, end, { take, ...extra });

test('two agents take separate shots, a person picks, and the cut pins exactly those takes and settings', async () => {
  const w = await world(), a = await w.asset('video'), b = await w.asset('video');
  const a1: any = w.ok(await w.take(a, hex(1), { by: agentA })), a2: any = w.ok(await w.take(a, hex(2), { by: agentB, p: owned({ origin: 'generated', generation: { provider: 'synthetic', model: 'm', recipe: 'a private prompt', seed: '7', reproducible: false, reproducibilityVerifiedAt: null } }) })), b1: any = w.ok(await w.take(b, hex(3), { by: agentB }));
  assert.equal(w.head(a), null, 'a take moves nothing'); assert.equal((await w.select(a, a1.revisionUid, null, agentA) as any).code, 'person_required');
  w.ok(await w.select(a, a2.revisionUid)); w.ok(await w.select(b, b1.revisionUid)); assert.equal(w.head(a), a2.revisionUid);
  const song = await w.ready('audio', hex(4), { p: owned({}, { basis: 'licensed', licenseRef: 'LIC-1', licensor: 'Sample Library', attribution: 'Music: Sample Library' }) });
  const c = await w.asset('composite'), pin = (assetUid: string, r: any, digest: string) => ({ assetUid, revisionUid: r.revisionUid, digest });
  const t = cut([place(pin(a, a2, hex(2)), 's1', 0, 100), place(pin(b, b1, hex(3)), 's2', 100, 200), place(song, 'song', 0, 200, { trackId: 'a1' }), place(pin(a, a2, hex(2)), 's1b', 300, 340, { sourceIn: 200 })]);
  const made: any = w.ok(await w.compose(c, t)); const said = JSON.parse(made.statement);
  assert.equal(made.digest, await sha256Hex(new TextEncoder().encode(made.statement))); assert.deepEqual(said.timeline, orderTimeline(t));
  assert.deepEqual(said.sources.map((s: any) => [s.revision, s.digest]).sort(), [[a2.revisionUid, hex(2)], [b1.revisionUid, hex(3)], [song.revisionUid, hex(4)]].sort(), 'each take once');
  const licensed = said.sources.find((s: any) => s.asset === song.assetUid); assert.deepEqual([licensed.license, licensed.attribution, licensed.kind], ['LIC-1', 'Music: Sample Library', 'audio']);
  assert.doesNotMatch(made.statement + JSON.stringify(w.db.prepare('SELECT recipe FROM work_graph_revisions').all()), /private prompt/);
  assert.equal(w.count("SELECT COUNT(*) n FROM work_graph_edges WHERE edge_kind = 'component'"), 3); assert.equal(w.head(c), null, 'composing publishes nothing');
  // The order the lists came in changes nothing; one frame or one render setting changes everything.
  const again: any = w.ok(await w.compose(c, { ...t, shots: [...t.shots].reverse(), tracks: [...t.tracks].reverse() })); assert.equal(again.digest, made.digest); assert.equal(again.renderKey, made.renderKey); assert.equal(made.renderKey, renderKey(made.digest));
  for (const other of [{ ...t, durationFrames: 999 }, { ...t, render: { ...RENDER, rendererVersion: 'synthetic-2' } }, { ...t, shots: t.shots.map((s) => s.id === 's1' ? { ...s, sourceIn: 1 } : s) }]) assert.notEqual((w.ok(await w.compose(c, other)) as any).digest, made.digest);
  assert.equal(code(await w.approve(c, made, { by: agentA })), 'person_required'); w.ok(await w.approve(c, made)); assert.equal(w.head(c), made.revisionUid);
});

test('a retry writes nothing twice, and a late cut cannot replace a newer one', async () => {
  const w = await world(), a = await w.ready('video', hex(1)), c = await w.asset('composite'), t = cut([place(a, 's1', 0, 100)]);
  const first: any = w.ok(await w.compose(c, t, { key: 'k1' })), rows = w.count('SELECT COUNT(*) n FROM work_graph_revisions'), again: any = w.ok(await w.compose(c, t, { key: 'k1' }));
  assert.deepEqual([again.revisionUid, again.replayed, again.renderKey], [first.revisionUid, true, first.renderKey]); assert.equal(w.count('SELECT COUNT(*) n FROM work_graph_revisions'), rows);
  assert.equal(code(await w.compose(c, { ...t, durationFrames: 900 }, { key: 'k1' })), 'idempotency_conflict');
  const second: any = w.ok(await w.compose(c, { ...t, durationFrames: 900 }, { by: agentB })); // Two agents' cuts stand side by side.
  w.ok(await w.approve(c, first, { key: 'y' })); assert.equal((w.ok(await w.approve(c, first, { key: 'y' })) as any).replayed, true);
  assert.equal(code(await w.approve(c, second)), 'stale_revision'); assert.equal(code(await w.approve(c, second, { expected: first.revisionUid })), 'not_descendant'); assert.equal(w.head(c), first.revisionUid);
});

test('a cut refuses a take that is stale, swapped, too short, at another rate, on the wrong track or withdrawn', async () => {
  const w = await world(), a = await w.ready('video', hex(1)), c = await w.asset('composite'), one = (take: any, o: any = {}) => cut([place(take, 's1', 0, 100, o)]);
  assert.equal(code(await w.compose(c, one({ ...a, digest: hex(9) }))), 'pin_mismatch'); assert.equal(code(await w.compose(c, one({ ...a, assetUid: 'other' }))), 'not_found');
  assert.equal(code(await w.compose(c, one(a, { sourceIn: 141 }))), 'too_short'); assert.equal(code(await w.compose(c, one(a, { sourceIn: 140 }))), 'ok');
  assert.equal(code(await w.compose(c, one(a, { trackId: 'a1' }))), 'kind_mismatch'); assert.equal(code(await w.compose(c, cut([]))), 'malformed'); assert.equal(code(await w.compose(c, one(a), { use: '' })), 'malformed');
  assert.equal(code(await w.compose(c, cut([place(a, 's1', 0, 100), place(a, 's2', 50, 90)]))), 'overlap'); assert.equal(code(await w.compose(a.assetUid, one(a))), 'kind_mismatch');
  assert.equal(code(await w.compose(c, one(await w.ready('video', hex(2), { length: { timebase: { num: 24, den: 1 }, frames: 240 } })))), 'rate_mismatch');
  assert.equal(code(await w.compose(c, one(await w.ready('video', hex(3), { length: { timebase: { num: 48000, den: 2002 }, frames: 240 } })))), 'ok', 'the same rate written another way');
  // A newer take was picked: the old pin is stale at once, and a cut composed before it cannot be approved.
  const made: any = w.ok(await w.compose(c, one(a))), next: any = w.ok(await w.take(a.assetUid, hex(4), { parent: a.revisionUid })); w.ok(await w.select(a.assetUid, next.revisionUid, a.revisionUid));
  assert.equal(code(await w.compose(c, one(a))), 'not_a_head'); assert.equal(code(await w.approve(c, made)), 'not_a_head'); assert.equal(w.head(c), null);
  const unpicked = await w.asset('video'), raw: any = w.ok(await w.take(unpicked, hex(5))); assert.equal(code(await w.compose(c, one({ assetUid: unpicked, revisionUid: raw.revisionUid, digest: hex(5) }))), 'not_a_head', 'nobody picked it');
  const loose: any = w.ok(await w.take(unpicked, hex(6))); w.ok(await tombstoneRevision(w.env, CTX, { revisionUid: loose.revisionUid, reason: 'withdrawn', actor: PERSON, idempotencyKey: 'tomb' } as any) as any);
  assert.equal(code(await w.select(unpicked, loose.revisionUid)), 'not_found', 'a withdrawn take cannot be picked');
});

test('rights are the take’s own record: missing, expired, out of scope or without consent, it is refused', async () => {
  const w = await world(), a = await w.asset('video');
  assert.equal(code(await w.take(a, hex(1), { p: owned({}, { basis: null }) })), 'rights_missing'); assert.equal(code(await w.take(a, hex(1), { p: owned({}, { usageScope: ['deck'] }) })), 'usage_out_of_scope');
  assert.equal(code(await w.take(a, hex(1), { p: owned({}, { basis: 'licensed' }) })), 'license_ref_missing'); assert.equal(code(await w.take(a, hex(1), { p: owned({ origin: 'generated' }) })), 'generation_missing');
  for (const consent of [{ showsPerson: true, consentAt: null, consentByUserId: null }, { showsPerson: true, consentAt: '2026-11-01T00:00:00Z', consentByUserId: null }]) {
    const face: any = w.ok(await w.take(a, hex(2), { p: owned({ consent }) })); assert.equal(code(await w.select(a, face.revisionUid)), 'consent_missing'); }
  const agreed = await w.ready('video', hex(3), { p: owned({ consent: { showsPerson: true, consentAt: '2026-11-01T00:00:00Z', consentByUserId: 44 } }) });
  const c = await w.asset('composite'), t = cut([place(agreed, 's1', 0, 100)]), made: any = w.ok(await w.compose(c, t)); assert.equal(JSON.parse(made.statement).sources[0].shows_person, true);
  assert.equal(code(await w.compose(c, t, { use: 'broadcast' })), 'usage_out_of_scope');
  // The licence runs out between the draft and the approval.
  const song = await w.ready('audio', hex(4), { p: owned({}, { basis: 'licensed', licenseRef: 'L', expiresAt: '2026-12-02T00:00:00Z' }) }), late: any = w.ok(await w.compose(c, cut([place(song, 'song', 0, 100, { trackId: 'a1' })])));
  clock = new Date('2026-12-02T00:00:00Z'); assert.equal(code(await w.approve(c, late)), 'license_expired'); assert.equal(w.head(c), null); w.ok(await w.approve(c, made));
});

test('a person approves the exact statement: another text, even with the same meaning, is refused', async () => {
  const w = await world(), a = await w.ready('video', hex(1)), c = await w.asset('composite'), made: any = w.ok(await w.compose(c, cut([place(a, 's1', 0, 100)])));
  const said = JSON.parse(made.statement);
  for (const statement of [JSON.stringify(said, null, 1), JSON.stringify({ ...said, use: 'broadcast' }), '', 'null', undefined]) assert.equal(code(await w.approve(c, { ...made, statement })), 'statement_mismatch');
  assert.equal(code(await w.approve(c, { ...made, revisionUid: a.revisionUid })), 'not_found'); assert.equal(w.head(c), null);
  assert.equal(code(await w.approve(a.assetUid, { ...made, revisionUid: a.revisionUid })), 'not_found', 'a take is not a cut');
  const other = await w.asset('composite'); assert.equal(code(await w.approve(other, made)), 'not_found', 'nor is it another cut’s');
  const b = await w.asset('video'); assert.equal(code(await w.select(b, a.revisionUid)), 'not_found', 'a shot cannot use another shot’s take');
});

test('a head set by another path is still held to the take’s rights, and no head moves without an approval', async () => {
  const w = await world(), c = await w.asset('composite'), tracks = [{ id: 'v1', kind: 'video' }, { id: 'cc', kind: 'captions' }] as any;
  const move = (assetUid: string, revisionUid: string, digest: string, approval = true) => advanceHead(w.env, CTX, { assetUid, expectedRevisionUid: null, revisionUid, actor: PERSON, idempotencyKey: `raw-${revisionUid}-${approval}`,
    ...(approval ? { approval: { ref: 'x', contentDigest: digest, reviewer: PERSON, decidedAt: clock.toISOString() } } : {}) });
  const face = await w.asset('video'), shown: any = w.ok(await w.take(face, hex(1), { p: owned({ consent: { showsPerson: true, consentAt: null, consentByUserId: null } }) }));
  assert.equal(code(await move(face, shown.revisionUid, hex(1), false)), 'approval_required'); w.ok(await move(face, shown.revisionUid, hex(1)) as any);
  const draft: any = w.ok(await w.compose(c, cut([place({ assetUid: face, revisionUid: shown.revisionUid, digest: hex(1) }, 's1', 0, 100)]))); assert.equal(code(await w.approve(c, draft)), 'consent_missing', 'a draft may show a person; an approved cut needs their consent');
  // A caption file recorded without any rights at all.
  const words = await w.asset('document'), bare: any = w.ok(await createRevision(w.env, CTX, { assetUid: words, parents: [], digest: hex(2), byteLength: 1, mediaProfile: 'text/vtt', source: { store: 'd1_record', locator: 'synthetic', id: '1', revision: '1' }, author: PERSON, idempotencyKey: 'bare' }) as any);
  w.ok(await move(words, bare.revisionUid, hex(2)) as any); assert.equal(code(await w.compose(c, cut([place({ assetUid: words, revisionUid: bare.revisionUid, digest: hex(2) }, 'cc1', 0, 9, { trackId: 'cc' })], { tracks }))), 'rights_missing');
});

test('another company, or another project of the same company, sees no asset, take or cut', async () => {
  const w = await world(), a = await w.ready('video', hex(1)), c = await w.asset('composite'), t = cut([place(a, 's1', 0, 100)]);
  for (const scope of [{ ...SCOPE, tenantId: 7 }, { ...SCOPE, companyId: 61 }, { ...SCOPE, projectId: 601 }]) {
    const ctx = { scope }; assert.equal(code(await w.take(a.assetUid, hex(2), { ctx })), 'not_found'); assert.equal(code(await w.compose(c, t, { ctx })), 'not_found');
    assert.equal(code(await selectTake(w.env, ctx, { assetUid: a.assetUid, expectedRevisionUid: null, revisionUid: a.revisionUid, use: 'site', by: PERSON, approvalRef: 'x', idempotencyKey: 'x' })), 'not_found');
    const theirs = await w.asset('composite', scope); assert.equal(code(await w.compose(theirs, t, { ctx })), 'not_found', 'its own cut cannot pin our take');
  }
  assert.equal(code(await w.compose(c, t, { ctx: { scope: { ...SCOPE, projectId: null } } })), 'ok', 'a company-wide caller covers its projects');
});

test('captions and D5583 images are takes too, each with its own rights', async () => {
  const w = await world(), c = await w.asset('composite'), v = await w.ready('video', hex(1)), tracks = [{ id: 'v1', kind: 'video' }, { id: 'cc', kind: 'captions' }, { id: 'g1', kind: 'graphics' }] as any;
  const words = await w.ready('document', hex(2), { length: null, profile: 'text/vtt', source: { store: 'd1_record', locator: 'synthetic_captions', id: '1', revision: '1' } });
  assert.equal(code(await w.take(words.assetUid, hex(3), { source: { store: 'd1_record', locator: 'synthetic_captions', id: '1', revision: '2' } })), 'malformed', 'captions have no length'); assert.equal(code(await w.take(v.assetUid, hex(3), { length: null })), 'malformed');
  const image: any = w.ok(await registerMediaAsset(w.env, CTX, { scope: SCOPE, kind: 'image', accessClass: 'confidential', actor: PERSON, idempotencyKey: 'img' }) as any);
  const logo: any = w.ok(await recordMaster(w.env, CTX, { assetUid: image.assetUid, expectedRevisionUid: null, digest: hex(5), byteLength: 9, mediaProfile: 'image/png', source: { store: 'r2_object', locator: 'FILES', id: 'synthetic/logo', revision: hex(5) }, provenance: owned(), use: 'site', by: PERSON, idempotencyKey: 'logo' }) as any);
  const t = cut([place(v, 's1', 0, 100), place(words, 'cc1', 0, 900, { trackId: 'cc' }), place({ assetUid: image.assetUid, revisionUid: logo.revisionUid, digest: hex(5) }, 'logo', 0, 900, { trackId: 'g1' })], { tracks });
  const made: any = w.ok(await w.compose(c, t)); assert.equal(JSON.parse(made.statement).sources.length, 3); w.ok(await w.approve(c, made));
  assert.equal((await registerShotAsset(w.env, CTX, { scope: SCOPE, kind: 'image' as any, accessClass: 'confidential', actor: PERSON, idempotencyKey: 'no' }) as any).code, 'kind_mismatch', 'images stay D5583’s');
});

test('#5585 publishes a finished master, and refuses it once its cut or any take in it is replaced', async () => {
  // Synthetic brand owner 41 attests and approves; author 31 may not approve their own release.
  const OWNER: Actor = { kind: 'person', userId: 41 }, REL: ReleaseContext = { scope: { ...SCOPE, projectId: null }, authorities: new Map([[41, ['brand_owner']]]) };
  const run = async (inputs: (cut: any) => any[], change?: 'take' | 'cut') => {
    const w = await world(), a = await w.ready('video', hex(1)), b = await w.ready('video', hex(2)), c = await w.asset('composite'), t = cut([place(a, 's1', 0, 100), place(b, 's2', 100, 200)]);
    const made: any = w.ok(await w.compose(c, t)); w.ok(await w.approve(c, made));
    const m = await w.asset('video'), digest = hex(9);
    const master: any = w.ok(await createRevision(w.env, CTX, { assetUid: m, parents: [], digest, byteLength: 10, mediaProfile: 'video/mp4', source: { store: 'r2_object', locator: 'FILES', id: 'synthetic/master', revision: digest },
      author: PERSON, idempotencyKey: 'master', dependencies: inputs({ cutAssetUid: c, revisionUid: made.revisionUid, statement: made.statement }) }) as any);
    w.ok(await advanceHead(w.env, CTX, { assetUid: m, expectedRevisionUid: null, revisionUid: master.revisionUid, actor: PERSON, idempotencyKey: 'master-ok', approval: { ref: 'inbox:3', contentDigest: digest, reviewer: OWNER, decidedAt: clock.toISOString() } }) as any);
    const line: any = w.ok(await registerReleaseLine(w.env, REL, { scope: SCOPE, audience: 'investors', actor: PERSON, idempotencyKey: 'line' }) as any);
    const man: any = w.ok(await cutManifest(w.env, REL, { lineAssetUid: line.lineAssetUid, components: [{ assetUid: m, revisionUid: master.revisionUid, digest, role: 'video_master' }], partial: false, author: PERSON, idempotencyKey: 'man' }) as any);
    for (const requirement of ['brand_rights', 'claims_review'] as const) w.ok(await attestComponent(w.env, REL, { revisionUid: master.revisionUid, digest, requirement, evidenceRef: `ev:${requirement}`, authority: 'brand_owner', actor: OWNER, idempotencyKey: `att-${requirement}` }) as any);
    w.ok(await decideRelease(w.env, REL, { manifestUid: man.manifestUid, digest: man.digest, audience: 'investors', purpose: 'publish', profile: 'marketing', authority: 'brand_owner', decision: 'approve', reviewer: OWNER, approvalRef: 'approvals:1', citations: [], disclosureRef: 'disclosure:1', rightsRef: 'rights:1', idempotencyKey: 'dec' }) as any);
    if (change === 'take') { const next: any = w.ok(await w.take(a.assetUid, hex(4), { parent: a.revisionUid })); w.ok(await w.select(a.assetUid, next.revisionUid, a.revisionUid)); }
    if (change === 'cut') { const next: any = w.ok(await w.compose(c, { ...t, durationFrames: 900 }, { parent: made.revisionUid })); w.ok(await w.approve(c, next, { expected: made.revisionUid })); }
    return publishRelease(w.env, REL, { lineAssetUid: line.lineAssetUid, manifestUid: man.manifestUid, expectedManifestUid: null, effects: [], actor: PERSON, idempotencyKey: 'pub' });
  };
  assert.equal(code(await run(masterInputs)), 'ok'); assert.equal(code(await run(masterInputs, 'cut')), 'rebuild_required'); assert.equal(code(await run(masterInputs, 'take')), 'rebuild_required');
  // Why the takes are named too: with the cut alone, the replaced take goes unseen.
  assert.equal(code(await run((x) => masterInputs(x).slice(0, 1), 'take')), 'ok');
});
