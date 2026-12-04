-- D9854 (#9854): a manual distribution's placeholder liquidity event is stored
-- under the request's Idempotency-Key, so the same Execute sent twice (a double
-- click, a retry after a timeout) names one event and writes one set of LP
-- lines. The key is scoped to the fund ('distribution:<fund_id>:<key>'). Rows
-- written before this, and events not created by Execute, keep NULL.
ALTER TABLE liquidity_events ADD COLUMN request_key TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_liquidity_events_request_key
  ON liquidity_events(request_key) WHERE request_key IS NOT NULL;
