-- D11263 (#11263): the UTC day a filing reminder was last tried, on both
-- delivery ledgers. A row with no sent_at is tried again by a later day's run.
-- NULL on a row written before this: it was tried on some earlier day.
ALTER TABLE filing_reminder_deliveries ADD COLUMN attempted_on TEXT;
ALTER TABLE filing_reminder_event_deliveries ADD COLUMN attempted_on TEXT;
