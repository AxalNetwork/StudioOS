/**
 * #11103: every place the Worker takes in a file is on record in
 * `scripts/baselines/upload-intake.json`, so a new one cannot arrive unseen.
 * The record says which of them the venture pilot will refuse; it enforces nothing.
 *
 *   1. each route that reads a form, a raw body or base64 has an entry, and each entry still exists;
 *   2. each file that writes to the FILES bucket is a listed route, provider import or writer;
 *   3. each provider import still exists;
 *   4. the entries are complete, and the scan sees each way of reading a file.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

const SRC = new URL('../src/', import.meta.url);
const LEDGER = JSON.parse(readFileSync(new URL('../../scripts/baselines/upload-intake.json', import.meta.url), 'utf8'));
const files = readdirSync(SRC, { recursive: true }).map(String).filter((f) => f.endsWith('.ts')).sort();
const read = (f: string) => readFileSync(new URL(f, SRC), 'utf8');

const READS: [string, RegExp][] = [
  ['form', /\breq\.(formData|parseBody)\(/],
  ['raw', /\breq\.(arrayBuffer|blob|bytes)\(/],
  // The request itself, or its body, handed on: `c.req.raw.body`, `cappedBody(c.req.raw)`, `store(…, c.req.raw)`.
  ['stream', /\breq\.raw\.(body|clone)\b|\b(boundedBotBody|readCappedBody|readFields|body|uploadComputeInput)\(.*\breq\.raw\b/],
  ['base64', /\batob\(|FromDataUri\(|\bbytesFromBase64\(|\bSIGNATURE_DATAURL_PREFIX\.length/],
];
const ROUTE = /\b\w+\.(get|post|put|patch|delete|on|all)\(\s*(?:\[[^\]]*\]\s*,\s*)?['"`]([^'"`]*)/;
const FN = /^(?:export )?(?:async )?function (\w+)|^(?:export )?const (\w+) = (?:[^=]*=> )?(?:async )?\(/;

/** `<handler> <how>` for each handler of a route file that reads a file. */
export function intake(source: string): Set<string> {
  const out = new Set<string>();
  let at = '-';
  for (const line of source.split('\n')) {
    if (/^\s*(\/\/|\*|\/\*|import )/.test(line)) continue;
    const fn = FN.exec(line);
    if (fn) at = `fn ${fn[1] ?? fn[2]}`;
    const route = /^ {4}/.test(line) ? null : ROUTE.exec(line);
    if (route) at = `${route[1].toUpperCase()} ${route[2]}`;
    for (const [how, re] of READS) if (re.test(line)) out.add(`${at} | ${how}`);
  }
  return out;
}

const listed = new Map<string, Set<string>>();
const add = (at: string, key: string) => listed.set(at, (listed.get(at) ?? new Set()).add(key));
for (const e of LEDGER.routes) add(e.at, `${e.handler} | ${e.reads}`);
for (const e of LEDGER.not_uploads) add(e.at, `${e.handler} | ${e.reads ?? 'base64'}`);

test('1. every route that takes in a file is listed, and every listed one exists', () => {
  const missing: string[] = [], stale: string[] = [];
  for (const f of files.filter((x) => x.startsWith('routes/'))) {
    const found = intake(read(f)), known = listed.get(f) ?? new Set();
    for (const k of found) if (!known.has(k)) missing.push(`${f}: ${k}`);
    for (const k of known) if (!found.has(k)) stale.push(`${f}: ${k}`);
  }
  for (const f of listed.keys()) if (!files.includes(f)) stale.push(f);
  assert.deepEqual(missing, [], 'a route takes in a file and scripts/baselines/upload-intake.json does not list it');
  assert.deepEqual(stale, [], 'scripts/baselines/upload-intake.json lists a route that no longer takes in a file');
});

test('2. every file that writes to the FILES bucket is a listed route, import or writer', () => {
  const WRITES = /\bFILES!?\??\.(put|createMultipartUpload)\(|\bput(Backup)?Record(OrThrow)?\(|\bfiles\.put\(|\bbucket\(env\)\.put\(/;
  const known = new Set<string>([...LEDGER.routes, ...LEDGER.provider_files, ...LEDGER.writers].map((e: { at: string }) => e.at));
  const writes = files.filter((f) => WRITES.test(read(f).replace(/^\s*(\/\/|\*).*$/gm, '')));
  assert.deepEqual(writes.filter((f) => !known.has(f)), []);
  assert.deepEqual(LEDGER.writers.map((e: { at: string }) => e.at).filter((f: string) => !writes.includes(f)), []);
});

test('3. every provider import still exists', () => {
  for (const p of LEDGER.provider_files) {
    const s = read(p.at);
    const name = /^(\w+) (\/\S+)$/.exec(p.function);
    assert.ok(name ? s.includes(`.${name[1].toLowerCase()}('${name[2]}'`) : s.includes(`function ${p.function}(`), `${p.at}: ${p.function}`);
  }
});

test('4. each entry says what it is and why, and the scan sees each way of reading a file', () => {
  for (const e of [...LEDGER.routes, ...LEDGER.provider_files]) {
    const at = `${e.at} ${e.handler ?? e.function}`;
    assert.ok(['covered', 'exempt', 'open'].includes(e.class), at);
    assert.ok(['path', 'query', 'record', 'argument', 'body', 'none'].includes(e.venture), at);
    assert.ok(e.why.length > 10, at);
  }
  for (const e of [...LEDGER.not_uploads, ...LEDGER.writers]) assert.ok(e.why.length > 5, e.at);
  const sample = (l: string) => [...intake(`r.post('/x', async (c) => {\n  ${l}\n`)];
  for (const [line, how] of [
    ['const f = await c.req.formData();', 'form'], ['const f = await c.req.parseBody();', 'form'],
    ['const b = await c.req.arrayBuffer();', 'raw'], ['const r = c.req.raw.body?.getReader();', 'stream'],
    ['const b = atob(body.file);', 'base64'], ['await putKycDocumentFromDataUri(c.env, 1, body.file);', 'base64'],
  ]) assert.deepEqual(sample(line), [`POST /x | ${how}`]);
  assert.deepEqual(sample('// c.req.formData() is not used here'), []);
});
