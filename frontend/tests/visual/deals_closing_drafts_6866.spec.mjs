/**
 * #6866 part 4 (D6866-p4, D6158 DX17, DX18 and DX21): Eadwyn's three drafts on the closing workspace,
 * seen as an Admin at 1440 and 390, light and dark. Each card is drawn beside its record with its
 * state, no control on a phone is under 44px, nothing runs past the screen, and axe finds no
 * contrast fault in the card. Every name is made up; every API answer is a fixture.
 */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { prepare } from './_editor.mjs';
test.setTimeout(90_000);

const DEAL = { id: 1, project_name: 'Example Robotics', status: 'closing', round_status: 'closing', currency: 'USD', target_raise: 2000000, instrument: 'safe', can_read: true };
const CHECKLIST = { template_slug: 'safe', items: [
  { uid: 'it1', label: 'Board consent signed', state: 'pending', due_date: null, owner_label: null, note: null },
  { uid: 'it2', label: 'Wire details confirmed by phone', state: 'done', due_date: null, owner_label: 'Example Admin', note: null },
] };
const ENVELOPES = [{ id: 1, deal_id: 1, status: 'sent', document_title: 'SAFE · Example Investor', signed_count: 1, recipient_count: 2, sent_at: '2026-12-09' }];
const CONDITIONS = [{ uid: 'c1', deal_id: 1, body: 'Signed board consent on file', status: 'open', decision_title: 'Example Robotics' }];
const PROPOSED = {
  'closing:paper-summary': { uid: 'p1', text: 'One envelope is still out: SAFE · Example Investor, signed by 1 of 2. It waits on the Example Investor signature.' },
  'closing:owner-due': { uid: 'p2', owner_user_id: 7, owner_label: null, owner_name: 'Example Admin', due_date: '2026-12-30', reason: 'The consent holds every signature after it.' },
  'closing:condition-note': { uid: 'p3', text: 'The checklist lists “Board consent signed” as Pending, so it does not yet show this condition met.' },
};

async function open(page, request, { width, theme }) {
  const m = await prepare(page, request, { as: 'security' });
  const user = { ...m.security.user, role: 'admin', is_superadmin: false, kyc_status: 'approved' };
  await page.addInitScript((u) => { localStorage.setItem('user', JSON.stringify(u)); }, user);
  await page.setViewportSize({ width, height: 900 });
  await page.route('**/api/**', async (route) => {
    const p = new URL(route.request().url()).pathname;
    const json = (body) => route.fulfill({ json: body });
    if (p === '/api/auth/me') return json(user);
    if (p === '/api/settings/appearance') return json({ theme });
    if (p === '/api/deals') return json([DEAL]);
    if (p === '/api/deals/1') return json(DEAL);
    if (p === '/api/deals/1/closing-checklist') return json({ checklist: CHECKLIST });
    if (p === '/api/legal/esign') return json({ envelopes: ENVELOPES });
    if (p === '/api/ic/conditions') return json({ items: CONDITIONS });
    if (p === '/api/ai/rail/proposals') return json({ proposals: [] });
    if (p === '/api/ai/rail/run') { const { uid, ...rest } = PROPOSED[route.request().postDataJSON().option]; return json({ proposals: [{ uid, ...rest }] }); }
    return json({ items: [], views: [], events: [], closings: [], weights: {}, by_stage: {} });
  });
  await page.goto('/deals/closing?deal=1');
  await expect(page.getByTestId('closing-workspace')).toBeVisible();
}

async function check(page, card, width, shot) {
  await expect(card.getByTestId('closing-draft-state')).toHaveText('Draft · not saved');
  await card.scrollIntoViewIfNeeded();
  await page.screenshot({ path: shot });
  const id = await card.getAttribute('data-testid');
  const axe = await new AxeBuilder({ page }).withRules(['color-contrast']).include(`[data-testid="${id}"]`).analyze();
  expect(axe.violations.flatMap((v) => v.nodes.map((n) => `${n.target.join(' ')}: ${n.any.map((a) => a.message).join('; ')}`))).toEqual([]);
  const box = await card.boundingBox();
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(width);
  if (width < 768) for (const b of await card.getByRole('button').all()) expect((await b.boundingBox()).height).toBeGreaterThanOrEqual(44);
}

for (const theme of ['light', 'dark']) for (const width of [1440, 390]) {
  test(`the three closing drafts at ${width}px, ${theme}`, async ({ page, request }, testInfo) => {
    const shot = (n) => testInfo.outputPath(`${n}-${width}-${theme}.png`);
    await open(page, request, { width, theme });

    await page.getByRole('button', { name: 'Board consent signed' }).click();
    const item = page.getByTestId('closing-draft-owner-due').and(page.locator('section'));
    await item.getByRole('button', { name: 'Propose an owner and due date' }).click();
    await expect(item).toContainText('Example Admin');
    await check(page, item, width, shot('owner-due'));

    await page.getByRole('tab', { name: /Paper/ }).click();
    const paper = page.getByTestId('closing-draft-paper-summary');
    await paper.getByRole('button', { name: 'Summarise the paper' }).click();
    await check(page, paper, width, shot('paper'));

    await page.getByRole('tab', { name: /Conditions/ }).click();
    await page.getByTestId('condition-evidence-c1').click();
    const note = page.getByTestId('closing-draft-condition-note');
    await note.getByRole('button', { name: 'Draft the note' }).click();
    await check(page, note, width, shot('condition'));
  });
}
