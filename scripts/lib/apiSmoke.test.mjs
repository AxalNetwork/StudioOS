// D10274 (#10274): the live smoke's API verdicts, without a network. The CLI cases are in spaChunks.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { googleConfigVerdict, healthProblem, isPlainObject } from './apiSmoke.mjs';

test('D10274: health is up only at 200 with a JSON object whose status is "ok"', () => {
  assert.equal(healthProblem(200, JSON.stringify({ status: 'ok', app: 'StudioOS API' })), null);
  assert.equal(healthProblem(503, '{"ok":false}'), 'Worker reached, health not ok: HTTP 503');
  assert.equal(healthProblem(503, '{"status":"ok"}'), 'Worker reached, health not ok: HTTP 503', 'the status code decides first');
  assert.equal(healthProblem(200, 'not json'), 'Worker reached, health not ok: body is not JSON');
  for (const body of ['null', 'false', '[]', '"ok"']) {
    assert.equal(healthProblem(200, body), 'Worker reached, health not ok: body is not a JSON object', body);
  }
  assert.equal(healthProblem(200, '{"status":"degraded"}'), 'Worker reached, health not ok: `status` is not "ok"');
  assert.equal(healthProblem(200, '{}'), 'Worker reached, health not ok: `status` is not "ok"');
});

test('D10274: a plain object is an object that is neither null nor an array', () => {
  assert.deepEqual([{}, [], null, 0, 'x', false].map(isPlainObject), [true, false, false, false, false, false]);
});

test('D10274: a 200 Google config that is JSON but not an object is refused before its fields, and never echoed', () => {
  for (const body of ['false', '0', '"x"', 'null', '[]', '[{"configured":true}]']) {
    const verdict = googleConfigVerdict(200, 'application/json', body);
    assert.deepEqual(verdict, { ok: false, problems: ['body is not a JSON object'] }, body);
  }
});

test('D10274: the D722 field rules are unchanged', () => {
  const json = 'application/json; charset=UTF-8';
  const id = '123456789012-abcdefghijklmnop.apps.googleusercontent.com';
  assert.deepEqual(googleConfigVerdict(200, json, '{"configured":false,"popup":false,"client_id":null}'),
    { ok: true, popup: false, configured: false, problems: [] });
  assert.deepEqual(googleConfigVerdict(200, json, JSON.stringify({ configured: true, popup: true, client_id: id })),
    { ok: true, popup: true, configured: true, problems: [] });
  assert.deepEqual(googleConfigVerdict(200, json, '{}').problems,
    ['`configured` is not a boolean', '`popup` is not a boolean', '`client_id` is handed out while `popup` is off']);
  assert.deepEqual(googleConfigVerdict(200, json, JSON.stringify({ configured: false, popup: true, client_id: 'nope' })).problems,
    ['`popup` is on while `configured` is not', '`client_id` is not shaped like a Google web client ID while `popup` is on']);
  const leaked = googleConfigVerdict(200, json, JSON.stringify({ configured: true, popup: false, client_id: id }));
  assert.deepEqual(leaked.problems, ['`client_id` is handed out while `popup` is off']);
  assert.ok(!JSON.stringify(leaked).includes(id), 'the client ID is never echoed');
});

test('D10274: a JSON 404 names the status, not the missing fields; HTML and broken JSON are named', () => {
  assert.deepEqual(googleConfigVerdict(404, 'application/json', '{"detail":"Not found"}').problems, ['HTTP 404 (expected 200)']);
  assert.deepEqual(googleConfigVerdict(200, 'text/html', '<html>').problems, ['Content-Type "text/html" is not JSON', 'body is not JSON']);
  assert.deepEqual(googleConfigVerdict(200, '', '{').problems, ['Content-Type "(none)" is not JSON', 'body is not JSON']);
});
