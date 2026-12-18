/**
 * #10460 (D10460) — the investor sees what they answered apart from what was
 * offered, and "respond by" only while the offer is unanswered.
 *
 * WHAT IS PINNED (proRataAction / responseLine, the Ownership & rights line):
 *   - offered: the offer and "respond by", no response line;
 *   - taking: the offer without "respond by", and "You are taking <amount>" in
 *     the offer's own currency with the day answered;
 *   - waived: "You waived this offer"; expired: "This offer expired";
 *   - a row the Worker marks unreadable (another currency than its round's)
 *     shows its reason and no amount.
 * On main every state read the same "respond by" line. Synthetic reads only.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/pro_rata_response_10460.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { proRataAction } from '../src/pages/portfolio/proRataOfferModel.js';

const ROUND = { uid: 'r', name: 'Series A', close_date: null, href: '/deals/41', href_not_recorded: null };
const OFFER = { readable: true, amount_cents: 310000, currency: 'EUR', respond_by: '2026-11-30', state: 'offered', taking_cents: null, responded_at: null };
const act = (offer) => proRataAction({ state: 'ok', value: { live_round: ROUND, offer, offer_not_recorded: null } });

test('#10460 each state reads its own way; respond by only while unanswered', () => {
  const offered = act(OFFER);
  assert.match(offered.line, /offer to you: up to €3,100 · respond by 30 Nov 2026$/);
  assert.equal(offered.response, null);

  const taking = act({ ...OFFER, state: 'taking', taking_cents: 150000, responded_at: '2026-11-20T10:00:00Z' });
  assert.doesNotMatch(taking.line, /respond by/);
  assert.equal(taking.response, 'You are taking €1,500 · answered 20 Nov 2026');

  const waived = act({ ...OFFER, state: 'waived', responded_at: '2026-11-21' });
  assert.doesNotMatch(waived.line, /respond by/);
  assert.equal(waived.response, 'You waived this offer · answered 21 Nov 2026');

  const expired = act({ ...OFFER, state: 'expired' });
  assert.doesNotMatch(expired.line, /respond by/);
  assert.equal(expired.response, 'This offer expired');

  const lines = [offered, taking, waived, expired].map((a) => `${a.line}|${a.response}`);
  assert.equal(new Set(lines).size, 4, 'four states, four distinct readings');
});

test('#10460 taking with no amount recorded says so, never 0', () => {
  assert.equal(act({ ...OFFER, state: 'taking', taking_cents: null }).response, 'You are taking an amount not recorded');
});

test('#10460 a mismatched currency shows its reason and no amount', () => {
  const a = act({ readable: false, reason: 'This offer was recorded in a different currency from the round, so its amount is not shown. Ask the company to correct it.',
    currency: 'USD', round_currency: 'EUR', amount_cents: 500000, taking_cents: null, state: 'offered', respond_by: '2026-12-01' });
  assert.equal(a.line, 'Series A is live · This offer was recorded in a different currency from the round, so its amount is not shown. Ask the company to correct it.');
  assert.equal(a.offerRecorded, false);
});
