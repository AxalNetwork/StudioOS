-- D10652 part 2 (#10652): the founders' pack for one board meeting.
--
-- board_packs           one pack per board meeting and the date it is set for, the key runway_pack_choices uses. One
--                       period and one currency for every section. `revision` is the number of the last save and
--                       `save_uid` its mark, so two people saving at once cannot mix their agendas.
-- board_pack_sections   the agenda, in order. `uid` stays the same through a save, so a later verdict can name it.
--                       A withheld section keeps its reason. There is no `approved`: a reviewer's verdict is #10613.
-- board_pack_questions  what the founders ask the board, in order.
--
-- `event_id` is not a foreign key, for runway_pack_choices' reason: removing a meeting must not erase its pack, and
-- the title is kept beside it. The runway revision, the resolutions and the metric definitions are read from their own
-- tables, never copied here.
--
-- NO BACKFILL: no earlier record is a board pack.
--
-- Grep first (D689 D-t): no `board_packs`, `board_pack_sections` or `board_pack_questions` exists before this file.

CREATE TABLE IF NOT EXISTS board_packs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  event_id INTEGER NOT NULL,
  meeting_on TEXT NOT NULL CHECK (length(meeting_on) = 10),
  meeting_title TEXT NOT NULL,
  period_start TEXT NOT NULL CHECK (length(period_start) = 10),
  as_of TEXT NOT NULL CHECK (length(as_of) = 10 AND as_of >= period_start),
  currency TEXT NOT NULL CHECK (length(currency) = 3),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  save_uid TEXT NOT NULL,
  created_by INTEGER NOT NULL REFERENCES users(id),
  updated_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (project_id, event_id, meeting_on)
);

CREATE TABLE IF NOT EXISTS board_pack_sections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE,
  pack_id INTEGER NOT NULL REFERENCES board_packs(id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK (position >= 0),
  kind TEXT NOT NULL CHECK (kind IN ('ceo_summary', 'revenue_traction', 'runway_cash', 'goals', 'risks', 'hiring_plan', 'decisions', 'custom')),
  title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 120),
  owner_user_id INTEGER NOT NULL REFERENCES users(id),
  state TEXT NOT NULL CHECK (state IN ('draft', 'in_review', 'withheld')),
  withheld_reason TEXT CHECK (withheld_reason IS NULL OR length(withheld_reason) BETWEEN 1 AND 500),
  CHECK ((state = 'withheld') = (withheld_reason IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_board_pack_sections_pack ON board_pack_sections(pack_id, position);
CREATE UNIQUE INDEX IF NOT EXISTS idx_board_pack_sections_kind ON board_pack_sections(pack_id, kind) WHERE kind <> 'custom';

CREATE TABLE IF NOT EXISTS board_pack_questions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE,
  pack_id INTEGER NOT NULL REFERENCES board_packs(id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK (position >= 0),
  text TEXT NOT NULL CHECK (length(trim(text)) BETWEEN 1 AND 1000)
);
CREATE INDEX IF NOT EXISTS idx_board_pack_questions_pack ON board_pack_questions(pack_id, position);
