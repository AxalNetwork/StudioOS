/**
 * Parses Vite's dependency list as JSON, validates JS/CSS paths and types, and
 * selects the cached previous entry (#3590). `spaChunks.test.mjs` uses the
 * actual built `../fixtures/vite-lazy-entry.js` plus stubbed capture/live CLI
 * runs.
 *
 * The emitted Vite dependency map is data, never code to execute.
 */
export function assetPath(value) {
  if (typeof value !== 'string' || !/^(?:\/|\.\/)?assets\/[A-Za-z0-9_.-]+\.(?:js|css)$/.test(value)) {
    throw new Error('Invalid JS/CSS asset path');
  }
  return '/' + value.replace(/^(?:\/|\.\/)/, '');
}

export function parseViteMapDeps(source) {
  const start = String(source).search(/\b(?:const|let|var)\s+__vite__mapDeps\s*=/);
  if (start < 0) throw new Error('Missing __vite__mapDeps declaration');
  const match = String(source).slice(start).match(/^(?:const|let|var)\s+__vite__mapDeps\s*=\s*\(\s*([A-Za-z_$][\w$]*)\s*,\s*([A-Za-z_$][\w$]*)\s*=\s*__vite__mapDeps\s*,\s*([A-Za-z_$][\w$]*)\s*=\s*\(\s*\2\.f\s*\|\|\s*\(\s*\2\.f\s*=\s*(\[[\s\S]*?\])\s*\)\s*\)\s*\)\s*=>/);
  if (!match) throw new Error('Unreadable __vite__mapDeps list');
  let refs;
  try { refs = JSON.parse(match[4]); } catch { throw new Error('Unreadable __vite__mapDeps list'); }
  if (!Array.isArray(refs) || refs.length === 0) throw new Error('Empty __vite__mapDeps list');
  return [...new Set(refs.map(assetPath))];
}

export function entryRefsFromHtml(html, base) {
  const refs = [];
  for (const match of String(html).matchAll(/<script\b[^>]*>/gi)) {
    const tag = match[0];
    if (!/\btype\s*=\s*["']module["']/i.test(tag)) continue;
    let src = tag.match(/\bsrc\s*=\s*["']([^"']+)["']/i)?.[1];
    if (!src) continue;
    // Only this build's Vite assets seed its graph. Another module script is
    // not a network failure, and absolute same-host URLs are legitimate HTML.
    if (/^(?:https?:)?\/\//i.test(src)) {
      if (!base) continue;
      const url = new URL(src, base);
      if (url.origin !== new URL(base).origin) continue;
      src = url.pathname;
    }
    if (!/^(?:\/|\.\/)?assets\//.test(src)) continue;
    refs.push(assetPath(src.split(/[?#]/, 1)[0]));
  }
  return [...new Set(refs)];
}

/** Capture before Vite wipes docs/. Scheduled checks use generation 1 of
 * the already-deployed cache instead of generation 0 of the pre-build cache. */
export function entriesFromLedger({ ledger, generation = 0, readAsset }) {
  if (!Array.isArray(ledger?.builds) || ledger.builds.length === 0) throw new Error('Unreadable retention ledger');
  if (generation === 1 && ledger.builds.length === 1) {
    entriesFromLedger({ ledger, generation: 0, readAsset });
    return { entries: [], reason: 'no-previous-build' };
  }
  const files = ledger.builds[generation]?.files;
  if (!Array.isArray(files) || files.length === 0) throw new Error('Unreadable retained build');
  const entries = [];
  for (const file of new Set(files)) {
    // Validate before handing a cache-controlled filename to the filesystem.
    if (typeof file !== 'string' || !/^[A-Za-z0-9_.-]+\.[A-Za-z0-9]+$/.test(file)) throw new Error('Invalid retained filename');
    if (!file.endsWith('.js')) continue;
    const source = readAsset(file);
    if (!/\b(?:const|let|var)\s+__vite__mapDeps\s*=/.test(source)) continue;
    parseViteMapDeps(source);
    entries.push(assetPath('assets/' + file));
  }
  if (entries.length === 0) throw new Error('No lazy entry found in retained build');
  return { entries, reason: null };
}

/**
 * A hashed asset is healthy at 200 with a JS/CSS type. When `cacheControl` is given (the live smoke passes it),
 * it must also be `immutable` (D9168, #9168): a hashed name never changes, so anything shorter makes every page
 * load revalidate its preloaded chunks through the Worker.
 */
export function assetProblem({ status, ctype, cacheControl, size }, ref) {
  if (status !== 200) return `HTTP ${status} (expected 200)`;
  const mime = String(ctype ?? '').split(';', 1)[0].trim().toLowerCase();
  const good = ref.endsWith('.css') ? mime === 'text/css' : /^(?:text|application)\/(?:javascript|ecmascript|x-javascript)$/.test(mime);
  if (!good) return `unexpected Content-Type "${mime || '(none)'}" (expected ${ref.endsWith('.css') ? 'text/css' : 'a JS type'})`;
  // D10273 (#10273): a hashed file that answers 200 with no bytes is as blank as a 404. `size` is what the live
  // smoke observed (see `declaredLength`); undefined means the caller did not measure it.
  if (size === 0) return 'empty body';
  if (cacheControl !== undefined && !/(?:^|[\s,])immutable(?:$|[\s,])/i.test(String(cacheControl)))
    return `Cache-Control "${cacheControl || '(none)'}" is not immutable (D9168)`;
  return null;
}

/**
 * D10273: the byte count a response header can vouch for, or null when the body itself must be read. Only a
 * positive `Content-Length` on an uncompressed response counts: an absent or zero length proves nothing until the
 * body is read, and a compressed length (`Content-Encoding`) is the size of the encoding, not of the file, so an
 * empty file sent compressed would otherwise pass.
 */
export function declaredLength(contentLength, contentEncoding) {
  if (contentEncoding && !/^\s*identity\s*$/i.test(contentEncoding)) return null;
  if (!/^\s*\d+\s*$/.test(String(contentLength ?? ''))) return null;
  const n = Number(contentLength);
  return n > 0 ? n : null;
}

/**
 * D10272 (#10272): every module entry a host's fresh HTML loads must be one the deploy just built. The previous
 * build's entry stays live for the old-bundle window, so "it resolves" proves nothing about which app a new visitor
 * gets. Returns null when every served entry is current, or when no current manifest was given (the caller says
 * that identity was not checked). File names only: `/assets/` is dropped and at most five expected names are listed.
 */
export function entryIdentityProblem(served, current) {
  if (!Array.isArray(current) || current.length === 0) return null;
  const expected = new Set(current);
  const stray = [...new Set(served)].filter(entry => !expected.has(entry));
  if (stray.length === 0) return null;
  const name = entry => String(entry).replace(/^\/assets\//, '');
  const listed = [...expected].slice(0, 5).map(name).join(', ') + (expected.size > 5 ? `, and ${expected.size - 5} more` : '');
  return `HTML loads entry ${stray.map(name).join(', ')}, not the build just shipped (expected ${listed})`;
}
