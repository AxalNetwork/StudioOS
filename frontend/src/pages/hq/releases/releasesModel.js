// D5585 part 23 (#5585, #8608): the release administration page's model — HQ › Platform › Releases, boards WG-21 and
// WG-22 of the "WorkGraph Release Administration and Review" canvas (D5580-p7). Pure functions over what the release
// routes answer, so the page and its test read the same rules. No sample content: every value is the Worker's.

export const BASE_PATH = '/admin/platform/releases';

/** The four tabs (owner answer A, 2026-11-29: Distribution is its own tab). `built` is false for a later slice's tab. */
export const TABS = Object.freeze([
  { key: 'lines', label: 'Lines', path: BASE_PATH, built: true },
  { key: 'outbox', label: 'Outbox', path: `${BASE_PATH}/outbox`, built: true },
  { key: 'authorities', label: 'Authorities', path: `${BASE_PATH}/authorities`, built: true },
  { key: 'distribution', label: 'Distribution', path: `${BASE_PATH}/distribution`, built: true },
]);

/** The audiences, as the service names them, with the canvas's glyph and word (never colour alone). */
export const AUDIENCES = Object.freeze([
  { key: 'internal', label: 'Internal', glyph: '▤' },
  { key: 'investors', label: 'Investors', glyph: '◈' },
  { key: 'partners', label: 'Partners', glyph: '⇄' },
  { key: 'public', label: 'Public', glyph: '◎' },
]);
export const audienceOf = (key) => AUDIENCES.find((a) => a.key === key) || { key, label: String(key || 'Not recorded'), glyph: '?' };

const posInt = (v) => { const n = Number(v); return Number.isSafeInteger(n) && n > 0 ? n : null; };

/**
 * The scope the page acts in: the address's `tenant` and `company` when they name a listed scope, else the first listed
 * one, else null (no company has release lines). Every view acts in exactly one tenant and company.
 */
export function scopeFrom(search, scopes) {
  const list = Array.isArray(scopes) ? scopes : [];
  const p = new URLSearchParams(search || '');
  const t = posInt(p.get('tenant')), c = posInt(p.get('company'));
  const hit = t && c ? list.find((s) => s.tenantId === t && s.companyId === c) : null;
  if (hit) return hit;
  if (t && c) return { tenantId: t, companyId: c, companyName: null, companyArchived: false, lines: null, unlisted: true };
  return list[0] || null;
}
export const scopeSearch = (scope) => (scope ? `?tenant=${scope.tenantId}&company=${scope.companyId}` : '');
export const scopeName = (scope) => (scope?.companyName ? scope.companyName : (scope ? `Company ${scope.companyId}` : ''));

/**
 * What a line's row can say from the line list alone: `never` while its pointer names no release, else `published`.
 * Whether a published line is withheld by a takedown is only on the line's own read (WG-22), so the list never guesses.
 */
export const lineStateOf = (line) => (line?.headManifestUid ? 'published' : 'never');
export const LINE_STATES = Object.freeze({
  published: { label: 'Published', glyph: '▶', tone: 'ok' },
  never: { label: 'Never published', glyph: '○', tone: 'muted' },
  serving: { label: 'Serving', glyph: '✓', tone: 'ok' },
  withheld: { label: 'Withheld', glyph: '⊘', tone: 'bad' },
});

/** The summary strip's counts for one company's lines, each counted from the list read. */
export function summaryOf(lines) {
  const list = Array.isArray(lines) ? lines : [];
  const published = list.filter((l) => lineStateOf(l) === 'published').length;
  return { all: list.length, published, never: list.length - published };
}
export const countWords = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** What one line serves now, from its read: `serving`, `withheld` (with what withholds it) or `never`. */
export function servingOf(read) {
  if (!read) return null;
  if (read.withheld) return { kind: 'withheld', manifestUid: read.withheld.manifestUid, takedowns: read.withheld.takedowns || [], tombstoned: read.withheld.tombstoned || [] };
  if (read.served) return { kind: 'serving', manifestUid: read.served.manifestUid, digest: read.served.digest, pieces: (read.served.components || []).length };
  return { kind: 'never' };
}

/** The first 8 characters of a digest, for display; the full digest is always copyable beside it. */
export const shortDigest = (d) => (typeof d === 'string' && d ? d.slice(0, 8) : '');

/** A person's name from an answer's `people`, or null when the answer could not name them. */
export const personName = (people, id) => (id != null && people?.[String(id)]?.name) || null;

/** "29 Nov 14:31 UTC" from an ISO instant; '' for none. */
export function stamp(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()];
  const hh = String(d.getUTCHours()).padStart(2, '0'), mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${d.getUTCDate()} ${mon} ${hh}:${mm} UTC`;
}

/**
 * A read's state. `off`: release administration is switched off on this deployment (404 `release_admin_off`), its own
 * state, never an empty list. `refused`: not a Super Admin (401/403). `unreadable`: any other failure. `loading`, `read`.
 */
export function readState(read, error) {
  if (error) {
    if (error.status === 404 && error.code === 'release_admin_off') return { kind: 'off' };
    if (error.status === 401 || error.status === 403) return { kind: 'refused', message: error.message || null };
    return { kind: 'unreadable', message: error.message || null };
  }
  if (!read) return { kind: 'loading' };
  return { kind: 'read', read };
}

/** The refusal a write answered: its code, the server's own sentence, and what it carries back (`current`, ids). */
export function refusalOf(error) {
  return {
    code: error?.code || 'unknown',
    message: error?.message || 'The release service refused this request.',
    status: error?.status ?? null,
    current: error?.data?.current ?? null,
    currentHead: error?.data?.current_head ?? null,
  };
}
/** A refusal that means the view is out of date: the sheet offers Reload rather than Try again (part 24: a digest too). */
export const STALE_CODES = Object.freeze(['stale_line_name', 'stale_revision', 'stale_approval', 'stale_site_origins', 'stale_webhook']);
export const isStale = (r) => STALE_CODES.includes(r?.code);

/** One idempotency key per opened sheet, so a retry of the same submission replays rather than acting twice. */
export function newKey(prefix) {
  const random = globalThis.crypto;
  const nonce = random.randomUUID?.() ?? Array.from(random.getRandomValues(new Uint8Array(16)), (n) => n.toString(16).padStart(2, '0')).join('');
  return `${String(prefix).slice(0, 160 - nonce.length - 1)}:${nonce}`;
}

/** The name rule the Worker applies (part 16), so the sheet can say so before sending; the Worker still decides. */
export function nameProblem(raw) {
  if (raw == null || raw === '') return null;
  const s = String(raw).replace(/\s+/g, ' ').trim();
  if (!s) return 'A name needs at least one character that is not a space.';
  if (s.length > 120) return 'A line name is at most 120 characters.';
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(s)) return 'A line name cannot hold control or text-direction characters.';
  return null;
}

// ---------------------------------------------------------------------------------------------------------------------
// D5585 part 24: WG-23, one release, with Publish (WG-23B) and Take down (WG-23C)

/** The evidence each policy profile asks for, as the service names it (`REQUIREMENTS`), in words. */
export const REQUIREMENT_LABELS = Object.freeze({
  pr_validated: 'PR validated', ci_passed: 'CI passed', brand_rights: 'Brand rights', claims_review: 'Claims review',
  evidence_review: 'Evidence review', counsel_review: 'Counsel review', signing_authority: 'Signing authority',
  residency_review: 'Residency review', security_review: 'Security review',
});
export const requirementLabel = (k) => REQUIREMENT_LABELS[k] || String(k || '').replace(/_/g, ' ');

/** The policy profiles (`PROFILES`), in words. */
export const PROFILE_LABELS = Object.freeze({
  code: 'Code', marketing: 'Marketing', investor_pitch: 'Investor pitch', contract: 'Contract', protected_data: 'Protected data',
});
export const profileLabel = (k) => PROFILE_LABELS[k] || String(k || '').replace(/_/g, ' ');

/** The release authorities, as the store names them, in words. */
export const AUTHORITY_LABELS = Object.freeze({
  maintainer: 'Maintainer', brand_owner: 'Brand owner', marketing_lead: 'Marketing lead', founder: 'Founder', partner: 'Partner',
  counsel: 'Counsel', authorized_signatory: 'Authorized signatory', security_officer: 'Security officer',
});
export const authorityLabel = (k) => AUTHORITY_LABELS[k] || String(k || '').replace(/_/g, ' ');

/** A piece's status (`current`, `rebuild_required`, `reapproval_required`) with the canvas's glyph and word. */
export const PIECE_STATUS = Object.freeze({
  current: { label: 'Current', glyph: '\u2713', tone: 'ok' },
  rebuild_required: { label: 'Rebuild required', glyph: '\u2692', tone: 'warn' },
  reapproval_required: { label: 'Re-approval required', glyph: '\u21bb', tone: 'warn' },
});
export const pieceStatusOf = (k) => PIECE_STATUS[k] || { label: String(k || 'Not recorded'), glyph: '?', tone: 'muted' };
/** Why a piece is not its asset's head, or not served, in words. */
export const REASON_LABELS = Object.freeze({
  superseded: ['\u2933', 'Superseded'], input_changed: ['\u25b3', 'Input changed'], tombstoned: ['\u271d', 'Tombstoned'],
  repinned: ['\u21f2', 'Re-pinned'], taken_down: ['\u2298', 'Taken down'],
});
/** Why a pinned render does not meet `render_admitted` (#5586), in words. */
export const RENDER_GAP_LABELS = Object.freeze({
  admission_unverified: 'Admission not read', not_admitted: 'Not admitted', refused: 'Refused by admission',
  other_modality: 'Admitted for another kind of render', other_revision: 'Admitted for another revision', waiting: 'Still waiting',
  withdrawn: 'Withdrawn', not_settled: 'Not settled yet', cost_unknown: 'Cost unknown', over_budget: 'Over budget',
});
/** Why a live decision does not count (part 11's `DECISION_NOT_COUNTED`), in words. */
export const NOT_COUNTED_LABELS = Object.freeze({
  withdrawn: 'Withdrawn', changes_requested: 'Changes requested', other_digest: 'Decided on another digest',
  other_audience: 'Decided for another audience', reviewer_revoked: 'Reviewer revoked', author_own: 'The author\u2019s own',
  authority_not_held: 'Authority not held now', authority_not_for_profile: 'Authority not for this profile',
});
/** A dollar figure from micro-dollars; '' when not measured. */
export const usd = (micro) => (Number.isFinite(micro) ? `$${(micro / 1e6).toFixed(2)}` : '');

/**
 * What a release still lacks before it can be published, one item per thing to clear, in the order the publication
 * checks them: a takedown, a stale piece, missing evidence, a render gap, a request for changes, a missing approval.
 * Each item names the piece, person or profile it is about; nothing is guessed beyond the read.
 */
export function blockersOf(release) {
  if (!release) return [];
  const out = [];
  for (const t of release.takedowns || []) out.push({ kind: 'taken_down', takedown: t });
  for (const c of release.components || []) {
    if (c.status && c.status !== 'current') out.push({ kind: c.status, piece: c });
  }
  for (const c of release.components || []) {
    if ((c.missingAttestations || []).length) out.push({ kind: 'attestation_missing', piece: c, requirements: c.missingAttestations });
  }
  for (const g of release.renderGaps || []) out.push({ kind: 'render_unadmitted', gap: g });
  for (const id of release.changesRequestedBy || []) out.push({ kind: 'changes_requested', userId: id });
  for (const p of release.missingApprovals || []) out.push({ kind: 'approval_required', profile: p });
  return out;
}

/** Whether Publish opens: the release is not already what the pointer names, and nothing is lacking. */
export const canPublish = (release) => !!release && !release.published && blockersOf(release).length === 0;

/** The effect targets, as the service names them, in words. */
export const TARGET_LABELS = Object.freeze({
  website_cdn: 'Website/CDN', github_pr: 'GitHub PR', stream: 'Stream', signed_document: 'Signed document',
  external_distribution: 'External distribution',
});
export const targetLabel = (k) => TARGET_LABELS[k] || String(k || '');
/** What a target's reference names, for the input's hint. */
export const TARGET_HINTS = Object.freeze({
  website_cdn: 'The site, for example site:main', github_pr: 'The pull request, owner/repo#123', stream: 'The Stream video uid',
  signed_document: 'The envelope id', external_distribution: 'A webhook from the Distribution tab',
});
/** At most this many targets in one publication (`WORK_GRAPH_RELEASE_LIMITS.maxEffects`). */
export const MAX_TARGETS = 8;

/** The reference rule the service applies to a target (`REF`), so the sheet can say so before sending. */
export function refProblem(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return 'Name the target\u2019s reference.';
  if (s.length > 120) return 'A reference is at most 120 characters.';
  if (!/^[A-Za-z0-9][A-Za-z0-9_.:/#@-]{0,119}$/.test(s)) return 'A reference starts with a letter or digit and holds only letters, digits and _ . : / # @ -';
  return null;
}
/** The problem with a whole target list, or null: at most 8, each reference valid, no target named twice. */
export function targetsProblem(targets) {
  const list = Array.isArray(targets) ? targets : [];
  if (list.length > MAX_TARGETS) return `At most ${MAX_TARGETS} targets in one publication.`;
  for (const t of list) { const p = refProblem(t.ref); if (p) return p; }
  const keys = list.map((t) => `${t.target}|${String(t.ref).trim()}`);
  if (new Set(keys).size !== keys.length) return 'The same target is named twice.';
  return null;
}
/** The company's webhooks a publication may name: active, and carrying the line's audience (part 20). */
export const webhookChoices = (webhooks, audience) => (Array.isArray(webhooks) ? webhooks : [])
  .filter((w) => w.active && (w.audiences || []).includes(audience));

/** The takedown reasons (`TAKEDOWN_REASONS`), in words. */
export const TAKEDOWN_REASONS = Object.freeze([
  ['rights_withdrawn', 'Rights withdrawn'], ['consent_withdrawn', 'Consent withdrawn'], ['legal_order', 'Legal order'],
  ['security', 'Security'], ['inaccurate', 'Inaccurate'], ['policy', 'Policy'],
]);
export const reasonLabel = (k) => (TAKEDOWN_REASONS.find(([v]) => v === k) || [k, String(k || '').replace(/_/g, ' ')])[1];
/** The evidence reference rule (`refOk`): 1 to 200 characters. */
export function evidenceProblem(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return 'Name where the reason is recorded: a rights notice, an order, a ticket.';
  if (s.length > 200) return 'An evidence reference is at most 200 characters.';
  return null;
}
/**
 * The takedown request for what was chosen: the whole release (`what` = 'release'), or one pinned piece at its digest.
 * Null when the chosen piece is not pinned by this release: a takedown never widens to the whole release by mistake.
 */
export function takedownInput(release, { what, reason, evidence, authority }) {
  const piece = what === 'release' ? null : (release?.components || []).find((c) => c.revision === what) || null;
  if (what !== 'release' && !piece) return null;
  return {
    digest: release?.digest, component: piece ? { revisionUid: piece.revision, digest: piece.digest } : null,
    reasonCode: reason, evidenceRef: String(evidence ?? '').trim(), authority,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// D5585 part 25: WG-24, the Outbox, with Drain now

export const OUTBOX_PATH = `${BASE_PATH}/outbox`;
/** The outbox's filters from the address: `state` (one of the effect states, else all) and `release` (a manifest uid). */
export function outboxFilters(search) {
  const p = new URLSearchParams(search || '');
  const state = p.get('state');
  const release = p.get('release');
  return {
    state: EFFECT_STATES.some((s) => s.key === state) ? state : null,
    release: release && /^[A-Za-z0-9_:.-]{1,80}$/.test(release) ? release : null,
  };
}

/** An effect's states (`EFFECT_STATES`), with the canvas's glyph and word. */
export const EFFECT_STATES = Object.freeze([
  { key: 'pending', label: 'Pending', glyph: '○', tone: 'muted' },
  { key: 'claimed', label: 'Claimed', glyph: '◐', tone: 'warn' },
  { key: 'applied', label: 'Applied', glyph: '●', tone: 'ok' },
  { key: 'dead', label: 'Dead', glyph: '✕', tone: 'bad' },
]);
export const effectStateOf = (k) => EFFECT_STATES.find((s) => s.key === k) || { key: k, label: String(k || 'Not recorded'), glyph: '?', tone: 'muted' };
/** What an effect delivers: a target's publication, or the retraction of one (`release_retract`). */
export const isRetraction = (d) => d?.kind === 'release_retract';

/** A delivery's outcome (part 2), in words. */
export const OUTCOME_LABELS = Object.freeze({
  confirmed: ['✓', 'Confirmed'], withheld: ['⊘', 'Withheld'], superseded: ['⤳', 'Superseded'], retracted: ['↶', 'Retracted'],
  nothing_to_retract: ['–', 'Nothing to retract'],
});
/** A drain's per-effect statuses (`DeliveryStatus`), in words. */
export const DRAIN_STATUS_LABELS = Object.freeze({
  applied: 'applied', already_applied: 'already applied', retry: 'retry', dead: 'dead', busy: 'busy', not_due: 'not due', not_found: 'not found',
});

/**
 * The outbox in the canvas's order: dead first (they need someone), then newest first. Never filters: the list read
 * already is the company's (and, with `release`, that release's).
 */
export function sortOutbox(deliveries) {
  return [...(Array.isArray(deliveries) ? deliveries : [])].sort((a, b) => (Number(b.state === 'dead') - Number(a.state === 'dead')) || (b.effectId - a.effectId));
}
/** How many effects are in each state, counted over the rows read (`all` included). */
export function outboxCounts(deliveries) {
  const list = Array.isArray(deliveries) ? deliveries : [];
  const out = { all: list.length };
  for (const s of EFFECT_STATES) out[s.key] = list.filter((d) => d.state === s.key).length;
  return out;
}
/** The list read answers at most this many rows (`RELEASE_DRAIN_LIMITS.listMax`): a full page is not the whole outbox. */
export const OUTBOX_LIST_MAX = 100;
export const outboxTruncated = (deliveries) => Array.isArray(deliveries) && deliveries.length >= OUTBOX_LIST_MAX;

/** When a pending effect is next tried, from `nextAttemptMs`; '' for none, for a past time, or for any other state. */
export function nextAttemptOf(d, nowMs = Date.now()) {
  if (!d || d.state !== 'pending' || !Number.isFinite(d.nextAttemptMs) || d.nextAttemptMs <= nowMs) return '';
  return stamp(new Date(d.nextAttemptMs).toISOString());
}

/** A drain's answer in words: how many it delivered, by status, and its provider calls by target. Counts only. */
export function drainSummary(res) {
  if (!res) return null;
  const byStatus = Object.entries(res.byStatus || {}).filter(([, n]) => n > 0).map(([k, n]) => `${DRAIN_STATUS_LABELS[k] || k} ${n}`);
  const byTarget = Object.entries(res.providerRequestsByTarget || {}).filter(([, n]) => n > 0).map(([k, n]) => `${targetLabel(k)} ${n}`);
  return {
    deliveries: Number(res.deliveries) || 0, limit: Number(res.limit) || 0, byStatus, providerRequests: Number(res.providerRequests) || 0,
    byTarget, d1Statements: res.cost?.d1Statements ?? null, d1Batches: res.cost?.d1Batches ?? null,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// D5585 part 26: WG-25, Authorities, with Grant and Revoke

export const AUTHORITIES_PATH = `${BASE_PATH}/authorities`;
/** Which list the tab shows, from the address: `history`, else the holders. */
export const authoritiesView = (search) => (new URLSearchParams(search || '').get('view') === 'history' ? 'history' : 'holders');

/**
 * Every authority in the vocabulary with the people who hold it now, in the vocabulary's order; an authority nobody
 * holds is listed with none, never left out. A holder of a name outside the vocabulary is listed after it.
 */
export function holdersByAuthority(authorities, holders) {
  const names = Array.isArray(authorities) ? [...authorities] : [];
  const list = Array.isArray(holders) ? holders : [];
  for (const h of list) if (!names.includes(h.authority)) names.push(h.authority);
  return names.map((a) => [a, list.filter((h) => h.authority === a)]);
}
/** "8 grants to 5 people": the grants held now, and how many people hold them. */
export function grantCounts(holders) {
  const list = Array.isArray(holders) ? holders : [];
  return { grants: list.length, people: new Set(list.map((h) => h.userId)).size };
}

/** The reason rule the store applies (1 to 500 characters, not only spaces), so the sheet can say so before sending. */
export function reasonProblem(raw) {
  const s = String(raw ?? '');
  if (!s.trim()) return 'Say why: the reason is kept with the grant and shown in its history.';
  if (s.length > 500) return 'A reason is at most 500 characters.';
  return null;
}
/** The `seq` a write names for one person's authority, from the candidates read: 0 when that key was never written. */
export const expectedSeqFor = (candidate, authority) => Number(candidate?.seqs?.[authority] ?? 0);
/** Whether a candidate already holds an authority (a grant of it would be refused `already_held`). */
export const holdsAuthority = (candidate, authority) => (candidate?.held || []).includes(authority);
/** What a stale authority refusal carries back: the key's current `seq` and whether it is held. */
export const staleAuthority = (refusal) => (refusal?.current && typeof refusal.current === 'object' ? refusal.current : null);

// ---------------------------------------------------------------------------------------------------------------------
// D5585 part 27: WG-26, Distribution: signed webhooks and site origins

export const DISTRIBUTION_PATH = `${BASE_PATH}/distribution`;
/** At most this many active webhooks per company (`WEBHOOK_LIMITS.perCompany`), and origins (`SITE_ORIGIN_LIMITS`). */
export const WEBHOOK_LIMIT = 10;
export const ORIGIN_LIMIT = 20;

/** The reference a publication names for one of the company's webhooks (`webhook:t<tenant>.c<company>.<name>`). */
export const webhookRefFor = (scope, name) => (scope && name ? `webhook:t${scope.tenantId}.c${scope.companyId}.${name}` : '');

/** The webhook name rule the store applies: lower-case letters, digits and hyphens, 1 to 40, not starting or ending in a hyphen. */
export function webhookNameProblem(raw) {
  const s = String(raw ?? '');
  if (!s) return 'Name the webhook.';
  if (!/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/.test(s)) return 'A name is 1 to 40 lower-case letters, digits and hyphens, and does not start or end with a hyphen.';
  return null;
}
/** The webhook URL rule (`normaliseWebhookUrl`): https, a public host name, no credentials or fragment, at most 500. */
export function webhookUrlProblem(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return 'Give the https URL the release is sent to.';
  if (s.length > 500) return 'A URL is at most 500 characters.';
  let u;
  try { u = new URL(s); } catch { return 'That is not a URL.'; }
  if (u.protocol !== 'https:') return 'A webhook URL is https.';
  if (u.username || u.password || u.hash) return 'A webhook URL carries no credentials and no #fragment.';
  const host = u.hostname.toLowerCase();
  if (!host.includes('.') || host.startsWith('[') || /^[0-9.]+$/.test(host)) return 'A webhook URL names a public host, not an address.';
  return null;
}
/** The seq a register or disable names for a webhook name: the latest one's, or 0 for a new name. */
export const webhookSeqFor = (webhooks, name) => Number((Array.isArray(webhooks) ? webhooks : []).find((w) => w.name === name)?.seq ?? 0);
export const activeWebhooks = (webhooks) => (Array.isArray(webhooks) ? webhooks : []).filter((w) => w.active);

/** The site origin rule (`normaliseSiteOrigin`): https and a host name, an optional port (not 443), nothing after. */
export function originProblem(raw) {
  const s = String(raw ?? '').trim().toLowerCase().replace(/\/$/, '');
  if (!s) return 'Give the origin, for example https://www.example.com.';
  const label = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
  const m = new RegExp(`^https://(${label}(?:\\.${label})+)(?::([0-9]{1,5}))?$`).exec(s);
  const bad = 'An origin is https:// and a host name, with an optional port and nothing after it.';
  if (!m || s.length > 270 || m[1].length > 253 || /^[0-9.]+$/.test(m[1])) return bad;
  if (m[2] !== undefined) {
    const port = Number(m[2]);
    if (port < 1 || port > 65535 || port === 443 || m[2].startsWith('0')) return bad;
  }
  return null;
}
/** The origin as the store keeps it: trimmed, lower-case, without a trailing slash. */
export const normalOrigin = (raw) => String(raw ?? '').trim().toLowerCase().replace(/\/$/, '');
