-- D8770-p4 (#8770): Theme-on-Keep. A proposal made from a template keeps the template's theme,
-- and Keep applies it (locked brand-kit parts win; D1572). Nullable: a proposal from any other
-- fill leaves it null, and Keep then keeps the base version's theme as before (D898).
-- Additive only; nothing is backfilled.
ALTER TABLE pitch_deck_proposals ADD COLUMN theme_json TEXT;
