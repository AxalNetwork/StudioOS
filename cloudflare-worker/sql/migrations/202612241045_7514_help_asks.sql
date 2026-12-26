-- D7514 (#7514): what a member asks Eadwyn from the Help Center's search. Additive only.
--
-- A page control (D9835) is priced and run against a stored record, and a search is not one. A press on
-- "Ask Eadwyn about this" or "Draft a support ticket with Eadwyn" stores the search here first, and the control
-- reads this row for its price, before its run and after it.
--
--   id          the record's id; `ai_rail_quotes.record_ref` names it as help_asks:<id>.
--   user_id     whose search it is. Every read binds it. The rows go with the account (ON DELETE CASCADE).
--   query       the search, 2 to 200 characters. The Worker refuses one that looks like an email address or carries
--               a run of six or more digits, so neither is stored or sent to a model (routes/help_center.ts).
--   came_from   the page the member came from, as a page key of the rail's matrix ("Founder · Raise · Pitch deck"),
--               or NULL when it is not recorded. Never an address, a query string, a fragment or an outside referrer.
--   guides      a JSON list of at most three guide anchors the search found that this member may read.
--   created_at  when it was asked. Every write deletes rows older than two days; the waiting proposal keeps its own copy.
CREATE TABLE IF NOT EXISTS help_asks (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  query       TEXT NOT NULL CHECK (length(query) BETWEEN 2 AND 200),
  came_from   TEXT CHECK (came_from IS NULL OR length(came_from) <= 160),
  guides      TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(guides)),
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_help_asks_user ON help_asks (user_id, created_at);
