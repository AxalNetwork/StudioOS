-- D10558 (#10558): one row per on-demand send that may run once per window, claimed in one statement by
-- `services/sendWindow.ts`. `until_ms` is when the window ends, in epoch milliseconds. A later send overwrites the
-- row, so the table holds one row per key and needs no clean-up.
CREATE TABLE IF NOT EXISTS send_window_claims (
  claim_key TEXT PRIMARY KEY NOT NULL,
  until_ms INTEGER NOT NULL
);
