/**
 * D9830 (#9830, canvas Email Draft Delete, D9099-p2) — deleting a saved draft
 * and every version of it. Pure readings, no React:
 *
 *   · `draftGroups`   the conversation's drafts as whole drafts: every version
 *                     with the same `family_uid`, which the Worker records once
 *                     (part 2). A version with none stands alone, `known: false`:
 *                     which draft it belongs to is never guessed.
 *   · `wholeDraft`    that draft with every version the Worker names now, read
 *                     again before anything is deleted.
 *   · `sentOf`        whether a draft was sent, read from the sent log's rows
 *                     (`draft_uid`). While that read is pending, failed, only
 *                     partly loaded or unconfirmed, the answer says so; it is
 *                     never "not sent" (EM13A).
 *   · `confirmOf`     the confirm's words: what goes, what stays (each line only
 *                     when recorded) and "This cannot be undone." (EM12).
 *   · `removeVersions` one `DELETE /api/mail/drafts/:uid` per version, one
 *                     after another. A 404 `not_found` means the version is
 *                     already gone and counts as done; only the others are
 *                     tried again (Q3 A).
 *   · `deleteOutcome` deleted, already deleted, part deleted or failed.
 *   · `sentProposal`  Eadwyn's rule-based proposal: a draft already sent may be
 *                     deleted. It never deletes; Accept opens the confirm.
 */
import { aiTokens, day, draftName, draftRowText } from './emailModel.js';

const list = (v) => (Array.isArray(v) ? v : []);
const stamp = (d) => String(d?.created_at ?? '');

/**
 * The drafts as whole drafts, newest first. Each is
 * `{ key, versions: [draft…] oldest first, uids, tip, count, written, edited, editedAt, cost, subject, body, to }`;
 * `tip` is the newest version, the one a row shows and Open opens. The list is newest first, so versions written in
 * the same second keep the Worker's order. `known` is false for a version whose draft is not recorded; it is only
 * ever deleted by itself. `numbered` is true when the first version is here, so "version 2" means the second written.
 */
export function draftGroups(drafts) {
  const all = list(drafts).filter((d) => d && d.uid);
  const groups = new Map();
  for (const d of [...all].reverse()) {
    const key = d.family_uid || `version:${d.uid}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(d);
  }
  return [...groups.entries()].map(([key, versions]) => {
    versions.sort((a, b) => stamp(a).localeCompare(stamp(b)));
    const tip = versions[versions.length - 1];
    const edits = versions.map((v) => v.edit).filter(Boolean);
    const editedAt = edits.map((e) => day(e.at)).filter(Boolean).sort().pop() ?? null;
    const charged = versions.map((v) => v?.cost?.charged_microusd).filter((c) => c != null && Number.isFinite(Number(c)));
    const text = draftRowText(tip);
    return {
      key, known: Boolean(tip.family_uid), numbered: versions[0].uid === tip.family_uid, versions, uids: versions.map((v) => v.uid), tip, count: versions.length,
      written: day(versions[0].created_at), edited: edits.length > 0, editedAt,
      // The cost is known only for the versions that recorded one; `missing` says how many did not.
      cost: charged.length ? { micro: charged.reduce((a, c) => a + Number(c), 0), missing: versions.length - charged.length } : null,
      subject: text.subject, body: text.body, to: tip.edit?.to?.trim() || null,
      sources: versions.some((v) => list(v.sources).length > 0),
      person: tip.person, name: draftName(tip),
    };
  }).sort((a, b) => stamp(b.tip).localeCompare(stamp(a.tip)));
}

/** The draft one version belongs to. */
export const groupWith = (drafts, uid) => draftGroups(drafts).find((g) => g.uids.includes(uid)) ?? null;

/**
 * Every version of `group` as the Worker names them now (`GET /mail/drafts/:uid/family`), oldest first. A version
 * deleted in another tab answers 404, so the next one known is asked. Returns
 * `{ state: 'ready', group }`, `{ state: 'gone' }` when none is left, or `{ state: 'refused', line }`: a read that
 * failed, another draft's answer, or more versions than one read names. Refused deletes nothing.
 */
export async function wholeDraft(api, group) {
  for (const uid of [...group.uids].reverse()) {
    let r;
    try { r = await api.draftFamily(uid); } catch (e) {
      if (isGone(e)) continue;
      return { state: 'refused', line: 'Its versions could not be read, so nothing was deleted.' };
    }
    const versions = list(r?.versions).filter((v) => v?.uid);
    if (r?.family_uid !== group.key || !versions.length) return { state: 'refused', line: 'Its versions do not match this draft, so nothing was deleted.' };
    if (r.complete !== true) return { state: 'refused', line: 'It has more versions than can be read at once, so nothing was deleted.' };
    const charged = versions.map((v) => v.cost?.charged_microusd).filter((c) => c != null && Number.isFinite(Number(c)));
    return { state: 'ready', group: {
      ...group, uids: versions.map((v) => v.uid), count: versions.length, edited: versions.some((v) => v.edited === true),
      // What the confirm showed, to compare at the press: each version and the revision of its saved edit.
      seen: versions.map((v) => `${v.uid}:${Number(v.edit_revision ?? 0)}`).join(),
      sources: versions.some((v) => v.has_sources === true),
      cost: charged.length ? { micro: charged.reduce((a, c) => a + Number(c), 0), missing: versions.length - charged.length } : null,
    } };
  }
  return { state: 'gone' };
}

const DELIVERED = (row) => !['failed', 'pending', 'uncertain'].includes(row?.status);

/**
 * Whether this draft was sent, from the sent log read for the person:
 *   reading     the read has not answered
 *   unreadable  the read failed
 *   sent        a send of one of its versions was delivered: `{ at, version }`
 *   unconfirmed a send is pending or unconfirmed: the status stays unknown
 *   unknown     no send in the pages read, but older pages are not loaded
 *   none        the whole log was read and none of its versions was sent
 */
export function sentOf(group, sentRead, sent) {
  if (!group) return { state: 'none' };
  if (sentRead === 'unreadable') return { state: 'unreadable' };
  if (sentRead !== 'ready' || !sent) return { state: 'reading' };
  const uids = new Set(group.uids);
  const rows = list(sent.items).filter((r) => r?.draft_uid && uids.has(r.draft_uid));
  const delivered = rows.filter(DELIVERED).sort((a, b) => String(b.sent_at ?? b.created_at ?? '').localeCompare(String(a.sent_at ?? a.created_at ?? '')));
  if (delivered.length) {
    const row = delivered[0];
    return { state: 'sent', at: day(row.sent_at ?? row.created_at), version: group.numbered === false ? null : group.uids.indexOf(row.draft_uid) + 1 };
  }
  if (rows.some((r) => r.status === 'pending' || r.status === 'uncertain')) return { state: 'unconfirmed' };
  const more = Number.isFinite(sent.total) && Number.isFinite(sent.page) && Number.isFinite(sent.per_page) && sent.page * sent.per_page < sent.total;
  return { state: more ? 'unknown' : 'none' };
}

/** The row's sent words; null when there is nothing to say (never sent, or still reading: the row draws a bar). */
export function sentRowLine(s) {
  switch (s?.state) {
    case 'sent': return s.at ? `Sent ${s.at}` : 'Sent · date not recorded';
    case 'unreadable': return 'Sent: unreadable';
    case 'unconfirmed': return 'Sent: unconfirmed';
    case 'unknown': return 'Sent: not known';
    default: return null;
  }
}

const versionsWord = (n) => `${n} ${n === 1 ? 'version' : 'versions'}`;

/**
 * The confirm (EM12): its title, what goes, what stays, and the closing line. `loose` is how many other versions to
 * this person do not say which draft they belong to. A version that does not say so itself is only ever deleted alone.
 * `apart` is how many versions in the composer are drafts of their own (Regenerate starts a new draft): they stay.
 */
export function confirmOf(group, sent, { loose = 0, apart = 0 } = {}) {
  const n = group?.count ?? 0;
  const alone = group?.known === false;
  const goes = alone ? `This one version${group.edited ? ', including your edits' : ''}.` : n === 1
    ? `Its one version${group?.edited ? ', including your edits' : ''}.`
    : `All ${n} versions${group?.edited ? ', including your edits' : ''}.`;
  const stays = [];
  if (alone) stays.push('Which draft it belongs to is not recorded, so any other version stays, listed on its own.');
  else if (loose) stays.push(`${loose === 1 ? 'One other version' : `${loose} other versions`} to this person ${loose === 1 ? 'does' : 'do'} not record which draft ${loose === 1 ? 'it belongs' : 'they belong'} to. ${loose === 1 ? 'It stays' : 'They stay'}, listed on ${loose === 1 ? 'its' : 'their'} own.`);
  if (apart) stays.push(apart === 1 ? 'The other version in this window is a separate draft and stays.' : `The other ${versionsWord(apart)} in this window are separate drafts and stay.`);
  const s = sent?.state;
  if (s === 'sent') stays.push(s && sent.at ? `The email you sent on ${sent.at} stays in your sent log.` : 'The email you sent stays in your sent log.');
  else if (s === 'unreadable') stays.push('Whether it was sent could not be read. Mail you sent stays in your sent log either way.');
  else if (s === 'unconfirmed') stays.push('A send from this draft is not confirmed yet. Whatever was sent stays in your sent log either way.');
  else if (s === 'unknown') stays.push('Whether it was sent is not known: older sends are not loaded. Mail you sent stays in your sent log either way.');
  else if (s === 'reading') stays.push('Still reading whether it was sent. Mail you sent stays in your sent log either way.');
  if (group?.cost) {
    const price = aiTokens(group.cost.micro);
    stays.push(group.cost.missing
      ? `The ${price} Eadwyn charged for the versions with a recorded cost is not returned.`
      : `The ${price} Eadwyn charged to write it is not returned.`);
  }
  if (group?.sources) stays.push('The records it quoted are not touched.');
  return { title: `${alone ? 'Delete this version of' : 'Delete the draft'} ${group?.subject ? `“${group.subject}”` : 'with no subject'}?`, goes, stays, last: 'This cannot be undone.' };
}

const isGone = (e) => e?.status === 404 || e?.code === 'not_found' || e?.body?.code === 'not_found';

/**
 * One remove per version, in order (oldest first), never two at once. Each
 * uid is called exactly once per attempt. Returns which were deleted now,
 * which were already gone (404) and which failed.
 */
export async function removeVersions(api, uids) {
  const deleted = []; const gone = []; const failed = [];
  for (const uid of list(uids)) {
    try { await api.remove(uid); deleted.push(uid); }
    catch (e) { (isGone(e) ? gone : failed).push(uid); }
  }
  return { deleted, gone, failed };
}

/**
 * What the confirm says after an attempt. `tally` is cumulative over the
 * attempts on one draft: `{ total, deleted: Set, gone: Set, failed: [] }`.
 */
export function deleteOutcome({ total, deleted, gone, failed, alone = false }) {
  const removed = deleted.size + gone.size;
  if (!failed.length) {
    if (!deleted.size) return { kind: 'already', title: 'Already deleted', line: 'This draft was already deleted, maybe in another tab.' };
    return { kind: 'deleted', line: alone ? 'Version deleted.' : 'Draft deleted.' };
  }
  if (!removed) return { kind: 'failed', line: 'Nothing was deleted.' };
  return { kind: 'partial', line: `${removed} of ${total} versions deleted. ${failed.length} could not be deleted. The draft stays listed with the ${failed.length === 1 ? 'version' : 'versions'} left.` };
}

/** Merge one attempt into the tally; `failed` is replaced, as only the outstanding ones were tried. */
export function tallyOf(prev, total, attempt) {
  const deleted = new Set(prev?.deleted ?? []); const gone = new Set(prev?.gone ?? []);
  attempt.deleted.forEach((u) => deleted.add(u)); attempt.gone.forEach((u) => gone.add(u));
  return { total, deleted, gone, failed: [...attempt.failed] };
}

/**
 * Eadwyn's proposal (a rule, no model run): the drafts to this person whose
 * send is delivered. An unconfirmed, unknown or unreadable status proposes
 * nothing. Null when there is none.
 */
export function sentProposal(groups, sentRead, sent) {
  const done = list(groups).filter((g) => g.known).map((g) => ({ group: g, sent: sentOf(g, sentRead, sent) })).filter((x) => x.sent.state === 'sent');
  if (!done.length) return null;
  const first = done[0];
  const which = `${first.sent.version ? `version ${first.sent.version}` : 'a version'} of “${first.group.subject || 'a draft with no subject'}”`;
  return {
    items: done,
    q: done.length === 1
      ? `You sent ${which}${first.sent.at ? ` on ${first.sent.at}` : ''}. Delete the draft?`
      : `You sent ${done.length} of your drafts to this person. Delete them?`,
    why: done.length === 1
      ? `From your sent log: ${which} was sent${first.sent.at ? ` ${first.sent.at}` : ''}.`
      : 'From your sent log: each listed draft has a delivered send.',
    foot: 'Accept opens the confirm. Eadwyn never deletes anything itself.',
  };
}

export { versionsWord };
