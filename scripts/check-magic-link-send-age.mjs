// #10264: before a probe sends a magic link, read this run's own record and decide whether the request is still fresh.
//
// Reads GET /repos/<repo>/actions/runs/<run id> with the job's GITHUB_TOKEN (`actions: read`, no production
// credential, no mailbox credential) and writes `send`, `state` and `age_minutes` to GITHUB_OUTPUT. It sends nothing
// itself and always exits 0: the send step runs only on `send=true`, and the report step turns STALE or UNREADABLE into
// a result that is not green.
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { sendAge } from './lib/magicLinkSendAge.mjs';

export async function readRun(env = process.env, fetchImpl = fetch) {
  const api = env.GITHUB_API_URL || 'https://api.github.com';
  if (!env.GITHUB_REPOSITORY || !env.GITHUB_RUN_ID || !env.GH_TOKEN) return null;
  try {
    const res = await fetchImpl(`${api}/repos/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`, {
      headers: { Authorization: `Bearer ${env.GH_TOKEN}`, Accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

export async function main(env = process.env, fetchImpl = fetch, now = Date.now()) {
  const verdict = sendAge(await readRun(env, fetchImpl), now);
  console.log(`${verdict.state}: ${verdict.detail}`);
  if (env.GITHUB_OUTPUT) {
    appendFileSync(env.GITHUB_OUTPUT, `send=${verdict.send}\nstate=${verdict.state}\nage_minutes=${verdict.ageMinutes ?? ''}\n`);
  }
  return verdict;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) await main();
