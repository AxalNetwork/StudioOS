/**
 * D5532 part 2 (#5532): the production Worker never uploads source maps.
 *
 * Through Wrangler 4.169, maps load whenever `upload_source_maps` is unset;
 * only an explicit `false` skips them. Wrangler 4.173 loads them when the key
 * is unset and Workers Observability is on, which this Worker enables, and
 * still skips them for an explicit `false`. Cloudflare refuses a publish
 * whose maps exceed 15 MiB gzipped (code 10021), and every publish from
 * 2026-11-13 failed that way. This pins the key at the top level (which
 * `--env production` inherits) and forbids any section turning it back on.
 *
 *   node --test cloudflare-worker/test/worker_source_maps_5532.test.mjs
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';

const toml = readFileSync(resolve(import.meta.dirname, '../../wrangler.toml'), 'utf8');
const lines = toml.split(/\r?\n/);
const firstTable = lines.findIndex((line) => /^\s*\[/.test(line));
const keyLines = lines.map((line, i) => ({ line: line.trim(), i })).filter(({ line }) => /^upload_source_maps\s*=/.test(line));

test('D5532: upload_source_maps = false is a top-level key, above the first table', () => {
  const top = keyLines.filter(({ i }) => i < firstTable);
  assert.deepEqual(top.map(({ line }) => line), ['upload_source_maps = false']);
});

test('D5532: no section of wrangler.toml turns source-map upload back on', () => {
  assert.deepEqual(keyLines.filter(({ line }) => !/^upload_source_maps\s*=\s*false\b/.test(line)).map(({ line, i }) => `${i + 1}: ${line}`), []);
  assert.doesNotMatch(readFileSync(resolve(import.meta.dirname, '../../.github/workflows/cloudflare-worker-deploy.yml'), 'utf8'), /--upload-source-maps/);
});

test('D5532: the installed Wrangler skips source maps only for an explicit false', () => {
  // The behaviour this config depends on, read from the pinned Wrangler itself.
  const cli = readFileSync(resolve(import.meta.dirname, '../node_modules/wrangler/wrangler-dist/cli.js'), 'utf8');
  assert.match(cli, /uploadSourceMaps:\s*config\d*\.upload_source_maps,/);
  const maps = { fixture: 'maps' };
  // Wrangler 4.166–4.169: only an explicit false skips the load.
  const legacy = cli.match(/(?:const sourceMaps =|sourceMaps:)\s*(uploadSourceMaps === false \? void 0 : loadSourceMaps)\(/);
  if (legacy) {
    for (const uploadSourceMaps of [false, undefined, true, null, 0, '']) {
      let calls = 0;
      const actual = runInNewContext(`${legacy[1]}()`, {
        uploadSourceMaps,
        loadSourceMaps: () => { calls++; return maps; },
      });
      assert.equal(calls, uploadSourceMaps === false ? 0 : 1);
      assert.equal(actual, uploadSourceMaps === false ? undefined : maps);
    }
    return;
  }
  // Wrangler 4.173: explicit false still skips; an unset key follows observability.
  const decision = cli.match(/function shouldUploadSourceMaps\(uploadSourceMaps, observability\) \{\s*return uploadSourceMaps \?\? isObservabilityEnabled\(observability\);\s*\}/);
  const observabilityFn = cli.match(/function isObservabilityEnabled\(observability\) \{\s*return [^}]+\}/);
  assert.ok(decision, 'installed Wrangler must retain the explicit-false source-map guard');
  assert.ok(observabilityFn, 'installed Wrangler must retain the observability source-map default');
  assert.match(cli, /sourceMaps:\s*shouldUploadSourceMaps\(uploadSourceMaps, observability\) \? loadSourceMaps\(/);
  const enabled = { enabled: true };
  for (const uploadSourceMaps of [false, undefined, true]) {
    let calls = 0;
    const actual = runInNewContext(
      `${observabilityFn[0]}\n${decision[0]}\nshouldUploadSourceMaps(uploadSourceMaps, observability) ? loadSourceMaps() : undefined`,
      {
        uploadSourceMaps,
        observability: enabled,
        loadSourceMaps: () => { calls++; return maps; },
      },
    );
    const loads = uploadSourceMaps !== false;
    assert.equal(calls, loads ? 1 : 0);
    assert.equal(actual, loads ? maps : undefined);
  }
});
