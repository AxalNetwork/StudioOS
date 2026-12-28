/**
 * D7831 (#7831): the client of the Companies selection export. It sends the selection with the headers `request()`
 * sends (a POST without the CSRF header is refused under cookie sign-in), answers the file with what the Worker's
 * headers state, and turns a refusal into the Worker's sentence with no file.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/research_company_export_client_7831.test.mjs
 */
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';

const kept = { fetch: globalThis.fetch, document: globalThis.document, localStorage: globalThis.localStorage };
const store = new Map([['token', 'sample-token']]);
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };
globalThis.document = { cookie: 'studioos_csrf=sample-csrf' };
const { researchCompanyExportApi } = await import('../src/lib/api/researchCompanyExport.js');

afterEach(() => { globalThis.fetch = kept.fetch; });

test('selection: posts the uids and answers the file with its stated scope, counts and date', async () => {
  let sent;
  globalThis.fetch = async (url, init) => {
    sent = { url, init };
    return new Response('Record uid\r\nco-a', { headers: {
      'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="companies-selection-1-companies-2026-12-23.csv"',
      'X-Export-Scope': 'selection', 'X-Export-Criteria': 'record uids: 3 named', 'X-Export-Total': '3', 'X-Export-Rows': '1',
      'X-Export-Omitted': '{"withdrawn":1,"missing":1}', 'X-Export-Date': '2026-12-23',
    } });
  };
  const signal = new AbortController().signal;
  const { blob, ...stated } = await researchCompanyExportApi.selection(['co-a', 'co-b', 'co-c'], { signal });
  assert.equal(sent.url, '/api/research/company-export');
  assert.equal(sent.init.method, 'POST');
  assert.equal(sent.init.credentials, 'include');
  assert.equal(sent.init.signal, signal);
  assert.equal(sent.init.headers['Content-Type'], 'application/json');
  assert.equal(sent.init.headers.Authorization, 'Bearer sample-token');
  assert.equal(sent.init.headers['X-CSRF-Token'], 'sample-csrf');
  assert.deepEqual(JSON.parse(sent.init.body), { scope: 'selection', uids: ['co-a', 'co-b', 'co-c'] });
  assert.equal(await blob.text(), 'Record uid\r\nco-a');
  assert.deepEqual(stated, {
    filename: 'companies-selection-1-companies-2026-12-23.csv', scope: 'selection', criteria: 'record uids: 3 named',
    total: 3, rows: 1, omitted: { withdrawn: 1, missing: 1 }, date: '2026-12-23',
  });
});

test('selection: a refusal throws the Worker’s sentence, code and status, and there is no file', async () => {
  const message = '1,001 companies are selected and one export holds at most 1,000. Select fewer; nothing was exported.';
  globalThis.fetch = async () => Response.json({ error: 'too_many_rows', message, detail: message }, { status: 413 });
  await assert.rejects(researchCompanyExportApi.selection(['co-a']), (e) => {
    assert.deepEqual([e.message, e.code, e.status], [message, 'too_many_rows', 413]);
    return true;
  });
});
