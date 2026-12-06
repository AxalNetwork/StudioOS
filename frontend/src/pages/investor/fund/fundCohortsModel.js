/**
 * D9813 (#9813): the words and choices behind Axal VC Fund › Cohorts, the investor side of Investor cohort access
 * (canvas `Axal VC Fund v2 and LP Workspace Investor Cohorts`, VF-19 to VF-26, D6127-p3). Pure, so every board is a
 * test of a function. The section reads `investorCohortsMeApi` (`frontend/src/lib/api/investorCohortsMe.js`).
 *
 * What a reply never gives, the page never draws: no founder email or phone, and no sign that a founder hid (a cohort
 * with fewer ventures reads the same whatever the reason). Values `GET /me` does not carry yet (#9815: the NDA signed
 * date and a Sign link, cohort dates, a venture count, ended grants, the date an introduction was asked) are ◇.
 */

export const NOTE_MAX = 1000;

/** `#cohorts` is the list; `#cohorts/<id>` one cohort's ventures (Q1 A: a section with tab anchors, no new route). */
export function cohortHash(hash) {
  const h = String(hash || '');
  if (h === '#cohorts') return { view: 'list', cycleId: null };
  const m = /^#cohorts\/(.+)$/.exec(h);
  if (m) return { view: 'cohort', cycleId: decodeURIComponent(m[1]) };
  return { view: 'list', cycleId: null };
}
export const cohortLink = (id) => `#cohorts/${encodeURIComponent(String(id))}`;

/**
 * A refusal or failed read, in the canvas's words (VF-23, VF-23B) with who can fix it. `kind`: refused, unavailable,
 * invalid. The Worker's own program sentence doubles "access access" (D6127-p3), so the page keeps its own words.
 */
export function readProblem(e, what = 'grants') {
  const code = e?.code || e?.data?.error || null;
  const status = e?.status;
  if (code === 'not_verified') return { kind: 'refused', code, title: 'Cohort access is for verified investors', detail: 'An active account and approved KYC.', who: 'You fix it: finish verification in Account › Trust', action: { label: 'Open Trust', to: '/trust' } };
  if (code === 'program_entitlement_required') return { kind: 'refused', code, title: 'Investor cohort access is not in force on your account', detail: 'HQ grants the program, or an Investor licence makes your account eligible. Your fund workspace is not affected.', who: 'HQ fixes it · see Program access in Account', action: { label: 'Program access', to: '/account/licences' } };
  if (code === 'not_assigned') return { kind: 'refused', code, title: 'Your access to this cohort has ended', detail: 'Its last day has passed, or HQ ended it.', who: 'HQ can give a new grant', action: { label: 'Contact HQ', to: '/help' } };
  if (code === 'nda_required') return { kind: 'refused', code, title: 'Sign the cohort NDA before you read this cohort', detail: 'HQ emailed the NDA. The ventures open once it is signed.', who: 'You fix it: check your email', action: null };
  if (code === 'bad_cycle_id' || status === 400) return { kind: 'invalid', code: code || 'bad_cycle_id', title: 'This cohort link is not valid', detail: 'It does not name a cohort.', who: null, action: { label: '← Back to Cohorts', to: '#cohorts' } };
  if (code === 'program_entitlement_unavailable' || status === 503) return { kind: 'unavailable', code: 'program_entitlement_unavailable', title: 'Access could not be checked', detail: 'This is not a refusal. Your access was not read just now.', who: null, action: null };
  if (what === 'ventures') return { kind: 'unavailable', code: null, title: 'The ventures could not be read', detail: 'Not “no ventures”. The cohort row still shows.', who: null, action: null };
  return { kind: 'unavailable', code: null, title: 'Your cohorts could not be read', detail: 'Not “no cohort shared”. The rest of the workspace still works.', who: null, action: null };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const isoDay = (v) => { const s = String(v ?? '').trim(); return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null; };
/** "31 Mar 2027" from a stamp or a day, or null. */
export function dayLabel(v) {
  const d = isoDay(v);
  if (!d) return null;
  const [y, m, day] = d.split('-').map(Number);
  return m >= 1 && m <= 12 ? `${day} ${MONTHS[m - 1]} ${y}` : null;
}
/** Days from `today` to the last day, the last day counted in (`ends_at` is inclusive). Null when unreadable. */
export function daysLeft(endsAt, today) {
  const a = isoDay(today); const b = isoDay(endsAt);
  if (!a || !b) return null;
  const n = Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
  return Number.isFinite(n) ? n : null;
}

const SCOPE_WORDS = { summary: 'Summary', weekly_progress: 'Weekly progress' };
/** What a grant shares, in words; an empty scope shares founder names and introductions only. */
export function scopeWords(scope) {
  const list = (Array.isArray(scope) ? scope : []).filter((s) => SCOPE_WORDS[s]);
  return list.map((s) => SCOPE_WORDS[s]);
}

/**
 * One grant row (VF-19): its state, NDA state and primary action. `/me` lists open grants only, so the states are
 * active and waiting for the NDA; anything else reads as the Worker wrote it.
 */
export function grantRow(g, today) {
  const nda = g?.nda_state;
  const signed = nda === 'signed';
  const active = g?.state === 'active' && signed;
  const ndaWord = {
    signed: { tone: 'ok', text: 'Signed' },
    sent: { tone: 'wait', text: 'Sent · check your email' },
    not_sent: { tone: 'wait', text: 'Not sent yet · HQ sends it' },
  }[nda] || { tone: 'nr', text: 'Not recorded' };
  const stateWord = active ? { tone: 'ok', text: 'Active' }
    : g?.state === 'waits_for_nda' || !signed ? { tone: 'wait', text: 'Waiting for your NDA signature' }
      : { tone: 'nr', text: 'Not recorded' };
  const left = daysLeft(g?.ends_at, today);
  return {
    id: g?.cohort?.id ?? null,
    label: g?.cohort?.label || 'Spin-Out Lab cohort',
    state: stateWord,
    nda: ndaWord,
    shares: scopeWords(g?.scope),
    granted: dayLabel(g?.granted_at),
    last: dayLabel(g?.ends_at),
    left: left == null ? null : left === 0 ? 'last day today' : `${left} ${left === 1 ? 'day' : 'days'} left`,
    open: active,
    waitText: nda === 'not_sent' ? 'HQ has not sent the NDA yet. HQ sends it.' : 'Check your email for the NDA. The ventures open after it is signed.',
  };
}

const WEEK_WORDS = { passed: ['Passed', 'ok'], grace: ['Grace', 'grace'], failed: ['Failed', 'failed'], pending: ['Pending', 'pending'] };
/** A week cell: a word, a tone (each tone has its own glyph) and its accessible name with the deliverables. */
export function weekCell(w) {
  const [word, tone] = WEEK_WORDS[w?.status] || ['Not recorded', 'nr'];
  const done = Number.isFinite(Number(w?.deliverables_done)) ? Number(w.deliverables_done) : null;
  const need = Number.isFinite(Number(w?.deliverables_required)) ? Number(w.deliverables_required) : null;
  const of = done == null || need == null ? 'deliverables not recorded' : `${done} of ${need} deliverables`;
  return { week: Number(w?.week), word, tone, of, name: `Week ${Number(w?.week)}, ${word}, ${of}` };
}
/** "Weeks: 5 passed · 1 grace · 1 pending" in the canvas order; nothing when no week is recorded. */
export function weekSummary(weeks) {
  const c = { passed: 0, grace: 0, failed: 0, pending: 0 };
  for (const w of weeks || []) if (c[w?.status] != null) c[w.status] += 1;
  const parts = ['passed', 'grace', 'failed', 'pending'].filter((k) => c[k]).map((k) => `${c[k]} ${k}`);
  return parts.length ? `Weeks: ${parts.join(' · ')}` : '';
}

/** The introduction line on a card (VF-20, VF-21B): `ask` true when Ask for an introduction is offered. */
export function introState(intro) {
  if (!intro) return { key: 'none', text: 'Not asked yet', ask: true };
  if (intro.state === 'accepted') return { key: 'accepted', text: 'Accepted · the founder will write to you', sub: 'by email, to the address on your account', ask: false };
  if (intro.state === 'declined') return { key: 'declined', text: 'Declined', sub: 'No new request on this grant.', ask: false };
  return { key: 'pending', text: 'Asked, waiting for the founder', sub: 'one request per founder', ask: false };
}

/** The message counter and its refusal (VF-21, VF-21B): over 1,000 is refused before sending. */
export function messageCheck(text) {
  const n = String(text || '').length;
  const over = n > NOTE_MAX ? n - NOTE_MAX : 0;
  return {
    count: `${n.toLocaleString('en-US')} / ${NOTE_MAX.toLocaleString('en-US')}`,
    over,
    error: over ? `The message is over 1,000 characters. Shorten it by ${over.toLocaleString('en-US')}.` : null,
  };
}

/** A failed request (VF-21B). `close`: the sheet closes and the cohort is read again; otherwise the text stays. */
export function introFailure(e) {
  const code = e?.code || e?.data?.error || null;
  if (code === 'already_requested' || e?.status === 409) return { kind: 'already', close: true, title: 'You already asked this founder', detail: 'Your earlier request stands. The card now reads Asked, waiting.' };
  if (code === 'founder_not_in_cohort' || e?.status === 404) return { kind: 'gone', close: true, title: 'This founder is no longer in your cohort', detail: 'Nothing was sent. The card leaves the list when the cohort is read again.' };
  if (code === 'message_too_long') return { kind: 'too_long', close: false, title: 'The message is over 1,000 characters', detail: 'Shorten it and send again.' };
  const refused = readProblem(e, 'ventures');
  if (refused.kind === 'refused') return { kind: 'refused', close: false, title: refused.title, detail: `${refused.detail} Your message is kept here.` };
  return { kind: 'failed', close: false, title: 'Your request was not sent', detail: 'Your message is kept here. Nothing reached the founder.' };
}

/** "6 founders in this cohort you can read". Never a count before the read returns (VF-23C). */
export function countLine(ventures) {
  const n = Array.isArray(ventures) ? ventures.length : 0;
  return `${n} ${n === 1 ? 'founder' : 'founders'} in this cohort you can read`;
}

/**
 * The keys a ventures reply may carry onto a card. Anything else the Worker might add is never drawn, so no field
 * can show a founder's email, phone or a sign that someone hid.
 */
export const CARD_FIELDS = Object.freeze(['founder_user_id', 'founder_name', 'venture', 'weeks', 'intro']);
export function cardOf(v) {
  const out = {};
  for (const k of CARD_FIELDS) if (v && Object.prototype.hasOwnProperty.call(v, k)) out[k] = v[k];
  if (out.venture) out.venture = { name: out.venture.name ?? null, tagline: out.venture.tagline ?? null, sector: out.venture.sector ?? null, stage: out.venture.stage ?? null };
  if (out.intro) out.intro = { uid: out.intro.uid ?? null, state: out.intro.state ?? 'pending' };
  return out;
}
