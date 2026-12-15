#!/usr/bin/env node
/**
 * D10262 (#10262): the trusted PR-preview deploy's retry rule and commit proof.
 * Run by `.github/workflows/pr-preview-deploy.yml` from main's checkout (D7146),
 * never from the pull request's artifact:
 *
 *   node scripts/pr-preview-deploy.mjs deploy -- <wrangler deploy command…>
 *   node scripts/pr-preview-deploy.mjs verify --url <workers.dev URL> --expect <head sha>
 *
 * `deploy` runs the command it is given (the workflow passes the pinned
 * `npx wrangler … deploy`; a test passes a fake) and retries only what can
 * succeed on a second try: code 10007 on a brand-new Worker (#423), a timeout,
 * or a 429/5xx answer. A credential refusal fails on the first attempt and
 * says where the credential lives and who replaces it (#10049); any other
 * error also fails at once. On success it writes the workers.dev URL to
 * $GITHUB_OUTPUT as `url`.
 *
 * `verify` reads the commit the deployed Worker was stamped with
 * (`/__preview/commit`, from `--var PREVIEW_COMMIT:$HEAD_SHA`) and fails unless
 * it is the expected head commit and `/login` answers, so the "built from"
 * line in the pull request's comment is read back, not assumed.
 */
import { spawn } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const MAX_ATTEMPTS = 3;
export const RETRY_DELAY_MS = 15_000;
export const ATTEMPT_TIMEOUT_MS = 180_000; // 3 × 3 min + 2 × 15 s leaves the commit check and set-up inside the job's 15 minutes
export const VERIFY_ATTEMPTS = 12;
export const VERIFY_DELAY_MS = 5_000;
export const TIMED_OUT = 124; // the status `timeout(1)` uses, as the delete job reads it
const SHA = /^[0-9a-f]{40}$/;
const PREVIEW_URL = /^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.workers\.dev$/;
const OUTPUT_CAP = 1024 * 1024;

// Cloudflare refusing the token itself: no retry can change the answer.
const REFUSED = [
  /No access to the specified resource/i,
  /Authentication error/i,
  /Unable to authenticate request/i,
  /Invalid (?:API )?(?:access )?token/i,
  /\[code: (?:9106|9109|10000|10001)\]/,
  / -> (?:401|403)(?:\s|$)/m,
];
// What a second attempt can fix.
const TRANSIENT = [
  /\[code: 10007\]/,
  /This Worker does not exist on your account/i,
  / -> (?:429|500|502|503|504)(?:\s|$)/m,
  /\b(?:429 Too Many Requests|500 Internal Server Error|502 Bad Gateway|503 Service Unavailable|504 Gateway Time-?out)\b/i,
  /\b(?:ETIMEDOUT|ECONNRESET|EAI_AGAIN|socket hang up)\b/,
];

/** 'refused' | 'transient' | 'permanent' for a failed attempt's output and exit status. */
export function classifyDeployFailure(output, status) {
  const text = String(output || '');
  if (REFUSED.some((re) => re.test(text))) return 'refused';
  if (status === TIMED_OUT || status === 137 || TRANSIENT.some((re) => re.test(text))) return 'transient';
  return 'permanent';
}

/** The first workers.dev URL wrangler printed, or null. */
export function previewUrlFrom(output) {
  const url = /https:\/\/[a-z0-9.-]*\.workers\.dev/.exec(String(output || ''))?.[0] || null;
  return url && PREVIEW_URL.test(url) ? url : null;
}

/** Run a command, streaming its output and keeping at most the last MiB of it. */
export function runCommand(argv, { timeoutMs = ATTEMPT_TIMEOUT_MS, env = process.env, write = (s) => process.stdout.write(s) } = {}) {
  return new Promise((done) => {
    let output = '';
    let timedOut = false;
    const child = spawn(argv[0], argv.slice(1), { env, stdio: ['ignore', 'pipe', 'pipe'] });
    const keep = (chunk) => {
      const s = chunk.toString();
      write(s);
      output = (output + s).slice(-OUTPUT_CAP);
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeoutMs);
    child.on('error', (error) => { clearTimeout(timer); done({ status: 127, output: output + String(error.message) }); });
    child.on('close', (code) => { clearTimeout(timer); done({ status: timedOut ? TIMED_OUT : (code ?? 1), output }); });
  });
}

const sleepFor = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Deploy with the bounded retry. `run(attempt)` resolves to `{ status, output }`.
 * Resolves to `{ ok, attempts, kind?, url?, message }`; never throws for a failed attempt.
 */
export async function deployWithRetry({ run, sleep = sleepFor, log = console.log, maxAttempts = MAX_ATTEMPTS, delayMs = RETRY_DELAY_MS }) {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const { status, output } = await run(attempt);
    if (status === 0) {
      const url = previewUrlFrom(output);
      if (!url) return { ok: false, attempts: attempt, kind: 'no-url', message: 'wrangler printed no workers.dev URL: the Worker deployed, but the preview link is unknown' };
      return { ok: true, attempts: attempt, url, message: `deployed on attempt ${attempt} of ${maxAttempts}` };
    }
    const kind = classifyDeployFailure(output, status);
    if (kind === 'refused') {
      return { ok: false, attempts: attempt, kind, message: 'Cloudflare refused the preview credential (PR_PREVIEW_CLOUDFLARE_API_TOKEN, a secret of the `preview` environment). A retry cannot change that answer, so none was made. Only the owner can replace the token: #10049.' };
    }
    if (kind === 'permanent') {
      return { ok: false, attempts: attempt, kind, message: `wrangler deploy failed on attempt ${attempt} with an error a retry does not fix (exit ${status}); see its output above` };
    }
    if (attempt === maxAttempts) {
      return { ok: false, attempts: attempt, kind, message: `wrangler deploy failed ${attempt} times on transient errors (code 10007, a timeout or 429/5xx); retry this job once Cloudflare recovers` };
    }
    log(`::warning::wrangler deploy attempt ${attempt} of ${maxAttempts} failed on a transient error; retrying in ${Math.round(delayMs / 1000)}s`);
    await sleep(delayMs);
  }
  throw new Error('unreachable');
}

/**
 * Poll the deployed Worker until it serves `expected` at /__preview/commit and
 * /login answers. A different commit is not accepted, however long it is served.
 */
export async function verifyServedCommit({ url, expected, fetchImpl = fetch, sleep = sleepFor, attempts = VERIFY_ATTEMPTS, delayMs = VERIFY_DELAY_MS }) {
  if (!PREVIEW_URL.test(String(url || ''))) return { ok: false, message: 'the preview URL is not a workers.dev origin' };
  if (!SHA.test(String(expected || ''))) return { ok: false, message: 'the expected commit is not a 40-character commit id' };
  let last = 'no answer';
  for (let i = 1; i <= attempts; i++) {
    try {
      const res = await fetchImpl(`${url}/__preview/commit`, { cache: 'no-store', redirect: 'error' });
      const body = res.ok ? await res.json().catch(() => null) : null;
      const served = typeof body?.commit === 'string' ? body.commit : null;
      if (served === expected) {
        const login = await fetchImpl(`${url}/login`, { redirect: 'follow' });
        if (login.ok) return { ok: true, served, message: `the preview serves ${expected.slice(0, 9)} and /login answers` };
        last = `/login answered ${login.status}`;
      } else {
        last = served ? `the preview serves ${served.slice(0, 9)}, not ${expected.slice(0, 9)}` : `/__preview/commit answered ${res.status}`;
      }
    } catch (error) {
      last = `request failed: ${error?.message || error}`;
    }
    if (i < attempts) await sleep(delayMs);
  }
  return { ok: false, message: `${last} after ${attempts} tries; the comment is not posted` };
}

function argOf(argv, name) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

async function main(argv = process.argv.slice(2)) {
  const [mode] = argv;
  if (mode === 'deploy') {
    const sep = argv.indexOf('--');
    const command = sep >= 0 ? argv.slice(sep + 1) : [];
    if (!command.length) { console.error('usage: pr-preview-deploy.mjs deploy -- <command…>'); return 2; }
    const delayMs = Number(process.env.PREVIEW_DEPLOY_RETRY_MS ?? RETRY_DELAY_MS);
    const result = await deployWithRetry({ run: () => runCommand(command), delayMs: Number.isFinite(delayMs) && delayMs >= 0 ? delayMs : RETRY_DELAY_MS });
    if (!result.ok) { console.log(`::error::${result.message}`); return 1; }
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `url=${result.url}\n`);
    console.log(`${result.message}: ${result.url}`);
    return 0;
  }
  if (mode === 'verify') {
    const result = await verifyServedCommit({ url: argOf(argv, '--url'), expected: argOf(argv, '--expect') });
    console.log(result.ok ? result.message : `::error::${result.message}`);
    return result.ok ? 0 : 1;
  }
  console.error('usage: pr-preview-deploy.mjs deploy -- <command…> | verify --url <url> --expect <sha>');
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().then((code) => { process.exitCode = code; }, (error) => { console.error(`::error::${error?.message || error}`); process.exitCode = 1; });
}
