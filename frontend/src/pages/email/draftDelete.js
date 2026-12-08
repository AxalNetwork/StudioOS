/**
 * D9830 (#9830, canvas Email Draft Delete, D9099-p2) — deleting a saved draft
 * and every version of it. Pure readings, no React:
 *
 *   · `draftGroups`   the conversation's drafts as whole drafts: every version
 *                     joined by `parent_uid` to its oldest ancestor in the list.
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

/** The oldest ancestor of `d` that is in the list. A parent loop ends. */
function rootOf(byUid, d) {
  const seen = new Set([d.uid]);
  let at = d;
  for (let p = byUid.get(at.parent_uid); p && !seen.has(p.uid); p = byUid.get(at.parent_uid)) { seen.add(p.uid); at = p; }
  return at;
}

/**
 * The drafts as whole drafts, newest first. Each is
 * `{ key, versions: [draft…] oldest first, uids, tip, count, written, edited, editedAt, cost, subject, body, to }`;
 * `tip` is the newest version, the one a row shows and Open opens.
 */
export function draftGroups(drafts) {
  const all = list(drafts).filter((d) => d && d.uid);
  const byUid = new Map(all.map((d) => [d.uid, d]));
  const groups = new Map();
  for (const d of all) {
    const root = rootOf(byUid, d);
    if (!groups.has(root.uid)) groups.set(root.uid, []);
    groups.get(root.uid).push(d);
  }
  return [...groups.entries()].map(([key, versions]) => {
    versions.sort((a, b) => stamp(a).localeCompare(stamp(b)));
    const tip = versions[versions.length - 1];
    const edits = versions.map((v) => v.edit).filter(Boolean);
    const editedAt = edits.map((e) => day(e.at)).filter(Boolean).sort().pop() ?? null;
    const charged = versions.map((v) => v?.cost?.charged_microusd).filter((c) => c != null && Number.isFinite(Number(c)));
    const text = draftRowText(tip);
    return {
      key, versions, uids: versions.map((v) => v.uid), tip, count: versions.length,
      written: day(versions[0].created_at), edited: edits.length > 0, editedAt,
      // The cost is known only for the versions that recorded one; `missing` says how many did not.
      cost: charged.length ? { micro: charged.reduce((a, c) => a + Number(c), 0), missing: versions.length - charged.length } : null,
      subject: text.subject, body: text.body, to: tip.edit?.to?.trim() || null,
      sources: versions.some((v) => list(v.sources).length > 0),
      person: tip.person, name: draftName(tip),
    };
  }).sort((a, b) => stamp(b.tip).localeCompare(stamp(a.tip)));
}

/** The group a version belongs to, joined with versions the composer made that the list has not read yet. */
export function groupWith(drafts, uids) {
  const want = new Set(list(uids));
  const groups = draftGroups(drafts);
  const found = groups.find((g) => g.uids.some((u) => want.has(u)));
  if (!found) return null;
  const extra = [...want].filter((u) => !found.uids.includes(u));
  return extra.length ? { ...found, uids: [...found.uids, ...extra], count: found.count + extra.length } : found;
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
    return { state: 'sent', at: day(row.sent_at ?? row.created_at), version: group.uids.indexOf(row.draft_uid) + 1 };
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

/** The confirm (EM12): its title, what goes, what stays, and the closing line. */
export function confirmOf(group, sent) {
  const n = group?.count ?? 0;
  const goes = n === 1
    ? `Its one version${group?.edited ? ', including your edits' : ''}.`
    : `All ${n} versions${group?.edited ? ', including your edits' : ''}.`;
  const stays = [];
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
  return { title: `Delete the draft ${group?.subject ? `“${group.subject}”` : 'with no subject'}?`, goes, stays, last: 'This cannot be undone.' };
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
export function deleteOutcome({ total, deleted, gone, failed }) {
  const removed = deleted.size + gone.size;
  if (!failed.length) {
    if (!deleted.size) return { kind: 'already', title: 'Already deleted', line: 'This draft was already deleted, maybe in another tab.' };
    return { kind: 'deleted', line: 'Draft deleted.' };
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
  const done = list(groups).map((g) => ({ group: g, sent: sentOf(g, sentRead, sent) })).filter((x) => x.sent.state === 'sent');
  if (!done.length) return null;
  const first = done[0];
  const which = `version ${first.sent.version} of “${first.group.subject || 'a draft with no subject'}”`;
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
