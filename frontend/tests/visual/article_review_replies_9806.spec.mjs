/**
 * D9806 (#9806, AR7 to AR11): the Review comments sheet on /articles/edit/:id in a browser, at 1440 and 390, light
 * and dark. The keyboard opens the sheet, opens a reply box, sends, and Escape returns focus to the button that
 * opened it; a refusal keeps the typed text; an admin on someone else's article reads and never replies. The draft
 * read and the reply answer have the shapes main's routes return (articles.ts); every name and sentence is bracketed
 * sample content. Captures go to the test's output folder; nothing here is a committed baseline.
 *
 *   npm run build   (repo root)
 *   cd frontend && npx playwright test -c tests/visual/playwright.config.mjs article_review_replies_9806
 */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { prepare } from './_editor.mjs';

const BODY = '## [Hiring your first operator]\n\n[Most first hires fail within a year, one study says. The rest of this paragraph is sample text that runs long enough to fill the editor at desktop width.]\n\n[The closing section stops here.]';
const cmt = (over) => ({
  id: 0, author_id: 3, body: '', anchor: null, resolved_at: null, created_at: '2026-10-21 14:05:00',
  parent_id: null, edited_at: null, author_name: '[Rae Reviewer]', author_role: 'admin', resolved_by_name: null, ...over,
});
const COMMENTS = [
  cmt({ id: 101, body: '[Which study is this from?]', anchor: '[Most first hires fail within a year' }),
  cmt({ id: 102, body: '[The closing section stops short. Add one paragraph on what you would do differently.]', created_at: '2026-10-21 14:09:00', edited_at: '2026-10-21 14:20:00' }),
  cmt({ id: 104, parent_id: 102, author_id: 4, author_name: '[Tom Becker]', body: '[Agree. One short paragraph is enough.]', created_at: '2026-10-22 09:30:00' }),
  cmt({ id: 103, body: '[Spell out “ops” the first time it appears.]', anchor: '[our ops lead owned payroll', created_at: '2026-10-21 14:11:00', resolved_at: '2026-10-22 08:00:00', resolved_by_name: '[Rae Reviewer]' }),
];
const REPLY = '[It is the Sample Labour Survey 2025, table 4.]';

async function open(page, request, { width, dark, comments = COMMENTS, reply = 'ok', admin = false, calls = [], status = 'changes_requested' }) {
  const m = await prepare(page, request, { as: 'security' });
  const me = m.security.user;
  const user = { ...me, role: admin ? 'admin' : 'founder', is_superadmin: false, name: admin ? '[Rae Reviewer]' : '[Ada Example]' };
  const article = {
    id: 41, slug: 'hiring-your-first-operator', title: '[Hiring your first operator]', subtitle: null, excerpt: null,
    seo_title: null, canonical_url: null, body_markdown: BODY, sector: null, tags: [], status: 'changes_requested',
    author_user_id: admin ? Number(me.id) + 1000 : me.id, cover_url: null, submitted_at: '2026-11-03 09:00:00',
    reviewed_at: '2026-11-04 10:00:00', approved_at: null, published_at: null, rejected_at: '2026-11-04 10:00:00',
    rejection_reason: '[Tighten the sources before this goes out.]', publish_at: null, publish_at_set_by: null,
    word_count: 42, read_minutes: 1, views: 0,
  };
  article.status = status;
  let rows = [...comments];
  await page.addInitScript((u) => { localStorage.setItem('user', JSON.stringify(u)); }, user);
  await page.setViewportSize({ width, height: width < 500 ? 844 : 1000 });
  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const p = new URL(req.url()).pathname;
    if (p === '/api/auth/me') return route.fulfill({ json: user });
    if (p === '/api/onboarding/progress') return route.fulfill({ json: { flow: 'founder', completed_at: '2026-10-01' } });
    if (p === '/api/settings/appearance') return route.fulfill({ json: { theme: dark ? 'dark' : 'light' } });
    if (p === '/api/articles/sectors') return route.fulfill({ json: { sectors: [] } });
    if (p === '/api/articles/mine') return route.fulfill({ json: { items: [article] } });
    if (p === '/api/articles/draft/41') return route.fulfill({ json: { article, comments: rows } });
    // AR7C: the quote, the run and the decision; no model is called.
    if (p === '/api/articles/41/assist/quote') { calls.push('quote'); return route.fulfill({ json: { option: 'draft:article-reply', ai: true, hold_microusd: 4000, model: '[Model A]' } }); }
    if (p === '/api/articles/41/assist') {
      calls.push(`assist:${JSON.stringify(req.postDataJSON())}`);
      return route.fulfill({ json: { proposal: { uid: 'prop-1', payload: { comment_id: 101, body: REPLY } }, option: 'draft:article-reply', cost: { charged_microusd: 2000, usage_log_id: 9 } } });
    }
    if (p === '/api/ai/rail/proposals/prop-1/decide') { calls.push(`decide:${req.postDataJSON().decision}`); return route.fulfill({ json: { ok: true } }); }
    const replyTo = /^\/api\/articles\/41\/comments\/(\d+)\/replies$/.exec(p);
    if (replyTo && replyTo[1] !== '101' && req.method() === 'POST') {
      calls.push(`reply:${replyTo[1]}`);
      const { body } = req.postDataJSON();
      rows = [...rows, cmt({ id: 111, parent_id: Number(replyTo[1]), author_id: me.id, author_name: user.name, author_role: user.role, body, created_at: '2026-12-10 09:00:00' })];
      return route.fulfill({ status: 201, json: { id: 111, parent_id: Number(replyTo[1]), ok: true } });
    }
    if (p === '/api/articles/41/comments/101/replies' && req.method() === 'POST') {
      calls.push('reply');
      if (reply === 'comment_not_found') return route.fulfill({ status: 404, json: { error: 'comment_not_found' } });
      if (reply === 'network_once') { reply = 'ok'; return route.abort('failed'); }
      const { body } = req.postDataJSON();
      rows = [...rows, cmt({ id: 110, parent_id: 101, author_id: me.id, author_name: user.name, author_role: user.role, body, created_at: '2026-12-10 09:00:00' })];
      return route.fulfill({ status: 201, json: { id: 110, parent_id: 101, ok: true } });
    }
    if (req.method() !== 'GET') calls.push(`${req.method()} ${p}`);
    return route.fulfill({ json: {} });
  });
  await page.goto('/articles/edit/41');
  if (dark) await expect(page.locator('html')).toHaveClass(/dark/);
  const entry = page.getByTestId('article-review-open');
  await expect(entry).toBeVisible();
  return entry;
}

const noSideScroll = async (page, width) => {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
};

for (const width of [1440, 390]) {
  for (const dark of [false, true]) {
    const name = `${width}-${dark ? 'dark' : 'light'}`;

    test(`AR7 to AR7B by keyboard: open, reply, send, close, at ${name}`, async ({ page, request }, info) => {
      const entry = await open(page, request, { width, dark });
      await expect(entry).toContainText('Review comments · 2 open');
      await entry.focus();
      await page.keyboard.press('Enter');
      const sheet = page.getByRole('dialog', { name: 'Review comments' });
      await expect(sheet).toBeVisible();
      await expect(sheet.getByRole('heading', { name: 'Review comments', level: 2 })).toBeFocused();
      await expect(sheet.getByTestId('review-note')).toContainText('The note is not a comment, so it has no reply box.');
      await expect(sheet.getByTestId('review-filter-open')).toContainText('Open (2)');
      await expect(sheet.getByTestId('review-filter-resolved')).toContainText('Resolved (1)');
      await expect(sheet.getByRole('article', { name: 'Comment 2, open' })).toContainText('General comment');
      await expect(sheet.getByTestId('review-footer')).toContainText('0 of 2 open comments answered');
      if (width < 500) {
        for (const id of ['review-reply-open', 'review-filter-open', 'review-close']) {
          expect((await sheet.getByTestId(id).first().boundingBox()).height, id).toBeGreaterThanOrEqual(44);
        }
        expect((await sheet.boundingBox()).width).toBeLessThanOrEqual(width);
        await noSideScroll(page, width);
      }
      await page.screenshot({ path: info.outputPath(`ar7-${name}.png`) });
      const axe = await new AxeBuilder({ page }).include('#review-sheet').analyze();
      expect(axe.violations.map((v) => v.id)).toEqual([]);

      const first = sheet.getByRole('article', { name: 'Comment 1, open' });
      await first.getByTestId('review-reply-open').focus();
      await page.keyboard.press('Enter');
      // AR10B: on a phone the box is pinned at the sheet's foot, Send in view; on desktop it is in the thread.
      const area = width < 500 ? sheet.getByTestId('review-phone-box') : first;
      const box = area.getByTestId('review-reply-text');
      await expect(box).toBeFocused();
      await expect(area.getByTestId('review-reply-send')).toBeDisabled();
      await expect(area).toContainText('You can’t edit or delete a reply after you send it.');
      // AR7: while composing, Send is the one filled action; Publish… in the toolbar is outlined.
      if (width >= 500) {
        const filled = (l) => l.evaluate((el) => getComputedStyle(el).backgroundColor !== 'rgba(0, 0, 0, 0)' && !/^rgb\(255, 255, 255\)$/.test(getComputedStyle(el).backgroundColor));
        expect(await filled(page.getByTestId('article-publish-open'))).toBe(false);
      }
      await page.keyboard.type(REPLY);
      await expect(area.getByTestId('review-reply-counter')).toHaveText(`${REPLY.length} / 5,000`);
      const send = area.getByTestId('review-reply-send');
      await expect(send).toBeInViewport();
      if (width < 500) expect((await send.boundingBox()).height).toBeGreaterThanOrEqual(44);
      await page.screenshot({ path: info.outputPath(`ar7-box-${name}.png`) });
      await send.focus();
      await page.keyboard.press('Enter');
      await expect(page.getByText('Reply sent. [Rae Reviewer] gets a notice; your text stays here.')).toBeVisible();
      // The toast never covers the sheet's footer (the answered count and Send for review again).
      const [t, f] = [await page.getByTestId('toast-message').boundingBox(), await sheet.getByTestId('review-footer').boundingBox()];
      expect(t.x + t.width <= f.x || t.x >= f.x + f.width || t.y + t.height <= f.y || t.y >= f.y + f.height, JSON.stringify({ t, f })).toBe(true);
      await expect(first.getByTestId('review-reply').filter({ hasText: REPLY })).toContainText('you');
      await expect(first).toContainText('Sent · just now');
      await expect(first.getByTestId('review-reply-open')).toBeFocused();
      await expect(sheet.getByTestId('review-footer')).toContainText('1 of 2 open comments answered');
      await page.screenshot({ path: info.outputPath(`ar7b-${name}.png`) });

      await sheet.getByRole('heading', { name: 'Review comments', level: 2 }).focus();
      await page.keyboard.press('Escape');
      await expect(sheet).toBeHidden();
      await expect(entry).toBeFocused();
      // The box closed with the sheet: Publish… is filled again.
      await expect(page.getByTestId('article-publish-open')).toHaveClass(/bg-violet-600/);
    });
  }
}

test('AR9G: a removed comment keeps the typed text, says nothing was posted and focuses Copy your text', async ({ page, request }, info) => {
  const entry = await open(page, request, { width: 390, dark: false, reply: 'comment_not_found' });
  await entry.click();
  const first = page.getByRole('article', { name: 'Comment 1, open' });
  await first.getByTestId('review-reply-open').click();
  const area = page.getByTestId('review-phone-box');
  await area.getByTestId('review-reply-text').fill(REPLY);
  await area.getByTestId('review-reply-send').click();
  await expect(area.getByRole('alert')).toContainText('That comment was removed. Nothing was posted.');
  await expect(area.getByTestId('review-reply-text')).toHaveValue(REPLY);
  await expect(area.getByRole('button', { name: 'Copy your text' })).toBeFocused();
  await expect(area.getByTestId('review-reply-send')).toBeDisabled();
  await page.screenshot({ path: info.outputPath('ar9g-390-light.png') });
});

test('AR9E: an admin on someone else’s article reads every thread and gets no reply control', async ({ page, request }, info) => {
  const entry = await open(page, request, { width: 1440, dark: false, admin: true });
  await entry.click();
  const sheet = page.getByRole('dialog', { name: 'Review comments' });
  await expect(sheet.getByTestId('review-read-only')).toContainText('Admins reply in the review panel');
  await expect(sheet.getByRole('link', { name: 'Open review panel' })).toHaveAttribute('href', '/admin/articles/41');
  await expect(sheet.getByTestId('review-thread')).toHaveCount(3);
  await expect(sheet.getByTestId('review-reply-open')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('ar9e-1440-light.png') });
});

test('AR8: no comments says so, with Send for review, at 390 dark', async ({ page, request }, info) => {
  const entry = await open(page, request, { width: 390, dark: true, comments: [] });
  await expect(entry).toContainText('Review comments · 0 comments');
  await entry.click();
  const sheet = page.getByRole('dialog', { name: 'Review comments' });
  await expect(sheet.getByTestId('review-empty')).toContainText('No review comments on this article');
  await expect(sheet.getByRole('button', { name: 'Send for review' })).toBeVisible();
  await noSideScroll(page, 390);
  await page.screenshot({ path: info.outputPath('ar8-390-dark.png') });
});

for (const width of [1440, 390]) {
  test(`AR7C: Eadwyn drafts into the box by keyboard; Accept places it, Discard drops it, only Send posts, at ${width}`, async ({ page, request }, info) => {
    const calls = [];
    const entry = await open(page, request, { width, dark: width < 500, calls });
    await entry.click();
    const sheet = page.getByRole('dialog', { name: 'Review comments' });
    const first = sheet.getByRole('article', { name: 'Comment 1, open' });
    await first.getByTestId('review-reply-open').click();
    const area = width < 500 ? sheet.getByTestId('review-phone-box') : first;
    await area.getByTestId('review-reply-text').fill('[Thanks.]');
    const draft = area.getByTestId('review-eadwyn-draft');
    if (width < 500) expect((await draft.boundingBox()).height).toBeGreaterThanOrEqual(44);
    await draft.focus();
    await page.keyboard.press('Enter');
    const card = area.getByRole('group', { name: 'Proposal from Eadwyn: a reply to comment 1' });
    await expect(card).toContainText(REPLY);
    await expect(card).toContainText('Charged $0.002 of $0.004 held · the rest is released');
    expect(calls).toEqual(['quote', 'assist:{"option":"draft:article-reply","input":{"comment_id":101}}']);
    await page.screenshot({ path: info.outputPath(`ar7c-${width}.png`) });
    const axe = await new AxeBuilder({ page }).include('#review-sheet').analyze();
    expect(axe.violations.flatMap((v) => v.nodes.map((x) => `${v.id}: ${x.target.join(' ')}`))).toEqual([]);

    // Discard: nothing placed, focus back on the control.
    await card.getByTestId('review-eadwyn-discard').click();
    await expect(card).toBeHidden();
    await expect(draft).toBeFocused();
    await expect(area.getByTestId('review-reply-text')).toHaveValue('[Thanks.]');

    // Again, then Accept: placed after the typed text, Send focused, nothing posted yet.
    await page.keyboard.press('Enter');
    await card.getByTestId('review-eadwyn-accept').click();
    await expect(area.getByTestId('review-reply-text')).toHaveValue(`[Thanks.]\n\n${REPLY}`);
    await expect(area.getByTestId('review-reply-send')).toBeFocused();
    expect(calls.filter((c) => c === 'reply')).toEqual([]);
    expect(calls.filter((c) => c.startsWith('decide:'))).toEqual(['decide:discard', 'decide:accept']);
    await page.keyboard.press('Enter');
    await expect(page.getByText('Reply sent. [Rae Reviewer] gets a notice; your text stays here.')).toBeVisible();
    expect(calls.filter((c) => c === 'reply')).toEqual(['reply']);
  });
}

test('AR7C: an admin on someone else’s article has no Eadwyn control (no reply box at all)', async ({ page, request }) => {
  const entry = await open(page, request, { width: 1440, dark: false, admin: true });
  await entry.click();
  await expect(page.getByTestId('review-eadwyn-draft')).toHaveCount(0);
});

test('042: an unsent reply survives closing the sheet and comes back in that thread; Cancel clears it', async ({ page, request }) => {
  const entry = await open(page, request, { width: 1440, dark: false });
  await entry.click();
  let first = page.getByRole('article', { name: 'Comment 1, open' });
  await first.getByTestId('review-reply-open').click();
  await first.getByTestId('review-reply-text').fill('[Half a reply]');
  await page.getByTestId('review-close').click();
  await expect(page.getByTestId('review-sheet')).toBeHidden();
  await entry.click();
  first = page.getByRole('article', { name: 'Comment 1, open' });
  await first.getByTestId('review-reply-open').click();
  await expect(first.getByTestId('review-reply-text')).toHaveValue('[Half a reply]');
  await expect(page.getByRole('article', { name: 'Comment 2, open' }).getByTestId('review-reply-text')).toHaveCount(0);
  await first.getByRole('button', { name: 'Cancel' }).click();
  await first.getByTestId('review-reply-open').click();
  await expect(first.getByTestId('review-reply-text')).toHaveValue('');
});

test('048: a network failure shows no success, keeps the text, and Try again sends it once', async ({ page, request }) => {
  const calls = [];
  const entry = await open(page, request, { width: 1440, dark: false, reply: 'network_once', calls });
  await entry.click();
  const first = page.getByRole('article', { name: 'Comment 1, open' });
  await first.getByTestId('review-reply-open').click();
  await first.getByTestId('review-reply-text').fill(REPLY);
  await first.getByTestId('review-reply-send').click();
  await expect(first.getByRole('alert')).toContainText('Couldn’t send. Nothing was posted.');
  await expect(first.getByTestId('review-reply-text')).toHaveValue(REPLY);
  await expect(page.getByText('Reply sent.', { exact: false })).toHaveCount(0);
  await expect(first).not.toContainText('Sent · just now');
  await first.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText('Reply sent. [Rae Reviewer] gets a notice; your text stays here.')).toBeVisible();
  expect(calls.filter((c) => c === 'reply')).toEqual(['reply', 'reply']);
  await expect(first.getByTestId('review-reply').filter({ hasText: REPLY })).toHaveCount(1);
});

test('050: Send for review again opens Publish… and the article stays Changes requested', async ({ page, request }) => {
  const calls = [];
  const entry = await open(page, request, { width: 1440, dark: false, calls });
  await entry.click();
  await page.getByTestId('review-send-again').click();
  await expect(page.getByTestId('review-sheet')).toBeHidden();
  const publish = page.getByRole('dialog', { name: 'Publish…' });
  await expect(publish).toBeVisible();
  await expect(publish.getByRole('button', { name: 'Send again' })).toBeVisible();
  // Opening Publish… sends nothing: the author still chooses Send again there.
  await expect(page.getByText('changes requested').first()).toBeVisible();
  expect(calls.filter((c) => /submit|status|publish/.test(c))).toEqual([]);
});

// ─────────────────────────────────────────────── continuation (11 Dec): the passage and a resolved thread

const selection = (page) => page.evaluate(() => {
  const el = document.activeElement;
  return el && el.tagName === 'TEXTAREA' ? el.value.slice(el.selectionStart, el.selectionEnd) : null;
});

for (const width of [1440, 390]) {
  test(`Jump to passage selects the unchanged quotation in the editor, at ${width}`, async ({ page, request }) => {
    const entry = await open(page, request, { width, dark: false });
    await entry.click();
    const sheet = page.getByRole('dialog', { name: 'Review comments' });
    await sheet.getByRole('article', { name: 'Comment 1, open' }).getByTestId('review-jump').click();
    expect(await selection(page)).toBe('[Most first hires fail within a year');
    // On a phone the sheet steps aside so the passage is in view.
    if (width < 500) await expect(sheet).toBeHidden();
  });
}

test('a passage the article has moved on from is quoted as it was, with no Jump', async ({ page, request }) => {
  const entry = await open(page, request, { width: 1440, dark: false });
  await entry.click();
  const third = page.getByRole('dialog', { name: 'Review comments' }).getByRole('article', { name: 'Comment 3, resolved' });
  await third.getByRole('button', { name: 'Show ›' }).click();
  await expect(third.getByTestId('review-passage-changed')).toHaveText('Passage changed since the comment · quoted as it was');
  await expect(third).toContainText('“[our ops lead owned payroll”');
  await expect(third.getByTestId('review-jump')).toHaveCount(0);
});

test('a reply on a resolved thread: the reopen line, then it posts once and the open count does not move', async ({ page, request }) => {
  const calls = [];
  const entry = await open(page, request, { width: 1440, dark: false, calls });
  await entry.click();
  const sheet = page.getByRole('dialog', { name: 'Review comments' });
  const third = sheet.getByRole('article', { name: 'Comment 3, resolved' });
  await third.getByRole('button', { name: 'Show ›' }).click();
  await expect(third).toContainText('This thread is resolved. The reviewer can reopen it.');
  await third.getByTestId('review-reply-open').click();
  await third.getByTestId('review-reply-text').fill('[Spelled out in the second paragraph now.]');
  await third.getByTestId('review-reply-send').click();
  await expect(third.getByTestId('review-reply').filter({ hasText: '[Spelled out in the second paragraph now.]' })).toContainText('you');
  expect(calls.filter((c) => c.startsWith('reply'))).toEqual(['reply:103']);
  await expect(sheet.getByTestId('review-filter-resolved')).toContainText('Resolved (1)');
  await expect(sheet.getByTestId('review-footer')).toContainText('0 of 2 open comments answered');
});
