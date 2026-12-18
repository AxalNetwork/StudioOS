// D5582 part 6 (#5582): the WorkGraph drafting page's model — HQ › Platform › WorkGraph › Drafting, boards WG-10 to
// WG-19 of the "WorkGraph Frozen Export and Confirm" canvas (D5580-p6). Pure functions over what the drafting routes
// answer (routes/admin_workgraph_drafting.ts and admin_workgraph_drafting_assets.ts), so the page and its test read the
// same rules. No sample content: every value is the Worker's.

export const BASE_PATH = '/admin/workgraph/drafting';
export const assetPath = (uid) => `${BASE_PATH}/${encodeURIComponent(uid)}`;

/**
 * The three drafted kinds, as the service names them, with the canvas's glyph and word, the domain id registration
 * takes, the id Confirm publication takes, the one release profile a kind may declare (`KIND_PROFILES`), the role a
 * freeze defaults to, and what a unit is called. Signed agreements and envelopes have no drafting and are not here.
 */
export const KINDS = Object.freeze([
  { key: 'pitch_deck', filter: 'deck', label: 'Deck', glyph: '▭', sourceLabel: 'Pitch deck id', sourceHelp: 'The deck’s id from the deck editor.',
    publishedLabel: 'Saved deck id', publishedHelp: 'The pitch deck row the founder’s Keep saved (pitch_decks).', profile: 'investor_pitch', role: 'deck',
    units: ['slide area', 'slide areas'], counsel: false, waits: 'A deck proposal', waitsHow: 'The founder keeps or discards it in the deck editor. One proposal waits at a time.' },
  { key: 'legal_template', filter: 'template', label: 'Template', glyph: '§', sourceLabel: 'Template id', sourceHelp: 'The template’s id from HQ Contracts.',
    publishedLabel: 'Published version number', publishedHelp: 'The version the catalogue now publishes for this template.', profile: 'contract', role: 'template',
    units: ['clause', 'clauses'], counsel: true, waits: 'A research draft waiting for counsel', waitsHow: 'One per template and jurisdiction. A second is refused, never overwritten.' },
  { key: 'offer', filter: 'offer', label: 'Offer', glyph: '¤', sourceLabel: 'Quote id', sourceHelp: 'The quote’s id from the partner pipeline.',
    publishedLabel: 'Saved quote version id', publishedHelp: 'The quote_versions row the partner saved.', profile: 'contract', role: 'offer',
    units: ['term', 'terms'], counsel: false, waits: 'Not stored', waitsHow: 'The plan is shown; the partner saves the next quote version themselves.' },
]);
export const kindOf = (key) => KINDS.find((k) => k.key === key) || null;
/** The list's `?kind=` filter, from the address's short word (deck, template, offer); null for All or anything else. */
export function kindFromSearch(search) {
  const word = new URLSearchParams(search || '').get('kind');
  return KINDS.find((k) => k.filter === word)?.key || null;
}

/** The access classes (`ACCESS_CLASSES`), with the canvas's bar glyph and word. Registration defaults to Confidential. */
export const ACCESS = Object.freeze([
  { key: 'public', label: 'Public', glyph: '▁' },
  { key: 'internal', label: 'Internal', glyph: '▃' },
  { key: 'confidential', label: 'Confidential', glyph: '▅' },
  { key: 'restricted', label: 'Restricted', glyph: '▇' },
]);
export const accessOf = (key) => ACCESS.find((a) => a.key === key) || { key, label: String(key || 'Not recorded'), glyph: '?' };

/** The release profiles a freeze may declare, in words. */
export const PROFILE_WORDS = Object.freeze({ investor_pitch: 'Investor pitch', contract: 'Contract' });

/**
 * The source row an asset's head names, in words, from its locator and id alone: the list returns ids only, so this
 * is the asset's name until a title read exists (◇ #8833). Null when the asset has no head yet.
 */
export function sourceWords(locator, id) {
  if (!locator || id == null || id === '') return null;
  const s = String(id);
  if (locator === 'pitch_decks') return `pitch deck #${s}`;
  if (locator === 'legal_template_versions') {
    const [t, v] = s.split(':');
    return v ? `template #${t} · version ${v}` : `template #${t}`;
  }
  if (locator === 'quote_versions') return `quote version #${s}`;
  return `${locator} #${s}`;
}
/** The asset's working name: its kind and source row ("Deck · pitch deck #12"); kind and uid when it has no head. */
export function assetName(asset) {
  const label = kindOf(asset?.kind)?.label || 'Asset';
  const src = sourceWords(asset?.source_locator, asset?.source_id);
  if (!src) return `${label} with no head`;
  if (asset.source_locator === 'pitch_decks') return `${label} #${asset.source_id}`;
  if (asset.source_locator === 'legal_template_versions') return `${label} ${src.replace(/^template /, '')}`;
  return `${label} · ${src}`;
}
/** What the head number counts. */
export const headWords = (n) => (Number.isSafeInteger(n) && n > 0 ? `${n} approved revision${n === 1 ? '' : 's'} since registration` : 'no approved revision yet');

/** The list's counts for the summary line: all, with a head, without one, and per kind. */
export function listCounts(assets) {
  const list = Array.isArray(assets) ? assets : [];
  const withHead = list.filter((a) => a.head_revision_uid).length;
  const byKind = Object.fromEntries(KINDS.map((k) => [k.key, list.filter((a) => a.kind === k.key).length]));
  return { all: list.length, withHead, without: list.length - withHead, byKind };
}

/**
 * A read's state. `off`: drafting is unavailable on this deployment (404 `drafting_unavailable`), never an empty list.
 * `no_company`: the selected company is missing or unverified (404 `drafting_asset_not_found` on the list). `missing`:
 * the asset is not in this company (the same 404 on one asset). `refused`: not a Super Admin (401/403). `changed`: the
 * domain row no longer reads as the head (409 `stale_revision`, which returns no row). `unreadable`: anything else.
 */
export function readState(read, error, { one = false } = {}) {
  if (error) {
    if (error.status === 404 && error.code === 'drafting_unavailable') return { kind: 'off' };
    if (error.status === 404 && error.code === 'drafting_asset_not_found') return { kind: one ? 'missing' : 'no_company' };
    if (error.status === 401 || error.status === 403) return { kind: 'refused', message: error.message || null };
    if (one && error.status === 409 && error.code === 'stale_revision') return { kind: 'changed' };
    return { kind: 'unreadable', message: error.message || null };
  }
  if (!read) return { kind: 'loading' };
  return { kind: 'read', read };
}

// ---------------------------------------------------------------------------------------------------------------------
// Units and the merge plan (D5582 parts 1 and 3: `Unit`, `MergePlan`, `Conflict`)

/** The sensitive categories (`SENSITIVE_CATEGORIES`), each with the canvas's glyph and word. */
export const SENSITIVE = Object.freeze({
  money: ['$', 'Money'], equity: ['%', 'Equity'], signature: ['✍', 'Signature'], liability: ['⚖', 'Liability'],
  legal_entity: ['▣', 'Legal entity'], jurisdiction: ['⌖', 'Jurisdiction'], investor_claim: ['❝', 'Investor claim'],
});
export const sensitiveOf = (k) => SENSITIVE[k] || ['?', String(k || '').replace(/_/g, ' ')];

/** A unit's readable text; an area with none (an image, a chart) says so rather than reading as blank. */
export function unitText(unit) {
  if (!unit) return null;
  if (unit.text) return unit.text;
  return unit.kind === 'card_area' || unit.kind === 'card_layout' ? 'No text (image or layout)' : 'No text';
}
/** A unit's label: a clause number as §n, a term by its name, a deck area by its card and area. */
export function unitLabel(unit) {
  if (!unit) return '';
  if (unit.kind === 'clause' || unit.kind === 'section') return unit.id === '__preamble' ? 'Preamble' : `§${unit.id}`;
  if (unit.kind === 'term') return String(unit.id).replace(/_/g, ' ');
  const [card, area] = String(unit.id).split('/');
  const where = area === '__title' ? 'title' : area === '__layout' ? 'layout' : area ? `block ${area}` : '';
  return where ? `Card ${card} · ${where}` : `Card ${card}`;
}

/** The outcomes (`UnitOutcome`), grouped as the canvas counts them, with glyph and word. */
export const OUTCOME_GROUPS = Object.freeze([
  { key: 'unchanged', glyph: '–', label: 'Unchanged', words: 'no draft touched', of: ['unchanged'] },
  { key: 'ours', glyph: '◧', label: 'Ours', words: 'taken from ours', of: ['ours'] },
  { key: 'theirs', glyph: '◨', label: 'Theirs', words: 'taken from theirs', of: ['theirs'] },
  { key: 'same', glyph: '=', label: 'Same', words: 'both made the same edit', of: ['same'] },
  { key: 'merged', glyph: '⇄', label: 'Merged text', words: 'both edits combined', of: ['text_merged'] },
  { key: 'added', glyph: '+', label: 'Added', words: 'new units', of: ['added_ours', 'added_theirs'] },
  { key: 'deleted', glyph: '−', label: 'Deleted', words: 'removed units', of: ['deleted_ours', 'deleted_theirs', 'deleted_both'] },
  { key: 'conflict', glyph: '✕', label: 'Conflict', words: 'a person decides', of: ['conflict'] },
]);
export const groupOfOutcome = (o) => OUTCOME_GROUPS.find((g) => g.of.includes(o)) || null;

/** Each group's count and the unit ids in it, in the plan's own order; every group is listed, zero included. */
export function outcomeCounts(plan) {
  const outcomes = plan?.outcomes || {};
  return OUTCOME_GROUPS.map((g) => {
    const ids = Object.keys(outcomes).filter((id) => g.of.includes(outcomes[id]));
    return { ...g, n: ids.length, ids };
  });
}

/** Why a unit is in conflict (`Conflict.reason`), in words. */
export const REASONS = Object.freeze({
  both_changed: 'Both changed', delete_vs_change: 'Deleted vs changed', both_added: 'Both added', text_overlap: 'Overlapping text',
  sensitive: 'Sensitive', not_text_mergeable: 'Not text-mergeable', too_long: 'Too long',
});
export const reasonWord = (r) => REASONS[r] || String(r || '').replace(/_/g, ' ');

/**
 * The conflicts as the review shows them: each with its label, its reason, the sensitive categories any side carries,
 * and whether a person must decide (a sensitive unit, or the server's `sensitive` reason). No pick is ever made here.
 */
export function conflictsOf(plan) {
  return (plan?.conflicts || []).map((c) => {
    const unit = c.base || c.ours || c.theirs;
    const sensitive = [...new Set([c.base, c.ours, c.theirs].flatMap((u) => (u && Array.isArray(u.sensitive) ? u.sensitive : [])))];
    return { unitId: c.unitId, label: unitLabel(unit), reason: c.reason, sensitive, personDecides: sensitive.length > 0 || c.reason === 'sensitive', base: c.base, ours: c.ours, theirs: c.theirs };
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Drafts, refusals and keys

/**
 * A draft as the sheet sends it: a template is its markdown text; a deck is its slides as a JSON array; an offer is
 * its terms as a JSON object { price_cents, change_summary, note }. The Worker parses and checks again.
 */
export function parseDraft(kind, raw) {
  const text = String(raw ?? '');
  if (!text.trim()) return { ok: false, problem: 'Paste a draft.' };
  if (kind === 'legal_template') return text.length > 200_000 ? { ok: false, problem: 'A template draft is at most 200,000 characters.' } : { ok: true, value: text };
  let value;
  try { value = JSON.parse(text); } catch { return { ok: false, problem: kind === 'pitch_deck' ? 'A deck draft is its slides as a JSON array.' : 'An offer draft is a JSON object of its terms.' }; }
  if (kind === 'pitch_deck') {
    if (!Array.isArray(value) || value.some((s) => !s || typeof s !== 'object' || Array.isArray(s))) return { ok: false, problem: 'A deck draft is its slides as a JSON array of objects.' };
    return value.length > 200 ? { ok: false, problem: 'A deck draft has at most 200 slides.' } : { ok: true, value };
  }
  if (kind === 'offer') {
    const keys = value && typeof value === 'object' && !Array.isArray(value) ? Object.keys(value).sort().join(',') : '';
    if (keys !== 'change_summary,note,price_cents') return { ok: false, problem: 'An offer draft names exactly price_cents, change_summary and note.' };
    return { ok: true, value };
  }
  return { ok: false, problem: 'This kind has no drafting.' };
}

const DIGEST = /^[a-f0-9]{64}$/;
const ROW_ID = /^[1-9][0-9]{0,14}$/;
/** Confirm publication's two fields, checked as the Worker checks them; the Worker still decides. */
export function confirmProblem({ publishedId, digest }) {
  if (!ROW_ID.test(String(publishedId ?? '').trim())) return 'Name the saved version by its id: a whole number.';
  if (!DIGEST.test(String(digest ?? '').trim())) return 'The approved digest is the full 64-character digest you reviewed.';
  return null;
}
/** A release line id as the freeze route takes it. */
export const lineProblem = (uid) => (/^\S{1,150}$/.test(String(uid ?? '').trim()) ? null : 'Choose or paste a release line of this company.');

/** The refusal a write answered: its code, the server's own sentence, and what it carries back. */
export function refusalOf(error) {
  const data = error?.data || {};
  return {
    code: error?.code || data.code || 'unknown',
    message: error?.message || 'The drafting service refused this request.',
    status: error?.status ?? null,
    ids: Array.isArray(data.ids) ? data.ids : [],
    currentHead: data.currentHead ?? null,
    plan: data.plan || null,
    lease: data.status ? { status: data.status, heldBy: data.heldBy || null, expiresAt: data.expiresAt ?? null } : null,
  };
}
/** A refusal that means the page is out of date: the sheet offers Read again rather than Try again. */
export const STALE_CODES = Object.freeze(['stale_revision', 'stale_approval']);
export const isStale = (r) => STALE_CODES.includes(r?.code);

/**
 * What each refusal the drafting routes send means, in words, and who can change it. A code not listed reads as the
 * server's own sentence. Confirm's `stale_approval` names no digest here: the saved version's digest is never offered
 * to be copied into an approval (a person approves what they reviewed).
 */
export const REFUSAL_WORDS = Object.freeze({
  drafting_unavailable: ['Drafting unavailable on this deployment', 'Drafting runs only on the HQ preview deployment. The owner switches the drafting preview on.'],
  drafting_asset_not_found: ['Not in this company', 'This asset is not in the selected company. Choose its company in the company switcher.'],
  drafting_source_not_found: ['Record not found', 'No such record in this company. Check the id on its own screen.'],
  wrong_tenant: ['Wrong tenant', 'This company’s WorkGraph is held under another tenant. Check the tenant.'],
  counsel_required: ['Counsel required', 'Template actions need counsel. A Super Admin grants the counsel role.'],
  stale_revision: ['Head moved', 'The head or the domain row changed since you read it. Nothing was written. Read it again.'],
  stale_approval: ['Approved digest is not current', 'The digest you approved is not what this would pin or confirm. Nothing was written. Review it again.'],
  drafting_source_gone: ['Source gone', 'The record has no current version to adopt.'],
  proposal_waiting: ['A deck proposal is already waiting', 'The founder keeps or discards it in the deck editor before another candidate is made.'],
  draft_waiting: ['A counsel draft is already waiting', 'One research draft per template and jurisdiction. It was not overwritten.'],
  figure_in_text: ['A figure in text', 'A number sits in a text area of the deck. Put it in a figure block, then propose again.'],
  clause_lease_required: ['Clause reservation needed', 'Reserve or renew each affected clause before continuing. Your drafts are kept.'],
  release_line_not_found: ['Release line not found', 'That release line is unavailable in this company.'],
  invalid_draft_request: ['Not a valid request', 'A field is missing or malformed. Nothing was written.'],
  idempotency_conflict: ['Already sent differently', 'This sheet’s request key was used for a different request. Close the sheet and open it again.'],
  flag_off: ['Reservations off', 'Clause reservations are switched off on this deployment. The owner switches them on.'],
  embedded_media_not_found: ['Embedded media not found', 'Media the deck embeds is not in this company or project.'],
  embedded_media_revoked: ['Embedded media revoked', 'Media the deck embeds is offline, taken down or its author revoked.'],
  embedded_media_unreadable: ['Embedded media unreadable', 'Media the deck embeds cannot be checked byte for byte.'],
  embedded_media_stale: ['Embedded media moved', 'Media the deck embeds is no longer its asset’s head. Adopt a deck that embeds the new revision.'],
  embedded_media_malformed: ['Embedded media malformed', 'A media reference in the deck is malformed.'],
  embedded_media_ambiguous: ['Embedded media ambiguous', 'The deck embeds two revisions of one media asset.'],
  embedded_media_too_many: ['Too many embedded media', 'A manifest pins at most 31 media beside the deck.'],
  draft_too_large: ['Too large', 'The request is too large.'],
});
export function refusalWords(r) {
  const w = REFUSAL_WORDS[r?.code];
  return w ? { title: w[0], body: w[1] } : { title: 'Refused', body: r?.message || 'The drafting service refused this request.' };
}

/** One idempotency key per opened sheet, so a retry of the same submission replays rather than acting twice. */
export function newKey(prefix) {
  const webCrypto = globalThis.crypto;
  const rand = typeof webCrypto.randomUUID === 'function'
    ? webCrypto.randomUUID()
    : Array.from(webCrypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${prefix}:${rand}`.slice(0, 150);
}

// ---------------------------------------------------------------------------------------------------------------------
// Clause reservations (templates; D5581's lease service through the drafting route)

/** The reservation length asked for: the lease service's longest (5 minutes). */
export const LEASE_TTL_MS = 5 * 60_000;

/**
 * One clause's reservation after a lease call, kept in the page (no route lists reservations): mine (with fence and
 * expiry), busy (someone else's, with their user id and expiry), released, or off (the switch is off here).
 */
export function leaseAfter(result) {
  if (!result) return null;
  if (result.status === 'granted' || result.status === 'renewed') return { state: result.status === 'granted' ? 'mine' : 'renewed', fence: result.fence, expiresAt: result.expiresAt };
  if (result.status === 'released') return { state: 'released' };
  if (result.status === 'busy') return { state: 'busy', userId: result.heldBy?.userId ?? null, expiresAt: result.expiresAt ?? null };
  if (result.status === 'refused' && result.code === 'flag_off') return { state: 'off' };
  return { state: 'refused', code: result.code || 'refused' };
}
/** The fences a candidate or Confirm sends: each live reservation of mine, by clause id. */
export function fencesOf(leases, now = Date.now()) {
  const out = {};
  for (const [id, l] of Object.entries(leases || {})) {
    if ((l?.state === 'mine' || l?.state === 'renewed') && Number.isSafeInteger(l.fence) && l.fence > 0 && !(l.expiresAt <= now)) out[id] = l.fence;
  }
  return out;
}

/** "14:32 UTC" from epoch milliseconds or an ISO instant; '' for none. */
export function clock(t) {
  if (t == null || t === '') return '';
  const d = new Date(t);
  if (Number.isNaN(d.getTime())) return '';
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} UTC`;
}

/** The first 8 characters of a digest, for display; the full digest is always copyable beside it. */
export const shortDigest = (d) => (typeof d === 'string' && d ? d.slice(0, 8) : '');
export const countWords = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** A byte length in words. */
export function bytesWords(n) {
  if (!Number.isFinite(n) || n < 0) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/** The release page's address for a frozen manifest, in the asset's tenant and the selected company. */
export function releasePageFor({ lineAssetUid, manifestUid, tenantId, companyId }) {
  const scope = tenantId && companyId ? `?tenant=${tenantId}&company=${companyId}` : '';
  return `/admin/platform/releases/lines/${encodeURIComponent(lineAssetUid)}/releases/${encodeURIComponent(manifestUid)}${scope}`;
}
