/**
 * D9795 (#9795): History › Changes names each share class and currency change, and the client reaches the Worker's
 * class routes (the precondition on edit, Remove). Pure over `historyModel.js` and the client module's source.
 *
 * Run: node --import ./frontend/test/_deck-loader.mjs --test frontend/test/captable_class_history_9795.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { changeRow } from '../src/pages/raise/captable/historyModel.js';

const row = (action, details, user_name = 'Ada Owner') => ({ at: '2026-12-04 10:00:00', activity: { action, details, user_name } });

test('each class and currency change reads as a sentence about what happened', () => {
  assert.equal(changeRow(row('captable.class.created', { kind: 'preferred' })).text, 'Ada Owner added a preferred share class');
  assert.equal(changeRow(row('captable.class.created', { kind: 'option_pool' })).text, 'Ada Owner added an option pool share class');
  assert.equal(changeRow(row('captable.class.updated', { fields: ['name', 'liquidation_multiple_bps'] })).text,
    'Ada Owner edited a share class (name, liquidation preference)');
  assert.equal(changeRow(row('captable.class.removed', { kind: 'common', name: 'Old common' })).text, 'Ada Owner removed a common share class');
  assert.equal(changeRow(row('captable.class.removed', { kind: 'option_pool' })).text, 'Ada Owner removed an option pool share class');
  assert.equal(changeRow(row('captable.currency.set', { currency: 'EUR' })).text, 'Ada Owner set the record’s currency to EUR');
});

test('a detail it cannot read gives the plain sentence, never a code or "undefined"', () => {
  assert.equal(changeRow(row('captable.class.created', {})).text, 'Ada Owner added a share class');
  assert.equal(changeRow(row('captable.class.updated', { fields: [] })).text, 'Ada Owner edited a share class');
  assert.equal(changeRow(row('captable.class.removed', { kind: 'mystery' })).text, 'Ada Owner removed a share class');
  assert.equal(changeRow(row('captable.currency.set', { currency: 'eur<' })).text, 'Ada Owner set the record’s currency');
  assert.equal(changeRow(row('captable.class.removed', null, '')).text, 'A member removed a share class');
});

test('the client sends the edit precondition through and removes a class with DELETE', () => {
  const src = readFileSync(new URL('../src/lib/api/capTableRecord.js', import.meta.url), 'utf8');
  assert.match(src, /removeClass: \(projectId, uid, reason\) => request\(`\$\{base\(projectId\)\}\/classes\/\$\{encodeURIComponent\(uid\)\}`, \{\s*method: 'DELETE'/);
  assert.match(src, /updateClass: \(projectId, uid, body\) => request\(`\$\{base\(projectId\)\}\/classes\/\$\{encodeURIComponent\(uid\)\}`, \{\s*method: 'PATCH',\s*body: JSON\.stringify\(body \|\| \{\}\)/);
});
