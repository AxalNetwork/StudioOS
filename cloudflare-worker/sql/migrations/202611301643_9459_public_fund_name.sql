-- D9459 (#9459), owner option A: rename the canonical Fund I without changing
-- its ID, slug or any linked record. Production audit 2026-11-30 found one
-- canonical row named 'Spin-Out Fund I' and no LP/legacy investor rows.
--
-- Empty/fresh databases stay empty: no fund is seeded or replaced here.
-- A changed name, duplicate slug, conflicting public-name row or legacy
-- investor mapping refuses the
-- UPDATE through vc_funds.name's existing NOT NULL constraint. The release
-- must stop and be re-audited instead of guessing or merging fund identities.
-- Already-renamed rows retain their timestamp; replay is a logical no-op.
-- forward-fix: cloudflare-worker/sql/forward-fixes/202611301643_9459_public_fund_name.fix.sql

UPDATE vc_funds
SET name = CASE
      WHEN name IN ('Spin-Out Fund I', 'Axal Fund I', 'Axal VC Spin-Out Fund I')
       AND (SELECT COUNT(*) FROM vc_funds WHERE slug = 'spinout-fund-i') = 1
       AND NOT EXISTS (
         SELECT 1 FROM vc_funds other
         WHERE other.id <> vc_funds.id AND other.name = 'Axal VC Spin-Out Fund I'
       )
       AND NOT EXISTS (
         SELECT 1 FROM lp_investors legacy
         WHERE COALESCE(legacy.fund_name, 'Axal Fund I')
           IN ('Spin-Out Fund I', 'Axal Fund I', 'Axal VC Spin-Out Fund I')
       )
      THEN 'Axal VC Spin-Out Fund I'
      ELSE NULL
    END,
    updated_at = CASE WHEN name = 'Axal VC Spin-Out Fund I' THEN updated_at ELSE datetime('now') END
WHERE slug = 'spinout-fund-i';
