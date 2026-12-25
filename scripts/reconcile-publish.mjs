#!/usr/bin/env node
// D10487 (#10487): after the publish step failed or ended without an outcome, read what production serves and say `published`, `not_published`, `migrations_applied_only` or `unknown`. Reads only.
//
// It never publishes, retries, applies a migration or rolls back. It reads:
//
//   <evidence>/previous-deployments.json  the deployments before publishing
//   <evidence>/migration-plan.log         the pending migrations before migrating
//   --log <file>                          the publish step's log (deploy.log), if any
//   wrangler deployments list --json      the deployments now
//   SELECT filename FROM schema_migrations    the ledger now (wrangler d1 execute, read only)
//   GET <host>/api/public/version         each host's sha and version_id
//
// and writes reconcile.json into the evidence directory, `verdict`, `published`
// and `retry` into $GITHUB_OUTPUT, and one line to $GITHUB_STEP_SUMMARY.
// Always exits 0: the verdict is the answer, and the job's own failure stays red.
// Rules in lib/publishReconcile.mjs.
//
// Usage: node scripts/reconcile-publish.mjs <evidence-dir> [--log deploy.log]
//          [--sha <commit>, required outside Actions] [--host https://axal.vc] [--host https://app.axal.vc]

import { spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { reconcilePublish, reconcileSummary } from './lib/publishReconcile.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WORKER_DIR = path.join(ROOT, 'cloudflare-worker');
const DEFAULT_HOSTS = ['https://axal.vc', 'https://app.axal.vc'];

const note = (msg) => console.log(`[reconcile-publish] ${msg}`);
const read = (file) => { try { return readFileSync(file, 'utf8'); } catch { return null; } };
const json = (text) => {
  const t = String(text ?? '');
  const at = t.search(/[[{]/);
  try { return at < 0 ? null : JSON.parse(t.slice(at)); } catch { return null; }
};

function run(cmd, args) {
  const r = spawnSync(cmd, args, { cwd: WORKER_DIR, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 90_000 });
  if (r.error || r.status !== 0) {
    note(`${cmd} ${args.slice(0, 3).join(' ')} did not answer`);
    return null;
  }
  return r.stdout;
}

const WRANGLER = ['--no-install', 'wrangler'];

export function readDeployments(runner = run) {
  const out = json(runner('npx', [...WRANGLER, 'deployments', 'list', '--config', '../wrangler.toml', '--env', 'production', '--json']));
  return Array.isArray(out) ? out : null;
}

export function readLedger(runner = run) {
  const out = json(runner('npx', [...WRANGLER, 'd1', 'execute', 'studioos-db', '--config', '../wrangler.toml', '--remote', '--json',
    '--command', 'SELECT filename FROM schema_migrations']));
  const first = Array.isArray(out) ? out[0] : out;
  const rows = first?.results;
  if (!Array.isArray(rows) || first?.success === false) return null;
  // A row without a filename is a ledger of another shape: unread, never "nothing applied".
  return rows.every((r) => typeof r?.filename === 'string') ? rows.map((r) => r.filename) : null;
}

export async function readHosts(hosts, fetcher = fetch) {
  return Promise.all(hosts.map(async (host) => {
    try {
      const res = await fetcher(`${host.replace(/\/$/, '')}/api/public/version`, {
        headers: { 'cache-control': 'no-store' }, signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) return { host, ok: false };
      const body = await res.json();
      return { host, ok: true, sha: body?.sha ?? null, version_id: body?.version_id ?? null };
    } catch {
      return { host, ok: false };
    }
  }));
}

function arg(argv, name) {
  const out = [];
  argv.forEach((a, i) => { if (a === name && argv[i + 1]) out.push(argv[i + 1]); });
  return out;
}

async function main(argv) {
  const evidence = argv.find((a, i) => !a.startsWith('--') && !argv[i - 1]?.startsWith('--'));
  if (!evidence) { console.error('usage: reconcile-publish.mjs <evidence-dir> [--log file] [--sha sha] [--host url]...'); return 0; }
  const logFile = arg(argv, '--log')[0];
  const hosts = arg(argv, '--host');
  const result = reconcilePublish({
    intendedSha: arg(argv, '--sha')[0] ?? process.env.GITHUB_SHA,
    recorded: (() => { const r = json(read(path.join(evidence, 'previous-deployments.json'))); return Array.isArray(r) ? r : null; })(),
    current: readDeployments(),
    hosts: await readHosts(hosts.length ? hosts : DEFAULT_HOSTS),
    plan: read(path.join(evidence, 'migration-plan.log')),
    ledger: readLedger(),
    publishLog: logFile ? read(logFile) : null,
  });
  const line = reconcileSummary(result);
  console.log(line);
  try { writeFileSync(path.join(evidence, 'reconcile.json'), `${JSON.stringify(result, null, 2)}\n`); } catch { note('could not write reconcile.json'); }
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT,
      `verdict=${result.verdict}\npublished=${result.verdict === 'published'}\nretry=${result.retry === true}\n`);
  }
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n${line}\n`);
  return 0;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  process.exitCode = await main(process.argv.slice(2));
}
