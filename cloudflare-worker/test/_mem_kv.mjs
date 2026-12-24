/**
 * An in-memory KVNamespace for unit tests: get (text or json), put (with
 * expirationTtl), delete and list (prefix, cursor, limit). Expiry follows
 * `now()`, which a test may move forward. Like Workers KV, `put` refuses an
 * expiry under 60 seconds away (#1903: the OAuth refresh leases asked for 30,
 * and this file accepted it while KV threw).
 *
 * D10436: `memKV({ visibilityDelayMs })` is the opt-in delayed mode. Workers KV
 * is eventually consistent, and a location caches misses as well as values. In
 * this mode a `put` or `delete` is seen by `get`, `getWithMetadata` and `list`
 * only once `now()` has moved `visibilityDelayMs` past it; until then they give
 * the previous answer, a previous miss included. `kv.location(name)` is the
 * same store read from one place: that place sees its own writes at once and
 * everyone else's after the delay. The store itself is the strictest reader:
 * it does not even see its own writes, which KV does not promise either.
 * `_map` always holds the latest write, as in the default mode.
 */
const KV_MIN_TTL_S = 60;
export function memKV({ now = () => Date.now(), visibilityDelayMs = 0 } = {}) {
  if (visibilityDelayMs > 0) return delayedKV({ now, visibilityDelayMs });
  const m = new Map();
  const live = (k) => { const e = m.get(k); if (!e) return null; if (e.exp && e.exp <= now()) { m.delete(k); return null; } return e; };
  return {
    _map: m,
    async get(key, opts) {
      const e = live(key); if (!e) return null;
      const type = typeof opts === 'string' ? opts : opts?.type;
      return type === 'json' ? JSON.parse(e.v) : e.v;
    },
    async getWithMetadata(key, opts) {
      const e = live(key); if (!e) return { value: null, metadata: null };
      const type = typeof opts === 'string' ? opts : opts?.type;
      return { value: type === 'json' ? JSON.parse(e.v) : e.v, metadata: e.meta ?? null };
    },
    async put(key, value, opts = {}) {
      m.set(key, entryOf(value, opts, now()));
    },
    async delete(key) { m.delete(key); },
    async list({ prefix = '', cursor, limit = 1000 } = {}) {
      const names = [...m.keys()].filter((k) => k.startsWith(prefix) && live(k)).sort();
      const start = cursor ? Number(cursor) : 0;
      const page = names.slice(start, start + limit);
      const done = start + limit >= names.length;
      return { keys: page.map((name) => ({ name, metadata: m.get(name)?.meta, expiration: m.get(name)?.exp ? Math.floor(m.get(name).exp / 1000) : undefined })), list_complete: done, cursor: done ? undefined : String(start + limit) };
    },
  };
}

/** The entry a `put` stores, or the error KV answers for an expiry under its minimum. */
function entryOf(value, opts, at) {
  if (opts.expirationTtl != null && opts.expirationTtl < KV_MIN_TTL_S) {
    throw new Error(`Invalid expiration_ttl of ${opts.expirationTtl}. Expiration TTL must be at least ${KV_MIN_TTL_S}.`);
  }
  if (opts.expiration != null && opts.expiration * 1000 - at < KV_MIN_TTL_S * 1000) {
    throw new Error(`Invalid expiration of ${opts.expiration}. Expiration times must be at least ${KV_MIN_TTL_S} seconds in the future.`);
  }
  const exp = opts.expirationTtl ? at + opts.expirationTtl * 1000 : opts.expiration ? opts.expiration * 1000 : null;
  return { v: String(value), exp, meta: opts.metadata };
}

/** The delayed mode (D10436): every write is kept with its time and place, and each reader picks the last one it can see. */
function delayedKV({ now, visibilityDelayMs }) {
  const latest = new Map();
  const writes = new Map(); // key -> [{ at, from, entry | null }], oldest first
  const record = (key, from, entry) => {
    if (!writes.has(key)) writes.set(key, []);
    writes.get(key).push({ at: now(), from, entry });
    if (entry) latest.set(key, entry); else latest.delete(key);
  };
  const seenFrom = (key, from) => {
    const seen = (writes.get(key) ?? []).filter((w) => w.at + visibilityDelayMs <= now() || (from !== null && w.from === from));
    const entry = seen.at(-1)?.entry ?? null;
    return entry && !(entry.exp && entry.exp <= now()) ? entry : null;
  };
  const as = (e, opts) => ((typeof opts === 'string' ? opts : opts?.type) === 'json' ? JSON.parse(e.v) : e.v);
  const view = (from) => ({
    _map: latest,
    location: (name) => view(String(name)),
    async get(key, opts) { const e = seenFrom(key, from); return e ? as(e, opts) : null; },
    async getWithMetadata(key, opts) {
      const e = seenFrom(key, from);
      return e ? { value: as(e, opts), metadata: e.meta ?? null } : { value: null, metadata: null };
    },
    async put(key, value, opts = {}) { record(key, from, entryOf(value, opts, now())); },
    async delete(key) { record(key, from, null); },
    async list({ prefix = '', cursor, limit = 1000 } = {}) {
      const seen = [...writes.keys()].filter((k) => k.startsWith(prefix)).sort().map((name) => [name, seenFrom(name, from)]).filter(([, e]) => e);
      const start = cursor ? Number(cursor) : 0;
      const done = start + limit >= seen.length;
      return {
        keys: seen.slice(start, start + limit).map(([name, e]) => ({ name, metadata: e.meta, expiration: e.exp ? Math.floor(e.exp / 1000) : undefined })),
        list_complete: done, cursor: done ? undefined : String(start + limit),
      };
    },
  });
  return view(null);
}
