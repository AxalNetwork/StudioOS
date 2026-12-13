-- D9812 (#9812): retain retired accounts on posted lines and exclude them from new postings.
ALTER TABLE fund_ledger_accounts ADD COLUMN retired_at TEXT;
