/**
 * D4537 part 2 (#4537; canvas D4956-p1, SK-26 to SK-33) — restoring a published version of a From Axal skill
 * as its draft, and the skill's lifecycle history. Pure: what each row of the Published versions table says,
 * what the reason field allows, what each refusal of `POST /api/admin/ai-agents/skills/:uid/restore` says, and
 * each row of `GET /:uid` `timeline` in words.
 *
 * A restore copies a version into the draft. It publishes nothing and moves no agent: the draft then goes
 * through the existing review, evals and Publish gate, and ships as the next version.
 */
import { NOT_RECORDED } from './aiAgentsModel.js';
import { REASON_MAX, REASON_MIN } from './refusals.js';

export { REASON_MAX, REASON_MIN };

export const RESTORE_RULE = 'Restoring copies a version into the draft. It publishes nothing and moves no agent.';

const name = (p) => (p && typeof p.name === 'string' && p.name.trim() ? p.name : null);
const intOr = (n) => (Number.isInteger(n) ? n : null);

/**
 * Whether the draft holds edits that were never published. True or false only when the current version's
 * definition hash was recorded; null (say nothing) when it was not, since only the server can tell then
 * (it answers `draft_has_changes`).
 */
export function unpublishedEdits(skill, versions) {
  const current = (versions ?? []).find((v) => v.version === skill?.version);
  const recorded = current?.evidence?.definition_hash;
  if (!recorded || !skill?.draft_hash) return null;
  return recorded !== skill.draft_hash;
}

/** When the draft was last edited, as the Worker's UTC time to the minute; null when it was not sent. */
export function editedAt(skill) {
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})/.exec(skill?.updated_at ?? '');
  return m ? `${m[1]} ${m[2]} UTC` : null;
}

/** Who last edited the draft and when; whichever half is missing is said, never guessed. */
export function lastEdit(skill) {
  const who = name(skill?.updated_by);
  const at = editedAt(skill);
  if (who) return at ? `${who} last edited it on ${at}.` : `${who} last edited it. When is not recorded.`;
  return at ? `It was last edited on ${at}. Who edited it is not recorded.` : 'Who last edited it, and when, is not recorded.';
}

/** The publish record mark: recorded, not in the audit log, or the log could not be read (null). */
export function publishRecord(audited) {
  if (audited === true) return { kind: 'ok', text: 'Publish recorded' };
  if (audited === false) return { kind: 'missing', text: 'Not recorded in the audit log' };
  return { kind: 'unreadable', text: 'Unavailable · the audit log couldn’t be read' };
}

/**
 * One row of the Published versions table, newest first. `pins` is the `GET /:uid/pins` answer, `'error'` when
 * that read failed and null while it loads: an unread count is never 0.
 */
export function versionRows(skill, versions, pins) {
  const counts = new Map((Array.isArray(pins?.versions) ? pins.versions : []).map((v) => [v.version, Number(v.agents)]));
  const retired = skill?.status === 'retired';
  return [...(versions ?? [])].sort((a, b) => b.version - a.version).map((v) => {
    const e = v.evidence;
    const bar = e?.bar && Number.isFinite(e.bar.pass) && Number.isFinite(e.bar.total) ? `${e.bar.pass} of ${e.bar.total}` : null;
    let agents;
    if (pins === 'error') agents = { state: 'unreadable' };
    else if (!pins) agents = { state: 'loading' };
    else agents = counts.has(v.version) && Number.isFinite(counts.get(v.version)) ? { state: 'value', value: counts.get(v.version) } : { state: 'unrecorded' };
    const holds = !!(e?.definition_hash && skill?.draft_hash && e.definition_hash === skill.draft_hash);
    return {
      version: v.version,
      current: v.version === skill?.version,
      published: v.published_at || null,
      by: name(v.by),
      note: typeof v.release_note === 'string' && v.release_note.trim() ? v.release_note : null,
      approvedBy: name(e?.review?.reviewer),
      runs: bar,
      agents,
      record: publishRecord(v.publish_audited),
      holds,
      // Q1 (A): every row restores, the current one too. A retired skill restores nothing.
      canRestore: !retired && !holds,
    };
  });
}

/** The reason field: its length after the Worker's own whitespace rule, and whether it fits. */
export function reasonState(text) {
  const n = String(text ?? '').replace(/\s+/g, ' ').trim().length;
  const hint = n === 0 ? `At least ${REASON_MIN} characters` : n < REASON_MIN ? `${REASON_MIN - n} more to go` : n > REASON_MAX ? `${n - REASON_MAX} too many` : 'Enough';
  return { length: n, fits: n >= REASON_MIN && n <= REASON_MAX, hint };
}

export const RESTORE_REASON_ERROR = `Say why, in ${REASON_MIN} to ${REASON_MAX} characters.`;

/**
 * SK-30 — one refusal per code. `next` is what the card offers: reload the skill, edit the draft by hand, or
 * nothing. `field` marks the reason field rather than drawing a card.
 */
export function restoreRefusal(code, data, fromVersion) {
  const v = Number.isInteger(fromVersion) ? `v${fromVersion}` : 'This version';
  switch (code) {
    case 'already_restored': return { code, status: 409, text: `The draft already holds ${v}’s definition.`, detail: 'Nothing changed.', next: null };
    case 'retired': return { code, status: 409, text: 'A retired skill is not restored. Its replacement carries on.', detail: 'Reload the skill to see its replacement.', next: 'reload' };
    case 'reason_required': return { code, status: 400, text: RESTORE_REASON_ERROR, detail: null, next: null, field: true };
    case 'version_unknown': return { code, status: 400, text: 'Restore a version this skill published.', detail: 'The list was out of date. Reload to read the versions again.', next: 'reload' };
    case 'not_found': return { code, status: 404, text: 'There is no such Axal skill.', detail: null, next: null };
    case 'forbidden': return { code, status: 403, text: 'Only a Super Admin can do this.', detail: null, next: null };
    case 'tool_not_read_only': return {
      code, status: 400,
      text: `${v} cannot be the draft as it was: ${typeof data?.tool === 'string' ? data.tool : 'one of its tools'} can change records, and skills may only request read-only tools.`,
      detail: 'The draft is untouched. Edit the draft by hand instead.', next: 'edit',
    };
    default:
      // Any other checkDraft code (tag_unknown, role_unknown, …): the Worker's own sentence, the draft untouched.
      return { code: code || null, status: 400, text: typeof data?.message === 'string' && data.message ? data.message : `${v} cannot be the draft as it was.`, detail: 'The draft is untouched. Edit the draft by hand instead.', next: code ? 'edit' : null };
  }
}

/** SK-29 — the restore's answer in words: the toast, and the discarded line when edits were thrown away. */
export function restoredLines(answer) {
  const from = intOr(answer?.from_version);
  const next = intOr(answer?.next_version);
  return {
    toast: `Restored ${from != null ? `v${from}` : 'the version'} as the draft. It ships as ${next != null ? `v${next}` : 'the next version'} after review and evals.`,
    discarded: answer?.discarded === true ? 'Your unpublished edits were discarded and kept in the audit log.' : null,
  };
}

/**
 * The "Restored from vK" line after a reload: the newest restore in the timeline, only when no publish came
 * after it (a later publish shipped it). Null when nothing says so.
 */
export function restoredFrom(timeline) {
  const rows = Array.isArray(timeline?.rows) ? timeline.rows : [];
  for (const r of rows) {
    if (r.kind === 'publish') return null;
    if (r.kind === 'draft_restore') {
      const who = name(r.actor) ?? NOT_RECORDED;
      const k = intOr(r.source_version);
      return `Restored from ${k != null ? `v${k}` : 'a version'} by ${who} on ${r.at || NOT_RECORDED}${r.reason ? `: “${r.reason}”` : ''}`;
    }
  }
  return null;
}

const KIND_WORDS = { publish: 'Publishes', review: 'Reviews', draft_restore: 'Draft restores', retirement: 'Retirement' };
const DECISION = { approved: 'Approved', changes_requested: 'Changes requested', withdrawn: 'Withdrawn' };

/** One timeline row in words: a title and its lines. Newest first, as the server sends them. */
export function timelineRow(r) {
  const who = name(r?.actor) ?? NOT_RECORDED;
  switch (r?.kind) {
    case 'publish':
      return { title: `Published v${r.version}`, by: who, at: r.at || NOT_RECORDED, lines: [r.release_note ? `Release note: ${r.release_note}` : 'Release note: Not recorded'] };
    case 'review':
      return {
        title: `Review ${(DECISION[r.decision] ?? 'decided').toLowerCase()}${Number.isInteger(r.version) ? ` · v${r.version}` : ''}`, by: who, at: r.at || NOT_RECORDED,
        lines: [`Asked by ${name(r.requested_by) ?? NOT_RECORDED} of ${name(r.reviewer) ?? NOT_RECORDED}`, ...(r.comment ? [`Comment: ${r.comment}`] : [])],
      };
    case 'draft_restore':
      return {
        title: `Draft restored from ${Number.isInteger(r.source_version) ? `v${r.source_version}` : 'a version'}`, by: who, at: r.at || NOT_RECORDED,
        lines: [`Reason: ${r.reason || NOT_RECORDED}`, ...(r.discarded_draft ? ['Unpublished edits were discarded and kept in the audit log.'] : [])],
      };
    case 'retirement':
      return {
        title: 'Retired', by: who, at: r.at || NOT_RECORDED,
        lines: [`Reason: ${r.reason || NOT_RECORDED}`, `Replaced by ${name(r.replacement) ?? NOT_RECORDED}`, `${r.pinned_agents} agents were pinned when it was retired`],
      };
    default:
      return { title: 'Not recorded', by: who, at: r?.at || NOT_RECORDED, lines: [] };
  }
}

/** The history's own state: what could not be read is said by kind, never left out silently. */
export function timelineNotes(timeline) {
  if (!timeline || !Array.isArray(timeline.rows)) return { unreadable: true, notes: [] };
  const notes = [];
  const kinds = Array.isArray(timeline.unreadable) ? timeline.unreadable : [];
  if (kinds.length) notes.push(`${kinds.map((k) => KIND_WORDS[k] ?? k).join(', ')} couldn’t be read, so the history may be missing them.`);
  if (timeline.truncated) notes.push('Only the newest entries are shown.');
  return { unreadable: false, notes };
}

/** A reason as the Worker stores it: one space between words. */
const plain = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();

/** SK-27, owner Q2 (A): Eadwyn's words are not a reason until the person changes them. */
export function stillSuggested(reason, suggestions) {
  const mine = plain(reason);
  return !!mine && (suggestions ?? []).some((s) => plain(s) === mine);
}

/** Whether a proposal was made on the draft the page shows now; false when either hash is missing. */
export const proposalIsCurrent = (answer, skill) => !!skill?.draft_hash && answer?.basis?.draft_hash === skill.draft_hash;

/** Which versions the proposal read, in words: "Read the draft, v3, v2 and v1." */
export function readLine(basis) {
  const parts = ['the draft', ...(Array.isArray(basis?.versions) ? basis.versions : []).map((v) => `v${v}`)];
  return `Read ${parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0]}.`;
}
