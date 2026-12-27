/**
 * D10636 part 3 (#10636, canvas BWR-03, BWR-06, BWR-08, BWR-11): milestones on Build › KPI and in Project settings, at 1440
 * and 390, light and dark: axe, no page wider than the screen, 44px targets on a phone, the keyboard and where focus
 * goes. Every answer is made up here.
 *
 *   npm run build   (repo root)
 *   cd frontend && npx --no-install playwright test -c tests/visual/playwright.config.mjs milestone_evidence_10636.spec.mjs
 */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { CONSENT_VERSION } from '../../src/lib/cookieConsent.js';

const founder = { id: 10636, uid: 'u-1', name: 'Sample founder', role: 'founder', founder_id: 1, subscription_tier: 'growth', subscription_status: 'active' };
const project = { id: 7, uid: 'p-7', name: 'Sample venture', founder_id: 1, company_id: null, company: null, sector: 'Software' };
const PAT = { kind: 'person', uid: 'u-1', name: 'Sample founder' }, MAX = { kind: 'person', uid: 'u-2', name: 'Sample contributor' };
const LONG = 'Ten separate teams have each paid for one full calendar month, read from billing and not from sign-ups, with no refunds and no test accounts among them.';
const release = { uid: 'e1', revision: 3, kind: 'release', ref: '4', detail: { repository: 'sample/venture-app', tag: 'v1.4.0', published_at: '2026-12-01T10:00:00Z', url: 'https://example.test/v1', prerelease: false }, reviewed_by: null, recorded_by: PAT, recorded_at: '2026-12-03 10:00:00', withdrawn: null };
const work = { ref: 't-5', detail: { number: 5, title: 'Team plan checkout', reviewed_at: '2026-12-02 09:00:00' }, reviewed_by: MAX };
const row = (uid, title, over = {}) => ({ uid, title, description: null, due_on: '2027-01-31', state: 'open', closed_at: null, owner: PAT, outcome_metric: 'Paid team accounts, target ten', acceptance_condition: LONG, revision: 3, revised_at: '2026-12-03 12:00:00', evidence: [], ...over });
const rows = () => [row('m1', 'First ten paying team accounts', { evidence: [release] }), row('m2', 'Self-serve onboarding', { owner: MAX, revision: 1, evidence: [{ ...release, uid: 'e2', kind: 'reviewed_work', ...work }] }), row('m3', 'Mobile release', { outcome_metric: null, owner: null, due_on: null })];
const revision = (n, over) => ({ revision: n, kind: 'changed', at: `2026-12-0${n} 12:00:00`, actor: PAT, reason: null, changes: [], evidence: [], ...over });
const history = (uid) => ({ milestone: null, more: false, revisions: uid !== 'm1' ? [revision(1, { kind: 'created' })] : [
  revision(3, { reason: 'Billing keys arrive late', changes: [{ field: 'due_on', from: '2026-12-31', to: '2027-01-31' }], evidence: [release] }),
  revision(2, { changes: [{ field: 'acceptance_condition', from: 'Ten sign-ups', to: LONG }] }),
  revision(1, { kind: 'created', evidence: [{ ...release, uid: 'e0', revision: 1, withdrawn: { at: '2026-12-02 12:00:00', reason: 'Wrong release', by: MAX } }] })] });
const evidence = (state = 'connected') => ({ can_edit: true, milestones: rows(), sources: { releases: { state, items: [{ ref: '4', detail: release.detail }], more: false }, reviewed_work: { items: [work], more: false } } });

async function open(page, { width, theme = 'light', path, answer = () => null }) {
  const sent = [];
  await page.setViewportSize({ width, height: 900 });
  await page.addInitScript(({ user, consentVersion }) => {
    localStorage.setItem('token', 'synthetic-session'); localStorage.setItem('user', JSON.stringify(user));
    localStorage.setItem('axal_cookie_consent_v1', JSON.stringify({ version: consentVersion, decided: true, categories: { essential: true } }));
  }, { user: founder, consentVersion: CONSENT_VERSION });
  await page.route((url) => url.hostname !== '127.0.0.1', (route) => route.abort());
  await page.route('**/api/**', (route) => {
    const url = new URL(route.request().url()), at = url.pathname, method = route.request().method(), json = (body) => route.fulfill({ json: body });
    if (method !== 'GET') sent.push([method, at.replace('/api/teams/project/7/work/', ''), route.request().postDataJSON()]);
    const own = answer(method, at, sent); if (own) return route.fulfill(own);
    if (at === '/api/auth/me' || at === '/api/me') return json(founder);
    if (at === '/api/onboarding/progress') return json({ completed_at: '2026-12-01T00:00:00Z' });
    if (at === '/api/settings/appearance') return json({ theme });
    if (at === '/api/settings') return json({});
    if (at === '/api/projects' || at === '/api/projects/') return json([project]);
    if (at === '/api/projects/7') return json(project);
    if (at === '/api/projects/7/members') return json({ can_manage: true, members: [] });
    if (at === '/api/teams/project/7/work/milestone-evidence') return json(evidence());
    if (at === '/api/teams/project/7/work/milestones' && method === 'GET') return json({ milestones: rows() });
    if (at === '/api/teams/project/7/work/labels') return json({ labels: [] });
    if (at === '/api/teams/project/7/assignable') return json({ team: [{ ...PAT, open_tasks: 0 }, { ...MAX, open_tasks: 0 }] });
    const h = /^\/api\/teams\/project\/7\/work\/milestones\/(\w+)\/history$/.exec(at); if (h) return json(history(h[1]));
    if (/\/metrics(\/|$)/.test(at)) return json({ snapshots: [], items: [] });
    return route.fulfill({ status: 503, json: { error: 'unavailable' } });
  });
  await page.goto(path);
  return sent;
}
async function good(page, area, phone) {
  const found = await new AxeBuilder({ page }).include(area).analyze();
  expect(found.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  if (phone) for (const el of await page.locator(`${area} :is(button, input, select, textarea, .fb-ms-button):visible`).all()) expect(Math.round((await el.boundingBox()).height), await el.evaluate((n) => n.outerHTML.slice(0, 160))).toBeGreaterThanOrEqual(44);
}
const shoot = (page, name) => page.screenshot({ path: test.info().outputPath(`${name}.png`), fullPage: true });
const KPI = '/build/kpi?project_id=7', SETTINGS = '/projects/7/settings', AREA = '[data-testid="build-milestones"]', FORM = 'section[aria-label="Milestones"]';

for (const width of [1440, 390]) for (const theme of ['light', 'dark']) {
  const phone = width === 390;
  test(`milestones, evidence and revisions on KPI at ${width}px in ${theme}`, async ({ page }) => {
    await open(page, { width, theme, path: KPI });
    const area = page.locator(AREA), revisions = page.getByTestId('milestone-revisions');
    await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /dark/ : /^(?!.*\bdark\b)/);
    await expect(area).toContainText('First ten paying team accounts'); await expect(area.getByText('Not verified')).toHaveCount(3);
    await expect(area.getByRole('table')).toHaveCount(phone ? 0 : 1);
    await expect(area.getByRole('link', { name: 'Release v1.4.0' }).first()).toHaveAttribute('href', 'https://example.test/v1');
    await expect(revisions).toContainText('moved the deadline from 31 Dec 2026 to 31 Jan 2027. Reason: “Billing keys arrive late”');
    await expect(revisions).toContainText('Withdrawn 2 Dec 2026 by Sample contributor');
    // No cell's words run into the next column.
    expect(await area.locator('td, th').evaluateAll((cells) => cells.filter((c) => c.scrollWidth > c.clientWidth).map((c) => c.textContent))).toEqual([]);
    await good(page, AREA, phone); await shoot(page, `kpi-${width}-${theme}`);
    // The keyboard picks whose revisions are read, and focus stays on the pick.
    const pick = area.getByRole('button', { name: 'show the revisions of Self-serve onboarding' });
    await pick.focus(); await page.keyboard.press('Enter');
    await expect(revisions.getByRole('heading')).toHaveText('Revisions of “Self-serve onboarding”'); await expect(pick).toBeFocused(); await expect(pick).toHaveAttribute('aria-pressed', 'true');
  });

  test(`a stale edit in Settings at ${width}px in ${theme}`, async ({ page }) => {
    let stale = true;
    const now = row('m1', 'First ten paying team accounts', { revision: 4, due_on: '2027-02-28' });
    const sent = await open(page, { width, theme, path: SETTINGS, answer: (method, at) => {
      if (at.endsWith('/m1/history')) return { json: { ...history('m1'), revisions: [revision(4, { actor: MAX, reason: 'Keys arrive late', changes: [{ field: 'due_on', from: '2027-01-31', to: '2027-02-28' }] })] } };
      if (method !== 'PATCH') return null;
      if (stale) { stale = false; return { status: 409, json: { error: 'milestone_changed', message: 'This milestone changed. Read it again before saving.', milestone: now } }; }
      return { json: { milestone: { ...now, revision: 5 } } };
    } });
    const area = page.locator(FORM), edit = area.getByRole('button', { name: 'Edit First ten paying team accounts' });
    await edit.focus(); await page.keyboard.press('Enter');
    await expect(area.getByTestId('milestone-evidence')).toContainText('Release v1.4.0');
    await good(page, FORM, phone); await shoot(page, `settings-${width}-${theme}`);
    await area.getByLabel('Milestone title').fill('Twelve paying teams'); await area.getByLabel('Reason for the change').fill('Two more signed');
    await area.getByRole('button', { name: 'Save milestone' }).press('Enter');
    const dialog = page.getByRole('dialog', { name: 'This milestone changed' });
    await expect(dialog).toContainText('Sample contributor changed this milestone while you were editing');
    await expect(dialog.getByRole('button', { name: 'Keep theirs' }), 'the choice that overwrites nothing').toBeFocused();
    await good(page, '[data-testid="milestone-conflict"]', phone); await shoot(page, `conflict-${width}-${theme}`);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0); await expect(area.getByLabel('Milestone title')).toHaveValue('Twelve paying teams');
    await expect(area.getByRole('button', { name: 'Save milestone' })).toBeFocused();
    stale = true; await page.keyboard.press('Enter');
    await dialog.getByRole('button', { name: 'Keep mine and their other changes' }).press('Enter');
    await expect(area).toContainText('Saved as revision 5.'); await expect(edit).toBeFocused();
    expect(sent.map(([m, at, b]) => [m, at, b.expected_revision])).toEqual([['PATCH', 'milestones/m1', 3], ['PATCH', 'milestones/m1', 3], ['PATCH', 'milestones/m1', 4]]);
    expect(sent[2][2]).toEqual({ expected_revision: 4, title: 'Twelve paying teams', reason: 'Two more signed' });
  });
}

for (const width of [1440, 390]) test(`evidence is recorded and withdrawn from the keyboard, at ${width}px`, async ({ page }) => {
  let refuse = false, moved = false, kept = [release];
  const sent = await open(page, { width, path: SETTINGS, answer: (method, at) => {
    if (at.endsWith('/milestone-evidence')) return { json: { ...evidence(), milestones: [row('m1', 'First ten paying team accounts', { evidence: kept, ...(moved ? { revision: 4, evidence: [] } : {}) })] } };
    if (method !== 'POST') return null;
    if (refuse) moved = true;
    if (refuse) return { status: 409, json: { error: 'milestone_changed', message: 'x', milestone: row('m1', 'First ten paying team accounts', { revision: 4, acceptance_condition: 'Ten paid' }) } };
    kept = at.endsWith('/withdraw') ? [] : [release, { ...release, uid: 'e2', kind: 'reviewed_work', ...work }];
    return { json: { evidence: release } };
  } });
  const area = page.locator(FORM), part = area.getByTestId('milestone-evidence'), heading = part.getByRole('heading');
  await area.getByRole('button', { name: 'Edit First ten paying team accounts' }).press('Enter');
  await part.getByLabel('Evidence to record').selectOption('reviewed_work:t-5'); await part.getByRole('button', { name: 'Record evidence' }).press('Enter');
  await expect(part).toContainText('Recorded against revision 3.'); await expect(part).toContainText('approved by Sample contributor'); await expect(heading).toBeFocused();
  await part.getByRole('button', { name: 'Withdraw Release v1.4.0' }).press('Enter'); await part.getByLabel('Reason for withdrawing').fill('Wrong one');
  await good(page, FORM, width === 390); await shoot(page, `withdraw-${width}`);
  await part.getByRole('button', { name: 'Withdraw evidence' }).press('Enter'); await expect(part).toContainText('None recorded for revision 3.'); await expect(heading).toBeFocused();
  // Every alert that is ever drawn, however briefly: a screen reader would say it.
  await page.evaluate(() => { window.alertsDrawn = []; new MutationObserver((all) => all.forEach((r) => r.addedNodes.forEach((n) => { if (n.nodeType === 1) for (const x of [n, ...n.querySelectorAll('*')]) if (x.getAttribute('role') === 'alert') window.alertsDrawn.push(x.textContent); }))).observe(document.body, { childList: true, subtree: true }); });
  refuse = true; await part.getByLabel('Evidence to record').selectOption('release:4'); await part.getByRole('button', { name: 'Record evidence' }).press('Enter');
  await expect(area.getByRole('alert')).toContainText('now at revision 4, so nothing was recorded'); await expect(area.getByLabel('Acceptance condition')).toHaveValue('Ten paid');
  await expect(part).toContainText('Evidence for revision 4');
  expect(await page.evaluate(() => window.alertsDrawn)).toEqual([expect.stringContaining('now at revision 4, so nothing was recorded')]);
  expect(sent.map(([, at, b]) => [at, b])).toEqual([['milestones/m1/evidence', { expected_revision: 3, kind: 'reviewed_work', ref: 't-5' }], ['milestones/m1/evidence/e1/withdraw', { reason: 'Wrong one' }], ['milestones/m1/evidence', { expected_revision: 3, kind: 'release', ref: '4' }]]);
});

for (const width of [1440, 390]) test(`a delete asks first and gives focus back, at ${width}px`, async ({ page }) => {
  const sent = await open(page, { width, path: SETTINGS, answer: (method) => (method === 'DELETE' ? { json: { deleted: true } } : null) });
  const area = page.locator(FORM), button = area.getByRole('button', { name: 'Delete Mobile release' });
  await button.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Delete Mobile release' });
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused(); await good(page, '[data-testid="milestone-delete"]', width === 390);
  await page.keyboard.press('Escape'); await expect(button).toBeFocused(); expect(sent).toEqual([]);
  await button.press('Enter'); await dialog.getByLabel('Reason for deleting').fill('Dropped'); await dialog.getByRole('button', { name: 'Delete milestone' }).click();
  await expect(area).toContainText('“Mobile release” was deleted. Its history is kept.'); expect(sent).toEqual([['DELETE', 'milestones/m3', { expected_revision: 3, reason: 'Dropped' }]]);
});

for (const width of [1440, 390]) test(`KPI says unavailable, unreadable, refused and empty at ${width}px`, async ({ page }) => {
  let read = { json: evidence('not_connected') };
  await open(page, { width, path: KPI, answer: (_m, at) => (at.endsWith('/milestone-evidence') ? read : null) });
  const area = page.locator(AREA);
  await expect(area).toContainText("This project's repository is not connected. No other project's build is shown in its place."); await good(page, AREA, width === 390); await shoot(page, `not-connected-${width}`);
  read = { status: 500, json: { error: 'x' } }; await page.reload();
  await expect(area).toContainText('not a sign that there are none'); await good(page, AREA, false); await shoot(page, `unreadable-${width}`);
  read = { json: evidence() }; await area.getByRole('button', { name: /try again|retry/i }).click(); await expect(area).toContainText('Mobile release');
  read = { status: 404, json: { error: 'not_found' } }; await page.reload(); await expect(area).toContainText("Only this startup's team can read its milestones.");
  read = { json: { ...evidence(), milestones: [] } }; await page.reload(); await expect(area).toContainText('No milestones yet.'); await expect(area.getByRole('link', { name: 'Add a milestone' })).toHaveAttribute('href', SETTINGS);
});
