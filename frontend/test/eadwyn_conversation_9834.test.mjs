/**
 * D9834 part 3 (#9834, canvas "Eadwyn Rail Shell", ERL-28 to ERL-34): the Studio home conversation says whether
 * Eadwyn answers. Explain and Send need Eadwyn; the history, Skip and Copy conversation do not. The draft stays in
 * the box while Eadwyn is down, and each docs link is named for its target.
 *
 * `PersonalAdvisor` reaches `lib/advisor/router.js`, which a Node test cannot import, so its wiring is pinned in
 * the source (as the D9289 and D701 tests do); the rules it calls live in `lib/advisor/eadwynAvailability.js`
 * and are run here.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/eadwyn_conversation_9834.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { codeOnly } from './_codeOnly.mjs';
import {
  AVAIL, AVAIL_COPY, availabilityReducer, bannerFor, conversationText, initialAvailability, isUnreachable,
  learnLinkLabel, serviceActionName, serviceReady,
} from '../src/lib/advisor/eadwynAvailability.js';

const ADVISOR = codeOnly(readFileSync('frontend/src/components/advisor/PersonalAdvisor.jsx', 'utf8'));
const between = (from, to) => {
  const a = ADVISOR.indexOf(from);
  assert.ok(a >= 0, `missing: ${from}`);
  const b = ADVISOR.indexOf(to, a + from.length);
  assert.ok(b > a, `missing after ${from}: ${to}`);
  return ADVISOR.slice(a, b);
};
const run = (events, from = initialAvailability) => events.reduce((s, type) => availabilityReducer(s, { type }), from);

test('the states: checking until a call answers, down on no answer, back once a call answers after down', () => {
  // Mutations checked: answered from down returning up (no Back); retry from up moving to rechecking;
  // sent leaving Back in place; an unknown state not falling back to checking.
  assert.equal(initialAvailability, AVAIL.CHECKING);
  assert.equal(run(['answered']), AVAIL.UP);
  assert.equal(run(['unreachable']), AVAIL.DOWN);
  assert.equal(run(['answered', 'unreachable']), AVAIL.DOWN);
  assert.equal(run(['unreachable', 'answered']), AVAIL.BACK, 'an answer after down says Eadwyn is back');
  assert.equal(run(['unreachable', 'retry']), AVAIL.RECHECKING);
  assert.equal(run(['unreachable', 'retry', 'answered']), AVAIL.BACK, 'Retry\'s answer is a recovery');
  assert.equal(run(['unreachable', 'retry', 'unreachable']), AVAIL.DOWN);
  assert.equal(run(['unreachable', 'answered', 'answered']), AVAIL.BACK, 'Back stays until the member sends');
  assert.equal(run(['unreachable', 'answered', 'sent']), AVAIL.UP, 'the member\'s next Send ends Back');
  assert.equal(run(['answered', 'retry']), AVAIL.UP, 'a Retry with nothing down changes nothing');
  assert.equal(run(['retry']), AVAIL.CHECKING);
  assert.equal(availabilityReducer('nonsense', { type: 'noop' }), AVAIL.CHECKING);
  assert.equal(availabilityReducer(AVAIL.UP, null), AVAIL.UP);
});

test('unreachable is no answer or a not-taking-work status; a refusal of the answer itself is an answer', () => {
  // Mutations checked: 503 dropped; 422 counted as unreachable; an abort counted as unreachable.
  for (const e of [new TypeError('Failed to fetch'), { status: 0 }, { status: 408 }, { status: 423 }, { status: 429 }, { status: 502 }, { status: 503 }, { status: 504 }]) {
    assert.equal(isUnreachable(e), true, JSON.stringify(e));
  }
  for (const e of [null, undefined, { status: 400 }, { status: 401 }, { status: 403 }, { status: 409 }, { status: 422 }, { status: 500 }, Object.assign(new Error('x'), { name: 'AbortError' })]) {
    assert.equal(isUnreachable(e), false, JSON.stringify(e));
  }
});

test('service actions are pressable only once Eadwyn answers, and carry the reason in their name', () => {
  // Mutations checked: serviceReady true while checking; Send while down not naming "when Eadwyn is back".
  assert.deepEqual(Object.values(AVAIL).filter(serviceReady), [AVAIL.UP, AVAIL.BACK]);
  assert.equal(serviceActionName('Explain', AVAIL.UP), 'Explain');
  assert.equal(serviceActionName('Explain', AVAIL.CHECKING), 'Explain · checking…');
  assert.equal(serviceActionName('Explain', AVAIL.RECHECKING), 'Explain · checking…');
  assert.equal(serviceActionName('Explain', AVAIL.DOWN), 'Explain · unavailable');
  assert.equal(serviceActionName('Send', AVAIL.CHECKING), 'Send · checking…');
  assert.equal(serviceActionName('Send', AVAIL.DOWN), 'Send again · when Eadwyn is back');
  assert.equal(serviceActionName('Send', AVAIL.BACK), 'Send');
});

test('the banner: a word and a glyph for each state, Retry only while down, none while up', () => {
  // Mutations checked: Retry on checking; Back without the draft sentence when a draft is kept; a banner while up.
  assert.equal(bannerFor(AVAIL.UP), null);
  const down = bannerFor(AVAIL.DOWN);
  assert.equal(down.title, 'Eadwyn is unavailable right now.');
  assert.match(down.body, /copy it or skip a question\. Explain and Send need Eadwyn\./);
  assert.equal(down.glyph, '!');
  assert.equal(down.retry, true);
  for (const s of [AVAIL.CHECKING, AVAIL.RECHECKING]) {
    const b = bannerFor(s);
    assert.equal(b.title, 'Checking Eadwyn…');
    assert.equal(b.glyph, '◌');
    assert.equal(b.retry, false);
  }
  assert.equal(bannerFor(AVAIL.BACK, { hasDraft: true }).body, 'Your draft is still here. Send it when you are ready.');
  assert.equal(bannerFor(AVAIL.BACK).body, '');
  assert.equal(bannerFor(AVAIL.BACK).glyph, '✓');
  assert.equal(AVAIL_COPY.notSent, 'Not sent. Eadwyn is unavailable; your draft is kept.');
});

test('Copy conversation copies the history in order, without lines not yet sent or tool envelopes', () => {
  // Mutations checked: unsent lines kept; roles swapped; the order reversed.
  const text = conversationText([
    { role: 'assistant', content: 'Which stage best describes [Venture] today?' },
    { role: 'user', content: 'We have a waitlist.' },
    { role: 'tool', content: '{"result":1}' },
    { role: 'user', content: 'still sending', sending: true },
    { role: 'user', content: 'never sent', unsent: true },
    { role: 'assistant', content: '  ' },
    { role: 'assistant', content: 'Thanks. That puts you in *Validate*.' },
  ]);
  assert.equal(text, 'Eadwyn: Which stage best describes [Venture] today?\n\nYou: We have a waitlist.\n\nEadwyn: Thanks. That puts you in *Validate*.');
  assert.equal(conversationText(null), '');
});

test('a docs link is named for its target, never a bare "Learn"', () => {
  // Mutations checked: the subject dropped from the label; an empty subject still drawing a link.
  assert.equal(learnLinkLabel('Pricing evidence'), 'Learn about Pricing evidence');
  assert.equal(learnLinkLabel('  the   Validate stage '), 'Learn about the Validate stage');
  assert.equal(learnLinkLabel(''), null);
  assert.equal(learnLinkLabel(null), null);
  for (const f of ['frontend/src/components/advisor/AdvisorProgressWidget.jsx', 'frontend/src/components/advisor/eadwynPhone.jsx']) {
    const src = codeOnly(readFileSync(f, 'utf8'));
    assert.doesNotMatch(src, /aria-hidden="true" \/>Learn\n|\/> Learn\n/, `${f}: no bare Learn link`);
    assert.match(src, /learnLinkLabel\(/, `${f}: the link takes its target's name`);
  }
});

test('PersonalAdvisor: each service call moves the state, and Send does nothing until Eadwyn answers', () => {
  // Mutations checked: the start's answer not dispatched; the send guard removed; a tool send's failure not
  // marking down; Explain's HTTP status not carried to the catch.
  assert.match(ADVISOR, /useReducer\(availabilityReducer, initialAvailability\)/);
  const boot = between('const bootstrap = useCallback(async () => {', '}, [user?.role, user?.name]);');
  assert.match(boot, /await api\.advisor\.start\(\);\s*dispatchAvail\(\{ type: 'answered' \}\);/);
  assert.match(boot, /dispatchAvail\(\{ type: isUnreachable\(e\) \? 'unreachable' : 'answered' \}\);\s*availabilityRef\.current\?\.\(true\);\s*setLoadError/);
  const send = between('const submit = useCallback(async (rawValue, evidenceArg, retryOf) => {', 'let r = sent.r;');
  assert.match(send, /if \(sent\.kind === 'unsent'\) \{\s*if \(isUnreachable\(sent\.error\)\) dispatchAvail\(\{ type: 'unreachable' \}\);/);
  assert.match(send, /dispatchAvail\(\{ type: 'sent' \}\);/);
  const explain = between('const openTutor = useCallback(async (topic) => {', '}, [conversationId, question, explainKey]);');
  assert.match(explain, /err\.status = res\.status;\s*throw err;/);
  assert.match(explain, /dispatchAvail\(\{ type: 'answered' \}\);\s*\} catch \(e\) \{/);
  assert.match(explain, /e\.status != null \? isUnreachable\(e\) : e instanceof TypeError/);
  const tool = between('const submitToolAuto = useCallback(async (raw, retryOf = null) => {', 'const reason = unsentReason(e);');
  assert.match(tool, /dispatchAvail\(\{ type: 'sent' \}\);\s*\} catch \(e\) \{\s*if \(isUnreachable\(e\)\) dispatchAvail\(\{ type: 'unreachable' \}\);/);
  const handle = between('const handleSend = useCallback(() => {', 'routeComposerSend(input');
  assert.match(handle, /if \(!serviceReady\(availRef\.current\)\) return;/);
  const retry = between('const retryAvailability = useCallback(async () => {', '}, [conversationId]);');
  assert.match(retry, /dispatchAvail\(\{ type: 'retry' \}\);\s*if \(!conversationId\) \{ setBootRun\(\(n\) => n \+ 1\); return; \}/);
  assert.match(retry, /await api\.advisor\.progress\(\);/);
});

test('PersonalAdvisor: the frames draw the banner, Explain and Send by state, the kept draft and Copy', () => {
  // Mutations checked: Explain's aria-disabled dropped; the option chips pressable while down; the banner not a
  // status region; Copy hidden while down.
  const q = between('function CurrentQuestion({ q, onExplain }) {', '\nfunction ');
  assert.match(q, /onClick=\{explainReady \? onExplain : undefined\}/);
  assert.match(q, /aria-disabled=\{explainReady \? undefined : 'true'\}/);
  assert.match(q, /\{explainName\}/);
  assert.doesNotMatch(q, /disabled=\{!explainReady/, 'Explain stays focusable so its reason is heard');
  const c = between('function Composer(', 'function TutorPanel(');
  assert.match(c, /<AvailabilityBanner state=\{state\} hasDraft=\{Boolean\(input && input\.trim\(\)\)\} onRetry=\{ctx\?\.onRetryAvailability \|\| null\} \/>/);
  assert.match(c, /disabled=\{busy \|\| disabled \|\| !ready\}/, 'an option sends, so it waits for Eadwyn');
  assert.match(c, /onClick=\{ready \? onSend : undefined\}/);
  assert.match(c, /aria-label=\{sendName\}/);
  assert.match(c, /const draftKept = state === AVAIL\.DOWN && Boolean\(input && input\.trim\(\)\);/);
  assert.match(c, /\{AVAIL_COPY\.notSent\}/);
  assert.match(c, /Copy conversation/);
  assert.doesNotMatch(c.slice(c.indexOf('ctx?.onCopy &&')), /^[^\n]*ready/, 'Copy does not wait for Eadwyn');
  assert.doesNotMatch(between('{skipAllowed && !disabled && !paused && (', '</button>'), /ready/, 'Skip does not wait for Eadwyn');
  const banner = between('function AvailabilityBanner(', '\n}\n');
  assert.match(banner, /role="status" aria-live="polite"/);
  assert.match(banner, /b\.retry && onRetry/);
  assert.match(banner, /aria-hidden="true" className="font-bold">\{b\.glyph\}/);
  const ctx = between('const composerCtx = useMemo(() => ({', '}), [');
  assert.match(ctx, /avail,\s*onRetryAvailability: retryAvailability,\s*onCopy: messages\.length > 0 \? copyConversation : null,/);
});
