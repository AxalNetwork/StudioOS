/**
 * D5535: production Wrangler config, account inventory and fail-closed release
 * fixtures.
 *
 * D5535: disposable release-admission fixtures, without Cloudflare credentials.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { candidateConfig, checkProductionQueues, consumerState, productionConsumers, productionQueues } from '../check-production-queues.mjs';

const account = 'a'.repeat(32);
const previewAccount = 'b'.repeat(32);

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'production-queues-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'wrangler.toml');
  writeFileSync(path, `name = "fixture"
compatibility_date = "2026-11-01"
[[queues.producers]]
binding = "JOBS"
queue = "root-jobs"
[env.production]
account_id = "${account}"
[env.production.queues]
producers = [{ binding = "JOBS", queue = "prod-jobs" }]
consumers = [{ queue = "prod-jobs", dead_letter_queue = "prod-dlq" }, { queue = "prod-consumer" }]
[env.preview]
account_id = "${previewAccount}"
[[env.preview.queues.producers]]
binding = "JOBS"
queue = "preview-dlq"
`);
  return productionQueues(path);
}

function inventory(names, page = 1, totalPages = 1) {
  return Response.json({ success: true, result: names.map(queue_name => ({ queue_name })), result_info: { page, total_pages: totalPages } });
}

test('Wrangler resolves only the production producers, consumers and dead-letter queues', t => {
  assert.deepEqual(fixture(t), { configuredAccount: account, names: ['prod-consumer', 'prod-dlq', 'prod-jobs'] });
});

test('the release sequence stops before migrations and publish unless the production inventory is verified', async t => {
  const bindings = fixture(t);
  async function rehearse(pages) {
    const steps = [];
    const result = await checkProductionQueues({ ...bindings, account, token: 'fixture', fetchImpl: async (url, request) => {
      const page = Number(url.searchParams.get('page'));
      steps.push([request.method, url.pathname, page]);
      return inventory(pages[page - 1], page, pages.length);
    } });
    if (result.status === 'verified') steps.push('migrate', 'publish');
    return { result, steps };
  }
  const endpoint = `/client/v4/accounts/${account}/queues`;
  assert.deepEqual(await rehearse([['prod-jobs', 'prod-consumer', 'preview-dlq']]), {
    result: { status: 'missing', missing: ['prod-dlq'] }, steps: [['GET', endpoint, 1]],
  });
  assert.deepEqual(await rehearse([['prod-jobs', 'prod-consumer'], ['prod-dlq']]), {
    result: { status: 'verified', required: bindings.names }, steps: [['GET', endpoint, 1], ['GET', endpoint, 2], 'migrate', 'publish'],
  });
});

test('authorization, incomplete inventory and a preview account fail distinctly', async t => {
  const bindings = fixture(t);
  const check = fetchImpl => checkProductionQueues({ ...bindings, account, token: 'fixture', fetchImpl });
  assert.equal((await check(async () => new Response(null, { status: 403 }))).status, 'unauthorized');
  assert.equal((await check(async () => Response.json({ success: true, result: [] }))).status, 'inconclusive');
  assert.equal((await check(async () => inventory([], 2, 2))).status, 'inconclusive');
  assert.equal((await check(async () => { throw new Error('connection closed'); })).status, 'inconclusive');
  assert.deepEqual(await checkProductionQueues({ ...bindings, account: previewAccount, token: 'fixture', fetchImpl: async () => {
    assert.fail('The preview account must never be queried');
  } }), { status: 'account_mismatch' });
});

test('candidate config rejects an abbreviated or mismatched revision', () => {
  assert.throws(() => candidateConfig('abcd123'), /trusted candidate SHA/);
  assert.throws(() => candidateConfig('0'.repeat(40)), /trusted candidate SHA/);
});

// D10225 (#10225): the consumer-attached reading. Row shapes follow what wrangler 4.166.0 reads
// from the same list endpoint (`queue.consumers[]` with type, script or service, dead_letter_queue
// and settings.max_retries, in `updateQueueConsumers` and `resolveWorkerConsumerByName`).
const SCRIPT = 'studioos';
const CONSUMERS = [
  { queue: 'prod-jobs', deadLetterQueue: 'prod-dlq', maxRetries: 3 },
  { queue: 'prod-dlq', deadLetterQueue: null, maxRetries: 5 },
];
const worker = (over = {}) => ({ type: 'worker', script: SCRIPT, consumer_id: 'c1', settings: { max_retries: 3 }, ...over });

function rows(consumersByQueue, pages = [['prod-jobs', 'prod-dlq']]) {
  return async url => {
    const page = Number(url.searchParams.get('page'));
    return Response.json({ success: true, result_info: { page, total_pages: pages.length },
      result: pages[page - 1].map(queue_name => ({ queue_name, ...(queue_name in consumersByQueue ? { consumers: consumersByQueue[queue_name] } : {}) })) });
  };
}
const healthy = () => ({
  'prod-jobs': [worker({ dead_letter_queue: 'prod-dlq' })],
  'prod-dlq': [worker({ consumer_id: 'c2', settings: { max_retries: 5 } })],
});
const check = (fetchImpl, afterPublish) => checkProductionQueues({ names: ['prod-dlq', 'prod-jobs'], account, token: 'fixture',
  consumers: CONSUMERS, script: SCRIPT, afterPublish, fetchImpl });

test('after publication, a consumed queue with no consumer is consumer_missing, naming that queue', async () => {
  const listed = { ...healthy(), 'prod-jobs': [] };
  assert.deepEqual(await check(rows(listed), true), { status: 'consumer_missing', consumers: [{ queue: 'prod-jobs', state: 'not_attached' }] });
});

test('before publication the same reading is evidence only: the deploy attaches the consumer itself', async () => {
  const listed = { ...healthy(), 'prod-jobs': [] };
  assert.deepEqual(await check(rows(listed), false), { status: 'verified', required: ['prod-dlq', 'prod-jobs'],
    consumers: [{ queue: 'prod-jobs', state: 'not_attached' }, { queue: 'prod-dlq', state: 'attached' }] });
});

test('after publication, an attached consumer with the configured dead letter and retries verifies, across pages', async () => {
  assert.deepEqual(await check(rows(healthy(), [['prod-jobs'], ['prod-dlq']]), true), { status: 'verified', required: ['prod-dlq', 'prod-jobs'],
    consumers: [{ queue: 'prod-jobs', state: 'attached' }, { queue: 'prod-dlq', state: 'attached' }] });
});

test('each way a consumer can differ from the config has its own state, and fails after publication', async () => {
  const cases = [
    ['other_consumer', [worker({ script: 'someone-else', dead_letter_queue: 'prod-dlq' })]],
    ['other_consumer', [{ type: 'http_pull', consumer_id: 'p1', settings: {} }]],
    ['dead_letter_differs', [worker()]],
    ['dead_letter_differs', [worker({ dead_letter_queue: 'prod-other-dlq' })]],
    ['retries_differ', [worker({ dead_letter_queue: 'prod-dlq', settings: { max_retries: 10 } })]],
    // The config names max_retries, and wrangler sends it: a consumer showing none does not carry it.
    ['retries_differ', [worker({ dead_letter_queue: 'prod-dlq', settings: {} })]],
    ['retries_differ', [{ type: 'worker', script: SCRIPT, consumer_id: 'c1', dead_letter_queue: 'prod-dlq' }]],
    // This Worker attached as configured, beside a consumer that would take some of its messages.
    ['shared', [worker({ dead_letter_queue: 'prod-dlq' }), worker({ script: 'someone-else', consumer_id: 'c9', dead_letter_queue: 'prod-dlq' })]],
    ['shared', [worker({ dead_letter_queue: 'prod-dlq' }), { type: 'http_pull', consumer_id: 'p1', settings: {} }]],
  ];
  for (const [state, consumers] of cases) {
    const result = await check(rows({ ...healthy(), 'prod-jobs': consumers }), true);
    assert.deepEqual(result, { status: 'consumer_missing', consumers: [{ queue: 'prod-jobs', state }] }, state);
  }
  // A consumer bound through its service name is the same Worker.
  assert.equal(consumerState({ consumers: [{ type: 'worker', service: SCRIPT, dead_letter_queue: 'prod-dlq', settings: { max_retries: 3 } }] }, { script: SCRIPT, ...CONSUMERS[0] }), 'attached');
});

test('a row whose consumers cannot be read is inconclusive after publication, never verified', async () => {
  const unread = healthy();
  delete unread['prod-jobs'];
  assert.deepEqual(await check(rows(unread), true), { status: 'inconclusive', consumers: [{ queue: 'prod-jobs', state: 'unreadable' }, { queue: 'prod-dlq', state: 'attached' }] });
  assert.equal((await check(rows(unread), false)).status, 'verified');
  // Two consumers for this Worker on one queue: which one carries the settings cannot be told.
  const twice = { ...healthy(), 'prod-jobs': [worker({ dead_letter_queue: 'prod-dlq' }), worker({ consumer_id: 'c3', dead_letter_queue: 'prod-dlq' })] };
  assert.deepEqual(await check(rows(twice), true), { status: 'inconclusive', consumers: [{ queue: 'prod-jobs', state: 'unreadable' }, { queue: 'prod-dlq', state: 'attached' }] });
});

test('a missing queue still stops the release before any consumer is read', async () => {
  assert.deepEqual(await check(rows(healthy(), [['prod-jobs']]), true), { status: 'missing', missing: ['prod-dlq'] });
});

test('the production config resolves to the studioos Worker and its four consumers with their dead letters', () => {
  const real = productionConsumers(fileURLToPath(new URL('../../wrangler.toml', import.meta.url)));
  assert.equal(real.script, 'studioos');
  assert.deepEqual(real.consumers.map(c => [c.queue, c.deadLetterQueue]), [
    ['studioos-job-queue', 'studioos-job-queue-dlq'], ['studioos-job-queue-dlq', null],
    ['studioos-agent-queue', 'studioos-agent-queue-dlq'], ['studioos-agent-queue-dlq', null],
  ]);
  assert.ok(real.consumers.every(c => Number.isInteger(c.maxRetries)), 'every production consumer names its max_retries');
});
