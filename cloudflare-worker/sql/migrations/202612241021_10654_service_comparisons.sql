-- D10654 part 2 (#10654): a partner firm qualifies a service before it quotes it.
--
-- A COMPARISON is one service for one buyer. A VERSION is one saved set of assumptions, each with its source and date.
-- It is frozen: changing any input saves the next version, and nothing decided on an earlier one carries over.
-- COSTS are the firm's own full cost and sit in their own table, which the buyer preview's query never reads.
-- EVENTS are the decisions on a version, append-only: asked for approval, withdrawn, approved, refused, declined.
-- SALES link an approved version to an engagement the buyer accepted: one live pilot, then any repeat purchases. A
-- cancelled pilot stays and can be replaced, so "one live pilot" depends on the engagement's status and is checked by the
-- INSERT in services/serviceComparisons.ts, not by an index. What was
-- invoiced and paid stays in `engagement_invoices` and is read from there; nothing here holds money received.
-- PROGRESS is what the firm says it delivered and measured on a pilot, append-only, each with its source and date.
--
-- Only services/serviceComparisons.ts reads or writes these tables. A person's id may go to NULL when they are deleted;
-- the triggers name every other column.
CREATE TABLE IF NOT EXISTS service_comparisons (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE CHECK (length(uid) BETWEEN 8 AND 64),
  partner_id INTEGER NOT NULL REFERENCES partners(id) ON DELETE CASCADE,
  service_name TEXT NOT NULL CHECK (length(service_name) BETWEEN 1 AND 200),
  buyer_name TEXT NOT NULL CHECK (length(buyer_name) BETWEEN 1 AND 200),
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  request_id TEXT CHECK (request_id IS NULL OR length(request_id) BETWEEN 8 AND 64),
  request_sha256 TEXT CHECK (request_sha256 IS NULL OR length(request_sha256) = 64),
  CHECK ((request_id IS NULL) = (request_sha256 IS NULL)),
  UNIQUE (created_by, request_id)
);
CREATE INDEX IF NOT EXISTS idx_service_comparisons_partner ON service_comparisons(partner_id, id);

CREATE TABLE IF NOT EXISTS service_comparison_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE CHECK (length(uid) BETWEEN 8 AND 64),
  comparison_id INTEGER NOT NULL REFERENCES service_comparisons(id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK (version >= 1),
  currency TEXT NOT NULL CHECK (length(currency) = 3),
  inputs_json TEXT NOT NULL CHECK (json_valid(inputs_json)),
  saved_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  saved_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (comparison_id, version)
);
CREATE TRIGGER IF NOT EXISTS service_comparison_versions_frozen
BEFORE UPDATE OF id, uid, comparison_id, version, currency, inputs_json, saved_at ON service_comparison_versions
BEGIN SELECT RAISE(ABORT, 'service_comparison_version_frozen'); END;

CREATE TABLE IF NOT EXISTS service_comparison_costs (
  version_id INTEGER PRIMARY KEY REFERENCES service_comparison_versions(id) ON DELETE CASCADE,
  costs_json TEXT NOT NULL CHECK (json_valid(costs_json))
);
CREATE TRIGGER IF NOT EXISTS service_comparison_costs_frozen BEFORE UPDATE ON service_comparison_costs
BEGIN SELECT RAISE(ABORT, 'service_comparison_costs_frozen'); END;

CREATE TABLE IF NOT EXISTS service_comparison_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE CHECK (length(uid) BETWEEN 8 AND 64),
  comparison_id INTEGER NOT NULL REFERENCES service_comparisons(id) ON DELETE CASCADE,
  version_id INTEGER NOT NULL REFERENCES service_comparison_versions(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('requested', 'withdrawn', 'approved', 'refused', 'declined')),
  price_cents INTEGER CHECK (price_cents IS NULL OR price_cents >= 0),
  reason TEXT CHECK (reason IS NULL OR length(reason) BETWEEN 1 AND 2000),
  approver_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  actor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  request_id TEXT NOT NULL CHECK (length(request_id) BETWEEN 8 AND 64),
  request_sha256 TEXT NOT NULL CHECK (length(request_sha256) = 64),
  recorded_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK ((kind IN ('requested', 'approved')) = (price_cents IS NOT NULL)),
  CHECK (kind NOT IN ('refused', 'declined') OR reason IS NOT NULL),
  UNIQUE (actor_user_id, request_id)
);
CREATE INDEX IF NOT EXISTS idx_service_comparison_events_comparison ON service_comparison_events(comparison_id, id);
CREATE TRIGGER IF NOT EXISTS service_comparison_events_append_only
BEFORE UPDATE OF id, uid, comparison_id, version_id, kind, price_cents, reason, request_id, request_sha256, recorded_at ON service_comparison_events
BEGIN SELECT RAISE(ABORT, 'service_comparison_event_append_only'); END;

CREATE TABLE IF NOT EXISTS service_comparison_sales (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  comparison_id INTEGER NOT NULL REFERENCES service_comparisons(id) ON DELETE CASCADE,
  version_id INTEGER NOT NULL REFERENCES service_comparison_versions(id) ON DELETE CASCADE,
  engagement_id INTEGER NOT NULL UNIQUE REFERENCES engagements(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('pilot', 'repeat')),
  linked_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  linked_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_service_comparison_sales_comparison ON service_comparison_sales(comparison_id, id);

CREATE TABLE IF NOT EXISTS service_comparison_progress (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sale_id INTEGER NOT NULL REFERENCES service_comparison_sales(id) ON DELETE CASCADE,
  delivered_cases INTEGER NOT NULL CHECK (delivered_cases >= 0),
  measured_cases INTEGER NOT NULL CHECK (measured_cases BETWEEN 0 AND delivered_cases),
  hours_released_per_case REAL,
  source TEXT NOT NULL CHECK (length(source) BETWEEN 1 AND 300),
  as_of TEXT NOT NULL CHECK (length(as_of) = 10),
  recorded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  recorded_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK ((measured_cases > 0) = (hours_released_per_case IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_service_comparison_progress_sale ON service_comparison_progress(sale_id, id);
CREATE TRIGGER IF NOT EXISTS service_comparison_progress_append_only
BEFORE UPDATE OF id, sale_id, delivered_cases, measured_cases, hours_released_per_case, source, as_of, recorded_at ON service_comparison_progress
BEGIN SELECT RAISE(ABORT, 'service_comparison_progress_append_only'); END;
