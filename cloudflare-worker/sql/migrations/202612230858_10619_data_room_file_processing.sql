-- D10619 (#10619): what was read of a data-room file, files on hold, and clean-up still owed by store.
--
-- Additive. The new columns are nullable: a file indexed before this migration has none of them, and a passage of it
-- is shown with coverage "not recorded", never as complete.
--
-- `source_key` is the stored object the text was read from, so a replaced file's old passages are recognised.
-- `chars_total` and `passages_total` count the whole converted text; `chars_kept` and `passages` what was kept of it.
ALTER TABLE data_room_search_state ADD COLUMN source_key TEXT;
ALTER TABLE data_room_search_state ADD COLUMN source_sha256 TEXT;
ALTER TABLE data_room_search_state ADD COLUMN file_type TEXT;
ALTER TABLE data_room_search_state ADD COLUMN passages_total INTEGER;
ALTER TABLE data_room_search_state ADD COLUMN chars_total INTEGER;
ALTER TABLE data_room_search_state ADD COLUMN chars_kept INTEGER;
-- Set when the bytes were refused before any text was read from them; the reason is in `error`.
ALTER TABLE data_room_search_state ADD COLUMN quarantined_at TEXT;

-- Where a passage sits in the converted text: `text = converted.slice(char_start, char_end)`.
ALTER TABLE data_room_passages ADD COLUMN char_start INTEGER;
ALTER TABLE data_room_passages ADD COLUMN char_end INTEGER;

-- A file on hold: kept as it is, read by nobody but the venture, never searched and never purged.
CREATE TABLE IF NOT EXISTS data_room_file_holds (
  file_id    INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL,
  reason     TEXT NOT NULL CHECK (reason IN ('legal', 'review')),
  held_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

-- One row per store a deleted or re-read file must still be removed from. `refs` holds vector ids only
-- (`drf:<file>:<n>`), never a name, a key or text. A row with no `done_at` is owed.
CREATE TABLE IF NOT EXISTS data_room_cleanup (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL,
  file_id    INTEGER NOT NULL,
  store      TEXT NOT NULL CHECK (store IN ('file_objects', 'passages', 'vector_index')),
  refs       TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(refs)),
  attempts   INTEGER NOT NULL DEFAULT 0,
  opened_at  TEXT NOT NULL DEFAULT (datetime('now')),
  done_at    TEXT
);
CREATE INDEX IF NOT EXISTS idx_data_room_cleanup_open ON data_room_cleanup (store, id) WHERE done_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_data_room_cleanup_file ON data_room_cleanup (file_id, store);
