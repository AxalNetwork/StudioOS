/**
 * #6885 (D6885, D6294 DDL20 to DDL24): Eadwyn's proposals on a diligence case, as an investor who leads it, and Help
 * me answer on a founder's request, at 1440 and 390, light and dark. Every read is a fixture and every name is made
 * up. Nothing runs past the screen, phone targets are 44px and axe finds no contrast fault in a card. Screenshots go
 * to the test's output folder; there is no baseline.
 */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { prepare } from './_editor.mjs';
test.setTimeout(90_000);

const UID = 'case7f3a00000021c9';
const ALLOWED = { scan: false, assign: true, verdict: { 11: true, 12: true }, requests: true, report: true, notify_founder: false, audit: true, decide: true, update: true, memo_read: true, widen: false, team: true, work: { 11: true, 12: true }, work_case_wide: true };
const CASE = {
  case: { uid: UID, subject_label: 'Example Alpha', subject_type: 'project', status: 'in_review', template_depth: 'standard', lead_name: 'Synthetic Lead', created_at: '2026-12-01 09:00:00', target_ic_date: null, risk_band: null, scoped: false },
  allowed: ALLOWED,
  sections: [{ id: 11, title: 'Financial health', blocking: 1, status: 'in_review' }, { id: 12, title: 'Reputation', blocking: 0, status: 'completed', verdict: 'pass' }],
  checklist: [{ id: 501, section_id: 11, title: 'Bank statements for Q3', status: 'pending' }, { id: 502, section_id: 12, title: 'Press search', status: 'pass' }],
  flags: [{ kind: 'finding', id: 90, section_id: 11, severity: 'high', title: 'Runway under six months', state: 'open' }], requests: [], reviewers: [], sources: [], attachments: [],
};
const cite = (...s) => s.map((source) => ({ source }));
const DONE = {
  'dd:summary': [{ uid: 'a1', text: 'Reputation is completed.', citations: cite('section:12') }, { uid: 'a2', text: 'Bank statements for Q3 are still pending.', citations: cite('item:501') }, { uid: 'a3', text: 'Runway under six months is open in a blocking section.', citations: cite('flag:90') }],
  'dd:request_drafts': [{ uid: 'b1', text: 'Please share the bank statements for all accounts, July to September.', citations: cite('item:501') }],
  'dd:memo_draft': ['summary', 'verified', 'on_trust', 'conditions'].map((part) => ({ uid: `c-${part}`, part, text: `A drafted ${part.replace('_', ' ')} from this case’s records.`, base_revision: null, citations: cite('section:12') })),
  'dd:answer_from_room': [{ uid: 'd1', request_id: 5, text: 'Attached are the statements for all three accounts.', citations: [{ source: 'passage:0', file_uid: 'f1', file_name: 'Bank statements Q3.pdf', passage: 'Statement period 1 July to 30 September' }] }],
};
const REQUEST = { id: 5, title: 'Q3 bank statements', details: 'All accounts, July to September.', state: 'requested', created_at: '2026-12-01', due_date: null, project_uid: 'p1', project_id: 1, subject_type: 'project', project_name: 'Example Alpha' };

async function open(page, request, { width, theme, role, path }) {
  const m = await prepare(page, request, { as: 'security' });
  const user = { ...m.security.user, role, is_superadmin: false, is_super_admin: 0, kyc_status: 'approved', subscription_tier: 'pro' };
  await page.addInitScript((u) => { localStorage.setItem('user', JSON.stringify(u)); localStorage.setItem('viewMode', u.role); }, user);
  await page.setViewportSize({ width, height: 900 });
  await page.route('**/api/**', async (route) => {
    const p = new URL(route.request().url()).pathname;
    const json = (body) => route.fulfill({ json: body });
    if (p === '/api/auth/me') return json(user);
    if (p === '/api/onboarding/progress') return json({ flow: role, completed_at: '2026-10-01' });
    if (p === '/api/settings/appearance') return json({ theme });
    if (p === `/api/dd/cases/${UID}`) return json(CASE);
    if (p === `/api/dd/cases/${UID}/memo`) return json({ memo: null });
    if (p === '/api/dd/requests/mine') return json({ items: [REQUEST] });
    if (p === '/api/ai/rail/proposals') return json({ proposals: [] });
    if (p.endsWith('/decide')) return json({ proposal: {} });
    if (p === '/api/ai/rail/run') return route.fulfill({ contentType: 'text/event-stream', body: `event: done\ndata: ${JSON.stringify({ proposals: DONE[route.request().postDataJSON().option], usage_log_id: 1 })}\n\n` });
    return json({ items: [], views: [], proposals: [] });
  });
  await page.goto(path);
}
async function sound(page, card, width, shot) {
  await card.scrollIntoViewIfNeeded();
  await page.screenshot({ path: shot });
  const id = await card.getAttribute('data-testid');
  const axe = await new AxeBuilder({ page }).withRules(['color-contrast']).include(`[data-testid="${id}"]`).analyze();
  expect(axe.violations.flatMap((v) => v.nodes.map((n) => `${n.target.join(' ')}: ${n.any.map((a) => a.message).join('; ')}`))).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'nothing wider than the screen').toBe(true);
  if (width < 768) for (const b of await card.getByRole('button').all()) expect((await b.boundingBox()).height, await b.innerText()).toBeGreaterThanOrEqual(43.5);
}

for (const theme of ['light', 'dark']) for (const width of [1440, 390]) {
  test(`Eadwyn on a case at ${width}px, ${theme}`, async ({ page, request }, testInfo) => {
    const shot = (n) => testInfo.outputPath(`${n}-${width}-${theme}.png`);
    const at = (tab) => open(page, request, { width, theme, role: 'investor', path: `/due-diligence/${UID}/${tab}` });
    await at('overview');
    if (width >= 1024) await expect(page.getByTestId('member-board-rail')).toBeVisible();
    await page.getByTestId('dd-eadwyn-summary-run').click();
    await expect(page.getByTestId('dd-eadwyn-summary-blocks')).toContainText('Runway under six months');
    await sound(page, page.getByTestId('dd-eadwyn-summary'), width, shot('summary'));
    await page.goto(`/due-diligence/${UID}/requests`);
    await page.getByTestId('dd-eadwyn-requests-run').click();
    await sound(page, page.getByTestId('dd-eadwyn-requests'), width, shot('requests'));
    await page.getByRole('button', { name: 'Edit: Bank statements for Q3' }).click();
    await expect(page.getByLabel('What you need')).toHaveValue('Bank statements for Q3');
    await page.screenshot({ path: shot('compose') });
    await page.goto(`/due-diligence/${UID}/sign-off`);
    await page.getByTestId('dd-eadwyn-memo-run').click();
    await page.getByRole('button', { name: 'Use the draft: Summary' }).click();
    await expect(page.getByTestId('dd-memo-summary')).toHaveValue(/A drafted summary/);
    await sound(page, page.getByTestId('dd-memo-draft-verified'), width, shot('memo'));
  });
  test(`Help me answer at ${width}px, ${theme}`, async ({ page, request }, testInfo) => {
    await open(page, request, { width, theme, role: 'founder', path: '/due-diligence/requests' });
    await page.getByTestId('dd-request-open-5').click();
    await page.getByTestId('dd-help-5-run').click();
    await sound(page, page.getByTestId('dd-help-5'), width, testInfo.outputPath(`help-${width}-${theme}.png`));
    await page.getByTestId('dd-help-5-use').click();
    await expect(page.getByTestId('dd-request-note-5')).toHaveValue(/Attached are the statements/);
    await expect(page.getByTestId('dd-request-more-5')).toContainText('Bank statements Q3.pdf');
  });
}
