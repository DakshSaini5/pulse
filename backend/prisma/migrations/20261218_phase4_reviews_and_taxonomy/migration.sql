-- Additive, backward-compatible Phase 4 (PT-018) & Phase 5 taxonomy columns
-- Zero destructive changes; preserves all existing Hospital IDs, reviews, saves, and user relations.

ALTER TABLE "Hospital"
  ADD COLUMN IF NOT EXISTS "reviewCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "emergencyStatus" TEXT NOT NULL DEFAULT 'UNKNOWN',
  ADD COLUMN IF NOT EXISTS "facilityType" TEXT,
  ADD COLUMN IF NOT EXISTS "isExcludedFromSearch" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "classificationVersion" TEXT,
  ADD COLUMN IF NOT EXISTS "rawSourceTags" JSONB;

ALTER TABLE "HospitalReview"
  ADD COLUMN IF NOT EXISTS "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

CREATE UNIQUE INDEX IF NOT EXISTS "HospitalReview_hospitalId_userId_key"
  ON "HospitalReview" ("hospitalId", "userId");
