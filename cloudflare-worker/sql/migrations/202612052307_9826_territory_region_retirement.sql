-- D9826: retire a named region while preserving its stable id and recorded commitments.
ALTER TABLE territory_regions ADD COLUMN retired_at TEXT;
