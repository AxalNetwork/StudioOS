/**
 * D9816 (#9816) — Expertise › Profile drafts in a real browser at 1440 and 390,
 * light and dark (canvas D4823-p2, EX-17 to EX-22). Each test names the board
 * state it holds, and checks keyboard focus: the Publish and Discard confirms
 * open on Cancel, keep Tab inside, and Escape returns focus to the button that
 * opened them.
 *
 * Every `/api/` request is answered here from one in-memory advisor with the
 * Worker's draft rules (`advisors_profile_draft.ts`). A second, signed-out
 * browser context stands for another viewer: it opens the public page
 * `/advisors/:uid` before and after Publish. Sample content only; nothing
 * leaves 127.0.0.1.
 *
 * Screenshots are written only when `D9816_SHOTS` names a folder; they are not
 * baselines and are never committed (frontend/tests/visual/README.md).
 */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { prepare } from './_editor.mjs';
import { ADMIN } from './_approvals.mjs';

const NOW = new Date('2026-11-29T12:00:00Z');
const DESK = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const SHOTS = process.env.D9816_SHOTS || '';
const UID = 'advisor-a';

const PUBLISHED = {
  id: 41, uid: UID, display_name: '[Advisor A]', headline: '[Fintech operator and payments advisor]',
  bio: '[I advise seed-stage fintech founders on payments operations, licensing and their first operations hires.]',
  expertise: ['[Payments operations]', '[Licensing]'], sectors: ['[Payments]', '[Fintech infrastructure]'],
  stages: ['[Seed]', '[Series A]'], languages: ['[English]', '[German]'], country: '[Germany]', timezone: 'Europe/Berlin',
  availability_note: null, headshot_url: null, linkedin_url: null, updated_at: '2026-11-12T09:00:00Z',
};
const DRAFTED = {
  ...PUBLISHED,
  headline: '[Payments advisor, former COO, helping fintech founders scale payments operations]',
  bio: '[I spent eight years running payments operations at [Sample Co]. I now advise seed and Series A fintech founders.]',
  sectors: ['[Payments]', '[Fintech infrastructure]', '[Embedded finance]'],
};

function world({ draft = 'saved', stale = false, stale_since = null } = {}) {
  const w = { published: { ...PUBLISHED }, draft: null, log: [] };
  if (draft === 'saved') w.draft = { revision: 'rev-1', base_revision: PUBLISHED.updated_at, updated_at: '2026-11-27T10:42:00Z', stale, stale_since, profile: { ...DRAFTED } };
  return w;
}

async function serve(page, w, { signedIn = true } = {}) {
  if (signedIn) await page.addInitScript((u) => { try { localStorage.setItem('user', JSON.stringify(u)); } catch { /* storage off */ } }, { ...ADMIN, role: 'admin' });
  await page.route((u) => u.hostname === '127.0.0.1' && u.pathname.startsWith('/api/'), async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace(/^\/api\/mentors\//, '/api/advisors/');
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    const body = () => { try { return JSON.parse(req.postData() || '{}'); } catch { return {}; } };
    if (path === '/api/auth/me') return signedIn ? json({ ...ADMIN, role: 'admin' }) : json({ detail: 'Not signed in' }, 401);
    if (path === '/api/advisors/me/profile-draft') {
      const m = req.method();
      if (m === 'GET') return w.draftReadFailed ? json({ detail: 'Synthetic draft read unavailable' }, 500) : json({ draft: w.draft });
      if (m === 'PATCH') {
        const b = body(); const { revision, ...fields } = b;
        w.log.push('PATCH draft');
        if ((w.draft?.revision ?? null) !== (revision ?? null)) return json({ code: 'profile_draft_conflict', message: 'The profile or draft changed.' }, 409);
        if (w.draft?.stale) return json({ code: 'profile_draft_stale', message: 'Stale.' }, 409);
        w.draft = { revision: `rev-${w.log.length + 1}`, base_revision: w.published.updated_at, updated_at: '2026-11-29T11:58:00Z', stale: false, profile: { ...(w.draft?.profile || w.published), ...fields } };
        return json({ draft: w.draft });
      }
      if (m === 'DELETE') { w.log.push('DELETE draft'); w.draft = null; return json({ draft: null }); }
    }
    if (path === '/api/advisors/me/profile-draft/publish') {
      w.log.push('POST publish');
      if (!w.draft || w.draft.stale) return json({ code: 'profile_draft_stale', message: 'Stale.' }, 409);
      w.published = { ...w.draft.profile, updated_at: '2026-11-29T12:00:00Z' };
      w.draft = null;
      return json(w.published);
    }
    if (path === '/api/advisors/me') {
      if (w.licenceRefused) return json({ code: 'advisor_licence_required' }, 403);
      if (req.method() !== 'GET') { w.log.push(`${req.method()} advisors/me`); return json(w.published); }
      return json(w.published);
    }
    if (path === `/api/advisors/${UID}`) return json(w.published);
    if (req.method() !== 'GET') return json({ ok: true });
    return json({ items: [], total: 0 });
  });
}

async function open(page, request, w, { viewport = DESK, dark = false } = {}) {
  await page.setViewportSize(viewport);
  await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' });
  await prepare(page, request);
  await page.clock.setFixedTime(NOW);
  const theme = dark ? 'dark' : 'light';
  await page.addInitScript((t) => { try { localStorage.setItem('axal_appearance_v1', JSON.stringify({ theme: t })); } catch { /* storage off */ } }, theme);
  await serve(page, w);
  await page.route('**/api/settings/appearance', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ theme }) }));
  await page.goto('/expertise/profile');
  await expect(page.getByTestId('profile-status')).toBeVisible();
}

async function shot(page, name) {
  if (!SHOTS) return;
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: false });
}

const insideDialog = (page, testid) => page.evaluate((id) => Boolean(document.activeElement?.closest(`[data-testid="${id}"]`)), testid);

/** New live-transition notices pass the same WCAG tags as the full Expertise suite. */
async function liveStateA11y(page, testid) {
  const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .include(`[data-testid="${testid}"]`).analyze();
  expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
  expect(await page.evaluate(() => {
    const el = document.scrollingElement || document.documentElement;
    return Math.max(0, el.scrollWidth - el.clientWidth, document.body.scrollWidth - document.documentElement.clientWidth);
  })).toBe(0);
}


for (const [label, viewport] of [['1440', DESK], ['390', PHONE]]) {
  for (const dark of [false, true]) {
    const tag = `${label}-${dark ? 'dark' : 'light'}`;

    test(`EX-17/EX-18 ${tag}: the draft is private until Publish; another viewer sees the change only after it`, async ({ page, request, browser }) => {
      const w = world();
      await open(page, request, w, { viewport, dark });
      await expect(page.getByTestId('profile-status')).toHaveAttribute('data-phase', 'draft');
      await expect(page.getByTestId('profile-summary')).toHaveText('3 changes to publish: Headline, Bio, Sectors');
      await expect(page.getByTestId('profile-tags-sectors')).toHaveText('added [Embedded finance]');
      await shot(page, `${viewport === PHONE ? 'EX21a' : dark ? 'EX22a' : 'EX17a'}-${tag}`);

      const viewer = await browser.newContext({ viewport });
      const other = await viewer.newPage();
      await serve(other, w, { signedIn: false });
      await other.goto(`/advisors/${UID}`);
      await expect(other.getByText(PUBLISHED.headline).first()).toBeVisible();
      await expect(other.getByText(DRAFTED.headline)).toHaveCount(0);

      const publish = page.getByTestId('profile-publish');
      await publish.focus();
      await page.keyboard.press('Enter');
      const dlg = page.getByTestId('profile-publish-confirm');
      await expect(dlg).toBeVisible();
      await expect(page.getByTestId('profile-publish-cancel')).toBeFocused();
      for (let i = 0; i < 3; i += 1) { await page.keyboard.press('Tab'); expect(await insideDialog(page, 'profile-publish-confirm')).toBe(true); }
      await shot(page, `${viewport === PHONE ? 'EX21b' : 'EX18a'}-${tag}`);
      await page.keyboard.press('Escape');
      await expect(dlg).toBeHidden();
      await expect(publish).toBeFocused();

      await publish.click();
      await page.getByTestId('profile-publish-submit').click();
      await expect(page.getByTestId('profile-toast')).toContainText('Profile published. Founders now see these changes.');
      await expect(page.getByTestId('profile-status')).toHaveAttribute('data-phase', 'none');
      await shot(page, `EX18b-${tag}`);
      expect(w.log).toEqual(['POST publish']);

      await other.reload();
      await expect(other.getByText(DRAFTED.headline).first()).toBeVisible();
      await viewer.close();
    });

    test(`EX-17B/EX-18C ${tag}: an edit is unsaved until Save draft; Discard asks first, with Cancel focused`, async ({ page, request }) => {
      const w = world();
      await open(page, request, w, { viewport, dark });
      await page.getByTestId('advisor-profile-headline').fill('[Payments operator, ex-[Sample Co]]');
      await expect(page.getByTestId('profile-unsaved')).toBeVisible();
      await expect(page.getByTestId('profile-publish')).toBeDisabled();
      await shot(page, `EX17b-${tag}`);
      await page.getByTestId('advisor-profile-save').click();
      await expect(page.getByTestId('profile-unsaved')).toHaveCount(0);
      expect(w.log).toEqual(['PATCH draft']);
      expect(w.published.headline).toBe(PUBLISHED.headline);

      const discard = page.getByTestId('profile-discard');
      // The saved fields may render before the pending request's busy state clears.
      // focus() itself does not wait for a disabled control to become enabled.
      await expect(discard).toBeEnabled();
      await discard.focus();
      await expect(discard).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('profile-discard-cancel')).toBeFocused();
      await expect(page.getByTestId('profile-discard-confirm')).toContainText('Your 3 unpublished changes are deleted (Headline, Bio, Sectors).');
      await shot(page, `EX18c-${tag}`);
      await page.getByTestId('profile-discard-submit').click();
      await expect(page.getByTestId('profile-toast')).toContainText('Draft discarded.');
      await expect(page.getByTestId('advisor-profile-headline')).toHaveValue(PUBLISHED.headline);
      await shot(page, `EX18d-${tag}`);
    });

    test(`EX-20A ${tag}: a stale draft offers Discard only`, async ({ page, request }) => {
      const w = world({ stale: true });
      await open(page, request, w, { viewport, dark });
      await expect(page.getByTestId('profile-status')).toHaveAttribute('data-phase', 'stale');
      await expect(page.getByTestId('profile-stale')).toBeVisible();
      await expect(page.getByTestId('advisor-profile-save')).toBeDisabled();
      await expect(page.getByTestId('profile-publish')).toBeDisabled();
      await expect(page.getByTestId('advisor-profile-headline')).toHaveAttribute('readonly', '');
      await shot(page, `${viewport === PHONE ? 'EX21d' : dark ? 'EX22b' : 'EX20a'}-${tag}`);
      expect(w.log).toEqual([]);
    });
  }
}

for (const [label, viewport] of [['1440', DESK], ['390', PHONE]]) for (const dark of [false, true]) {
  const tag = `${label}-${dark ? 'dark' : 'light'}`;
  test(`EX-20A attribution ${tag}: recorded source/time and unknown source stay distinct without writes`, async ({ page, request }) => {
    const w = world({ stale: true, stale_since: { source: 'mentor_profile', at: '2026-11-20T08:00:00.000Z' } });
    await open(page, request, w, { viewport, dark });
    const notice = page.getByTestId('profile-stale');
    await expect(notice).toContainText('Changed from Mentor profile. Changed 20 Nov 2026, 08:00 UTC.');
    await expect(page.getByTestId('advisor-profile-save')).toBeDisabled();
    await expect(page.getByTestId('profile-publish')).toBeDisabled();
    await notice.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await shot(page, `stale-recorded-${tag}`);
    w.draft.stale_since = { source: null, at: '2026-11-24T08:00:00.000Z' };
    await page.reload();
    await expect(notice).toContainText('Which page changed it is not recorded. Changed 24 Nov 2026, 08:00 UTC.');
    await notice.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await shot(page, `stale-unknown-source-${tag}`);
    expect(w.log).toEqual([]);
    expect(w.published.headline).toBe(PUBLISHED.headline);
  });
  test(`EX-20 refusal ${tag}: unreadable draft retries without writes; missing licence is Refused`, async ({ page, request }) => {
    const w = world(); w.draftReadFailed = true;
    await open(page, request, w, { viewport, dark });
    await expect(page.getByTestId('profile-status')).toHaveAttribute('data-phase', 'unreadable');
    const failure = page.getByTestId('profile-unreadable');
    await expect(failure).toContainText('Editing is paused');
    await expect(page.getByTestId('advisor-profile-headline')).toHaveAttribute('readonly', '');
    await expect(page.getByTestId('advisor-profile-save')).toBeDisabled();
    await failure.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await shot(page, `draft-unreadable-${tag}`);
    w.draftReadFailed = false;
    await failure.getByRole('button', { name: 'Try again' }).press('Enter');
    await expect(page.getByTestId('profile-status')).toHaveAttribute('data-phase', 'draft');
    await expect(failure).toHaveCount(0);
    w.licenceRefused = true;
    await page.reload();
    const refused = page.getByTestId('advisor-licence-required');
    await expect(refused).toContainText('Refused');
    await expect(refused).toContainText('Expertise needs the Advisor licence');
    await expect(refused.getByRole('button', { name: 'Try again' })).toHaveCount(0);
    await expect(page.getByTestId('advisor-profile-save')).toHaveCount(0);
    await shot(page, `profile-refused-${tag}`);
    expect(w.log).toEqual([]);
  });
}

test('EX-19A: with no draft, Save draft starts one and Publish is not offered yet', async ({ page, request }) => {
  const w = world({ draft: null });
  await open(page, request, w);
  await expect(page.getByTestId('profile-status')).toHaveAttribute('data-phase', 'none');
  await expect(page.getByTestId('profile-publish')).toHaveCount(0);
  await expect(page.getByTestId('advisor-profile-save')).toBeDisabled();
  await page.getByTestId('advisor-profile-headline').fill('[A new headline]');
  await shot(page, 'EX19a-1440-light');
  await page.getByTestId('advisor-profile-save').click();
  await expect(page.getByTestId('profile-status')).toHaveAttribute('data-phase', 'draft');
  expect(w.published.headline).toBe(PUBLISHED.headline);
});


for (const [label, viewport] of [['1440', DESK], ['390', PHONE]]) for (const dark of [false, true]) {
  const tag = `${label}-${dark ? 'dark' : 'light'}`;
  const move = (w) => {
    w.published = { ...w.published, headline: '[Published somewhere else]', updated_at: '2026-11-29T11:00:00Z' };
    w.draft = { ...w.draft, stale: true, stale_since: { source: 'admin_support', at: '2026-11-29T11:00:00Z' } };
  };
  test(`EX-20 live Save ${tag}: unavailable details Retry reads metadata, preserves text and pauses writes`, async ({ page, request }) => {
    const w = world(); await open(page, request, w, { viewport, dark });
    await page.getByTestId('advisor-profile-headline').fill('[Typed text stays through Retry]');
    move(w); w.draftReadFailed = true;
    await page.getByTestId('advisor-profile-save').click();
    const failure = page.getByTestId('profile-stale-details-unreadable');
    await expect(failure).toContainText('Unavailable');
    await expect(page.getByTestId('advisor-profile-headline')).toHaveValue('[Typed text stays through Retry]');
    await expect(page.getByTestId('advisor-profile-headline')).toHaveAttribute('readonly', '');
    await expect(page.getByTestId('advisor-profile-save')).toBeDisabled();
    await expect(page.getByTestId('profile-publish')).toBeDisabled();
    await failure.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await liveStateA11y(page, 'profile-stale');
    await shot(page, `stale-live-unavailable-${tag}`);
    w.draftReadFailed = false;
    await failure.getByRole('button', { name: 'Try again' }).press('Enter');
    const stale = page.getByTestId('profile-stale');
    await expect(stale).toContainText('Changed from Admin support.');
    await expect(stale).toContainText('29 Nov 2026, 11:00 UTC.');
    await expect(page.getByTestId('profile-founder-headline')).toHaveText('[Published somewhere else]');
    await expect(page.getByTestId('advisor-profile-headline')).toHaveValue('[Typed text stays through Retry]');
    await stale.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await liveStateA11y(page, 'profile-stale');
    await shot(page, `stale-live-recovered-${tag}`);
    expect(w.log).toEqual(['PATCH draft']);
    expect(w.published.headline).toBe('[Published somewhere else]');
  });

  test(`EX-20 live Publish ${tag}: Discard reloads the current profile and ignores a delayed stale reply`, async ({ page, request }) => {
    const w = world(); await open(page, request, w, { viewport, dark }); move(w);
    const snapshot = JSON.stringify({ draft: w.draft });
    let release; const gate = new Promise((resolve) => { release = resolve; }); let hold = true;
    const path = /\/api\/(?:advisors|mentors)\/me\/profile-draft$/;
    await page.route(path, async (route) => {
      if (route.request().method() === 'GET' && hold) {
        hold = false; await gate;
        return route.fulfill({ status: 200, contentType: 'application/json', body: snapshot });
      }
      return route.fallback();
    });
    try {
      await page.getByTestId('profile-publish').click();
      await page.getByTestId('profile-publish-submit').click();
      await expect(page.getByTestId('profile-stale-checking')).toBeVisible();
      await expect(page.getByTestId('profile-toast')).toHaveCount(0);
      const discard = page.getByTestId(viewport === PHONE ? 'profile-discard' : 'profile-stale-discard');
      await expect(discard).toBeEnabled(); await discard.focus(); await expect(discard).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('profile-discard-cancel')).toBeFocused();
      await page.getByTestId('profile-discard-submit').click();
      await expect(page.getByTestId('profile-status')).toHaveAttribute('data-phase', 'none');
      await expect(page.getByTestId('advisor-profile-headline')).toHaveValue('[Published somewhere else]');
      const reply = page.waitForResponse((r) => path.test(new URL(r.url()).pathname) && r.request().method() === 'GET');
      release(); await reply;
      await expect(page.getByTestId('profile-stale')).toHaveCount(0);
      await expect(page.getByTestId('profile-status')).toHaveAttribute('data-phase', 'none');
      await expect(page.getByTestId('advisor-profile-headline')).toHaveValue('[Published somewhere else]');
      expect(w.draft).toBeNull(); expect(w.log).toEqual(['POST publish', 'DELETE draft']);
      await shot(page, `stale-live-discarded-${tag}`);
    } finally { release(); }
  });
}


for (const [label, viewport] of [['1440', DESK], ['390', PHONE]]) for (const dark of [false, true]) {
  const tag = `${label}-${dark ? 'dark' : 'light'}`;
  test(`EX-20 replacement ${tag}: one Reload action, no obsolete Discard, with typed edits kept until explicit reload`, async ({ page, request }) => {
    const w = world(); await open(page, request, w, { viewport, dark });
    await page.getByTestId('advisor-profile-headline').fill('[My edit before replacement]');
    w.published = { ...w.published, headline: '[Published somewhere else]', updated_at: '2026-11-29T11:00:00Z' };
    w.draft = { ...w.draft, stale: true };
    let replace = true;
    await page.route(/\/api\/(?:advisors|mentors)\/me\/profile-draft$/, (route) => {
      if (route.request().method() === 'GET' && replace) {
        replace = false; w.draft = { ...w.draft, revision: 'rev-replacement', stale: false, profile: { ...w.draft.profile, headline: '[Replacement private text]' } };
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ draft: w.draft }) });
      }
      return route.fallback();
    });
    await page.getByTestId('advisor-profile-save').click();
    const conflict = page.getByTestId('profile-conflict');
    await expect(conflict).toBeVisible();
    await expect(page.getByTestId('profile-stale')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Discard draft/ })).toHaveCount(0);
    await expect(page.getByTestId('advisor-profile-headline')).toHaveValue('[My edit before replacement]');
    await expect(page.getByTestId('advisor-profile-save')).toBeDisabled();
    await conflict.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await liveStateA11y(page, 'profile-conflict');
    await shot(page, `stale-live-replacement-${tag}`);
    const reload = conflict.getByRole('button', { name: 'Reload draft' });
    await reload.focus(); await expect(reload).toBeFocused(); await page.keyboard.press('Enter');
    await expect(page.getByTestId('advisor-profile-headline')).toHaveValue('[Replacement private text]');
    await expect(page.getByTestId('advisor-profile-headline')).toBeEditable();
    await expect(page.getByTestId('profile-founder-headline')).toHaveText('[Published somewhere else]');
    expect(w.log).toEqual(['PATCH draft']);
  });
}


for (const [label, viewport] of [['1440', DESK], ['390', PHONE]]) for (const dark of [false, true]) {
  const tag = `${label}-${dark ? 'dark' : 'light'}`;
  test(`EX-20 replacement ${tag}: a failed Reload keeps the typed text and conflict, and Try again adopts the replacement once both reads succeed`, async ({ page, request }) => {
    // S39 (#9816): the published read succeeding while the draft read failed used to put the published profile over the typed text.
    const w = world(); await open(page, request, w, { viewport, dark });
    await page.getByTestId('advisor-profile-headline').fill('[My edit before replacement]');
    w.published = { ...w.published, headline: '[Published somewhere else]', updated_at: '2026-11-29T11:00:00Z' };
    w.draft = { ...w.draft, stale: true };
    let replace = true;
    await page.route(/\/api\/(?:advisors|mentors)\/me\/profile-draft$/, (route) => {
      if (route.request().method() === 'GET' && replace) {
        replace = false; w.draft = { ...w.draft, revision: 'rev-replacement', stale: false, profile: { ...w.draft.profile, headline: '[Replacement private text]' } };
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ draft: w.draft }) });
      }
      return route.fallback();
    });
    await page.getByTestId('advisor-profile-save').click();
    const conflict = page.getByTestId('profile-conflict');
    await expect(conflict).toBeVisible();
    w.draftReadFailed = true;
    const reload = conflict.getByRole('button', { name: 'Reload draft' });
    await reload.focus(); await page.keyboard.press('Enter');
    const unreadable = page.getByTestId('profile-conflict-reload-unreadable');
    await expect(unreadable).toBeVisible();
    await expect(page.getByTestId('advisor-profile-headline')).toHaveValue('[My edit before replacement]');
    await expect(page.getByTestId('profile-conflict-kept')).toContainText('[My edit before replacement]');
    await expect(page.getByTestId('advisor-profile-save')).toBeDisabled();
    await expect(page.getByTestId('profile-publish')).toBeDisabled();
    await conflict.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await liveStateA11y(page, 'profile-conflict');
    await shot(page, `stale-live-reload-failed-${tag}`);
    w.draftReadFailed = false;
    const retry = unreadable.getByRole('button', { name: 'Try again' });
    await retry.focus(); await expect(retry).toBeFocused(); await page.keyboard.press('Enter');
    await expect(page.getByTestId('advisor-profile-headline')).toHaveValue('[Replacement private text]');
    await expect(conflict).toHaveCount(0);
    await expect(page.getByTestId('profile-founder-headline')).toHaveText('[Published somewhere else]');
    expect(w.log).toEqual(['PATCH draft']);
  });
}


/** The replacement conflict both cases below start from: typed text, a stale save, and a draft replaced elsewhere. */
async function toReplacement(page, w) {
  await page.getByTestId('advisor-profile-headline').fill('[My edit before replacement]');
  w.published = { ...w.published, headline: '[Published somewhere else]', updated_at: '2026-11-29T11:00:00Z' };
  w.draft = { ...w.draft, stale: true };
  let replace = true;
  await page.route(/\/api\/(?:advisors|mentors)\/me\/profile-draft$/, (route) => {
    if (route.request().method() === 'GET' && replace) {
      replace = false; w.draft = { ...w.draft, revision: 'rev-replacement', stale: false, profile: { ...w.draft.profile, headline: '[Replacement private text]' } };
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ draft: w.draft }) });
    }
    if (route.request().method() === 'GET' && w.draftReadRefused) return route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ code: 'advisor_licence_required' }) });
    return route.fallback();
  });
  await page.getByTestId('advisor-profile-save').click();
  await expect(page.getByTestId('profile-conflict')).toBeVisible();
}

for (const [label, viewport] of [['1440', DESK], ['390', PHONE]]) for (const dark of [false, true]) {
  const tag = `${label}-${dark ? 'dark' : 'light'}`;
  test(`EX-20 replacement ${tag}: a refused Reload says Refused, offers no Try again, keeps the text and writes nothing`, async ({ page, request }) => {
    const w = world(); await open(page, request, w, { viewport, dark });
    await toReplacement(page, w);
    w.draftReadRefused = true;
    const conflict = page.getByTestId('profile-conflict');
    const reload = conflict.getByRole('button', { name: 'Reload draft' });
    await reload.focus(); await page.keyboard.press('Enter');
    const refused = page.getByTestId('profile-conflict-reload-unreadable');
    await expect(refused).toBeVisible();
    await expect(refused.getByRole('button', { name: 'Try again' })).toHaveCount(0);
    await expect(page.getByTestId('advisor-profile-headline')).toHaveValue('[My edit before replacement]');
    await expect(page.getByTestId('profile-conflict-kept')).toContainText('[My edit before replacement]');
    await conflict.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await liveStateA11y(page, 'profile-conflict');
    await shot(page, `stale-live-reload-refused-${tag}`);
    expect(w.log).toEqual(['PATCH draft']);
  });

  test(`EX-20 replacement ${tag}: after a Reload, the next Save lands on the reloaded draft and nothing is published`, async ({ page, request }) => {
    const w = world(); await open(page, request, w, { viewport, dark });
    await toReplacement(page, w);
    const reload = page.getByTestId('profile-conflict').getByRole('button', { name: 'Reload draft' });
    await reload.focus(); await page.keyboard.press('Enter');
    await expect(page.getByTestId('advisor-profile-headline')).toHaveValue('[Replacement private text]');
    await page.getByTestId('advisor-profile-headline').fill('[After the reload]');
    await page.getByTestId('advisor-profile-save').click();
    await expect(page.getByTestId('profile-conflict')).toHaveCount(0);
    await expect.poll(() => w.draft?.profile?.headline).toBe('[After the reload]');
    await expect(page.getByTestId('profile-founder-headline')).toHaveText('[Published somewhere else]');
    expect(w.log).toEqual(['PATCH draft', 'PATCH draft']);
    expect(w.log).not.toContain('POST publish');
  });
}
