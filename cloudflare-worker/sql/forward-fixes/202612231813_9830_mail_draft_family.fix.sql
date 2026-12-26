-- Forward fix for 202612231813_9830_mail_draft_family.sql (D9830 part 2, #9830).
--
-- The column is nullable, and a Worker one version back never names it. So a version that Worker saves while a release
-- is stopped keeps no family, and a manual recovery can also lose the index. This fix gives each such version the
-- family of the version it was revised from, by the migration's own rule (same member, same person), and puts the
-- index back. It never changes a family already recorded, a subject, a body or a link, and deletes nothing. A version
-- it cannot reach keeps NULL: not recorded.
--
-- Idempotent. The release-window rehearsal runs it on the migrated database and on a clean build (D8532, step 5).

WITH RECURSIVE tree(uid, family, user_id, person_ref) AS (
  SELECT uid, COALESCE(family_uid, uid), user_id, person_ref FROM mail_drafts WHERE parent_uid IS NULL OR family_uid IS NOT NULL
  UNION
  SELECT c.uid, COALESCE(c.family_uid, t.family), c.user_id, c.person_ref FROM tree t
    JOIN mail_drafts c ON c.parent_uid = t.uid AND c.user_id = t.user_id AND c.person_ref = t.person_ref
)
UPDATE mail_drafts SET family_uid = (SELECT family FROM tree WHERE tree.uid = mail_drafts.uid)
 WHERE family_uid IS NULL AND uid IN (SELECT uid FROM tree);

CREATE INDEX IF NOT EXISTS idx_mail_drafts_family ON mail_drafts(user_id, family_uid);
