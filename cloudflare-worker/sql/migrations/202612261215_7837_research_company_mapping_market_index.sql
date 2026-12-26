-- D7837 (#7837): a competitor run reads one tracked market's mapped companies, in uid order and bounded.
CREATE INDEX IF NOT EXISTS idx_research_company_mapping_market ON research_company_mapping(market_slug, company_uid) WHERE state = 'mapped';
