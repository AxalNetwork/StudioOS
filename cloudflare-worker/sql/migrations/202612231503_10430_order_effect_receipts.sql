-- D10430 (#10430) — one completion record per secondary effect of a paid cart
-- order: the promo redemption, the invoice number and the receipt email.
--
-- `fulfilOrder` (services/orders.ts) writes the three rows as `pending` in the
-- same batch that marks the order paid, and moves each one on only after that
-- effect succeeded. An order paid before this table existed has no rows: it is
-- read as "not recorded" and is never retried, so no past buyer is mailed again.
--
--   done            the effect happened
--   not_applicable  the order has none (no promo; no email on file)
--   failed          it did not happen; it may be run again
--   unconfirmed     the provider may have taken it (D10393: never sent again)
--
-- No address, amount or message text is stored here.
CREATE TABLE IF NOT EXISTS order_effects (
  order_ref  TEXT NOT NULL REFERENCES orders(order_ref),
  effect     TEXT NOT NULL CHECK (effect IN ('promo_redemption', 'invoice_number', 'receipt_email')),
  state      TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'done', 'not_applicable', 'failed', 'unconfirmed')),
  attempts   INTEGER NOT NULL DEFAULT 0,
  reason     TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (order_ref, effect)
);

CREATE INDEX IF NOT EXISTS idx_order_effects_open
  ON order_effects (updated_at) WHERE state IN ('pending', 'failed');
