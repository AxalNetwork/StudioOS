/**
 * D9814 (#9814) — Account › Privacy › Investors and your cohort (D4955-p2,
 * AC-12 to AC-19): the founder's side of investor cohort access.
 *
 * The fixtures are `routes/investor_cohorts.ts`'s own shapes (`founderInvestorAccess`
 * and `GET /founder/intros`), and the last block reads that route so a fixture
 * cannot drift from it. Names are sample content.
 *
 * Run with:  node --import ./frontend/test/_deck-loader.mjs --test frontend/test/investor_cohort_privacy_9814.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  accessStateOf, accessSummary, dayLabel, decideIntro, emailOf, mailtoOf, messageOf, readList, saveVisibility, sortIntros,
} from '../src/pages/account/investorCohortPrivacyModel.js';
import { AccessList, IntroList, DecideDialog } from '../src/pages/account/InvestorCohortPrivacy.jsx';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p) => readFileSync(resolve(ROOT, p), 'utf8');
const html = (el) => renderToStaticMarkup(el);
const text = (el) => html(el).replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const noop = () => {};
const fail = (status, code) => Object.assign(new Error('refused'), { status, code });

const grant = (over) => ({
  investor_user_id: 11, investor_name: '[Investor A]', firm: '[Firm A]', cohort_cycle_id: 3, cohort_label: '[October 2026] cohort',
  granted_at: '2026-10-01 09:00:00', ends_at: '2027-03-31', ended_at: null, can_see: true, hidden_at: null, ...over,
});
const ACCESS = [
  grant(),
  grant({ investor_user_id: 13, investor_name: '[Investor C]', firm: '[Firm C]', can_see: false }),
  grant({ investor_user_id: 14, investor_name: '[Investor D]', firm: null, can_see: false, hidden_at: '2026-11-18 10:00:00' }),
  grant({ investor_user_id: 15, investor_name: '[Investor E]', firm: '[Firm E]', can_see: false, ends_at: '2026-11-15', ended_at: '2026-11-15' }),
];
const intro = (over) => ({
  uid: 'i1', investor: { id: 12, name: '[Investor B]', firm: '[Firm B]', email: null }, cohort_label: '[October 2026] cohort',
  message: '[Would you be open to a short call?]', created_at: '2026-11-12 08:00:00', state: 'pending', decided_at: null, ...over,
});
const INTROS = [
  intro({ uid: 'i3', investor: { id: 15, name: '[Investor E]', firm: '[Firm E]', email: null }, message: null, created_at: '2026-11-02 08:00:00', state: 'declined', decided_at: '2026-11-03 08:00:00' }),
  intro({ uid: 'i2', investor: { id: 11, name: '[Investor A]', firm: '[Firm A]', email: 'investor.a@firm-a.example' }, created_at: '2026-11-09 08:00:00', state: 'accepted', decided_at: '2026-11-10 08:00:00' }),
  intro(),
];

// --- the access list (AC-12) --------------------------------------------------

test('each access row reads Can see now, Cannot see now, Hidden by you since, or Ended', () => {
  assert.deepEqual(ACCESS.map(accessStateOf), ['see', 'cannot', 'hidden', 'ended']);
  const t = text(h(AccessList, { read: { status: 'ready', items: ACCESS } }));
  assert.match(t, /Can see now/);
  assert.match(t, /Cannot see now/);
  assert.match(t, /Hidden by you since 18 Nov 2026/);
  assert.match(t, /Ended 15 Nov 2026/);
  assert.match(t, /Open access first · 4 investors · 1 can see now/);
});

test('hiding is per investor: two grants of one investor count once', () => {
  assert.equal(accessSummary([grant(), grant({ cohort_cycle_id: 4 })]), '1 investor · 1 can see now');
});

test('the reason an investor cannot see you is ◇, never a working value (Q2 A, until the Worker serves it)', () => {
  const out = html(h(AccessList, { read: { status: 'ready', items: [ACCESS[1]] } }));
  assert.match(out, /◇<\/span>Reason not served by \/founder\/access yet/);
  assert.match(out, /title="Needs backend work"/);
});

test('Hide asks first, inline: they are not told you hid, and it applies to every cohort', () => {
  const t = text(h(AccessList, { read: { status: 'ready', items: ACCESS }, confirmFor: 11 }));
  assert.match(t, /\[Investor A\] will stop seeing your venture\. They are not told you hid\./);
  assert.match(t, /Applies to every cohort you are in/);
  // A hidden investor has Show again and no confirm.
  const hidden = text(h(AccessList, { read: { status: 'ready', items: [ACCESS[2]] }, confirmFor: 14 }));
  assert.match(hidden, /Show again/);
  assert.doesNotMatch(hidden, /will stop seeing/);
});

test('a failed hide leaves the row exactly as it was and never reads as hidden', async () => {
  const api = { setVisible: async () => { throw fail(500, 'internal_error'); } };
  const { items, outcome } = await saveVisibility(api, ACCESS, 11, false);
  assert.equal(items, ACCESS, 'the same rows, not a copy marked hidden');
  assert.deepEqual(outcome, { kind: 'failed', visible: false });
  const out = html(h(AccessList, { read: { status: 'ready', items }, saves: { 11: outcome } }));
  const row = out.slice(out.indexOf('data-investor="11"'), out.indexOf('data-investor="13"'));
  assert.match(row, /data-state="see"/);
  assert.match(row, /Can see now/);
  assert.match(row, /Not hidden · save failed/);
  assert.match(row, /Try again/);
  assert.doesNotMatch(row, /Hidden by you/);
});

test('a failed Show again keeps Hidden by you since', async () => {
  const api = { setVisible: async () => { throw fail(503); } };
  const { items, outcome } = await saveVisibility(api, ACCESS, 14, true);
  const t = text(h(AccessList, { read: { status: 'ready', items }, saves: { 14: outcome } }));
  assert.match(t, /Hidden by you since 18 Nov 2026/);
  assert.match(t, /Still hidden · save failed/);
});

test('a saved hide shows the Worker\'s list; 400 and 404 read the list again', async () => {
  const after = [grant({ can_see: false, hidden_at: '2026-12-05 09:00:00' })];
  const ok = await saveVisibility({ setVisible: async (id, v) => { assert.deepEqual([id, v], [11, false]); return { items: after }; } }, ACCESS, 11, false);
  assert.equal(ok.items, after);
  assert.equal(ok.outcome.kind, 'saved');
  const gone = await saveVisibility({ setVisible: async () => { throw fail(404, 'investor_not_found'); } }, ACCESS, 99, false);
  assert.deepEqual(gone.outcome, { kind: 'reread', visible: false, code: 'investor_not_found' });
  assert.equal(gone.items, ACCESS);
});

test('while saving, the row says Hiding… and offers nothing else', () => {
  const t = text(h(AccessList, { read: { status: 'ready', items: [ACCESS[0]] }, saves: { 11: { kind: 'saving', visible: false } } }));
  assert.match(t, /Hiding…/);
  assert.match(t, /Saving/);
  assert.doesNotMatch(t, /Hide from this investor/);
});

// --- each list loads and fails on its own (AC-16) ------------------------------

test('each list fails on its own: a failed read is Unavailable, never an empty list', async () => {
  const api = { access: async () => { throw fail(500); }, intros: async () => ({ items: INTROS }) };
  const [a, i] = await Promise.all([readList(api.access), readList(api.intros)]);
  assert.deepEqual(a, { status: 'unreadable', items: null });
  assert.equal(i.status, 'ready');
  const at = text(h(AccessList, { read: a, onRetry: noop }));
  assert.match(at, /Who can see your venture could not be read/);
  assert.match(at, /Try again/);
  assert.doesNotMatch(at, /No investor has access/);
  const it = text(h(IntroList, { read: i }));
  assert.match(it, /Waiting for you/);

  const b = await readList(async () => { throw fail(502); });
  const bt = text(h(IntroList, { read: b, onRetryRead: noop }));
  assert.match(bt, /Try again/);
  assert.match(bt, /Your introduction requests could not be read/);
  assert.doesNotMatch(bt, /No investor has asked/);
  // A body without `items` is not an empty list either.
  assert.equal((await readList(async () => ({}))).status, 'unreadable');
});

test('401 is Refused, not Unavailable; an empty read is the empty state', async () => {
  const r = await readList(async () => { throw fail(401); });
  assert.equal(r.status, 'refused');
  assert.match(text(h(AccessList, { read: r })), /Refused\./);
  assert.match(text(h(AccessList, { read: { status: 'ready', items: [] } })), /No investor has access to your cohort/);
  assert.match(text(h(IntroList, { read: { status: 'ready', items: [] } })), /No investor has asked for an introduction/);
  assert.match(html(h(AccessList, { read: { status: 'loading' } })), /aria-busy="true"/);
  assert.doesNotMatch(html(h(IntroList, { read: { status: 'loading' } })), /<button/, 'no Accept or Decline until the read returns');
});

test('Not recorded: no name says so; no firm is left out; a blank message is No message', () => {
  const t = text(h(IntroList, { read: { status: 'ready', items: [intro({ investor: { id: 1, name: null, firm: null, email: null }, message: '  ' })] } }));
  assert.match(t, /Name not recorded/);
  assert.match(t, /No message/);
  assert.equal(messageOf({ message: '' }), null);
});

// --- introductions (AC-13, AC-14) -----------------------------------------------

test('requests: waiting first, then newest', () => {
  assert.deepEqual(sortIntros(INTROS).map((i) => i.uid), ['i1', 'i2', 'i3']);
  const later = intro({ uid: 'i0', created_at: '2026-11-20 08:00:00' });
  assert.deepEqual(sortIntros([...INTROS, later]).map((i) => i.uid), ['i0', 'i1', 'i2', 'i3']);
  // A waiting request older than an answered one still comes first.
  const old = intro({ uid: 'old', created_at: '2026-10-20 08:00:00' });
  assert.deepEqual(sortIntros([...INTROS, old]).map((i) => i.uid), ['i1', 'old', 'i2', 'i3']);
});

test('the email shows only after Accept, whatever the row carries', () => {
  const leaked = intro({ investor: { id: 12, name: '[Investor B]', firm: '[Firm B]', email: 'investor.b@firm-b.example' } });
  assert.equal(emailOf(leaked), null);
  assert.equal(mailtoOf(leaked), null);
  assert.equal(emailOf({ ...leaked, state: 'declined' }), null);
  const pending = html(h(IntroList, { read: { status: 'ready', items: [leaked] } }));
  assert.doesNotMatch(pending, /investor\.b@firm-b\.example/);
  assert.match(pending, />Accept</);
  assert.match(pending, />Decline</);

  const accepted = html(h(IntroList, { read: { status: 'ready', items: [INTROS[1]] } }));
  assert.match(accepted, /investor\.a@firm-a\.example/);
  assert.match(accepted, /href="mailto:investor\.a@firm-a\.example"/);
  assert.match(accepted, />Copy</);
  assert.match(accepted, /Write to them/);
  assert.doesNotMatch(accepted, />Accept</, 'an answered request has no Accept');
});

test('Eadwyn\'s first-email proposal is ◇ under an accepted request, and is not a control', () => {
  const out = html(h(IntroList, { read: { status: 'ready', items: [INTROS[1]] } }));
  const box = out.slice(out.indexOf('data-testid="ica-eadwyn-pending"'));
  assert.match(box, /Draft route not built/);
  assert.doesNotMatch(box.slice(0, box.indexOf('</div>')), /<button/);
  const pending = html(h(IntroList, { read: { status: 'ready', items: [intro()] } }));
  assert.doesNotMatch(pending, /ica-eadwyn-pending/);
});

test('the decide dialog says the answer is final, and is a bottom sheet on a phone', () => {
  const acc = text(h(DecideDialog, { intro: intro(), accepted: true, onCancel: noop, onConfirm: noop }));
  assert.match(acc, /Accept \[Investor B\]’s request\?/);
  assert.match(acc, /You cannot change this answer\./);
  assert.match(text(h(DecideDialog, { intro: intro(), accepted: false, onCancel: noop, onConfirm: noop })), /They are told you declined\. You cannot change this answer\./);
  assert.match(text(h(DecideDialog, { intro: intro(), accepted: true, busy: true, onCancel: noop, onConfirm: noop })), /Saving…/);
  const sheet = html(h(DecideDialog, { intro: intro(), accepted: true, phone: true, onCancel: noop, onConfirm: noop }));
  assert.match(sheet, /rounded-t-2xl/);
  assert.match(sheet, /min-h-\[44px\]/);
  assert.match(sheet, /role="alertdialog"/);
});

test('Accept saves once, then reads the list again for the email', async () => {
  const calls = [];
  const afterRead = [{ ...intro(), state: 'accepted', investor: { id: 12, name: '[Investor B]', firm: '[Firm B]', email: 'investor.b@firm-b.example' } }];
  const api = {
    decide: async (uid, accepted) => { calls.push(['decide', uid, accepted]); return { intro: { uid, state: 'accepted' } }; },
    intros: async () => { calls.push(['intros']); return { items: afterRead }; },
  };
  const r = await decideIntro(api, [intro()], 'i1', true);
  assert.deepEqual(calls, [['decide', 'i1', true], ['intros']]);
  assert.deepEqual(r.outcome, { kind: 'saved', uid: 'i1', state: 'accepted' });
  assert.equal(emailOf(r.intros[0]), 'investor.b@firm-b.example');
});

test('Accept saved but the re-read failed: the answer shows, the email is Unavailable', async () => {
  const api = { decide: async () => ({ intro: { uid: 'i1', state: 'accepted' } }), intros: async () => { throw fail(500); } };
  const r = await decideIntro(api, [intro()], 'i1', true);
  assert.equal(r.intros[0].state, 'accepted');
  assert.equal(r.outcome.emailUnread, true);
  const t = text(h(IntroList, { read: { status: 'ready', items: r.intros }, decides: { i1: r.outcome } }));
  assert.match(t, /Their email address could not be read/);
});

test('a second answer is refused: 409 already_decided and 404 intro_not_found read the list again', async () => {
  const fresh = [intro({ state: 'declined', decided_at: '2026-11-13 08:00:00' })];
  const api409 = { decide: async () => { throw fail(409, 'already_decided'); }, intros: async () => ({ items: fresh }) };
  const a = await decideIntro(api409, [intro()], 'i1', true);
  assert.equal(a.outcome.kind, 'already_decided');
  assert.equal(a.intros, fresh);
  assert.match(text(h(IntroList, { read: { status: 'ready', items: a.intros }, banner: { kind: 'already_decided' } })), /You already answered this request Nothing changed/);

  const api404 = { decide: async () => { throw fail(404, 'intro_not_found'); }, intros: async () => ({ items: [] }) };
  const b = await decideIntro(api404, [intro()], 'i1', false);
  assert.equal(b.outcome.kind, 'not_found');
  assert.deepEqual(b.intros, []);
  assert.match(text(h(IntroList, { read: { status: 'ready', items: [] }, banner: { kind: 'not_found' } })), /This request no longer exists/);
});

test('a failed answer leaves the request Waiting for you, with Try again', async () => {
  const before = [intro()];
  const api = { decide: async () => { throw fail(500, 'internal_error'); }, intros: async () => { throw new Error('not read'); } };
  const r = await decideIntro(api, before, 'i1', true);
  assert.equal(r.intros, before);
  assert.deepEqual(r.outcome, { kind: 'failed', uid: 'i1', accepted: true });
  const t = text(h(IntroList, { read: { status: 'ready', items: r.intros }, decides: { i1: r.outcome } }));
  assert.match(t, /Waiting for you/);
  assert.match(t, /Your answer was not saved/);
  assert.match(t, /Try again/);
});

test('dates are calendar days: a bare last day is not shifted by the zone', () => {
  assert.equal(dayLabel('2027-03-31'), '31 Mar 2027');
  assert.equal(dayLabel('2026-11-18 10:00:00'), '18 Nov 2026');
  assert.equal(dayLabel(null), null);
});

// --- the phone (AC-17) ----------------------------------------------------------

test('on a phone, controls are 44px and Accept and Decline stack full width', () => {
  const out = html(h(IntroList, { read: { status: 'ready', items: [intro()] }, phone: true }));
  assert.match(out, /flex gap-2 flex-col"><button type="button" class="[^"]*min-h-\[44px\]/);
  const acc = html(h(AccessList, { read: { status: 'ready', items: [ACCESS[0]] }, phone: true }));
  assert.match(acc, /min-h-\[44px\]/);
});

// --- the wiring -------------------------------------------------------------------

test('the client calls the four founder routes, and the route still serves these shapes', () => {
  const client = read('frontend/src/lib/api/investorCohortsFounder.js');
  assert.match(client, /const BASE = '\/investor-cohorts\/founder'/);
  assert.match(client, /`\$\{BASE\}\/access`/);
  assert.match(client, /`\$\{BASE\}\/access\/\$\{enc\(investorUserId\)\}`, \{\s*method: 'PUT'/);
  assert.match(client, /`\$\{BASE\}\/intros\/\$\{enc\(uid\)\}\/decide`, \{\s*method: 'POST'/);
  const route = read('cloudflare-worker/src/routes/investor_cohorts.ts');
  for (const r of ["r.get('/founder/access'", "r.put('/founder/access/:investorUserId'", "r.get('/founder/intros'", "r.post('/founder/intros/:uid/decide'"]) {
    assert.ok(route.includes(r), r);
  }
  assert.match(route, /email: i\.decision === 'accepted' \? i\.investor_email \?\? null : null/);
  assert.match(route, /code: 'already_decided'/);
  assert.match(route, /code: 'intro_not_found'/);
  const svc = read('cloudflare-worker/src/services/investorCohortAccess.ts');
  for (const f of ['investor_user_id:', 'investor_name:', 'firm:', 'cohort_label:', 'granted_at:', 'ends_at:', 'ended_at:', 'can_see:', 'hidden_at:']) {
    assert.ok(svc.includes(f), f);
  }
});

test('Account › Privacy mounts the group beside the mentor card, for everyone but an investor', () => {
  const page = read('frontend/src/pages/SettingsPage.jsx');
  const mentor = page.indexOf('<CohortAdvisorAccessCard flash={flash} />');
  const group = page.indexOf("{data?.role !== 'investor' && <InvestorCohortPrivacy />}");
  assert.ok(mentor > 0 && group > mentor && group - mentor < 120, 'the group follows the mentor card');
  assert.match(page, /lazySection\(\(\) => import\('\.\/account\/InvestorCohortPrivacy'\), 'Investors and your cohort'\)/);
});
