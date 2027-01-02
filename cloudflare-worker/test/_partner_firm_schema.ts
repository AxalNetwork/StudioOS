/** D10640 part 12 (#10640) — the two tables that hold who does what in a partner firm, from the migration itself, for a test that builds its own small schema. */
import { readFileSync } from 'node:fs';

export const PARTNER_FIRM_SQL = readFileSync(new URL('../sql/migrations/202612251600_10640_partner_firm_functions.sql', import.meta.url), 'utf8');
