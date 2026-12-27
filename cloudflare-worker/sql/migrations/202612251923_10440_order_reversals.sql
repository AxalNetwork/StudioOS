-- D10440 (#10440) — what a refund or a dispute did to a one-time cart order.
--
-- One row per Stripe charge refunded or dispute, so an order's state is read
-- from rows that only move forward: a refund's amount only grows, `partial`
-- becomes `full`, and an open dispute becomes `won` or `lost`. The order the
-- events arrive in cannot change the result.
--
-- `payment_intent_id` is the payment reversed. An order can have several, one per
-- opened checkout, and only the one that paid it decides its licences.
--
-- A full refund or a lost dispute removes the licences the order granted
-- (`user_products.revoked_at`). An open or won dispute and a partial refund do
-- not. `orders.status` stays `paid`: it says the payment was taken.
CREATE TABLE IF NOT EXISTS order_reversals (
  order_ref    TEXT NOT NULL REFERENCES orders(order_ref),
  source_ref   TEXT NOT NULL,
  payment_intent_id TEXT NOT NULL,
  kind         TEXT NOT NULL,
  state        TEXT NOT NULL,
  amount_cents INTEGER NOT NULL DEFAULT 0 CHECK (amount_cents >= 0),
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at   TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (order_ref, source_ref),
  CHECK ((kind = 'refund' AND state IN ('partial', 'full')) OR (kind = 'dispute' AND state IN ('open', 'won', 'lost')))
);

ALTER TABLE user_products ADD COLUMN revoked_at TEXT;
