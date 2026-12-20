// D10484 (#10484): where the deploy's previous SPA assets come from: the Actions cache, then a durable store, then the live hosts, else `absent`. Every file is verified before the build may seed from it. Pure; the CLI is scripts/restore-spa-retention.mjs.
//
// The deploy restores `docs/assets` and `docs/.asset-retention.json` so
// scripts/build-frontend.mjs can keep the 72-hour old-bundle window (D1364).
// Until this, the only source was the Actions cache, which evicts an entry
// unused for 7 days: a quiet week dropped the window with a warning.
//
// Order, first that yields a verified tree wins:
//   1. cache  - what actions/cache/restore put on disk          -> `restored`
//   2. store  - the durable copy the last confirmed publish wrote -> `restored`
//   3. hosts  - the live build, walked from its index.html       -> `rebuilt`
//   otherwise                                                    -> `absent`
//
// Which durable store (object storage, the live hosts, or both) is the owner's
// decision on #10484; a source that is not configured is skipped and named.
//
// Verification, for every file before it is seeded:
//   - a safe, hashed file name (`name-<hash>.<ext>`), listed in the ledger;
//   - a fetched file: a content type that matches its extension;
//   - any text file: not the SPA HTML shell (the Worker's not-found fallback
//     answers 200 text/html for a missing hashed path).
// A rejected file is never seeded, and is named in the summary.

import { entryRefsFromHtml } from './spaChunks.mjs';

export const SOURCES = Object.freeze(['restored', 'rebuilt', 'absent']);
/** The most files a rebuild walks: the asset cap in assetRetention.mjs. */
export const MAX_REBUILD_FILES = 18_000;

const SAFE_NAME = /^[A-Za-z0-9_.-]+\.[A-Za-z0-9]+$/;
// Vite names a hashed asset `<name>-<hash>.<ext>`, the hash 8 or more URL-safe characters.
const HASHED_NAME = /^[A-Za-z0-9_.-]+-[A-Za-z0-9_-]{8,}\.[A-Za-z0-9]+$/;
const TEXT_EXT = new Set(['js', 'mjs', 'css', 'svg', 'json', 'map', 'txt', 'html']);
const CONTENT_TYPES = {
  js: /^(?:text|application)\/javascript\b/i,
  mjs: /^(?:text|application)\/javascript\b/i,
  css: /^text\/css\b/i,
  svg: /^image\/svg\+xml\b/i,
  json: /^application\/(?:[\w.+-]+\+)?json\b/i,
  map: /^application\/(?:[\w.+-]+\+)?json\b/i,
  png: /^image\/png\b/i,
  jpg: /^image\/jpeg\b/i,
  jpeg: /^image\/jpeg\b/i,
  webp: /^image\/webp\b/i,
  gif: /^image\/gif\b/i,
  ico: /^image\/(?:x-icon|vnd\.microsoft\.icon)\b/i,
  avif: /^image\/avif\b/i,
  woff: /^font\/woff\b|^application\/font-woff\b/i,
  woff2: /^font\/woff2\b/i,
  ttf: /^font\/ttf\b|^application\/x-font-ttf\b/i,
  wasm: /^application\/wasm\b/i,
};

const ext = (name) => String(name).split('.').pop().toLowerCase();

/** True when a body is the SPA's HTML shell rather than an asset. */
export function isSpaHtml(body) {
  const head = typeof body === 'string' ? body.slice(0, 2048) : Buffer.isBuffer(body) ? body.subarray(0, 2048).toString('utf8') : '';
  return /^\s*(?:<!doctype html|<html[\s>])/i.test(head) || /<div\s+id=["']root["']/i.test(head);
}

/**
 * Why a file may not be seeded, or null when it may.
 * @param name        the file name under docs/assets
 * @param body        string or Buffer
 * @param contentType the response's type, for a fetched file
 * @param fetched     true when the body came over HTTP
 * @param listed      the set of names the ledger lists, or null when there is no ledger yet (a rebuild)
 */
export function fileProblem({ name, body, contentType = null, fetched = false, listed = null }) {
  if (typeof name !== 'string' || !SAFE_NAME.test(name)) return 'not a safe file name';
  if (listed && !listed.has(name)) return 'not in the ledger';
  if (!HASHED_NAME.test(name)) return 'not a hashed file name';
  if (body == null) return 'missing';
  if (fetched) {
    const want = CONTENT_TYPES[ext(name)];
    if (!want) return `no known content type for .${ext(name)}`;
    if (!want.test(String(contentType ?? ''))) return `content type ${contentType || 'none'} for .${ext(name)}`;
  }
  if (TEXT_EXT.has(ext(name)) && isSpaHtml(body)) return 'the SPA HTML fallback, not the asset';
  return null;
}

/** The asset names a JS or CSS body refers to: `./x.js`, `assets/x.js`, `/assets/x.css`. */
export function assetRefs(body) {
  const refs = new Set();
  for (const m of String(body ?? '').matchAll(/["'(`](?:\.\/|\/?assets\/)([A-Za-z0-9_.-]+\.(?:js|css|woff2?|svg|png|jpe?g|webp|avif|gif|ico|wasm))(?=["')`?#])/g)) {
    refs.add(m[1]);
  }
  return [...refs];
}

/** Every name a restored JS/CSS file refers to that the restored set lacks. */
export function unresolvedRefs(files) {
  const have = new Set(files.keys());
  const missing = new Set();
  for (const [name, body] of files) {
    if (!/\.(?:js|css)$/.test(name)) continue;
    for (const ref of assetRefs(body)) if (!have.has(ref)) missing.add(ref);
  }
  return [...missing].sort();
}

function listedNames(ledger) {
  if (!ledger || !Array.isArray(ledger.builds) || ledger.builds.length === 0) return null;
  const names = new Set();
  for (const b of ledger.builds) {
    if (!b || !Array.isArray(b.files)) return null;
    for (const f of b.files) names.add(f);
  }
  return names.size ? names : null;
}

/**
 * Verify a tree against its ledger. Rejected files are dropped from the tree
 * and from every generation; a generation left empty is dropped.
 */
export function verifyTree({ ledger, files, fetched = false, types = new Map() }) {
  const listed = listedNames(ledger);
  if (!listed) return { ok: false, reason: 'no readable ledger' };
  const kept = new Map();
  const rejected = [];
  for (const name of listed) {
    const problem = fileProblem({ name, body: files.get(name), contentType: types.get(name), fetched, listed });
    if (problem) rejected.push({ name, problem });
    else kept.set(name, files.get(name));
  }
  const builds = ledger.builds
    .map((b) => ({ ...b, files: b.files.filter((f) => kept.has(f)) }))
    .filter((b) => b.files.length > 0);
  if (!builds.length) return { ok: false, reason: 'no file in the ledger verified', rejected };
  return { ok: true, ledger: { ...ledger, builds }, files: kept, rejected };
}

/**
 * Walk the live build from its HTML. `fetchAsset(path)` resolves to
 * `{ status, contentType, body }`; `html` is the live index.html text.
 */
export async function rebuildFromHosts({ html, fetchAsset, now, maxFiles = MAX_REBUILD_FILES }) {
  if (typeof html !== 'string' || isSpaHtml(html) === false) return { ok: false, reason: 'the live index.html could not be read' };
  let entries;
  try { entries = entryRefsFromHtml(html); } catch { return { ok: false, reason: 'the live index.html names an invalid entry' }; }
  if (!entries.length) return { ok: false, reason: 'the live index.html names no entry module' };
  const queue = entries.map((p) => p.replace(/^\/assets\//, ''));
  const seen = new Set();
  const files = new Map();
  const rejected = [];
  while (queue.length) {
    const name = queue.shift();
    if (seen.has(name)) continue;
    seen.add(name);
    if (seen.size > maxFiles) return { ok: false, reason: `the live build has more than ${maxFiles} files` };
    let res;
    try { res = await fetchAsset(`/assets/${name}`); } catch { res = null; }
    if (!res || res.status !== 200) { rejected.push({ name, problem: `HTTP ${res?.status ?? 'error'}` }); continue; }
    const problem = fileProblem({ name, body: res.body, contentType: res.contentType, fetched: true });
    if (problem) { rejected.push({ name, problem }); continue; }
    files.set(name, res.body);
    if (/\.(?:js|css)$/.test(name)) for (const ref of assetRefs(res.body)) if (!seen.has(ref)) queue.push(ref);
  }
  if (!files.size) return { ok: false, reason: 'no live asset verified', rejected };
  const at = now ?? new Date().toISOString();
  // The live build shipped, but when is not known here: the legacy grace, never an invented deployedAt.
  const ledger = { version: 2, builds: [{ ts: at, files: [...files.keys()].sort(), deployedAt: null, legacy: true, firstSeenAt: at }] };
  return { ok: true, ledger, files, rejected };
}

/**
 * The restore. Each source is `null` when not configured, or:
 *   cache: { hit, ledger, files }                       (on disk after actions/cache/restore)
 *   store: { read: async () => ({ ledger, files }) }    (the durable copy)
 *   hosts: { html: async () => text, fetchAsset }       (the live build)
 * Returns { source, via, ledger, files, rejected, unresolved, tried }.
 */
export async function restoreRetention({ cache = null, store = null, hosts = null, now } = {}) {
  const tried = [];
  const finish = (source, via, r) => ({
    source, via, ledger: r.ledger, files: r.files, rejected: r.rejected ?? [], unresolved: unresolvedRefs(r.files), tried,
  });

  if (cache?.hit) {
    const r = verifyTree({ ledger: cache.ledger, files: cache.files ?? new Map() });
    if (r.ok) return finish('restored', 'cache', r);
    tried.push(`cache: ${r.reason}`);
  } else tried.push(cache ? 'cache: miss' : 'cache: not configured');

  if (store) {
    let copy = null;
    try { copy = await store.read(); } catch (e) { tried.push(`store: unreadable (${String(e?.message ?? e).split('\n')[0].slice(0, 120)})`); }
    if (copy) {
      if (!copy.ledger) tried.push('store: no previous manifest');
      else {
        const r = verifyTree({ ledger: copy.ledger, files: copy.files ?? new Map() });
        if (r.ok) return finish('restored', 'store', r);
        tried.push(`store: ${r.reason}`);
      }
    } else if (!tried.some((t) => t.startsWith('store:'))) tried.push('store: empty');
  } else tried.push('store: not configured');

  if (hosts) {
    let html = null;
    try { html = await hosts.html(); } catch { html = null; }
    const r = await rebuildFromHosts({ html, fetchAsset: hosts.fetchAsset, now });
    if (r.ok) return finish('rebuilt', 'hosts', r);
    tried.push(`hosts: ${r.reason}`);
  } else tried.push('hosts: not configured');

  return { source: 'absent', via: null, ledger: null, files: new Map(), rejected: [], unresolved: [], tried };
}

/** The run-summary line; it always names the source. */
export function retentionSummary(r) {
  const generations = r.ledger?.builds?.length ?? 0;
  const head = `Retention source (D10484): ${r.source}${r.via ? ` from the ${r.via}` : ''}`;
  if (r.source === 'absent') {
    return `${head}. Nothing verified to restore (${r.tried.join('; ')}). Retention restarted: tabs opened before this deploy may need a reload.`;
  }
  const parts = [`${r.files.size} file(s) in ${generations} generation(s)`];
  if (r.rejected.length) parts.push(`${r.rejected.length} rejected and not seeded (${r.rejected.slice(0, 5).map((x) => `${x.name}: ${x.problem}`).join('; ')}${r.rejected.length > 5 ? '; ...' : ''})`);
  if (r.unresolved.length) parts.push(`${r.unresolved.length} referenced file(s) not restored (${r.unresolved.slice(0, 5).join(', ')}${r.unresolved.length > 5 ? ', ...' : ''})`);
  if (r.tried.length) parts.push(`before it: ${r.tried.join('; ')}`);
  return `${head}. ${parts.join('. ')}.`;
}

/**
 * The durable write after a confirmed publish. Never throws: a failed write is
 * reported and changes neither the cache save nor the job outcome.
 */
export async function saveDurable({ published, configured, write }) {
  if (!published) return { durable: 'skipped', line: 'Durable retention copy (D10484): skipped, the publish was not confirmed.' };
  if (!configured) return { durable: 'not-configured', line: 'Durable retention copy (D10484): no store is configured; the Actions cache is the only copy.' };
  try {
    await write();
    return { durable: 'written', line: 'Durable retention copy (D10484): written.' };
  } catch (e) {
    return { durable: 'failed', line: `Durable retention copy (D10484): FAILED (${String(e?.message ?? e).split('\n')[0].slice(0, 160)}). The cache save and this job's outcome are unchanged; the next deploy falls back past the store.` };
  }
}
