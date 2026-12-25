-- D10664 part 2 (#10664): dated rates for what an agent task uses, one row per
-- revision of one component, subject and unit.
--
-- THIS FILE ADDS NO RATE. The table starts empty, and until a person has
-- reviewed a rate and it is recorded, every figure that needs one is withheld.
--
--   component   what is paid for (the seven of canvas IRC-01).
--   subject     what within it: the model id for inference, else '' or a name.
--   unit        what is counted: a token unit for inference.
--   revision    1, 2, 3 … within one component, subject and unit.
--   price_microusd / per_units
--               whole micro-US-dollars for that many units. 0 is a reviewed
--               price of nothing; an unknown price is no row.
--   effective_from / effective_to
--               UTC 'YYYY-MM-DD HH:MM:SS'. From is included, to is not. With no
--               effective_to the revision runs until the next one starts.
--
-- AN OLD PERIOD KEEPS ITS FIGURE. A row is never updated or deleted, and a new
-- revision is refused when it
--   · is not the next number (of two writers who read the same last one, one wins);
--   · starts at or before the last revision's start;
--   · starts before the last revision's stated end (they would overlap);
--   · starts in the past while the last revision is still open, because that
--     revision has already priced the time in between.
-- A period no revision covers may be filled later: it had no figure to change.
--
-- Additive only. Rollback: revert the Worker; the table can stay, since nothing
-- else reads it. No transaction statements, no PRAGMA.

CREATE TABLE IF NOT EXISTS agent_cost_rates (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  component           TEXT NOT NULL CHECK (component IN (
    'worker_compute', 'd1', 'r2', 'coordination', 'messaging', 'inference', 'authorized_tools')),
  subject             TEXT NOT NULL DEFAULT '' CHECK (length(subject) <= 200 AND subject = trim(subject)),
  unit                TEXT NOT NULL CHECK (length(unit) BETWEEN 1 AND 60 AND unit = trim(unit)),
  revision            INTEGER NOT NULL CHECK (typeof(revision) = 'integer' AND revision >= 1),
  price_microusd      INTEGER NOT NULL CHECK (typeof(price_microusd) = 'integer' AND price_microusd BETWEEN 0 AND 9007199254740991),
  per_units           INTEGER NOT NULL CHECK (typeof(per_units) = 'integer' AND per_units BETWEEN 1 AND 9007199254740991),
  effective_from      TEXT NOT NULL CHECK (datetime(effective_from) IS effective_from),
  effective_to        TEXT CHECK (effective_to IS NULL OR datetime(effective_to) IS effective_to),
  source              TEXT NOT NULL CHECK (length(trim(source)) BETWEEN 1 AND 500),
  reviewed_by_user_id INTEGER NOT NULL REFERENCES users(id),
  reviewed_at         TEXT NOT NULL CHECK (datetime(reviewed_at) IS reviewed_at),
  recorded_at         TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (component, subject, unit, revision),
  CHECK (effective_to IS NULL OR datetime(effective_to) > datetime(effective_from)),
  CHECK (component <> 'inference' OR (subject <> '' AND unit IN ('tokens_in', 'tokens_cached', 'tokens_cache_write', 'tokens_out')))
);

CREATE TRIGGER IF NOT EXISTS agent_cost_rates_next_revision
BEFORE INSERT ON agent_cost_rates
BEGIN
  -- INSERT OR REPLACE would take a used id's row away without a DELETE trigger.
  SELECT RAISE(ABORT, 'agent_cost_rates.id: already used') FROM agent_cost_rates r WHERE r.id = NEW.id;
  SELECT RAISE(ABORT, 'agent_cost_rates.revision: not the next revision')
   WHERE NEW.revision <> 1 + (SELECT IFNULL(MAX(r.revision), 0) FROM agent_cost_rates r
     WHERE r.component = NEW.component AND r.subject = NEW.subject AND r.unit = NEW.unit);
  SELECT RAISE(ABORT, 'agent_cost_rates.effective_from: backdated, not after the last revision''s start')
    FROM agent_cost_rates r
   WHERE r.component = NEW.component AND r.subject = NEW.subject AND r.unit = NEW.unit AND r.revision = NEW.revision - 1
     AND datetime(NEW.effective_from) <= datetime(r.effective_from);
  SELECT RAISE(ABORT, 'agent_cost_rates.effective_from: overlaps the last revision')
    FROM agent_cost_rates r
   WHERE r.component = NEW.component AND r.subject = NEW.subject AND r.unit = NEW.unit AND r.revision = NEW.revision - 1
     AND datetime(NEW.effective_from) < datetime(r.effective_to);
  SELECT RAISE(ABORT, 'agent_cost_rates.effective_from: backdated, the open revision has priced that time')
    FROM agent_cost_rates r
   WHERE r.component = NEW.component AND r.subject = NEW.subject AND r.unit = NEW.unit AND r.revision = NEW.revision - 1
     AND r.effective_to IS NULL AND datetime(NEW.effective_from) < datetime('now');
END;

CREATE TRIGGER IF NOT EXISTS agent_cost_rates_no_update
BEFORE UPDATE ON agent_cost_rates
BEGIN
  SELECT RAISE(ABORT, 'agent_cost_rates: a recorded rate is never changed; record the next revision');
END;

CREATE TRIGGER IF NOT EXISTS agent_cost_rates_no_delete
BEFORE DELETE ON agent_cost_rates
BEGIN
  SELECT RAISE(ABORT, 'agent_cost_rates: a recorded rate is never deleted');
END;
