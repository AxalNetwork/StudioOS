/**
 * D8678 (#8678) — HQ › Team in a real browser at 1440 and 390, light and dark (canvas "HQ Team Inline
 * Instructions", boards HTM01 to HTM12). Three scenarios, each test naming the boards it holds:
 *
 *   A  HQ only (HTM01, HTM01B, HTM01C · phone HTM10, HTM10K): the scope, search and people lead.
 *   B  An eligible branch account (HTM02 to HTM06C · phone HTM10B to HTM10G, HTM10J; dark HTM12):
 *      row actions named for their row, each detail explaining itself, Review before Send, the
 *      step-up as shipped, and focus back on the initiating row.
 *   C  An interrupted invitation (HTM07 to HTM07C · phone HTM10H): Retry invitation explains itself.
 *
 * Every `/api/` request is answered here by a local stub with synthetic, bracketed people and branch
 * codes. Nothing reaches a branch, nobody is emailed and no tab is opened: the spec never presses
 * Begin on Support. Screenshots are written only when `D8678_SHOTS` names a folder; they are not
 * baselines and are never committed (frontend/tests/visual/README.md).
 */
import { test, expect } from '@playwright/test';
import { prepare } from './_editor.mjs';
import { ADMIN } from './_approvals.mjs';

const NOW = new Date('2026-11-27T09:14:00Z');
const DESK = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const SHOTS = process.env.D8678_SHOTS || '';

const HQ = [
  { user_id: 7, name: '[Iris Chen]', email: 'iris@example.com', is_active: 1, rung: 'clear', super_admin: 1, licence: null, last_active_at: '2026-11-27 08:00:00' },
  { user_id: 8, name: '[Tom Becker]', email: 'tom@example.com', is_active: 1, rung: 'clear', super_admin: 0, licence: null, last_active_at: '2026-11-26 17:00:00' },
  { user_id: 9, name: '[Ana Lopes]', email: 'ana@example.com', is_active: 1, rung: 'clear', super_admin: 0, licence: null, last_active_at: '2026-11-25 12:00:00' },
];
const MEMBER = { id: 51, name: '[Dr. Jonas Weber]', email: 'jonas@example.com', role: 'advisor', is_active: 1, kyc_status: 'approved' };
const BR_ADMIN = { id: 41, name: '[Paul Weber]', email: 'paul@example.com', role: 'admin', is_active: 1, kyc_status: 'approved' };
const base = { items: HQ, total: 3, active: 3, ladder_readable: true, licences_available: true, registry_available: true };
const ok = (code, results) => ({ code, binding: `BRANCH_${code.toUpperCase()}`, status: 'ok', data: { results, truncated: false }, as_of: '2026-11-27T09:14:00Z' });
const CODES = ['fr', 'de', 'nd', 'ib', 'bx', 'ng'];

function roster(scenario, q) {
  if (scenario === 'A') return { ...base, no_branches: true, searched: false, branches: [] };
  if (!q) {
    return { ...base, no_branches: false, searched: false, branches: CODES.map((code) => ({ code, status: 'not_asked' })),
      branches_coverage: { total: 6, asked: 0, answered: 0, complete: false, unreadable: [], not_deployed: [], not_asked: CODES } };
  }
  return { ...base, no_branches: false, searched: true,
    branches: [ok('fr', [MEMBER]), ok('de', [BR_ADMIN]), ok('nd', []), ok('ib', []), ok('bx', []), { code: 'ng', status: 'unreadable', reason: 'ng did not answer. This is not a claim that nobody there matched.' }],
    branches_coverage: { total: 6, asked: 6, answered: 5, complete: false, unreadable: ['ng'], not_deployed: [], not_asked: [] } };
}
const MOVE = {
  uid: 'mvop_8678', from: 'fr', to: 'ib', status: 'invite_failed', moved_out: true, attempts: 1,
  target: { name: '[Maya Ruiz]', email: 'maya@example.com', role: 'founder' },
  last_error_code: 'destination_unreachable', last_error: 'ib could not be reached, so nothing was done there. Try again in a moment.',
  invitation: null, records_note: 'Projects, deals and documents stay with fr.', updated_at: '2026-11-26 16:40:00',
};

async function install(page, { scenario, log, theme, moveAnswers = [] }) {
  await page.addInitScript((u) => { try { localStorage.setItem('user', JSON.stringify(u)); } catch { /* storage off */ } }, ADMIN);
  await page.route((u) => u.hostname === '127.0.0.1' && u.pathname.startsWith('/api/'), async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/api/auth/me') return json(ADMIN);
    if (path === '/api/settings/appearance') return json({ theme });
    if (path === '/api/admin/hq/admins') return json(roster(scenario, url.searchParams.get('q')));
    if (path === '/api/admin/account-moves') return json({ items: scenario === 'C' ? [MOVE] : [] });
    if (req.method() === 'POST') {
      log.push(`${req.method()} ${path}`);
      if (/\/retry-invitation$/.test(path)) {
        return json({ operation: { ...MOVE, status: 'invited', attempts: 2 }, retried: true,
          invited: { ok: true, stored: true, uid: 'inv_1', email_sent: false, reason: null, invite_link: 'https://ib.example/invite/k7q2-9fd1-0b3e' } });
      }
      if (/\/move$/.test(path)) {
        const next = moveAnswers.shift() || 'ok';
        if (next === 'step_up') return json({ code: 'step_up_required', error: 'step_up_required', message: 'Confirm it’s you to continue.', ttl_minutes: 15 }, 403);
        return json({ from: 'fr', to: 'ib', moved_out: true, target: { id: 51, name: MEMBER.name, email: MEMBER.email, role: 'advisor' },
          invited: { ok: true, stored: true, uid: 'inv_2', email_sent: true }, operation: { uid: 'mvop_2', recoverable: true }, records_note: 'Records stay on fr.' });
      }
      if (/\/unbind$/.test(path)) return json({ ok: true, unbound: [{ id: 41 }] });
      return json({ detail: 'The stub does not do that.' }, 403);
    }
    return json({ items: [], total: 0 });
  });
}

async function open(page, request, { viewport, dark, scenario, ...opts }) {
  await page.setViewportSize(viewport);
  await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' });
  await prepare(page, request);
  await page.clock.setFixedTime(NOW);
  const theme = dark ? 'dark' : 'light';
  await page.addInitScript((t) => { try { localStorage.setItem('axal_appearance_v1', JSON.stringify({ theme: t })); } catch { /* storage off */ } }, theme);
  await install(page, { scenario, theme, ...opts });
  await page.goto('/admin/hq-team');
  await expect(page.getByTestId('hq-team-scope')).toBeVisible();
}

async function shot(page, name, el = null) {
  if (!SHOTS) return;
  if (el) await el.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: false });
}
const activeName = (page) => page.evaluate(() => document.activeElement?.getAttribute('aria-label') || document.activeElement?.textContent?.trim() || '');
const focusInside = (page, sel) => page.evaluate((s) => Boolean(document.activeElement?.closest(s)), sel);
async function search(page, q) {
  await page.getByLabel('Find a person').fill(q);
  await expect(page.getByTestId('hq-team-on-branches')).toBeVisible();
}

for (const [label, viewport] of [['1440', DESK], ['390', PHONE]]) {
  for (const dark of [false, true]) {
    const tag = `${label}-${dark ? 'dark' : 'light'}`;
    const phone = viewport === PHONE;

    test(`A · HTM01/HTM01B/HTM01C${phone ? '/HTM10/HTM10K' : ''} ${tag}: HQ only leads with scope, search and people`, async ({ page, request }) => {
      const log = [];
      await open(page, request, { viewport, dark, scenario: 'A', log });
      const scope = page.getByTestId('hq-team-scope');
      await expect(scope).toContainText('None provisioned');
      await expect(scope).toContainText('none of them applies here');
      await expect(page.getByText('Moving an account between branches closes it')).toHaveCount(0);
      await expect(page.getByRole('button', { name: /^(Move|Support|Unbind) / })).toHaveCount(0);
      // The scope summary sits above the search, and the search above the people, inside the first screen.
      const top = async (loc) => (await loc.boundingBox()).y;
      expect(await top(scope)).toBeLessThan(await top(page.getByLabel('Find a person')));
      expect(await top(page.getByLabel('Find a person'))).toBeLessThan(await top(page.getByRole('heading', { name: 'Axal VC HQ' })));
      expect(await top(page.getByLabel('Find a person'))).toBeLessThan(viewport.height);
      await shot(page, `${phone ? 'HTM10' : dark ? 'HTM01-dark' : 'HTM01'}-${tag}`);

      const summary = page.getByText('How branch actions work');
      await summary.focus();
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('hq-team-branch-actions')).toHaveAttribute('open', '');
      await expect(page.getByTestId('hq-team-branch-actions')).toContainText('Changes nothing on the account.');
      await shot(page, `${phone ? 'HTM10K' : 'HTM01B'}-${tag}`);

      const so = page.getByRole('button', { name: 'Sign out [Tom Becker] everywhere' });
      await so.focus();
      await page.keyboard.press('Enter');
      const detail = page.getByTestId('hq-team-revoke-detail');
      await expect(detail).toBeVisible();
      await expect(detail.getByRole('heading', { name: 'Sign [Tom Becker] out everywhere' })).toBeFocused();
      await expect(detail).toContainText('Before you confirm');
      await expect(detail).toContainText('Changes nothing else: their role, licence and access stay as they are.');
      if (phone) {
        await expect(detail).toHaveAttribute('role', 'dialog');
        for (let i = 0; i < 6; i += 1) { await page.keyboard.press('Tab'); expect(await focusInside(page, '[data-testid="hq-team-revoke-detail"]')).toBe(true); }
      }
      await shot(page, `${phone ? 'HTM10-signout' : 'HTM01C'}-${tag}`, detail);
      await page.keyboard.press('Escape');
      await expect(detail).toBeHidden();
      await expect(so).toBeFocused();
      expect(log).toEqual([]);
    });

    test(`B · HTM02/HTM03–HTM03D/HTM06C${phone ? '/HTM10B/HTM10C/HTM10D/HTM10J' : ''} ${tag}: Move explains itself, reviews, steps up, and returns focus`, async ({ page, request }) => {
      const log = [];
      await open(page, request, { viewport, dark, scenario: 'B', log, moveAnswers: ['step_up', 'ok'] });
      await expect(page.getByTestId('hq-team-branch-idle')).toContainText('Ready to search: fr, de, nd, ib, bx, ng.');
      await search(page, 'weber');
      for (const name of ['Support [Dr. Jonas Weber] on fr', 'Move [Dr. Jonas Weber] from fr', 'Support [Paul Weber] on de', 'Unbind [Paul Weber] from de']) {
        await expect(page.getByRole('button', { name })).toBeVisible();
      }
      await expect(page.getByRole('button', { name: 'Move [Paul Weber] from de' })).toHaveCount(0);
      await expect(page.getByTestId('hq-team-branch-none')).toHaveText('Nothing matched on nd, ib, bx.');
      await shot(page, `${phone ? 'HTM10B' : 'HTM02'}-${tag}`, page.getByTestId('hq-team-on-branches'));

      const move = page.getByRole('button', { name: 'Move [Dr. Jonas Weber] from fr' });
      await move.focus();
      await page.keyboard.press('Enter');
      const detail = page.getByTestId('hq-team-move-detail');
      await expect(detail.getByRole('heading', { name: 'Move [Dr. Jonas Weber] to another branch' })).toBeFocused();
      await expect(detail).toContainText('Closes the account on fr.');
      await expect(detail).toContainText('When you confirm');
      await expect(detail.getByRole('radio', { name: /ng/ })).toBeDisabled();
      await expect(page.getByTestId('hq-team-move-review')).toBeDisabled();
      await shot(page, `${phone ? 'HTM10C' : 'HTM03'}-${tag}`, detail);

      // Cancel from the detail: focus back on the row's Move (HTM06C, HTM10J).
      await page.keyboard.press('Escape');
      await expect(detail).toBeHidden();
      await expect(move).toBeFocused();
      await expect(page.getByTestId('hq-team-action-closed').first()).toHaveText('Move closed. Nothing was changed.');
      await shot(page, `${phone ? 'HTM10J' : 'HTM06C'}-${tag}`, move);

      await page.keyboard.press('Enter');
      await detail.getByRole('radio', { name: /ib/ }).check();
      await detail.getByRole('textbox').fill('Relocated to Madrid; joins the [Iberia] advisor bench');
      await page.getByTestId('hq-team-move-review').click();
      const review = page.getByTestId('hq-team-move-dialog');
      await expect(review).toBeVisible();
      await expect(page.getByTestId('hq-team-move-dialog-back')).toBeFocused();
      await expect(review).toContainText('Move [Dr. Jonas Weber] from fr to ib?');
      for (let i = 0; i < 3; i += 1) { await page.keyboard.press('Tab'); expect(await focusInside(page, '[data-testid="hq-team-move-dialog"]')).toBe(true); }
      await shot(page, `${phone ? 'HTM10D' : 'HTM03B'}-${tag}`);
      await page.keyboard.press('Escape');
      await expect(review).toBeHidden();
      await expect(page.getByTestId('hq-team-move-review')).toBeFocused();
      expect(log).toEqual([]);

      // Confirm: the route asks for a step-up first, as shipped (HTM03C).
      await page.getByTestId('hq-team-move-review').click();
      await page.getByTestId('hq-team-move-dialog-confirm').click();
      await expect(page.getByRole('dialog', { name: "Confirm it's you" })).toBeVisible();
      await shot(page, `${phone ? 'HTM10-stepup' : 'HTM03C'}-${tag}`);
      await page.getByRole('dialog', { name: "Confirm it's you" }).getByRole('button', { name: 'Cancel' }).last().click();
      await expect(page.getByTestId('hq-team-move-refused')).toBeVisible();
      await expect(page.getByTestId('hq-team-move-refused')).toContainText('Nothing was moved.');
      await expect(page.getByTestId('hq-team-move-refused')).toBeFocused();
      await shot(page, `${phone ? 'HTM10-refused' : 'HTM06'}-${tag}`, page.getByTestId('hq-team-move-refused'));

      await page.getByTestId('hq-team-move-review').click();
      await page.getByTestId('hq-team-move-dialog-confirm').click();
      const outcome = page.getByTestId('hq-team-moved');
      await expect(outcome).toBeFocused();
      await expect(outcome).toContainText('Email sent: ib reports that its mailer sent the invitation.');
      expect(log.filter((l) => l.endsWith('/move'))).toHaveLength(2);
      await shot(page, `${phone ? 'HTM10-moved' : 'HTM03D'}-${tag}`, outcome);
    });

    test(`B · HTM04/HTM05–HTM05C${dark && !phone ? '/HTM12' : ''}${phone ? '/HTM10E/HTM10F/HTM10G' : ''} ${tag}: Support changes nothing, Unbind removes access`, async ({ page, request }) => {
      const log = [];
      await open(page, request, { viewport, dark, scenario: 'B', log });
      await search(page, 'weber');
      const support = page.getByRole('button', { name: 'Support [Dr. Jonas Weber] on fr' });
      await support.focus();
      await page.keyboard.press('Enter');
      const sd = page.getByTestId('hq-team-support-detail');
      await expect(sd.getByRole('heading', { name: 'Open a support session for [Dr. Jonas Weber]' })).toBeFocused();
      await expect(sd).toContainText('Changes nothing on the account');
      await expect(sd).toContainText('fr sends the person a security notice');
      await shot(page, `${phone ? 'HTM10E' : 'HTM04'}-${tag}`, sd);
      await page.keyboard.press('Escape');
      await expect(support).toBeFocused();

      const unbind = page.getByRole('button', { name: 'Unbind [Paul Weber] from de' });
      await unbind.focus();
      await page.keyboard.press('Enter');
      const ud = page.getByTestId('hq-team-unbind-detail');
      await expect(ud.getByRole('heading', { name: 'Unbind [Paul Weber] from de' })).toBeFocused();
      await expect(ud).toContainText('Removes access');
      await expect(ud).toContainText('Their role on de becomes Exploring.');
      await expect(ud).toContainText('No security notice is sent.');
      await expect(ud.getByRole('button', { name: 'Open Support instead' })).toBeVisible();
      await ud.getByRole('textbox').fill('Left [Axal Germany] on 20 Nov; licence owner asked HQ to remove access');
      await shot(page, `${phone ? 'HTM10F' : dark ? 'HTM12' : 'HTM05'}-${tag}`, ud);
      await page.getByTestId('hq-team-unbind-review').click();
      const review = page.getByRole('alertdialog');
      await expect(review).toBeVisible();
      await expect(page.getByTestId('hq-team-unbind-dialog-back')).toBeFocused();
      await shot(page, `${phone ? 'HTM10G' : 'HTM05B'}-${tag}`);
      await page.getByTestId('hq-team-unbind-dialog-confirm').click();
      const done = page.getByTestId('hq-team-unbound');
      await expect(done).toBeFocused();
      await expect(done).toContainText('[Paul Weber] is no longer an administrator of de');
      expect(log).toEqual(['POST /api/admin/branches/de/admins/41/unbind']);
      await shot(page, `${phone ? 'HTM10-unbound' : 'HTM05C'}-${tag}`, done);
    });

    test(`C · HTM07/HTM07B/HTM07C${phone ? '/HTM10H' : ''} ${tag}: an interrupted invitation, retried after its explanation`, async ({ page, request }) => {
      const log = [];
      await open(page, request, { viewport, dark, scenario: 'C', log });
      const moves = page.getByTestId('hq-team-moves');
      await expect(moves).toContainText('Moves to finish');
      await expect(moves).toContainText('1 open');
      const top = async (loc) => (await loc.boundingBox()).y;
      expect(await top(moves)).toBeLessThan(await top(page.getByLabel('Find a person')));
      await shot(page, `${phone ? 'HTM10-C' : 'HTM07'}-${tag}`, moves);

      const retry = page.getByRole('button', { name: 'Retry invitation for [Maya Ruiz] on ib' });
      await retry.focus();
      await page.keyboard.press('Enter');
      const rd = page.getByTestId('hq-team-move-retry-detail');
      await expect(rd.getByRole('heading', { name: 'Retry the invitation for [Maya Ruiz] on ib' })).toBeFocused();
      await expect(rd).toContainText('A retry cannot create a second.');
      await expect(rd).toContainText('attempt 2');
      await shot(page, `${phone ? 'HTM10H' : 'HTM07B'}-${tag}`, rd);
      await page.keyboard.press('Escape');
      await expect(rd).toBeHidden();
      await expect(retry).toBeFocused();
      expect(log).toEqual([]);

      await page.keyboard.press('Enter');
      await page.getByTestId('hq-team-move-retry-send').click();
      const card = page.getByTestId('hq-team-move-outcome');
      await expect(card).toBeFocused();
      await expect(card).toContainText('Invitation created on ib.');
      await expect(card).toContainText('Email not sent');
      await expect(page.getByTestId('hq-team-move-link')).toHaveText('https://ib.example/invite/k7q2-9fd1-0b3e');
      expect(log).toEqual(['POST /api/admin/account-moves/mvop_8678/retry-invitation']);
      await shot(page, `${phone ? 'HTM10-C-created' : 'HTM07C'}-${tag}`, card);
    });
  }
}
