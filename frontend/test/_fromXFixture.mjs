/** #8817: a synthetic `parts.from_x` in the shape `services/x/growFeeds.ts` serves; the unit and browser tests share it. */
export const X_POST_ID = '1860000000000000041';
export const ACCOUNT = {
  link: { served_by: { name: 'Fixture Member' }, connected: true, partly_synced: false }, can_sync: true, can_delete: true,
  engagement_note: 'Computed: likes + reposts + replies + quotes + bookmarks.',
};
const NO_FIGURE = 'Not recorded: X gave no figure for this post';
const f = (n, reason = null) => ({ count: n, reason });
const NO_POST = 'Not recorded: no post of yours this month has landed';
const months = [
  { period: '2026-12', followers: { count: 4210, as_of: '2026-12-14', reason: null }, posts: f(6), impressions: f(18400), engagement: f(512) },
  { period: '2026-11', followers: { count: 4172, as_of: '2026-11-29', reason: null }, posts: f(11), impressions: f(31900), engagement: f(884, '2 posts had no engagement from X; the total leaves them out') },
  { period: '2026-10', followers: { count: null, as_of: null, reason: 'Not recorded: no X snapshot this month' }, posts: f(9), impressions: f(22050), engagement: f(640) },
  { period: '2026-09', followers: { count: 3980, as_of: '2026-09-30', reason: null }, posts: f(null, NO_POST), impressions: f(null, NO_POST), engagement: f(null, NO_POST) },
];
const post = (id, posted_on, figures) => {
  const [impressions, likes, reposts, replies, quotes, bookmarks] = figures;
  const parts = { likes, reposts, replies, quotes, bookmarks };
  const engagement = Object.values(parts).every((v) => v != null) ? Object.values(parts).reduce((a, b) => a + b, 0) : null;
  const reasons = Object.fromEntries(Object.entries({ impressions, ...parts }).filter(([, v]) => v == null).map(([k]) => [k, NO_FIGURE]));
  if (engagement == null) reasons.engagement = 'Not recorded: X did not give every part of this post’s engagement';
  return { id, post_id: `18600000000000000${id}`, posted_on, impressions, ...parts, engagement, as_of: '2026-12-14', source: 'From X, as of 2026-12-14', reasons };
};
const base = {
  state: 'ok', ...ACCOUNT, as_of: '2026-12-14', source: 'From X, as of 2026-12-14', snapshot_id: 77, months,
  figures: [{ key: 'followers', label: 'followers', count: 4210, period: '2026-12-14', change: { since: '2026-12-07', delta: 38 }, reason: null }],
};
export const DIST = {
  ...base, note: 'Your own posts on X, reposts left out. An impression is not a visit to your site.',
  posts: [
    post(41, '2026-12-12', [4120, 88, 12, 9, 2, 14]), post(42, '2026-12-09', [3310, 61, 7, 4, 1, 9]),
    post(43, '2026-12-05', [null, null, null, null, null, null]), post(44, '2026-12-03', [2870, 40, 5, null, 0, 6]),
    post(45, '2026-12-01', [2140, 33, 3, 2, 0, 4]), post(46, '2026-11-28', [1990, 20, 1, 0, 0, 2]), post(47, '2026-11-20', [1500, 15, 1, 1, 0, 1]),
  ],
};
export const REV = { ...base, note: 'Your X audience, shown beside revenue and never as revenue.' };
