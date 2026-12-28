-- D9830 part 2 (#9830) — which draft a version belongs to, recorded on the version itself.
--
-- A draft's versions were joined only by `parent_uid`. Deleting one leaves its revisions naming nothing, so after a
-- part-deleted draft the versions left could no longer be shown to belong together. `family_uid` is the first
-- version's uid, written once on every version and never changed.
--
-- The backfill walks down from each first version (one with no parent) through versions of the same member and the same
-- person only. A version it cannot reach (its parent is gone, is another member's or another person's, or the links go
-- round in a circle) keeps NULL: not recorded. NULL is never guessed from a subject or a date.
--
-- Additive: one nullable column and one index. A version written by the Worker before this one keeps working: a NULL
-- on a version with no parent is its own family (`familyOf` in services/mail/drafts.ts).
--
-- The backfill makes this a manual recovery (D8532); its rehearsed fix runs it again for versions saved since:
-- forward-fix: cloudflare-worker/sql/forward-fixes/202612231813_9830_mail_draft_family.fix.sql
ALTER TABLE mail_drafts ADD COLUMN family_uid TEXT;

WITH RECURSIVE tree(uid, family, user_id, person_ref) AS (
  SELECT uid, uid, user_id, person_ref FROM mail_drafts WHERE parent_uid IS NULL
  UNION
  SELECT c.uid, t.family, c.user_id, c.person_ref FROM tree t
    JOIN mail_drafts c ON c.parent_uid = t.uid AND c.user_id = t.user_id AND c.person_ref = t.person_ref
)
UPDATE mail_drafts SET family_uid = (SELECT family FROM tree WHERE tree.uid = mail_drafts.uid)
 WHERE family_uid IS NULL AND uid IN (SELECT uid FROM tree);

CREATE INDEX IF NOT EXISTS idx_mail_drafts_family ON mail_drafts(user_id, family_uid);
