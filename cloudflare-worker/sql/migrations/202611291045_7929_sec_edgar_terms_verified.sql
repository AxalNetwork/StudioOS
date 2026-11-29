-- D7929 part 2 (#7929, D7929-p2.md): the SEC's access, fair-access and API pages were read directly on 2026-11-29,
-- so the sec-edgar-facts source's usage note now states the verified terms instead of "not read". Data only: one
-- UPDATE of one text column on one row. The source stays DISABLED and export_allowed stays unset: enabling it, the
-- User-Agent mailbox and export remain owner steps. Idempotent: a replay writes the same text.
-- forward-fix: cloudflare-worker/sql/forward-fixes/202611281123_7929_sec_edgar_facts_source.fix.sql
UPDATE research_market_sources
SET license_or_usage_note = 'Source: U.S. Securities and Exchange Commission, EDGAR, XBRL financial data as filed by each registrant, retrieved on each row''s retrieval date. Each row is one company''s own reported figure for its own reporting scope (the registrant as it reports, without segment or geographic breakdown), as filed in the accession it names; it is not a market size, a market share or an industry total. Not endorsed by the SEC. Terms read on sec.gov on 2026-11-29 (D7929-p2): EDGAR public filing content is free to access and reuse, with citation to the SEC as the source requested; data.sec.gov needs no authentication or API key; automated requests must declare a User-Agent naming the requester and a contact address; at most 10 requests per second per user across all machines. Enabling this source remains an owner decision.'
WHERE id = 'sec-edgar-facts';
