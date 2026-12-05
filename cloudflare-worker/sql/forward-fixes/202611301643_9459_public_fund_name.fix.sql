-- D9459 (#9459): manual recovery for a rollback to the legacy Capital writer.
-- That writer defaults to 'Axal Fund I', not the audited 'Spin-Out Fund I'.
-- Make its exact lookup find the SAME canonical row instead of inserting a
-- second fund. Preserve the ID, slug and all LP links; never insert or delete.
-- This is NOT an automatic migration. Apply only in an owner-approved recovery,
-- before re-enabling the legacy unnamed-add writer. The public name is restored
-- later by a newly reviewed forward migration when the identity-safe writer
-- returns; do not change or delete the already-applied migration's ledger row.
-- Empty databases stay empty. Conflicts refuse through the existing NOT NULL
-- constraint, just as the original data correction does. Replay is a no-op.

UPDATE vc_funds
SET name = CASE
      WHEN name IN ('Spin-Out Fund I', 'Axal Fund I', 'Axal VC Spin-Out Fund I')
       AND (SELECT COUNT(*) FROM vc_funds WHERE slug = 'spinout-fund-i') = 1
       AND NOT EXISTS (
         SELECT 1 FROM vc_funds other
         WHERE other.id <> vc_funds.id AND other.name = 'Axal Fund I'
       )
       AND NOT EXISTS (
         SELECT 1 FROM lp_investors legacy
         WHERE COALESCE(legacy.fund_name, 'Axal Fund I')
           IN ('Spin-Out Fund I', 'Axal Fund I', 'Axal VC Spin-Out Fund I')
       )
      THEN 'Axal Fund I'
      ELSE NULL
    END,
    updated_at = CASE WHEN name = 'Axal Fund I' THEN updated_at ELSE datetime('now') END
WHERE slug = 'spinout-fund-i';
