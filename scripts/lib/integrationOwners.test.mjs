/**
 * D5580 part 10: `integrationOwners.mjs` and the checked-in map: every entry is
 * a tracked top folder and a standard slot, and an unreadable map says so.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { integrationOwners, parseOwners } from './integrationOwners.mjs';

test('the checked-in map names only tracked top folders and standard slots', () => {
  const root = new URL('../../', import.meta.url);
  const folders = parseOwners(readFileSync(new URL('scripts/integration-owners.json', root), 'utf8'));
  const tracked = new Set(execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0').filter(p => p.includes('/')).map(p => p.split('/')[0]));
  for (const folder of Object.keys(folders)) assert.ok(tracked.has(folder), `${folder} is not a top folder`);
});

test('an entry is a top folder and a slot from S01 to S39; anything else is refused', () => {
  const map = folders => JSON.stringify({ folders });
  assert.deepEqual(parseOwners(map({ scripts: 'S24', '.github': 'S01', 'merge-control': 'S39' })), { scripts: 'S24', '.github': 'S01', 'merge-control': 'S39' });
  assert.deepEqual(parseOwners(map({})), {});
  for (const slot of ['S00', 'S40', 's24', 'slot:S24', 'chatgptpro', '', null, 24]) assert.throws(() => parseOwners(map({ scripts: slot })), /not a standard slot/, String(slot));
  for (const folder of ['scripts/lib', '', '/scripts', 'a b']) assert.throws(() => parseOwners(map({ [folder]: 'S24' })), /not a top folder/, folder);
  for (const text of ['{}', 'null', '{"folders":[]}', '{"folders":null}']) assert.throws(() => parseOwners(text), /no folders/, text);
});

test('an unreadable map is unreadable, never an empty one', () => {
  assert.deepEqual(integrationOwners(() => '{"folders":{"scripts":"S24"}}'), { status: 'read', folders: { scripts: 'S24' } });
  for (const read of [() => 'broken', () => '{"folders":{"scripts":"S99"}}', () => { throw new Error('/a/path'); }]) {
    assert.deepEqual(integrationOwners(read), { status: 'unreadable', reason: 'the integration-owner map could not be read', folders: {} });
  }
});
