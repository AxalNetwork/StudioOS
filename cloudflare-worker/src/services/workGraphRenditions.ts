/**
 * D5583 part 5 (#5583): the web renditions of an image master. `renderMaster` makes what `renditionPlan` lists for a
 * PNG, JPEG, WebP or GIF master (WebP, AVIF and a thumbnail) through the existing Images binding, and stores each
 * through the media storage service. Preview-only: no route, queue, schedule or caller mounts it.
 *
 * ORDER. Everything that can refuse does so before the next, costlier step: scope, head and rights, then the format
 * and size, then the master's bytes (re-hashed), then the transforms, then the writes. Nothing is stored until every
 * transform has been checked, so a failed one writes nothing.
 *
 * NOT TRUSTED. Cloudflare may answer an AVIF request with WebP or JPEG when the image is too large to encode quickly,
 * and returns a very large animation untransformed. Each result is therefore admitted by its own bytes. An AVIF that
 * came back as another format is left out and named in `skipped`; any other wrong result refuses the whole call.
 */
import type { Env } from '../types';
import { imageSize } from './decks/imageBytes';
import { actorOk, integrityEventStatement, readRevisionBytes, readRevisionMetadata, WORK_GRAPH_BLOB_DEPS, type BlobCost, type BlobRefusalCode } from './workGraphBlobs';
import type { Actor, ValidationContext } from './workGraphContracts';
import { MEDIA_FORMATS, admitMedia, checkProvenance, renditionPlan, sniffFormat, type MediaKind, type MediaProvenance, type PlannedRendition } from './workGraphMedia';
import { MEDIA_BUFFER_MAX_BYTES, checkMediaContext, storeMediaUpload, type PreparationCode } from './workGraphMediaStorage';

export const RENDITION_LIMITS = Object.freeze({
  /** The Images binding's own input limit (20 MB, read as decimal so no input is ever just over it). */
  maxInputBytes: 20_000_000,
  /** Transforms in flight at once, per call. */
  concurrency: 2,
  quality: 82,
});
/** Masters the binding can resize. It does not resize SVG, and takes AVIF input on an Enterprise plan only. */
const RENDERED = new Set(['png', 'jpeg', 'webp', 'gif']);

export type RenditionCode = PreparationCode | BlobRefusalCode | 'images_unavailable' | 'master_not_rendered'
  | 'needs_external_compute' | 'input_over_limit' | 'transform_failed' | 'wrong_output_format' | 'wrong_output_size' | 'storage_full';
export interface RenderMasterInput {
  revisionUid: string; by: Actor; kind: Exclude<MediaKind, 'model_3d'>;
  /** The master's own provenance: a rendition carries the same rights, as `derived` from this revision. */
  provenance: MediaProvenance; use: string; residency?: string | null;
}
export interface StoredRendition { objectClass: PlannedRendition['objectClass']; formatId: string; digest: string; size: number; key: string; reused: boolean }
export type RenderResult =
  | { ok: true; sourceRevisionUid: string; stored: StoredRendition[]; skipped: { formatId: string; got: string }[]; transforms: number; cost: BlobCost }
  /** `stored` names what was already written when a later write was refused; a retry reuses it. */
  | { ok: false; code: RenditionCode; stored: StoredRendition[]; transforms: number; cost: BlobCost };

type Made = { plan: PlannedRendition; mime: string; bytes: Uint8Array };

/** Runs `work` over `items`, at most `limit` at a time, and starts nothing more once one has failed. */
async function pooled<T, R>(items: readonly T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0, failed = false;
  const lane = async () => {
    while (!failed && next < items.length) {
      const i = next++;
      try { out[i] = await work(items[i]); } catch (e) { failed = true; throw e; }
    }
  };
  const lanes = await Promise.allSettled(Array.from({ length: Math.min(limit, items.length) }, lane));
  const bad = lanes.find((l) => l.status === 'rejected');
  if (bad) throw (bad as PromiseRejectedResult).reason;
  return out;
}

export async function renderMaster(env: Env, ctx: ValidationContext, input: RenderMasterInput): Promise<RenderResult> {
  const cost: BlobCost = { d1Statements: 0, d1Batches: 0, r2ClassA: 0, r2ClassB: 0 };
  const add = (c: Partial<BlobCost>) => { for (const k of Object.keys(cost) as (keyof BlobCost)[]) cost[k] += c[k] ?? 0; };
  const stored: StoredRendition[] = [];
  let transforms = 0, assetUid: string | undefined;
  const refuse = async (code: RenditionCode, audit = true): Promise<RenderResult> => {
    if (audit) {
      cost.d1Statements++;
      await integrityEventStatement(env.DB, { tenantId: ctx.scope.tenantId, companyId: ctx.scope.companyId, assetUid, revisionUid: input.revisionUid,
        actor: input.by, action: 'blob_refused', outcome: 'refused', refusalCode: code, detail: { phase: 'rendition', transforms },
        cost: { ...cost }, at: WORK_GRAPH_BLOB_DEPS.now().toISOString() }).run();
    }
    return { ok: false, code, stored, transforms, cost: { ...cost } };
  };
  if (!input || typeof input.revisionUid !== 'string' || !input.revisionUid || input.revisionUid.length > 80 || !actorOk(input.by)
    || !['image', 'brand'].includes(input.kind) || !input.provenance || typeof input.use !== 'string' || !input.use.trim()) return refuse('malformed', false);
  if (!env.IMAGES) return refuse('images_unavailable', false);
  const images = env.IMAGES;

  const meta = await readRevisionMetadata(env, ctx, input.revisionUid);
  add(meta.cost);
  if (!meta.ok) return refuse(meta.code, false); // the reader audits its own refusal
  ({ assetUid } = meta.metadata);
  // The master's own record is checked before it is relabelled: `derived` asks for no model, so a generated master with
  // none recorded would pass. An older source it was itself derived from is not this revision, so it is not asked for.
  if (checkProvenance(input.provenance, { stage: 'draft', use: input.use, now: WORK_GRAPH_BLOB_DEPS.now() }).length) return refuse('provenance');
  const provenance: MediaProvenance = { ...input.provenance, origin: 'derived', sourceRevisionUid: input.revisionUid };
  const spent = { d1Statements: 0 };
  const context = await checkMediaContext(env, ctx, { assetUid, expectedHead: input.revisionUid, by: input.by, kind: input.kind,
    objectClass: 'rendition', declaredMime: 'image/webp', provenance, use: input.use }, spent);
  add(spent);
  if (!context.ok) return refuse(context.code);
  // The head swap takes a master or snapshot only, so a rendition or thumbnail never gets this far.
  const declared = MEDIA_FORMATS.find((f) => f.mime === meta.metadata.mediaProfile);
  if (!declared) return refuse('unsupported_format');
  const plan = renditionPlan(declared.id);
  if (plan.externalCompute) return refuse('needs_external_compute');
  if (!RENDERED.has(declared.id)) return refuse('master_not_rendered');
  if (meta.metadata.size > RENDITION_LIMITS.maxInputBytes) return refuse('input_over_limit');

  const master = await readRevisionBytes(env, ctx, { revisionUid: input.revisionUid, actor: input.by });
  add(master.cost);
  if (!master.ok) return refuse(master.code, false);
  const admitted = admitMedia({ kind: input.kind, objectClass: 'master', declaredMime: declared.mime, bytes: master.bytes });
  if (!admitted.ok) return refuse(admitted.code);

  const formatOf = (id: string) => MEDIA_FORMATS.find((f) => f.id === id)!;
  const wanted = plan.renditions.filter((p) => formatOf(p.formatId).kinds.includes(input.kind));
  let made: Made[];
  try {
    made = await pooled(wanted, RENDITION_LIMITS.concurrency, async (p) => {
      const { mime } = formatOf(p.formatId);
      transforms++;
      const result = await images.input(new Blob([master.bytes]).stream())
        .transform({ width: p.maxEdge, height: p.maxEdge, fit: 'scale-down' })
        // Only the WebP rendition keeps an animation: AVIF has none, and a thumbnail is a still.
        .output({ format: mime as 'image/webp' | 'image/avif', quality: RENDITION_LIMITS.quality, anim: p.formatId === 'webp' && p.objectClass === 'rendition' });
      return { plan: p, mime, bytes: new Uint8Array(await result.response().arrayBuffer()) };
    });
  } catch { return refuse('transform_failed'); }

  const skipped: { formatId: string; got: string }[] = [];
  const keep: Made[] = [];
  for (const m of made) {
    const got = sniffFormat(m.bytes);
    if (got?.id !== m.plan.formatId) {
      if (m.plan.formatId === 'avif' && got && RENDERED.has(got.id)) { skipped.push({ formatId: 'avif', got: got.id }); continue; }
      return refuse('wrong_output_format');
    }
    const fits = admitMedia({ kind: input.kind, objectClass: m.plan.objectClass, declaredMime: m.mime, bytes: m.bytes });
    if (!fits.ok) return refuse(fits.code);
    if (m.bytes.byteLength > MEDIA_BUFFER_MAX_BYTES) return refuse('oversized');
    if (m.plan.formatId === 'webp') {
      const size = imageSize(m.bytes, 'image/webp');
      if (!size || Math.max(size.width, size.height) > m.plan.maxEdge) return refuse('wrong_output_size');
    }
    keep.push(m);
  }
  for (const m of keep) {
    let put: Awaited<ReturnType<typeof storeMediaUpload>>;
    try {
      put = await storeMediaUpload(env, ctx, { assetUid, expectedHead: input.revisionUid, by: input.by, kind: input.kind,
        objectClass: m.plan.objectClass, declaredMime: m.mime, bytes: m.bytes, provenance, use: input.use, residency: input.residency });
    } catch (e) {
      if (e instanceof Response && e.status === 413) return refuse('storage_full', false); // the storage guard audits it
      throw e;
    }
    add(put.cost);
    if (!put.ok) return refuse(put.code, false);
    stored.push({ objectClass: m.plan.objectClass, formatId: m.plan.formatId, digest: put.digest, size: put.size, key: put.key, reused: put.reused });
  }
  return { ok: true, sourceRevisionUid: input.revisionUid, stored, skipped, transforms, cost: { ...cost } };
}
