/**
 * D10092 (#10092) — editing and retiring a named region from the client: every
 * change sends the version the editor displayed, a 409 keeps the change and
 * returns the current record for an explicit reapply, a save reads the region
 * back, and the recorder and date read Not recorded when absent. No screen
 * draws these yet (D10092.md: the L69 boards have no edit or retire sheet).
 * The Worker's half is cloudflare-worker/test/region_stale_write_10091.test.ts.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/region_edit_retire_10092.test.mjs
 *
 * Invented fixture values only.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k), clear: () => store.clear(),
};
const { licenceExclusivityApi } = await import('../src/lib/api/licenceExclusivity.js');
const {
  NOT_RECORDED, changedFields, editBody, editForm, reapply, regionRecorder, sendRegionChange,
} = await import('../src/pages/admin/licences/regionChangeModel.js');

const READ = Object.freeze({
  id: 'XQ-NORTH', kind: 'subnational', name: 'Sample North', countries: ['XQ'], parent_region_id: null,
  created_at: '2026-03-04 05:06:07', created_by_name: 'Sample Admin', retired_at: null, fingerprint: 'aaaa1111aaaa1111aaaa1111aaaa1111',
});
const NEWER = Object.freeze({ ...READ, name: 'Sample North (renamed elsewhere)', fingerprint: 'bbbb2222bbbb2222bbbb2222bbbb2222' });

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** Answers each request in turn and records what was sent. */
async function withFetch(answers, run) {
  const seen = [];
  const orig = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    seen.push({ method: init.method || 'GET', path: String(url).replace(/^.*?\/api\//, '/api/'), body: init.body ? JSON.parse(init.body) : null });
    const next = answers.shift();
    if (!next) throw new Error(`unexpected request ${init.method || 'GET'} ${url}`);
    return next();
  };
  try { return { result: await run(), seen }; } finally { globalThis.fetch = orig; }
}

test('the recorder and date come from the read, and either one missing reads Not recorded', () => {
  // Mutations checked: a missing name shown blank; created_at shown with its time; a missing date shown as blank.
  assert.deepEqual(regionRecorder(READ), { by: 'Sample Admin', on: '2026-03-04', text: 'Recorded by Sample Admin · 2026-03-04' });
  assert.deepEqual(regionRecorder({ ...READ, created_by_name: null }), { by: NOT_RECORDED, on: '2026-03-04', text: `Recorded by ${NOT_RECORDED} · 2026-03-04` });
  assert.equal(regionRecorder({ ...READ, created_by_name: '  ' }).by, NOT_RECORDED);
  assert.equal(regionRecorder({ ...READ, created_at: null }).on, NOT_RECORDED);
  assert.equal(regionRecorder(null).text, `Recorded by ${NOT_RECORDED} · ${NOT_RECORDED}`);
});

test('an edit sends only what changed, with a reason; nothing changed or no reason sends nothing', () => {
  // Mutations checked: an unchanged name sent; countries compared unsorted; a missing reason accepted; an empty change accepted.
  const form = { ...editForm(READ), name: 'Sample North (revised)', countries: 'xq', reason: '  Approved rename ' };
  assert.deepEqual(editBody(READ, form), { body: { name: 'Sample North (revised)', reason: 'Approved rename' }, errors: null });
  assert.deepEqual(editBody(READ, { ...editForm(READ), reason: 'No change' }).errors, { form: 'Nothing changed.' });
  assert.ok(editBody(READ, { ...form, reason: '' }).errors.reason);
  assert.equal(editBody(READ, { ...form, reason: '' }).body, null);
  assert.deepEqual(editBody({ ...READ, kind: 'multi_country', countries: ['XQ', 'XR'] }, { ...editForm({ ...READ, kind: 'multi_country', countries: ['XQ', 'XR'] }), countries: 'XR, XQ', parent_region_id: 'xq-all', reason: 'Nest' }).body,
    { parent_region_id: 'XQ-ALL', reason: 'Nest' });
});

test('an edit and a retire send the fingerprint the editor displayed, and a save reads the region back', async () => {
  // Mutations checked: the fingerprint dropped from the client; edit sent as retire; the read-back skipped; the write's answer shown over the read-back.
  const stored = { ...READ, name: 'Sample North (revised)', fingerprint: 'cccc3333cccc3333cccc3333cccc3333' };
  const edit = await withFetch([
    () => json(200, { region: { ...stored, created_by_name: undefined } }),
    () => json(200, { regions: [stored] }),
  ], () => sendRegionChange(licenceExclusivityApi, { action: 'edit', region: READ, body: { name: stored.name, reason: 'Approved rename' } }));
  assert.deepEqual(edit.seen, [
    { method: 'PATCH', path: '/api/admin/territory-regions/XQ-NORTH', body: { name: stored.name, reason: 'Approved rename', expected_fingerprint: READ.fingerprint } },
    { method: 'GET', path: '/api/admin/territory-regions', body: null },
  ]);
  assert.deepEqual(edit.result, { state: 'saved', region: stored, readBack: true });

  const retired = { ...READ, retired_at: '2026-04-01T00:00:00Z', fingerprint: 'dddd4444dddd4444dddd4444dddd4444' };
  const retire = await withFetch([() => json(200, { region: retired }), () => json(400, { error: 'unreadable', message: 'Sample failure' })],
    () => sendRegionChange(licenceExclusivityApi, { action: 'retire', region: READ, body: { reason: 'No longer offered' } }));
  assert.deepEqual(retire.seen[0], { method: 'POST', path: '/api/admin/territory-regions/XQ-NORTH/retire', body: { reason: 'No longer offered', expected_fingerprint: READ.fingerprint } });
  assert.deepEqual(retire.result, { state: 'saved', region: retired, readBack: false }, 'a failed read-back still reports the write, from its own answer');
});

test('a region without a fingerprint is never sent', async () => {
  // Mutation checked: the local fingerprint guard removed → a PATCH goes out.
  const { result, seen } = await withFetch([], () => sendRegionChange(licenceExclusivityApi, { action: 'edit', region: { ...READ, fingerprint: undefined }, body: { name: 'X', reason: 'Y' } }));
  assert.deepEqual(seen, []);
  assert.equal(result.state, 'failed');
  assert.equal(result.code, 'region_fingerprint_required');
});

test('a 409 is a recoverable conflict: the current record, what moved, the change kept, and an explicit reapply on the newer version', async () => {
  // Mutations checked: the current record not read from the refusal; the pending change dropped; the reapply sent on the old fingerprint;
  // the reapply sending fields the editor did not change; a 409 treated as a plain failure.
  const body = { name: 'Sample North by second editor', reason: 'Second editor' };
  const stale = await withFetch([() => json(409, { error: 'region_stale', message: 'This region changed since you opened it.', region: NEWER })],
    () => sendRegionChange(licenceExclusivityApi, { action: 'edit', region: READ, body }));
  assert.equal(stale.seen.length, 1, 'a conflict writes nothing more and reads nothing on its own');
  const conflict = stale.result;
  assert.equal(conflict.state, 'conflict');
  assert.equal(conflict.code, 'region_stale');
  assert.deepEqual(conflict.current, NEWER);
  assert.deepEqual(conflict.pending, { action: 'edit', body });
  assert.deepEqual(conflict.changes, [{ field: 'name', read: READ.name, current: NEWER.name }]);

  const { change, why } = reapply(conflict);
  assert.equal(why, null);
  assert.deepEqual(change, { action: 'edit', region: NEWER, body });
  const stored = { ...NEWER, name: body.name, fingerprint: 'eeee5555eeee5555eeee5555eeee5555' };
  const again = await withFetch([() => json(200, { region: stored }), () => json(200, { regions: [stored] })],
    () => sendRegionChange(licenceExclusivityApi, change));
  assert.equal(again.seen[0].body.expected_fingerprint, NEWER.fingerprint, 'the reapply names the version it was shown');
  assert.equal(again.result.state, 'saved');
});

test('a retire refused 409 keeps the retire for reapply; a region retired meanwhile cannot be reapplied; a 409 without a record asks for a read', async () => {
  // Mutations checked: a retired current record offered for reapply; a missing record treated as reapplyable; another region's record taken as current.
  const stale = await withFetch([() => json(409, { error: 'region_stale', message: 'Changed.', region: NEWER })],
    () => sendRegionChange(licenceExclusivityApi, { action: 'retire', region: READ, body: { reason: 'No longer offered' } }));
  assert.deepEqual(reapply(stale.result).change, { action: 'retire', region: NEWER, body: { reason: 'No longer offered' } });

  const gone = { ...NEWER, retired_at: '2026-05-01T00:00:00Z' };
  const late = await withFetch([() => json(409, { error: 'region_stale', message: 'Changed.', region: gone })],
    () => sendRegionChange(licenceExclusivityApi, { action: 'edit', region: READ, body: { name: 'Late', reason: 'Late' } }));
  assert.deepEqual(late.result.changes.map((c) => c.field), ['name', 'retired_at']);
  assert.equal(reapply(late.result).change, null);
  assert.match(reapply(late.result).why, /retired/);

  const bare = await withFetch([() => json(409, { error: 'region_retired', message: 'This region is already retired.' })],
    () => sendRegionChange(licenceExclusivityApi, { action: 'retire', region: READ, body: { reason: 'Again' } }));
  assert.equal(bare.result.state, 'conflict');
  assert.equal(bare.result.current, null);
  assert.equal(reapply(bare.result).change, null);

  const other = await withFetch([() => json(409, { error: 'region_changed', message: 'Changed.', region: { ...NEWER, id: 'XQ-SOUTH' } })],
    () => sendRegionChange(licenceExclusivityApi, { action: 'edit', region: READ, body: { name: 'N', reason: 'R' } }));
  assert.equal(other.result.current, null, 'a record for another region is never shown as this one');
});

test('field errors keep the form, a refusal and other failures say so, and none is a conflict', async () => {
  // Mutations checked: 400 fields dropped; 403 read as failed; a 400 without fields read as invalid.
  const invalid = await withFetch([() => json(400, { error: 'invalid_region', message: 'The region has fields to fix.', fields: { name: 'is 1 to 120 characters' } })],
    () => sendRegionChange(licenceExclusivityApi, { action: 'edit', region: READ, body: { name: 'x'.repeat(121), reason: 'R' } }));
  assert.deepEqual([invalid.result.state, invalid.result.fields], ['invalid', { name: 'is 1 to 120 characters' }]);
  const refused = await withFetch([() => json(403, { error: 'write_bar_required', message: 'Sign in again with your authenticator.' })],
    () => sendRegionChange(licenceExclusivityApi, { action: 'retire', region: READ, body: { reason: 'R' } }));
  assert.equal(refused.result.state, 'refused');
  const failed = await withFetch([() => json(400, { error: 'reason_required', message: 'Give a reason.' })],
    () => sendRegionChange(licenceExclusivityApi, { action: 'retire', region: READ, body: { reason: '' } }));
  assert.deepEqual([failed.result.state, failed.result.code, failed.result.message], ['failed', 'reason_required', 'Give a reason.']);
});

test('changedFields compares countries as a set', () => {
  assert.deepEqual(changedFields({ ...READ, countries: ['XR', 'XQ'] }, { ...READ, countries: ['XQ', 'XR'] }), []);
  assert.deepEqual(changedFields(READ, { ...READ, parent_region_id: 'XQ-ALL' }), [{ field: 'parent_region_id', read: null, current: 'XQ-ALL' }]);
});
