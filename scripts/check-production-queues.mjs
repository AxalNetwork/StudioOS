/**
 * D5535: prove the trusted candidate’s production producers, consumers and
 * dead-letter queues exist in the release account before mutation.
 *
 * D5535: read-only Cloudflare queue admission for a trusted production
 * candidate.
 *
 * D10225: with `--after-publish` (the `queue-consumers` job, after the deploy),
 * every queue the candidate consumes must also have the candidate's own Worker
 * attached as its consumer, with the dead-letter queue and retry count the config
 * names; otherwise `consumer_missing`. Before publication the same reading is
 * evidence only, because `wrangler deploy` itself attaches and updates those
 * consumers (wrangler 4.166.0 `updateQueueConsumers`), so a queue it is about to
 * attach for the first time must not stop the release.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const requireWorker = createRequire(new URL('../cloudflare-worker/package.json', import.meta.url));
const root = fileURLToPath(new URL('../', import.meta.url));
const queueName = /^[a-zA-Z0-9_-]+$/;

export function productionQueues(configPath) {
  const { experimental_readRawConfig, unstable_readConfig } = requireWorker('wrangler');
  const args = { config: configPath, cwd: dirname(configPath), env: 'production' };
  const { rawConfig, redirected } = experimental_readRawConfig(args);
  if (redirected || !Object.hasOwn(rawConfig.env ?? {}, 'production')) {
    throw new Error('Expected an explicit production environment in the candidate Wrangler config.');
  }
  const { queues, account_id: configuredAccount } = unstable_readConfig(args, { hideWarnings: true });
  const names = [
    ...queues.producers.map(({ queue }) => queue),
    ...queues.consumers.flatMap(({ queue, dead_letter_queue }) => dead_letter_queue ? [queue, dead_letter_queue] : [queue]),
  ];
  if (!names.every(name => typeof name === 'string' && queueName.test(name))) {
    throw new Error('The production Wrangler config contains an invalid queue name.');
  }
  return { names: [...new Set(names)].sort(), configuredAccount };
}

/** D10225: the queues the candidate consumes, with the script that consumes them and its settings. */
export function productionConsumers(configPath) {
  const { unstable_readConfig } = requireWorker('wrangler');
  const { name, queues } = unstable_readConfig({ config: configPath, cwd: dirname(configPath), env: 'production' }, { hideWarnings: true });
  if (typeof name !== 'string' || !name) throw new Error('The production Wrangler config names no Worker.');
  return {
    script: name,
    consumers: queues.consumers.map(({ queue, dead_letter_queue, max_retries }) => ({
      queue, deadLetterQueue: dead_letter_queue ?? null, maxRetries: max_retries ?? null,
    })),
  };
}

/**
 * D10225: how one queue row's consumers compare with what the candidate declares.
 * `attached`, `not_attached` (no consumer at all), `other_consumer` (consumers, none
 * of them this Worker), `shared` (this Worker and another consumer), `dead_letter_differs`,
 * `retries_differ` (another max_retries, or none shown), or `unreadable`.
 */
export function consumerState(row, { script, deadLetterQueue, maxRetries }) {
  if (!Array.isArray(row?.consumers)) return 'unreadable';
  const own = row.consumers.filter(c => c?.type === 'worker' && (c.script === script || c.service === script));
  if (own.length === 0) return row.consumers.length === 0 ? 'not_attached' : 'other_consumer';
  if (own.length > 1) return 'unreadable';
  // A second consumer beside this Worker (another script, or an HTTP pull consumer) takes some of its messages.
  if (row.consumers.length > 1) return 'shared';
  const [consumer] = own;
  if ((consumer.dead_letter_queue || null) !== deadLetterQueue) return 'dead_letter_differs';
  // wrangler sends the configured max_retries; a consumer that shows none does not carry it.
  if (maxRetries !== null && consumer.settings?.max_retries !== maxRetries) return 'retries_differ';
  return 'attached';
}

function consumerReport(rows, consumers, script) {
  return consumers.map(c => ({ queue: c.queue, state: consumerState(rows.get(c.queue), { script, ...c }) }));
}

export async function checkProductionQueues({ names, configuredAccount, account, token, consumers, script, afterPublish = false, fetchImpl = fetch }) {
  if (!/^[a-f0-9]{32}$/i.test(account ?? '') || (configuredAccount && account !== configuredAccount)) {
    return { status: 'account_mismatch' };
  }
  if (names.length === 0) return { status: 'verified', required: names };
  if (!token) return { status: 'unauthorized' };

  const remaining = new Set(names);
  const rows = new Map();
  // D10225: before publication the consumer reading is evidence; after it, every consumed
  // queue must carry this Worker as its consumer.
  const verified = () => {
    if (!consumers || !script) return { status: 'verified', required: names };
    const report = consumerReport(rows, consumers, script);
    if (!afterPublish) return { status: 'verified', required: names, consumers: report };
    if (report.some(r => r.state === 'unreadable')) return { status: 'inconclusive', consumers: report };
    const wrong = report.filter(r => r.state !== 'attached');
    return wrong.length ? { status: 'consumer_missing', consumers: wrong } : { status: 'verified', required: names, consumers: report };
  };
  const url = new URL(`https://api.cloudflare.com/client/v4/accounts/${account}/queues`);
  const signal = AbortSignal.timeout(30_000);
  let totalPages;
  for (let page = 1; page <= 100; page += 1) {
    url.searchParams.set('page', String(page));
    try {
      const response = await fetchImpl(url, { method: 'GET', headers: { Authorization: `Bearer ${token}` }, redirect: 'error', signal });
      if (response.status === 401 || response.status === 403) return { status: 'unauthorized' };
      if (!response.ok) return { status: 'inconclusive' };
      const { success, result, result_info: info } = await response.json();
      if (success !== true || !Array.isArray(result) || !result.every(row => typeof row?.queue_name === 'string')) {
        return { status: 'inconclusive' };
      }
      for (const row of result) {
        remaining.delete(row.queue_name);
        if (names.includes(row.queue_name)) rows.set(row.queue_name, row);
      }
      if (remaining.size === 0) return verified();
      if (info?.page !== page || !Number.isSafeInteger(info.total_pages) ||
          info.total_pages < (result.length === 0 && page === 1 ? 0 : page) ||
          (totalPages !== undefined && totalPages !== info.total_pages)) return { status: 'inconclusive' };
      totalPages = info.total_pages;
      if (page >= totalPages) return { status: 'missing', missing: [...remaining] };
    } catch {
      return { status: 'inconclusive' };
    }
  }
  return { status: 'inconclusive' };
}

export function candidateConfig(candidate, cwd = root) {
  const git = (...args) => execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'ignore'] });
  if (!/^[a-f0-9]{40}$/.test(candidate ?? '') || git('rev-parse', 'HEAD').toString().trim() !== candidate) {
    throw new Error('Pass the full trusted candidate SHA and check out that exact commit.');
  }
  const config = resolve(cwd, 'wrangler.toml');
  if (!readFileSync(config).equals(git('show', `${candidate}:wrangler.toml`))) {
    throw new Error('The local Wrangler config differs from the candidate commit.');
  }
  return config;
}

const guidance = {
  missing: 'Have the Cloudflare account owner provision the missing production queues, then retry the candidate.',
  unauthorized: 'Check that the release token has queue-list permission on the production account.',
  account_mismatch: 'Check that CLOUDFLARE_ACCOUNT_ID identifies the candidate’s production account.',
  inconclusive: 'Cloudflare queue inventory could not be verified. Check API availability and retry the candidate.',
  consumer_missing: 'The published Worker is not attached to every queue it consumes as configured. Re-run the deploy, which attaches consumers, or check the queue in the Cloudflare dashboard.',
  invalid_candidate: 'Check out the trusted candidate with its unchanged production Wrangler config and pinned Worker dependencies.',
};

async function main(candidate, afterPublish) {
  let result;
  try {
    const config = candidateConfig(candidate);
    const bindings = { ...productionQueues(config), ...productionConsumers(config) };
    result = await checkProductionQueues({ ...bindings, afterPublish, account: process.env.CLOUDFLARE_ACCOUNT_ID, token: process.env.CLOUDFLARE_API_TOKEN });
  } catch {
    result = { status: 'invalid_candidate' };
  }
  const verified = result.status === 'verified';
  console.log(JSON.stringify({ candidate: /^[a-f0-9]{40}$/.test(candidate ?? '') ? candidate : null,
    phase: afterPublish ? 'after_publish' : 'before_publish',
    ...result, ...(!verified && { guidance: guidance[result.status] }) }));
  if (!verified) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  await main(args.find(a => !a.startsWith('--')), args.includes('--after-publish'));
}
