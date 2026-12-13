-- D9808 (#9808) — "Seen by the reviewer": when a reviewing admin first read
-- the author's reply to a review comment, and who.
--
-- article_review_comments.seen_at — when a reviewing admin first opened the
--   admin review drawer (`GET /api/admin/articles/:id`, routes/admin_articles.ts)
--   after this reply was written. Set only on an author reply (a row with
--   `parent_id` set whose `author_id` is the article's author), only by an
--   admin who has written a comment on the article, and only once: the first
--   stamp wins and is never moved. NULL until then, and on every other row.
-- article_review_comments.seen_by — that admin. The author's read
--   (`GET /api/articles/draft/:id`) returns their name only, never this id.
--
-- Grep first (D689 D-t): no `seen_at` or `seen_by` column exists on
-- `article_review_comments` in an earlier migration or in
-- schema_baseline.sql. Nothing is backfilled: no earlier read was recorded,
-- and NULL says so.

ALTER TABLE article_review_comments ADD COLUMN seen_at TEXT;
ALTER TABLE article_review_comments ADD COLUMN seen_by INTEGER REFERENCES users(id);
