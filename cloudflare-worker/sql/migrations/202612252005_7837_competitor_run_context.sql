-- D7837 part 1 (#7837): the saved competitive context a competitor run used.
--
-- competitor_analyses.context_json holds `{ uid, version, market_name, fields }`: the context's id, the version the run
-- read, its market's name and a copy of its fields. It is a copy, not a reference, so a rerun and an export name what
-- the run used after the context is edited or deleted. NULL is a run with no context, which every row is today.
--
-- Additive. No transaction statements (see 200's header).
ALTER TABLE competitor_analyses ADD COLUMN context_json TEXT;
