-- D10453 (#10453): the per-claim check stored with an Ask answer, so a later read shows the same verdict and asks no
-- model again. JSON (`ClaimSupportResult`); NULL when the check was off, did not run or failed.
ALTER TABLE research_ask_answers ADD COLUMN claim_support TEXT;
