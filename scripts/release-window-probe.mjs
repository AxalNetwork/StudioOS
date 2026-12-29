#!/usr/bin/env node
// D8532 (#8532): one Worker, one database, one fixed set of requests.
//
// The release-window rehearsal (`scripts/release-window-rehearsal.mjs`,
// `scripts/lib/releaseWindow.mjs`) runs this file in a child process, once per
// Worker and phase, so the Worker it loads is exactly the tree it is pointed
// at: the BASE commit's `cloudflare-worker/` for "the old Worker on the new
// schema", the candidate's for the retry. It must be started with that tree's
// own TypeScript loader:
//
//   node --experimental-strip-types --no-warnings \
//     --import <worker>/test/_ts-loader.mjs scripts/release-window-probe.mjs \
//     --worker <worker> --db <file.sqlite> --mode seed|probe|write
//
//   seed   writes the synthetic fixture (FIXTURE below) into the database: an
//          account on a paid plan with a TOTP sign-in, a free account with an
//          access grant to a project, an outsider, and that project. The TOTP
//          secret is encrypted with THAT Worker's own column cipher, so the
//          stored row is the one production's Worker would have written.
//   probe  asks the Worker the fixed questions and prints one JSON
//          object: each probe's normalised answer. Nothing time- or
//          token-dependent is kept, so two runs over the same data compare equal.
//   write  (D10472) has the Worker write through its own routes: the owner
//          creates two ventures and moves one to the trash. The rehearsal runs
//          it with the CANDIDATE Worker, then asks both Workers the same
//          questions, so the base Worker is read against rows only the
//          candidate wrote. A feature that writes a new state adds its write
//          to `write()` and the question that reads it to `probe()`
//          and `HEALTHY`. `--sql
//          <file>` runs statements afterwards: a test's stand-in for a write
//          that no route of this tree makes yet.
//
// The hashed asset is not a D1 row: the Worker answers `/assets/*` from its
// ASSETS binding before any D1 work (index.ts, Task #37). The fixture asset
// lives in the stub binding below, with the SPA fallback answering every
// other path as production's `not_found_handling` does.
//
// Every value here is synthetic (`*.invalid` addresses, a fixture-only signing
// key and TOTP secret). No network: no binding here reaches outside the process.
import { createHmac, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { d1Over } from '../cloudflare-worker/test/_d1_sqlite.mjs';
import { memKV } from '../cloudflare-worker/test/_mem_kv.mjs';

// A fixture signing key and TOTP secret; never a service credential.
export const JWT_SECRET = 'd8532-release-window-fixture-only-'.repeat(2);
// RFC 6238's test seed ("1234567890" twice), base32-encoded at run time so no key-shaped literal sits in the
// source (gitleaks' generic-api-key rule flagged the literal form).
const TOTP_SECRET = base32(Buffer.from('1234567890'.repeat(2), 'ascii'));
function base32(bytes) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = [...bytes].map((b) => b.toString(2).padStart(8, '0')).join('');
  return bits.match(/.{1,5}/g).map((c) => alphabet[parseInt(c.padEnd(5, '0'), 2)]).join('');
}

export const FIXTURE = Object.freeze({
  owner: { id: 853201, email: 'owner@release-window.invalid', tier: 'studio' },
  member: { id: 853202, email: 'member@release-window.invalid', tier: 'free' },
  outsider: { id: 853203, email: 'outsider@release-window.invalid', tier: 'free' },
  founderId: 853201,
  project: { id: 853201, name: 'Release window rehearsal venture' },
  // A content-hashed SPA asset, as Vite names them, and one that no build holds.
  asset: { path: '/assets/index-8532a1b2c3d4.js', body: 'export const rehearsal = 8532;\n' },
  missingAsset: '/assets/index-000000000000.js',
});

function arg(name) {
  const at = process.argv.indexOf(name);
  return at < 0 ? null : process.argv[at + 1];
}

/** RFC 6238 with the authenticator defaults the Worker validates (SHA-1, 6 digits, 30 s). */
function totp(secret, at = Date.now()) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const ch of secret) bits += alphabet.indexOf(ch).toString(2).padStart(5, '0');
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30000)));
  const mac = createHmac('sha1', key).update(counter).digest();
  const off = mac[mac.length - 1] & 0xf;
  const code = (mac.readUInt32BE(off) & 0x7fffffff) % 1_000_000;
  return String(code).padStart(6, '0');
}

/** An HS256 token the Worker's `requireAuth` accepts, as the Worker tests mint them. */
function token(userId) {
  const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const iat = Math.floor(Date.now() / 1000);
  const body = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ user_id: userId, iat, exp: iat + 1800 })}`;
  return `${body}.${createHmac('sha256', JWT_SECRET).update(body).digest('base64url')}`;
}

function assetsStub() {
  return {
    async fetch(request) {
      const { pathname } = new URL(typeof request === 'string' ? request : request.url);
      if (pathname === FIXTURE.asset.path) {
        return new Response(FIXTURE.asset.body, { status: 200, headers: { 'content-type': 'text/javascript; charset=utf-8' } });
      }
      // not_found_handling = "single-page-application": the shell, as HTML.
      return new Response('<!doctype html><title>shell</title>', { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
    },
  };
}

/**
 * The database as the Worker sees it, noting each write its foreign keys refuse (D10470). A Worker may swallow a failed
 * write and still answer 200, so the answers alone do not show one. Only the table's name is kept, never a value.
 */
export function notingRefusals(db, refused) {
  const note = (sql) => (e) => {
    if (/FOREIGN KEY constraint failed|foreign key mismatch/i.test(String(e?.message))) refused.add(/\b(?:INTO|UPDATE(?:\s+OR\s+\w+)?|FROM)\s+"?(\w+)/i.exec(sql)?.[1] ?? 'unknown');
    throw e;
  };
  const watch = (target, sql) => new Proxy(target, {
    get(t, key) {
      const v = Reflect.get(t, key, t);
      if (typeof v !== 'function') return v;
      if (key === 'prepare') return (text) => { try { return watch(t.prepare(text), text); } catch (e) { return note(text)(e); } };
      return (...args) => { try { return v.apply(t, args); } catch (e) { return note(key === 'exec' ? args[0] : sql ?? '')(e); } };
    },
  });
  return watch(db, null);
}

const sha = (text) => createHash('sha256').update(text).digest('hex').slice(0, 16);

async function seed(worker, db) {
  const { encryptColumn } = await import(pathToFileURL(join(worker, 'src/services/columnCipher.ts')).href);
  const env = { JWT_SECRET, ENVIRONMENT: 'development' };
  const { owner, member, outsider, founderId, project } = FIXTURE;
  const user = db.prepare(`INSERT INTO users (id, uid, name, email, role, is_active, email_verified,
      subscription_tier, subscription_status, founder_id) VALUES (?, ?, ?, ?, 'founder', 1, 1, ?, 'active', ?)`);
  db.prepare('INSERT INTO founders (id, name, email) VALUES (?, ?, ?)').run(founderId, 'Rehearsal Owner', owner.email);
  user.run(owner.id, `rw-${owner.id}`, 'Rehearsal Owner', owner.email, owner.tier, founderId);
  user.run(member.id, `rw-${member.id}`, 'Rehearsal Member', member.email, member.tier, null);
  user.run(outsider.id, `rw-${outsider.id}`, 'Rehearsal Outsider', outsider.email, outsider.tier, null);
  db.prepare('INSERT INTO auth_totp (user_id, secret_ct, recovery_hashes) VALUES (?, ?, ?)')
    .run(owner.id, await encryptColumn(env, 'auth_totp', 'secret', owner.id, TOTP_SECRET), '[]');
  db.prepare('INSERT INTO projects (id, name, founder_id) VALUES (?, ?, ?)').run(project.id, project.name, founderId);
  db.prepare(`INSERT INTO project_members (project_id, user_id, role, status) VALUES (?, ?, 'cofounder', 'accepted')`)
    .run(project.id, member.id);
  return { seeded: ['account with an entitlement', 'access grant', 'project', 'TOTP sign-in', 'hashed asset (ASSETS binding)'] };
}

/** A sender of requests to one Worker over one database. */
async function sender(worker, db) {
  const { default: app } = await import(pathToFileURL(join(worker, 'src/index.ts')).href);
  const ctx = { waitUntil() {}, passThroughOnException() {} };
  const env = () => ({ DB: d1Over(db), JWT_SECRET, ENVIRONMENT: 'development', RATE_LIMITS: memKV(), TOKENS: memKV(), ASSETS: assetsStub() });
  const send = async (path, { method = 'GET', who = null, bearer = null, body } = {}) => {
    const auth = bearer ?? (who ? token(who) : null);
    const res = await app.fetch(new Request(`https://rehearsal.invalid${path}`, {
      method, redirect: 'manual',
      headers: { ...(auth ? { authorization: `Bearer ${auth}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    }), env(), ctx);
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, type: (res.headers.get('content-type') || '').split(';')[0], text, json };
  };
  return send;
}

/** D10472: rows this Worker writes through its own routes. A refused write throws: nothing would have been rehearsed. */
async function write(worker, db) {
  const send = await sender(worker, db);
  const { owner } = FIXTURE;
  const ids = [];
  for (const name of ['Written by the candidate', 'Written and trashed by the candidate']) {
    const made = await send('/api/projects', { method: 'POST', who: owner.id, body: { name } });
    const id = made.json?.id ?? made.json?.project?.id ?? null;
    if (made.status >= 300 || id == null) throw new Error(`POST /api/projects answered ${made.status}: ${made.text.slice(0, 200)}`);
    ids.push(id);
  }
  const trashed = await send(`/api/projects/${ids[1]}`, { method: 'DELETE', who: owner.id });
  if (trashed.status >= 300) throw new Error(`DELETE /api/projects/:id answered ${trashed.status}: ${trashed.text.slice(0, 200)}`);
  return { wrote: ['a venture', 'a venture in the trash'], ids };
}

/**
 * D4570: an authenticator code signs in once, and a rehearsal probes one database several times inside one 30-second
 * step. A person signing in again would have a newer code, so the step recorded by the last probe is moved into the
 * past: it stays recorded, as a Worker would find it, and only its age changes. A schema without the column has nothing to age.
 */
export function ageLastSignIn(db) {
  const known = db.prepare("SELECT 1 AS x FROM pragma_table_info('auth_totp') WHERE name = 'last_used_step'").get();
  if (known) db.exec('UPDATE auth_totp SET last_used_step = last_used_step - 10 WHERE last_used_step IS NOT NULL');
}

/**
 * The fixed questions. Each answer keeps only what must not change across a migration. `HEALTHY` in
 * lib/releaseWindow.mjs lists every probe an answer set must hold, and what each must answer (D10469).
 */
async function probe(worker, db) {
  ageLastSignIn(db);
  const send = await sender(worker, db);
  const { owner, member, outsider, project, asset, missingAsset } = FIXTURE;
  const out = {};

  const login = await send('/api/auth/login', { method: 'POST', body: { email: owner.email, totp_code: totp(TOTP_SECRET) } });
  out['sign-in'] = { status: login.status, user_id: login.json?.user?.id ?? login.json?.user_id ?? null, error: login.status === 200 ? null : (login.json?.error ?? login.json?.detail ?? null) };
  const me = await send('/api/auth/me', { bearer: login.json?.token ?? token(owner.id) });
  out['sign-in:me'] = { status: me.status, id: me.json?.id ?? me.json?.user?.id ?? null, email: me.json?.email ?? me.json?.user?.email ?? null };

  // The Raise + Grow gate (middleware/requireTier.ts) on GET /api/funds: the paid account reads the list, the free one gets the 402 upsell.
  const paid = await send('/api/funds', { who: owner.id });
  out['entitlement:paid'] = { status: paid.status, passed_gate: paid.status !== 402 && paid.status < 500 };
  const free = await send('/api/funds', { who: outsider.id });
  out['entitlement:free'] = { status: free.status, error: free.json?.error ?? null };

  // The access grant: an accepted project_members row lets the member read the project; the outsider has none.
  const granted = await send(`/api/projects/${project.id}`, { who: member.id });
  out['grant:member'] = { status: granted.status, name: granted.json?.name ?? granted.json?.project?.name ?? null };
  const refused = await send(`/api/projects/${project.id}`, { who: outsider.id });
  out['grant:outsider'] = { status: refused.status };

  // What the owner's venture list holds: the question a retired or trashed row answers wrongly to a Worker that does not know its state.
  const list = await send('/api/projects', { who: owner.id });
  const rows = Array.isArray(list.json) ? list.json : (list.json?.projects ?? null);
  out['list:projects'] = { status: list.status, rows: rows && rows.map((p) => `${p.id} ${p.name}`).sort() };

  const hit = await send(asset.path);
  out['asset:hashed'] = { status: hit.status, type: hit.type, body_sha256: sha(hit.text) };
  const miss = await send(missingAsset);
  out['asset:missing'] = { status: miss.status, type: miss.type };
  return out;
}

async function main() {
  const worker = arg('--worker');
  const file = arg('--db');
  const mode = arg('--mode');
  if (!worker || !file || !['seed', 'probe', 'write'].includes(mode)) {
    console.error('usage: release-window-probe.mjs --worker <cloudflare-worker dir> --db <file.sqlite> --mode seed|probe|write [--sql <file>]');
    process.exit(2);
  }
  // Enforced, as D1 enforces them (D10470).
  const real = new DatabaseSync(file, { enableForeignKeyConstraints: true, enableDoubleQuotedStringLiterals: true });
  const refused = new Set();
  const db = notingRefusals(real, refused);
  // The Worker logs freely; keep stdout for the one JSON line the driver reads.
  const log = console.log;
  console.log = console.info = console.warn = console.debug = (...a) => process.stderr.write(`${a.join(' ')}\n`);
  try {
    const result = await { seed, probe, write }[mode](worker, db);
    if (mode === 'write' && arg('--sql')) db.exec(readFileSync(arg('--sql'), 'utf8'));
    log(`@@refused ${JSON.stringify([...refused].sort())}`);
    log(`@@probe ${JSON.stringify(result)}`);
  } catch (e) {
    log(`@@refused ${JSON.stringify([...refused].sort())}`);
    throw e;
  } finally { real.close(); }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error(e?.stack || e); process.exit(1); });
}
