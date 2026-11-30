/**
 * D4570-p11 (#4570) — the 83(b) page offers a write control only to someone the Worker lets write.
 *
 * WHAT THIS PINS.
 *   - The owner's answer of 2026-11-29: Operating Partners read every 83(b) tracker (D6038) but change none.
 *     The Worker admits a tracker write from its own founder or an admin (`canWriteAny` in legal_83b.ts), and a
 *     create from an admin or the founder who owns the venture. `canWriteTracker` and `canCreateTracker` mirror
 *     that, and are run here for real.
 *   - Every write control on the page (upload proof, mark filed / edit filing record, confirm delivery, the two
 *     "Record date" buttons, the create flow) sits behind those two answers; a viewer who may not write sees
 *     "Read only" and keeps the election download.
 *
 * WHY SOURCE TEXT for the second part. The page loads in a `useEffect`, which `renderToStaticMarkup` never runs
 * (frontend/test/README.md), so the gating is read from the JSX with comments removed.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const read = (p) => readFileSync(resolve(process.cwd(), p), 'utf8');
const PAGE = read('frontend/src/pages/SpinoutLab83bPage.jsx');
const WORKER = read('cloudflare-worker/src/routes/legal_83b.ts');
const code = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/[^\n]*/g, '$1');

const FOUNDER = { id: 10, role: 'founder', founder_id: 102 };
const OTHER_FOUNDER = { id: 11, role: 'founder', founder_id: 103 };
const PARTNER = { id: 5, role: 'partner', founder_id: null, licences: ['partner'] };
const ADMIN = { id: 1, role: 'admin', founder_id: null };
const TRACKER = { id: 501, user_id: 10, project_id: 20 };
const PROJECT = { id: 20, founder_id: 102 };

test('only the tracker\'s founder or an admin may change a tracker; a partner and another founder may not', async () => {
  const { canWriteTracker } = await import('../src/pages/SpinoutLab83bPage.jsx');
  assert.equal(canWriteTracker(FOUNDER, TRACKER), true);
  assert.equal(canWriteTracker(ADMIN, TRACKER), true);
  assert.equal(canWriteTracker(PARTNER, TRACKER), false, 'an Operating Partner reads but never writes (D4570-p11)');
  assert.equal(canWriteTracker(OTHER_FOUNDER, TRACKER), false);
  assert.equal(canWriteTracker({ ...FOUNDER, id: '10' }, { ...TRACKER, user_id: 10 }), true, 'ids compare as numbers');
  assert.equal(canWriteTracker(null, TRACKER), false);
  assert.equal(canWriteTracker(FOUNDER, null), false);
  assert.equal(canWriteTracker(FOUNDER, { ...TRACKER, user_id: null }), false);
});

test('only the venture\'s founder or an admin may start a tracker; a partner and another founder may not', async () => {
  const { canCreateTracker } = await import('../src/pages/SpinoutLab83bPage.jsx');
  assert.equal(canCreateTracker(FOUNDER, PROJECT), true);
  assert.equal(canCreateTracker(ADMIN, PROJECT), true);
  assert.equal(canCreateTracker(PARTNER, PROJECT), false);
  assert.equal(canCreateTracker(OTHER_FOUNDER, PROJECT), false);
  assert.equal(canCreateTracker(FOUNDER, null), false);
  assert.equal(canCreateTracker(FOUNDER, { id: 20, founder_id: null }), false);
});

test('the page mirrors the Worker\'s rule: admin is the only role that writes another person\'s tracker', () => {
  assert.match(code(WORKER), /function canWriteAny\(user: User\): boolean \{\s*return user\.role === 'admin';\s*\}/,
    'the Worker admits only an admin beyond the owner; if this changes, change canWriteTracker with it');
});

test('every write control sits behind mayWrite or mayCreate; a read-only viewer keeps the download', () => {
  const src = code(PAGE);
  assert.match(src, /const mayWrite = canWriteTracker\(user, tracker\);/);
  assert.match(src, /const mayCreate = canCreateTracker\(user, project\);/);
  assert.match(src, /const canCreate = Boolean\(project && [^\n]*&& mayCreate\);/, 'the create button is disabled without mayCreate');

  // The read-only bar: a note and the download, and no write control.
  const ro = src.slice(src.indexOf('{tracker && !mayWrite && ('), src.indexOf('{tracker && mayWrite && ('));
  assert.ok(ro.length > 0, 'a read-only header exists before the writable one');
  assert.match(ro, /data-testid="text-83b-read-only"/);
  assert.match(ro, /data-testid="button-download-election"/);
  for (const id of ['input-upload-proof', 'button-mark-filed', 'button-confirm-delivery'])
    assert.doesNotMatch(ro, new RegExp(id), `${id} is not offered read-only`);

  // The writable bar holds the write controls, and each appears only there.
  const rw = src.slice(src.indexOf('{tracker && mayWrite && ('));
  for (const id of ['input-upload-proof', 'button-mark-filed', 'button-confirm-delivery']) {
    assert.equal(src.split(`data-testid="${id}"`).length - 1, 1, `${id} appears once`);
    assert.match(rw, new RegExp(`data-testid="${id}"`));
  }

  // The two "Record date" buttons fall back to text for a read-only viewer.
  assert.match(src, /tracker\.company_ack_at \? fmtDate\(tracker\.company_ack_at\) : !mayWrite \? 'Not recorded' : \(/);
  assert.match(src, /tracker\.tax_return_copy_at \? fmtDate\(tracker\.tax_return_copy_at\) : !mayWrite \? 'Not recorded' : \(/);

  // The create flow is replaced, not merely disabled, when a project exists but the viewer may not create.
  assert.match(src, /\{project && !mayCreate \? \(\s*<p data-testid="text-83b-create-read-only"/);
});
