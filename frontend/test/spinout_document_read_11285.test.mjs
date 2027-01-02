/**
 * D11285 (#11285): the spin-out wizard opens the exact text of the IP licence,
 * before its signature is recorded and after. The real component and the real
 * client run here; only `fetch` is a stand-in, and every value is invented. The
 * Worker half is cloudflare-worker/test/legal_document_read_11285.test.ts.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { mountContracts } from './_contracts_dom.mjs';
import SpinoutWizard from '../src/components/SpinoutWizard.jsx';

const TEXT = 'IP LICENCE\n\nSynthetic terms — “exactly” as stored.';
const status = (over = {}) => ({ status: 'pending', ip_draft_doc_id: null, subsidiary: { id: 1, ip_license_doc_id: null, equity_allocation_json: {} }, events: [], ...over });

async function wizard(answers, run) {
  const calls = [], saved = [], before = { fetch: globalThis.fetch, create: URL.createObjectURL, revoke: URL.revokeObjectURL };
  globalThis.fetch = async (url, o = {}) => {
    const path = String(url).replace(/^.*\/api\//, ''), method = o.method || 'GET';
    calls.push({ path, method, body: o.body ? JSON.parse(o.body) : null });
    const a = answers[`${method} ${path}`];
    return (typeof a === 'function' ? a() : a) ?? Response.json({ error: 'not_expected' }, { status: 404 });
  };
  URL.createObjectURL = (blob) => { saved.push(blob); return 'blob:synthetic'; };
  URL.revokeObjectURL = () => {};
  const v = await mountContracts(React.createElement(SpinoutWizard, { deal: { id: 7, name: 'Synthetic venture' }, onClose() {} }));
  // The stand-in document has no link click; a download is one click on an <a>.
  const create = document.createElement;
  document.createElement = (tag) => Object.assign(create.call(document, tag), tag === 'a' ? { click() { saved.name = this.download; }, remove() { this.parentNode?.removeChild(this); } } : {});
  try { await v.flush(); await run({ v, calls, saved, reads: () => calls.filter((c) => c.path.endsWith('/text')).map((c) => c.path) }); }
  finally { await v.unmount(); globalThis.fetch = before.fetch; URL.createObjectURL = before.create; URL.revokeObjectURL = before.revoke; }
}
const STATUS = 'GET legalcap/spinout/status/7', IP = 'POST legalcap/spinout/ip-transfer';
const file = (name = 'ip-license-31-v1.txt') => () => new Response(TEXT, { headers: { 'Content-Type': 'text/plain', 'Content-Disposition': `attachment; filename="${name}"` } });

test('a generated draft can be read and saved before its signature is recorded, and only when asked for', async () => {
  let s = status();
  await wizard({ [STATUS]: () => Response.json(s), [IP]: () => { s = status({ ip_draft_doc_id: 31 }); return Response.json({ ok: true, draft_doc_id: 31 }); }, 'GET legalcap/legal/docs/7/31/text': file() },
    async ({ v, saved, reads }) => {
      assert.doesNotMatch(v.text(), /Read the IP licence draft|Record signature/);
      await v.click('Generate IP licence draft'); await v.flush();
      assert.match(v.text(), /Record signature/);
      assert.deepEqual(reads(), [], 'the text is not fetched until it is asked for');
      await v.click('Read the IP licence draft'); await v.flush();
      assert.deepEqual(reads(), ['legalcap/legal/docs/7/31/text']);
      assert.ok(v.text().includes(TEXT), 'the exact text');
      await v.click('Download as a text file');
      assert.equal(await saved[0].text(), TEXT);
      assert.equal(saved.name, 'ip-license-31-v1.txt');
      await v.click('Hide the document');
      assert.ok(!v.text().includes(TEXT));
    });
});

test('a draft left from an earlier visit is offered again, and its signature names it', async () => {
  let answer = () => Response.json({ error: 'ip_draft_changed', message: 'The draft has changed.' }, { status: 409 });
  let s = status({ ip_draft_doc_id: 31 });
  await wizard({ [STATUS]: () => Response.json(s), [IP]: () => answer() }, async ({ v, calls }) => {
    assert.match(v.text(), /Read the IP licence draft/);
    const input = (p) => v.nodes().find((n) => n.tagName === 'INPUT' && p(v.props(n)));
    const { act } = React;
    await act(async () => v.props(input((p) => /Signed by/.test(p.placeholder || ''))).onChange({ target: { value: 'Synthetic Signer' } }));
    await act(async () => v.props(input((p) => p.type === 'date')).onChange({ target: { value: '2026-11-05' } }));
    s = status({ ip_draft_doc_id: 32 });
    await v.click('Record signature'); await v.flush();
    const sent = () => calls.filter((c) => c.method === 'POST').at(-1).body;
    assert.deepEqual(sent(), { deal_id: 7, signed: { signed_by_name: 'Synthetic Signer', signed_on: '2026-11-05', document_id: 31 } });
    assert.match(v.text(), /The draft has changed\./);
    answer = () => Response.json({ ok: true });
    await v.click('Record signature'); await v.flush();
    assert.equal(sent().signed.document_id, 32, 'the newer draft is the one now offered');
  });
});

test('the signed licence stays readable; a failed read says so and can be tried again', async () => {
  let n = 0;
  const path = 'GET legalcap/legal/docs/7/31/text';
  await wizard({ [STATUS]: () => Response.json(status({ status: 'ip_transferred', subsidiary: { id: 1, ip_license_doc_id: 31, equity_allocation_json: {} } })),
    [path]: () => { n += 1; return n === 1 ? Response.json({ error: 'document_has_no_text', message: 'No text is stored for this document.' }, { status: 404 }) : file()(); } },
  async ({ v }) => {
    await v.click('Read the signed IP licence'); await v.flush();
    assert.match(v.text(), /No text is stored for this document\./);
    await v.click('Try again'); await v.flush();
    assert.ok(v.text().includes(TEXT));
    assert.doesNotMatch(v.text(), /No text is stored/);
  });
});
