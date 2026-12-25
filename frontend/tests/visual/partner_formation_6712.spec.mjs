/**
 * D6712 (#6712): the partner Formation workspace in a real browser at 1440, 768 and 390, light and dark.
 *
 * Every read is answered here; the page is the built SPA that `server.ts` serves. Every firm, person and case is made up
 * and bracketed. No baseline is drawn; set SHOTS_DIR to keep screenshots.
 */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { prepare } from './_editor.mjs';

test.setTimeout(120_000);
const USER = { id: 7, role: 'partner', licences: ['partner'], name: '[Handler A1]', email: 'a1@example.test', email_verified: true, is_active: true };
const FIRM = { uid: 'fp_a', status: 'verified', name: '[Partner A]', role: 'staff', coverage: [{ uid: 'c1', country: 'GB', form_key: 'private_limited', service: 'formation', is_on: true }], licences: [{ uid: 'l1', country: 'GB', licence_type: 'aml_supervision', licence_number: '[number]', regulator: '[UK supervisor]', valid_until: '2099-06-30', checked_on: null }] };
const OFFER = { assignment: 'as1', service: 'formation', offered_at: '2026-12-20 10:00:00', expires_at: '2099-01-01 00:00:00', case_uid: 'case2', path: 'simple', stage: 'draft', form_key: 'private_limited', country: 'GB', people_count: 2 };
const SHAPE = { uid: 'case1', path: 'simple', stage: 'ready_to_file', form_key: 'private_limited', country: 'GB', stage_entered_at: '2026-12-01 10:00:00', waiting_on: 'partner', on_hold: false };
const FILE = {
  ok: true, access: 'full', case: SHAPE, assignments: [], stages: [],
  filings: [{ uid: 'f1', kind: 'incorporation', authority_name: 'Companies House', reference: null, submitted_on: null, state: 'prepared', decided_on: null, registration_number: null }, { uid: 'f2', kind: 'vat', authority_name: '[Tax office]', reference: '[ref]', submitted_on: '2026-12-01', state: 'submitted', decided_on: null, registration_number: null }],
  people: [{ uid: 'p1', name: '[Founder B]', residence_country: 'GB', ownership_bps: 6000, verification_state: 'verified', verification_reference: '[VR-1]', consent_to_act_at: '2026-12-02 09:00:00', roles: ['director', 'shareholder'] }],
  documents: [{ uid: 'd1', class: 'certificate', visible_to: 'hq_partner', created_at: '2026-12-02 09:00:00', filing: 'f1' }],
};
const GATES = { files_this_case: true, appointees: { total: 1, without_consent: 0 }, filings: [{ uid: 'f1', pack_set: true, founder_approved_at: '2026-12-02 09:00:00' }, { uid: 'f2', pack_set: false, founder_approved_at: null }] };
const REQUESTS = { requests: [{ uid: 'r1', kind: 'answer', state: 'answered', title: '[Confirm the office address]', due_on: null, asked_by_me: true, answer: { text: '[Yes, it is right.]', document: null } }] };

async function open(page, request, path, { width = 1440, theme = 'light', api = {} } = {}) {
  await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
  await prepare(page, request);
  await page.addInitScript((u) => { try { localStorage.setItem('user', JSON.stringify(u)); } catch { /* storage off */ } }, USER);
  const sent = [];
  await page.route((u) => u.hostname === '127.0.0.1' && u.pathname.startsWith('/api/'), async (route) => {
    const req = route.request();
    const p = new URL(req.url()).pathname;
    const own = typeof api[p] === 'function' ? api[p](req, sent) : api[p];
    if (own === 'lost') { sent.push([p, req.postDataJSON()]); return route.abort('failed'); }
    const [status, body] = own ?? {
      '/api/auth/me': [200, USER], '/api/onboarding/progress': [200, { flow: 'partner', completed_at: '2026-10-01' }], '/api/settings/appearance': [200, { theme }], '/api/onboarding/checklist': [200, { meta: { tour_seen_at: '2026-11-01 09:00:00' } }],
      '/api/partner/formation/firm': [200, { firms: [FIRM] }], '/api/partner/formation/notices': [200, { notices: [] }], '/api/partner/formation/offers': [200, { offers: [OFFER] }],
      '/api/partner/formation/cases': [200, { cases: [{ case_uid: 'case1', ...SHAPE }, { case_uid: 'case3', ...SHAPE, stage: 'submitted', waiting_on: 'registry' }] }],
      '/api/partner/formation/cases/case1': [200, FILE], '/api/partner/formation/cases/case1/filing-gates': [200, GATES], '/api/partner/formation/cases/case1/requests': [200, REQUESTS],
    }[p] ?? [200, {}];
    if (req.method() !== 'GET') sent.push([p, req.postDataJSON()]);
    return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  });
  await page.goto(path);
  if (theme === 'dark') await expect(page.locator('html')).toHaveClass(/dark/);
  await expect(page.getByTestId('fpw')).toBeVisible();
  await page.waitForLoadState('networkidle');
  return sent;
}
const wide = (page) => page.evaluate(() => document.documentElement.scrollWidth);
const serious = async (page, include) => (await new AxeBuilder({ page }).include(include).analyze()).violations.filter((v) => ['serious', 'critical'].includes(v.impact)).map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
const shot = (page, name) => (process.env.SHOTS_DIR ? page.screenshot({ path: `${process.env.SHOTS_DIR}/${name}.png`, fullPage: true }) : null);

for (const width of [1440, 768, 390]) for (const theme of ['light', 'dark']) {
  test(`${width} ${theme}: offers, cases, a case and the firm fit, read as one page each, and pass axe`, async ({ page, request }) => {
    for (const [name, path, seen] of [['offers', '/partner/formation', 'fpw-offer'], ['cases', '/partner/formation/cases', 'fpw-cases'], ['case', '/partner/formation/cases/case1', 'fpw-filings'], ['firm', '/partner/formation/firm', 'fpw']]) {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await open(page, request, path, { width, theme });
      await expect(page.getByTestId(seen).first()).toBeVisible();
      await expect(page.getByTestId('fpw').getByRole('heading', { level: 1 })).toHaveCount(1);
      await shot(page, `${name}-${width}-${theme}`);
      expect(await wide(page), name).toBeLessThanOrEqual(width);
      expect(await serious(page, '[data-testid="fpw"]'), name).toEqual([]);
      if (width === 390) {
        const small = await page.getByTestId('fpw').locator('button, select, input').evaluateAll((els) => els.filter((e) => e.offsetParent && e.getBoundingClientRect().height < 43.5).length);
        expect(small, `${name}: 44 px targets`).toBe(0);
      }
    }
  });
}

test('the sidebar shows Formation to a member, and not to a partner outside a formation firm', async ({ page, request }) => {
  await open(page, request, '/partner/formation');
  await expect(page.getByRole('link', { name: 'Formation', exact: true })).toHaveCount(1);
  const other = await page.context().browser().newPage();
  // What the Worker really answers a partner in no firm: 200 with empty lists (listOffers, myCases, myFirms).
  const none = { '/api/partner/formation/firm': [200, { firms: [] }], '/api/partner/formation/offers': [200, { offers: [] }], '/api/partner/formation/cases': [200, { cases: [] }] };
  for (const path of ['/partner/formation', '/partner/formation/cases', '/partner/formation/firm']) {
    await other.unrouteAll({ behavior: 'ignoreErrors' });
    await open(other, request, path, { api: none });
    await expect(other.getByTestId('fpw-refused'), path).toBeVisible();
    await expect(other.getByTestId('fpw'), path).not.toContainText(/No offers right now|No cases assigned yet|Case offers/);
    await expect(other.getByRole('link', { name: 'Formation', exact: true })).toHaveCount(0);
  }
  await other.close();
});

test('an unanswered offer names no person or document, and a decline sends its reason', async ({ page, request }) => {
  const sent = await open(page, request, '/partner/formation', { width: 390 });
  await expect(page.getByTestId('fpw-offer')).not.toContainText('[Founder B]');
  await page.getByRole('button', { name: 'Decline…' }).click();
  await page.getByLabel('Detail for Axal').fill('No one is free.');
  await page.getByRole('button', { name: 'Decline the offer' }).click();
  await expect(page.getByTestId('fpw-answered')).toBeVisible();
  expect(sent).toEqual([['/api/partner/formation/offers/as1/decline', { reason: 'No handler free in time. No one is free.' }]]);
});

test('Submitted is off with its reason, then a failed save keeps every value', async ({ page, request }) => {
  await open(page, request, '/partner/formation/cases/case1', { api: { '/api/partner/formation/cases/case1/filing-gates': [200, { ...GATES, appointees: { total: 2, without_consent: 1 } }] } });
  const filing = page.getByTestId('fpw-filing').first();
  await expect(filing.getByRole('button', { name: 'Submitted' })).toBeDisabled();
  await expect(filing.getByTestId('fpw-why')).toContainText('every appointee’s consent');

  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await open(page, request, '/partner/formation/cases/case1', { api: { '/api/partner/formation/cases/case1/filings/f1/events': [409, { error: 'filing_moved', message: 'This filing changed. Reload it before trying again.' }] } });
  await page.getByTestId('fpw-filing').first().getByRole('button', { name: 'Submitted' }).click();
  const save = page.getByRole('button', { name: 'Save Submitted' });
  await expect(save).toBeDisabled();
  await page.getByLabel('Submitted on').fill('2026-12-10');
  await page.getByLabel('Registry reference').fill('[reference]');
  await save.click();
  await expect(page.getByTestId('fpw-save-error')).toContainText('Nothing was saved');
  await expect(page.getByLabel('Registry reference')).toHaveValue('[reference]');
  expect(await serious(page, '[data-testid="fpw-sheet"]')).toEqual([]);
  await shot(page, 'sheet-1440-light');
});

test('stopped sharing hides people and documents; a failed read is never an empty list; another firm’s case shows nothing', async ({ page, request }) => {
  const hidden = { ...FILE, people: { withheld: 'consent_required', scope: 'people', cross_border: false, count: 2 }, documents: { withheld: 'consent_required', scope: 'documents', cross_border: false } };
  await open(page, request, '/partner/formation/cases/case1', { api: { '/api/partner/formation/cases/case1': [200, hidden], '/api/partner/formation/cases/case1/requests': [503, { error: 'x', message: 'x' }] } });
  await expect(page.getByTestId('fpw-withheld-people')).toBeVisible();
  await expect(page.getByTestId('fpw-withheld-documents')).toBeVisible();
  await expect(page.getByTestId('fpw')).not.toContainText('[Founder B]');
  await expect(page.getByTestId('fpw-requests')).toContainText('Unavailable');
  await expect(page.getByTestId('fpw-filings')).toBeVisible();
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await open(page, request, '/partner/formation/cases/case1', { api: { '/api/partner/formation/cases/case1': [404, { error: 'case_not_found', message: 'x' }] } });
  await expect(page.getByTestId('fpw-not-ours')).toBeVisible();
});

test('a deletion request is acknowledged once, from any tab, and a failed one says so', async ({ page, request }) => {
  const notice = { uid: 'n1', kind: 'deletion_request', sent_at: '2026-12-12 09:00:00', acknowledged_at: null, case_uid: 'case9', partner: 'fp_a' };
  const read = { '/api/partner/formation/notices': [200, { notices: [notice, { ...notice, uid: 'n0', kind: 'return_request', acknowledged_at: '2026-12-13 09:00:00' }] }] };
  const sent = await open(page, request, '/partner/formation/cases', { width: 390, api: { ...read, '/api/partner/formation/notices/n1/acknowledge': [503, { error: 'unreadable', message: 'Try again shortly.' }] } });
  await expect(page.getByTestId('fpw-notice')).toHaveCount(1);
  await expect(page.getByTestId('fpw-notice')).toContainText('delete what it holds');
  await page.getByRole('button', { name: 'Acknowledge the deletion request' }).click();
  await expect(page.getByTestId('fpw-notice').getByRole('alert')).toBeVisible();
  expect(sent.map(([p]) => p)).toEqual(['/api/partner/formation/notices/n1/acknowledge']);
  await shot(page, 'notice-390-light');
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await open(page, request, '/partner/formation', { api: { '/api/partner/formation/notices': [503, { error: 'unreadable' }] } });
  await expect(page.getByTestId('fpw-unreadable')).toContainText('deletion and return requests');
});

const CASE = '/api/partner/formation/cases/case1';
test('a note with no answer is sent again only when asked, and a filing is read before it can be', async ({ page, request }) => {
  let sent = await open(page, request, '/partner/formation/cases/case1', { api: { [`${CASE}/notes`]: () => 'lost' } });
  await page.getByRole('button', { name: 'Note to Axal' }).click();
  await page.getByRole('textbox', { name: /^Note/ }).fill('[A note.]');
  await page.getByRole('button', { name: 'Send the note' }).click();
  await expect(page.getByTestId('fpw-save-error')).toContainText('may or may not have been saved');
  await expect(page.getByRole('button', { name: 'Send the note' })).toBeDisabled();
  await expect(page.getByRole('textbox', { name: /^Note/ })).toHaveValue('[A note.]');
  expect(sent.length).toBe(1);
  await page.getByRole('button', { name: 'Send it again anyway' }).click();
  await expect.poll(() => sent.length).toBe(2);

  await page.unrouteAll({ behavior: 'ignoreErrors' });
  const moved = { ...FILE, filings: [{ ...FILE.filings[0], state: 'submitted', submitted_on: '2026-12-10' }] };
  let landed = false;
  sent = await open(page, request, '/partner/formation/cases/case1', { api: { [`${CASE}/filings/f1/events`]: () => 'lost', [CASE]: () => [200, landed ? moved : FILE] } });
  await page.getByTestId('fpw-filing').first().getByRole('button', { name: 'Submitted' }).click();
  await page.getByLabel('Submitted on').fill('2026-12-10');
  await page.getByLabel('Registry reference').fill('[reference]');
  const save = page.getByRole('button', { name: 'Save Submitted' });
  await save.click();
  await expect(save).toBeDisabled();
  await page.getByRole('button', { name: 'Check the case' }).click();
  await expect(page.getByTestId('fpw-save-error')).toContainText('not on the case now');
  await expect(save).toBeEnabled();
  await save.click();
  await expect(save).toBeDisabled();
  landed = true;
  await page.getByRole('button', { name: 'Check the case' }).click();
  await expect(page.getByTestId('fpw-saved')).toContainText('Submitted is recorded');
  expect(sent.length).toBe(2);
});

test('an accept with no answer is found in the firm’s cases, and an offer that is gone cannot be accepted', async ({ page, request }) => {
  const sent = await open(page, request, '/partner/formation', { api: { '/api/partner/formation/offers/as1/accept': () => 'lost', '/api/partner/formation/offers': (_r, s) => [200, { offers: s.length ? [] : [OFFER] }], '/api/partner/formation/cases': [200, { cases: [{ case_uid: 'case2', ...SHAPE }] }] } });
  await page.getByRole('button', { name: 'Accept the offer' }).click();
  const accept = page.getByTestId('fpw-answer').getByRole('button', { name: 'Accept the offer' });
  await accept.click();
  await expect(accept).toBeDisabled();
  await page.getByRole('button', { name: 'Check the offer' }).click();
  await expect(page.getByTestId('fpw-answered')).toContainText('Accepted');
  expect(sent.length).toBe(1);

  await page.unrouteAll({ behavior: 'ignoreErrors' });
  let reads = 0;
  await open(page, request, '/partner/formation', { api: { '/api/partner/formation/offers/as1/accept': [404, { error: 'offer_not_found', message: 'This offer is not available.' }], '/api/partner/formation/offers': () => { reads += 1; return [200, { offers: [OFFER] }]; } } });
  const before = reads;
  await page.getByRole('button', { name: 'Accept the offer' }).click();
  await accept.click();
  await expect(page.getByTestId('fpw-answer-error')).toContainText('not available');
  await expect(accept).toBeDisabled();
  await expect.poll(() => reads).toBeGreaterThan(before);
});

test('a suspended firm’s cases do not read as none, and a hold is named instead of the founder', async ({ page, request }) => {
  await open(page, request, '/partner/formation/cases', { api: { '/api/partner/formation/firm': [200, { firms: [{ ...FIRM, status: 'suspended' }] }], '/api/partner/formation/cases': [200, { cases: [] }] } });
  await expect(page.getByTestId('fpw-suspended')).toBeVisible();
  await expect(page.getByTestId('fpw-cases-suspended')).toBeVisible();
  await expect(page.getByTestId('fpw-no-cases')).toHaveCount(0);

  await page.unrouteAll({ behavior: 'ignoreErrors' });
  const hidden = { ...FILE, case: { ...SHAPE, on_hold: true }, people: { withheld: 'consent_required', scope: 'people', cross_border: false, count: 1 } };
  await open(page, request, '/partner/formation/cases/case1', { api: { [CASE]: [200, hidden] } });
  await expect(page.getByTestId('fpw-withheld-people')).toContainText('Axal holds this case');
  await expect(page.getByTestId('fpw')).not.toContainText(/has not agreed|stopped sharing/);
});

test('a firm read that fails never turns an empty list into none', async ({ page, request }) => {
  await open(page, request, '/partner/formation/cases', { api: { '/api/partner/formation/firm': [503, { error: 'x' }], '/api/partner/formation/cases': [200, { cases: [] }] } });
  await expect(page.getByTestId('fpw-unreadable')).toBeVisible();
  await expect(page.getByTestId('fpw-unsure')).toBeVisible();
});

test('a refusal that says the case or the sharing is gone takes the people off the page', async ({ page, request }) => {
  const hidden = { ...FILE, people: { withheld: 'consent_required', scope: 'people', cross_border: false, count: 1 } };
  for (const [refusal, after, seen] of [
    [[403, { error: 'consent_required', message: 'The founder has not consented to share this with your firm.' }], [200, hidden], 'fpw-withheld-people'],
    [[404, { error: 'case_not_found', message: 'This case is not available.' }], [404, { error: 'case_not_found', message: 'x' }], 'fpw-not-ours'],
  ]) {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    let gone = false;
    await open(page, request, '/partner/formation/cases/case1', { api: { [CASE]: () => (gone ? after : [200, FILE]), [`${CASE}/people/p1/verification`]: () => { gone = true; return refusal; } } });
    await expect(page.getByTestId('fpw-people')).toContainText('[Founder B]');
    await page.getByRole('button', { name: 'Record a check for [Founder B]' }).click();
    await page.getByTestId('fpw-sheet').getByRole('button', { name: 'Save' }).click();
    await expect(page.getByTestId(seen)).toBeVisible();
    await expect(page.getByTestId('fpw-people')).toHaveCount(0);
  }
});

test('an ended or unverified firm’s lists do not read as none', async ({ page, request }) => {
  for (const [status, says] of [['ended', 'no longer works with Axal'], ['draft', 'has not verified']]) {
    for (const path of ['/partner/formation', '/partner/formation/cases']) {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await open(page, request, path, { api: { '/api/partner/formation/firm': [200, { firms: [{ ...FIRM, status }] }], '/api/partner/formation/offers': [200, { offers: [] }], '/api/partner/formation/cases': [200, { cases: [] }] } });
      await expect(page.getByTestId('fpw'), `${status} ${path}`).not.toContainText(/No offers right now|No cases assigned yet/);
      await expect(page.getByTestId('fpw-suspended')).toContainText(says);
    }
  }
});
