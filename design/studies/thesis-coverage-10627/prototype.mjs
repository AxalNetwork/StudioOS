/**
 * #10627 — the study page: set-up, one participant's eight views, the hand-off
 * screen, and a review of every case and state for whoever runs the study.
 *
 * It holds answers in memory only, reaches no network (the build's CSP allows
 * none) and stores nothing. The one way out is the file the facilitator saves,
 * which holds codes and times. A participant is never told a variant's name, a
 * case's kind or a score.
 */
import { AS_OF, CASES } from './cases.mjs';
import { ALLOCATION, SLOT_IDS, VIEWS } from './allocation.mjs';
import { LABELS, cardsHtml, caseView, dayText, escapeHtml as e, evidenceHtml, fieldsHtml, fitCellHtml, tableHtml, thesisHtml } from './view.mjs';
import { ANSWERS, FIELD_KEYS, emptyResults } from './score.mjs';

const BUILD = document.documentElement.dataset.build;
const CASE = new Map(CASES.map((c) => [c.id, c]));
const VIEW = new Map(CASES.map((c) => [c.id, caseView(c)]));
const app = document.getElementById('app'), live = document.getElementById('live');
const phone = matchMedia('(max-width: 899px)');
const $ = (selector, root = app) => root.querySelector(selector);
const say = (text) => { live.textContent = ''; setTimeout(() => { live.textContent = text; }, 30); };

/** Draws a screen and moves focus to its heading, so a screen reader starts at the top of the new one. */
let onWidth = null;
function screen(html) {
  onWidth = null;
  app.innerHTML = html;
  scrollTo(0, 0);
  $('h1').focus({ preventScroll: true });
}
phone.addEventListener('change', () => onWidth?.());

/** A modal dialog: focus goes to its heading; Back or Escape closes it and `back` puts focus where it came from. */
function sheet(kind, title, small, html, back, foot = '') {
  const d = document.createElement('dialog');
  d.className = kind; d.setAttribute('aria-labelledby', `${kind}-title`);
  const fill = (t, s, body, f) => {
    d.innerHTML = `<header><button type="button" class="btn" data-close><span aria-hidden="true">‹</span> Back</button><div><span class="mu small">${e(s)}</span><h2 id="${kind}-title" tabindex="-1">${e(t)}</h2></div></header><div class="body">${body}</div>${f ? `<footer>${f}</footer>` : ''}`;
    $('h2', d).focus();
  };
  d.addEventListener('click', (ev) => { if (ev.target.closest('[data-close]')) d.close(); });
  d.addEventListener('close', () => { d.remove(); back(); });
  document.body.append(d); d.showModal(); fill(title, small, html, foot);
  return { d, fill };
}

function openThesis(id, opener, log) {
  if (log) log.thesis_opened = true;
  sheet('thesis', 'Your thesis', 'What the fit is compared with', thesisHtml(CASE.get(id)), () => opener.isConnected && opener.focus({ preventScroll: true }));
}
function openEvidence(v, key, back, log) {
  const draw = (k) => {
    if (log && !log.evidence_opened.includes(k)) log.evidence_opened.push(k);
    const at = FIELD_KEYS.indexOf(k), next = FIELD_KEYS[at + 1];
    return [`${LABELS[k]} evidence`, `${v.company} · criterion ${at + 1} of 4`, evidenceHtml(v, k),
      next ? `<button type="button" class="btn p" data-evidence="${next}">Next criterion: ${LABELS[next]}</button>` : ''];
  };
  const [title, small, body, foot] = draw(key);
  const box = sheet('evidence', title, small, body, back, foot);
  box.d.addEventListener('click', (ev) => { const b = ev.target.closest('[data-evidence]'); if (b) box.fill(...draw(b.dataset.evidence)); });
}

/** The company list for some cases in one variant. `log` collects what was opened, in a session. */
function mountList(root, ids, variant, log = null) {
  const open = new Set(), views = ids.map((id) => VIEW.get(id));
  const draw = () => { root.innerHTML = phone.matches ? cardsHtml(views, variant) : tableHtml(views, variant, open); };
  const cell = (id) => $(`[data-fit="${id}"]`, root)?.focus({ preventScroll: true });
  const openFields = () => { if (log) log.fields_opened = true; };
  root.onclick = (ev) => {
    const b = ev.target.closest('button');
    if (!b) return;
    if (b.dataset.fields) {
      const id = b.dataset.fields;
      if (open.has(id)) open.delete(id); else { open.add(id); openFields(); }
      draw(); $(`[data-fields="${id}"]`, root).focus({ preventScroll: true });
    } else if (b.dataset.sheet) {
      const v = VIEW.get(b.dataset.sheet);
      openFields();
      const { d } = sheet('criteria', 'The four criteria', v.company, `<p class="drawn">${$('.drawn', b.closest('li')).innerHTML}</p>${fieldsHtml(v)}`, () => cell(v.id));
      d.addEventListener('click', (x) => {
        const t = x.target.closest('button');
        if (t?.dataset.evidence) openEvidence(v, t.dataset.evidence, () => (t.isConnected ? t.focus({ preventScroll: true }) : cell(v.id)), log);
        else if (t && 'openThesis' in t.dataset) openThesis(v.id, t, log);
      });
    } else {
      const id = b.closest('[data-case]')?.dataset.case;
      if (b.dataset.evidence) openEvidence(VIEW.get(id), b.dataset.evidence, () => cell(id), log);
      else if ('openThesis' in b.dataset) openThesis(id, b, log);
    }
  };
  // Escape on an open row closes it and returns focus to its toggle (RTF-08).
  root.onkeydown = (ev) => {
    const inner = ev.key === 'Escape' && ev.target.closest('tr.on');
    if (!inner) return;
    const id = ($('[data-fields]', inner) || $('[data-fields]', inner.previousElementSibling)).dataset.fields;
    open.delete(id); draw(); $(`[data-fields="${id}"]`, root).focus({ preventScroll: true });
  };
  draw(); onWidth = draw;
}

const page = (title, sub, body, extra = '') => `<header class="bar"><b>Research study</b><span class="mu small">Made-up companies only</span></header><main><div class="head"><div><span class="eye">Research</span><h1 tabindex="-1">${title}</h1><p class="mu">${sub}</p></div>${extra}</div>${body}</main>`;

/* ---------- set-up and review: for whoever runs the study ---------- */
function setup() {
  screen(page('Set up a session', `For the person running the session. Build ${BUILD}.`, `
<form class="card pad" id="start"><label for="slot">Participant slot</label><select id="slot"><option value="">Choose a slot</option>${SLOT_IDS.map((s) => `<option>${s}</option>`).join('')}</select>
<label for="theme">Colours</label><select id="theme"><option value="">Follow the device</option><option value="light">Light</option><option value="dark">Dark</option></select>
<p id="slot-error" class="err" role="alert"></p><button class="btn p">Start the session</button></form>
<nav class="card pad" aria-label="Review"><h2>Review, before a session</h2><ul><li><a href="#cases-a">All cases, first view</a></li><li><a href="#cases-b">All cases, second view</a></li><li><a href="#states">Loading, failed and refused states</a></li></ul></nav>`));
  $('#theme').value = document.documentElement.dataset.theme || '';
  $('#theme').onchange = (ev) => { if (ev.target.value) document.documentElement.dataset.theme = ev.target.value; else delete document.documentElement.dataset.theme; };
  $('#start').onsubmit = (ev) => { ev.preventDefault(); const slot = $('#slot').value; if (slot) intro(slot); else { $('#slot-error').textContent = 'Choose a slot first.'; $('#slot').focus(); } };
}
function review(variant) {
  screen(page('Companies', `Every case as ${variant === 'A' ? 'variant A, the control' : 'variant B, annotated'}. Read as of ${dayText(AS_OF)}. Each case has its own made-up thesis.`, '<section class="card list" id="list"></section>', '<a class="btn" href="#">Back to set-up</a>'));
  mountList($('#list'), CASES.map((c) => c.id), variant);
}
const STATE_CARDS = [
  ['Loading', '<p role="status">Reading fit for 4 companies…</p>'],
  ['No thesis set', '<p><b>Set your thesis to see fit.</b></p><p class="mu">Fit compares each company with your sectors, stages, market regions and ticket range. You have set none yet.</p>'],
  ['Not recorded', () => `${fitCellHtml(VIEW.get('C04'), 'B')}<p class="mu">No figure is shown. None of the four fields is recorded for this company.</p>`],
  ['Failed read', '<div id="failed"><p><span class="tg al"><span aria-hidden="true">!</span>Unavailable</span> Fit could not be read.</p><p class="mu">That is not a sign of a low fit. The company list still works.</p><button type="button" class="btn" id="retry">Try again</button></div>'],
  ['No access', '<p><span class="tg al"><span aria-hidden="true">⊘</span>No access</span> Your account cannot read fit here.</p><p class="mu">The company list still works. The fit column says No access, never a figure.</p>'],
  ['Thesis changed since this list was read', '<p id="old"><span class="tg st"><span aria-hidden="true">◷</span>Stale</span> The fit was read before your thesis changed.</p><button type="button" class="btn" id="refresh">Refresh fit</button>'],
  ['Blocked action', '<p><b>Next question.</b> What sector is Damson Test Co in?</p><p class="mu"><span aria-hidden="true">⊘</span> There is no company record to open: this company is made up for the study.</p>'],
];
function states() {
  screen(page('Fit states', 'What the fit column says when there is no fit to read. Not part of a session.', `<div class="states">${STATE_CARDS.map(([t, b]) => `<section class="card pad"><h2>${t}</h2>${typeof b === 'function' ? b() : b}</section>`).join('')}</div>`, '<a class="btn" href="#">Back to set-up</a>'));
  $('#retry').onclick = () => { $('#failed p').innerHTML = '<span class="tg al"><span aria-hidden="true">!</span>Unavailable</span> <span role="alert">Still could not be read.</span>'; $('#failed .mu').textContent = 'Tried twice. If it keeps failing, the rest of Research still works.'; };
  $('#refresh').onclick = () => { $('#old').textContent = 'The fit matches your thesis as it is now.'; say('Fit refreshed for 4 companies.'); };
}

/* ---------- a session ---------- */
let session = null;
addEventListener('beforeunload', (ev) => { if (session) ev.preventDefault(); });

function intro(slot) {
  const at = SLOT_IDS.indexOf(slot);
  session = { at, results: emptyResults(BUILD) };
  screen(page('Before you start', `${VIEWS} short tasks. The page changes part way through.`, `<div class="card pad"><p>You will play an investor looking at a list of companies. The companies, the numbers and the thesis are made up. We are testing the page, not you.</p>
<ul><li>Each task shows one company and asks what you would do next, then what you understood.</li><li>Your thesis is different in each task. Open it whenever you like.</li><li>Leave any question blank. Stop at any time.</li><li>We record your answers, what you opened and how long each task took. We do not record your name or anything you type: there is nothing to type.</li></ul>
<button type="button" class="btn p" id="go">Start the first task</button></div>`));
  $('#go').onclick = () => task(0);
}

const DECISIONS = { rely: 'Rely on the fit as it stands and go to the next step', check: 'Check something first', pass: 'Set the company aside' };
const COUNTS = [...ANSWERS.recorded_count.map((n) => [n, n === 'cant_tell' ? 'I can\'t tell' : `${n}`])];
const FIELD_WORDS = { match: 'Compared, and matches', outside: 'Compared, and does not match', not_recorded: 'Not recorded for the company', not_set: 'Not set in my thesis', cant_tell: 'I can\'t tell' };
const RELIANCE = { nothing: 'No, nothing', disputed: 'Yes, two sources disagree', stale: 'Yes, a record is old', cant_tell: 'I can\'t tell' };
const CERTAINTY = { sure: 'Sure', fairly_sure: 'Fairly sure', guessing: 'Guessing' };
const radios = (name, legend, entries, cls = '') => `<fieldset class="${cls}"><legend>${legend}</legend>${entries.map(([v, t]) => `<label><input type="radio" name="${name}" value="${v}"> ${t}</label>`).join('')}</fieldset>`;

function task(i) {
  const slot = session.results.slots[session.at], plan = ALLOCATION[session.at].views[i], began = performance.now();
  const log = { fields_opened: plan.variant === 'A' ? null : false, evidence_opened: plan.variant === 'A' ? null : [], thesis_opened: false };
  let decision = null, decisionMs = null, warned = false;
  screen(page('Companies', `Task ${i + 1} of ${VIEWS}. Read as of ${dayText(AS_OF)}.`, `<section class="card list" id="list" aria-label="Companies"></section>
<form class="card pad" id="ask"><div id="one">${radios('decision', 'What would you do next with this company?', Object.entries(DECISIONS))}</div><p class="err" id="blank" role="alert"></p>
<div class="acts"><button class="btn p" id="on">Continue</button><button type="button" class="btn" id="cannot">I can't finish this task</button><button type="button" class="btn t" id="stop">Stop the session</button></div></form>`,
  '<button type="button" class="btn" id="thesis">Your thesis</button>'));
  mountList($('#list'), [plan.case], plan.variant, log);
  $('#thesis').onclick = (ev) => openThesis(plan.case, ev.currentTarget, log);
  const form = $('#ask'), read = (name) => new FormData(form).get(name) || null;
  const finish = (completion) => {
    const count = read('recorded_count');
    slot.views[i] = { ...plan, status: 'run', decision: decision ?? read('decision'), recorded_count: count === null || count === 'cant_tell' ? count : Number(count),
      fields: Object.fromEntries(FIELD_KEYS.map((k) => [k, read(`field-${k}`)])), reliance: read('reliance'), certainty: read('certainty'), completion, interrupted: false, ...log,
      decision_ms: decisionMs, elapsed_ms: Math.round(performance.now() - began) };
    if (i + 1 < VIEWS) task(i + 1); else handOff();
  };
  const blanks = (names) => {
    const n = names.filter((x) => read(x) === null).length;
    if (!n || warned) return false;
    warned = true; $('#blank').textContent = `${n === 1 ? 'One question is' : `${n} questions are`} blank. Answer, or press the button again to leave ${n === 1 ? 'it' : 'them'} blank.`;
    return true;
  };
  form.onsubmit = (ev) => {
    ev.preventDefault();
    if (decisionMs !== null) { if (!blanks(['recorded_count', ...FIELD_KEYS.map((k) => `field-${k}`), 'reliance', 'certainty'])) finish(null); return; }
    if (blanks(['decision'])) return;
    decision = read('decision'); decisionMs = Math.round(performance.now() - began); warned = false; $('#blank').textContent = '';
    // The decision is fixed before the questions that name the four criteria, so they can not change it.
    $('#one').innerHTML = `<h2 tabindex="-1" id="two">What did the page tell you?</h2><p class="mu">Your decision: ${decision ? DECISIONS[decision] : 'left blank'}. It is kept as you gave it.</p>`
      + radios('recorded_count', 'How many of the four thesis criteria does this fit rest on?', COUNTS, 'inline')
      + `<fieldset class="four"><legend>What does the page say about each one?</legend>${FIELD_KEYS.map((k) => `<div><label for="field-${k}">${LABELS[k]}</label><select id="field-${k}" name="field-${k}"><option value="">Choose an answer</option>${Object.entries(FIELD_WORDS).map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select></div>`).join('')}</fieldset>`
      + radios('reliance', 'Does anything make a recorded value unsafe to rely on?', Object.entries(RELIANCE)) + radios('certainty', 'How sure are you of these answers?', Object.entries(CERTAINTY), 'inline');
    $('#on').textContent = 'Finish this task'; $('#two').focus();
  };
  $('#cannot').onclick = () => finish('not_completed');
  $('#stop').onclick = handOff;
}

function handOff() {
  const slot = session.results.slots[session.at], run = slot.views.filter((v) => v.status === 'run');
  screen(page('Thank you', 'That is the end. Please hand back to the person running the session.', `<form class="card pad" id="hand"><h2>For the person running the session</h2><p class="mu">${run.length} of ${VIEWS} tasks were run. The rest stay unrun. Note only what you saw; leave the rest as Not noted.</p>
${run.length ? `<label for="access">How the page was used</label><select id="access"><option value="">Not noted</option>${ANSWERS.access.map((a) => `<option value="${a}">${a.replace('_', ' ')}</option>`).join('')}</select>
${slot.views.map((v, i) => (v.status !== 'run' ? '' : `<fieldset class="four"><legend>Task ${i + 1}</legend><div><label for="done-${i}">Finished</label><select id="done-${i}"><option value="">Not noted</option>${Object.entries({ unaided: 'Without help', assisted: 'With help to use the page', not_completed: 'Not finished' }).map(([k, t]) => `<option value="${k}"${v.completion === k ? ' selected' : ''}>${t}</option>`).join('')}</select></div><label><input type="checkbox" id="cut-${i}"> Interrupted, so leave its time out</label></fieldset>`)).join('')}
<button class="btn p">Save the results file</button>` : ''}<p id="saved" role="status"></p></form><p class="mu">Keep the file outside the repository and off GitHub. Closing this page loses anything not saved.</p>`));
  $('#hand').onsubmit = (ev) => {
    ev.preventDefault();
    slot.views.forEach((v, i) => { if (v.status === 'run') { v.completion = $(`#done-${i}`).value || null; v.interrupted = $(`#cut-${i}`).checked; } });
    slot.status = run.length === VIEWS ? 'run' : 'partial'; slot.access = $('#access').value || null;
    const a = document.createElement('a'), url = URL.createObjectURL(new Blob([JSON.stringify(session.results, null, 2)], { type: 'application/json' }));
    a.href = url; a.download = `thesis-coverage-${slot.slot}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    $('#saved').textContent = 'Results file saved.';
  };
}

const route = () => {
  if (session) return;
  switch (location.hash) {
    case '#cases-a': review('A'); break;
    case '#cases-b': review('B'); break;
    case '#states': states(); break;
    default: setup();
  }
};
addEventListener('hashchange', route);
route();
