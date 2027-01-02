/**
 * D10422 (#10422): the weekly image scan builds the images with a read-only token and no secrets. Only the job that
 * reads the finished report may write issues, and no pull request starts it.
 *
 * The owner lands the workflow (T2). Until it is on this branch its own case is skipped by name; it runs, with
 * nothing to switch on, from the commit that lands it. The rules are checked on samples before that.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { parse } from 'yaml';

const FILE = new URL('../../.github/workflows/image-scan-main.yml', import.meta.url);

/** Every way the workflow breaks its shape, or an empty list. */
function problems(source) {
  const flow = parse(source), out = [];
  const triggers = typeof flow.on === 'string' ? [flow.on] : Array.isArray(flow.on) ? flow.on : Object.keys(flow.on ?? {});
  if ([...triggers].sort().join() !== 'schedule,workflow_dispatch') out.push(`triggers: ${triggers.join()}`);
  const { 'image-scan': scan, 'image-scan-report': report, ...rest } = flow.jobs ?? {};
  if (!scan || !report || Object.keys(rest).length) out.push('jobs: expected image-scan and image-scan-report');
  const access = (job) => JSON.stringify(Object.entries(job?.permissions ?? flow.permissions ?? { default: 'write' }).sort());
  if (access(scan) !== '[["contents","read"]]') out.push(`scan permissions: ${access(scan)}`);
  if (access(report) !== '[["actions","read"],["contents","read"],["issues","write"]]') out.push(`report permissions: ${access(report)}`);
  // `github.token` and `secrets.*` are the only two ways a job is handed a credential.
  if (/\bsecrets\b|github\s*\.\s*token|toJSON\(\s*github\s*\)/i.test(JSON.stringify([flow.env, scan]))) out.push('scan: holds a credential');
  if (/\bsecrets\b/i.test(JSON.stringify([flow.env, report]))) out.push('report: holds a secret');
  for (const [name, job] of Object.entries({ scan, report })) {
    if (!String(job?.if ?? '').includes("github.ref == 'refs/heads/main'")) out.push(`${name}: not held to main`);
    for (const step of job?.steps ?? []) {
      if (step.uses?.startsWith('actions/checkout@') && step.with?.['persist-credentials'] !== false) out.push(`${name}: checkout keeps the token`);
      if (/docker (push|login)|docker buildx .*--push/.test(step.run ?? '')) out.push(`${name}: publishes`);
    }
  }
  return out;
}

const SAMPLE = `on:
  schedule: [{ cron: '37 5 * * 2' }]
  workflow_dispatch:
permissions: { contents: read }
jobs:
  image-scan:
    if: github.ref == 'refs/heads/main'
    steps:
      - { uses: actions/checkout@x, with: { persist-credentials: false } }
      - run: docker build .
  image-scan-report:
    if: \${{ !cancelled() && github.ref == 'refs/heads/main' }}
    permissions: { contents: read, actions: read, issues: write }
    steps:
      - { run: node x, env: { GITHUB_TOKEN: '\${{ github.token }}' } }
`;

test('the shape rules accept the sample and name each way it can go wrong', () => {
  assert.deepEqual(problems(SAMPLE), []);
  const breaks = [
    ['  workflow_dispatch:\n', '  workflow_dispatch:\n  pull_request:\n', /^triggers/],
    ['  workflow_dispatch:\n', '  workflow_dispatch:\n  pull_request_target:\n', /^triggers/],
    ['  image-scan:\n', '  image-scan:\n    permissions: { contents: read, issues: write }\n', /^scan permissions/],
    ['permissions: { contents: read }\n', '', /^scan permissions/],
    ['      - run: docker build .\n', "      - { run: docker build ., env: { K: '${{ secrets.K }}' } }\n", /^scan: holds/],
    ['      - run: docker build .\n', "      - { run: docker build ., env: { K: '${{ github.token }}' } }\n", /^scan: holds/],
    ['jobs:\n', "env: { K: '${{ secrets.K }}' }\njobs:\n", /^scan: holds/],
    ['      - run: docker build .\n', '      - run: docker push x\n', /^scan: publishes/],
    ['persist-credentials: false', 'persist-credentials: true', /^scan: checkout/],
    ["    if: github.ref == 'refs/heads/main'\n", '', /^scan: not held/],
    ['issues: write', 'issues: write, packages: write', /^report permissions/],
    ['${{ github.token }}', '${{ secrets.PAT }}', /^report: holds/],
    ['  image-scan:\n', '  extra: { steps: [] }\n  image-scan:\n', /^jobs/],
  ];
  for (const [from, to, expected] of breaks) {
    assert.ok(SAMPLE.includes(from), from);
    assert.match(problems(SAMPLE.replace(from, to))[0] ?? 'accepted', expected, to);
  }
});

test('the weekly image scan keeps its shape', { skip: existsSync(FILE) ? false : 'the workflow is the owner\'s to land (T2, #10422)' }, () => {
  const source = readFileSync(FILE, 'utf8');
  assert.deepEqual(problems(source), []);
  // The images the command expects are the ones the workflow builds, each under the artifact name it reads.
  assert.deepEqual(parse(source).jobs['image-scan'].strategy.matrix.target, ['meeting-bot', 'agent-compute']);
  assert.match(source, /name: image-scan-\$\{\{ matrix\.target \}\}/);
  assert.match(source, /node scripts\/image-scan-alert\.mjs/);
});
