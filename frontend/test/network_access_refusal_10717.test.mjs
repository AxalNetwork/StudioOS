/** D10717 (#10717): Network access refusals use the console's own sentences, never a raw Worker message. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { grantReadRefusal, writeRefusal } from '../src/pages/introOperator/networkAccessModel.js';

test('a refused grant read maps status and the known detail, and ignores any other sentence', () => {
  assert.equal(grantReadRefusal({ status: 401 }), 'Signed out');
  assert.equal(grantReadRefusal({ status: 403, data: { detail: 'HQ only' } }), 'HQ only');
  assert.equal(grantReadRefusal({ status: 403, data: { detail: 'Admin required' } }), 'Admin required');
  assert.equal(grantReadRefusal({ status: 403, data: { detail: 'Super admin required' } }), 'Super admin required');
  assert.equal(grantReadRefusal({ status: 423, code: 'admin_frozen', data: { detail: 'This admin account is frozen.' } }), 'Super admin required');
  assert.equal(grantReadRefusal({ status: 503, data: { detail: 'Grants unavailable' } }), null);
});

test('a refused grant write maps the code, and a 4xx without a known code stays a generic sentence', () => {
  assert.equal(writeRefusal({ status: 403, code: 'step_up_required' }), 'Confirm it’s you again to change access.');
  assert.equal(writeRefusal({ status: 403, data: { detail: 'TOTP required' } }), 'Sign in with your authenticator to change access.');
  assert.equal(writeRefusal({ status: 404, code: 'grantee_not_hq_admin' }), 'Only an active HQ admin can be named an operator or a reviewer.');
  assert.equal(writeRefusal({ status: 400, code: 'grant_reason_required', data: { detail: 'raw worker words' } }), 'Say why, in up to 500 characters. The reason is kept with the grant.');
  assert.equal(writeRefusal({ status: 409, data: { detail: 'raw worker words' } }), 'Access could not be changed.');
  assert.equal(writeRefusal({ status: 503 }), null);
});

test('the grants client marks a status-less session expiry as 401', () => {
  const src = readFileSync('frontend/src/lib/api/networkAccess.js', 'utf8');
  assert.match(src, /error\?\.message === 'Session expired'/);
  assert.match(src, /error\.status = 401/);
});
