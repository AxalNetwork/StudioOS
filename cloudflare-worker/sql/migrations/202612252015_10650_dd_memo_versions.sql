-- D10650 part 2 (#10650): each version of the diligence memo that a committee was given is kept.
--
-- `dd_case_memos` stays the deal team's working memo, one row per case (migration 620). Sending the case to committee
-- writes a version: a copy that nothing changes afterwards. Saving the working memo later leaves the version alone.
--
-- dd_case_memos.save_uid   set anew by every save. A save, or a version, names the one it read, so two people saving
--                          at once cannot mix their parts. NULL = last saved before this file.
-- dd_memo_versions         one row per version. `ic_decision_id` is the committee record it went to and
--                          `sent_at` when; both NULL while the hand-off is under way. Each text is column-cipher ciphertext bound to this row's `uid`.
-- dd_memo_items            the memo's list parts: an assumption, which the author can mark material, and a missing
--                          answer, with the person who owes it. `version_id` NULL = the working memo's. `item_uid`
--                          stays the same from one version to the next, so a reader can tell what changed.
--
-- NO BACKFILL. SQL cannot re-encrypt a text for a new row, so a case that went to committee before this file has no
-- version, and reads "Not recorded".
--
-- Grep first (D689 D-t): no `save_uid`, `dd_memo_versions` or `dd_memo_items` exists before this file.

ALTER TABLE dd_case_memos ADD COLUMN save_uid TEXT;

CREATE TABLE IF NOT EXISTS dd_memo_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE,
  case_id INTEGER NOT NULL REFERENCES dd_cases(id) ON DELETE CASCADE,
  version_no INTEGER NOT NULL CHECK (version_no >= 1),
  memo_save_uid TEXT,
  summary_enc TEXT,
  verified_enc TEXT,
  on_trust_enc TEXT,
  conditions_enc TEXT,
  ic_decision_id INTEGER REFERENCES ic_decisions(id) ON DELETE SET NULL,
  sent_at TEXT,
  frozen_by INTEGER REFERENCES users(id),
  frozen_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (case_id, version_no)
);
-- One hand-off at a time: a second one finds this version instead of writing another.
CREATE UNIQUE INDEX IF NOT EXISTS idx_dd_memo_versions_pending ON dd_memo_versions(case_id) WHERE sent_at IS NULL;

CREATE TABLE IF NOT EXISTS dd_memo_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE,
  case_id INTEGER NOT NULL REFERENCES dd_cases(id) ON DELETE CASCADE,
  version_id INTEGER REFERENCES dd_memo_versions(id) ON DELETE CASCADE,
  item_uid TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('assumption', 'missing_answer')),
  position INTEGER NOT NULL CHECK (position >= 0),
  body_enc TEXT NOT NULL,
  material INTEGER NOT NULL DEFAULT 0 CHECK (material IN (0, 1) AND (material = 0 OR kind = 'assumption')),
  owner_user_id INTEGER REFERENCES users(id) CHECK (owner_user_id IS NULL OR kind = 'missing_answer'),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_dd_memo_items_case ON dd_memo_items(case_id, version_id, position);
CREATE UNIQUE INDEX IF NOT EXISTS idx_dd_memo_items_once ON dd_memo_items(case_id, COALESCE(version_id, 0), item_uid);
