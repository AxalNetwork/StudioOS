-- D10653 part 2 (#10653): the stores a fund period close rehearsal needs.
--
-- Nothing here is read or written for a fund with no `fund_close_rehearsals`
-- row, or whose mark was undone, so live fund reporting is unchanged. Every table is append-only except
-- `fund_period_closes`, whose status moves closed -> issued and whose approval
-- is filled once, and `fund_close_rehearsals`, whose mark can be undone once.
--
-- forward-fix: cloudflare-worker/sql/forward-fixes/202612221343_10653_fund_close_rehearsal.fix.sql

-- A fund whose records are synthetic. Its presence is the only thing that lets
-- the close flow read, close or issue. `main_fund_id` is the fund whose
-- reporting period covers this entity (itself, or a parallel vehicle's main
-- fund); `currency` is the entity's own, never converted or added to another.
CREATE TABLE IF NOT EXISTS fund_close_rehearsals (
  fund_id       INTEGER PRIMARY KEY REFERENCES vc_funds(id),
  main_fund_id  INTEGER NOT NULL REFERENCES vc_funds(id),
  currency      TEXT NOT NULL CHECK (currency GLOB '[A-Z][A-Z][A-Z]'),
  reason        TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 10 AND 500),
  marked_by     INTEGER NOT NULL REFERENCES users(id),
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  undone_at     TEXT,
  undone_by     INTEGER REFERENCES users(id),
  undone_reason TEXT CHECK (undone_reason IS NULL OR length(trim(undone_reason)) BETWEEN 10 AND 500),
  CHECK ((undone_at IS NULL) = (undone_by IS NULL) AND (undone_at IS NULL) = (undone_reason IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_fund_close_rehearsals_main ON fund_close_rehearsals(main_fund_id);

-- A mark changes once, to undone, and never after a statement was issued from
-- its close or while another entity's close runs through this fund.
CREATE TRIGGER IF NOT EXISTS fund_close_rehearsals_frozen
BEFORE UPDATE ON fund_close_rehearsals
WHEN OLD.undone_at IS NOT NULL OR NEW.undone_at IS NULL
  OR NEW.fund_id <> OLD.fund_id OR NEW.main_fund_id <> OLD.main_fund_id OR NEW.currency <> OLD.currency
  OR NEW.reason <> OLD.reason OR NEW.marked_by <> OLD.marked_by OR NEW.created_at <> OLD.created_at
BEGIN
    SELECT RAISE(ABORT, 'fund_close_rehearsals: a mark can only be undone, once (D10653).');
END;
CREATE TRIGGER IF NOT EXISTS fund_close_rehearsals_undo_issued
BEFORE UPDATE OF undone_at ON fund_close_rehearsals
WHEN EXISTS (SELECT 1 FROM fund_period_closes c WHERE c.fund_id = OLD.main_fund_id AND c.status = 'issued')
BEGIN
    SELECT RAISE(ABORT, 'rehearsal_issued: statements were issued from this rehearsal (D10653).');
END;
CREATE TRIGGER IF NOT EXISTS fund_close_rehearsals_undo_entities
BEFORE UPDATE OF undone_at ON fund_close_rehearsals
WHEN EXISTS (SELECT 1 FROM fund_close_rehearsals e WHERE e.main_fund_id = OLD.fund_id AND e.fund_id <> OLD.fund_id AND e.undone_at IS NULL)
  AND NOT EXISTS (SELECT 1 FROM fund_period_closes c WHERE c.fund_id = OLD.main_fund_id AND c.status = 'issued')
BEGIN
    SELECT RAISE(ABORT, 'rehearsal_entities: another entity is marked under this fund (D10653).');
END;
CREATE TRIGGER IF NOT EXISTS fund_close_rehearsals_block_delete
BEFORE DELETE ON fund_close_rehearsals
BEGIN
    SELECT RAISE(ABORT, 'fund_close_rehearsals is never deleted (D10653). Undo the mark instead.');
END;

-- The independent side of the close: totals worked out apart from the
-- platform, bank receipts, custodian share counts, reserves and golden
-- metrics. `value` is integer minor units, a share count for `custody_units`,
-- or basis points for a `*_bps` metric. A reserve known to exist with no
-- amount is a NULL value, which holds; it is never read as 0.
CREATE TABLE IF NOT EXISTS fund_close_records (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  uid            TEXT NOT NULL UNIQUE CHECK (length(uid) BETWEEN 8 AND 128),
  fund_id        INTEGER NOT NULL REFERENCES fund_close_rehearsals(fund_id),
  period_end     TEXT NOT NULL CHECK (length(period_end) = 10),
  kind           TEXT NOT NULL CHECK (kind IN ('calls_issued', 'calls_withdrawn', 'calls_settled', 'holdings', 'nav', 'fees',
                   'reserves', 'distributions', 'ledger', 'bank_receipt', 'custody_units', 'reserve',
                   'dpi_bps', 'rvpi_bps', 'tvpi_bps', 'xirr_bps')),
  position_id    INTEGER REFERENCES portfolio_positions(id),
  receipt_id     INTEGER REFERENCES capital_call_receipts(id),
  reference      TEXT CHECK (reference IS NULL OR length(trim(reference)) BETWEEN 1 AND 200),
  value          INTEGER CHECK (value IS NULL OR typeof(value) = 'integer' OR (kind = 'custody_units' AND typeof(value) = 'real')),
  currency       TEXT CHECK (currency IS NULL OR currency GLOB '[A-Z][A-Z][A-Z]'),
  source         TEXT NOT NULL CHECK (length(trim(source)) BETWEEN 1 AND 500),
  supersedes_id  INTEGER REFERENCES fund_close_records(id),
  recorded_by    INTEGER NOT NULL REFERENCES users(id),
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (kind = 'reserve' OR value IS NOT NULL),
  CHECK (kind = 'xirr_bps' OR value IS NULL OR value >= 0),
  CHECK (kind <> 'custody_units' OR position_id IS NOT NULL),
  CHECK (kind = 'custody_units' OR kind GLOB '*_bps' OR currency IS NOT NULL),
  CHECK (kind = 'bank_receipt' OR receipt_id IS NULL),
  CHECK (kind <> 'bank_receipt' OR (reference IS NOT NULL AND value > 0))
);
CREATE INDEX IF NOT EXISTS idx_fund_close_records_fund ON fund_close_records(fund_id, period_end, kind);
CREATE UNIQUE INDEX IF NOT EXISTS uq_fund_close_records_supersedes ON fund_close_records(supersedes_id) WHERE supersedes_id IS NOT NULL;

-- One live record per subject: a second one must name the live row it corrects.
CREATE TRIGGER IF NOT EXISTS fund_close_records_one_live
BEFORE INSERT ON fund_close_records
WHEN EXISTS (
  SELECT 1 FROM fund_close_records r
   WHERE r.fund_id = NEW.fund_id AND r.kind = NEW.kind AND r.uid <> NEW.uid
     AND ((NEW.kind = 'bank_receipt' AND r.reference = NEW.reference)
       OR (NEW.kind <> 'bank_receipt' AND r.period_end = NEW.period_end AND COALESCE(r.position_id, 0) = COALESCE(NEW.position_id, 0)))
     AND NOT EXISTS (SELECT 1 FROM fund_close_records s WHERE s.supersedes_id = r.id)
     AND r.id IS NOT NEW.supersedes_id)
BEGIN
    SELECT RAISE(ABORT, 'fund_close_records: this record is already on file (D10653). Name the record it corrects.');
END;

CREATE TRIGGER IF NOT EXISTS fund_close_records_same_subject
BEFORE INSERT ON fund_close_records
WHEN NEW.supersedes_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM fund_close_records r
   WHERE r.id = NEW.supersedes_id AND r.fund_id = NEW.fund_id AND r.kind = NEW.kind
     AND ((NEW.kind = 'bank_receipt' AND r.reference = NEW.reference)
       OR (NEW.kind <> 'bank_receipt' AND r.period_end = NEW.period_end AND COALESCE(r.position_id, 0) = COALESCE(NEW.position_id, 0))))
BEGIN
    SELECT RAISE(ABORT, 'fund_close_records: a correction names a record of the same fund and subject (D10653).');
END;

CREATE TRIGGER IF NOT EXISTS fund_close_records_block_update
BEFORE UPDATE ON fund_close_records
BEGIN
    SELECT RAISE(ABORT, 'fund_close_records is append-only (D10653). Record a correction that names this row.');
END;
CREATE TRIGGER IF NOT EXISTS fund_close_records_block_delete
BEFORE DELETE ON fund_close_records
BEGIN
    SELECT RAISE(ABORT, 'fund_close_records is append-only (D10653).');
END;

-- Who owns a held item. The newest row for a key is the owner.
CREATE TABLE IF NOT EXISTS fund_close_exception_owners (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  fund_id           INTEGER NOT NULL REFERENCES fund_close_rehearsals(fund_id),
  report_period_id  INTEGER NOT NULL REFERENCES fund_report_periods(id),
  exception_key     TEXT NOT NULL CHECK (length(exception_key) BETWEEN 3 AND 200),
  owner_role        TEXT NOT NULL CHECK (owner_role IN ('gp', 'fund_admin')),
  owner_user_id     INTEGER NOT NULL REFERENCES users(id),
  note              TEXT CHECK (note IS NULL OR length(note) BETWEEN 1 AND 500),
  assigned_by       INTEGER NOT NULL REFERENCES users(id),
  created_at        TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_fund_close_exception_owners_period ON fund_close_exception_owners(report_period_id, exception_key, id);
CREATE TRIGGER IF NOT EXISTS fund_close_exception_owners_block_update
BEFORE UPDATE ON fund_close_exception_owners
BEGIN
    SELECT RAISE(ABORT, 'fund_close_exception_owners is append-only (D10653). Assign the next owner instead.');
END;
CREATE TRIGGER IF NOT EXISTS fund_close_exception_owners_block_delete
BEFORE DELETE ON fund_close_exception_owners
BEGIN
    SELECT RAISE(ABORT, 'fund_close_exception_owners is append-only (D10653).');
END;

-- One close of one reporting period: its reconciliation as it stood, frozen.
-- A close whose records changed before issue is answered by the next revision.
CREATE TABLE IF NOT EXISTS fund_period_closes (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  uid               TEXT NOT NULL UNIQUE,
  fund_id           INTEGER NOT NULL REFERENCES fund_close_rehearsals(fund_id),
  report_period_id  INTEGER NOT NULL REFERENCES fund_report_periods(id),
  revision          INTEGER NOT NULL CHECK (revision >= 1),
  status            TEXT NOT NULL DEFAULT 'closed' CHECK (status IN ('closed', 'issued')),
  figures_json      TEXT NOT NULL CHECK (json_valid(figures_json)),
  figures_sha256    TEXT NOT NULL CHECK (length(figures_sha256) = 64),
  closed_by         INTEGER NOT NULL REFERENCES users(id),
  closed_at         TEXT NOT NULL DEFAULT (datetime('now')),
  approved_by       INTEGER REFERENCES users(id),
  approved_at       TEXT,
  issued_by         INTEGER REFERENCES users(id),
  issued_at         TEXT,
  UNIQUE (report_period_id, revision),
  CHECK ((approved_by IS NULL) = (approved_at IS NULL)),
  CHECK (approved_by IS NULL OR approved_by <> closed_by),
  CHECK ((status = 'issued') = (issued_by IS NOT NULL AND issued_at IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_fund_period_closes_issued ON fund_period_closes(report_period_id) WHERE status = 'issued';
CREATE TRIGGER IF NOT EXISTS fund_period_closes_frozen
BEFORE UPDATE ON fund_period_closes
WHEN OLD.status = 'issued'
  OR NEW.uid <> OLD.uid OR NEW.fund_id <> OLD.fund_id OR NEW.report_period_id <> OLD.report_period_id OR NEW.revision <> OLD.revision
  OR NEW.figures_json <> OLD.figures_json OR NEW.figures_sha256 <> OLD.figures_sha256
  OR NEW.closed_by <> OLD.closed_by OR NEW.closed_at <> OLD.closed_at
  OR (OLD.approved_by IS NOT NULL AND (NEW.approved_by IS NOT OLD.approved_by OR NEW.approved_at IS NOT OLD.approved_at))
BEGIN
    SELECT RAISE(ABORT, 'A fund period close is frozen (D10653). Close the period again, or record a correcting period.');
END;
-- A close whose rehearsal was undone is never issued, however late the write lands.
CREATE TRIGGER IF NOT EXISTS fund_period_closes_undone
BEFORE UPDATE OF status ON fund_period_closes
WHEN NEW.status = 'issued' AND NOT EXISTS (SELECT 1 FROM fund_close_rehearsals r WHERE r.fund_id = NEW.fund_id AND r.undone_at IS NULL)
BEGIN
    SELECT RAISE(ABORT, 'fund_period_closes: this fund is no longer a rehearsal (D10653).');
END;
CREATE TRIGGER IF NOT EXISTS fund_period_closes_block_delete
BEFORE DELETE ON fund_period_closes
BEGIN
    SELECT RAISE(ABORT, 'fund_period_closes is append-only (D10653).');
END;

-- One LP's statement of one issued close. As issued and revised are two rows;
-- neither is ever changed.
CREATE TABLE IF NOT EXISTS fund_close_statements (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  uid                 TEXT NOT NULL UNIQUE,
  close_id            INTEGER NOT NULL REFERENCES fund_period_closes(id),
  fund_id             INTEGER NOT NULL REFERENCES fund_close_rehearsals(fund_id),
  report_period_id    INTEGER NOT NULL REFERENCES fund_report_periods(id),
  limited_partner_id  INTEGER NOT NULL REFERENCES limited_partners(id),
  figures_json        TEXT NOT NULL CHECK (json_valid(figures_json)),
  figures_sha256      TEXT NOT NULL CHECK (length(figures_sha256) = 64),
  issued_at           TEXT NOT NULL,
  UNIQUE (close_id, limited_partner_id)
);
CREATE INDEX IF NOT EXISTS idx_fund_close_statements_lp ON fund_close_statements(limited_partner_id, report_period_id);
CREATE TRIGGER IF NOT EXISTS fund_close_statements_block_update
BEFORE UPDATE ON fund_close_statements
BEGIN
    SELECT RAISE(ABORT, 'fund_close_statements is append-only (D10653). A correction issues its own statement.');
END;
CREATE TRIGGER IF NOT EXISTS fund_close_statements_block_delete
BEFORE DELETE ON fund_close_statements
BEGIN
    SELECT RAISE(ABORT, 'fund_close_statements is append-only (D10653).');
END;

-- A rehearsal fund's period is issued only through its close. The live issue
-- paths (the GP's own, and the reporting queue's) send notices, so they are
-- refused for it here, whichever route is used. Any other fund is untouched.
CREATE TRIGGER IF NOT EXISTS fund_report_periods_rehearsal_issue_insert
BEFORE INSERT ON fund_report_periods
WHEN NEW.status = 'issued' AND EXISTS (SELECT 1 FROM fund_close_rehearsals r WHERE r.fund_id = NEW.fund_id AND r.undone_at IS NULL)
BEGIN
    SELECT RAISE(ABORT, 'fund_close_rehearsal: a rehearsal period is issued from its close checklist (D10653).');
END;
CREATE TRIGGER IF NOT EXISTS fund_report_periods_rehearsal_issue_update
BEFORE UPDATE OF status ON fund_report_periods
WHEN NEW.status = 'issued' AND OLD.status <> 'issued'
  AND EXISTS (SELECT 1 FROM fund_close_rehearsals r WHERE r.fund_id = NEW.fund_id AND r.undone_at IS NULL)
  AND NOT EXISTS (SELECT 1 FROM fund_period_closes c WHERE c.report_period_id = NEW.id AND c.status = 'issued')
BEGIN
    SELECT RAISE(ABORT, 'fund_close_rehearsal: a rehearsal period is issued from its close checklist (D10653).');
END;
