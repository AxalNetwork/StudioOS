-- D9857 (#9857): one row per Stripe subscription that has ended
-- (`customer.subscription.deleted`). A deletion clears the subscription id
-- from the member's row, so nothing else remembers which subscription ended;
-- a late, older `customer.subscription.updated` or `.created` for an ended
-- subscription then restored the paid tier. The webhook now refuses every
-- created/updated event for a subscription listed here. A new subscription has
-- a new id and is never listed. Rows are kept: an ended id never comes back.
CREATE TABLE IF NOT EXISTS stripe_subscription_ends (
  subscription_id TEXT PRIMARY KEY,
  ended_at        TEXT NOT NULL DEFAULT (datetime('now')),
  event_id        TEXT
);
