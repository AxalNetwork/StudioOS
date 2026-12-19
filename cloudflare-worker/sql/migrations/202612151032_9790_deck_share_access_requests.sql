-- D9790 (#9790): an investor asks for data-room access from the shared deck.
--
-- Migration 595 put CHECK (source IN ('round_call', 'deal_page')) on
-- data_room_access_requests, and an ADD COLUMN cannot widen a CHECK, so the
-- table is rebuilt to take a third source, 'deck_share', and the link the
-- request came from (`share_token_id`, null for the other two sources, and
-- set null if the link row is ever deleted).
--
-- The queue's rule is unchanged: one open request per investor and venture
-- (`uq_dr_requests_open`), so asking from the deck twice, or from the deck
-- and a round call, is one row. A request still writes no grant; only the
-- founder's accept on the room does.
--
-- GOTCHAS: no transaction statements (D1 applies the file as one batch), no
-- foreign_keys toggle, and the table is recreated under its OWN name before
-- the rows are copied back. No table references this one, so nothing
-- cascades when it is dropped. Every existing row is copied with its id, and
-- its new column is NULL.
--
-- forward-fix: cloudflare-worker/sql/forward-fixes/202612151032_9790_deck_share_access_requests.fix.sql

PRAGMA defer_foreign_keys = TRUE;

CREATE TABLE data_room_access_requests_copy_9790 AS SELECT * FROM data_room_access_requests;

DROP TABLE data_room_access_requests;

CREATE TABLE data_room_access_requests (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  uid              TEXT NOT NULL UNIQUE,
  project_id       INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  investor_user_id INTEGER NOT NULL REFERENCES users(id),
  source           TEXT NOT NULL CHECK (source IN ('round_call', 'deal_page', 'deck_share')),
  round_call_id    INTEGER REFERENCES round_calls(id) ON DELETE SET NULL,
  message          TEXT CHECK (message IS NULL OR length(message) <= 2000),
  state            TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'accepted', 'declined')),
  decided_by       INTEGER REFERENCES users(id),
  decided_at       TEXT,
  decline_reason   TEXT CHECK (decline_reason IS NULL OR length(decline_reason) <= 500),
  created_at       TEXT NOT NULL DEFAULT (datetime('now')),
  -- D9790: the deck link a 'deck_share' request came from.
  share_token_id   INTEGER REFERENCES pitch_deck_share_tokens(id) ON DELETE SET NULL
);

INSERT INTO data_room_access_requests
  (id, uid, project_id, investor_user_id, source, round_call_id, message, state, decided_by, decided_at, decline_reason, created_at)
SELECT id, uid, project_id, investor_user_id, source, round_call_id, message, state, decided_by, decided_at, decline_reason, created_at
  FROM data_room_access_requests_copy_9790;

DROP TABLE data_room_access_requests_copy_9790;

CREATE UNIQUE INDEX IF NOT EXISTS uq_dr_requests_open
  ON data_room_access_requests(project_id, investor_user_id) WHERE state = 'open';
CREATE INDEX IF NOT EXISTS idx_dr_requests_project
  ON data_room_access_requests(project_id, state, created_at);
