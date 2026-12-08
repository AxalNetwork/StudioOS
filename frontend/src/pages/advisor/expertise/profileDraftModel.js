/**
 * D9816 (#9816) — Expertise › Profile drafts: the readings the page draws from the
 * published profile (`GET /api/advisors/me`) and the private draft
 * (`GET /api/advisors/me/profile-draft`), written to run in Node (canvas D4823-p2,
 * EX-17 to EX-22).
 *
 * TWO RECORDS, NEVER ONE. Founders read the published profile; the draft is the
 * advisor's alone until Publish changes. Every comparison here is draft against
 * published, field by field, so a Changed tag is a fact about the two records and
 * never about what was typed.
 *
 * A LIST CHANGE IS SAID AS TAGS. Expertise, sectors, stages and languages compare
 * as sets: the page shows the tags added and the tags removed, not "changed".
 * A list never answered (null) and a list answered empty ([]) differ, and both
 * differ from a list with tags; the words say which.
 *
 * THE WORKER DECIDES STALE. `stale` is the Worker's: the published profile moved
 * after the draft was saved. A stale draft can only be discarded (Q2 A); the
 * Worker refuses save and publish on it too (409 `profile_draft_stale`).
 */

const LIST_KEYS = ['expertise', 'sectors', 'stages', 'languages'];

/** Every field this page edits, in the canvas's order, with its label. */
export const PROFILE_FIELDS = [
  ['display_name', 'Name'], ['headline', 'Headline'], ['bio', 'Bio'],
  ['expertise', 'Expertise'], ['sectors', 'Sectors'], ['stages', 'Stages'], ['languages', 'Languages'],
  ['country', 'Country'], ['timezone', 'Time zone'], ['availability_note', 'Availability'],
  ['headshot_url', 'Headshot URL'], ['linkedin_url', 'LinkedIn'],
];
const LABEL = Object.fromEntries(PROFILE_FIELDS);
export const isListKey = (key) => LIST_KEYS.includes(key);

const splitList = (s) => String(s || '').split(',').map((x) => x.trim()).filter(Boolean);
const joinList = (v) => (Array.isArray(v) ? v.join(', ') : '');
const text = (v) => (v === null || v === undefined ? '' : String(v));

/** The form's strings from a profile (published or the draft's), or empties when there is none. */
export function formOf(profile) {
  const out = {};
  for (const [key] of PROFILE_FIELDS) out[key] = isListKey(key) ? joinList(profile?.[key]) : text(profile?.[key]);
  return out;
}

/**
 * The body a save sends, from the form. Expertise and sectors are always lists;
 * an empty Stages or Languages box clears the answer (null, "not said") rather
 * than recording an empty list. Empty text is null.
 */
export function bodyOf(form) {
  const f = form || {};
  return {
    display_name: text(f.display_name).trim(),
    headline: text(f.headline).trim() || null,
    bio: text(f.bio).trim() || null,
    expertise: splitList(f.expertise),
    sectors: splitList(f.sectors),
    stages: text(f.stages).trim() ? splitList(f.stages) : null,
    languages: text(f.languages).trim() ? splitList(f.languages) : null,
    country: text(f.country).trim() || null,
    timezone: text(f.timezone).trim() || null,
    availability_note: text(f.availability_note).trim() || null,
    headshot_url: text(f.headshot_url).trim() || null,
    linkedin_url: text(f.linkedin_url).trim() || null,
  };
}

/**
 * The fields whose box differs between two forms. Only these are compared or
 * sent: an untouched box never rewrites its stored value, so a list answered
 * None ([]) that shows as an empty box is not turned into Not recorded (null).
 */
export function editedKeys(before, after) {
  return PROFILE_FIELDS.map(([k]) => k).filter((k) => text(before?.[k]).trim() !== text(after?.[k]).trim());
}

/** The save body for the edited fields only. */
export function editsOf(before, after) {
  const body = bodyOf(after);
  return Object.fromEntries(editedKeys(before, after).map((k) => [k, body[k]]));
}

/** One field's stored value, normalised so '' and null read alike for text. */
function norm(profile, key) {
  const v = profile?.[key];
  if (isListKey(key)) return Array.isArray(v) ? v.map((x) => String(x)) : null;
  return text(v).trim() || null;
}

// A list compares as a set: the same tags in another order are no change.
const key = (profile, k) => {
  const v = norm(profile, k);
  return JSON.stringify(Array.isArray(v) ? [...v].sort() : v);
};

/** The keys whose value differs between two profiles, in field order. */
export function changedKeys(base, next) {
  if (!base || !next) return [];
  return PROFILE_FIELDS.map(([k]) => k).filter((k) => key(base, k) !== key(next, k));
}

/**
 * The tag difference for a list field: tags added and removed, compared as a
 * set (case and spacing as stored). `answered` says when a never-answered list
 * became answered-empty, or back, which no tag shows.
 */
export function tagDiff(published, draft, key) {
  const a = norm(published, key);
  const b = norm(draft, key);
  const was = new Set(a || []);
  const now = new Set(b || []);
  return {
    added: [...now].filter((t) => !was.has(t)),
    removed: [...was].filter((t) => !now.has(t)),
    answered: (a === null) !== (b === null) ? (b === null ? 'cleared' : 'answered') : null,
  };
}

/** How a list reads: Not recorded (never answered), None (answered empty) or its tags. */
export function listWords(value) {
  if (value === null || value === undefined) return 'Not recorded';
  if (!value.length) return 'None';
  return value.join(', ');
}

/** A field's published value as the page writes it: the words for a list, Not recorded for empty text. */
export function shownValue(profile, key) {
  if (isListKey(key)) return listWords(norm(profile, key));
  return norm(profile, key) || 'Not recorded';
}

/** One sentence for a list change: "added [A], [B]; removed [C]". */
export function tagDiffText(diff) {
  if (!diff) return '';
  const parts = [];
  if (diff.added.length) parts.push(`added ${diff.added.join(', ')}`);
  if (diff.removed.length) parts.push(`removed ${diff.removed.join(', ')}`);
  if (!parts.length && diff.answered === 'answered') parts.push('answered as none');
  if (!parts.length && diff.answered === 'cleared') parts.push('cleared to not recorded');
  return parts.join('; ');
}

/** The rows a Publish confirm lists: field, published words, draft words. */
export function publishRows(published, draftProfile) {
  return changedKeys(published, draftProfile).map((key) => ({
    key,
    label: LABEL[key],
    published: shownValue(published, key),
    draft: shownValue(draftProfile, key),
    tags: isListKey(key) ? tagDiff(published, draftProfile, key) : null,
  }));
}

/** "3 changes to publish: Headline, Bio, Sectors", or null with none. */
export function changesLine(keys) {
  const k = keys || [];
  if (!k.length) return null;
  const n = k.length;
  return { lead: `${n} ${n === 1 ? 'change' : 'changes'} to publish:`, fields: k.map((x) => LABEL[x]).join(', ') };
}

/** The confirm's title. */
export const publishTitle = (n) => `Publish ${n} ${n === 1 ? 'change' : 'changes'}?`;

/** The discard confirm's sentence, naming the fields. */
export function discardText(keys) {
  const k = keys || [];
  if (!k.length) return 'Your draft is deleted. Your published profile stays as it is.';
  const n = k.length;
  return `Your ${n} unpublished ${n === 1 ? 'change is' : 'changes are'} deleted (${k.map((x) => LABEL[x]).join(', ')}). Your published profile stays as it is.`;
}

/** A Worker stamp as the status line writes it: "12 Nov 2026" or "27 Nov 2026, 10:42" (UTC), or null. */
export function stamp(value, withTime = false) {
  if (!value) return null;
  const s = String(value);
  const t = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : `${s.replace(' ', 'T')}Z`);
  if (!Number.isFinite(t)) return null;
  const d = new Date(t);
  const date = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  if (!withTime) return date;
  const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
  return `${date}, ${time}`;
}

/** #9882: attribution is the published change that invalidated this draft, not its save time. */
export function staleChangeLine(draft) {
  if (!draft?.stale) return null;
  const sources = { profile_editor: 'Profile editor', mentor_profile: 'Mentor profile', admin_support: 'Admin support', eadwyn: 'Eadwyn' };
  const change = draft.stale_since;
  const source = Object.hasOwn(sources, change?.source) ? sources[change.source] : null;
  const at = stamp(change?.at, true);
  return `${source ? `Changed from ${source}.` : 'Which page changed it is not recorded.'} ${at ? `Changed ${at} UTC.` : 'Change time is not recorded.'}`;
}

/**
 * Which state the page is in, from its reads:
 *   loading · noProfile · unreadable (the draft read failed: editing paused)
 *   none (no draft) · stale · draft
 */
export function draftPhase({ loading, published, draftRead }) {
  if (loading) return 'loading';
  if (!published) return 'noProfile';
  if (draftRead?.phase === 'loading') return 'loading';
  if (draftRead?.phase === 'error') return 'unreadable';
  const d = draftRead?.draft;
  if (!d) return 'none';
  return d.stale ? 'stale' : 'draft';
}

/**
 * What a refused save, publish or discard means here. 409
 * `profile_draft_stale` is stale; any other 409 is a draft changed in another
 * tab; 400 with a field is the field's limit or rule; anything else failed and
 * changed nothing.
 */
export function refusalOf(err) {
  const code = err?.code || err?.data?.code || err?.data?.detail?.code;
  if (Number(err?.status) === 409 && code === 'profile_draft_stale') return 'stale';
  if (Number(err?.status) === 409) return 'conflict';
  if (Number(err?.status) === 400) return 'invalid';
  if (Number(err?.status) === 403) return 'refused';
  return 'failed';
}

/** The bar's state: which button is primary, what is disabled and why. */
export function barState({ phase, unsaved, changes, busy }) {
  if (phase === 'stale') return { save: false, publish: false, primary: null, why: 'Out of date: discard it to start from the current profile' };
  if (phase === 'unreadable' || phase === 'loading') return { save: false, publish: false, primary: null, why: 'Editing is paused until the draft loads.' };
  if (busy) return { save: false, publish: false, primary: unsaved ? 'save' : 'publish', why: null };
  if (unsaved) return { save: true, publish: false, primary: 'save', why: 'Save your draft first' };
  if (phase === 'draft' && changes > 0) return { save: false, publish: true, primary: 'publish', why: 'No unsaved edits' };
  return { save: false, publish: false, primary: 'save', why: phase === 'draft' ? 'The draft matches your published profile' : 'Edit any field and press Save draft to start one' };
}
