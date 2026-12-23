/**
 * D10436 (#10436): an in-memory R2 bucket for unit tests: put (with `onlyIf`
 * and `sha256`), get, head, delete and list (prefix, cursor, limit).
 *
 * R2 is strongly consistent for these calls, so there is no delay here: a read
 * after a write that answered always sees it. What a caller can still get wrong
 * is a write whose outcome it never learned, and an answer from a cache in
 * front of the bucket. So:
 *   - `bucket.failNextPut('failed')` rejects the next put and stores nothing;
 *   - `bucket.failNextPut('unresolved')` stores it and rejects anyway, as when
 *     the connection drops after R2 committed;
 *   - `cachedR2(bucket, { now, maxAgeMs })` answers `get` from a copy it took
 *     within the last `maxAgeMs`, a miss included, whatever the bucket holds now.
 */
import { createHash } from 'node:crypto';

const bytesOf = async (body) => {
  if (body == null) return new Uint8Array();
  if (typeof body === 'string') return new TextEncoder().encode(body);
  return new Uint8Array(await new Response(body).arrayBuffer());
};
const hex = (v) => (typeof v === 'string' ? v : Buffer.from(v).toString('hex')).toLowerCase();

export function memR2({ now = () => 0 } = {}) {
  const m = new Map();
  let fault = null;
  let version = 0;
  const headOf = (key, o) => ({
    key, size: o.bytes.byteLength, etag: o.etag, httpEtag: `"${o.etag}"`, uploaded: new Date(o.at),
    httpMetadata: o.httpMetadata, customMetadata: o.customMetadata, checksums: o.sha256 ? { sha256: o.sha256 } : {},
  });
  const bodyOf = (key, o) => ({
    ...headOf(key, o), body: new Response(o.bytes).body,
    async arrayBuffer() { return o.bytes.slice().buffer; },
    async text() { return new TextDecoder().decode(o.bytes); },
    async json() { return JSON.parse(new TextDecoder().decode(o.bytes)); },
  });
  const allowed = (key, onlyIf) => {
    if (!onlyIf) return true;
    const held = m.get(key)?.etag ?? null;
    if (onlyIf.etagDoesNotMatch != null && held !== null && (onlyIf.etagDoesNotMatch === '*' || onlyIf.etagDoesNotMatch === held)) return false;
    if (onlyIf.etagMatches != null && (held === null || (onlyIf.etagMatches !== '*' && onlyIf.etagMatches !== held))) return false;
    return true;
  };
  return {
    _map: m,
    failNextPut(kind) {
      if (kind !== 'failed' && kind !== 'unresolved') throw new Error(`memR2: unknown put fault ${kind}`);
      fault = kind;
    },
    async put(key, body, opts = {}) {
      const bytes = await bytesOf(body);
      const mode = fault; fault = null;
      if (mode === 'failed') throw new Error('put: Network connection lost. (10001)');
      if (!allowed(key, opts.onlyIf)) return null;
      const digest = createHash('sha256').update(bytes).digest();
      if (opts.sha256 != null && hex(opts.sha256) !== digest.toString('hex')) throw new Error('put: The SHA-256 checksum you specified did not match what we received.');
      const o = {
        bytes, at: now(), etag: createHash('md5').update(bytes).update(String(version += 1)).digest('hex'),
        httpMetadata: opts.httpMetadata ?? {}, customMetadata: opts.customMetadata ?? {},
        sha256: opts.sha256 != null ? new Uint8Array(digest).buffer : null,
      };
      m.set(key, o);
      if (mode === 'unresolved') throw new Error('put: Network connection lost. (10001)');
      return headOf(key, o);
    },
    async get(key) { const o = m.get(key); return o ? bodyOf(key, o) : null; },
    async head(key) { const o = m.get(key); return o ? headOf(key, o) : null; },
    async delete(keys) { for (const k of Array.isArray(keys) ? keys : [keys]) m.delete(k); },
    async list({ prefix = '', cursor, limit = 1000 } = {}) {
      const names = [...m.keys()].filter((k) => k.startsWith(prefix)).sort();
      const start = cursor ? Number(cursor) : 0;
      const truncated = start + limit < names.length;
      return {
        objects: names.slice(start, start + limit).map((k) => headOf(k, m.get(k))), delimitedPrefixes: [],
        truncated, ...(truncated ? { cursor: String(start + limit) } : {}),
      };
    },
  };
}

/** A cache in front of `bucket`: `get` answers from its copy for `maxAgeMs`. Every other call goes to the bucket. */
export function cachedR2(bucket, { now, maxAgeMs }) {
  const copies = new Map();
  return {
    ...bucket,
    async get(key) {
      const held = copies.get(key);
      if (held && now() - held.at < maxAgeMs) return held.answer;
      const answer = await bucket.get(key);
      copies.set(key, { at: now(), answer });
      return answer;
    },
  };
}
