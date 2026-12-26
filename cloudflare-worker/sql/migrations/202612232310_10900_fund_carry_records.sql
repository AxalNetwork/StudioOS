-- D10900 (#10900, building D10399): a fund's cumulative carry, one row per
-- distribution event and one entry per investor in it. Both are written in the
-- batch that writes the event's fund_distributions lines. The running record
-- is the sum of the entries, so any event's split can be worked out again from
-- the records as they stood before it.
--
-- (fund_id, sequence) is UNIQUE: two events that read the same position cannot
-- both commit. The second fails, reads again and takes the next place.
-- (fund_id, liquidity_event_id) is UNIQUE: one event is counted once.
--
-- This file backfills nothing. A distribution executed before it is rebuilt
-- from its own lines and execution receipt, in the batch that writes the
-- fund's next event (source 'rebuilt'); its lines are never changed.
CREATE TABLE IF NOT EXISTS fund_carry_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  fund_id INTEGER NOT NULL,
  sequence INTEGER NOT NULL CHECK (sequence > 0),
  liquidity_event_id INTEGER NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('executed', 'rebuilt')),
  proceeds_cents INTEGER NOT NULL CHECK (proceeds_cents > 0),
  -- Proceeds less the lines and the carry withheld: 0, except the odd cents a
  -- rebuilt event's own rounding left over (positive) or overpaid (negative).
  rounding_cents INTEGER NOT NULL,
  -- For a rebuilt event, the rate and capital as they stood at the rebuild.
  carry_rate REAL NOT NULL,
  contributed_cents INTEGER NOT NULL,
  carry_withheld_cents INTEGER NOT NULL CHECK (carry_withheld_cents >= 0),
  -- Owed back to the investors. A record, never a payment.
  carry_clawed_back_cents INTEGER NOT NULL CHECK (carry_clawed_back_cents >= 0),
  hurdle_status TEXT NOT NULL CHECK (hurdle_status IN ('not_confirmed')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (fund_id, sequence),
  UNIQUE (fund_id, liquidity_event_id)
);

-- Capital, profit and carry are what the event changed, so each may be negative.
CREATE TABLE IF NOT EXISTS fund_carry_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  fund_id INTEGER NOT NULL,
  sequence INTEGER NOT NULL,
  lp_id INTEGER NOT NULL,
  contributed_cents INTEGER NOT NULL,
  line_cents INTEGER NOT NULL CHECK (line_cents >= 0),
  capital_returned_cents INTEGER NOT NULL,
  profit_cents INTEGER NOT NULL,
  carry_cents INTEGER NOT NULL,
  clawback_cents INTEGER NOT NULL CHECK (clawback_cents >= 0),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (fund_id, sequence, lp_id)
);

CREATE TRIGGER IF NOT EXISTS fund_carry_events_block_update
BEFORE UPDATE ON fund_carry_events
BEGIN
  SELECT RAISE(ABORT, 'fund_carry_events is append-only (D10900).');
END;

CREATE TRIGGER IF NOT EXISTS fund_carry_events_block_delete
BEFORE DELETE ON fund_carry_events
BEGIN
  SELECT RAISE(ABORT, 'fund_carry_events is append-only (D10900).');
END;

CREATE TRIGGER IF NOT EXISTS fund_carry_entries_block_update
BEFORE UPDATE ON fund_carry_entries
BEGIN
  SELECT RAISE(ABORT, 'fund_carry_entries is append-only (D10900).');
END;

CREATE TRIGGER IF NOT EXISTS fund_carry_entries_block_delete
BEFORE DELETE ON fund_carry_entries
BEGIN
  SELECT RAISE(ABORT, 'fund_carry_entries is append-only (D10900).');
END;
