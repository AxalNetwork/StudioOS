/**
 * D9561 (#9561): the immutable Python builder, source/SBOM lock and minimal
 * runtime must agree before an image update reaches the native Docker gate.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = name => readFileSync(new URL(`../../agent-compute/${name}`, import.meta.url), 'utf8');

test('D9561: the pinned Python builder, source provenance and runtime ABI agree', () => {
  const dockerfile = source('Dockerfile');
  const lock = JSON.parse(source('source-lock.json')).python;
  const builder = /^FROM\s+(\S+)\s+AS\s+builder\s*$/im.exec(dockerfile)?.[1];
  assert.equal(builder, lock.builder, 'Update the Dockerfile and Python source/SBOM lock together.');
  const pinned = /^python:(\d+\.\d+\.\d+)(?:-[\w.-]+)?@sha256:[a-f0-9]{64}$/.exec(lock.builder);
  assert.ok(pinned, 'The Python builder requires an explicit patch version and immutable SHA-256 digest.');
  assert.equal(pinned[1], lock.version, 'The source/SBOM version must describe the actual builder.');
  const abi = lock.version.split('.').slice(0, 2).join('.');
  const command = JSON.parse(/^CMD\s+(\[[^\n]+\])\s*$/m.exec(dockerfile)?.[1] ?? 'null');
  assert.equal(command?.[0], `/usr/local/bin/python${abi}`, 'The runtime command must use the locked Python ABI.');
  const copied = [...source('build_runtime.py').matchAll(/\/usr\/local\/(?:lib|bin)\/python(\d+\.\d+)/g)].map(m => m[1]);
  assert.ok(copied.length, 'No explicit Python assembly paths found; review the runtime contract before changing this guard.');
  assert.deepEqual([...new Set(copied)], [abi], 'The copied interpreter and standard library must use the locked Python ABI.');
});
