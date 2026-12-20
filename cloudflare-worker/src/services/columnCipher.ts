/**
 * Task #33 — Column-level AES-256-GCM cipher with per-column AAD scoping
 * + deterministic HMAC index for lookup-required columns.
 *
 * Design (independent from the legacy `cryptoBox.ts`):
 *   - Master key:   `env.KEK_PII` (preferred) or `env.JWT_SECRET` (fallback).
 *     KEK_PII MUST be ≥32 bytes; in production a missing KEK_PII throws
 *     at first encrypt call (see `getKey`). Wellbeing rows continue to use
 *     `cryptoBox.ts` (different namespace, different ciphertext format).
 *   - Algorithm:    AES-256-GCM, 12-byte random nonce, 16-byte tag.
 *   - AAD:          UTF-8 bytes of `${table}:${column}:${rowId}`.
 *                   Binding the ciphertext to its row prevents an attacker
 *                   with raw-SQL access from cut-and-pasting one user's
 *                   encrypted SSN onto another user's row — the GCM tag
 *                   verification fails when the AAD doesn't match.
 *   - Storage:      base64-url string. Layout: `v1.<b64(nonce||ct||tag)>`,
 *                   or `v1.<keyId>.<b64(nonce||ct||tag)>` once the current
 *                   key is named (D10506). `v1` names the algorithm; the
 *                   key id names the key that wrote the value. A value
 *                   with no id is a legacy value (see the keyring below).
 *   - Keyring (D10506, #10506): `KEK_PII` is the current key and writes.
 *                   `KEK_PII_ID` names it (unset: values are written with
 *                   no id, exactly as before). `KEK_PII_PREVIOUS` is a
 *                   JSON object of earlier keys by id, read-only; the id
 *                   `legacy` names the key that wrote id-less values
 *                   (absent: the current key did). An id the keyring does
 *                   not hold fails closed: no other key is tried.
 *                   `KEK_PII_INDEX_ID` pins the HMAC index key while
 *                   earlier keys are held (required then), so lookups keep
 *                   working through a rotation. Errors name ids, never keys.
 *   - HMAC index:   SHA-256 HMAC over a normalised value, hex-encoded,
 *                   keyed off a domain-separated subkey of KEK_PII. Used
 *                   for equality lookups (e.g. find user by email_hash)
 *                   without ever decrypting the row. Deterministic — never
 *                   reuse for confidentiality.
 *
 * NOT FOR:
 *   - Wellbeing data (continue using `cryptoBox.ts`).
 *   - Anything where the search predicate isn't an exact-equality compare
 *     (range queries on encrypted columns are unsupported by design).
 */
import type { Env } from '../types';

type CipherEnv = Pick<Env, 'KEK_PII' | 'KEK_PII_ID' | 'KEK_PII_PREVIOUS' | 'KEK_PII_INDEX_ID' | 'JWT_SECRET' | 'ENVIRONMENT' | 'STUDIOOS_ENV'>;

const VERSION_TAG = 'v1';
const NONCE_BYTES = 12;
const HKDF_INFO_AEAD = new TextEncoder().encode('axal-column-cipher-aead-v1');
const HKDF_INFO_INDEX = new TextEncoder().encode('axal-column-cipher-index-v1');
const HKDF_SALT = new TextEncoder().encode('axal-studioos-pii-v1');

const aeadKeyCache = new Map<string, Promise<CryptoKey>>();
const indexKeyCache = new Map<string, Promise<CryptoKey>>();

function getMasterSecret(env: CipherEnv): string {
  const explicit = env.KEK_PII || '';
  if (explicit) {
    if (!longEnough(explicit)) {
      throw new Error('KEK_PII must be at least 32 bytes');
    }
    return explicit;
  }
  const envName = (env.STUDIOOS_ENV || env.ENVIRONMENT || 'dev').toLowerCase();
  if (envName === 'production' || envName === 'prod') {
    throw new Error('KEK_PII is required in production for column-level encryption');
  }
  // Dev/preview: fall back to JWT_SECRET so local iteration works without
  // a separately-provisioned secret. Wrong-key reads will simply return null.
  const fallback = env.JWT_SECRET || '';
  if (!fallback) {
    throw new Error('Neither KEK_PII nor JWT_SECRET is set — cannot derive column cipher key');
  }
  return fallback;
}

/** A key id: lower case, digits, `_` or `-`, at most 32 characters. It never contains `.`, the layout's separator. */
const KEY_ID = /^[a-z0-9][a-z0-9_-]{0,31}$/;
/** The id, in `KEK_PII_PREVIOUS`, of the key that wrote the values that carry no id. */
export const LEGACY_KEY_ID = 'legacy';

export type Keyring = { currentId: string | null; current: string; previous: Map<string, string> };

function longEnough(secret: string): boolean {
  return new TextEncoder().encode(secret).byteLength >= 32;
}

/**
 * The keyring this environment holds. Throws on a malformed configuration (the message names ids, never a key):
 * a bad id, an earlier key shorter than 32 bytes, an earlier key under the current id, or earlier keys while the
 * current key has no id (then the id-less values would be ambiguous).
 */
export function cipherKeyring(env: CipherEnv): Keyring {
  const current = getMasterSecret(env);
  const currentId = (env.KEK_PII_ID || '').trim() || null;
  if (currentId !== null && (!KEY_ID.test(currentId) || currentId === LEGACY_KEY_ID)) {
    throw new Error(`KEK_PII_ID must match ${KEY_ID} and may not be "${LEGACY_KEY_ID}"`);
  }
  const previous = new Map<string, string>();
  const raw = (env.KEK_PII_PREVIOUS || '').trim();
  if (raw) {
    let parsed: unknown;
    try { parsed = JSON.parse(raw); } catch { throw new Error('KEK_PII_PREVIOUS must be a JSON object of key id to key'); }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('KEK_PII_PREVIOUS must be a JSON object of key id to key');
    for (const [id, secret] of Object.entries(parsed as Record<string, unknown>)) {
      if (!KEY_ID.test(id)) throw new Error(`KEK_PII_PREVIOUS has a key id that does not match ${KEY_ID}`);
      if (id === currentId) throw new Error(`KEK_PII_PREVIOUS holds the current key id "${id}"`);
      if (typeof secret !== 'string' || !longEnough(secret)) throw new Error(`KEK_PII_PREVIOUS key "${id}" must be at least 32 bytes`);
      previous.set(id, secret);
    }
    if (previous.size > 0 && currentId === null) throw new Error('KEK_PII_PREVIOUS needs KEK_PII_ID to name the current key');
  }
  return { currentId, current, previous };
}

/** The key that wrote a value with this id (null: no id), or null when the keyring does not hold it. */
function secretFor(ring: Keyring, id: string | null): string | null {
  if (id === null) return ring.previous.get(LEGACY_KEY_ID) ?? ring.current;
  if (id === ring.currentId) return ring.current;
  return ring.previous.get(id) ?? null;
}

/** Split a stored value into its key id (null: none) and payload; null when it is not a `v1` value. */
export function parseStored(blob: string): { keyId: string | null; payload: string } | null {
  if (!blob.startsWith(`${VERSION_TAG}.`)) return null;
  const parts = blob.slice(VERSION_TAG.length + 1).split('.');
  if (parts.length === 1) return parts[0] ? { keyId: null, payload: parts[0] } : null;
  if (parts.length === 2 && KEY_ID.test(parts[0]) && parts[1]) return { keyId: parts[0], payload: parts[1] };
  return null;
}

/** The stored-value prefix the current key writes, or null while the current key has no id. */
export function currentPrefix(env: CipherEnv): string | null {
  const ring = cipherKeyring(env);
  return ring.currentId === null ? null : `${VERSION_TAG}.${ring.currentId}.`;
}

/** The key the HMAC index uses: `KEK_PII_INDEX_ID`'s, or the current key when no earlier key is held. */
function indexSecret(ring: Keyring, env: CipherEnv): string {
  const pinned = (env.KEK_PII_INDEX_ID || '').trim();
  if (!pinned) {
    if (ring.previous.size > 0) throw new Error('KEK_PII_INDEX_ID must name the index key while KEK_PII_PREVIOUS holds keys');
    return ring.current;
  }
  const secret = pinned === LEGACY_KEY_ID ? ring.previous.get(LEGACY_KEY_ID) ?? null : secretFor(ring, pinned);
  if (secret === null) throw new Error(`KEK_PII_INDEX_ID "${KEY_ID.test(pinned) ? pinned : '?'}" is not in the keyring`);
  return secret;
}

async function deriveAeadKey(secret: string): Promise<CryptoKey> {
  const cached = aeadKeyCache.get(secret);
  if (cached) return cached;
  const promise = (async () => {
    const ikm = await crypto.subtle.importKey(
      'raw', new TextEncoder().encode(secret), 'HKDF', false, ['deriveKey'],
    );
    return crypto.subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt: HKDF_SALT, info: HKDF_INFO_AEAD },
      ikm,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    );
  })();
  aeadKeyCache.set(secret, promise);
  return promise;
}

async function deriveIndexKey(secret: string): Promise<CryptoKey> {
  const cached = indexKeyCache.get(secret);
  if (cached) return cached;
  const promise = (async () => {
    const ikm = await crypto.subtle.importKey(
      'raw', new TextEncoder().encode(secret), 'HKDF', false, ['deriveKey'],
    );
    return crypto.subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt: HKDF_SALT, info: HKDF_INFO_INDEX },
      ikm,
      { name: 'HMAC', hash: 'SHA-256', length: 256 },
      false,
      ['sign'],
    );
  })();
  indexKeyCache.set(secret, promise);
  return promise;
}

function b64encode(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function b64decode(s: string): Uint8Array {
  let pad = s.replace(/-/g, '+').replace(/_/g, '/');
  while (pad.length % 4) pad += '=';
  const bin = atob(pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function buildAad(table: string, column: string, rowId: string | number): Uint8Array {
  return new TextEncoder().encode(`${table}:${column}:${rowId}`);
}

/**
 * Encrypt a string for a specific (table, column, rowId) tuple. Returns the
 * versioned, base64-url-encoded ciphertext. Pass an empty rowId only when
 * the row's identity is genuinely unknown at write time (rare — prefer
 * writing the row first and re-encrypting once the id is known).
 */
export async function encryptColumn(
  env: CipherEnv,
  table: string,
  column: string,
  rowId: string | number,
  plaintext: string,
): Promise<string> {
  const ring = cipherKeyring(env);
  const key = await deriveAeadKey(ring.current);
  const nonce = crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
  const ct = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: nonce, additionalData: buildAad(table, column, rowId) },
      key,
      new TextEncoder().encode(plaintext),
    ),
  );
  const out = new Uint8Array(nonce.length + ct.length);
  out.set(nonce, 0);
  out.set(ct, nonce.length);
  return ring.currentId === null ? `${VERSION_TAG}.${b64encode(out)}` : `${VERSION_TAG}.${ring.currentId}.${b64encode(out)}`;
}

/**
 * Decrypt. Returns null on tampering / wrong-key / malformed input — never
 * throws so a single bad row can't crash a list endpoint. Caller treats
 * null as "value unavailable" and decides whether to surface it.
 */
export async function decryptColumn(
  env: CipherEnv,
  table: string,
  column: string,
  rowId: string | number,
  blob: string | null | undefined,
): Promise<string | null> {
  if (!blob) return null;
  const stored = parseStored(blob);
  if (!stored) return null;
  try {
    // As before D10506, a missing or malformed key reads as null here; encryptColumn is where it throws.
    const secret = secretFor(cipherKeyring(env), stored.keyId);
    if (secret === null) return null; // an id this keyring does not hold: fail closed, try no other key
    const key = await deriveAeadKey(secret);
    const bytes = b64decode(stored.payload);
    if (bytes.length < NONCE_BYTES + 16) return null;
    const nonce = bytes.slice(0, NONCE_BYTES);
    const ct = bytes.slice(NONCE_BYTES);
    const pt = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: nonce, additionalData: buildAad(table, column, rowId) },
      key,
      ct,
    );
    return new TextDecoder().decode(pt);
  } catch {
    return null;
  }
}

/**
 * Deterministic HMAC index for equality lookups on encrypted columns.
 * Normalises whitespace + casing so `"Foo@Bar.com "` and `"foo@bar.com"`
 * collide (the only sensible behaviour for email/phone search). For
 * truly case-sensitive identifiers, pre-normalise yourself and pass the
 * raw value as-is.
 *
 * Hex-encoded SHA-256 → 64 chars. Use a `*_index` column with a UNIQUE
 * INDEX so the lookup remains fast and the equality semantics are
 * enforced at the database level.
 */
export async function indexHmac(
  env: CipherEnv,
  table: string,
  column: string,
  value: string,
): Promise<string> {
  const key = await deriveIndexKey(indexSecret(cipherKeyring(env), env));
  // Domain-separate by `${table}:${column}` so the same plaintext in two
  // different columns produces two different hashes. Otherwise two
  // unrelated tables both indexing emails would leak set-equality across
  // them via the index column alone.
  const normalised = value.trim().toLowerCase();
  const data = new TextEncoder().encode(`${table}:${column}:${normalised}`);
  const sig = await crypto.subtle.sign('HMAC', key, data);
  return Array.from(new Uint8Array(sig)).map(b => b.toString(16).padStart(2, '0')).join('');
}

/**
 * D10506: every index value a lookup should match during a rotation — the pinned index key's first, then the same
 * value under each other key the keyring holds (deduplicated). A lookup that reads `WHERE col IN (…)` over these
 * keeps finding a row while its index column is recomputed from the old key to the new one.
 */
export async function indexHmacCandidates(env: CipherEnv, table: string, column: string, value: string): Promise<string[]> {
  const ring = cipherKeyring(env);
  const secrets = [indexSecret(ring, env), ring.current, ...ring.previous.values()];
  const normalised = value.trim().toLowerCase();
  const data = new TextEncoder().encode(`${table}:${column}:${normalised}`);
  const out: string[] = [];
  for (const secret of new Set(secrets)) {
    const sig = await crypto.subtle.sign('HMAC', await deriveIndexKey(secret), data);
    out.push(Array.from(new Uint8Array(sig)).map(b => b.toString(16).padStart(2, '0')).join(''));
  }
  return out;
}

/**
 * Last-N helper used for displaying e.g. `••••1234` next to an encrypted
 * SSN/tax-id without decrypting on every list render. Stored in a separate
 * plaintext `*_last4` column at write time.
 */
export function last4(s: string): string {
  const digits = s.replace(/\D+/g, '');
  if (digits.length <= 4) return digits;
  return digits.slice(-4);
}
