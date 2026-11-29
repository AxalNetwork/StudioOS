/**
 * #2399 / #2401 — the provider facts D5859 §5 and D5863 §5 checked against Meta's and TikTok's official pages on
 * 2026-11-29. Synthetic: no network, every date invented. Each assertion is one documented fact the client
 * constants must keep:
 *
 *  1. Meta: Page insights show at most 90 days per request with `since`/`until`. The client asks
 *     `until = last day + 1`, so every window it requests spans at most 90 days, and `WINDOW_DAYS` is at most 90.
 *  2. Meta: a daily value's `end_time` is the next day, so the value counts the day before it.
 *  3. Meta: the follower field and the three metric names.
 *  4. TikTok: the user-info fields, the video-list fields, and `max_count` at most 20.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WINDOW_DAYS, FOLLOWER_FIELD, INSIGHT_METRICS, addDays, parseInsights } from '../src/services/facebook/insights.ts';
import { windowsFor } from '../src/services/facebook/grow.ts';
import { USER_FIELDS, VIDEO_FIELDS, VIDEO_PAGE } from '../src/services/tiktok/client.ts';

const META_MAX_RANGE_DAYS = 90;
const span = (since: string, until: string) => (Date.parse(`${addDays(until, 1)}T00:00:00Z`) - Date.parse(`${since}T00:00:00Z`)) / 86_400_000;

test('Meta: every insights window requested spans at most 90 days', () => {
  assert.ok(WINDOW_DAYS <= META_MAX_RANGE_DAYS);
  for (const ctx of [
    { today: '2026-03-31', cursor: null, backfilled: false },
    { today: '2026-03-31', cursor: '2025-12-01', backfilled: false },
    { today: '2026-03-31', cursor: null, backfilled: true },
  ]) {
    const windows = windowsFor(ctx);
    assert.ok(windows.length > 0);
    for (const [since, until] of windows) assert.ok(span(since, until) <= META_MAX_RANGE_DAYS, `${since}..${until}`);
  }
});

test('Meta: a daily end_time counts the day before it', () => {
  const rows = parseInsights({ data: [{ name: INSIGHT_METRICS.views, period: 'day', values: [{ value: 7, end_time: '2026-01-02T08:00:00+0000' }] }] });
  assert.deepEqual(rows.map((r) => ({ ...r })), [{ kind: 'views', day: '2026-01-01', value: 7 }]);
});

test('Meta: the follower field and the three metric names', () => {
  assert.equal(FOLLOWER_FIELD, 'followers_count');
  assert.deepEqual({ ...INSIGHT_METRICS }, { views: 'page_media_view', viewers: 'page_total_media_view_unique', engagements: 'page_post_engagements' });
});

test('TikTok: user-info and video-list fields, and max_count within 20', () => {
  assert.deepEqual([...USER_FIELDS], ['follower_count', 'following_count', 'likes_count', 'video_count']);
  for (const f of ['id', 'create_time', 'title', 'duration', 'view_count', 'like_count', 'comment_count', 'share_count']) assert.ok((VIDEO_FIELDS as readonly string[]).includes(f), f);
  assert.ok(VIDEO_PAGE >= 1 && VIDEO_PAGE <= 20);
});
