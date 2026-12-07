-- D7827 (#7827): the forward fix for 202611291048_7827_research_manager_organizations.sql. That migration only inserts
-- rows into #7826's organization tables and #7825's identity tables (organizations, fund links, roles, match keys and
-- reviewed domains); it changes no schema. A Worker from before it already reads those tables (#7826) and serves the
-- rows as ordinary records, so a rolled-back Worker needs nothing. The migration's idempotence rests on the unique
-- indexes below: if a hand recovery dropped one, this puts it back, so a replay still adds nothing.
-- Idempotent (IF NOT EXISTS), and it deletes no row.
CREATE UNIQUE INDEX IF NOT EXISTS idx_research_organization_record_links_one_owner
  ON research_organization_record_links(record_type, record_uid) WHERE state <> 'withdrawn';
CREATE INDEX IF NOT EXISTS idx_research_organization_record_links_org ON research_organization_record_links(organization_id);
CREATE INDEX IF NOT EXISTS idx_research_organization_roles_org ON research_organization_roles(organization_id);
CREATE INDEX IF NOT EXISTS idx_research_record_names_record ON research_record_names(record_kind, record_uid);
CREATE INDEX IF NOT EXISTS idx_research_record_domains_host ON research_record_domains(host, review_state);
