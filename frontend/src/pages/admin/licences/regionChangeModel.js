/**
 * D10092 (#10092) — the rules for editing and retiring a named region, pure so
 * the tests read them without a page: who recorded a region and when (or Not
 * recorded), the body an edit sends, the version every change names, what a
 * 409 means (the current record and an explicit reapply) and the read-back
 * after a save. No screen draws these yet: the L69 boards say a region "cannot
 * be edited here", so the edit and retire sheets wait for a canvas (D10092.md).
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
 *   failed    — any other answer, with the Worker's sentence;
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
    return { state: 'failed', code: error?.code || null, message: error?.message || 'The change could not be saved.', pending };
  }
  const saved = answer?.region;
  if (!saved || saved.id !== region.id) return { state: 'failed', code: null, message: 'The result is unavailable. Read the region again before trying again.', pending };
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
