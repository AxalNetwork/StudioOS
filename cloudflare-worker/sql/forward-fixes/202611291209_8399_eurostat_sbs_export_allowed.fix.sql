-- D8399 (#8399): the forward fix for 202611291209_8399_eurostat_sbs_export_allowed.sql. That migration only sets
-- export_allowed on the one `eurostat-sbs` source row; it changes no schema, and a Worker from before it reads the
-- flag through the same D7716 export rule. Recovery puts the flag back to what the Worker one version back was tested
-- with (unset), so a rolled-back release exports exactly what it did before. Idempotent, and it deletes no row.
UPDATE research_market_sources SET export_allowed = NULL WHERE id = 'eurostat-sbs';
