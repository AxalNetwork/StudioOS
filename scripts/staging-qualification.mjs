#!/usr/bin/env node
/**
 * D7149 (#7149): the staging qualification probes, run once against the build
 * #7148's staging job just published. Reads that job's `staging-release.json`
 * and writes one `staging qualification` result with a row per probe (API
 * health, shell routes, the sign-in round trip, storage reachability, schema
 * parity), each retried once with both attempts kept.
 *
 * NOT WIRED INTO ANY WORKFLOW. Staging is not provisioned (#7147) and the job
 * that would call this does not exist yet (#7148). Its decisions live in
 * `lib/stagingQualification.mjs` and are fixture-tested by
 * `lib/stagingQualification.test.mjs`; this file only wires the real effects.
 * Production is never a target: the host, the database name and the resolved
 * database id are each checked against `wrangler.toml`'s `[env.production]`
 * before any request is made.
 *
 *   node scripts/staging-qualification.mjs --release staging-release.json [--out staging-qualification.json]
 *
 * Env: CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID (the `staging`
 * environment's; the sign-in, storage and schema probes cannot run without them).
 *
 * Exit: 0 every probe passed · 1 a probe failed · 2 could not run (bad
 * release file, refused target, or a probe that could not run). Never 0 on 2.
 */
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { productionIdentities } from './lib/previewIsolation.mjs';
import { databaseIdProblem, readRelease, runQualification, summaryMarkdown, STAGING_D1 } from './lib/stagingQualification.mjs';

const CF_API = 'https://api.cloudflare.com/client/v4';
const FETCH_TIMEOUT_MS = 30_000;

function arg(name) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
}

/** `[env.production]`'s D1 names and ids and its route hosts. */
export function productionTargets(tomlSrc) {
  const { ids } = productionIdentities(tomlSrc);
  return {
    d1Names: ids.get('d1_databases:database_name') ?? new Set(),
    d1Ids: ids.get('d1_databases:database_id') ?? new Set(),
    hosts: new Set([...(ids.get('routes:pattern') ?? [])].map((p) => String(p).replace(/\/.*$/, '').toLowerCase())),
  };
}

const timedFetch = (url, init = {}) => fetch(url, { ...init, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });

/** A D1 client bound to the staging database, or null without credentials. */
async function stagingD1(production) {
  const token = process.env.CLOUDFLARE_API_TOKEN;
  const account = process.env.CLOUDFLARE_ACCOUNT_ID;
  if (!token || !account) return null;
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const call = async (url, init = {}) => {
    try {
      const res = await timedFetch(url, { ...init, headers });
      const body = await res.json().catch(() => null);
      if (!res.ok || body?.success === false) return { ok: false, cannotRun: res.status === 401 || res.status === 403, why: `HTTP ${res.status}` };
      return { ok: true, result: body?.result };
    } catch { return { ok: false, cannotRun: true, why: 'no HTTP response' }; }
  };
  let uuid = null;
  return async (sql, params) => {
    if (!uuid) {
      const list = await call(`${CF_API}/accounts/${encodeURIComponent(account)}/d1/database?name=${encodeURIComponent(STAGING_D1)}`);
      if (!list.ok) return list;
      const match = (Array.isArray(list.result) ? list.result : []).filter((d) => d?.name === STAGING_D1);
      if (match.length !== 1) return { ok: false, cannotRun: true, why: `${match.length} databases named ${STAGING_D1}` };
      const problem = databaseIdProblem(match[0].uuid, production);
      if (problem) return { ok: false, cannotRun: true, why: problem };
      uuid = match[0].uuid;
    }
    const out = await call(`${CF_API}/accounts/${encodeURIComponent(account)}/d1/database/${encodeURIComponent(uuid)}/query`, {
      method: 'POST', body: JSON.stringify({ sql, params }),
    });
    if (!out.ok) return out;
    const first = Array.isArray(out.result) ? out.result[0] : null;
    return { ok: true, rows: first?.results ?? [], changes: Number(first?.meta?.changes ?? 0) };
  };
}

function runScript(script, args, env) {
  const r = spawnSync(process.execPath, [script, ...args], {
    cwd: process.cwd(), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 10 * 60_000,
    env: { ...process.env, ...env },
  });
  return { status: r.error ? null : r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

async function main() {
  const file = arg('--release');
  const out = arg('--out') || 'staging-qualification.json';
  let parsed;
  try { parsed = readRelease(JSON.parse(readFileSync(String(file), 'utf8'))); } catch { parsed = { ok: false, problems: [`cannot read --release ${file ?? '(missing)'}`] }; }
  if (!parsed.ok) {
    for (const p of parsed.problems) console.error(`[staging-qualification] cannot run: ${p}`);
    process.exit(2);
  }
  const production = productionTargets(readFileSync(resolve(process.cwd(), 'wrangler.toml'), 'utf8'));
  const result = await runQualification({
    release: parsed.release,
    production,
    effects: {
      fetch: timedFetch,
      d1: await stagingD1(production),
      run: runScript,
      sha256Hex: async (s) => createHash('sha256').update(s).digest('hex'),
      randomToken: () => randomBytes(32).toString('base64url'),
    },
  });
  if (result.refused) {
    for (const p of result.refused) console.error(`[staging-qualification] refused: ${p}`);
    process.exit(2);
  }
  writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
  const md = summaryMarkdown(result);
  console.log(md);
  if (process.env.GITHUB_STEP_SUMMARY) { try { appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${md}\n`); } catch { /* the JSON is the record */ } }
  process.exit(result.exit);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => { console.error('[staging-qualification] cannot run:', error?.message || error); process.exit(2); });
}
