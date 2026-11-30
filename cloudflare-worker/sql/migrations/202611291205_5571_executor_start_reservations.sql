-- D5571 part 4 (#5571): the durable start-reservation store shared by the three external executor adapters
-- (Azure Container Apps Jobs, Cloud Run Jobs, ECS/Fargate RunTask). No adapter is mounted or enabled.
--
-- One row per (provider, reservation key). The single INSERT that creates it is the reservation: of any number of
-- concurrent reservers, exactly one inserts the row. A row never expires, is never deleted and never goes back from
-- 'refused' to 'pending': an empty provider list cannot prove a start never landed, so recovery is a new fenced
-- generation (a new key), never a released one.

CREATE TABLE IF NOT EXISTS executor_start_reservations (
  provider TEXT NOT NULL CHECK (provider IN ('azure', 'gcp', 'aws')),
  reservation_key TEXT NOT NULL CHECK (length(reservation_key) BETWEEN 1 AND 512),
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'refused')),
  reserved_at TEXT NOT NULL DEFAULT (datetime('now')),
  refused_at TEXT,
  PRIMARY KEY (provider, reservation_key)
);

CREATE TRIGGER IF NOT EXISTS executor_start_reservations_no_delete
BEFORE DELETE ON executor_start_reservations
BEGIN
  SELECT RAISE(ABORT, 'executor start reservations never release');
END;

CREATE TRIGGER IF NOT EXISTS executor_start_reservations_one_way
BEFORE UPDATE ON executor_start_reservations
WHEN NEW.provider IS NOT OLD.provider
  OR NEW.reservation_key IS NOT OLD.reservation_key
  OR NEW.reserved_at IS NOT OLD.reserved_at
  OR (OLD.state = 'refused' AND NEW.state IS NOT 'refused')
  OR (OLD.refused_at IS NOT NULL AND NEW.refused_at IS NOT OLD.refused_at)
BEGIN
  SELECT RAISE(ABORT, 'executor start reservations only move from pending to refused');
END;
