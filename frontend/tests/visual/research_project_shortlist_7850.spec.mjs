/**
 * D7850 (#7850) — the Shortlist panel on a Research Project's Overview in a
 * real browser, to board RCQ-04 (D7809-p2): at 1440, 768 and 390, light and
 * dark, by keyboard. Each test names the board state it holds. The bar is
 * that the panel sits beside the Progress card, a subject is edited in place
 * from the keyboard (Edit → Rationale first; Cancel returns focus
 * to Edit), a refused save keeps what was typed, and no width scrolls the
 * page sideways.
 *
 * Every `/api/` read is answered here with sample content (bracketed names);
 * nothing reaches the Worker's data and nothing leaves 127.0.0.1.
 *
 * Screenshots are written only when `D7850_SHOTS` names a folder; they are not
 * baselines and are never committed (frontend/tests/visual/README.md).
 */
import { test, expect } from '@playwright/test';
import { prepare } from './_editor.mjs';
import { ADMIN } from './_approvals.mjs';

const NOW = new Date('2026-12-15T12:00:00Z');
const WIDTHS = [['1440', { width: 1440, height: 1100 }], ['768', { width: 768, height: 1024 }], ['390', { width: 390, height: 844 }]];
const SHOTS = process.env.D7850_SHOTS || '';

const PROJECT = { uid: 'p1', title: '[Inspection robotics partners 2027]', question: '[Who inspects turbine blades in Country B?]', objective: '[Pick two partners for the 2027 pilot]', scope: '[Country B]', exclusions: null, status: 'in_progress', archived_at: null, created_at: '2026-11-08 10:00:00', updated_at: '2026-11-20 16:10:00' };
const SUBJECTS = [
  { kind: 'company', uid: 'co_a', name: '[Company A Robotics]', state: 'listed', added_at: '2026-11-12 09:00:00', comparisons: 1 },
  { kind: 'company', uid: 'co_h', name: '[Halden Grid]', state: 'listed', added_at: '2026-11-12 10:00:00', comparisons: 0 },
  { kind: 'company', uid: 'co_f', name: '[Ferrow Systems]', state: 'held', added_at: '2026-11-13 09:00:00', comparisons: 0 },
  { kind: 'company', uid: 'co_l', name: '[Lintel Vision]', state: 'removed', added_at: '2026-11-14 09:00:00', comparisons: 0 },
  { kind: 'company', uid: 'co_b', name: '[Brackwater Optics]', state: 'withdrawn', added_at: '2026-11-14 10:00:00', comparisons: 0 },
  { kind: 'fund', uid: 'fu_l', name: '[Larchmont Ventures II]', state: 'listed', added_at: '2026-11-15 09:00:00', comparisons: 0 },
];
const NOTES = {
  company: {
    co_a: { rationale: '[The only blade-inspection vendor with a sourced use case in Country B]', private_note: '[Met their CTO at a trade fair in October]', status: 'shortlisted', next_action: '[Read their integration listing]', due_day: '2026-11-27', revision: 2 },
    co_f: { rationale: null, private_note: null, status: 'considering', next_action: '[Wait for the record review]', due_day: null, revision: 1 },
  },
  fund: { fu_l: { rationale: '[Invests in industrial robotics at seed]', private_note: null, status: 'shortlisted', next_action: '[Review the mandate]', due_day: '2026-12-04', revision: 1 } },
};

async function install(page, { item = PROJECT, notes = () => 200, save = () => 200, log = [], theme = 'light' }) {
  await page.addInitScript((u) => { try { localStorage.setItem('user', JSON.stringify(u)); } catch { /* storage off */ } }, ADMIN);
  await page.route((u) => u.hostname === '127.0.0.1' && u.pathname.startsWith('/api/'), async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/api/auth/me') return json(ADMIN);
    if (path === '/api/settings/appearance') return json({ theme });
    if (path === '/api/research/projects/p1') return json({ item, evidence: [], passages_unattributed: 0, collections: [], sessions: [], answers: [] });
    if (path === '/api/research/projects/p1/comparisons') return json({ project: { uid: 'p1' }, directory: { company: 'ok', fund: 'ok' }, attributes: {}, limits: {}, subjects: SUBJECTS, comparisons: [] });
    if (path === '/api/research/projects/p1/subject-notes') {
      const s = notes();
      return s === 200 ? json({ notes: NOTES, statuses: ['considering', 'shortlisted', 'set_aside'], limits: {} }) : json({ detail: 'unavailable' }, s);
    }
    const put = /^\/api\/research\/projects\/p1\/subject-notes\/(company|fund)\/([^/]+)$/.exec(path);
    if (put && req.method() === 'PUT') {
      log.push(`PUT ${put[1]}/${put[2]} ${req.postData()}`);
      const s = save();
      return s === 200 ? json({ item: JSON.parse(req.postData() || '{}') }) : json({ detail: s === 409 ? 'subject_notes_conflict' : 'unavailable' }, s);
    }
    if (/\/study\/questions$/.test(path)) return json({ recorded: false, counts: null, questions: [] });
    if (/\/findings$/.test(path)) return json({ items: [], proposals: [], passages: [], evidence: [] });
    if (/\/brief$/.test(path)) return json({ item: null });
    if (req.method() !== 'GET') return json({ ok: true });
    return json({ items: [], total: 0 });
  });
}

async function open(page, request, { viewport, dark = false, ...opts }) {
  await page.setViewportSize(viewport);
  await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' });
  await prepare(page, request);
  await page.clock.setFixedTime(NOW);
  const theme = dark ? 'dark' : 'light';
  await page.addInitScript((t) => { try { localStorage.setItem('axal_appearance_v1', JSON.stringify({ theme: t })); } catch { /* storage off */ } }, theme);
  await install(page, { ...opts, theme });
  await page.goto('/research/projects/p1');
  await expect(page.getByTestId('shortlist-list')).toBeVisible();
}

async function shot(page, name) {
  if (!SHOTS) return;
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
}

const noSideScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

for (const [label, viewport] of WIDTHS) {
  for (const dark of [false, true]) {
    const tag = `${label}-${dark ? 'dark' : 'light'}`;

    test(`RCQ-04 ${tag}: the panel beside the Progress card, each subject as recorded`, async ({ page, request }) => {
      await open(page, request, { viewport, dark });
      const panel = page.getByTestId('project-shortlist');
      await expect(page.getByTestId('project-progress')).toBeVisible();
      await expect(panel.getByTestId('shortlist-subject-co_a')).toContainText('Shortlisted');
      await expect(panel.getByTestId('shortlist-subject-co_a')).toContainText('Only you see this');
      await expect(panel.getByTestId('shortlist-subject-co_f')).toContainText('On hold');
      await expect(panel.getByTestId('shortlist-subject-co_b')).toContainText('Withdrawn');
      await expect(panel.getByTestId('shortlist-subject-co_l')).toContainText('No longer in the directory');
      await expect(panel.getByTestId('shortlist-subject-co_h')).toContainText('Not recorded');
      await expect(panel.getByTestId('shortlist-filter-shortlisted')).toHaveText('Shortlisted 2');
      if (label === '1440') {
        const p = await page.getByTestId('project-progress').boundingBox();
        const s = await panel.boundingBox();
        expect(s.x + s.width).toBeLessThanOrEqual(p.x + 1);
      }
      expect(await noSideScroll(page)).toBe(true);
      await shot(page, `RCQ04-${tag}`);
    });

    test(`RCQ-04B/RCQ-08 ${tag}: edit by keyboard, save, Cancel returns focus to Edit`, async ({ page, request }) => {
      const log = [];
      await open(page, request, { viewport, dark, log });
      const row = page.getByTestId('shortlist-subject-co_h');
      const edit = row.getByTestId('shortlist-edit');
      await edit.focus();
      await page.keyboard.press('Enter');
      await expect(row.getByTestId('shortlist-input-rationale')).toBeFocused();
      await page.keyboard.type('[Thermal inspection overlaps our site audits]');
      await expect(row.getByTestId('shortlist-save')).toBeDisabled();
      await row.getByTestId('shortlist-status-considering').focus();
      await page.keyboard.press('Space');
      await expect(row.getByTestId('shortlist-status-considering')).toBeChecked();
      await expect(row.getByTestId('shortlist-save')).toBeEnabled();
      expect(await noSideScroll(page)).toBe(true);
      await shot(page, `RCQ04B-${tag}`);
      await row.getByTestId('shortlist-cancel').click();
      await expect(row.getByTestId('shortlist-edit')).toBeFocused();
      expect(log).toEqual([]);
      await row.getByTestId('shortlist-edit').press('Enter');
      await row.getByTestId('shortlist-input-next').fill('[Book a call with their site team]');
      await row.getByTestId('shortlist-status-shortlisted').focus();
      await page.keyboard.press('Space');
      await row.getByTestId('shortlist-save').click();
      await expect(row.getByTestId('shortlist-editor-co_h')).toHaveCount(0);
      expect(log).toHaveLength(1);
      expect(log[0]).toContain('PUT company/co_h');
      expect(JSON.parse(log[0].slice(log[0].indexOf('{')))).toMatchObject({ expected_revision: 0, status: 'shortlisted', next_action: '[Book a call with their site team]' });
    });

    test(`RCQ-05B ${tag}: a note changed elsewhere is refused and the text is kept`, async ({ page, request }) => {
      await open(page, request, { viewport, dark, save: () => 409 });
      const row = page.getByTestId('shortlist-subject-co_a');
      await row.getByTestId('shortlist-edit').click();
      await row.getByTestId('shortlist-input-note').fill('[Ask whether they license the thermal model]');
      await row.getByTestId('shortlist-save').click();
      await expect(row.getByTestId('shortlist-save-failure')).toContainText('changed in another tab');
      await expect(row.getByTestId('shortlist-input-note')).toHaveValue('[Ask whether they license the thermal model]');
      await shot(page, `RCQ05B-${tag}`);
    });

    test(`RCQ-05 ${tag}: notes Unavailable while the subjects stay; archived is read-only`, async ({ page, request }) => {
      await open(page, request, { viewport, dark, notes: () => 503 });
      await expect(page.getByTestId('shortlist-notes-unavailable')).toBeVisible();
      await expect(page.getByTestId('shortlist-subject-co_a')).toBeVisible();
      await expect(page.getByTestId('shortlist-edit')).toHaveCount(0);
      await shot(page, `RCQ05-notes-${tag}`);
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await install(page, { item: { ...PROJECT, status: 'archived', archived_at: '2026-12-01 10:00:00' }, theme: dark ? 'dark' : 'light' });
      await page.reload();
      await expect(page.getByTestId('shortlist-archived')).toBeVisible();
      await expect(page.getByTestId('shortlist-edit')).toHaveCount(0);
      await expect(page.getByTestId('shortlist-add')).toHaveCount(0);
      await shot(page, `RCQ05-archived-${tag}`);
    });
  }
}
