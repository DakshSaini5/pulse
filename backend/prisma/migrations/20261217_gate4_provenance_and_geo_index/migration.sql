-- Gate 4 Additive, Backward-Compatible Provenance & Geo-Index Migration
-- Zero destructive changes; existing rows keep NULL / FALSE defaults without fabricating provenance.

ALTER TABLE "Hospital"
  ADD COLUMN IF NOT EXISTS "dataSource" TEXT,
  ADD COLUMN IF NOT EXISTS "sourceUpdatedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "osmType" TEXT,
  ADD COLUMN IF NOT EXISTS "osmId" TEXT,
  ADD COLUMN IF NOT EXISTS "ratingSource" TEXT,
  ADD COLUMN IF NOT EXISTS "emergencyVerified" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "hoursVerified" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "emergencyVerifiedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "hoursVerifiedAt" TIMESTAMP(3);

ALTER TABLE "HospitalSpecialty"
  ADD COLUMN IF NOT EXISTS "provenance" TEXT,
  ADD COLUMN IF NOT EXISTS "costVerified" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "scheduleVerified" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "verifiedAt" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "Hospital_latitude_longitude_idx"
  ON "Hospital" ("latitude", "longitude");
