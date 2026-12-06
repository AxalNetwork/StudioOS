-- D9044 (#9044): one account per mailbox. D9043 made every new write of users.email trimmed and lowercased
-- (util/accountEmail.ts normalizeEmail) and every lookup match LOWER(email); this migration makes the stored rows
-- match and lets the database refuse a second address that differs only by case. The read-only production
-- aggregate, run twice (2026-11-30, before and after #9158), counted 1 row where email <> lower(trim(email)) and
-- 0 lower(trim(email)) values held by more than one row, so no account needs merging.
--
-- Order is the collision guard. The unique index comes FIRST: if a pair differing only by case appeared after the
-- count, CREATE UNIQUE INDEX fails on the rows as they stand, before any row is rewritten. The UPDATE then runs
-- with the index (and the column's own UNIQUE) in force, so a pair differing only by surrounding whitespace makes that
-- one statement fail as a whole. D1 applies a migration file as one implicit transaction and rolls the whole file
-- back on its first error (DEPLOY.md section 4c), so either failure leaves every row and the index as they were,
-- the ledger does not record the file, and the deploy stops before the Worker ships. Nothing is merged silently.
--
-- The index is on lower(email), the expression the Worker's lookups use, so SQLite can serve them from it; after
-- the backfill every stored address is already trimmed, so lower(email) and lower(trim(email)) agree. No column is
-- added (users is at D1's 100-column limit, D5343). Re-running the file changes nothing.
--
-- SQLite's one-argument trim() strips only spaces, while normalizeEmail's String.trim() also strips tabs, line
-- breaks, vertical tabs and form feeds, so the backfill names that ASCII whitespace set (char 32 and 9 to 13) to store
-- exactly what the Worker would. Non-ASCII whitespace (no-break space and the like) is left as stored.
-- forward-fix: cloudflare-worker/sql/forward-fixes/202612021828_9044_users_email_normalise.fix.sql
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_lower ON users(lower(email));

UPDATE users SET email = lower(trim(email, char(32, 9, 10, 11, 12, 13)))
 WHERE email <> lower(trim(email, char(32, 9, 10, 11, 12, 13)));
