/**
 * D9794 (#9794, RA-49 to RA-57) — the share classes and the record's currency, as the By class block and its
 * sheets read and write them, over the Worker routes main already has (`POST …/classes`, `PATCH …/classes/:uid`,
 * `PUT …/currency`, each through `recordWriter`).
 *
 * Nothing here guesses a figure: a blank Authorized shares or price is sent as nothing and reads Not recorded,
 * never 0; a price is kept to six decimals by string arithmetic, never through a float; an admin's change carries
 * the 10 to 500 character reason the founder reads (`captableAccess.ts`).
 */

import { NOT_RECORDED } from '../../../lib/absence.js';

export const CLASS_KINDS = [
  ['common', 'Common', 'Founders’ and employees’ shares.'],
  ['preferred', 'Preferred', 'An investor class with a liquidation preference and a conversion ratio.'],
  ['option_pool', 'Option pool', 'Reserved for grants. Its shares are not outstanding until exercised.'],
];
export const KIND_WORDS = Object.fromEntries(CLASS_KINDS.map(([k, w]) => [k, w]));
export const REASON_MIN = 10;
export const REASON_MAX = 500;
export const NAME_MAX = 120;
export const REMOVE_NOTE = 'A class cannot be removed yet.';

const PRICE = /^\d{1,12}(\.\d{1,6})?$/;
const WHOLE = /^\d{1,15}$/;
const DECIMAL = /^\d{1,6}(\.\d{1,4})?$/;

/** "1.25" → 1250000 micros, by string arithmetic. Null for blank; `undefined` for text that is not a price. */
export function microsFromText(t) {
  const s = String(t ?? '').trim().replace(/,/g, '');
  if (!s) return null;
  if (!PRICE.test(s)) return undefined;
  const [whole, frac = ''] = s.split('.');
  return Number(whole) * 1_000_000 + Number(frac.padEnd(6, '0'));
}

/** 1250000 → "1.25": the stored micros back as the text a person typed, with no float in between. */
export function textFromMicros(m) {
  if (!Number.isSafeInteger(m) || m < 0) return '';
  const whole = Math.floor(m / 1_000_000);
  const frac = String(m % 1_000_000).padStart(6, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : String(whole);
}

/** A liquidation multiple typed as "1" or "1.5" → basis points (10000, 15000). */
function bpsFromText(t) {
  const s = String(t ?? '').trim();
  if (!DECIMAL.test(s)) return undefined;
  const [whole, frac = ''] = s.split('.');
  return Number(whole) * 10000 + Number(frac.padEnd(4, '0'));
}
const textFromBps = (b) => (Number.isSafeInteger(b) ? String(b / 10000) : '1');

/** An empty Add a class form; the kind is chosen first (RA-50). */
export function emptyClassForm(kind = null) {
  return { kind, name: '', authorized: '', price: '', multiple: '1', participating: false, ratio: '1', reason: '' };
}

/** A class on the record as the Edit form shows it (RA-51): its kind locked, every other field as stored. */
export function classFormFrom(c) {
  return {
    kind: c?.kind ?? null,
    name: c?.name ?? '',
    authorized: Number.isSafeInteger(c?.authorized_shares) ? String(c.authorized_shares) : '',
    price: textFromMicros(c?.price_per_share_micros),
    multiple: textFromBps(c?.liquidation_multiple_bps),
    participating: c?.participating === true || c?.participating === 1,
    ratio: typeof c?.conversion_ratio === 'number' ? String(c.conversion_ratio) : '1',
    reason: '',
  };
}

const LABELS = {
  name: 'Name', authorized_shares: 'Authorized shares', price_per_share_micros: 'Price per share',
  liquidation_multiple_bps: 'Liquidation preference', participating: 'Participation', conversion_ratio: 'Conversion ratio',
};

/**
 * The form as the Worker's body, or the first field it cannot send and why. With `original` (Edit), only the
 * fields that changed are sent, and `changed` names them for the sheet's "You are changing" line (RA-51).
 */
export function classBody(form, { admin = false, original = null } = {}) {
  const fail = (field, sentence) => ({ body: null, field, sentence });
  const creating = !original;
  if (creating && !CLASS_KINDS.some(([k]) => k === form.kind)) return fail('kind', 'Choose what kind of class this is.');
  const name = String(form.name ?? '').trim();
  if (!name) return fail('name', 'Name the class.');
  if (name.length > NAME_MAX) return fail('name', `Keep the name to ${NAME_MAX} characters.`);
  const authText = String(form.authorized ?? '').trim().replace(/,/g, '');
  if (authText && !WHOLE.test(authText)) return fail('authorized', 'Authorized shares is a whole number, or blank if it is not recorded.');
  const price = microsFromText(form.price);
  if (price === undefined) return fail('price', 'Price per share is a number with at most six decimals, or blank if it is not recorded.');
  const full = { name, authorized_shares: authText ? Number(authText) : null, price_per_share_micros: price };
  if (form.kind === 'preferred') {
    const bps = bpsFromText(form.multiple);
    if (bps === undefined || bps <= 0) return fail('multiple', 'The liquidation preference is a multiple above 0, such as 1 or 1.5.');
    const ratio = Number(String(form.ratio ?? '').trim());
    if (!String(form.ratio ?? '').trim() || !Number.isFinite(ratio) || ratio <= 0) return fail('ratio', 'The conversion ratio is a number above 0.');
    Object.assign(full, { liquidation_multiple_bps: bps, participating: !!form.participating, conversion_ratio: ratio });
  }
  const reason = String(form.reason ?? '').trim();
  if (admin && (reason.length < REASON_MIN || reason.length > REASON_MAX)) {
    return fail('reason', `The reason the founder reads is ${REASON_MIN} to ${REASON_MAX} characters.`);
  }
  let body;
  let changed = [];
  if (creating) {
    body = { kind: form.kind, name };
    for (const [k, v] of Object.entries(full)) if (k !== 'name' && v != null) body[k] = v;
  } else {
    const before = classBody({ ...classFormFrom(original), reason }, { admin: false, original: null });
    const was = before.body ? before.full : {};
    body = {};
    for (const [k, v] of Object.entries(full)) if (v !== was[k]) body[k] = v;
    changed = Object.keys(body).map((k) => LABELS[k]);
    if (!changed.length) return fail('name', 'Nothing has changed.');
  }
  if (admin) body.reason = reason;
  return { body, full, changed, field: null, sentence: null };
}

/** What the preview under the Add and Edit sheets says, from the form alone (RA-50). */
export function classPreview(form, code = 'USD') {
  const kind = KIND_WORDS[form.kind] || 'A class';
  const name = String(form.name ?? '').trim() || '[unnamed]';
  const authText = String(form.authorized ?? '').trim();
  const auth = authText && WHOLE.test(authText.replace(/,/g, '')) ? `${Number(authText.replace(/,/g, '')).toLocaleString('en-US')} authorized` : `authorized ${NOT_RECORDED.toLowerCase()}`;
  const micros = microsFromText(form.price);
  const price = micros == null || micros === undefined ? `price ${NOT_RECORDED.toLowerCase()}` : `${code} ${textFromMicros(micros)} a share`;
  const parts = [`${kind} · ${name}`, auth, price];
  if (form.kind === 'preferred') parts.push(`${String(form.multiple || '1')}×, ${form.participating ? 'participating' : 'non-participating'}, converts 1 : ${String(form.ratio || '1')}`);
  if (form.kind === 'option_pool') parts.push('not outstanding until exercised');
  return parts.join(' · ');
}

/** How many shares the record already holds in a class, for the Edit sheet's note (RA-51). */
export function issuedNote(c) {
  if (!c) return null;
  if (c.kind === 'option_pool') {
    const g = Number.isSafeInteger(c.options_granted) ? c.options_granted : null;
    return g == null ? 'Grants in this pool cannot be counted right now.' : g === 0 ? 'No option is granted from this pool yet.' : `${g.toLocaleString('en-US')} options are already granted from this pool. Editing it changes no grant.`;
  }
  const n = Number.isSafeInteger(c.issued) ? c.issued : null;
  if (n == null) return 'The shares already recorded in this class cannot be counted right now.';
  return n === 0 ? 'No share is recorded in this class yet.' : `${n.toLocaleString('en-US')} shares are already recorded in this class. Editing it changes no issuance; History lists the change.`;
}

/** The tool-bar line under By class (RA-49): the record's currency and whether anyone set it. */
export function currencyLine(record) {
  const cur = record?.currency;
  const code = typeof cur?.code === 'string' && /^[A-Z]{3}$/.test(cur.code) ? cur.code : null;
  if (!code) return { code: null, set: false, text: 'Currency: unavailable' };
  const set = cur.source === 'set';
  return { code, set, text: `Currency: ${code}${set ? ' (set)' : ' (default, not set)'}` };
}

/** The classes a currency change asks the person to check: each with a price recorded (RA-53, owner's Q1 A). */
export function pricedClasses(record) {
  const rows = record?.classes?.available !== false && Array.isArray(record?.classes?.rows) ? record.classes.rows : [];
  return rows.filter((c) => Number.isSafeInteger(c.price_per_share_micros));
}

/** The currency form as the Worker's body: a three-letter ISO code, with the admin's reason. */
export function currencyBody(text, { admin = false, reason = '' } = {}) {
  const code = String(text ?? '').trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(code)) return { body: null, field: 'currency', sentence: 'A currency is a three-letter ISO code, such as USD or EUR.' };
  const r = String(reason ?? '').trim();
  if (admin && (r.length < REASON_MIN || r.length > REASON_MAX)) return { body: null, field: 'reason', sentence: `The reason the founder reads is ${REASON_MIN} to ${REASON_MAX} characters.` };
  return { body: { code, reason: admin ? r : null }, field: null, sentence: null };
}

/**
 * A Worker refusal on its field (RA-54). `class_name_taken` goes under Name; a `bad_<field>` refusal under its
 * field; anything else stays under the buttons in the Worker's words.
 */
const FIELD_OF = { name: 'name', authorized_shares: 'authorized', price_per_share_micros: 'price', liquidation_multiple_bps: 'multiple', conversion_ratio: 'ratio', participating: 'multiple', reason: 'reason', currency: 'currency', kind: 'kind' };
export function refusalField(error) {
  const code = typeof error?.code === 'string' ? error.code : typeof error?.data?.code === 'string' ? error.data.code : null;
  if (code === 'class_name_taken') return 'name';
  const field = typeof error?.data?.field === 'string' ? error.data.field : code?.startsWith('bad_') ? code.slice(4) : null;
  if (field && FIELD_OF[field]) return FIELD_OF[field];
  if (code === 'reason_required') return 'reason';
  return null;
}
export const REFUSAL_WORDS = {
  class_name_taken: 'This venture already has a class by that name.',
  unknown_class: 'That share class is no longer on this record. Close and read it again.',
  owner_records: 'Only the owner changes the share classes. A co-founder reads them.',
};

/** Who may add or edit a class or set the currency: the owner, and an admin with a reason, on the plan (RA-50). */
export function classStanding(standing) {
  const owner = standing?.can?.('record') === true && !standing?.admin;
  const admin = standing?.admin === true;
  return { writes: !!standing?.plan && (owner || admin), admin, plan: !!standing?.plan };
}
