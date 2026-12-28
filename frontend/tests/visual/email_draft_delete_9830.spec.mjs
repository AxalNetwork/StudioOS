/**
 * D9830 (#9830) — deleting an email draft in a real browser, from its row and
 * from the composer, at 1440 and 390, light and dark (canvas Email Draft
 * Delete, EM11 to EM15). Each test names the board state it holds. The bar is
 * keyboard focus: the row's ⋯ opens a menu that Escape closes back onto ⋯; the
 * confirm opens with Cancel focused, Tab stays inside it, Escape returns focus
 * to the ⋯ that opened it, and after a delete focus lands on "Draft an email".
 *
 * Every `/api/` request is answered here by a local mail stub with synthetic
 * drafts (bracketed people and text). Nothing is sent: the stub has no send
 * route, and the spec never presses Send. No model runs. Nothing leaves
 * 127.0.0.1. Each version's DELETE answer (200, 404, 500) is set per test.
 *
 * Screenshots are written only when `D9830_SHOTS` names a folder; they are not
 * baselines and are never committed (frontend/tests/visual/README.md).
 */
import { test, expect } from '@playwright/test';
import { prepare } from './_editor.mjs';
import { ADMIN } from './_approvals.mjs';

const NOW = new Date('2026-11-29T12:00:00Z');
const DESK = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const SHOTS = process.env.D9830_SHOTS || '';
const PERSON = 'interviewee:11';
const PACK = { person: { ref: PERSON, kind: 'interviewee', name: '[Sia Andersen]', relationship: 'customer' }, items: [{ ref: 'interview:11', label: '[Interview 12 Oct]', as_of: '2026-10-12', selected: true }] };

const v = (uid, over = {}) => ({ uid, parent_uid: null, family_uid: `${uid[0]}1`, person: PERSON, intent: 'thank_follow_up', tone: 'warm', length: 'short', subject: '[Intro: what Atlas Orchard built since Demo Day]',
  body: '[Hi, we met at Demo Day. A short note on what Atlas Orchard has built since.]', instruction: null,
  sources: [{ ref: PERSON, label: 'Customer research · [Sia Andersen]' }, { ref: 'interview:11', label: '[Interview 12 Oct]' }],
  blocks: [], model: 'm', cost: { charged_microusd: 140_000 }, created_at: '2026-10-10 09:00:00', edit: null, ...over });
const drafts = () => [
  v('a1'), v('a2', { parent_uid: 'a1', created_at: '2026-10-10 09:05:00' }),
  v('a3', { parent_uid: 'a2', created_at: '2026-10-11 10:00:00', edit: { to: '[sia@example.test]', subject: '[Intro: what Atlas Orchard built since Demo Day]', body: '[Hi, we met at Demo Day. Since then Atlas Orchard reached 42 paying customers.]', revision: 1, at: '2026-10-11 10:30:00' } }),
  v('b1', { subject: '[Follow-up on the pilot]', body: '[A short follow-up on the pilot terms.]', created_at: '2026-11-20 08:00:00', cost: { charged_microusd: null } }),
];
const SENT = { page: 1, per_page: 20, total: 1, items: [{ uid: 's1', to: '[sia@example.test]', subject: '[Intro: what Atlas Orchard built since Demo Day]', sent_at: '2026-10-12T09:40:00Z', status: 'sent', error: null, draft_uid: 'a2', person: PERSON, quoted: ['[KPI board]'] }] };

/**
 * The local mail stub. `store` is the live draft list, so a delete takes the
 * version out and the next read shows what is left. `del(uid, n)` gives that
 * version's answer on its n-th call; `sent` is `'ok' | 'slow' | 'fail'`.
 */
async function install(page, { store, del = () => 200, sent = 'ok', log = [], theme = 'light' }) {
  await page.addInitScript((u) => { try { localStorage.setItem('user', JSON.stringify(u)); } catch { /* storage off */ } }, ADMIN);
  const seen = {};
  let release;
  const held = new Promise((r) => { release = r; });
  await page.route((u) => u.hostname === '127.0.0.1' && u.pathname.startsWith('/api/'), async (route) => {
    const req = route.request();
    const x = new URL(req.url());
    const path = x.pathname;
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/api/auth/me') return json(ADMIN);
    if (path === '/api/settings/appearance') return json({ theme });
    if (path === '/api/mail/accounts') return json({ accounts: [{ uid: 'acc-1', address: '[me@example.test]', provider: 'gmail', status: 'connected', can_send: true, can_read: false }], providers: { gmail: true } });
    if (path === '/api/mail/shares') return json({ items: [] });
    if (path === '/api/mail/people') return json({ profile: 'founder', groups: [{ key: 'research', label: 'Customer research', people: [{ ref: PERSON, name: '[Sia Andersen]', role: null, source: 'Customer research', last_contact: '2026-10-12' }] }] });
    if (path === '/api/mail/context') return json(PACK);
    if (path === '/api/mail/sent') {
      if (sent === 'fail') return json({ detail: 'Unavailable' }, 503);
      if (sent === 'slow') await held;
      return json(SENT);
    }
    if (path === '/api/mail/drafts' && req.method() === 'POST') return json({ estimate: { hold_microusd: 20_000, model: 'm', kind: 'draft', quote: 'q', expires_at: '2099-01-01T00:00:00Z' }, sources: [], blocks: [] });
    if (path === '/api/mail/drafts') {
      const person = x.searchParams.get('person');
      return json({ drafts: store.filter((d) => !person || d.person === person).sort((p, q) => q.created_at.localeCompare(p.created_at)), more: false });
    }
    const whole = /^\/api\/mail\/drafts\/([^/]+)\/family$/.exec(path);
    if (whole) {
      const at = store.find((d) => d.uid === decodeURIComponent(whole[1]));
      if (!at) return json({ code: 'not_found', message: 'Draft not found.' }, 404);
      const all = at.family_uid ? store.filter((d) => d.family_uid === at.family_uid) : [at];
      return json({ family_uid: at.family_uid, complete: true, versions: [...all].sort((p, q) => p.created_at.localeCompare(q.created_at))
        .map((d) => ({ uid: d.uid, created_at: d.created_at, edited: Boolean(d.edit), cost: d.cost, has_sources: d.sources.length > 0 })) });
    }
    const one = /^\/api\/mail\/drafts\/([^/]+)$/.exec(path);
    if (one && req.method() === 'DELETE') {
      const uid = decodeURIComponent(one[1]);
      seen[uid] = (seen[uid] ?? 0) + 1;
      log.push(`DELETE ${uid}`);
      const s = del(uid, seen[uid]);
      if (s === 200) { const i = store.findIndex((d) => d.uid === uid); if (i >= 0) store.splice(i, 1); return json({ ok: true }); }
      return json(s === 404 ? { code: 'not_found', message: 'Draft not found.' } : { detail: 'Unavailable' }, s);
    }
    if (path.startsWith('/api/mail/send')) return json({ detail: 'The stub sends nothing.' }, 403);
    if (req.method() !== 'GET') return json({ ok: true });
    return json({ items: [], total: 0 });
  });
  return { release: () => release() };
}

async function open(page, request, { viewport = DESK, dark = false, ...opts }) {
  await page.setViewportSize(viewport);
  await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' });
  await prepare(page, request);
  await page.clock.setFixedTime(NOW);
  const theme = dark ? 'dark' : 'light';
  await page.addInitScript((t) => { try { localStorage.setItem('axal_appearance_v1', JSON.stringify({ theme: t })); } catch { /* storage off */ } }, theme);
  const stub = await install(page, { ...opts, theme });
  await page.goto(`/email?person=${encodeURIComponent(PERSON)}`);
  await expect(page.getByTestId('email-thread')).toBeVisible();
  return stub;
}

async function shot(page, name, el = null) {
  if (!SHOTS) return;
  if (el) await el.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: false });
}

const insideConfirm = (page) => page.evaluate(() => Boolean(document.activeElement?.closest('[data-testid="draft-delete-confirm"]')));
const introRow = (page) => page.getByTestId('thread-draft').filter({ hasText: 'Intro' });

for (const [label, viewport] of [['1440', DESK], ['390', PHONE]]) {
  for (const dark of [false, true]) {
    const tag = `${label}-${dark ? 'dark' : 'light'}`;
    const phone = viewport === PHONE;

    test(`EM11/EM12 ${tag}: the row's ⋯ menu, the confirm on Cancel, and Delete removing each version once`, async ({ page, request }) => {
      const store = drafts(); const log = [];
      await open(page, request, { store, log, viewport, dark });
      const row = introRow(page);
      await expect(row.getByTestId('thread-draft-sent')).toHaveText('✓ Sent 2026-10-12');
      await expect(page.getByTestId('thread-draft')).toHaveCount(2);

      const more = row.getByTestId('thread-draft-actions-button');
      await more.focus();
      await page.keyboard.press('Enter');
      await expect(row.getByTestId('thread-draft-menu-open')).toBeFocused();
      await page.keyboard.press('ArrowDown');
      await expect(row.getByTestId('thread-draft-menu-delete')).toBeFocused();
      await shot(page, `${phone ? 'EM14A' : dark ? 'EM15' : 'EM11'}-${tag}`, row);
      await page.keyboard.press('Escape');
      await expect(more).toBeFocused();

      await page.keyboard.press('Enter');
      await page.keyboard.press('End');
      await page.keyboard.press('Enter');
      const dlg = page.getByTestId('draft-delete-confirm');
      await expect(dlg).toBeVisible();
      await expect(page.getByTestId('draft-delete-cancel')).toBeFocused();
      await expect(dlg).toContainText('All 3 versions, including your edits.');
      await expect(dlg).toContainText('The email you sent on 2026-10-12 stays in your sent log.');
      await expect(dlg).toContainText('The $0.4200 Eadwyn charged to write it is not returned.');
      await expect(dlg).toContainText('This cannot be undone.');
      for (let i = 0; i < 3; i += 1) { await page.keyboard.press('Tab'); expect(await insideConfirm(page)).toBe(true); }
      await shot(page, `${phone ? 'EM14B' : dark ? 'EM15-confirm' : 'EM12'}-${tag}`);
      await page.keyboard.press('Escape');
      await expect(dlg).toBeHidden();
      await expect(more).toBeFocused();
      expect(log).toEqual([]);

      await more.click();
      await row.getByTestId('thread-draft-menu-delete').click();
      await page.getByTestId('draft-delete-submit').click();
      await expect(page.getByTestId('draft-toast')).toHaveText('Draft deleted.');
      expect(log).toEqual(['DELETE a1', 'DELETE a2', 'DELETE a3']);
      await expect(page.getByTestId('thread-draft')).toHaveCount(1);
      await expect(page.getByTestId('write-with-eadwyn')).toBeFocused();
      await shot(page, `EM12B-${tag}`);
    });

    test(`EM13C ${tag}: a part failure says how many went, and Try again deletes only the rest`, async ({ page, request }) => {
      const store = drafts(); const log = [];
      await open(page, request, { store, log, viewport, dark, del: (uid, n) => (uid === 'a3' && n === 1 ? 500 : 200) });
      const row = introRow(page);
      await row.getByTestId('thread-draft-actions-button').click();
      await row.getByTestId('thread-draft-menu-delete').click();
      await page.getByTestId('draft-delete-submit').click();
      const result = page.getByTestId('draft-delete-result');
      await expect(result).toHaveText('◐2 of 3 versions deleted. 1 could not be deleted. The draft stays listed with the version left.');
      await expect(page.getByTestId('draft-delete-retry')).toBeFocused();
      await shot(page, `${dark ? 'EM15B' : 'EM13C-part'}-${tag}`);
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('draft-toast')).toHaveText('Draft deleted.');
      expect(log).toEqual(['DELETE a1', 'DELETE a2', 'DELETE a3', 'DELETE a3']);
    });

    test(`EM11B/EM12C ${tag}: from the composer, an unsaved edit asks first; the sheet closes before the toast`, async ({ page, request }) => {
      const store = drafts(); const log = [];
      await page.route('**/api/mail/drafts/b1', (r) => (r.request().method() === 'PATCH' ? new Promise(() => {}) : r.fallback()));
      await open(page, request, { store, log, viewport, dark });
      await page.getByTestId('thread-draft').filter({ hasText: 'Follow-up' }).getByTestId('thread-draft-open').click();
      await expect(page.getByTestId('compose-draft-view')).toBeVisible();
      await page.getByLabel('Subject').fill('[Follow-up on the pilot, edited]');
      const more = page.getByTestId('compose-actions-button');
      await more.click();
      await page.getByTestId('compose-menu-delete').click();
      await expect(page.getByTestId('draft-delete-confirm')).toContainText('Your latest edit is not saved. Delete anyway?');
      await expect(page.getByTestId('draft-delete-cancel')).toBeFocused();
      await expect(page.getByTestId('draft-delete-cancel')).toHaveText('Keep editing');
      await shot(page, `${phone ? 'EM14C' : 'EM13C-unsaved'}-${tag}`);
      await page.keyboard.press('Escape');
      await expect(more).toBeFocused();
      await expect(page.getByLabel('Subject')).toHaveValue('[Follow-up on the pilot, edited]');
      await more.click();
      await page.getByTestId('compose-menu-delete').click();
      await page.getByTestId('draft-delete-submit').click();
      await expect(page.getByTestId('compose-sheet')).toBeHidden();
      await expect(page.getByTestId('draft-toast')).toHaveText('Draft deleted.');
      expect(log).toEqual(['DELETE b1']);
      await shot(page, `EM12C-${tag}`);
    });
  }
}

test('EM13C: every version already gone reads "Already deleted"; Close reads the drafts again', async ({ page, request }) => {
  const store = drafts(); const log = [];
  await open(page, request, { store, log, del: (uid) => { if (uid.startsWith('a')) { const i = store.findIndex((d) => d.uid === uid); store.splice(i, 1); } return 404; } });
  const row = introRow(page);
  await row.getByTestId('thread-draft-actions-button').click();
  await row.getByTestId('thread-draft-menu-delete').click();
  await page.getByTestId('draft-delete-submit').click();
  await expect(page.getByTestId('draft-delete-confirm')).toContainText('Already deleted');
  await expect(page.getByTestId('draft-delete-result')).toContainText('This draft was already deleted, maybe in another tab.');
  await expect(page.getByTestId('draft-delete-close')).toBeFocused();
  await shot(page, 'EM13C-gone-1440-light');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('thread-draft')).toHaveCount(1);
});

test('EM13C: a failed delete says nothing was deleted, with Try again', async ({ page, request }) => {
  const store = drafts(); const log = [];
  await open(page, request, { store, log, del: () => 500 });
  const row = introRow(page);
  await row.getByTestId('thread-draft-actions-button').click();
  await row.getByTestId('thread-draft-menu-delete').click();
  await page.getByTestId('draft-delete-submit').click();
  await expect(page.getByTestId('draft-delete-result')).toContainText('Nothing was deleted.');
  await expect(page.getByTestId('draft-delete-retry')).toBeFocused();
  await shot(page, 'EM13C-failed-1440-light');
  expect(log).toEqual(['DELETE a1', 'DELETE a2', 'DELETE a3']);
});

test('EM13A: while the sent read is pending the drafts show a bar, never "not sent"', async ({ page, request }) => {
  const store = drafts();
  const stub = await open(page, request, { store, sent: 'slow' });
  await expect(page.getByTestId('thread-draft')).toHaveCount(2);
  await expect(page.getByTestId('thread-draft-sent')).toHaveCount(2);
  for (const bar of await page.getByTestId('thread-draft-sent').all()) await expect(bar).toHaveAttribute('data-state', 'reading');
  await expect(page.getByTestId('email-thread')).not.toContainText(/not sent|never sent/i);
  await shot(page, 'EM13A-1440-light');
  stub.release();
  await expect(introRow(page).getByTestId('thread-draft-sent')).toHaveText('✓ Sent 2026-10-12');
});

test('EM13: a failed sent read is Unreadable on the rows and in the confirm', async ({ page, request }) => {
  const store = drafts();
  await open(page, request, { store, sent: 'fail' });
  await expect(introRow(page).getByTestId('thread-draft-sent')).toHaveText('Sent: unreadable');
  await introRow(page).getByTestId('thread-draft-actions-button').click();
  await introRow(page).getByTestId('thread-draft-menu-delete').click();
  await expect(page.getByTestId('draft-delete-confirm')).toContainText('Whether it was sent could not be read. Mail you sent stays in your sent log either way.');
  await shot(page, 'EM13-sent-unreadable-1440-light');
});

test('EM11C: Eadwyn proposes deleting the sent draft; Accept opens the confirm and deletes nothing itself', async ({ page, request }) => {
  const store = drafts(); const log = [];
  await open(page, request, { store, log });
  const card = page.getByTestId('draft-proposal');
  await expect(card).toContainText('Delete the draft?');
  await expect(card).toContainText('Eadwyn never deletes anything itself.');
  await shot(page, 'EM11C-1440-light', card);
  await page.getByTestId('draft-proposal-accept').click();
  await expect(page.getByTestId('draft-delete-confirm')).toBeVisible();
  await expect(page.getByTestId('draft-delete-cancel')).toBeFocused();
  expect(log).toEqual([]);
});

test('EM13 empty: the last draft deleted leaves the conversation with no draft rows', async ({ page, request }) => {
  const store = drafts().filter((d) => d.uid === 'b1'); const log = [];
  await open(page, request, { store, log, viewport: PHONE });
  await page.getByTestId('thread-draft-actions-button').click();
  await page.getByTestId('thread-draft-menu-delete').click();
  await page.getByTestId('draft-delete-submit').click();
  await expect(page.getByTestId('draft-toast')).toHaveText('Draft deleted.');
  await expect(page.getByTestId('thread-draft')).toHaveCount(0);
  expect(log).toEqual(['DELETE b1']);
  await shot(page, 'EM13D-390-light');
});
