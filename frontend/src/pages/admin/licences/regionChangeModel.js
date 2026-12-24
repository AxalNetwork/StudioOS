/**
 * D10092 (#10092) — the rules for editing and retiring a named region, pure so
 * the tests read them without a page: who recorded a region and when (or Not
 * recorded), the body an edit sends, the version every change names, what a
 * 409 means (the current record and an explicit reapply) and the read-back
 * after a save. `RegionChangeSheets.jsx` draws them (D10092-p2.md).
 * Worker: cloudflare-worker/src/routes/admin_licence_exclusivity.ts (#10091).
 */
import { NOT_RECORDED } from '../../../lib/absence.js';

export { NOT_RECORDED };

/** The 409 codes that carry the region as it is now (#10091). */
export const CONFLICT_CODES = Object.freeze(['region_stale', 'region_changed', 'region_in_use']);

const day = (value) => (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : null);
const named = (value) => (typeof value === 'string' && value.trim() ? value.trim() : null);

/**
 * Who recorded a region and on which day. The Worker returns `created_by_name`
 * (the recording account's name, null when that account has none or is gone)
 * and `created_at`; either one missing reads Not recorded, never a blank.
 */
export function regionRecorder(region) {
  const by = named(region?.created_by_name);
  const on = day(region?.created_at);
  return {
    by: by ?? NOT_RECORDED,
    on: on ?? NOT_RECORDED,
    text: `Recorded by ${by ?? NOT_RECORDED} · ${on ?? NOT_RECORDED}`,
  };
}

const countriesOf = (value) => [...new Set(String(value ?? '').split(/[\s,]+/).map((c) => c.trim().toUpperCase()).filter(Boolean))].sort();
const sameList = (a, b) => JSON.stringify([...(a || [])].sort()) === JSON.stringify([...(b || [])].sort());

/** The form an edit starts from: the region as the editor read it. */
export function editForm(region) {
  return {
    name: region?.name ?? '', kind: region?.kind ?? 'subnational', countries: (region?.countries || []).join(', '),
    parent_region_id: region?.parent_region_id ?? '', reason: '',
  };
}

/**
 * The body an edit sends: only the fields that differ from the region read,
 * and the reason. `errors` names a field to fix; `body` is null then.
 */
export function editBody(region, form) {
  const errors = {};
  const reason = String(form?.reason ?? '').trim();
  if (!reason) errors.reason = 'Give a reason. It is recorded in the audit log.';
  const body = {};
  const name = String(form?.name ?? '').trim();
  if (!name) errors.name = 'Give the region a name.';
  else if (name !== region?.name) body.name = name;
  if (form?.kind && form.kind !== region?.kind) body.kind = form.kind;
  const countries = countriesOf(form?.countries);
  if (!countries.length) errors.countries = 'Name at least one country.';
  else if (!sameList(countries, region?.countries)) body.countries = countries;
  const parent = String(form?.parent_region_id ?? '').trim().toUpperCase() || null;
  if (parent !== (region?.parent_region_id ?? null)) body.parent_region_id = parent;
  if (!Object.keys(errors).length && !Object.keys(body).length) errors.form = 'Nothing changed.';
  if (Object.keys(errors).length) return { body: null, errors };
  return { body: { ...body, reason }, errors: null };
}

const FIELDS = ['name', 'kind', 'countries', 'parent_region_id', 'retired_at'];

/** What changed between the region the editor read and the one recorded now. */
export function changedFields(read, current) {
  return FIELDS.filter((field) => (field === 'countries'
    ? !sameList(read?.countries, current?.countries)
    : (read?.[field] ?? null) !== (current?.[field] ?? null)))
    .map((field) => ({ field, read: read?.[field] ?? null, current: current?.[field] ?? null }));
}

/**
 * Send one change. `action` is 'edit' or 'retire'; `region` is the record the
 * editor displayed, whose `fingerprint` is the version sent. The answer is one
 * state:
 *   saved     — `region` is the record read back after the write (or the
 *               write's own answer, with `readBack: false`, if that read fails);
 *   conflict  — a 409: `current` is the region now (null when the Worker sent
 *               none, so it must be read again), `pending` the change kept for
 *               an explicit reapply, `changes` what moved since the read;
 *   invalid   — 400 field errors, the form is kept;
 *   refused   — 403 (Super Admin and the write bar);
 *   failed    — any other answer, with the Worker's sentence. `unknown` is true
 *               when nobody can say whether it was saved (no answer, a 5xx, or a
 *               200 without the region): read the region again before retrying;
 * Nothing is sent without a fingerprint.
 */
export async function sendRegionChange(api, { action, region, body }) {
  const pending = { action, body };
  if (!region?.id || !named(region?.fingerprint)) {
    return { state: 'failed', code: 'region_fingerprint_required', message: 'Read the region again before changing it.', pending };
  }
  let answer;
  try {
    answer = action === 'retire'
      ? await api.retireRegion(region.id, body, region.fingerprint)
      : await api.editRegion(region.id, body, region.fingerprint);
  } catch (error) {
    if (error?.status === 409) {
      const current = error.data?.region && error.data.region.id === region.id ? error.data.region : null;
      return {
        state: 'conflict', code: error.code || 'region_changed', message: error.message, current, pending,
        changes: current ? changedFields(region, current) : [],
      };
    }
    if (error?.status === 400 && error.data?.fields) return { state: 'invalid', fields: error.data.fields, message: error.message, pending };
    if (error?.status === 403) return { state: 'refused', code: error.code || null, message: error.message, pending };
    return { state: 'failed', code: error?.code || null, message: error?.message || 'The change could not be saved.', pending, ...(!error?.status || error.status >= 500 ? { unknown: true } : {}) };
  }
  const saved = answer?.region;
  if (!saved || saved.id !== region.id) return { state: 'failed', code: null, message: 'The result is unavailable. Read the region again before trying again.', pending, unknown: true };
  try {
    const { regions } = await api.regions();
    const latest = Array.isArray(regions) ? regions.find((item) => item.id === region.id) : null;
    if (latest) return { state: 'saved', region: latest, readBack: true };
  } catch { /* the write stands; its own answer is shown */ }
  return { state: 'saved', region: saved, readBack: false };
}

/**
 * The explicit reapply after a conflict: the same change, now based on the
 * current record and its fingerprint. Null when it cannot be reapplied (no
 * current record, or the region is now retired) and `why` says so.
 */
export function reapply(conflict) {
  const current = conflict?.current;
  if (!current) return { change: null, why: 'Read the region again: the current record did not come back.' };
  if (current.retired_at) return { change: null, why: 'This region is now retired, so it cannot be changed.' };
  const { action, body } = conflict.pending || {};
  if (action === 'retire') return { change: { action, region: current, body }, why: null };
  const kept = { reason: body?.reason };
  for (const field of ['name', 'kind', 'countries', 'parent_region_id']) {
    if (body && field in body) kept[field] = body[field];
  }
  return { change: { action: 'edit', region: current, body: kept }, why: null };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** A recorded day as the sheets write it, "21 Oct 2026"; null when there is none. */
export function regionDay(value) {
  const iso = day(value);
  if (!iso) return null;
  const [y, m, d] = iso.split('-').map(Number);
  return MONTHS[m - 1] ? `${d} ${MONTHS[m - 1]} ${y}` : null;
}

export const KIND_LABELS = Object.freeze({ subnational: 'Subnational', metro: 'Metro', multi_country: 'Multi-country' });
export const FIELD_LABELS = Object.freeze({ name: 'Name', kind: 'Kind', countries: 'Countries', parent_region_id: 'Parent', retired_at: 'Retired' });

/** One field's value in words. */
export function fieldText(field, value) {
  if (field === 'countries') return (value || []).join(' · ') || NOT_RECORDED;
  if (field === 'kind') return KIND_LABELS[value] || NOT_RECORDED;
  if (field === 'parent_region_id') return value || 'No parent';
  if (field === 'retired_at') return value ? `Retired ${regionDay(value) || ''}`.trim() : 'Not retired';
  return named(value) ?? NOT_RECORDED;
}

/** The conflict table: each field as opened, as this change sets it (null for no change) and as recorded now. */
export function conflictRows(read, conflict) {
  const { action, body } = conflict?.pending || {};
  const moved = new Set((conflict?.changes || []).map((c) => c.field));
  return FIELDS.map((field) => ({
    field, label: FIELD_LABELS[field], read: fieldText(field, read?.[field]),
    mine: field === 'retired_at' ? (action === 'retire' ? 'Retire' : null) : action !== 'retire' && body && field in body ? fieldText(field, body[field]) : null,
    now: fieldText(field, conflict?.current?.[field]), changed: moved.has(field),
  }));
}

/**
 * What a conflict offers. A region in use keeps its kind, countries and parent,
 * so sending them again would be refused again: only a name change is reapplied.
 */
export function offerReapply(conflict) {
  const offer = reapply(conflict);
  if (!offer.change || conflict.code !== 'region_in_use' || offer.change.action === 'retire') return offer;
  const { name, reason } = offer.change.body;
  if (name === undefined) return { change: null, why: 'Only this region’s name can change while it is in use.' };
  return { change: { ...offer.change, body: { name, reason } }, why: null };
}

/** The form on a newer record: only the fields this change sets are kept, so a later save never puts back what someone else changed. */
export function rebaseForm(current, body) {
  const kept = Object.fromEntries(['name', 'kind', 'countries', 'parent_region_id', 'reason'].filter((field) => body && field in body)
    .map((field) => [field, field === 'countries' ? body.countries.join(', ') : body[field] ?? '']));
  return { ...editForm(current), ...kept };
}

/** Why the chosen parent cannot be sent: it was retired after it was offered. The parent the region already has is kept. */
export function retiredParent(region, form, regions) {
  const id = form?.parent_region_id;
  if (!id || id === region?.parent_region_id) return null;
  return (Array.isArray(regions) ? regions : []).some((item) => item.id === id && item.retired_at) ? `${id} is now retired. Choose an active parent region.` : null;
}

/**
 * After an unknown result, what a fresh read says: `unchanged` (nothing was
 * saved), `recorded` (the region now holds this change) or `conflict` (it holds
 * something else). Null when the region is not in the list.
 */
export function settle(read, pending, regions) {
  const current = (Array.isArray(regions) ? regions : []).find((item) => item.id === read?.id);
  if (!current) return null;
  if (current.fingerprint === read.fingerprint) return { state: 'unchanged', region: current };
  const { action, body } = pending;
  const held = action === 'retire' ? Boolean(current.retired_at)
    : ['name', 'kind', 'countries', 'parent_region_id'].every((field) => !(field in body)
      || (field === 'countries' ? sameList(body.countries, current.countries) : (body[field] ?? null) === (current[field] ?? null)));
  if (held) return { state: 'recorded', region: current };
  return { state: 'conflict', code: 'region_changed', message: 'This region changed since you opened it, so your change was not saved.', current, pending, changes: changedFields(read, current) };
}
