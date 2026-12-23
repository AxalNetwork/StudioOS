#!/usr/bin/env node
/**
 * D9747 (#9747) — derives one branch's `BILLING_FORWARD_SECRET` from HQ's `BILLING_FORWARD_KEY`, the way
 * `branchForwardSecret` in `cloudflare-worker/src/services/billingForward.ts` does. An operator runs it; no workflow
 * does. The key is read from stdin so it stays out of the shell history and the process list, and the result goes to
 * stdout for a pipe into `wrangler secret put`.
 *
 *   node scripts/billing-forward-secret.mjs <branch code> < key-file | npx wrangler secret put BILLING_FORWARD_SECRET --name <branch worker>
 */
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const deriveBranchSecret = (key, code) => createHmac('sha256', key).update(`billing-forward:v1:${code}`).digest('hex');

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const code = process.argv[2] ?? '';
  const key = process.stdin.isTTY ? '' : readFileSync(0, 'utf8').trim();
  if (!/^(?!hq$)[a-z][a-z0-9-]{1,15}$/.test(code) || key.length < 32) {
    console.error('usage: node scripts/billing-forward-secret.mjs <branch code> < file holding BILLING_FORWARD_KEY (32 characters or more)');
    process.exit(2);
  }
  process.stdout.write(deriveBranchSecret(key, code));
}
