#!/usr/bin/env node
// D10484 (#10484): restore the previous deploy's docs/assets and retention ledger from the cache, the durable store or the live hosts, verified, and say which; or save them to the store after a confirmed publish.
//
//   node scripts/restore-spa-retention.mjs restore [--cache-hit <key>] [--host https://axal.vc]
//   node scripts/restore-spa-retention.mjs save
//
// restore: run after actions/cache/restore and before the build. `--cache-hit`
//   is the step's `cache-matched-key` (empty on a miss). The store is read
//   only when SPA_RETENTION_BUCKET names a bucket; the hosts only when --host
//   is given. It leaves only verified files in docs/assets and writes the
//   ledger, then writes `source` and `via` to $GITHUB_OUTPUT, the line to
//   $GITHUB_STEP_SUMMARY, and spa-retention.json to
//   $RUNNER_TEMP/release-evidence. `absent` warns, as the cache miss did; it
//   never fails the release (that waits on the timing objectives decision).
// save: called by record-asset-deploy.mjs after a confirmed publish. Writes
//   one archive of docs/assets plus the ledger to the store, keyed by commit,
//   and the newest pointer. A failed write is reported; the exit is still 0.
//
// Always exits 0, except on a usage error.

import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { restoreRetention, retentionSummary, saveDurable } from './lib/spaRetentionRestore.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LEDGER = '.asset-retention.json';
export const STORE_PREFIX = 'spa-retention';
// latest.tar.gz sits outside commits/: the bucket's 14-day lifecycle rule covers only
// spa-retention/commits/, so a quiet fortnight never deletes the copy a restore reads.
export const storeKeys = (sha) => ({
  latest: `${STORE_PREFIX}/latest.tar.gz`,
  commit: sha ? `${STORE_PREFIX}/commits/${sha}.tar.gz` : null,
});

const note = (msg) => console.log(`[spa-retention] ${msg}`);

function sh(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 300_000, ...opts });
  if (r.error || r.status !== 0) throw new Error(`${cmd} ${args.slice(0, 4).join(' ')} exited ${r.status ?? r.error?.code}`);
  return r.stdout;
}

/** The R2 object store, through wrangler with the release job's token. Null when no bucket is configured. */
export function r2Store({ bucket = process.env.SPA_RETENTION_BUCKET, sha = process.env.GITHUB_SHA, run = sh } = {}) {
  if (!bucket || !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)) return null;
  const wrangler = (args) => run('npx', ['--no-install', 'wrangler', 'r2', 'object', ...args, '--remote'], { cwd: path.join(ROOT, 'cloudflare-worker') });
  return {
    async read() {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'spa-retention-'));
      try {
        const file = path.join(dir, 'tree.tar.gz');
        wrangler(['get', `${bucket}/${storeKeys().latest}`, '--file', file]);
        const out = path.join(dir, 'tree');
        mkdirSync(out);
        run('tar', ['-xzf', file, '-C', out, '--no-same-owner', '--no-same-permissions']);
        return readTree(out);
      } finally { rmSync(dir, { recursive: true, force: true }); }
    },
    async write(docsDir) {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'spa-retention-'));
      try {
        const file = path.join(dir, 'tree.tar.gz');
        run('tar', ['-czf', file, '-C', docsDir, 'assets', LEDGER]);
        const keys = storeKeys(sha);
        if (keys.commit) wrangler(['put', `${bucket}/${keys.commit}`, '--file', file]);
        wrangler(['put', `${bucket}/${keys.latest}`, '--file', file]);
      } finally { rmSync(dir, { recursive: true, force: true }); }
    },
  };
}

/** A tree on disk: `<dir>/assets/*` and `<dir>/.asset-retention.json`. */
export function readTree(dir) {
  let ledger = null;
  try { ledger = JSON.parse(readFileSync(path.join(dir, LEDGER), 'utf8')); } catch { ledger = null; }
  const files = new Map();
  const assets = path.join(dir, 'assets');
  if (existsSync(assets)) {
    for (const e of readdirSync(assets, { withFileTypes: true })) {
      if (e.isFile()) files.set(e.name, readFileSync(path.join(assets, e.name)));
    }
  }
  return { ledger, files };
}

/** The live hosts, read with fetch; the first host that answers its index.html is walked. */
export function liveHosts(hosts, fetcher = fetch) {
  if (!hosts.length) return null;
  let base = null;
  const get = (url) => fetcher(url, { headers: { 'cache-control': 'no-cache' }, redirect: 'manual', signal: AbortSignal.timeout(20_000) });
  return {
    async html() {
      for (const host of hosts) {
        try {
          const res = await get(`${host.replace(/\/$/, '')}/`);
          if (res.status === 200 && /text\/html/i.test(res.headers.get('content-type') ?? '')) { base = host.replace(/\/$/, ''); return await res.text(); }
        } catch { /* next host */ }
      }
      return null;
    },
    async fetchAsset(p) {
      const res = await get(`${base}${p}`);
      const contentType = res.headers.get('content-type') ?? '';
      const body = /^(?:text\/|application\/(?:javascript|json)|image\/svg)/i.test(contentType)
        ? await res.text() : Buffer.from(await res.arrayBuffer());
      return { status: res.status, contentType, body };
    },
  };
}

/** Leave exactly the verified tree in docs/: rejected files removed, the ledger rewritten. */
export function writeTree(docsDir, result) {
  const assets = path.join(docsDir, 'assets');
  if (result.via === 'cache') {
    for (const { name } of result.rejected) rmSync(path.join(assets, name), { force: true });
  } else {
    rmSync(assets, { recursive: true, force: true });
    mkdirSync(assets, { recursive: true });
    for (const [name, body] of result.files) writeFileSync(path.join(assets, name), body);
  }
  writeFileSync(path.join(docsDir, LEDGER), `${JSON.stringify(result.ledger, null, 2)}\n`);
}

function flags(argv, name) {
  const out = [];
  argv.forEach((a, i) => { if (a === name && i + 1 < argv.length) out.push(argv[i + 1]); });
  return out;
}

export async function main(argv, { docsDir = path.join(ROOT, 'docs'), env = process.env, store = undefined, hostReader = undefined } = {}) {
  const mode = argv[0];
  if (mode === 'save') {
    const s = store === undefined ? r2Store({ bucket: env.SPA_RETENTION_BUCKET, sha: env.GITHUB_SHA }) : store;
    const r = await saveDurable({ published: true, configured: Boolean(s), write: () => s.write(docsDir) });
    console.log(r.line);
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `\n${r.line}\n`);
    return { code: 0, result: r };
  }
  if (mode !== 'restore') { console.error('usage: restore-spa-retention.mjs restore [--cache-hit key] [--host url]... | save'); return { code: 2 }; }

  const hit = (flags(argv, '--cache-hit')[0] ?? '').trim();
  const onDisk = readTree(docsDir);
  const result = await restoreRetention({
    cache: { hit: Boolean(hit), ...onDisk },
    store: store === undefined ? r2Store({ bucket: env.SPA_RETENTION_BUCKET }) : store,
    hosts: hostReader === undefined ? liveHosts(flags(argv, '--host')) : hostReader,
  });
  if (result.source !== 'absent') writeTree(docsDir, result);
  const line = retentionSummary(result);
  console.log(result.source === 'absent' ? `::warning::${line}` : line);
  const evidence = {
    source: result.source, via: result.via, files: result.files.size,
    generations: result.ledger?.builds?.length ?? 0, rejected: result.rejected, unresolved: result.unresolved, tried: result.tried,
  };
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `source=${result.source}\nvia=${result.via ?? ''}\n`);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `\n${line}\n`);
  if (env.RUNNER_TEMP) {
    try {
      const dir = path.join(env.RUNNER_TEMP, 'release-evidence');
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, 'spa-retention.json'), `${JSON.stringify(evidence, null, 2)}\n`);
    } catch { note('could not write the release evidence'); }
  }
  return { code: 0, result, line };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { code } = await main(process.argv.slice(2));
  process.exitCode = code;
}
