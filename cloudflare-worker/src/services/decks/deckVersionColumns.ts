/**
 * D898 (#2676) — migration 539's four `pitch_decks` columns (and 744's
 * `format`, D1583), added where they have not run. `runSchemaGroups` reads the table first and
 * issues an ALTER only for a missing column; a failure is logged, holds nothing else back and is tried again on the
 * next call (#5343). Every runtime `CREATE TABLE pitch_decks` awaits this right after
 * (`routes/decks.ts` `ensureSchema`, and the advisor's deck-draft seed in
 * `services/advisor/writeRouter.ts`), so whichever bootstrap wins, the
 * columns exist.
 *
 * Its own file, importing only the bootstrap helper, so the advisor's write router
 * does not pull the deck's source adapters in behind it.
 */
import type { Env } from '../../types';
import { runSchemaGroups } from '../../util/schemaBootstrap';

export async function ensureDeckVersionColumns(env: Env): Promise<void> {
  await runSchemaGroups(env, 'deck version', [
    [`ALTER TABLE pitch_decks ADD COLUMN audience TEXT CHECK (audience IS NULL OR audience IN ('angel', 'pre_seed_fund', 'seed_fund', 'series_a_fund', 'strategic', 'grant', 'other'))`],
    ['ALTER TABLE pitch_decks ADD COLUMN round_ref TEXT'],
    ['ALTER TABLE pitch_decks ADD COLUMN theme_json TEXT'],
    [`ALTER TABLE pitch_decks ADD COLUMN content_hash TEXT CHECK (content_hash IS NULL OR (length(content_hash) = 64 AND content_hash NOT GLOB '*[^0-9a-f]*'))`],
    // D1583 (#3830) — migration 744: a deck row is always a deck; teasers,
    // one-pagers and memos live in `deck_derivatives`.
    [`ALTER TABLE pitch_decks ADD COLUMN format TEXT NOT NULL DEFAULT 'deck' CHECK (format = 'deck')`],
    // D1539 (#3789) — migration 730: the version's ordered card hashes.
    ['ALTER TABLE pitch_decks ADD COLUMN card_hashes TEXT CHECK (card_hashes IS NULL OR json_valid(card_hashes))'],
    // D1516 (#3768) — migration 202611031522: the narrative version a build read (its triggers ship with the migration).
    ['ALTER TABLE pitch_decks ADD COLUMN narrative_version INTEGER CHECK (narrative_version IS NULL OR narrative_version >= 1)'],
  ]);
}

/**
 * D897 (#2677) — migration 542's two `pitch_deck_proposals` columns, added
 * where it has not run: a New deck's outline and the cards the founder kept.
 * `routes/decks.ts` `ensureSchema` awaits it right after the table exists.
 */
export async function ensureProposalOutlineColumns(env: Env): Promise<void> {
  await runSchemaGroups(env, 'deck proposal outline', [
    ['ALTER TABLE pitch_deck_proposals ADD COLUMN outline_json TEXT'],
    ['ALTER TABLE pitch_deck_proposals ADD COLUMN kept_slides_json TEXT'],
  ]);
}
