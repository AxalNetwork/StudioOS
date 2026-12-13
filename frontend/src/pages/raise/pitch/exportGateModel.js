/**
 * D8772 (#8772) part 3 — the preflight gate inside Export (PTF05 to PTF07), pure:
 *
 *   - `scopeLine`: what the dialog's check read, a saved version, never the draft
 *     ("Checked: v7 · the saved version Export sends");
 *   - `confirmWords`: the confirmation that replaces "Export anyway", a checkbox
 *     ("Export v7 with these 3 warnings") with what the history keeps of it, and
 *     why Export waits ("Export PDF waits for the confirmation above.");
 *   - `findingKey` and `draftSummary`: a finding named by its card's uid, block,
 *     check and headline, so a finding of the saved version and one of the draft
 *     can be compared although hidden cards number the export's slides apart;
 *   - `draftDiffers`: the note under the gate when the draft has unsaved edits on
 *     the version being exported ("Your draft differs from v7. It has fixed 1
 *     finding v7 still has (Slide 3 · Metric · MRR $34.2k) and has 1 blocker v7
 *     doesn't have (Slide 5 · Title). Save version to export your draft.");
 *   - `inDraft` and `showInDraftLabel`: "Show in your draft", offered on a row
 *     only when its card is in the draft;
 *   - `confirmedIds` and `confirmedLine`: the warnings' ids the export sends for
 *     its ledger row (`deck_exports.warnings_confirmed`, migration 202611271712),
 *     and the history's "Exported with 3 warnings confirmed".
 * It reads `preflightUiModel.js`'s rows and gates and never changes them.
 */
import { cardUid } from './editorModel.js';
import { SEVERITY } from './preflightModel.js';

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const vName = (version) => (version != null ? `v${version}` : 'this version');
const list = (wheres) => `${wheres.slice(0, 3).join(', ')}${wheres.length > 3 ? ` and ${wheres.length - 3} more` : ''}`;

/** PTF05: what Export's own check read. */
export const scopeLine = (version) => `Checked: ${vName(version)} · the saved version Export sends`;

/**
 * PTF05: the confirmation, by the version and the count of warnings. `record` is what the
 * ledger keeps of it, which is true once the export carries `confirmed` (part 3's column).
 */
export function confirmWords(version, count, button) {
  const n = Number(count) || 0;
  return {
    label: `Export ${vName(version)} with ${n === 1 ? 'this warning' : `these ${n} warnings`}`,
    record: `The export history records the version, the format, the file’s fingerprint and the ${n === 1 ? 'warning' : `${n} warnings`} you confirmed.`,
    waits: `${button || 'Export'} waits for the confirmation above.`,
    done: `Exporting ${vName(version)} with ${n === 1 ? 'the warning' : `the ${n} warnings`} above confirmed.`,
  };
}

/** A finding by what it is about, the same in the saved version's check and the draft's. */
export function findingKey(row, slides) {
  if (!row) return null;
  const card = Array.isArray(slides) && Number.isInteger(row.card) ? slides[row.card] : null;
  const where = cardUid(card) ?? (Number.isInteger(row.card) ? `#${row.card}` : '-');
  return `${where}|${row.block ?? '-'}|${row.check ?? '-'}|${row.headline ?? ''}`;
}

/**
 * The editor's draft, as Export reads it: which version it was edited from, whether it has
 * unsaved edits, the uids of its cards, and (when its check is current) its findings by key.
 * `groups` is the draft check's `groupsOf()`, or null when it has not run on this draft.
 */
export function draftSummary({ deck, cards, dirty, groups }) {
  const slides = Array.isArray(cards) ? cards : [];
  return {
    deckId: deck?.id ?? null,
    version: deck?.version ?? null,
    dirty: Boolean(dirty),
    uids: slides.map(cardUid).filter(Boolean),
    findings: groups ? [...(groups.fix || []), ...(groups.look || [])].map((r) => ({ key: findingKey(r, slides), severity: r.severity, where: r.where })) : null,
  };
}

/**
 * PTF05's note: with unsaved edits on the version being exported, how the draft differs from it.
 * Null with no edits, without a draft, or for another version than the draft's.
 * `rows` are the export gate's findings (to fix and worth a look); `slides` the export's cards.
 */
export function draftDiffers({ draft, version, rows, slides }) {
  if (!draft || !draft.dirty || version?.id == null || String(draft.deckId) !== String(version.id)) return null;
  const v = vName(version.version);
  const tail = 'Save version to export your draft.';
  if (!Array.isArray(draft.findings) || !Array.isArray(rows)) {
    return `Your draft differs from ${v}: its unsaved edits are not in this export and were not checked here. ${tail}`;
  }
  const inDraft = new Set(draft.findings.map((f) => f.key));
  const inVersion = new Set(rows.map((r) => findingKey(r, slides)));
  const fixed = rows.filter((r) => !inDraft.has(findingKey(r, slides))).map((r) => r.where);
  const added = draft.findings.filter((f) => f.severity === SEVERITY.blocking && !inVersion.has(f.key)).map((f) => f.where);
  const parts = [];
  if (fixed.length) parts.push(`has fixed ${plural(fixed.length, 'finding', 'findings')} ${v} still has (${list(fixed)})`);
  if (added.length) parts.push(`has ${plural(added.length, 'blocker', 'blockers')} ${v} doesn’t have (${list(added)})`);
  if (!parts.length) return `Your draft differs from ${v}, with the same findings. ${tail}`;
  return `Your draft differs from ${v}. It ${parts.join(' and ')}. ${tail}`;
}

/** "Show in your draft" is offered only for a finding whose card the draft still has. */
export function inDraft(draft, row, slides) {
  if (!draft || !row || !Number.isInteger(row.card)) return false;
  const uid = cardUid(Array.isArray(slides) ? slides[row.card] : null);
  return Boolean(uid) && Array.isArray(draft.uids) && draft.uids.includes(uid);
}

/** "Show metric MRR $34.2k in your draft": the row's own name, where the draft puts it. */
export const showInDraftLabel = (row) => String(row?.showLabel || 'Show this element').replace(/ on slide \d+$/, '') + ' in your draft';
export const SHOW_IN_DRAFT = 'Show in your draft';

/** The warnings an export confirms, by finding id, for its ledger row; none without a confirmation. */
export function confirmedIds(gate, confirmed) {
  if (!gate?.open) return [];
  return confirmed ? (gate.look || []).map((r) => r.id).filter((id) => typeof id === 'string') : [];
}

/** The ledger's "Exported with 3 warnings confirmed", or null when the row says none or never said. */
export function confirmedLine(row) {
  const n = row?.warnings_confirmed;
  return Number.isInteger(n) && n > 0 ? `Exported with ${plural(n, 'warning', 'warnings')} confirmed` : null;
}

// ── Part 4 (PTF06, PTF07): the save dialog's check and the links still on an older version ──

/**
 * PTF06: what the save dialog says about the draft's own check (`usePreflight` on the working deck). It only reports
 * that check: a result for an earlier state of the draft is "not checked since your last edit", never a pass.
 * `clock` formats the check's time (`deckAutosave.js` `clockOf`); a time it cannot read is left out, never 00:00.
 * Returns `{ tone: 'ok' | 'warn' | 'muted', title }`.
 */
export function saveCheckSummary({ groups = null, current = false, running = null, at = null } = {}, clock = () => null) {
  if (running) return { tone: 'muted', title: `Your draft is being checked · slide ${Math.min(running.done + 1, running.total)} of ${running.total}` };
  if (!groups) return { tone: 'muted', title: 'Your draft has not been checked' };
  if (!current) return { tone: 'muted', title: 'Your draft has not been checked since your last edit' };
  const time = clock(at);
  const fix = groups.fix?.length || 0; const look = groups.look?.length || 0; const unchecked = groups.unchecked?.length || 0;
  if (!fix && !look && !unchecked) return { tone: 'ok', title: `Your draft passed every check${time ? ` at ${time}` : ''}` };
  const parts = [fix ? `${fix} to fix` : null, look ? `${look} to look at` : null, unchecked ? `${unchecked} couldn’t check` : null].filter(Boolean);
  return { tone: fix ? 'warn' : 'muted', title: `Your draft’s check${time ? ` at ${time}` : ''}: ${parts.join(' · ')}` };
}

/** PTF06's second line: the version saved is checked again when it is sent, because a version is what goes out. */
export const SAVE_RECHECK = 'Export and Share check the new version again as saved, because a version is what they send.';

/**
 * PTF06's "Repairs": the findings of the saved version's check that the draft's check no longer has, by `findingKey`.
 * Null (the row is left out) unless both checks are current: a repair is never claimed from a check that is out of
 * date or missing. `saved` and `draft` are `usePreflight` results; `savedSlides` and `draftSlides` the cards each read.
 */
export function repairsSince({ saved, draft, savedSlides, draftSlides }) {
  if (!saved?.groups || !saved.current || saved.running || !draft?.groups || !draft.current || draft.running) return null;
  const rowsOf = (g) => [...(g.fix || []), ...(g.look || [])];
  const inDraftCheck = new Set(rowsOf(draft.groups).map((r) => findingKey(r, draftSlides)));
  return rowsOf(saved.groups).filter((r) => !inDraftCheck.has(findingKey(r, savedSlides))).map((r) => r.where);
}
export const repairsLine = (wheres) => (wheres.length ? list(wheres) : 'None since the saved version’s check');

/**
 * An investor-links read (`deckV2Adapter.investorLinks`, D1565) as the live links it counts. A link is pinned to its
 * version's row (migration 463), so these are the links that send that version. `{ state: 'ok', live }`, or
 * `{ state: 'unread' }` when the read failed or is not available: never a count of 0.
 */
export function liveLinks(read) {
  if (!read || read.available !== true || !Array.isArray(read.value?.links)) return { state: 'unread' };
  return { state: 'ok', live: read.value.links.filter((l) => l?.status === 'live').length };
}

/** PTF06's "Links on v7": how many investor links stay on the saved version. Null while loading or with none. */
export function linksStayLine(version, links) {
  if (!links) return null;
  if (links.state !== 'ok') return `Investor links on ${vName(version)} could not be read.`;
  if (!links.live) return null;
  return `${plural(links.live, 'investor link stays', 'investor links stay')} on ${vName(version)} until you move them.`;
}

/** How many older versions Export reads the links of; any older ones are named as not read. */
export const OLDER_LINK_READS = 10;

/**
 * PTF07: which versions' links Export reads when the picked version is the newest saved one — the older versions,
 * newest first, at most `OLDER_LINK_READS`. Empty when the picked version is not the newest: the line is about links
 * left behind by a newer version, so it says nothing while an older one is picked.
 */
export function olderVersionsToRead(versions, picked) {
  const known = (Array.isArray(versions) ? versions : []).filter((v) => v?.id != null && Number.isFinite(Number(v.version)))
    .sort((a, b) => Number(b.version) - Number(a.version));
  if (!picked || !known.length || String(known[0].id) !== String(picked.id)) return { read: [], unread: 0 };
  const older = known.slice(1);
  return { read: older.slice(0, OLDER_LINK_READS), unread: Math.max(0, older.length - OLDER_LINK_READS) };
}

/**
 * PTF07's line under Export's check: "2 investor links still send v7. Move them in Share › Investor links."
 * `reads` is `[{ version, links }]` (from `liveLinks`), newest first; null while any is loading.
 */
export function stillSendLine(reads, unread = 0) {
  if (!Array.isArray(reads) || !reads.length || reads.some((r) => !r.links)) return null;
  const live = reads.filter((r) => r.links.state === 'ok' && r.links.live > 0);
  const failed = reads.filter((r) => r.links.state !== 'ok').map((r) => vName(r.version));
  const parts = [];
  if (live.length) {
    const total = live.reduce((n, r) => n + r.links.live, 0);
    const where = live.length === 1 ? vName(live[0].version) : `older versions (${live.map((r) => `${r.links.live} on ${vName(r.version)}`).join(', ')})`;
    parts.push(`${plural(total, 'investor link still sends', 'investor links still send')} ${where}. Move them in Share › Investor links.`);
  }
  if (failed.length) parts.push(`Investor links on ${list(failed)} could not be read.`);
  if (unread) parts.push(`Versions older than ${vName(reads[reads.length - 1].version)} were not read.`);
  return parts.length ? parts.join(' ') : null;
}
