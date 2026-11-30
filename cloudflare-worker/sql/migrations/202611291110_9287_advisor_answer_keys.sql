-- D9287 (#9287): the Studio composer's client key for one interview answer. routes/advisor.ts POST /answer claims
-- the key before the routed write, records the write's result right after it and the answer it sent at the end, so
-- a Retry that carries the same key answers `duplicate` with the saved result instead of writing again, even when
-- the bookkeeping batch after the write failed or the first response never reached the browser.
--
-- advisor_answer_keys: one row per (user_id, client_key).
--   conversation_id, question_id  the answer the key was first sent for; the same key on another answer is refused
--   space_ref                     the space it was first sent into ('project:11', 'company:3'), NULL for none; the same
--                                 key sent into another space is refused
--   result_status                 the routed write's status ('saved', 'noop', 'paywalled', 'failed', …); NULL while
--                                 the write is in flight
--   result_json                   { saved_to, project, error, hint, upgrade_link } of that write
--   envelope_json                 the JSON answer the first request sent; NULL until it was built
--   created_at                    when the key was claimed; a claim with no result never reopens: after five minutes
--                                 its outcome is unknown (the write may have run), and the key is refused for good
--
-- New table, no backfill, no foreign key (a key is bookkeeping, never a venture's data). No BEGIN/COMMIT. The Worker
-- one version back never reads it.
CREATE TABLE IF NOT EXISTS advisor_answer_keys (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  client_key TEXT NOT NULL,
  conversation_id INTEGER NOT NULL,
  question_id TEXT NOT NULL,
  space_ref TEXT,
  result_status TEXT,
  result_json TEXT,
  envelope_json TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (user_id, client_key)
);
