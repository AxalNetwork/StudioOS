-- D8399 (#8399): Eurostat structural business statistics may leave in the D7716 CSV export. Data only: one flag on one
-- source row. The owner answered A on 2026-11-29: the same signed-in readers as the page, with the Eurostat source and
-- licence line (license_or_usage_note) and each row's limitations; confidential cells are never stored (D7717). The
-- reuse basis is the Eurostat copyright notice D7717 records. No other source changes; the generic `eurostat` row stays
-- unset and disabled.
-- forward-fix: cloudflare-worker/sql/forward-fixes/202611291209_8399_eurostat_sbs_export_allowed.fix.sql
UPDATE research_market_sources SET export_allowed = 1 WHERE id = 'eurostat-sbs';
