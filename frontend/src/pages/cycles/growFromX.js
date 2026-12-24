/**
 * D8817 (#8817, part 3b of #2403) — the words for a Grow module's "From X"
 * part, from the module read's `parts.from_x` (D8815;
 * `cloudflare-worker/src/services/x/growFeeds.ts`). Pure, so
 * `frontend/test/grow_from_x_8817.test.mjs` holds each rule.
 *
 * Who may act is the read's to say (`can_sync`, `can_delete`); this never works
 * it out from a role. A figure X did not give is "Not recorded" with the read's
 * reason, never 0; a recorded 0 stays 0. Months are computed from posts and
 * snapshots, so a month has no Delete. "To date" is the month of the latest
 * sync, so nothing here reads a clock. No total mixes X with revenue.
 */
import { count, monthLabel } from './growFromTiktok';

export { count };

export const CONNECT_HREF = '/account/connectors/x';
/** The posts the part lists before "Show all" (board X1·A). */
export const POSTS_FIRST = 5;
export const NOT_COUNTED = 'Not counted in MRR, KPIs or the ledger.';
export const ENGAGEMENT_NOTE = 'Computed: likes + reposts + replies + quotes + bookmarks.';
export const POST_FIGURES = Object.freeze([
  ['impressions', 'Impressions'], ['likes', 'Likes'], ['reposts', 'Reposts'], ['replies', 'Replies'],
  ['quotes', 'Quotes'], ['bookmarks', 'Bookmarks'], ['engagement', 'Engagement'],
]);

const list = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);
const whole = (v) => (Number.isSafeInteger(v) ? v : null);
const text = (v) => (typeof v === 'string' && v.trim() ? v : null);
const day = (v) => (/^\d{4}-\d{2}-\d{2}/.test(String(v || '')) ? String(v).slice(0, 10) : null);

/** "From X, as of 2026-12-14", as the Worker writes it; null with no date. */
export function fromX(asOf) {
  return day(asOf) ? `From X, as of ${day(asOf)}` : null;
}

/** A post on X, built from its id alone: the read carries no handle (D8816, owner question drawn as A). */
export function postHref(postId) {
  return /^\d{1,25}$/.test(String(postId ?? '')) ? `https://x.com/i/web/status/${postId}` : null;
}

/** A figure with X's reason: `partial` is the sentence under a total that leaves posts out. */
function figure(f, missing) {
  const n = whole(f?.count);
  return { n, text: count(n), recorded: n != null, reason: n == null ? text(f?.reason) || missing : null, partial: n == null ? null : text(f?.reason) };
}

function followersOf(part) {
  const f = list(part.figures).find((x) => x.key === 'followers') || {};
  const delta = whole(f.change?.delta);
  const since = day(f.change?.since);
  return {
    ...figure(f, 'Not recorded: X gave no follower count'),
    id: whole(part.snapshot_id), on: day(f.period),
    change: delta == null || !since ? null : delta === 0 ? `No change since ${since}` : `${delta > 0 ? '+' : '−'}${count(Math.abs(delta))} since ${since}`,
  };
}

function monthOf(m, toDate) {
  const missing = 'Not recorded';
  const cells = {
    followers: { ...figure(m.followers, missing), on: day(m.followers?.as_of) },
    posts: figure(m.posts, missing), impressions: figure(m.impressions, missing), engagement: figure(m.engagement, missing),
  };
  return { period: m.period, label: monthLabel(m.period), toDate: m.period === toDate, ...cells,
    // Sentences that sit in their own row under the line they explain.
    notes: [cells.impressions.partial, cells.engagement.partial].filter(Boolean) };
}

function postOf(p) {
  const reasons = p.reasons && typeof p.reasons === 'object' ? p.reasons : {};
  const cells = Object.fromEntries(POST_FIGURES.map(([k]) => {
    const n = whole(p[k]);
    return [k, { n, text: count(n), recorded: n != null, reason: n == null ? text(reasons[k]) || 'Not recorded: X gave no figure for this post' : null }];
  }));
  const none = POST_FIGURES.every(([k]) => !cells[k].recorded);
  return { id: whole(p.id), posted: day(p.posted_on), label: day(p.posted_on) || 'Date not recorded', href: postHref(p.post_id), source: fromX(p.as_of), ...cells,
    // One sentence for the row: every figure missing, or the part of the engagement X left out.
    none: none ? cells.impressions.reason : null, note: !none && !cells.engagement.recorded ? cells.engagement.reason : null };
}

/** The part, cleaned to what the page draws. `empty` is true when there is nothing to draw at all. */
export function xView(part, slug) {
  if (!part || typeof part !== 'object') return { state: 'none', empty: true };
  // Outside the team: the sentence only, whatever else came with it.
  if (part.state === 'team_only') return { empty: false, state: 'team_only', canSync: false, canDelete: false, reason: text(part.reason) || 'From the founder’s X: only the venture’s team sees these figures.' };
  if (part.state === 'unreadable') return { empty: false, state: 'unreadable', canSync: false, canDelete: false, reason: text(part.reason) || 'Unreadable: the X figures could not be read' };
  const link = part.link && typeof part.link === 'object' ? part.link : null;
  const common = {
    empty: false, canSync: part.can_sync === true, canDelete: part.can_delete === true, note: text(part.note),
    linked: Boolean(link), servedBy: text(link?.served_by?.name), connected: link?.connected === true,
    partlySynced: link?.partly_synced === true, disconnected: link ? link.connected === false : false,
  };
  if (part.state === 'not_linked') return { ...common, state: 'not_linked', reason: text(part.reason) || 'Not recorded: no X account serves this venture yet.', connectHref: CONNECT_HREF };
  if (part.state === 'not_recorded') return { ...common, state: 'not_recorded', reason: text(part.reason) || 'Not recorded: X has not been synced for this venture yet.' };
  if (part.state !== 'ok') return { state: 'none', empty: true };
  const toDate = day(part.as_of)?.slice(0, 7) ?? null;
  return {
    ...common, state: 'ok', source: fromX(part.as_of), followers: followersOf(part),
    months: list(part.months).filter((m) => /^\d{4}-\d{2}$/.test(String(m.period || ''))).map((m) => monthOf(m, toDate)),
    posts: slug === 'distribution' ? list(part.posts).map(postOf).filter((p) => p.id != null) : [],
  };
}

const plural = (n, one, many) => `${count(n)} ${n === 1 ? one : many}`;

/** What a sync did (S14): its counts, then the month's X reads when the Worker gave them. */
export function syncResult(answer) {
  const c = answer?.counts && typeof answer.counts === 'object' ? answer.counts : null;
  const r = answer?.reads && typeof answer.reads === 'object' ? answer.reads : null;
  const partial = c?.partial === true || c?.outcome === 'Partly synced';
  const kept = whole(c?.kept_deleted) ? `, ${count(c.kept_deleted)} kept deleted` : '';
  return {
    partial,
    sentence: c ? `Synced: ${plural(whole(c.snapshots) ?? 0, 'snapshot', 'snapshots')}, ${plural(whole(c.posts) ?? 0, 'post', 'posts')}${kept}` : 'Synced from X.',
    why: !partial ? null : c?.capped === true ? 'This month’s X reads ran out before the end. Sync again next month.' : 'X stopped before the end. Sync again to finish.',
    reads: whole(r?.used) != null && whole(r?.cap) != null ? `X reads this month: ${count(r.used)} of ${count(r.cap)}` : null,
  };
}

const LINKS = {
  sign_in_again: 'Reconnect X', x_not_connected: 'Connect X', company_not_enabled: 'Open the X connector page',
};
/** A refused sync (S1, S4, S13, S15, S16): the Worker's sentence, and the one link that helps. */
export function syncFailure(e) {
  const code = text(e?.code);
  const waits = code === 'rate_limited' || code === 'x_busy' || code === 'x_monthly_cap_reached';
  return { code, tone: waits ? 'wait' : 'refused', sentence: text(e?.message) || 'X could not be read. Nothing changed; try again.', link: LINKS[code] ? { href: CONNECT_HREF, label: LINKS[code] } : null };
}
