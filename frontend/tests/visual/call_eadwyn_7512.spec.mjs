/**
 * D7512 (#7512, boards RAC16, RAC20, RAC20C): Calls follow-through's three "with Eadwyn" controls at 1440 and 390,
 * light and dark: price, proposal with its source rows, Keep, and an answer that costs nothing. Every read is answered
 * here with invented records; no model runs. Any write to a call fails the test: Keep only ticks boxes or fills a field.
 */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { prepare } from './_editor.mjs';
test.setTimeout(90_000);
test.use({ actionTimeout: 10_000 });

const sse = (data) => `event: done\ndata: ${JSON.stringify({ proposals: [], dropped: [], charged_microusd: null, ...data })}\n\n`;
const person = (id, o = {}) => ({ recipient_id: id, named: true, name: `Synthetic Investor ${id}`, origin: 'chosen', reasons: [], group: 'not_opened', delivery_state: 'notified', opened_at: null, responded_at: null, last_reminded_at: null, reminder_count: 0, block: null, ...o });
const facts = (id, o = {}) => ({ recipient_id: id, group: 'not_opened', opened_at: null, last_reminded_at: null, reminder_count: 0, ...o });
const PROPOSALS = {
  'propose:reminders': { uid: 'p1', title: 'Who to remind', value: 'Tick 3 of the 3 who can be reminded: 1 opened and not answered, 2 not opened or not delivered.', why: 'One opened it some days ago and two have not opened it.', picks: [1, 2, 3], rows: [facts(1, { group: 'opened_unanswered', opened_at: '2026-10-11' }), facts(2, { last_reminded_at: '2026-10-13', reminder_count: 1 }), facts(3)] },
  'draft:call_terms': { uid: 'p2', title: 'Plain terms', value: 'A SAFE at an $8,000,000 cap. The minimum cheque is $25,000.' },
  'propose:leave_out': { uid: 'p3', title: 'Who to leave out', value: 'Leave out 1 of the 1 who never opened the closed call.', why: null, picks: [522], rows: [facts(22)] },
};

for (const [width, dark] of [[1440, false], [1440, true], [390, false], [390, true]]) {
  test(`Calls follow-through's Eadwyn controls at ${width}px${dark ? ' in dark' : ''}`, async ({ page, request }, testInfo) => {
    const m = await prepare(page, request);
    const project_id = m.oneClick.projectId;
    const writes = [];
    const state = { short: false, control: null };
    const call = (uid, o) => ({ id: { open: 7, closed: 9, draft: 3 }[uid], uid, project_id, name: { open: 'Bridge', closed: 'Seed extension', draft: 'Second close' }[uid], amount_cents: 50000000, instrument: 'safe', terms: 'A SAFE at an $8,000,000 cap with a $25,000 minimum, closing in October.', minimum_cheque_cents: 2500000, valuation_cap_cents: 800000000, discount_bps: null, pre_money_cents: null, target_close: '2026-12-15', state: 'sent', sent_at: '2026-10-05', closed_at: null, source_call_id: null, deck_id: 1, data_room_project_uid: null, revision: 1, ...o });
    const calls = { open: call('open', {}), closed: call('closed', { state: 'closed', target_close: '2026-10-12', closed_at: '2026-10-12' }), draft: call('draft', { state: 'draft', sent_at: null, source_call_id: 9 }) };
    const pageOf = (c) => ({ call: c, viewer: 'founder', relation: 'owner', can: { draft: true, answer: true, audience: true, send: true, extend: true, close: true }, read_only: c.state === 'closed', recipients: [], questions: [], counsel_approved: false, readiness: [], progress: { received: 0, opened: 0, data_room_requests: 0, commitments: 0, not_delivered: null, committed_cents: 0, target_cents: c.amount_cents } });
    const follow = (c) => ({ venture: { name: 'Tidewell' }, relation: 'owner', source: null, exports: [], start_new: { on: true, sentence: null }, call: c, can: { remind: true, export: true, record: true, start_new: c.state === 'closed' },
      remind: { on: c.state === 'sent', reason: 'closed', sentence: 'This call is closed. Nobody can be reminded.', limit: 2, spacing_days: 3 }, counts: { recipients: 4, not_opened: 3, opened_unanswered: 1, not_delivered: 0, responded: 0 },
      recipients: [person(1, { group: 'opened_unanswered', opened_at: '2026-10-11' }), person(2, { last_reminded_at: '2026-10-13', reminder_count: 1 }), person(3, { named: false, name: undefined, origin: 'match', reasons: ['Climate'] }), person(4, { block: 'limit', reminder_count: 2, last_reminded_at: '2026-10-13' })] });
    await page.setViewportSize({ width, height: 900 });
    if (dark) await page.addInitScript(() => { try { localStorage.setItem('theme', 'dark'); } catch { /* storage off */ } });
    await page.route('**/api/round-calls**', async (r) => {
      const req = r.request(); const path = new URL(req.url()).pathname; const [, uid, rest] = /round-calls\/?([^/]*)\/?(.*)$/.exec(path);
      if (req.method() === 'POST' && rest === 'audience-preview') return r.fulfill({ json: { chosen: 1, matched: 0, reason: null, not_on_axal: [] } });
      if (req.method() === 'PUT' && uid === 'draft' && !rest) return r.fulfill({ json: calls.draft });
      if (req.method() !== 'GET') { writes.push(`${req.method()} ${path}`); return r.fulfill({ status: 500, json: { error: 'x', message: 'x' } }); }
      if (uid === 'availability') return r.fulfill({ json: { enabled: true } });
      if (uid === 'context') return r.fulfill({ json: { project: { id: project_id, uid: 'tidewell', name: 'Tidewell' }, round: null, scenario: null, term_seeds: {}, decks: [{ id: 1, version: 1, title: 'Deck', is_current: 1, created_at: '2026-10-01', slide_count: 10 }], chosen: [{ prospect_id: 521, name: 'Synthetic Investor 21', email: 'i21@example.invalid' }, { prospect_id: 522, name: 'Synthetic Investor 22', email: 'i22@example.invalid' }], data_room: null } });
      if (!uid) return r.fulfill({ json: { items: [] } });
      if (rest === 'source-audience') return r.fulfill({ json: { source: { uid: 'closed', name: 'Seed extension', closed_at: '2026-10-12' }, counts: { chosen: 2, did_not_respond: 2, not_delivered: 0, responded: 0 }, rows: [{ recipient_id: 21, prospect_id: 521, name: 'Synthetic Investor 21', on_source: 'did_not_respond', today: 'verified', ticked: true }, { recipient_id: 22, prospect_id: 522, name: 'Synthetic Investor 22', on_source: 'did_not_respond', today: 'verified', ticked: true }] } });
      return r.fulfill({ json: rest === 'follow-through' ? follow(calls[uid]) : pageOf(calls[uid]) });
    });
    await page.route('**/api/contacts/raise-prospects/invites?*', (r) => r.fulfill({ json: { can_invite: true, items: [] } }));
    await page.route('**/api/ai/rail/proposals?*', (r) => r.fulfill({ json: { proposals: [] } }));
    await page.route('**/api/ai/rail/proposals/*/decide', (r) => r.fulfill({ json: { ok: true } }));
    await page.route('**/api/ai/rail/quote', (r) => {
      state.control = r.request().postDataJSON().control;
      return state.short ? r.fulfill({ status: 409, json: { error: 'evidence_short', message: 'Everyone you asked has answered. Nothing ran; nothing was charged.' } })
        : r.fulfill({ json: { ok: true, quote: { uid: 'q1', model: '@cf/meta/llama-3.1-8b-instruct-fp8', hold_microusd: 1200 } } });
    });
    await page.route('**/api/ai/rail/run', (r) => r.fulfill({ contentType: 'text/event-stream', body: sse({ proposals: [PROPOSALS[state.control]], charged_microusd: 900 }) }));

    const open = async (uid) => {
      await page.goto(`/raise/capital-relationships/calls/${uid}?project_id=${project_id}`);
      if (dark) await page.evaluate(() => document.documentElement.classList.add('dark'));
    };
    const propose = async (key) => {
      const box = page.getByTestId(`call-eadwyn-${key}`);
      await expect(box).toBeVisible();
      await page.getByTestId(`button-call-${key}`).focus();
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('eadwyn-run-confirm')).toContainText('up to $0.0012');
      await page.getByTestId('button-eadwyn-run').click();
      await expect(box.getByTestId('eadwyn-proposal')).toContainText('proposed, not kept');
      if (width < 1024) for (const b of await box.getByRole('button').all()) expect((await b.boundingBox()).height).toBeGreaterThanOrEqual(44);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      const at = await box.boundingBox(); // a sheet hides what is too wide, so the page itself never scrolls
      expect(at.x >= 0 && at.x + at.width <= width).toBe(true);
      const axe = await new AxeBuilder({ page }).include(`[data-testid="call-eadwyn-${key}"]`).analyze();
      expect(axe.violations.map((v) => [v.id, v.nodes.map((n) => n.target.join(' '))])).toEqual([]);
      await box.scrollIntoViewIfNeeded();
      await box.screenshot({ path: testInfo.outputPath(`${key.replace(':', '-')}-${width}${dark ? '-dark' : ''}.png`) });
      return box;
    };

    // RAC16: who to remind.
    await open('open');
    const remind = await propose('propose:reminders');
    await expect(remind.getByTestId('call-eadwyn-rows-propose:reminders')).toContainText('Matching investor · Climate');
    await expect(page.getByTestId('ft-remind').filter({ visible: true })).toBeDisabled();
    await remind.getByTestId('button-eadwyn-keep').click();
    await expect(page.getByTestId('ft-remind').filter({ visible: true })).toHaveText('Remind (3)');
    state.short = true;
    await page.getByTestId('button-call-propose:reminders').click();
    await expect(page.getByTestId('call-eadwyn-answer-propose:reminders')).toContainText('nothing was charged');
    await expect(page.getByTestId('ft-remind').filter({ visible: true })).toHaveText('Remind (3)');
    state.short = false;

    // RAC20: shorter plain terms, in step 1 of a new call.
    await open('closed');
    await page.getByTestId('ft-start-new').click();
    const terms = await propose('draft:call_terms');
    await expect(page.getByTestId('ft-new-terms')).toHaveValue(/closing in October/);
    await terms.getByTestId('button-eadwyn-keep').click();
    await expect(page.getByTestId('ft-new-terms')).toHaveValue(PROPOSALS['draft:call_terms'].value);

    // RAC20C: who to leave out, on the draft's audience step.
    await open('draft');
    await page.getByTestId('call-continue-draft').click();
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(page.getByTestId('call-source-footer')).toHaveText('Showing 2 of 2 · 2 ticked');
    const out = await propose('propose:leave_out');
    await expect(page.getByTestId('call-source-footer')).toHaveText('Showing 2 of 2 · 2 ticked');
    await out.getByTestId('button-eadwyn-keep').click();
    await expect(page.getByTestId('call-source-footer')).toHaveText('Showing 2 of 2 · 1 ticked');
    await expect(page.getByLabel('Include Synthetic Investor 22')).not.toBeChecked();

    expect(writes).toEqual([]);
  });
}
