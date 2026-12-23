/**
 * #9282 (D9282): the Eadwyn panel's Teams tab and a team room, in a real browser at 1440 and 390, light and dark.
 *
 * NO PREVIEW, NO ACCOUNT. Serves the built SPA (`docs/`) and answers every `/api/*` call with invented fixtures
 * (`.invalid` addresses). It proves what the SPA draws from #9281's answers, not what the Worker answers.
 *
 *   npm run build                                   (repo root)
 *   cd frontend && npx playwright test tests/e2e/teams_9282.spec.js
 *
 * `SHOTS=<dir>` saves the screenshots; `PATHS=1` logs each API path read.
 */
import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONSENT_VERSION } from '../../src/lib/cookieConsent.js';

const DOCS = resolve(fileURLToPath(new URL('../../../docs', import.meta.url)));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };
const NOW = '2026-12-05T15:00:00Z';
const SHOTS = process.env.SHOTS || '';
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

let server; let origin;
test.beforeAll(async () => {
  if (!existsSync(join(DOCS, 'index.html'))) throw new Error('docs/index.html is missing: run `npm run build` first.');
  server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    let file = join(DOCS, path);
    if (!(file === DOCS || file.startsWith(DOCS + sep)) || !existsSync(file) || statSync(file).isDirectory()) file = join(DOCS, 'index.html');
    res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' });
    res.end(readFileSync(file));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${server.address().port}`;
});
test.afterAll(() => new Promise((r) => (server ? server.close(r) : r())));
test.use({ serviceWorkers: 'block' });

const ME = { id: 928201, name: 'Synthetic Founder Ruiz', email: 'founder@example.invalid', role: 'founder', kyc_status: 'approved', email_verified: true };
const COMPANY = { id: 9282, uid: 'co-928201', company_name: 'Synthetic Harbor Co', my_role: 'owner', is_primary_admin: 1 };
const TIDEWELL = { id: 41, name: 'Synthetic Tidewell', company: { uid: COMPANY.uid, name: COMPANY.company_name } };
const SWITCHER = {
  companies: [{ uid: COMPANY.uid, id: COMPANY.id, company_name: COMPANY.company_name, projects: { available: true, value: [
    { id: 41, name: 'Synthetic Tidewell', my_seat: 'Founder' }, { id: 42, name: 'Synthetic Lanternfish', my_seat: 'Founder' },
  ] } }],
  standalone: { available: true, value: [] },
};
const QUESTION = { id: 'fit.problem.who', prompt: 'Who feels this problem most sharply, and when?', importance: 'high' };
const AUD_P = { people: 3, agents: 1, line: '3 people, 1 agent' };
const AUD_C = { people: 5, agents: 1, line: '5 people, 1 agent' };
const ROOM_P = { uid: 'room41', name: 'Everyone in Synthetic Tidewell', space: { scope: 'project', id: 41, name: 'Synthetic Tidewell' }, created_at: '2026-12-01 09:00:00', archived: false };
const ROOM_C = { uid: 'room9282', name: 'Everyone in Synthetic Harbor Co', space: { scope: 'company', id: 9282, name: 'Synthetic Harbor Co' }, created_at: '2026-12-05 15:00:00', archived: false };
const msg = (uid, kind, name, body, at, extra = {}) => ({
  uid, author: { kind, name, on_team: true, note: null }, body, deleted: false, cites: [], created_at: at, mine: false, ...extra,
});
const HISTORY = [
  msg('m4', 'human', 'Synthetic Noah Brandt', null, '2026-12-05 14:42:00', { deleted: true }),
  msg('m3', 'human', 'Synthetic Omar Haddad', 'I left the ledger export in the data room.', '2026-12-05 14:41:00', { author: { kind: 'human', name: 'Synthetic Omar Haddad', on_team: false, note: 'no longer on this team' } }),
  msg('m2', 'agent', 'Synthetic Research agent', 'Four interviews name yield records as the pain.', '2026-12-05 14:40:00'),
  msg('m1', 'human', 'Synthetic Founder Ruiz', 'Can we compare the four interviews?', '2026-12-05 14:31:00', { mine: true }),
];
const AGENTS = [
  { uid: 'ag1', status: 'active', persona: { name: 'Synthetic Research agent' } },
  { uid: 'ag2', status: 'paused', paused_reason: 'cap', resumes_at: '2027-01-01', persona: { name: 'Synthetic Ledger agent' } },
];

/**
 * `rooms`: 'ok' | 'fail-once' (the first room read is a 500) ; `history`: 'ok' | 'fail' | 'gone' ;
 * `post`: 'ok' | 'refuse' (429 rate_limited).
 */
async function visit(page, { theme = 'light', project = TIDEWELL, writes = [], rooms = 'ok', history = 'ok', post = 'ok' } = {}) {
  await page.clock.setFixedTime(new Date(NOW));
  await page.addInitScript(({ user, project, theme, companyId, consentVersion }) => {
    localStorage.setItem('token', 'synthetic-9282-session');
    localStorage.setItem('user', JSON.stringify(user));
    if (project) localStorage.setItem('active_project', JSON.stringify(project));
    localStorage.setItem('active_company_id', String(companyId));
    localStorage.setItem('axal_appearance_v1', JSON.stringify({ theme }));
    localStorage.setItem('axal_cookie_consent_v1', JSON.stringify({ version: consentVersion, decided: true, categories: { essential: true } }));
  }, { user: ME, project, theme, companyId: COMPANY.id, consentVersion: CONSENT_VERSION });
  let roomReads = 0;
  let companyRoom = null;
  await page.routeWebSocket(() => true, (ws) => ws.close());
  await page.route((u) => u.origin !== origin, (route) => route.abort());
  await page.route((u) => u.pathname.startsWith('/api/'), (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname;
    if (process.env.PATHS) console.log(req.method(), p, url.search);
    if (p === '/api/client-error') return route.fulfill({ status: 204, body: '' });
    if (p === '/api/advisor/start') return route.fulfill({ json: { conversation_id: null, next_question: QUESTION, progress: { total: 12, answered: 3, skipped: 0, percent: 25, complete: false }, complete: false } });
    if (req.method() !== 'GET') {
      const body = JSON.parse(req.postData() || '{}');
      writes.push({ method: req.method(), path: p, body });
      if (p === '/api/team-rooms') {
        companyRoom = ROOM_C;
        return route.fulfill({ status: 201, json: { room: ROOM_C, audience: AUD_C, created: true } });
      }
      const m = p.match(/^\/api\/team-rooms\/([a-z0-9]+)\/messages$/);
      if (m) {
        if (post === 'refuse') return route.fulfill({ status: 429, json: { error: 'rate_limited', message: 'You are posting faster than a room allows. Wait a minute and try again.', detail: 'You are posting faster than a room allows. Wait a minute and try again.' } });
        return route.fulfill({ status: 201, json: { message: msg(`new-${writes.length}`, 'human', ME.name, body.body, '2026-12-05 15:00:00', { mine: true }), audience: m[1] === 'room41' ? AUD_P : AUD_C } });
      }
      return route.fulfill({ status: 500, json: { error: 'unexpected_write' } });
    }
    if (p === '/api/team-rooms') {
      roomReads += 1;
      if (rooms === 'fail-once' && roomReads === 1) return route.fulfill({ status: 500, json: { error: 'server_error', message: 'Not reachable.' } });
      const scope = url.searchParams.get('scope');
      const id = url.searchParams.get('id');
      if (scope === 'project' && id === '41') return route.fulfill({ json: { room: ROOM_P, space: ROOM_P.space, audience: AUD_P } });
      if (scope === 'company' && id === String(COMPANY.id)) return route.fulfill({ json: { room: companyRoom, space: ROOM_C.space, audience: AUD_C } });
      // Lanternfish: the member was removed from its team, so its room is a stranger's (404).
      return route.fulfill({ status: 404, json: { error: 'not_found', message: 'There is no such room, or you are not on its team.' } });
    }
    const hm = p.match(/^\/api\/team-rooms\/([a-z0-9]+)\/messages$/);
    if (hm) {
      if (history === 'fail') return route.fulfill({ status: 500, json: { error: 'server_error', message: 'Not reachable.' } });
      if (history === 'gone') return route.fulfill({ status: 404, json: { error: 'not_found', message: 'There is no such room, or you are not on its team.' } });
      const room = hm[1] === 'room41' ? ROOM_P : ROOM_C;
      return route.fulfill({ json: { room, audience: hm[1] === 'room41' ? AUD_P : AUD_C, messages: hm[1] === 'room41' ? HISTORY : [], next_before: null } });
    }
    if (p === '/api/teams/project/41/agents') return route.fulfill({ json: { can_manage: true, plan_ok: true, agents: AGENTS } });
    if (p.startsWith('/api/teams/')) return route.fulfill({ status: 404, json: { error: 'team_agents_off' } });
    if (p === '/api/auth/me' || p === '/api/me') return route.fulfill({ json: ME });
    if (p === '/api/onboarding/progress') return route.fulfill({ json: { completed_at: NOW } });
    if (p === '/api/notifications/unread-count') return route.fulfill({ json: { count: 0 } });
    if (p === '/api/notifications') return route.fulfill({ json: { notifications: [] } });
    if (p === '/api/company/memberships') return route.fulfill({ json: [COMPANY] });
    if (p === '/api/advisor/queue') return route.fulfill({ json: { next_question: QUESTION, queue: [], paywall_ctas: [], complete: false } });
    if (p === '/api/advisor/progress') return route.fulfill({ json: { total: 12, answered: 3, skipped: 0, percent: 25, complete: false } });
    if (p === '/api/advisor/answered') return route.fulfill({ json: { answers: [] } });
    if (p === '/api/account/switcher') return route.fulfill({ json: SWITCHER });
    return route.fulfill({ status: 404, json: { error: 'not_found' } });
  });
  await page.goto(`${origin}/studio`);
  if ((page.viewportSize()?.width || 0) < 500) await page.getByRole('button', { name: 'Open', exact: true }).first().click();
  const field = page.getByRole('textbox', { name: 'Message Eadwyn' }).or(page.getByRole('combobox', { name: 'Message Eadwyn' })).first();
  await expect(field).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(QUESTION.prompt).first()).toBeVisible();
  return field;
}

const shot = (page, name) => (SHOTS ? page.screenshot({ path: join(SHOTS, `${name}.png`) }) : null);
const phoneOf = (page) => (page.viewportSize()?.width || 0) < 500;

/** Teams: the rail's first tab beside the chat; on a phone, the Eadwyn menu's Teams row. */
async function openTeams(page) {
  if (phoneOf(page)) {
    await page.getByRole('button', { name: 'Open the Eadwyn menu' }).click();
    await page.getByRole('dialog', { name: 'Eadwyn menu' }).getByRole('link', { name: /^Teams/ }).click();
  } else {
    await expect(page.getByTestId('eadwyn-tab-teams')).toHaveAttribute('aria-selected', 'true');
  }
  const panel = page.getByTestId('teams-panel');
  await expect(panel).toBeVisible();
  return panel;
}

/** Back to the chat: the room's own button beside the chat, the menu's Chat row on a phone. */
async function backToChat(page) {
  if (phoneOf(page)) {
    await page.getByRole('button', { name: 'Open the Eadwyn menu' }).click();
    const chat = page.getByRole('dialog', { name: 'Eadwyn menu' }).getByRole('link', { name: /^Chat/ });
    await expect(chat).toContainText('your unsent text is kept');
    await chat.click();
  } else {
    await page.getByTestId('room-back').click();
  }
}

for (const width of [1440, 390]) {
  for (const theme of ['light', 'dark']) {
    test.describe(`${width} ${theme}`, () => {
      test.use({ viewport: { width, height: width > 500 ? 900 : 844 } });

      test('Teams lists Only you first, then the project and company rooms; a room draws people and agents apart', async ({ page }) => {
        await visit(page, { theme });
        const panel = await openTeams(page);
        await expect(panel.getByTestId('teams-room-project:41')).toContainText('3 people, 1 agent · project');
        await expect(panel.getByTestId('teams-room-company:9282')).toContainText('5 people, 1 agent · company · no messages yet');
        const text = await panel.innerText();
        const at = (s) => text.indexOf(s);
        expect(at('Only you')).toBeGreaterThanOrEqual(0);
        expect(at('Eadwyn chat')).toBeLessThan(at('Studio interview'));
        expect(at('Studio interview')).toBeLessThan(at('Everyone in Synthetic Tidewell'));
        expect(at('Everyone in Synthetic Tidewell')).toBeLessThan(at('Everyone in Synthetic Harbor Co'));
        await shot(page, `team1-${width}-${theme}`);
        // The interview queue stays one press away.
        await panel.getByTestId('teams-interview').click();
        await expect(panel.getByTestId('teams-interview')).toHaveAttribute('aria-expanded', 'true');
        await panel.getByTestId('teams-room-project:41').click();
        const room = page.getByTestId('team-room');
        await expect(room.getByTestId('room-title')).toHaveText('Everyone in Synthetic Tidewell');
        if (!phoneOf(page)) {
          // Beside the room, the list marks the room, not the chat.
          await expect(page.getByTestId('teams-room-project:41')).toHaveAttribute('aria-current', 'true');
          await expect(page.getByTestId('teams-chat')).not.toHaveAttribute('aria-current', 'true');
        }
        await expect(room.getByTestId('room-audience')).toHaveText('Synthetic Tidewell team · 3 people, 1 agent');
        const kinds = await room.getByTestId('room-message').evaluateAll((ns) => ns.map((n) => n.getAttribute('data-author')));
        expect(kinds).toEqual(['person', 'agent', 'person', 'person']);
        await expect(room.getByTestId('room-message').nth(1).getByText('AI agent')).toBeVisible();
        await expect(room.getByTestId('room-message').nth(2)).toContainText('no longer on this team');
        await expect(room.getByTestId('room-message').nth(3)).toContainText('Message deleted');
        if (!phoneOf(page)) {
          await expect(room.getByTestId('room-agent').filter({ hasText: 'Synthetic Ledger agent' })).toContainText('Paused · Reached its monthly cap. Resumes 1 Jan.');
        }
        await shot(page, `team2-${width}-${theme}`);
      });

      test('sending posts once to the room and clears the box; the chat keeps its own unsent text', async ({ page }) => {
        const writes = [];
        const field = await visit(page, { theme, writes });
        await field.fill('Half a thought for Eadwyn');
        await openTeams(page);
        await page.getByTestId('teams-room-project:41').click();
        const input = page.getByTestId('room-input');
        await input.fill('Synthetic note for the team');
        if (phoneOf(page)) {
          // The keyboard takes about half a 390 × 844 screen: the box and Send stay on screen.
          await page.setViewportSize({ width: 390, height: 460 });
          await input.click();
          await expect(input).toBeFocused();
          const send = page.getByRole('button', { name: 'Send', exact: true });
          await expect(input).toBeInViewport();
          await expect(send).toBeInViewport();
          // Nothing (the tab bar, the bar above) sits over Send while the keyboard is up.
          const box = await send.boundingBox();
          const top = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('button')?.textContent || null, [box.x + box.width / 2, box.y + box.height / 2]);
          expect(top).toContain('Send');
          await expect(input).toHaveValue('Synthetic note for the team');
          await shot(page, `team3c-${width}-${theme}`);
        }
        await page.getByRole('button', { name: 'Send', exact: true }).click();
        await expect(page.getByTestId('room-thread')).toContainText('Synthetic note for the team');
        await expect(input).toHaveValue('');
        expect(writes.map((w) => [w.method, w.path, w.body.body])).toEqual([['POST', '/api/team-rooms/room41/messages', 'Synthetic note for the team']]);
        if (phoneOf(page)) await page.setViewportSize({ width: 390, height: 844 });
        await backToChat(page);
        await expect(field).toHaveValue('Half a thought for Eadwyn');
        expect(writes.length, 'the chat sent nothing').toBe(1);
      });

      test('a refused post keeps the draft and says why; nothing reads as sent', async ({ page }) => {
        const writes = [];
        await visit(page, { theme, writes, post: 'refuse' });
        await openTeams(page);
        await page.getByTestId('teams-room-project:41').click();
        const input = page.getByTestId('room-input');
        await input.fill('Synthetic note that waits');
        await page.getByRole('button', { name: 'Send', exact: true }).click();
        await expect(page.getByRole('alert').filter({ hasText: 'posting faster than a room allows' })).toContainText('Your message is still in the box.');
        await expect(input).toHaveValue('Synthetic note that waits');
        await expect(page.getByTestId('room-thread')).not.toContainText('Synthetic note that waits');
        expect(writes).toHaveLength(1);
      });

      test('a room not opened yet opens on its first message, in its own space', async ({ page }) => {
        const writes = [];
        await visit(page, { theme, writes });
        await openTeams(page);
        await page.getByTestId('teams-room-company:9282').click();
        await expect(page.getByTestId('room-empty')).toContainText('5 people, 1 agent are on Synthetic Harbor Co’s team.');
        await page.getByTestId('room-input').fill('Synthetic hello, company');
        await page.getByRole('button', { name: 'Send', exact: true }).click();
        await expect(page.getByTestId('room-thread')).toContainText('Synthetic hello, company');
        expect(writes.map((w) => [w.path, w.body.scope ?? null, w.body.id ?? null, w.body.body ?? null])).toEqual([
          ['/api/team-rooms', 'company', COMPANY.id, null],
          ['/api/team-rooms/room9282/messages', null, null, 'Synthetic hello, company'],
        ]);
      });

      test('switching project keeps each space\'s open room and draft; a removed member\'s room leaves the list', async ({ page }) => {
        await visit(page, { theme });
        await openTeams(page);
        await page.getByTestId('teams-room-project:41').click();
        await page.getByTestId('room-input').fill('Tidewell draft');
        if (phoneOf(page)) await page.getByRole('button', { name: 'More: open the menu' }).click();
        await page.getByRole('button', { name: /switch company or project/ }).first().click();
        await page.getByRole('menuitem', { name: /Synthetic Lanternfish/ }).or(page.getByRole('button', { name: /Synthetic Lanternfish/ })).or(page.getByRole('option', { name: /Synthetic Lanternfish/ })).first().click();
        if (phoneOf(page)) await page.getByRole('button', { name: 'Close menu' }).click();
        // Lanternfish's room answers 404: it is not listed, and its company's room is.
        const panel = page.getByTestId('teams-panel');
        await expect(panel.getByTestId('teams-room-company:9282')).toBeVisible();
        await expect(panel.getByTestId('teams-room-project:42')).toHaveCount(0);
        await expect(panel.getByTestId('teams-room-project:41')).toHaveCount(0);
        await expect(page.getByTestId('team-room')).toHaveCount(0);
        if (phoneOf(page)) await page.getByRole('button', { name: 'More: open the menu' }).click();
        await page.getByRole('button', { name: /switch company or project/ }).first().click();
        await page.getByRole('menuitem', { name: /Synthetic Tidewell/ }).or(page.getByRole('button', { name: /Synthetic Tidewell/ })).or(page.getByRole('option', { name: /Synthetic Tidewell/ })).first().click();
        if (phoneOf(page)) await page.getByRole('button', { name: 'Close menu' }).click();
        await expect(page.getByTestId('room-title')).toHaveText('Everyone in Synthetic Tidewell');
        await expect(page.getByTestId('room-input')).toHaveValue('Tidewell draft');
      });

      test('an unreadable list says so and retries; an unreadable or closed room is never drawn as empty', async ({ page }) => {
        await visit(page, { theme, rooms: 'fail-once', history: 'fail' });
        const panel = await openTeams(page);
        await expect(panel).toContainText('Team rooms could not be read.');
        await expect(panel).toContainText('This is not a sign that your teams have none.');
        await expect(panel.getByTestId('teams-room-project:41')).toHaveCount(0);
        await shot(page, `team1b-${width}-${theme}`);
        await panel.getByRole('button', { name: 'Retry' }).click();
        await panel.getByTestId('teams-room-project:41').click();
        const room = page.getByTestId('team-room');
        await expect(room).toContainText('This room’s messages could not be read.');
        await expect(room).toContainText('Nothing is shown rather than an empty room.');
        await expect(room.getByTestId('room-empty')).toHaveCount(0);
        await expect(page.getByTestId('room-input')).toBeDisabled();
      });

      test('a member removed since the list was read gets the room\'s 404: not available, chat unchanged', async ({ page }) => {
        await visit(page, { theme, history: 'gone' });
        await openTeams(page);
        await page.getByTestId('teams-room-project:41').click();
        const room = page.getByTestId('team-room');
        await expect(room).toHaveAttribute('data-state', 'gone');
        await expect(room).toContainText('This room is not available to you');
        await expect(room).toContainText('Your own Eadwyn chat and interview are unchanged.');
        await expect(page.getByTestId('room-input')).toHaveCount(0);
      });
    });
  }
}
