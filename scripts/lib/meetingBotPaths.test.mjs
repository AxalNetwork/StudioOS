/**
 * #10278 — the site-Worker files the meeting-bot Worker imports are watched by both of its workflows: the PR image
 * check (`meeting-bot-image.yml`, `pull_request.paths`) and the deploy on push (`meeting-bot-deploy.yml`,
 * `push.paths`). The import walk is the source of truth, so a new shared import fails here until both lists carry it.
 *
 *   node --test scripts/lib/meetingBotPaths.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEPLOY_WORKFLOW, IMAGE_WORKFLOW, filterPaths, ghGlob, importClosure, importsOf, matchesFilter, pathGaps, sharedFiles,
} from './meetingBotPaths.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const deployText = read(DEPLOY_WORKFLOW);
const imageText = read(IMAGE_WORKFLOW);
const lists = (deploy, image) => ({ deploy: filterPaths(deploy, 'push'), image: filterPaths(image, 'pull_request') });

test('the bot Worker reaches the site-Worker files it shares, and every import resolves', () => {
  const { shared, missing } = sharedFiles(ROOT);
  assert.deepEqual(missing, []);
  for (const f of [
    'cloudflare-worker/src/services/meetingBotRuntime.ts', // container.ts, value import
    'cloudflare-worker/src/services/meetingBotStartup.ts', // container.ts, value import (host timeouts, runtime version)
    'cloudflare-worker/src/util/doNamespace.ts', // meetingBotRuntime.ts, value import
    'cloudflare-worker/src/types.ts', // container.ts, type only
  ]) assert.ok(shared.includes(f), `${f} is no longer reached from the bot entry; update this test and both workflows`);
  assert.ok(shared.every((f) => f.startsWith('cloudflare-worker/src/')), shared.join(', '));
});

test('every shared file is matched by both the deploy filter and the image filter', () => {
  const { shared } = sharedFiles(ROOT);
  assert.deepEqual(pathGaps(shared, lists(deployText, imageText)), []);
});

test('on the lists before #10278 the walk names the gaps the issue found', () => {
  const { shared } = sharedFiles(ROOT);
  const drop = (text, files) => text.split('\n').filter((l) => !files.some((f) => l.includes(`'${f}'`))).join('\n');
  const before = lists(
    drop(deployText, ['cloudflare-worker/src/services/meetingBotStartup.ts', 'cloudflare-worker/src/services/meetingBots.ts']),
    drop(imageText, ['cloudflare-worker/src/util/doNamespace.ts', 'cloudflare-worker/src/types.ts']),
  );
  assert.deepEqual(pathGaps(shared, before), [
    `cloudflare-worker/src/services/meetingBotStartup.ts is not matched by the deploy filter (${DEPLOY_WORKFLOW} push.paths)`,
    `cloudflare-worker/src/services/meetingBots.ts is not matched by the deploy filter (${DEPLOY_WORKFLOW} push.paths)`,
    `cloudflare-worker/src/types.ts is not matched by the image filter (${IMAGE_WORKFLOW} pull_request.paths)`,
    `cloudflare-worker/src/util/doNamespace.ts is not matched by the image filter (${IMAGE_WORKFLOW} pull_request.paths)`,
  ]);
});

test('test-only paths stay in the PR check: a push touching only a bot test does not deploy', () => {
  const { deploy, image } = lists(deployText, imageText);
  assert.equal(matchesFilter(deploy, ['cloudflare-worker/test/meeting_bot_x.test.ts']), false);
  assert.equal(matchesFilter(deploy, ['scripts/build-meeting-bot-image.mjs']), false);
  assert.equal(matchesFilter(image, ['cloudflare-worker/test/meeting_bot_x.test.ts']), true);
  assert.equal(matchesFilter(deploy, ['cloudflare-worker/src/services/meetingBotStartup.ts', 'frontend/src/App.jsx']), true);
  assert.equal(matchesFilter(deploy, ['frontend/src/App.jsx']), false);
});

test('the deploy job keeps its owner gate and the production environment', () => {
  assert.match(deployText, /if: .*vars\.MEETING_BOT_DEPLOY_ENABLED == 'true'/);
  assert.match(deployText, /^\s+environment: production\s*$/m);
  assert.match(imageText, /node --test [^\n]*scripts\/lib\/meetingBotPaths\.test\.mjs/, 'the image check runs this test');
});

test('the helpers: GitHub glob rules, the paths reader and the import reader', () => {
  assert.equal(ghGlob('meeting-bot/**').test('meeting-bot/worker/index.ts'), true);
  assert.equal(ghGlob('cloudflare-worker/src/services/meetingBot*').test('cloudflare-worker/src/services/meetingBotStartup.ts'), true);
  assert.equal(ghGlob('cloudflare-worker/src/services/meetingBot*').test('cloudflare-worker/src/services/meetingBots/x.ts'), false, '* stops at /');
  assert.equal(ghGlob('scripts/*meeting-bot*').test('scripts/lib/meetingBotPaths.mjs'), false);
  assert.equal(matchesFilter(['src/**', '!src/skip.ts'], ['src/skip.ts']), false, 'a later ! excludes');
  assert.equal(ghGlob('a.b').test('aXb'), false, 'a dot is literal');
  assert.equal(ghGlob('**/x.ts').test('x.ts'), true, 'a leading double star and slash may match no folder');
  assert.equal(ghGlob('a/**/b').test('a/x/y/b'), true);
  assert.equal(ghGlob('a/?.ts').test('a//.ts'), false, '? stops at /');

  const wf = "name: push and pull_request checks\non:\n  push:\n    branches: [main]\n    paths:\n      # note\n      - 'a/**'\n      - \"b.ts\"\n  pull_request:\n    paths:\n      - 'c/*'\njobs:\n  x:\n    paths:\n      - 'z'\n";
  assert.deepEqual(filterPaths(wf, 'push'), ['a/**', 'b.ts']);
  assert.deepEqual(filterPaths(wf, 'pull_request'), ['c/*']);
  assert.equal(filterPaths(wf, 'schedule'), null);

  assert.deepEqual(importsOf([
    "import type { Env } from '../types';",
    "import { a, type B } from './x';",
    "export { C } from './y';",
    "export type { D } from './z';",
    "import 'hono';",
    "// import { gone } from './commented';",
    "const m = await import('./lazy');",
  ].join('\n')), [
    { spec: '../types', typeOnly: true }, { spec: './x', typeOnly: false }, { spec: './y', typeOnly: false },
    { spec: './z', typeOnly: true }, { spec: './lazy', typeOnly: false },
  ]);
});

test('an import that resolves to no file is reported, so a renamed shared file fails loudly', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mb-paths-'));
  try {
    mkdirSync(join(dir, 'bot'), { recursive: true });
    mkdirSync(join(dir, 'site'), { recursive: true });
    writeFileSync(join(dir, 'bot/index.ts'), "import { a } from '../site/a';\nimport type { T } from '../site/t';\nimport { gone } from '../site/renamed';\n");
    writeFileSync(join(dir, 'site/a.ts'), "import { b } from './b';\n");
    writeFileSync(join(dir, 'site/b.ts'), 'export const b = 1;\n');
    writeFileSync(join(dir, 'site/t.ts'), "import { huge } from './huge';\nexport type T = 1;\n");
    const r = importClosure(dir, 'bot/index.ts');
    assert.deepEqual(r.files, ['bot/index.ts', 'site/a.ts', 'site/b.ts', 'site/t.ts'], 'a type-only import is listed and not followed');
    assert.deepEqual(r.missing, ['bot/index.ts → ../site/renamed']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
