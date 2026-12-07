-- D9831: what a member removed from their inbox, kept so a redelivered event
-- does not notify them again. Three producers use an inbox row as their
-- duplicate guard (`services/planSubscription.ts` recordRenewalFailure, and the
-- update delivery and ask-reminder providers in `routes/portfolio_updates.ts`);
-- a removed row used to read as "never sent". `DELETE /api/notifications/:id`
-- writes this row and deletes the inbox row in one batch. Only what the guards
-- match on is kept: the row's id, its owner, its type and its payload. The
-- title and body are not.
CREATE TABLE IF NOT EXISTS notifications_inbox_removed (
  notification_id INTEGER PRIMARY KEY,
  user_id         INTEGER NOT NULL,
  type            TEXT NOT NULL,
  payload         TEXT,
  removed_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_inbox_removed_user_type
  ON notifications_inbox_removed(user_id, type);
