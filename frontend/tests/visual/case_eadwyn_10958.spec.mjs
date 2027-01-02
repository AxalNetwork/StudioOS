/**
 * D10958 (#10958, board INC19E): "Tell me where my case is" on the case tracker at 1440 and 390, light and dark, in the
 * four states the tracker's top line draws (with the partner, the registry, you, the desk): price, read-out, Keep, a
 * case that moved, and a run that fails. Every read is answered here with an invented case; no model runs. Any write to
 * a case, a request or an order fails the test.
 */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { prepare } from './_editor.mjs';
test.setTimeout(120_000);
test.use({ actionTimeout: 10_000 });

const sse = (data) => `event: done\ndata: ${JSON.stringify({ proposals: [], dropped: [], charged_microusd: null, ...data })}\n\n`;
const ASKED = { uid: 'r1', case_uid: 'case-10958', kind: 'document', title: 'Proof of address', body: null, due_on: '2026-11-20', state: 'open', asked_by: 'partner', created_at: '2026-11-12 09:00:00' };
const STATES = {
  partner: { stage: 'preparing', waiting_on: 'partner', requests: [ASKED], says: 'Your case is at Being prepared since 3 Nov 2026, with your formation partner. It is waiting for you on 1 request: Proof of address, asked on 12 Nov 2026, due Fri 20 Nov 2026.' },
  registry: { stage: 'submitted', waiting_on: 'registry', requests: [], says: 'Your case is at With the registry since 14 Nov 2026. No requests are open.' },
  you: { stage: 'preparing', waiting_on: 'founder', requests: [ASKED], says: 'Your case is at Being prepared since 3 Nov 2026 and is waiting for you on 1 request: Proof of address, due Fri 20 Nov 2026.' },
  desk: { stage: 'paid', waiting_on: 'hq', requests: [], says: 'Your case is at Paid since 2 Nov 2026, with the formation desk. No requests are open.' },
};
const EVENTS = [['paid', '2026-11-02'], ['preparing', '2026-11-03'], ['submitted', '2026-11-14']].map(([to_stage, on], i) => ({ id: i + 1, at: `${on} 12:00:00`, party: 'hq', kind: 'stage', from_stage: null, to_stage, visibility: 'all', detail: {} }));

for (const [width, dark] of [[1440, false], [1440, true], [390, false], [390, true]]) {
  test(`The case read-out at ${width}px${dark ? ' in dark' : ''}`, async ({ page, request }, testInfo) => {
    const m = await prepare(page, request);
    const project_id = m.oneClick.projectId;
    const writes = []; const quotes = [];
    const now = { name: 'partner', moved: false, fail: false };
    const view = () => { const s = STATES[now.name]; return { case: { id: 5, uid: 'case-10958', project_id, company_id: null, revision: 3, stage: now.moved ? 'ready_to_file' : s.stage, waiting_on: s.waiting_on, held: false, message: null, filings: [] }, answers: null, prefill: { values: {}, sources: {} }, options: [] }; };
    await page.setViewportSize({ width, height: 900 });
    if (dark) await page.addInitScript(() => { try { localStorage.setItem('theme', 'dark'); } catch { /* storage off */ } });
    await page.route('**/api/formation/**', (r) => {
      const req = r.request(); const path = new URL(req.url()).pathname;
      if (path.endsWith('/options-switch')) return r.fulfill({ json: { on: true, enabled: true } });
      if (path === '/api/formation/cases' || path === '/api/formation/cases/') return r.fulfill({ json: view() }); // open or resume
      if (req.method() !== 'GET') { writes.push(`${req.method()} ${path}`); return r.fulfill({ status: 500, json: { error: 'x', message: 'x' } }); }
      if (path.endsWith('/timeline')) return r.fulfill({ json: { events: EVENTS.filter((e) => e.id <= (now.name === 'registry' ? 3 : now.name === 'desk' ? 1 : 2)) } });
      if (path.endsWith('/documents')) return r.fulfill({ json: { documents: [] } });
      if (path.endsWith('/case-requests')) return r.fulfill({ json: { requests: STATES[now.name].requests } });
      if (path.includes('/catalogue')) return r.fulfill({ json: { forms: [] } });
      return r.fulfill({ json: view() });
    });
    const kept = () => { const s = STATES.partner; return { uid: 'p1', status: 'accepted', created_at: '2026-11-15 10:00:00', payload: { title: 'Where your case is', value: s.says, prior: { stage: s.stage, waiting_on: s.waiting_on, held: false, open_total: 1, requests: [{ uid: 'r1' }] } } }; };
    await page.route('**/api/ai/rail/proposals?*', (r) => r.fulfill({ json: { proposals: now.moved ? [kept()] : [] } }));
    await page.route('**/api/ai/rail/proposals/*/decide', (r) => r.fulfill({ json: { ok: true } }));
    await page.route('**/api/ai/rail/quote', (r) => { quotes.push(r.request().postDataJSON()); return r.fulfill({ json: { ok: true, quote: { uid: 'q1', model: '@cf/openai/gpt-oss-120b', hold_microusd: 1200 } } }); });
    await page.route('**/api/ai/rail/run', (r) => r.fulfill({ contentType: 'text/event-stream', body: now.fail ? sse({ refusal: { status: 503, code: 'model_unavailable', message: 'Eadwyn could not be reached. Nothing was proposed.' } })
      : sse({ proposals: [{ uid: 'p1', title: 'Where your case is', value: STATES[now.name].says }], charged_microusd: 73 }) }));

    const open = async () => {
      await page.goto(`/incorporate?project=${project_id}`);
      if (dark) await page.evaluate(() => document.documentElement.classList.add('dark'));
      await expect(page.getByTestId('case-eadwyn')).toBeVisible();
    };
    const box = page.getByTestId('case-eadwyn');
    const check = async (name) => {
      if (width < 1024) for (const b of await box.getByRole('button').all()) expect((await b.boundingBox()).height).toBeGreaterThanOrEqual(44);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      const at = await box.boundingBox();
      expect(at.x >= 0 && at.x + at.width <= width).toBe(true);
      const axe = await new AxeBuilder({ page }).include('[data-testid="case-eadwyn"]').analyze();
      expect(axe.violations.map((v) => [v.id, v.nodes.map((n) => n.target.join(' '))])).toEqual([]);
      await page.screenshot({ path: testInfo.outputPath(`${name}-${width}${dark ? '-dark' : ''}.png`), fullPage: true });
    };

    for (const name of Object.keys(STATES)) {
      now.name = name;
      await open();
      const before = quotes.length;
      await page.getByTestId('button-case-eadwyn').focus();
      expect(quotes.length).toBe(before); // nothing is asked until the press
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('eadwyn-run-confirm')).toContainText('up to $0.0012');
      await page.getByTestId('button-eadwyn-run').click();
      await expect(page.getByTestId('case-eadwyn-readout')).toHaveText(STATES[name].says);
      await check(name);
    }
    // On a phone the tracker's one primary action is pinned: the app's tab bar must not cover it.
    now.name = 'partner';
    await open();
    await page.getByTestId('tracker-primary').click({ trial: true, timeout: 3000 });
    expect(quotes[0]).toEqual({ page: 'Founder · Build · Company creation', control: 'read:formation_case', space: { scope: 'project', id: project_id }, record: 5 });

    // Keep stores a note; a case that moves on says the note is older.
    now.name = 'partner';
    await open();
    await page.getByTestId('button-case-eadwyn').click();
    await page.getByTestId('button-eadwyn-run').click();
    await page.getByTestId('button-eadwyn-keep').click();
    await expect(page.getByTestId('case-eadwyn-kept')).toBeVisible();
    now.moved = true;
    await open();
    await page.getByTestId('case-eadwyn-kept').locator('summary').click();
    await expect(page.getByTestId('case-eadwyn-moved')).toContainText('has changed since this was written on 15 Nov 2026');
    await check('moved');

    // A run that fails: no read-out, and the tracker stays.
    now.moved = false; now.fail = true;
    await open();
    await page.getByTestId('button-case-eadwyn').click();
    await page.getByTestId('button-eadwyn-run').click();
    await expect(page.getByTestId('eadwyn-refusal').or(box.getByRole('status')).first()).toBeVisible();
    await expect(page.getByTestId('eadwyn-proposal')).toHaveCount(0);
    await expect(page.getByTestId('tracker-top')).toBeVisible();
    await check('failed');
    expect(writes).toEqual([]);
  });
}
