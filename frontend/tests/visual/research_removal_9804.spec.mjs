/**
 * D9804 (#9804) — remove a market reading, take a reading off a proposal, and
 * withdraw an Ours note on Client prep, in a real browser (canvas D7039-p3,
 * RMP-15 to RMP-21). Each test names the board it holds.
 *
 * Every `/api/` read is answered here with invented content (bracketed names,
 * `.invalid` addresses); nothing reaches the Worker's data and nothing leaves
 * 127.0.0.1. The stub is a small store: a reading DELETE takes that reading's
 * proposal links with it, as `DELETE /market-readings/:uid` does since S08's
 * clean-up (its SQL is held by research_reading_remove_9804.test.ts), and a
 * reload reads the store again. The remove's answer (200, 404, 500) is set
 * per test.
 *
 * Screenshots are written only when `D9804_SHOTS` names a folder; they are not
 * baselines and are never committed (frontend/tests/visual/README.md).
 */
import { test, expect } from '@playwright/test';
import { prepare } from './_editor.mjs';

const NOW = new Date('2026-11-29T12:00:00Z');
const DESK = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const SHOTS = process.env.D9804_SHOTS || '';

const PARTNER = {
  id: 41, role: 'partner', partner_id: 9, name: '[Sample Partner A]', email: 'partner-a@example.invalid',
  email_verified: true, is_active: true,
};

const reading = (uid, metric, offering, ran, lo, hi, n, scope) => ({
  uid, metric, offering_uid: offering, scope, ran_at: ran, range_low_cents: lo, range_high_cents: hi,
  comparable_count: n, catalog_price_cents: null, created_at: `${ran} 09:00:00`,
});
const RET = reading('rd-ret-00001', '[Retainer, monthly]', 'off-ret', '2026-10-12', 425000, 680000, 7, '[Seed SaaS, EU]');
const INTRO = reading('rd-intro-0001', '[Investor intros]', null, '2026-11-20', 90000, 150000, 3, null);
const BOARD = reading('rd-board-0001', '[Board-pack preparation]', 'off-board', '2026-08-02', 300000, 520000, 5, '[Series A]');
const QUOTES = [
  { id: 301, status: 'pending', proposal_name: '[Proposal A]' },
  { id: 302, status: 'pending', proposal_name: '[Proposal B]' },
  { id: 303, status: 'pending', proposal_name: '[Proposal C]' },
  { id: 304, status: 'pending', proposal_name: '[Proposal D]' },
];
const link = (uid, ref, quote, at) => ({ uid, ref, quote_id: quote, created_at: at });

const NOTE_PRICING = {
  uid: 'bn-pricing-01', section: '[Pricing]', body: '[Their retainer budget came up twice; quote monthly, not per update.]',
  open: true, source: 'ours', created_at: '2026-11-03 10:00:00', updated_at: '2026-11-03 10:00:00',
};
const NOTE_OPEN = {
  uid: 'bn-open-0002', section: '[Still open]', body: '[Ask who signs off on the board pack.]',
  open: true, source: 'ours', created_at: '2026-11-10 10:00:00', updated_at: '2026-11-10 10:00:00',
};
const NOTE_CHANGED = {
  uid: 'bn-chg-00003', section: '[What changed]', body: '[They hired a finance lead in October.]',
  open: false, source: 'ours', created_at: '2026-10-15 10:00:00', updated_at: '2026-10-15 10:00:00',
};
const BRIEF = {
  client: { name: '[Sample Venture A]', sector: '[Climate software]', stage: '[Seed]' },
  room: { open: 6, withheld_behind_nda: 0 },
  other_sessions: [{ topic: '[Pricing review]', status: 'completed' }],
  shared_documents: [],
};

function store() {
  return {
    readings: [RET, INTRO, BOARD].map((r) => ({ ...r })),
    links: [
      link('att-a', RET.uid, 301, '2026-10-14 09:00:00'),
      link('att-b', RET.uid, 302, '2026-10-20 09:00:00'),
      link('att-c', BOARD.uid, 303, '2026-08-05 09:00:00'),
    ],
    notes: [NOTE_PRICING, NOTE_OPEN, NOTE_CHANGED].map((n) => ({ ...n })),
    log: [],
  };
}

const named = (l) => ({ uid: l.uid, quote_id: l.quote_id, created_at: l.created_at, proposal_name: QUOTES.find((q) => q.id === l.quote_id)?.proposal_name ?? null });

/**
 * Answers every `/api/` request from `db`. `del(kind, uid)` gives a DELETE's
 * status; `brief()` and `notes()` give those reads' statuses.
 */
async function install(page, db, { del = () => 200, read = () => 200, brief = () => 200, notes = () => 200, theme = 'light' } = {}) {
  await page.addInitScript((u) => { try { localStorage.setItem('user', JSON.stringify(u)); } catch { /* storage off */ } }, PARTNER);
  await page.route((u) => u.hostname === '127.0.0.1' && u.pathname.startsWith('/api/'), async (route) => {
    const req = route.request();
    const x = new URL(req.url());
    const path = x.pathname;
    const method = req.method();
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    const refuse = (s) => json({ detail: s === 404 ? 'not_found' : 'Unavailable' }, s);
    if (path === '/api/auth/me') return json(PARTNER);
    if (path === '/api/settings/appearance') return json({ theme });
    if (path === '/api/onboarding/progress') return json({ flow: 'partner', completed_at: '2026-10-01' });

    if (path === '/api/research/market-readings' && method === 'GET') {
      return json({ items: db.readings });
    }
    if (path === '/api/research/market-readings/summary') return json({ summary: null });
    const one = /^\/api\/research\/market-readings\/([^/]+)(\/summary)?$/.exec(path);
    if (one) {
      const uid = decodeURIComponent(one[1]);
      if (one[2]) return json({ summary: null });
      if (method === 'GET' && read(uid) !== 200) return refuse(read(uid));
      if (method === 'DELETE') {
        db.log.push(`DELETE reading ${uid}`);
        const s = del('reading', uid);
        if (s !== 200) return refuse(s);
        const at = db.readings.findIndex((r) => r.uid === uid);
        if (at < 0) return refuse(404);
        db.readings.splice(at, 1);
        // S08's clean-up: the reading's own links go in the same write.
        const before = db.links.length;
        db.links = db.links.filter((l) => l.ref !== uid);
        return json({ ok: true, attachments_removed: before - db.links.length });
      }
      const item = db.readings.find((r) => r.uid === uid);
      if (!item) return refuse(404);
      // Newest link first, as the Worker orders them (`ORDER BY a.id DESC`).
      return json({ item, attachments: db.links.filter((l) => l.ref === uid).reverse().map(named), proposals: QUOTES });
    }
    const att = /^\/api\/research\/attachments\/([^/]+)$/.exec(path);
    if (att && method === 'DELETE') {
      const uid = decodeURIComponent(att[1]);
      db.log.push(`DELETE attachment ${uid}`);
      const s = del('attachment', uid);
      if (s !== 200) return refuse(s);
      const at = db.links.findIndex((l) => l.uid === uid);
      if (at < 0) return refuse(404);
      db.links.splice(at, 1);
      return json({ ok: true });
    }

    if (path === '/api/advisor-grants/shared/list') return json({ items: [{ project_uid: 'prj-a', project_name: '[Sample Venture A]' }] });
    if (path === '/api/advisor-grants/shared/prj-a/brief') {
      const s = brief();
      return s === 200 ? json(BRIEF) : refuse(s);
    }
    if (path === '/api/research/brief-notes' && method === 'GET') {
      const s = notes();
      return s === 200 ? json({ items: db.notes }) : refuse(s);
    }
    const note = /^\/api\/research\/brief-notes\/([^/]+)$/.exec(path);
    if (note) {
      const uid = decodeURIComponent(note[1]);
      if (method === 'DELETE') {
        db.log.push(`DELETE note ${uid}`);
        const s = del('note', uid);
        if (s !== 200) return refuse(s);
        const at = db.notes.findIndex((n) => n.uid === uid);
        if (at < 0) return refuse(404);
        db.notes.splice(at, 1);
        return json({ ok: true });
      }
    }
    if (method !== 'GET') return json({ ok: true });
    return json({ items: [], total: 0 });
  });
}

async function open(page, request, path, db, { viewport = DESK, dark = false, ...opts } = {}) {
  await page.setViewportSize(viewport);
  await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' });
  await prepare(page, request);
  await page.clock.setFixedTime(NOW);
  const theme = dark ? 'dark' : 'light';
  await page.addInitScript((t) => { try { localStorage.setItem('axal_appearance_v1', JSON.stringify({ theme: t })); } catch { /* storage off */ } }, theme);
  await install(page, db, { ...opts, theme });
  await page.goto(path);
}

async function shot(page, name) {
  if (!SHOTS) return;
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: false });
}

const focusedTestId = (page) => page.evaluate(() => document.activeElement?.getAttribute('data-testid') || '');
const readingPage = (r) => `/research/markets/${r.uid}`;

async function openReadingConfirm(page) {
  await page.getByTestId('market-reading-menu').click();
  await expect(page.getByRole('menu')).toBeVisible();
  await page.getByTestId('market-reading-remove-item').click();
  return page.getByTestId('reading-remove-confirm');
}

// ---- RMP-15, RMP-15C: remove a reading from its header ------------------------

test('RMP-15C: the confirm names what goes and what stays; Cancel is focused; Escape removes nothing', async ({ page, request }) => {
  const db = store();
  await open(page, request, readingPage(RET), db);
  await expect(page.getByRole('heading', { level: 1, name: RET.metric })).toBeVisible();
  const menu = page.getByTestId('market-reading-menu');
  await menu.click();
  const items = page.getByRole('menuitem');
  await expect(items).toHaveText(['↻Record a fresh reading', 'Remove this reading']);
  await page.getByTestId('market-reading-remove-item').click();
  const dlg = page.getByTestId('reading-remove-confirm');
  await expect(dlg).toHaveAttribute('role', 'alertdialog');
  await expect(dlg.getByRole('heading', { level: 2 })).toHaveText('Remove the reading for [Retainer, monthly]?');
  await expect(dlg.getByTestId('reading-remove-confirm-sub')).toHaveText('Ran 12 Oct 2026 · 48 d old · Ageing');
  await expect(dlg.getByTestId('reading-goes-reading')).toContainText('from 7 comparables, ran 12 Oct 2026, scope [Seed SaaS, EU]');
  await expect(dlg.getByTestId('reading-goes-reading')).toContainText('4,250.00');
  await expect(dlg.getByTestId('reading-goes-reading')).toContainText('6,800.00');
  await expect(dlg.getByTestId('reading-goes-proposals')).toHaveText('It comes off 2 proposals: [Proposal B], [Proposal A].');
  await expect(dlg.getByTestId('reading-remove-confirm-stays')).toContainText('The service line [Retainer, monthly] stays in your catalog.');
  await expect(dlg.getByTestId('reading-remove-confirm-stays')).toContainText('The proposals themselves do not change.');
  await expect(dlg.getByTestId('reading-remove-confirm-warn')).toHaveText('This cannot be undone.');
  await expect.poll(() => focusedTestId(page)).toBe('reading-remove-confirm-cancel');
  await shot(page, 'RMP15C-1440-light');
  await page.keyboard.press('Escape');
  await expect(dlg).toHaveCount(0);
  await expect.poll(() => focusedTestId(page)).toBe('market-reading-menu');
  expect(db.log).toEqual([]);
  // Reload: the reading and both links are still there.
  await page.reload();
  await expect(page.getByTestId('market-reading-attached')).toHaveCount(2);
});

test('RMP-15/RMP-18: Remove sends one DELETE, takes the links with it, and lands on Markets; the rest survives a reload', async ({ page, request }) => {
  const db = store();
  await open(page, request, readingPage(RET), db);
  const dlg = await openReadingConfirm(page);
  await dlg.getByTestId('reading-remove-confirm-submit').dblclick();
  await expect(page).toHaveURL(/\/research\/markets$/);
  await expect(page.getByTestId('research-removed-toast')).toHaveText('✓Reading for [Retainer, monthly] removed.');
  await expect.poll(() => focusedTestId(page)).toBe('readings-heading');
  expect(db.log).toEqual([`DELETE reading ${RET.uid}`]);
  expect(db.readings.map((r) => r.uid)).toEqual([INTRO.uid, BOARD.uid]);
  expect(db.links.map((l) => l.uid)).toEqual(['att-c']);
  await expect(page.getByTestId('readings-table').getByText(RET.metric)).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId('readings-table').getByText(INTRO.metric)).toBeVisible();
  await expect(page.getByTestId('readings-table').getByText(RET.metric)).toHaveCount(0);
  // The proposals themselves survive: another reading still offers [Proposal A].
  await page.goto(readingPage(BOARD));
  await expect(page.getByTestId('market-reading-attached')).toHaveText(/Attached to \[Proposal C\]\./);
  await page.goto(readingPage(INTRO));
  await expect(page.getByTestId('market-reading-attachment').locator('select option', { hasText: '[Proposal A]' })).toHaveCount(1);
});

test('RMP-19: a failed remove changes nothing, says so, and Try again finishes it', async ({ page, request }) => {
  const db = store();
  let fail = true;
  await open(page, request, readingPage(RET), db, { del: () => (fail ? 500 : 200) });
  const dlg = await openReadingConfirm(page);
  await dlg.getByTestId('reading-remove-confirm-submit').click();
  await expect(dlg.getByTestId('reading-remove-confirm-failed')).toContainText('Nothing was removed.');
  await expect(dlg.getByTestId('reading-remove-confirm-failed')).toContainText('The reading, its range and its 2 proposal links are still in place.');
  await expect.poll(() => focusedTestId(page)).toBe('reading-remove-confirm-submit');
  await expect(dlg.getByTestId('reading-remove-confirm-submit')).toHaveText('Try again');
  await shot(page, 'RMP19-failed-1440-light');
  expect(db.readings).toHaveLength(3);
  expect(db.links).toHaveLength(3);
  fail = false;
  await dlg.getByTestId('reading-remove-confirm-submit').click();
  await expect(page).toHaveURL(/\/research\/markets$/);
  expect(db.log).toEqual([`DELETE reading ${RET.uid}`, `DELETE reading ${RET.uid}`]);
});

test('RMP-19: 404 is Already gone; Close re-reads the page', async ({ page, request }) => {
  const db = store();
  await open(page, request, readingPage(RET), db, { del: () => 404 });
  const dlg = await openReadingConfirm(page);
  // Removed in another tab meanwhile.
  db.readings = db.readings.filter((r) => r.uid !== RET.uid);
  await dlg.getByTestId('reading-remove-confirm-submit').click();
  await expect(dlg.getByRole('heading', { level: 2 })).toHaveText('This reading is not on your list any more.');
  await expect.poll(() => focusedTestId(page)).toBe('reading-remove-confirm-close');
  await dlg.getByTestId('reading-remove-confirm-close').click();
  await expect(page.getByTestId('market-reading-not-yours')).toBeVisible();
});

test('RMP-19: a reading that did not load offers no remove', async ({ page, request }) => {
  const db = store();
  await open(page, request, readingPage(RET), db, { read: () => 500 });
  await expect(page.getByText('This did not load')).toBeVisible();
  await expect(page.getByTestId('market-reading-menu')).toHaveCount(0);
});

// ---- RMP-15B: from a row on Markets ------------------------------------------

test('RMP-15B: a row’s ⋯ opens the same confirm; the proposals load beside it', async ({ page, request }) => {
  const db = store();
  await open(page, request, '/research/markets', db);
  const row = page.getByTestId('readings-table').locator('tr', { hasText: RET.metric });
  await row.getByTestId('readings-row-menu').click();
  await page.getByTestId('readings-remove-item').click();
  const dlg = page.getByTestId('reading-remove-confirm');
  await expect(dlg.getByTestId('reading-goes-proposals')).toHaveText('It comes off 2 proposals: [Proposal B], [Proposal A].');
  await shot(page, 'RMP15B-1440-light');
  await dlg.getByTestId('reading-remove-confirm-cancel').click();
  await expect.poll(() => focusedTestId(page)).toBe('readings-row-menu');
  await row.getByTestId('readings-row-menu').click();
  await page.getByTestId('readings-remove-item').click();
  await page.getByTestId('reading-remove-confirm-submit').click();
  await expect(page.getByTestId('research-removed-toast')).toHaveText('✓Reading for [Retainer, monthly] removed.');
  await expect(page.getByTestId('readings-table').locator('tr', { hasText: RET.metric })).toHaveCount(0);
  expect(db.links.map((l) => l.uid)).toEqual(['att-c']);
});

// ---- RMP-16: take a reading off one proposal ---------------------------------

test('RMP-16 fresh: one link goes, the reading and the other link stay', async ({ page, request }) => {
  const db = store();
  await open(page, request, readingPage(RET), db);
  const lines = page.getByTestId('market-reading-attached');
  await lines.filter({ hasText: '[Proposal A]' }).getByTestId('market-reading-detach').click();
  const dlg = page.getByTestId('attachment-remove-confirm');
  await expect(dlg.getByRole('heading', { level: 2 })).toHaveText('Take this reading off [Proposal A]?');
  await expect(dlg.getByTestId('attachment-remove-confirm-sub')).toHaveText('[Retainer, monthly] · attached 14 Oct 2026');
  await expect(dlg.getByTestId('attachment-remove-confirm-stays')).toHaveText('The reading stays on your list. [Proposal A] stays as it is. You can attach it again while the reading is under ninety days old.');
  await expect(dlg.getByTestId('attachment-remove-confirm-lead')).toHaveText('Attaching again makes a new link.');
  await expect(dlg.getByTestId('attachment-remove-confirm-warn')).toHaveText('This cannot be undone.');
  await expect.poll(() => focusedTestId(page)).toBe('attachment-remove-confirm-cancel');
  await shot(page, 'RMP16-fresh-1440-light');
  await dlg.getByTestId('attachment-remove-confirm-cancel').click();
  await expect.poll(() => focusedTestId(page)).toBe('market-reading-detach');
  expect(db.log).toEqual([]);
  await lines.filter({ hasText: '[Proposal A]' }).getByTestId('market-reading-detach').click();
  await page.getByTestId('attachment-remove-confirm-submit').click();
  await expect(page.getByTestId('research-removed-toast')).toHaveText('✓Taken off [Proposal A].');
  await expect(lines).toHaveCount(1);
  await expect(lines).toContainText('[Proposal B]');
  expect(db.log).toEqual(['DELETE attachment att-a']);
  expect(db.readings).toHaveLength(3);
  await page.reload();
  await expect(page.getByTestId('market-reading-attached')).toHaveCount(1);
});

test('RMP-16 stale: the confirm says it cannot go back on', async ({ page, request }) => {
  const db = store();
  await open(page, request, readingPage(BOARD), db);
  await page.getByTestId('market-reading-detach').click();
  const dlg = page.getByTestId('attachment-remove-confirm');
  await expect(dlg.getByTestId('attachment-remove-confirm-sub')).toHaveText('[Board-pack preparation] · attached 5 Aug 2026 · Stale');
  await expect(dlg.getByTestId('attachment-remove-confirm-stays')).toHaveText('The reading stays on your list. [Proposal C] stays as it is. It is past ninety days, so it cannot be attached again until you record a fresh one.');
  await expect(dlg.getByTestId('attachment-remove-confirm-lead')).toHaveCount(0);
  await expect(dlg.getByTestId('attachment-remove-confirm-warn')).toHaveText('This cannot be undone.');
  await shot(page, 'RMP16-stale-1440-light');
});

// ---- RMP-15D: Eadwyn ----------------------------------------------------------

test('RMP-15D: Eadwyn proposes from the empty service line; Accept only opens the confirm', async ({ page, request }) => {
  const db = store();
  await open(page, request, readingPage(INTRO), db);
  const card = page.getByTestId('reading-removal-proposal');
  await expect(card).toContainText('This reading is not on a service line in your catalog. Review it for removal?');
  await card.getByTestId('reading-proposal-accept').click();
  await expect(page.getByTestId('reading-remove-confirm')).toBeVisible();
  expect(db.log).toEqual([]);
  await page.getByTestId('reading-remove-confirm-cancel').click();
  await card.getByTestId('reading-proposal-discard').click();
  await expect(page.getByTestId('reading-removal-proposal')).toHaveCount(0);
  await page.goto(readingPage(RET));
  await expect(page.getByTestId('reading-removal-proposal')).toHaveCount(0);
});

// ---- RMP-17: Client prep -------------------------------------------------------

const prep = '/research/client-prep';

test('RMP-17: Founder-sourced rows have no menu; an Ours note withdraws after a confirm that quotes it', async ({ page, request }) => {
  const db = store();
  await open(page, request, prep, db);
  const brief = page.getByTestId('client-brief');
  await expect(brief.getByText('[Climate software]')).toBeVisible();
  // Five client rows, three notes: three menus, one per note.
  await expect(brief.getByTestId('brief-note-menu')).toHaveCount(3);
  await expect(page.getByTestId('client-prep-draft-reads')).toHaveText('Drafts read your notes on this client (up to 60, oldest first). A removed note is not read.');
  await page.locator('[data-note-menu="bn-pricing-01"] button').click();
  await expect(page.getByRole('menuitem')).toHaveText(['✓Mark settled', 'Remove note']);
  await shot(page, 'RMP17-1440-light');
  await page.getByTestId('brief-note-remove-item').click();
  const dlg = page.getByTestId('note-remove-confirm');
  await expect(dlg.getByRole('heading', { level: 2 })).toHaveText('Remove your note in [Pricing]?');
  await expect(dlg.getByTestId('note-remove-confirm-sub')).toHaveText('Written by you · Open · 3 Nov 2026');
  await expect(dlg.getByTestId('note-remove-confirm-goes')).toHaveText(NOTE_PRICING.body);
  await expect(dlg.getByTestId('note-remove-confirm-stays')).toHaveText('Eadwyn’s next brief draft will not read it. Drafts you already accepted keep their text. What the client recorded is not touched.');
  await expect(dlg.getByTestId('note-remove-confirm-warn')).toHaveText('This cannot be undone.');
  await expect.poll(() => focusedTestId(page)).toBe('note-remove-confirm-cancel');
  await shot(page, 'RMP17B-1440-light');
  await dlg.getByTestId('note-remove-confirm-cancel').click();
  expect(db.log).toEqual([]);
  await expect(brief.getByTestId('brief-note-menu')).toHaveCount(3);

  await page.locator('[data-note-menu="bn-pricing-01"] button').click();
  await page.getByTestId('brief-note-remove-item').click();
  await page.getByTestId('note-remove-confirm-submit').click();
  await expect(page.getByTestId('research-removed-toast')).toHaveText('✓Your note in [Pricing] removed.');
  expect(db.log).toEqual(['DELETE note bn-pricing-01']);
  await expect(brief.getByTestId('brief-note-menu')).toHaveCount(2);
  await expect(brief.getByText(NOTE_PRICING.body)).toHaveCount(0);
  // Focus moves to the next note's ⋯.
  expect(await page.evaluate(() => document.activeElement?.closest('[data-note-menu]')?.getAttribute('data-note-menu'))).toBe('bn-open-0002');
  // The client's rows survive, and still after a reload.
  await page.reload();
  await expect(brief.getByText('[Climate software]')).toBeVisible();
  await expect(brief.getByText('[Pricing review] · completed')).toBeVisible();
  await expect(brief.getByTestId('brief-note-menu')).toHaveCount(2);
  await expect(brief.getByText(NOTE_PRICING.body)).toHaveCount(0);
});

test('RMP-19: a failed note remove keeps the note; Already gone re-reads', async ({ page, request }) => {
  const db = store();
  let status = 500;
  await open(page, request, prep, db, { del: () => status });
  await page.locator('[data-note-menu="bn-open-0002"] button').click();
  await page.getByTestId('brief-note-remove-item').click();
  const dlg = page.getByTestId('note-remove-confirm');
  await dlg.getByTestId('note-remove-confirm-submit').click();
  await expect(dlg.getByTestId('note-remove-confirm-failed')).toContainText('Nothing was removed.Your note is still on the brief.');
  expect(db.notes).toHaveLength(3);
  status = 404;
  await dlg.getByTestId('note-remove-confirm-submit').click();
  await expect(dlg.getByRole('heading', { level: 2 })).toHaveText('This note was already removed.');
  await dlg.getByTestId('note-remove-confirm-close').click();
  await expect(page.getByTestId('client-brief').getByTestId('brief-note-menu')).toHaveCount(3);
});

test('RMP-19: a failed notes read is Unavailable, never an empty list, and has no menu', async ({ page, request }) => {
  const db = store();
  let s = 500;
  await open(page, request, prep, db, { notes: () => s });
  const brief = page.getByTestId('client-brief');
  await expect(brief.getByTestId('brief-notes-unavailable')).toContainText('Unavailable');
  await expect(brief.getByTestId('brief-note-menu')).toHaveCount(0);
  await expect(brief.getByText('[Climate software]')).toBeVisible();
  await shot(page, 'RMP19-notes-unavailable-1440-light');
  s = 200;
  await brief.getByRole('button', { name: /Retry/ }).click();
  await expect(brief.getByTestId('brief-note-menu')).toHaveCount(3);
});

test('RMP-19 (Q4 A): an ended grant shows the sentence, no notes and no remove', async ({ page, request }) => {
  const db = store();
  await open(page, request, prep, db, { brief: () => 404, notes: () => 404 });
  await expect(page.getByTestId('client-brief-ended')).toContainText('This client’s brief is no longer shared with you.');
  await expect(page.getByTestId('client-brief')).toHaveCount(0);
  await expect(page.getByTestId('brief-note-menu')).toHaveCount(0);
  await expect(page.getByText(NOTE_PRICING.body)).toHaveCount(0);
  await shot(page, 'RMP19-ended-1440-light');
});

test('RMP-19 (Q4 A): a grant that ends after the brief loaded ends the notes too', async ({ page, request }) => {
  const db = store();
  await open(page, request, prep, db, { notes: () => 404 });
  await expect(page.getByTestId('client-brief-ended')).toBeVisible();
  await expect(page.getByTestId('brief-note-menu')).toHaveCount(0);
});

// ---- RMP-22: touch targets below 1024px ----------------------------------------

const TABLET = { width: 768, height: 1024 };
const TARGET = 'button, [role="menuitem"]';

/**
 * Every visible menu item and button in `scope`, the scope element itself included (querySelectorAll searches only
 * descendants, so a trigger used as its own scope was never measured), with a height under 44px.
 */
async function smallTargets(page, scope) {
  await expect(page.locator(scope).first()).toBeVisible(); // a scope that matches nothing would pass vacuously
  return page.locator(scope).evaluateAll((roots, sel) => roots.flatMap((root) => [root, ...root.querySelectorAll(sel)]
    .filter((el) => el.matches(sel))
    .filter((el) => el.offsetParent !== null || el.getClientRects().length)
    .map((el) => [el.dataset.testid || el.textContent.trim(), el.getBoundingClientRect().height])
    .filter(([, h]) => h > 0 && h < 44)
    .map(([name, h]) => `${name}: ${h}px`)), TARGET);
}

for (const [size, viewport] of [['390', PHONE], ['768', TABLET]]) for (const dark of [false, true]) {
  test(`RMP-22 ${size}-${dark ? 'dark' : 'light'}: every menu trigger, menu item and button this build adds is at least 44px tall`, async ({ page, request }) => {
    const db = store();
    let fail = true;
    await open(page, request, readingPage(RET), db, { viewport, dark, del: () => (fail ? 500 : 200) });
    expect(await smallTargets(page, '[data-testid="market-reading-menu"]')).toEqual([]);
    await page.getByTestId('market-reading-menu').click();
    await expect(page.getByRole('menu')).toBeVisible();
    expect(await smallTargets(page, '[role="menu"]')).toEqual([]);
    await page.getByTestId('market-reading-remove-item').click();
    const dlg = page.getByTestId('reading-remove-confirm');
    expect(await smallTargets(page, '[data-testid="reading-remove-confirm"]')).toEqual([]);
    await dlg.getByTestId('reading-remove-confirm-submit').click();
    await expect(dlg.getByTestId('reading-remove-confirm-failed')).toBeVisible();
    expect(await smallTargets(page, '[data-testid="reading-remove-confirm"]')).toEqual([]);
    fail = false;
    await page.keyboard.press('Escape');

    await page.goto(readingPage(INTRO));
    await expect(page.getByTestId('reading-removal-proposal')).toBeVisible();
    expect(await smallTargets(page, '[data-testid="reading-removal-proposal"]')).toEqual([]);

    await page.goto(prep);
    expect(await smallTargets(page, '[data-note-menu="bn-pricing-01"]')).toEqual([]);
    await page.locator('[data-note-menu="bn-pricing-01"] button').first().click();
    await expect(page.getByRole('menu')).toBeVisible();
    expect(await smallTargets(page, '[role="menu"]')).toEqual([]);
    expect(db.log.filter((l) => !l.startsWith('DELETE reading'))).toEqual([]);
  });
}

// ---- RMP-20, RMP-21: phone and dark --------------------------------------------

for (const [label, viewport] of [['1440', DESK], ['390', PHONE]]) {
  for (const dark of [false, true]) {
    const tag = `${label}-${dark ? 'dark' : 'light'}`;
    test(`RMP-20/21 ${tag}: the three confirms keep their order; on a phone they are Sheets`, async ({ page, request }) => {
      const db = store();
      await open(page, request, readingPage(RET), db, { viewport, dark });
      const dlg = await openReadingConfirm(page);
      await expect(dlg).toHaveAttribute('data-layout', label === '390' ? 'sheet' : 'dialog');
      await expect.poll(() => focusedTestId(page)).toBe('reading-remove-confirm-cancel');
      const order = await dlg.evaluate((el) => [...el.querySelectorAll('[data-testid$="-submit"], [data-testid$="-cancel"]')].map((b) => b.dataset.testid));
      expect(order).toEqual(label === '390'
        ? ['reading-remove-confirm-submit', 'reading-remove-confirm-cancel']
        : ['reading-remove-confirm-cancel', 'reading-remove-confirm-submit']);
      // Tab stays inside.
      for (let i = 0; i < 4; i += 1) await page.keyboard.press('Tab');
      expect(await page.evaluate(() => Boolean(document.activeElement?.closest('[data-testid="reading-remove-confirm"]')))).toBe(true);
      await shot(page, `RMP20B-reading-${tag}`);
      await page.keyboard.press('Escape');
      await page.getByTestId('market-reading-attached').first().getByTestId('market-reading-detach').click();
      await expect(page.getByTestId('attachment-remove-confirm')).toBeVisible();
      await shot(page, `RMP16-${tag}`);
      await page.keyboard.press('Escape');

      await page.goto(prep);
      await page.locator('[data-note-menu="bn-pricing-01"] button').first().click();
      await expect(page.getByRole('menu')).toBeVisible();
      await shot(page, `RMP20C-note-menu-${tag}`);
      await page.getByTestId('brief-note-remove-item').click();
      await expect(page.getByTestId('note-remove-confirm')).toHaveAttribute('data-layout', label === '390' ? 'sheet' : 'dialog');
      await shot(page, `RMP20D-note-${tag}`);
      // No horizontal page scroll at either width.
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      expect(db.log).toEqual([]);
    });
  }
}
