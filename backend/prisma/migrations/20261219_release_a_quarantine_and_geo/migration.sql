-- Release A Additive Migration: Reversible Quarantine & Geographical Integrity Metadata
-- SAFETY: Strictly additive & nullable/defaulted. ZERO deletes, ZERO overwrites of existing rows.
-- DO NOT RUN ON PRODUCTION UNTIL APPROVED AFTER VERIFIED pg_dump BACKUP.

ALTER TABLE "Hospital"
  ADD COLUMN IF NOT EXISTS "isExcludedFromSearch" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "exclusionReason" TEXT,
  ADD COLUMN IF NOT EXISTS "quarantinedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "quarantineBatchId" TEXT,
  ADD COLUMN IF NOT EXISTS "countryCode" TEXT,
  ADD COLUMN IF NOT EXISTS "geoStatus" TEXT;

CREATE INDEX IF NOT EXISTS "Hospital_isExcludedFromSearch_lat_lng_idx"
  ON "Hospital" ("isExcludedFromSearch", "latitude", "longitude");

CREATE INDEX IF NOT EXISTS "Hospital_quarantineBatchId_idx"
  ON "Hospital" ("quarantineBatchId");
