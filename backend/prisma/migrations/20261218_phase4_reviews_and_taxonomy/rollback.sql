-- Rollback for 20261218_phase4_reviews_and_taxonomy
-- Preferred rollback is redeploying previous application code while retaining additive columns.
DROP INDEX IF EXISTS "HospitalReview_hospitalId_userId_key";

ALTER TABLE "HospitalReview"
  DROP COLUMN IF EXISTS "updatedAt";

ALTER TABLE "Hospital"
  DROP COLUMN IF EXISTS "reviewCount",
  DROP COLUMN IF EXISTS "emergencyStatus",
  DROP COLUMN IF EXISTS "facilityType",
  DROP COLUMN IF EXISTS "isExcludedFromSearch",
  DROP COLUMN IF EXISTS "classificationVersion",
  DROP COLUMN IF EXISTS "rawSourceTags";
