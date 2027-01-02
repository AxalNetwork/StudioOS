-- D10438 (#10438): an order's invoice names the buyer as they were at purchase.
-- All four are nullable. An order made before this has none of them, and its
-- invoice reads the account, as before. The Worker writes them with the pending
-- order and never again once the order is paid.
ALTER TABLE orders ADD COLUMN billing_name TEXT;
ALTER TABLE orders ADD COLUMN billing_email TEXT;
ALTER TABLE orders ADD COLUMN billing_company TEXT;
ALTER TABLE orders ADD COLUMN billing_vat_number TEXT;
