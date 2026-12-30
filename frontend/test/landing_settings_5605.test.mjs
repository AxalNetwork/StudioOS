import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const deploy = readFileSync(new URL('../../documentation/operations/DEPLOY.md', import.meta.url), 'utf8');
const decision = readFileSync(new URL('../../documentation/architecture/decisions/D5500-p2.md', import.meta.url), 'utf8');
const queue = deploy.split('### 1.2.1 ')[1]?.split('\n### ')[0] ?? '';

// The owner's choice of 2026-12-23 (D5500-p2) replaced D5605 row 4's starting value of 5, and D8060's 90 minutes.
test('the owner’s decision and the deploy runbook agree on build concurrency and the check timeout', () => {
  const setting = queue.match(/^\| Build concurrency \| (\d+) \|$/m)?.[1];
  const approved = decision.match(/^\| `max_entries_to_build` \| (\d+) \|$/m)?.[1];
  assert.ok(setting && approved, 'both documents must state build concurrency');
  assert.equal(setting, approved);
  const timeout = queue.match(/^\| Status check timeout \| (\d+) minutes \|$/m)?.[1];
  const approvedTimeout = decision.match(/^\| `check_response_timeout_minutes` \| (\d+) \|$/m)?.[1];
  assert.ok(timeout && approvedTimeout, 'both documents must state the check timeout');
  assert.equal(timeout, approvedTimeout);
});

test('the deploy runbook records the bypass and concurrency rules', () => {
  assert.match(queue, /no bypass actors/);
  assert.match(queue, /owner\s+edits the ruleset/);
  assert.match(queue, /8–10.*only once the measured\s+per-entry failure rate is \*\*at most 3%\*\* and run wall time is \*\*at most 15 minutes\*\*/);
  assert.match(queue, /\*\*2\*\* only while the queue-stalled alert is open/);
});
