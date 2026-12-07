import test from 'node:test';
import assert from 'node:assert/strict';
import { act, createElement as h } from 'react';
import { mountContracts } from './_contracts_dom.mjs';
import SecurityReportsPage from '../src/pages/admin/security/SecurityReportsPage.jsx';
import adminSecurityReportsRoutes from '../src/routes/admin-security-reports.jsx';
import { olderOpenReports, readReportInbox, reportAge } from '../src/pages/admin/security/reportInboxModel.js';
import { buildOverview } from '../src/pages/hq/security/overviewModel.js';

const NOW = Date.parse('2026-12-04T12:00:00Z');
const example = (overrides = {}) => ({
  uid: 'sec_demo_one', affected: 'Example billing page', status: 'open',
  created_at: '2026-12-02 07:00:00', updated_at: '2026-12-04 11:00:00',
  acknowledged_at: null, resolved_at: null,
  reporter: { name: 'Ari Example', email: 'ari@example.test' },
  what_happened: 'A synthetic report body.', how_to_reproduce: null, unreadable: false,
  ...overrides,
});

function fixture(overrides = {}) {
  let items = overrides.items || [example()];
  const writes = [];
  const codes = [];
  const reports = {
    list: overrides.list || (async () => ({ items, complete: overrides.complete ?? true })),
    setStatus: async (uid, status) => {
      writes.push([uid, status]);
      if (overrides.failSave) throw overrides.failSave;
      items = items.map((item) => (item.uid === uid ? { ...item, status } : item));
      return { ok: true, uid, status };
    },
  };
  return {
    reports, writes, codes,
    verify: async (code) => {
      codes.push(code);
      if (code !== '123456') throw Object.assign(new Error('Invalid authenticator code'), { status: 401 });
      return { ok: true };
    },
  };
}

async function mount(t, fixtures = fixture()) {
  const view = await mountContracts(h(SecurityReportsPage, fixtures), '/admin/security/reports');
  t.after(() => view.unmount());
  await view.flush();
  const typeCode = async (value) => {
    const input = view.nodes().find((node) => view.props(node)?.autoComplete === 'one-time-code');
    await act(async () => view.props(input).onChange({ target: { value } }));
  };
  const submitCode = async () => {
    const form = view.nodes().find((node) => node.tagName === 'FORM' && view.props(node)?.onSubmit);
    await act(async () => { await view.props(form).onSubmit({ preventDefault() {} }); });
  };
  const continueToCode = async () => {
    const button = view.nodes().find((node) => view.props(node)?.['data-testid'] === 'security-report-continue');
    await act(async () => view.props(button).onClick());
  };
  const changeStatus = async (newStatus) => {
    const select = view.nodes().find((node) => view.props(node)?.['aria-label'] === 'Change status');
    await act(async () => view.props(select).onChange({ target: { value: newStatus } }));
  };
  return { ...view, typeCode, submitCode, continueToCode, changeStatus };
}

test('the bell address registers with both role and HQ guards', () => {
  const wrapped = [];
  const route = adminSecurityReportsRoutes({
    guard: (roles, element) => { wrapped.push(roles); return element; },
    hqOnly: (element) => { wrapped.push('HQ'); return element; },
  }).props.children;
  assert.deepEqual([route.props.path, wrapped], ['/admin/security/reports', ['HQ', ['admin']]]);
});

test('counts add up and a filter with no match keeps the measured totals', async (t) => {
  const view = await mount(t, fixture({ items: [example(), example({ uid: 'sec_demo_two', affected: 'Example invite page', status: 'closed' })] }));
  assert.match(view.text(), /All 2Open 1Acknowledged 0Resolved 0Closed 1/);
  await view.click('Acknowledged 0');
  assert.match(view.text(), /No reports match this filter/);
  await view.click('Show all');
  assert.match(view.text(), /Example billing page/);
});

test('a branch refusal hides all counts and report rows', async (t) => {
  const view = await mount(t, fixture({
    list: async () => { throw Object.assign(new Error('HQ only'), { status: 403, data: { detail: 'HQ only' } }); },
  }));
  assert.match(view.text(), /Security reports are kept at Axal VC HQ only/);
  assert.doesNotMatch(view.text(), /All 0|0 open|No security reports have been filed/);
});

test('a partial or malformed read never becomes measured zero', async (t) => {
  assert.throws(() => readReportInbox({ items: [] }), /Invalid security reports/);
  const view = await mount(t, fixture({ items: [], complete: false }));
  assert.match(view.text(), /At least 0 open/);
  assert.doesNotMatch(view.text(), /No security reports have been filed/);
});

test('Eadwyn selects only open reports older than four hours', () => {
  const meta = (key, status, filedAt) => ({ key, status, filedAt,
    get body() { throw new Error('private synthetic text was read'); },
  });
  const rows = [
    meta('older', 'open', '2026-12-04 07:59:59'),
    meta('exact', 'open', '2026-12-04T08:00:00Z'),
    meta('younger', 'open', '2026-12-04T08:00:01Z'),
    meta('closed', 'closed', '2026-12-01T00:00:00Z'),
    meta('time unknown', 'open', null),
  ];
  assert.deepEqual(olderOpenReports(rows, NOW), ['older']);
  assert.equal(reportAge('2026-12-02 07:00:00', NOW), '2 days, 5 hours');
});

test('proposal Accept opens one review and writes nothing', async (t) => {
  const setup = fixture({ items: [example(), example({ uid: 'sec_demo_two', affected: 'Example invite page' })] });
  const view = await mount(t, setup);
  await view.click('Accept');
  assert.match(view.text(), /Review 1 of 2/);
  assert.deepEqual([setup.codes, setup.writes], [[], []]);
});

test('wrong code preserves the chosen move and the existing write follows verification', async (t) => {
  const setup = fixture({ items: [example({ unreadable: true, what_happened: null,
    reporter: null, answered_by: null, severity: 'critical' })] });
  const view = await mount(t, setup);
  await view.click('Example billing page');
  assert.match(view.text(), /text could not be opened.*Moved last byNot recordedSeveritycritical/s);
  await view.click('Acknowledge');
  await view.continueToCode();
  await view.typeCode('000000');
  await view.submitCode();
  assert.match(view.text(), /That code did not match\. Acknowledged is still chosen/);
  assert.deepEqual(setup.writes, []);
  await view.typeCode('123456');
  await view.submitCode();
  assert.deepEqual([setup.codes, setup.writes], [['000000', '123456'], [['sec_demo_one', 'acknowledged']]]);
  assert.match(view.text(), /Status changed to Acknowledged.*All 1Open 0Acknowledged 1/s);
});

test('reopening shows the retained date and a missing row is never shown as moved', async (t) => {
  const setup = fixture({
    items: [example({ status: 'resolved', resolved_at: '2026-12-03 10:15:00' })],
    failSave: Object.assign(new Error('Missing report'), { status: 404 }),
  });
  const view = await mount(t, setup);
  await view.click('Example billing page');
  await view.changeStatus('open');
  assert.match(view.text(), /First resolved stays 3 Dec 2026, 10:15 UTC/);
  await view.continueToCode();
  await view.typeCode('123456');
  await view.submitCode();
  assert.match(view.text(), /There is no such report/);
  assert.doesNotMatch(view.text(), /Status changed to/);
});

test('the Overview only reports a measured zero after a complete read', () => {
  const failed = buildOverview({ reports: { state: 'unavailable' } });
  const clear = buildOverview({ reports: { state: 'ready', count: 0, complete: true, observedAt: NOW } });
  const partial = buildOverview({ reports: { state: 'ready', count: 500, complete: false, oldest: '2026-12-02 07:00:00', observedAt: NOW } });
  assert.deepEqual([
    failed.findings.find((row) => row.id === 'security-reports-unavailable')?.state,
    clear.clear.find((row) => row.id === 'security-reports')?.label,
    partial.findings.find((row) => row.id === 'security-reports')?.title,
  ], ['unavailable', '0 security reports open', 'Security reports: at least 500 open, oldest 2 days, 5 hours ago']);
});

test('a branch administrator takes the refused route element without rendering the HQ page', () => {
  const route = adminSecurityReportsRoutes({
    guard: (_roles, element) => element,
    hqOnly: () => { throw new Error('branch reached the HQ guard'); },
    user: { branch: { code: 'example' } },
  }).props.children;
  assert.equal(route.props.element.props.branchRefused, true);
});

test('the optional S25 event read uses the report reference and renders audit metadata', async (t) => {
  const setup = fixture();
  const reads = [];
  setup.reports.events = async (uid) => {
    reads.push(uid);
    return { items: [{ id: 1, at: '2026-12-04 11:00:00', action: 'security_report.status_changed',
      status: 'acknowledged', actor_name: 'Lee Example', body: 'Synthetic private event data' }], complete: true };
  };
  const view = await mount(t, setup);
  await view.click('Example billing page');
  await view.click('Status changes in Events');
  assert.deepEqual(reads, ['sec_demo_one']);
  assert.match(view.text(), /Acknowledged · Lee Example · 4 Dec 2026, 11:00 UTC/);
  assert.doesNotMatch(view.text(), /Synthetic private event data/);
});
