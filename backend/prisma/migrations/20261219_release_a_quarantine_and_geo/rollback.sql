-- Rollback for Release A Additive Migration (20261219_release_a_quarantine_and_geo)
-- First reverse any quarantine flags if needed:
-- UPDATE "Hospital" SET "isExcludedFromSearch" = false, "exclusionReason" = NULL, "quarantinedAt" = NULL, "quarantineBatchId" = NULL
--   WHERE "quarantineBatchId" IN ('RELEASE_A_SYNTHETIC_2026_12_19', 'RELEASE_A_GEO_OUTSIDE_INDIA_2026_12_19');

DROP INDEX IF EXISTS "Hospital_quarantineBatchId_idx";
DROP INDEX IF EXISTS "Hospital_isExcludedFromSearch_lat_lng_idx";

ALTER TABLE "Hospital"
  DROP COLUMN IF EXISTS "geoStatus",
  DROP COLUMN IF EXISTS "countryCode",
  DROP COLUMN IF EXISTS "quarantineBatchId",
  DROP COLUMN IF EXISTS "quarantinedAt",
  DROP COLUMN IF EXISTS "exclusionReason";
-- Note: isExcludedFromSearch is shared with Phase 4 migration; do not drop if Phase 4 is active.
