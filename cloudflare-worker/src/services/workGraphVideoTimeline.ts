/**
 * D5584 part 1 (#5584, WorkGraph P1 under the #5577 epic) — a video or audio cut as shots on tracks: the timeline, what
 * happens when two drafts of it meet, and the pinned statement of what a render is made from. Preview-only: a service
 * and its tests, with no route, no migration, no bytes, no render and no Stream call.
 *
 *   TIME       Whole frames at one exact rate (`num/den`), half-open: a shot covers `start` up to, not including, `end`.
 *              Two shots that only touch do not overlap, and nothing is rounded.
 *   SHOTS      Each shot is its own `video` or `audio` asset, so two agents on two shots never share a head. A TAKE is
 *              one immutable revision of that asset (`recordTake`); a person picks the take in use (`selectTake`).
 *   MERGE      `mergeTimelines` joins two drafts cut from one base. A shot only one side changed takes that side. Two
 *              different edits of one shot, or two sides' shots over the same frames of one track, are a CONFLICT that
 *              names every shot involved: neither side is placed until a person picks (`resolveTimeline`).
 *   CUT        `composeCut` records a composite revision that pins every take the timeline uses and whose digest is the
 *              canonical statement of the timeline, the render settings and each source's digest, rights, consent and
 *              origin. Same inputs, same digest, so a retried render has one name (`renderKey`). `approveCut` is a
 *              person's, and reads the rights again at that moment.
 *   MASTER     `masterInputs` lists what a finished render is recorded as made from, so #5585 refuses to publish it once
 *              the cut or any take in it is replaced.
 *
 * Rights are read from what the take recorded, never from the caller. The statement itself is returned, not stored: the
 * revision holds its digest, and no store of it is chosen here (D5584).
 */
import type { Env } from '../types';
import {
  WORK_GRAPH_DEPS, WORK_GRAPH_LIMITS, advanceHead, createRevision, registerAsset,
  type AdvanceHeadResult, type CreateRevisionResult, type RegisterAssetResult,
} from './workGraphRevisions';
import { sha256Hex, type AccessClass, type Actor, type AssetKind, type Scope, type SourceRef, type ValidationContext } from './workGraphContracts';
import { MEDIA_POLICY, RECIPE_MAX_CHARS } from './workGraphVariants';
import { checkProvenance, type MediaProvenance, type ProvenanceCode } from './workGraphMedia';
import { canonicalJson } from './decks/cardBlobs';

export const CUT_MEDIA_PROFILE = 'application/vnd.axal.workgraph-cut+json';

/** What each track plays, and the asset kinds a take on it may be. */
export const TRACK_KINDS = {
  video: ['video'], graphics: ['video', 'image'], voiceover: ['audio'], music: ['audio'], captions: ['document'],
} as const satisfies Record<string, readonly AssetKind[]>;
export type TrackKind = keyof typeof TRACK_KINDS;

/** One pin fewer than #5581 holds: a master names the cut as well as every take in it. */
export const TIMELINE_LIMITS = Object.freeze({ tracks: 32, shots: 500, takes: WORK_GRAPH_LIMITS.maxDependencies - 1, frames: 24 * 60 * 60 * 120 });

export interface Timebase { num: number; den: number }
export interface TakePin { assetUid: string; revisionUid: string; digest: string }
export interface Track { id: string; kind: TrackKind }
export interface Shot {
  id: string; trackId: string;
  /** Frames on the timeline, half-open. */
  start: number; end: number;
  /** The take's own first frame used. */
  sourceIn: number;
  take: TakePin;
}
export interface RenderSettings {
  container: 'mp4' | 'webm' | 'mov'; videoCodec: 'h264' | 'h265' | 'vp9' | 'av1' | 'prores' | 'none';
  width: number; height: number; colorSpace: 'bt709' | 'bt2020' | 'srgb';
  audioSampleRate: 44100 | 48000;
  /** The exact renderer build, so another build is another cut. */
  rendererVersion: string;
}
export interface Timeline {
  version: 1; timebase: Timebase; durationFrames: number; tracks: Track[]; shots: Shot[]; render: RenderSettings;
}

export type TimelineProblem =
  | 'malformed' | 'too_large' | 'duplicate_track' | 'duplicate_shot' | 'unknown_track' | 'bad_interval' | 'past_the_end' | 'overlap' | 'too_many_takes';
export type Checked = { ok: true } | { ok: false; code: TimelineProblem; ids: string[] };

const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/, HEX64 = /^[0-9a-f]{64}$/;
const whole = (n: unknown, min: number, max = TIMELINE_LIMITS.frames): n is number => Number.isSafeInteger(n) && (n as number) >= min && (n as number) <= max;
const only = (o: unknown, keys: string[]): o is Record<string, unknown> => !!o && typeof o === 'object' && !Array.isArray(o)
  && Object.keys(o).length === keys.length && keys.every((k) => Object.prototype.hasOwnProperty.call(o, k));
const same = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);
const meets = (a: Shot, b: Shot) => a.trackId === b.trackId && a.start < b.end && b.start < a.end;
const byPlace = (a: Shot, b: Shot) => (a.trackId < b.trackId ? -1 : a.trackId > b.trackId ? 1 : a.start - b.start || (a.id < b.id ? -1 : 1));

function timebaseOk(t: unknown): t is Timebase {
  return only(t, ['num', 'den']) && whole(t.num, 1, 1_000_000) && whole(t.den, 1, 1_000_000);
}
function renderOk(r: unknown): r is RenderSettings {
  return only(r, ['container', 'videoCodec', 'width', 'height', 'colorSpace', 'audioSampleRate', 'rendererVersion'])
    && ['mp4', 'webm', 'mov'].includes(r.container as string) && ['h264', 'h265', 'vp9', 'av1', 'prores', 'none'].includes(r.videoCodec as string)
    && whole(r.width, 0, 8192) && whole(r.height, 0, 8192) && ['bt709', 'bt2020', 'srgb'].includes(r.colorSpace as string)
    && [44100, 48000].includes(r.audioSampleRate as number) && typeof r.rendererVersion === 'string' && ID.test(r.rendererVersion);
}
function shotOk(s: unknown): s is Shot {
  return only(s, ['id', 'trackId', 'start', 'end', 'sourceIn', 'take']) && typeof s.id === 'string' && ID.test(s.id) && typeof s.trackId === 'string'
    && only(s.take, ['assetUid', 'revisionUid', 'digest']) && typeof s.take.assetUid === 'string' && !!s.take.assetUid
    && typeof s.take.revisionUid === 'string' && !!s.take.revisionUid && typeof s.take.digest === 'string' && HEX64.test(s.take.digest);
}

/** Whether one timeline holds together on its own. Reads nothing. Unknown fields are refused, so nothing goes unpinned. */
export function checkTimeline(t: Timeline): Checked {
  const no = (code: TimelineProblem, ...ids: string[]): Checked => ({ ok: false, code, ids });
  if (!only(t, ['version', 'timebase', 'durationFrames', 'tracks', 'shots', 'render']) || t.version !== 1 || !timebaseOk(t.timebase) || !renderOk(t.render)
    || !whole(t.durationFrames, 1) || !Array.isArray(t.tracks) || !Array.isArray(t.shots)) return no('malformed');
  if (t.tracks.length > TIMELINE_LIMITS.tracks || t.shots.length > TIMELINE_LIMITS.shots) return no('too_large');
  const tracks = new Set<string>(), shots = new Set<string>(), takes = new Set<string>();
  for (const track of t.tracks) {
    if (!only(track, ['id', 'kind']) || typeof track.id !== 'string' || !ID.test(track.id) || !Object.prototype.hasOwnProperty.call(TRACK_KINDS, track.kind)) return no('malformed');
    if (tracks.has(track.id)) return no('duplicate_track', track.id);
    tracks.add(track.id);
  }
  for (const s of t.shots) {
    if (!shotOk(s)) return no('malformed', String((s as Shot | null)?.id ?? ''));
    if (shots.has(s.id)) return no('duplicate_shot', s.id);
    shots.add(s.id); takes.add(s.take.revisionUid);
    if (!tracks.has(s.trackId)) return no('unknown_track', s.id, s.trackId);
    if (!whole(s.start, 0) || !whole(s.end, 1) || !whole(s.sourceIn, 0) || s.end <= s.start) return no('bad_interval', s.id);
    if (s.end > t.durationFrames) return no('past_the_end', s.id);
  }
  const placed = [...t.shots].sort(byPlace);
  for (let i = 1; i < placed.length; i += 1) if (meets(placed[i - 1], placed[i])) return no('overlap', placed[i - 1].id, placed[i].id);
  // #5581 holds at most this many pins on one revision.
  if (takes.size > TIMELINE_LIMITS.takes) return no('too_many_takes', String(takes.size));
  return { ok: true };
}

/** The same cut written in one order, whatever order its lists came in. */
export function orderTimeline(t: Timeline): Timeline {
  return { ...t, tracks: [...t.tracks].sort((a, b) => (a.id < b.id ? -1 : 1)), shots: [...t.shots].sort(byPlace) };
}

// ---------------------------------------------------------------------------------------------------------------
// Two drafts of one base.

export type Side = 'base' | 'ours' | 'theirs';
export interface TimelineConflict {
  id: string;
  /** `frame_rate` disputes the whole cut: a frame number means another moment at another rate, so nothing mixes. */
  reason: 'same_shot' | 'same_frames' | 'settings' | 'frame_rate';
  /** The shots involved, or the one setting's name. */
  ids: string[];
  base: Shot[]; ours: Shot[]; theirs: Shot[];
}
type Settings = Pick<Timeline, 'timebase' | 'durationFrames' | 'tracks' | 'render'>;
export interface TimelineMerge {
  /** Shots nobody disputes. A disputed shot is in `conflicts` and is not here, on either side. */
  settled: Shot[];
  settings: Settings;
  /** Tracks one side removed and the other still uses somewhere: kept only while a shot is on them. */
  keptIfUsed: string[];
  conflicts: TimelineConflict[];
  /** Both sides changed something, so the result is neither draft. */
  combined: boolean;
  sides: Record<Side, Timeline>;
}
export type TimelineRefusal = { ok: false; code: 'invalid_timeline' | 'unresolved' | 'unknown_conflict' | 'not_a_person' | 'still_invalid'; ids: string[]; problem?: TimelineProblem };

const byId = <T extends { id: string }>(list: T[]) => new Map(list.map((x) => [x.id, x]));

/** Join two drafts cut from the same base. Pure. Nothing is overwritten: what both sides touched is listed for a person. */
export function mergeTimelines(base: Timeline, ours: Timeline, theirs: Timeline): { ok: true; merge: TimelineMerge } | TimelineRefusal {
  const sides = { base, ours, theirs };
  for (const side of ['base', 'ours', 'theirs'] as const) {
    const c = checkTimeline(sides[side]);
    if (!c.ok) return { ok: false, code: 'invalid_timeline', ids: [side, ...c.ids], problem: c.code };
    sides[side] = orderTimeline(sides[side]);
  }
  const { base: B, ours: O, theirs: T } = sides;
  const conflicts: TimelineConflict[] = [];
  const combined = !same(O, B) && !same(T, B);
  if (combined && !same(O, T) && (!same(O.timebase, B.timebase) || !same(T.timebase, B.timebase))) {
    conflicts.push({ id: 'cut', reason: 'frame_rate', ids: ['timebase'], base: B.shots, ours: O.shots, theirs: T.shots });
    return { ok: true, merge: { settled: [], settings: pick(B), keptIfUsed: [], conflicts, combined, sides } };
  }

  const b = byId(B.shots), o = byId(O.shots), t = byId(T.shots), ids = [...new Set([...b.keys(), ...o.keys(), ...t.keys()])].sort();
  const changed = (x: Map<string, Shot>, id: string) => !same(x.get(id) ?? null, b.get(id) ?? null);
  // Shots that dispute each other, joined into groups: a pick settles the whole group at once.
  const parent = new Map(ids.map((id) => [id, id]));
  const root = (id: string): string => { let r = id; while (parent.get(r) !== r) r = parent.get(r)!; return r; };
  const disputed = new Set<string>(), edited = new Set<string>();
  const dispute = (x: string, y: string) => { parent.set(root(y), root(x)); disputed.add(x).add(y); };
  for (const id of ids) if (changed(o, id) && changed(t, id) && !same(o.get(id) ?? null, t.get(id) ?? null)) { edited.add(id); dispute(id, id); }
  // Two shots of one side never overlap (each timeline was checked), so only ours against theirs can. A shot the other
  // side moved or removed is no longer there to be overlapped, unless its own side changed it too.
  const stands = (mine: Map<string, Shot>, other: Map<string, Shot>, id: string) => changed(mine, id) || !changed(other, id);
  for (const x of O.shots) for (const y of T.shots) if (x.id !== y.id && meets(x, y) && stands(o, t, x.id) && stands(t, o, y.id)) dispute(x.id, y.id);
  const groups = new Map<string, string[]>();
  for (const id of ids) if (disputed.has(id)) groups.set(root(id), [...(groups.get(root(id)) ?? []), id]);
  for (const group of groups.values()) {
    const of = (x: Map<string, Shot>) => group.map((id) => x.get(id)).filter((s): s is Shot => !!s);
    conflicts.push({ id: `shots:${group.join('+')}`, reason: group.some((id) => edited.has(id)) ? 'same_shot' : 'same_frames', ids: group, base: of(b), ours: of(o), theirs: of(t) });
  }
  const settled = ids.filter((id) => !disputed.has(id)).map((id) => (changed(o, id) ? o : t).get(id)).filter((s): s is Shot => !!s).sort(byPlace);

  const settings = pick(B);
  const setting = (key: 'durationFrames' | 'render' | 'tracks') => conflicts.push({ id: `settings:${key}`, reason: 'settings', ids: [key], base: [], ours: [], theirs: [] });
  const choose = <K extends 'durationFrames' | 'render'>(key: K) => {
    const oc = !same(O[key], B[key]), tc = !same(T[key], B[key]);
    if (oc && tc && !same(O[key], T[key])) { setting(key); return; }
    settings[key] = oc ? O[key] : T[key];
  };
  settings.timebase = same(O.timebase, B.timebase) ? T.timebase : O.timebase; // Only one side can have changed it here.
  choose('render');
  choose('durationFrames');
  // One side shortened the cut and the other has a shot past the new end: how long the cut runs is a person's call.
  const last = Math.max(0, ...[...settled, ...conflicts.flatMap((c) => [...c.ours, ...c.theirs])].map((s) => s.end));
  if (last > settings.durationFrames && !conflicts.some((c) => c.id === 'settings:durationFrames')) { settings.durationFrames = B.durationFrames; setting('durationFrames'); }
  // Tracks join one by one, so two sides can each add one.
  const bt = byId(B.tracks), ot = byId(O.tracks), tt = byId(T.tracks), tracks: Track[] = [], keptIfUsed: string[] = [];
  let tracksDisputed = false;
  for (const id of [...new Set([...bt.keys(), ...ot.keys(), ...tt.keys()])].sort()) {
    const was = bt.get(id), mine = ot.get(id), other = tt.get(id);
    if (mine && other && !same(mine, other) && !same(mine, was ?? null) && !same(other, was ?? null)) { tracksDisputed = true; tracks.push(was ?? mine); continue; }
    if (was && (!mine || !other)) keptIfUsed.push(id);
    tracks.push((mine && !same(mine, was ?? null) ? mine : other ?? mine ?? was)!);
  }
  if (tracksDisputed) setting('tracks');
  settings.tracks = tracks;
  return { ok: true, merge: { settled, settings, keptIfUsed, conflicts, combined, sides } };
}
const pick = (t: Timeline): Settings => ({ timebase: t.timebase, durationFrames: t.durationFrames, tracks: t.tracks, render: t.render });

/**
 * The timeline a merge describes. With no conflict anyone may ask for it. Otherwise a person picks a side for every
 * conflict, and the result is checked again: a pick that still overlaps another shot is refused, never adjusted.
 */
export function resolveTimeline(merge: TimelineMerge, picks: Record<string, Side>, by: Actor): { ok: true; timeline: Timeline } | TimelineRefusal {
  const unknown = Object.keys(picks).filter((id) => !merge.conflicts.some((c) => c.id === id));
  if (unknown.length) return { ok: false, code: 'unknown_conflict', ids: unknown };
  if (merge.conflicts.length && by?.kind !== 'person') return { ok: false, code: 'not_a_person', ids: merge.conflicts.map((c) => c.id) };
  const open = merge.conflicts.filter((c) => !['base', 'ours', 'theirs'].includes(picks[c.id]));
  if (open.length) return { ok: false, code: 'unresolved', ids: open.map((c) => c.id) };
  if (merge.conflicts[0]?.reason === 'frame_rate') return { ok: true, timeline: merge.sides[picks.cut] };
  const settings: Settings = { ...merge.settings }, shots = [...merge.settled];
  for (const c of merge.conflicts) {
    const side = picks[c.id], from = merge.sides[side];
    if (c.reason !== 'settings') shots.push(...c[side]);
    else if (c.ids[0] === 'render') settings.render = from.render;
    else if (c.ids[0] === 'durationFrames') settings.durationFrames = from.durationFrames;
    else { const theirs = byId(from.tracks); settings.tracks = settings.tracks.map((x) => theirs.get(x.id) ?? x); }
  }
  settings.tracks = settings.tracks.filter((x) => !merge.keptIfUsed.includes(x.id) || shots.some((s) => s.trackId === x.id));
  const timeline = orderTimeline({ version: 1, ...settings, shots });
  const c = checkTimeline(timeline);
  return c.ok ? { ok: true, timeline } : { ok: false, code: 'still_invalid', ids: c.ids, problem: c.code };
}

// ---------------------------------------------------------------------------------------------------------------
// Takes and cuts, on #5581's revision store.

export type CutRefusal = {
  ok: false;
  code: 'person_required' | 'not_found' | 'kind_mismatch' | 'not_a_head' | 'pin_mismatch' | 'too_short' | 'rate_mismatch' | 'provenance'
    | 'invalid_timeline' | 'statement_mismatch' | 'malformed';
  ids: string[]; provenance?: ProvenanceCode[]; problem?: TimelineProblem;
};
type Db = Pick<Env, 'DB'>;
/** How long a take runs. Null for a still image or a caption file, which has no length of its own. */
export interface TakeLength { timebase: Timebase; frames: number }

export async function registerShotAsset(env: Db, ctx: ValidationContext, input: {
  scope: Scope; kind: 'video' | 'audio' | 'document' | 'composite'; accessClass: AccessClass; actor: Actor; idempotencyKey: string;
}): Promise<RegisterAssetResult | CutRefusal> {
  if (!['video', 'audio', 'document', 'composite'].includes(input.kind)) return { ok: false, code: 'kind_mismatch', ids: [String(input.kind)] };
  return registerAsset(env, ctx, { ...input, approvalPolicy: MEDIA_POLICY });
}

interface Recorded { provenance: MediaProvenance; length: TakeLength | null }
/** What a take records about itself. The prompt is not copied, as in D5583: only that one was recorded. */
function takeRecipe(p: MediaProvenance, length: TakeLength | null): string {
  const g = p.generation;
  return JSON.stringify({ kind: 'take', length, origin: p.origin, source: p.sourceRevisionUid ?? null,
    generation: g ? { provider: g.provider, model: g.model, seed: g.seed, reproducible: g.reproducible && !!g.reproducibilityVerifiedAt, recipe_recorded: !!g.recipe } : null,
    rights: { basis: p.rights.basis, licensor: p.rights.licensor ?? null, license: p.rights.licenseRef ?? null, scope: p.rights.usageScope, attribution: p.rights.attribution ?? null, expires: p.rights.expiresAt ?? null },
    consent: p.consent ? { shows_person: p.consent.showsPerson, at: p.consent.consentAt, by: p.consent.consentByUserId } : null });
}
/** Read a recorded recipe back: this module's own, or D5583's for an image. Null when it says nothing usable. */
function recordedOf(recipe: string | null): Recorded | null {
  let r: any; try { r = JSON.parse(recipe ?? ''); } catch { return null; }
  if (!r || typeof r !== 'object' || !r.rights || typeof r.rights !== 'object') return null;
  const c = r.consent, g = r.generation;
  return {
    length: r.kind === 'take' && r.length && timebaseOk(r.length.timebase) && whole(r.length.frames, 1) ? r.length : null,
    provenance: {
      origin: r.origin, sourceRevisionUid: r.source ?? null,
      generation: g ? { provider: g.provider, model: g.model, recipe: null, seed: g.seed ?? null, reproducible: false, reproducibilityVerifiedAt: null } : null,
      rights: { basis: r.rights.basis, licensor: r.rights.licensor, licenseRef: r.rights.license, usageScope: Array.isArray(r.rights.scope) ? r.rights.scope : [], attribution: r.rights.attribution, expiresAt: r.rights.expires },
      // D5583 records only that consent was given, so its `recorded` stands for the pair this module keeps in full.
      consent: c ? { showsPerson: c.shows_person !== false, consentAt: c.at ?? (c.recorded ? 'recorded' : null), consentByUserId: c.by ?? (c.recorded ? 1 : null) } : null,
    },
  };
}

interface PinRow {
  revision_uid: string; asset_uid: string; digest: string; recipe: string | null; kind: string; head_revision_uid: string | null;
  tenant_id: number; company_id: number; project_id: number | null; parent_uids_json: string; tombstoned_at: string | null;
}
const inScope = (r: Pick<PinRow, 'tenant_id' | 'company_id' | 'project_id'>, s: Scope) =>
  Number(r.tenant_id) === s.tenantId && Number(r.company_id) === s.companyId && (s.projectId === null || Number(r.project_id) === s.projectId);

/** The named revisions the caller may see. Another scope's revision is simply absent. */
async function readPins(env: Db, ctx: ValidationContext, uids: string[]): Promise<Map<string, PinRow>> {
  const rows = (await env.DB.prepare(
    `SELECT r.revision_uid, r.asset_uid, r.digest, r.recipe, r.parent_uids_json, r.tombstoned_at, a.kind, a.head_revision_uid, a.tenant_id, a.company_id, a.project_id
       FROM work_graph_revisions r JOIN work_graph_assets a ON a.asset_uid = r.asset_uid
      WHERE r.revision_uid IN (SELECT value FROM json_each(?))`,
  ).bind(JSON.stringify(uids)).all<PinRow>()).results ?? [];
  return new Map(rows.filter((r) => inScope(r, ctx.scope) && r.tombstoned_at === null).map((r) => [r.revision_uid, r]));
}
async function assetKind(env: Db, ctx: ValidationContext, uid: string): Promise<string | null> {
  const row = await env.DB.prepare('SELECT kind, tenant_id, company_id, project_id FROM work_graph_assets WHERE asset_uid = ?')
    .bind(String(uid)).first<Pick<PinRow, 'kind' | 'tenant_id' | 'company_id' | 'project_id'>>();
  return row && inScope(row, ctx.scope) ? row.kind : null;
}

/** Record one take of a shot: a revision beside the others, whose rights hold for a draft. It moves nothing. */
export async function recordTake(env: Db, ctx: ValidationContext, input: {
  assetUid: string;
  /** The take this one was made from: the shot's head, or null for its first takes. */
  parentRevisionUid: string | null;
  digest: string; byteLength: number; mediaProfile: string; source: SourceRef;
  /** Null for captions, which have no length of their own. */
  length: TakeLength | null;
  provenance: MediaProvenance; use: string; author: Actor; idempotencyKey: string;
}): Promise<CreateRevisionResult | CutRefusal> {
  const kind = await assetKind(env, ctx, input.assetUid);
  if (!kind) return { ok: false, code: 'not_found', ids: [input.assetUid] };
  if (!['video', 'audio', 'document'].includes(kind)) return { ok: false, code: 'kind_mismatch', ids: [input.assetUid, kind] };
  const l = input.length;
  if (kind === 'document' ? l !== null : !(only(l, ['timebase', 'frames']) && timebaseOk(l.timebase) && whole(l.frames, 1))) return { ok: false, code: 'malformed', ids: [input.assetUid, 'length'] };
  const bad = checkProvenance(input.provenance, { stage: 'draft', use: input.use, now: WORK_GRAPH_DEPS.now() });
  if (bad.length) return { ok: false, code: 'provenance', ids: [input.assetUid], provenance: bad };
  const recipe = takeRecipe(input.provenance, input.length);
  if (recipe.length > RECIPE_MAX_CHARS) return { ok: false, code: 'malformed', ids: [input.assetUid, 'recipe'] };
  return createRevision(env, ctx, { assetUid: input.assetUid, parents: input.parentRevisionUid ? [input.parentRevisionUid] : [], digest: input.digest,
    byteLength: input.byteLength, mediaProfile: input.mediaProfile, source: input.source, author: input.author, recipe,
    license: input.provenance.rights.licenseRef ?? null, idempotencyKey: input.idempotencyKey });
}

/** A person picks the take a shot uses. The rights the take recorded must hold for publication. */
export async function selectTake(env: Db, ctx: ValidationContext, input: {
  assetUid: string; expectedRevisionUid: string | null; revisionUid: string; use: string; by: Actor; approvalRef: string; idempotencyKey: string;
}): Promise<AdvanceHeadResult | CutRefusal> {
  if (input.by?.kind !== 'person') return { ok: false, code: 'person_required', ids: [input.assetUid] };
  const row = (await readPins(env, ctx, [input.revisionUid])).get(input.revisionUid);
  if (!row || row.asset_uid !== input.assetUid) return { ok: false, code: 'not_found', ids: [input.revisionUid] };
  const rights = rightsOf(row, 'publish', input.use); if (rights) return rights;
  return advanceHead(env, ctx, { assetUid: input.assetUid, expectedRevisionUid: input.expectedRevisionUid, revisionUid: input.revisionUid, actor: input.by,
    approval: { ref: input.approvalRef, contentDigest: row.digest, reviewer: input.by, decidedAt: WORK_GRAPH_DEPS.now().toISOString() }, idempotencyKey: input.idempotencyKey });
}
function rightsOf(row: PinRow, stage: 'draft' | 'publish', use: string): CutRefusal | null {
  const recorded = recordedOf(row.recipe);
  const bad: ProvenanceCode[] = recorded ? checkProvenance(recorded.provenance, { stage, use, now: WORK_GRAPH_DEPS.now() }) : ['rights_missing'];
  return bad.length ? { ok: false, code: 'provenance', ids: [row.revision_uid], provenance: bad } : null;
}

/** What a render is made from, exactly. Canonical JSON: the same cut always reads the same, byte for byte. */
export interface CutStatement {
  version: 1; kind: 'cut'; use: string; timeline: Timeline;
  sources: { asset: string; revision: string; digest: string; kind: string; origin: string; basis: string | null; license: string | null; attribution: string | null; shows_person: boolean }[];
}

/** Check a timeline against the takes it pins, as they are recorded now. */
async function pinned(env: Db, ctx: ValidationContext, timeline: Timeline, use: string, stage: 'draft' | 'publish'): Promise<{ ok: true; statement: CutStatement; rows: PinRow[] } | CutRefusal> {
  const c = checkTimeline(timeline); if (!c.ok) return { ok: false, code: 'invalid_timeline', ids: c.ids, problem: c.code };
  if (typeof use !== 'string' || !use || use.length > 80) return { ok: false, code: 'malformed', ids: ['use'] };
  const kinds = new Map(timeline.tracks.map((t) => [t.id, TRACK_KINDS[t.kind] as readonly string[]]));
  const pins = await readPins(env, ctx, [...new Set(timeline.shots.map((s) => s.take.revisionUid))]);
  const used = new Map<string, PinRow>();
  for (const s of timeline.shots) {
    const row = pins.get(s.take.revisionUid);
    if (!row || row.asset_uid !== s.take.assetUid) return { ok: false, code: 'not_found', ids: [s.id, s.take.revisionUid] };
    if (row.digest !== s.take.digest) return { ok: false, code: 'pin_mismatch', ids: [s.id, row.revision_uid] };
    if (row.head_revision_uid !== row.revision_uid) return { ok: false, code: 'not_a_head', ids: [s.id, row.revision_uid, String(row.head_revision_uid)] };
    if (!kinds.get(s.trackId)!.includes(row.kind)) return { ok: false, code: 'kind_mismatch', ids: [s.id, row.kind] };
    if (row.kind === 'video' || row.kind === 'audio') {
      const length = recordedOf(row.recipe)?.length; if (!length) return { ok: false, code: 'malformed', ids: [s.id, 'length'] };
      // Frames are counted at the cut's own rate: a take at another rate is conformed first, as its own take.
      if (length.timebase.num * timeline.timebase.den !== timeline.timebase.num * length.timebase.den) return { ok: false, code: 'rate_mismatch', ids: [s.id, row.revision_uid] };
      if (s.sourceIn + (s.end - s.start) > length.frames) return { ok: false, code: 'too_short', ids: [s.id, row.revision_uid] };
    }
    if (!used.has(row.revision_uid)) { const rights = rightsOf(row, stage, use); if (rights) return rights; used.set(row.revision_uid, row); }
  }
  const rows = [...used.values()].sort((a, b) => (a.revision_uid < b.revision_uid ? -1 : 1));
  if (!rows.length) return { ok: false, code: 'malformed', ids: ['no_shots'] };
  const sources = rows.map((r) => { const p = recordedOf(r.recipe)!.provenance;
    return { asset: r.asset_uid, revision: r.revision_uid, digest: r.digest, kind: r.kind, origin: String(p.origin), basis: p.rights.basis ?? null,
      license: p.rights.licenseRef ?? null, attribution: p.rights.attribution ?? null, shows_person: !!p.consent?.showsPerson }; });
  return { ok: true, rows, statement: { version: 1, kind: 'cut', use, timeline: orderTimeline(timeline), sources } };
}

/** One render of one cut has one name, so a retry after a crash asks for the same render, not a second one. */
export const renderKey = (digest: string): string => `render:${digest}`;

export type ComposeCutResult = { ok: true; revisionUid: string; digest: string; renderKey: string; statement: string; replayed: boolean };
/**
 * Record a cut: a composite revision that pins every take. An agent may compose one, and two agents' cuts from one
 * parent are two revisions side by side. The head does not move.
 */
export async function composeCut(env: Db, ctx: ValidationContext, input: {
  cutAssetUid: string; parentRevisionUid: string | null; timeline: Timeline; use: string; author: Actor; idempotencyKey: string;
}): Promise<ComposeCutResult | Extract<CreateRevisionResult, { ok: false }> | CutRefusal> {
  const kind = await assetKind(env, ctx, input.cutAssetUid);
  if (!kind) return { ok: false, code: 'not_found', ids: [input.cutAssetUid] };
  if (kind !== 'composite') return { ok: false, code: 'kind_mismatch', ids: [input.cutAssetUid, kind] };
  const made = await pinned(env, ctx, input.timeline, input.use, 'draft'); if (!made.ok) return made;
  const statement = canonicalJson(made.statement), bytes = new TextEncoder().encode(statement), digest = await sha256Hex(bytes);
  // As D5583's pack: a composite's canonical record is its pinned edges, so its source names them.
  const source: SourceRef = { store: 'd1_record', locator: 'work_graph_edges', id: `${input.cutAssetUid}:${digest}`, revision: digest };
  const rev = await createRevision(env, ctx, { assetUid: input.cutAssetUid, parents: input.parentRevisionUid ? [input.parentRevisionUid] : [], digest,
    byteLength: bytes.byteLength, mediaProfile: CUT_MEDIA_PROFILE, source, author: input.author,
    recipe: JSON.stringify({ kind: 'cut', use: input.use, frames: input.timeline.durationFrames, shots: input.timeline.shots.length, statement_sha256: digest }),
    dependencies: made.rows.map((r) => ({ kind: 'component' as const, assetUid: r.asset_uid, revisionUid: r.revision_uid })), idempotencyKey: input.idempotencyKey });
  return rev.ok ? { ok: true, revisionUid: rev.revisionUid, digest, renderKey: renderKey(digest), statement, replayed: rev.replayed } : rev;
}

/**
 * A person approves a cut and it becomes the head. They approve the statement itself: it must be the exact text the
 * revision recorded, and every take in it is checked again, so a licence that expired since the draft is refused.
 */
export async function approveCut(env: Db, ctx: ValidationContext, input: {
  cutAssetUid: string; expectedRevisionUid: string | null; revisionUid: string; statement: string; by: Actor; approvalRef: string; idempotencyKey: string;
}): Promise<AdvanceHeadResult | CutRefusal> {
  if (input.by?.kind !== 'person') return { ok: false, code: 'person_required', ids: [input.cutAssetUid] };
  const row = (await readPins(env, ctx, [input.revisionUid])).get(input.revisionUid);
  if (!row || row.asset_uid !== input.cutAssetUid || row.kind !== 'composite') return { ok: false, code: 'not_found', ids: [input.revisionUid] };
  const digest = await sha256Hex(new TextEncoder().encode(String(input.statement)));
  if (digest !== row.digest) return { ok: false, code: 'statement_mismatch', ids: [input.revisionUid] };
  let parsed: CutStatement; try { parsed = JSON.parse(input.statement); } catch { return { ok: false, code: 'statement_mismatch', ids: [input.revisionUid] }; }
  if (parsed?.kind !== 'cut') return { ok: false, code: 'statement_mismatch', ids: [input.revisionUid] };
  const now = await pinned(env, ctx, parsed.timeline, parsed.use, 'publish'); if (!now.ok) return now;
  return advanceHead(env, ctx, { assetUid: input.cutAssetUid, expectedRevisionUid: input.expectedRevisionUid, revisionUid: input.revisionUid, actor: input.by,
    approval: { ref: input.approvalRef, contentDigest: digest, reviewer: input.by, decidedAt: WORK_GRAPH_DEPS.now().toISOString() }, idempotencyKey: input.idempotencyKey });
}

/**
 * The inputs a finished master must be recorded with: the cut and every take in it. A release (#5585) looks one step
 * back from what it pins, so a master that named only its cut would still publish after one of its takes was replaced.
 */
export function masterInputs(cut: { cutAssetUid: string; revisionUid: string; statement: string }): { kind: 'derived'; assetUid: string; revisionUid: string }[] {
  const { sources } = JSON.parse(cut.statement) as CutStatement;
  return [{ assetUid: cut.cutAssetUid, revisionUid: cut.revisionUid }, ...sources.map((s) => ({ assetUid: s.asset, revisionUid: s.revision }))].map((i) => ({ kind: 'derived' as const, ...i }));
}
